"use client";

import * as React from "react";
import { useFormatter, useTranslations } from "next-intl";
import { FileText } from "@/components/icons/i/file-text";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import { WifiOff } from "@/components/icons/i/wifi-off";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { QuotationForSale } from "@/lib/sales/quotations/quotation-convert";
import type { QuotationListRow } from "@/lib/sales/quotations/quotations";

/** The server said no to opening a quotation for a sale (switched off, converted, another branch…). */
export class QuotationRefusedError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "QuotationRefusedError";
  }
}

/**
 * The cart a sale made from a quotation starts from (GET /api/sales/quotations/{id}/sale): the till's
 * and the back-office form's. A refusal throws `QuotationRefusedError` with the server's words; no
 * answer at all, the fetch's own error.
 */
export async function fetchQuotationForSale(id: string): Promise<QuotationForSale> {
  const res = await fetch(`/api/sales/quotations/${encodeURIComponent(id)}/sale`, { cache: "no-store" });
  const json = (await res.json().catch(() => null)) as { success?: boolean; message?: string; data?: QuotationForSale } | null;
  if (!res.ok || !json?.success || !json.data) throw new QuotationRefusedError(json?.message || res.statusText || "Quotation", res.status);
  return json.data;
}

interface POSQuotationOpenDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The register's branch: its quotations only (a quotation sells at its own branch, P17). */
  branchId: string;
  branchName?: string | null;
  isOffline: boolean;
  /** A number scanned or linked: looked up as soon as the dialog opens. */
  initialNumber?: string | null;
  /** Opens the quotation on the till; the dialog closes once it is in the cart. */
  onPick: (id: string) => void;
  /** The quotation being opened, while the till reads it. */
  openingId?: string | null;
  formatPrice: (value: number) => string;
}

type Row = Pick<QuotationListRow, "id" | "number" | "revision" | "status" | "listStatus" | "validUntil" | "customer" | "total">;

/** A sent or accepted quotation can be sold, past its last day too (at today's prices, P1). */
const sellable = (row: Row) => row.status === "sent" || row.status === "accepted";

async function fetchRows(params: Record<string, string>, signal: AbortSignal): Promise<Row[]> {
  const res = await fetch(`/api/sales/quotations?${new URLSearchParams(params).toString()}`, { signal });
  const json = (await res.json().catch(() => null)) as { success?: boolean; message?: string; data?: { items?: Row[] } } | null;
  if (!res.ok || !json?.success) throw new Error(json?.message || "Lookup failed");
  return json.data?.items ?? [];
}

/**
 * The till's "Open quotation" (docs/QUOTATION_PLAN.md §4.6, P14): a number
 * typed or scanned (the printed QR carries it), or one of this branch's
 * open quotations. Online only: a quotation's prices and status are the
 * server's, read when it is opened.
 */
export function POSQuotationOpenDialog({ open, onOpenChange, branchId, branchName, isOffline, initialNumber, onPick, openingId, formatPrice }: POSQuotationOpenDialogProps) {
  const t = useTranslations("quotations.pos.dialog");
  const format = useFormatter();
  const [query, setQuery] = React.useState("");
  const [search, setSearch] = React.useState("");
  const [rows, setRows] = React.useState<Row[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [failed, setFailed] = React.useState(false);
  const [notFound, setNotFound] = React.useState<string | null>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  // A scanned number opens the one quotation it names straight away, once.
  const autoPickRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!open) return;
    const number = initialNumber?.trim() ?? "";
    setQuery(number);
    setSearch(number);
    setNotFound(null);
    autoPickRef.current = number || null;
    window.setTimeout(() => inputRef.current?.focus(), 0);
  }, [open, initialNumber]);

  React.useEffect(() => {
    if (!open || isOffline || !branchId) return;
    const controller = new AbortController();
    setLoading(true);
    setFailed(false);
    const base = { location: branchId, limit: "30", sortBy: "issuedOn", sortOrder: "desc" };
    const load = search
      ? fetchRows({ ...base, status: "all", search }, controller.signal)
      : Promise.all([fetchRows({ ...base, status: "open" }, controller.signal), fetchRows({ ...base, status: "expired" }, controller.signal)]).then(([live, expired]) => [...live, ...expired]);
    load
      .then((found) => {
        const list = found.filter(sellable);
        setRows(list);
        const wanted = autoPickRef.current?.toUpperCase();
        if (!wanted) return;
        autoPickRef.current = null;
        const match = list.find((row) => row.number.toUpperCase() === wanted);
        if (match) onPick(match.id);
        else setNotFound(wanted);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setRows([]);
        setFailed(error instanceof Error && error.name !== "AbortError");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
    // onPick is the terminal's and changes with its cart; a new one must not search again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, isOffline, branchId, search]);

  if (!open) return null;
  const busy = Boolean(openingId);

  const submit = () => {
    const value = query.trim();
    setNotFound(null);
    // Enter on the number typed or scanned: the quotation it names opens at once.
    autoPickRef.current = value || null;
    if (value === search) {
      const match = rows.find((row) => row.number.toUpperCase() === value.toUpperCase());
      autoPickRef.current = null;
      if (match) onPick(match.id);
      else if (value) setNotFound(value.toUpperCase());
      return;
    }
    setSearch(value);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 animate-in fade-in duration-200"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) onOpenChange(false);
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={t("title")} className="w-full max-w-lg rounded-2xl border bg-background shadow-2xl animate-in zoom-in-95 slide-in-from-bottom-2 duration-300" data-testid="pos-quotation-dialog">
        <div className="flex items-start justify-between px-5 pb-2 pt-5">
          <div>
            <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold">
              <FileText className="h-4 w-4 text-action-ink" />
              {t("title")}
              {branchName ? <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground">{branchName}</span> : null}
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">{t("description")}</p>
          </div>
          <Button variant="ghost" size="icon" className="-mr-2 -mt-1 h-8 w-8 rounded-full" onClick={() => onOpenChange(false)} disabled={busy} aria-label={t("close")}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        {isOffline ? (
          <div className="mx-5 mb-5 mt-2 flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-50 px-3 py-3 text-sm text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
            <WifiOff className="h-4 w-4 shrink-0" />
            {t("offline")}
          </div>
        ) : (
          <>
            <form
              className="flex items-center gap-2 px-5 pt-2"
              onSubmit={(event) => {
                event.preventDefault();
                submit();
              }}
            >
              <div className="relative flex-1">
                <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  ref={inputRef}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder={t("placeholder")}
                  className="pl-9"
                  aria-label={t("placeholder")}
                  disabled={busy}
                  autoComplete="off"
                />
              </div>
              <Button type="submit" variant="outline" disabled={busy}>
                {t("find")}
              </Button>
            </form>
            {notFound ? <p className="px-5 pt-2 text-xs text-destructive">{t("notFound", { number: notFound })}</p> : null}
            <div className="max-h-[55vh] overflow-y-auto px-5 pb-5 pt-3">
              {loading ? (
                <div className="flex justify-center py-10">
                  <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
                </div>
              ) : failed ? (
                <div className="py-10 text-center text-sm text-muted-foreground">{t("loadFailed")}</div>
              ) : rows.length === 0 ? (
                <div className="py-10 text-center text-sm text-muted-foreground">{search ? t("noMatch") : t("empty")}</div>
              ) : (
                <ul className="space-y-2">
                  {rows.map((row) => (
                    <li key={row.id} className="flex items-center justify-between gap-3 rounded-xl border border-border/60 bg-card px-4 py-3">
                      <button type="button" onClick={() => onPick(row.id)} disabled={busy} className="min-w-0 flex-1 text-left disabled:opacity-60">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium tabular-nums">{row.number}</span>
                          {row.revision > 1 ? <span className="text-xs text-muted-foreground">{t("revision", { revision: row.revision })}</span> : null}
                          {row.listStatus === "expired" ? (
                            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">{t("expired")}</span>
                          ) : null}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          <span className="truncate">{row.customer.name}</span>
                          <span>·</span>
                          <span>{t("validUntil", { date: format.dateTime(new Date(`${row.validUntil}T00:00:00`), { dateStyle: "medium" }) })}</span>
                          <span>·</span>
                          <span className="font-medium text-foreground">{formatPrice(row.total)}</span>
                        </div>
                      </button>
                      <Button size="sm" onClick={() => onPick(row.id)} disabled={busy} className="rounded-lg">
                        {openingId === row.id ? (
                          <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            {t("opening")}
                          </>
                        ) : (
                          t("open")
                        )}
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
