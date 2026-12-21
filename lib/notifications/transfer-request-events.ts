import "server-only";

import { dispatchNotification, staffRecipients, type DispatchResult } from "@/lib/notifications/dispatch";

/**
 * G3 (branch scope audit): the bell for stock requests between branches.
 * A request reaches the people at the source branch who send transfers
 * (`inventory.transfer`); its answer reaches the person who asked. In-app
 * only, like an adjustment waiting for approval. Callers run these after
 * their own write and never wait on them failing: they never throw.
 */

const EMPTY: DispatchResult = { created: 0, duplicates: 0, emails: 0, texts: 0, failed: 0 };

/** A branch asked another for stock: the source's senders hear of it. */
export async function notifyTransferRequested(params: {
  id: string;
  number: string;
  fromLocationId: string;
  fromName: string;
  toName: string;
  requestedBy: string;
  lines: number;
}): Promise<DispatchResult> {
  try {
    return await dispatchNotification({
      type: "system",
      recipients: await staffRecipients({ permission: "inventory.transfer", locationId: params.fromLocationId }),
      link: `/inventory/transfers/${params.id}`,
      data: { transferId: params.id, locationId: params.fromLocationId },
      dedupeKey: `transfer_requested:${params.id}`,
      render: (t) => ({
        title: t("notifications.system.transferRequested.title", "Stock requested by {branch}", { branch: params.toName }),
        message: t(
          "notifications.system.transferRequested.message",
          // No plural here: the fallback fills plain {names} only.
          "{name} at {to} asked {from} for stock ({number}, lines: {lines}). Approve it to ship, or decline it.",
          { name: params.requestedBy, to: params.toName, from: params.fromName, lines: params.lines, number: params.number },
        ),
        actionLabel: t("notifications.system.transferRequested.action", "Open the request"),
      }),
    });
  } catch (error) {
    console.error("notifyTransferRequested failed:", error);
    return { ...EMPTY, failed: 1 };
  }
}

/** The source approved or declined a request: the person who asked hears of it. */
export async function notifyTransferAnswered(params: {
  id: string;
  number: string;
  answer: "approved" | "declined";
  requesterId: string | null;
  toLocationId: string;
  fromName: string;
  answeredBy: string;
  note?: string;
}): Promise<DispatchResult> {
  if (!params.requesterId) return { ...EMPTY };
  try {
    // The asker as a staff recipient (their language, their branches), whatever let them ask.
    const recipients = (
      await staffRecipients({ permission: ["pos.access", "inventory.transfer", "inventory.view"], mode: "any", locationId: params.toLocationId })
    ).filter((recipient) => recipient.userId === params.requesterId);
    // A cashier who asked from the till may not open Inventory: no link they would be refused.
    const canOpen = (await staffRecipients({ permission: "inventory.view", locationId: params.toLocationId })).some(
      (recipient) => recipient.userId === params.requesterId,
    );
    return await dispatchNotification({
      type: "system",
      recipients,
      ...(canOpen ? { link: `/inventory/transfers/${params.id}` } : {}),
      data: { transferId: params.id, answer: params.answer },
      dedupeKey: `transfer_${params.answer}:${params.id}`,
      render: (t) =>
        params.answer === "approved"
          ? {
              title: t("notifications.system.transferApproved.title", "{branch} will send your stock", { branch: params.fromName }),
              message: t("notifications.system.transferApproved.message", "{name} approved {number}. Receive it when it arrives.", {
                name: params.answeredBy,
                number: params.number,
              }),
            }
          : {
              title: t("notifications.system.transferDeclined.title", "{branch} declined your request", { branch: params.fromName }),
              message: params.note
                ? t("notifications.system.transferDeclined.messageWithNote", "{name} declined {number}: {note}", {
                    name: params.answeredBy,
                    number: params.number,
                    note: params.note,
                  })
                : t("notifications.system.transferDeclined.message", "{name} declined {number}.", { name: params.answeredBy, number: params.number }),
            },
    });
  } catch (error) {
    console.error("notifyTransferAnswered failed:", error);
    return { ...EMPTY, failed: 1 };
  }
}
