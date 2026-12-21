"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "@/components/ui/toast-notification";
import { ApiClientError, describeApiError } from "@/lib/api/client";
import { restaurantApi } from "@/lib/restaurant/restaurant-client";

/**
 * RT (I3 §Floor writes): the floor's own writes from the Tables screen: a tab's food that is ready at the pass marked served,
 * and a table that waited to be cleared marked cleared. Each sends the till's register as `X-Register-Id` when it has one: the
 * clear route checks that the person may work at it (`tillRegisterOf`); the kitchen's move route does not read the header. Neither
 * writes a tab, so the tab-owner rule (`tabActorOf`, F3) is not asked here. Each says what happened in a toast, and ends with
 * `onChanged()` so the floor is read again. `busy` is the id being written; a second
 * tap on the same id while it is in flight does nothing (a double tap writes once). A guest's QR order and calls join with
 * the guest QR wave (Posmic's `confirmQr`, `rejectQr`, `answerCall`).
 */
export function useFloorActions(input: { registerId: string | null; onChanged: () => void }) {
  const { registerId, onChanged } = input;
  const tTab = useTranslations("restaurant.till.tab");
  const tRt = useTranslations("restaurant.till.rt");
  const [busy, setBusy] = useState<string | null>(null);
  // A ref, not the state: two taps in one frame both see the state as idle.
  const writing = useRef(false);

  /** One write at a time: `run` answers whether it worked; the floor is read again either way. */
  const write = async (id: string, run: () => Promise<void>, failed: string): Promise<boolean> => {
    if (writing.current) return false;
    writing.current = true;
    setBusy(id);
    try {
      await run();
      return true;
    } catch (error) {
      toast.error(describeApiError(error, failed));
      return false;
    } finally {
      writing.current = false;
      setBusy(null);
      onChanged();
    }
  };

  /** RST11 (RG-04, D-374): the tickets ready at the pass holding the tab's lines, marked served (one another screen served first is fine). */
  const serveTab = (tabId: string): Promise<boolean> =>
    write(
      tabId,
      async () => {
        const tab = await restaurantApi.tab(tabId);
        const ready = new Set(tab.lines.flatMap((line) => (line.status === "sent" && line.kitchen?.status === "ready" ? line.kitchen.readyTicketIds : [])));
        for (const ticketId of ready) {
          try {
            await restaurantApi.serveTicket(ticketId, registerId);
          } catch (error) {
            if (!(error instanceof ApiClientError && error.status === 409)) throw error;
          }
        }
        toast.success(tTab("servedDone"));
      },
      tTab("serveFailed"),
    );

  /** RST16 (D-372): the table's "needs clearing" mark goes. */
  const clearTable = (table: { id: string; name: string }): Promise<boolean> =>
    write(
      table.id,
      async () => {
        await restaurantApi.clearTable(table.id, registerId);
        toast.success(tRt("clearing.done", { name: table.name }));
      },
      tRt("clearing.failed"),
    );

  return { busy, serveTab, clearTable };
}

export type FloorActions = ReturnType<typeof useFloorActions>;
