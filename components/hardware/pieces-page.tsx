"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { EmptyState } from "@/components/common/empty-state";
import { FilterField, FiltersBar } from "@/components/common/filters-bar";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { useOpenByAddress } from "@/hooks/use-open-by-address";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { RecordCell, RecordEnd, RecordGroup, RecordLead, RecordList, RecordLoading, RecordRows, RECORD_ROW, type RecordColumn } from "@/components/common/record-list";
import { DialogFoot, DialogProblem, UnitInput } from "@/components/gym/gym-ui";
import { Hash } from "@/components/icons/i/hash";
import { Layers } from "@/components/icons/i/layers";
import { MapPin } from "@/components/icons/i/map-pin";
import { Ruler } from "@/components/icons/i/ruler";
import { Scissors } from "@/components/icons/i/scissors";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { useDays } from "@/lib/format/use-days";
import { blankCut, cutBarOf, cutBodyOf, cutsOf, groupPieces, lengthsOf, lengthText, num, type CutBar, type CutDraft, type CutJob, type CutPlanWire, type Piece } from "@/lib/hardware/hardware-view";
import { cn } from "@/lib/utils";
import { ProductSearch, useBranches, useHardwareT, type Ref } from "./pickers";

/**
 * BT Lane H Hardware (D-776): Inventory → Pieces and cuts, at `/inventory/pieces` (the type-only `hardware.cut_pieces`: a
 * hardware shop's alone). Find a piece by item, branch and the length wanted (the shortest long enough first, so offcuts
 * go first); add pieces against the length on hand ("10 × 6"); cut one (the plan previewed: cuts, saw loss, wastage,
 * the offcut kept as a piece); undo a cut nothing of which was sold. `inventory.adjust` adds, cuts and undoes.
 *
 * POS-107 3E: the pieces stand in bands, one per item, with their lengths added up; adding and cutting are dialogs; the cut dialog
 * draws the piece with what the server's preview says it makes. What is sent and the checks are as before.
 */
export function PiecesPage({ canAdjust }: { canAdjust: boolean }) {
  const t = useHardwareT();
  const days = useDays();
  const branches = useBranches();
  const [productId, setProductId] = useState("");
  const [locationId, setLocationId] = useState("");
  const [minLength, setMinLength] = useState("");
  const [offcutsOnly, setOffcutsOnly] = useState(false);
  const [pieces, setPieces] = useState<Piece[] | null>(null);
  const [cuts, setCuts] = useState<CutJob[] | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  // The items to filter by: every item a read has shown, kept while a filter narrows the list to one of them.
  const [items, setItems] = useState<Map<string, string>>(new Map());
  const [cutting, setCutting] = useState<Piece | null>(null);
  const [adding, setAdding] = useState(false);
  const [undoing, setUndoing] = useState<CutJob | null>(null);
  const [busy, setBusy] = useState(false);
  const filtered = Boolean(productId || locationId || Number(minLength) > 0 || offcutsOnly);

  const load = useCallback(async () => {
    try {
      const query = {
        ...(productId ? { productId } : {}),
        ...(locationId ? { locationId } : {}),
        ...(Number(minLength) > 0 ? { minLength: Number(minLength) } : {}),
        ...(offcutsOnly ? { remnantsOnly: "true" as const } : {}),
      };
      const [found, made] = await Promise.all([
        native(api.GET("/api/v1/hardware/pieces", { params: { query } })),
        native(api.GET("/api/v1/hardware/cuts", { params: { query: { ...(productId ? { productId } : {}), limit: 20 } } })),
      ]);
      const list = found.pieces as Piece[];
      setPieces(list);
      setCuts(made.cuts as CutJob[]);
      setItems((known) => {
        const next = new Map(known);
        for (const piece of list) if (!next.has(piece.productId)) next.set(piece.productId, piece.productName);
        return next.size === known.size ? known : next;
      });
      setFailure(null);
    } catch (error) {
      setFailure(error);
    }
  }, [productId, locationId, minLength, offcutsOnly]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 200);
    return () => clearTimeout(timer);
  }, [load]);

  const clear = () => {
    setProductId("");
    setLocationId("");
    setMinLength("");
    setOffcutsOnly(false);
  };
  const groups = useMemo(() => groupPieces(pieces ?? []), [pieces]);
  const unit = pieces?.[0]?.unitSymbol ?? "m";
  const severalBranches = branches.length > 1;
  const columns: RecordColumn[] = [
    { key: "piece", head: t("hardware.pieces.pieceHead", "Piece"), icon: Hash, width: "minmax(0,1fr)" },
    { key: "length", head: t("hardware.pieces.length", "Length"), icon: Ruler, width: "7rem", end: true },
    { key: "kind", head: t("hardware.pieces.kindHead", "Kind"), icon: Layers, width: "7.5rem" },
    { key: "bin", head: t("hardware.pieces.bin", "Bin"), width: "6rem" },
    ...(severalBranches ? [{ key: "branch", head: t("hardware.common.branch", "Branch"), icon: MapPin, width: "8.5rem" }] : []),
    { key: "action", width: "5.5rem" },
  ];
  const cutColumns: RecordColumn[] = [
    { key: "cut", head: t("hardware.cuts.cutHead", "Cut"), icon: Scissors, width: "minmax(0,1fr)" },
    { key: "lengths", head: t("hardware.cuts.lengthsHead", "Lengths"), width: "10rem" },
    { key: "saw", head: t("hardware.cuts.sawLossHead", "Saw loss"), width: "6.5rem", end: true },
    { key: "wasted", head: t("hardware.cuts.wastedHead", "Thrown away"), width: "7.5rem", end: true },
    { key: "kept", head: t("hardware.cuts.keptHead", "Offcut kept"), width: "7.5rem", end: true },
    { key: "action", width: "6.5rem" },
  ];

  const undo = async (job: CutJob) => {
    setBusy(true);
    try {
      await native(api.POST("/api/v1/hardware/cuts/{cutId}/reverse", { params: { path: { cutId: job.id } }, body: {} }));
      toast.success(t("hardware.cuts.undoneToast", "Cut {number} undone", { number: job.number }));
      setUndoing(null);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("hardware.cuts.reverseFailed", "The cut could not be undone")));
    } finally {
      setBusy(false);
    }
  };

  useOpenByAddress(() => setAdding(true), canAdjust);
  return (
    <PageShell data-testid="hardware-pieces">
      <PageHeader
        title={t("hardware.pieces.title", "Pieces and cuts")}
        count={pieces?.length}
        description={t("hardware.pieces.shortDescription", "Each length of pipe, rod or board as its own piece: cut it and keep the offcut.")}
        primary={canAdjust ? <Button onClick={() => setAdding(true)}>{t("hardware.pieces.add", "Add pieces")}</Button> : undefined}
      />
      <FiltersBar onClear={filtered ? clear : undefined}>
        <NativeSelect aria-label={t("hardware.common.item", "Item")} value={productId} onChange={(event) => setProductId(event.target.value)} data-testid="pieces-item-filter">
          <option value="">{t("hardware.pieces.everyItem", "Every item")}</option>
          {[...items].map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </NativeSelect>
        {severalBranches ? (
          <NativeSelect aria-label={t("hardware.common.branch", "Branch")} value={locationId} onChange={(event) => setLocationId(event.target.value)}>
            <option value="">{t("hardware.common.anyBranch", "Every branch")}</option>
            {branches.map((branch) => (
              <option key={branch.id} value={branch.id}>
                {branch.name}
              </option>
            ))}
          </NativeSelect>
        ) : null}
        <FilterField id="pieces-at-least" label={t("hardware.pieces.atLeast", "At least")}>
          <UnitInput id="pieces-at-least" unit={unit} inputMode="decimal" className="w-full sm:w-28" value={minLength} onChange={(event) => setMinLength(event.target.value.replace(/[^\d.]/g, ""))} />
        </FilterField>
        <div className="flex items-center gap-2">
          <Checkbox id="pieces-offcuts" checked={offcutsOnly} onCheckedChange={(checked) => setOffcutsOnly(checked === true)} />
          <Label htmlFor="pieces-offcuts" className="text-small text-ink-2">
            {t("hardware.pieces.offcutsOnly", "Offcuts only")}
          </Label>
        </div>
      </FiltersBar>
      {failure ? (
        <EmptyState kind="error" title={t("hardware.pieces.loadFailed", "The pieces could not be loaded")} failure={failure} onRetry={() => void load()} retryLabel={t("hardware.common.retry", "Try again")} />
      ) : pieces && pieces.length === 0 ? (
        filtered ? (
          <EmptyState kind="filtered" icon={<Ruler />} title={t("hardware.pieces.noMatch", "No piece matches")} primary={<Button variant="secondary" onClick={clear}>{t("hardware.common.clearFilters", "Clear filters")}</Button>} />
        ) : (
          <EmptyState
            kind="empty"
            icon={<Ruler />}
            title={t("hardware.pieces.emptyTitle", "No pieces yet")}
            description={t("hardware.pieces.emptyHelp", "Add the lengths you hold of a pipe, rod or board, then cut them to what a customer asks for.")}
            primary={canAdjust ? <Button onClick={() => setAdding(true)}>{t("hardware.pieces.add", "Add pieces")}</Button> : undefined}
          />
        )
      ) : (
        <RecordList columns={columns} aria-busy={!pieces} data-testid="pieces-table">
          {pieces ? (
            groups.map((group) => (
              <section key={group.key} aria-label={group.productName}>
                <RecordGroup icon={Ruler}>
                  {group.productName}
                  <span className="ms-2 text-small font-normal text-ink-2">
                    {t("hardware.pieces.groupSum", "{count, plural, one {# piece} other {# pieces}}, {length}", { count: group.pieces.length, length: lengthText(group.total, group.unitSymbol) })}
                  </span>
                </RecordGroup>
                <RecordRows>
                  {group.pieces.map((piece) => (
                    <li key={piece.id} className={RECORD_ROW} data-testid="piece-row">
                      <RecordLead>
                        <span className="block truncate text-body font-semibold text-ink">{piece.code}</span>
                        <span className="block truncate text-caption text-ink-3 @3xl/records:hidden">
                          {lengthText(piece.length, piece.unitSymbol)} · {t(`hardware.pieces.kinds.${piece.source}`, KIND_WORDS[piece.source])}
                          {piece.bin ? ` · ${piece.bin}` : ""}
                        </span>
                      </RecordLead>
                      <RecordCell end className="font-medium text-ink">
                        {lengthText(piece.length, piece.unitSymbol)}
                      </RecordCell>
                      <RecordCell className="text-ink-2">{t(`hardware.pieces.kinds.${piece.source}`, KIND_WORDS[piece.source])}</RecordCell>
                      <RecordCell className="text-ink-2">{piece.bin}</RecordCell>
                      {severalBranches ? <RecordCell className="text-ink-2">{piece.locationName}</RecordCell> : null}
                      <RecordEnd className="@3xl/records:justify-end">
                        {canAdjust && piece.status === "in_stock" ? (
                          <Button type="button" size="sm" variant="secondary" aria-label={t("hardware.pieces.cutPiece", "Cut {code}", { code: piece.code })} onClick={() => setCutting(piece)}>
                            {t("hardware.pieces.cut", "Cut")}
                          </Button>
                        ) : piece.status !== "in_stock" ? (
                          <Badge variant="neutral" dot>
                            {t(`hardware.pieces.statuses.${piece.status}`, piece.status)}
                          </Badge>
                        ) : null}
                      </RecordEnd>
                    </li>
                  ))}
                </RecordRows>
              </section>
            ))
          ) : (
            <RecordLoading rows={8} />
          )}
        </RecordList>
      )}
      {!failure && (cuts === null || cuts.length > 0 || pieces?.length) ? (
        <section className="space-y-3" data-testid="cuts-list">
          <h2 className="text-title-3 font-semibold text-ink">{t("hardware.cuts.title", "Recent cuts")}</h2>
          {cuts && cuts.length === 0 ? (
            <EmptyState kind="empty" variant="inline" icon={<Scissors />} title={t("hardware.cuts.emptyTitle", "No cuts yet")} description={t("hardware.cuts.emptyHelp", "A cut you make shows here, and can be undone until something of it is sold.")} />
          ) : (
            <RecordList columns={cutColumns} aria-busy={!cuts}>
              {cuts ? (
                <RecordRows>
                  {cuts.map((job) => {
                    const cutUnit = job.pieces[0]?.unitSymbol ?? unit;
                    return (
                      <li key={job.id} className={RECORD_ROW}>
                        <RecordLead>
                          <span className="block truncate text-body font-semibold text-ink">{job.number}</span>
                          <span className="block truncate text-caption text-ink-3">{days.at(job.createdAt)}</span>
                        </RecordLead>
                        <RecordCell className="text-ink">{job.cuts.map((cut) => lengthText(cut)).join(" + ")} {cutUnit}</RecordCell>
                        <RecordCell end>{lengthText(job.sawLoss, cutUnit)}</RecordCell>
                        <RecordCell end>{num(job.wastage) > 0 ? lengthText(job.wastage, cutUnit) : ""}</RecordCell>
                        <RecordCell end>{num(job.remnant) > 0 ? lengthText(job.remnant, cutUnit) : ""}</RecordCell>
                        <RecordEnd className="@3xl/records:justify-end">
                          {job.status === "reversed" ? (
                            <Badge variant="neutral" dot>
                              {t("hardware.cuts.reversed", "Undone")}
                            </Badge>
                          ) : canAdjust ? (
                            <Button type="button" size="sm" variant="secondary" aria-label={t("hardware.cuts.undoJob", "Undo {number}", { number: job.number })} onClick={() => setUndoing(job)}>
                              {t("hardware.cuts.reverse", "Undo")}
                            </Button>
                          ) : null}
                        </RecordEnd>
                      </li>
                    );
                  })}
                </RecordRows>
              ) : (
                <RecordLoading rows={3} />
              )}
            </RecordList>
          )}
        </section>
      ) : null}
      {adding ? (
        <AddPiecesDialog
          branches={branches}
          unitOf={(id) => pieces?.find((piece) => piece.productId === id)?.unitSymbol ?? ""}
          onClose={() => setAdding(false)}
          onDone={async () => {
            setAdding(false);
            await load();
          }}
        />
      ) : null}
      {cutting ? (
        <CutDialog
          piece={cutting}
          onClose={() => setCutting(null)}
          onDone={async () => {
            setCutting(null);
            await load();
          }}
        />
      ) : null}
      <ConfirmDialog
        open={undoing !== null}
        onOpenChange={(open) => (open ? undefined : setUndoing(null))}
        type="warning"
        title={t("hardware.cuts.undoAsk", "Undo {number}?", { number: undoing?.number ?? "" })}
        description={t("hardware.cuts.undoAskHelp", "The piece is whole again and the offcut it made is taken back. This works only while nothing of the cut is sold.")}
        confirmText={t("hardware.cuts.reverse", "Undo")}
        cancelText={t("hardware.cuts.keepCut", "Keep the cut")}
        loading={busy}
        onConfirm={() => undoing && void undo(undoing)}
      />
    </PageShell>
  );
}

const KIND_WORDS: Record<Piece["source"], string> = { registered: "Whole", cut: "Cut", remnant: "Offcut", return: "Returned" };

/** Add pieces of one item: the lengths typed as "10 × 6" or "6, 6, 4.5"; no stock moves (the server checks them against what is on hand). */
function AddPiecesDialog({ branches, unitOf, onClose, onDone }: { branches: Ref[]; unitOf: (productId: string) => string; onClose: () => void; onDone: () => Promise<void> }) {
  const t = useHardwareT();
  const [product, setProduct] = useState<Ref | null>(null);
  const [chosenBranch, setChosenBranch] = useState("");
  const [lengths, setLengths] = useState("");
  const [bin, setBin] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const parsed = lengthsOf(lengths);
  const locationId = chosenBranch || (branches.length === 1 ? branches[0]!.id : "");
  const total = parsed ? Math.round(parsed.reduce((sum, length) => sum + length, 0) * 1000) / 1000 : 0;
  const ready = Boolean(product && locationId && parsed);

  const save = async () => {
    if (!product || !parsed) return;
    setBusy(true);
    setProblem(null);
    try {
      await native(api.POST("/api/v1/hardware/pieces", { body: { productId: product.id, locationId, lengths: parsed, ...(bin.trim() ? { bin: bin.trim() } : {}) } }));
      toast.success(t("hardware.pieces.addedToast", "{count, plural, one {# piece added} other {# pieces added}}", { count: parsed.length }));
      await onDone();
    } catch (error) {
      setProblem(describeApiError(error, t("hardware.pieces.registerFailed", "The pieces could not be registered")));
      setBusy(false);
    }
  };

  return (
    <FormDialog
      size="sm"
      testId="register-pieces"
      title={t("hardware.pieces.addTitle", "Add pieces")}
      description={t("hardware.pieces.addText", "Pieces of an item you already hold. Stock does not change: the lengths must fit what is on hand.")}
      onClose={onClose}
      foot={<DialogFoot formId="add-pieces-form" cancel={t("hardware.common.cancel", "Cancel")} verb={!parsed?.length ? t("hardware.pieces.add", "Add pieces") : t("hardware.pieces.addCount", "{count, plural, one {Add # piece} other {Add # pieces}}", { count: parsed?.length ?? 0 })} onCancel={onClose} busy={busy} disabled={!ready} />}
    >
      <form
        id="add-pieces-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) void save();
        }}
      >
        <FormSection>
          <ProductSearch label={t("hardware.common.item", "Item")} picked={product} onPick={setProduct} />
          {branches.length > 1 ? (
            <FormField id="add-pieces-branch" label={t("hardware.common.branch", "Branch")}>
              <NativeSelect id="add-pieces-branch" value={locationId} onChange={(event) => setChosenBranch(event.target.value)}>
                <option value="">{t("hardware.common.chooseBranch", "Choose the branch")}</option>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
          ) : null}
          <FormField
            id="add-pieces-lengths"
            label={t("hardware.pieces.lengths", "Lengths")}
            help={parsed ? t("hardware.pieces.addPreview", "{count, plural, one {# piece} other {# pieces}}, {length}", { count: parsed.length, length: lengthText(total, product ? unitOf(product.id) : "") }) : t("hardware.pieces.lengthsHint", "10 × 6, or 6, 6, 4.5")}
          >
            <Input id="add-pieces-lengths" inputMode="text" autoComplete="off" value={lengths} onChange={(event) => setLengths(event.target.value)} />
          </FormField>
          <FormField id="add-pieces-bin" label={t("hardware.pieces.bin", "Bin")} help={t("hardware.pieces.binHelp", "Where they are kept. Leave empty if it does not matter.")}>
            <Input id="add-pieces-bin" value={bin} maxLength={40} onChange={(event) => setBin(event.target.value)} />
          </FormField>
          <DialogProblem>{problem}</DialogProblem>
        </FormSection>
      </form>
    </FormDialog>
  );
}

/**
 * Cut one piece. The server's preview (the same call as before) is asked for as the lengths are typed and draws the bar; until it
 * answers the bar shows the lengths typed added up, marked as a preview. Cutting needs the answer, as it always did.
 */
function CutDialog({ piece, onClose, onDone }: { piece: Piece; onClose: () => void; onDone: () => Promise<void> }) {
  const t = useHardwareT();
  const [draft, setDraft] = useState<CutDraft>(blankCut());
  const [plan, setPlan] = useState<CutPlanWire | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [requestKey] = useState(() => `cut-${piece.id}-${Date.now()}`);
  const set = (key: keyof CutDraft) => (event: { target: { value: string } }) => {
    setDraft({ ...draft, [key]: event.target.value });
    setPlan(null);
    setProblem(null);
  };
  const body = cutBodyOf(piece.id, draft);
  const bodyKey = body ? JSON.stringify(body) : "";
  useEffect(() => {
    if (!bodyKey) return;
    let live = true;
    const timer = setTimeout(() => {
      native(api.POST("/api/v1/hardware/cuts/preview", { body: JSON.parse(bodyKey) as never }))
        .then((answer) => live && setPlan(answer as CutPlanWire))
        .catch((error) => live && setProblem(describeApiError(error, t("hardware.cuts.previewFailed", "The cut cannot be made"))));
    }, 350);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [bodyKey, t]);

  const unit = piece.unitSymbol;
  const bar = cutBarOf(num(piece.length), cutsOf(draft.cuts), plan);
  const save = async () => {
    const withKey = cutBodyOf(piece.id, draft, requestKey);
    if (!withKey || !plan) return;
    setBusy(true);
    setProblem(null);
    try {
      const job = (await native(api.POST("/api/v1/hardware/cuts", { body: withKey as never }))) as CutJob;
      toast.success(t("hardware.cuts.done", "Cut {number}", { number: job.number }));
      await onDone();
    } catch (error) {
      setProblem(describeApiError(error, t("hardware.cuts.failed", "The piece could not be cut")));
      setBusy(false);
    }
  };

  return (
    <FormDialog
      size="sm"
      testId="cut-panel"
      title={t("hardware.cuts.cutTitle", "Cut {code}", { code: piece.code })}
      description={t("hardware.cuts.cutText", "{item}, {length} long", { item: piece.variantName ? `${piece.productName} / ${piece.variantName}` : piece.productName, length: lengthText(piece.length, unit) })}
      onClose={onClose}
      foot={<DialogFoot formId="cut-piece-form" cancel={t("hardware.common.cancel", "Cancel")} verb={t("hardware.cuts.cutCode", "Cut {code}", { code: piece.code })} onCancel={onClose} busy={busy} disabled={!body || !plan} />}
    >
      <form
        id="cut-piece-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (body && plan) void save();
        }}
      >
        <FormSection>
          <FormField id="cut-lengths" label={t("hardware.cuts.lengths", "Lengths to cut")} help={t("hardware.cuts.lengthsHelp", "The cuts wanted, one after another: 2, 1.5, 1.5")}>
            <UnitInput id="cut-lengths" unit={unit} autoComplete="off" value={draft.cuts} onChange={set("cuts")} autoFocus />
          </FormField>
          {bar ? <CutBarView bar={bar} unit={unit} /> : null}
        </FormSection>
        <FormSection>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="cut-kerf" label={t("hardware.cuts.kerf", "Saw loss per cut")}>
              <UnitInput id="cut-kerf" unit={unit} inputMode="decimal" value={draft.kerf} onChange={set("kerf")} />
            </FormField>
            <FormField id="cut-minremnant" label={t("hardware.cuts.minRemnant", "Shortest offcut kept")}>
              <UnitInput id="cut-minremnant" unit={unit} inputMode="decimal" value={draft.minRemnant} onChange={set("minRemnant")} />
            </FormField>
            <FormField id="cut-wastage" label={t("hardware.cuts.extraWastage", "Offcut thrown away")}>
              <UnitInput id="cut-wastage" unit={unit} inputMode="decimal" value={draft.wastage} onChange={set("wastage")} />
            </FormField>
            <FormField id="cut-fee" label={t("hardware.cuts.fee", "Cutting fee")}>
              <Input id="cut-fee" inputMode="decimal" value={draft.cuttingFee} onChange={set("cuttingFee")} />
            </FormField>
            <FormField id="cut-note" label={t("hardware.common.note", "Note")} className="sm:col-span-2">
              <Input id="cut-note" value={draft.note} onChange={set("note")} />
            </FormField>
          </div>
          <DialogProblem>{problem}</DialogProblem>
        </FormSection>
      </form>
    </FormDialog>
  );
}

const PART_STYLE: Record<CutBar["parts"][number]["kind"], string> = {
  cut: "bg-action",
  sawLoss: "bg-ink",
  wastage: "bg-status-warning-ink",
  remnant: "bg-muted",
};

/** The piece drawn to scale: its cuts, the saw loss, what is thrown away and the offcut that stays; its words under it. */
function CutBarView({ bar, unit }: { bar: CutBar; unit: string }) {
  const t = useHardwareT();
  const sum = (kind: CutBar["parts"][number]["kind"]) => bar.parts.filter((part) => part.kind === kind).reduce((total, part) => total + part.length, 0);
  const cutTotal = sum("cut");
  const words = [
    t("hardware.cuts.barCuts", "Cuts {length}", { length: lengthText(cutTotal, unit) }),
    sum("sawLoss") > 0 ? t("hardware.cuts.barSaw", "saw loss {length}", { length: lengthText(sum("sawLoss"), unit) }) : "",
    sum("wastage") > 0 ? t("hardware.cuts.barWaste", "thrown away {length}", { length: lengthText(sum("wastage"), unit) }) : "",
    sum("remnant") > 0 ? t("hardware.cuts.barKept", "offcut kept {length}", { length: lengthText(sum("remnant"), unit) }) : !bar.preview ? t("hardware.cuts.noRemnant", "no offcut kept") : "",
  ].filter(Boolean);
  const over = bar.total > 0 && cutTotal > bar.total;
  return (
    <div className="space-y-2" data-testid="cut-plan">
      <div role="img" aria-label={words.join(", ")} className="flex h-6 gap-px overflow-hidden rounded-field border border-border bg-subtle">
        {bar.parts.map((part, index) => (
          <span key={index} className={cn("block h-full", PART_STYLE[part.kind])} style={{ width: `${bar.total > 0 ? Math.min(100, (part.length / bar.total) * 100) : 0}%`, minWidth: part.length > 0 ? 2 : 0 }} />
        ))}
      </div>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-small text-ink-2">
        {bar.preview ? (
          <Badge variant="neutral" className="font-normal">
            {t("hardware.cuts.previewMark", "Preview")}
          </Badge>
        ) : null}
        <span className={cn("tabular-nums", over && "text-status-danger-ink")}>{words.join(" · ")}</span>
      </p>
    </div>
  );
}
