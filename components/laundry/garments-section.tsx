"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { FormDialog, FormSection } from "@/components/common/form-dialog";
import { TableFrame } from "@/components/common/table-frame";
import { Tag } from "@/components/icons/i/tag";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { findJobs, lGet, lPost, newKey, num, type Garment, type GarmentHistory, type JobGarments, type JobHit, type Route } from "@/lib/laundry/laundry-api";
import { LAUNDRY_MARK_KINDS, LAUNDRY_STAIN_TYPES } from "@/lib/laundry/laundry-sections";
import { GarmentLabels } from "./garment-labels";
import { GarmentScan } from "./garment-scan";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import type { LaundryCan } from "./laundry-page";
import { MarkPhoto, type MarkPhotoValue } from "./mark-photo";

/**
 * BT L Laundry (D-780): a job's garments. Find the job (its number, the customer); take garments in, each with its kind,
 * colour, brand, fabric, service (its route) and price, and the stains or damage seen at the counter; read the warnings out;
 * hand some garments over now (the ready ones that passed QC) and the rest later; a garment's way through the departments
 * and its quality checks. Or find any garment by its number, kind, colour or owner.
 *
 * BT L2 (D-783): a scan (its printed tag, or its number typed) opens the garment, and at the hand over ticks a ready garment
 * of the job; a garment may be weighed at intake; a stain's or damage's photo is taken or uploaded and pinned; the job's tags
 * print and reprint from here; a mark with a photo can be added to a garment later from its history.
 */

interface Row {
  kind: string;
  colour: string;
  brand: string;
  fabric: string;
  service: string;
  price: string;
  markKind: string;
  stainType: string;
  place: string;
  weight: string;
  photo: MarkPhotoValue | null;
}

const emptyRow = (service: string): Row => ({ kind: "", colour: "", brand: "", fabric: "", service, price: "", markKind: "", stainType: "unknown", place: "", weight: "", photo: null });

/** A mark as the API takes it, with its photo and pin when there is one. */
function markBody(kind: string, stainType: string, place: string, photo: MarkPhotoValue | null, stage?: "intake" | "process" | "handover") {
  return {
    kind,
    ...(kind === "stain" ? { stainType } : {}),
    place: place.trim() || null,
    ...(photo ? { photoKey: photo.photoKey, photoName: photo.photoName, pin: photo.pin } : {}),
    ...(stage ? { stage } : {}),
  };
}

export function statusVariant(garment: Pick<Garment, "status" | "qcState">): "success" | "warning" | "danger" | "neutral" | "info" {
  if (garment.status === "ready") return "success";
  if (garment.status === "lost" || garment.qcState === "failed") return "danger";
  if (garment.status === "delivered") return "neutral";
  if (garment.status === "in_process") return "info";
  return "warning";
}

export function GarmentsSection({ can }: { can: LaundryCan }) {
  const t = useTranslations("laundry.garments");
  const tDept = useTranslations("laundry.departments");
  const formatMoney = useCurrencyFormatter();
  const [term, setTerm] = useState("");
  const [jobs, setJobs] = useState<JobHit[]>([]);
  const [job, setJob] = useState<JobHit | null>(null);
  const [data, setData] = useState<JobGarments | null>(null);
  const [routes, setRoutes] = useState<Route[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [receiver, setReceiver] = useState("");
  const [history, setHistory] = useState<GarmentHistory | null>(null);
  const [found, setFound] = useState<Garment[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [newMark, setNewMark] = useState<{ kind: string; stainType: string; place: string; photo: MarkPhotoValue | null }>({ kind: "stain", stainType: "unknown", place: "", photo: null });

  useEffect(() => {
    lGet<{ routes: Route[] }>("/routes")
      .then((answer) => setRoutes(answer.routes))
      .catch(() => setRoutes([]));
  }, []);

  const load = useCallback(
    async (jobId: string) => {
      try {
        setData(await lGet<JobGarments>(`/jobs/${jobId}/garments`));
        setChosen([]);
      } catch (error) {
        toast.error(describeApiError(error, t("loadFailed")));
      }
    },
    [t],
  );

  const search = async () => {
    try {
      const [hits, garments] = await Promise.all([findJobs(term.trim()), lGet<{ garments: Garment[] }>("/garments", { q: term.trim(), limit: 50 })]);
      setJobs(hits);
      setFound(garments.garments);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  };

  const pick = async (hit: JobHit) => {
    setJob(hit);
    setJobs([]);
    setFound(null);
    setRows([emptyRow(routes[0]?.name ?? "")]);
    await load(hit.id);
  };

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      if (job) await load(job.id);
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const intake = () =>
    run(async () => {
      const garments = rows
        .filter((row) => row.kind.trim())
        .map((row) => ({
          kind: row.kind.trim(),
          colour: row.colour.trim() || null,
          brand: row.brand.trim() || null,
          fabric: row.fabric.trim() || null,
          service: row.service || null,
          price: row.price.trim() ? row.price.trim() : null,
          weightKg: row.weight.trim() ? row.weight.trim() : null,
          marks: row.markKind ? [markBody(row.markKind, row.stainType, row.place, row.photo)] : [],
        }));
      if (garments.length === 0) return;
      await lPost(`/jobs/${job!.id}/garments`, { garments }, newKey());
      setRows([emptyRow(routes[0]?.name ?? "")]);
      toast.success(t("takenIn", { count: garments.length }));
    });

  const deliver = () =>
    run(async () => {
      await lPost(`/jobs/${job!.id}/deliveries`, { garmentIds: chosen, receiverName: receiver.trim() || null }, newKey());
      setReceiver("");
      toast.success(t("handedOver", { count: chosen.length }));
    });

  const openHistory = async (id: string) => {
    try {
      setHistory(await lGet<GarmentHistory>(`/garments/${id}`));
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  };

  const where = (garment: Garment) => (garment.department ? tDept(garment.department) : t(`status.${garment.status}`));

  // A scan: the garment's history; at the hand over a ready garment of the open job is ticked.
  const scanned = (garment: Garment) => {
    if (data && garment.jobId === data.jobId && garment.status === "ready" && can.handOver) {
      setChosen((current) => (current.includes(garment.id) ? current : [...current, garment.id]));
      toast.success(t("scanChosen", { number: garment.number }));
    }
    void openHistory(garment.id);
  };

  const addMark = (garmentId: string) =>
    run(async () => {
      await lPost(`/garments/${garmentId}/marks`, markBody(newMark.kind, newMark.stainType, newMark.place, newMark.photo, "process"));
      setNewMark({ kind: "stain", stainType: "unknown", place: "", photo: null });
      await openHistory(garmentId);
    });

  return (
    <div className="space-y-6" data-testid="laundry-garments">
      <GarmentScan locationId={job?.locationId ?? null} onGarment={scanned} autoFocus />
      <FiltersBar>
        <SearchField label={t("search")} value={term} onChange={setTerm} onKeyDown={(event) => event.key === "Enter" && void search()} />
        <Button variant="secondary" onClick={() => void search()} disabled={!term.trim()}>{t("find")}</Button>
      </FiltersBar>

      {jobs.length > 0 ? (
        <ul className="divide-y overflow-hidden rounded-card border border-border bg-card shadow-card">
          {jobs.map((hit) => (
            <li key={hit.id} className="flex items-center justify-between gap-2 px-3 py-2">
              <span className="text-small">{hit.number} · {hit.customer.name} · {hit.title}</span>
              <Button size="sm" variant="secondary" onClick={() => void pick(hit)}>{t("open")}</Button>
            </li>
          ))}
        </ul>
      ) : null}

      {found && found.length > 0 ? (
        <ul className="divide-y overflow-hidden rounded-card border border-border bg-card shadow-card" data-testid="laundry-garment-hits">
          {found.map((garment) => (
            <li key={garment.id} className="flex items-center justify-between gap-2 px-3 py-2 text-small">
              <span>
                <strong>{garment.number}</strong> {garment.kind} {garment.colour ?? ""} · {garment.customerName} · {garment.jobNumber}
              </span>
              <span className="flex items-center gap-2">
                <Badge variant={statusVariant(garment)}>{where(garment)}</Badge>
                <Button size="sm" variant="ghost" onClick={() => void openHistory(garment.id)}>{t("history")}</Button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {!job && found === null ? <EmptyState kind="empty" icon={<Tag />} title={t("startTitle")} description={t("startText")} /> : null}
      {!job && found !== null && found.length === 0 && jobs.length === 0 ? <EmptyState kind="filtered" icon={<Tag />} title={t("noMatch")} /> : null}

      {job && data ? (
        <section className="space-y-4">
          <header className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-title font-semibold">{job.number} · {job.customer.name}</h2>
            <span className="text-small text-ink-3">
              {t("counts", { all: data.counts.all, ready: data.counts.ready, delivered: data.counts.delivered })}
            </span>
          </header>
          {data.profile ? (
            <p className="text-small text-ink-3">
              {[data.profile.packageName, data.profile.address, data.profile.preferences?.starch ? t("starch", { level: data.profile.preferences.starch }) : null, data.profile.preferences?.finish ? t(`finish.${data.profile.preferences.finish}`) : null, num(data.profile.minimumTopUp) > 0 ? t("minimumTopUp", { amount: formatMoney(num(data.profile.minimumTopUp)) }) : null]
                .filter(Boolean)
                .join(" · ")}
            </p>
          ) : null}
          <GarmentLabels jobId={job.id} locationId={job.locationId} />
          {data.warnings.length > 0 ? (
            <div className="rounded-control border border-status-warning-line bg-status-warning-soft p-3 text-small" data-testid="laundry-warnings">
              <p className="font-semibold">{t("warnings")}</p>
              <ul className="list-disc ps-5">{data.warnings.map((line) => <li key={line}>{line}</li>)}</ul>
            </div>
          ) : null}

          <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10"><span className="sr-only">{t("choose", { number: "" })}</span></TableHead>
                <TableHead>{t("number")}</TableHead>
                <TableHead>{t("garment")}</TableHead>
                <TableHead>{t("service")}</TableHead>
                <TableHead>{t("where")}</TableHead>
                <TableHead>{t("marks")}</TableHead>
                <TableHead className="w-px" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.garments.map((garment) => (
                <TableRow key={garment.id}>
                  <TableCell>
                    {can.handOver && garment.status === "ready" ? (
                      <Checkbox
                        aria-label={t("choose", { number: garment.number })}
                        checked={chosen.includes(garment.id)}
                        onCheckedChange={(checked) => setChosen(checked ? [...chosen, garment.id] : chosen.filter((id) => id !== garment.id))}
                      />
                    ) : null}
                  </TableCell>
                  <TableCell className="font-semibold">
                    {garment.number}
                    {garment.tagCode && garment.tagCode !== garment.number ? <span className="ms-1 font-normal text-ink-3">{garment.tagCode}</span> : null}
                  </TableCell>
                  <TableCell>{[garment.kind, garment.colour, garment.brand, garment.fabric, garment.weightKg ? t("weightShown", { kg: num(garment.weightKg) }) : null].filter(Boolean).join(" · ")}</TableCell>
                  <TableCell>{garment.service}</TableCell>
                  <TableCell>
                    <Badge variant={statusVariant(garment)} dot>{where(garment)}</Badge>
                    {garment.rewashCount > 0 ? <span className="ms-1 text-ink-3">{t("rewashed", { count: garment.rewashCount })}</span> : null}
                  </TableCell>
                  <TableCell>{garment.marks.filter((mark) => mark.status === "active").map((mark) => mark.label).join("; ")}</TableCell>
                  <TableCell className="text-end">
                    <span className="flex justify-end gap-1">
                      <Button size="sm" variant="ghost" onClick={() => void openHistory(garment.id)}>{t("history")}</Button>
                      {can.update && garment.status === "received" ? (
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void run(() => lPost(`/garments/${garment.id}/void`, { reason: t("voidReason") }))}>{t("void")}</Button>
                      ) : null}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>

          {can.update && data.counts.received > 0 ? (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => void run(() => lPost("/garments/move", { garmentIds: data.garments.filter((garment) => garment.status === "received").map((garment) => garment.id), from: null }))}
            >
              {t("start", { count: data.counts.received })}
            </Button>
          ) : null}

          {can.handOver && chosen.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <Input className="max-w-xs" aria-label={t("receiver")} placeholder={t("receiver")} value={receiver} onChange={(event) => setReceiver(event.target.value)} />
              <Button disabled={busy} onClick={() => void deliver()}>{t("handOver", { count: chosen.length })}</Button>
            </div>
          ) : null}

          {can.update ? (
            <Card data-testid="laundry-intake">
              <CardHeader><CardTitle>{t("intake")}</CardTitle></CardHeader>
              <CardContent className="space-y-3">
              {rows.map((row, index) => {
                const set = (patch: Partial<Row>) => setRows(rows.map((entry, at) => (at === index ? { ...entry, ...patch } : entry)));
                return (
                  <div key={index} className="grid gap-2 sm:grid-cols-4 lg:grid-cols-9">
                    <Input aria-label={t("kind")} placeholder={t("kind")} value={row.kind} onChange={(event) => set({ kind: event.target.value })} />
                    <Input aria-label={t("colour")} placeholder={t("colour")} value={row.colour} onChange={(event) => set({ colour: event.target.value })} />
                    <Input aria-label={t("brand")} placeholder={t("brand")} value={row.brand} onChange={(event) => set({ brand: event.target.value })} />
                    <Input aria-label={t("fabric")} placeholder={t("fabric")} value={row.fabric} onChange={(event) => set({ fabric: event.target.value })} />
                    <NativeSelect aria-label={t("service")} value={row.service} onChange={(event) => set({ service: event.target.value })}>
                      {routes.map((route) => <option key={route.id} value={route.name}>{route.name}</option>)}
                    </NativeSelect>
                    <Input aria-label={t("price")} placeholder={t("price")} inputMode="decimal" value={row.price} onChange={(event) => set({ price: event.target.value })} />
                    <NativeSelect aria-label={t("markKind")} value={row.markKind} onChange={(event) => set({ markKind: event.target.value })}>
                      <option value="">{t("noMark")}</option>
                      {LAUNDRY_MARK_KINDS.map((kind) => <option key={kind} value={kind}>{t(`markKinds.${kind}`)}</option>)}
                    </NativeSelect>
                    {row.markKind === "stain" ? (
                      <NativeSelect aria-label={t("stainType")} value={row.stainType} onChange={(event) => set({ stainType: event.target.value })}>
                        {LAUNDRY_STAIN_TYPES.map((type) => <option key={type} value={type}>{t(`stainTypes.${type}`)}</option>)}
                      </NativeSelect>
                    ) : <span />}
                    <Input aria-label={t("place")} placeholder={t("place")} value={row.place} disabled={!row.markKind} onChange={(event) => set({ place: event.target.value })} />
                    <Input aria-label={t("weight")} placeholder={t("weight")} inputMode="decimal" value={row.weight} onChange={(event) => set({ weight: event.target.value })} />
                    {row.markKind ? <div className="sm:col-span-4 lg:col-span-9"><MarkPhoto value={row.photo} onChange={(photo) => set({ photo })} /></div> : null}
                  </div>
                );
              })}
              <div className="flex gap-2">
                <Button variant="secondary" onClick={() => setRows([...rows, emptyRow(rows[rows.length - 1]?.service ?? routes[0]?.name ?? "")])}>{t("addRow")}</Button>
                <Button disabled={busy || !rows.some((row) => row.kind.trim())} onClick={() => void intake()}>{t("takeIn")}</Button>
              </div>
              </CardContent>
            </Card>
          ) : null}
        </section>
      ) : null}

      {history ? (
        <FormDialog
          size="lg"
          title={`${history.garment.number} · ${history.garment.kind}`}
          onClose={() => setHistory(null)}
          testId="laundry-garment-history"
        >
          <FormSection>
            <ol className="space-y-1 text-small">
              {history.stages.map((stage) => (
                <li key={stage.id}>
                  {tDept(stage.department)}
                  {stage.pass > 0 ? ` (${t("pass", { pass: stage.pass + 1 })})` : ""} · {new Date(stage.inAt).toLocaleString()} → {stage.outAt ? new Date(stage.outAt).toLocaleString() : t("now")}
                  {stage.minutes !== null ? ` · ${t("minutes", { minutes: stage.minutes })}` : ""}
                </li>
              ))}
            </ol>
            {history.garment.marks.some((mark) => mark.photoKey) ? (
              <p className="text-small text-ink-3">{t("photos", { count: history.garment.marks.filter((mark) => mark.photoKey && mark.status === "active").length })}</p>
            ) : null}
          </FormSection>
          {can.update && history.garment.status !== "void" && history.garment.status !== "delivered" ? (
            <FormSection testId="laundry-add-mark">
              <div className="flex flex-wrap gap-2">
                <NativeSelect aria-label={t("markKind")} value={newMark.kind} onChange={(event) => setNewMark({ ...newMark, kind: event.target.value })}>
                  {LAUNDRY_MARK_KINDS.map((kind) => <option key={kind} value={kind}>{t(`markKinds.${kind}`)}</option>)}
                </NativeSelect>
                {newMark.kind === "stain" ? (
                  <NativeSelect aria-label={t("stainType")} value={newMark.stainType} onChange={(event) => setNewMark({ ...newMark, stainType: event.target.value })}>
                    {LAUNDRY_STAIN_TYPES.map((type) => <option key={type} value={type}>{t(`stainTypes.${type}`)}</option>)}
                  </NativeSelect>
                ) : null}
                <Input className="max-w-xs" aria-label={t("place")} placeholder={t("place")} value={newMark.place} onChange={(event) => setNewMark({ ...newMark, place: event.target.value })} />
              </div>
              <MarkPhoto value={newMark.photo} onChange={(photo) => setNewMark({ ...newMark, photo })} />
              <Button disabled={busy} onClick={() => void addMark(history.garment.id)}>{t("addMark")}</Button>
            </FormSection>
          ) : null}
          {history.qc.length > 0 ? (
            <FormSection>
              <ul className="space-y-1 text-small">
                {history.qc.map((check) => (
                  <li key={check.id}>
                    <Badge variant={check.result === "pass" ? "success" : "danger"}>{t(`qc.${check.result}`)}</Badge> {check.inspectorName} · {new Date(check.at).toLocaleString()} {[...check.reasons, check.note].filter(Boolean).join(", ")}
                  </li>
                ))}
              </ul>
            </FormSection>
          ) : null}
        </FormDialog>
      ) : null}
    </div>
  );
}
