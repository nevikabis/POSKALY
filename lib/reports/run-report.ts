import "server-only";

import { canAccessLocation } from "@/lib/access/scope";
import { AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hiddenNavFeatures } from "@/lib/navigation/nav-features";
import { canReadReport, featureHidden, reportEntry, withVisibleOptions, type ReportKey } from "@/lib/reports/report-catalog";
import { reportClock, reportViewerOf, type ReportClock } from "@/lib/reports/report-context";
import { ReportQuerySchema, reportInputOf, type ReportQuery } from "@/lib/reports/report-query";
import { REPORT_MODULES } from "@/lib/reports/report-registry";
import type { ReportResult } from "@/lib/reports/report-types";

type ReportUser = Parameters<typeof reportViewerOf>[0];

/**
 * Run one report for a signed-in person: their right to it (the catalogue's
 * permission), their branches, the URL's period and filters, the business's
 * clock. The page and the route both come here, so they cannot disagree on
 * who may read what or on what a URL means.
 */
export async function runReport(
  key: ReportKey,
  search: URLSearchParams,
  user: ReportUser,
  limit: number,
): Promise<{ result: ReportResult; query: ReportQuery; clock: ReportClock }> {
  const listed = reportEntry(key);
  if (!canReadReport(user.permissions, listed)) throw new AuthorizationError("You may not read this report");
  const hidden = listed.feature || listed.options?.some((option) => option.feature) ? await hiddenNavFeatures() : [];
  // A report of a part the business switched off (the gift card report while gift cards are off) is not there.
  if (listed.feature && featureHidden(listed.feature, hidden)) throw new NotFoundError("Report");
  // HRM2: a choice of a part switched off (the bonus run filter) reads its fallback, whatever the URL says.
  const entry = withVisibleOptions(listed, hidden);
  const parsed = ReportQuerySchema.safeParse(Object.fromEntries(search.entries()));
  if (!parsed.success) {
    throw new ValidationError(
      Object.fromEntries(parsed.error.issues.map((issue) => [issue.path.join(".") || "query", [issue.message]])),
    );
  }
  const viewer = reportViewerOf(user);
  if (parsed.data.location && !canAccessLocation(viewer.scope, parsed.data.location)) {
    throw new AuthorizationError("You do not have access to this branch");
  }
  const clock = await reportClock();
  const input = reportInputOf(entry, parsed.data, search, clock, limit);
  const result = await REPORT_MODULES[key].run(input, viewer, clock);
  return { result, query: parsed.data, clock };
}
