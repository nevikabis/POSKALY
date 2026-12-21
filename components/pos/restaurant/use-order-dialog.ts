"use client";

import { useCallback, useState } from "react";
import type { ManagerApproval } from "@/components/pos/manager-approval";
import { toast } from "@/components/ui/toast-notification";
import { describeRefusal } from "@/lib/api/client";
import type { TillTab } from "@/lib/pos/restaurant/tab-order";
import { restaurantApi, tabOwnerOfRefusal } from "@/lib/restaurant/restaurant-client";
import { cancelApprovalOf, type CancelApprovalAsk } from "./cancel-order-dialog";

/** A dialog open on an order: what it does, and the order as last read. */
export interface OrderDialog<K extends string> {
  kind: K;
  tab: TillTab;
}

export interface OrderDialogWords {
  /** The order could not be read. */
  readFailed: string;
  /** A write got no answer. */
  writeFailed: string;
  closedElsewhere: (label: string) => string;
}

/**
 * W5-T1 review: a dialog that writes to one order, wherever it stands: the till's floor (Split bill, Move table, Cancel
 * order) and Restaurant → Tables (a manager's take-over and cancel). It holds the order as last read, so:
 *
 * - a refused write keeps the dialog and reads the order again: its next try sends the version the server has, and a
 *   cancel shows its reason field once the kitchen has the items; an order closed meanwhile closes the dialog;
 * - a cancel that needs the right to void (403 APPROVAL_REQUIRED) asks a colleague's PIN in the dialog (`cancelApproval`);
 * - an order another till owns (a till's write only: 409 TAB_OWNED_ELSEWHERE) is handed to `onOwned`.
 *
 * One write at a time (`busy`); `onSettled` runs after each, done or refused (the floor is read again).
 */
export function useOrderDialog<K extends string>({
  registerId,
  words,
  onSettled,
  onOwned,
}: {
  /** The till the writes come from; null from the back office, where a write is a manager's over the till that owns the order. */
  registerId: string | null;
  words: OrderDialogWords;
  onSettled: () => void;
  onOwned?: (at: OrderDialog<K>, ownerRegisterId: string | null) => void;
}) {
  const [dialog, setDialog] = useState<OrderDialog<K> | null>(null);
  const [busy, setBusy] = useState(false);
  const [cancelApproval, setCancelApproval] = useState<CancelApprovalAsk | null>(null);
  const { readFailed, writeFailed, closedElsewhere } = words;

  /** The order with every line, or null (said) when it could not be read. */
  const readTab = useCallback(
    async (id: string): Promise<TillTab | null> => {
      try {
        return await restaurantApi.tabOrder(id);
      } catch (error) {
        toast.error(describeRefusal(error, readFailed));
        return null;
      }
    },
    [readFailed],
  );

  const close = useCallback(() => {
    setDialog(null);
    setCancelApproval(null);
  }, []);

  const reread = async (at: OrderDialog<K>) => {
    const fresh = await readTab(at.tab.id);
    if (!fresh) return;
    if (fresh.status !== "open") {
      toast.warning(closedElsewhere(fresh.label));
      close();
      return;
    }
    setDialog((current) => (current && current.tab.id === fresh.id ? { ...current, tab: fresh } : current));
  };

  /** The dialog's write: done, it is said and the dialog closes; refused, as the hook's own words above. */
  const write = async (at: OrderDialog<K>, run: () => Promise<unknown>, done: string, options: { approvable?: boolean } = {}) => {
    if (busy) return;
    setBusy(true);
    try {
      await run();
      toast.success(done);
      close();
    } catch (error) {
      const owner = onOwned ? tabOwnerOfRefusal(error) : null;
      // Who may approve is found where the server checks their PIN: at the till the order stands at (`approveSentVoid`), else
      // at the till the write comes from.
      const approval = options.approvable ? cancelApprovalOf(error, cancelApproval, at.tab.registerId ?? registerId) : null;
      if (owner) {
        close();
        onOwned?.(at, owner.registerId);
      } else if (approval) {
        setCancelApproval(approval);
      } else {
        toast.error(describeRefusal(error, writeFailed));
        await reread(at);
      }
    } finally {
      setBusy(false);
      onSettled();
    }
  };

  /** The order cancelled, with its reason and, once asked for, a colleague's approval. */
  const cancel = (at: OrderDialog<K>, reason: string | null, approval: ManagerApproval | null, done: string) =>
    write(at, () => restaurantApi.cancelTab(at.tab.id, { version: at.tab.version, reason, ...(approval ? { approval } : {}) }, registerId), done, { approvable: true });

  return { dialog, show: setDialog, close, busy, cancelApproval, readTab, write, cancel };
}
