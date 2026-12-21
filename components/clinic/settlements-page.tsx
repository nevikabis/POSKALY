"use client";

import { useCallback, useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { EmptyState } from "@/components/common/empty-state";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { Stethoscope } from "@/components/icons/i/stethoscope";
import Link from "@/components/language/link";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { TableFrame } from "@/components/common/table-frame";
import { describeApiError } from "@/lib/api/client";
import { useSay } from "../appointments/format";
import { closeMonth, monthStatements, paySettlement, voidSettlement, type DoctorStatement } from "./clinic-client";

/**
 * BT T3 Clinic (D-756): Appointments → Doctor settlements, at `/clinic/settlements` (`clinic.settlements`). For a month, each
 * doctor's consultations and the tests they ordered (what the bills came to after discount), the refunds given in the month,
 * their share by the profile's rates and what the clinic keeps. Close freezes the month; Paid records the payment's reference;
 * a closing not paid may be voided and closed again. A refund after closing comes off the next month.
 */

/** This month on the business's clock (`YYYY-MM`). Pure. */
export function monthIn(zone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit" }).format(now).slice(0, 7);
}

/** The month `step` months away (`YYYY-MM`). Pure. */
export function monthFrom(month: string, step: number): string {
  const [year, number] = month.split("-").map(Number);
  const index = year! * 12 + (number! - 1) + step;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export function SettlementsPage({ zone }: { zone: string }) {
  const say = useSay();
  const t = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const [month, setMonth] = useState(() => monthIn(zone));
  const [rows, setRows] = useState<DoctorStatement[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [paying, setPaying] = useState<DoctorStatement | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const reload = useCallback(() => {
    setRows(null);
    monthStatements(month)
      .then(setRows)
      .catch((caught) => {
        setRows([]);
        toast.error(describeApiError(caught, say("clinic.loadFailed", "Could not load the record")));
      });
  }, [month, say]);
  useEffect(() => reload(), [reload]);

  const act = async (key: string, work: () => Promise<unknown>, words: string) => {
    setBusy(key);
    try {
      await work();
      toast.success(words);
      reload();
    } catch (caught) {
      toast.error(describeApiError(caught, say("drawer.failed", "That did not work")));
    } finally {
      setBusy(null);
    }
  };

  return (
    <PageShell data-testid="clinic-settlements">
      <PageHeader title={t("nav.clinicSettlements", "Doctors' shares")} description={say("settle.description", "Each doctor's share of their consultations and the tests they ordered, less refunds, and what the clinic keeps.")} />
      <div className="flex items-center gap-1" role="group" aria-label={say("settle.month", "Month")}>
        <Button size="icon" variant="secondary" aria-label={say("settle.previousMonth", "Month before")} onClick={() => setMonth(monthFrom(month, -1))}><ChevronLeft className="size-4 rtl:-scale-x-100" aria-hidden /></Button>
        <span className="min-w-36 text-center text-body font-semibold text-ink" aria-live="polite" data-month={month}>{format.dateTime(new Date(`${month}-01T00:00:00Z`), { month: "long", year: "numeric", timeZone: "UTC" })}</span>
        <Button size="icon" variant="secondary" aria-label={say("settle.nextMonth", "Month after")} onClick={() => setMonth(monthFrom(month, 1))}><ChevronRight className="size-4 rtl:-scale-x-100" aria-hidden /></Button>
      </div>
      {rows === null ? (
        <div className="space-y-2" aria-busy="true">{[0, 1, 2].map((row) => <Skeleton key={row} className="h-11 w-full" />)}</div>
      ) : rows.length === 0 ? (
        <EmptyState
          kind="empty"
          icon={<Stethoscope />}
          title={say("settle.noneTitle", "No doctors yet")}
          description={say("settle.noneText", "Give a person a doctor's profile with their share, and their month shows here.")}
          primary={<Button variant="secondary" asChild><Link href="/appointments/staff">{say("settle.openStaff", "Open staff")}</Link></Button>}
        />
      ) : (
        <TableFrame tableClassName="min-w-[900px]">
          <TableHeader><TableRow>
            <TableHead>{say("settle.doctor", "Doctor")}</TableHead>
            <TableHead className="text-end">{say("settle.consultations", "Consultations")}</TableHead>
            <TableHead className="text-end">{say("settle.tests", "Tests")}</TableHead>
            <TableHead className="text-end">{say("settle.refunds", "Refunds")}</TableHead>
            <TableHead className="text-end">{say("settle.share", "Doctor's share")}</TableHead>
            <TableHead className="text-end">{say("settle.retained", "Clinic keeps")}</TableHead>
            <TableHead>{say("settle.state", "State")}</TableHead>
            <TableHead />
          </TableRow></TableHeader>
          <TableBody>
            {rows.map((row) => {
              const figures = row.settlement ?? row;
              const state = row.settlement?.status ?? "open";
              return [
                <TableRow key={row.employeeId} data-doctor={row.employeeId}>
                  <TableCell><button type="button" className="font-medium text-link hover:underline" onClick={() => setOpen(open === row.employeeId ? null : row.employeeId)}>{row.doctorName}</button><div className="text-caption text-ink-3">{say("settle.rates", "{consultation}% · {lab}% of tests", { consultation: row.consultationRate, lab: row.labRate })}</div></TableCell>
                  <TableCell className="text-end tabular-nums">{figures.consultationBilled}</TableCell>
                  <TableCell className="text-end tabular-nums">{figures.labBilled}</TableCell>
                  <TableCell className="text-end tabular-nums">{figures.refunds}</TableCell>
                  <TableCell className="text-end font-medium tabular-nums">{figures.share}</TableCell>
                  <TableCell className="text-end tabular-nums">{figures.retained}</TableCell>
                  <TableCell className="text-small"><Badge dot variant={state === "paid" ? "success" : state === "closed" ? "warning" : "info"}>{say(`settle.status.${state}`, state === "open" ? "Open" : state === "closed" ? "Closed" : "Paid")}</Badge>{row.settlement?.paidReference ? <span className="ms-2 text-ink-2">{row.settlement.paidReference}</span> : null}</TableCell>
                  <TableCell className="whitespace-nowrap text-end">
                    {!row.settlement ? <Button size="sm" variant="secondary" disabled={busy === row.employeeId} onClick={() => void act(row.employeeId, () => closeMonth(row.employeeId, month), say("settle.closed", "Month closed"))}>{say("settle.close", "Close month")}</Button> : null}
                    {row.settlement?.status === "closed" ? <Button size="sm" disabled={busy === row.settlement.id} onClick={() => setPaying(row)}>{say("settle.pay", "Mark paid")}</Button> : null}
                    {row.settlement?.status === "closed" ? <Button size="sm" variant="ghost" disabled={busy === row.settlement.id} onClick={() => void act(row.settlement!.id, () => voidSettlement(row.settlement!.id), say("settle.voided", "Closing voided"))}>{say("settle.void", "Void")}</Button> : null}
                  </TableCell>
                </TableRow>,
                open === row.employeeId ? (
                  <TableRow key={`${row.employeeId}-lines`}>
                    <TableCell colSpan={8}>
                      {row.lines.length === 0 ? <p className="text-small text-ink-3">{say("settle.noLines", "Nothing billed or refunded this month.")}</p> : (
                        <ul className="space-y-1 text-small">
                          {row.lines.map((line) => <li key={`${line.saleLineId}-${line.billed}-${line.refunded}`} className="flex gap-3"><span className="w-20 text-ink-3">{line.saleNumber}</span><span className="flex-1">{line.name} <span className="text-ink-3">({say(`settle.kind.${line.kind}`, line.kind === "lab" ? "test" : "consultation")})</span></span><span className="tabular-nums">{line.billed}</span><span className="tabular-nums text-status-danger-ink">{Number(line.refunded) ? `−${line.refunded}` : ""}</span><span className="w-20 text-end font-medium tabular-nums">{line.share}</span></li>)}
                        </ul>
                      )}
                      {row.settlement ? <p className="mt-2 text-caption text-ink-3">{say("settle.frozen", "Closed: the figures above are as they stood then; the lines are today's.")}</p> : null}
                    </TableCell>
                  </TableRow>
                ) : null,
              ];
            })}
          </TableBody>
        </TableFrame>
      )}
      {paying?.settlement ? <PayDialog doctor={paying.doctorName} share={paying.settlement.share} onClose={() => setPaying(null)} onPay={(reference) => { const id = paying.settlement!.id; setPaying(null); void act(id, () => paySettlement(id, reference), say("settle.paid", "Marked paid")); }} /> : null}
    </PageShell>
  );
}

function PayDialog({ doctor, share, onClose, onPay }: { doctor: string; share: string; onClose: () => void; onPay: (reference: string | null) => void }) {
  const say = useSay();
  const [reference, setReference] = useState("");
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-[420px]">
        <DialogHeader><DialogTitle>{say("settle.payTitle", "Pay {name} {amount}", { name: doctor, amount: share })}</DialogTitle><DialogDescription>{say("settle.payHelp", "Record how it was paid: a cheque, a bKash transaction, a bank transfer.")}</DialogDescription></DialogHeader>
        <div className="space-y-1.5"><Label htmlFor="pay-ref">{say("settle.reference", "Reference")}</Label><Input id="pay-ref" value={reference} maxLength={120} onChange={(event) => setReference(event.target.value)} /></div>
        <DialogFooter><Button variant="outline" onClick={onClose}>{say("common.cancel", "Cancel")}</Button><Button onClick={() => onPay(reference.trim() || null)}>{say("settle.pay", "Mark paid")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
