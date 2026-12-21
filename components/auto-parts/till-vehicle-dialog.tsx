"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { cascadeStep, partsFitting } from "@/lib/auto-parts/fitment/fitment-rules";
import type { TillExtensionContext } from "@/components/pos/till-extensions";
import { Badge } from "@/components/restaurant/ui/badge";
import { Button, PlainButton } from "@/components/restaurant/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { apGet, apPost, num, type CascadeAnswer, type CustomerVehicle, type Diagram } from "@/lib/auto-parts/auto-parts-api";
import { readSnapshot, setTillVehicleState, useTillVehicleState, writeSnapshot } from "@/lib/auto-parts/till-vehicle-store";
import { PartConditionBadge, PartConditionFilter } from "./part-condition";

/**
 * BT P Auto Parts (D-777): the till's vehicle dialog (a chunk of its own). Two halves:
 *
 * - The customer's vehicles (the sale's customer): pick one for this sale, or add one (registration, the model from the
 *   cascade, the year); the odometer read now is recorded with the sale.
 * - Find a part by vehicle: make → model → year → category → part, verified first, with the branch's stock and bin;
 *   "Add" puts it in the sale as a card tap does. Online the server answers (`/fitments/cascade`); offline the snapshot
 *   kept from the last online visit answers the same steps (fitment-rules.ts), without stock.
 */
export function TillVehicleDialog(context: TillExtensionContext) {
  const t = useTranslations("autoParts.till");
  const diagramsText = useTranslations("autoParts.diagrams");
  const [diagrams, setDiagrams] = useState<Array<{ id: string; title: string }> | null>(null);
  const [drawing, setDrawing] = useState<Diagram | null>(null);
  const [hotspot, setHotspot] = useState<string | null>(null);
  const { vehicle, odometerKm } = useTillVehicleState();
  const [make, setMake] = useState("");
  const [model, setModel] = useState("");
  const [year, setYear] = useState("");
  const [categoryId, setCategoryId] = useState<string | null>(null);
  // BT HP2 (D-750): only the parts of one condition (Genuine, Aftermarket, Used, Reconditioned); online only.
  const [condition, setCondition] = useState("");
  const [answer, setAnswer] = useState<CascadeAnswer | null>(null);
  const [vehicles, setVehicles] = useState<CustomerVehicle[]>([]);
  const [adding, setAdding] = useState(false);
  const [registration, setRegistration] = useState("");
  const [km, setKm] = useState(odometerKm === null ? "" : String(odometerKm));
  const scope = context.branchId;
  const thisYear = new Date().getFullYear();
  const close = () => setTillVehicleState({ dialog: null, odometerKm: /^\d+$/.test(km) ? Number(km) : null });

  // Keep the offline snapshot fresh while online.
  useEffect(() => {
    if (context.isOffline) return;
    const kept = readSnapshot(scope);
    apGet<{ version: string; models: never[]; fitments: Record<string, Array<[string, boolean]>> }>("/fitments/snapshot")
      .then((snapshot) => {
        if (snapshot.version !== kept?.version) writeSnapshot(scope, snapshot);
      })
      .catch(() => undefined);
  }, [context.isOffline, scope]);

  // The customer's vehicles.
  useEffect(() => {
    const customerId = context.customer?._id ?? null;
    if (!customerId || context.isOffline) {
      setVehicles([]);
      return;
    }
    apGet<{ vehicles: CustomerVehicle[] }>("/customer-vehicles", { customerId })
      .then((result) => setVehicles(result.vehicles))
      .catch(() => setVehicles([]));
  }, [context.customer?._id, context.isOffline]);

  // The cascade.
  const snapshot = useMemo(() => (context.isOffline ? readSnapshot(scope) : null), [context.isOffline, scope]);
  useEffect(() => {
    const yearNumber = /^\d{4}$/.test(year) ? Number(year) : undefined;
    if (snapshot) {
      const step = cascadeStep(snapshot, { make: make || null, model: model || null, year: yearNumber ?? null }, thisYear);
      const parts = model ? partsFitting(snapshot, step.vehicleModelIds) : [];
      setAnswer({
        makes: step.makes,
        models: step.models,
        years: step.years,
        categories: [],
        parts: parts
          .map((part) => ({ part, item: context.productById?.(part.productId) }))
          .filter(({ item }) => Boolean(item))
          .map(({ part, item }) => ({ productId: part.productId, name: item!.name, sku: item!.sku ?? null, categoryId: item!.categoryId ?? null, price: String(item!.price ?? 0), verified: part.verified, available: null, bin: null, fits: [], condition: null, spec: "" })),
      });
      return;
    }
    if (context.isOffline) {
      setAnswer({ makes: [], models: [], years: [], categories: [], parts: [] });
      return;
    }
    const timer = setTimeout(() => {
      apGet<CascadeAnswer>("/fitments/cascade", { make, model, year: yearNumber, categoryId: categoryId ?? undefined, locationId: context.branchId, condition: condition || undefined })
        .then(setAnswer)
        .catch((error) => toast.error(describeApiError(error, t("loadFailed"))));
    }, 150);
    return () => clearTimeout(timer);
  }, [make, model, year, categoryId, condition, snapshot, context.isOffline, context.branchId, thisYear, t]);

  // A walk-in's vehicle: the model chosen in the cascade (its id from the snapshot offline, else the master's first match).
  const chooseModel = async () => {
    if (!make || !model) return;
    const title = `${make} ${model}${year ? ` ${year}` : ""}`;
    const yearNumber = /^\d{4}$/.test(year) ? Number(year) : undefined;
    let modelId: string | null = null;
    if (snapshot) modelId = cascadeStep(snapshot, { make, model, year: yearNumber ?? null }, thisYear).vehicleModelIds[0] ?? null;
    else modelId = (await apGet<{ models: Array<{ id: string }> }>("/vehicle-models", { make, model, year: yearNumber }).catch(() => ({ models: [] }))).models[0]?.id ?? null;
    if (!modelId) return;
    setTillVehicleState({ vehicle: { customerVehicleId: null, vehicleModelId: modelId, title, customerId: null } });
  };

  const showDiagrams = async () => {
    setDrawing(null);
    setHotspot(null);
    try {
      const id = vehicle?.vehicleModelId ?? (await apGet<{ models: Array<{ id: string }> }>("/vehicle-models", { make, model, year: year || undefined })).models[0]?.id;
      const result = id ? await apGet<{ diagrams: Array<{ id: string; title: string }> }>("/diagrams", { vehicleModelId: id }) : { diagrams: [] };
      setDiagrams(result.diagrams);
    } catch (error) {
      toast.error(describeApiError(error, diagramsText("loadFailed")));
    }
  };

  const openDiagram = async (id: string) => {
    try {
      setDrawing(await apGet<Diagram>(`/diagrams/${id}`, { locationId: scope }));
      setHotspot(null);
    } catch (error) {
      toast.error(describeApiError(error, diagramsText("loadFailed")));
    }
  };

  const addVehicle = async () => {
    const customerId = context.customer?._id;
    if (!customerId) return;
    try {
      const models = await apGet<{ models: Array<{ id: string }> }>("/vehicle-models", { make, model, year: /^\d{4}$/.test(year) ? Number(year) : undefined });
      const created = await apPost<CustomerVehicle>("/customer-vehicles", {
        customerId,
        registration: registration.trim() || null,
        vehicleModelId: models.models[0]?.id ?? null,
        modelYear: /^\d{4}$/.test(year) ? Number(year) : null,
        label: registration.trim() ? null : `${make} ${model}`.trim() || null,
      });
      setVehicles((list) => [...list, created]);
      setTillVehicleState({ vehicle: { customerVehicleId: created.id, vehicleModelId: created.vehicleModel?.id ?? null, title: created.title, customerId } });
      setAdding(false);
      setRegistration("");
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const add = (productId: string, name: string) => {
    if (context.addProductById?.(productId)) toast.success(t("added", { name }));
    else toast.error(t("notInCatalogue"));
  };

  const pickVehicle = (row: CustomerVehicle) => {
    setDiagrams(null);
    setDrawing(null);
    setTillVehicleState({ vehicle: { customerVehicleId: row.id, vehicleModelId: row.vehicleModel?.id ?? null, title: row.title, customerId: row.customer.id } });
    if (row.vehicleModel) {
      setMake(row.vehicleModel.make);
      setModel(row.vehicleModel.model);
      setYear(row.modelYear ? String(row.modelYear) : "");
      setCategoryId(null);
    }
  };

  const part = drawing?.hotspots.find((entry) => entry.id === hotspot);
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent className="max-w-3xl" data-testid="auto-parts-vehicle-dialog">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
        </DialogHeader>
        <div className="grid gap-4 md:grid-cols-[1fr_1.4fr]">
          <section className="space-y-3">
            <h3 className="text-small font-semibold">{t("customerVehicles")}</h3>
            {!context.customer ? <p className="text-small text-muted-foreground">{t("pickCustomer")}</p> : null}
            <ul className="space-y-1">
              {vehicles.map((row) => (
                <li key={row.id}>
                  <button
                    type="button"
                    className={`w-full rounded-md border px-3 py-2 text-start text-small ${vehicle?.customerVehicleId === row.id ? "border-action bg-action-soft" : ""}`}
                    onClick={() => pickVehicle(row)}
                  >
                    <span className="font-medium">{row.title}</span>
                    {row.vehicleModel ? <span className="block text-ink-3">{row.vehicleModel.label}</span> : null}
                    {row.nextServiceOn || row.nextServiceKm ? <span className="block text-ink-3">{t("nextService", { day: row.nextServiceOn ?? "—", km: row.nextServiceKm ?? "—" })}</span> : null}
                  </button>
                </li>
              ))}
            </ul>
            {context.customer && !context.isOffline ? (
              adding ? (
                <div className="space-y-2 rounded-control border p-3">
                  <Input aria-label={t("registration")} placeholder={t("registration")} value={registration} onChange={(event) => setRegistration(event.target.value)} />
                  <p className="text-small text-ink-3">{make && model ? `${make} ${model} ${year}` : t("pickModelFirst")}</p>
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => void addVehicle()} disabled={!registration.trim() && !(make && model)}>
                      {t("saveVehicle")}
                    </Button>
                    <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>
                      {t("cancel")}
                    </Button>
                  </div>
                </div>
              ) : (
                <Button size="sm" variant="secondary" onClick={() => setAdding(true)}>
                  {t("addVehicle")}
                </Button>
              )
            ) : null}
            <label className="block text-small">
              {t("odometer")}
              <Input inputMode="numeric" value={km} onChange={(event) => setKm(event.target.value.replace(/[^\d]/g, ""))} placeholder="km" />
            </label>
            {vehicle ? (
              <div className="flex items-center justify-between rounded-control bg-muted px-3 py-2 text-small">
                <span>{t("forVehicle", { title: vehicle.title })}</span>
                <Button size="sm" variant="ghost" onClick={() => setTillVehicleState({ vehicle: null })}>
                  {t("clear")}
                </Button>
              </div>
            ) : null}
          </section>
          <section className="space-y-3">
            <h3 className="text-small font-semibold">{t("findParts")}</h3>
            {!context.isOffline && (vehicle?.vehicleModelId || (make && model)) ? (
              <Button size="sm" variant="secondary" onClick={() => diagrams === null ? void showDiagrams() : setDiagrams(null)}>{diagramsText("showAtTill")}</Button>
            ) : null}
            {diagrams !== null ? (
              <div className="space-y-2">
                {diagrams.length === 0 ? <p className="text-small text-muted-foreground">{diagramsText("empty")}</p> : null}
                <div className="flex flex-wrap gap-1">{diagrams.map((row) => <Button key={row.id} size="sm" variant="ghost" onClick={() => void openDiagram(row.id)}>{row.title}</Button>)}</div>
                {drawing ? (
                  <div className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element -- shop-uploaded diagram with hotspots anchored to its aspect ratio */}
                    <img className="block w-full" src={drawing.imageUrl} alt={drawing.title} />
                    {drawing.hotspots.map((point) => (
                      <PlainButton type="button" key={point.id} aria-label={diagramsText("partForSpot", { n: point.callout })} className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary px-2 py-1 text-primary-foreground" style={{ left: `${point.x}%`, top: `${point.y}%` }} onClick={() => setHotspot(point.id)}>{point.callout}</PlainButton>
                    ))}
                  </div>
                ) : null}
                {part ? (
                  <div className="flex flex-wrap items-center gap-2 text-small">
                    <span>{part.productName} · {context.fp(num(part.price))}</span>
                    {part.available === null ? null : <span>{t("inStock", { count: num(part.available) })}</span>}
                    <Button size="sm" onClick={() => add(part.productId, part.productName)}>{t("add")}</Button>
                  </div>
                ) : null}
              </div>
            ) : null}
            {context.isOffline ? <p className="text-small text-ink-3">{snapshot ? t("offlineSnapshot") : t("offlineNoSnapshot")}</p> : null}
            <div className="grid grid-cols-3 gap-2">
              <NativeSelect aria-label={t("make")} value={make} onChange={(event) => { setDiagrams(null); setDrawing(null); setMake(event.target.value); setModel(""); setYear(""); setCategoryId(null); }}>
                <option value="">{t("make")}</option>
                {(answer?.makes ?? []).map((value) => <option key={value} value={value}>{value}</option>)}
              </NativeSelect>
              <NativeSelect aria-label={t("model")} value={model} disabled={!make} onChange={(event) => { setDiagrams(null); setDrawing(null); setModel(event.target.value); setYear(""); setCategoryId(null); }}>
                <option value="">{t("model")}</option>
                {(answer?.models ?? []).map((value) => <option key={value} value={value}>{value}</option>)}
              </NativeSelect>
              <NativeSelect aria-label={t("year")} value={year} disabled={!model} onChange={(event) => { setDiagrams(null); setDrawing(null); setYear(event.target.value); setCategoryId(null); }}>
                <option value="">{t("anyYear")}</option>
                {(answer?.years ?? []).map((value) => <option key={value} value={String(value)}>{value}</option>)}
              </NativeSelect>
            </div>
            {model ? (
              <div className="flex flex-wrap gap-1">
                <Button size="sm" variant={categoryId === null ? "default" : "secondary"} onClick={() => setCategoryId(null)}>{t("allCategories")}</Button>
                {(answer?.categories ?? []).map((category) => (
                  <Button key={category.id ?? "none"} size="sm" variant={categoryId === (category.id ?? "") ? "default" : "secondary"} onClick={() => setCategoryId(category.id ?? "")}>
                    {category.name || t("noCategory")} · {category.count}
                  </Button>
                ))}
                {!vehicle ? <Button size="sm" variant="ghost" onClick={() => void chooseModel()}>{t("useThisVehicle")}</Button> : null}
                {!context.isOffline ? <PartConditionFilter value={condition} onChange={setCondition} /> : null}
              </div>
            ) : null}
            <ul className="max-h-[340px] space-y-1 overflow-y-auto" data-testid="auto-parts-cascade-parts">
              {(answer?.parts ?? []).map((part) => (
                <li key={part.productId} className="flex items-center justify-between gap-2 rounded-control border px-3 py-2 text-small">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium">{part.name}</span>
                      {part.verified ? <Badge variant="success">{t("verified")}</Badge> : <Badge variant="warning">{t("unverified")}</Badge>}
                      <PartConditionBadge condition={part.condition} />
                    </div>
                    {part.spec ? <span className="block text-ink-2" data-part-spec="">{part.spec}</span> : null}
                    <span className="block text-ink-3">
                      {[part.sku, part.bin ? t("bin", { bin: part.bin }) : null, part.available !== null ? t("inStock", { count: num(part.available) }) : null].filter(Boolean).join(" · ")}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {num(part.price) > 0 ? <span>{context.fp(num(part.price))}</span> : null}
                    <Button size="sm" onClick={() => add(part.productId, part.name)}>{t("add")}</Button>
                  </div>
                </li>
              ))}
              {model && answer && answer.parts.length === 0 ? <li className="text-small text-ink-3">{t("noParts")}</li> : null}
            </ul>
          </section>
        </div>
        <div className="flex justify-end">
          <Button onClick={close}>{t("done")}</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
