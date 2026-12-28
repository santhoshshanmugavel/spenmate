"use client";

import React, { useRef, useState, useEffect, useCallback, forwardRef, useImperativeHandle, type KeyboardEvent } from "react";
import { Building2, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import type { InstitutionResult } from "@/app/api/institutions/search/route";

export interface InstitutionPickerProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  onLogoUrl?: (logoUrl: string | null) => void;
  required?: boolean;
  disabled?: boolean;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
  "aria-labelledby"?: string;
  placeholder?: string;
}

/** Debounce helper — returns undefined on unmount. */
function useDebounce<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(id);
  }, [value, delay]);
  return debounced;
}

function InstitutionLogo({ logoUrl, name }: { logoUrl: string | null; name: string }) {
  const [failed, setFailed] = useState(false);
  if (!logoUrl || failed) {
    return (
      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted">
        <Building2 className="size-3 text-muted-foreground" aria-hidden />
      </span>
    );
  }
  return (
    <img
      src={logoUrl}
      alt=""
      aria-hidden
      className="size-6 shrink-0 rounded-full object-contain"
      onError={() => setFailed(true)}
    />
  );
}

export interface InstitutionPickerHandle {
  focus: () => void;
}

/**
 * Autocomplete institution picker with Logo.dev logo resolution.
 *
 * Always allows free text — if no suggestion is selected, the typed string
 * becomes the institution value. This is intentional: manual entry is
 * the guaranteed path when the directory doesn't cover the user's institution.
 *
 * Supports `ref` forwarding for focus management on validation errors
 * (same pattern as `<Input ref={...} />`).
 */
export const InstitutionPicker = forwardRef<InstitutionPickerHandle, InstitutionPickerProps>(function InstitutionPickerInner({
  id,
  value,
  onChange,
  onLogoUrl,
  required,
  disabled,
  placeholder = "e.g. HDFC Bank, SBI, Axis Bank",
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedby,
  "aria-labelledby": ariaLabelledby,
}: InstitutionPickerProps, ref: React.Ref<InstitutionPickerHandle>) {
  const [results, setResults] = useState<InstitutionResult[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [selectedLogoUrl, setSelectedLogoUrl] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useImperativeHandle(ref, () => ({ focus: () => inputRef.current?.focus() }), []);

  const debouncedValue = useDebounce(value, 220);

  // Fetch suggestions when query changes
  useEffect(() => {
    if (debouncedValue.trim().length < 1) {
      setResults([]);
      setOpen(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    fetch(`/api/institutions/search?q=${encodeURIComponent(debouncedValue)}&limit=8`)
      .then(r => r.json())
      .then((json: { results?: InstitutionResult[] }) => {
        if (cancelled) return;
        setResults(json.results ?? []);
        setOpen((json.results ?? []).length > 0);
        setActiveIndex(-1);
        setLoading(false);
      })
      .catch(() => { if (!cancelled) { setLoading(false); } });
    return () => { cancelled = true; };
  }, [debouncedValue]);

  // Close on outside click
  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, []);

  const selectResult = useCallback((result: InstitutionResult) => {
    onChange(result.name);
    const logoUrl = result.logoUrl ?? null;
    setSelectedLogoUrl(logoUrl);
    onLogoUrl?.(logoUrl);
    setOpen(false);
    setActiveIndex(-1);
    inputRef.current?.focus();
  }, [onChange, onLogoUrl]);

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (!open || results.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex(i => Math.min(i + 1, results.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex(i => Math.max(i - 1, -1));
    } else if (e.key === "Enter" && activeIndex >= 0) {
      e.preventDefault();
      selectResult(results[activeIndex]!);
    } else if (e.key === "Escape") {
      setOpen(false);
      setActiveIndex(-1);
    }
  }

  function handleClear() {
    onChange("");
    setSelectedLogoUrl(null);
    onLogoUrl?.(null);
    setResults([]);
    setOpen(false);
    inputRef.current?.focus();
  }

  const listboxId = `${id}-listbox`;
  const activeDescendantId = activeIndex >= 0 ? `${id}-option-${activeIndex}` : undefined;

  return (
    <div ref={containerRef} className="relative">
      <div className="relative flex items-center">
        {/* Leading logo when an institution is matched */}
        {selectedLogoUrl && (
          <span className="pointer-events-none absolute left-3 flex items-center">
            <img
              src={selectedLogoUrl}
              alt=""
              aria-hidden
              className="size-5 rounded-full object-contain"
              onError={() => setSelectedLogoUrl(null)}
            />
          </span>
        )}
        <Input
          ref={inputRef}
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-activedescendant={activeDescendantId}
          aria-autocomplete="list"
          autoComplete="off"
          required={required}
          aria-required={required}
          disabled={disabled}
          aria-invalid={ariaInvalid}
          aria-describedby={ariaDescribedby}
          aria-labelledby={ariaLabelledby}
          placeholder={placeholder}
          value={value}
          onChange={e => {
            onChange(e.target.value);
            // Clear logo when user resumes typing after a selection
            if (selectedLogoUrl) {
              setSelectedLogoUrl(null);
              onLogoUrl?.(null);
            }
          }}
          onKeyDown={handleKeyDown}
          onFocus={() => { if (results.length > 0) setOpen(true); }}
          className={cn("pr-8", selectedLogoUrl && "pl-10")}
        />
        {value && !disabled && (
          <button
            type="button"
            aria-label="Clear institution"
            onClick={handleClear}
            className="absolute right-2 flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            tabIndex={-1}
          >
            <X className="size-3" aria-hidden />
          </button>
        )}
      </div>

      {open && results.length > 0 && (
        <ul
          ref={listRef}
          id={listboxId}
          role="listbox"
          aria-label="Institution suggestions"
          className="absolute z-50 mt-1 max-h-60 w-full overflow-auto rounded-md border border-border bg-popover py-1 shadow-md"
        >
          {results.map((result, idx) => (
            <li
              key={result.id}
              id={`${id}-option-${idx}`}
              role="option"
              aria-selected={activeIndex === idx}
              className={cn(
                "flex cursor-pointer items-center gap-3 px-3 py-2 text-sm",
                activeIndex === idx ? "bg-accent text-accent-foreground" : "hover:bg-accent/50",
              )}
              onMouseDown={e => { e.preventDefault(); selectResult(result); }}
              onMouseEnter={() => setActiveIndex(idx)}
            >
              <InstitutionLogo logoUrl={result.logoUrl} name={result.name} />
              <div className="min-w-0 flex-1">
                <span className="block truncate font-medium">{result.name}</span>
                {result.verified && (
                  <span className="block truncate text-xs text-muted-foreground capitalize">
                    {result.country} · {result.type}
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
});
