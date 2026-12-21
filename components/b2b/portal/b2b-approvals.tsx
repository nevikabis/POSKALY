"use client";

import { useState } from "react";
import { useLocale } from "next-intl";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { StatusMark } from "@/components/patterns/status-mark";
import { PublicStateCard } from "@/components/patterns/public-page";
import { EmptyState } from "@/components/common/empty-state";
import { Button, PlainButton } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { B2B_REQUEST_STATUS } from "../b2b-status";
import { b2b, dayText, money, num, PUBLIC } from "../b2b-api";
import { useB2bText } from "../b2b-text";
import { B2bPage } from "./b2b-provider";
import { usePublicGet } from "./use-public-get";

interface ApprovalWire {
  id: string;
  number: string;
  status: "awaiting_approval" | "approved" | "rejected" | "quote_requested";
  placedBy: { portalUserId: string; name: string };
  createdAt: string;
  lineCount: number;
  total: number;
  overBy: number;
  currency: string;
  customerPo: string | null;
  note: string | null;
  decisionNote: string | null;
  orderNumber: string | null;
  lines: Array<{ productId: string; name: string; sku: string | null; qty: number }>;
}

/**
 * CG3 W3-T10 (COM-B7): approvers clear waiting orders: Waiting · Done, a sheet per request with the lines, the buyer's note
 * and PO, "Approve and order" or "Reject" with a reason the buyer is told. Anyone else gets "Only approvers can see this page".
 */
export function B2bApprovals() {
  const bt = useB2bText();
  const locale = useLocale();
  const [which, setWhich] = useState<"waiting" | "done">("waiting");
  const list = usePublicGet<{ items: ApprovalWire[]; waiting: number }>(`${PUBLIC}/approvals?which=${which}`);
  const [open, setOpen] = useState<ApprovalWire | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const decide = async (approve: boolean) => {
    if (!open) return;
    setBusy(true);
    setProblem(null);
    try {
      const answer = await b2b<{ status: string; orderNumber: string | null }>(`${PUBLIC}/approvals/${open.id}/decision`, { method: "POST", body: approve ? { approve: true } : { approve: false, reason: reason.trim() } });
      toast.success(approve ? bt("approvals.approved", "Approved · Order {number} placed", { number: answer.orderNumber ?? "" }) : bt("approvals.rejected", "Rejected"));
      setOpen(null);
      setRejecting(false);
      setReason("");
      list.reload();
    } catch (error) {
      setProblem(describeApiError(error, bt("approvals.failed", "That did not go through.")));
    } finally {
      setBusy(false);
    }
  };

  const word = (status: ApprovalWire["status"]) => (status === "awaiting_approval" ? bt("status.awaitingApproval", "Waiting for approval") : status === "approved" ? bt("status.approved", "Approved") : status === "rejected" ? bt("status.rejected", "Rejected") : bt("status.quoteRequested", "Quote requested"));

  return (
    <B2bPage width="regular" title={bt("nav.approvals", "Approvals")}>
      <div className="flex flex-col gap-4" data-testid="b2b-approvals">
        <h1 className="text-title-1">{bt("nav.approvals", "Approvals")}</h1>
        {list.status === "forbidden" ? <PublicStateCard kind="not_found" title={bt("approvals.onlyApprovers", "Only approvers can see this page")} /> : null}
        {list.status !== "forbidden" ? (
          <Tabs value={which} onValueChange={(value) => setWhich(value as "waiting" | "done")}>
            <TabsList aria-label={bt("nav.approvals", "Approvals")}>
              <TabsTrigger value="waiting">{bt("approvals.waiting", "Waiting")}{list.status === "ready" && list.data.waiting > 0 ? ` (${list.data.waiting})` : ""}</TabsTrigger>
              <TabsTrigger value="done">{bt("approvals.done", "Done")}</TabsTrigger>
            </TabsList>
          </Tabs>
        ) : null}
        {list.status === "loading" ? <Skeleton className="h-40 w-full rounded-card" /> : null}
        {list.status === "error" ? <PublicStateCard kind="error" actions={<Button variant="secondary" onClick={list.reload}>{bt("common.tryAgain", "Try again")}</Button>} /> : null}
        {list.status === "ready" && list.data.items.length === 0 ? <EmptyState kind="empty" icon={<ShieldCheck aria-hidden />} tone="success" title={which === "waiting" ? bt("approvals.nothing", "Nothing waits for you") : bt("approvals.nothingDone", "Nothing answered yet")} /> : null}
        {list.status === "ready" && list.data.items.length > 0 ? (
          <ul className="flex flex-col divide-y divide-border rounded-card border border-border bg-card shadow-card">
            {list.data.items.map((request) => (
              <li key={request.id}>
                <PlainButton type="button" onClick={() => setOpen(request)} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-start hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring-soft">
                  <span className="font-medium">{request.placedBy.name}</span>
                  <span className="font-mono text-small text-ink-3">{request.number}</span>
                  <span className="text-small text-ink-3">{dayText(request.createdAt, locale)} · {bt("approvals.lines", "{n} lines", { n: request.lineCount })}</span>
                  <span className="ms-auto tabular-nums">{money(request.total, request.currency)}</span>
                  {request.overBy > 0 && request.status === "awaiting_approval" ? <span className="w-full text-end text-caption text-status-warning-ink">{bt("approvals.overBy", "Over by {amount}", { amount: money(request.overBy, request.currency) })}</span> : null}
                  <StatusMark entry={B2B_REQUEST_STATUS[request.status]} look="cell" label={word(request.status)} />
                </PlainButton>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <Sheet open={Boolean(open)} onOpenChange={(next) => { if (!next) { setOpen(null); setRejecting(false); setReason(""); setProblem(null); } }}>
        <SheetContent side="right" className="w-full sm:max-w-[640px]">
          {open ? (
            <>
              <SheetHeader>
                <SheetTitle>{bt("approvals.request", "Request {number} from {name}", { number: open.number, name: open.placedBy.name })}</SheetTitle>
                <SheetDescription>{dayText(open.createdAt, locale)}</SheetDescription>
              </SheetHeader>
              <div className="flex flex-col gap-4 overflow-y-auto p-4">
                <ul className="divide-y divide-border">
                  {open.lines.map((line, index) => (
                    <li key={index} className="flex justify-between gap-3 py-2">
                      <span>{line.name}{line.sku ? <span className="ms-2 font-mono text-caption text-ink-3">{line.sku}</span> : null}</span>
                      <span className="tabular-nums">× {num(line.qty)}</span>
                    </li>
                  ))}
                </ul>
                <p className="text-end text-body font-medium tabular-nums">{money(open.total, open.currency)}</p>
                {open.customerPo ? <p className="text-small text-ink-2">{bt("approvals.po", "PO {po}", { po: open.customerPo })}</p> : null}
                {open.note ? <p className="rounded-control bg-subtle p-3 text-small">{open.note}</p> : null}
                {open.decisionNote ? <p className="text-small text-ink-2">{open.decisionNote}</p> : null}
                {rejecting ? (
                  <div className="flex flex-col gap-1.5">
                    <label htmlFor="b2b-reject" className="text-small font-medium">{bt("approvals.tellWhy", "Tell {name} why", { name: open.placedBy.name })}</label>
                    <Textarea id="b2b-reject" rows={3} value={reason} onChange={(event) => setReason(event.target.value)} autoFocus />
                  </div>
                ) : null}
                {problem ? <p role="alert" className="text-small text-status-danger-ink">{problem}</p> : null}
              </div>
              {open.status === "awaiting_approval" ? (
                <SheetFooter className="flex-row justify-end gap-2 border-t border-border p-4">
                  {rejecting ? (
                    <>
                      <Button variant="ghost" onClick={() => setRejecting(false)}>{bt("common.cancel", "Cancel")}</Button>
                      <Button variant="secondary" disabled={busy || !reason.trim()} onClick={() => void decide(false)}>{bt("approvals.reject", "Reject")}</Button>
                    </>
                  ) : (
                    <>
                      <Button variant="secondary" onClick={() => setRejecting(true)}>{bt("approvals.reject", "Reject")}</Button>
                      <Button disabled={busy} onClick={() => void decide(true)}>{bt("approvals.approve", "Approve and order")}</Button>
                    </>
                  )}
                </SheetFooter>
              ) : null}
            </>
          ) : null}
        </SheetContent>
      </Sheet>
    </B2bPage>
  );
}
