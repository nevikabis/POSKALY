import "server-only";

import { NotFoundError } from "@/lib/api/errors";
import { parsePageQuery } from "@/lib/api/validate";
import { accountingContext } from "@/lib/accounting/accounting-context";
import type { AuthUser } from "@/lib/auth/auth";
import { salePrintKit } from "@/lib/invoice-templates/print-kit";
import { drawerReaderOf, listRegisterSessions, loadReadableSession, registerSessionTotals } from "@/lib/pos/register-session";
import { registerSessionView, registerSessionViews } from "@/lib/pos/register-session-dto";
import { loadAccessibleSale, saleViewerOf } from "@/lib/sales/sale-access";
import { listReturns, listSales, saleDetail } from "@/lib/sales/sale-read";
import {
  branchOptions,
  returnCashierOptions,
  returnFilterQuery,
  ReturnsPageQuerySchema,
  saleCashierOptions,
  saleCustomerOptions,
  saleFilterQuery,
  saleRegisterOptions,
  SalesPageQuerySchema,
  sessionFilterQuery,
  sessionUserOptions,
  SessionsPageQuerySchema,
} from "@/lib/sales/sale-screens";
import { backofficeVoidCash } from "@/lib/sales/void-sale";
import { offeredTenders } from "@/lib/settings/sections/gift-cards";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { normalizeTenderSettings } from "@/lib/settings/sections/tenders";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * What the Sales pages (app/[locale]/(app)/sales) read, as plain data: the
 * pages keep only their guard, their 404 and the viewer's rights.
 */

type Search = Record<string, string | string[] | undefined>;

/** Sales → New sale: the branches, the tenders on offer and how the till names a salesperson. */
export async function newSalePageData(user: AuthUser) {  const [settings, branches] = await Promise.all([getSettingsLean(), branchOptions(saleViewerOf(user).scope)]);
  const tenders = normalizeTenderSettings(settings.tenders);
  return {
    branches,
    enabledTenders: offeredTenders(tenders.enabled, settings.giftCards),
    currency: settings.general?.defaultCurrency || "USD",
    allowDeposits: tenders.allowDeposits,
    salespersonMode: normalizePosSettings(settings.pos).salespersonMode,
  };
}

/** Sales → All sales: one page of the filtered list and the filter's options. */
export async function salesPageData(user: AuthUser, search: Search) {  const viewer = saleViewerOf(user);
  const query = parsePageQuery(search, SalesPageQuerySchema);
  const now = new Date();
  const filter = await saleFilterQuery(query, now);
  const [list, branches, registers, cashiers, customers, { timezone }] = await Promise.all([
    listSales({ ...filter, page: query.page, limit: query.limit ?? 20 }, viewer.scope),
    branchOptions(viewer.scope),
    saleRegisterOptions(viewer.scope),
    saleCashierOptions(viewer.scope),
    saleCustomerOptions(viewer.scope, filter.customerId),
    accountingContext(),
  ]);
  return { list, branches, registers, cashiers, customers, now, timezone };
}

/** Sales → Register sessions: one page of drawers, open ones with live totals unless counted blind. */
export async function registerSessionsPageData(user: AuthUser, search: Search) {  const viewer = saleViewerOf(user);
  const reader = await drawerReaderOf(viewer);
  const query = parsePageQuery(search, SessionsPageQuerySchema);
  const now = new Date();
  const filter = await sessionFilterQuery(query, now);
  const [list, branches, registers, people, { timezone }] = await Promise.all([
    listRegisterSessions({ ...filter, page: query.page, limit: query.limit ?? 20 }, reader),
    branchOptions(viewer.scope),
    saleRegisterOptions(viewer.scope),
    sessionUserOptions(viewer.scope),
    accountingContext(),
  ]);
  const totals = new Map(await Promise.all(list.sessions.filter((row) => reader.seesExpected && row.status === "open").map(async (row) => [String(row._id), await registerSessionTotals(row)] as const)));
  const rows = await registerSessionViews(list.sessions, totals);
  return { list: { rows, page: list.page, limit: list.limit, total: list.total }, branches, registers, people, now, timezone };
}

/** One register session as its page shows it (the X report while open) with the business's timezone, or null when the viewer may not read it. */
export async function registerSessionPageData(user: AuthUser, id: string) {  const reader = await drawerReaderOf(saleViewerOf(user));
  const found = await loadReadableSession(id, reader).catch((error: unknown) => {
    if (error instanceof NotFoundError) return null;
    throw error;
  });
  if (!found) return null;
  const totals = found.status === "open" && reader.seesExpected ? await registerSessionTotals(found) : null;
  const [view, { timezone }] = await Promise.all([registerSessionView(found, totals), accountingContext()]);
  return { view, timezone };
}

/** Sales → Returns: one page of the filtered list and its cashiers. */
export async function returnsPageData(user: AuthUser, search: Search) {  const viewer = saleViewerOf(user);
  const query = parsePageQuery(search, ReturnsPageQuerySchema);
  const now = new Date();
  const filter = await returnFilterQuery(query, now);
  const [list, branches, cashiers, { timezone }] = await Promise.all([
    listReturns({ ...filter, page: query.page, limit: query.limit ?? 20 }, viewer.scope),
    branchOptions(viewer.scope),
    returnCashierOptions(viewer.scope),
    accountingContext(),
  ]);
  return { list, branches, cashiers, now, timezone };
}

/**
 * One sale, or null when it is not in the viewer's branches: its detail,
 * where a void's cash would come from (`canVoid`, and only while it can still
 * be voided), the Sale invoice default's print kit when there is one, and the
 * business's timezone for its times.
 */
export async function salePageData(user: AuthUser, id: string, options: { canVoid: boolean }) {  const viewer = saleViewerOf(user);
  const sale = await loadAccessibleSale(id, viewer.scope).catch((error: unknown) => {
    if (error instanceof NotFoundError) return null;
    throw error;
  });
  if (!sale) return null;
  const voidCash = options.canVoid && sale.status === "completed" ? await backofficeVoidCash(sale, viewer.scope) : null;
  const [invoiceKit, { timezone }] = await Promise.all([salePrintKit(sale, "invoice"), accountingContext()]);
  return { sale: await saleDetail(sale), voidCash, invoicePrint: invoiceKit.template ? invoiceKit : null, timezone };
}
