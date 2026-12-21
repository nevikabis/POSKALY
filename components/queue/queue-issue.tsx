"use client";

import * as React from "react";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { Loader2 } from "@/components/icons/i/loader-2";
import { MapPin } from "@/components/icons/i/map-pin";
import { Printer } from "@/components/icons/i/printer";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { EmptyState } from "@/components/common/empty-state";
import { Button, PlainButton } from "@/components/port/ui";
import { Input } from "@/components/ui/input";
import { describeApiError } from "@/lib/api/client";
import { printKioskTicket, queueTicketHtml } from "@/lib/port-shims/ticket-print";
import { cn } from "@/lib/utils";
import { useDsText } from "./ds-text";
import { call, query, refusalCode } from "./screen-client";

interface Choices {
  branchName: string;
  askPhone: boolean;
  services: Array<{ id: string; letter: string; name: string; note: string | null; colour: string | null; status: "active" | "paused"; waiting: number; estimateMinutes: number }>;
}

interface Issued {
  token: string;
  ticket: { token: string; label: string; serviceName: string; ahead: number; estimateMinutes: number; branchName: string };
  print: { header: string; footer: string; label: string; serviceName: string; branchName: string; issuedAt: string; print: boolean };
}

type PrintState = "idle" | "printing" | "done" | "failed";

/**
 * CG3 W4-T8 (OPS-D5): taking a queue number, `/{handle}/queue/issue?branch=`. A kiosk (`&kiosk=1`) shows touch tiles, one a
 * service ("A · Cashier · 4 waiting · about 18 min"), asks for a phone number when the branch does ("Get a text when it's
 * your turn", skippable), prints the ticket on its own printer (OPS-D8: "Printing your ticket…", "Take your ticket below",
 * or the number to remember when it could not print) and goes back to the start after ten seconds. On a phone (from the
 * branch's QR) the same choice leads to the live ticket page (`/queue/t/{token}`). A paused service is disabled; a kiosk
 * that cannot reach the server says to ask at the counter.
 */
export function QueueIssue({ branchId, kiosk }: { handle?: string; branchId: string | null; kiosk: boolean }) {
  const ds = useDsText();
  const [choices, setChoices] = React.useState<Choices | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [offline, setOffline] = React.useState(false);
  const [pick, setPick] = React.useState<Choices["services"][number] | null>(null);
  const [phone, setPhone] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [issued, setIssued] = React.useState<Issued | null>(null);
  const [printState, setPrintState] = React.useState<PrintState>("idle");

  const load = React.useCallback(async () => {
    if (!branchId) {
      setProblem(ds("issue.noBranch", "This page needs a branch. Ask at the counter."));
      return;
    }
    try {
      setChoices(await call<Choices>(`/api/public/queue/choices${query({ locationId: branchId })}`));
      setOffline(false);
      setProblem(null);
    } catch (error) {
      setOffline(true);
      setProblem(describeApiError(error, ds("issue.offline", "Cannot connect. Please ask at the counter.")));
    }
  }, [branchId, ds]);

  React.useEffect(() => {
    void load();
    const timer = window.setInterval(() => !pick && !issued && void load(), 30_000);
    return () => window.clearInterval(timer);
  }, [load, pick, issued]);

  const reset = React.useCallback(() => {
    setPick(null);
    setPhone("");
    setIssued(null);
    setPrintState("idle");
    void load();
  }, [load]);

  async function take(service: Choices["services"][number], withPhone: string | null) {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const done = await call<Issued>("/api/public/queue/tickets", { method: "POST", body: { locationId: branchId, serviceId: service.id, phone: withPhone, source: kiosk ? "kiosk" : "page" } });
      if (!kiosk) {
        window.location.assign(`/queue/t/${done.token}`);
        return;
      }
      setIssued(done);
      if (done.print.print) {
        setPrintState("printing");
        const ok = await printKioskTicket(queueTicketHtml({ ...done.print }));
        setPrintState(ok ? "done" : "failed");
      }
    } catch (error) {
      setProblem(refusalCode(error) === "QUEUE_SERVICE_PAUSED" ? ds("issue.paused", "Not available now") : describeApiError(error, ds("issue.failed", "We could not give you a number. Please ask at the counter.")));
    } finally {
      setBusy(false);
    }
  }

  // A kiosk goes back to its start ten seconds after the ticket.
  React.useEffect(() => {
    if (!issued || !kiosk) return;
    const timer = window.setTimeout(reset, 10_000);
    return () => window.clearTimeout(timer);
  }, [issued, kiosk, reset]);

  const text = kiosk ? "text-3xl font-semibold" : "text-title-1";
  // No branch in the address: nothing to load, so no loader; the page says so as an empty state.
  const noBranch = !branchId;

  if (issued) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-background p-6 text-center" data-queue-ticket={issued.ticket.label}>
        <div className="w-full max-w-lg space-y-4">
          <p className="text-2xl text-ink-2">{ds("issue.yourNumber", "Your number")}</p>
          <p className="text-7xl font-bold tabular-nums">{issued.ticket.label}</p>
          <p className="text-xl text-ink-2">
            {ds("ticket.aheadCount", "{n, plural, =0 {Nobody ahead} one {# person ahead} other {# people ahead}} · about {m} min", { n: issued.ticket.ahead, m: issued.ticket.estimateMinutes })}
          </p>
          <p role="status" className="flex items-center justify-center gap-2 text-xl">
            {printState === "printing" ? (
              <>
                <Printer aria-hidden className="size-5" /> {ds("issue.printing", "Printing your ticket…")}
              </>
            ) : printState === "done" ? (
              <>
                <CircleCheck aria-hidden className="size-5 text-status-success" /> {ds("issue.take", "Take your ticket below")}
              </>
            ) : printState === "failed" ? (
              <>
                <TriangleAlert aria-hidden className="size-5 text-status-warning" /> {ds("issue.printFailed", "We could not print. Remember your number: {label}", { label: issued.ticket.label })}
              </>
            ) : null}
          </p>
          <Button size="lg" className="h-14 px-8 text-lg" onClick={reset}>
            {ds("issue.done", "Done")}
          </Button>
        </div>
      </main>
    );
  }

  if (pick && choices?.askPhone) {
    return (
      <main className="flex min-h-dvh items-center justify-center bg-background p-6" data-queue-phone="">
        <div className="w-full max-w-md space-y-5">
          <h1 className="text-title-1">{ds("issue.phoneTitle", "Get a text when it's your turn")}</h1>
          <Input type="tel" inputMode="tel" autoComplete="tel" value={phone} onChange={(event) => setPhone(event.target.value)} className="h-14 text-lg" aria-label={ds("issue.phone", "Phone number")} />
          {problem ? (
            <p role="alert" className="text-lg text-destructive">
              {problem}
            </p>
          ) : null}
          <div className="flex gap-3">
            <Button size="lg" className="h-14 flex-1 text-lg" disabled={busy || !phone.trim()} onClick={() => void take(pick, phone.trim())}>
              {busy ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}
              {ds("issue.textMe", "Text me")}
            </Button>
            <Button size="lg" variant="ghost" className="h-14 text-lg" disabled={busy} onClick={() => void take(pick, null)}>
              {ds("issue.skip", "Skip")}
            </Button>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-dvh flex-col bg-background" data-queue-issue="">
      <header className="border-b border-border">
        <div className="mx-auto flex h-20 w-full max-w-5xl items-center justify-between px-6">
          <span className="text-2xl font-semibold">{choices?.branchName ?? ""}</span>
        </div>
      </header>
      <section className="mx-auto w-full max-w-5xl flex-1 space-y-6 p-6">
        {noBranch ? (
          <EmptyState
            kind="empty"
            icon={<MapPin />}
            title={ds("issue.askAtCounter", "Ask at the counter")}
            description={ds("issue.noBranch", "This page needs a branch. Ask at the counter.")}
          />
        ) : null}
        <h1 className={noBranch ? "sr-only" : text}>{ds("issue.title", "What do you need today?")}</h1>
        {problem && !noBranch ? (
          <p role="alert" className="rounded-card border border-border bg-card p-4 text-xl text-ink-2">
            {problem}
          </p>
        ) : null}
        {!choices && !offline && !noBranch ? <Loader2 aria-hidden className="size-6 animate-spin text-ink-3" /> : null}
        {choices && choices.services.length === 0 ? <p className="text-xl text-ink-2">{ds("issue.none", "No service is open now.")}</p> : null}
        <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(100%,240px),1fr))]">
          {(choices?.services ?? []).map((service) => (
            <PlainButton
              key={service.id}
              type="button"
              disabled={busy || service.status === "paused"}
              onClick={() => (choices?.askPhone ? setPick(service) : void take(service, null))}
              className={cn("flex min-h-40 flex-col items-start justify-between rounded-card border border-border bg-card p-5 text-start shadow-card transition focus-visible:ring-2 focus-visible:ring-ring enabled:hover:border-action disabled:opacity-60")}
              data-queue-service={service.letter}
            >
              <span className="flex size-12 items-center justify-center rounded-xl bg-action-soft text-title-1 font-bold text-action-ink" style={service.colour ? { backgroundColor: service.colour, color: "#fff" } : undefined}>
                {service.letter}
              </span>
              <span>
                <span className="block text-2xl font-semibold">{service.name}</span>
                <span className="block text-lg text-ink-2">
                  {service.status === "paused" ? ds("issue.paused", "Not available now") : ds("issue.waiting", "{n} waiting · about {m} min", { n: service.waiting, m: service.estimateMinutes })}
                </span>
              </span>
            </PlainButton>
          ))}
        </div>
      </section>
    </main>
  );
}
