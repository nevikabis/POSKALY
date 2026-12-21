import "server-only";

import { and, count, eq, inArray, isNotNull, isNull, lt, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { DEMO_ACCOUNTS } from "@/config/demo-credentials";
import { reliabilityReport } from "@/lib/accounting/reliability";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { findLedgerDrift } from "@/lib/inventory/stock-ledger-reconcile";
import { findLoyaltyDrift } from "@/lib/loyalty/loyalty";
import { buildBarcodeRegistryEntries } from "@/lib/products/barcode-registry";
import { getDb } from "@/lib/pg/client";
import {
  authAccounts,
  authTwoFactors,
  barcodeRegistry,
  campaignRecipients,
  campaigns,
  categories,
  couponRedemptions,
  coupons,
  customerConsentEvents,
  customerReceipts,
  customerSegments,
  customers,
  emailDeliveries,
  expenses,
  giftCardTransactions,
  goodsReceipts,
  kiosks,
  kioskOrders,
  locations,
  loyaltyTransactions,
  messageTemplates,
  products,
  purchaseOrders,
  purchaseReturns,
  quotations,
  registers,
  registerSessions,
  roles,
  saleReturns,
  sales,
  saleTenders,
  smsDeliveries,
  stockAdjustments,
  suppliers,
  supplierBills,
  supplierPayments,
  taxGroups,
  transfers,
  users,
} from "@/lib/pg/schema";
import { CREDENTIAL_FIELD_PATHS } from "@/lib/settings/credential-fields";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { DEMO_KIOSK_ORDER_COUNTS } from "@/lib/install/demo/demo-kiosk-history";
import { auditDemoShop } from "@/lib/install/demo/demo-audit";
import type { DemoShop } from "@/lib/install/demo/demo-shop";

/**
 * The seed's audit over the database: what `pnpm db:seed --template=demo`
 * must leave behind, and what `pnpm db:seed:audit` re-checks at any time.
 *
 * 1. The demo data keeps its own contract (demo-audit.ts).
 * 2. Every demo record is in the database with its fixed id, and the barcode
 *    registry holds exactly the catalogue's barcodes.
 * 3. No credential beyond the three demo logins: sign-in rows only for
 *    config/demo-credentials.ts's people, no register PIN, no two-factor
 *    secret, no SMTP/SMS/storage key in Settings.
 * 4. With the history: stock levels equal the sum of their movements and the
 *    product caches equal their levels; the books check (G3) finds nothing
 *    wrong — the trial balance is zero, every journal balances, every
 *    document posted exactly what the rules say, no recovery waits, the
 *    control accounts equal their records (inventory = the stock valuation,
 *    receivables, payables, gift card, loyalty and store credit
 *    liabilities), and the balance caches equal their documents; and every
 *    flow the demo promises happened at least once.
 * 5. With the history, its marketing (CRM P22): every offer went to a
 *    customer who had agreed on that channel by then and is in their message
 *    history, nothing reached the SMS or email outbox, and (on a full run)
 *    the templates, segments, coupon and sent campaigns the pages promise
 *    are there, a customer said no and the coupon was used at the till.
 */

export interface AuditCheck {
  name: string;
  ok: boolean;
  detail?: string;
}

export interface DemoAuditReport {
  ok: boolean;
  checks: AuditCheck[];
}

/** How many rows of `table` match `where` (all of them without one). */
async function rows(table: PgTable, where?: SQL): Promise<number> {
  const [row] = await getDb().select({ n: count() }).from(table).where(where);
  return Number(row?.n ?? 0);
}

export async function auditDemoBusiness(shop: DemoShop, options: { history: boolean; coverage?: boolean }): Promise<DemoAuditReport> {
  const db = getDb();
  const checks: AuditCheck[] = [];
  const check = (name: string, problems: string[]) =>
    checks.push({ name, ok: problems.length === 0, ...(problems.length ? { detail: problems.slice(0, 8).join("; ") + (problems.length > 8 ? ` (+${problems.length - 8} more)` : "") } : {}) });

  // 1. The data's own contract.
  check("The demo data keeps its contract", auditDemoShop(shop).errors);

  // 2. In the database, with its ids.
  const missing: string[] = [];
  const present = async (label: string, table: PgTable, idColumn: AnyPgColumn, wanted: string[]) => {
    if (wanted.length === 0) return;
    const found = new Set((await db.select({ id: idColumn }).from(table).where(inArray(idColumn, wanted))).map((row) => String(row.id)));
    const absent = wanted.filter((id) => !found.has(id));
    if (absent.length) missing.push(`${absent.length} ${label}`);
  };
  await present("branches", locations, locations._id, shop.locations.map((entry) => entry._id));
  await present("registers", registers, registers._id, shop.registers.map((entry) => entry._id));
  await present("kiosks", kiosks, kiosks._id, shop.kiosks.map((entry) => entry._id));
  await present("people", users, users.id, shop.users.map((entry) => entry._id));
  await present("categories", categories, categories._id, shop.categories.map((entry) => entry._id));
  await present("tax groups", taxGroups, taxGroups._id, shop.taxGroups.map((entry) => entry._id));
  await present("products", products, products._id, shop.products.map((entry) => entry._id));
  await present("suppliers", suppliers, suppliers._id, shop.suppliers.map((entry) => entry._id));
  await present("customers", customers, customers._id, shop.customers.map((entry) => entry._id));
  const systemRoles = await db.select({ _id: roles._id, slug: roles.slug }).from(roles).where(eq(roles.isSystem, true));
  const people = await db.select({ id: users.id, roleId: users.roleId }).from(users).where(inArray(users.id, shop.users.map((user) => user._id)));
  for (const user of shop.users) {
    const stored = people.find((entry) => entry.id === user._id);
    const role = systemRoles.find((entry) => entry._id === stored?.roleId);
    if (stored && role?.slug !== user.roleSlug) missing.push(`${user.name} holds ${role?.slug ?? "no role"}, not ${user.roleSlug}`);
  }
  const wantedCodes = new Set(shop.products.flatMap((product) => buildBarcodeRegistryEntries(product).map((entry) => entry.valueNormalized)));
  const registry = shop.products.length
    ? await db
        .select({ valueNormalized: barcodeRegistry.valueNormalized })
        .from(barcodeRegistry)
        .where(inArray(barcodeRegistry.productId, shop.products.map((product) => product._id)))
    : [];
  const registered = new Set(registry.map((row) => row.valueNormalized));
  const unregistered = [...wantedCodes].filter((code) => !registered.has(code));
  if (unregistered.length) missing.push(`${unregistered.length} barcodes not in the registry`);
  if (registered.size !== registry.length) missing.push("a barcode is registered twice");
  check("Every demo record is in the database with its id", missing);

  const demoKiosks = shop.kiosks.length
    ? await db
        .select({ _id: kiosks._id, tokenHash: kiosks.tokenHash, pairingCodeHash: kiosks.pairingCodeHash, pairedAt: kiosks.pairedAt })
        .from(kiosks)
        .where(inArray(kiosks._id, shop.kiosks.map((entry) => entry._id)))
    : [];
  const kioskProblems = demoKiosks.length === shop.kiosks.length && demoKiosks.every((kiosk) => !kiosk.tokenHash && !kiosk.pairingCodeHash && !kiosk.pairedAt)
    ? []
    : ["the Bakery kiosk must exist and remain unpaired"];
  check("The demo kiosk is unpaired and has no device credential", kioskProblems);

  // 3. No credential beyond the demo logins.
  const leaks: string[] = [];
  const loginEmails = [...new Set(Object.values(DEMO_ACCOUNTS).map((account) => account.email))];
  const loginUsers = await db.select({ id: users.id }).from(users).where(inArray(users.email, loginEmails));
  const allowed = new Set(loginUsers.map((user) => user.id));
  const credentialRows = await db.select({ userId: authAccounts.userId }).from(authAccounts).where(isNotNull(authAccounts.password));
  const strangers = credentialRows.filter((row) => !allowed.has(row.userId));
  if (strangers.length) leaks.push(`${strangers.length} sign-in row(s) for people outside config/demo-credentials.ts`);
  const demoIds = shop.users.map((user) => user._id);
  const withPin = demoIds.length ? await rows(users, and(inArray(users.id, demoIds), isNotNull(users.posPinHash))) : 0;
  if (withPin) leaks.push(`${withPin} register PIN(s)`);
  const twoFactor = await rows(authTwoFactors);
  if (twoFactor) leaks.push(`${twoFactor} two-factor secret(s)`);
  const settings = (await getSettingsLean()) as unknown as Record<string, unknown>;
  check("New kiosk intake is disabled by default", normalizePosSettings(settings.pos).kiosk.enabled ? ["Settings enables public kiosk intake"] : []);
  for (const path of CREDENTIAL_FIELD_PATHS) {
    const value = path.split(".").reduce<unknown>((node, part) => (node && typeof node === "object" ? (node as Record<string, unknown>)[part] : undefined), settings);
    if (typeof value === "string" && value.trim()) leaks.push(`Settings holds ${path}`);
  }
  check("No credential beyond the demo logins", leaks);

  if (options.history) {
    // 4. Stock and books.
    const drift = await findLedgerDrift();
    check(
      "Stock levels equal their movements; product stock equals its levels",
      [...drift.levels.map((row) => `level ${JSON.stringify(row)}`), ...drift.caches.map((row) => `cache ${JSON.stringify(row)}`)],
    );
    const loyaltyDrift = await findLoyaltyDrift({ limit: 50 });
    check("Points balances equal their rows", loyaltyDrift.map((row) => `${row.customerId}: ${row.cache} ≠ ${row.truth}`));
    const books = await reliabilityReport({ documents: true });
    check("The trial balance is zero", books.trialBalance.balanced ? [] : [`debit ${books.trialBalance.debit} ≠ credit ${books.trialBalance.credit}`]);
    check(
      "The control accounts equal their records (inventory = valuation, receivables, payables, liabilities)",
      books.controls.filter((control) => !control.matches).map((control) => `${control.key}: books ${control.books}, records ${control.subLedger}${control.error ? ` (${control.error})` : ""}`),
    );
    check(
      "The books check finds nothing (journals, documents, recoveries, balances)",
      books.issues.map((issue) => `${issue.severity} ${issue.kind}${issue.source ? ` ${issue.source}` : ""}: ${issue.detail}`),
    );
    if (books.documents.stoppedEarly) check("The documents check ran to the end", ["it stopped early"]);

    const kioskRows = shop.kiosks.length
      ? await db
          .select({
            id: kioskOrders._id,
            status: kioskOrders.status,
            estimatedTotal: kioskOrders.estimatedTotal,
            saleId: kioskOrders.saleId,
            paidAt: kioskOrders.paidAt,
            placedAt: kioskOrders.placedAt,
            saleTotal: sales.total,
            saleStatus: sales.status,
            salePaymentStatus: sales.paymentStatus,
            saleDue: sales.due,
            soldAt: sales.soldAt,
          })
          .from(kioskOrders)
          .leftJoin(sales, eq(kioskOrders.saleId, sales._id))
          .where(inArray(kioskOrders.kioskId, shop.kiosks.map((entry) => entry._id)))
      : [];
    const kioskCounts = new Map<string, number>();
    for (const row of kioskRows) kioskCounts.set(row.status, (kioskCounts.get(row.status) ?? 0) + 1);
    const kioskHistoryProblems: string[] = [];
    if (kioskRows.length !== DEMO_KIOSK_ORDER_COUNTS.total) kioskHistoryProblems.push(`${kioskRows.length} kiosk orders, expected ${DEMO_KIOSK_ORDER_COUNTS.total}`);
    for (const [status, expected] of Object.entries({ handed_over: DEMO_KIOSK_ORDER_COUNTS.handedOver, cancelled: DEMO_KIOSK_ORDER_COUNTS.cancelled, expired: DEMO_KIOSK_ORDER_COUNTS.expired })) {
      if ((kioskCounts.get(status) ?? 0) !== expected) kioskHistoryProblems.push(`${kioskCounts.get(status) ?? 0} ${status}, expected ${expected}`);
    }
    const converted = kioskRows.filter((row) => row.status === "handed_over");
    if (converted.length !== DEMO_KIOSK_ORDER_COUNTS.handedOver || converted.some((row) => !row.saleId || row.saleTotal !== row.estimatedTotal || row.saleStatus !== "completed" || row.salePaymentStatus !== "paid" || row.saleDue !== 0 || row.paidAt?.getTime() !== row.soldAt?.getTime())) {
      kioskHistoryProblems.push("converted kiosk orders need one fully paid, matching sale at the same timestamp");
    }
    if (kioskRows.filter((row) => row.status === "cancelled" || row.status === "expired").some((row) => row.saleId)) kioskHistoryProblems.push("cancelled or expired kiosk orders must have no sale");
    check("The 14-day kiosk history has the promised counts and valid linked sales", kioskHistoryProblems);

    // 5. Marketing (CRM P22): every offer went to someone who had agreed on that channel by
    // then, each offer is in the customer's history, and nothing reached an outbox.
    const offerProblems: string[] = [];
    const [withoutConsent] = await db
      .select({ n: count() })
      .from(campaignRecipients)
      .where(
        and(
          inArray(campaignRecipients.status, ["queued", "sent", "delivered", "failed"]),
          sql`coalesce((
            select ${customerConsentEvents.toState} from ${customerConsentEvents}
            where ${customerConsentEvents.customerId} = ${campaignRecipients.customerId}
              and ${customerConsentEvents.channel} = ${campaignRecipients.channel}
              and ${customerConsentEvents.at} <= ${campaignRecipients.queuedAt}
            order by ${customerConsentEvents.at} desc, ${customerConsentEvents._id} desc limit 1
          ), 'not_asked') <> 'subscribed'`,
        ),
      );
    if (Number(withoutConsent?.n ?? 0) > 0) offerProblems.push(`${withoutConsent!.n} offer(s) to customers who had not agreed`);
    const [unrecorded] = await db
      .select({ n: count() })
      .from(campaignRecipients)
      .where(and(inArray(campaignRecipients.status, ["sent", "delivered", "failed"]), isNull(campaignRecipients.customerMessageId)));
    if (Number(unrecorded?.n ?? 0) > 0) offerProblems.push(`${unrecorded!.n} offer(s) missing from the customers' message history`);
    const queuedForReal = (await rows(smsDeliveries, eq(smsDeliveries.category, "marketing"))) + (await rows(emailDeliveries, eq(emailDeliveries.category, "marketing")));
    if (queuedForReal > 0) offerProblems.push(`${queuedForReal} offer(s) in the SMS or email outbox: a demo sends nothing`);
    check("Offers went only to customers who agreed, and none was really sent", offerProblems);

    if (options.coverage !== false) {
      const gaps: string[] = [];
      const atLeast = async (label: string, count: Promise<number>) => {
        if ((await count) < 1) gaps.push(label);
      };
      // A sale's tenders are rows of their own: a split sale is one with two of them.
      const splitSales = db
        .select({ saleId: saleTenders.saleId })
        .from(saleTenders)
        .groupBy(saleTenders.saleId)
        .having(sql`count(*) >= 2`);
      await atLeast("a register closed with its Z", rows(registerSessions, eq(registerSessions.status, "closed")));
      await atLeast("a sale split over two tenders", rows(sales, inArray(sales._id, splitSales)));
      await atLeast("a deposit and its balance", rows(saleTenders, eq(saleTenders.kind, "balance")));
      await atLeast("a credit sale", rows(sales, eq(sales.dueKind, "credit")));
      await atLeast("a customer receipt", rows(customerReceipts));
      await atLeast("a return", rows(saleReturns));
      await atLeast("a return refunded to store credit", rows(saleReturns, eq(saleReturns.refundMethod, "store_credit")));
      await atLeast("a store credit tender", rows(saleTenders, eq(saleTenders.method, "store_credit")));
      await atLeast("loyalty earned", rows(loyaltyTransactions, eq(loyaltyTransactions.kind, "earn")));
      await atLeast("loyalty redeemed at the till", rows(loyaltyTransactions, eq(loyaltyTransactions.kind, "redeem")));
      await atLeast("a gift card sold", rows(giftCardTransactions, eq(giftCardTransactions.kind, "issue")));
      await atLeast("a gift card reloaded", rows(giftCardTransactions, eq(giftCardTransactions.kind, "reload")));
      await atLeast("a gift card redeemed", rows(giftCardTransactions, eq(giftCardTransactions.kind, "redeem")));
      await atLeast("a voided sale", rows(sales, eq(sales.status, "voided")));
      await atLeast("a purchase order", rows(purchaseOrders));
      await atLeast("a goods receipt", rows(goodsReceipts));
      await atLeast("a supplier bill", rows(supplierBills));
      await atLeast("a supplier payment", rows(supplierPayments));
      await atLeast("a purchase return", rows(purchaseReturns));
      await atLeast("an expense", rows(expenses));
      await atLeast("a transfer between branches", rows(transfers));
      await atLeast("a stock adjustment", rows(stockAdjustments));
      // The four quotations (demo-quotations.ts): one in each state the list and the report show.
      const today = businessDay(new Date(), resolveTimeZone((settings as { general?: { timezone?: unknown } }).general?.timezone));
      await atLeast("a draft quotation", rows(quotations, eq(quotations.status, "draft")));
      await atLeast("a quotation sent and still open", rows(quotations, and(eq(quotations.status, "sent"), sql`${quotations.validUntil} >= ${today}`)));
      await atLeast("an expired quotation", rows(quotations, and(inArray(quotations.status, ["draft", "sent", "accepted"]), lt(quotations.validUntil, today))));
      await atLeast("a quotation made into a sale", rows(quotations, eq(quotations.status, "converted")));
      await atLeast("a sale made from a quotation", rows(sales, isNotNull(sales.quotationId)));
      await atLeast("a campaign sent, with customers it reached", rows(campaignRecipients, eq(campaignRecipients.status, "delivered")));
      await atLeast("a customer who said no to offers", rows(customerConsentEvents, eq(customerConsentEvents.toState, "unsubscribed")));
      await atLeast("a coupon used at the till", rows(couponRedemptions));
      check("Every flow the demo promises happened", gaps.map((gap) => `no ${gap}`));

      // The marketing pages the demo fills (CRM P22).
      const marketing = shop.marketing;
      const shortOf: string[] = [];
      const expectRows = async (label: string, actual: Promise<number>, wanted: number) => {
        const found = await actual;
        if (found !== wanted) shortOf.push(`${found} ${label}, the demo promises ${wanted}`);
      };
      await expectRows("offer templates", rows(messageTemplates, eq(messageTemplates.kind, "promotional")), marketing.templates.length);
      await expectRows("segments", rows(customerSegments), marketing.segments.length);
      await expectRows("coupons", rows(coupons), marketing.coupons.length);
      await expectRows("campaigns sent", rows(campaigns, and(eq(campaigns.kind, "one_off"), eq(campaigns.status, "sent"))), marketing.campaigns.length);
      check("The marketing pages hold what the demo promises", shortOf);
    }
  }

  return { ok: checks.every((entry) => entry.ok), checks };
}
