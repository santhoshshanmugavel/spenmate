"use client";

import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { cn } from "@/lib/utils";
import { MerchantIdentity } from "./merchant-identity";

export interface MerchantIdentityValue {
  merchantId: string | null;
  rawText: string;
}

interface MerchantSearchResult {
  id: string;
  canonical_name: string;
  entity_type: string;
  verification_status: string;
  logo_url: string | null;
  website_domain?: string | null;
}

interface MerchantIdentityFieldProps {
  value: MerchantIdentityValue;
  onChange: (v: MerchantIdentityValue) => void;
  /** Called when user selects "Create <name>" or a Logo.dev candidate. */
  onCreateMerchant?: (name: string, domain?: string | null) => Promise<{ id: string; canonical_name: string; logo_url?: string | null }>;
  placeholder?: string;
  disabled?: boolean;
  error?: string;
  id?: string;
  /** Pre-fetched logo URL for the currently accepted merchant (shows before user searches). */
  initialLogoUrl?: string | null;
  /** Lucide icon name from the form's currently selected category — used as fallback when no logo. */
  categoryIconName?: string | null;
}

/**
 * Autocomplete input bound to the merchant registry.
 * Returns { merchantId, rawText } where rawText always reflects what the
 * user typed/selected (used for the existing merchant text column) and
 * merchantId links to the canonical merchant record (null = free text).
 */
export function MerchantIdentityField({
  value,
  onChange,
  onCreateMerchant,
  placeholder = "e.g. Swiggy, Amazon",
  disabled = false,
  error,
  id,
  initialLogoUrl,
  categoryIconName,
}: MerchantIdentityFieldProps) {
  const [open, setOpen] = useState(false);
  const [inputText, setInputText] = useState(value.rawText);
  const [acceptedName, setAcceptedName] = useState<string | null>(
    value.merchantId ? value.rawText : null,
  );
  // Logo URL for the accepted chip: set by accept() when user picks from search,
  // or falls back to initialLogoUrl (pre-fetched for the already-linked merchant).
  const [acceptedLogo, setAcceptedLogo] = useState<{ merchantId: string; url: string | null } | null>(null);
  const [initialIdentity] = useState(() => ({ merchantId: value.merchantId, rawText: value.rawText }));
  const acceptedLogoUrl = acceptedLogo?.merchantId === value.merchantId
    ? acceptedLogo.url
    : value.merchantId === initialIdentity.merchantId ? initialLogoUrl ?? null : null;
  const showInitialPreview = !value.merchantId
    && inputText === initialIdentity.rawText && !!inputText.trim();
  const [suggestions, setSuggestions] = useState<MerchantSearchResult[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);

  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listboxId = useId();

  // Adjust before rendering when the parent resets the form, not in an effect
  // that would briefly show the previous merchant's chip.
  const [previousValue, setPreviousValue] = useState(value);
  if (value.rawText !== previousValue.rawText || value.merchantId !== previousValue.merchantId) {
    setPreviousValue(value);
    setInputText(value.rawText);
    setAcceptedName(value.merchantId ? value.rawText : null);
  }

  // Cancel pending debounce on unmount to prevent setState-after-unmount
  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current);
    };
  }, []);

  const isAccepted = !!value.merchantId && !!acceptedName;
  const showCreate =
    !loading &&
    !isAccepted &&
    inputText.trim().length > 1 &&
    suggestions.length === 0 &&
    !!onCreateMerchant;
  const totalOptions = suggestions.length + (showCreate ? 1 : 0);

  function triggerSearch(q: string) {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    if (!q.trim()) {
      setSuggestions([]);
      setLoading(false);
      setOpen(false);
      return;
    }
    setLoading(true);
    timeoutRef.current = setTimeout(async () => {
      try {
        const res = await fetch(
          `/api/merchants/search?q=${encodeURIComponent(q)}&limit=8`,
        );
        if (res.ok) {
          const data = (await res.json()) as { merchants: MerchantSearchResult[] };
          setSuggestions(data.merchants ?? []);
          if ((data.merchants?.length ?? 0) > 0 || q.trim().length > 1) setOpen(true);
        }
      } catch {
        setSuggestions([]);
      } finally {
        setLoading(false);
      }
    }, 200);
  }

  function handleChange(e: React.ChangeEvent<HTMLInputElement>) {
    const v = e.target.value;
    setInputText(v);
    // Editing after accept → override: unlink the merchantId
    setAcceptedName(null);
    onChange({ merchantId: null, rawText: v });
    setActiveIndex(-1);
    if (v.trim()) {
      triggerSearch(v);
    } else {
      setSuggestions([]);
      setLoading(false);
      setOpen(false);
    }
  }

  async function accept(m: MerchantSearchResult) {
    // Logo.dev candidate: create the merchant in DB first (attaches domain → logo)
    if (m.id.startsWith("logodev:") && m.website_domain && onCreateMerchant) {
      setCreating(true);
      setOpen(false);
      setSuggestions([]);
      setActiveIndex(-1);
      try {
        const created = await onCreateMerchant(m.canonical_name, m.website_domain);
        setInputText(created.canonical_name);
        setAcceptedName(created.canonical_name);
        setAcceptedLogo({ merchantId: created.id, url: created.logo_url ?? m.logo_url });
        onChange({ merchantId: created.id, rawText: created.canonical_name });
      } catch {
        // keep raw text
      } finally {
        setCreating(false);
      }
      return;
    }
    setInputText(m.canonical_name);
    setAcceptedName(m.canonical_name);
    setAcceptedLogo({ merchantId: m.id, url: m.logo_url });
    setSuggestions([]);
    setActiveIndex(-1);
    setOpen(false);
    onChange({ merchantId: m.id, rawText: m.canonical_name });
  }

  async function handleCreate() {
    const name = inputText.trim();
    if (!name || !onCreateMerchant) return;
    setCreating(true);
    setOpen(false);
    try {
      const created = await onCreateMerchant(name);
      setInputText(created.canonical_name);
      setAcceptedName(created.canonical_name);
      setAcceptedLogo({ merchantId: created.id, url: created.logo_url ?? null });
      onChange({ merchantId: created.id, rawText: created.canonical_name });
    } catch {
      // keep raw text; user can still submit with it
    } finally {
      setCreating(false);
    }
  }

  function handleClear() {
    setInputText("");
    setAcceptedName(null);
    setAcceptedLogo(null);
    setSuggestions([]);
    setOpen(false);
    setActiveIndex(-1);
    onChange({ merchantId: null, rawText: "" });
    inputRef.current?.focus();
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        if (!open && inputText.trim()) { setOpen(true); return; }
        setActiveIndex((i) => Math.min(i + 1, totalOptions - 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        setActiveIndex((i) => Math.max(i - 1, 0));
        break;
      case "Enter":
        if (!open) break;
        e.preventDefault();
        if (activeIndex >= 0 && activeIndex < suggestions.length) {
          void accept(suggestions[activeIndex]!);
        } else if (showCreate && activeIndex === suggestions.length) {
          void handleCreate();
        }
        break;
      case "Escape":
        setOpen(false);
        setActiveIndex(-1);
        break;
    }
  }

  const activeDescendant =
    activeIndex >= 0 && activeIndex < suggestions.length
      ? `${listboxId}-opt-${activeIndex}`
      : showCreate && activeIndex === suggestions.length
        ? `${listboxId}-create`
        : undefined;

  return (
    <div className="relative w-full">
      <PopoverPrimitive.Root open={open && !disabled} onOpenChange={setOpen}>
        <PopoverPrimitive.Anchor asChild>
          <div className="relative">
            {isAccepted ? (
              /* ── Accepted state: avatar chip with clear button ── */
              <div
                className={cn(
                  "flex min-h-[44px] w-full items-center gap-2 rounded-md border border-input bg-muted px-3 py-2 text-sm",
                  disabled && "cursor-not-allowed opacity-50",
                )}
              >
                <MerchantIdentity canonicalName={acceptedName} logoUrl={acceptedLogoUrl} categoryIconName={categoryIconName} size="sm" />
                <span className="flex-1 truncate font-medium">{acceptedName}</span>
                {!disabled && (
                  <button
                    type="button"
                    onClick={handleClear}
                    aria-label="Clear merchant"
                    className="ml-auto flex-shrink-0 rounded p-0.5 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <X className="h-3.5 w-3.5 text-muted-foreground" />
                  </button>
                )}
              </div>
            ) : (
              /* ── Default state: text input ── */
              <>
                {showInitialPreview ? (
                  <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2">
                    <MerchantIdentity canonicalName={inputText} logoUrl={initialLogoUrl} size="sm" />
                  </span>
                ) : null}
                <input
                ref={inputRef}
                id={id}
                type="text"
                role="combobox"
                aria-expanded={open}
                aria-controls={listboxId}
                aria-activedescendant={activeDescendant}
                aria-autocomplete="list"
                aria-invalid={!!error}
                autoComplete="off"
                spellCheck={false}
                className={cn(
                  "flex min-h-[44px] w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
                  error && "border-destructive focus-visible:ring-destructive",
                  creating && "opacity-60",
                  showInitialPreview && "pl-12",
                )}
                placeholder={placeholder}
                value={inputText}
                onChange={handleChange}
                onKeyDown={handleKeyDown}
                onFocus={() => {
                  if (inputText.trim() && suggestions.length > 0) setOpen(true);
                }}
                disabled={disabled || creating}
                />
              </>
            )}
            {/* Loading spinner */}
            {loading && (
              <div className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2">
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              </div>
            )}
          </div>
        </PopoverPrimitive.Anchor>

        <PopoverPrimitive.Portal>
          <PopoverPrimitive.Content
            side="bottom"
            align="start"
            sideOffset={4}
            avoidCollisions
            className="z-50 w-[var(--radix-popover-trigger-width)] overflow-hidden rounded-md border bg-popover p-0 text-popover-foreground shadow-md animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95"
            onOpenAutoFocus={(e) => e.preventDefault()}
            onInteractOutside={() => { setOpen(false); setActiveIndex(-1); }}
          >
            <ul
              id={listboxId}
              role="listbox"
              aria-label="Merchant suggestions"
              className="max-h-56 overflow-y-auto py-1"
            >
              {suggestions.map((m, i) => (
                <li
                  key={m.id}
                  id={`${listboxId}-opt-${i}`}
                  role="option"
                  aria-selected={i === activeIndex}
                  className={cn(
                    "flex min-h-[44px] cursor-pointer select-none items-center gap-2.5 px-3 py-2 text-sm",
                    i === activeIndex
                      ? "bg-accent text-accent-foreground"
                      : "hover:bg-accent/50",
                  )}
                  /* Use mousedown to prevent input blur before the click registers */
                  onMouseDown={(e) => { e.preventDefault(); void accept(m); }}
                  onMouseEnter={() => setActiveIndex(i)}
                >
                  <MerchantIdentity canonicalName={m.canonical_name} logoUrl={m.logo_url} size="sm" />
                  <span className="flex-1 font-medium">{m.canonical_name}</span>
                  <span className="text-xs capitalize text-muted-foreground">{m.entity_type}</span>
                </li>
              ))}

              {showCreate && (
                <li
                  id={`${listboxId}-create`}
                  role="option"
                  aria-selected={activeIndex === suggestions.length}
                  className={cn(
                    "flex min-h-[44px] cursor-pointer select-none items-center gap-2 px-3 py-2 text-sm",
                    activeIndex === suggestions.length
                      ? "bg-accent text-accent-foreground"
                      : "hover:bg-accent/50",
                  )}
                  onMouseDown={(e) => { e.preventDefault(); void handleCreate(); }}
                  onMouseEnter={() => setActiveIndex(suggestions.length)}
                >
                  <span className="text-muted-foreground">+</span>
                  <span>
                    Create{" "}
                    <strong>&ldquo;{inputText.trim()}&rdquo;</strong>
                  </span>
                </li>
              )}

              {!loading && !showCreate && suggestions.length === 0 && inputText.trim().length > 1 && (
                <li className="px-3 py-3 text-sm text-muted-foreground" role="presentation">
                  No matches found
                </li>
              )}
            </ul>

            {/* Screen reader live region */}
            <div aria-live="polite" aria-atomic="true" className="sr-only">
              {open && suggestions.length > 0
                ? `${suggestions.length} merchant suggestion${suggestions.length > 1 ? "s" : ""}. Use arrow keys to navigate.`
                : open && showCreate
                  ? `No existing merchants. Press Enter to create "${inputText.trim()}".`
                  : ""}
            </div>

            {/* Logo.dev attribution — required by community plan */}
            {suggestions.length > 0 && (
              <div className="border-t px-3 py-1.5 text-right text-xs text-muted-foreground">
                Logos by{" "}
                <a
                  href="https://logo.dev"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline underline-offset-2 hover:text-foreground"
                  tabIndex={-1}
                >
                  Logo.dev
                </a>
              </div>
            )}
          </PopoverPrimitive.Content>
        </PopoverPrimitive.Portal>
      </PopoverPrimitive.Root>
    </div>
  );
}
