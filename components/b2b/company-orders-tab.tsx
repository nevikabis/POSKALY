"use client";

import { useState } from "react";
import { ClipboardList } from "@/components/icons/i/clipboard-list";
import Link from "@/components/language/link";
import { EmptyState } from "@/components/common/empty-state";
import { StatusMark } from "@/components/patterns/status-mark";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { SALES_ORDER_STATUS } from "@/components/sales-orders/status";
import { b2b, dayText, money, num, type CompanyOrder, type CompanyRequest } from "./b2b-api";
import { B2B_REQUEST_STATUS } from "./b2b-status";
import { useB2bText } from "./b2b-text";
import { useB2bLoad } from "./use-b2b-load";

/**
 * CG3 W3-T10 (COM-B1 Orders): a company's sales orders and what its buyers sent that waits for the business: order
 * requests over a buyer's limit (an approver of the company answers them in the portal) and quote requests, which the
 * business answers here with "Make quotation" (`quotations.create`).
 */
export function CompanyOrdersTab({ customerId, canQuote }: { customerId: string; canQuote: boolean }) {
  const bt = useB2bText();
  const orders = useB2bLoad<{ items: CompanyOrder[] }>(`/api/v1/b2b/companies/${customerId}/orders`);
  const requests = useB2bLoad<{ items: CompanyRequest[] }>(`/api/v1/b2b/companies/${customerId}/requests`);
  const [busy, setBusy] = useState<string | null>(null);

  const makeQuotation = async (request: CompanyRequest) => {
    setBusy(request.id);
    try {
      const made = await b2b<{ quotationId: string; number: string }>(`/api/v1/b2b/requests/${request.id}/quotation`, { method: "POST", body: {} });
      toast.success(bt("orders.quoted", "Quotation {number} sent", { number: made.number }));
      requests.reload();
    } catch (error) {
      toast.error(describeApiError(error, bt("common.failed", "This did not save.")));
    } finally {
      setBusy(null);
    }
  };

  const open = requests.status === "ready" ? requests.data.items.filter((request) => request.status === "awaiting_approval" || (request.kind === "quote" && !request.quotationId)) : [];
  const requestWord = (status: CompanyRequest["status"]) =>
    status === "awaiting_approval" ? bt("status.awaitingApproval", "Waiting for approval") : status === "quote_requested" ? bt("status.quoteRequested", "Quote requested") : status === "approved" ? bt("status.approved", "Approved") : bt("status.rejected", "Rejected");

  return (
    <section className="flex flex-col gap-6" data-testid="b2b-company-orders">
      {open.length > 0 ? (
        <div className="flex flex-col gap-3">
          <h2 className="text-title-2">{bt("orders.requests", "Waiting for you")}</h2>
          <div className="overflow-x-auto rounded-card border border-border bg-card shadow-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{bt("orders.request", "Request")}</TableHead>
                  <TableHead>{bt("orders.placedBy", "Placed by")}</TableHead>
                  <TableHead>{bt("orders.date", "Date")}</TableHead>
                  <TableHead className="text-end">{bt("orders.total", "Total")}</TableHead>
                  <TableHead>{bt("orders.status", "Status")}</TableHead>
                  <TableHead className="w-40" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {open.map((request) => (
                  <TableRow key={request.id}>
                    <TableCell className="font-mono text-small">{request.number}</TableCell>
                    <TableCell>{request.placedBy}</TableCell>
                    <TableCell>{dayText(request.createdAt)}</TableCell>
                    <TableCell className="text-end tabular-nums">{money(request.total, request.currency)}</TableCell>
                    <TableCell><StatusMark entry={B2B_REQUEST_STATUS[request.status]} look="cell" label={requestWord(request.status)} /></TableCell>
                    <TableCell className="text-end">
                      {request.kind === "quote" && canQuote ? (
                        <Button size="sm" variant="secondary" disabled={busy === request.id} onClick={() => void makeQuotation(request)}>{bt("orders.makeQuotation", "Make quotation")}</Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : null}

      <div className="flex flex-col gap-3">
        <h2 className="text-title-2">{bt("orders.title", "Orders")}</h2>
        {orders.status === "loading" ? <Skeleton className="h-40 w-full rounded-card" /> : null}
        {orders.status === "error" ? (
          orders.forbidden ? (
            <EmptyState kind="forbidden" title={bt("common.noAccess", "You cannot see this")} description={bt("common.askOwnerOrders", "Ask the owner for access to sales orders.")} />
          ) : (
            <div role="alert" className="flex items-center justify-between gap-3 rounded-card border border-status-danger-line bg-status-danger-soft px-4 py-3 text-body text-status-danger-ink">
              <span>{orders.message || bt("common.loadFailed", "This did not load.")}</span>
              <Button variant="secondary" size="sm" onClick={orders.reload}>{bt("common.tryAgain", "Try again")}</Button>
            </div>
          )
        ) : null}
        {orders.status === "ready" && orders.data.items.length === 0 ? <EmptyState kind="empty" icon={<ClipboardList aria-hidden />} title={bt("orders.empty", "No orders yet")} /> : null}
        {orders.status === "ready" && orders.data.items.length > 0 ? (
          <div className="overflow-x-auto rounded-card border border-border bg-card shadow-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{bt("orders.number", "Order")}</TableHead>
                  <TableHead>{bt("orders.date", "Date")}</TableHead>
                  <TableHead>{bt("orders.po", "PO")}</TableHead>
                  <TableHead>{bt("orders.placedBy", "Placed by")}</TableHead>
                  <TableHead className="text-end">{bt("orders.delivered", "Delivered")}</TableHead>
                  <TableHead className="text-end">{bt("orders.total", "Total")}</TableHead>
                  <TableHead>{bt("orders.status", "Status")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {orders.data.items.map((order) => (
                  <TableRow key={order.id}>
                    <TableCell><Link href={`/sales/orders/${order.id}`} className="font-mono text-small text-action-ink underline-offset-2 hover:underline">{order.number}</Link></TableCell>
                    <TableCell>{dayText(order.createdAt)}</TableCell>
                    <TableCell>{order.customerPo ?? ""}</TableCell>
                    <TableCell>{order.placedBy ?? ""}</TableCell>
                    <TableCell className="text-end tabular-nums">{bt("orders.deliveredOf", "{done} of {all}", { done: num(order.delivered), all: num(order.ordered) })}</TableCell>
                    <TableCell className="text-end tabular-nums">{money(order.total, order.currency)}</TableCell>
                    <TableCell><StatusMark entry={SALES_ORDER_STATUS[order.status]} look="cell" label={orderWord(bt, order.status)} /></TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function orderWord(bt: ReturnType<typeof useB2bText>, status: CompanyOrder["status"]): string {
  const words: Record<CompanyOrder["status"], string> = {
    draft: bt("orderStatus.draft", "Draft"),
    confirmed: bt("orderStatus.confirmed", "Confirmed"),
    partly_delivered: bt("orderStatus.partlyDelivered", "Partly delivered"),
    delivered: bt("orderStatus.delivered", "Delivered"),
    closed: bt("orderStatus.closed", "Closed"),
    cancelled: bt("orderStatus.cancelled", "Cancelled"),
  };
  return words[status];
}
