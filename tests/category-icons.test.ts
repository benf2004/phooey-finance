import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  CategorySymbol,
  categoryIcons,
} from "../apps/finance/src/client/CategorySymbol";
import { categorySchema } from "../apps/finance/src/shared/models";
import {
  fluentGlyph,
  iconCatalog,
  matchingIcons,
} from "../packages/shared/icons/catalog";

const icons = iconCatalog("finance", Object.keys(categoryIcons));

describe("Finance category icons", () => {
  it("keeps business choices and old names ahead of the complete Fluent catalog", () => {
    expect(icons.slice(0, 3).map((i) => i.id)).toEqual([
      "BriefcaseBusiness",
      "Receipt",
      "CreditCard",
    ]);
    expect(matchingIcons(icons, "Camera")[0].id).toBe("Camera");
    expect(matchingIcons(icons, "invoice")[0].id).toBe("Receipt");
    expect(new Set(icons.map((i) => i.id)).size).toBe(
      2808 + Object.keys(categoryIcons).length,
    );
    for (const { id } of icons) {
      categorySchema.shape.icon.parse(id);
      if (!Object.hasOwn(categoryIcons, id) && !fluentGlyph(id))
        throw Error(id);
    }
  });

  it("uses the new glyph for saved icons and the automatic fallback for unknown IDs", () => {
    function render(icon: string) {
      return renderToStaticMarkup(
        createElement(CategorySymbol, { icon, name: "Office" }),
      );
    }
    expect(render("gas-pump-20-filled")).toContain(
      fluentGlyph("gas-pump-20-filled"),
    );
    expect(render("unknown-icon")).toContain("<svg");
    expect(render("Camera")).toContain("lucide-camera");
  });
});
