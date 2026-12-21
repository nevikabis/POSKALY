import { formatAmount, formatCurrency } from "@/lib/intl/money";

/** The wire's guest bill (lib/hotel/contracts/hotel-billing.ts `GuestBillSchema`). */
export interface GuestBillData {
  shop: { name: string; phone: string | null; address: string | null };
  currency: string;
  number: string;
  receipt: string | null;
  final: boolean;
  /** The shop's tax number with its name (Settings → Tax). */
  taxNumber?: string | null;
  payer: string;
  stay: { booking: string; arrival: string; departure: string; rooms: string[] } | null;
  lines: Array<{ label: string; qty: number; amount: string }>;
  serviceCharge: { label: string; amount: string } | null;
  discount: string;
  tax: string;
  pricesIncludeTax: boolean;
  total: string;
  roomCharges: Array<{ receipt: string | null; label: string; amount: string }>;
  payments: Array<{ kind: "deposit" | "payment" | "refund"; method: string | null; amount: string; at: string }>;
  balance: string;
  printedAt: string;
}

export type GuestBillWords = Record<"title" | "draft" | "bill" | "receipt" | "guest" | "room" | "stay" | "booking" | "phone" | "what" | "quantity" | "amount" | "discount" | "taxIncluded" | "taxAdded" | "total" | "roomCharges" | "payments" | "deposit" | "payment" | "refund" | "toPay" | "toGiveBack" | "paid" | "printed" | "signature" | "thanks", string>;

const escape = (value: unknown) => String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/**
 * Posmic POS-096 (D-824), POS-181 (ef28f4c0d, e5df08abd): the guest's bill as one printable page (A4, or saved as PDF by the
 * browser), drawn as the standard sale invoice is: the title over a rule, then the business, the guest and the bill's facts side
 * by side, one tight table, and the sums at the right (the VAT above the total) with the payments beside them, the guest's
 * signature and the footer. Posify has no check page or authority head (posmic POS-098, POS-165), so neither is drawn.
 * Pure: the words come in the reader's language and the dates and ways to pay already worded.
 */
export function guestBillHtml(bill: GuestBillData, words: GuestBillWords, say: { stay: string; at: (instant: string) => string; method: (method: string) => string }): string {
  const figure = (value: string | number) => escape(formatAmount(Number(value), bill.currency));
  const money = (value: string | number) => escape(formatCurrency(Number(value), bill.currency));
  const row = (label: string, value: string, strong = false) => `<tr${strong ? ' class="strong"' : ""}><td>${label}</td><td class="n">${value}</td></tr>`;
  const balance = Number(bill.balance);
  const business = `<div class="business"><h2>${escape(bill.shop.name)}</h2>${bill.shop.address ? `<p>${escape(bill.shop.address)}</p>` : ""}${bill.shop.phone ? `<p>${escape(words.phone)}: ${escape(bill.shop.phone)}</p>` : ""}${bill.taxNumber ? `<p>${escape(bill.taxNumber)}</p>` : ""}</div>`;
  const facts = [
    [words.bill, bill.number],
    ...(bill.receipt ? [[words.receipt, bill.receipt]] : []),
    ...(bill.stay ? [[words.room, bill.stay.rooms.join(", ")], [words.stay, say.stay], [words.booking, bill.stay.booking]] : []),
  ].filter(([, value]) => value);
  const guest = `<div class="guest"><h3>${escape(words.guest)}</h3><p class="name">${escape(bill.payer)}</p></div>`;
  const factList = `<div class="facts">${facts.map(([label, value]) => `<p><span>${escape(label)}</span><b>${escape(value)}</b></p>`).join("")}<p class="total"><span>${escape(words.total)}</span><b>${money(bill.total)}</b></p></div>`;
  const band = `<div class="band">${business}<div class="grow">${guest}</div>${factList}</div>`;
  const payments = bill.payments.length
    ? `<h3>${escape(words.payments)}</h3><table class="small"><tbody>${bill.payments.map((entry) => `<tr><td>${escape(words[entry.kind])}${entry.method ? ` · ${escape(say.method(entry.method))}` : ""}</td><td class="muted">${escape(say.at(entry.at))}</td><td class="n">${entry.kind === "refund" ? "-" : ""}${figure(entry.amount)}</td></tr>`).join("")}</tbody></table>`
    : "";
  const vat = Number(bill.tax) > 0 ? row(escape(bill.pricesIncludeTax ? words.taxIncluded : words.taxAdded), figure(bill.tax)) : "";
  const roomCharges = bill.roomCharges.length
    ? `<h3>${escape(words.roomCharges)}</h3><table class="small"><tbody>${bill.roomCharges.map((charge) => `<tr><td>${escape(charge.label)}</td><td class="n">${figure(charge.amount)}</td></tr>`).join("")}</tbody></table>`
    : "";
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escape(words.bill)} ${escape(bill.number)}</title>
<style>
@page{size:A4;margin:12mm}
body{font-family:system-ui,-apple-system,"Segoe UI","Noto Sans Ethiopic",sans-serif;margin:0 auto;color:#1f2933;font-size:11px;line-height:1.35}
p{margin:0}h2{font-size:13px;margin:0 0 2px}h3{font-size:11px;margin:10px 0 3px}
.muted{color:#52606d}
.title{font-size:24px;font-weight:700;line-height:1.2;margin:0;padding-bottom:8px;border-bottom:.3mm solid #cbd2d9}
.band{display:flex;gap:8mm;margin-top:10px;align-items:flex-start}.grow{flex:1;min-width:0}.band>.business{flex:1;min-width:0}
.business p,.guest p{color:#52606d}.guest h3{margin-top:0}.guest .name{color:#1f2933;font-weight:700}
.facts{width:54mm;flex:none}.facts p{display:flex;justify-content:space-between;gap:8px;margin-bottom:1px}.facts span{color:#52606d}.facts b{font-weight:600;text-align:right}
.facts .total{margin-top:6px;font-size:17px;font-weight:700}.facts .total span{color:#1f2933}
table{width:100%;border-collapse:collapse}th,td{padding:4px;text-align:left;vertical-align:top;border-bottom:1px solid #e4e7eb}
thead{display:table-header-group}th{background:#f1f3f5;font-weight:600;color:#1f2933}
.main{margin-top:12px}.n{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
table.small{font-size:10px;color:#52606d}table.small td{padding:2px 4px;border:none}
tr{break-inside:avoid}
.under{display:flex;gap:6mm;margin-top:10px;break-inside:avoid;align-items:flex-start}
.under .beside{flex:1;min-width:0}.under .beside h3{margin-top:0}.under .beside h3~h3{margin-top:8px}
.sum{width:72mm;flex:none;font-size:12px}.sum td{border:none;padding:2px 4px}.sum .strong td{font-weight:700;font-size:14px;border-top:1px solid #1f2933;padding-top:5px}
.sign{margin-top:22px;border-top:.3mm solid #1f2933;width:50mm;padding-top:3px;font-size:10px;color:#52606d}
footer{margin-top:14px;padding-top:4px;border-top:.3mm solid #cbd2d9;display:flex;justify-content:space-between;gap:12px;font-size:10px;color:#52606d;break-inside:avoid}
</style></head><body>
<h1 class="title">${escape(bill.final ? words.title : words.draft)}</h1>
${band}
<table class="main"><thead><tr><th>${escape(words.what)}</th><th class="n">${escape(words.quantity)}</th><th class="n">${escape(words.amount)} (${escape(bill.currency)})</th></tr></thead><tbody>
${bill.lines.map((line) => `<tr><td>${escape(line.label)}</td><td class="n">${escape(line.qty)}</td><td class="n">${figure(line.amount)}</td></tr>`).join("")}
${bill.serviceCharge ? `<tr><td>${escape(bill.serviceCharge.label)}</td><td class="n"></td><td class="n">${figure(bill.serviceCharge.amount)}</td></tr>` : ""}
</tbody></table>
<div class="under"><div class="beside">${payments}${roomCharges}<div class="sign">${escape(words.signature)}</div></div>
<table class="sum"><tbody>
${Number(bill.discount) > 0 ? row(escape(words.discount), `-${figure(bill.discount)}`) : ""}
${vat}
${row(escape(words.total), money(bill.total))}
${balance > 0.004 ? row(escape(words.toPay), money(balance), true) : balance < -0.004 ? row(escape(words.toGiveBack), money(-balance), true) : row(escape(words.paid), money(0), true)}
</tbody></table></div>
<footer><span>${escape(words.thanks)}</span><span>${escape(words.printed)}: ${escape(say.at(bill.printedAt))}</span></footer>
</body></html>`;
}

const KIND_WORDS: Record<string, string> = { ota_prepaid: "Prepaid to the booking site", credit: "On account" };
const ONLINE_PREFIX = "online:";

/**
 * Posmic POS-170 (D-896, till-core `kindWord`): a way of paying named for a person: the known word, else the code read as words
 * ("mobile_wallet" as "Mobile wallet", "online:bkash" as "Bkash (online)"), never the code itself. The caller tries its own
 * translated tender word first.
 */
export function kindWord(kind: string): string {
  const known = KIND_WORDS[kind];
  if (known) return known;
  if (kind.startsWith(ONLINE_PREFIX)) return `${kindWord(kind.slice(ONLINE_PREFIX.length))} (online)`;
  const spaced = kind.trim().replace(/[_-]+/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
