import { useLayoutEffect, useRef, type ReactNode } from "react";
import { X, FileText } from "lucide-react";
import { emptyParty, type Party } from "../shared/model";
import { api, assetPath } from "./api";
import {
  BrandingControls,
  LogoInput,
  Field,
  type BrandingProps,
} from "./branding";

export function PartyFields({
  value,
  onChange,
  compact = false,
}: {
  value: Party;
  onChange: (p: Party) => void;
  compact?: boolean;
}) {
  const update = (key: keyof Party, text: string) =>
    onChange({ ...value, [key]: text });
  return (
    <div className={compact ? "party-inputs" : "form-grid"}>
      <Field label="Name">
        <input
          aria-label="Name"
          placeholder="Business or customer name"
          value={value.name}
          onChange={(e) => update("name", e.target.value)}
          maxLength={200}
        />
      </Field>
      <Field label="Address">
        <textarea
          aria-label="Address"
          placeholder="Street, city, postal code"
          value={value.address}
          onChange={(e) => update("address", e.target.value)}
          rows={3}
        />
      </Field>
      {compact ? (
        <details
          className="party-contact"
          open={value.email || value.phone || value.taxId ? true : undefined}
        >
          <summary>Contact details</summary>{" "}
          <Field label="Email">
            <input
              aria-label="Email"
              type="email"
              placeholder="hello@example.com"
              value={value.email}
              onChange={(e) => update("email", e.target.value)}
            />
          </Field>
          <Field label="Phone">
            <input
              aria-label="Phone"
              placeholder="Optional"
              value={value.phone}
              onChange={(e) => update("phone", e.target.value)}
            />
          </Field>
          <Field label="Tax / registration ID">
            <input
              aria-label="Tax / registration ID"
              placeholder="Optional"
              value={value.taxId}
              onChange={(e) => update("taxId", e.target.value)}
            />
          </Field>
        </details>
      ) : (
        <>
          {" "}
          <Field label="Email">
            <input
              aria-label="Email"
              type="email"
              placeholder="hello@example.com"
              value={value.email}
              onChange={(e) => update("email", e.target.value)}
            />
          </Field>
          <Field label="Phone">
            <input
              aria-label="Phone"
              placeholder="Optional"
              value={value.phone}
              onChange={(e) => update("phone", e.target.value)}
            />
          </Field>
          <Field label="Tax / registration ID">
            <input
              aria-label="Tax / registration ID"
              placeholder="Optional"
              value={value.taxId}
              onChange={(e) => update("taxId", e.target.value)}
            />
          </Field>
        </>
      )}
    </div>
  );
}
export function Modal({
  title,
  children,
  onClose,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    const opener = document.activeElement;
    el.showModal();
    return () => {
      el.close();
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true });
      }
    };
  }, []);
  return (
    <dialog
      ref={dialog}
      className="modal"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="modal-header">
        <h2>{title}</h2>
        <button
          className="icon-button"
          aria-label="Close dialog"
          onClick={onClose}
        >
          <X size={19} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function Empty({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <div className="empty-art">
        <FileText size={42} strokeWidth={1.3} />
        <span className="art-dot" />
      </div>
      <h2>{title}</h2>
      <p>{description}</p>
      {children}
    </div>
  );
}

export function LogoField(props: BrandingProps) {
  return (
    <LogoInput
      {...props}
      image={
        props.value.logoData ||
        (props.value.logoAssetId
          ? assetPath(props.value.logoAssetId)
          : undefined)
      }
      store={async (blob) => {
        const asset = await api<{ id: string }>("/assets", {
          method: "POST",
          body: blob,
          headers: { "Content-Type": blob.type },
        });
        return { logoAssetId: asset.id, logoData: null };
      }}
    />
  );
}
export function BrandingFields(props: BrandingProps) {
  return (
    <>
      <LogoField {...props} />
      <BrandingControls {...props} />
    </>
  );
}
export { emptyParty, Field };
