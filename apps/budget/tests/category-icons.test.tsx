import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CategoryIcon, symbols } from "../src/client/CategoryIcon";
import { CategoryAppearance } from "../src/client/CategoryAppearance";
import { category } from "../src/planning";
import {
  fluentGlyph,
  iconCatalog,
  matchingIcons,
} from "../../../packages/shared/icons/catalog";

const icons = iconCatalog("budget", Object.keys(symbols));

describe("Budget category icons", () => {
  it("keeps common choices first and accepts every ID without duplicates", () => {
    expect(icons.slice(0, 3).map((i) => i.id)).toEqual([
      "cart",
      "house",
      "utensils",
    ]);
    expect(new Set(icons.map((i) => i.id)).size).toBe(
      2808 + Object.keys(symbols).length,
    );
    expect(icons).toHaveLength(2808 + Object.keys(symbols).length);
    for (const { id } of icons) {
      category.shape.icon.parse(id);
      if (!Object.hasOwn(symbols, id) && !fluentGlyph(id)) throw Error(id);
    }
  });
  it("finds everyday terms, exact matches, and icons at the end of the list", () => {
    const first = (value: string) => matchingIcons(icons, value)[0]?.id;
    expect(first(" GROCERIES ")).toBe("cart");
    expect(first("rent")).toBe("house");
    expect(first("car")).toBe("car");
    expect(first("petrol")).toBe("gas-pump-20-filled");
    expect(first("zoom   out")).toBe("zoom-out-20-filled");
    expect(first("zoom-out")).toBe("zoom-out-20-filled");
    expect(first("no-such-icon")).toBeUndefined();
    expect(first("  ")).toBe("cart");
  });
  it("inherits the chosen glyph and tint, and only renders a window of results", () => {
    const parent = {
      id: "p",
      name: "Food",
      icon: "food-pizza-20-filled",
      color: "#aabbcc",
    };
    const child = { id: "c", name: "Dinner", parentId: "p" };
    const html = renderToStaticMarkup(
      <CategoryIcon category={child} categories={[parent]} />,
    );
    expect(html).toContain(fluentGlyph(parent.icon));
    expect(html).toContain(parent.color);
    const picker = renderToStaticMarkup(
      <CategoryAppearance
        category={child}
        categories={[parent]}
        day="2026-01-01"
        resetLabel="Reset"
        expanded
        onChange={() => {}}
      />,
    );
    expect(picker).toContain('aria-label="Search icons"');
    expect(picker).toContain('aria-setsize="2834"');
    expect(picker.match(/role="option"/g)?.length).toBeLessThan(100);
  });
});
