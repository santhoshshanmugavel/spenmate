/**
 * Provider-boundary privacy classifier (SEC-14 / R1).
 *
 * Pure and deterministic: no provider calls, database access, environment
 * access, arithmetic or financial-truth calculation. It never converts a
 * bigint to a JS number.
 *
 * Pipeline: normalize (Money/Date/bigint) -> classify (fail closed, monotonic
 * path-taint, per-element arrays) -> serialize. The mandatory-security scan is
 * a later boundary integration (documented requirement, not implemented here).
 */

import { redactFinancialText, isGroupedNumberString } from "./ai.js";

export type FinancialRole =
  | "money"
  | "ratio"
  | "count"
  | "identifier"
  | "date"
  | "currency"
  | "private"
  | "text"
  | "opaque";

/** A field is either a single role or a union node (most-restrictive). */
export type FieldSchema =
  | FinancialRole
  | { readonly union: readonly FieldSchema[]; readonly discriminator?: string };

export type FieldPolicy = Readonly<Record<string, FieldSchema>>;

/** Complementary fields that must be masked together (e.g. limit/used/available). */
export type SensitiveGroups = ReadonlyArray<readonly string[]>;

/** Canonical masking marker used at the provider boundary. */
export const PROVIDER_MASK = "***";

/** Every supported role. `satisfies` + the Exclude assertion make a new
 * union member a compile error until it is registered here (S2 drift guard). */
export const ALL_ROLES = ["money", "ratio", "count", "identifier", "date", "currency", "private", "text", "opaque"] as const satisfies readonly FinancialRole[];
type _MissingRole = Exclude<FinancialRole, (typeof ALL_ROLES)[number]>;
export const _ROLE_REGISTRY_EXHAUSTIVE: _MissingRole extends never ? true : never = true;
const ROLE_SET: ReadonlySet<string> = new Set(ALL_ROLES);

const MAX_DEPTH = 20;
const MASKED_ROLES: ReadonlySet<FinancialRole> = new Set(["money", "ratio", "private", "opaque"]);

/** Resolve a field schema to a single role using most-restrictive semantics.
 * A union that contains ANY masking branch resolves to `opaque` (masked),
 * independent of branch order. Safe-only unions stay visible. */
function roleOf(schema: FieldSchema | undefined): FinancialRole {
  if (schema === undefined || schema === null) return "opaque";
  if (typeof schema === "string") return ROLE_SET.has(schema) ? schema : "opaque";
  const branches = (schema as { union?: unknown }).union;
  if (!Array.isArray(branches)) return "opaque"; // malformed schema fails closed
  const roles = branches.map((b) => roleOf(b as FieldSchema));
  return roles.some((r) => MASKED_ROLES.has(r)) ? "opaque" : roles[0] ?? "opaque";
}

interface WalkState {
  policy: FieldPolicy;
  privacyMode: boolean;
  seen: WeakSet<object>;
  groups?: SensitiveGroups;
}

function isIsoCurrency(value: unknown): value is string {
  return typeof value === "string" && /^[A-Z]{3}$/.test(value);
}

function defineKey(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
}

function walk(
  value: unknown,
  key: string | undefined,
  state: WalkState,
  depth: number,
  tainted: boolean,
): unknown {
  if (depth > MAX_DEPTH) return PROVIDER_MASK;

  const schema = key !== undefined && Object.hasOwn(state.policy, key) ? state.policy[key] : undefined;
  const role: FinancialRole = key !== undefined ? roleOf(schema) : "text";
  const isTainted = tainted || (key !== undefined && MASKED_ROLES.has(role));

  if (value === null || value === undefined) return value;

  const type = typeof value;
  if (type === "boolean") return state.privacyMode && isTainted ? PROVIDER_MASK : value;

  if (type === "bigint") {
    const exact = (value as bigint).toString();
    return state.privacyMode && (isTainted || key === undefined) ? PROVIDER_MASK : exact;
  }

  if (type === "number") {
    if (!state.privacyMode) return value;
    return isTainted || key === undefined ? PROVIDER_MASK : value;
  }

  if (type === "string") {
    if (!state.privacyMode) return value;
    if (value === "") return value; // an empty string carries no information
    // Ancestor taint, or an explicitly sensitive role (money/ratio/private),
    // masks whole. An unknown annotation does NOT mask whole a string leaf:
    // it is content-redacted below (never raw passthrough), preserving the
    // approved 6.1/6.2/6.3 contract while the opaque role still taints its
    // descendants.
    const maskedByRole = key !== undefined && MASKED_ROLES.has(role) && role !== "opaque";
    if (tainted || maskedByRole) return PROVIDER_MASK;
    // Text redaction (spec §E / AppSec condition): currency-marked figures and
    // grouped numbers are redacted by content; a value that is only a grouped
    // number is masked whole.
    const redacted = redactFinancialText(value as string, true);
    return isGroupedNumberString(redacted) ? PROVIDER_MASK : redacted;
  }

  let isDate = false;
  try {
    isDate = value instanceof Date;
  } catch {
    return PROVIDER_MASK; // revoked Proxy: IsArray/[[GetPrototypeOf]] can throw
  }
  if (isDate) {
    const time = Date.prototype.getTime.call(value);
    if (Number.isNaN(time)) return null; // JSON emits null for an invalid Date
    return state.privacyMode && isTainted ? PROVIDER_MASK : new Date(time).toISOString();
  }
  if (type === "function" || type === "symbol") return undefined; // JSON drops them
  if (type !== "object") return PROVIDER_MASK;

  const obj = value as object;

  let isArray = false;
  try {
    isArray = Array.isArray(obj);
  } catch {
    return PROVIDER_MASK;
  }
  if (isArray) {
    // Per-element handling: elements are classified by the element semantics
    // of the array's own key, and inherit ancestor taint monotonically.
    if (state.seen.has(obj)) return PROVIDER_MASK;
    state.seen.add(obj);
    try {
      return (obj as unknown[]).map((element) => walk(element, key, state, depth + 1, isTainted));
    } finally {
      state.seen.delete(obj);
    }
  }

  const record = obj as Record<string, unknown>;
  let proto: object | null;
  try {
    proto = Object.getPrototypeOf(obj);
  } catch {
    return PROVIDER_MASK; // hostile getPrototypeOf trap masks only its own node
  }
  const isPlain = proto === Object.prototype || proto === null;

  let amountDesc: PropertyDescriptor | undefined;
  let currencyDesc: PropertyDescriptor | undefined;
  try {
    amountDesc = Object.getOwnPropertyDescriptor(record, "amountMinorUnits") ?? Object.getOwnPropertyDescriptor(record, "minorUnits");
    currencyDesc = Object.getOwnPropertyDescriptor(record, "currency");
  } catch {
    return PROVIDER_MASK;
  }
  const amountValue = amountDesc && "value" in amountDesc ? amountDesc.value : undefined;
  const currencyValue = currencyDesc && "value" in currencyDesc ? currencyDesc.value : undefined;
  const looksMoneyLike = typeof amountValue === "string" || typeof amountValue === "bigint";
  if (looksMoneyLike) {
    // Money-shaped with invalid/missing currency -> fully opaque, both modes.
    if (!isIsoCurrency(currencyValue) || !(typeof amountValue === "string" ? /^-?\d+$/.test(amountValue) : true)) {
      return PROVIDER_MASK;
    }
    if (!state.privacyMode) {
      return { amountMinorUnits: typeof amountValue === "bigint" ? amountValue.toString() : amountValue, currency: currencyValue };
    }
    // Spec §C: the amount is masked; a valid ISO currency is preserved (a
    // currency code carries no monetary information).
    return typeof amountValue === "bigint"
      ? { minorUnits: PROVIDER_MASK, currency: currencyValue }
      : { amountMinorUnits: PROVIDER_MASK, currency: currencyValue };
  }
  if (!isPlain) {
    // Unsupported class instance: fail closed.
    return PROVIDER_MASK;
  }

  let entries: [string, unknown][];
  try {
    const descriptors = Object.getOwnPropertyDescriptors(record);
    entries = [];
    for (const childKey of Object.keys(descriptors)) {
      const descriptor = descriptors[childKey]!;
      if (!descriptor.enumerable) continue;
      // An accessor is masked without ever being invoked.
      entries.push([childKey, "value" in descriptor ? descriptor.value : PROVIDER_MASK]);
    }
  } catch {
    return PROVIDER_MASK;
  }

  let groupMask: Set<string> | undefined;
  if (state.groups && state.groups.length > 0) {
    groupMask = new Set<string>();
    for (const group of state.groups) {
      const sensitive = group.some((gk) => {
        const r = Object.hasOwn(state.policy, gk) ? state.policy[gk] : undefined;
        return r !== undefined && MASKED_ROLES.has(roleOf(r));
      });
      if (sensitive) for (const gk of group) groupMask.add(gk);
    }
  }

  const out: Record<string, unknown> = {};
  if (state.seen.has(obj)) return PROVIDER_MASK;
  state.seen.add(obj);
  try {
    for (const [childKey, childValue] of entries) {
      try {
        defineKey(out, childKey, walk(childValue, childKey, state, depth + 1, isTainted || (groupMask?.has(childKey) ?? false)));
        } catch {
          defineKey(out, childKey, PROVIDER_MASK);
        }
      }
  } finally {
    state.seen.delete(obj);
  }
  return out;
}

/** Classify a value into a provider-safe structure. Fail-closed at every call site
 * (a hostile root object can still throw; callers block the provider call, per spec §G). */
export function classifyProviderValue(
  value: unknown,
  policy: FieldPolicy = {},
  privacyMode = false,
  groups?: SensitiveGroups,
): unknown {
  return walk(value, undefined, { policy, privacyMode, seen: new WeakSet(), groups }, 0, false);
}

/** Classify then serialize to the exact string handed to a provider adapter. */
export function serializeForProvider(
  value: unknown,
  options: { privacyMode: boolean; policy?: FieldPolicy; groups?: SensitiveGroups },
): string {
  const serialized = JSON.stringify(classifyProviderValue(value, options.policy ?? {}, options.privacyMode, options.groups));
  return serialized === undefined ? "null" : serialized;
}
