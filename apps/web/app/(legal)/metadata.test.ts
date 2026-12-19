import { describe, expect, it } from "vitest";
import { metadata as legalLayout } from "./layout";
import { metadata as privacy } from "./privacy-policy/page";
import { metadata as terms } from "./terms/page";

describe("legal page metadata", () => {
  it("canonicalizes public legal pages on the marketing apex", () => {
    expect(legalLayout.metadataBase?.toString()).toBe("https://spenmate.com/");
    expect(privacy.alternates?.canonical).toBe("/privacy-policy");
    expect(terms.alternates?.canonical).toBe("/terms");
  });
});
