"use client";

import { useEffect, useMemo, useState } from "react";
import { useLocale } from "next-intl";
import { CalendarRange } from "@/components/icons/i/calendar-range";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { OptionCard, OptionCardGroup } from "@/components/common/option-card";
import { ScheduleTable } from "@/components/patterns/schedule-table";
import { SignaturePad, type SignatureValue } from "@/components/patterns/signature-pad";
import { askManagerApproval, type ManagerApproval } from "@/components/pos/manager-approval";
import { describeApiError } from "@/lib/api/client";
import { uploadFile } from "@/lib/media-upload/direct-upload";
import type { POSTenderDraft } from "@/lib/pos/pos-types";
import { Banner } from "@/components/installments/parts";
import { frequencyWord, newDay, num, pngFile, useSay } from "@/components/installments/format";
import { getSettings, plansPreview, type PlanPreview, type SettingsAnswer } from "@/components/installments/installments-client";
import { plannedLines } from "@/components/installments/schedule-view";
import { reportInstallmentApprovalNeeded, useInstallmentCart } from "./installment-cart";

/**
 * IN16 Till: pay in installments. The one call site is the take-payment dialog, under the deposit and on-account buttons:
 * `<InstallmentTillOffer … />` draws a Secondary full-width button "Pay {rest} in installments" and the modal 720 over the
 * payment dialog. Shown only with the plan feature, a live licence ("Offer installments at the till" on, online); plans that
 * need documents or a guarantor are not offered (the server's till channel hides them: "use an application"). The sale then
 * completes through the dialog's own `onComplete` with the tendered down payment plus a tender `installment` for the rest,
 * its `meta` carrying `{ planId, firstDueOn, signatureFileId | signedOnPaper, approval? }`.
 */
export function InstallmentTillOffer({
  total,
  rest,
  tendered,
  tenders,
  isProcessing,
  fp,
  registerId,
  onComplete,
}: {
  /** The sale's exact total. */
  total: number;
  /** What is left after what is tendered (the dialog's `leftAfter`). */
  rest: number;
  /** What is tendered now, the down payment. */
  tendered: number;
  /** The tenders so far, with the entry being typed if valid. */
  tenders: readonly POSTenderDraft[];
  isProcessing: boolean;
  fp: (amount: number) => string;
  registerId?: string | null;
  onComplete: (tenders: POSTenderDraft[], options: { deposit: boolean; onCredit: boolean }) => Promise<boolean>;
}) {
  const say = useSay();
  const cart = useInstallmentCart();
  const [config, setConfig] = useState<SettingsAnswer | "off" | null>(null);
  const [open, setOpen] = useState(false);
  const [previews, setPreviews] = useState<PlanPreview[]>([]);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let live = true;
    getSettings().then((answer) => live && setConfig(answer)).catch(() => live && setConfig("off"));
    return () => {
      live = false;
    };
  }, []);
  const settings = config && config !== "off" ? config : null;
  const live = Boolean(settings && settings.settings.offerAtTill && settings.licence.on && settings.licence.notice !== "lapsed" && settings.licence.notice !== "no_licence");
  const categories = useMemo(() => cart.lines.map((line) => line.categoryId ?? null), [cart.lines]);

  useEffect(() => {
    if (!live || cart.offline || !cart.customerId || total <= 0) return setPreviews([]);
    let active = true;
    const timer = setTimeout(() => {
      plansPreview({ goodsTotal: String(total), downPayment: String(tendered), channel: "till", categoryIds: categories })
        .then((answer) => active && (setPreviews(answer.previews), setLoaded(true)))
        .catch(() => active && (setPreviews([]), setLoaded(true)));
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [live, cart.offline, cart.customerId, total, tendered, categories]);

  if (!live) return null;
  if (cart.offline) return <p className="text-center text-xs text-muted-foreground">{say("till.offline", "Installments need a connection")}</p>;
  if (!cart.customerId) return <p className="text-center text-xs text-muted-foreground">{say("till.needsCustomer", "Add a customer to sell on installments")}</p>;
  const blocked = cart.lines.filter((line) => line.installmentEligible === false).length;
  if (blocked > 0) return <p className="text-center text-xs text-muted-foreground">{say("till.notEligible", "{n} items cannot be sold on installments", { n: blocked })}</p>;
  if (loaded && !previews.some((preview) => preview.planId)) return null;
  if (rest <= 0) return null;

  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)} disabled={isProcessing} className="h-11 w-full rounded-xl text-sm" data-testid="till-installments">
        <CalendarRange className="me-2 h-4 w-4" aria-hidden />
        {say("till.button", "Pay {amount} in installments", { amount: fp(rest) })}
      </Button>
      {open ? <Sheet previews={previews} customerName={cart.customerName ?? ""} rest={rest} tenders={tenders} fp={fp} registerId={registerId ?? null} onClose={() => setOpen(false)} onComplete={onComplete} /> : null}
    </>
  );
}

function Sheet({ previews, customerName, rest, tenders, fp, registerId, onClose, onComplete }: {
  previews: PlanPreview[]; customerName: string; rest: number; tenders: readonly POSTenderDraft[]; fp: (amount: number) => string; registerId: string | null; onClose: () => void;
  onComplete: (tenders: POSTenderDraft[], options: { deposit: boolean; onCredit: boolean }) => Promise<boolean>;
}) {
  const say = useSay();
  const locale = useLocale();
  const plans = previews.filter((preview) => preview.planId);
  const [planId, setPlanId] = useState(plans.find((preview) => preview.fit.fits)?.planId ?? "");
  const [signature, setSignature] = useState<SignatureValue | null>(null);
  const [paper, setPaper] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [approval, setApproval] = useState<ManagerApproval | null>(null);
  const [refused, setRefused] = useState(false);
  const needing = useInstallmentCart().approvalChecks;
  const chosen = plans.find((preview) => preview.planId === planId) ?? null;
  const schedule = chosen?.schedule ?? null;

  const askManager = async () => {
    const answer = await askManagerApproval({ registerId: registerId ?? "", message: say("till.askMessage", "A check on this contract needs a manager's approval."), actions: [], permissions: ["installments.approve"] });
    if (answer) setApproval(answer);
  };
  const create = async () => {
    if (!chosen || !schedule) return;
    if (!signature && !paper) return setError(say("wizard.signNeeded", "Ask the customer to sign, or tick Signed on paper"));
    setBusy(true);
    setError(null);
    try {
      let signatureFileId: string | null = null;
      if (signature) signatureFileId = (await uploadFile(await pngFile(signature.png, "customer-signature.png")))._id;
      const tender: POSTenderDraft = {
        kind: "installment",
        amount: num(schedule.financed),
        meta: { planId: chosen.planId, firstDueOn: schedule.lines[0]?.dueOn ?? newDay(30), ...(signatureFileId ? { signatureFileId } : { signedOnPaper: true }), ...(approval ? { approval: { userId: approval.userId, pin: approval.pin } } : {}) },
      };
      reportInstallmentApprovalNeeded(null);
      const done = await onComplete([...tenders, tender], { deposit: false, onCredit: false });
      if (done) onClose();
      else setRefused(true);
    } catch (cause) {
      setError(describeApiError(cause, say("till.failed", "Could not create the contract")));
      setRefused(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="max-h-[92dvh] max-w-[720px] overflow-y-auto" data-testid="till-installments-dialog">
        <DialogHeader>
          <DialogTitle>{say("till.title", "Pay in installments")}</DialogTitle>
          <DialogDescription>{say("till.line", "{name} · {amount} after the down payment", { name: customerName, amount: fp(rest) })}</DialogDescription>
        </DialogHeader>
        <div className="space-y-5">
          {error ? <Banner tone="danger">{error}</Banner> : null}
          <fieldset className="space-y-2">
            <legend className="text-small font-medium">{say("wizard.plan", "Plan")}</legend>
            <OptionCardGroup value={planId} onValueChange={setPlanId} className="sm:grid-cols-2">
              {plans.map((preview) => (
                <OptionCard
                  key={preview.planId}
                  value={preview.planId!}
                  disabled={!preview.fit.fits}
                  title={preview.name}
                  description={preview.fit.fits && preview.schedule ? `${preview.schedule.lines.length} × ${fp(num(preview.schedule.firstPayment))}` : (preview.fit.reason ?? say("till.minDown", "Needs {amount} down", { amount: fp(num(preview.fit.minimumDown)) }))}
                />
              ))}
            </OptionCardGroup>
          </fieldset>
          {refused ? (
            <div className="space-y-2">
              <Banner tone="warning">
                {needing && needing.length > 0
                  ? say(needing.length === 1 ? "till.checkNeedsApproval" : "till.checksNeedApproval", needing.length === 1 ? "1 check needs approval" : "{n} checks need approval", { n: needing.length })
                  : say("till.refused", "The sale was not completed. If a check needs approval, ask a manager.")}
              </Banner>
              <Button variant="outline" size="sm" onClick={() => void askManager()}>{approval ? say("till.approved", "Approved: try again") : say("till.askManager", "Ask a manager")}</Button>
            </div>
          ) : null}
          {schedule ? (
            <section className="space-y-3">
              <h3 className="text-title-3">{say("app.terms", "Terms")}</h3>
              <ScheduleTable kind="installment" lines={plannedLines(schedule.lines.slice(0, 6), fp, locale, say)} />
              <p className="text-body font-semibold">{say("till.total", "Total {amount}", { amount: fp(num(schedule.totalToPay)) })}{num(schedule.feeTotal) === 0 ? ` · ${say("till.noInterest", "no interest")}` : ""} · {frequencyWord(say, "monthly")}</p>
              <Button variant="ghost" size="sm" onClick={() => window.print()}>{say("wizard.printTerms", "Print terms")}</Button>
              <SignaturePad label={say("wizard.customerSignature", "Customer signature")} consent={say("wizard.consent", "By signing I agree to the payment plan above, subject to approval.")} value={signature} onChange={setSignature} />
              <label className="flex items-center gap-2 text-body"><Checkbox checked={paper} onCheckedChange={(checked) => setPaper(checked === true)} />{say("wizard.paper", "Signed on paper")}</label>
            </section>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>{say("cancel", "Cancel")}</Button>
          <Button onClick={() => void create()} disabled={busy || !schedule}>{say("till.create", "Create contract and finish sale")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
