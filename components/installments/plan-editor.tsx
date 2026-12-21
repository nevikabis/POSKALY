"use client";

import { useEffect, useMemo, useState } from "react";
import { Info } from "@/components/icons/i/info";
import { Plus } from "@/components/icons/i/plus";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { OptionCard, OptionCardGroup } from "@/components/common/option-card";
import { QuantityStepper } from "@/components/patterns/quantity-stepper";
import { Wizard, type WizardStep } from "@/components/patterns/wizard";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { useCurrency, useCurrencyFormatter } from "@/providers/currency-provider";
import { frequencyWord, num, useSay } from "./format";
import { createPlan, getPlan, planRules, plansPreview, updatePlan, type DocumentSlot, type Frequency, type Plan, type PlanBody, type PlanPreview } from "./installments-client";
import { LicencePanel, useInstallmentGate } from "./licence-gate";
import { Banner, LoadError, Row } from "./parts";
import { useLoad } from "./use-load";

interface Form {
  name: string; description: string; minTotal: number | undefined; maxTotal: number | undefined; productScope: "all" | "categories";
  downPercent: number; downMinimum: number; paymentCount: number; frequency: Frequency; graceDays: number; lastPayment: "same" | "balloon"; balloonPercent: number;
  feeKind: "none" | "fixed" | "percent"; feeAmount: number | undefined; feePercent: number; feeWhen: "with_down" | "spread"; lateFeeAmount: number; lateFeeCap: number | undefined;
  refundUnearnedFee: boolean; securityDeposit: number; checkCreditLimit: boolean; maxOpenContracts: number | undefined; maxDaysLate: number | undefined;
  documents: DocumentSlot[]; guarantor: "not_asked" | "optional" | "required"; autoApprove: boolean; autoApproveUnder: number | undefined; release: "on_deposit" | "on_payoff";
}
const EMPTY: Form = {
  name: "", description: "", minTotal: undefined, maxTotal: undefined, productScope: "all", downPercent: 25, downMinimum: 0, paymentCount: 6, frequency: "monthly", graceDays: 3, lastPayment: "same", balloonPercent: 20,
  feeKind: "none", feeAmount: undefined, feePercent: 0, feeWhen: "with_down", lateFeeAmount: 0, lateFeeCap: undefined, refundUnearnedFee: false, securityDeposit: 0, checkCreditLimit: true,
  maxOpenContracts: 2, maxDaysLate: undefined, documents: [], guarantor: "not_asked", autoApprove: false, autoApproveUnder: undefined, release: "on_deposit",
};
const STEP_IDS = ["basics", "payments", "charges", "rules", "review"] as const;
type StepId = (typeof STEP_IDS)[number];
const m = (value: number | undefined): string | null => (value === undefined ? null : String(Number(value.toFixed(4))));

const formOf = (plan: Plan): Form => ({
  name: plan.name, description: plan.description ?? "", minTotal: plan.minTotal ? num(plan.minTotal) : undefined, maxTotal: plan.maxTotal ? num(plan.maxTotal) : undefined, productScope: plan.productScope,
  downPercent: num(plan.downPercent), downMinimum: num(plan.downMinimum), paymentCount: plan.paymentCount, frequency: plan.frequency, graceDays: plan.graceDays, lastPayment: plan.lastPayment, balloonPercent: num(plan.balloonPercent ?? 20),
  feeKind: plan.feeKind, feeAmount: plan.feeAmount ? num(plan.feeAmount) : undefined, feePercent: num(plan.feePercent ?? 0), feeWhen: plan.feeWhen, lateFeeAmount: num(plan.lateFeeAmount), lateFeeCap: plan.lateFeeCap ? num(plan.lateFeeCap) : undefined,
  refundUnearnedFee: plan.refundUnearnedFee, securityDeposit: num(plan.securityDeposit), checkCreditLimit: plan.checkCreditLimit, maxOpenContracts: plan.maxOpenContracts ?? undefined, maxDaysLate: plan.maxDaysLate ?? undefined,
  documents: plan.documents, guarantor: plan.guarantor, autoApprove: plan.autoApprove, autoApproveUnder: plan.autoApproveUnder ? num(plan.autoApproveUnder) : undefined, release: plan.release,
});
const bodyOf = (f: Form): Omit<PlanBody, "version"> => ({
  name: f.name.trim() || "Draft", description: f.description.trim() || null, minTotal: m(f.minTotal), maxTotal: m(f.maxTotal), productScope: f.productScope,
  downPercent: String(f.downPercent), downMinimum: String(f.downMinimum), paymentCount: f.paymentCount, frequency: f.frequency, graceDays: f.graceDays, lastPayment: f.lastPayment, balloonPercent: f.lastPayment === "balloon" ? String(f.balloonPercent) : null,
  feeKind: f.feeKind, feeAmount: f.feeKind === "fixed" ? m(f.feeAmount) : null, feePercent: f.feeKind === "percent" ? String(f.feePercent) : null, feeWhen: f.feeWhen, lateFeeAmount: String(f.lateFeeAmount), lateFeeCap: m(f.lateFeeCap),
  refundUnearnedFee: f.refundUnearnedFee, securityDeposit: String(f.securityDeposit), checkCreditLimit: f.checkCreditLimit, maxOpenContracts: f.maxOpenContracts ?? null, maxDaysLate: f.maxDaysLate ?? null,
  documents: f.documents, guarantor: f.guarantor, autoApprove: f.autoApprove, autoApproveUnder: f.autoApprove ? m(f.autoApproveUnder) : null, release: f.release,
});

/** IN13 Plan editor (`/installments/plans/new`, `/plans/[id]`, K3 Wizard): make or change a plan, seeing an example schedule as it changes (the server's `plans.preview`). */
export function PlanEditor({ id }: { id?: string }) {
  const gate = useInstallmentGate();
  const { load, reload } = useLoad<Plan | null>(id ? () => getPlan(id) : () => Promise.resolve(null), [id]);
  const say = useSay();
  if (gate.blocked) return <div className="mx-auto max-w-[760px] px-4 py-10"><LicencePanel country={gate.licence?.country ?? null} /></div>;
  if (load.state === "loading") return <div className="mx-auto max-w-[1000px] space-y-4 px-4 py-10" aria-busy="true"><Skeleton className="h-12 w-full" /><Skeleton className="h-64 w-full" /></div>;
  if (load.state === "error") return <div className="mx-auto max-w-[760px] px-4 py-10"><LoadError message={load.message} {...(load.status !== undefined ? { status: load.status } : {})} onRetry={reload} what={say("plans.what", "plans")} /></div>;
  return <EditorBody plan={load.data} licenceOpen={gate.licenceOpen} />;
}

function EditorBody({ plan, licenceOpen }: { plan: Plan | null; licenceOpen: boolean }) {
  const say = useSay();
  const router = useRouter();
  const fp = useCurrencyFormatter();
  const { currency } = useCurrency();
  const [form, setForm] = useState<Form>(plan ? formOf(plan) : EMPTY);
  const [dirty, setDirty] = useState(false);
  const [step, setStep] = useState<StepId>(plan ? "review" : "basics");
  const [example, setExample] = useState<number | undefined>(24000);
  const [preview, setPreview] = useState<PlanPreview | null>(null);
  const [rules, setRules] = useState<{ country: string | null; prohibited: string[]; maxFeePercent: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setForm((current) => ({ ...current, [key]: value }));
    setDirty(true);
  };
  useEffect(() => {
    planRules().then(setRules).catch(() => setRules(null));
  }, []);
  const draftKey = JSON.stringify([bodyOf(form), example]);
  useEffect(() => {
    if (!example || example <= 0) return setPreview(null);
    let live = true;
    const timer = setTimeout(() => {
      plansPreview({ goodsTotal: String(example), draft: bodyOf(form) })
        .then((answer) => live && setPreview(answer.previews[0] ?? null))
        .catch(() => live && setPreview(null));
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey]);

  const steps: WizardStep[] = useMemo(
    () => [
      { id: "basics", title: say("planEditor.basics", "Basics") },
      { id: "payments", title: say("planEditor.payments", "Payments") },
      { id: "charges", title: say("planEditor.charges", "Charges") },
      { id: "rules", title: say("planEditor.rules", "Rules") },
      { id: "review", title: say("planEditor.review", "Review") },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const index = STEP_IDS.indexOf(step);
  const save = async () => {
    if (!form.name.trim()) {
      setStep("basics");
      return setError(say("planEditor.nameNeeded", "Give the plan a name"));
    }
    setBusy(true);
    setError(null);
    try {
      const body = { ...bodyOf(form), name: form.name.trim() };
      if (plan) await updatePlan(plan.id, { ...body, version: plan.version });
      else await createPlan(body);
      toast.success(plan ? say("planEditor.saved", "Plan saved") : say("planEditor.created", "Plan created"));
      setDirty(false);
      router.push("/installments/plans");
    } catch (cause) {
      setError(describeApiError(cause, say("plans.saveFailed", "Could not save this plan")));
    } finally {
      setBusy(false);
    }
  };
  const onContinue = () => (step === "review" ? void save() : setStep(STEP_IDS[index + 1] as StepId));
  const field = (label: string, htmlFor: string, control: React.ReactNode, help?: string, required?: boolean) => (
    <div className="space-y-1.5"><Label htmlFor={htmlFor}>{label}</Label>{control}{help ? <p className="text-caption text-ink-3">{help}</p> : null}</div>
  );
  const sched = preview?.schedule ?? null;

  const summary = (
    <div className="space-y-3">
      <h3 className="text-title-3">{say("planEditor.example", "Example on")}</h3>
      <CurrencyNumberInput currencySymbol={currency.symbol} value={example} min={0} onValueChange={setExample} aria-label={say("planEditor.example", "Example on")} />
      {sched ? (
        <dl className="divide-y divide-border">
          <Row label={say("record.downPayment", "Down payment")} value={fp(num(sched.downPayment))} />
          <Row label={say("record.financedLabel", "Financed")} value={fp(num(sched.financed))} />
          <Row label={say("record.fee", "Fee")} value={num(sched.feeTotal) > 0 ? fp(num(sched.feeTotal)) : say("record.none", "None")} />
        </dl>
      ) : null}
      <p className="text-figure-m font-semibold tabular-nums">{sched ? `${sched.lines.length} × ${fp(num(sched.firstPayment))} ${frequencyWord(say, form.frequency)}` : "–"}</p>
      {sched ? <p className="text-body">{say("planEditor.total", "Total the customer pays")} <span className="font-semibold tabular-nums">{fp(num(sched.totalToPay))}</span></p> : null}
      {preview && !preview.fit.fits && preview.fit.reason ? <p className="text-small text-status-warning-ink">{preview.fit.reason}</p> : null}
    </div>
  );

  const body: Record<StepId, React.ReactNode> = {
    basics: (
      <div className="max-w-[760px] space-y-4">
        {field(say("planEditor.name", "Name"), "pl-name", <Input id="pl-name" value={form.name} onChange={(event) => set("name", event.target.value)} autoFocus />, undefined, true)}
        {field(say("planEditor.description", "Description (shown to customers)"), "pl-desc", <Textarea id="pl-desc" value={form.description} onChange={(event) => set("description", event.target.value)} />)}
        <div className="grid gap-3 sm:grid-cols-2">
          {field(say("planEditor.totalFrom", "For totals from"), "pl-min", <CurrencyNumberInput id="pl-min" currencySymbol={currency.symbol} value={form.minTotal} min={0} onValueChange={(v) => set("minTotal", v)} />)}
          {field(say("planEditor.totalTo", "For totals up to"), "pl-max", <CurrencyNumberInput id="pl-max" currencySymbol={currency.symbol} value={form.maxTotal} min={0} onValueChange={(v) => set("maxTotal", v)} />)}
        </div>
        <fieldset className="space-y-2">
          <legend className="text-small font-medium">{say("planEditor.products", "Products")}</legend>
          <OptionCardGroup value={form.productScope} onValueChange={(value) => set("productScope", value as Form["productScope"])}>
            <OptionCard value="all" title={say("planEditor.allProducts", "All installment-eligible products")} />
            <OptionCard value="categories" title={say("planEditor.someCategories", "Only these categories")} description={say("planEditor.categoriesHelp", "Pick the categories on the product form; this plan applies to those.")} />
          </OptionCardGroup>
        </fieldset>
      </div>
    ),
    payments: (
      <div className="max-w-[760px] space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          {field(say("planEditor.downPercent", "Down payment (percent)"), "pl-down", <Input id="pl-down" type="number" min={0} max={99} step="0.5" value={form.downPercent} onChange={(event) => set("downPercent", Number(event.target.value))} />)}
          {field(say("planEditor.downMin", "At least"), "pl-downmin", <CurrencyNumberInput id="pl-downmin" currencySymbol={currency.symbol} value={form.downMinimum} min={0} onValueChange={(v) => set("downMinimum", v ?? 0)} />)}
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1.5"><Label>{say("reschedule.payments", "Payments")}</Label><QuantityStepper value={form.paymentCount} onChange={(v) => set("paymentCount", v)} min={1} max={36} label={say("reschedule.payments", "Payments")} /></div>
          {field(say("reschedule.frequency", "Frequency"), "pl-freq", (
            <NativeSelect id="pl-freq" value={form.frequency} onChange={(event) => set("frequency", event.target.value as Frequency)}>
              <option value="daily">{say("freq.daily", "daily")}</option><option value="weekly">{say("freq.weekly", "weekly")}</option><option value="monthly">{say("freq.monthly", "monthly")}</option>
            </NativeSelect>
          ))}
          {field(say("planEditor.grace", "Grace days (0–30)"), "pl-grace", <Input id="pl-grace" type="number" min={0} max={30} value={form.graceDays} onChange={(event) => set("graceDays", Number(event.target.value))} />)}
        </div>
        {field(say("planEditor.lastPayment", "Last payment"), "pl-last", (
          <NativeSelect id="pl-last" value={form.lastPayment} onChange={(event) => set("lastPayment", event.target.value as Form["lastPayment"])}>
            <option value="same">{say("planEditor.same", "Same as the others")}</option><option value="balloon">{say("planEditor.balloon", "Larger last payment")}</option>
          </NativeSelect>
        ))}
        {form.lastPayment === "balloon" ? field(say("planEditor.balloonPercent", "Last payment (percent of the financed amount)"), "pl-balloon", <Input id="pl-balloon" type="number" min={1} max={99} value={form.balloonPercent} onChange={(event) => set("balloonPercent", Number(event.target.value))} />) : null}
        <p className="text-caption text-ink-3">{say("planEditor.rounding", "Each payment is rounded to whole units; the last one takes the rest.")}</p>
      </div>
    ),
    charges: (
      <div className="max-w-[760px] space-y-4">
        {rules && rules.prohibited.length > 0 ? <Banner tone="info"><Info className="me-1.5 inline size-4" aria-hidden />{say("planEditor.prohibited", "Not allowed in {country}: {list}", { country: rules.country ?? "", list: rules.prohibited.join(", ") })}</Banner> : null}
        {field(say("planEditor.fee", "Fee"), "pl-fee", (
          <NativeSelect id="pl-fee" value={form.feeKind} onChange={(event) => set("feeKind", event.target.value as Form["feeKind"])}>
            <option value="none">{say("record.none", "None")}</option><option value="fixed">{say("planEditor.feeFixed", "Fixed amount")}</option><option value="percent">{say("planEditor.feePercent", "Percent of the financed amount")}</option>
          </NativeSelect>
        ), rules?.maxFeePercent ? say("planEditor.feeCap", "At most {n}% in this country", { n: num(rules.maxFeePercent) }) : undefined)}
        {form.feeKind === "fixed" ? field(say("planEditor.feeAmount", "Fee amount"), "pl-feeamt", <CurrencyNumberInput id="pl-feeamt" currencySymbol={currency.symbol} value={form.feeAmount} min={0} onValueChange={(v) => set("feeAmount", v)} />) : null}
        {form.feeKind === "percent" ? field(say("planEditor.feePct", "Fee percent"), "pl-feepct", <Input id="pl-feepct" type="number" min={0} step="0.1" value={form.feePercent} onChange={(event) => set("feePercent", Number(event.target.value))} />) : null}
        {form.feeKind !== "none" ? (
          <fieldset className="space-y-2">
            <legend className="text-small font-medium">{say("planEditor.feeWhen", "When it is paid")}</legend>
            <OptionCardGroup value={form.feeWhen} onValueChange={(value) => set("feeWhen", value as Form["feeWhen"])} className="sm:grid-cols-2">
              <OptionCard value="with_down" title={say("planEditor.withDown", "With the down payment")} />
              <OptionCard value="spread" title={say("planEditor.spread", "Spread over the payments")} />
            </OptionCardGroup>
          </fieldset>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          {field(say("planEditor.lateFee", "Late fee amount"), "pl-late", <CurrencyNumberInput id="pl-late" currencySymbol={currency.symbol} value={form.lateFeeAmount} min={0} onValueChange={(v) => set("lateFeeAmount", v ?? 0)} />)}
          {field(say("planEditor.lateCap", "At most per contract"), "pl-latecap", <CurrencyNumberInput id="pl-latecap" currencySymbol={currency.symbol} value={form.lateFeeCap} min={0} onValueChange={(v) => set("lateFeeCap", v)} />)}
        </div>
        {form.feeKind !== "none" ? <label className="flex items-center gap-2 text-body"><Switch checked={form.refundUnearnedFee} onCheckedChange={(v) => set("refundUnearnedFee", v)} />{say("planEditor.refund", "Refund the fee not yet earned on early payoff")}</label> : null}
        {field(say("planEditor.deposit", "Security deposit (optional, held and returned at payoff)"), "pl-dep", <CurrencyNumberInput id="pl-dep" currencySymbol={currency.symbol} value={form.securityDeposit} min={0} onValueChange={(v) => set("securityDeposit", v ?? 0)} />)}
      </div>
    ),
    rules: (
      <div className="max-w-[760px] space-y-5">
        <section className="space-y-2">
          <h3 className="text-title-3">{say("planEditor.checks", "Checks")}</h3>
          <label className="flex items-center gap-2 text-body"><Switch checked={form.checkCreditLimit} onCheckedChange={(v) => set("checkCreditLimit", v)} />{say("planEditor.checkCredit", "The customer's credit limit covers the amount financed")}</label>
          <div className="grid gap-3 sm:grid-cols-2">
            {field(say("planEditor.maxOpen", "Open contracts at most"), "pl-open", <Input id="pl-open" type="number" min={1} value={form.maxOpenContracts ?? ""} onChange={(event) => set("maxOpenContracts", event.target.value ? Number(event.target.value) : undefined)} />)}
            {field(say("planEditor.maxLate", "No payment more than n days late in 12 months"), "pl-late12", <Input id="pl-late12" type="number" min={0} value={form.maxDaysLate ?? ""} onChange={(event) => set("maxDaysLate", event.target.value ? Number(event.target.value) : undefined)} />)}
          </div>
        </section>
        <section className="space-y-2">
          <h3 className="text-title-3">{say("planEditor.documents", "Documents")}</h3>
          {form.documents.map((slot, position) => (
            <div key={position} className="flex items-center gap-2">
              <Input aria-label={say("planEditor.docLabel", "Document name")} value={slot.label} onChange={(event) => set("documents", form.documents.map((d, i) => (i === position ? { ...d, label: event.target.value, tag: event.target.value.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 39) || `doc_${position + 1}` } : d)))} />
              <label className="flex shrink-0 items-center gap-1.5 text-small"><Switch checked={slot.required} onCheckedChange={(v) => set("documents", form.documents.map((d, i) => (i === position ? { ...d, required: v } : d)))} />{say("planEditor.required", "Required")}</label>
              <Button variant="ghost" size="icon" aria-label={say("planEditor.removeDoc", "Remove")} onClick={() => set("documents", form.documents.filter((_, i) => i !== position))}><X className="size-4" aria-hidden /></Button>
            </div>
          ))}
          <Button variant="outline" size="sm" onClick={() => set("documents", [...form.documents, { tag: `doc_${form.documents.length + 1}`, label: "", required: false }])}><Plus className="me-1.5 size-4" aria-hidden />{say("planEditor.addDoc", "Add document")}</Button>
        </section>
        <section className="space-y-2">
          <h3 className="text-title-3">{say("planEditor.guarantor", "Guarantor")}</h3>
          <NativeSelect value={form.guarantor} onChange={(event) => set("guarantor", event.target.value as Form["guarantor"])} aria-label={say("planEditor.guarantor", "Guarantor")}>
            <option value="not_asked">{say("planEditor.notAsked", "Not asked")}</option><option value="optional">{say("planEditor.optional", "Optional")}</option><option value="required">{say("planEditor.required", "Required")}</option>
          </NativeSelect>
        </section>
        <section className="space-y-2">
          <h3 className="text-title-3">{say("planEditor.approval", "Approval")}</h3>
          <label className="flex items-center gap-2 text-body"><Switch checked={form.autoApprove} onCheckedChange={(v) => set("autoApprove", v)} />{say("planEditor.autoApprove", "Approve by itself when every check passes and the total is under")}</label>
          {form.autoApprove ? <CurrencyNumberInput currencySymbol={currency.symbol} value={form.autoApproveUnder} min={0} onValueChange={(v) => set("autoApproveUnder", v)} aria-label={say("planEditor.autoUnder", "Total under")} /> : null}
        </section>
        <fieldset className="space-y-2">
          <legend className="text-title-3">{say("planEditor.release", "Goods leave the shop")}</legend>
          <OptionCardGroup value={form.release} onValueChange={(value) => set("release", value as Form["release"])} className="sm:grid-cols-2">
            <OptionCard value="on_deposit" title={say("planEditor.onDown", "On the down payment")} />
            <OptionCard value="on_payoff" title={say("planEditor.onPayoff", "When paid off")} />
          </OptionCardGroup>
        </fieldset>
      </div>
    ),
    review: (
      <div className="max-w-[760px] space-y-3">
        {plan ? <Banner tone="info">{say("planEditor.appliesNew", "Changes apply to new contracts. {n} contracts keep the terms they signed.", { n: plan.contracts })}</Banner> : null}
        {([
          ["basics", say("planEditor.basics", "Basics"), `${form.name || "–"}${form.description ? ` · ${form.description}` : ""}`],
          ["payments", say("planEditor.payments", "Payments"), `${frequencyWord(say, form.frequency, form.paymentCount)} · ${say("planEditor.downPercent", "Down payment (percent)")} ${form.downPercent}%`],
          ["charges", say("planEditor.charges", "Charges"), form.feeKind === "none" ? say("record.none", "None") : form.feeKind === "fixed" ? fp(form.feeAmount ?? 0) : `${form.feePercent}%`],
          ["rules", say("planEditor.rules", "Rules"), `${say("planEditor.guarantor", "Guarantor")}: ${form.guarantor} · ${form.documents.length} ${say("planEditor.documents", "Documents").toLowerCase()}`],
        ] as const).map(([target, title, line]) => (
          <div key={target} className="flex items-center justify-between gap-3 rounded-control border border-border px-4 py-3">
            <div className="min-w-0"><p className="text-body font-medium">{title}</p><p className="truncate text-small text-ink-2">{line}</p></div>
            <Button variant="ghost" size="sm" onClick={() => setStep(target)}>{say("edit", "Edit")}</Button>
          </div>
        ))}
        {!licenceOpen ? <Banner tone="danger">{say("planEditor.lapsed", "Your installments licence has lapsed: plans cannot be saved until it is renewed.")}</Banner> : null}
      </div>
    ),
  };

  return (
    <Wizard
      title={plan ? plan.name : say("planEditor.newTitle", "New installment plan")}
      steps={steps}
      current={step}
      onStep={(id) => setStep(id as StepId)}
      summary={summary}
      summaryHeadline={sched ? `${fp(num(sched.firstPayment))} ${frequencyWord(say, form.frequency)}` : undefined}
      primaryLabel={step === "review" ? (plan ? say("planEditor.save", "Save plan") : say("planEditor.create", "Create plan")) : undefined}
      onContinue={onContinue}
      onBack={index > 0 ? () => setStep(STEP_IDS[index - 1] as StepId) : undefined}
      onClose={() => router.push("/installments/plans")}
      dirty={dirty}
      busy={busy || (step === "review" && !licenceOpen)}
      error={error ? <Banner tone="danger">{error}</Banner> : undefined}
    >
      {body[step]}
    </Wizard>
  );
}
