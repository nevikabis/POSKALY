"use client";

import * as React from "react";
import { ArrowRightLeft } from "@/components/icons/i/arrow-right-left";
import { Clock } from "@/components/icons/i/clock";
import { CircleCheck } from "@/components/icons/filled/circle-check";
import { LogOut } from "@/components/icons/i/log-out";
import { Megaphone } from "@/components/icons/i/megaphone";
import { UserRound } from "@/components/icons/filled/user-round";
import { UserX } from "@/components/icons/i/user-x";
import { StatusMark } from "@/components/patterns/status-mark";
import Link from "@/components/language/link";
import { Button } from "@/components/port/ui";
import { EmptyState } from "@/components/common/empty-state";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { Input } from "@/components/ui/input";
import { searchCustomers } from "@/components/appointments/appointments-client";
import { toast } from "@/components/ui/toast-notification";
import { FiltersBar } from "@/components/common/filters-bar";
import { NativeSelect } from "@/components/ui/native-select";
import { describeApiError } from "@/lib/api/client";
import type { StatusEntry } from "@/lib/status-registry";
import { cn } from "@/lib/utils";
import { useDsText } from "./ds-text";
import { call, refusalCode } from "./screen-client";
import { keepChoice, keptChoice, useBranches } from "./use-branches";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { useShell } from "@/components/shell/shell-provider";

interface Counter {
  id: string;
  name: string;
  boardLabel: string;
  status: "open" | "closed" | "archived";
}
interface Service {
  id: string;
  letter: string;
  name: string;
}
interface Ticket {
  id: string;
  label: string;
  serviceName: string;
  status: keyof typeof STATUS;
  phoneEnding: string | null;
  waitedMinutes: number;
  recalls: number;
  counterLabel: string | null;
  /** CLN-B (D-942): who holds it (the customer, or the name typed at the desk); absent on an older server. */
  customerName?: string | null;
}
interface Console {
  counter: Counter;
  current: Ticket | null;
  byService: Array<{ serviceId: string; letter: string; name: string; waiting: number; longestWaitMinutes: number; long: boolean }>;
  next: Ticket[];
  stats: { servedToday: number; averageWaitMinutes: number };
}

/** K0 entries for a ticket's states (OPS-D6): family, icon and the word's key. */
export const STATUS = {
  waiting: { family: "neutral", icon: Clock, labelKey: "cg3Ds.ticketStatus.waiting" },
  called: { family: "info", icon: Megaphone, labelKey: "cg3Ds.ticketStatus.called" },
  serving: { family: "info", icon: UserRound, labelKey: "cg3Ds.ticketStatus.serving" },
  served: { family: "success", icon: CircleCheck, labelKey: "cg3Ds.ticketStatus.served" },
  no_show: { family: "warning", icon: UserX, labelKey: "cg3Ds.ticketStatus.no_show" },
  transferred: { family: "neutral", icon: ArrowRightLeft, labelKey: "cg3Ds.ticketStatus.transferred" },
  left: { family: "neutral", icon: LogOut, labelKey: "cg3Ds.ticketStatus.left" },
} as const satisfies Record<string, StatusEntry>;

const READ_MS = 5000;

/**
 * CG3 W4-T8 (OPS-D6): the counter console, `/{handle}/queue`. One focal number, "Now serving", and one Primary, "Call next"
 * (it finishes the current ticket and calls the next; two counters calling together never get the same ticket). Recall
 * ("1 of 2"), No-show and Transfer sit beside it; "Waiting" lists each service's count and longest wait (warning ink past
 * twice the average) and the next five. Keys: Space or Enter calls next, R recalls, N marks a no-show, T transfers. A closed
 * counter's Primary is "Open counter". On a phone the page is one column and "Call next" is a sticky bottom bar.
 */
export function QueueConsole() {
  const ds = useDsText();
  // "Book now" only where the business books (the appointments feature open).
  const books = useShell()?.features?.includes("appointments.booking") === true;
  const { branches, ready } = useBranches();
  const [branchId, setBranchId] = React.useState("");
  const [counters, setCounters] = React.useState<Counter[]>([]);
  const [services, setServices] = React.useState<Service[]>([]);
  const [counterId, setCounterId] = React.useState("");
  const [view, setView] = React.useState<Console | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [forbidden, setForbidden] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [transfer, setTransfer] = React.useState(false);
  // CLN-B (D-942): the service the desk is giving a number for (the dialog asks who it is for).
  const [giving, setGiving] = React.useState<Service | null>(null);

  React.useEffect(() => {
    if (!ready || branchId || branches.length === 0) return;
    const kept = keptChoice("posify.queue.branch");
    setBranchId(branches.some((branch) => branch.id === kept) ? kept! : branches[0]!.id);
  }, [ready, branches, branchId]);

  React.useEffect(() => {
    if (!branchId) return;
    keepChoice("posify.queue.branch", branchId);
    let live = true;
    call<{ counters: Counter[]; services: Service[] }>(`/api/queue/options?locationId=${branchId}`)
      .then((answer) => {
        if (!live) return;
        setCounters(answer.counters);
        setServices(answer.services);
        const kept = keptChoice(`posify.queue.counter.${branchId}`);
        setCounterId(answer.counters.some((counter) => counter.id === kept) ? kept! : (answer.counters[0]?.id ?? ""));
      })
      .catch((error) => {
        if (!live) return;
        setForbidden(refusalCode(error) === "FORBIDDEN" || (error as { status?: number })?.status === 403);
        setProblem(describeApiError(error, ds("console.loadFailed", "Could not load the queue.")));
      });
    return () => {
      live = false;
    };
  }, [branchId, ds]);

  const read = React.useCallback(async () => {
    if (!counterId) return;
    try {
      setView(await call<Console>(`/api/queue/counters/${counterId}/console`));
      setProblem(null);
    } catch (error) {
      setProblem(describeApiError(error, ds("console.loadFailed", "Could not load the queue.")));
    }
  }, [counterId, ds]);

  React.useEffect(() => {
    setView(null);
    if (!counterId) return;
    keepChoice(`posify.queue.counter.${branchId}`, counterId);
    void read();
    const timer = window.setInterval(() => document.visibilityState === "visible" && void read(), READ_MS);
    return () => window.clearInterval(timer);
  }, [counterId, branchId, read]);

  const act = React.useCallback(
    async (path: string, body?: unknown) => {
      if (busy) return;
      setBusy(true);
      try {
        await call(path, { method: "POST", ...(body !== undefined ? { body } : {}) });
        setProblem(null);
      } catch (error) {
        setProblem(describeApiError(error, ds("console.failed", "That did not go through.")));
      } finally {
        setBusy(false);
        await read();
      }
    },
    [busy, read, ds],
  );

  // Clinic port B (posmic D-797 + CLN-B, D-942): the desk gives a walk-in a number itself (no kiosk needed), with the patient
  // when the desk names one (a customer picked, or a name typed) and a phone, so the console and the serial text carry them.
  const give = React.useCallback(
    async (serviceId: string, holder: GiveHolder = {}): Promise<boolean> => {
      if (busy || !branchId) return false;
      setBusy(true);
      try {
        const issued = await call<{ ticket: { label: string }; customerName?: string | null }>("/api/queue/tickets", { method: "POST", body: { locationId: branchId, serviceId, ...giveBody(holder) } });
        toast.success(issued.customerName ? ds("console.givenTo", "Number {label} given to {name}", { label: issued.ticket.label, name: issued.customerName }) : ds("console.given", "Number {label} given", { label: issued.ticket.label }));
        setProblem(null);
        return true;
      } catch (error) {
        toast.error(describeApiError(error, ds("console.failed", "That did not go through.")));
        return false;
      } finally {
        setBusy(false);
        await read();
      }
    },
    [busy, branchId, read, ds],
  );

  const open = view?.counter.status === "open";
  const current = view?.current ?? null;
  const waitingTotal = (view?.byService ?? []).reduce((sum, row) => sum + row.waiting, 0);
  const callNext = React.useCallback(() => (open ? act(`/api/queue/counters/${counterId}/call-next`) : act(`/api/queue/counters/${counterId}/open`)), [open, act, counterId]);

  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(target.tagName) || target.isContentEditable)) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === " " || event.key === "Enter") {
        event.preventDefault();
        void callNext();
      } else if (event.key.toLowerCase() === "r" && current) void act(`/api/queue/tickets/${current.id}/recall`);
      else if (event.key.toLowerCase() === "n" && current) void act(`/api/queue/tickets/${current.id}/no-show`);
      else if (event.key.toLowerCase() === "t" && current) setTransfer(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [callNext, act, current]);

  if (forbidden) return <EmptyState kind="forbidden" title={ds("common.noAccess", "You cannot see this")} description={ds("common.askOwnerQueue", "Ask the owner for access to the queue.")} />;
  if (ready && branches.length === 0) return <EmptyState kind="empty" title={ds("console.noBranch", "No branch to work at.")} />;

  const counter = counters.find((entry) => entry.id === counterId);
  const pickers = branches.length > 1 || counters.length > 1;

  return (
    <PageShell data-queue-console="">
      <PageHeader
        title={ds("console.title", "Queue")}
        status={view ? <StatusMark look="dot" entry={{ family: open ? "success" : "neutral", icon: open ? CircleCheck : LogOut, labelKey: open ? "cg3Ds.counter.open" : "cg3Ds.counter.closed" }} label={open ? ds("counter.open", "Open") : ds("counter.closed", "Closed")} /> : null}
        description={!pickers && counter ? counter.name : undefined}
        primary={services.length > 0 && branchId ? (
          <NativeSelect aria-label={ds("console.give", "Give a number")} value="" disabled={busy} onChange={(event) => { const picked = services.find((service) => service.id === event.target.value); if (picked) setGiving(picked); }} className="w-auto" data-testid="queue-give-number">
            <option value="">{ds("console.give", "Give a number")}</option>
            {services.map((service) => <option key={service.id} value={service.id}>{service.letter} · {service.name}</option>)}
          </NativeSelect>
        ) : undefined}
        more={[
          // Clinic port fixes: the waiting room's screen and the ticket kiosk of this branch, a tap from the console.
          ...(branchId ? [{ key: "board", label: ds("console.openBoard", "Open the queue board"), href: `/queue/board?branch=${branchId}` }, { key: "issue", label: ds("console.openIssue", "Open the ticket kiosk"), href: `/queue/issue?branch=${branchId}&kiosk=1` }] : []),
          ...(open ? [{ key: "close", label: ds("console.closeCounter", "Close counter"), onSelect: () => void act(`/api/queue/counters/${counterId}/close`), disabled: busy }] : []),
        ]}
      />

      {pickers ? (
        <FiltersBar>
          {branches.length > 1 ? (
            <NativeSelect aria-label={ds("console.branch", "Branch")} value={branchId} onChange={(event) => setBranchId(event.target.value)}>
              {branches.map((branch) => (
                <option key={branch.id} value={branch.id}>
                  {branch.name}
                </option>
              ))}
            </NativeSelect>
          ) : null}
          <NativeSelect aria-label={ds("console.counter", "Counter")} value={counterId} onChange={(event) => setCounterId(event.target.value)}>
            {counters.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </NativeSelect>
        </FiltersBar>
      ) : null}

      {problem ? (
        <p role="alert" className="text-small text-status-danger-ink">
          {problem}
        </p>
      ) : null}

      {counters.length === 0 && ready && branchId && !problem ? (
        <EmptyState
          kind="empty"
          icon={<Megaphone />}
          title={ds("console.noCountersTitle", "No counters yet")}
          description={ds("console.noCountersHelp", "A counter is where tickets are called from. Add one to start serving.")}
          primary={
            <Button asChild>
              <Link href="/settings/queue">{ds("console.setUpCounters", "Set up counters")}</Link>
            </Button>
          }
        />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,720fr)_minmax(0,420fr)]">
          <section aria-label={ds("console.nowServing", "Now serving")} className="space-y-6 rounded-card border border-border bg-card p-6 shadow-card">
            <p className="text-small text-ink-2">{ds("console.nowServing", "Now serving")}</p>
            {current ? (
              <div className="space-y-1" data-queue-current={current.label}>
                <p className="text-6xl font-bold tabular-nums">{current.label}</p>
                <p className="flex flex-wrap items-center gap-3 text-body text-ink-2">
                  {current.customerName ? <span className="font-medium text-ink" data-queue-holder>{current.customerName}</span> : null}
                  {current.serviceName} · {ds("console.waited", "Waited {n} min", { n: current.waitedMinutes })}
                  {current.phoneEnding ? <span>· …{current.phoneEnding}</span> : null}
                  <StatusMark look="cell" entry={STATUS[current.status]} label={ds(`ticketStatus.${current.status}`, current.status)} />
                </p>
                {/* The called walk-in's way forward: book them in now (the calendar's New appointment) or ring the sale up. */}
                <div className="flex flex-wrap gap-2 pt-3" data-testid="queue-current-next">
                  {books ? (
                    <Button asChild variant="secondary" size="sm">
                      <Link href="/appointments?new=1" data-testid="queue-book-now">{ds("console.bookNow", "Book now")}</Link>
                    </Button>
                  ) : null}
                  <Button asChild variant="secondary" size="sm">
                    <Link href="/pos" data-testid="queue-ring-up">{ds("console.ringUp", "Ring up")}</Link>
                  </Button>
                </div>
              </div>
            ) : (
              <p className="text-body text-ink-3">{waitingTotal === 0 && open ? ds("console.nobody", "No one is waiting.") : "—"}</p>
            )}
            <div className="flex flex-wrap items-center gap-3 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-30 max-sm:border-t max-sm:border-border max-sm:bg-card max-sm:p-4 max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]">
              <Button size="lg" className="max-sm:flex-1" disabled={busy || !counterId || (open && waitingTotal === 0)} onClick={() => void callNext()}>
                {open ? ds("console.callNext", "Call next") : ds("console.openCounter", "Open counter")}
              </Button>
              <Button variant="secondary" size="lg" disabled={busy || !current || current.status !== "called"} onClick={() => current && void act(`/api/queue/tickets/${current.id}/recall`)}>
                {ds("console.recall", "Recall")} {current ? `(${current.recalls})` : ""}
              </Button>
              <Button variant="ghost" size="lg" disabled={busy || !current} onClick={() => current && void act(`/api/queue/tickets/${current.id}/no-show`)}>
                {ds("console.noShow", "No-show")}
              </Button>
              <Button variant="ghost" size="lg" disabled={busy || !current} onClick={() => setTransfer(true)}>
                <ArrowRightLeft aria-hidden className="size-4" />
                {ds("console.transfer", "Transfer to…")}
              </Button>
            </div>
            {transfer && current ? (
              <div className="flex flex-wrap items-center gap-2">
                <NativeSelect
                  aria-label={ds("console.transferTo", "Transfer to")}
                  defaultValue=""
                  onChange={(event) => {
                    const serviceId = event.target.value;
                    setTransfer(false);
                    if (serviceId) void act(`/api/queue/tickets/${current.id}/transfer`, { serviceId });
                  }}
                  className="w-auto"
                >
                  <option value="">{ds("console.pickService", "Choose a service")}</option>
                  {services.map((service) => (
                    <option key={service.id} value={service.id}>
                      {service.letter} · {service.name}
                    </option>
                  ))}
                </NativeSelect>
                <Button variant="ghost" size="sm" onClick={() => setTransfer(false)}>
                  {ds("console.cancel", "Cancel")}
                </Button>
              </div>
            ) : null}
          </section>

          <section aria-label={ds("console.waiting", "Waiting")} className="space-y-4 rounded-card border border-border bg-card p-6 shadow-card">
            <p className="text-small text-ink-2">{ds("console.waiting", "Waiting")}</p>
            <ul className="space-y-3">
              {(view?.byService ?? []).map((row) => (
                <li key={row.serviceId} className="flex items-center gap-3">
                  <span className="flex size-8 items-center justify-center rounded-lg bg-action-soft text-small font-semibold text-action-ink">{row.letter}</span>
                  <span className="min-w-0 flex-1 truncate">{row.name}</span>
                  <span className="tabular-nums">{row.waiting}</span>
                  <span className={cn("w-16 text-end text-small tabular-nums", row.long ? "text-status-warning-ink" : "text-ink-3")}>{row.waiting ? ds("console.minutes", "{n} min", { n: row.longestWaitMinutes }) : ""}</span>
                </li>
              ))}
            </ul>
            {view && view.next.length > 0 ? (
              <ol className="space-y-1 border-t border-border pt-3">
                {view.next.map((ticket) => (
                  <li key={ticket.id} className="flex items-center justify-between text-body">
                    <span className="font-semibold tabular-nums">{ticket.label}</span>
                    {ticket.customerName ? <span className="min-w-0 flex-1 truncate px-2 text-small text-ink-2" data-queue-holder>{ticket.customerName}</span> : null}
                    <span className="text-small text-ink-3">{ticket.serviceName}</span>
                  </li>
                ))}
              </ol>
            ) : null}
          </section>
        </div>
      )}

      {giving ? <GiveNumberDialog service={giving} busy={busy} onClose={() => setGiving(null)} onGive={async (holder) => { if (await give(giving.id, holder)) setGiving(null); }} /> : null}

      {view ? (
        <p className="text-caption text-ink-3">
          {ds("console.foot", "Served today {n} · average wait {m} min", { n: view.stats.servedToday, m: view.stats.averageWaitMinutes })}
        </p>
      ) : null}
    </PageShell>
  );
}

/** Clinic port B (posmic CLN-B, D-942): who the desk gives a number to: a customer picked, or a name typed; and a phone. All optional. */
export interface GiveHolder {
  customerId?: string | null;
  name?: string | null;
  phone?: string | null;
}

/** The staff issue body's holder part: a picked customer wins over a typed name; blanks are left out. Pure. */
export function giveBody(holder: GiveHolder): { customerId?: string; name?: string; phone?: string } {
  const name = holder.name?.trim();
  const phone = holder.phone?.trim();
  return { ...(holder.customerId ? { customerId: holder.customerId } : name ? { name: name.slice(0, 120) } : {}), ...(phone ? { phone } : {}) };
}

/**
 * Clinic port B (posmic CLN-B, D-942): "Give a number" asks who it is for, without making it a chore: find a customer by name
 * or phone (their phone then texts the serial), or just type a name; a phone may be typed. Give with nothing filled in gives a
 * plain number.
 */
function GiveNumberDialog({ service, busy, onClose, onGive }: { service: Service; busy: boolean; onClose: () => void; onGive: (holder: GiveHolder) => Promise<void> }) {
  const ds = useDsText();
  const [term, setTerm] = React.useState("");
  const [found, setFound] = React.useState<Array<{ id: string; name: string; phone: string | null }> | null>(null);
  const [picked, setPicked] = React.useState<{ id: string; name: string; phone: string | null } | null>(null);
  const [phone, setPhone] = React.useState("");
  React.useEffect(() => {
    if (picked || term.trim().length < 2) return setFound(null);
    let live = true;
    const timer = window.setTimeout(() => {
      searchCustomers(term.trim())
        .then((rows) => live && setFound(rows.slice(0, 6)))
        // Who may not search customers types the name instead.
        .catch(() => live && setFound([]));
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [term, picked]);
  const submit = () => void onGive(picked ? { customerId: picked.id, phone } : { name: term, phone });
  return (
    <FormDialog
      size="sm"
      testId="queue-give"
      title={ds("console.giveTitle", "Give a number")}
      description={ds("console.giveHelp", "{service}. Who is it for? Optional: the name shows on this screen, and a phone gets the serial by text.", { service: `${service.letter} · ${service.name}` })}
      onClose={onClose}
      foot={
        <>
          <Button variant="secondary" onClick={onClose}>{ds("console.cancel", "Cancel")}</Button>
          <Button loading={busy} onClick={submit} data-testid="queue-give-submit">{ds("console.give", "Give a number")}</Button>
        </>
      }
    >
      <FormSection>
        {picked ? (
          <FormField id="give-patient" label={ds("console.patient", "Patient")}>
            <div className="flex min-h-10 items-center gap-3 rounded-control border border-border px-3" data-queue-picked={picked.id}>
              <span className="min-w-0 flex-1 truncate text-body text-ink">{picked.name}{picked.phone ? <span className="ms-2 text-small text-ink-3">{picked.phone}</span> : null}</span>
              <Button size="sm" variant="ghost" onClick={() => setPicked(null)}>{ds("console.change", "Change")}</Button>
            </div>
          </FormField>
        ) : (
          <FormField id="give-patient" label={ds("console.patient", "Patient")} help={found?.length === 0 ? ds("console.typedName", "Nobody found: the number is given to the name typed.") : ds("console.patientHelp", "Name or phone. Leave it empty for a plain number.")}>
            <Input id="give-patient" autoComplete="off" maxLength={120} value={term} onChange={(event) => setTerm(event.target.value)} />
          </FormField>
        )}
        {!picked && found?.length ? (
          <ul className="divide-y divide-border">
            {found.map((row) => (
              <li key={row.id}>
                <Button variant="ghost" className="h-auto min-h-11 w-full justify-start gap-3 py-1.5" onClick={() => setPicked(row)}>
                  <span className="truncate text-body text-ink">{row.name}</span>
                  {row.phone ? <span className="ms-auto text-small text-ink-3">{row.phone}</span> : null}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        <FormField id="give-phone" label={ds("console.phone", "Phone")} help={picked?.phone ? ds("console.phoneHelpPicked", "Empty: the customer's own number.") : ds("console.phoneHelp", "Optional: the serial and the call go to it by text.")}>
          <Input id="give-phone" type="tel" autoComplete="off" maxLength={32} value={phone} onChange={(event) => setPhone(event.target.value)} />
        </FormField>
      </FormSection>
    </FormDialog>
  );
}
