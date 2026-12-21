"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale } from "next-intl";
import { FileText } from "@/components/icons/i/file-text";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import Link from "@/components/language/link";
import { Button, PlainButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { EmptyState } from "@/components/common/empty-state";
import { RecordHeader } from "@/components/common/record-header";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { AttachmentStrip, type AttachmentItem } from "@/components/patterns/attachment-strip";
import { ScheduleTable } from "@/components/patterns/schedule-table";
import { StatusMark } from "@/components/patterns/status-mark";
import { StatusTimeline, type StatusTimelineEntry } from "@/components/patterns/status-timeline";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { CheckRows } from "./checks";
import { formatDay, formatDayTime, frequencyWord, num, useSay } from "./format";
import { approveApplication, declineApplication, getApplication, sendBackApplication, withdrawApplication, type Application } from "./installments-client";
import { LicenceBanner, useInstallmentGate } from "./licence-gate";
import { Banner, Card, LoadError, PageFrame } from "./parts";
import { plannedLines } from "./schedule-view";
import { INSTALLMENT_APPLICATION_STATES, INSTALLMENT_APPLICATION_WORDS } from "./statuses";

type Dialog_ = null | "flagged" | "decline" | "sendBack" | "withdraw";
const DECLINE_REASONS = [
  ["credit_limit", "Credit limit"],
  ["missing_documents", "Missing documents"],
  ["late_history", "Late payment history"],
  ["other", "Other"],
] as const;

/**
 * IN10 Application (`/installments/applications/[id]`, A2): an approver reads one application and decides. Approve at once when no
 * check is flagged, with a reason when one is; Decline with reason chips and an optional SMS. A decided application is read-only
 * under a banner. Needs `installments.view`; Approve and Decline `installments.approve`.
 */
export function ApplicationRecord({ id, canApprove, canSell }: { id: string; canApprove: boolean; canSell: boolean }) {
  const say = useSay();
  const locale = useLocale();
  const router = useRouter();
  const fp = useCurrencyFormatter();
  const gate = useInstallmentGate();
  const [load, setLoad] = useState<{ state: "loading" } | { state: "error"; message: string; status?: number } | { state: "ready"; app: Application }>({ state: "loading" });
  const [dialog, setDialog] = useState<Dialog_>(null);
  const [tab, setTab] = useState("overview");
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    getApplication(id)
      .then((app) => setLoad({ state: "ready", app }))
      .catch((error) => setLoad({ state: "error", message: describeApiError(error, ""), ...(error?.status ? { status: error.status as number } : {}) }));
  }, [id]);
  useEffect(reload, [reload]);

  if (load.state === "loading") return <PageFrame><div className="space-y-4" aria-busy="true"><Skeleton className="h-20 w-full" /><Skeleton className="h-16 w-full" /><Skeleton className="h-64 w-full" /></div></PageFrame>;
  if (load.state === "error") {
    return (
      <PageFrame>
        {load.status === 404 ? <EmptyState kind="empty" icon={<FileText />} title={say("app.notFound", "We could not find this application")} primary={<Button asChild variant="outline"><Link href="/installments/applications">{say("app.back", "Back to applications")}</Link></Button>} /> : <LoadError message={load.message} {...(load.status !== undefined ? { status: load.status } : {})} onRetry={reload} what={say("app.what", "this application")} />}
      </PageFrame>
    );
  }
  const app = load.app;
  const waiting = app.status === "submitted";
  const flagged = app.checks.filter((check) => !check.passed).length;
  const run = async (action: () => Promise<Application>, done?: string) => {
    setBusy(true);
    try {
      const next = await action();
      setLoad({ state: "ready", app: next });
      if (done) toast.success(done);
      return next;
    } catch (error) {
      toast.error(describeApiError(error, say("app.failed", "Could not save this")));
      return null;
    } finally {
      setBusy(false);
    }
  };
  const approve = async (reason?: string) => {
    const next = await run(() => approveApplication(app.id, { reason: reason ?? null, version: app.version }));
    if (next) {
      toast.success(say("app.approvedToast", "Approved · Contract created"));
      setDialog(null);
      if (next.contractId) router.push(`/installments/${next.contractId}`);
    }
  };
  const entries: StatusTimelineEntry[] = app.history.map((event) => ({
    id: event.id,
    at: event.at,
    atDisplay: formatDayTime(event.at, locale),
    day: formatDay(event.at, locale, true),
    kind: "event" as const,
    text: event.note ?? say(`history.${event.kind}`, event.kind.replace(/_/g, " ")),
    ...(event.byName ? { actor: { name: event.byName } } : {}),
  }));
  const monthly = app.schedule ? fp(num(app.schedule.firstPayment)) : "–";

  return (
    <PageFrame testid="installment-application">
      <RecordHeader
        avatar={{ name: app.customer?.name ?? app.number }}
        title={<span className="font-mono">{app.number}</span>}
        status={<StatusMark entry={INSTALLMENT_APPLICATION_STATES[app.status]} look="pill" label={say(`status.${app.status}`, INSTALLMENT_APPLICATION_WORDS[app.status])} />}
        meta={`${app.customer?.name ?? ""}${app.submittedBy ? ` · ${say("app.sentBy", "Sent by {name}", { name: app.submittedBy })}` : ""}${app.submittedAt ? ` · ${formatDayTime(app.submittedAt, locale)}` : ""}${app.locationName ? ` · ${app.locationName}` : ""}`}
        {...(canApprove && waiting ? { actions: <Button variant="outline" disabled={busy} onClick={() => setDialog("decline")}>{say("app.decline", "Decline")}</Button> } : {})}
        more={
          (canApprove && waiting) || (canSell && (app.status === "draft" || waiting)) ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="outline" size="icon" aria-label={say("moreActions", "More actions")}><MoreHorizontal className="size-4" aria-hidden /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {canApprove && waiting ? <DropdownMenuItem onSelect={() => setDialog("sendBack")}>{say("app.sendBack", "Send back")}</DropdownMenuItem> : null}
                {canSell && (app.status === "draft" || waiting) ? <DropdownMenuItem onSelect={() => setDialog("withdraw")}>{say("app.withdraw", "Withdraw")}</DropdownMenuItem> : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : undefined
        }
        {...(canApprove && waiting && gate.licenceOpen ? { primary: <Button disabled={busy} onClick={() => (flagged > 0 ? setDialog("flagged") : void approve())} data-testid="application-approve">{say("app.approve", "Approve")}</Button> } : {})}
      >
        <StatStrip>
          <StatStripCell label={say("app.goodsTotal", "Goods total")} value={fp(num(app.goodsTotal))} />
          <StatStripCell label={say("app.down", "Down payment")} value={fp(num(app.downPayment))} />
          <StatStripCell label={say("app.financed", "Financed")} value={fp(num(app.financed))} />
          <StatStripCell strong label={say("app.monthly", "Monthly payment")} value={monthly} {...(app.plan ? { hint: frequencyWord(say, app.plan.frequency, app.plan.paymentCount) } : {})} />
        </StatStrip>
      </RecordHeader>

      <LicenceBanner licence={gate.licence} />
      {app.status === "approved" ? <Banner tone="success" action={app.contractId ? <Button asChild variant="outline" size="sm"><Link href={`/installments/${app.contractId}`}>{say("app.openContract", "Open contract")}</Link></Button> : undefined}>{say("app.bannerApproved", "Approved by {name} · {date}", { name: app.decidedBy ?? "–", date: formatDay(app.decidedAt, locale) })}</Banner> : null}
      {app.status === "declined" ? <Banner tone="danger">{say("app.bannerDeclined", "Declined · {reason}", { reason: app.decisionReason ?? app.declineReasons.join(", ") })}</Banner> : null}

      <Tabs value={tab} onValueChange={setTab}>
        <UnderlineTabsList>
          <UnderlineTabsTrigger value="overview">{say("app.tab.overview", "Overview")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="documents" count={app.documents.length}>{say("record.tab.documents", "Documents")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="history">{say("record.tab.history", "History")}</UnderlineTabsTrigger>
        </UnderlineTabsList>

        <TabsContent value="overview" className="grid gap-4 pt-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <div className="space-y-4">
            <Card title={say("app.checks", "Checks")}>{app.checks.length ? <CheckRows checks={app.checks} /> : <p className="text-small text-ink-2">{say("app.noChecks", "No checks were run.")}</p>}</Card>
            <Card title={say("app.goodsAndPlan", "Goods and plan")}>
              <ul className="divide-y divide-border">
                {app.goods.map((good, index) => <li key={`${good.productId}-${index}`} className="flex justify-between gap-3 py-2 text-body"><span className="truncate">{good.name}{good.qty !== 1 ? ` × ${good.qty}` : ""}{good.serial ? ` · ${good.serial}` : ""}</span><span className="tabular-nums">{fp(num(good.lineTotal))}</span></li>)}
              </ul>
              {app.plan ? <p className="text-small text-ink-2">{app.plan.name} · {frequencyWord(say, app.plan.frequency, app.plan.paymentCount)}</p> : null}
            </Card>
            {app.schedule ? (
              <Card title={say("app.terms", "Terms")}>
                <ScheduleTable kind="installment" lines={plannedLines(app.schedule.lines, fp, locale, say)} />
                <p className="text-body font-semibold">{say("app.totalPay", "Total you pay")} {fp(num(app.schedule.totalToPay))}</p>
                <p className="text-small text-ink-2">{app.signedOnPaper ? say("record.signedPaper", "Customer signed on paper") : app.signatureFileId ? say("record.signedScreen", "Customer signed on screen") : say("record.notSigned", "Not signed")}</p>
              </Card>
            ) : null}
          </div>
          <div className="space-y-4">
            <Card title={say("record.customer", "Customer")}>
              {app.customer ? (
                <>
                  <p className="text-body font-medium">{app.customer.name}</p>
                  {app.customer.phone ? <p className="text-small text-ink-2">{app.customer.phone}</p> : null}
                  <p className="text-small text-ink-2">{say("app.customerSince", "Customer since {year}", { year: new Date(app.customer.since).getFullYear() })}</p>
                  <p className="text-small text-ink-2">{say("app.creditUsed", "Credit used {owed} of {limit}", { owed: fp(num(app.customer.owedOnAccount)), limit: fp(num(app.customer.creditLimit)) })}</p>
                </>
              ) : <p className="text-small text-ink-2">–</p>}
            </Card>
            {app.guarantor ? (
              <Card title={say("record.guarantor", "Guarantor")}>
                <p className="text-body font-medium">{app.guarantor.fullName}</p>
                {app.guarantor.phone ? <p className="text-small text-ink-2">{app.guarantor.phone}</p> : null}
                <p className="text-small text-ink-2">{say(`relation.${app.guarantor.relation}`, app.guarantor.relation)}</p>
              </Card>
            ) : null}
          </div>
        </TabsContent>

        <TabsContent value="documents" className="pt-4"><ApplicationDocuments app={app} /></TabsContent>
        <TabsContent value="history" className="pt-4"><StatusTimeline variant="list" title={say("record.tab.history", "History")} entries={entries} /></TabsContent>
      </Tabs>

      {dialog === "flagged" ? <ReasonDialog title={say("app.flaggedTitle", "Approve with {n} flagged check?", { n: flagged })} confirm={say("app.approve", "Approve")} required onClose={() => setDialog(null)} onConfirm={(reason) => approve(reason)} busy={busy} /> : null}
      {dialog === "sendBack" ? <ReasonDialog title={say("app.sendBackTitle", "Send {ref} back to draft", { ref: app.number })} label={say("app.noteLabel", "Note to the person who made it")} confirm={say("app.sendBack", "Send back")} required onClose={() => setDialog(null)} onConfirm={async (note) => { if (await run(() => sendBackApplication(app.id, note))) setDialog(null); }} busy={busy} /> : null}
      {dialog === "withdraw" ? <ReasonDialog title={say("app.withdrawTitle", "Withdraw {ref}?", { ref: app.number })} confirm={say("app.withdraw", "Withdraw")} onClose={() => setDialog(null)} onConfirm={async (reason) => { if (await run(() => withdrawApplication(app.id, reason || null))) setDialog(null); }} busy={busy} /> : null}
      {dialog === "decline" ? <DeclineDialog onClose={() => setDialog(null)} busy={busy} onConfirm={async (body) => { if (await run(() => declineApplication(app.id, body), say("app.declinedToast", "Application declined"))) setDialog(null); }} /> : null}
    </PageFrame>
  );
}

function ReasonDialog({ title, label, confirm, required, onClose, onConfirm, busy }: { title: string; label?: string; confirm: string; required?: boolean; onClose: () => void; onConfirm: (reason: string) => void | Promise<void>; busy: boolean }) {
  const say = useSay();
  const [reason, setReason] = useState("");
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-[520px]">
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{label ?? say("reason", "Reason")}</DialogDescription></DialogHeader>
        <Textarea value={reason} onChange={(event) => setReason(event.target.value)} aria-label={label ?? say("reason", "Reason")} />
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>{say("cancel", "Cancel")}</Button>
          <Button onClick={() => void onConfirm(reason.trim())} disabled={busy || (required && !reason.trim())}>{confirm}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DeclineDialog({ onClose, onConfirm, busy }: { onClose: () => void; onConfirm: (body: { reasons: Array<"credit_limit" | "missing_documents" | "late_history" | "other">; note: string | null; sendSms: boolean }) => void | Promise<void>; busy: boolean }) {
  const say = useSay();
  const [reasons, setReasons] = useState<Array<(typeof DECLINE_REASONS)[number][0]>>([]);
  const [note, setNote] = useState("");
  const [sms, setSms] = useState(false);
  const toggle = (value: (typeof DECLINE_REASONS)[number][0]) => setReasons((current) => (current.includes(value) ? current.filter((entry) => entry !== value) : [...current, value]));
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-[520px]">
        <DialogHeader><DialogTitle>{say("app.declineTitle", "Decline this application")}</DialogTitle><DialogDescription>{say("app.declineHelp", "Choose at least one reason.")}</DialogDescription></DialogHeader>
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2" role="group" aria-label={say("reason", "Reason")}>
            {DECLINE_REASONS.map(([value, word]) => (
              <PlainButton key={value} type="button" aria-pressed={reasons.includes(value)} onClick={() => toggle(value)} className={`rounded-full border px-3 py-1 text-small ${reasons.includes(value) ? "border-action bg-action-soft font-medium" : "border-border"}`}>{say(`decline.${value}`, word)}</PlainButton>
            ))}
          </div>
          <div className="space-y-1.5"><Label htmlFor="in-decline-note">{say("call.note", "Note")}</Label><Textarea id="in-decline-note" value={note} onChange={(event) => setNote(event.target.value)} /></div>
          <label className="flex items-center gap-2 text-body"><Checkbox checked={sms} onCheckedChange={(checked) => setSms(checked === true)} />{say("app.sendSms", "Send the customer an SMS")}</label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>{say("cancel", "Cancel")}</Button>
          <Button variant="destructive" disabled={busy || reasons.length === 0} onClick={() => void onConfirm({ reasons, note: note.trim() || null, sendSms: sms })}>{say("app.decline", "Decline")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ApplicationDocuments({ app }: { app: Application }) {
  const say = useSay();
  const [urls, setUrls] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    for (const doc of app.documents) {
      native(api.GET("/api/v1/files/{id}", { params: { path: { id: doc.fileId } } }))
        .then((file) => live && setUrls((current) => ({ ...current, [doc.fileId]: (file.publicUrl ?? file.url) as string })))
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
  }, [app.documents]);
  const items: AttachmentItem[] = app.documents.map((doc) => ({ id: doc.id, kind: "image", url: urls[doc.fileId] ?? "", ...(urls[doc.fileId] ? { thumbUrl: urls[doc.fileId] } : {}), name: doc.label, size: 0, tag: doc.slot }));
  return <AttachmentStrip label={say("record.tab.documents", "Documents")} help={say("wizard.docs.help", "Documents are private: only staff with Installments access see them.")} items={items} slots={app.documentSlots.map((slot) => ({ tag: slot.tag, label: slot.label, required: slot.required }))} onAdd={() => undefined} onRemove={() => undefined} readOnly />;
}
