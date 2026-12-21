import type { CSSProperties, ReactNode } from "react";
import {
  fieldLabel,
  fieldText,
  isListRow,
  priceListRows,
  priceRowLabel,
  priceRowValue,
  priceTaxRow,
  type BindingOptions,
} from "@/lib/invoice-templates/bindings";
import { formatAmount, formatDigits } from "@/lib/invoice-templates/formats";
import type { FieldKey } from "@/lib/invoice-templates/field-keys";
import { KEY_VALUE_ROW_GAP } from "@/lib/invoice-templates/key-value-rows";
import { bindingOptions } from "../render-context";
import { mm } from "../styles";
import type { ElementRenderProps } from "../types";

/** Label-and-value rows, each on its own line, with the block's alignments. */
function KeyValueRows({
  rows,
  labelAlign,
  valueAlign,
  gapMm,
}: {
  rows: Array<{ key: string; label: string; value: string; bold?: boolean }>;
  labelAlign: "left" | "right";
  valueAlign: "left" | "right";
  gapMm: number;
}) {
  if (rows.length === 0) return null;
  return (
    <div className="it-kv" style={{ display: "flex", flexDirection: "column", rowGap: mm(gapMm * KEY_VALUE_ROW_GAP) }}>
      {rows.map((row) => (
        <div key={row.key} className="it-kv-row" style={{ display: "flex", columnGap: mm(gapMm), fontWeight: row.bold ? 700 : undefined }}>
          <span className="it-kv-label" dir="auto" style={{ flex: "1 1 0", minWidth: 0, textAlign: labelAlign }}>
            {row.label}
          </span>
          <span className="it-kv-value" dir="auto" style={{ flex: "1 1 0", minWidth: 0, textAlign: valueAlign, whiteSpace: "pre-wrap" }}>
            {row.value}
          </span>
        </div>
      ))}
    </div>
  );
}

function Title({ text, className }: { text: string; className: string }) {
  if (!text) return null;
  return (
    <div className={className} dir="auto" style={{ fontWeight: 700, fontSize: "0.85em", letterSpacing: "0.02em", marginBottom: "0.2em" }}>
      {text}
    </div>
  );
}

const LINE: CSSProperties = { whiteSpace: "pre-wrap", overflowWrap: "anywhere" };

// ---------------------------------------------------------------------------
// Business header
// ---------------------------------------------------------------------------

const STORE_FIELD: Record<"name" | "phone" | "email" | "address" | "taxNumber", FieldKey> = {
  name: "store.name",
  phone: "store.phone",
  email: "store.email",
  address: "store.address",
  taxNumber: "store.taxNumber",
};

/** The branch as today's receipt names it: "Main branch (MAIN)". */
function branchLine(context: ElementRenderProps["context"], options: BindingOptions): string | null {
  const name = fieldText("branch.name", context, options);
  if (!name) return null;
  const code = fieldText("branch.code", context, options);
  return code ? `${name} (${code})` : name;
}

/** The business's name, contact lines, branch and logo, the logo placed left, right, above or not at all. */
export function BusinessHeaderElement({ element, context, design }: ElementRenderProps<"businessHeader">) {
  const options = bindingOptions(element, design, context);
  const { fields, logoPlacement } = element.config;
  const showLogo = logoPlacement !== "none" && fields.some((field) => field.key === "logo" && field.visible) && Boolean(context.store.logo);
  const lines: ReactNode[] = [];
  for (const field of fields) {
    if (!field.visible || field.key === "logo") continue;
    const value = field.key === "branch" ? branchLine(context, options) : fieldText(STORE_FIELD[field.key], context, options);
    if (value === null) continue;
    // G1: a tax number is never printed bare: the designer's label, the business's own word for it, or the field's.
    const named = field.key === "taxNumber" ? (field.label ?? context.store.taxNumberLabel ?? fieldLabel("store.taxNumber", context.words)) : field.label;
    const label = named ? `${named}: ` : "";
    lines.push(
      <div key={field.key} className={`it-bh-${field.key}`} dir="auto" style={field.key === "name" ? { ...LINE, fontWeight: 700, fontSize: "1.3em" } : LINE}>
        {label}
        {value}
      </div>,
    );
  }
  const logo = showLogo ? (
    // eslint-disable-next-line @next/next/no-img-element -- printed markup
    <img
      className="it-bh-logo"
      src={context.store.logo!}
      alt=""
      draggable={false}
      style={
        logoPlacement === "top"
          ? { display: "block", height: "40%", maxWidth: "100%", objectFit: "contain", objectPosition: element.style.textAlign === "center" ? "center" : "left", marginBottom: mm(element.style.gapMm) }
          : { display: "block", height: "100%", maxWidth: "35%", objectFit: "contain", flex: "0 0 auto" }
      }
    />
  ) : null;
  const text = (
    <div className="it-bh-text" style={{ minWidth: 0, flex: "1 1 auto" }}>
      {lines}
    </div>
  );
  if (!logo) return text;
  if (logoPlacement === "top") {
    return (
      <div className="it-bh" style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
        {logo}
        {text}
      </div>
    );
  }
  return (
    <div className="it-bh" style={{ display: "flex", flexDirection: logoPlacement === "right" ? "row-reverse" : "row", columnGap: mm(element.style.gapMm * 2), height: "100%", minHeight: 0 }}>
      {logo}
      {text}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Customer address
// ---------------------------------------------------------------------------

/** A heading, then the customer's name, phone, email and address lines (main-app §5.7). */
export function CustomerAddressElement({ element, context, design }: ElementRenderProps<"customerAddress">) {
  const options = bindingOptions(element, design, context);
  const { fields, multiline, title } = element.config;
  const lines: ReactNode[] = [];
  for (const field of fields) {
    if (!field.visible) continue;
    if (field.key === "address") {
      const address = context.customer.addressLines.filter((line) => line.trim());
      if (address.length === 0) continue;
      const text = multiline ? address.join("\n") : address.join(", ");
      lines.push(
        <div key="address" className="it-ca-address" dir="auto" style={LINE}>
          {field.label ? `${field.label}: ` : ""}
          {formatDigits(text, options.format.digits)}
        </div>,
      );
      continue;
    }
    const value = fieldText(`customer.${field.key}` as FieldKey, context, options);
    if (value === null) continue;
    // G2: a tax ID is never printed bare; nor is a date (CRM 2 P33: when the points expire).
    const named =
      field.key === "taxId" || field.key === "pointsExpiry" ? (field.label ?? fieldLabel(`customer.${field.key}`, context.words)) : field.label;
    lines.push(
      <div key={field.key} className={`it-ca-${field.key}`} dir="auto" style={field.key === "name" ? { ...LINE, fontWeight: 700 } : LINE}>
        {named ? `${named}: ` : ""}
        {value}
      </div>,
    );
  }
  if (lines.length === 0) return null;
  return (
    <div className="it-ca">
      <Title text={title} className="it-ca-title" />
      {lines}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Sale summary (the `orderSummary` type)
// ---------------------------------------------------------------------------

/** The sale number, date and the other header facts as label: value rows. */
export function OrderSummaryElement({ element, context, design }: ElementRenderProps<"orderSummary">) {
  const options = bindingOptions(element, design, context);
  const rows: Array<{ key: string; label: string; value: string }> = [];
  for (const field of element.config.fields) {
    if (!field.visible) continue;
    const value = fieldText(field.key, context, options);
    if (value === null) continue;
    rows.push({ key: field.key, label: field.label ?? fieldLabel(field.key, context.words), value });
  }
  return <KeyValueRows rows={rows} labelAlign={element.config.labelAlign} valueAlign={element.config.valueAlign} gapMm={element.style.gapMm} />;
}

// ---------------------------------------------------------------------------
// Notes
// ---------------------------------------------------------------------------

/** The sale's note, the receipt's header or footer lines, or fixed text, under an optional heading. */
export function NotesElement({ element, context }: ElementRenderProps<"notes">) {
  const { source, text, title } = element.config;
  const body =
    source === "fixed"
      ? text?.trim() || null
      : source === "header"
        ? context.branch.header
        : source === "footer"
          ? context.branch.footer
          : context.sale.note;
  if (!body) return null;
  return (
    <div className="it-notes">
      <Title text={title} className="it-notes-title" />
      <div className="it-notes-body" dir="auto" style={LINE}>
        {body}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Price summary
// ---------------------------------------------------------------------------

/**
 * Subtotal … due as label: amount rows, zero rows hidden on request
 * (main-app §5.7). The tax row follows how the sale was taxed, as the till's
 * receipt does; `taxBreakdown`, `payments` and `extras` print a row per rate,
 * tender and extra line (D-P15).
 */
export function PriceSummaryElement({ element, context, design }: ElementRenderProps<"priceSummary">) {
  const options = bindingOptions(element, design, context);
  const rows: Array<{ key: string; label: string; value: string; bold?: boolean }> = [];
  for (const row of element.config.rows) {
    if (isListRow(row.key)) {
      priceListRows(row.key, context, options, row.hideWhenZero, { named: row.named === true, showBase: row.showBase === true }).forEach((entry, index) =>
        rows.push({ key: `${row.key}-${index}`, label: entry.label, value: entry.value, bold: row.bold }),
      );
      continue;
    }
    const amount = priceRowValue(row.key, context);
    const tax = row.key === "tax" ? priceTaxRow(row.label, context) : null;
    if (row.hideWhenZero && amount === 0 && !tax?.keepAtZero) continue;
    rows.push({
      key: row.key,
      label: tax?.label ?? row.label ?? priceRowLabel(row.key, context.words),
      value: formatAmount(amount, {
        currency: context.money.currency,
        format: options.format,
        locale: options.locale,
        deduction: (row.asDeduction || Boolean(tax?.deduction)) && amount !== 0,
      }),
      bold: row.bold,
    });
  }
  return <KeyValueRows rows={rows} labelAlign={element.config.labelAlign} valueAlign={element.config.valueAlign} gapMm={element.style.gapMm} />;
}
