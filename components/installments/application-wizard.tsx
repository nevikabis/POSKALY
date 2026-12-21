"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale } from "next-intl";
import { useSearchParams } from "next/navigation";
import { Printer } from "@/components/icons/i/printer";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { OptionCard, OptionCardGroup } from "@/components/common/option-card";
import { AttachmentStrip, type AttachmentItem } from "@/components/patterns/attachment-strip";
import { QuantityStepper } from "@/components/patterns/quantity-stepper";
import { ScheduleTable } from "@/components/patterns/schedule-table";
import { SignaturePad, type SignatureValue } from "@/components/patterns/signature-pad";
import { Wizard, type WizardStep } from "@/components/patterns/wizard";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { uploadFile } from "@/lib/media-upload/direct-upload";
import { useCurrency, useCurrencyFormatter } from "@/providers/currency-provider";
import { CustomerPicker, ProductPicker, useBranches, type PickedCustomer } from "@/components/jobs/job-pickers";
import { CheckRows } from "./checks";
import { formatDay, frequencyWord, newDay, num, pngFile, useSay } from "./format";
import {
  addApplicationDocument, checkApplication, createApplication, getApplication, getSettings, plansPreview, submitApplication, updateApplication,
  type Application, type ApplicationBody, type Guarantor, type PlanPreview,
} from "./installments-client";
import { LicencePanel, useInstallmentGate } from "./licence-gate";
import { Banner, Card, LoadError, Row } from "./parts";
import { plannedLines } from "./schedule-view";

type StepId = "customer" | "goods" | "checks" | "documents" | "guarantor" | "review";
interface Line { productId: string; name: string; qty: number; serial: string; price: number }
const RELATIONS = ["family", "employer", "friend", "other"] as const;
const money = (value: number | undefined): string | null => (value === undefined ? null : String(Number(value.toFixed(4))));

/**
 * IN9 New application (`/installments/applications/new`, K3 Wizard `app`): customer, goods and plan, checks, documents, guarantor
 * (skipped when the plan does not ask) and Review and sign. Each Continue saves the draft (the server prices the goods, runs the
 * checks and builds the schedule: the page adds no money). A failed check is a warning, never a stop. Needs `installments.sell`; IN15
 * replaces the wizard when no licence is recorded or it lapsed. `?id=` reopens a draft at its saved step.
 */
export function ApplicationWizard({ canApprove }: { canApprove: boolean }) {
  const say = useSay();
  const gate = useInstallmentGate();
  const params = useSearchParams();
  const draftId = params.get("id");
  const [first, setFirst] = useState<{ state: "loading" } | { state: "error"; message: string } | { state: "ready"; app: Application | null }>({ state: "loading" });
  useEffect(() => {
    if (!draftId) return setFirst({ state: "ready", app: null });
    getApplication(draftId)
      .then((app) => setFirst({ state: "ready", app }))
      .catch((error) => setFirst({ state: "error", message: describeApiError(error, "") }));
  }, [draftId]);
  if (gate.blocked || (gate.licence && !gate.licenceOpen)) return <div className="mx-auto max-w-[760px] px-4 py-10"><LicencePanel country={gate.licence?.country ?? null} /></div>;
  if (first.state === "loading") return <div className="mx-auto max-w-[1000px] space-y-4 px-4 py-10" aria-busy="true"><Skeleton className="h-12 w-full" /><Skeleton className="h-64 w-full" /></div>;
  if (first.state === "error") return <div className="mx-auto max-w-[760px] px-4 py-10"><LoadError message={first.message} what={say("app.what", "this application")} /></div>;
  return <WizardBody initial={first.app} canApprove={canApprove} />;
}

function WizardBody({ initial, canApprove }: { initial: Application | null; canApprove: boolean }) {
  const say = useSay();
  const locale = useLocale();
  const router = useRouter();
  const fp = useCurrencyFormatter();
  const { currency } = useCurrency();
  const branches = useBranches();
  const [app, setApp] = useState<Application | null>(initial);
  const [customer, setCustomer] = useState<PickedCustomer | null>(initial?.customer ? { id: initial.customer.id, name: initial.customer.name, phone: initial.customer.phone } : null);
  const [lines, setLines] = useState<Line[]>(initial?.goods.map((good) => ({ productId: good.productId, name: good.name, qty: good.qty, serial: good.serial ?? "", price: num(good.unitPrice) })) ?? []);
  const [locationId, setLocationId] = useState(initial?.locationId ?? "");
  const [planId, setPlanId] = useState(initial?.plan?.id ?? "");
  const [down, setDown] = useState<number | undefined>(initial ? num(initial.downPayment) : undefined);
  const [firstDue, setFirstDue] = useState(initial?.firstDueOn ?? newDay(30));
  const [idNumber, setIdNumber] = useState(initial?.idNumber ?? "");
  const [address, setAddress] = useState(initial?.address ?? "");
  const [guarantor, setGuarantor] = useState<{ fullName: string; phone: string; relation: Guarantor["relation"]; idNumber: string; address: string; idFileId: string | null }>({
    fullName: initial?.guarantor?.fullName ?? "", phone: initial?.guarantor?.phone ?? "", relation: initial?.guarantor?.relation ?? "family", idNumber: initial?.guarantor?.idNumber ?? "", address: initial?.guarantor?.address ?? "", idFileId: initial?.guarantor?.idFileId ?? null,
  });
  const [previews, setPreviews] = useState<PlanPreview[]>([]);
  const [signature, setSignature] = useState<SignatureValue | null>(null);
  const [guarantorSignature, setGuarantorSignature] = useState<SignatureValue | null>(null);
  const [paper, setPaper] = useState(initial?.signedOnPaper ?? false);
  const [terms, setTerms] = useState<string | null>(null);
  const [showTerms, setShowTerms] = useState(false);
  const [step, setStep] = useState<StepId>("customer");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(() => (initial ? Date.now() : null));
  const [dirty, setDirty] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const opened = useRef(false);

  useEffect(() => {
    if (initial && !opened.current) {
      opened.current = true;
      const order: StepId[] = ["customer", "goods", "checks", "documents", "guarantor", "review"];
      setStep(order[Math.max(0, Math.min(5, initial.step - 1))] ?? "customer");
    }
  }, [initial]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!locationId && branches[0]) setLocationId(branches[0].id);
  }, [branches, locationId]);
  useEffect(() => {
    getSettings().then((answer) => setTerms(answer.settings.contractTerms)).catch(() => setTerms(null));
  }, []);

  const needsGuarantor = (app?.plan?.guarantor ?? "not_asked") !== "not_asked";
  const stepIds: StepId[] = useMemo(() => (needsGuarantor ? ["customer", "goods", "checks", "documents", "guarantor", "review"] : ["customer", "goods", "checks", "documents", "review"]), [needsGuarantor]);
  const index = Math.max(0, stepIds.indexOf(step));
  const stepNo = (id: StepId) => ["customer", "goods", "checks", "documents", "guarantor", "review"].indexOf(id) + 1;

  /** Save what the step holds; the server answers with the priced, checked application. */
  const save = useCallback(
    async (patch: ApplicationBody): Promise<Application | null> => {
      try {
        const next = app ? await updateApplication(app.id, { ...patch, version: app.version }) : await createApplication({ ...patch, locationId: locationId || null });
        setApp(next);
        setSavedAt(Date.now());
        setDirty(false);
        return next;
      } catch (cause) {
        setError(describeApiError(cause, say("wizard.saveFailed", "Could not save this step")));
        return null;
      }
    },
    [app, locationId, say],
  );

  // Plans that fit, from the server, whenever the goods or the down payment change.
  const goodsTotal = app?.goodsTotal ?? "0";
  useEffect(() => {
    if (!app || num(goodsTotal) <= 0) return setPreviews([]);
    let live = true;
    const timer = setTimeout(() => {
      plansPreview({ goodsTotal, ...(down !== undefined ? { downPayment: money(down) } : {}), firstDueOn: firstDue })
        .then((answer) => live && setPreviews(answer.previews))
        .catch(() => live && setPreviews([]));
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goodsTotal, down, firstDue, app?.id]);

  const go = async (target: StepId) => {
    setStep(target);
    if (target === "checks" && app) {
      try {
        setApp(await checkApplication(app.id));
      } catch (cause) {
        setError(describeApiError(cause, say("wizard.checkFailed", "Could not run the checks")));
      }
    }
  };

  const onContinue = async () => {
    setError(null);
    setBusy(true);
    try {
      if (step === "customer") {
        if (!customer) return setError(say("wizard.pickCustomer", "Choose the customer first"));
        const next = await save({ customerId: customer.id, step: 2, idNumber: idNumber.trim() || null, address: address.trim() || null });
        if (next) await go("goods");
      } else if (step === "goods") {
        if (!app || lines.length === 0) return setError(say("wizard.addGoods", "Add the goods first"));
        if (!planId) return setError(say("wizard.pickPlan", "Choose a plan"));
        const next = await save({ planId, downPayment: money(down), firstDueOn: firstDue, locationId: locationId || null, step: 3 });
        if (next) await go("checks");
      } else if (step === "checks") {
        if (app) await save({ step: 4 });
        await go("documents");
      } else if (step === "documents") {
        if (app) await save({ step: needsGuarantor ? 5 : 6 });
        await go(needsGuarantor ? "guarantor" : "review");
      } else if (step === "guarantor") {
        if (!guarantor.fullName.trim()) return setError(say("wizard.guarantorName", "Give the guarantor's name"));
        const next = await save({ guarantor: { fullName: guarantor.fullName.trim(), phone: guarantor.phone.trim() || null, relation: guarantor.relation, idNumber: guarantor.idNumber.trim() || null, address: guarantor.address.trim() || null, idFileId: guarantor.idFileId }, step: 6 });
        if (next) await go("review");
      } else {
        await submit(false);
      }
    } finally {
      setBusy(false);
    }
  };

  const canApproveNow = canApprove && Boolean(app?.checksPassed);
  const submit = async (approveNow: boolean) => {
    if (!app) return;
    if (!signature && !paper) return setError(say("wizard.signNeeded", "Ask the customer to sign, or tick Signed on paper"));
    if (needsGuarantor && app.plan?.guarantor === "required" && !guarantorSignature && !paper) return setError(say("wizard.guarantorSignNeeded", "Ask the guarantor to sign"));
    try {
      let signatureFileId: string | null = app.signatureFileId;
      if (signature) signatureFileId = (await uploadFile(await pngFile(signature.png, "customer-signature.png")))._id;
      const guarantorBody = app.guarantor && guarantorSignature ? { fullName: app.guarantor.fullName, signatureFileId: (await uploadFile(await pngFile(guarantorSignature.png, "guarantor-signature.png")))._id } : undefined;
      const saved = await save({ signatureFileId, signedOnPaper: paper && !signature, step: 6, ...(guarantorBody ? { guarantor: guarantorBody } : {}) });
      if (!saved) return;
      const done = await submitApplication(saved.id, { approveNow, version: saved.version });
      if (done.contractId) {
        toast.success(say("wizard.contractMade", "Contract {ref} created", { ref: done.number }));
        router.push(`/installments/${done.contractId}`);
      } else {
        toast.success(say("wizard.sent", "Application {ref} sent for approval", { ref: done.number }));
        router.push(`/installments/applications/${done.id}`);
      }
    } catch (cause) {
      setError(describeApiError(cause, say("wizard.submitFailed", "Could not submit this application")));
    }
  };

  const steps: WizardStep[] = stepIds.map((id) => ({
    id,
    title: say(`wizard.step.${id}`, { customer: "Customer", goods: "Goods and plan", checks: "Checks", documents: "Documents", guarantor: "Guarantor", review: "Review and sign" }[id]),
    ...(id === "documents" && app ? { description: say("wizard.docsGiven", "{n} of {total}", { n: app.documentSlots.filter((slot) => slot.given).length, total: app.documentSlots.length }) } : {}),
  }));
  const given = app ? app.documentSlots.filter((slot) => slot.given).length : 0;
  const savedText = savedAt ? say("wizard.seconds", "{n} seconds ago", { n: Math.max(1, Math.round((now - savedAt) / 1000)) }) : undefined;

  const summary = (
    <div className="space-y-3">
      <h3 className="text-title-3">{customer?.name ?? say("wizard.noCustomer", "No customer yet")}</h3>
      {app ? (
        <dl className="divide-y divide-border">
          <Row label={say("app.goodsTotal", "Goods total")} value={fp(num(app.goodsTotal))} />
          <Row label={say("app.down", "Down payment")} value={fp(num(app.downPayment))} />
          <Row label={say("app.financed", "Financed")} value={fp(num(app.financed))} />
        </dl>
      ) : null}
      {app?.schedule ? (
        <>
          <p className="text-figure-m font-semibold tabular-nums">{fp(num(app.schedule.firstPayment))} <span className="text-body font-normal text-ink-2">{say("wizard.aMonth", "a payment")}</span></p>
          <p className="text-small text-ink-2">{say("wizard.paymentsFirst", "{n} payments · first on {date}", { n: app.schedule.lines.length, date: formatDay(app.schedule.lines[0]?.dueOn, locale) })}</p>
        </>
      ) : null}
      {app && app.checks.length > 0 ? <p className="text-small"><span aria-hidden className={`me-1.5 inline-block size-2 rounded-full ${app.checksPassed ? "bg-status-success" : "bg-status-warning"}`} />{app.checksPassed ? say("apps.checksPassed", "All checks passed") : say("apps.checksFlagged", "{n} check flagged", { n: app.checks.filter((check) => !check.passed).length })}</p> : null}
      {app && app.documentSlots.length > 0 ? <p className="text-small text-ink-2">{say("wizard.documentsLine", "Documents {n} of {total}", { n: given, total: app.documentSlots.length })}</p> : null}
    </div>
  );

  const body: Record<StepId, React.ReactNode> = {
    customer: (
      <div className="max-w-[760px] space-y-4">
        <div className="space-y-1.5"><Label required>{say("wizard.customer", "Customer")}</Label><CustomerPicker value={customer} onChange={(value) => { setCustomer(value); setDirty(true); }} disabled={Boolean(app)} /></div>
        {customer ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="wz-id">{say("wizard.idNumber", "ID number")}</Label><Input id="wz-id" value={idNumber} onChange={(event) => { setIdNumber(event.target.value); setDirty(true); }} /></div>
            <div className="space-y-1.5"><Label htmlFor="wz-addr">{say("wizard.address", "Address")}</Label><Input id="wz-addr" value={address} onChange={(event) => { setAddress(event.target.value); setDirty(true); }} /></div>
          </div>
        ) : null}
        {app?.customer ? <p className="text-small text-ink-2">{say("app.customerSince", "Customer since {year}", { year: new Date(app.customer.since).getFullYear() })} · {say("app.creditUsed", "Credit used {owed} of {limit}", { owed: fp(num(app.customer.owedOnAccount)), limit: fp(num(app.customer.creditLimit)) })}</p> : null}
      </div>
    ),
    goods: (
      <div className="max-w-[760px] space-y-5">
        {branches.length > 1 ? (
          <div className="space-y-1.5"><Label htmlFor="wz-branch">{say("contracts.branch", "Branch")}</Label>
            <NativeSelect id="wz-branch" value={locationId} onChange={(event) => setLocationId(event.target.value)}>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</NativeSelect></div>
        ) : null}
        <div className="space-y-2">
          <Label required>{say("wizard.addProduct", "Add goods")}</Label>
          <ProductPicker placeholder={say("wizard.productSearch", "Search products sold on installments")} onPick={(product) => { setLines((current) => [...current, { productId: product.id, name: product.name, qty: 1, serial: "", price: product.price }]); setDirty(true); }} />
          <ul className="divide-y divide-border">
            {lines.map((line, position) => (
              <li key={`${line.productId}-${position}`} className="flex flex-wrap items-center gap-3 py-2">
                <span className="min-w-0 flex-1 truncate text-body">{line.name}</span>
                <Input className="w-40" aria-label={say("wizard.serial", "Serial or IMEI")} placeholder={say("wizard.serial", "Serial or IMEI")} value={line.serial} onChange={(event) => { setLines((current) => current.map((entry, i) => (i === position ? { ...entry, serial: event.target.value } : entry))); setDirty(true); }} />
                <QuantityStepper value={line.qty} min={1} removable onRemove={() => { setLines((current) => current.filter((_, i) => i !== position)); setDirty(true); }} onChange={(value) => { setLines((current) => current.map((entry, i) => (i === position ? { ...entry, qty: value } : entry))); setDirty(true); }} label={line.name} />
              </li>
            ))}
          </ul>
          <Button variant="outline" size="sm" disabled={lines.length === 0 || busy} onClick={() => void (async () => {
            setBusy(true);
            setError(null);
            await save({ lines: lines.map((line) => ({ productId: line.productId, qty: line.qty, serial: line.serial.trim() || null })), locationId: locationId || null });
            setBusy(false);
          })()}>{say("wizard.priceGoods", "Price the goods")}</Button>
          {app && num(app.goodsTotal) > 0 ? <p className="text-body font-semibold tabular-nums">{say("app.goodsTotal", "Goods total")} {fp(num(app.goodsTotal))}</p> : null}
        </div>
        {app && num(app.goodsTotal) > 0 ? (
          <>
            <fieldset className="space-y-2">
              <legend className="text-small font-medium">{say("wizard.plan", "Plan")}</legend>
              <OptionCardGroup value={planId} onValueChange={(value) => { setPlanId(value); const p = previews.find((preview) => preview.planId === value); if (p) setDown(num(p.downPayment)); setDirty(true); }} className="lg:grid-cols-2">
                {previews.filter((preview) => preview.planId).map((preview) => (
                  <OptionCard
                    key={preview.planId}
                    value={preview.planId!}
                    disabled={!preview.fit.fits}
                    title={preview.name}
                    description={preview.fit.fits && preview.schedule ? `${preview.schedule.lines.length} × ${fp(num(preview.schedule.firstPayment))} · ${say("wizard.downShort", "Down {amount}", { amount: fp(num(preview.downPayment)) })}` : (preview.fit.reason ?? say("wizard.noFit", "Does not fit these goods"))}
                  />
                ))}
              </OptionCardGroup>
            </fieldset>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="wz-down">{say("app.down", "Down payment")}</Label><CurrencyNumberInput id="wz-down" currencySymbol={currency.symbol} value={down} min={0} onValueChange={(value) => { setDown(value); setDirty(true); }} /></div>
              <div className="space-y-1.5"><Label htmlFor="wz-first">{say("reschedule.firstDue", "First due")}</Label><DateField id="wz-first" value={firstDue} onChange={(value) => { setFirstDue(value); setDirty(true); }} disableBefore={new Date()} /></div>
            </div>
          </>
        ) : null}
      </div>
    ),
    checks: (
      <div className="max-w-[760px] space-y-4">
        {app && app.checks.length > 0 ? <CheckRows checks={app.checks} /> : <p className="text-body text-ink-2">{say("wizard.noChecks", "No checks apply to this plan.")}</p>}
        {app && !app.checksPassed && app.checks.length > 0 ? <Banner tone="warning">{say("wizard.flagNote", "An approver will see this.")}</Banner> : null}
        <Button variant="ghost" size="sm" disabled={!app} onClick={() => void go("checks")}><RefreshCw className="me-1.5 size-4" aria-hidden />{say("wizard.checkAgain", "Check again")}</Button>
      </div>
    ),
    documents: <DocumentsStep app={app} onChange={setApp} />,
    guarantor: (
      <div className="max-w-[760px] space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5"><Label htmlFor="wz-gn" required>{say("wizard.guarantorFull", "Full name")}</Label><Input id="wz-gn" value={guarantor.fullName} onChange={(event) => setGuarantor({ ...guarantor, fullName: event.target.value })} /></div>
          <div className="space-y-1.5"><Label htmlFor="wz-gp">{say("wizard.guarantorPhone", "Phone")}</Label><Input id="wz-gp" value={guarantor.phone} onChange={(event) => setGuarantor({ ...guarantor, phone: event.target.value })} /></div>
          <div className="space-y-1.5"><Label htmlFor="wz-gr">{say("wizard.relation", "Relation")}</Label>
            <NativeSelect id="wz-gr" value={guarantor.relation} onChange={(event) => setGuarantor({ ...guarantor, relation: event.target.value as Guarantor["relation"] })}>{RELATIONS.map((relation) => <option key={relation} value={relation}>{say(`relation.${relation}`, relation[0]!.toUpperCase() + relation.slice(1))}</option>)}</NativeSelect></div>
          <div className="space-y-1.5"><Label htmlFor="wz-gi">{say("wizard.idNumber", "ID number")}</Label><Input id="wz-gi" value={guarantor.idNumber} onChange={(event) => setGuarantor({ ...guarantor, idNumber: event.target.value })} /></div>
        </div>
        <div className="space-y-1.5"><Label htmlFor="wz-ga">{say("wizard.address", "Address")}</Label><Input id="wz-ga" value={guarantor.address} onChange={(event) => setGuarantor({ ...guarantor, address: event.target.value })} /></div>
        <AttachmentStrip
          label={say("wizard.guarantorId", "Guarantor ID")}
          items={guarantor.idFileId ? [{ id: guarantor.idFileId, kind: "file", url: "", name: say("wizard.guarantorId", "Guarantor ID"), size: 0, tag: "guarantor_id" }] : []}
          slots={[{ tag: "guarantor_id", label: say("wizard.guarantorId", "Guarantor ID"), required: false }]}
          camera
          maxFiles={1}
          onAdd={async (files) => {
            try {
              const stored = await uploadFile(files[0]!);
              setGuarantor((current) => ({ ...current, idFileId: stored._id }));
            } catch (cause) {
              toast.error(describeApiError(cause, say("record.uploadFailed", "Could not upload this file")));
            }
          }}
          onRemove={() => setGuarantor((current) => ({ ...current, idFileId: null }))}
        />
      </div>
    ),
    review: (
      <div className="max-w-[760px] space-y-5">
        <div className="divide-y divide-border rounded-control border border-border">
          {([
            ["customer", say("wizard.step.customer", "Customer"), customer?.name ?? "–"],
            ["goods", say("wizard.step.goods", "Goods and plan"), `${lines.map((line) => line.name).join(", ") || "–"}${app?.plan ? ` · ${app.plan.name}` : ""}`],
            ["checks", say("wizard.step.checks", "Checks"), app?.checksPassed ? say("apps.checksPassed", "All checks passed") : say("apps.checksFlagged", "{n} check flagged", { n: app?.checks.filter((check) => !check.passed).length ?? 0 })],
            ["documents", say("wizard.step.documents", "Documents"), `${given} / ${app?.documentSlots.length ?? 0}`],
            ...(needsGuarantor ? ([["guarantor", say("wizard.step.guarantor", "Guarantor"), guarantor.fullName || "–"]] as const) : []),
          ] as ReadonlyArray<readonly [StepId, string, string]>).map(([target, title, line]) => (
            <div key={target} className="flex items-center justify-between gap-3 px-4 py-3">
              <div className="min-w-0"><p className="text-small text-ink-2">{title}</p><p className="truncate text-body">{line}</p></div>
              <Button variant="ghost" size="sm" onClick={() => void go(target)}>{say("edit", "Edit")}</Button>
            </div>
          ))}
        </div>
        {app?.schedule ? (
          <Card title={say("app.terms", "Terms")}>
            <ScheduleTable kind="installment" lines={plannedLines(app.schedule.lines, fp, locale, say)} />
            <dl className="divide-y divide-border">
              <Row label={say("wizard.goods", "Goods")} value={fp(num(app.schedule.goodsTotal))} />
              <Row label={say("app.down", "Down payment")} value={fp(num(app.schedule.downPayment))} />
              <Row label={say("record.fee", "Fee")} value={fp(num(app.schedule.feeTotal))} />
              <Row label={<strong>{say("app.totalPay", "Total you pay")}</strong>} value={<strong>{fp(num(app.schedule.totalToPay))}</strong>} />
            </dl>
            {num(app.schedule.feeTotal) === 0 ? <p className="text-small text-ink-2">{say("wizard.noInterest", "No interest is charged.")}</p> : null}
            {app.plan && num(app.plan.lateFeeAmount) > 0 ? <p className="text-small text-ink-2">{say("wizard.lateRule", "A late payment adds {fee}, at most {cap} in all.", { fee: fp(num(app.plan.lateFeeAmount)), cap: app.plan.lateFeeCap ? fp(num(app.plan.lateFeeCap)) : "–" })}</p> : null}
            {terms ? <><Button variant="link" size="sm" className="px-0" onClick={() => setShowTerms((value) => !value)}>{say("wizard.readTerms", "Read the full terms")}</Button>{showTerms ? <p className="whitespace-pre-wrap text-small text-ink-2">{terms}</p> : null}</> : null}
            <Button variant="outline" size="sm" onClick={() => window.print()}><Printer className="me-1.5 size-4" aria-hidden />{say("wizard.printTerms", "Print terms")}</Button>
          </Card>
        ) : null}
        <SignaturePad label={say("wizard.customerSignature", "Customer signature")} consent={say("wizard.consent", "By signing I agree to the payment plan above, subject to approval.")} value={signature} onChange={setSignature} />
        {needsGuarantor ? <SignaturePad label={say("wizard.guarantorSignature", "Guarantor signature")} value={guarantorSignature} onChange={setGuarantorSignature} /> : null}
        <label className="flex items-center gap-2 text-body"><Checkbox checked={paper} onCheckedChange={(checked) => setPaper(checked === true)} />{say("wizard.paper", "Signed on paper")}</label>
        {canApproveNow ? <Button variant="outline" disabled={busy} onClick={() => void (async () => { setBusy(true); setError(null); await submit(true); setBusy(false); })()}>{say("wizard.approveCreate", "Approve and create contract")}</Button> : null}
      </div>
    ),
  };

  return (
    <Wizard
      title={say("wizard.title", "New installment application")}
      steps={steps}
      current={step}
      canReach={(id) => (id === "customer" ? true : Boolean(app) && stepNo(id as StepId) <= (app?.step ?? 1) + 1)}
      onStep={(id) => void go(id as StepId)}
      summary={summary}
      summaryHeadline={app?.schedule ? `${fp(num(app.schedule.firstPayment))} ${frequencyWord(say, app.plan?.frequency ?? "monthly")}` : undefined}
      primaryLabel={step === "review" ? say("wizard.submit", "Submit for approval") : undefined}
      onContinue={() => void onContinue()}
      onBack={index > 0 ? () => void go(stepIds[index - 1] as StepId) : undefined}
      draftSavedAt={savedText}
      onClose={() => router.push("/installments/applications")}
      dirty={dirty}
      busy={busy}
      error={error ? <Banner tone="danger">{error}</Banner> : undefined}
    >
      {body[step]}
    </Wizard>
  );
}

function DocumentsStep({ app, onChange }: { app: Application | null; onChange: (app: Application) => void }) {
  const say = useSay();
  const [urls, setUrls] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState<AttachmentItem[]>([]);
  useEffect(() => {
    let live = true;
    for (const doc of app?.documents ?? []) {
      if (urls[doc.fileId]) continue;
      native(api.GET("/api/v1/files/{id}", { params: { path: { id: doc.fileId } } }))
        .then((file) => live && setUrls((current) => ({ ...current, [doc.fileId]: (file.publicUrl ?? file.url) as string })))
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [app?.documents]);
  if (!app) return <p className="text-body text-ink-2">{say("wizard.docsFirst", "Save the earlier steps first.")}</p>;
  const labelOf = (tag: string) => app.documentSlots.find((slot) => slot.tag === tag)?.label ?? tag;
  const items: AttachmentItem[] = [...app.documents.map((doc) => ({ id: doc.id, kind: "image" as const, url: urls[doc.fileId] ?? "", ...(urls[doc.fileId] ? { thumbUrl: urls[doc.fileId] } : {}), name: doc.label, size: 0, tag: doc.slot })), ...uploading];
  return (
    <div className="max-w-[760px]">
      <AttachmentStrip
        label={say("wizard.step.documents", "Documents")}
        help={say("wizard.docs.help", "Documents are private: only staff with Installments access see them.")}
        items={items}
        slots={app.documentSlots.map((slot) => ({ tag: slot.tag, label: slot.label, required: slot.required }))}
        camera
        onAdd={async (files, tag) => {
          for (const file of files) {
            const temp = `up-${Date.now()}-${file.name}`;
            setUploading((current) => [...current, { id: temp, kind: file.type.startsWith("image/") ? "image" : "file", url: "", name: file.name, size: file.size, ...(tag ? { tag } : {}), state: "uploading", progress: 0 }]);
            try {
              const stored = await uploadFile(file);
              onChange(await addApplicationDocument(app.id, { slot: tag ?? "other", label: labelOf(tag ?? "other"), fileId: stored._id }));
            } catch (cause) {
              toast.error(describeApiError(cause, say("record.uploadFailed", "Could not upload this file")));
            } finally {
              setUploading((current) => current.filter((item) => item.id !== temp));
            }
          }
        }}
        onRemove={() => undefined}
      />
    </div>
  );
}
