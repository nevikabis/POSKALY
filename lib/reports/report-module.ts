import "server-only";

import * as z from "zod";
import type { ReportKey } from "@/lib/reports/report-catalog";
import type { ReportClock, ReportViewer } from "@/lib/reports/report-context";
import type { ReportInput } from "@/lib/reports/report-query";
import type { ReportResult } from "@/lib/reports/report-types";

/**
 * One report: its own parameters (a zod schema over the URL's options;
 * a value it does not know falls back to the default) and the aggregation
 * that answers it. The period, the branch and the party are read for every
 * report by report-query.ts.
 */
export interface ReportModule {
  key: ReportKey;
  params: z.ZodType<Record<string, unknown>>;
  run(input: ReportInput, viewer: ReportViewer, clock: ReportClock): Promise<ReportResult>;
}

export function defineReport<P extends z.ZodType<Record<string, unknown>>>(definition: {
  key: ReportKey;
  params: P;
  run(input: ReportInput & { params: z.infer<P> }, viewer: ReportViewer, clock: ReportClock): Promise<ReportResult>;
}): ReportModule {
  return {
    key: definition.key,
    params: definition.params,
    run: (input, viewer, clock) => {
      const parsed = definition.params.safeParse(input.options);
      const params = (parsed.success ? parsed.data : definition.params.parse({})) as z.infer<P>;
      return definition.run({ ...input, params }, viewer, clock);
    },
  };
}

/** No parameters of its own. */
export const NoParams = z.object({});

/** The frame of a result every report fills the same way. */
export function resultFrame(key: ReportKey, input: ReportInput, viewer: ReportViewer, clock: ReportClock) {
  return {
    report: key,
    currency: clock.currency,
    period: input.period,
    asOf: input.asOf ?? clock.today,
    locationId: input.locationId,
    scoped: viewer.scope.locationIds !== null,
  } satisfies Partial<ReportResult>;
}
