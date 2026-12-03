import { describe, expect, it } from "vitest";
import { Button, buttonVariants, cn } from "./index.js";

describe("ui Button", () => {
  it("exports the Button component and helpers", () => {
    expect(Button).toBeDefined();
    expect(typeof Button).toBe("object");
    expect(typeof buttonVariants).toBe("function");
    expect(typeof cn).toBe("function");
  });

  it("cva variants produce distinct class strings", () => {
    const base = buttonVariants();
    const secondary = buttonVariants({ variant: "secondary" });
    const outline = buttonVariants({ variant: "outline" });
    const small = buttonVariants({ size: "sm" });
    const large = buttonVariants({ size: "lg" });
    expect(base).not.toBe(secondary);
    expect(base).not.toBe(outline);
    expect(secondary).not.toBe(outline);
    expect(small).not.toBe(large);
    expect(base).toContain("bg-slate-900");
    expect(secondary).toContain("bg-slate-100");
    expect(outline).toContain("border");
    expect(small).toContain("h-8");
    expect(large).toContain("h-12");
  });

  it("cn merges conflicting tailwind classes", () => {
    expect(cn("px-4", "px-2")).toBe("px-2");
    expect(cn(buttonVariants({ size: "sm" }), "px-6")).toContain("px-6");
    expect(cn(buttonVariants({ size: "sm" }), "px-6")).not.toContain("px-3");
  });
});
