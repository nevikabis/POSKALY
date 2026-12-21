import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelFolios, hotelReservationRooms, hotelReservations, hotelRoomNights, hotelRooms, saleLines, sales } from "@/lib/pg/schema";
import { resolveReceiptTemplate } from "../../settings/sections/receipt";
import { getSettingsLean } from "../../settings/settings-store";
import type { HotelViewer } from "../hotel-access";
import { round4 } from "../reports/folio-reconciliation-rules";
import { SERVICE_CHARGE_LABEL } from "../reports/service-charge-report";
import { folioBillOf } from "./folio-bill";
import { readFolio, type FolioView } from "./folio-store";

/**
 * Posmic POS-096 (D-824), POS-170 (D-896, 4bfeb41f8), POS-181 (ef28f4c0d): the guest's bill as a document: what the desk hands
 * over at check-out, or before it (the bill so far).
 *
 * Every amount is as the guest is charged it: from the final sale once the folio is billed (its lines, discount, VAT and total
 * as that sale holds them), else from the same sums the preview shows (`folioBillOf`), so paper and screen agree. Meals and
 * goods charged to the room are named with their own receipts and not taxed again. Anyone who may read the folio (its branch
 * checked by `readFolio`).
 *
 * Posify has no receipt policy, check page or authority head (posmic D-825, D-829, D-862): the bill carries the shop's own tax
 * number (Settings → Tax) and no check QR.
 */
export interface BillPayment {
  kind: "deposit" | "payment" | "refund";
  method: string | null;
  amount: number;
  at: string;
}

export interface GuestBill {
  shop: { name: string; phone: string | null; address: string | null };
  currency: string;
  number: string;
  /** The final sale's number; null while the bill is not made. */
  receipt: string | null;
  final: boolean;
  taxNumber: string | null;
  payer: string;
  stay: { booking: string; arrival: string; departure: string; rooms: string[] } | null;
  lines: Array<{ label: string; qty: number; amount: number }>;
  serviceCharge: { label: string; amount: number } | null;
  discount: number;
  tax: number;
  pricesIncludeTax: boolean;
  /** The bill with its service charge, discount and VAT. */
  total: number;
  roomCharges: Array<{ receipt: string | null; label: string; amount: number }>;
  payments: BillPayment[];
  /** Still to pay (below zero: to give back). */
  balance: number;
  printedAt: string;
}

const KINDS: Partial<Record<FolioView["money"][number]["kind"], BillPayment["kind"]>> = { deposit_charge: "deposit", folio_payment: "payment", ota_prepaid: "payment", deposit_refund: "refund", folio_refund: "refund" };

/** How the guest paid: deposits, payments, refunds (pure). POS-170: money prepaid to a booking site has no tender: its kind is its name. */
export function paymentsOnBill(folio: Pick<FolioView, "money">): BillPayment[] {
  return folio.money.flatMap((entry) => {
    const kind = KINDS[entry.kind];
    return kind ? [{ kind, method: entry.kind === "ota_prepaid" ? entry.kind : entry.method, amount: Math.abs(entry.amount), at: entry.at }] : [];
  });
}

/** Sales charged to the room: on their own receipts, paid with the bill (pure). */
export function roomChargesOnBill(folio: Pick<FolioView, "lines">): Array<{ receipt: string | null; label: string; amount: number }> {
  return folio.lines.filter((line) => line.open && line.kind === "room_charge").map((line) => ({ receipt: line.sourceSale?.number ?? null, label: line.description, amount: line.amount }));
}

/** What a sale's line came to as the guest paid it: the VAT put back where the sale's prices held it (pure). */
export function chargedForLine(line: { qty: number; unitPrice: number; taxable: number | null; tax: number | null }, pricesIncludeTax: boolean): number {
  const withTax = pricesIncludeTax && line.taxable && line.tax ? 1 + line.tax / line.taxable : 1;
  return Math.round(line.qty * line.unitPrice * withTax * 100) / 100;
}

const numbersOf = (line: { qty: unknown; unitPrice: unknown; taxable: unknown; tax: unknown }) => ({ qty: Number(line.qty), unitPrice: Number(line.unitPrice), taxable: Number(line.taxable ?? 0), tax: Number(line.tax ?? 0) });
const cents = (value: number) => Math.round(value * 100) / 100;

export async function guestBill(folioId: string, viewer: HotelViewer): Promise<GuestBill> {
  const folio = await readFolio(folioId, viewer);
  const [row] = await db.select().from(hotelFolios).where(eq(hotelFolios._id, folio.id)).limit(1);
  const settings = await getSettingsLean();
  const general = (settings.general ?? {}) as { storeName?: string; storePhone?: string; storeAddress?: string; defaultCurrency?: string };

  let bill: Pick<GuestBill, "lines" | "serviceCharge" | "discount" | "tax" | "pricesIncludeTax" | "total" | "balance">;
  if (folio.finalSale) {
    const [sale] = await db.select({ total: sales.total, tax: sales.tax, pricesIncludeTax: sales.pricesIncludeTax }).from(sales).where(eq(sales._id, folio.finalSale.id)).limit(1);
    const sold = await db.select({ label: saleLines.note, qty: saleLines.qty, unitPrice: saleLines.unitPrice, taxable: saleLines.taxable, tax: saleLines.tax }).from(saleLines).where(eq(saleLines.saleId, folio.finalSale.id)).orderBy(asc(saleLines.position));
    // The folio's own lines, as they were charged; the sale adds at most the service charge's line, worked back to what the guest
    // paid (without a discount it is what is left of the total, so the page adds up to the cent).
    const own = folio.lines.filter((line) => line.open && line.billedSaleId === folio.finalSale!.id);
    const inOrder = sold.length >= own.length;
    const lines = own.map((line, index) => {
      const paid = inOrder ? chargedForLine(numbersOf(sold[index]!), sale?.pricesIncludeTax === true) : line.amount;
      return { label: line.description, qty: line.quantity, amount: Math.abs(paid - line.amount) <= 0.05 ? line.amount : paid };
    });
    const charge = sold.length > own.length ? [...sold].reverse().find((line) => line.label?.startsWith(SERVICE_CHARGE_LABEL)) : undefined;
    const ownTotal = round4(lines.reduce((sum, line) => sum + line.amount, 0));
    const worked = charge ? chargedForLine(numbersOf(charge), sale?.pricesIncludeTax === true) : 0;
    const left = cents(Number(sale?.total ?? 0) - (sale?.pricesIncludeTax ? 0 : Number(sale?.tax ?? 0)) - ownTotal);
    const serviceAmount = charge && Math.abs(left - worked) < 0.05 ? left : worked;
    const charged = round4(ownTotal + serviceAmount);
    const total = round4(Number(sale?.total ?? folio.finalSale.total));
    const tax = round4(Number(sale?.tax ?? 0));
    const before = sale?.pricesIncludeTax ? charged : charged + tax;
    const discount = cents(before - total);
    bill = {
      lines,
      serviceCharge: charge ? { label: charge.label ?? "", amount: serviceAmount } : null,
      // A cent of rounding is no discount.
      discount: discount >= 0.05 ? discount : 0,
      tax,
      pricesIncludeTax: sale?.pricesIncludeTax === true,
      total,
      // Less than a cent left of a rounded settlement is nothing to pay or give back; `+ 0`: never −0.
      balance: folio.status === "closed" ? cents(folio.totals.balance) + 0 : folio.totals.balance,
    };
  } else {
    const { preview } = await folioBillOf(db, row!, null);
    const service = preview.lines.find((line) => line.kind === "service_charge");
    bill = {
      lines: preview.lines.filter((line) => line !== service).map((line) => ({ label: line.label, qty: line.qty, amount: line.amount })),
      serviceCharge: service ? { label: service.label, amount: service.amount } : null,
      discount: preview.discount,
      tax: preview.tax,
      pricesIncludeTax: preview.pricesIncludeTax,
      total: preview.total,
      balance: preview.balance,
    };
  }

  const paper = resolveReceiptTemplate(settings, null);
  const [booking] = folio.reservationId ? await db.select({ arrival: hotelReservations.arrival, departure: hotelReservations.departure, number: hotelReservations.number }).from(hotelReservations).where(eq(hotelReservations._id, folio.reservationId)).limit(1) : [];
  const rooms = folio.room ? [folio.room.number] : folio.reservationId ? await roomNumbersOf(folio.reservationId) : [];
  return {
    shop: { name: general.storeName?.trim() || "", phone: general.storePhone?.trim() || null, address: general.storeAddress?.trim() || null },
    currency: general.defaultCurrency || "USD",
    number: folio.number,
    receipt: folio.finalSale?.number ?? null,
    // POS-170: a bill that held only sales charged to the room, or nothing, closes without a sale of its own.
    final: Boolean(folio.finalSale) || folio.status === "closed",
    taxNumber: paper.taxNumber ? `${paper.taxNumberLabel || "Tax ID"}: ${paper.taxNumber}` : null,
    payer: folio.payer.name,
    stay: booking ? { booking: booking.number, arrival: booking.arrival, departure: booking.departure, rooms } : null,
    ...bill,
    roomCharges: roomChargesOnBill(folio),
    payments: paymentsOnBill(folio),
    printedAt: new Date().toISOString(),
  };
}

/** The booking's rooms as the guest knows them: each active line's room on its last night. */
async function roomNumbersOf(reservationId: string): Promise<string[]> {
  const nights = await db
    .select({ line: hotelRoomNights.reservationRoomId, number: hotelRooms.number, night: hotelRoomNights.night, status: hotelReservationRooms.status, active: hotelRoomNights.status })
    .from(hotelRoomNights)
    .innerJoin(hotelRooms, eq(hotelRooms._id, hotelRoomNights.roomId))
    .innerJoin(hotelReservationRooms, eq(hotelReservationRooms._id, hotelRoomNights.reservationRoomId))
    .where(eq(hotelRoomNights.reservationId, reservationId))
    .orderBy(asc(hotelRoomNights.night));
  const last = new Map<string, string>();
  for (const night of nights) if (night.active === "active" && night.status === "active") last.set(String(night.line), night.number);
  return [...new Set(last.values())].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
}
