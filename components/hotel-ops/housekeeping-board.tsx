"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar } from "@/components/common/filters-bar";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordGroup, RecordLead, RecordList, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { BedDouble } from "@/components/icons/i/bed-double";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import Link from "@/components/language/link";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPost } from "@/lib/hotel/hotel-api";
import { cn } from "@/lib/utils";
import { roomTone, taskTone, TASK_STATUSES, type Board, type BoardRoom, type OpsCan, type Task, type TaskStatus } from "./ops-view";
import { maySupervise } from "./checklist-view";
import { ChecklistManager, FinishChecks } from "./housekeeping-checklist";
import { MinibarManager, StayOverMinibar } from "./housekeeping-minibar";

/**
 * BT Wave 2 Lane H3 (D-785): the housekeeping board: one branch's rooms by floor with their cleaning state (dirty, clean,
 * inspected, out of order) and their task; assign to a housekeeper, start, finish with minibar and amenity notes, inspect (not
 * one's own cleaning), reopen with a reason, cancel; a touch-up made by hand. The server decides every step again.
 */
export function HousekeepingBoardSection({ branchId, can, userId }: { branchId: string; can: OpsCan; userId: string }) {
  const t = useFallbackTranslator(useTranslations());
  const [board, setBoard] = useState<Board | null>(null);
  const [staff, setStaff] = useState<Array<{ id: string; name: string }>>([]);
  const [status, setStatus] = useState<TaskStatus | "">("");
  const [floor, setFloor] = useState("");
  const [finishing, setFinishing] = useState<{ task: Task; notes: string } | null>(null);
  // BT H6 (D-790): the room checklist ticked at finish.
  const [checks, setChecks] = useState<Array<{ itemId: string; ticked: boolean; note: string | null }>>([]);
  // HC lane D (D-813, HC-23): the owner may inspect their own cleaning when the hotel allows it (the server checks the owner).
  const [ownerSelfInspect, setOwnerSelfInspect] = useState(false);
  useEffect(() => {
    hGet<{ ownerSelfInspect?: boolean }>("/ops-settings")
      .then((settings) => setOwnerSelfInspect(settings.ownerSelfInspect === true))
      .catch(() => setOwnerSelfInspect(false));
  }, []);

  const load = useCallback(async () => {
    if (!branchId) return;
    try {
      setBoard(await hGet<Board>("/housekeeping/board", { locationId: branchId, status: status || undefined, floor: floor || undefined }));
    } catch (error) {
      toast.error(describeApiError(error, t("hotelOps.loadFailed", "It could not be loaded")));
    }
  }, [branchId, status, floor, t]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    if (!branchId || !can.housekeeping) return;
    hGet<{ staff: Array<{ id: string; name: string }> }>("/housekeeping/staff", { locationId: branchId })
      .then((answer) => setStaff(answer.staff))
      .catch(() => setStaff([]));
  }, [branchId, can.housekeeping]);

  const run = async (work: () => Promise<unknown>, done?: () => void) => {
    try {
      await work();
      done?.();
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("hotelOps.saveFailed", "It could not be saved")));
    }
  };

  if (!branchId) return <p className="text-small text-ink-3">{t("hotelOps.pickBranch", "Pick a branch.")}</p>;
  if (!board) return <Skeleton className="h-60 w-full" />;

  const step = (task: Task, path: string, body: unknown = {}) => run(() => hPost(`/housekeeping/tasks/${task.id}/${path}`, body));

  const actions = (room: BoardRoom) => {
    const task = room.task;
    if (!can.housekeeping) return null;
    if (!task || task.status === "cancelled") {
      return (
        <Button size="sm" variant="outline" onClick={() => void run(() => hPost("/housekeeping/tasks", { roomId: room.roomId, priority: "normal" }))}>
          {t("hotelOps.housekeeping.touchUp", "Touch-up")}
        </Button>
      );
    }
    return (
      <span className="flex flex-wrap gap-1">
        {task.can.assign && staff.length ? (
          <NativeSelect className="w-40" aria-label={t("hotelOps.housekeeping.assign", "Give to")} value={task.assignedTo ?? ""} onChange={(event) => event.target.value && void step(task, "assign", { staffId: event.target.value })}>
            <option value="">{t("hotelOps.housekeeping.assign", "Give to")}</option>
            {staff.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
          </NativeSelect>
        ) : null}
        {task.can.start ? <Button size="sm" variant="outline" onClick={() => void step(task, "start")}>{t("hotelOps.housekeeping.start", "Start")}</Button> : null}
        {task.can.finish ? <Button size="sm" onClick={() => setFinishing({ task, notes: task.notes ?? "" })}>{t("hotelOps.housekeeping.finish", "Clean")}</Button> : null}
        {task.can.inspect && maySupervise(can, task, userId, "inspect", ownerSelfInspect) ? <Button size="sm" variant="outline" onClick={() => void step(task, "inspect")}>{t("hotelOps.housekeeping.inspect", "Inspected")}</Button> : null}
        {/* Hotel T5 (B14): a room waiting for inspection says why there is no Inspect, and where the owner's own inspection is turned on. */}
        {task.can.inspect && !maySupervise(can, task, userId, "inspect", ownerSelfInspect) ? (
          <span className="basis-full text-xs text-ink-3" data-testid="housekeeping-inspect-why">
            {can.supervise
              ? t("hotelOps.housekeeping.inspectOwnWhy", "You cleaned this room, so someone other than the cleaner inspects it. In a small hotel the owner may inspect their own cleaning: turn it on in")
              : t("hotelOps.housekeeping.inspectNoRightWhy", "A housekeeping supervisor inspects this room.")}
            {can.supervise ? (
              <>
                {" "}
                {can.setup ? (
                  <Link href="/hotel/settings#hotel-inspection" className="underline">{t("hotelOps.housekeeping.inspectSettings", "Settings → Inspection")}</Link>
                ) : (
                  t("hotelOps.housekeeping.inspectSettings", "Settings → Inspection")
                )}
              </>
            ) : null}
          </span>
        ) : null}
        {task.can.reopen && maySupervise(can, task, userId, "reopen") ? (
          <Button size="sm" variant="ghost" onClick={() => { const reason = window.prompt(t("hotelOps.housekeeping.reopenWhy", "What is still to be done?")); if (reason) void step(task, "reopen", { reason }); }}>
            {t("hotelOps.housekeeping.reopen", "Reopen")}
          </Button>
        ) : null}
        {task.can.cancel ? (
          <Button size="sm" variant="ghost" onClick={() => { const reason = window.prompt(t("hotelOps.housekeeping.cancelWhy", "Why cancel it?")); if (reason !== null) void step(task, "cancel", { reason: reason || null }); }}>
            {t("hotelOps.cancel", "Cancel")}
          </Button>
        ) : null}
      </span>
    );
  };

  const counts = board.counts;
  const columns: RecordColumn[] = [
    { key: "room", head: t("hotelOps.housekeeping.heads.room", "Room"), width: "minmax(0,12rem)" },
    { key: "state", head: t("hotelOps.housekeeping.heads.state", "State"), width: "minmax(0,14rem)" },
    { key: "task", head: t("hotelOps.housekeeping.heads.task", "Task"), width: "minmax(0,1fr)" },
    ...(can.housekeeping ? [{ key: "actions", width: "minmax(0,22rem)" }] : []),
  ];
  const filtered = Boolean(status || floor.trim());
  const closeFinish = () => setFinishing(null);
  return (
    <section className="space-y-4" data-testid="housekeeping-board">
      <StatStrip>
        <StatStripCell label={t("hotelOps.housekeeping.dirty", "Dirty")} value={counts.dirty} tone={counts.dirty > 0 ? "rose" : undefined} />
        <StatStripCell label={t("hotelOps.housekeeping.clean", "Clean")} value={counts.clean} />
        <StatStripCell label={t("hotelOps.housekeeping.inspectedRooms", "Inspected")} value={counts.inspected} />
        <StatStripCell label={t("hotelOps.housekeeping.outOfOrder", "Out of order")} value={counts.outOfOrder} />
      </StatStrip>
      <FiltersBar
        onClear={filtered ? () => { setStatus(""); setFloor(""); } : undefined}
        end={t("hotelOps.housekeeping.taskCounts", "Tasks: {open} open, {assigned} given, {inProgress} cleaning, {done} waiting for inspection", { open: counts.open, assigned: counts.assigned, inProgress: counts.inProgress, done: counts.done })}
      >
        <NativeSelect aria-label={t("hotelOps.housekeeping.status", "Task")} value={status} onChange={(event) => setStatus(event.target.value as TaskStatus | "")}>
          <option value="">{t("hotelOps.housekeeping.anyTask", "Every room")}</option>
          {TASK_STATUSES.map((value) => <option key={value} value={value}>{t(`hotelOps.housekeeping.statuses.${value}`, value.replace("_", " "))}</option>)}
        </NativeSelect>
        <Input className="w-32 border-border-strong" aria-label={t("hotelOps.housekeeping.floor", "Floor")} placeholder={t("hotelOps.housekeeping.floor", "Floor")} value={floor} onChange={(event) => setFloor(event.target.value)} />
      </FiltersBar>
      {finishing ? (
        <FormDialog
          size="lg"
          title={t("hotelOps.housekeeping.room", "Room {number}", { number: finishing.task.roomNumber })}
          onClose={closeFinish}
          testId="housekeeping-finish"
          foot={
            <>
              <Button variant="secondary" onClick={closeFinish}>{t("hotelOps.cancel", "Cancel")}</Button>
              <Button onClick={() => void run(() => hPost(`/housekeeping/tasks/${finishing.task.id}/finish`, { notes: finishing.notes.trim() || null, ...(checks.length ? { checks } : {}) }), () => setFinishing(null))}>{t("hotelOps.housekeeping.finish", "Clean")}</Button>
            </>
          }
        >
          <FormSection>
            <FormField id="hk-notes" label={t("hotelOps.housekeeping.notes", "Minibar and amenities")}>
              <Input id="hk-notes" value={finishing.notes} onChange={(event) => setFinishing({ ...finishing, notes: event.target.value })} />
            </FormField>
          </FormSection>
          <FormSection>
            <FinishChecks taskId={finishing.task.id} onChange={setChecks} />
            {/* HC lane D (D-813, HC-14): the minibar counted at a stay-over cleaning. */}
            {finishing.task.kind === "stay_over" ? <StayOverMinibar task={finishing.task} onSaved={() => void load()} /> : null}
          </FormSection>
        </FormDialog>
      ) : null}
      {board.floors.length === 0 ? (
        <EmptyState kind={filtered ? "filtered" : "empty"} icon={<BedDouble />} title={t("hotelOps.housekeeping.noRooms", "No room to show.")} description={filtered ? undefined : t("hotelOps.housekeeping.noRoomsText", "Rooms appear here once the branch has rooms set up.")} />
      ) : (
        <RecordList columns={columns}>
          {board.floors.map((group) => (
            <div key={group.floor ?? "-"}>
              <RecordGroup as="h2" count={group.rooms.length}>{group.floor ? t("hotelOps.housekeeping.floorTitle", "Floor {floor}", { floor: group.floor }) : t("hotelOps.housekeeping.noFloor", "No floor")}</RecordGroup>
              <RecordRows>
                {group.rooms.map((room) => (
                  <li key={room.roomId}>
                    <div className={cn(RECORD_ROW, "hover:bg-card")}>
                      <RecordLead>
                        <span className="block truncate"><span className="text-body font-semibold text-ink">{room.number}</span> <span className="text-ink-3">{room.roomType}</span></span>
                        <RecordFold>
                          <Badge variant={roomTone(room.housekeeping, room.outOfOrderToday)}>{room.outOfOrderToday ? t("hotelOps.housekeeping.outOfOrder", "Out of order") : t(`hotelOps.housekeeping.states.${room.housekeeping}`, room.housekeeping)}</Badge>
                          {room.task ? <> <Badge variant={taskTone(room.task.status)}>{t(`hotelOps.housekeeping.statuses.${room.task.status}`, room.task.status.replace("_", " "))}</Badge></> : null}
                        </RecordFold>
                      </RecordLead>
                      <RecordCell className="flex-wrap gap-1">
                        <Badge variant={roomTone(room.housekeeping, room.outOfOrderToday)}>{room.outOfOrderToday ? t("hotelOps.housekeeping.outOfOrder", "Out of order") : t(`hotelOps.housekeeping.states.${room.housekeeping}`, room.housekeeping)}</Badge>
                        {room.occupancy === "occupied" ? <Badge variant="info">{t("hotelOps.housekeeping.occupied", "Occupied")}</Badge> : null}
                      </RecordCell>
                      <RecordCell className="flex-wrap gap-x-2 gap-y-1 text-ink-2">
                        {room.task ? (
                          <>
                            <Badge variant={taskTone(room.task.status)}>{t(`hotelOps.housekeeping.statuses.${room.task.status}`, room.task.status.replace("_", " "))}</Badge>
                            <span>{t(`hotelOps.housekeeping.kinds.${room.task.kind}`, room.task.kind.replace("_", " "))}</span>
                            {room.task.priority === "rush" ? <Badge variant="danger">{t("hotelOps.housekeeping.rush", "Rush")}</Badge> : null}
                            {room.task.assignedName ? <span>· {room.task.assignedName}</span> : null}
                            {room.task.cleaningMinutes !== null ? <span className="text-ink-3">· {t("hotelOps.housekeeping.minutes", "{minutes} min", { minutes: room.task.cleaningMinutes })}</span> : null}
                            {room.task.lastReopenReason ? <span className="text-ink-3">· {t("hotelOps.housekeeping.reopened", "Reopened: {reason}", { reason: room.task.lastReopenReason })}</span> : null}
                            {room.task.notes ? <span className="text-ink-3">· {room.task.notes}</span> : null}
                          </>
                        ) : null}
                      </RecordCell>
                      {can.housekeeping ? <RecordEnd>{actions(room)}</RecordEnd> : null}
                    </div>
                  </li>
                ))}
              </RecordRows>
            </div>
          ))}
        </RecordList>
      )}
      {can.supervise || can.setup ? <ChecklistManager /> : null}
      {can.setup ? <MinibarManager /> : null}
      <p className="text-caption text-ink-3">{t("hotelOps.housekeeping.hint", "A room turns into a task when it is marked dirty (a check-out) and each morning while a guest stays over. Someone other than the cleaner inspects it.")}</p>
    </section>
  );
}
