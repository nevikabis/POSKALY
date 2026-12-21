import { appBaseUrl } from "@/lib/app-url";
import { escapeHtml } from "@/lib/email/escape-html";
import type { NotificationTranslator } from "@/lib/notifications/notification-text";
import { formatPartyPhone } from "@/lib/parties/contact";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * The frame every email the business sends sits in (N1): its logo and name
 * from Settings → General at the top, the message, an optional button, and a
 * footer naming the business. Written in the recipient's language and
 * direction. Plain tables and inline styles: mail clients ignore the rest.
 *
 * The brand is never the product's own: an email reads as the business's.
 */

type BrandSettings = Pick<ISettingsData, "general"> & { appearance?: { primaryColor?: string } | null };

const HEX_COLOR = /^#[0-9a-f]{3}([0-9a-f]{3})?$/i;

/** An absolute URL for an email (a mail client has no base to resolve against). */
export function absoluteUrl(url: string | null | undefined): string | null {
  const value = url?.trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return value;
  if (value.startsWith("//")) return `https:${value}`;
  return `${appBaseUrl()}${value.startsWith("/") ? value : `/${value}`}`;
}

export function businessIdentity(settings: BrandSettings) {
  const name = settings.general?.storeName?.trim() || "";
  return {
    name,
    logoUrl: absoluteUrl(settings.general?.logoUrl),
    color: HEX_COLOR.test(settings.appearance?.primaryColor ?? "") ? settings.appearance!.primaryColor! : "#111827",
    address: settings.general?.storeAddress?.trim() || "",
    phone: formatPartyPhone(settings.general?.storePhone?.trim()),
    email: settings.general?.storeEmail?.trim() || "",
  };
}

export interface BrandedEmailParams {
  settings: BrandSettings;
  t: NotificationTranslator;
  /** The heading inside the card. */
  title: string;
  /** "Hello {name}," — omitted for a message to the staff. */
  greeting?: string | null;
  /** Paragraphs of plain text (escaped here). */
  paragraphs?: readonly string[];
  /** Ready HTML placed after the paragraphs (a table of rows, a code box). Escape its values. */
  bodyHtml?: string;
  action?: { label: string; url: string } | null;
  /** A line under the card, above the business's footer. */
  note?: string | null;
  /**
   * An offer's way out (docs/CRM_PLAN.md P17): "{text} {label}" under the
   * business's footer, the label linking to the unsubscribe page.
   */
  unsubscribe?: { text: string; label: string; url: string } | null;
}

export function brandedEmailHtml(params: BrandedEmailParams): string {
  const { t } = params;
  const brand = businessIdentity(params.settings);
  const dir = t.direction;
  const align = dir === "rtl" ? "right" : "left";
  const paragraphs = (params.paragraphs ?? [])
    .filter((text) => text.trim())
    .map((text) => `<p style="margin:0 0 12px;line-height:1.5;white-space:pre-wrap">${escapeHtml(text)}</p>`)
    .join("");
  const actionUrl = params.action ? absoluteUrl(params.action.url) : null;
  const button =
    params.action && actionUrl
      ? `<p style="margin:20px 0 4px"><a href="${escapeHtml(actionUrl)}" style="display:inline-block;background:${brand.color};color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">${escapeHtml(params.action.label)}</a></p>`
      : "";
  const contact = [brand.address, brand.phone, brand.email].filter(Boolean).map(escapeHtml).join(" · ");
  const unsubscribeUrl = params.unsubscribe ? absoluteUrl(params.unsubscribe.url) : null;
  const unsubscribe =
    params.unsubscribe && unsubscribeUrl
      ? `<p style="color:#71717a;font-size:12px;line-height:1.5;margin:0 4px 24px">${escapeHtml(params.unsubscribe.text)} <a href="${escapeHtml(unsubscribeUrl)}" style="color:#52525b;text-decoration:underline">${escapeHtml(params.unsubscribe.label)}</a></p>`
      : "";
  const header = brand.logoUrl
    ? `<img src="${escapeHtml(brand.logoUrl)}" alt="${escapeHtml(brand.name)}" style="max-height:48px;max-width:200px;display:block;margin:0 0 8px"/>${brand.name ? `<div style="font-size:16px;font-weight:700">${escapeHtml(brand.name)}</div>` : ""}`
    : `<div style="font-size:18px;font-weight:700">${escapeHtml(brand.name)}</div>`;

  return `<!doctype html><html lang="${t.locale}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(params.title)}</title></head>
<body style="margin:0;background:#f4f4f5;font-family:Helvetica,Arial,sans-serif;color:#111827;text-align:${align}">
<div style="max-width:560px;margin:24px auto;padding:0 12px" dir="${dir}">
  <div style="padding:8px 4px 16px">${header}</div>
  <div style="background:#ffffff;border-radius:12px;padding:24px;border:1px solid #e4e4e7">
    <h1 style="margin:0 0 16px;font-size:20px;line-height:1.3">${escapeHtml(params.title)}</h1>
    ${params.greeting ? `<p style="margin:0 0 12px">${escapeHtml(params.greeting)}</p>` : ""}
    ${paragraphs}
    ${params.bodyHtml ?? ""}
    ${button}
  </div>
  ${params.note ? `<p style="color:#52525b;font-size:13px;line-height:1.5;margin:16px 4px 0">${escapeHtml(params.note)}</p>` : ""}
  <p style="color:#71717a;font-size:12px;line-height:1.5;margin:16px 4px 24px">${escapeHtml(brand.name)}${contact ? `<br/>${contact}` : ""}</p>${unsubscribe ? `\n  ${unsubscribe}` : ""}
</div></body></html>`;
}

/** Label/value rows for an email body; values are escaped here unless marked as HTML. */
export function emailRowsHtml(rows: ReadonlyArray<readonly [string, string] | readonly [string, string, "html"]>): string {
  return `<table style="border-collapse:collapse;width:100%;margin:4px 0 12px">${rows
    .map(
      ([label, value, kind]) =>
        `<tr><td style="padding:6px 12px 6px 0;color:#52525b;vertical-align:top;white-space:nowrap">${escapeHtml(label)}</td><td style="padding:6px 0;vertical-align:top">${kind === "html" ? value : escapeHtml(value)}</td></tr>`,
    )
    .join("")}</table>`;
}
