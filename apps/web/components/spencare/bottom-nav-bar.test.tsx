import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { BottomNavBar } from "./bottom-nav-bar";
import type { NavigationRailItem } from "./navigation-rail";
import { Home as HomeIcon } from "lucide-react";

let mockPathname = "/home";
vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
}));

const icon = <HomeIcon className="size-5" />;
const make = (key: string, label: string, href: string): NavigationRailItem => ({ key, label, icon, href });

const fewItems: NavigationRailItem[] = [
  make("home", "Home", "/home"),
  make("cash-flow", "Cash Flow", "/cash-flow"),
  make("settings", "Settings", "/settings/profile"),
];

const allItems: NavigationRailItem[] = [
  make("home", "Home", "/home"),
  make("spensa", "Spensa AI", "/spensa/new"),
  make("cash-flow", "Cash Flow", "/cash-flow"),
  make("plans", "Plans", "/plans"),
  make("goals", "Goals", "/goals"),
  make("smart-save", "Smart Save", "/smart-save"),
  make("vehicles", "Vehicles", "/vehicles"),
  make("settings", "Settings", "/settings/profile"),
];

describe("<BottomNavBar>", () => {
  it("renders one link per item with its label as the accessible name when items fit", () => {
    mockPathname = "/home";
    render(<BottomNavBar items={fewItems} />);
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("href", "/home");
    expect(screen.getByRole("link", { name: "Cash Flow" })).toHaveAttribute("href", "/cash-flow");
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/settings/profile");
    expect(screen.queryByRole("button", { name: "More" })).toBeNull();
  });

  it("marks the item matching the current pathname as aria-current='page'", () => {
    mockPathname = "/home";
    render(<BottomNavBar items={fewItems} />);
    expect(screen.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Cash Flow" })).not.toHaveAttribute("aria-current");
  });

  it("never puts more than five slots on the bar: four destinations plus More (regression: 8 items overflowed the PWA)", () => {
    mockPathname = "/home";
    const { container } = render(<BottomNavBar items={allItems} />);
    const slots = container.querySelectorAll("nav ul > li");
    expect(slots).toHaveLength(5);
    expect(screen.getByRole("link", { name: "Plans" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "More" })).toBeInTheDocument();
    // Overflow destinations are not on the bar itself.
    expect(screen.queryByRole("link", { name: "Settings" })).toBeNull();
  });

  it("opens the More sheet with the remaining destinations", async () => {
    mockPathname = "/home";
    render(<BottomNavBar items={allItems} />);
    await userEvent.click(screen.getByRole("button", { name: "More" }));
    expect(await screen.findByRole("link", { name: /Goals/ })).toHaveAttribute("href", "/goals");
    expect(screen.getByRole("link", { name: /Smart Save/ })).toHaveAttribute("href", "/smart-save");
    expect(screen.getByRole("link", { name: /Vehicles/ })).toHaveAttribute("href", "/vehicles");
    expect(screen.getByRole("link", { name: /Settings/ })).toHaveAttribute("href", "/settings/profile");
  });

  it("highlights More when the current route is one of its destinations", () => {
    mockPathname = "/settings/profile";
    render(<BottomNavBar items={allItems} />);
    expect(screen.getByRole("button", { name: "More" }).className).toContain("text-primary");
  });

  it("hides at md and up via a utility class so the left rail is the sole nav on desktop (regression guard)", () => {
    const { container } = render(<BottomNavBar items={fewItems} />);
    expect(container.querySelector("nav")?.className).toContain("md:hidden");
  });

  it("floats above the home-indicator safe area and stays inside the viewport width", () => {
    const { container } = render(<BottomNavBar items={fewItems} />);
    const cls = container.querySelector("nav")?.className ?? "";
    expect(cls).toContain("safe-area-inset-bottom");
    expect(cls).toContain("fixed");
    expect(cls).toContain("inset-x-0");
    expect(cls).toContain("max-w-full");
  });
});
