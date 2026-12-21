import "server-only";

import type { NextRequest } from "next/server";
import { audit, createAuditContext } from "@/lib/audit";

/** The query words a report file was cut by; the format and language say nothing about what was taken. */
const NOT_FILTERS = new Set(["format", "locale"]);

/**
 * A report file taken (Sales History G13; the hub's G15): the audit row is the
 * only trace a copy of the figures left the building, as the list exports
 * record theirs. Only a file is recorded, never the screen's JSON.
 */
export async function auditReportExport(
  request: NextRequest,
  session: Parameters<typeof createAuditContext>[1],
  params: { report: string; format: string; search: URLSearchParams },
): Promise<void> {
  const filters = Object.fromEntries([...params.search.entries()].filter(([key]) => !NOT_FILTERS.has(key)));
  await audit(createAuditContext(request, session), {
    action: "EXPORT",
    resource: "report",
    resourceName: params.report,
    changes: { summary: `Exported the ${params.report} report as ${params.format.toUpperCase()}` },
    metadata: { report: params.report, format: params.format, ...filters },
  });
}
