"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Monitor } from "@/components/icons/i/monitor";
import { WifiOff } from "@/components/icons/i/wifi-off";
import { useTranslations } from "next-intl";
import { kitchenWaitLimits } from "@/lib/restaurant/restaurant-values";
import { businessDay } from "@/lib/dates/business-time";
import { EmptyState } from "@/components/common/empty-state";
import { toast } from "@/components/ui/toast-notification";
import { useHydrated } from "@/hooks/use-client-value";
import { useFullscreen } from "@/hooks/use-fullscreen";
import { describeApiError } from "@/lib/api/client";
import { useBranchChanges } from "@/hooks/use-branch-changes";
import { READ_TIMEOUT_MS } from "@/lib/restaurant/kitchen-poll";
import { chimeOfNewTicket, watchOverdue, type OverdueWatch } from "@/lib/restaurant/kitchen-alerts";
import { newTicketsOf } from "@/lib/restaurant/kitchen-poll";
import { BOARD_COLUMNS, boardOf, concernsBoard, displayStations, isStale, onDisplay, withTicket, type BoardMove, type WaitContext } from "@/lib/restaurant/kitchen-board";
import type { BranchChoice, KitchenSetup, KitchenTicket } from "@/lib/restaurant/restaurant-view";
import { askNoticePermission, noticePermission, showBackgroundNotice } from "@/lib/restaurant/screen-notices";
import { playScreenChime, unlockScreenSound } from "@/lib/restaurant/screen-sounds";
import { cn } from "@/lib/utils";
import { BranchPicker, NoBranch, ReadRefused } from "../restaurant-page-header";
import { useScreenSound } from "../use-screen-sound";
import { isMovedElsewhere, markSoldOut, moveItem, moveTicket, readBoard, readHeldCourses, readSetup, readTicket, refireTicket, setPriority } from "./kitchen-client";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { RefireDialog, type RefireChoice } from "../refire-dialog";
import { BOARD_LANES, BoardColumn } from "./board-column";
import { ColumnSwitch } from "./column-switch";
import { store, stored } from "./device-storage";
import { KitchenToolbar } from "./kitchen-toolbar";
import { RecallDialog } from "./recall-dialog";
import { StationTabs } from "./station-tabs";
import { TicketCard, type HeldCourseView } from "./ticket-card";
import { useBoardPrefs } from "./use-board-prefs";
import { isUnprinted } from "@/lib/restaurant/restaurant-values";
import { UnprintedTickets } from "../unprinted-tickets";

/** The board is read whole again this often, beside the change counter: a missed change, and a change in Settings, are mended within a minute. */
const SAFETY_READ_MS = 60_000;
/** How often the cards' waits are brought up to date. */
const CLOCK_MS = 15_000;
const STATION_KEY = (branchId: string) => `posify.kitchen.station.${branchId}`;
const SOUND_KEY = "posify.kitchen.sound";
/** CG-36 (D-467): whether this screen notifies when it is in the background, per device. */
const NOTIFY_KEY = "posify.kitchen.notify";

/** CG-10 (D-460): one key per re-fire until it is answered (the server answers the same key with that re-fire). */
function newRefireKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? `refire-${crypto.randomUUID()}` : `refire-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

/** POS-032: "Clear them" serves this many stale tickets at a time: the server answers one ticket per call. */
const CLEAR_BATCH = 5;

type BoardRead = { kind: "loading" } | { kind: "ready" } | { kind: "failed"; message: string };

/**
 * RST7 (D-337): the kitchen display, a branch's kitchen tickets as they are sent (the branch's change counter, asked every
 * few seconds: D6), in three columns (new, preparing, ready), oldest first, for every station or one (the screen
 * remembers which, per device). A cook starts a ticket, marks it ready and served, or steps it back; a void ticket
 * is acknowledged. Each move is the server's (another screen's move first answers 409, and the board reads that
 * ticket again). A new ticket chimes, unless this screen's sound is off. Served tickets are brought back from the
 * recall list. The board is online only (D7): after two asks in a row with no answer it says so, and it is read whole again
 * every minute.
 *
 * CG-08, CG-10 (D-460): rush tickets stand first and stand out; a ticket is rushed or put back in its turn, its items
 * made again (a re-fire, with a reason, as a new ticket), and, on a person's board (not a paired screen), an item is
 * marked sold out at the branch from its line.
 *
 * CG-36 (D-467): its alerts. A new ticket chimes (a rush or a re-fire with a chime of its own), and a ticket still in
 * the kitchen's hands that turns overdue chimes once and pulses (lib/restaurant/kitchen-alerts.ts); the tones are made
 * in the browser (lib/restaurant/screen-sounds.ts). Sound is switched on or off per screen and remembered there; a
 * browser keeps a page silent until someone touches it, so until then the screen offers "Turn sound on". Switched on
 * per screen too, and allowed by the browser, a screen in the background shows a notification for the same events.
 *
 * CG-KP (D-473): a ticket that no till printed for its printer a minute after it was fired is marked: on its card where
 * the screen draws it (a station with a screen and a printer), and over the board for a printer-only station (its
 * tickets are paper only), with its number, station and table. The board hears every station's events for that.
 *
 * CG-47 (D-500): with Settings → Restaurant's accept step on (the kitchen set-up's `kitchenAccept`), a new ticket is
 * accepted first and stays in the New column said "Accepted"; a tab's later courses held back at a station show greyed
 * under its newest ticket there, read with the board and again whenever it is read.
 *
 * In this app a paired screen is held to its own branch by its cookie (the kitchen routes), and the board's reads come
 * after the change counter moves (hooks/use-branch-changes.ts), not from a pushed event: a ticket that is new on the
 * board since the last read chimes, once for the read.
 */
export function KitchenDisplay({
  branches,
  branch,
  setup,
  extraActions = null,
  paired = false,
  subtitle = null,
  onPairingEnded,
}: {
  branches: readonly BranchChoice[];
  branch: BranchChoice | null;
  setup: KitchenSetup | null;
  /** RST13 (RG-11, D-371): the back office's "Pair a screen", for a manager; none on a paired screen. */
  extraActions?: ReactNode;
  /** CG-08 (D-460): a paired kitchen screen (no one signed in) marks nothing sold out: a person does (D-411). */
  paired?: boolean;
  /** UI spec 5.2: a paired screen is bound to one branch at pairing and says which, in small text under the title. */
  subtitle?: string | null;
  /** A paired screen the server no longer answers for (revoked, unpaired elsewhere): the screen goes back to asking for a code. */
  onPairingEnded?: () => void;
}) {
  const tr = useTranslations("restaurant.refire");
  const tm = useTranslations("restaurant.menu");
  const t = useTranslations("restaurant.kitchen");
  const hydrated = useHydrated();
  const { column: chosenColumn, density, chooseColumn, chooseDensity } = useBoardPrefs();
  const branchId = branch?.id ?? null;
  // The branch's set-up as the page read it, then as each read of the board brings it again: Late after, the accept step, the stations and the time zone follow a change in Settings without a reload.
  const [fresh, setFresh] = useState<KitchenSetup | null>(null);
  const setupNow = fresh ?? setup;
  const switchedOn = useMemo(() => (setupNow ? setupNow.stations.filter((station) => station.isActive) : []), [setupNow]);
  // RST9 (RG-12, D-375): a printer-only station's tickets are paper only: no board, chip or recall here.
  const stations = useMemo(() => displayStations(switchedOn), [switchedOn]);
  const shown = useMemo(() => new Set(stations.map((station) => station.id)), [stations]);
  const stationNames = useMemo(() => new Map(stations.map((station) => [station.id, station.name])), [stations]);
  const stationsById = useMemo(() => new Map(stations.map((station) => [station.id, station])), [stations]);
  // CG-KP (D-473): every switched-on station's name, for the tickets not printed at a printer-only one.
  const allStationNames = useMemo(() => new Map(switchedOn.map((station) => [station.id, station.name])), [switchedOn]);

  // The station this screen shows (null: every station), and whether it chimes: chosen here, else remembered.
  const [chosenStation, setChosenStation] = useState<string | null | undefined>(undefined);
  const rememberedStation = hydrated && branchId ? stored(STATION_KEY(branchId)) : null;
  const stationId = chosenStation !== undefined ? chosenStation : rememberedStation && stationNames.has(rememberedStation) ? rememberedStation : null;
  const chooseStation = (id: string | null) => {
    setChosenStation(id);
    if (branchId) store(STATION_KEY(branchId), id ?? "");
  };
  const [chosenSound, setChosenSound] = useState<boolean | undefined>(undefined);
  const sound = chosenSound ?? (hydrated ? stored(SOUND_KEY) !== "off" : true);
  const toggleSound = () => {
    setChosenSound(!sound);
    store(SOUND_KEY, sound ? "off" : "on");
  };
  // CG-36 (D-467): the chimes' state (locked until a tap), and background notices, per device.
  const soundState = useScreenSound(sound);
  const [chosenNotify, setChosenNotify] = useState<boolean | undefined>(undefined);
  const noticesAllowed = hydrated && noticePermission() === "granted";
  const notify = (chosenNotify ?? (hydrated ? stored(NOTIFY_KEY) === "on" : false)) && noticesAllowed;
  const noticesOffered = hydrated && noticePermission() !== "unsupported";
  const toggleNotify = async () => {
    if (notify) {
      setChosenNotify(false);
      store(NOTIFY_KEY, "off");
      return;
    }
    const permission = await askNoticePermission();
    const on = permission === "granted";
    setChosenNotify(on);
    store(NOTIFY_KEY, on ? "on" : "off");
    if (!on) toast.warning(t("alerts.noticesBlocked"));
  };

  const [tickets, setTickets] = useState<KitchenTicket[]>([]);
  // CG-47 (D-500): the accept step, and the courses held back.
  const accept = setupNow?.kitchenAccept === true;
  const [held, setHeld] = useState<HeldCourseView[]>([]);
  const [read, setRead] = useState<BoardRead>({ kind: "loading" });
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<ReadonlySet<string>>(() => new Set());
  const [recallOpen, setRecallOpen] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearAsk, setClearAsk] = useState<readonly KitchenTicket[] | null>(null);
  // A polite line for a screen reader or a silent screen: the newest ticket's number and label.
  const [announcement, setAnnouncement] = useState("");
  // The business's zone, from the server, so a tablet left in another zone still reads today's business day by the branch's clock.
  const timeZone = setupNow?.timeZone ?? "UTC";
  // CG-08, CG-10 (D-460): the ticket being re-fired (with its request key until answered), the item asked to mark sold out.
  const [refiring, setRefiring] = useState<{ ticket: KitchenTicket; key: string } | null>(null);
  const [soldOutAsk, setSoldOutAsk] = useState<{ ticket: KitchenTicket; line: KitchenTicket["lines"][number] } | null>(null);
  const { isFullscreen, toggleFullscreen } = useFullscreen();
  // The tickets the last read held: a ticket not among them that is waiting now is new. Null until the first read (nothing chimes for the board as it opens).
  const known = useRef<Set<string> | null>(null);

  // What the stream's handler reads without opening the stream again.
  const listening = useRef({ stationId, sound, shown, notify, t });
  useEffect(() => {
    listening.current = { stationId, sound, shown, notify, t };
  }, [stationId, sound, shown, notify, t]);

  const loadHeld = useCallback(async () => {
    if (!branchId) return;
    // A read that fails leaves the held courses as they were: the tickets are what the kitchen makes.
    setHeld(await readHeldCourses(branchId).catch(() => []));
  }, [branchId]);

  /** CG-36 (D-467): the tickets new on the board since the last read, those this screen shows: one chime for them (a rush or a re-fire chimes its own way), a line for a screen reader, and in the background a notification when asked for. */
  const announceNew = useCallback((added: readonly KitchenTicket[]) => {
    const heard = listening.current;
    const shownNow = added.filter((ticket) => concernsBoard(ticket, heard.stationId, heard.shown));
    if (shownNow.length === 0) return;
    const newest = shownNow[shownNow.length - 1]!;
    setAnnouncement(`${heard.t("alerts.newTicket", { number: String(newest.number) })} ${newest.label}`.trim());
    if (heard.sound) playScreenChime(shownNow.some((ticket) => chimeOfNewTicket(ticket) === "urgent") ? "urgent" : "ticket");
    if (heard.notify) for (const ticket of shownNow) showBackgroundNotice(heard.t("alerts.newTicket", { number: String(ticket.number) }), ticket.label, `kitchen-${ticket.id}`);
  }, []);

  // Reads of the board can overlap (a change, then the minute's read, then another change): the latest one wins. An older
  // read is abandoned when a newer one starts, and an answer that comes late from one is dropped, so it can neither put
  // the board back nor change what counts as already seen (and chime for a ticket twice).
  const reads = useRef<{ latest: number; abort: AbortController | null }>({ latest: 0, abort: null });
  useEffect(() => {
    const current = reads.current;
    return () => current.abort?.abort();
  }, [branchId]);

  const load = useCallback(async () => {
    if (!branchId) return;
    const mine = (reads.current.latest += 1);
    reads.current.abort?.abort();
    const controller = new AbortController();
    reads.current.abort = controller;
    // A read that gets no answer is given up, as the change watch's ask is, and says so instead of leaving the board unread.
    const giveUp = window.setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
    try {
      const board = await readBoard(branchId, controller.signal);
      if (mine !== reads.current.latest) return;
      const before = known.current;
      known.current = new Set(board.map((ticket) => ticket.id));
      setTickets(board);
      setRead({ kind: "ready" });
      if (before) announceNew(newTicketsOf(before, board));
      void loadHeld();
      // A set-up that cannot be read leaves the last one: the tickets are what the kitchen makes.
      void readSetup(branchId)
        .then((fresh) => mine === reads.current.latest && setFresh(fresh))
        .catch(() => undefined);
    } catch (error) {
      if (mine !== reads.current.latest) return;
      // Given up (the timeout) or refused: the screen says so in its own words, not the browser's "aborted".
      setRead({ kind: "failed", message: controller.signal.aborted ? t("unreachable") : describeApiError(error, t("unreachable")) });
    } finally {
      window.clearTimeout(giveUp);
    }
  }, [announceNew, branchId, loadHeld, t]);

  const refresh = useCallback(
    async (id: string) => {
      try {
        const ticket = await readTicket(id);
        setTickets((current) => withTicket(current, ticket));
      } catch {
        await load();
      }
    },
    [load],
  );

  // D6: the first read comes with the first answer of the change counter, then one read per change; the minute's read beside it mends what a poll missed.
  const { live } = useBranchChanges(branchId, () => void load(), onPairingEnded);
  const notLive = !live;
  useEffect(() => {
    if (!branchId) return;
    const safety = window.setInterval(() => void load(), SAFETY_READ_MS);
    return () => window.clearInterval(safety);
  }, [branchId, load]);

  useEffect(() => {
    const clock = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(clock);
  }, []);

  /** Moves a ticket for every screen; answers whether it moved. */
  const move = useCallback(
    async (ticket: KitchenTicket, step: BoardMove): Promise<boolean> => {
      setBusy((current) => new Set(current).add(ticket.id));
      try {
        const moved = await moveTicket(ticket.id, step);
        known.current?.add(moved.id);
        setTickets((all) => withTicket(all, moved));
        return true;
      } catch (error) {
        if (isMovedElsewhere(error)) {
          toast.warning(t("movedElsewhere", { number: ticket.number }));
          await refresh(ticket.id);
        } else {
          toast.error(t("moveFailed", { message: describeApiError(error, t("unreachable")) }));
        }
        return false;
      } finally {
        setBusy((current) => {
          const next = new Set(current);
          next.delete(ticket.id);
          return next;
        });
      }
    },
    [refresh, t],
  );

  /** RST11 (RG-09, D-374): one item tapped ready or back to new; another screen's move first reads the ticket again. */
  const markItem = useCallback(
    async (ticket: KitchenTicket, itemId: string, status: "ready" | "new") => {
      setBusy((current) => new Set(current).add(ticket.id));
      try {
        const moved = await moveItem(ticket.id, itemId, status);
        setTickets((current) => withTicket(current, moved));
      } catch (error) {
        if (isMovedElsewhere(error)) {
          toast.warning(t("movedElsewhere", { number: ticket.number }));
          await refresh(ticket.id);
        } else {
          toast.error(t("moveFailed", { message: describeApiError(error, t("unreachable")) }));
        }
      } finally {
        setBusy((current) => {
          const next = new Set(current);
          next.delete(ticket.id);
          return next;
        });
      }
    },
    [refresh, t],
  );

  /** Runs a ticket's change with the ticket marked busy; another screen's move first reads it again. */
  const withBusy = useCallback(
    async (ticket: KitchenTicket, run: () => Promise<void>, failure: string) => {
      setBusy((current) => new Set(current).add(ticket.id));
      try {
        await run();
      } catch (error) {
        if (isMovedElsewhere(error)) {
          toast.warning(t("movedElsewhere", { number: ticket.number }));
          await refresh(ticket.id);
        } else toast.error(describeApiError(error, failure));
      } finally {
        setBusy((current) => {
          const next = new Set(current);
          next.delete(ticket.id);
          return next;
        });
      }
    },
    [refresh, t],
  );

  const rush = useCallback(
    (ticket: KitchenTicket, priority: "normal" | "rush") =>
      void withBusy(
        ticket,
        async () => {
          const moved = await setPriority(ticket.id, priority);
          setTickets((current) => withTicket(current, moved));
        },
        tr("rushFailed"),
      ),
    [withBusy, tr],
  );

  const refire = (choice: RefireChoice) => {
    const current = refiring;
    if (!current) return;
    void withBusy(
      current.ticket,
      async () => {
        const made = await refireTicket(current.ticket.id, { itemIds: choice.items.map((item) => item.id), reason: choice.reason, note: choice.note, priority: choice.rush ? "rush" : "normal", clientRequestId: current.key });
        for (const ticket of made) known.current?.add(ticket.id);
        setTickets((all) => made.reduce((list, ticket) => withTicket(list, ticket), all));
        toast.success(tr("done", { number: made[0]?.number ?? current.ticket.number }));
        setRefiring(null);
      },
      tr("failed"),
    );
  };

  const soldOut = () => {
    const asked = soldOutAsk;
    if (!asked?.line.productId) return;
    setSoldOutAsk(null);
    void withBusy(
      asked.ticket,
      async () => {
        await markSoldOut(asked.ticket.id, { productId: asked.line.productId!, variantId: asked.line.variantId ?? null });
        toast.success(tm("markedSoldOut", { name: asked.line.name }));
      },
      tm("markFailed"),
    );
  };

  // POS-032: what a ticket's age is read against: the branch's "Late after" and today's business day at its zone.
  const lateAfter = setupNow?.kitchenLateMinutes;
  const today = businessDay(new Date(now), timeZone);
  const waits = useMemo<WaitContext>(() => ({ limits: kitchenWaitLimits(lateAfter), today }), [lateAfter, today]);
  const visible = useMemo(() => onDisplay(tickets, shown), [tickets, shown]);
  // CG-KP (D-473): the printer-only stations' tickets no till printed (the drawn ones say it on their cards).
  const unprintedElsewhere = useMemo(() => tickets.filter((ticket) => !shown.has(ticket.stationId) && allStationNames.has(ticket.stationId) && isUnprinted(ticket, now)), [tickets, shown, allStationNames, now]);
  const board = useMemo(() => boardOf(visible, stationId), [visible, stationId]);
  // CG-47 (D-500): each tab's held courses at a station stand under its newest ticket there.
  const heldUnder = useMemo(() => {
    const newest = new Map<string, KitchenTicket>();
    for (const ticket of visible) {
      if (!ticket.tabId || ticket.kind === "void") continue;
      const key = `${ticket.tabId}:${ticket.stationId}`;
      const known = newest.get(key);
      if (!known || Date.parse(ticket.firedAt) > Date.parse(known.firedAt)) newest.set(key, ticket);
    }
    const under = new Map<string, HeldCourseView[]>();
    for (const course of held) {
      const ticket = newest.get(`${course.tabId}:${course.stationId}`);
      if (ticket) under.set(ticket.id, [...(under.get(ticket.id) ?? []), course]);
    }
    return under;
  }, [visible, held]);

  // CG-36 (D-467): a ticket of this screen's board that turns overdue while it is watched chimes once (one chime for
  // several at once) and, in the background, notifies; those already overdue when the screen opens or changes station
  // are taken as told.
  const overdueWatch = useRef<OverdueWatch | null>(null);
  useEffect(() => {
    if (read.kind !== "ready") return;
    const { watch, fresh } = watchOverdue(overdueWatch.current, [...board.new, ...board.preparing], stationId, now, waits);
    overdueWatch.current = watch;
    if (fresh.length === 0) return;
    const heard = listening.current;
    if (heard.sound) playScreenChime("overdue");
    if (heard.notify) showBackgroundNotice(heard.t("alerts.overdueTitle", { count: fresh.length }), fresh.map((ticket) => `#${ticket.number} ${ticket.label}`).join(" · "), "kitchen-overdue");
  }, [board, now, read.kind, stationId, waits]);
  // A ticket left over from an earlier business day is cleared, not counted (POS-032).
  const counts = useMemo(() => {
    const byStation = new Map<string, number>();
    for (const ticket of visible) if (!isStale(ticket, now, today)) byStation.set(ticket.stationId, (byStation.get(ticket.stationId) ?? 0) + 1);
    return byStation;
  }, [visible, now, today]);
  const columnCounts = useMemo(
    () => ({ new: board.new.filter((ticket) => !isStale(ticket, now, today)).length, preparing: board.preparing.filter((ticket) => !isStale(ticket, now, today)).length, ready: board.ready.filter((ticket) => !isStale(ticket, now, today)).length }),
    [board, now, today],
  );
  const totalToday = useMemo(() => [...counts.values()].reduce((sum, count) => sum + count, 0), [counts]);

  /**
   * POS-032: "Clear them", once confirmed: the tickets of earlier days are marked served, a few at a time. A ticket another
   * screen already moved (409) is read again and the clearing goes on; any other failure stops it with one message, not one
   * per ticket. Recall brings back only yesterday's and today's tickets, which the confirmation says.
   */
  const clearStale = useCallback(
    async (old: readonly KitchenTicket[]) => {
      setClearing(true);
      try {
        for (let at = 0; at < old.length; at += CLEAR_BATCH) {
          const answers = await Promise.allSettled(old.slice(at, at + CLEAR_BATCH).map((ticket) => moveTicket(ticket.id, { to: "served", action: "served" })));
          let failure: unknown = null;
          answers.forEach((answer, index) => {
            const ticket = old[at + index]!;
            if (answer.status === "fulfilled") setTickets((current) => withTicket(current, answer.value));
            else if (isMovedElsewhere(answer.reason)) void refresh(ticket.id);
            else failure ??= answer.reason;
          });
          if (failure) {
            toast.error(t("stale.failed", { message: describeApiError(failure, t("unreachable")) }));
            return;
          }
        }
      } finally {
        setClearing(false);
      }
    },
    [refresh, t],
  );

  const showBoard = Boolean(branch && stations.length > 0);
  const toolbar = branch ? (
    <KitchenToolbar
      live={live}
      hydrated={hydrated}
      sound={sound}
      soundLocked={soundState === "locked"}
      onSound={toggleSound}
      onUnlockSound={() => void unlockScreenSound()}
      notices={notify}
      noticesOffered={noticesOffered}
      onNotices={() => void toggleNotify()}
      density={density}
      onDensity={chooseDensity}
      fullscreen={isFullscreen}
      onFullscreen={() => void toggleFullscreen()}
      onRecall={() => setRecallOpen(true)}
      extraActions={extraActions}
    />
  ) : null;

  return (
    // RST9 (RG-16, D-375): on a wide screen the board fills what its bar and the shell's strips leave, and each column scrolls
    // inside it; narrow, the columns show one at a time and the page scrolls. POS-032: the page runs edge to edge (it takes
    // back the padding of the shell's page; a paired screen has none).
    <div
      className={cn(
        "flex min-h-0 flex-col bg-card text-foreground",
        paired ? "flex-1" : "-m-6 lg:h-[calc(100dvh-var(--dashboard-header-height,4rem))]",
      )}
      data-kitchen-display=""
      data-kitchen-density={density}
    >
      <header className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1.5 lg:flex-nowrap">
        <div className="min-w-0">
          <p role="heading" aria-level={1} className="truncate text-title-2 text-foreground">
            {t("title")}
          </p>
          {subtitle ? (
            <p className="truncate text-caption text-ink-3" title={subtitle} data-kitchen-subtitle="">
              {subtitle}
            </p>
          ) : null}
        </div>
        {/* UI spec S2: with several branches and none chosen ("All my branches") the picker is the way on. */}
        {branches.length > 1 ? (
          <div className="max-lg:order-last max-lg:basis-full">
            <BranchPicker branches={branches} branch={branch} className="data-[size=default]:h-11 max-lg:w-full" />
          </div>
        ) : null}
        {showBoard ? (
          <div className="min-w-0 max-lg:order-last max-lg:basis-full lg:ms-2 lg:flex-1">
            <StationTabs stations={stations} counts={counts} total={totalToday} value={stationId} onValueChange={chooseStation} />
          </div>
        ) : null}
        <div className="ms-auto shrink-0">{toolbar}</div>
      </header>
      {notLive && showBoard ? (
        <p role="status" className="mx-3 mb-2 flex shrink-0 items-center gap-2 rounded-control bg-status-warning-soft px-3 py-2 text-body font-medium text-status-warning-ink" data-kitchen-not-live="">
          <WifiOff className="size-4 shrink-0" aria-hidden />
          {t("notLive")}
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1 flex-col gap-2 px-3 pb-3">
        {!branch ? <NoBranch choose={branches.length > 1} /> : null}
        {branch && setupNow && stations.length === 0 ? (
          <div className="rounded-card border border-border bg-card" data-kitchen-no-stations="">
            <EmptyState kind="empty" icon={<Monitor />} size="sm" title={switchedOn.length > 0 ? t("printerOnly") : t("noStations")} />
          </div>
        ) : null}
        {read.kind === "failed" ? <ReadRefused message={t("readFailed", { message: read.message })} /> : null}
        <UnprintedTickets tickets={unprintedElsewhere} stationNames={allStationNames} now={now} />
        {showBoard ? (
          <>
            <ColumnSwitch value={chosenColumn} counts={columnCounts} onValueChange={chooseColumn} />
            <div className={cn("grid min-h-0 flex-1 content-start gap-3 lg:content-stretch", BOARD_LANES[density])} aria-busy={read.kind === "loading"}>
              {BOARD_COLUMNS.map((column) => (
                <BoardColumn
                  key={column}
                  column={column}
                  tickets={board[column]}
                  now={now}
                  waits={waits}
                  loading={read.kind === "loading"}
                  selected={chosenColumn === column}
                  density={density}
                  clearing={clearing}
                  onClearStale={(old) => setClearAsk(old)}
                  renderTicket={(ticket) => (
                    <TicketCard
                      key={ticket.id}
                      accept={accept}
                      heldCourses={heldUnder.get(ticket.id) ?? []}
                      ticket={ticket}
                      now={now}
                      waits={waits}
                      density={density}
                      station={stationId === null ? (stationsById.get(ticket.stationId) ?? null) : null}
                      busy={busy.has(ticket.id)}
                      onMove={(each, step) => void move(each, step)}
                      onItem={(each, itemId, status) => void markItem(each, itemId, status)}
                      onRush={rush}
                      onRefire={(each) => setRefiring({ ticket: each, key: newRefireKey() })}
                      onSoldOut={paired ? undefined : (each, line) => setSoldOutAsk({ ticket: each, line })}
                    />
                  )}
                />
              ))}
            </div>
          </>
        ) : null}
      </div>
      {refiring ? (
        <RefireDialog
          key={refiring.key}
          open
          title={tr("title", { number: refiring.ticket.number, label: refiring.ticket.label })}
          items={refiring.ticket.lines.filter((line) => line.status !== "void").map((line) => ({ id: line.id, name: line.name, qty: Number(line.qty) }))}
          defaultRush={refiring.ticket.priority === "rush"}
          busy={busy.has(refiring.ticket.id)}
          onCancel={() => setRefiring(null)}
          onConfirm={refire}
        />
      ) : null}
      <div role="status" aria-live="polite" className="sr-only" data-kitchen-announcement="">
        {announcement}
      </div>
      <ConfirmDialog
        open={clearAsk !== null}
        onOpenChange={(open) => !open && setClearAsk(null)}
        onConfirm={() => {
          const old = clearAsk;
          setClearAsk(null);
          if (old) void clearStale(old);
        }}
        type="warning"
        title={t("stale.confirmTitle", { count: clearAsk?.length ?? 0 })}
        description={t("stale.confirmBody")}
        confirmText={t("stale.clear")}
        cancelText={tm("cancel")}
      />
      <ConfirmDialog
        open={soldOutAsk !== null}
        onOpenChange={(open) => !open && setSoldOutAsk(null)}
        onConfirm={soldOut}
        type="warning"
        title={tm("soldOutTitle", { name: soldOutAsk?.line.name ?? "" })}
        description={tm("soldOutDescription")}
        confirmText={tm("markSoldOutConfirm")}
        cancelText={tm("cancel")}
      />
      {branch ? <RecallDialog open={recallOpen} onOpenChange={setRecallOpen} branchId={branch.id} stationId={stationId} shown={shown} timeZone={timeZone} busy={busy} onRecall={move} /> : null}
    </div>
  );
}
