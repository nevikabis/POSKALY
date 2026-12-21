"use client";

import { useId, useState } from "react";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { useTranslations } from "next-intl";
import { CancelOrderDialog } from "@/components/pos/restaurant/cancel-order-dialog";
import { PHONE_SHEET } from "@/components/pos/restaurant/move-table-dialog";
import { useOrderDialog } from "@/components/pos/restaurant/use-order-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { liveLines } from "@/lib/pos/restaurant/tab-order";
import { minutesOpen, openFor, type TabSummary } from "@/lib/pos/restaurant/tables-model";
import { restaurantApi } from "@/lib/restaurant/restaurant-client";
import type { PrintTillChoice } from "@/lib/restaurant/restaurant-view";
import { cn } from "@/lib/utils";

/** The most a reason holds (the service keeps 500). */
const REASON_MAX = 500;

/**
 * W5-T1 review: Restaurant → Tables, a manager's hold on the open orders (`restaurant.manage` with the till's key). An order
 * belongs to the till that opened or took it, and only that till changes or pays it; with that till down, lost or shut for
 * the night the order would stand for ever, and the restaurant could not be switched off while it does. Here each open
 * order says which till has it, and a manager moves it to another till or cancels it, saying why. Both are the till's own
 * routes called from no till: the server takes them as a manager's override and writes them, with the reason, in the
 * Activity log. The floor is read again after each.
 */
export function TablesOrders({
  tabs,
  tills,
  now,
  formatPrice,
  onChanged,
}: {
  tabs: readonly TabSummary[];
  /** The branch's switched-on tills the manager may work at: where an order can be moved. */
  tills: readonly PrintTillChoice[];
  now: number;
  formatPrice: (amount: number) => string;
  onChanged: () => void;
}) {
  const t = useTranslations("restaurant.tables.orders");
  const tTill = useTranslations("restaurant.till");
  const titleId = useId();
  const orders = useOrderDialog<"move" | "cancel">({
    registerId: null,
    words: { readFailed: tTill("loadFailed"), writeFailed: tTill("order.writeFailed"), closedElsewhere: (label) => tTill("closedElsewhere", { label }) },
    onSettled: onChanged,
  });
  const { dialog } = orders;
  const tillName = (id: string | null) => (id ? (tills.find((till) => till.id === id)?.name ?? null) : null);
  /** Which till has the order: by name, "another till" for one not among this branch's the manager works at, or none. */
  const heldBy = (id: string | null) => {
    if (id === null) return t("atNone");
    const name = tillName(id);
    return name ? t("at", { register: name }) : t("atUnknown");
  };

  /** The order read with every line (its version, and what the kitchen has), then its dialog. */
  const open = async (kind: "move" | "cancel", id: string) => {
    const tab = await orders.readTab(id);
    if (!tab) return;
    if (tab.status !== "open") {
      // Paid or cancelled since the board last read the floor: said, and the floor read again.
      toast.warning(tTill("closedElsewhere", { label: tab.label }));
      return onChanged();
    }
    orders.show({ kind, tab });
  };

  if (tabs.length === 0) return null;
  const moving = dialog?.kind === "move" ? dialog : null;
  return (
    <section className="rounded-card border bg-card shadow-card" aria-labelledby={titleId} data-tables-orders="">
      <div className="space-y-1 p-4 pb-2">
        <h2 id={titleId} className="text-title-3 text-foreground">
          {t("title")}
        </h2>
        <p className="text-small text-ink-2">{t("blurb")}</p>
      </div>
      <ul className="divide-y divide-border">
        {tabs.map((tab) => (
          <li key={tab.id} className="flex min-h-14 items-center gap-3 px-4 py-2" data-order-row={tab.label}>
            <div className="min-w-0 flex-1">
              <p className="truncate text-body font-semibold text-foreground" title={tab.label}>
                {tab.label}
              </p>
              <p className="truncate text-caption text-ink-2">
                {tTill(`kinds.${tab.kind}`)} · {openFor(minutesOpen(tab.openedAt, now))} · <span data-order-till="">{heldBy(tab.ownerRegisterId)}</span>
              </p>
            </div>
            <span className="shrink-0 text-body tabular-nums">{formatPrice(Number(tab.subtotal))}</span>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="quiet" size="icon-lg" className="size-11 shrink-0 rounded-full" aria-label={t("actions", { label: tab.label })} data-order-actions="">
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem className="h-11" onSelect={() => void open("move", tab.id)} data-order-action="move">
                  {t("moveTill")}
                </DropdownMenuItem>
                <DropdownMenuItem className="h-11" variant="destructive" onSelect={() => void open("cancel", tab.id)} data-order-action="cancel">
                  {t("cancel")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </li>
        ))}
      </ul>
      <MoveToTillDialog
        open={moving !== null}
        label={moving?.tab.label ?? ""}
        ownerName={moving ? tillName(moving.tab.ownerRegisterId) : null}
        // Every till but the one that has it now.
        tills={tills.filter((till) => till.id !== moving?.tab.ownerRegisterId)}
        busy={orders.busy}
        onCancel={orders.close}
        onMove={(registerId, reason) =>
          moving &&
          void orders.write(
            moving,
            () => restaurantApi.takeOverTab(moving.tab.id, { version: moving.tab.version, registerId, reason }, null),
            t("moved", { label: moving.tab.label, register: tillName(registerId) ?? "" }),
          )
        }
      />
      <CancelOrderDialog
        open={dialog?.kind === "cancel"}
        label={dialog?.tab.label ?? ""}
        sentCount={dialog ? liveLines(dialog.tab).filter((line) => line.status === "sent").length : 0}
        paidAmount={0}
        busy={orders.busy}
        approval={dialog?.kind === "cancel" ? orders.cancelApproval : null}
        reasonAlways
        formatPrice={formatPrice}
        onClose={orders.close}
        onConfirm={(reason, approval) => dialog && void orders.cancel(dialog, reason, approval, t("cancelled", { label: dialog.tab.label }))}
      />
    </section>
  );
}

interface MoveToTillProps {
  label: string;
  /** The till that has the order now, by name; null when it is not one of this branch's tills the manager works at. */
  ownerName: string | null;
  tills: readonly PrintTillChoice[];
  busy: boolean;
  onCancel: () => void;
  onMove: (registerId: string, reason: string) => void;
}

/**
 * An order moved to another till (the server's take-over, a manager's from no till): the till that takes it, chosen from
 * the branch's others, and why. Confirm waits for both.
 */
function MoveToTillDialog({ open, ...form }: MoveToTillProps & { open: boolean }) {
  return (
    <Dialog open={open} onOpenChange={(next) => (!next && !form.busy ? form.onCancel() : undefined)}>
      <DialogContent className={cn("max-h-[90dvh] gap-4 overflow-y-auto sm:max-w-[460px]", PHONE_SHEET)} data-move-till="">
        {/* The form lives only while the dialog is open: each opening starts from nothing chosen and no reason. */}
        <MoveToTillForm {...form} />
      </DialogContent>
    </Dialog>
  );
}

function MoveToTillForm({ label, ownerName, tills, busy, onCancel, onMove }: MoveToTillProps) {
  const t = useTranslations("restaurant.tables.orders.move");
  const reasonId = useId();
  const [chosen, setChosen] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const why = reason.trim();
  return (
    <>
        <span aria-hidden className="mx-auto -mt-2 h-1 w-10 rounded-full bg-border-strong sm:hidden" />
        <DialogHeader>
          <DialogTitle>{t("title", { label })}</DialogTitle>
          <DialogDescription>{tills.length === 0 ? t("noTills") : ownerName ? t("description", { register: ownerName }) : t("descriptionUnnamed")}</DialogDescription>
        </DialogHeader>
        {tills.length > 0 ? (
          <>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-2" role="radiogroup" aria-label={t("tills")}>
              {tills.map((till) => (
                <Button
                  key={till.id}
                  type="button"
                  role="radio"
                  aria-checked={chosen === till.id}
                  variant="secondary"
                  size="lg"
                  disabled={busy}
                  onClick={() => setChosen(till.id)}
                  className={cn("h-14 flex-col gap-0 whitespace-normal px-2", chosen === till.id && "border-2 border-action-ink bg-action-soft")}
                  data-move-to-till={till.name}
                >
                  <span className="max-w-full truncate text-body font-semibold" title={till.name}>
                    {till.name}
                  </span>
                  <span className="text-caption text-ink-2">{till.code}</span>
                </Button>
              ))}
            </div>
            <div className="space-y-2">
              <Label htmlFor={reasonId} required>
                {t("reason")}
              </Label>
              <Textarea id={reasonId} value={reason} maxLength={REASON_MAX} rows={2} disabled={busy} required placeholder={t("reasonPlaceholder")} onChange={(event) => setReason(event.target.value)} data-move-till-reason="" />
            </div>
          </>
        ) : null}
        <DialogFooter className="gap-2 sm:flex-wrap sm:items-center">
          {tills.length > 0 && chosen && !why ? <p className="text-caption text-ink-3 sm:order-last sm:basis-full sm:text-end">{t("needReason")}</p> : null}
          <Button type="button" variant="secondary" size="lg" onClick={onCancel} disabled={busy}>
            {t("cancel")}
          </Button>
          <Button type="button" variant="strong" size="lg" disabled={!chosen || !why} loading={busy} onClick={() => chosen && why && onMove(chosen, why)} data-confirm-move-till="">
            {t("confirm")}
          </Button>
        </DialogFooter>
    </>
  );
}
