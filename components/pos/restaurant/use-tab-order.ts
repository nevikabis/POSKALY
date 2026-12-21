"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "@/components/ui/toast-notification";
import { ApiClientError, describeRefusal } from "@/lib/api/client";
import { approvalRefusalOf, type ManagerApproval } from "@/components/pos/manager-approval";
import type { POSCartItem } from "@/lib/pos/pos-types";
import { readRound, writeRound } from "@/lib/pos/restaurant/round-memory";
import { heldToSend, liveLines, roundLess, roundLinesOf, roundTaken, sendCount, takenBack, type RoundTaken, type TabOrderPhase, type TillTab } from "@/lib/pos/restaurant/tab-order";
import type { ContractBody, restaurantTabsAddContract } from "@/lib/restaurant/contracts";
import { restaurantApi, tabOwnerOfRefusal, takeOverAtTill } from "@/lib/restaurant/restaurant-client";

/** A write's key: the server answers the first answer to a key again and does nothing twice. */
function requestKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `tab-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/**
 * One add as it was sent: its key, the tab's version it was sent at, and the items it carried. Kept while its answer is not
 * known (the line dropped, a 5xx): it may have landed, so the same request settles it before anything else is added. A
 * refusal of the only try ever made is an answer: nothing landed, and the attempt is forgotten.
 */
interface AddAttempt {
  tabId: string;
  key: string;
  version: number;
  lines: ContractBody<typeof restaurantTabsAddContract>["lines"];
  taken: RoundTaken;
  /** A try of it ended with no answer (the line dropped, a server fault): from then on it may have landed. */
  unanswered: boolean;
}

/** Whether the server answered at all: a refusal (4xx). No answer, or a server fault, may hide a write that landed. */
function answered(error: unknown): boolean {
  return error instanceof ApiClientError && error.status < 500;
}

/**
 * Whether the server refused the write itself, so nothing is held under its key whatever went before: a tab that moved on
 * (409 CONFLICT) or a request it would not take (400, 422). Any other refusal (signed out, the wrong till, another till's
 * order, the restaurant switched off) is given before the key is looked at: it says nothing of an earlier try that went
 * unanswered.
 */
function wroteNothing(error: unknown): boolean {
  if (!(error instanceof ApiClientError)) return false;
  return (error.status === 409 && error.code === "CONFLICT") || error.status === 400 || error.status === 422;
}

/** How long the words about items already on the order stay up: long enough to read the items named. */
const TAKEN_BACK_TOAST_MS = 12_000;

/** An item to take off the order: the line, and how many of it (the whole line, or fewer). */
export interface LineRemoval {
  lineId: string;
  qty: number;
}

/**
 * What taking an item off came to: done; the server wants a colleague's approval (`error` is its refusal); it did not go (said);
 * or another write to the order was still running, so this one was not made (nothing said, nothing changed: the caller leaves
 * what it shows as it is).
 */
export type RemoveOutcome = { kind: "done" } | { kind: "approval"; error: unknown } | { kind: "failed" } | { kind: "busy" };

/** One removal as it was sent: its key, the tab's version and the items, so the same removal again is the same request. */
interface RemoveAttempt {
  tabId: string;
  version: number;
  lineId: string;
  qty: number;
  key: string;
  /** A try of it ended with no answer (the line dropped, a server fault): from then on it may have landed. */
  unanswered: boolean;
}

export interface OpenOrder {
  tab: TillTab;
  phase: TabOrderPhase;
  /** Opened from the floor's Pay: the review opens the payment at once (once). */
  payOnOpen: boolean;
}

export interface TabOrderState {
  order: OpenOrder | null;
  /** This round's new items: the counter's cart while the order is open, kept here until they are on the order. */
  round: POSCartItem[];
  setRound: React.Dispatch<React.SetStateAction<POSCartItem[]>>;
  sending: boolean;
  open: (tab: TillTab, intent: "add" | "review" | "checkout") => void;
  setPhase: (phase: TabOrderPhase) => void;
  /** Sends this round's items and the order's items not yet sent to the kitchen; true when they went. */
  send: () => Promise<boolean>;
  /** Puts this round's items on the order without sending them (the table then reads "Not sent yet"); true when they were kept. */
  keep: () => Promise<boolean>;
  /**
   * Takes an item, or some of it, off the order (RC-2). Not yet sent, it is simply void. Sent, it takes a reason and the right
   * to void or a colleague's PIN (`approval`); without either the outcome is `approval` and the caller asks for one. The write
   * carries the tab's version and a key (the same removal again is the same request); a tab that moved on is read again.
   */
  removeLine: (removal: LineRemoval, extra?: { reason: string | null; approval: ManagerApproval | null }) => Promise<RemoveOutcome>;
  /**
   * Settles an add whose answer never came, for the cashier leaving the order with nothing left to add: true when it is fine to
   * leave. False when the add had landed with items the cashier took back (they are on the order, not sent: said, and the
   * review is shown), or when it could not be settled (said).
   */
  settle: () => Promise<boolean>;
  /**
   * Reads the order again (after another till changed it, or a refused payment); false when it could not be read (said
   * in a toast), so a screen waiting on the fresh order can offer to try again.
   */
  reload: () => Promise<boolean>;
  payStarted: () => void;
  /** Leaves the order (paid, back to the floor, or closed elsewhere): this round is dropped, so keep or send it first. */
  close: () => void;
  /**
   * Another till owns the order: set once a write from this one was refused for it (409 TAB_OWNED_ELSEWHERE), with that
   * till's register when the server named it. Null otherwise, and again once it is taken over or the offer is put away.
   */
  owner: { registerId: string | null } | null;
  /** A write made outside this hook (the payment) was refused for the order's owner. */
  ownedElsewhere: (ownerRegisterId: string | null) => void;
  /** Takes the order over to this till; true once it is this till's. Who may is the server's rule (`takeOverTab`). */
  takeOver: () => Promise<boolean>;
  /** Puts the take-over offer away; the order stays the other till's. */
  dismissOwner: () => void;
}

/**
 * W5-T1 ("Add items on the same till"): the order the till is working on, at the workspace, so the counter's own parts (its
 * grid, rail, cart and payment) serve a table's order as they serve a sale. The round's items are the cart; Send to kitchen
 * adds them to the tab (`POST /tabs/:id/lines`) and then sends (`/send`), two writes that each stand alone:
 *
 * - Once the add is answered its items are the order's: the tab is updated and they leave the round before the send, so a
 *   send that fails is tried again as a send alone and adds nothing twice.
 * - An add is one request under one key (`AddAttempt`). While its answer is unknown the same request, key and items, goes
 *   again before anything new: the server answers the first answer to that key, so its items land once, and what was
 *   added to the round meanwhile goes in an add of its own under a new key (never dropped behind a replayed answer).
 *   When the cashier took some of it back meanwhile (an item removed, cut to fewer, or its note changed) it is not written
 *   afresh: the tab is read, and the same key is sent only once the tab has moved, when it can replay an add that landed
 *   but can no longer land one. An add that did land holds what was taken back, so the write stops there: the cashier is
 *   told which items are on the order, and nothing more is added or sent to the kitchen until they press again.
 * - A send's key belongs to the tab's version it was sent at: the same send again replays, a tab that has moved on since
 *   (more items, another till) is a new send.
 *
 * The order's read, an add and a send each give up after a time limit (`TILL_ORDER_TIMEOUT_MS`, lib/restaurant/
 * restaurant-client.ts): a server that never answers ends Send's busy state like any request that got no answer, and an
 * add that gave up is settled under its own key as above.
 *
 * Taking an item off the order (`removeLine`, RC-2) is a third write of its own, under the tab's version and a key of its own.
 * Leaving with nothing left to add settles an add still in doubt (`settle`): if it landed, what it put on the order is shown
 * (never left not sent unseen).
 *
 * The order then stays open on the same till for the next round. A tab another till changed meanwhile (409) is read again
 * and the round is kept for the next try (ui-spec S5). A tab another till owns (409 TAB_OWNED_ELSEWHERE) is offered to be
 * taken over (`owner`, `takeOver`): the round is kept, and once the order is this till's the same Send goes through.
 */
export function useTabOrder({ registerId }: { registerId: string | null }): TabOrderState {
  const t = useTranslations("restaurant.till.order");
  const format = useFormatter();
  const [order, setOrder] = useState<OpenOrder | null>(null);
  const [round, setRound] = useState<POSCartItem[]>([]);
  const [sending, setSending] = useState(false);
  const [owner, setOwner] = useState<{ registerId: string | null } | null>(null);
  // One write to the order at a time: a second tap while one runs does nothing (the state alone lags a render behind).
  const writing = useRef(false);
  const addInDoubt = useRef<AddAttempt | null>(null);
  const sendKey = useRef<{ tabId: string; version: number; key: string } | null>(null);
  const removeAttempt = useRef<RemoveAttempt | null>(null);
  const orderRef = useRef<OpenOrder | null>(null);
  useEffect(() => {
    orderRef.current = order;
  }, [order]);

  const forgetWrites = useCallback(() => {
    addInDoubt.current = null;
    sendKey.current = null;
    removeAttempt.current = null;
  }, []);

  const open = useCallback(
    (tab: TillTab, intent: "add" | "review" | "checkout") => {
      const empty = liveLines(tab).length === 0;
      // rst-t1: items tapped but not sent before a reload come back with the table.
      const kept = readRound(registerId, tab.id);
      setOrder({ tab, phase: intent === "add" || empty || kept.length > 0 ? "add" : "review", payOnOpen: intent === "checkout" && !empty && kept.length === 0 });
      setRound(kept);
      setOwner(null);
      forgetWrites();
    },
    [forgetWrites, registerId],
  );

  // rst-t1: the round as it stands, kept in this browser until it is sent, kept on the order or discarded.
  const roundTabId = order?.tab.id ?? null;
  useEffect(() => {
    if (roundTabId) writeRound(registerId, roundTabId, round);
  }, [registerId, roundTabId, round]);

  const setPhase = useCallback((phase: TabOrderPhase) => setOrder((current) => (current ? { ...current, phase, payOnOpen: false } : current)), []);
  const payStarted = useCallback(() => setOrder((current) => (current ? { ...current, payOnOpen: false } : current)), []);
  const close = useCallback(() => {
    if (orderRef.current) writeRound(registerId, orderRef.current.tab.id, []);
    setOrder(null);
    setRound([]);
    setOwner(null);
    forgetWrites();
  }, [forgetWrites, registerId]);

  const setTab = useCallback((tab: TillTab) => setOrder((current) => (current && current.tab.id === tab.id ? { ...current, tab } : current)), []);

  /** Reads the order again: the tab as it stands, or why not (closed elsewhere, so left; or it could not be read, said in a toast). */
  const readOrder = useCallback(async (): Promise<{ kind: "read"; tab: TillTab } | { kind: "closed" } | { kind: "failed" }> => {
    const current = orderRef.current;
    if (!current) return { kind: "closed" };
    try {
      const fresh = await restaurantApi.tabOrder(current.tab.id);
      if (fresh.status !== "open") {
        toast.warning(t("closedElsewhere", { label: fresh.label }));
        close();
        return { kind: "closed" };
      }
      setTab(fresh);
      return { kind: "read", tab: fresh };
    } catch (error) {
      toast.error(describeRefusal(error, t("readFailed")));
      return { kind: "failed" };
    }
  }, [close, setTab, t]);

  const reload = useCallback(async (): Promise<boolean> => (await readOrder()).kind !== "failed", [readOrder]);

  /**
   * The tab a write's answer leaves the view at. A write sent again under its key is answered with the first answer: the tab as
   * it was then, which another till's writes since may have left behind. After one the order is read again, so the view (and the
   * version the next write claims) is the server's. A read that fails is said, and the answer stands (the next write that finds
   * the tab moved reads it then).
   */
  const afterReplay = useCallback(
    async (answer: TillTab, replayed: boolean): Promise<TillTab> => {
      if (!replayed) return answer;
      const read = await readOrder();
      return read.kind === "read" ? read.tab : answer;
    },
    [readOrder],
  );

  /**
   * A write that did not go through. A tab another till moved on is read again (its round kept). A refusal is said in the
   * server's words; no answer at all, or a server fault, in the till's own (`unanswered`), which say where the items are.
   */
  const refused = useCallback(
    async (error: unknown, unanswered: string) => {
      if (error instanceof ApiClientError && error.status === 409 && error.code === "CONFLICT") {
        toast.error(t("changedElsewhere"));
        await reload();
        return;
      }
      // Another till owns the order: the offer to take it over says so (the round is kept for after).
      const owned = tabOwnerOfRefusal(error);
      if (owned) return setOwner(owned);
      toast.error(describeRefusal(error, unanswered));
    },
    [reload, t],
  );

  /** One add, sent: answered, its items are the order's and leave the round (what was added meanwhile stays). */
  const addOnce = useCallback(
    async (attempt: AddAttempt, till: string): Promise<TillTab> => {
      addInDoubt.current = attempt;
      // An earlier try went unanswered: this one may be answered with that try's answer (the tab as it was then).
      const replayed = attempt.unanswered;
      try {
        const answer = await restaurantApi.addTabLines(attempt.tabId, { version: attempt.version, lines: attempt.lines, clientRequestId: attempt.key }, till);
        addInDoubt.current = null;
        setTab(answer);
        setRound((now) => roundLess(now, attempt.taken));
        return await afterReplay(answer, replayed);
      } catch (error) {
        // Refused and never left unanswered: the server wrote nothing under this key, so the next add is a new one. Once a
        // try went unanswered only a refusal of the write itself (`wroteNothing`) says it never landed.
        if (!answered(error)) attempt.unanswered = true;
        else if (!attempt.unanswered || wroteNothing(error)) addInDoubt.current = null;
        throw error;
      }
    },
    [afterReplay, setTab],
  );

  /**
   * An add whose answer never came, settled before anything new is added: the tab as it then stands, what of the round is
   * still to add, and (`unwanted`) the items it put on the order that the cashier has taken back since.
   */
  const settleDoubt = useCallback(
    async (doubt: AddAttempt, items: readonly POSCartItem[], till: string): Promise<{ tab: TillTab; rest: readonly POSCartItem[]; unwanted: RoundTaken }> => {
      const back = takenBack(items, doubt.taken);
      // Nothing of it was taken back: the same request again lands it once, whether or not it landed before.
      if (back.length === 0) return { tab: await addOnce(doubt, till), rest: roundLess(items, doubt.taken), unwanted: [] };
      const fresh = await restaurantApi.tabOrder(doubt.tabId);
      setTab(fresh);
      if (fresh.version !== doubt.version) {
        // The tab moved: this add, or another till. At the old version the same key can only replay an add that landed,
        // and one that landed carried what was taken back since: those items are on the order.
        try {
          return { tab: await addOnce(doubt, till), rest: roundLess(items, doubt.taken), unwanted: back };
        } catch (error) {
          if (!wroteNothing(error)) throw error;
        }
      }
      // It never landed, and part of it is no longer wanted: the round as it now stands is what is added.
      addInDoubt.current = null;
      return { tab: fresh, rest: items, unwanted: [] };
    },
    [addOnce, setTab],
  );

  /**
   * This round onto the tab (no send): the tab as it then stands. `unwanted`: an earlier add turned out to have landed with
   * items taken back since. They are on the order now, so nothing more is written: the caller says so and stops.
   */
  const addRound = useCallback(
    async (current: OpenOrder, items: readonly POSCartItem[], till: string): Promise<{ tab: TillTab; unwanted: RoundTaken }> => {
      const doubt = addInDoubt.current?.tabId === current.tab.id ? addInDoubt.current : null;
      const { tab, rest, unwanted } = doubt ? await settleDoubt(doubt, items, till) : { tab: current.tab, rest: items, unwanted: [] };
      if (unwanted.length > 0 || rest.length === 0) return { tab, unwanted };
      return { tab: await addOnce({ tabId: tab.id, key: requestKey(), version: tab.version, lines: roundLinesOf(rest), taken: roundTaken(rest), unanswered: false }, till), unwanted: [] };
    },
    [addOnce, settleDoubt],
  );

  /** Says which items an earlier try had already put on the order, as they went then (with the note they carried). */
  const sayUnwanted = useCallback(
    (unwanted: RoundTaken, when: "send" | "leave" = "send") => {
      const items = unwanted.map((item) => {
        const quantity = format.number(item.quantity);
        return item.note ? t("takenBack.itemNoted", { quantity, name: item.name, note: item.note }) : t("takenBack.item", { quantity, name: item.name });
      });
      const list = format.list(items, { type: "conjunction" });
      // Leaving, the words say where the items are and what can be done with them (the review that follows can remove them).
      if (when === "leave") toast.warning(t("takenBack.leaveTitle"), { description: t("takenBack.leaveDescription", { items: list }), duration: TAKEN_BACK_TOAST_MS });
      else toast.warning(t("takenBack.title"), { description: t("takenBack.description", { items: list }), duration: TAKEN_BACK_TOAST_MS });
    },
    [format, t],
  );

  /** One write to the order at a time; false when one is already running. */
  const write = useCallback(async (run: () => Promise<boolean>): Promise<boolean> => {
    if (writing.current) return false;
    writing.current = true;
    setSending(true);
    try {
      return await run();
    } finally {
      writing.current = false;
      setSending(false);
    }
  }, []);

  const send = useCallback(async (): Promise<boolean> => {
    const current = orderRef.current;
    if (!current || !registerId) return false;
    if (sendCount(current.tab, round) === 0) return false;
    return write(async () => {
      let onOrder = false;
      try {
        const { tab, unwanted } = await addRound(current, round, registerId);
        // Items the cashier took back are on the order after all: nothing goes to the kitchen until they have seen them.
        if (unwanted.length > 0) {
          sayUnwanted(unwanted);
          return false;
        }
        onOrder = true;
        // Held items go only when they are all that is left, and then by name (the server's "send now").
        const lineIds = heldToSend(tab, []);
        const kept = sendKey.current;
        const key = kept && kept.tabId === tab.id && kept.version === tab.version ? kept.key : requestKey();
        sendKey.current = { tabId: tab.id, version: tab.version, key };
        const sent = await restaurantApi.sendTab(tab.id, { version: tab.version, clientRequestId: key, ...(lineIds ? { lineIds } : {}) }, registerId);
        sendKey.current = null;
        setTab(sent.tab);
        toast.success(t("sent", { label: sent.tab.label }));
        return true;
      } catch (error) {
        // Once the items are on the order a failed send has not lost them: the words say where they are.
        await refused(error, onOrder ? t("sendFailedKept") : t("sendFailed"));
        return false;
      }
    });
  }, [addRound, refused, registerId, round, sayUnwanted, setTab, t, write]);

  const keep = useCallback(async (): Promise<boolean> => {
    const current = orderRef.current;
    if (!current || !registerId) return false;
    if (round.length === 0) return true;
    return write(async () => {
      try {
        const { unwanted } = await addRound(current, round, registerId);
        // The order is not left with items on it the cashier believes they took back.
        if (unwanted.length > 0) sayUnwanted(unwanted);
        return unwanted.length === 0;
      } catch (error) {
        await refused(error, t("sendFailed"));
        return false;
      }
    });
  }, [addRound, refused, registerId, round, sayUnwanted, t, write]);

  const removeLine = useCallback(
    async (removal: LineRemoval, extra: { reason: string | null; approval: ManagerApproval | null } = { reason: null, approval: null }): Promise<RemoveOutcome> => {
      const current = orderRef.current;
      const line = current?.tab.lines.find((candidate) => candidate.id === removal.lineId);
      if (!current || !line || !registerId) return { kind: "failed" };
      const { tab } = current;
      // Stays `busy` when the write below never ran (another write to the order was still going); every path that ran sets its own.
      let outcome: RemoveOutcome = { kind: "busy" };
      await write(async () => {
        // The same removal at the same version is the same request: a lost answer is replayed, never removed twice.
        const kept = removeAttempt.current;
        const same = kept && kept.tabId === tab.id && kept.version === tab.version && kept.lineId === removal.lineId && kept.qty === removal.qty;
        const attempt: RemoveAttempt = same ? kept : { tabId: tab.id, version: tab.version, lineId: removal.lineId, qty: removal.qty, key: requestKey(), unanswered: false };
        removeAttempt.current = attempt;
        // An earlier try went unanswered: this one may be answered with that try's answer (the tab as it was then).
        const replayed = attempt.unanswered;
        try {
          const answer = await restaurantApi.voidTabLines(
            tab.id,
            { version: tab.version, lines: [{ lineId: removal.lineId, qty: removal.qty }], reason: extra.reason, ...(extra.approval ? { approval: extra.approval } : {}), clientRequestId: attempt.key },
            registerId,
          );
          removeAttempt.current = null;
          setTab(answer.tab);
          toast.success(t("remove.done", { quantity: format.number(removal.qty), name: line.name, label: answer.tab.label }));
          const latest = await afterReplay(answer.tab, replayed);
          // Nothing left on the order: back to adding items (a review of nothing has nothing to pay).
          if (liveLines(latest).length === 0) setPhase("add");
          outcome = { kind: "done" };
          return true;
        } catch (error) {
          // No answer, or a server fault: the removal may have landed, so the same request goes again.
          if (!answered(error)) attempt.unanswered = true;
          // A sent item without the right to void: the caller asks a colleague (a PIN) and sends the same removal again.
          if (approvalRefusalOf(error)) {
            outcome = { kind: "approval", error };
            return false;
          }
          outcome = { kind: "failed" };
          await refused(error, t("remove.failed"));
          return false;
        }
      });
      return outcome;
    },
    [afterReplay, format, refused, registerId, setPhase, setTab, t, write],
  );

  const settle = useCallback(async (): Promise<boolean> => {
    const current = orderRef.current;
    const doubt = addInDoubt.current;
    if (!current || !registerId || !doubt || doubt.tabId !== current.tab.id) return true;
    // Nothing is left in the round, so the add's whole item list counts as taken back: if it landed, all of it is on the order.
    return write(async () => {
      try {
        const { unwanted } = await settleDoubt(doubt, [], registerId);
        if (unwanted.length === 0) return true;
        setPhase("review");
        sayUnwanted(unwanted, "leave");
        return false;
      } catch (error) {
        await refused(error, t("settleFailed"));
        return false;
      }
    });
  }, [refused, registerId, sayUnwanted, setPhase, settleDoubt, t, write]);

  const ownedElsewhere = useCallback((ownerRegisterId: string | null) => setOwner({ registerId: ownerRegisterId }), []);
  const dismissOwner = useCallback(() => setOwner(null), []);

  const takeOver = useCallback(async (): Promise<boolean> => {
    const current = orderRef.current;
    if (!current || !registerId) return false;
    return write(async () => {
      try {
        // The tab as it stands once taken: the other till's writes since this one last read it are in it.
        const taken = await takeOverAtTill(current.tab.id, registerId);
        setTab(taken);
        setOwner(null);
        toast.success(t("owned.taken", { label: taken.label }));
        return true;
      } catch (error) {
        if (error instanceof ApiClientError && error.status === 409 && error.code === "CONFLICT") {
          // It moved again between the read and the take-over, or it is no longer open: read it (the offer stays for another try).
          toast.error(t("changedElsewhere"));
          await reload();
          return false;
        }
        toast.error(describeRefusal(error, t("owned.failed")));
        return false;
      }
    });
  }, [registerId, reload, setTab, t, write]);

  return { order, round, setRound, sending, open, setPhase, send, keep, removeLine, settle, reload, payStarted, close, owner, ownedElsewhere, takeOver, dismissOwner };
}
