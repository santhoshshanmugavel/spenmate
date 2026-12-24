import { describe, expect, it } from "vitest";
import { FOCUS_RING } from "./focus";
import { cn } from "./utils";

describe("FOCUS_RING", () => {
  it("survives cn()/tailwind-merge with every outline component intact", () => {
    const merged = cn(FOCUS_RING, "rounded-lg");
    expect(merged).toContain("focus-visible:outline-solid");
    expect(merged).toContain("focus-visible:outline-2");
    expect(merged).toContain("focus-visible:outline-transparent");
    expect(merged).toContain("focus-visible:ring-2");
    expect(merged).toContain("focus-visible:ring-ring");
  });

  it("documents why a bare outline utility cannot be used", () => {
    // tailwind-merge collapses bare `outline` into `outline-2`; this is the
    // exact defect FOCUS_RING avoids by using `outline-solid`.
    expect(cn("focus-visible:outline", "focus-visible:outline-2")).toBe(
      "focus-visible:outline-2",
    );
  });
});
