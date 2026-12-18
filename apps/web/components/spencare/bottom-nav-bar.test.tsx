import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Home as HomeIcon } from "lucide-react";
import { BottomNavBar } from "./bottom-nav-bar";
import type { NavigationRailItem } from "./navigation-rail";
import { MOBILE_PRIMARY_NAV_ITEMS, MOBILE_SECONDARY_NAV_ITEMS } from "@/lib/nav-items";

let currentPath = "/home";
vi.mock("next/navigation", () => ({
  usePathname: () => currentPath,
}));

const items: NavigationRailItem[] = [
  { key: "home", label: "Home", icon: <HomeIcon className="size-5" />, href: "/home" },
  { key: "cash-flow", label: "Cash Flow", icon: <HomeIcon className="size-5" />, href: "/cash-flow" },
  { key: "settings", label: "Settings", icon: <HomeIcon className="size-5" />, href: "/settings/profile" },
];

function renderMobileNav() {
  return render(
    <BottomNavBar items={MOBILE_PRIMARY_NAV_ITEMS} moreItems={MOBILE_SECONDARY_NAV_ITEMS} />,
  );
}

describe("<BottomNavBar>", () => {
  beforeEach(() => {
    currentPath = "/home";
  });

  it("renders one link per item with its label as the accessible name", () => {
    render(<BottomNavBar items={items} />);
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/home");
    expect(screen.getByRole("link", { name: "Cash Flow" })).toHaveAttribute("href", "/cash-flow");
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/settings/profile");
  });

  it("marks the item matching the current pathname as aria-current='page'", () => {
    render(<BottomNavBar items={items} />);
    const home = screen.getByRole("link", { name: "Home" });
    expect(home).toHaveAttribute("aria-current", "page");
    const cashFlow = screen.getByRole("link", { name: "Cash Flow" });
    expect(cashFlow).not.toHaveAttribute("aria-current");
  });

  it("hides at md and up via a utility class so the left rail is the sole nav on desktop (regression guard)", () => {
    const { container } = render(<BottomNavBar items={items} />);
    const nav = container.querySelector("nav");
    expect(nav?.className).toContain("md:hidden");
  });

  it("renders with safe-area bottom padding so iPhone home-indicator does not cover the row", () => {
    const { container } = render(<BottomNavBar items={items} />);
    const nav = container.querySelector("nav");
    expect(nav?.className).toContain("safe-area-inset-bottom");
  });

  it("keeps every destination reachable: four in the bar and the rest in the More sheet", async () => {
    const user = userEvent.setup();
    renderMobileNav();

    expect(screen.getAllByRole("link")).toHaveLength(4);
    const moreTrigger = screen.getByRole("button", { name: /more/i });
    expect(moreTrigger).toHaveAccessibleName("More destinations");
    await user.click(moreTrigger);

    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    for (const item of MOBILE_SECONDARY_NAV_ITEMS) {
      expect(screen.getByRole("link", { name: item.label })).toHaveAttribute("href", item.href);
    }
  });

  it("does not render More when there are no secondary destinations", () => {
    render(<BottomNavBar items={items} />);
    expect(screen.queryByRole("button", { name: /more/i })).not.toBeInTheDocument();
  });

  it("indicates an active secondary destination on the More trigger without relying on colour", () => {
    currentPath = "/vehicles";
    renderMobileNav();
    expect(screen.getByRole("button", { name: /more destinations/i })).toHaveAccessibleName(
      /current section: vehicles/i,
    );
  });

  it("marks the active secondary destination inside the sheet", async () => {
    currentPath = "/vehicles";
    const user = userEvent.setup();
    renderMobileNav();
    await user.click(screen.getByRole("button", { name: /more destinations/i }));
    expect(await screen.findByRole("link", { name: "Vehicles" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("moves focus into the sheet when it opens", async () => {
    const user = userEvent.setup();
    renderMobileNav();
    await user.click(screen.getByRole("button", { name: /more destinations/i }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  });

  it("has no automated accessibility violations when closed or open", async () => {
    const user = userEvent.setup();
    const { container } = renderMobileNav();
    expect(await axe(container)).toHaveNoViolations();

    await user.click(screen.getByRole("button", { name: /more destinations/i }));
    await screen.findByRole("dialog");
    expect(await axe(document.body)).toHaveNoViolations();
  });

  it("closes the More sheet with Escape and restores focus to the trigger", async () => {
    const user = userEvent.setup();
    renderMobileNav();
    const trigger = screen.getByRole("button", { name: /more\s+destinations/i });

    await user.click(trigger);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});
