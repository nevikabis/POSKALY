"use client";

import { useCallback, useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Mail } from "@/components/icons/i/mail";
import { MessageSquare } from "@/components/icons/i/message-square";
import { Smartphone } from "@/components/icons/i/smartphone";
import { EmptyState } from "@/components/common/empty-state";
import { StatStrip, StatStripCell, StatStripSkeleton } from "@/components/common/stat-strip";
import { StatusBadge } from "@/components/common/status-badge";
import { TableFrame } from "@/components/common/table-frame";
import type { CustomerTabContext } from "@/components/customers/customer-tabs";
import { CUSTOMER_MESSAGES_CHANGED, SendMessageDialog } from "@/components/customers/send-message-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { CustomerMessageRow, CustomerMessageSummary } from "@/lib/marketing/customer-messages";
import type { ConsentState, CustomerMessageStatus } from "@/lib/marketing/marketing-values";

type History = { rows: CustomerMessageRow[]; next: string | null };


/**
 * A customer's Messages tab (docs/CRM_PLAN.md §4.5): every message posify
 * sent them — receipts, reminders, offers — newest first, with where it went,
 * what it said (an email's subject), how it stands with the carrier or the
 * mail server, and who sent it. The strip above: how many, this month's, the
 * last offer, and whether they agree to offers by SMS and by email. "Send
 * message" (marketing.send) opens the dialog of P15; the list reads itself
 * again after any message to this customer, from here or the page header.
 */
export function CustomerMessagesTab({ customer, permissions }: CustomerTabContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const [summary, setSummary] = useState<CustomerMessageSummary | null>(null);
  const [rows, setRows] = useState<CustomerMessageRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [sendOpen, setSendOpen] = useState(false);
  // Read again after a message from this tab or the page header (CRM W3-A).
  const [version, setVersion] = useState(0);
  const canSend = hasPermission(permissions, "marketing.send");

  useEffect(() => {
    const onSent = (event: Event) => {
      if ((event as CustomEvent<{ customerId?: string }>).detail?.customerId === customer.id) setVersion((current) => current + 1);
    };
    window.addEventListener(CUSTOMER_MESSAGES_CHANGED, onSent);
    return () => window.removeEventListener(CUSTOMER_MESSAGES_CHANGED, onSent);
  }, [customer.id]);

  const failed = useCallback(
    (error: unknown) => toast.error(describeApiError(error, tSafe("customers.messages.loadFailed", "The messages could not be loaded"))),
    [tSafe],
  );

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ summary: CustomerMessageSummary; history: History }>(`/api/customers/${customer.id}/messages`)
      .then((data) => {
        if (!live) return;
        setSummary(data.summary);
        setRows(data.history.rows);
        setNext(data.history.next);
      })
      .catch(failed)
      .finally(() => live && setLoaded(true));
    return () => {
      live = false;
    };
  }, [customer.id, failed, version]);

  const loadMore = async () => {
    if (!next) return;
    setLoadingMore(true);
    try {
      const data = await apiClient.get<{ history: History }>(`/api/customers/${customer.id}/messages`, { query: { before: next } });
      setRows((current) => [...current, ...data.history.rows]);
      setNext(data.history.next);
    } catch (error) {
      failed(error);
    } finally {
      setLoadingMore(false);
    }
  };

  const when = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" });
  const consent = (state: ConsentState) =>
    ({
      not_asked: tSafe("customers.messages.consent.not_asked", "Not asked"),
      subscribed: tSafe("customers.messages.consent.subscribed", "Agreed to offers"),
      unsubscribed: tSafe("customers.messages.consent.unsubscribed", "Said no to offers"),
      invalid: tSafe("customers.messages.consent.invalid", "Cannot be reached"),
    })[state];
  const kindLabel = (row: CustomerMessageRow) =>
    ({
      automatic: tSafe("customers.messages.kind.automatic", "Automatic"),
      promotional: tSafe("customers.messages.kind.promotional", "Offer"),
      service: tSafe("customers.messages.kind.service", "Service"),
    })[row.kind];
  const eventLabel = (event: string | null) => (event ? tSafe(`marketing.templates.events.${event}.name`, event) : null);
  const statusLabel = (status: CustomerMessageStatus) =>
    ({
      queued: tSafe("customers.messages.status.queued", "Waiting"),
      sent: tSafe("customers.messages.status.sent", "Sent"),
      delivered: tSafe("customers.messages.status.delivered", "Delivered"),
      failed: tSafe("customers.messages.status.failed", "Failed"),
      cancelled: tSafe("customers.messages.status.cancelled", "Cancelled"),
    })[status];

  return (
    <div className="space-y-4" data-testid="customer-messages-tab">
      {!summary ? (
        loaded ? null : <StatStripSkeleton items={5} />
      ) : (
        <StatStrip>
          <StatStripCell label={tSafe("customers.messages.summary.total", "Messages")} value={format.number(summary.total)} strong />
          <StatStripCell label={tSafe("customers.messages.summary.thisMonth", "This month")} value={format.number(summary.thisMonth)} />
          <StatStripCell
            label={tSafe("customers.messages.summary.lastOffer", "Last offer")}
            value={summary.lastOfferAt ? format.dateTime(new Date(summary.lastOfferAt), { dateStyle: "medium" }) : tSafe("customers.messages.summary.never", "Never")}
          />
          <StatStripCell label={tSafe("customers.messages.summary.smsConsent", "Offers by SMS")} value={consent(summary.smsConsent)} />
          <StatStripCell label={tSafe("customers.messages.summary.emailConsent", "Offers by email")} value={consent(summary.emailConsent)} />
        </StatStrip>
      )}

      <Card className="min-w-0">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <CardTitle>{tSafe("customers.messages.title", "Messages sent")}</CardTitle>
          {canSend ? (
            <Button type="button" size="sm" variant="secondary" onClick={() => setSendOpen(true)} data-testid="messages-tab-send">
              <MessageSquare className="size-4" aria-hidden />
              {tSafe("marketing.sendMessage.open", "Send message")}
            </Button>
          ) : null}
        </CardHeader>
        <CardContent className="overflow-x-auto p-0 sm:px-6 sm:pb-6">
          {!loaded ? (
            <div className="px-6 pb-6 sm:px-0 sm:pb-0">
              <Skeleton className="h-24 w-full" />
            </div>
          ) : rows.length === 0 ? (
            <EmptyState
              kind="empty"
              size="sm"
              icon={<MessageSquare />}
              title={tSafe("customers.messages.empty", "Nothing sent to this customer yet. Receipts, reminders and offers will be listed here.")}
            />
          ) : (
            <TableFrame bare className="mx-6 sm:mx-0">
              <TableHeader>
                <TableRow>
                  <TableHead>{tSafe("customers.messages.columns.date", "Date")}</TableHead>
                  <TableHead>{tSafe("customers.messages.columns.channel", "By")}</TableHead>
                  <TableHead>{tSafe("customers.messages.columns.kind", "Kind")}</TableHead>
                  <TableHead>{tSafe("customers.messages.columns.text", "Text or subject")}</TableHead>
                  <TableHead>{tSafe("customers.messages.columns.status", "Status")}</TableHead>
                  <TableHead>{tSafe("customers.messages.columns.by", "Sent by")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.id}>
                    <TableCell className="text-sm whitespace-nowrap">{when(row.at)}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      <span className="flex items-center gap-1.5 text-sm" title={row.to}>
                        {row.channel === "sms" ? <Smartphone className="size-4" aria-hidden /> : <Mail className="size-4" aria-hidden />}
                        {row.channel === "sms" ? tSafe("customers.messages.channel.sms", "SMS") : tSafe("customers.messages.channel.email", "Email")}
                      </span>
                      <span className="text-muted-foreground block text-xs">{row.to}</span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Badge variant={row.kind === "promotional" ? "info" : "neutral"}>{kindLabel(row)}</Badge>
                      {eventLabel(row.event) ? <span className="text-muted-foreground block text-xs">{eventLabel(row.event)}</span> : null}
                    </TableCell>
                    <TableCell className="min-w-[16rem] text-sm">
                      {row.bodyOrSubject}
                      {row.channel === "sms" && row.segments && row.segments > 1 ? (
                        <span className="text-muted-foreground ms-1 text-xs">
                          {tSafe("customers.messages.segments", "({count} SMS)", { count: row.segments })}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-sm">
                      <StatusBadge domain="customerMessage" state={row.status} look="cell" label={statusLabel(row.status)} />
                      {row.status === "failed" && row.error ? <span className="text-muted-foreground block max-w-[16rem] text-xs">{row.error}</span> : null}
                    </TableCell>
                    <TableCell className="text-sm whitespace-nowrap">{row.sentByName || tSafe("customers.messages.bySystem", "Automatic")}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </TableFrame>
          )}
          {next ? (
            <div className="flex justify-center px-6 py-3 sm:px-0 sm:pb-0">
              <Button type="button" variant="secondary" size="sm" disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore ? <Loader2 className="size-4 animate-spin" /> : null}
                {tSafe("customers.messages.loadMore", "Load more")}
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>
      {canSend ? <SendMessageDialog customer={customer} open={sendOpen} onOpenChange={setSendOpen} /> : null}
    </div>
  );
}
