"use client";

import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Check } from "@/components/icons/i/check";
import { Download } from "@/components/icons/i/download";
import { FileText } from "@/components/icons/i/file-text";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Printer } from "@/components/icons/i/printer";
import { Search } from "@/components/icons/i/search";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/common/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { compareSections, type RoleComparison } from "@/lib/access/role-compare";
import { roleDisplayName } from "@/lib/access/role-presets";
import { printHtmlOf, printInBrowser } from "@/lib/exports/print-in-browser";
import { cn } from "@/lib/utils";

/**
 * Staff → Roles → Compare (roles review 18): roles as columns, permissions
 * as rows, with each role's landing page, dashboard, till limits and sign-in
 * rules on top. Search, "differences only", pick the roles to compare; print
 * it, or take it as CSV or PDF for an audit (the same table, from the server,
 * written to the Activity log).
 */
export function RoleCompare() {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [data, setData] = useState<RoleComparison | null>(null);
  const [shown, setShown] = useState<string[] | null>(null);
  const [query, setQuery] = useState("");
  const [differencesOnly, setDifferencesOnly] = useState(false);
  const [busy, setBusy] = useState<"csv" | "pdf" | null>(null);

  useEffect(() => {
    let live = true;
    apiClient
      .get<RoleComparison>("/api/staff/roles/compare")
      .then((comparison) => {
        if (!live) return;
        setData(comparison);
        // Archived roles start hidden: nobody new gets them.
        setShown(comparison.roles.filter((role) => !role.archived).map((role) => role.id));
      })
      .catch((error) => {
        if (live) toast.error(describeApiError(error, tSafe("roles.loadFailed", "The roles could not be loaded")));
      });
    return () => {
      live = false;
    };
  }, [tSafe]);

  const view = useMemo<RoleComparison | null>(
    () => (data && shown ? { ...data, roles: data.roles.filter((role) => shown.includes(role.id)) } : null),
    [data, shown],
  );
  const sections = useMemo(
    () => (view ? compareSections(view, { t: tSafe, locale, query, differencesOnly }) : []),
    [view, tSafe, locale, query, differencesOnly],
  );

  const download = useCallback(
    async (format: "csv" | "pdf") => {
      if (!view) return;
      setBusy(format);
      try {
        const params = new URLSearchParams({ format, locale, ids: view.roles.map((role) => role.id).join(",") });
        if (query.trim()) params.set("q", query.trim());
        if (differencesOnly) params.set("diff", "1");
        const response = await fetch(`/api/staff/roles/compare?${params.toString()}`, { credentials: "same-origin" });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { code?: string; error?: { code?: string } } | null;
          const pdfUnavailable = (body?.code ?? body?.error?.code) === "PDF_UNAVAILABLE";
          // No Chrome on the server: the reader's browser prints the page, its "Save as PDF" makes the file.
          const printHtml = pdfUnavailable ? printHtmlOf(body) : null;
          if (printHtml) {
            printInBrowser(printHtml);
            return;
          }
          toast.error(
            pdfUnavailable
              ? tSafe("roles.compare.pdfUnavailable", "A PDF cannot be made on this server. Download the CSV, or print this page.")
              : tSafe("roles.compare.downloadFailed", "The file could not be made"),
          );
          return;
        }
        const blob = await response.blob();
        const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1] ?? `roles.${format}`;
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = name;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      } catch {
        toast.error(tSafe("roles.compare.downloadFailed", "The file could not be made"));
      } finally {
        setBusy(null);
      }
    },
    [view, locale, query, differencesOnly, tSafe],
  );

  if (!data || !shown || !view) return <DetailFormSkeleton cards={1} />;

  const toggle = (id: string) => setShown((current) => (current ? (current.includes(id) ? current.filter((entry) => entry !== id) : [...current, id]) : current));

  return (
    <div className="space-y-4">
      <div className="print:hidden">
        <PageHeader
          title={tSafe("roles.compare.title", "Compare roles")}
          description={tSafe("roles.compare.subtitleShort", "Every role side by side, for an audit.")}
          secondary={[
            <Button key="csv" type="button" variant="outline" className="gap-1.5" disabled={busy !== null || view.roles.length === 0} onClick={() => void download("csv")}>
              {busy === "csv" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
              {tSafe("roles.compare.csv", "Download CSV")}
            </Button>,
            <Button key="pdf" type="button" variant="outline" className="gap-1.5" disabled={busy !== null || view.roles.length === 0} onClick={() => void download("pdf")}>
              {busy === "pdf" ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
              {tSafe("roles.compare.pdf", "Download PDF")}
            </Button>,
          ]}
          more={[{ key: "print", label: tSafe("roles.compare.print", "Print"), icon: <Printer />, onSelect: () => window.print() }]}
        />
      </div>
      {/* On paper: the title alone, then the table. */}
      <h1 className="hidden text-xl font-semibold print:block">{tSafe("roles.compare.title", "Compare roles")}</h1>

      <Card className="print:hidden">
        <CardContent className="space-y-3 p-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative min-w-56 flex-1">
              <Search className="text-muted-foreground absolute start-2.5 top-2.5 h-4 w-4" />
              <Input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={tSafe("roles.compare.searchPlaceholder", "Search permissions and settings")}
                className="ps-8"
                aria-label={tSafe("roles.compare.search", "Search")}
              />
            </div>
            <Label className="flex items-center gap-2 text-sm font-normal">
              <Checkbox checked={differencesOnly} onCheckedChange={(value) => setDifferencesOnly(value === true)} />
              {tSafe("roles.compare.differencesOnly", "Differences only")}
            </Label>
          </div>
          <div>
            <p className="text-muted-foreground mb-1.5 text-xs">{tSafe("roles.compare.pickRoles", "Roles to compare")}</p>
            <div className="flex flex-wrap gap-1.5">
              {data.roles.map((role) => {
                const on = shown.includes(role.id);
                return (
                  <button
                    key={role.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggle(role.id)}
                    className={cn(
                      "rounded-full border px-3 py-1 text-xs",
                      on ? "border-primary bg-primary/10 font-medium" : "text-muted-foreground hover:bg-muted",
                    )}
                  >
                    {roleDisplayName(role, tSafe)}
                  </button>
                );
              })}
            </div>
          </div>
        </CardContent>
      </Card>

      {view.roles.length === 0 ? (
        <p className="text-muted-foreground py-12 text-center text-sm">{tSafe("roles.compare.noneShown", "Pick at least one role to compare.")}</p>
      ) : sections.length === 0 ? (
        <p className="text-muted-foreground py-12 text-center text-sm">{tSafe("roles.compare.noRows", "Nothing matches. Clear the search, or show every row.")}</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border print:overflow-visible print:border-0">
          <table className="w-full border-collapse text-sm print:text-[9pt]">
            <thead>
              <tr className="bg-muted/60">
                <th scope="col" className="bg-muted sticky start-0 z-10 min-w-56 px-3 py-2 text-start font-medium print:static">
                  {tSafe("roles.compare.permission", "Permission")}
                </th>
                {view.roles.map((role) => (
                  <th key={role.id} scope="col" className="min-w-28 px-3 py-2 text-center font-medium">
                    {roleDisplayName(role, tSafe)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sections.map((section) => (
                <Fragment key={section.key}>
                  <tr className="border-t">
                    <th colSpan={view.roles.length + 1} scope="colgroup" className="bg-background px-3 pt-3 pb-1 text-start text-xs font-semibold uppercase tracking-wide">
                      {section.title}
                    </th>
                  </tr>
                  {section.rows.map((row) => (
                    <tr key={row.key} className={cn("border-t", row.differs && "bg-status-warning/10 print:bg-status-warning-soft")}>
                      <th scope="row" className={cn("sticky start-0 z-10 px-3 py-1.5 text-start font-normal print:static", row.differs ? "bg-status-warning-soft" : "bg-background")}>
                        {row.label}
                        {row.differs ? <span className="sr-only"> ({tSafe("roles.compare.differs", "differs")})</span> : null}
                      </th>
                      {row.values.map((value, index) => (
                        <td key={view.roles[index]!.id} className="px-3 py-1.5 text-center">
                          {typeof value === "boolean" ? (
                            value ? (
                              <Check className="mx-auto h-4 w-4 text-status-success-ink" aria-label={tSafe("roles.compare.yes", "Yes")} />
                            ) : (
                              <span className="text-muted-foreground" aria-label={tSafe("roles.compare.no", "No")}>
                                –
                              </span>
                            )
                          ) : (
                            <span className="text-xs">{value}</span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-muted-foreground text-xs">{tSafe("roles.compare.legendScreen", "Highlighted rows: the roles shown differ.")}</p>
    </div>
  );
}
