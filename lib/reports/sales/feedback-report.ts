import "server-only";

import * as z from "zod";
import { and, gte, lt, sql, type SQL } from "drizzle-orm";
import { LOW_RATING } from "@/lib/customers/feedback-values";
import { getDb } from "@/lib/pg/client";
import { customerFeedback } from "@/lib/pg/schema";
import { branchCondition, periodInstants } from "@/lib/reports/report-context";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import { locationNames, userNames } from "@/lib/reports/report-names";
import type { ReportColumn, ReportRow } from "@/lib/reports/report-types";

/**
 * Feedback (docs/CRM_PLAN.md P47): what customers answered when asked the
 * day after a sale, by the branch of the sale, by the cashier who rang it up,
 * or by week (from Monday, on the business's clock). An answer counts on the
 * day it was given. The average is of the ratings 1 to 5; "2 or less" are the
 * ones that told the managers and made a follow-up task.
 */

const BY = ["location", "staff", "week"] as const;
type By = (typeof BY)[number];

function groupKey(by: By, timezone: string): SQL<string | null> {
  if (by === "location") return sql<string>`${customerFeedback.locationId}`;
  if (by === "staff") return sql<string | null>`${customerFeedback.cashierId}`;
  return sql<string>`to_char(date_trunc('week', ${customerFeedback.at} at time zone ${timezone}), 'YYYY-MM-DD')`;
}

const LABEL_COLUMNS: Record<By, ReportColumn[]> = {
  location: [{ key: "branch", kind: "text" }],
  staff: [{ key: "staff", kind: "text" }],
  week: [{ key: "feedbackWeek", kind: "day" }],
};

const round1 = (value: number) => Math.round(value * 10) / 10;

export const feedbackReport = defineReport({
  key: "feedback",
  params: z.object({ groupBy: z.enum(BY).default("location") }),
  run: async (input, viewer, clock) => {
    const by = input.params.groupBy;
    const { start, end } = periodInstants(input.period!, clock.timezone);
    const key = groupKey(by, clock.timezone);
    const rows = await getDb()
      .select({
        key,
        answers: sql<string>`count(*)`,
        sum: sql<string>`coalesce(sum(${customerFeedback.rating}), 0)`,
        low: sql<string>`count(*) filter (where ${customerFeedback.rating} <= ${LOW_RATING})`,
        comments: sql<string>`count(*) filter (where ${customerFeedback.comment} is not null)`,
      })
      .from(customerFeedback)
      .where(
        and(
          gte(customerFeedback.at, start),
          lt(customerFeedback.at, end),
          branchCondition(viewer.scope, input.locationId, customerFeedback.locationId),
        ),
      )
      .groupBy(key);

    const names =
      by === "location" ? await locationNames(rows.map((row) => row.key)) : by === "staff" ? await userNames(rows.map((row) => row.key)) : new Map<string, string>();
    let totals = { answers: 0, sum: 0, low: 0, comments: 0 };
    const cells = (row: { answers: number; sum: number; low: number; comments: number }) => ({
      feedbackAnswers: row.answers,
      feedbackAverage: row.answers > 0 ? round1(row.sum / row.answers) : null,
      feedbackLow: row.low,
      feedbackLowShare: row.answers > 0 ? Math.round((row.low / row.answers) * 10000) / 100 : null,
      feedbackComments: row.comments,
    });
    const counted = rows.map((row) => {
      const figures = { answers: Number(row.answers), sum: Number(row.sum), low: Number(row.low), comments: Number(row.comments) };
      totals = {
        answers: totals.answers + figures.answers,
        sum: totals.sum + figures.sum,
        low: totals.low + figures.low,
        comments: totals.comments + figures.comments,
      };
      return { key: row.key, figures };
    });
    const ordered =
      by === "week"
        ? counted.sort((a, b) => String(a.key).localeCompare(String(b.key)))
        : counted.sort((a, b) => b.figures.answers - a.figures.answers || String(a.key).localeCompare(String(b.key)));
    const all: ReportRow[] = ordered.map(({ key: id, figures }) => {
      if (by === "week") return { cells: { feedbackWeek: id, ...cells(figures) } };
      const name = id ? names.get(String(id)) : undefined;
      // A sale rung up by an account since removed: its answers stay, under "Unknown".
      if (!name) return { cells: { [LABEL_COLUMNS[by][0]!.key]: "reports.values.feedbackUnknown", ...cells(figures) }, translate: [LABEL_COLUMNS[by][0]!.key] };
      return { cells: { [LABEL_COLUMNS[by][0]!.key]: name, ...cells(figures) } };
    });
    return {
      ...resultFrame("feedback", input, viewer, clock),
      columns: [
        ...LABEL_COLUMNS[by],
        { key: "feedbackAnswers", kind: "number" },
        { key: "feedbackAverage", kind: "number" },
        { key: "feedbackLow", kind: "number" },
        { key: "feedbackLowShare", kind: "percent" },
        { key: "feedbackComments", kind: "number" },
      ],
      rows: all.slice(0, input.limit),
      totals: cells(totals),
      notes: [{ key: "reports.notes.feedback" }],
      totalRows: all.length,
    };
  },
});
