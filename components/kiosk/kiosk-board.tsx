"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { PairScreenCard } from "@/components/patterns/pair-screen-card";
import { OrderBoardView } from "@/components/order-board/order-board-view";

type BoardOrder = { ticket: string; businessDate: string };
/** rst-t4 (posmic CG-36): a restaurant's order board, numbers only; null elsewhere. */
type OrderBoard = { preparing: Array<{ number: string }>; ready: Array<{ number: string }> } | null;
type ApiEnvelope<T> = { success: true; data: T } | { success: false; code?: string; message?: string };

async function boardApi<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: init?.body ? { "Content-Type": "application/json", ...init.headers } : init?.headers,
    ...init,
  });
  const body = await response.json().catch(() => null) as ApiEnvelope<T> | null;
  if (!response.ok || !body?.success) throw new Error(body && "message" in body ? body.message || "KIOSK_BOARD_FAILED" : "KIOSK_BOARD_FAILED");
  return body.data;
}

/** A public display intentionally renders only the ticket and its saved business date. */
export function KioskBoard() {
  const t = useTranslations("kioskScreen");
  const [paired, setPaired] = useState(false);
  const [orders, setOrders] = useState<BoardOrder[]>([]);
  const [board, setBoard] = useState<OrderBoard>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const heartbeat = useCallback(async () => {
    try {
      const data = await boardApi<{ kind: "order" | "board" }>("/api/kiosk/heartbeat");
      if (data.kind !== "board") {
        setNotice(t("unavailable"));
        return false;
      }
      setPaired(true);
      setNotice(null);
      return true;
    } catch {
      setPaired(false);
      return false;
    }
  }, [t]);

  const load = useCallback(async () => {
    try {
      const data = await boardApi<{ orders: BoardOrder[]; board?: OrderBoard }>("/api/kiosk/board");
      setOrders(data.orders);
      setBoard(data.board ?? null);
      setNotice(null);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : t("unavailable"));
    }
  }, [t]);

  useEffect(() => {
    void heartbeat().then((ok) => { if (ok) return load(); });
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void heartbeat().then((ok) => { if (ok) return load(); });
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [heartbeat, load]);

  const pair = async (pairCode: string) => {
    setBusy(true);
    setNotice(null);
    try {
      await boardApi("/api/kiosk/pair", { method: "POST", body: JSON.stringify({ code: pairCode }) });
      const ok = await heartbeat();
      if (ok) await load();
    } catch {
      setNotice(t("pairingFailed"));
    } finally {
      setBusy(false);
    }
  };

  if (!paired) {
    return <main className="flex min-h-screen items-center justify-center bg-subtle p-6"><PairScreenCard screen={t("boardScreenName")} help={t("pairDescription")} busy={busy} error={notice ?? undefined} onPair={(code) => pair(code)} /></main>;
  }

  if (board) {
    return <main className="flex h-screen flex-col bg-background p-4 sm:p-6"><OrderBoardView preparing={board.preparing.map((entry) => entry.number)} ready={board.ready.map((entry) => entry.number)} /></main>;
  }

  return <main className="min-h-screen bg-background p-6 sm:p-10"><header className="mx-auto mb-8 flex max-w-5xl items-center justify-between gap-4"><h1 className="text-3xl font-bold">{t("title")}</h1><Button variant="outline" size="icon" className="size-14" onClick={() => void load()} aria-label={t("checkAgain")}><RefreshCw className="h-4 w-4" /></Button></header>{notice ? <p role="alert" className="mx-auto mb-5 max-w-5xl text-sm text-destructive">{notice}</p> : null}<section aria-live="polite" className="mx-auto grid max-w-5xl grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">{orders.map((order) => <article key={`${order.businessDate}:${order.ticket}`} className="rounded-card border border-border bg-card p-6 text-center"><p className="text-4xl font-bold tracking-wide">{order.ticket}</p><p className="mt-2 text-small text-ink-2">{order.businessDate}</p></article>)}</section></main>;
}
