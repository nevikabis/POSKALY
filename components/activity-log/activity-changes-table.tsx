"use client";

import { useCallback } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useActivityLabels } from "@/components/activity-log/activity-labels";
import type { DiffRow, DiffValue } from "@/lib/activity-log/diff";
import { formatDiffText } from "@/lib/activity-log/field-labels";
import { cn } from "@/lib/utils";

/**
 * The detail sheet's Changes table: one line per field that moved.
 *
 * Additions are green and removals red, and neither is left to colour: each value
 * carries a `+` or `−` and a screen-reader word. A masked value (`[REDACTED]`,
 * `••••1234`) is drawn as written but muted — the log never held the real one.
 */

const ADDED = "text-status-success-ink";
const REMOVED = "text-status-danger-ink";

function ValueText({
  value,
  emptyLabel,
  format,
}: {
  value: DiffValue;
  emptyLabel: string;
  format: (text: string) => string;
}) {
  if (value.empty) {
    return <span className="italic text-muted-foreground">{emptyLabel}</span>;
  }
  // A masked value is shown exactly as the log holds it.
  const text = value.masked ? value.text : format(value.text);
  return (
    <span
      className={cn(
        "[overflow-wrap:anywhere]",
        value.masked && "font-mono text-muted-foreground",
      )}
      title={text === value.text ? undefined : value.text}
    >
      {text}
    </span>
  );
}

function Signed({
  sign,
  label,
  className,
  children,
}: {
  sign: "+" | "−";
  label: string;
  className: string;
  children: React.ReactNode;
}) {
  return (
    <span className={cn("flex items-baseline gap-1.5", className)}>
      <span aria-hidden="true" className="shrink-0 font-semibold">
        {sign}
      </span>
      <span className="sr-only">{label}</span>
      <span className="min-w-0">{children}</span>
    </span>
  );
}

export function ActivityChangesTable({ rows, timeZone }: { rows: DiffRow[]; timeZone?: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const labels = useActivityLabels();
  const emptyLabel = tSafe("activityLog.sheet.empty", "empty");
  const addedLabel = tSafe("activityLog.sheet.added", "Added");
  const removedLabel = tSafe("activityLog.sheet.removed", "Removed");
  const yes = tSafe("common.yes", "Yes");
  const no = tSafe("common.no", "No");
  const format = useCallback(
    (text: string) => formatDiffText(text, { locale, timeZone, yes, no }),
    [locale, no, timeZone, yes],
  );

  return (
    <div className="overflow-hidden rounded-lg border">
      <table className="w-full table-fixed border-collapse text-xs">
        <thead>
          <tr className="border-b bg-muted/50 text-start text-muted-foreground">
            <th scope="col" className="w-[30%] px-3 py-2 font-medium">
              {tSafe("activityLog.sheet.field", "Field")}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {tSafe("activityLog.sheet.before", "Before")}
            </th>
            <th scope="col" className="px-3 py-2 font-medium">
              {tSafe("activityLog.sheet.after", "After")}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.path} className="border-b align-top last:border-0">
              <th
                scope="row"
                className="px-3 py-2 text-start font-medium [overflow-wrap:anywhere]"
                // The stored name, for whoever needs to match it to the data.
                title={row.path}
              >
                {labels.field(row.path)}
              </th>
              {row.added || row.removed ? (
                <td colSpan={2} className="px-3 py-2">
                  <ul className="grid gap-1">
                    {row.removed?.map((value, index) => (
                      <li key={`removed-${index}`}>
                        <Signed sign="−" label={removedLabel} className={REMOVED}>
                          <ValueText value={value} emptyLabel={emptyLabel} format={format} />
                        </Signed>
                      </li>
                    ))}
                    {row.added?.map((value, index) => (
                      <li key={`added-${index}`}>
                        <Signed sign="+" label={addedLabel} className={ADDED}>
                          <ValueText value={value} emptyLabel={emptyLabel} format={format} />
                        </Signed>
                      </li>
                    ))}
                    {row.reordered ? (
                      <li className="text-muted-foreground">{tSafe("activityLog.sheet.reordered", "Same items, new order")}</li>
                    ) : null}
                  </ul>
                </td>
              ) : (
                <>
                  <td className="px-3 py-2">
                    {row.before ? (
                      <Signed sign="−" label={removedLabel} className={REMOVED}>
                        <ValueText value={row.before} emptyLabel={emptyLabel} format={format} />
                      </Signed>
                    ) : (
                      <span aria-hidden="true" className="text-muted-foreground">
                        —
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2">
                    {row.after ? (
                      <Signed sign="+" label={addedLabel} className={ADDED}>
                        <ValueText value={row.after} emptyLabel={emptyLabel} format={format} />
                      </Signed>
                    ) : (
                      <span aria-hidden="true" className="text-muted-foreground">
                        —
                      </span>
                    )}
                  </td>
                </>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
