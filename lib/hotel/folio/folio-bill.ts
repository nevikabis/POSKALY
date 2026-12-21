import { db } from "@/lib/pg/client";
import { hotelFolios, type HotelFolioLineKind, type HotelFolioRow } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { eq } from "drizzle-orm";
import { canAccessLocation } from "../../access/scope";
import { NotFoundError, ValidationError } from "../../api/errors";
import { findCustomerForSale } from "../../customers/customers";
import { businessDay, resolveTimeZone } from "../../dates/business-time";
import { quantizeToCurrency } from "../../intl/money";
import { getSettingsLean } from "../../settings/settings-store";
import { computeSaleTotals, type SaleItemInput } from "../../tax/sale-totals";
import { resolveSaleTaxExemption } from "../../tax/sale-tax";
import { readTaxSettings } from "../../tax/tax-settings";
import { loadTaxTables, resolveProductTaxGroups } from "../../tax/tax-data";
import { FRONT_DESK_KEYS, requireDesk, type HotelActor } from "../front-desk/front-desk-access";
import { idOrNotFound, round4 } from "../hotel-access";
import { readHotelBilling, SERVICE_CHARGE_KINDS, TAX_FREE, taxGroupOfKind, type FolioTaxKey, type HotelBilling } from "./billing-settings";
import { folioTotals, openLines } from "./folio-rules";
import { folioLinesOf, folioMoneyOf } from "./folio-store";

/**
 * HC lane B (D-811, HC-05, HC-08): a folio's final bill worked out once, the same way for its preview and for the sale that
 * bills it. Each unbilled open line is a custom line of the bill in the tax group the folio tax map gives its kind
 * (billing-settings.ts: the platform's); the shop's service charge, when on, is one more line, a percent of the room's or food
 * and drink lines, in the map's `service_charge` group (so the VAT is on the total with it, Q1). The bill's discount is the
 * sale's own (shared over every line, the service charge's too, which comes to the charge on the discounted lines). The tax is
 * the sale path's own arithmetic (`computeSaleTotals`, the store's prices-include-tax, rounding and the payer's exemption).
 *
 * A sale charged to the room (`room_charge`) was billed by its own POS sale, tax and all: it is never a line here, never in
 * the service charge's base; the bill shows it beside (`roomCharges`) and the balance counts it once.
 *
 * The preview names the folio's `version`; the confirm (folio-billing.ts `settleFolio`) sends it back, and a folio changed
 * meanwhile (a room charge, a payment, a deposit) refuses the confirm with a new preview.
 */

export interface FolioDiscountInput {
  type: "amount" | "percent";
  value: number;
  reason?: string | null;
}

export interface FolioBillLine {
  /** The folio line billed (null for the service charge's line). */
  lineId: string | null;
  kind: HotelFolioLineKind | "service_charge";
  label: string;
  qty: number;
  price: number;
  /** qty × price, before the bill's discount. */
  amount: number;
  /** Its tax on the bill (after the discount's share). */
  tax: number;
  /** The tax group it is sold in: a group's id, `none` (tax free), or null (the shop's default). */
  taxGroup: string | null;
  taxGroupName: string | null;
}

export interface FolioBillPreview {
  folioId: string;
  folioNumber: string;
  /** The folio's version this preview was worked on; the confirm sends it back. */
  version: number;
  status: HotelFolioRow["status"];
  currency: string;
  lines: FolioBillLine[];
  serviceCharge: { percent: number; on: HotelBilling["serviceChargeOn"]; base: number; amount: number } | null;
  /** The bill before its discount, its discount, its tax and its total (what the final sale will come to). */
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  pricesIncludeTax: boolean;
  /** Sales charged to the room, billed by their own POS sale (not billed again). */
  roomCharges: Array<{ saleNumber: string | null; amount: number }>;
  /** What the folio holds already billed (the room charges; a billed folio's final sale). */
  billedBefore: number;
  /** Payments less refunds taken on the folio, and the deposits held on it (applied at the settlement). */
  paid: number;
  deposits: number;
  /** billedBefore + total − paid − deposits: what the guest owes (below 0: what goes back). */
  balance: number;
}

/** The custom lines the final sale sells (createSale's `lines`, with `lineTaxGroups`). */
export interface FolioSaleLine {
  productId: "";
  label: string;
  qty: number;
  price: number;
  customTaxGroup: string | null;
  /** The folio line billed (null: the service charge). */
  lineId: string | null;
}

/** The service charge's base and amount on these lines (pure). */
export function serviceChargeOf(lines: ReadonlyArray<{ kind: string; amount: number }>, billing: Pick<HotelBilling, "serviceChargeOn" | "serviceChargePercent">, currency: string): { base: number; amount: number } | null {
  if (billing.serviceChargeOn === "off" || !(billing.serviceChargePercent > 0)) return null;
  const kinds = SERVICE_CHARGE_KINDS[billing.serviceChargeOn] as readonly string[];
  const base = quantizeToCurrency(lines.filter((line) => kinds.includes(line.kind)).reduce((sum, line) => sum + line.amount, 0), currency);
  if (!(base > 0)) return null;
  const amount = quantizeToCurrency((base * billing.serviceChargePercent) / 100, currency);
  return amount > 0 ? { base, amount } : null;
}

/** The discount's problems (pure); none when no discount is given. */
export function discountProblems(discount: FolioDiscountInput | null | undefined): Record<string, string[]> {
  if (!discount) return {};
  if (discount.type !== "amount" && discount.type !== "percent") return { "discount.type": ["An amount or a percent"] };
  if (typeof discount.value !== "number" || !Number.isFinite(discount.value) || discount.value < 0) return { "discount.value": ["An amount of 0 or more"] };
  if (discount.type === "percent" && discount.value > 100) return { "discount.value": ["At most 100%"] };
  return {};
}

/**
 * The folio's final bill worked out now (no write). Internal: the preview, the settlement's check and the final sale all
 * call it, so the three agree.
 */
export async function folioBillOf(
  executor: Executor,
  folio: HotelFolioRow,
  discount: FolioDiscountInput | null,
): Promise<{ preview: FolioBillPreview; saleLines: FolioSaleLine[] }> {
  const settings = await getSettingsLean();
  const currency = settings.general?.defaultCurrency || "USD";
  const q = (value: number) => quantizeToCurrency(value, currency);
  const [lines, money, billing, tables] = await Promise.all([folioLinesOf(executor, folio._id), folioMoneyOf(executor, folio), readHotelBilling(executor), loadTaxTables()]);
  const open = openLines(lines);
  const unbilled = folio.status === "open" ? open.filter((line) => line.billedSaleId === null) : [];
  const saleLines: FolioSaleLine[] = unbilled.map((line) => {
    // A line's amount is its quantity × unit price; should the two ever disagree, the amount wins (as finalSaleLinesOf).
    const exact = Math.abs(round4(line.quantity * line.unitPrice) - line.amount) < 0.00005;
    const key = (line.kind === "room_charge" ? "extra" : line.kind) as FolioTaxKey;
    return { productId: "", lineId: line._id, label: line.description.slice(0, 200), qty: exact ? line.quantity : 1, price: q(exact ? line.unitPrice : line.amount), customTaxGroup: taxGroupOfKind(billing, key) };
  });
  const kindOf = new Map(unbilled.map((line) => [line._id, line.kind]));
  const service = serviceChargeOf(
    saleLines.map((line) => ({ kind: kindOf.get(line.lineId ?? "") ?? "", amount: q(line.qty * line.price) })),
    billing,
    currency,
  );
  if (service) {
    saleLines.push({ productId: "", lineId: null, label: `Service charge (${round4(billing.serviceChargePercent)}%)`, qty: 1, price: service.amount, customTaxGroup: taxGroupOfKind(billing, "service_charge") });
  }
  // The tax groups as the sale path resolves a custom line's (the branch's override included).
  const wanted = [...new Set(saleLines.map((line) => line.customTaxGroup).filter((key): key is string => key !== null && key !== TAX_FREE))];
  const groups = await resolveProductTaxGroups(
    [{ _id: "custom", kind: "service", chargeTax: true, taxGroupId: null, categoryId: null }, ...wanted.map((groupId) => ({ _id: `group:${groupId}`, kind: "service" as const, chargeTax: true, taxGroupId: groupId, categoryId: null }))],
    { locationId: folio.locationId },
  );
  const groupOf = (key: string | null) => (key === null ? (groups.get("custom") ?? null) : key === TAX_FREE ? null : (groups.get(`group:${key}`) ?? groups.get("custom") ?? null));
  const customer = folio.payerCustomerId ? await findCustomerForSale(folio.payerCustomerId) : null;
  const exemption = resolveSaleTaxExemption(null, {
    permissions: [],
    customer,
    day: businessDay(new Date(), resolveTimeZone(settings.general?.timezone)),
    settings: readTaxSettings(settings.tax),
  });
  const items: SaleItemInput[] = saleLines.map((line) => ({ price: line.price, quantity: line.qty, lineDiscount: null, group: groupOf(line.customTaxGroup) }));
  const totals = computeSaleTotals({
    items,
    discount: discount && discount.value > 0 ? { type: discount.type, value: discount.value } : null,
    pricesIncludeTax: tables.pricesIncludeTax,
    exempt: Boolean(exemption),
    rounding: tables.rounding,
    currency,
  });
  const before = folioTotals(lines, money);
  const roomCharges = open.filter((line) => line.kind === "room_charge" && line.billedSaleId !== null).map((line) => ({ saleNumber: line.sourceSaleNumber ?? null, amount: line.amount }));
  const total = saleLines.length ? q(totals.total) : 0;
  const preview: FolioBillPreview = {
    folioId: folio._id,
    folioNumber: folio.number,
    version: folio.version,
    status: folio.status,
    currency,
    lines: saleLines.map((line, index) => {
      const group = groupOf(line.customTaxGroup);
      return {
        lineId: line.lineId,
        kind: line.lineId ? (kindOf.get(line.lineId) ?? "extra") : "service_charge",
        label: line.label,
        qty: line.qty,
        price: line.price,
        amount: q(line.qty * line.price),
        tax: q(totals.lineTaxes[index] ?? 0),
        taxGroup: line.customTaxGroup,
        taxGroupName: group ? String((group as { name?: unknown }).name ?? "") || null : line.customTaxGroup === TAX_FREE ? TAX_FREE : null,
      };
    }),
    serviceCharge: service ? { percent: billing.serviceChargePercent, on: billing.serviceChargeOn, base: service.base, amount: service.amount } : null,
    subtotal: saleLines.length ? q(totals.subtotal) : 0,
    discount: saleLines.length ? q(totals.totalDiscount) : 0,
    tax: saleLines.length ? q(totals.tax) : 0,
    total,
    pricesIncludeTax: tables.pricesIncludeTax,
    roomCharges,
    billedBefore: before.billed,
    paid: before.paid,
    deposits: before.deposits,
    // Four places first, as the settlement reads it (`folioTotals`): the same half cent rounds the same way (POS-161).
    balance: q(round4(before.billed + total - before.paid - before.deposits)),
  };
  return { preview, saleLines };
}

/** HC-08: the bill's preview at the desk (`hotel.folio`): the lines, the discount, the VAT, the service charge, the deposits and the balance. */
export async function previewFolioBill(folioId: string, input: { discount?: FolioDiscountInput | null }, actor: HotelActor): Promise<FolioBillPreview> {
  requireDesk(actor.viewer, FRONT_DESK_KEYS.folio);
  const issues = discountProblems(input.discount);
  if (Object.keys(issues).length) throw new ValidationError(issues);
  const id = idOrNotFound(folioId, "Folio not found");
  const [folio] = await db.select().from(hotelFolios).where(eq(hotelFolios._id, id)).limit(1);
  if (!folio || !canAccessLocation(actor.viewer.scope, folio.locationId)) throw new NotFoundError("Folio not found");
  return (await folioBillOf(db, folio, input.discount ?? null)).preview;
}

/**
 * HC lane B (D-811, HC-34): what custom lines in their tax groups come to (tax included), as the sale path will charge them at
 * this branch to this payer: a supplemental invoice paid whole by one way at the desk.
 */
export async function quoteCustomLines(lines: ReadonlyArray<{ price: number; qty: number; customTaxGroup: string | null }>, where: { locationId: string; payerCustomerId: string | null }): Promise<number> {
  const settings = await getSettingsLean();
  const currency = settings.general?.defaultCurrency || "USD";
  const tables = await loadTaxTables();
  const wanted = [...new Set(lines.map((line) => line.customTaxGroup).filter((key): key is string => key !== null && key !== TAX_FREE))];
  const groups = await resolveProductTaxGroups(
    [{ _id: "custom", kind: "service", chargeTax: true, taxGroupId: null, categoryId: null }, ...wanted.map((groupId) => ({ _id: `group:${groupId}`, kind: "service" as const, chargeTax: true, taxGroupId: groupId, categoryId: null }))],
    { locationId: where.locationId },
  );
  const groupOf = (key: string | null) => (key === null ? (groups.get("custom") ?? null) : key === TAX_FREE ? null : (groups.get(`group:${key}`) ?? groups.get("custom") ?? null));
  const customer = where.payerCustomerId ? await findCustomerForSale(where.payerCustomerId) : null;
  const exemption = resolveSaleTaxExemption(null, { permissions: [], customer, day: businessDay(new Date(), resolveTimeZone(settings.general?.timezone)), settings: readTaxSettings(settings.tax) });
  const totals = computeSaleTotals({
    items: lines.map((line) => ({ price: quantizeToCurrency(line.price, currency), quantity: line.qty, lineDiscount: null, group: groupOf(line.customTaxGroup) })),
    pricesIncludeTax: tables.pricesIncludeTax,
    exempt: Boolean(exemption),
    rounding: tables.rounding,
    currency,
  });
  return quantizeToCurrency(totals.total, currency);
}
