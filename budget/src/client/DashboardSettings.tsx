import { useState } from "react";
import { ArrowDown, ArrowUp, GripVertical } from "lucide-react";
import { type Layout, dashboardLayout, widgetNames } from "./dashboard";
import { active } from "./format";
import { pathAt } from "../planning";
import { useBudget } from "./workspace";
import { Dialog } from "./shared";

export function DashboardSettings({
  current,
  onChange,
}: {
  current: Layout;
  onChange: (layout: Layout) => void;
}) {
  const { data, close, result } = useBudget();
  const [layout, setLayout] = useState(current);
  const [drag, setDrag] = useState<number>();
  function move(index: number, step: number) {
    const widgets = [...layout.widgets];
    const [item] = widgets.splice(index, 1);
    widgets.splice(index + step, 0, item);
    setLayout({ ...layout, widgets });
  }
  return (
    <Dialog
      title="Customize dashboard"
      action="Save layout"
      close={close}
      onSave={async () => onChange(layout)}
    >
      <small>Layout applies to this household on this device.</small>
      {layout.widgets.map((w, i) => {
        const title =
          w.name === "goals" ? "Savings envelopes" : widgetNames[w.name];
        const change = (patch: Partial<typeof w>) =>
          setLayout({
            ...layout,
            widgets: layout.widgets.map((x) =>
              x === w ? { ...w, ...patch } : x,
            ),
          });
        return (
          <div key={w.name} className="stack tight">
            <div
              className="dashboard-edit"
              data-moving={drag === i || undefined}
              onDragOver={(e) => {
                if (drag !== undefined) e.preventDefault();
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (drag !== undefined) move(drag, i - drag);
                setDrag(undefined);
              }}
            >
              <span
                className="widget-grip"
                aria-hidden
                draggable
                onDragStart={(e) => {
                  setDrag(i);
                  e.dataTransfer.setData("text/plain", title);
                  e.dataTransfer.effectAllowed = "move";
                }}
                onDragEnd={() => setDrag(undefined)}
              >
                <GripVertical />
              </span>
              <label className="check">
                <input
                  type="checkbox"
                  checked={w.visible}
                  onChange={(e) => change({ visible: e.target.checked })}
                />
                {title}
              </label>
              <select
                disabled={!w.visible}
                aria-label={title + " row count"}
                value={w.size}
                onChange={(e) => change({ size: Number(e.target.value) })}
              >
                {[2, 4, 8, 12].map((n) => (
                  <option key={n} value={n}>
                    {n} rows
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="quiet"
                disabled={!i}
                aria-label={"Move " + title + " up"}
                onClick={() => move(i, -1)}
              >
                <ArrowUp />
              </button>
              <button
                type="button"
                className="quiet"
                disabled={i === layout.widgets.length - 1}
                aria-label={"Move " + title + " down"}
                onClick={() => move(i, 1)}
              >
                <ArrowDown />
              </button>
            </div>
            {w.name === "watch" && w.visible && (
              <div className="plan-picks dashboard-watch">
                {active(data.categories).map((c) => (
                  <label key={c.id} className="check">
                    <input
                      type="checkbox"
                      checked={layout.watch.includes(c.id)}
                      onChange={(e) =>
                        setLayout({
                          ...layout,
                          watch: e.target.checked
                            ? [...layout.watch, c.id]
                            : layout.watch.filter((x) => x !== c.id),
                        })
                      }
                    />
                    {pathAt(data.categories, c.id, result.period.start)}
                  </label>
                ))}
                {!data.categories.length && (
                  <small>Add a category to start your watchlist.</small>
                )}
              </div>
            )}
          </div>
        );
      })}
      <button
        type="button"
        className="quiet"
        onClick={() => setLayout(dashboardLayout(null))}
      >
        Restore default layout
      </button>
    </Dialog>
  );
}
