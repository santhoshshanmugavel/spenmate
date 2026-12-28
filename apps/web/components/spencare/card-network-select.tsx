"use client";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { CARD_NETWORKS, CARD_NETWORK_META } from "@spencare/domain-core";

export interface CardNetworkSelectProps {
  id: string;
  value: string | null | undefined;
  onChange: (value: string) => void;
  required?: boolean;
  disabled?: boolean;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}

/**
 * Card payment network selector. Renders owner-approved networks in a fixed
 * order with their full display names.
 *
 * "Other / Regional" is intentionally last — it is the escape hatch when
 * the network is known but not in the list, or is a regional-only scheme.
 */
export function CardNetworkSelect({
  id,
  value,
  onChange,
  required,
  disabled,
  "aria-invalid": ariaInvalid,
  "aria-describedby": ariaDescribedby,
}: CardNetworkSelectProps) {
  return (
    <Select
      value={value ?? ""}
      onValueChange={onChange}
      disabled={disabled}
      required={required}
    >
      <SelectTrigger
        id={id}
        aria-required={required}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedby}
      >
        <SelectValue placeholder="Select network…" />
      </SelectTrigger>
      <SelectContent>
        {CARD_NETWORKS.map(network => (
          <SelectItem key={network} value={network}>
            {CARD_NETWORK_META[network].label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
