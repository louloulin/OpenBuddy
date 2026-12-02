import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** C3-3: the shared stylesheet provides a keyboard focus fallback for controls. */
describe("C3-3 focus-visible gate", () => {
  it("primitives.css defines a focus-visible outline for interactive elements", () => {
    const css = readFileSync(join(process.cwd(), "apps/web/src/shared/ui/primitives.css"), "utf8");
    expect(css).toMatch(/button:focus-visible/);
    expect(css).toMatch(/\[role="button"\]:focus-visible/);
    expect(css).toMatch(/outline:\s*2px\s+solid/);
  });
});
