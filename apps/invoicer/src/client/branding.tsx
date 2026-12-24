import {
  isValidElement,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Upload, Trash2 } from "lucide-react";
import { labelDefaults, type Branding } from "../shared/model";
import { prepareLogo } from "./local-files";

export function Field({
  label,
  children,
  hint,
}: {
  label: ReactNode;
  children: ReactNode;
  hint?: string;
}) {
  const directControl =
    isValidElement(children) &&
    typeof children.type === "string" &&
    ["input", "select", "textarea"].includes(children.type);
  const content = (
    <>
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </>
  );
  return directControl && typeof label === "string" ? (
    <label className="field">{content}</label>
  ) : (
    <div className="field">{content}</div>
  );
}
export type BrandingProps = {
  value: Branding;
  onChange: (v: Branding) => void;
  onError: (message: string) => void;
  onUploading?: (pending: boolean) => void;
};
export function LogoInput({
  value,
  onChange,
  onError,
  onUploading,
  image,
  store,
}: BrandingProps & {
  image?: string;
  store: (blob: Blob) => Promise<Pick<Branding, "logoAssetId" | "logoData">>;
}) {
  const [uploading, setUploading] = useState(false);
  const latest = useRef({ value, onChange });
  const mounted = useRef(false);
  useLayoutEffect(() => {
    latest.current = { value, onChange };
  });
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function upload(file?: File) {
    if (!file || uploading) return;
    onUploading?.(true);
    setUploading(true);
    try {
      const blob = await prepareLogo(file);
      if (!mounted.current) return;
      const logo = await store(blob);
      if (mounted.current)
        latest.current.onChange({ ...latest.current.value, ...logo });
    } catch (e) {
      if (mounted.current) onError((e as Error).message);
    } finally {
      if (mounted.current) {
        setUploading(false);
        onUploading?.(false);
      }
    }
  }
  return (
    <div className="logo-upload">
      {image ? (
        <>
          <img alt="Invoice logo" src={image} />
          <button
            className="icon-button danger"
            aria-label="Remove logo"
            onClick={() =>
              onChange({ ...value, logoAssetId: null, logoData: null })
            }
          >
            <Trash2 size={16} />
          </button>
        </>
      ) : (
        <label className="upload-label">
          <Upload size={20} />
          <span>{uploading ? "Preparing…" : "Add your logo"}</span>
          <small>PNG or JPEG</small>
          <input
            type="file"
            accept="image/png,image/jpeg"
            aria-label="Upload logo"
            disabled={uploading}
            onChange={(e) => {
              void upload(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </label>
      )}
    </div>
  );
}
export function BrandingControls({
  value,
  onChange,
}: Pick<BrandingProps, "value" | "onChange">) {
  const update = <K extends keyof Branding>(key: K, v: Branding[K]) =>
    onChange({ ...value, [key]: v });
  return (
    <div className="branding-fields">
      <Field label="Template">
        <div className="template-options">
          {(["classic", "modern"] as const).map((t) => (
            <button
              key={t}
              className={`template-choice ${value.template === t ? "selected" : ""}`}
              onClick={() => update("template", t)}
              aria-pressed={value.template === t}
            >
              <div className={`mini-paper ${t}`}>
                <i />
                <b />
                <span />
                <span />
                <span />
              </div>
              {t === "classic" ? "Classic" : "Modern"}
            </button>
          ))}
        </div>
      </Field>
      <Field label="Accent color">
        <div className="color-input">
          <input
            type="color"
            value={
              /^#[a-f0-9]{6}$/i.test(value.accentColor)
                ? value.accentColor
                : "#4b2948"
            }
            aria-label="Accent color"
            onChange={(e) => update("accentColor", e.target.value)}
          />
          <input
            value={value.accentColor}
            aria-label="Accent color hex"
            pattern="#[a-fA-F0-9]{6}"
            onChange={(e) => update("accentColor", e.target.value)}
          />
        </div>
      </Field>
      <div className="form-grid two">
        <Field label="Font">
          <select
            value={value.font}
            onChange={(e) => update("font", e.target.value as Branding["font"])}
          >
            <option value="sans">Noto Sans</option>
            <option value="serif">Noto Serif</option>
            <option value="mono">Noto Mono</option>
          </select>
        </Field>
        <Field label="Paper size">
          <select
            value={value.paper}
            onChange={(e) =>
              update("paper", e.target.value as Branding["paper"])
            }
          >
            <option value="letter">US Letter</option>
            <option value="a4">A4</option>
          </select>
        </Field>
      </div>
      <details className="customize-details">
        <summary>Optional sections</summary>
        <div className="checks">
          {(["showShipping", "showNotes", "showTerms"] as const).map((key) => (
            <label key={key}>
              <input
                type="checkbox"
                checked={value[key]}
                onChange={(e) => update(key, e.target.checked)}
              />
              {
                {
                  showShipping: "Shipping address",
                  showNotes: "Notes",
                  showTerms: "Terms",
                }[key]
              }
            </label>
          ))}
        </div>
      </details>
      <details className="customize-details">
        <summary>Edit invoice labels</summary>
        <div className="labels-grid">
          {(
            Object.keys(labelDefaults) as Array<keyof typeof labelDefaults>
          ).map((key) => (
            <Field label={labelDefaults[key]} key={key}>
              <input
                aria-label={`Customize ${labelDefaults[key]} label`}
                maxLength={64}
                value={value.labels[key] ?? labelDefaults[key]}
                onChange={(e) =>
                  update("labels", { ...value.labels, [key]: e.target.value })
                }
              />
            </Field>
          ))}
        </div>
      </details>
    </div>
  );
}
