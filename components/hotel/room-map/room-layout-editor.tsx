"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { ArrowLeft } from "@/components/icons/i/arrow-left";
import { LayoutGrid } from "@/components/icons/i/layout-grid";
import { Loader2 } from "@/components/icons/i/loader-2";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { Save } from "@/components/icons/i/save";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import Link from "@/components/language/link";
import { PlanEditorCanvas } from "@/components/layout-plan/plan-editor-canvas";
import { Button } from "@/components/ui/button";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { useLeaveGuard } from "@/hooks/use-leave-guard";
import { describeApiError } from "@/lib/api/client";
import { arrangedFloor, EDIT_CELL } from "@/lib/hotel/room-layout";
import { cn } from "@/lib/utils";
import { RoomLayoutInspector } from "./room-layout-inspector";
import { RoomLayoutTile } from "./room-layout-tile";
import { useFloorName } from "./room-words";
import { useRoomLayout } from "./use-room-layout";

/** The overlapping pairs named under the plan; the rest are counted. */
const NAMED_OVERLAPS = 4;

/**
 * D-820 (POS-097): Hotel → Room map → Edit layout (`/hotel/room-map/layout`, hotel.setup). The branch's rooms, a floor at a time, as tiles
 * on a grid: dragged (mouse or touch), moved by the arrow keys, resized by the corner or in the inspector. A room nobody placed stands
 * where the automatic layout puts it; the first save fixes it there. Rooms on top of each other are marked and named, and saving
 * with some asks first. Nothing is sent until "Save layout"; leaving with changes asks. The canvas is the shared plan editor's
 * (components/layout-plan), the rules are lib/hotel/room-layout.ts.
 */
export function RoomLayoutEditor({ branchId, onUnsavedChange, className }: { branchId: string; onUnsavedChange?: (unsaved: boolean) => void; className?: string }) {
  const t = useTranslations("hotel.roomLayout");
  const floorName = useFloorName();
  const { confirm } = useConfirmation();
  const layout = useRoomLayout(branchId);
  const { map, rooms, places, draft, overlaps, overlapIds, unplaced, saving } = layout;
  const [floorKey, setFloorKey] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const dirty = draft.size > 0;
  useLeaveGuard(dirty, { title: t("leave.title"), description: t("leave.description"), confirm: t("leave.confirm"), cancel: t("leave.cancel") });
  useEffect(() => {
    onUnsavedChange?.(dirty);
  }, [dirty, onUnsavedChange]);

  const floors = map?.floors ?? [];
  const floor = floors.find((entry) => entry.key === floorKey) ?? floors[0];
  const onFloor = rooms.filter((room) => room.floorKey === floor?.key);
  const floorPlaces = new Map(onFloor.flatMap((room) => (places.has(room.id) ? [[room.id, places.get(room.id)!] as const] : [])));
  const selected = onFloor.find((room) => room.id === selectedId) ?? null;
  const countOn = (key: string) => rooms.filter((room) => room.floorKey === key).length;

  const arrange = async () => {
    const { arranged, moves } = arrangedFloor(onFloor, places, draft);
    if (moves > 0 && !(await confirm({ title: t("arrange.title"), description: t("arrange.description", { count: moves }), confirmText: t("arrange.confirm"), cancelText: t("arrange.cancel"), type: "warning" }))) return;
    layout.arrange(arranged);
  };
  const save = async () => {
    if (saving) return;
    if (overlaps.length > 0 && !(await confirm({ title: t("saveOverlap.title"), description: t("saveOverlap.description", { count: overlaps.length }), confirmText: t("saveOverlap.confirm"), cancelText: t("saveOverlap.cancel"), type: "warning" }))) return;
    try {
      await layout.save();
      toast.success(t("saved"));
    } catch (failure) {
      toast.error(describeApiError(failure, t("saveFailed")));
    }
  };

  const back = (
    <Button variant="secondary" asChild>
      <Link href="/hotel/room-map" data-room-layout-back="">
        <ArrowLeft aria-hidden className="size-4" />
        {t("back")}
      </Link>
    </Button>
  );

  if (!branchId) return <EmptyState kind="empty" icon={<LayoutGrid />} title={t("noBranch")} />;
  if (!map) {
    return (
      <div className={cn("flex min-h-80 flex-col gap-3", className)}>
        <div>{back}</div>
        {layout.error ? (
          <div className="flex flex-1 items-center justify-center">
            <EmptyState kind="error" title={t("loadFailed")} description={describeApiError(layout.error, "")} onRetry={() => void layout.reload()} retryLabel={t("retry")} />
          </div>
        ) : (
          <div className="min-h-80 flex-1 rounded-panel bg-muted" aria-busy="true" aria-label={t("loading")} />
        )}
      </div>
    );
  }
  if (!rooms.length) {
    return (
      <div className={cn("flex min-h-80 flex-col gap-3", className)}>
        <div>{back}</div>
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            kind="empty"
            icon={<LayoutGrid />}
            title={t("empty.title")}
            description={t("empty.text")}
            primary={
              <Button asChild>
                <Link href="/hotel/rooms" data-room-layout-add-rooms="">{t("empty.action")}</Link>
              </Button>
            }
          />
        </div>
      </div>
    );
  }

  return (
    <div className={cn("flex min-h-0 flex-col gap-3", className)} data-room-layout="">
      <div className="flex flex-wrap items-center gap-2">
        {back}
        <div className="ms-auto flex flex-wrap items-center gap-2" data-room-layout-actions="">
          {dirty ? <span className="text-caption text-ink-2" role="status">{t("changed", { count: draft.size })}</span> : null}
          <Button type="button" variant="secondary" onClick={() => void arrange()} disabled={saving} data-room-layout-arrange="">
            <LayoutGrid aria-hidden className="size-4" />
            {t("arrange.label")}
          </Button>
          <Button type="button" variant="secondary" onClick={layout.undo} disabled={saving || !dirty} data-room-layout-undo="">
            <RotateCcw aria-hidden className="size-4" />
            {t("undo")}
          </Button>
          <Button type="button" onClick={() => void save()} disabled={saving || (!dirty && unplaced.length === 0)} data-room-layout-save="">
            {saving ? <Loader2 aria-hidden className="size-4 animate-spin" /> : <Save aria-hidden className="size-4" />}
            {t("save")}
          </Button>
        </div>
      </div>
      {floors.length > 1 ? (
        <Tabs
          value={floor?.key}
          onValueChange={(key) => {
            setFloorKey(key);
            setSelectedId(null);
          }}
          className="min-w-0 gap-0"
        >
          <TabsList className="h-12 justify-start overflow-x-auto scrollbar-hide" aria-label={t("floors")}>
            {floors.map((entry) => (
              <TabsTrigger key={entry.key} value={entry.key} className="flex-none px-4 text-body" aria-controls={undefined} count={countOn(entry.key)}>
                {floorName(entry)}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col gap-4 lg:flex-row">
        <section className="flex h-[60dvh] min-h-72 min-w-0 flex-1 overflow-hidden rounded-panel border border-border bg-card sm:h-auto sm:min-h-[26rem]" aria-label={floor ? floorName(floor) : undefined}>
          <PlanEditorCanvas
            items={onFloor}
            places={floorPlaces}
            cell={EDIT_CELL}
            selectedId={selected?.id ?? null}
            overlaps={overlapIds}
            disabled={saving}
            label={floor ? floorName(floor) : t("floors")}
            itemLabel={(room, { overlapping }) => t(overlapping ? "roomOverlapping" : "room", { number: room.number, type: room.roomType.name })}
            resizeLabel={(room) => t("resize", { number: room.number })}
            onSelect={setSelectedId}
            onMove={layout.move}
            renderItem={(room, state) => <RoomLayoutTile room={room} state={state} unplaced={room.place === null && !draft.has(room.id)} />}
          />
        </section>
        <aside className="shrink-0 space-y-3 lg:w-72" aria-label={t("inspector.label")}>
          <RoomLayoutInspector room={selected} place={selected ? (floorPlaces.get(selected.id) ?? null) : null} disabled={saving} onChange={(place) => selected && layout.move(selected.id, place)} />
          <p className="text-caption text-ink-2">{t("hint")}</p>
          {unplaced.length > 0 ? <p className="text-small text-ink-2" data-room-layout-unplaced="">{t("unplaced", { count: unplaced.length })}</p> : null}
        </aside>
      </div>
      {overlaps.length > 0 ? (
        <div role="alert" className="flex shrink-0 items-start gap-2 rounded-control border border-status-danger-line bg-status-danger-soft px-3 py-2 text-small text-status-danger-ink" data-room-layout-overlaps="">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
          <div className="min-w-0">
            <p className="font-semibold">{t("overlap.title")}</p>
            <ul>
              {overlaps.slice(0, NAMED_OVERLAPS).map((pair) => (
                <li key={pair.ids.join("-")}>{t("overlap.pair", { first: pair.numbers[0], second: pair.numbers[1] })}</li>
              ))}
              {overlaps.length > NAMED_OVERLAPS ? <li>{t("overlap.more", { count: overlaps.length - NAMED_OVERLAPS })}</li> : null}
            </ul>
          </div>
        </div>
      ) : null}
    </div>
  );
}
