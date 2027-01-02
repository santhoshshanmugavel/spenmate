import { z } from "zod";
import type { VehicleFuelEntryRow, VehicleRow } from "@spencare/domain-infra";
import {
  createFuelEntry,
  createMaintenanceRecord,
  createVehicle,
  createVehicleExpense,
  deleteFuelEntry,
  deleteMaintenanceRecord,
  deleteVehicle,
  deleteVehicleDocument,
  deleteVehicleExpense,
  dismissVehicleReminder,
  updateFuelEntry,
  updateVehicle,
} from "../../commands/vehicles.js";
import {
  getFuelEntry,
  getVehicle,
  listFuelEntries,
  listMaintenanceRecords,
  listVehicleDocuments,
  listVehicleExpenses,
  listVehicleReminders,
  listVehicles,
} from "../../queries/vehicles.js";
import { getTransaction } from "../../queries/transactions.js";
import type { AuthContext } from "../../types.js";
import {
  McpActionError,
  currencyCode,
  defineMcpAction,
  isoDate,
  isoDateOrDateTime,
  notFound,
  positiveMinorUnits,
  unwrap,
  uuid,
  type AnyMcpAction,
  type PreviewHelpers,
} from "../types.js";

/*
 * Vehicle writes. Vehicle records are a separate log from the transaction
 * ledger: none of these actions creates, edits or deletes a transaction, so a
 * fill-up or expense is never counted twice. An existing expense transaction
 * can be linked by id; only the vehicle record's `transaction_id` is written
 * (the canonical commands have no way to write the reverse link).
 *
 * The delete commands succeed even when nothing matched, and no command checks
 * that a child record belongs to the stated vehicle, so both are checked here
 * at preview and again at execution.
 */

// ── Field shapes (mirror the column types and CHECK constraints) ─────────

function isRealDate(value: string): boolean {
  const day = value.slice(0, 10);
  const date = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day && !Number.isNaN(Date.parse(value));
}

const MAX_INT = 2_147_483_647;
const day = isoDate.refine(isRealDate, "That date doesn't exist.");
const moment = isoDateOrDateTime.refine(isRealDate, "That date doesn't exist.");
const text = (max: number) => z.string().trim().max(max);
const requiredText = (max: number) => z.string().trim().min(1).max(max);
/** Tenths of the vehicle's odometer unit. */
const odometer = z.number().int().nonnegative().safe();
const quantityMl = z.number().int().positive().safe();
const latitude = z.number().min(-90).max(90);
const longitude = z.number().min(-180).max(180);

const vehicleType = z.enum(["motorcycle", "scooter", "car", "ev", "truck", "van", "other"]);
const vehicleFuelType = z.enum(["petrol", "diesel", "cng", "lpg", "electric", "hybrid", "other"]);
const fillFuelType = z.enum(["petrol", "petrol_premium", "diesel", "cng", "lpg", "electric", "hybrid", "other"]);
const transmission = z.enum(["manual", "automatic", "cvt", "other"]);
const odometerUnit = z.enum(["km", "mi"]);
const fuelUnit = z.enum(["litre", "gallon_us", "gallon_uk"]);
/** No "fuel" here on purpose: fuel spend is a fill-up, or it would be counted twice in vehicle totals. */
const expenseCategory = z.enum([
  "service", "tyres", "insurance", "parking", "toll", "wash", "cleaning", "accessories",
  "tax", "registration", "puc", "repair", "battery", "chain", "other",
]);
const maintenanceCategory = z.enum([
  "service", "oil_change", "tyre", "tyre_rotation", "tyre_replacement", "brake", "brake_service",
  "battery", "chain", "air_filter", "filter", "spark_plug", "inspection", "repair", "other",
]);

const vehicleFields = {
  make: text(80).nullable().optional(),
  model: text(80).nullable().optional(),
  variant: text(80).nullable().optional(),
  manufacturingYear: z.number().int().min(1886).max(2100).nullable().optional(),
  registrationNumber: text(40).nullable().optional(),
  vin: text(40).nullable().optional(),
  transmission: transmission.nullable().optional(),
  tankCapacityMl: quantityMl.nullable().optional().describe("Tank capacity in millilitres."),
  purchaseDate: day.nullable().optional(),
  purchaseAmountMinor: positiveMinorUnits.nullable().optional(),
  purchaseCurrency: currencyCode.nullable().optional(),
  notes: text(2000).nullable().optional(),
};

const fillDetails = {
  totalCostMinor: positiveMinorUnits.nullable().optional().describe("Total paid, in minor units (paise)."),
  pricePerUnitMinor: positiveMinorUnits.nullable().optional().describe("Price per litre or gallon, in minor units."),
  stationName: text(200).nullable().optional(),
  city: text(120).nullable().optional(),
  latitude: latitude.nullable().optional(),
  longitude: longitude.nullable().optional(),
  notes: text(2000).nullable().optional(),
};

// ── Lookups ──────────────────────────────────────────────────────────────

const sameId = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

async function requireVehicle(ctx: AuthContext, vehicleId: string): Promise<VehicleRow> {
  const vehicle = await getVehicle(ctx, vehicleId);
  if (!vehicle) throw notFound("vehicle");
  return vehicle;
}

async function requireFillup(ctx: AuthContext, vehicleId: string, entryId: string): Promise<VehicleFuelEntryRow> {
  const entry = await getFuelEntry(ctx, entryId);
  if (!entry || !sameId(entry.vehicle_id, vehicleId)) throw notFound("fuel fill-up");
  return entry;
}

async function requireRow<T extends { id: string }>(rows: Promise<T[]>, id: string, what: string): Promise<T> {
  const row = (await rows).find((candidate) => sameId(candidate.id, id));
  if (!row) throw notFound(what);
  return row;
}

const requireExpense = (ctx: AuthContext, vehicleId: string, id: string) =>
  requireRow(listVehicleExpenses(ctx, vehicleId), id, "vehicle expense");
const requireMaintenance = (ctx: AuthContext, vehicleId: string, id: string) =>
  requireRow(listMaintenanceRecords(ctx, vehicleId), id, "maintenance record");
const requireDocument = (ctx: AuthContext, vehicleId: string, id: string) =>
  requireRow(listVehicleDocuments(ctx, vehicleId), id, "vehicle document");
const requireReminder = (ctx: AuthContext, vehicleId: string, id: string) =>
  requireRow(listVehicleReminders(ctx, vehicleId, true), id, "vehicle reminder");

/**
 * A linked transaction must be a live expense that no other record of the same
 * group already points to: fill-ups and expenses share one group (their costs
 * are summed together); maintenance records are their own.
 */
async function requireLinkableTransaction(
  ctx: AuthContext,
  transactionId: string,
  currency: string | null,
  group: "spend" | "maintenance",
) {
  const transaction = await getTransaction(ctx, transactionId);
  if (!transaction) throw notFound("transaction");
  if (transaction.type !== "expense" || transaction.transfer_pair_id) {
    throw new McpActionError("validation_error", "Only an expense transaction can be linked to a vehicle record.");
  }
  if (currency && transaction.currency !== currency) {
    throw new McpActionError("validation_error", "The linked transaction is in a different currency.");
  }
  const vehicles = await listVehicles(ctx);
  const linked = await Promise.all(
    vehicles.map(async (vehicle) => {
      const rows =
        group === "maintenance"
          ? await listMaintenanceRecords(ctx, vehicle.id)
          : (await Promise.all([listFuelEntries(ctx, { vehicleId: vehicle.id }), listVehicleExpenses(ctx, vehicle.id)])).flat();
      return rows.some((row) => row.transaction_id !== null && sameId(row.transaction_id, transactionId));
    }),
  );
  if (linked.some(Boolean)) {
    throw new McpActionError("already_linked", "That transaction is already linked to a vehicle record.");
  }
  return transaction;
}

// ── Preview formatting ───────────────────────────────────────────────────

type Field = { label: string; value: string };

function fields(...entries: [string, string | number | null | undefined][]): Field[] {
  return entries
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .map(([label, value]) => ({ label, value: String(value) }));
}

const distance = (tenths: number | null | undefined, unit: string) =>
  tenths === null || tenths === undefined ? undefined : `${(Number(tenths) / 10).toFixed(1)} ${unit}`;
const volume = (ml: number | null | undefined) =>
  ml === null || ml === undefined ? undefined : `${(Number(ml) / 1000).toFixed(3)} L`;
const yesNo = (value: boolean | undefined) => (value === undefined ? undefined : value ? "Yes" : "No");
const optionalMoney = (money: PreviewHelpers["money"], amount: number | null | undefined, currency: string) =>
  amount === null || amount === undefined ? undefined : money(amount, currency);

/** One "old → new" field per supplied key; unsupplied keys are left out. */
function changes(
  input: Record<string, unknown>,
  current: object,
  columns: [key: string, column: string, label: string, format?: (value: never) => string][],
): Field[] {
  const row = current as Record<string, unknown>;
  const show = (value: unknown, format?: (value: never) => string) => {
    if (value === null || value === undefined || value === "") return "Not set";
    if (format) return format(value as never);
    return typeof value === "boolean" ? (value ? "Yes" : "No") : String(value);
  };
  return columns
    .filter(([key]) => input[key] !== undefined)
    .map(([key, column, label, format]) => ({ label, value: `${show(row[column], format)} → ${show(input[key], format)}` }));
}

function requireChange(input: Record<string, unknown>, identifiers: string[]): void {
  if (!Object.entries(input).some(([key, value]) => !identifiers.includes(key) && value !== undefined)) {
    throw new McpActionError("validation_error", "Supply at least one field to change.");
  }
}

function requirePurchaseCurrency(input: { purchaseAmountMinor?: number | null; purchaseCurrency?: string | null }): void {
  if (input.purchaseAmountMinor != null && !input.purchaseCurrency) {
    throw new McpActionError("validation_error", "purchaseCurrency: required with purchaseAmountMinor.");
  }
}

const APPROVAL = " Nothing changes until the user approves it in Spenmate.";
const IDS = " Get ids from getVehicleDetails (vehicle ids also from listVehicles).";
const ODOMETER = " Odometer values are tenths of the vehicle's unit (681.5 km = 6815).";
const NO_LEDGER = " This records the vehicle log only; it does not create a transaction or move money.";

// ── Actions ──────────────────────────────────────────────────────────────

const proposeCreateVehicle = defineMcpAction({
  name: "proposeCreateVehicle",
  description:
    "Propose adding a vehicle (no photo: upload that in Spenmate). purchaseAmountMinor is informational and moves no money." +
    ODOMETER + APPROVAL,
  shape: {
    name: requiredText(120),
    vehicleType,
    fuelType: vehicleFuelType,
    odometerUnit: odometerUnit.default("km"),
    fuelUnit: fuelUnit.default("litre"),
    currentOdometer: odometer.optional(),
    ...vehicleFields,
  },
  check: requirePurchaseCurrency,
  preview: async (_ctx, input, { money }) => ({
    summary: `Add vehicle "${input.name}"`,
    fields: fields(
      ["Name", input.name],
      ["Type", input.vehicleType],
      ["Fuel", input.fuelType],
      ["Make", input.make],
      ["Model", input.model],
      ["Variant", input.variant],
      ["Year", input.manufacturingYear],
      ["Registration", input.registrationNumber],
      ["VIN", input.vin],
      ["Transmission", input.transmission],
      ["Odometer", distance(input.currentOdometer, input.odometerUnit)],
      ["Fuel unit", input.fuelUnit],
      ["Tank capacity", volume(input.tankCapacityMl)],
      ["Purchase date", input.purchaseDate],
      ["Purchase price", optionalMoney(money, input.purchaseAmountMinor, input.purchaseCurrency ?? "INR")],
      ["Notes", input.notes],
    ),
  }),
  execute: async (ctx, input) => ({ vehicleId: unwrap(await createVehicle.execute(ctx, input)).id }),
});

const proposeUpdateVehicle = defineMcpAction({
  name: "proposeUpdateVehicle",
  description:
    "Propose editing a vehicle, or archiving/restoring it with status. Only supplied fields change; null clears an optional field. The photo can't be changed here." +
    IDS + ODOMETER + APPROVAL,
  shape: {
    vehicleId: uuid,
    name: requiredText(120).optional(),
    vehicleType: vehicleType.optional(),
    fuelType: vehicleFuelType.optional(),
    odometerUnit: odometerUnit.optional(),
    fuelUnit: fuelUnit.optional(),
    currentOdometer: odometer.optional(),
    status: z.enum(["active", "archived"]).optional(),
    ...vehicleFields,
  },
  check: (input) => {
    requireChange(input, ["vehicleId"]);
    requirePurchaseCurrency(input);
  },
  preview: async (ctx, input, { money }) => {
    const vehicle = await requireVehicle(ctx, input.vehicleId);
    const unit = input.odometerUnit ?? vehicle.odometer_unit;
    const currency = input.purchaseCurrency ?? vehicle.purchase_currency ?? "INR";
    return {
      summary: `Update vehicle "${vehicle.name}"`,
      fields: changes(input, vehicle, [
        ["name", "name", "Name"],
        ["vehicleType", "vehicle_type", "Type"],
        ["fuelType", "fuel_type", "Fuel"],
        ["make", "make", "Make"],
        ["model", "model", "Model"],
        ["variant", "variant", "Variant"],
        ["manufacturingYear", "manufacturing_year", "Year"],
        ["registrationNumber", "registration_number", "Registration"],
        ["vin", "vin", "VIN"],
        ["transmission", "transmission", "Transmission"],
        ["odometerUnit", "odometer_unit", "Odometer unit"],
        ["currentOdometer", "current_odometer", "Odometer", (value: number) => distance(value, unit)!],
        ["fuelUnit", "fuel_unit", "Fuel unit"],
        ["tankCapacityMl", "tank_capacity_ml", "Tank capacity", (value: number) => volume(value)!],
        ["purchaseDate", "purchase_date", "Purchase date"],
        ["purchaseAmountMinor", "purchase_amount_minor", "Purchase price", (value: number) => money(Number(value), currency)],
        ["purchaseCurrency", "purchase_currency", "Purchase currency"],
        ["status", "status", "Status"],
        ["notes", "notes", "Notes"],
      ]),
    };
  },
  execute: async (ctx, input) => {
    await requireVehicle(ctx, input.vehicleId);
    return { vehicleId: unwrap(await updateVehicle.execute(ctx, input)).id };
  },
});

const proposeDeleteVehicle = defineMcpAction({
  name: "proposeDeleteVehicle",
  description:
    "Propose permanently deleting a vehicle with all its fill-ups, expenses, maintenance records, documents and reminders. Transactions stay in the ledger. To keep the history, use proposeUpdateVehicle with status archived instead." +
    IDS + APPROVAL,
  shape: { vehicleId: uuid },
  destructive: true,
  preview: async (ctx, input) => {
    const vehicle = await requireVehicle(ctx, input.vehicleId);
    const [fillups, expenses, maintenance, documents] = await Promise.all([
      listFuelEntries(ctx, { vehicleId: input.vehicleId }),
      listVehicleExpenses(ctx, input.vehicleId),
      listMaintenanceRecords(ctx, input.vehicleId),
      listVehicleDocuments(ctx, input.vehicleId),
    ]);
    return {
      summary: `Permanently delete vehicle "${vehicle.name}" and its history`,
      fields: fields(
        ["Vehicle", vehicle.name],
        ["Registration", vehicle.registration_number],
        ["Fuel fill-ups deleted", fillups.length],
        ["Expenses deleted", expenses.length],
        ["Maintenance records deleted", maintenance.length],
        ["Documents deleted", documents.length],
        ["Transactions", "Kept in your ledger"],
      ),
    };
  },
  execute: async (ctx, input) => {
    await requireVehicle(ctx, input.vehicleId);
    unwrap(await deleteVehicle.execute(ctx, input));
    return { vehicleId: input.vehicleId };
  },
});

const proposeRecordFuelFillup = defineMcpAction({
  name: "proposeRecordFuelFillup",
  description:
    "Propose recording a fuel fill-up. fuelQuantityMl is millilitres (10.08 L = 10080). fuelType defaults to the vehicle's. transactionId optionally links an existing expense transaction." +
    NO_LEDGER + IDS + ODOMETER + APPROVAL,
  shape: {
    vehicleId: uuid,
    occurredAt: moment,
    odometer,
    fuelQuantityMl: quantityMl,
    currency: currencyCode.default("INR"),
    fuelType: fillFuelType.optional(),
    isFullTank: z.boolean(),
    isMissed: z.boolean().optional().describe("A fill-up before this one was not recorded."),
    excludeDistance: z.boolean().optional(),
    transactionId: uuid.optional(),
    ...fillDetails,
  },
  pin: async (ctx, input) => ({ fuelType: input.fuelType ?? (await requireVehicle(ctx, input.vehicleId)).fuel_type }),
  preview: async (ctx, input, { money }) => {
    const vehicle = await requireVehicle(ctx, input.vehicleId);
    const linked = input.transactionId ? await requireLinkableTransaction(ctx, input.transactionId, input.currency, "spend") : null;
    return {
      summary: `Record a fuel fill-up for "${vehicle.name}"`,
      fields: fields(
        ["Vehicle", vehicle.name],
        ["Date", input.occurredAt],
        ["Odometer", distance(input.odometer, vehicle.odometer_unit)],
        ["Quantity", volume(input.fuelQuantityMl)],
        ["Total cost", optionalMoney(money, input.totalCostMinor, input.currency)],
        ["Price per unit", optionalMoney(money, input.pricePerUnitMinor, input.currency)],
        ["Fuel", input.fuelType ?? vehicle.fuel_type],
        ["Full tank", yesNo(input.isFullTank)],
        ["Missed an earlier fill-up", yesNo(input.isMissed)],
        ["Exclude from distance", yesNo(input.excludeDistance)],
        ["Station", input.stationName],
        ["City", input.city],
        ["Notes", input.notes],
        ["Linked transaction", linked ? `${linked.merchant ?? linked.description ?? "Expense"}, ${money(linked.amount_minor, linked.currency)}` : undefined],
      ),
    };
  },
  execute: async (ctx, input) => {
    const vehicle = await requireVehicle(ctx, input.vehicleId);
    if (input.transactionId) await requireLinkableTransaction(ctx, input.transactionId, input.currency, "spend");
    const row = unwrap(await createFuelEntry.execute(ctx, { ...input, fuelType: input.fuelType ?? vehicle.fuel_type }));
    return { entryId: row.id };
  },
});

const proposeUpdateFuelFillup = defineMcpAction({
  name: "proposeUpdateFuelFillup",
  description:
    "Propose editing a fuel fill-up. Only supplied fields change; null clears an optional field. A linked transaction is never edited." +
    IDS + ODOMETER + APPROVAL,
  shape: {
    vehicleId: uuid,
    entryId: uuid,
    occurredAt: moment.optional(),
    odometer: odometer.optional(),
    fuelQuantityMl: quantityMl.optional(),
    currency: currencyCode.optional(),
    fuelType: fillFuelType.optional(),
    isFullTank: z.boolean().optional(),
    isMissed: z.boolean().optional(),
    excludeDistance: z.boolean().optional(),
    ...fillDetails,
  },
  refs: { entryId: "vehicle_fuel_entries" },
  check: (input) => requireChange(input, ["vehicleId", "entryId"]),
  preview: async (ctx, input, { money }) => {
    const vehicle = await requireVehicle(ctx, input.vehicleId);
    const entry = await requireFillup(ctx, input.vehicleId, input.entryId);
    const currency = input.currency ?? entry.currency;
    const amount = (value: number) => money(Number(value), currency);
    return {
      summary: `Update the ${entry.occurred_at.slice(0, 10)} fuel fill-up for "${vehicle.name}"`,
      fields: [
        ...changes(input, entry, [
          ["occurredAt", "occurred_at", "Date"],
          ["odometer", "odometer", "Odometer", (value: number) => distance(value, vehicle.odometer_unit)!],
          ["fuelQuantityMl", "fuel_quantity_ml", "Quantity", (value: number) => volume(value)!],
          ["totalCostMinor", "total_cost_minor", "Total cost", amount],
          ["pricePerUnitMinor", "price_per_unit_minor", "Price per unit", amount],
          ["currency", "currency", "Currency"],
          ["fuelType", "fuel_type", "Fuel"],
          ["isFullTank", "is_full_tank", "Full tank"],
          ["isMissed", "is_missed", "Missed an earlier fill-up"],
          ["excludeDistance", "exclude_distance", "Exclude from distance"],
          ["stationName", "station_name", "Station"],
          ["city", "city", "City"],
          ["latitude", "latitude", "Latitude"],
          ["longitude", "longitude", "Longitude"],
          ["notes", "notes", "Notes"],
        ]),
        ...fields(["Linked transaction", entry.transaction_id ? "Not changed by this edit" : undefined]),
      ],
    };
  },
  execute: async (ctx, input) => {
    await requireFillup(ctx, input.vehicleId, input.entryId);
    return { entryId: unwrap(await updateFuelEntry.execute(ctx, input)).id };
  },
});

const proposeDeleteFuelFillup = defineMcpAction({
  name: "proposeDeleteFuelFillup",
  description: "Propose permanently deleting a fuel fill-up. A linked transaction stays in the ledger." + IDS + APPROVAL,
  shape: { vehicleId: uuid, entryId: uuid },
  destructive: true,
  refs: { entryId: "vehicle_fuel_entries" },
  preview: async (ctx, input, { money }) => {
    const vehicle = await requireVehicle(ctx, input.vehicleId);
    const entry = await requireFillup(ctx, input.vehicleId, input.entryId);
    return {
      summary: `Delete the ${entry.occurred_at.slice(0, 10)} fuel fill-up for "${vehicle.name}"`,
      fields: fields(
        ["Vehicle", vehicle.name],
        ["Date", entry.occurred_at.slice(0, 10)],
        ["Odometer", distance(entry.odometer, vehicle.odometer_unit)],
        ["Quantity", volume(entry.fuel_quantity_ml)],
        ["Total cost", optionalMoney(money, entry.total_cost_minor, entry.currency)],
        ["Station", entry.station_name],
        ["Linked transaction", entry.transaction_id ? "Kept in your ledger" : undefined],
      ),
    };
  },
  execute: async (ctx, input) => {
    await requireFillup(ctx, input.vehicleId, input.entryId);
    unwrap(await deleteFuelEntry.execute(ctx, { entryId: input.entryId }));
    return { entryId: input.entryId };
  },
});

const proposeRecordVehicleExpense = defineMcpAction({
  name: "proposeRecordVehicleExpense",
  description:
    "Propose recording a non-fuel vehicle expense (use proposeRecordFuelFillup for fuel). transactionId optionally links an existing expense transaction." +
    NO_LEDGER + IDS + ODOMETER + APPROVAL,
  shape: {
    vehicleId: uuid,
    occurredAt: moment,
    amountMinor: positiveMinorUnits,
    currency: currencyCode.default("INR"),
    expenseCategory,
    description: text(500).nullable().optional(),
    vendor: text(200).nullable().optional(),
    odometer: odometer.nullable().optional(),
    notes: text(2000).nullable().optional(),
    transactionId: uuid.optional(),
  },
  preview: async (ctx, input, { money }) => {
    const vehicle = await requireVehicle(ctx, input.vehicleId);
    const linked = input.transactionId ? await requireLinkableTransaction(ctx, input.transactionId, input.currency, "spend") : null;
    return {
      summary: `Record a ${input.expenseCategory} expense for "${vehicle.name}"`,
      fields: fields(
        ["Vehicle", vehicle.name],
        ["Date", input.occurredAt],
        ["Amount", money(input.amountMinor, input.currency)],
        ["Category", input.expenseCategory],
        ["Description", input.description],
        ["Vendor", input.vendor],
        ["Odometer", distance(input.odometer, vehicle.odometer_unit)],
        ["Notes", input.notes],
        ["Linked transaction", linked ? `${linked.merchant ?? linked.description ?? "Expense"}, ${money(linked.amount_minor, linked.currency)}` : undefined],
      ),
    };
  },
  execute: async (ctx, input) => {
    await requireVehicle(ctx, input.vehicleId);
    if (input.transactionId) await requireLinkableTransaction(ctx, input.transactionId, input.currency, "spend");
    return { expenseId: unwrap(await createVehicleExpense.execute(ctx, input)).id };
  },
});

const proposeDeleteVehicleExpense = defineMcpAction({
  name: "proposeDeleteVehicleExpense",
  description: "Propose permanently deleting a vehicle expense. A linked transaction stays in the ledger." + IDS + APPROVAL,
  shape: { vehicleId: uuid, expenseId: uuid },
  destructive: true,
  refs: { expenseId: "vehicle_expenses" },
  preview: async (ctx, input, { money }) => {
    const vehicle = await requireVehicle(ctx, input.vehicleId);
    const expense = await requireExpense(ctx, input.vehicleId, input.expenseId);
    return {
      summary: `Delete a ${expense.expense_category} expense for "${vehicle.name}"`,
      fields: fields(
        ["Vehicle", vehicle.name],
        ["Date", expense.occurred_at.slice(0, 10)],
        ["Amount", money(expense.amount_minor, expense.currency)],
        ["Category", expense.expense_category],
        ["Description", expense.description],
        ["Vendor", expense.vendor],
        ["Linked transaction", expense.transaction_id ? "Kept in your ledger" : undefined],
      ),
    };
  },
  execute: async (ctx, input) => {
    await requireExpense(ctx, input.vehicleId, input.expenseId);
    unwrap(await deleteVehicleExpense.execute(ctx, { expenseId: input.expenseId }));
    return { expenseId: input.expenseId };
  },
});

const proposeRecordMaintenance = defineMcpAction({
  name: "proposeRecordMaintenance",
  description:
    "Propose recording a completed or upcoming maintenance item. nextDueDate or nextDueOdometer also creates a reminder. costMinor is a note on the record and is not added to vehicle spend totals." +
    NO_LEDGER + IDS + ODOMETER + APPROVAL,
  shape: {
    vehicleId: uuid,
    title: requiredText(200),
    maintenanceCategory,
    servicedAt: moment.nullable().optional(),
    odometer: odometer.nullable().optional(),
    costMinor: positiveMinorUnits.nullable().optional(),
    currency: currencyCode.nullable().optional(),
    vendor: text(200).nullable().optional(),
    notes: text(2000).nullable().optional(),
    nextDueDate: day.nullable().optional(),
    nextDueOdometer: odometer.positive().nullable().optional(),
    recurrenceMonths: z.number().int().positive().max(MAX_INT).nullable().optional(),
    recurrenceKm: z.number().int().positive().max(MAX_INT).nullable().optional().describe("Whole kilometres."),
    status: z.enum(["completed", "upcoming", "overdue"]).default("completed"),
    transactionId: uuid.optional(),
  },
  preview: async (ctx, input, { money }) => {
    const vehicle = await requireVehicle(ctx, input.vehicleId);
    const currency = input.currency ?? "INR";
    const linked = input.transactionId
      ? await requireLinkableTransaction(ctx, input.transactionId, input.costMinor != null ? currency : null, "maintenance")
      : null;
    return {
      summary: `Record maintenance "${input.title}" for "${vehicle.name}"`,
      fields: fields(
        ["Vehicle", vehicle.name],
        ["Title", input.title],
        ["Category", input.maintenanceCategory],
        ["Status", input.status],
        ["Serviced", input.servicedAt],
        ["Odometer", distance(input.odometer, vehicle.odometer_unit)],
        ["Cost", optionalMoney(money, input.costMinor, currency)],
        ["Vendor", input.vendor],
        ["Next due date", input.nextDueDate],
        ["Next due odometer", distance(input.nextDueOdometer, vehicle.odometer_unit)],
        ["Repeats every", input.recurrenceMonths ? `${input.recurrenceMonths} months` : undefined],
        ["Repeats every", input.recurrenceKm ? `${input.recurrenceKm} km` : undefined],
        ["Notes", input.notes],
        ["Linked transaction", linked ? `${linked.merchant ?? linked.description ?? "Expense"}, ${money(linked.amount_minor, linked.currency)}` : undefined],
      ),
    };
  },
  execute: async (ctx, input) => {
    await requireVehicle(ctx, input.vehicleId);
    const currency = input.costMinor != null ? (input.currency ?? "INR") : (input.currency ?? null);
    if (input.transactionId) {
      await requireLinkableTransaction(ctx, input.transactionId, input.costMinor != null ? currency : null, "maintenance");
    }
    return { recordId: unwrap(await createMaintenanceRecord.execute(ctx, { ...input, currency })).id };
  },
});

const proposeDeleteMaintenance = defineMcpAction({
  name: "proposeDeleteMaintenance",
  description:
    "Propose permanently deleting a maintenance record. Its reminder is not removed; dismiss it with proposeDismissVehicleReminder. A linked transaction stays in the ledger." +
    IDS + APPROVAL,
  shape: { vehicleId: uuid, recordId: uuid },
  destructive: true,
  refs: { recordId: "vehicle_maintenance_records" },
  preview: async (ctx, input, { money }) => {
    const vehicle = await requireVehicle(ctx, input.vehicleId);
    const record = await requireMaintenance(ctx, input.vehicleId, input.recordId);
    return {
      summary: `Delete maintenance "${record.title}" for "${vehicle.name}"`,
      fields: fields(
        ["Vehicle", vehicle.name],
        ["Title", record.title],
        ["Serviced", record.serviced_at?.slice(0, 10)],
        ["Cost", optionalMoney(money, record.cost_minor, record.currency ?? "INR")],
        ["Next due date", record.next_due_date],
        ["Reminders", "Not removed"],
      ),
    };
  },
  execute: async (ctx, input) => {
    await requireMaintenance(ctx, input.vehicleId, input.recordId);
    unwrap(await deleteMaintenanceRecord.execute(ctx, { recordId: input.recordId }));
    return { recordId: input.recordId };
  },
});

const proposeDeleteVehicleDocument = defineMcpAction({
  name: "proposeDeleteVehicleDocument",
  description:
    "Propose permanently deleting a vehicle document record. Its reminders are not removed; dismiss them with proposeDismissVehicleReminder. Documents can only be added in Spenmate." +
    IDS + APPROVAL,
  shape: { vehicleId: uuid, documentId: uuid },
  destructive: true,
  refs: { documentId: "vehicle_documents" },
  preview: async (ctx, input) => {
    const vehicle = await requireVehicle(ctx, input.vehicleId);
    const document = await requireDocument(ctx, input.vehicleId, input.documentId);
    return {
      summary: `Delete document "${document.title}" for "${vehicle.name}"`,
      fields: fields(
        ["Vehicle", vehicle.name],
        ["Document", document.title],
        ["Type", document.document_type],
        ["Issuer", document.issuer],
        ["Expiry date", document.expiry_date],
        ["Reminders", "Not removed"],
      ),
    };
  },
  execute: async (ctx, input) => {
    await requireDocument(ctx, input.vehicleId, input.documentId);
    unwrap(await deleteVehicleDocument.execute(ctx, { documentId: input.documentId }));
    return { documentId: input.documentId };
  },
});

const proposeDismissVehicleReminder = defineMcpAction({
  name: "proposeDismissVehicleReminder",
  description: "Propose dismissing a vehicle reminder so it no longer shows. The source record is not changed." + IDS + APPROVAL,
  shape: { vehicleId: uuid, reminderId: uuid },
  refs: { reminderId: "vehicle_reminders" },
  preview: async (ctx, input) => {
    const vehicle = await requireVehicle(ctx, input.vehicleId);
    const reminder = await requireReminder(ctx, input.vehicleId, input.reminderId);
    if (reminder.is_dismissed) throw new McpActionError("already_dismissed", "That reminder is already dismissed.");
    return {
      summary: `Dismiss reminder "${reminder.title}" for "${vehicle.name}"`,
      fields: fields(
        ["Vehicle", vehicle.name],
        ["Reminder", reminder.title],
        ["Due date", reminder.due_date],
        ["Due odometer", distance(reminder.due_odometer, vehicle.odometer_unit)],
      ),
    };
  },
  execute: async (ctx, input) => {
    await requireReminder(ctx, input.vehicleId, input.reminderId);
    unwrap(await dismissVehicleReminder.execute(ctx, { reminderId: input.reminderId }));
    return { reminderId: input.reminderId };
  },
});

export const vehicleActions: AnyMcpAction[] = [
  proposeCreateVehicle,
  proposeUpdateVehicle,
  proposeDeleteVehicle,
  proposeRecordFuelFillup,
  proposeUpdateFuelFillup,
  proposeDeleteFuelFillup,
  proposeRecordVehicleExpense,
  proposeDeleteVehicleExpense,
  proposeRecordMaintenance,
  proposeDeleteMaintenance,
  proposeDeleteVehicleDocument,
  proposeDismissVehicleReminder,
];
