import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";

const mockRedirect = vi.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT:${url}`);
});
const mockGetUser = vi.fn();

vi.mock("next/navigation", () => ({
  redirect: (url: string) => mockRedirect(url),
}));

vi.mock("next/font/google", () => ({
  Instrument_Sans: () => ({ variable: "--font-landing-sans" }),
}));

vi.mock("@/lib/supabase/server", () => ({
  createServerSupabaseClient: vi.fn(async () => ({
    auth: {
      getUser: mockGetUser,
    },
  })),
}));

import RootPage, { metadata } from "./page";
import robots from "./robots";
import sitemap from "./sitemap";

describe("RootPage (/)", () => {
  beforeEach(() => {
    mockRedirect.mockClear();
    mockGetUser.mockReset();
  });

  it("exposes spenmate.com SEO metadata, robots, and sitemap", () => {
    expect(metadata.metadataBase?.toString()).toBe("https://spenmate.com/");
    expect(metadata.openGraph?.url).toBe("https://spenmate.com");
    const robotsConfig = robots();
    expect(robotsConfig.sitemap).toBe("https://spenmate.com/sitemap.xml");
    expect(robotsConfig.rules).toMatchObject([
      { allow: expect.arrayContaining(["/privacy", "/terms"]) },
    ]);
    const sitemapEntries = sitemap();
    expect(sitemapEntries.some((entry) => entry.url === "https://spenmate.com")).toBe(true);
    expect(sitemapEntries.map((entry) => entry.url)).toEqual([
      "https://spenmate.com",
      "https://spenmate.com/privacy",
      "https://spenmate.com/terms",
    ]);
  });

  it("renders the public Spenmate landing page for signed-out visitors", async () => {
    mockGetUser.mockResolvedValue({ data: { user: null } });

    const element = await RootPage();
    render(element);

    expect(mockRedirect).not.toHaveBeenCalled();
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Know what’s safe to spend after your plans.",
      }),
    ).toBeInTheDocument();
  });

  it("redirects signed-in visitors to /home", async () => {
    mockGetUser.mockResolvedValue({ data: { user: { id: "user-123" } } });

    await expect(RootPage()).rejects.toThrow("NEXT_REDIRECT:/home");
    expect(mockRedirect).toHaveBeenCalledWith("/home");
  });
});
