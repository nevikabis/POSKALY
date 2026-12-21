"use client";

import { useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowRight } from "@/components/icons/i/arrow-right";
import { Ban } from "@/components/icons/i/ban";
import { Loader2 } from "@/components/icons/i/loader-2";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { Truck } from "@/components/icons/i/truck";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { XCircle } from "@/components/icons/i/x-circle";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { DateCell } from "@/components/ui/data-table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { FactList } from "@/components/common/fact-list";
import { IconTile } from "@/components/common/icon-tile";
import { PageShell } from "@/components/common/page-shell";
import { RecordHeader } from "@/components/common/record-header";
import { RecordLayout } from "@/components/common/record-layout";
import type { HeaderSecondary } from "@/components/common/header-actions";
import { TableFrame } from "@/components/common/table-frame";
import { TransferReceiveDialog } from "@/components/inventory/transfer-receive-dialog";
import { SerialPickField } from "@/components/inventory/serials/serial-pick-field";
import { useSerialItems } from "@/components/inventory/serials/use-serial-items";
import { TransferStatusBadge, useFormatQuantity } from "@/components/inventory/inventory-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { TransferEventType } from "@/lib/inventory/transfer-rules";
import type { TransferView } from "@/lib/inventory/transfers";
import { useCurrency } from "@/providers/currency-provider";

type Action = "ready" | "draft" | "ship" | "cancel" | "approve" | "decline" | "withdraw";

/** One transfer: its lines with how much has arrived, what can be done next, and its history. */
export function TransferDetails({ transfer, canTransfer }: { transfer: TransferView; canTransfer: boolean }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const { confirm } = useConfirmation();
  const formatQuantity = useFormatQuantity();
  const { formatPrice } = useCurrency();
  const [busy, setBusy] = useState<Action | null>(null);
  const [receiveOpen, setReceiveOpen] = useState(false);
  const [declineOpen, setDeclineOpen] = useState(false);
  const [declineNote, setDeclineNote] = useState("");

  const { status, access } = transfer;
  const can = canTransfer;
  const showCost = transfer.items.some((item) => typeof item.unitCost === "number");
  // CRM 2 P35: shipping names which units of the items with serial numbers leave.
  const serialItems = useSerialItems(useMemo(() => transfer.items.map((item) => item.productId), [transfer.items]));
  const serialShipItems = status === "ready_to_ship" ? transfer.items.filter((item) => serialItems.has(item.productId)) : [];
  const itemKey = (item: { productId: string; variantId: string | null }) => `${item.productId}|${item.variantId ?? ""}`;
  const [shipOpen, setShipOpen] = useState(false);
  const [shipSerials, setShipSerials] = useState<Record<string, string[]>>({});
  const shipNamed = serialShipItems.every((item) => (shipSerials[itemKey(item)]?.length ?? 0) === item.quantity);

  const run = async (action: Action, success: string, body: Record<string, unknown> = {}): Promise<boolean> => {
    setBusy(action);
    try {
      await apiClient.post(
        `/api/inventory/transfers/${transfer.id}/${action}`,
        body,
        { headers: { "Idempotency-Key": `transfer-${action}-${transfer.id}-${crypto.randomUUID()}` } },
      );
      toast.success(success);
      router.refresh();
      return true;
    } catch (error) {
      // A 409 says why: the source does not hold enough, or someone else got there first.
      toast.error(describeApiError(error, tSafe("inventory.transfers.details.updateError", "The transfer was not updated")));
      return false;
    } finally {
      setBusy(null);
    }
  };

  // G3: a request from another branch, answered here (the source) or withdrawn by the end that asked.
  const approve = async () => {
    const confirmed = await confirm({
      title: tSafe("inventory.transfers.request.confirm.approveTitle", "Send this stock?"),
      description: tSafe(
        "inventory.transfers.request.confirm.approveDescription",
        "The request becomes a transfer ready to ship from {from} to {to}, and the units are set aside for it. Ship it when it leaves.",
        { from: transfer.from.name, to: transfer.to.name },
      ),
      confirmText: tSafe("inventory.transfers.request.actions.approve", "Approve"),
      cancelText: t("common.cancel"),
    });
    if (confirmed) await run("approve", tSafe("inventory.transfers.request.approved", "Request approved: ready to ship"));
  };

  const decline = async () => {
    const note = declineNote.trim();
    if (!note) return;
    if (await run("decline", tSafe("inventory.transfers.request.declined", "Request declined"), { note })) {
      setDeclineOpen(false);
      setDeclineNote("");
    }
  };

  const withdraw = async () => {
    const confirmed = await confirm({
      title: tSafe("inventory.transfers.request.confirm.withdrawTitle", "Withdraw this request?"),
      description: tSafe("inventory.transfers.request.confirm.withdrawDescription", "{from} will no longer be asked for this stock.", {
        from: transfer.from.name,
      }),
      confirmText: tSafe("inventory.transfers.request.actions.withdraw", "Withdraw request"),
      cancelText: t("common.cancel"),
      variant: "destructive",
    });
    if (confirmed) await run("withdraw", tSafe("inventory.transfers.request.withdrawn", "Request withdrawn"));
  };

  const ship = async () => {
    if (serialShipItems.length > 0) {
      setShipOpen(true);
      return;
    }
    const confirmed = await confirm({
      title: tSafe("inventory.transfers.details.confirm.shipTitle", "Ship this transfer?"),
      description: tSafe(
        "inventory.transfers.details.confirm.shipDescription",
        "{units} units will leave {from} now. They stop being available for sale there, and are added to {to} as they are received.",
        { units: formatQuantity(transfer.totalUnits), from: transfer.from.name, to: transfer.to.name },
      ),
      confirmText: tSafe("inventory.transfers.details.actions.markInTransit", "Ship transfer"),
      cancelText: t("common.cancel"),
    });
    if (confirmed) await run("ship", tSafe("inventory.transfers.details.shipped", "Transfer shipped"));
  };

  const cancel = async () => {
    const inTransit = status === "in_transit";
    const confirmed = await confirm({
      title: tSafe("inventory.transfers.details.confirm.cancelTitle", "Cancel this transfer?"),
      description: inTransit
        ? tSafe(
            "inventory.transfers.details.confirm.cancelInTransitDescription",
            "{units} units will be returned to {from}. A cancelled transfer cannot be reopened.",
            { units: formatQuantity(transfer.totalUnits), from: transfer.from.name },
          )
        : tSafe("inventory.transfers.details.confirm.cancelDescription", "No stock has moved yet. A cancelled transfer cannot be reopened."),
      confirmText: tSafe("inventory.transfers.details.actions.cancelTransfer", "Cancel transfer"),
      cancelText: t("common.cancel"),
      variant: "destructive",
    });
    if (confirmed) await run("cancel", tSafe("inventory.transfers.details.cancelled", "Transfer cancelled"));
  };

  const eventLabel = (type: TransferEventType) =>
    ({
      created: tSafe("inventory.transfers.history.events.created", "Transfer created"),
      updated: tSafe("inventory.transfers.history.events.updated", "Draft edited"),
      ready_to_ship: tSafe("inventory.transfers.history.events.ready_to_ship", "Marked ready to ship"),
      returned_to_draft: tSafe("inventory.transfers.history.events.returned_to_draft", "Returned to draft"),
      shipped: tSafe("inventory.transfers.history.events.shipped", "Shipped from {from}", { from: transfer.from.name }),
      received: tSafe("inventory.transfers.history.events.received", "Received at {to}", { to: transfer.to.name }),
      completed: tSafe("inventory.transfers.history.events.completed", "Transfer completed"),
      cancelled: tSafe("inventory.transfers.history.events.cancelled", "Transfer cancelled"),
      requested: tSafe("inventory.transfers.history.events.requested", "Requested by {to}", { to: transfer.to.name }),
      approved: tSafe("inventory.transfers.history.events.approved", "Approved by {from}", { from: transfer.from.name }),
      declined: tSafe("inventory.transfers.history.events.declined", "Declined by {from}", { from: transfer.from.name }),
      withdrawn: tSafe("inventory.transfers.history.events.withdrawn", "Request withdrawn"),
    })[type];

  const canReturnToDraft = can && status === "ready_to_ship" && access.canSend;
  const canCancel = can && (status === "draft" || status === "ready_to_ship" || status === "in_transit") && access.canSend;
  // Both ends of a request in one scope: Withdraw takes the Secondary slot, so Decline waits in the menu.
  const canDeclineFromMenu = can && status === "requested" && access.canAnswerRequest && access.canWithdrawRequest;
  const moreMenu =
    canReturnToDraft || canCancel || canDeclineFromMenu ? (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" size="icon" aria-label={t("common.moreActions")} disabled={busy !== null}>
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {canDeclineFromMenu ? (
            <DropdownMenuItem onSelect={() => setDeclineOpen(true)}>
              <Ban className="me-2 h-4 w-4" />
              {tSafe("inventory.transfers.request.actions.decline", "Decline")}
            </DropdownMenuItem>
          ) : null}
          {canReturnToDraft ? (
            <DropdownMenuItem onSelect={() => void run("draft", tSafe("inventory.transfers.details.updated", "Transfer updated"))}>
              <RotateCcw className="me-2 h-4 w-4" />
              {tSafe("inventory.transfers.details.actions.returnToDraft", "Return to draft")}
            </DropdownMenuItem>
          ) : null}
          {canCancel ? (
            <DropdownMenuItem variant="destructive" onSelect={() => void cancel()}>
              <XCircle className="me-2 h-4 w-4" />
              {tSafe("inventory.transfers.details.actions.cancelTransfer", "Cancel transfer")}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    ) : null;

  const spinner = (action: Action) => (busy === action ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null);

  // B1/B2: the next step for this status is the one Primary; the rest is secondary (two at most) or in the ⋯ menu.
  const primary =
    can && status === "requested" && access.canAnswerRequest ? (
      <Button disabled={busy !== null} onClick={() => void approve()}>
        {spinner("approve")}
        {tSafe("inventory.transfers.request.actions.approve", "Approve")}
      </Button>
    ) : can && status === "draft" && access.canSend ? (
      <Button disabled={busy !== null} onClick={() => void run("ready", tSafe("inventory.transfers.details.updated", "Transfer updated"))}>
        {spinner("ready")}
        {tSafe("inventory.transfers.details.actions.markReadyToShip", "Mark ready to ship")}
      </Button>
    ) : can && status === "ready_to_ship" && access.canSend ? (
      <Button disabled={busy !== null} onClick={() => void ship()}>
        {spinner("ship")}
        {tSafe("inventory.transfers.details.actions.markInTransit", "Ship transfer")}
      </Button>
    ) : can && status === "in_transit" && access.canReceive ? (
      <Button disabled={busy !== null} onClick={() => setReceiveOpen(true)}>
        {tSafe("inventory.transfers.details.actions.receive", "Receive items")}
      </Button>
    ) : undefined;

  const secondary: HeaderSecondary = [
    can && status === "requested" && access.canWithdrawRequest ? (
      <Button variant="secondary" disabled={busy !== null} onClick={() => void withdraw()}>
        {spinner("withdraw")}
        {tSafe("inventory.transfers.request.actions.withdraw", "Withdraw request")}
      </Button>
    ) : can && status === "requested" && access.canAnswerRequest ? (
      <Button variant="secondary" disabled={busy !== null} onClick={() => setDeclineOpen(true)}>
        {spinner("decline")}
        {tSafe("inventory.transfers.request.actions.decline", "Decline")}
      </Button>
    ) : can && status === "draft" && access.canEdit ? (
      <Button variant="secondary" asChild>
        <Link href={`/inventory/transfers/${transfer.id}/edit`}>{tSafe("inventory.transfers.details.actions.edit", "Edit")}</Link>
      </Button>
    ) : null,
    <Button key="back" variant="secondary" asChild>
      <Link href="/inventory/transfers">{tSafe("inventory.transfers.details.backToTransfers", "Back to transfers")}</Link>
    </Button>,
  ];

  return (
    <PageShell width="record" data-testid="transfer-details">
      <RecordHeader
        thumb={<IconTile icon={<Truck aria-hidden />} size="lg" />}
        title={transfer.number}
        status={<TransferStatusBadge status={status} />}
        meta={
          <span className="inline-flex flex-wrap items-center gap-1">
            {transfer.from.name}
            <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            {transfer.to.name}
          </span>
        }
        secondary={secondary}
        more={moreMenu}
        primary={primary}
      />

      {status === "requested" ? (
        <div className="rounded-control border border-status-violet-line bg-status-violet-soft px-3 py-2 text-small text-status-violet-ink" data-testid="transfer-request">
          {access.canAnswerRequest
            ? tSafe(
                "inventory.transfers.request.waitingForYou",
                "{to} asked {from} for this stock. Approve it to make it ready to ship, or decline it with a reason.",
                { to: transfer.to.name, from: transfer.from.name },
              )
            : tSafe("inventory.transfers.request.waitingForThem", "Waiting for {from} to approve or decline this request.", { from: transfer.from.name })}
        </div>
      ) : null}

      <Dialog open={shipOpen} onOpenChange={(open) => (busy === null ? setShipOpen(open) : undefined)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" data-testid="transfer-ship-serials">
          <DialogHeader>
            <DialogTitle>{tSafe("inventory.transfers.details.confirm.shipTitle", "Ship this transfer?")}</DialogTitle>
            <DialogDescription>{t("inventory.serials.transfer.shipHint", { from: transfer.from.name })}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            {serialShipItems.map((item) => (
              <div key={itemKey(item)} className="space-y-1">
                <p className="text-sm font-medium">{item.variantName ? `${item.name} / ${item.variantName}` : item.name}</p>
                <SerialPickField
                  idPrefix={`ship-${item.productId}`}
                  name={item.name}
                  quantity={item.quantity}
                  value={shipSerials[itemKey(item)] ?? []}
                  shelf={{ productId: item.productId, variantId: item.variantId, locationId: transfer.from.id }}
                  disabled={busy !== null}
                  onChange={(next) => setShipSerials((current) => ({ ...current, [itemKey(item)]: next }))}
                />
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={busy !== null} onClick={() => setShipOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button
              disabled={busy !== null || !shipNamed}
              onClick={() =>
                void run("ship", tSafe("inventory.transfers.details.shipped", "Transfer shipped"), {
                  serials: serialShipItems.map((item) => ({ productId: item.productId, variantId: item.variantId, serials: shipSerials[itemKey(item)] ?? [] })),
                }).then((done) => {
                  if (done) setShipOpen(false);
                })
              }
            >
              {spinner("ship")}
              {tSafe("inventory.transfers.details.actions.markInTransit", "Ship transfer")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={declineOpen} onOpenChange={(open) => (busy === null ? setDeclineOpen(open) : undefined)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{tSafe("inventory.transfers.request.declineTitle", "Decline this request?")}</DialogTitle>
            <DialogDescription>
              {tSafe("inventory.transfers.request.declineDescription", "{to} is told it will not come, with your reason.", { to: transfer.to.name })}
            </DialogDescription>
          </DialogHeader>
          <Textarea
            value={declineNote}
            maxLength={2000}
            rows={3}
            autoFocus
            placeholder={tSafe("inventory.transfers.request.declinePlaceholder", "e.g. We need these for an order of our own")}
            onChange={(event) => setDeclineNote(event.target.value)}
            aria-label={tSafe("inventory.transfers.request.declineReason", "Reason")}
          />
          <DialogFooter>
            <Button variant="outline" disabled={busy !== null} onClick={() => setDeclineOpen(false)}>
              {t("common.cancel")}
            </Button>
            <Button variant="destructive" disabled={busy !== null || !declineNote.trim()} onClick={() => void decline()}>
              {spinner("decline")}
              {tSafe("inventory.transfers.request.actions.decline", "Decline")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {transfer.shortLines > 0 ? (
        <div className="rounded-control border border-status-warning-line bg-status-warning-soft px-3 py-2 text-small text-status-warning-ink" data-testid="transfer-shortage">
          {tSafe(
            "inventory.transfers.details.shortage",
            "{lines, plural, one {# line needs} other {# lines need}} more stock than {from} has right now. Shipping will be refused until it is restocked or the draft is edited.",
            { lines: transfer.shortLines, from: transfer.from.name },
          )}
        </div>
      ) : null}

      <RecordLayout
        railLabel={tSafe("inventory.transfers.details.railLabel", "Transfer details")}
        lead={
          <Card>
            <CardHeader>
              <CardTitle>{tSafe("inventory.adjustments.itemsTitle", "Items")}</CardTitle>
            </CardHeader>
            <CardContent className="overflow-x-auto">
              <TableFrame bare tableClassName="min-w-[520px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>{tSafe("inventory.list.product", "Product")}</TableHead>
                    <TableHead className="text-end">{tSafe("inventory.transfers.details.columns.qty", "Qty")}</TableHead>
                    {status === "draft" || status === "ready_to_ship" ? (
                      <TableHead className="text-end">{tSafe("inventory.transfers.details.columns.available", "Available at source")}</TableHead>
                    ) : (
                      <>
                        <TableHead className="text-end">{tSafe("inventory.transfers.details.columns.received", "Received")}</TableHead>
                        <TableHead className="text-end">{tSafe("inventory.transfers.details.columns.rejected", "Rejected")}</TableHead>
                      </>
                    )}
                    {showCost ? <TableHead className="text-end">{tSafe("inventory.movements.unitCost", "Unit cost")}</TableHead> : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {transfer.items.map((item) => (
                    <TableRow key={`${item.productId}-${item.variantId ?? "main"}`}>
                      <TableCell>
                        <div className="font-medium">{item.variantName ? `${item.name} / ${item.variantName}` : item.name}</div>
                        {item.sku ? <div className="font-mono text-xs text-muted-foreground">{item.sku}</div> : null}
                      </TableCell>
                      <TableCell className="text-end tabular-nums">{formatQuantity(item.quantity)}</TableCell>
                      {status === "draft" || status === "ready_to_ship" ? (
                        <TableCell className={`text-end tabular-nums ${(item.availableAtSource ?? 0) < item.quantity ? "font-medium text-status-danger-ink" : ""}`}>
                          {formatQuantity(item.availableAtSource ?? 0)}
                        </TableCell>
                      ) : (
                        <>
                          <TableCell className="text-end tabular-nums">{formatQuantity(item.receivedQuantity)}</TableCell>
                          <TableCell className="text-end tabular-nums">{item.rejectedQuantity > 0 ? <span className="text-status-danger-ink">{formatQuantity(item.rejectedQuantity)}</span> : formatQuantity(0)}</TableCell>
                        </>
                      )}
                      {showCost ? <TableCell className="text-end tabular-nums">{typeof item.unitCost === "number" ? formatPrice(item.unitCost) : "—"}</TableCell> : null}
                    </TableRow>
                  ))}
                </TableBody>
              </TableFrame>
            </CardContent>
          </Card>
        }
        rail={
          <FactList
            title={tSafe("inventory.adjustments.detailsTitle", "Details")}
            facts={[
              { key: "created", label: tSafe("inventory.transfers.details.meta.created", "Created"), value: <DateCell date={transfer.createdAt} format="datetime" /> },
              { key: "units", label: tSafe("inventory.transfers.details.meta.totalUnits", "Total units"), value: formatQuantity(transfer.totalUnits) },
              { key: "shipped", label: tSafe("inventory.transfers.details.meta.shipped", "Shipped"), value: transfer.shippedAt ? <DateCell date={transfer.shippedAt} format="datetime" /> : null },
              { key: "completed", label: tSafe("inventory.transfers.details.meta.completed", "Completed"), value: transfer.completedAt ? <DateCell date={transfer.completedAt} format="datetime" /> : null },
              { key: "by", label: tSafe("inventory.adjustments.requestedBy", "Requested by"), value: transfer.createdBy },
              { key: "reference", label: tSafe("inventory.transfers.reference", "Reference"), value: transfer.reference },
              { key: "note", label: tSafe("inventory.adjustments.note", "Note"), value: transfer.note },
            ]}
          />
        }
      >
        <Card>
          <CardHeader>
            <CardTitle>{tSafe("inventory.transfers.history.title", "History")}</CardTitle>
          </CardHeader>
          <CardContent>
            <ol className="space-y-3" data-testid="transfer-history">
              {[...transfer.events].reverse().map((event) => (
                <li key={event.id} className="text-sm">
                  <p className="font-medium">{eventLabel(event.type)}</p>
                  <p className="text-xs text-muted-foreground">
                    <DateCell date={event.at} format="datetime" />
                    {event.actorName ? ` · ${event.actorName}` : ""}
                  </p>
                  {event.lines && event.lines.length > 0 ? (
                    <ul className="mt-1 text-xs text-muted-foreground">
                      {event.lines.map((line, index) => (
                        <li key={`${event.id}-${index}`}>
                          {line.name}:{" "}
                          {tSafe("inventory.transfers.history.receivedSummary", "{accepted} accepted, {rejected} rejected", {
                            accepted: formatQuantity(line.accepted),
                            rejected: formatQuantity(line.rejected),
                          })}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {event.note ? <p className="mt-1 text-xs italic text-muted-foreground">{event.note}</p> : null}
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>
      </RecordLayout>

      <TransferReceiveDialog
        transfer={transfer}
        open={receiveOpen}
        onOpenChange={setReceiveOpen}
        onReceived={() => router.refresh()}
      />
    </PageShell>
  );
}

