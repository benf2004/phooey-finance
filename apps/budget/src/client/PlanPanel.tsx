import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type RefObject,
  type ReactNode,
} from "react";
import { SidePanel } from "./SidePanel";
import "./plan.css";

type Dismiss = () => void;
const CurrentPanel = createContext<RefObject<Dismiss | undefined> | null>(null);

// Budget and envelope details share a single slot within this household.
export function PlanPanels({ children }: { children: ReactNode }) {
  const current = useRef<Dismiss | undefined>(undefined);
  return (
    <CurrentPanel.Provider value={current}>{children}</CurrentPanel.Provider>
  );
}

export function PlanPanel({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: Dismiss;
  children: ReactNode;
}) {
  const current = useContext(CurrentPanel);
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  });
  useLayoutEffect(() => {
    if (!current) return;
    const dismiss = () => close.current();
    current.current?.();
    current.current = dismiss;
    return () => {
      if (current.current === dismiss) current.current = undefined;
    };
  }, [current]);
  return (
    <SidePanel className="pp-panel" title={title} onClose={onClose}>
      <div className="pp-content">{children}</div>
    </SidePanel>
  );
}
