import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * Shared label+input+error wiring for every Auth/Settings form
 * (accessibility-requirements.md §9: error text associated via
 * aria-describedby, aria-invalid set programmatically -- not indicated by
 * color alone). The child input is responsible for `id`, `aria-invalid`,
 * and `aria-describedby={error ? errorId(id) : undefined}` -- this
 * component only renders the label/error chrome consistently.
 */

export function errorId(fieldId: string): string {
  return `${fieldId}-error`;
}

export function hintId(fieldId: string): string {
  return `${fieldId}-hint`;
}

export interface FormFieldProps {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  className?: string;
  /**
   * Shows a decorative, aria-hidden asterisk next to (not inside) the
   * `<Label>` itself -- the asterisk is a sibling, not a label child, so the
   * label's own accessible name/textContent stays exactly `label` for every
   * existing `getByLabelText`/`toHaveAccessibleName` assertion. The actual
   * "required" semantics for assistive tech belong on the input itself via
   * `required`/`aria-required`, which callers set directly; this prop is
   * only the visible indicator.
   */
  required?: boolean;
  children: ReactNode;
}

export function FormField({ id, label, error, hint, className, required, children }: FormFieldProps) {
  return (
    <div className={cn("space-y-1.5", className)}>
      {required ? (
        <span className="flex items-center gap-1">
          <Label htmlFor={id}>{label}</Label>
          <span aria-hidden="true" className="text-destructive">*</span>
        </span>
      ) : (
        <Label htmlFor={id}>{label}</Label>
      )}
      {children}
      {hint && !error ? <p id={hintId(id)} className="text-xs text-muted-foreground">{hint}</p> : null}
      {error ? (
        <p id={errorId(id)} className="text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
