import { demoPhone, type DemoUser } from "@/lib/install/demo/demo-shop";

/**
 * The demo's quotations (docs/QUOTATION_PLAN.md §6.3 W2-C): four price
 * offers, one in each state a buyer should see on the list and in the
 * Quotations report, written through the quotation service as a screen
 * would (createQuotation, acceptQuotation) and the one made into a sale
 * through createSale, so its numbers, prices and history are the app's own.
 *
 * - **converted**: Bright Office Ltd's stationery order, sent, accepted the
 *   next day and sold on account two days after it was issued.
 * - **sent**: a caterer named by hand (a walk-in, P2) with a Family Pack
 *   combo, still open.
 * - **expired**: a party order sent to a VIP customer whose last day has
 *   passed unsold.
 * - **draft**: the NGO's school-kit order, written yesterday, not sent yet.
 *
 * `DEMO_QUOTATIONS` is the plan as data, so the shop's audit (demo-audit.ts)
 * can check that every product and customer it names is the demo's own;
 * demo-quotation-steps.ts writes it on days that are fractions of the
 * history, as its other special days are. Runtime-free.
 */

export type DemoQuotationState = "converted" | "sent" | "expired" | "draft";

export interface DemoQuotationPlan {
  state: DemoQuotationState;
  /** A demo customer by name, or a walk-in named on the quotation. */
  customer: { name: string } | { walkIn: { name: string; phone: string; email: string } };
  /** Who writes it. */
  writer: DemoUser["key"];
  lines: Array<{ product: string; qty: number; percentOff?: number }>;
  note?: string;
}

export const DEMO_QUOTATIONS: readonly DemoQuotationPlan[] = [
  {
    state: "converted",
    customer: { name: "Bright Office Ltd" },
    writer: "manager",
    lines: [
      { product: "A4 Paper Ream", qty: 10, percentOff: 5 },
      { product: "Ballpoint Pens 10 Pack", qty: 5 },
      { product: "Sticky Notes", qty: 10 },
    ],
    note: "Delivered to your office with the next restock.",
  },
  {
    state: "sent",
    // On the demo's phone prefix, which no operator serves.
    customer: { walkIn: { name: "Shapla Catering", phone: demoPhone(941), email: "orders@shapla-catering.example.com" } },
    writer: "manager",
    lines: [
      { product: "Basmati Rice", qty: 25, percentOff: 5 },
      { product: "Soybean Oil 1L", qty: 12 },
      { product: "Family Pack", qty: 4 },
      { product: "Sugar", qty: 10 },
    ],
    note: "For the wedding on the 20th; we can deliver the day before.",
  },
  {
    state: "expired",
    customer: { name: "Ayesha Siddiqua" },
    writer: "owner",
    lines: [
      { product: "Butter Cookies 400g", qty: 20 },
      { product: "Orange Juice 1L", qty: 12 },
      { product: "Mineral Water 1.5L", qty: 24 },
    ],
    note: "Birthday party order.",
  },
  {
    state: "draft",
    customer: { name: "Hope Foundation" },
    writer: "manager",
    lines: [
      { product: "Notebook 200 Pages", qty: 50 },
      { product: "Ballpoint Pens 10 Pack", qty: 20 },
      { product: "Geometry Box", qty: 20 },
    ],
  },
];
