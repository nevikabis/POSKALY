"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FilterField, FiltersBar } from "@/components/common/filters-bar";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { PagePrimary } from "@/components/common/section-page";
import { RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, RECORD_ROW, type RecordColumn } from "@/components/common/record-list";
import { DialogFoot, DialogProblem } from "@/components/gym/gym-ui";
import { Car } from "@/components/icons/i/car";
import { Package } from "@/components/icons/i/package";
import { Undo2 } from "@/components/icons/i/undo-2";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { apGet, apPost, num, RETURN_REASONS, type VehicleModel } from "@/lib/auto-parts/auto-parts-api";
import { useAutoPartsRead } from "@/lib/auto-parts/use-auto-parts-read";
import { addDays } from "@/lib/dates/business-time";
import { dayToLocalDate } from "@/lib/dates/date-filter";
import { useMoney } from "@/lib/format/use-money";
import { useShopToday } from "@/lib/format/use-shop-today";
import type { AutoPartsCan } from "./auto-parts-page";

/**
 * BT P Auto Parts (D-777): the wrong-fit demand. Record a return's reason and the vehicle (by the return's number: a wrong
 * fit needs the model, which defaults to the one the line was sold for); the report groups the wrong-fit returns of a
 * period by make, model and year, with the parts that came back most: the parts the shop should stock for them.
 * POS-107 3D: the report first; recording a reason is one dialog. The last day is the day shown: the server's end is the day after.
 */

interface FoundReturn {
  id: string;
  number: string;
  saleNumber: string;
  lines: Array<{ id: string; name: string; qty: string; amount: string; soldForModelId: string | null; reason: string | null }>;
}

interface Row {
  make: string;
  model: string;
  year: string;
  vehicleModelId: string;
  returns: number;
  qty: string;
  amount: string;
  products: Array<{ productId: string | null; name: string; qty: string }>;
}

const LAST_DAYS = 30;

export function WrongFitSection({ can }: { can: AutoPartsCan }) {
  const t = useTranslations("autoParts.wrongFit");
  const money = useMoney();
  const today = useShopToday();
  const [fromDay, setFromDay] = useState(addDays(today, -LAST_DAYS));
  const [untilDay, setUntilDay] = useState(today);
  const [recording, setRecording] = useState(false);
  const { data, failure, reload } = useAutoPartsRead<{ rows: Row[] }>("/reports/wrong-fit", { fromDay, toDay: addDays(untilDay, 1) });
  const rows = data?.rows ?? null;
  const filtered = fromDay !== addDays(today, -LAST_DAYS) || untilDay !== today;
  const reset = () => { setFromDay(addDays(today, -LAST_DAYS)); setUntilDay(today); };

  const columns: RecordColumn[] = [
    { key: "vehicle", head: t("vehicle"), icon: Car, width: "minmax(0,1fr)" },
    { key: "returns", head: t("returns"), width: "5.5rem", end: true },
    { key: "qty", head: t("qty"), width: "5.5rem", end: true },
    { key: "amount", head: t("amount"), width: "8rem", end: true },
    { key: "parts", head: t("parts"), icon: Package, width: "minmax(0,1.2fr)" },
  ];

  return (
    <section className="space-y-4" data-testid="auto-parts-wrong-fit">
      <PagePrimary>{can.settleCores ? <Button variant="secondary" onClick={() => setRecording(true)}>{t("recordButton")}</Button> : null}</PagePrimary>
      <FiltersBar onClear={filtered ? reset : undefined}>
        <FilterField id="auto-parts-from-day" label={t("from")}><DateField id="auto-parts-from-day" value={fromDay} disableAfter={dayToLocalDate(untilDay)} onChange={(value) => value && setFromDay(value)} /></FilterField>
        <FilterField id="auto-parts-until-day" label={t("until")}><DateField id="auto-parts-until-day" value={untilDay} disableBefore={dayToLocalDate(fromDay)} onChange={(value) => value && setUntilDay(value)} /></FilterField>
      </FiltersBar>
      {failure ? (
        <EmptyState kind="error" title={t("loadFailed")} failure={failure} onRetry={() => void reload()} retryLabel={t("retry")} />
      ) : rows && rows.length === 0 ? (
        filtered ? (
          <EmptyState kind="filtered" title={t("emptyTitle")} description={t("empty")} primary={<Button variant="secondary" onClick={reset}>{t("lastDays", { count: LAST_DAYS })}</Button>} />
        ) : (
          <EmptyState kind="empty" icon={<Undo2 />} title={t("emptyTitle")} description={t("emptyText")} />
        )
      ) : (
        <RecordList columns={columns} aria-busy={!rows}>
          {rows ? (
            <RecordRows>
              {rows.map((row) => {
                const parts = row.products.map((product) => `${product.name} × ${num(product.qty)}`).join(", ");
                return (
                  <li key={`${row.vehicleModelId}-${row.year}`} className={RECORD_ROW} data-testid="auto-parts-wrong-fit-row">
                    <RecordLead>
                      <span className="block truncate text-body font-semibold text-ink">{row.make} {row.model}</span>
                      <span className="block truncate text-caption font-normal text-ink-3">{row.year}</span>
                      <RecordFold className="truncate text-caption">{t("foldLine", { returns: row.returns, amount: money(row.amount) })}</RecordFold>
                    </RecordLead>
                    <RecordCell end className="text-body text-ink">{row.returns}</RecordCell>
                    <RecordCell end className="text-body text-ink">{num(row.qty)}</RecordCell>
                    <RecordCell end className="text-body text-ink">{money(row.amount)}</RecordCell>
                    <RecordCell className="text-body text-ink-2"><span className="truncate" title={parts}>{parts}</span></RecordCell>
                    <RecordEnd className="@3xl/records:hidden"><span className="text-body font-semibold tabular-nums text-ink">{money(row.amount)}</span></RecordEnd>
                  </li>
                );
              })}
            </RecordRows>
          ) : <RecordLoading rows={5} />}
        </RecordList>
      )}
      {recording ? <ReasonDialog onClose={() => setRecording(false)} onSaved={() => { setRecording(false); void reload(); }} /> : null}
    </section>
  );
}

/** A return's reason: find the return by its number, say why it came back and, for a wrong fit, which vehicle it was for. */
function ReasonDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const t = useTranslations("autoParts.wrongFit");
  const money = useMoney();
  const models = useAutoPartsRead<{ models: VehicleModel[] }>("/vehicle-models");
  const [number, setNumber] = useState("");
  const [found, setFound] = useState<FoundReturn | null>(null);
  const [reason, setReason] = useState<string>("wrong_fit");
  const [modelId, setModelId] = useState("");
  const [finding, setFinding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ready = Boolean(found) && (reason !== "wrong_fit" || modelId !== "");

  const find = async () => {
    setFinding(true);
    setProblem(null);
    try {
      const answer = await apGet<FoundReturn>("/returns/find", { number: number.trim() });
      setFound(answer);
      setModelId(answer.lines.find((line) => line.soldForModelId)?.soldForModelId ?? "");
    } catch (error) {
      setFound(null);
      setProblem(describeApiError(error, t("notFound")));
    } finally {
      setFinding(false);
    }
  };

  const save = async () => {
    if (!found || !ready) return;
    setBusy(true);
    setProblem(null);
    try {
      const answer = await apPost<{ linked: number }>(`/returns/${found.id}/vehicle`, { reason, vehicleModelId: modelId || null });
      toast.success(t("recorded", { count: answer.linked }));
      onSaved();
    } catch (error) {
      setProblem(describeApiError(error, t("saveFailed")));
      setBusy(false);
    }
  };

  return (
    <FormDialog size="sm" testId="auto-parts-return-reason" title={t("recordTitle")} description={t("recordText")} onClose={onClose} foot={<DialogFoot formId="auto-parts-reason-form" cancel={t("cancel")} verb={t("record")} onCancel={onClose} busy={busy} disabled={!ready} />}>
      <form id="auto-parts-reason-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <FormSection>
          <FormField id="auto-parts-return-number" label={t("returnNumber")}>
            <div className="flex gap-2">
              <Input id="auto-parts-return-number" autoFocus value={number} onChange={(event) => { setNumber(event.target.value); setFound(null); }} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); if (number.trim()) void find(); } }} />
              <Button type="button" variant="secondary" loading={finding} disabled={!number.trim()} onClick={() => void find()}>{t("find")}</Button>
            </div>
          </FormField>
          {found ? (
            <>
              <div className="space-y-1">
                <p className="text-body font-semibold text-ink">{t("returnOf", { number: found.number, sale: found.saleNumber })}</p>
                <ul className="divide-y divide-border rounded-card border border-border">
                  {found.lines.map((line) => (
                    <li key={line.id} className="flex items-center justify-between gap-3 px-3 py-2">
                      <span className="min-w-0">
                        <span className="block truncate text-body text-ink">{line.name} × {num(line.qty)}</span>
                        {line.reason ? <span className="block text-caption text-ink-3">{t(`reasons.${line.reason}`)}</span> : null}
                      </span>
                      <span className="shrink-0 text-body tabular-nums text-ink-2">{money(line.amount)}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <FormField id="auto-parts-return-reason-select" label={t("reason")}>
                <NativeSelect id="auto-parts-return-reason-select" value={reason} onChange={(event) => setReason(event.target.value)}>
                  {RETURN_REASONS.map((value) => <option key={value} value={value}>{t(`reasons.${value}`)}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="auto-parts-return-model" label={t("model")} help={reason === "wrong_fit" ? t("modelHelp") : undefined}>
                <NativeSelect id="auto-parts-return-model" value={modelId} onChange={(event) => setModelId(event.target.value)}>
                  <option value="">{t("chooseModel")}</option>
                  {(models.data?.models ?? []).map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
                </NativeSelect>
              </FormField>
            </>
          ) : null}
          <DialogProblem>{problem}</DialogProblem>
        </FormSection>
      </form>
    </FormDialog>
  );
}
