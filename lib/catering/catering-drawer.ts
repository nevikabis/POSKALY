"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api/fetch";
import { readDeviceRegister } from "@/lib/pos/register-device";

/**
 * D-817 (the 7 Dec QA walk, C6): the drawer catering's money goes into: the register session open at this device's register
 * (the hotel desk's way, HC lane B, D-811). A payment, an instalment, the final bill's tenders and a refund send it as
 * `registerSessionId`; the server checks it is open and at the event's branch. None open: the money moves outside a drawer
 * (a bank transfer, the back office), as before.
 */
export interface CateringDrawer {
  registerId: string;
  sessionId: string;
  number: string;
}

export async function readCateringDrawer(): Promise<CateringDrawer | null> {
  const registerId = readDeviceRegister();
  if (!registerId) return null;
  const response = await apiFetch(`/api/pos/registers/session?registerId=${encodeURIComponent(registerId)}`, { method: "GET" });
  if (!response.ok) return null;
  const json = (await response.json().catch(() => null)) as { data?: unknown } | null;
  const session = (json && typeof json === "object" && "data" in json ? json.data : json) as { _id?: string; id?: string; number?: string; status?: string } | null;
  const sessionId = session?._id ?? session?.id;
  if (!session || !sessionId || (session.status && session.status !== "open")) return null;
  return { registerId, sessionId, number: session.number ?? "" };
}

/** The drawer open at this device, read once (and again on `refresh`). */
export function useCateringDrawer() {
  const [drawer, setDrawer] = useState<CateringDrawer | null>(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setDrawer(await readCateringDrawer());
    } catch {
      setDrawer(null);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => void refresh(), [refresh]);
  return { drawer, loading, refresh, registerSessionId: drawer?.sessionId ?? null };
}
