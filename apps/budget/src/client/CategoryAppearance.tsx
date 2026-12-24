import type { ReactNode } from "react";
import { RotateCcw } from "lucide-react";
import type { Category } from "../model";
import { CategoryIcon, categoryAppearance, symbols } from "./CategoryIcon";
import "./target-dialog.css";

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
        <div className="symbol-picker">
          {Object.keys(symbols).map((key) => (
            <button
              type="button"
              key={key}
              aria-label={key + " icon"}
              aria-pressed={category.icon === key}
              title={key}
              onClick={() =>
                onChange({ icon: category.icon === key ? undefined : key })
              }
            >
              <CategoryIcon
                category={{ ...category, icon: key }}
                categories={categories}
                day={day}
              />
            </button>
          ))}
        </div>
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
