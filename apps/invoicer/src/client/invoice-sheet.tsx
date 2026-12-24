import { useState, type ReactNode } from "react";
import { Plus, Trash2, RefreshCw, Palette } from "lucide-react";
import {
  labelDefaults,
  money,
  type LabelKey,
  type InvoiceDocument,
  type Totals,
} from "../shared/model";
import { AutoTextarea, InvoiceParty } from "./invoice-fields";
import { Field, BrandingControls } from "./branding";
import { CurrencyPicker } from "./pickers";

interface DocumentProps {
  doc: InvoiceDocument;
  update: <K extends keyof InvoiceDocument>(
    key: K,
    value: InvoiceDocument[K],
  ) => void;
  disabled?: boolean;
}

export function InvoiceSheet({
  doc,
  update,
  totals,
  editable = true,
  disabled,
  logo,
  customerPicker,
  onCustomerEdit,
  demo,
}: DocumentProps & {
  totals?: Totals;
  editable?: boolean;
  logo: ReactNode;
  customerPicker?: ReactNode;
  onCustomerEdit?: () => void;
  demo?: boolean;
}) {
  const [showDiscount, setShowDiscount] = useState(false);
  const [showShippingCharge, setShowShippingCharge] = useState(false);
  const labels = { ...labelDefaults, ...doc.branding.labels };
  const label = (key: LabelKey) => (
    <input
      className={`editable-label label-${key}`}
      aria-label={`${labelDefaults[key]} label`}
      maxLength={64}
      value={labels[key]}
      onChange={(e) =>
        update("branding", {
          ...doc.branding,
          labels: { ...doc.branding.labels, [key]: e.target.value },
        })
      }
      onBlur={(e) => {
        if (!e.target.value.trim())
          update("branding", {
            ...doc.branding,
            labels: { ...doc.branding.labels, [key]: labelDefaults[key] },
          });
      }}
    />
  );
  const currencySymbol =
    new Intl.NumberFormat(doc.locale, {
      style: "currency",
      currency: doc.currency,
    })
      .formatToParts(0)
      .find((part) => part.type === "currency")?.value || doc.currency;
  const format = (n: number) => money(n, doc.currency, doc.locale, "symbol");
  return (
    <fieldset
      className={`invoice-paper ${doc.branding.template}${editable ? "" : " is-locked"}`}
      disabled={disabled}
      style={
        {
          "--invoice-accent": doc.branding.accentColor,
          fontFamily: {
            sans: "Noto Sans, sans-serif",
            serif: "Noto Serif, serif",
            mono: "Noto Sans Mono, monospace",
          }[doc.branding.font],
        } as React.CSSProperties
      }
    >
      <div className="paper-header">
        {logo}
        <h2>{label("title")}</h2>
        <label className="paper-invoice-number">
          <span aria-hidden="true">#</span>
          <input
            aria-label="Invoice number"
            placeholder={demo ? "Number" : "On issue"}
            title={demo ? undefined : "Assigned when issued"}
            value={doc.invoiceNumber}
            onChange={(e) => update("invoiceNumber", e.target.value)}
          />
        </label>
      </div>
      <div className="paper-top">
        <div className="paper-people">
          <div className="paper-party">
            <span className="from-label">{labels.from}</span>
            <InvoiceParty
              value={doc.business}
              onChange={(p) => update("business", p)}
              label="From"
              placeholder="Who is this from?"
            />
          </div>
          <div className="paper-parties">
            <section>
              <div className="party-heading">
                {label("billTo")}
                {customerPicker}
              </div>
              <InvoiceParty
                value={doc.billTo}
                onChange={(p) => {
                  onCustomerEdit?.();
                  update("billTo", p);
                }}
                label="Bill to"
                placeholder="Who is this to?"
              />
            </section>
            {doc.branding.showShipping ? (
              <section>
                {label("shipTo")}
                <InvoiceParty
                  value={
                    (doc.branding.showShipping && doc.shipTo) || {
                      name: "",
                      address: "",
                      email: "",
                      phone: "",
                      taxId: "",
                    }
                  }
                  onChange={(p) => update("shipTo", p)}
                  label="Ship to"
                  placeholder="(optional)"
                />
              </section>
            ) : (
              editable && (
                <button
                  className="text-button"
                  onClick={() =>
                    update("branding", {
                      ...doc.branding,
                      showShipping: true,
                    })
                  }
                >
                  <Plus size={15} /> Shipping address
                </button>
              )
            )}
          </div>
        </div>
        <div className="paper-meta">
          <Field label={label("date")}>
            <input
              type="date"
              aria-label="Invoice date"
              value={doc.date}
              onChange={(e) => update("date", e.target.value)}
            />
          </Field>
          <Field label={label("paymentTerms")}>
            <input
              aria-label="Payment terms"
              value={doc.paymentTerms}
              onChange={(e) => update("paymentTerms", e.target.value)}
            />
          </Field>
          <Field label={label("dueDate")}>
            <input
              type="date"
              aria-label="Due date"
              value={doc.dueDate}
              onChange={(e) => update("dueDate", e.target.value)}
            />
          </Field>
          <Field label={label("poNumber")}>
            <input
              aria-label="PO number"
              value={doc.poNumber}
              onChange={(e) => update("poNumber", e.target.value)}
            />
          </Field>
        </div>
      </div>
      <div className="line-items">
        <div className="line-head">
          <span>{label("item")}</span>
          <span>{label("quantity")}</span>
          <span>{label("rate")}</span>
          <span>{label("amount")}</span>
          <span />
        </div>
        {doc.items.map((item, i) => (
          <div className="line-item" key={i}>
            <AutoTextarea
              aria-label={`Item ${i + 1} description`}
              value={item.description}
              rows={1}
              placeholder="Item or service"
              onChange={(e) =>
                update(
                  "items",
                  doc.items.map((x, j) =>
                    i === j ? { ...x, description: e.target.value } : x,
                  ),
                )
              }
            />
            <input
              inputMode="decimal"
              aria-label={`Item ${i + 1} quantity`}
              value={item.quantity}
              onChange={(e) =>
                update(
                  "items",
                  doc.items.map((x, j) =>
                    i === j ? { ...x, quantity: e.target.value } : x,
                  ),
                )
              }
            />
            <div className="money-input">
              <span aria-hidden="true">{currencySymbol}</span>
              <input
                inputMode="decimal"
                aria-label={`Item ${i + 1} rate`}
                value={item.rate}
                onChange={(e) =>
                  update(
                    "items",
                    doc.items.map((x, j) =>
                      i === j ? { ...x, rate: e.target.value } : x,
                    ),
                  )
                }
              />
            </div>
            <span className="line-amount">
              {totals ? format(totals.lines[i]) : "—"}
            </span>
            <button
              className="icon-button"
              aria-label={`Remove item ${i + 1}`}
              disabled={doc.items.length === 1}
              onClick={() =>
                update(
                  "items",
                  doc.items.filter((_, j) => j !== i),
                )
              }
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))}
        {doc.items.length < 200 && (
          <button
            className="text-button"
            onClick={() =>
              update("items", [
                ...doc.items,
                { description: "", quantity: "1", rate: "0" },
              ])
            }
          >
            <Plus size={15} /> Add line item
          </button>
        )}
      </div>
      <div className="paper-bottom">
        <div className="paper-notes">
          {doc.branding.showNotes && (
            <Field label={label("notes")}>
              <AutoTextarea
                aria-label="Notes"
                rows={2}
                placeholder="Add a note for your customer"
                value={doc.notes}
                onChange={(e) => update("notes", e.target.value)}
              />
            </Field>
          )}
          {doc.branding.showTerms && (
            <Field label={label("terms")}>
              <AutoTextarea
                aria-label="Terms"
                rows={2}
                placeholder="Payment instructions and terms"
                value={doc.terms}
                onChange={(e) => update("terms", e.target.value)}
              />
            </Field>
          )}
        </div>
        <div className="totals-editor">
          <div className="total-row">
            <span>{label("subtotal")}</span>
            <strong>{totals ? format(totals.subtotal) : "—"}</strong>
          </div>
          <div className="invoice-adjustments">
            {(["discount", "tax"] as const)
              .filter(
                (key) =>
                  key === "tax" || showDiscount || Number(doc.discount.value),
              )
              .map((key) => (
                <div className="adjustment-row" key={key}>
                  <span>{label(key)}</span>
                  <div>
                    <input
                      aria-label={labels[key]}
                      inputMode="decimal"
                      value={doc[key].value}
                      onChange={(e) =>
                        update(key, {
                          ...doc[key],
                          value: e.target.value,
                        })
                      }
                    />
                    <span className="adjustment-unit" aria-hidden="true">
                      {doc[key].type === "percent" ? "%" : currencySymbol}
                    </span>
                    <button
                      className="adjustment-toggle"
                      aria-label={`Switch ${labels[key]} to ${doc[key].type === "percent" ? "fixed amount" : "percentage"}`}
                      title={`Switch to ${doc[key].type === "percent" ? "fixed amount" : "percentage"}`}
                      onClick={() =>
                        update(key, {
                          ...doc[key],
                          type:
                            doc[key].type === "percent" ? "fixed" : "percent",
                        })
                      }
                    >
                      <RefreshCw size={16} />
                    </button>
                  </div>
                </div>
              ))}
            {(showShippingCharge || Number(doc.shipping) > 0) && (
              <div className="adjustment-row">
                <span>{label("shipping")}</span>
                <input
                  inputMode="decimal"
                  aria-label="Shipping charge"
                  value={doc.shipping}
                  onChange={(e) => update("shipping", e.target.value)}
                />
              </div>
            )}
            <div className="adjustment-add">
              {!showDiscount && !Number(doc.discount.value) && (
                <button
                  className="text-button"
                  onClick={() => setShowDiscount(true)}
                >
                  <Plus size={14} /> Discount
                </button>
              )}
              {!showShippingCharge && !Number(doc.shipping) && (
                <button
                  className="text-button"
                  onClick={() => setShowShippingCharge(true)}
                >
                  <Plus size={14} /> Shipping
                </button>
              )}
            </div>
          </div>
          <div className="total-row total-emphasis">
            <span>{label("total")}</span>
            <strong>{totals ? format(totals.total) : "—"}</strong>
          </div>
          <div className="adjustment-row">
            <span>{label("amountPaid")}</span>
            <div className="money-input">
              <span aria-hidden="true">{currencySymbol}</span>
              <input
                inputMode="decimal"
                aria-label="Amount paid"
                value={doc.amountPaid}
                onChange={(e) => update("amountPaid", e.target.value)}
              />
            </div>
          </div>
          <div className="total-row balance">
            <span>{label("balanceDue")}</span>
            <strong>{totals ? format(totals.balanceDue) : "—"}</strong>
          </div>
        </div>
      </div>
      <div className="custom-fields">
        {doc.customFields.map((field, i) => (
          <div className="custom-field" key={i}>
            <input
              placeholder="Label"
              aria-label={`Custom field ${i + 1} label`}
              value={field.label}
              onChange={(e) =>
                update(
                  "customFields",
                  doc.customFields.map((x, j) =>
                    j === i ? { ...x, label: e.target.value } : x,
                  ),
                )
              }
            />
            <input
              placeholder="Value"
              aria-label={`Custom field ${i + 1} value`}
              value={field.value}
              onChange={(e) =>
                update(
                  "customFields",
                  doc.customFields.map((x, j) =>
                    j === i ? { ...x, value: e.target.value } : x,
                  ),
                )
              }
            />
            <button
              className="icon-button"
              aria-label={`Remove custom field ${i + 1}`}
              onClick={() =>
                update(
                  "customFields",
                  doc.customFields.filter((_, j) => j !== i),
                )
              }
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))}
        {doc.customFields.length < 20 && (
          <button
            className="text-button"
            onClick={() =>
              update("customFields", [
                ...doc.customFields,
                { label: "", value: "" },
              ])
            }
          >
            <Plus size={14} /> Add custom field
          </button>
        )}
      </div>
    </fieldset>
  );
}

export function InvoiceOptions({
  doc,
  update,
  disabled,
  preset,
  onCustomize,
}: DocumentProps & {
  preset?: ReactNode;
  onCustomize?: () => void;
}) {
  return (
    <fieldset disabled={disabled} className="editor-options">
      <Field label="Currency">
        <CurrencyPicker
          value={doc.currency}
          onChange={(value) => update("currency", value)}
        />
      </Field>
      <details className="appearance-disclosure">
        <summary>
          <Palette size={16} /> Branding &amp; format
        </summary>
        {preset}
        <BrandingControls
          value={doc.branding}
          onChange={(b) => {
            onCustomize?.();
            update("branding", b);
          }}
        />
        <Field label="Date & number format">
          <select
            value={doc.locale}
            onChange={(e) =>
              update("locale", e.target.value as InvoiceDocument["locale"])
            }
          >
            {[
              "en-US",
              "en-GB",
              "en-CA",
              "en-AU",
              "de-DE",
              "fr-FR",
              "es-ES",
              "it-IT",
              "pt-PT",
            ].map((l) => (
              <option key={l}>{l}</option>
            ))}
          </select>
        </Field>
      </details>
    </fieldset>
  );
}
