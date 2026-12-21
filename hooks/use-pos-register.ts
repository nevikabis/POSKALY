"use client";

import { useCallback, useEffect, useState } from "react";
import { fetchWithManagerApproval } from "@/components/pos/manager-approval";
import type { CashCountLine } from "@/lib/pos/denominations";
import type { RegisterSessionView } from "@/lib/pos/register-session-dto";
import { enqueueOutbox, readQueued, type OutboxEntry } from "@/lib/pos/offline-db";
import { readOfflinePassFor } from "@/lib/pos/offline-pass-store";
import { newClientRequestId } from "@/lib/pos/offline-receipt";
import { addPendingClose, isPendingClose, prunePendingCloses, readPendingCloses } from "@/lib/pos/pending-close";
import type { TenderKind } from "@/lib/settings/sections/tenders";
import { useApplyOnChange } from "@/hooks/use-apply-on-change";
import { useHydrated } from "@/hooks/use-client-value";

/**
 * This register's drawer (main-app's use-pos-register, re-homed on M2's
 * Register and extended to D-E13): whether it is open, and the actions on
 * it. The open session is remembered in localStorage too, because a sale
 * taken offline still has to say which drawer its money went into.
 *
 * Offline, opening, cash events and closing are QUEUED (the outbox kinds
 * `session_open`, `session_event`, `session_close`) with the till's own keys:
 * a session opened offline is known by its open key until the replay
 * answers, and the sales taken in it carry that key (`registerSessionKey`).
 * A close taken offline carries the counted tenders; the server works out
 * the expected side at replay.
 */

const CACHE_KEY = "pos:register-session";

export interface CachedSession {
  _id: string | null;
  /** The till's open key: how an offline-opened session is named until it syncs. */
  sessionKey: string;
  number: string;
  openedAt: string;
  openingFloat: number;
  status: "open";
  /** Opened offline and not yet acknowledged by the server. */
  offline: boolean;
}

function readCache(registerId: string): CachedSession | null {
  try {
    const raw = window.localStorage.getItem(`${CACHE_KEY}:${registerId}`);
    return raw ? (JSON.parse(raw) as CachedSession) : null;
  } catch {
    return null;
  }
}

function writeCache(registerId: string, session: CachedSession | null) {
  try {
    const key = `${CACHE_KEY}:${registerId}`;
    if (session) window.localStorage.setItem(key, JSON.stringify(session));
    else window.localStorage.removeItem(key);
  } catch {
    // Storage blocked: the drawer is still known online.
  }
}

/** Shift R3: what the register's last shift left in the drawer, as the till last knew it. */
export interface CarryOverView {
  number: string;
  cashLeft: number;
  closedAt: string;
}

const CARRY_KEY = "pos:carry-over";

function readCarry(registerId: string): CarryOverView | null {
  try {
    const raw = window.localStorage.getItem(`${CARRY_KEY}:${registerId}`);
    return raw ? (JSON.parse(raw) as CarryOverView) : null;
  } catch {
    return null;
  }
}

function writeCarry(registerId: string, carry: CarryOverView | null) {
  try {
    const key = `${CARRY_KEY}:${registerId}`;
    if (carry) window.localStorage.setItem(key, JSON.stringify(carry));
    else window.localStorage.removeItem(key);
  } catch {
    // Storage blocked: the server still says it online.
  }
}

function cacheOf(view: RegisterSessionView | null): CachedSession | null {
  if (!view || view.status !== "open") return null;
  return { _id: view._id, sessionKey: view.openRequestId, number: view.number, openedAt: view.openedAt, openingFloat: view.openingFloat, status: "open", offline: false };
}

async function call(url: string, init?: RequestInit): Promise<RegisterSessionView | null> {
  return viewOf(await fetch(url, { ...init, headers: init?.body ? { "Content-Type": "application/json" } : undefined }));
}

async function viewOf(res: Response): Promise<RegisterSessionView | null> {
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.success) {
    const error = new Error(json?.message || "The register could not be updated") as Error & { status?: number; code?: string };
    error.status = res.status;
    // Shift R4: VARIANCE_APPROVAL_REQUIRED makes the close ask for a note and a PIN.
    if (typeof json?.code === "string") error.code = json.code;
    throw error;
  }
  return (json.data ?? null) as RegisterSessionView | null;
}

export interface POSRegisterState {
  /** The open drawer as last known: the server's view online, the cache offline. */
  session: CachedSession | null;
  /** The full view (with running totals) when the server has answered. */
  details: RegisterSessionView | null;
  isLoading: boolean;
  /** The reference a sale sends: the id when the server knows the session, else the till's open key. */
  sessionRef: { registerSessionId?: string; registerSessionKey?: string };
  /** A drawer closed offline whose close the server has not taken yet: no drawer opens online until it has. */
  closePending: boolean;
  /** Shift R3: what the last shift left in the drawer; the next float starts from it. Absent: nothing known. */
  carryOver?: CarryOverView | null;
  /** `count`: shift R2, the float note by note (adds up to `openingFloat`); `note`: shift R3, why it differs from what was left. */
  open:(openingFloat: number, count?: CashCountLine[] | null, note?: string) => Promise<RegisterSessionView | CachedSession | null>;
  moveCash: (kind: "in" | "out" | "no_sale", amount: number, reason: string) => Promise<RegisterSessionView | null>;
  /** `cashCount`: shift R2, the counted cash note by note (adds up to `counted.cash`); `cashLeft`: shift R3, what stays for the next shift. */
  close: (
    counted: Partial<Record<TenderKind, number>>,
    note?: string,
    cashCount?: CashCountLine[] | null,
    cashLeft?: number,
    /** Shift R4: a colleague's PIN approving a count off past the limit. */
    approval?: { userId: string; pin: string },
  ) => Promise<RegisterSessionView | null>;
  refresh: () => Promise<void>;
}

export function usePOSRegister(params: {
  registerId: string | null;
  isOffline: boolean;
  /** Report a request that reached the server, or one that did not. */
  reportReachable: () => void;
  reportUnreachable: () => void;
  /** Called after a write was queued, so the outbox count refreshes. */
  onQueued?: () => void;
}): POSRegisterState {
  const { registerId, isOffline, reportReachable, reportUnreachable, onQueued } = params;
  const [details, setDetails] = useState<RegisterSessionView | null>(null);
  const [cached, setCached] = useState<CachedSession | null>(null);
  const [answeredFor, setAnsweredFor] = useState<string | null>(null);
  const [closePending, setClosePending] = useState(false);
  const [carryOver, setCarryOver] = useState<CarryOverView | null>(null);

  const settle = useCallback((id: string, view: RegisterSessionView | null | undefined, reached: boolean) => {
    if (reached && isPendingClose(view ?? null, readPendingCloses(id))) {
      // The server has not taken this drawer's close yet: it stays closed here. A drawer
      // opened offline after it stays known; its open is sent once the close is in.
      const local = readCache(id);
      if (local?.offline) setCached(local);
      else {
        writeCache(id, null);
        setCached(null);
      }
      setDetails(null);
      setClosePending(true);
      setAnsweredFor(id);
      return;
    }
    if (reached) {
      setClosePending(readPendingCloses(id).length > 0);
      setDetails(view ?? null);
      const next = cacheOf(view ?? null);
      // A session opened offline stays known until the server has it.
      const local = readCache(id);
      if (next || !local?.offline) {
        writeCache(id, next);
        setCached(next);
      } else {
        setCached(local);
      }
    } else {
      setCached(readCache(id));
    }
    setAnsweredFor(id);
  }, []);

  const readSession = useCallback(
    async (id: string) => {
      try {
        const view = await call(`/api/pos/registers/session?registerId=${encodeURIComponent(id)}`);
        reportReachable();
        // A drawer closed offline stays closed here while its close is still queued.
        await prunePendingCloses(id, async (key) => (await readQueued(key)) !== null);
        return { view, reached: true as const };
      } catch (error) {
        const status = (error as { status?: number }).status;
        if (status === undefined) reportUnreachable();
        return { view: null, reached: status !== undefined };
      }
    },
    [reportReachable, reportUnreachable],
  );

  const refresh = useCallback(async () => {
    if (!registerId) return;
    const { view, reached } = await readSession(registerId);
    settle(registerId, view, reached);
  }, [readSession, registerId, settle]);

  const isLoading = Boolean(registerId) && !isOffline && answeredFor !== registerId;

  const hydrated = useHydrated();
  useApplyOnChange([registerId, hydrated], () => {
    if (hydrated && registerId) {
      setCached(readCache(registerId));
      setClosePending(readPendingCloses(registerId).length > 0);
      setCarryOver(readCarry(registerId));
    }
  });

  useEffect(() => {
    if (!registerId || isOffline) return;
    let live = true;
    void readSession(registerId).then(({ view, reached }) => {
      if (live) settle(registerId, view, reached);
    });
    return () => {
      live = false;
    };
  }, [registerId, isOffline, readSession, settle]);

  const apply = useCallback(
    (view: RegisterSessionView | null) => {
      if (!registerId) return view;
      setDetails(view);
      const next = cacheOf(view);
      writeCache(registerId, next);
      setCached(next);
      return view;
    },
    [registerId],
  );

  const session = details && details.status === "open" ? (cacheOf(details) ?? cached) : cached;
  const sessionRef = session?._id ? { registerSessionId: session._id } : session ? { registerSessionKey: session.sessionKey } : {};
  const pathRef = session?._id ?? session?.sessionKey ?? null;

  // Shift R3: with no drawer open, ask what the last one left. Not while this till's own offline
  // close is still queued: the server's answer would be the shift before it.
  const hasSession = Boolean(session);
  useEffect(() => {
    if (!registerId || isOffline || hasSession || closePending) return;
    let live = true;
    void fetch(`/api/pos/registers/session/carry-over?registerId=${encodeURIComponent(registerId)}`)
      .then((res) => res.json())
      .then((json: { success?: boolean; data?: CarryOverView | null } | null) => {
        if (!live || !json?.success) return;
        const next = json.data ? { number: json.data.number, cashLeft: json.data.cashLeft, closedAt: json.data.closedAt } : null;
        writeCarry(registerId, next);
        setCarryOver(next);
      })
      .catch(() => {
        // Offline or refused: the last carry-over this till knew stands.
      });
    return () => {
      live = false;
    };
  }, [registerId, isOffline, hasSession, closePending]);

  const queue = useCallback(
    async (entry: OutboxEntry) => {
      await enqueueOutbox(entry);
      onQueued?.();
    },
    [onQueued],
  );

  const open = useCallback(
    async (openingFloat: number, count?: CashCountLine[] | null, note?: string) => {
      if (!registerId) throw new Error("Choose a register first");
      const requestId = newClientRequestId();
      const openedAt = new Date().toISOString();
      const body = { registerId, openingFloat, ...(count?.length ? { count } : {}), ...(note ? { note } : {}), requestId, openedAt };
      if (!isOffline) {
        // The server would hand back the drawer this till closed offline (the dialog says so).
        if (closePending) throw new Error("The last drawer's close has not synced yet");
        try {
          const view = await call("/api/pos/registers/session", { method: "POST", body: JSON.stringify(body) });
          reportReachable();
          return apply(view);
        } catch (error) {
          if ((error as { status?: number }).status !== undefined) throw error;
          reportUnreachable();
        }
      }
      // Offline: the drawer opens now, by the till's key; the server learns of it at replay.
      const local: CachedSession = { _id: null, sessionKey: requestId, number: "", openedAt, openingFloat, status: "open", offline: true };
      await queue({ clientRequestId: requestId, scope: registerId, kind: "session_open", payload: { ...body, offline: true, offlinePass: readOfflinePassFor(registerId) }, status: "pending", queuedAt: openedAt, attempts: 0, sessionKey: requestId, openingFloat });
      writeCache(registerId, local);
      setCached(local);
      setDetails(null);
      return local;
    },
    [apply, closePending, isOffline, queue, registerId, reportReachable, reportUnreachable],
  );

  const moveCash = useCallback(
    async (kind: "in" | "out" | "no_sale", amount: number, reason: string) => {
      if (!registerId || !pathRef) throw new Error("Open the register first");
      const requestId = newClientRequestId();
      const at = new Date().toISOString();
      const body = { kind, amount, reason, requestId, at };
      if (!isOffline) {
        try {
          // Roles review 10: without the right, or past the cash-out limit, a manager's PIN approves this one movement.
          const url = `/api/pos/registers/session/${encodeURIComponent(pathRef)}/cash`;
          const view = await viewOf(
            await fetchWithManagerApproval(
              (approval) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(approval ? { ...body, approval } : body) }),
              { registerId },
            ),
          );
          reportReachable();
          return apply(view);
        } catch (error) {
          if ((error as { status?: number }).status !== undefined) throw error;
          reportUnreachable();
        }
      }
      // Marked offline, with the server's newest pass (lib/pos/offline-pass.ts): the replay is held to the right
      // and the limit as online (nobody can approve offline), and its time is believed inside the pass's window.
      await queue({ clientRequestId: requestId, scope: registerId, kind: "session_event", payload: { ...body, offline: true, offlinePass: readOfflinePassFor(registerId) }, status: "pending", queuedAt: at, attempts: 0, sessionRef: pathRef, eventKind: kind, amount });
      return null;
    },
    [apply, isOffline, pathRef, queue, registerId, reportReachable, reportUnreachable],
  );

  const close = useCallback(
    async (counted: Partial<Record<TenderKind, number>>, note?: string, cashCount?: CashCountLine[] | null, cashLeft?: number, approval?: { userId: string; pin: string }) => {
      if (!registerId || !pathRef) throw new Error("Open the register first");
      const requestId = newClientRequestId();
      const closedAt = new Date().toISOString();
      const body = { counted, ...(cashCount?.length ? { cashCount } : {}), ...(cashLeft !== undefined ? { cashLeft } : {}), ...(approval ? { approval } : {}), note, requestId, closedAt };
      // Shift R3: the next float starts from what stays, online or not.
      const leave = () => {
        if (cashLeft === undefined) return;
        const carry = { number: session?.number ?? "", cashLeft, closedAt };
        writeCarry(registerId, carry);
        setCarryOver(carry);
      };
      if (!isOffline) {
        try {
          const view = await call(`/api/pos/registers/session/${encodeURIComponent(pathRef)}/close`, { method: "POST", body: JSON.stringify(body) });
          reportReachable();
          leave();
          writeCache(registerId, null);
          setCached(null);
          setDetails(view);
          return view;
        } catch (error) {
          if ((error as { status?: number }).status !== undefined) throw error;
          reportUnreachable();
        }
      }
      // Shift R4: no PIN is kept in the queue; a replay past the variance limit is marked for approval instead.
      const { approval: _approval, ...queued } = body as typeof body & { approval?: unknown };
      void _approval;
      await queue({ clientRequestId: requestId, scope: registerId, kind: "session_close", payload: { ...queued, offline: true, offlinePass: readOfflinePassFor(registerId) }, status: "pending", queuedAt: closedAt, attempts: 0, sessionRef: pathRef, counted });
      addPendingClose(registerId, { sessionId: session?._id ?? null, sessionKey: session?.sessionKey ?? null, closeRequestId: requestId });
      setClosePending(true);
      leave();
      writeCache(registerId, null);
      setCached(null);
      setDetails(null);
      return null;
    },
    [isOffline, pathRef, queue, registerId, reportReachable, reportUnreachable, session?._id, session?.sessionKey, session?.number],
  );

  return { session, details, isLoading, sessionRef, closePending, carryOver, open, moveCash, close, refresh };
}
