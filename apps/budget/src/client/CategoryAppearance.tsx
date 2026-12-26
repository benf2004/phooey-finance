import { iconCatalog } from "../../../../packages/shared/icons/catalog";
import { IconGrid } from "../../../../packages/shared/icons/IconGrid";
import type { ReactNode } from "react";
import { RotateCcw } from "lucide-react";
import type { Category } from "../model";
import { CategoryIcon, categoryAppearance, symbols } from "./CategoryIcon";
import "./target-dialog.css";

const icons = iconCatalog("budget", Object.keys(symbols));

export function CategoryAppearance({
  category,
  categories,
  day,
  resetLabel,
  expanded,
  onChange,
  children,
}: {
  category: Category;
  categories: Category[];
  day: string;
  resetLabel: string;
  expanded?: boolean;
  onChange: (patch: Pick<Category, "color" | "icon">) => void;
  children?: ReactNode;
}) {
  return (
    <details className="dialog-fold" open={expanded}>
      <summary>
        <CategoryIcon category={category} categories={categories} day={day} />{" "}
        {children ? "Icon, color and tags" : "Icon and color"}
      </summary>
      <div className="stack">
        <IconGrid
          icons={icons}
          value={category.icon}
          onChange={(key) =>
            onChange({ icon: category.icon === key ? undefined : key })
          }
          renderIcon={(key) => (
            <CategoryIcon
              category={{ ...category, icon: key }}
              categories={categories}
              day={day}
            />
          )}
        />
        <div className="target-appearance">
          <label>
            Color
            <input
              type="color"
              value={categoryAppearance({ category, categories, day }).color}
              onChange={(e) => onChange({ color: e.target.value })}
            />
          </label>
          <button
            className="quiet"
            type="button"
            aria-label={resetLabel}
            title={resetLabel}
            onClick={() => onChange({ icon: undefined, color: undefined })}
          >
            <RotateCcw />
            <span>{resetLabel}</span>
          </button>
          {children}
        </div>
      </div>
    </details>
  );
}
