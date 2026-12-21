import "server-only";

import { addDays } from "@/lib/dates/business-time";
import { DEMO_QUOTATIONS, type DemoQuotationPlan, type DemoQuotationState } from "@/lib/install/demo/demo-quotations";
import type { DemoShop, DemoUser } from "@/lib/install/demo/demo-shop";
import { acceptQuotation, createQuotation, type QuotationActor, type QuotationView } from "@/lib/sales/quotations/quotations";

/**
 * The demo quotations (demo-quotations.ts) written on their days of the
 * history, through the quotation service and, for the one made into a sale,
 * createSale: run with the history's own events (demo-history.ts).
 */

/** What the history gives the quotations: its days, its people and its till. */
export interface DemoQuotationContext {
  shop: DemoShop;
  /** The history's days, oldest first; the last is today. */
  days: readonly string[];
  /** The history's special-day helper: a fraction of the days → a day's index. */
  dayFor: (fraction: number) => number;
  actor: (key: DemoUser["key"]) => QuotationActor;
  /** Sells a quotation's lines on account at Counter 1, as the till does (createSale with the quotation). */
  sellQuotation: (quotation: QuotationView, day: string, lines: Array<{ productId: string; variantId: string | null; qty: number; quotationLineId: string }>) => Promise<void>;
  /** What the main branch holds of a product now. */
  onHand: (productId: string) => Promise<number>;
  key: (...parts: Array<string | number>) => string;
}

/** One step of the plan: a day's index, the time and what it does. */
export interface DemoQuotationStep {
  day: number;
  hhmm: string;
  label: string;
  run: () => Promise<void>;
}

/** The quotations' steps, to be run with the history's own events (demo-history.ts). */
export function demoQuotationSteps(context: DemoQuotationContext, written: { count: number }): DemoQuotationStep[] {
  const { shop, days, dayFor } = context;
  const n = days.length;
  const today = days[n - 1]!;
  const productId = (name: string) => {
    const product = shop.products.find((entry) => entry.name === name);
    if (!product) throw new Error(`Demo quotation: no product "${name}"`);
    return product._id;
  };
  const customerId = (name: string) => {
    const customer = shop.customers.find((entry) => entry.name === name);
    if (!customer) throw new Error(`Demo quotation: no customer "${name}"`);
    return customer._id;
  };
  const plan = (state: DemoQuotationState) => DEMO_QUOTATIONS.find((entry) => entry.state === state)!;

  async function write(entry: DemoQuotationPlan, options: { send: boolean; validUntil?: string; ref: string }): Promise<QuotationView> {
    const quotation = await createQuotation(
      {
        locationId: shop.locations[0]!._id,
        ...("name" in entry.customer ? { customerId: customerId(entry.customer.name) } : { customer: entry.customer.walkIn }),
        lines: entry.lines.map((line) => ({
          productId: productId(line.product),
          qty: line.qty,
          ...(line.percentOff ? { lineDiscount: { type: "percent" as const, value: line.percentOff } } : {}),
        })),
        ...(entry.note ? { note: entry.note } : {}),
        ...(options.validUntil ? { validUntil: options.validUntil } : {}),
        send: options.send,
        requestKey: context.key("quote", options.ref),
      },
      context.actor(entry.writer),
    );
    written.count += 1;
    return quotation;
  }

  const steps: DemoQuotationStep[] = [];

  // Converted: issued and sent, accepted the next day, sold two days after it was issued
  // (all on one day when the history is short).
  const issued = dayFor(0.45);
  const soldOn = Math.max(issued, Math.min(issued + 2, n - 2));
  const acceptedOn = Math.min(issued + 1, soldOn);
  let office: QuotationView | null = null;
  steps.push({
    day: issued,
    hhmm: "10:40",
    label: "quotation for the office",
    run: async () => {
      office = await write(plan("converted"), { send: true, ref: "office" });
    },
  });
  steps.push({
    day: acceptedOn,
    hhmm: "13:10",
    label: "the office accepts its quotation",
    run: async () => {
      if (office) office = await acceptQuotation(office._id, context.actor(plan("converted").writer));
    },
  });
  steps.push({
    day: soldOn,
    hhmm: "16:20",
    label: "the office's quotation sold",
    run: async () => {
      if (!office) return;
      // What the shelf holds, at most what was quoted (P10): a short line sells less.
      const lines: Array<{ productId: string; variantId: string | null; qty: number; quotationLineId: string }> = [];
      for (const line of office.lines) {
        const qty = Math.min(line.qty, Math.floor(await context.onHand(line.productId)));
        if (qty > 0) lines.push({ productId: line.productId, variantId: line.variantId, qty, quotationLineId: line._id });
      }
      if (lines.length > 0) await context.sellQuotation(office, days[soldOn]!, lines);
    },
  });

  // Expired: sent with a week to run, its last day before today.
  const sentOn = dayFor(0.25);
  const lastDay = [addDays(days[sentOn]!, 7), addDays(today, -1)].sort()[0]!;
  steps.push({
    day: sentOn,
    hhmm: "17:30",
    label: "party quotation",
    run: async () => {
      await write(plan("expired"), { send: true, validUntil: lastDay < days[sentOn]! ? days[sentOn]! : lastDay, ref: "party" });
    },
  });

  // Sent and still open: Settings → Quotations' days to run.
  steps.push({
    day: Math.max(0, n - 3),
    hhmm: "12:15",
    label: "caterer's quotation",
    run: async () => {
      await write(plan("sent"), { send: true, ref: "caterer" });
    },
  });

  // A draft written yesterday.
  steps.push({
    day: Math.max(0, n - 2),
    hhmm: "17:10",
    label: "draft quotation",
    run: async () => {
      await write(plan("draft"), { send: false, ref: "ngo" });
    },
  });
  return steps;
}
