"use client";

import * as React from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { PublicDocumentCard, PublicStateCard } from "@/components/patterns/public-page";
import { StatusTimeline } from "@/components/patterns/status-timeline";
import { Button } from "@/components/port/ui";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { describeApiError } from "@/lib/api/client";
import { useDsText } from "./ds-text";
import { call } from "./screen-client";

interface Ticket {
  token: string;
  label: string;
  serviceName: string;
  status: "waiting" | "called" | "serving" | "served" | "no_show" | "transferred" | "left";
  ahead: number;
  estimateMinutes: number;
  counterLabel: string | null;
  branchName: string;
}

const READ_MS = 5000;

/**
 * CG3 W4-T8 (OPS-D5, phone version): `/{handle}/queue/t/{token}`: the customer's own ticket, live. "Ticket A-042" with a
 * steps tracker (Waiting, Called, Served) and "{n} people ahead"; when called, "Go to counter 3" (and the phone vibrates);
 * Quiet "Leave the queue" asks first. The secret in the link is the credential; a link that opens nothing is "not found".
 */
export function QueueTicketPage({ handle, token }: { handle?: string; token: string }) {
  const ds = useDsText();
  void handle;
  const [ticket, setTicket] = React.useState<Ticket | null>(null);
  const [state, setState] = React.useState<"loading" | "ready" | "missing" | "error">("loading");
  const [ask, setAsk] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const was = React.useRef<Ticket["status"] | null>(null);

  const read = React.useCallback(async () => {
    try {
      const next = await call<Ticket>(`/api/public/queue/tickets/${encodeURIComponent(token)}`);
      if (was.current && was.current !== "called" && next.status === "called") navigator.vibrate?.([300, 120, 300]);
      was.current = next.status;
      setTicket(next);
      setState("ready");
    } catch (error) {
      const status = error && typeof error === "object" && "status" in error ? (error as { status: unknown }).status : null;
      setState(status === 404 ? "missing" : (current) => (current === "ready" ? "ready" : "error"));
    }
  }, [token]);

  React.useEffect(() => {
    void read();
    const timer = window.setInterval(() => document.visibilityState === "visible" && void read(), READ_MS);
    return () => window.clearInterval(timer);
  }, [read]);

  async function leave() {
    setAsk(false);
    try {
      setTicket(await call<Ticket>(`/api/public/queue/tickets/${encodeURIComponent(token)}/leave`, { method: "POST" }));
    } catch (error) {
      setProblem(describeApiError(error, ds("ticket.leaveFailed", "You cannot leave now.")));
    }
  }

  if (state === "loading") {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-background">
        <Loader2 aria-hidden className="size-6 animate-spin text-ink-3" />
      </main>
    );
  }
  if (state === "missing" || state === "error" || !ticket) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-background p-4">
        <PublicStateCard kind={state === "missing" ? "not_found" : "error"} title={state === "missing" ? ds("ticket.missing", "We could not find this ticket") : undefined} body={state === "missing" ? ds("ticket.askCounter", "Ask at the counter for a new number.") : undefined} onRetry={state === "error" ? () => void read() : undefined} />
      </main>
    );
  }

  const stepIndex = ticket.status === "waiting" ? 0 : ticket.status === "called" || ticket.status === "serving" ? 1 : 2;
  const closed = ticket.status === "left" || ticket.status === "no_show";
  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-4" data-queue-live={ticket.status}>
      <PublicDocumentCard title={ds("ticket.title", "Ticket {label}", { label: ticket.label })} meta={`${ticket.branchName} · ${ticket.serviceName}`}>
        {ticket.status === "called" || ticket.status === "serving" ? (
          <p role="status" className="rounded-card bg-status-info-soft p-4 text-title-1 text-status-info-ink">
            {ds("ticket.goTo", "Go to counter {counter}", { counter: ticket.counterLabel ?? "" })}
          </p>
        ) : null}
        {closed ? <p className="text-body text-ink-2">{ticket.status === "left" ? ds("ticket.left", "You left the queue.") : ds("ticket.noShow", "Your number was called and nobody came. Take a new number at the counter.")}</p> : null}
        {!closed ? (
          <StatusTimeline
            variant="steps"
            steps={[
              { id: "waiting", label: ds("ticket.waiting", "Waiting"), state: stepIndex > 0 ? "done" : "current" },
              { id: "called", label: ds("ticket.called", "Called"), state: stepIndex > 1 ? "done" : stepIndex === 1 ? "current" : "later" },
              { id: "served", label: ds("ticket.served", "Served"), state: stepIndex === 2 ? "current" : "later" },
            ]}
          />
        ) : null}
        {ticket.status === "waiting" ? (
          <p className="text-body text-ink-2">{ds("ticket.aheadCount", "{n, plural, =0 {Nobody ahead} one {# person ahead} other {# people ahead}} · about {m} min", { n: ticket.ahead, m: ticket.estimateMinutes })}</p>
        ) : null}
        {problem ? (
          <p role="alert" className="text-small text-destructive">
            {problem}
          </p>
        ) : null}
        {ticket.status === "waiting" ? (
          <Button variant="secondary" onClick={() => setAsk(true)}>
            {ds("ticket.leave", "Leave the queue")}
          </Button>
        ) : null}
      </PublicDocumentCard>
      <ConfirmDialog
        open={ask}
        onOpenChange={setAsk}
        onConfirm={() => void leave()}
        type="warning"
        title={ds("ticket.leave", "Leave the queue")}
        description={ds("ticket.leaveAsk", "Leave the queue? Your number {label} will be cancelled.", { label: ticket.label })}
        confirmText={ds("ticket.leaveConfirm", "Leave")}
        cancelText={ds("ticket.stay", "Stay")}
      />
    </main>
  );
}
