"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Armchair } from "@/components/icons/i/armchair";
import { Info } from "@/components/icons/i/info";
import { LayoutGrid } from "@/components/icons/i/layout-grid";
import { Loader2 } from "@/components/icons/i/loader-2";
import { PanelRight } from "@/components/icons/i/panel-right";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Power } from "@/components/icons/i/power";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { Save } from "@/components/icons/i/save";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { X } from "@/components/icons/i/x";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { IconButton } from "@/components/ui/icon-button";
import { Tabs } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useLeaveGuard } from "@/hooks/use-leave-guard";
import { useMediaQuery } from "@/hooks/use-media-query";
import { describeApiError } from "@/lib/api/client";
import { layoutChanges, nextTableName, overlapping, type Place } from "@/lib/restaurant/floor-layout";
import { restaurantApi } from "@/lib/restaurant/restaurant-client";
import { RESTAURANT_PATHS, type BranchChoice, type FloorPlan, type RestaurantFloor, type RestaurantTable } from "@/lib/restaurant/restaurant-view";
import { FloorCanvas, PHONE_MIN_SCALE, type TableLook } from "./floor-canvas";
import { FloorCanvasControls, type PanelOver } from "./floor-canvas-controls";
import { FloorDialog } from "./floor-dialog";
import { FloorSheetHandle } from "./floor-sheet-handle";
import { NoBranch, RestaurantPageHeader } from "./restaurant-page-header";
import { TableDialog } from "./table-dialog";
import { SectionsCard } from "./sections-card";
import { TableInspector } from "./table-inspector";

/**
 * RST5 (D-330): Restaurant → Floor plan (`/restaurant/floors`). A branch's floors as tabs, each drawn on its
 * grid: add, rename and switch off floors; add tables, drag them where they stand, open one to change it.
 * Dragging only moves the tables on screen: "Save layout" sends every floor's moved tables
 * (`PUT /floors/:id/layout`), and leaving with moves unsaved asks first. Every other change is saved as it
 * is made, and the plan is read again after it.
 *
 * Switched-off floors and tables are shown (dashed), so they can be switched back on; the till offers only
 * the switched-on ones. Nothing is deleted: a tab names its table.
 *
 * CG-TB (D-464): for whoever may watch them (`restaurant.tables`), the head leads to the same branch's tables now.
 *
 * CG-47 (D-500): the floor's sections (sections-card.tsx).
 *
 * L10 (layout fixes, 26 Nov): an editor layout of three parts, each with its own job. The card's head is the toolbar and is for the
 * floors only (the floors as tabs, the drag tip behind the info icon, the layout's save at the end); under it the canvas fills the
 * height and opens zoomed to fit the tables; and a 320 inspector panel on the right holds the chosen table (a live form) and then the
 * floor itself (S12, owner, 27 Nov): its name with Rename and Switch off or on, and its sections. The page does not scroll below.
 *
 * S12: what acts on the canvas floats over it (floor-canvas-controls.tsx): "Add table", the one Primary of the canvas, at the top
 * right, and the zoom (out, the level that fits again when pressed, in) in a small rounded bar at the bottom right. They stay in
 * the corner while the canvas pans and zooms, and step aside for the inspector: left of the drawer, above the bottom sheet.
 * A floor with no table still shows Add table (the zoom has nothing to act on and is left out).
 *
 * V11: under 1280 the inspector is a right drawer, closed by default so the canvas keeps the card's width: it opens when a
 * table is tapped (never mid-drag), or from the toolbar's panel button (the way to Rename and Switch off on these widths), and
 * closes with its X; it lies over the canvas, which keeps its width and zoom. Under 768 it is a bottom sheet over the canvas and
 * the floating controls are 44 px targets. jsdom and the server read wide (the panel beside the canvas).
 *
 * QA round 3: Add table is left out while the bottom sheet is open (it lay over the chosen table on a 360x640 phone); a table panned clear of the
 * drawer is also moved clear of the floating controls (`panClear`'s `avoid`); at its peek the sheet holds the name, the seats and Save in view with
 * nothing over them (table-inspector.tsx); the panel's headings are level 2 under the page's title.
 *
 * DC-16 to DC-19 (design check, 27 Nov): a panel lying over the canvas never hides the table being edited: the canvas pans the chosen
 * table clear of the drawer (left, 24 px of room) and puts the plan back when the drawer closes. DC-17, second try (QA re-shoot: the first
 * left the table under the sheet): the sheet opens at a peek height (40dvh: the table's name, the main fields and Save; its grab bar,
 * a drag or a tap on "More", opens it to 85dvh), the canvas is scrolled so the chosen table stands centred in the strip above the sheet's
 * top as it measures once open (floor-canvas.tsx), the page behind does not scroll, and the zoom bar steps out of the way while the sheet is
 * open. Escape closes the drawer or the sheet (after one that puts back a table's unsaved changes) and the focus goes back to the table.
 * Under 640 the fit never goes below 80%: the plan scrolls inside a 60dvh canvas. From 640 the floor panel's button says "Floor
 * details"; under it is a 44 px icon.
 *
 * FLOOR (owner, 26 Nov: "changing settings preview is not a live change, only works after save"): a change in the inspector or the
 * table dialog is drawn on the plan's table at once (`look`, a dashed ring: not saved yet; the dialog's look wins while it is open),
 * overlaps are checked with it, and leaving asks first. Save commits; Reset, Esc or Cancel draws the table as saved again.
 */
export function FloorPlanEditor({
  branches,
  branch,
  initial,
  canSeeTables = false,
}: {
  branches: readonly BranchChoice[];
  branch: BranchChoice | null;
  /** The branch's floor plan, switched-off floors and tables too; null without a branch. */
  initial: FloorPlan | null;
  /** CG-TB (D-464): Restaurant → Tables is the person's too. */
  canSeeTables?: boolean;
}) {
  const t = useTranslations("restaurant.floors");
  const tNav = useTranslations("nav");
  const tLeave = useTranslations("restaurant.leave");
  const tf = useFallbackTranslator(useTranslations());
  const [plan, setPlan] = useState<FloorPlan | null>(initial);
  const [floorId, setFloorId] = useState<string | null>(() => firstFloor(initial?.floors ?? [])?.id ?? null);
  /** Where tables were dragged since the last save, by id. */
  const [moved, setMoved] = useState<Map<string, Place>>(() => new Map());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [floorDialog, setFloorDialog] = useState<{ floor: RestaurantFloor | null } | null>(null);
  const [tableDialog, setTableDialog] = useState<{ table: RestaurantTable | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [zoom, setZoom] = useState<"fit" | number>("fit");
  const [scale, setScale] = useState(1);
  const drawer = useMediaQuery("(max-width: 1279.98px)");
  const phone = useMediaQuery("(max-width: 767.98px)");
  /** Under 640 the plan keeps its tables a readable size and scrolls (DC-18); the floor panel's button is a bare icon (DC-19). */
  const small = useMediaQuery("(max-width: 639.98px)");
  /** The panel lying over the canvas (the drawer or the sheet): the canvas pans the chosen table clear of it (DC-16, DC-17). */
  const [panelNode, setPanelNode] = useState<HTMLElement | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  /** QA round 3: the layer of floating controls, so a table panned clear of the drawer is not left under one (floor-canvas.tsx). */
  const [controlsNode, setControlsNode] = useState<HTMLElement | null>(null);
  /** DC-17: the phone's sheet is at its peek height until the grab bar opens it fully. */
  const [expanded, setExpanded] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const [inspectorLook, setInspectorLook] = useState<TableLook | null>(null);
  const [dialogLook, setDialogLook] = useState<TableLook | null>(null);
  const look = dialogLook ?? inspectorLook;

  const floors = useMemo(() => plan?.floors ?? [], [plan]);
  const floor = floors.find((candidate) => candidate.id === floorId) ?? firstFloor(floors) ?? null;
  const tables = useMemo(() => floor?.tables ?? [], [floor]);
  const placeOf = useCallback((table: RestaurantTable): Place => moved.get(table.id) ?? table, [moved]);
  const overlaps = useMemo(
    () =>
      overlapping(
        tables
          .filter((table) => table.isActive)
          .map((table) => {
            const place = placeOf(table);
            return look?.id === table.id ? { id: table.id, ...place, width: look.width, height: look.height, rotation: look.rotation ?? place.rotation } : { id: table.id, ...place };
          }),
      ),
    [tables, placeOf, look],
  );
  const changes = useMemo(() => floors.map((each) => ({ floor: each, tables: layoutChanges(each.tables, moved) })).filter((entry) => entry.tables.length > 0), [floors, moved]);
  const unsaved = changes.length > 0;
  const selected = tables.find((table) => table.id === selectedId) ?? null;
  const allNames = useMemo(() => floors.flatMap((each) => each.tables.map((table) => table.name)), [floors]);

  useLeaveGuard(unsaved || look !== null, { title: tLeave("title"), description: tLeave("description"), confirm: tLeave("confirm"), cancel: tLeave("cancel") });

  // The drawer or the sheet closes by its X, the toolbar's button or Escape; the focus goes back to the table that was open (else the button).
  const overPlan = drawer && panelOpen;
  const closePanel = useCallback(() => {
    setPanelOpen(false);
    const back = root.current?.querySelector<HTMLElement>('[data-floor-table][aria-pressed="true"]') ?? root.current?.querySelector<HTMLElement>("[data-floor-inspector-toggle]");
    back?.focus();
  }, []);
  useEffect(() => {
    if (!panelOpen) setExpanded(false);
  }, [panelOpen]);
  useEffect(() => {
    if (!overPlan) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("[role=dialog], [role=menu], [role=listbox]")) return;
      // A form with changes not saved puts the table back on this Escape (table-inspector.tsx); the next one closes the panel.
      if (inspectorLook) return;
      closePanel();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [overPlan, inspectorLook, closePanel]);
  // The page behind the sheet does not scroll while it is open (the canvas is what scrolls, floor-canvas.tsx).
  const sheetOpen = overPlan && phone;
  useEffect(() => {
    if (!sheetOpen) return;
    const page = document.documentElement;
    const was = page.style.overflow;
    page.style.overflow = "hidden";
    return () => {
      page.style.overflow = was;
    };
  }, [sheetOpen]);

  /** A table put somewhere new by a drag, the arrow keys or the inspector's Position fields: a draft until "Save layout". */
  const moveTable = useCallback((tableId: string, place: Place) => setMoved((current) => new Map(current).set(tableId, place)), []);

  // What a screen reader hears of a table moved by the keyboard or dropped by a drag (floor-canvas.tsx `onAnnounce`).
  const [announcement, setAnnouncement] = useState("");
  const announceMove = useCallback(
    ({ id: tableId, place, kind }: { id: string; place: Place; kind: "move" | "turn" }) => {
      const name = floors.flatMap((each) => each.tables).find((each) => each.id === tableId)?.name;
      if (!name) return;
      setAnnouncement(kind === "turn" ? t("announce.turned", { name, degrees: place.rotation ?? 0 }) : t("announce.moved", { name, column: place.x, row: place.y }));
    },
    [floors, t],
  );

  const reload = useCallback(
    async (open?: string) => {
      if (!branch) return;
      try {
        const next = await restaurantApi.floorPlan(branch.id);
        setPlan(next);
        if (open) setFloorId(open);
      } catch (error) {
        toast.error(describeApiError(error, t("loadFailed")));
      }
    },
    [branch, t],
  );

  async function saveLayout() {
    if (saving || !unsaved) return;
    setSaving(true);
    try {
      for (const change of changes) {
        await restaurantApi.saveLayout(change.floor.id, { tables: change.tables });
        setMoved((current) => {
          const next = new Map(current);
          for (const table of change.tables) next.delete(table.id);
          return next;
        });
      }
      toast.success(t("layoutSaved"));
    } catch (error) {
      toast.error(describeApiError(error, t("layoutFailed")));
    } finally {
      // Floors are saved one by one: when a later one fails the earlier ones are saved, so the plan is read again either way
      // and shows their positions, with the unsaved floors still drafts.
      await reload();
      setSaving(false);
    }
  }

  async function switchFloor(target: RestaurantFloor) {
    if (switching) return;
    setSwitching(true);
    try {
      await restaurantApi.updateFloor(target.id, { isActive: !target.isActive });
      await reload();
    } catch (error) {
      toast.error(describeApiError(error, t("floor.failed")));
    } finally {
      setSwitching(false);
    }
  }

  const header = (
    <RestaurantPageHeader
      title={t("title")}
      description={t("description")}
      branches={branches}
      branch={branch}
      actions={
        <>
          {canSeeTables && branch ? (
            <Button variant="secondary" asChild>
              <Link href={`${RESTAURANT_PATHS.tables}?branch=${encodeURIComponent(branch.id)}`} data-floor-plan-tables="">
                <Armchair className="size-4" />
                {tNav("restaurantTables")}
              </Link>
            </Button>
          ) : null}
          {floors.length > 0 ? (
            <Button type="button" variant="secondary" onClick={() => setFloorDialog({ floor: null })} data-add-floor="">
              <Plus className="size-4" />
              {t("addFloor")}
            </Button>
          ) : null}
        </>
      }
    />
  );

  if (!branch) {
    return (
      <div className="space-y-6">
        {header}
        <NoBranch choose={branches.length > 1} />
      </div>
    );
  }

  // The floor itself: its name and actions, then (CG-47, D-500) its sections: its tables grouped for service.
  // Under 1280 the panel opens from the toolbar's button for the floor (no table chosen): its actions come first, in reach without a scroll.
  const floorFirst = drawer && selected === null;
  const floorPart = floor ? (
    <div className={floorFirst ? "space-y-6 border-b pb-6" : "space-y-6 border-t pt-6"} data-floor-panel={floor.id}>
      <div className="space-y-3">
        <h2 className="flex items-center gap-2 text-body font-semibold text-foreground">
          <LayoutGrid className="size-4 text-ink-3" aria-hidden />
          <span className="min-w-0 truncate">{floor.name}</span>
        </h2>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="secondary" size={phone ? "lg" : "md"} onClick={() => setFloorDialog({ floor })} data-rename-floor="">
            <Pencil className="size-4" />
            {t("renameFloor")}
          </Button>
          <Button type="button" variant="secondary" size={phone ? "lg" : "md"} onClick={() => void switchFloor(floor)} disabled={switching} data-switch-floor={floor.isActive ? "off" : "on"}>
            {switching ? <Loader2 className="size-4 animate-spin" /> : <Power className="size-4" />}
            {floor.isActive ? t("switchFloorOff") : t("switchFloorOn")}
          </Button>
        </div>
      </div>
      <SectionsCard floor={floor} onSaved={() => void reload()} bare />
    </div>
  ) : null;
  const panelOver: PanelOver = drawer && panelOpen ? (phone ? "sheet" : "drawer") : "none";
  const floorDetails = tf("rtbo.editor.floorDetails", "Floor details");
  const zoomBy = (step: number) => setZoom(Math.min(2.5, Math.max(0.4, Math.round((scale + step) * 10) / 10)));

  return (
    <div ref={root} className="space-y-4" data-floor-plan={branch.id}>
      {header}
      <p className="sr-only" role="status" aria-live="polite" data-floor-announce="">
        {announcement}
      </p>

      {floors.length === 0 ? (
        <Card>
          <EmptyState
            kind="empty"
            icon={<LayoutGrid />}
            title={t("empty")}
            description={t("emptyDescription")}
            primary={
              <Button type="button" onClick={() => setFloorDialog({ floor: null })}>
                <Plus className="size-4" />
                {t("addFloor")}
              </Button>
            }
          />
        </Card>
      ) : (
        <Card className="h-[calc(100dvh-12.5rem)] min-h-[28rem] gap-0 overflow-hidden py-0 max-sm:h-auto max-sm:min-h-0 lg:min-h-[32rem]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-3 py-2" data-floor-toolbar="">
            <Tabs
              className="min-w-0"
              value={floor?.id ?? ""}
              onValueChange={(value) => {
                setFloorId(value);
                setSelectedId(null);
              }}
            >
              <UnderlineTabsList aria-label={t("floors")} className="border-b-0">
                {floors.map((each) => (
                  <UnderlineTabsTrigger key={each.id} value={each.id} count={each.tables.filter((table) => table.isActive).length} data-floor-tab={each.name} aria-controls={undefined}>
                    <span className={each.isActive ? undefined : "line-through decoration-ink-3"}>{each.name}</span>
                    {each.isActive ? null : (
                      <Badge variant="neutral" className="ms-1">
                        {t("off")}
                      </Badge>
                    )}
                  </UnderlineTabsTrigger>
                ))}
              </UnderlineTabsList>
            </Tabs>
            {floor ? (
              <div className="flex items-center gap-1">
                <IconButton label={t("canvasHint")} size="sm" type="button" data-floor-tip="">
                  <Info className="size-4" />
                </IconButton>
                {drawer ? (
                  small ? (
                    <IconButton label={floorDetails} size="lg" className="size-11" type="button" aria-pressed={panelOpen} onClick={() => setPanelOpen((open) => !open)} data-floor-inspector-toggle="">
                      <PanelRight className="size-4" />
                    </IconButton>
                  ) : (
                    <Button variant="quiet" className="h-10" type="button" aria-pressed={panelOpen} onClick={() => setPanelOpen((open) => !open)} data-floor-inspector-toggle="">
                      <PanelRight className="size-4" />
                      {floorDetails}
                    </Button>
                  )
                ) : null}
              </div>
            ) : null}
            {unsaved ? (
              <div className="ms-auto flex flex-wrap items-center gap-2" data-layout-unsaved="">
                <span className="text-caption text-ink-3">{t("unsaved")}</span>
                <Button type="button" size="sm" variant="quiet" onClick={() => setMoved(new Map())} disabled={saving}>
                  <RotateCcw className="size-4" />
                  {t("discard")}
                </Button>
                <Button type="button" size="sm" onClick={() => void saveLayout()} disabled={saving} data-save-layout="">
                  {saving ? <Loader2 className="size-4 animate-spin" /> : <Save className="size-4" />}
                  {t("saveLayout")}
                </Button>
              </div>
            ) : null}
          </div>

          {floor ? (
            <div className="relative flex min-h-0 flex-1 max-sm:h-[60dvh] max-sm:flex-none">
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                {floor.isActive ? null : <p className="border-b bg-subtle px-4 py-2 text-small text-ink-2">{t("floorOffHint")}</p>}
                <div className="relative flex min-h-0 flex-1 flex-col">
                  {tables.length === 0 ? (
                    <div className="flex flex-1 items-center justify-center bg-subtle p-6">
                      <EmptyState kind="empty" icon={<Armchair />} size="sm" title={t("noTables")} />
                    </div>
                  ) : (
                    <FloorCanvas
                      tables={tables}
                      places={moved}
                      selectedId={selectedId}
                      overlaps={overlaps}
                      disabled={saving}
                      zoom={zoom}
                      look={look}
                      minScale={small ? PHONE_MIN_SCALE : undefined}
                      overlay={panelOver === "none" ? null : panelNode}
                      overlayKind={panelOver === "sheet" ? "sheet" : "drawer"}
                      avoid={controlsNode}
                      onScale={setScale}
                      onSelect={setSelectedId}
                      onTap={() => setPanelOpen(true)}
                      onMove={moveTable}
                      onAnnounce={announceMove}
                      onOpen={(id) => {
                        const table = tables.find((candidate) => candidate.id === id);
                        if (table) setTableDialog({ table });
                      }}
                    />
                  )}
                  <FloorCanvasControls
                    scale={scale}
                    fitted={zoom === "fit"}
                    zoomable={tables.length > 0}
                    panel={panelOver}
                    phone={phone}
                    rootRef={setControlsNode}
                    onZoomBy={zoomBy}
                    onFit={() => setZoom("fit")}
                    onAddTable={() => setTableDialog({ table: null })}
                  />
                </div>
                {overlaps.size > 0 ? (
                  <p className="flex items-center gap-2 border-t px-4 py-2 text-small text-status-danger-ink" data-overlaps="">
                    <TriangleAlert className="size-4 shrink-0" />
                    {t("overlapHint")}
                  </p>
                ) : null}
              </div>

              {drawer && !panelOpen ? null : (
              <aside
                ref={setPanelNode}
                className={
                  !drawer
                    ? "w-80 shrink-0 space-y-6 overflow-y-auto border-s p-4"
                    : phone
                      ? `fixed inset-x-0 bottom-0 z-30 ${expanded ? "h-[85dvh]" : "h-[40dvh]"} space-y-4 overflow-y-auto overscroll-contain rounded-t-sheet border-t bg-card p-4 shadow-e3 transition-[height] duration-(--motion-base) ease-out motion-reduce:transition-none`
                      : "absolute inset-y-0 end-0 z-20 w-80 max-w-[90%] space-y-6 overflow-y-auto border-s bg-card p-4 shadow-e3"
                }
                aria-label={tf("rtbo.editor.floorPanel", "Floor, tables and sections")}
                data-floor-inspector={drawer ? (phone ? "sheet" : "drawer") : ""}
              >
                {drawer ? (
                  // Its own row, so the X never lies over what follows (DC-17 re-shoot: it covered the form's last row); both are 44 px targets.
                  <div className="-mt-2 flex items-center gap-2" data-floor-inspector-head="">
                    {phone ? <span aria-hidden className="size-11 shrink-0" /> : <span className="flex-1" />}
                    {phone ? <FloorSheetHandle expanded={expanded} more={tf("rtbo.editor.sheetMore", "More")} less={tf("rtbo.editor.sheetLess", "Less")} onChange={setExpanded} /> : null}
                    <IconButton label={tf("restaurant.till.rt.common.close", "Close")} size="lg" className="size-11" type="button" onClick={closePanel} data-floor-inspector-close="">
                      <X className="size-4" />
                    </IconButton>
                  </div>
                ) : null}
                {floorFirst ? floorPart : null}
                <TableInspector
                  table={selected}
                  floor={floor}
                  place={selected ? placeOf(selected) : null}
                  peek={sheetOpen && !expanded}
                  onPlace={(next) => selected && moveTable(selected.id, next)}
                  onMore={(table) => setTableDialog({ table })}
                  onDraft={setInspectorLook}
                  onSaved={(id) => {
                    setMoved((current) => {
                      if (!current.has(id)) return current;
                      const next = new Map(current);
                      next.delete(id);
                      return next;
                    });
                    setSelectedId(id);
                    void reload();
                  }}
                />
                {floorFirst ? null : floorPart}
              </aside>
              )}
            </div>
          ) : null}
        </Card>
      )}

      <FloorDialog
        open={floorDialog !== null}
        onOpenChange={(open) => !open && setFloorDialog(null)}
        locationId={branch.id}
        floor={floorDialog?.floor ?? null}
        onSaved={(id) => void reload(id)}
      />
      {floor ? (
        <TableDialog
          open={tableDialog !== null}
          onOpenChange={(open) => !open && setTableDialog(null)}
          floor={floor}
          floors={floors}
          table={tableDialog?.table ?? null}
          suggestedName={nextTableName(allNames)}
          places={tables.map(placeOf)}
          place={tableDialog?.table ? placeOf(tableDialog.table) : null}
          onDraft={setDialogLook}
          onSaved={(id) => {
            // Its place went with the change (or it is new): nothing of it is left to save.
            setMoved((current) => {
              if (!current.has(id)) return current;
              const next = new Map(current);
              next.delete(id);
              return next;
            });
            setSelectedId(id);
            void reload();
          }}
        />
      ) : null}
    </div>
  );
}

/** The floor a page opens at: the first switched-on one, else the first. */
function firstFloor(floors: readonly RestaurantFloor[]): RestaurantFloor | undefined {
  return floors.find((floor) => floor.isActive) ?? floors[0];
}
