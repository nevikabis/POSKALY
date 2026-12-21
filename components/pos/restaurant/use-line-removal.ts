"use client";

import { useCallback, useState } from "react";
import type { ManagerApproval } from "@/components/pos/manager-approval";
import { tabLineIdOf, type TillTab } from "@/lib/pos/restaurant/tab-order";
import { cancelApprovalOf, type CancelApprovalAsk } from "./cancel-order-dialog";
import type { LineRemoval, RemoveOutcome } from "./use-tab-order";

/** An item the kitchen has that the cashier asked to take off: what is asked, and the approval step once the server wants one. */
interface Asking extends LineRemoval {
  name: string;
  /** The whole line goes, not one fewer of several. */
  whole: boolean;
  approval: CancelApprovalAsk | null;
}

/**
 * RC-2: taking an item off the open order from its review. An item not yet sent comes off at once. One the kitchen has opens
 * the removal dialog (a reason; the right to void or a colleague's PIN, which the server asks for and the dialog then takes);
 * the same removal is then sent again with the approval. `removeLine` is the order hook's write (`useTabOrder`).
 */
export function useLineRemoval({
  tab,
  registerId,
  sending,
  removeLine,
}: {
  tab: TillTab | null;
  registerId: string | null;
  /** Another write to the order is running (a send, an add, a take-over): the dialog waits for it. */
  sending: boolean;
  removeLine: (removal: LineRemoval, extra?: { reason: string | null; approval: ManagerApproval | null }) => Promise<RemoveOutcome>;
}) {
  const [asking, setAsking] = useState<Asking | null>(null);
  const [busy, setBusy] = useState(false);

  /** `qty` of a review row off the order. */
  const request = useCallback(
    (rowId: string, qty: number) => {
      const lineId = tabLineIdOf(rowId);
      const line = lineId ? tab?.lines.find((candidate) => candidate.id === lineId) : undefined;
      if (!line) return;
      if (line.status === "open") void removeLine({ lineId: line.id, qty });
      else if (line.status === "sent") setAsking({ lineId: line.id, qty, name: line.name, whole: qty >= line.qty, approval: null });
    },
    [removeLine, tab],
  );

  const confirm = useCallback(
    async (reason: string, approval: ManagerApproval | null) => {
      if (!asking || busy) return;
      setBusy(true);
      try {
        const outcome = await removeLine({ lineId: asking.lineId, qty: asking.qty }, { reason, approval });
        switch (outcome.kind) {
          // Asked for a colleague's approval: the dialog stays and shows the step (or the last try's refusal).
          case "approval":
            setAsking((current) => (current ? { ...current, approval: cancelApprovalOf(outcome.error, current.approval, registerId) } : current));
            break;
          // Another write to the order was still running (a second tap): this one was not made, the first is still answering.
          case "busy":
            break;
          // Done, or it did not go and the order hook has said why (and read the order again where it had moved).
          case "done":
          case "failed":
            setAsking(null);
            break;
          default: {
            const unhandled: never = outcome;
            return unhandled;
          }
        }
      } finally {
        setBusy(false);
      }
    },
    [asking, busy, registerId, removeLine],
  );

  // The dialog stands only while its item is still on the order, sent, in the number asked: another till may have changed it.
  const line = asking && tab ? tab.lines.find((candidate) => candidate.id === asking.lineId) : undefined;
  const open = Boolean(asking && line && line.status === "sent" && line.qty >= asking.qty);

  return {
    request,
    dialog: {
      open,
      name: asking?.name ?? "",
      quantity: asking?.qty ?? 0,
      whole: asking?.whole ?? true,
      busy: busy || sending,
      approval: asking?.approval ?? null,
      onClose: () => setAsking(null),
      onConfirm: (reason: string, approval: ManagerApproval | null) => void confirm(reason, approval),
    },
  };
}
