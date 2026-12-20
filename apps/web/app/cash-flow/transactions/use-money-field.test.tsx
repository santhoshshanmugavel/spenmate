import { describe, expect, it } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useMoneyField } from "./use-money-field";

describe("useMoneyField (extracted, behavior-preserving)", () => {
  it("initial display is empty and INR parses to paise", () => {
    const { result } = renderHook(() => useMoneyField("", "INR"));
    expect(result.current.display).toBe("");
    let parsed = -1;
    act(() => result.current.onChange("5000.50", (m) => { parsed = m; }));
    expect(result.current.display).toBe("5000.50");
    expect(parsed).toBe(500050);
  });
  it("USD parses to cents", () => {
    const { result } = renderHook(() => useMoneyField("", "USD"));
    let parsed = -1;
    act(() => result.current.onChange("$1,234.56", (m) => { parsed = m; }));
    expect(parsed).toBe(123456);
  });
  it("JPY whole units are not scaled by 100", () => {
    const { result } = renderHook(() => useMoneyField("", "JPY"));
    let parsed = -1;
    act(() => result.current.onChange("5000", (m) => { parsed = m; }));
    expect(parsed).toBe(5000);
  });
  it("invalid input yields 0 minor units", () => {
    const { result } = renderHook(() => useMoneyField("", "INR"));
    let parsed = -1;
    act(() => result.current.onChange("abc", (m) => { parsed = m; }));
    expect(parsed).toBe(0);
  });
  it("default currency is INR", () => {
    const { result } = renderHook(() => useMoneyField());
    let parsed = -1;
    act(() => result.current.onChange("100", (m) => { parsed = m; }));
    expect(parsed).toBe(10000);
  });
  it("updates across successive input changes", () => {
    const { result } = renderHook(() => useMoneyField("", "INR"));
    act(() => result.current.onChange("10", () => {}));
    act(() => result.current.onChange("10.5", () => {}));
    expect(result.current.display).toBe("10.5");
  });
});

describe("useMoneyField three-decimal currencies", () => {
  it("KWD uses three fractional digits", () => {
    const { result } = renderHook(() => useMoneyField("", "KWD"));
    let parsed = -1;
    act(() => result.current.onChange("1.234", (m) => { parsed = m; }));
    expect(parsed).toBe(1234);
  });
  it("BHD uses three fractional digits", () => {
    const { result } = renderHook(() => useMoneyField("", "BHD"));
    let parsed = -1;
    act(() => result.current.onChange("1.234", (m) => { parsed = m; }));
    expect(parsed).toBe(1234);
  });
});
