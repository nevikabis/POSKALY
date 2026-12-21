"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Ban } from "@/components/icons/i/ban";
import { Banknote } from "@/components/icons/i/banknote";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { FileText } from "@/components/icons/i/file-text";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Pencil } from "@/components/icons/i/pencil";
import { Send } from "@/components/icons/i/send";
import { Undo2 } from "@/components/icons/i/undo-2";
import { XCircle } from "@/components/icons/i/x-circle";
import { useLocale, useTranslations } from "next-intl";
import { useMoney } from "@/components/accounting/accounting-ui";
import { TableFrame } from "@/components/common/table-frame";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import { EXPENSE_RECEIPT_ACCEPT } from "@/lib/expenses/expense-receipts";
import type { ClaimSetup, ClaimView } from "@/lib/hr/expense-claims";
import type { ExpenseClaimPayVia, ExpenseClaimStatus, HrPrivateFile } from "@/lib/hr/hr-values";
import { cn } from "@/lib/utils";

/**
 * The pieces My work → Claims and HR → Claims share (docs/HRM2_PLAN.md
 * §4.18): the status badge, the list, the form (a new claim or a draft
 * changed, its receipt uploaded privately first), and on HR's side the
 * decision and paying back. `base` is the API the screen talks to:
 * /api/my-work/claims or /api/hr/claims.
 */

export type ClaimsBase = "/api/my-work/claims" | "/api/hr/claims";

const STATUS_TONE: Record<ExpenseClaimStatus, string> = {
  draft: "bg-muted text-muted-foreground",
  pending: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  approved: "bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200",
  paid: "bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200",
  rejected: "bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200",
  cancelled: "bg-muted text-muted-foreground line-through",
};

export function useClaimText() {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  return useMemo(() => {
    const status = (value: ExpenseClaimStatus) =>
      ({
        draft: tSafe("hr.claims.status.draft", "Draft"),
        pending: tSafe("hr.claims.status.pending", "Waiting for approval"),
        approved: tSafe("hr.claims.status.approved", "Approved"),
        paid: tSafe("hr.claims.status.paid", "Paid back"),
        rejected: tSafe("hr.claims.status.rejected", "Refused"),
        cancelled: tSafe("hr.claims.status.cancelled", "Cancelled"),
      })[value];
    const way = (value: ExpenseClaimPayVia) => (value === "pay_run" ? tSafe("hr.claims.via.payRun", "Next pay run") : tSafe("hr.claims.via.direct", "At once, as an expense"));
    const day = (value: string) => new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`));
    const error = (caught: unknown) => describeApiError(caught, tSafe("hr.claims.failed", "That did not work. Try again."));
    return { tSafe, status, way, day, error };
  }, [locale, tSafe]);
}

export type ClaimText = ReturnType<typeof useClaimText>;

export function ClaimStatusBadge({ status }: { status: ExpenseClaimStatus }) {
  const text = useClaimText();
  return (
    <Badge variant="outline" className={cn("border-transparent", STATUS_TONE[status])} data-testid="claim-status">
      {text.status(status)}
    </Badge>
  );
}

/** Where an approved claim stands on its way back to the person. */
function payNote(claim: ClaimView, text: ClaimText): string | null {
  if (claim.expense) return text.tSafe("hr.claims.paidAsExpense", "Paid as {number}", { number: claim.expense.number });
  if (claim.oneOff?.status === "pending") return text.tSafe("hr.claims.onNextRun", "On the next pay run");
  if (claim.oneOff?.status === "applied") return text.tSafe("hr.claims.paidInRun", "Paid in a pay run");
  if (claim.status === "approved") return text.tSafe("hr.claims.toPay", "To be paid back");
  return null;
}

export interface ClaimRowActions {
  edit?: (claim: ClaimView) => void;
  submit?: (claim: ClaimView) => void;
  cancel?: (claim: ClaimView) => void;
  decide?: (claim: ClaimView) => void;
  payBack?: (claim: ClaimView) => void;
}

/** The claims as a table: number, whose (HR), day, category, amount, status, receipt and what may be done. */
export function ClaimTable({ claims, base, showPerson, actions, testId }: { claims: ClaimView[] | null; base: ClaimsBase; showPerson?: boolean; actions: ClaimRowActions; testId: string }): ReactNode {
  const text = useClaimText();
  const { tSafe } = text;
  const money = useMoney();
  if (claims === null) {
    return (
      <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
        {tSafe("hr.claims.loading", "Loading claims…")}
      </div>
    );
  }
  if (claims.length === 0) return <p className="text-muted-foreground py-6 text-center text-sm">{tSafe("hr.claims.empty", "No claims here.")}</p>;
  return (
    <TableFrame data-testid={testId}>
      <TableHeader>
        <TableRow>
          <TableHead>{tSafe("hr.claims.columns.claim", "Claim")}</TableHead>
          {showPerson ? <TableHead>{tSafe("hr.claims.columns.person", "Person")}</TableHead> : null}
          <TableHead className="hidden md:table-cell">{tSafe("hr.claims.columns.category", "Category")}</TableHead>
          <TableHead className="text-right">{tSafe("hr.claims.columns.amount", "Amount")}</TableHead>
          <TableHead>{tSafe("hr.claims.columns.status", "Status")}</TableHead>
          <TableHead className="text-right">
            <span className="sr-only">{tSafe("common.actions", "Actions")}</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {claims.map((claim) => {
          const note = payNote(claim, text);
          return (
            <TableRow key={claim.id} data-testid={`claim-row-${claim.number}`}>
              <TableCell>
                <div className="font-medium tabular-nums">{claim.number}</div>
                <div className="text-muted-foreground text-xs">{text.day(claim.day)}</div>
                <div className="text-muted-foreground line-clamp-2 max-w-xs text-xs">{claim.description}</div>
              </TableCell>
              {showPerson ? (
                <TableCell>
                  <div>{claim.employee.name}</div>
                  <div className="text-muted-foreground text-xs">
                    {claim.employee.code}
                    {claim.employee.hasLogin ? "" : ` · ${tSafe("hr.claims.noLogin", "no login")}`}
                  </div>
                </TableCell>
              ) : null}
              <TableCell className="hidden md:table-cell">
                <div>{claim.category.name}</div>
                <div className="text-muted-foreground text-xs">{claim.location.name}</div>
              </TableCell>
              <TableCell className="text-right tabular-nums">{money(claim.amount)}</TableCell>
              <TableCell>
                <div className="flex flex-col gap-1">
                  <ClaimStatusBadge status={claim.status} />
                  {claim.status === "pending" && claim.approval ? (
                    <span className="text-muted-foreground text-xs">{tSafe("hr.claims.atStep", "At step {step}", { step: claim.approval.step })}</span>
                  ) : null}
                  {note ? <span className="text-muted-foreground text-xs">{note}</span> : null}
                </div>
              </TableCell>
              <TableCell className="text-right">
                <div className="flex flex-wrap justify-end gap-1.5">
                  {claim.receipt ? (
                    <Button asChild size="sm" variant="ghost">
                      <a href={`${base}/${claim.id}/receipt`} target="_blank" rel="noreferrer" aria-label={tSafe("hr.claims.receipt", "Receipt")}>
                        <FileText className="h-4 w-4" />
                      </a>
                    </Button>
                  ) : null}
                  {claim.can.edit && actions.edit ? (
                    <Button type="button" size="sm" variant="ghost" onClick={() => actions.edit!(claim)} aria-label={tSafe("hr.claims.edit", "Change")}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                  ) : null}
                  {claim.can.submit && actions.submit ? (
                    <Button type="button" size="sm" variant="outline" onClick={() => actions.submit!(claim)} data-testid={`claim-submit-${claim.number}`}>
                      <Send className="mr-1 h-4 w-4" />
                      {tSafe("hr.claims.send", "Send")}
                    </Button>
                  ) : null}
                  {claim.can.decide && actions.decide ? (
                    <Button type="button" size="sm" onClick={() => actions.decide!(claim)} data-testid={`claim-decide-${claim.number}`}>
                      <CheckCircle2 className="mr-1 h-4 w-4" />
                      {tSafe("hr.claims.decide", "Decide")}
                    </Button>
                  ) : null}
                  {claim.can.payBack.length > 0 && actions.payBack ? (
                    <Button type="button" size="sm" onClick={() => actions.payBack!(claim)} data-testid={`claim-pay-${claim.number}`}>
                      <Banknote className="mr-1 h-4 w-4" />
                      {tSafe("hr.claims.payBack", "Pay back")}
                    </Button>
                  ) : null}
                  {claim.can.cancel && actions.cancel ? (
                    <Button type="button" size="sm" variant="ghost" onClick={() => actions.cancel!(claim)} aria-label={tSafe("hr.claims.cancel", "Cancel claim")}>
                      <Ban className="h-4 w-4" />
                    </Button>
                  ) : null}
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </TableFrame>
  );
}

/** Sends a receipt to private storage; throws the server's own words when it is refused. */
async function uploadReceipt(base: ClaimsBase, file: File, fallback: string): Promise<HrPrivateFile> {
  const body = new FormData();
  body.append("file", file);
  const response = await fetch(`${base}/receipt`, { method: "POST", body });
  const json = (await response.json().catch(() => null)) as { success?: boolean; message?: string; errors?: Record<string, string[]>; data?: { receipt?: HrPrivateFile } } | null;
  const receipt = json?.data?.receipt;
  if (!response.ok || !json?.success || !receipt) throw new Error(Object.values(json?.errors ?? {})[0]?.[0] || json?.message || fallback);
  return receipt;
}

const todayIso = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};

/**
 * A new claim, or a draft changed: the day it was spent, the category, the
 * amount (refused above the limit), the branch, what it was for and the
 * receipt. "Send" sends it for approval; "Keep as draft" keeps it.
 */
export function ClaimFormDialog({
  open,
  onOpenChange,
  base,
  setup,
  claim,
  onDone,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  base: ClaimsBase;
  setup: ClaimSetup | null;
  /** A draft being changed; a new claim when absent. */
  claim?: ClaimView | null;
  onDone: () => void;
}): ReactNode {
  const text = useClaimText();
  const { tSafe } = text;
  const money = useMoney();
  const requestKey = useRequestKey("claim-save");
  const picker = useRef<HTMLInputElement>(null);
  const forSomeone = base === "/api/hr/claims";
  const [employeeId, setEmployeeId] = useState("");
  const [day, setDay] = useState(todayIso());
  const [categoryId, setCategoryId] = useState("");
  const [amount, setAmount] = useState<number | undefined>(undefined);
  const [locationId, setLocationId] = useState("");
  const [description, setDescription] = useState("");
  const [receipt, setReceipt] = useState<HrPrivateFile | null>(null);
  const [busy, setBusy] = useState<"upload" | "draft" | "send" | null>(null);

  useEffect(() => {
    if (!open) return;
    requestKey.reset();
    setEmployeeId(claim?.employee.id ?? "");
    setDay(claim?.day ?? todayIso());
    setCategoryId(claim?.category.id ?? "");
    setAmount(claim?.amount);
    setLocationId(claim?.location.id ?? "");
    setDescription(claim?.description ?? "");
    setReceipt(null);
    if (picker.current) picker.current.value = "";
  }, [open, claim, requestKey]);

  const over = amount !== undefined && setup?.maxPerClaim != null && amount > setup.maxPerClaim;
  const ready = Boolean(day && categoryId && amount && amount > 0 && description.trim() && !over && (!forSomeone || claim || employeeId));

  const attach = async (file: File | null) => {
    if (!file) return;
    setBusy("upload");
    try {
      setReceipt(await uploadReceipt(base, file, tSafe("hr.claims.receiptFailed", "The receipt was not added")));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tSafe("hr.claims.receiptFailed", "The receipt was not added"));
      if (picker.current) picker.current.value = "";
    } finally {
      setBusy(null);
    }
  };

  const save = async (send: boolean) => {
    if (!ready) return;
    setBusy(send ? "send" : "draft");
    const fields = {
      day,
      categoryAccountId: categoryId,
      amount: amount!,
      description: description.trim(),
      locationId: locationId || null,
      ...(receipt ? { receipt } : {}),
    };
    try {
      if (claim) {
        // My work answers GET and POST only; HR → Claims changes a draft with PATCH.
        const update = forSomeone ? apiClient.patch.bind(apiClient) : apiClient.post.bind(apiClient);
        const { claim: saved } = await update<{ claim: ClaimView }>(`${base}/${claim.id}`, { ...fields, version: claim.version }, { headers: { "Idempotency-Key": requestKey.current() } });
        if (send) await apiClient.post(`${base}/${claim.id}/submit`, { version: saved.version }, { headers: { "Idempotency-Key": `${requestKey.current()}-send` } });
      } else {
        await apiClient.post(base, { ...fields, ...(forSomeone ? { employeeId } : {}), submit: send }, { headers: { "Idempotency-Key": requestKey.current() } });
      }
      requestKey.settle();
      toast.success(send ? tSafe("hr.claims.sentToast", "Claim sent for approval") : tSafe("hr.claims.savedToast", "Claim kept as a draft"));
      onDone();
    } catch (error) {
      requestKey.settle(error);
      toast.error(text.error(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="claim-form">
        <DialogHeader>
          <DialogTitle>{claim ? tSafe("hr.claims.form.editTitle", "Change claim {number}", { number: claim.number }) : tSafe("hr.claims.form.newTitle", "New expense claim")}</DialogTitle>
          <DialogDescription>{tSafe("hr.claims.form.description", "Money you spent for the business, with the receipt. Once approved it is paid back to you.")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          {forSomeone && !claim ? (
            <div className="grid gap-1.5 sm:col-span-2">
              <Label htmlFor="claim-person" required>{tSafe("hr.claims.form.person", "For")}</Label>
              <Select value={employeeId} onValueChange={setEmployeeId}>
                <SelectTrigger id="claim-person">
                  <SelectValue placeholder={tSafe("hr.claims.form.personPlaceholder", "Someone without a login")} />
                </SelectTrigger>
                <SelectContent>
                  {(setup?.people ?? []).map((person) => (
                    <SelectItem key={person.id} value={person.id}>
                      {person.name} · {person.code}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {setup && setup.people.length === 0 ? <p className="text-muted-foreground text-xs">{tSafe("hr.claims.form.noPeople", "Everyone you may claim for signs in and makes their own claims on My work.")}</p> : null}
            </div>
          ) : null}
          <div className="grid gap-1.5">
            <Label htmlFor="claim-day" required>{tSafe("hr.claims.form.day", "Spent on")}</Label>
            <DateField id="claim-day" value={day} onChange={setDay} disableAfter={new Date()} className="w-full" />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="claim-amount" required>{tSafe("hr.claims.form.amount", "Amount")}</Label>
            <NumberInput id="claim-amount" className="tabular-nums" min={0} step={0.01} value={amount} onValueChange={setAmount} />
            {setup?.maxPerClaim != null ? (
              <p className={cn("text-xs", over ? "text-destructive" : "text-muted-foreground")}>{tSafe("hr.claims.form.limit", "At most {amount} a claim", { amount: money(setup.maxPerClaim) })}</p>
            ) : null}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="claim-category" required>{tSafe("hr.claims.form.category", "Category")}</Label>
            <Select value={categoryId} onValueChange={setCategoryId}>
              <SelectTrigger id="claim-category">
                <SelectValue placeholder={tSafe("hr.claims.form.categoryPlaceholder", "What kind of cost")} />
              </SelectTrigger>
              <SelectContent>
                {(setup?.categories ?? []).map((category) => (
                  <SelectItem key={category.id} value={category.id}>
                    {category.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="claim-branch">{tSafe("hr.claims.form.branch", "Branch")}</Label>
            <Select value={locationId || "home"} onValueChange={(value) => setLocationId(value === "home" ? "" : value)}>
              <SelectTrigger id="claim-branch">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="home">{tSafe("hr.claims.form.homeBranch", "Their own branch")}</SelectItem>
                {(setup?.locations ?? []).map((location) => (
                  <SelectItem key={location.id} value={location.id}>
                    {location.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="claim-description" required>{tSafe("hr.claims.form.what", "What it was for")}</Label>
            <Textarea id="claim-description" rows={2} maxLength={1000} value={description} onChange={(event) => setDescription(event.target.value)} />
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="claim-receipt">{tSafe("hr.claims.form.receipt", "Receipt (photo or PDF)")}</Label>
            <Input id="claim-receipt" ref={picker} type="file" accept={EXPENSE_RECEIPT_ACCEPT} disabled={busy !== null} onChange={(event) => void attach(event.target.files?.[0] ?? null)} />
            <p className="text-muted-foreground text-xs">
              {busy === "upload"
                ? tSafe("hr.claims.form.uploading", "Adding the receipt…")
                : receipt
                  ? tSafe("hr.claims.form.receiptAdded", "Added: {name}", { name: receipt.name })
                  : claim?.receipt
                    ? tSafe("hr.claims.form.receiptKept", "Kept: {name}. Choose a file to replace it.", { name: claim.receipt.name })
                    : tSafe("hr.claims.form.receiptHint", "Kept privately: only the people who decide or pay the claim see it.")}
            </p>
          </div>
        </div>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={busy !== null || !ready} onClick={() => void save(false)} data-testid="claim-save-draft">
            {busy === "draft" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.claims.form.keepDraft", "Keep as draft")}
          </Button>
          <Button type="button" disabled={busy !== null || !ready} onClick={() => void save(true)} data-testid="claim-send">
            {busy === "send" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Send className="mr-1.5 h-4 w-4" />}
            {tSafe("hr.claims.form.send", "Send for approval")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Sends a draft, or cancels a claim, after asking; the list reloads after. */
export function useClaimSimpleActions(base: ClaimsBase, reload: () => void) {
  const text = useClaimText();
  const { tSafe } = text;
  const { confirm } = useConfirmation();
  return useMemo(
    () => ({
      submit: async (claim: ClaimView) => {
        try {
          await apiClient.post(`${base}/${claim.id}/submit`, { version: claim.version }, { headers: { "Idempotency-Key": `claim-submit-${claim.id}-${claim.version}` } });
          toast.success(tSafe("hr.claims.sentToast", "Claim sent for approval"));
          reload();
        } catch (error) {
          toast.error(text.error(error));
        }
      },
      cancel: async (claim: ClaimView) => {
        const sure = await confirm({
          title: tSafe("hr.claims.cancelTitle", "Cancel claim {number}?", { number: claim.number }),
          description: tSafe("hr.claims.cancelHint", "It will not be paid back. If it waits on the next pay run, it comes off it."),
          confirmText: tSafe("hr.claims.cancel", "Cancel claim"),
          cancelText: tSafe("hr.claims.keep", "Keep it"),
          variant: "destructive",
        });
        if (!sure) return;
        try {
          await apiClient.post(`${base}/${claim.id}/cancel`, { version: claim.version }, { headers: { "Idempotency-Key": `claim-cancel-${claim.id}-${claim.version}` } });
          toast.success(tSafe("hr.claims.cancelledToast", "Claim cancelled"));
          reload();
        } catch (error) {
          toast.error(text.error(error));
        }
      },
    }),
    [base, confirm, reload, tSafe, text],
  );
}

type Decision = "approve" | "return" | "reject";

/** Approve, send back or refuse a pending claim, with a note (needed to send back or refuse). */
export function ClaimDecideDialog({ claim, onOpenChange, onDone }: { claim: ClaimView | null; onOpenChange: (open: boolean) => void; onDone: () => void }): ReactNode {
  const text = useClaimText();
  const { tSafe } = text;
  const money = useMoney();
  const requestKey = useRequestKey("claim-decide");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<Decision | null>(null);

  useEffect(() => {
    if (!claim) return;
    setNote("");
    requestKey.reset();
  }, [claim, requestKey]);

  const decide = async (decision: Decision) => {
    if (!claim) return;
    if (decision !== "approve" && !note.trim()) {
      toast.error(decision === "return" ? tSafe("hr.claims.returnNeedsNote", "Say why it goes back") : tSafe("hr.claims.refuseNeedsNote", "Say why it is refused"));
      return;
    }
    setBusy(decision);
    try {
      await apiClient.post(`/api/hr/claims/${claim.id}/decide`, { decision, note: note.trim() || null, version: claim.version }, { headers: { "Idempotency-Key": `${requestKey.current()}-${decision}` } });
      requestKey.settle();
      toast.success(
        decision === "approve" ? tSafe("hr.claims.approvedToast", "Claim approved") : decision === "return" ? tSafe("hr.claims.returnedToast", "Claim sent back") : tSafe("hr.claims.refusedToast", "Claim refused"),
      );
      onDone();
    } catch (error) {
      requestKey.settle(error);
      toast.error(text.error(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={claim !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="claim-decide-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.claims.decideTitle", "Claim {number}", { number: claim?.number ?? "" })}</DialogTitle>
          <DialogDescription>
            {claim ? `${claim.employee.name} · ${claim.category.name} · ${text.day(claim.day)} · ${money(claim.amount)}` : ""}
            {claim?.approval ? ` · ${tSafe("hr.claims.atStep", "At step {step}", { step: claim.approval.step })}` : ""}
          </DialogDescription>
        </DialogHeader>
        {claim?.description ? <p className="text-sm">{claim.description}</p> : null}
        <div className="space-y-1.5">
          <Label htmlFor="claim-decide-note">{tSafe("hr.claims.decideNote", "Note (needed to send back or refuse)")}</Label>
          <Textarea id="claim-decide-note" rows={2} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
        </div>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void decide("return")}>
            {busy === "return" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Undo2 className="mr-1.5 h-4 w-4" />}
            {tSafe("hr.claims.sendBack", "Send back")}
          </Button>
          <Button type="button" variant="destructive" disabled={busy !== null} onClick={() => void decide("reject")}>
            {busy === "reject" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <XCircle className="mr-1.5 h-4 w-4" />}
            {tSafe("hr.claims.refuse", "Refuse")}
          </Button>
          <Button type="button" disabled={busy !== null} onClick={() => void decide("approve")} data-testid="claim-approve">
            {busy === "approve" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <CheckCircle2 className="mr-1.5 h-4 w-4" />}
            {tSafe("hr.claims.approve", "Approve")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Pay an approved claim back: on the next pay run, or at once from a cash or bank account as an expense. */
export function ClaimPayBackDialog({ claim, setup, onOpenChange, onDone }: { claim: ClaimView | null; setup: ClaimSetup | null; onOpenChange: (open: boolean) => void; onDone: () => void }): ReactNode {
  const text = useClaimText();
  const { tSafe } = text;
  const money = useMoney();
  const requestKey = useRequestKey("claim-pay-back");
  const ways = claim?.can.payBack ?? [];
  const [via, setVia] = useState<ExpenseClaimPayVia>("pay_run");
  const [accountId, setAccountId] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!claim) return;
    setVia(claim.can.payBack[0] ?? "pay_run");
    setAccountId("");
    requestKey.reset();
  }, [claim, requestKey]);

  const accounts = setup?.moneyAccounts ?? [];
  const blocked = via === "direct" && !accountId;

  const pay = async () => {
    if (!claim || blocked) return;
    setBusy(true);
    try {
      await apiClient.post(`/api/hr/claims/${claim.id}/pay-back`, { via, paidAccountId: via === "direct" ? accountId : null, version: claim.version }, { headers: { "Idempotency-Key": requestKey.current() } });
      requestKey.settle();
      toast.success(via === "direct" ? tSafe("hr.claims.paidToast", "Paid back as an expense") : tSafe("hr.claims.onRunToast", "It goes on the next pay run"));
      onDone();
    } catch (error) {
      requestKey.settle(error);
      toast.error(text.error(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={claim !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="claim-pay-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.claims.payTitle", "Pay back {number}", { number: claim?.number ?? "" })}</DialogTitle>
          <DialogDescription>{claim ? `${claim.employee.name} · ${money(claim.amount)}` : ""}</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {ways.length > 1 ? (
            <div className="grid gap-1.5">
              <Label htmlFor="claim-pay-via">{tSafe("hr.claims.payVia", "How")}</Label>
              <Select value={via} onValueChange={(value) => setVia(value as ExpenseClaimPayVia)}>
                <SelectTrigger id="claim-pay-via">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ways.map((way) => (
                    <SelectItem key={way} value={way}>
                      {text.way(way)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {via === "pay_run" ? (
            <p className="text-muted-foreground text-sm">{tSafe("hr.claims.payRunHint", "It goes on their next monthly pay as a line that is never taxed. It counts as paid once that pay run is approved.")}</p>
          ) : accounts.length === 0 ? (
            <p className="text-muted-foreground text-sm">{tSafe("hr.claims.noAccounts", "Paying at once needs the right to record expenses, and a cash or bank account.")}</p>
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="claim-pay-account">{tSafe("hr.claims.payFrom", "Paid from")}</Label>
              <Select value={accountId} onValueChange={setAccountId}>
                <SelectTrigger id="claim-pay-account">
                  <SelectValue placeholder={tSafe("hr.claims.payFromPlaceholder", "Cash or bank account")} />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((account) => (
                    <SelectItem key={account.id} value={account.id}>
                      {account.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-muted-foreground text-xs">{tSafe("hr.claims.directHint", "Recorded as an expense paid to them, with the receipt. Voiding that expense puts the claim back to be paid again.")}</p>
            </div>
          )}
        </div>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tSafe("hr.claims.close", "Close")}
          </Button>
          <Button type="button" disabled={busy || blocked || (via === "direct" && accounts.length === 0)} onClick={() => void pay()} data-testid="claim-pay-send">
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Banknote className="mr-1.5 h-4 w-4" />}
            {tSafe("hr.claims.payBack", "Pay back")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
