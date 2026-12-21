"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FormDialog, FormField } from "@/components/common/form-dialog";
import { DialogFoot, DialogProblem } from "@/components/gym/gym-ui";
import { X } from "@/components/icons/i/x";
import { ProductPicker } from "@/components/jobs/job-pickers";
import { Button } from "@/components/ui/button";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { FileUploadField } from "@/components/ui/file-upload-field";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { apPost, apPut, num, type Diagram, type VehicleModel } from "@/lib/auto-parts/auto-parts-api";
import { nudged, withoutSpot, type Spot } from "@/lib/auto-parts/auto-parts-view";
import { useAutoPartsRead } from "@/lib/auto-parts/use-auto-parts-read";
import { useMoney } from "@/lib/format/use-money";
import { uploadFile } from "@/lib/media-upload/direct-upload";
import { cn } from "@/lib/utils";
import type { AutoPartsCan } from "./auto-parts-page";

/** POS-107 3D: a diagram to look at (its numbers and the part behind each) and the editor (upload, place numbers by click or by keys). */

const MARKER = "absolute flex size-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-card bg-action text-[11px] font-bold text-white shadow outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2";

const spotsOf = (diagram: Diagram): Spot[] => diagram.hotspots.map((spot) => ({ callout: spot.callout, x: spot.x, y: spot.y, productId: spot.productId, productName: spot.productName }));

/** A diagram opened to be looked at: the drawing with its numbers, and the list of numbers with their parts, price and stock. */
export function DiagramViewDialog({ id, can, onClose, onEdit }: { id: string; can: AutoPartsCan; onClose: () => void; onEdit: () => void }) {
  const t = useTranslations("autoParts.diagrams");
  const money = useMoney();
  const { data, failure, reload } = useAutoPartsRead<Diagram>(`/diagrams/${id}`);
  const [picked, setPicked] = useState<string | null>(null);

  return (
    <FormDialog
      size="xl"
      full
      testId="auto-parts-diagram-view"
      title={data?.title ?? ""}
      description={data ? (data.vehicleModel?.label ?? t("anyModel")) : undefined}
      loading={!data && !failure}
      onClose={onClose}
      footStart={data ? <span className="text-ink-2">{t("numbersCount", { count: data.hotspots.length })}</span> : undefined}
      foot={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>{t("close")}</Button>
          {can.editCatalogue && data ? <Button type="button" onClick={onEdit}>{t("edit")}</Button> : null}
        </>
      }
    >
      {failure ? (
        <EmptyState kind="error" variant="inline" title={t("loadFailed")} failure={failure} onRetry={() => void reload()} retryLabel={t("retry")} />
      ) : data ? (
        <div className="grid grid-cols-1 gap-4 py-4 md:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="relative w-full overflow-hidden rounded-card border border-border bg-subtle" data-testid="auto-parts-diagram-canvas">
            {/* eslint-disable-next-line @next/next/no-img-element -- shop-uploaded diagram with hotspots anchored to its aspect ratio */}
            <img src={data.imageUrl} alt={data.title} className="block w-full" draggable={false} />
            {data.hotspots.map((spot) => (
              <button key={spot.id} type="button" className={cn(MARKER, picked === spot.id && "ring-2 ring-ring ring-offset-2")} style={{ left: `${spot.x}%`, top: `${spot.y}%` }} aria-label={t("markerOf", { n: spot.callout, part: spot.productName })} aria-pressed={picked === spot.id} onClick={() => setPicked(picked === spot.id ? null : spot.id)}>
                {spot.callout}
              </button>
            ))}
          </div>
          <div className="min-w-0">
            {data.hotspots.length === 0 ? (
              <EmptyState kind="empty" variant="inline" title={t("noNumbers")} />
            ) : (
              <ul className="divide-y divide-border rounded-card border border-border" data-testid="auto-parts-diagram-numbers">
                {data.hotspots.map((spot) => (
                  <li key={spot.id} data-testid={picked === spot.id ? "auto-parts-hotspot-part" : undefined}>
                    <button type="button" className={cn("flex w-full items-start gap-3 px-3 py-2.5 text-start outline-none hover:bg-subtle focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", picked === spot.id && "bg-subtle")} onClick={() => setPicked(picked === spot.id ? null : spot.id)}>
                      <span aria-hidden className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-action text-[11px] font-bold text-white">{spot.callout}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-body font-semibold text-ink">{spot.productName}</span>
                        <span className="block truncate text-caption text-ink-3">{[spot.sku, money(spot.price)].filter(Boolean).join(" · ")}</span>
                        {spot.available !== null ? <span className={cn("block text-caption", num(spot.available) > 0 ? "text-ink-2" : "text-status-danger-ink")}>{num(spot.available) > 0 ? t("inStock", { count: num(spot.available) }) : t("outOfStock")}</span> : null}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </FormDialog>
  );
}

interface Draft {
  title: string;
  vehicleModelId: string;
  imageUrl: string;
  spots: Spot[];
}

const BLANK: Draft = { title: "", vehicleModelId: "", imageUrl: "", spots: [] };

/** A diagram's editor: its title and vehicle, the uploaded drawing, and the numbers, each placed by a click or by the arrow keys and given its part. */
export function DiagramEditorDialog({ id, onClose, onSaved }: { id: string | null; onClose: () => void; onSaved: (id: string) => void }) {
  const t = useTranslations("autoParts.diagrams");
  const loaded = useAutoPartsRead<Diagram>(`/diagrams/${id}`, undefined, id !== null);
  const original = id === null ? BLANK : loaded.data ? { title: loaded.data.title, vehicleModelId: loaded.data.vehicleModel?.id ?? "", imageUrl: loaded.data.imageUrl, spots: spotsOf(loaded.data) } : null;
  if (id !== null && loaded.failure) {
    return (
      <FormDialog size="xl" full title="" onClose={onClose}>
        <EmptyState kind="error" variant="inline" title={t("loadFailed")} failure={loaded.failure} onRetry={() => void loaded.reload()} retryLabel={t("retry")} />
      </FormDialog>
    );
  }
  if (!original) return <FormDialog size="xl" full title="" loading onClose={onClose} />;
  return <Editor id={id} original={original} onClose={onClose} onSaved={onSaved} />;
}

function Editor({ id, original, onClose, onSaved }: { id: string | null; original: Draft; onClose: () => void; onSaved: (id: string) => void }) {
  const t = useTranslations("autoParts.diagrams");
  const { confirm } = useConfirmation();
  const models = useAutoPartsRead<{ models: VehicleModel[] }>("/vehicle-models");
  const [draft, setDraft] = useState<Draft>(original);
  const [uploading, setUploading] = useState(false);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [focused, setFocused] = useState(false);
  const [placing, setPlacing] = useState<{ x: number; y: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(original);
  const ready = draft.title.trim() !== "" && draft.imageUrl !== "" && !uploading;

  useEffect(() => {
    if (placing) bar.current?.querySelector("input")?.focus();
  }, [placing]);

  const close = async () => {
    if (dirty && !(await confirm({ title: t("discardTitle"), description: t("discardText"), confirmText: t("discard"), cancelText: t("keepEditing") }))) return;
    onClose();
  };

  const upload = async (file: File) => {
    const image = await uploadFile(file);
    if (image.type !== "image") throw new Error(t("uploadFailed"));
    return image.url;
  };

  const percentOf = (event: MouseEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return { x: Math.round(((event.clientX - box.left) / box.width) * 10000) / 100, y: Math.round(((event.clientY - box.top) / box.height) * 10000) / 100 };
  };

  const onCanvasKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) return;
    const step = event.shiftKey ? 5 : 1;
    const move: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const by = move[event.key];
    if (by) {
      event.preventDefault();
      setCursor((now) => nudged(now ?? { x: 50, y: 50 }, by[0], by[1]));
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      setPlacing(cursor ?? { x: 50, y: 50 });
    }
  };

  const onMarkerKey = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = event.shiftKey ? 5 : 1;
    const move: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const by = move[event.key];
    if (by) {
      event.preventDefault();
      setDraft((now) => ({ ...now, spots: now.spots.map((spot, at) => (at === index ? { ...spot, ...nudged(spot, by[0], by[1]) } : spot)) }));
    } else if (event.key === "Delete" || event.key === "Backspace") {
      event.preventDefault();
      setDraft((now) => ({ ...now, spots: withoutSpot(now.spots, index) }));
    }
  };

  const save = async () => {
    if (!ready) return;
    setBusy(true);
    setProblem(null);
    const body = { title: draft.title.trim(), vehicleModelId: draft.vehicleModelId || null, imageUrl: draft.imageUrl, hotspots: draft.spots.map(({ callout, x, y, productId }) => ({ callout, x, y, productId })) };
    try {
      const saved = id ? await apPut<Diagram>(`/diagrams/${id}`, body) : await apPost<Diagram>("/diagrams", body);
      toast.success(t("savedToast", { title: body.title }));
      onSaved(saved.id);
    } catch (error) {
      setProblem(describeApiError(error, t("saveFailed")));
      setBusy(false);
    }
  };

  return (
    <FormDialog
      size="xl"
      full
      testId="auto-parts-diagram-editor"
      title={id ? t("editTitle", { title: original.title }) : t("newTitle")}
      description={t("editText")}
      onClose={() => void close()}
      footStart={<DialogProblem>{problem}</DialogProblem>}
      foot={<DialogFoot formId="auto-parts-diagram-form" cancel={t("cancel")} verb={t("saveVerb")} onCancel={() => void close()} busy={busy} disabled={!ready} />}
    >
      <form id="auto-parts-diagram-form" className="grid grid-cols-1 gap-4 py-4 lg:grid-cols-[minmax(0,1fr)_22rem]" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <div className="min-w-0 space-y-3">
          {draft.imageUrl ? (
            <>
              {/* The drawing takes a click, or Enter on the cursor the arrow keys move; a number can be moved or taken off by its own keys. */}
              <div
                role="group"
                tabIndex={0}
                aria-label={t("canvasLabel")}
                className="relative w-full cursor-crosshair overflow-hidden rounded-card border border-border bg-subtle outline-none focus-visible:ring-2 focus-visible:ring-ring"
                data-testid="auto-parts-diagram-canvas"
                onClick={(event) => { const at = percentOf(event); setCursor(at); setPlacing(at); }}
                onKeyDown={onCanvasKey}
                onFocus={(event) => { if (event.target === event.currentTarget) setFocused(true); }}
                onBlur={(event) => { if (event.target === event.currentTarget) setFocused(false); }}
              >
                {/* eslint-disable-next-line @next/next/no-img-element -- shop-uploaded diagram with hotspots anchored to its aspect ratio */}
                <img src={draft.imageUrl} alt="" className="block w-full select-none" draggable={false} />
                {draft.spots.map((spot, index) => (
                  <button key={`${spot.callout}-${index}`} type="button" className={MARKER} style={{ left: `${spot.x}%`, top: `${spot.y}%` }} aria-label={t("markerKeys", { n: spot.callout, part: spot.productName })} onClick={(event) => event.stopPropagation()} onKeyDown={(event) => onMarkerKey(event, index)}>
                    {spot.callout}
                  </button>
                ))}
                {placing ? <span aria-hidden className="pointer-events-none absolute flex size-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-dashed border-action bg-card text-[11px] font-bold text-action" style={{ left: `${placing.x}%`, top: `${placing.y}%` }}>{draft.spots.length + 1}</span> : null}
                {focused && cursor && !placing ? <span aria-hidden className="pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-action" style={{ left: `${cursor.x}%`, top: `${cursor.y}%` }} /> : null}
              </div>
              <p className="text-caption text-ink-3">{t("placeHint")}</p>
            </>
          ) : (
            <EmptyState kind="empty" variant="inline" title={t("noDrawingTitle")} description={t("noDrawing")} />
          )}
          {placing ? (
            <div ref={bar} className="space-y-2 rounded-card border border-border p-3" data-testid="auto-parts-diagram-place">
              <p className="text-body font-semibold text-ink">{t("partForSpot", { n: draft.spots.length + 1 })}</p>
              <ProductPicker
                placeholder={t("pickPart")}
                onPick={(product) => {
                  setDraft((now) => ({ ...now, spots: [...now.spots, { callout: String(now.spots.length + 1), x: placing.x, y: placing.y, productId: product.id, productName: product.name }] }));
                  setPlacing(null);
                }}
              />
              <Button type="button" size="sm" variant="ghost" onClick={() => setPlacing(null)}>{t("cancel")}</Button>
            </div>
          ) : null}
        </div>
        <div className="min-w-0 space-y-4">
          <FormField id="auto-parts-diagram-title" label={t("titleField")} help={t("titleHelp")}>
            <Input id="auto-parts-diagram-title" maxLength={120} value={draft.title} onChange={(event) => setDraft({ ...draft, title: event.target.value })} />
          </FormField>
          <FormField id="auto-parts-diagram-model" label={t("model")}>
            <NativeSelect id="auto-parts-diagram-model" value={draft.vehicleModelId} onChange={(event) => setDraft({ ...draft, vehicleModelId: event.target.value })}>
              <option value="">{t("anyModel")}</option>
              {(models.data?.models ?? []).map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
            </NativeSelect>
          </FormField>
          <FileUploadField id="auto-parts-diagram-image" label={t("drawing")} hint={t("drawingHint")} value={draft.imageUrl} accept="image/jpeg,image/png,image/webp" maxSizeMb={5} upload={upload} onUploadingChange={setUploading} onChange={(imageUrl) => setDraft((now) => ({ ...now, imageUrl }))} />
          <div className="space-y-2">
            <h3 className="text-body font-semibold text-ink">{t("numbers")}</h3>
            {draft.spots.length === 0 ? (
              <p className="text-small text-ink-3">{t("noNumbersYet")}</p>
            ) : (
              <ul className="divide-y divide-border rounded-card border border-border" data-testid="auto-parts-diagram-numbers">
                {draft.spots.map((spot, index) => (
                  <li key={`${spot.callout}-${index}`} className="flex items-center gap-3 px-3 py-2">
                    <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-full bg-action text-[11px] font-bold text-white">{spot.callout}</span>
                    <span className="min-w-0 flex-1 truncate text-body text-ink">{spot.productName}</span>
                    <IconButton label={t("removeNumber", { n: spot.callout })} onClick={() => setDraft((now) => ({ ...now, spots: withoutSpot(now.spots, index) }))}>
                      <X aria-hidden />
                    </IconButton>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </form>
    </FormDialog>
  );
}
