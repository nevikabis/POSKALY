"use client";

import * as React from "react";
import Link from "@/components/language/link";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Button, PlainButton } from "@/components/port/ui";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/port/ui";
import { NativeSelect } from "@/components/ui/native-select";
import { Card as KitCard, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FormActionBar } from "@/components/common/action-bar";
import { ToggleRow } from "@/components/common/toggle-row";
import { EmptyState } from "@/components/common/empty-state";
import { describeApiError } from "@/lib/api/client";
import { useDsText, type DsText } from "./ds-text";
import { call, pageUrl } from "./screen-client";
import { keepChoice, keptChoice, useBranches } from "./use-branches";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";

interface Settings {
  locationId: string;
  resetAt: string;
  askPhone: boolean;
  printTickets: boolean;
  ticketHeader: string;
  ticketFooter: string;
  speakNumbers: boolean;
  voiceLanguage: string | null;
  noShowMinutes: number;
  maxRecalls: number;
}
interface Service {
  id: string;
  letter: string;
  name: string;
  avgMinutes: number;
  colour: string | null;
  note: string | null;
  status: "active" | "paused" | "archived";
}
interface Counter {
  id: string;
  name: string;
  boardLabel: string;
  serviceIds: string[];
  status: "open" | "closed" | "archived";
  staffId: string | null;
}
interface Setup {
  settings: Settings;
  services: Service[];
  counters: Counter[];
}

const SWATCHES = ["#2563eb", "#059669", "#d97706", "#dc2626", "#7c3aed", "#0891b2"];

/**
 * CG3 W4-T8 (OPS-D4): Settings › Queue: a branch's services (a letter each), counters, ticket rules (daily restart, phone
 * question, printing, header and footer), calling rules (voice, no-show minutes, recall limit) and the links to the issue
 * page and the board. Needs `queue.manage` and the plan feature `queue_tickets`. Every card saves with its own button, as
 * the page's one save bar would; a refused or failed save says so in place.
 */
export function QueueSettings({ handle = "" }: { handle?: string }) {
  const ds = useDsText();
  const { branches, ready } = useBranches();
  const [branchId, setBranchId] = React.useState("");
  const [setup, setSetup] = React.useState<Setup | null>(null);
  const [draft, setDraft] = React.useState<Settings | null>(null);
  const [problem, setProblem] = React.useState<string | null>(null);
  const [forbidden, setForbidden] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [serviceForm, setServiceForm] = React.useState<Partial<Service> | null>(null);
  const [counterForm, setCounterForm] = React.useState<Partial<Counter> | null>(null);

  React.useEffect(() => {
    if (!ready || branchId || branches.length === 0) return;
    const kept = keptChoice("posify.queue.settings.branch");
    setBranchId(branches.some((branch) => branch.id === kept) ? kept! : branches[0]!.id);
  }, [ready, branches, branchId]);

  // `keepDraft`: a service or counter write reloads the lists, and the ticket and calling edits waiting for Save stay as typed.
  const load = React.useCallback(async (keepDraft = false) => {
    if (!branchId) return;
    keepChoice("posify.queue.settings.branch", branchId);
    try {
      const answer = await call<Setup>(`/api/queue/setup?locationId=${branchId}`);
      setSetup(answer);
      if (!keepDraft) setDraft(answer.settings);
      setProblem(null);
    } catch (error) {
      setForbidden((error as { status?: number })?.status === 403);
      setProblem(describeApiError(error, ds("settings.loadFailed", "Could not load the queue settings.")));
    }
  }, [branchId, ds]);
  React.useEffect(() => void load(), [load]);

  async function saveSettings() {
    if (!draft || saving) return;
    setSaving(true);
    try {
      const { locationId, ...rest } = draft;
      await call(`/api/queue/settings`, { method: "PUT", body: { locationId, ...rest } });
      setProblem(null);
      await load();
    } catch (error) {
      setProblem(describeApiError(error, ds("settings.saveFailed", "Could not save.")));
    } finally {
      setSaving(false);
    }
  }

  async function saveService(form: Partial<Service>) {
    try {
      if (form.id) await call(`/api/queue/services/${form.id}`, { method: "PATCH", body: { letter: form.letter, name: form.name, avgMinutes: form.avgMinutes, colour: form.colour ?? null, note: form.note ?? null } });
      else await call(`/api/queue/services`, { method: "POST", body: { locationId: branchId, letter: form.letter, name: form.name, avgMinutes: form.avgMinutes ?? 5, colour: form.colour ?? null, note: form.note ?? null } });
      setServiceForm(null);
      await load(true);
    } catch (error) {
      setProblem(describeApiError(error, ds("settings.saveFailed", "Could not save.")));
    }
  }

  async function setServiceStatus(service: Service, status: Service["status"]) {
    try {
      await call(`/api/queue/services/${service.id}`, { method: "PATCH", body: { status } });
      await load(true);
    } catch (error) {
      setProblem(describeApiError(error, ds("settings.saveFailed", "Could not save.")));
    }
  }

  async function saveCounter(form: Partial<Counter>) {
    try {
      if (form.id) await call(`/api/queue/counters/${form.id}`, { method: "PATCH", body: { name: form.name, boardLabel: form.boardLabel, serviceIds: form.serviceIds ?? [] } });
      else await call(`/api/queue/counters`, { method: "POST", body: { locationId: branchId, name: form.name, boardLabel: form.boardLabel, serviceIds: form.serviceIds ?? [] } });
      setCounterForm(null);
      await load(true);
    } catch (error) {
      setProblem(describeApiError(error, ds("settings.saveFailed", "Could not save.")));
    }
  }

  if (forbidden) return <EmptyState kind="forbidden" title={ds("common.noAccess", "You cannot see this")} description={ds("common.askOwnerQueueSettings", "Ask the owner for access to the queue settings.")} />;
  if (ready && branches.length === 0) return <EmptyState kind="empty" title={ds("console.noBranch", "No branch to work at.")} />;

  // Another branch has its own settings: the open draft goes with it, so the bar never sits on the old branch's edits.
  const changeBranch = (id: string) => {
    setSetup(null);
    setDraft(null);
    setBranchId(id);
  };
  const patch = (change: Partial<Settings>) => setDraft((current) => (current ? { ...current, ...change } : current));
  const services = (setup?.services ?? []).filter((service) => service.status !== "archived");
  const counters = (setup?.counters ?? []).filter((counter) => counter.status !== "archived");
  const issueUrl = pageUrl(handle, `/queue/issue?branch=${branchId}`);
  const boardUrl = pageUrl(handle, `/queue/board?branch=${branchId}`);

  return (
    <PageShell width="form" data-queue-settings="">
      <PageHeader
        title={ds("settings.title", "Queue")}
        description={ds("settings.line", "Tickets, counters and the board that calls customers.")}
        secondary={[
          <Button key="console" variant="secondary" asChild>
            <Link href="/queue">{ds("settings.openConsole", "Open the counter console")}</Link>
          </Button>,
        ]}
      />

      {branches.length > 1 ? (
        <NativeSelect aria-label={ds("console.branch", "Branch")} value={branchId} onChange={(event) => changeBranch(event.target.value)} className="w-60">
          {branches.map((branch) => (
            <option key={branch.id} value={branch.id}>
              {branch.name}
            </option>
          ))}
        </NativeSelect>
      ) : null}

      {problem ? (
        <p role="alert" className="text-small text-status-danger-ink">
          {problem}
        </p>
      ) : null}
      {!setup || !draft ? (
        <Loader2 aria-hidden className="size-6 animate-spin text-ink-3" />
      ) : (
        <>
          <Section title={ds("settings.services", "Services")}>
            {services.length === 0 ? (
              <EmptyState kind="empty" title={ds("settings.noServices", "Add a service to start taking tickets.")} primary={<Button onClick={() => setServiceForm({ avgMinutes: 5 })}>{ds("settings.addService", "Add service")}</Button>} />
            ) : (
              <ul className="divide-y divide-border">
                {services.map((service) => (
                  <li key={service.id} className="flex items-center gap-3 py-3">
                    <span className="flex size-8 items-center justify-center rounded-lg bg-action-soft text-small font-semibold text-action-ink" style={service.colour ? { backgroundColor: service.colour, color: "#fff" } : undefined}>
                      {service.letter}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{service.name}</span>
                      <span className="block text-caption text-ink-3">
                        {ds("settings.avg", "~{n} min", { n: service.avgMinutes })}
                        {service.status === "paused" ? ` · ${ds("settings.paused", "Paused")}` : ""}
                      </span>
                    </span>
                    <Button variant="secondary" size="sm" onClick={() => setServiceForm(service)}>
                      {ds("settings.edit", "Edit")}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => void setServiceStatus(service, service.status === "paused" ? "active" : "paused")}>
                      {service.status === "paused" ? ds("settings.resume", "Resume") : ds("settings.pause", "Pause")}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => void setServiceStatus(service, "archived")}>
                      {ds("settings.archive", "Archive")}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {services.length > 0 ? (
              <Button variant="ghost" size="sm" onClick={() => setServiceForm({ avgMinutes: 5 })}>
                <Plus aria-hidden className="size-4" />
                {ds("settings.addService", "Add service")}
              </Button>
            ) : null}
          </Section>

          <Section title={ds("settings.counters", "Counters")}>
            {counters.length === 0 ? <p className="text-small text-ink-3">{ds("settings.noCounters", "No counters yet.")}</p> : null}
            <ul className="divide-y divide-border">
              {counters.map((counter) => (
                <li key={counter.id} className="flex items-center gap-3 py-3">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{counter.name}</span>
                    <span className="block text-caption text-ink-3">
                      {counter.serviceIds.length === 0 ? ds("settings.allServices", "All services") : counter.serviceIds.map((id) => services.find((service) => service.id === id)?.letter ?? "").join(" ")} ·{" "}
                      {counter.status === "open" ? ds("counter.open", "Open") : ds("settings.closedNow", "Closed")}
                    </span>
                  </span>
                  <Button variant="secondary" size="sm" onClick={() => setCounterForm(counter)}>
                    {ds("settings.edit", "Edit")}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => void call(`/api/queue/counters/${counter.id}`, { method: "PATCH", body: { status: "archived" } }).then(() => load(true), (error) => setProblem(describeApiError(error, ds("settings.saveFailed", "Could not save."))))}
                  >
                    {ds("settings.archive", "Archive")}
                  </Button>
                </li>
              ))}
            </ul>
            <Button variant="ghost" size="sm" onClick={() => setCounterForm({ serviceIds: [] })}>
              <Plus aria-hidden className="size-4" />
              {ds("settings.addCounter", "Add counter")}
            </Button>
          </Section>

          <Section title={ds("settings.tickets", "Tickets")}>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label={ds("settings.resetAt", "Start numbers again each day at")}>
                <Input type="time" value={draft.resetAt} onChange={(event) => patch({ resetAt: event.target.value })} />
              </Field>
            </div>
            <div className="divide-y divide-border">
              <ToggleRow title={ds("settings.askPhone", "Ask for a phone number to text the customer")} checked={draft.askPhone} onCheckedChange={(askPhone) => patch({ askPhone })} />
              <ToggleRow title={ds("settings.printTickets", "Print tickets")} checked={draft.printTickets} onCheckedChange={(printTickets) => patch({ printTickets })} />
            </div>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={ds("settings.header", "Ticket header")}>
                <Input value={draft.ticketHeader} maxLength={200} onChange={(event) => patch({ ticketHeader: event.target.value })} />
              </Field>
              <Field label={ds("settings.footer", "Ticket footer")}>
                <Input value={draft.ticketFooter} maxLength={200} onChange={(event) => patch({ ticketFooter: event.target.value })} />
              </Field>
            </div>
          </Section>

          <Section title={ds("settings.calling", "Calling")}>
            <ToggleRow title={ds("settings.speak", "Say the number out loud")} checked={draft.speakNumbers} onCheckedChange={(speakNumbers) => patch({ speakNumbers })} />
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label={ds("settings.voiceLanguage", "Voice language")}>
                <Input value={draft.voiceLanguage ?? ""} placeholder="en" maxLength={16} onChange={(event) => patch({ voiceLanguage: event.target.value.trim() || null })} />
              </Field>
              <Field label={ds("settings.noShowAfter", "Mark as no-show after")}>
                <Input type="number" min={1} max={120} value={draft.noShowMinutes} onChange={(event) => patch({ noShowMinutes: Number(event.target.value) })} className="w-24 tabular-nums" />
              </Field>
              <Field label={ds("settings.recallAtMost", "Recall at most")}>
                <Input type="number" min={0} max={10} value={draft.maxRecalls} onChange={(event) => patch({ maxRecalls: Number(event.target.value) })} className="w-24 tabular-nums" />
              </Field>
            </div>
          </Section>

          <Section title={ds("settings.links", "Links")}>
            <CopyRow label={ds("settings.issueLink", "Take a ticket (kiosk or phone)")} value={issueUrl} />
            <CopyRow label={ds("settings.boardLink", "Queue board")} value={boardUrl} />
            <p className="text-caption text-ink-3">{ds("settings.boardHelp", "Add a Queue board in Settings › Devices, then open its address on the screen.")}</p>
          </Section>

          <FormActionBar
            mode="edit"
            dirty={JSON.stringify(draft) !== JSON.stringify(setup.settings)}
            saving={saving}
            note={ds("settings.unsaved", "Unsaved changes")}
            saveLabel={ds("settings.save", "Save changes")}
            cancelLabel={ds("settings.discard", "Discard changes")}
            onSave={() => void saveSettings()}
            onCancel={() => setDraft(setup.settings)}
          />
        </>
      )}

      <ServiceDialog form={serviceForm} onClose={() => setServiceForm(null)} onSave={(form) => void saveService(form)} ds={ds} />
      <CounterDialog form={counterForm} services={services} onClose={() => setCounterForm(null)} onSave={(form) => void saveCounter(form)} ds={ds} />
    </PageShell>
  );
}

/** One subject of the page: its head, then its rows (settings pages, S11). */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <KitCard>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">{children}</CardContent>
    </KitCard>
  );
}

/**
 * A label and its one control: the label points at the control by id (a screen reader reads the name, a click on the label
 * focuses the field). Pass `group` for several controls under one label (colour swatches, service toggles); the label then
 * names the group.
 */
function Field({ label, required, group = false, children }: { label: string; required?: boolean; group?: boolean; children: React.ReactElement<{ id?: string }> }) {
  const id = React.useId();
  if (group) {
    return (
      <div className="space-y-1.5" role="group" aria-labelledby={id}>
        <Label id={id} required={required}>
          {label}
        </Label>
        {children}
      </div>
    );
  }
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} required={required}>
        {label}
      </Label>
      {React.cloneElement(children, { id })}
    </div>
  );
}

function CopyRow({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = React.useState(false);
  const id = React.useId();
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex gap-2">
        <Input id={id} readOnly value={value} className="font-mono text-small" onFocus={(event) => event.currentTarget.select()} />
        <Button
          variant="secondary"
          onClick={() => {
            void navigator.clipboard?.writeText(value).then(() => setCopied(true));
            window.setTimeout(() => setCopied(false), 1500);
          }}
        >
          {copied ? "✓" : "Copy"}
        </Button>
      </div>
    </div>
  );
}

function ServiceDialog({ form, onClose, onSave, ds }: { form: Partial<Service> | null; onClose: () => void; onSave: (form: Partial<Service>) => void; ds: DsText }) {
  const [draft, setDraft] = React.useState<Partial<Service>>({});
  React.useEffect(() => setDraft(form ?? {}), [form]);
  return (
    <Dialog open={form !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{draft.id ? ds("settings.editService", "Edit service") : ds("settings.addService", "Add service")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-[5rem_1fr] gap-3">
            <Field label={ds("settings.letter", "Letter")} required>
              <Input value={draft.letter ?? ""} maxLength={1} onChange={(event) => setDraft({ ...draft, letter: event.target.value.toUpperCase() })} className="text-center uppercase" />
            </Field>
            <Field label={ds("settings.name", "Name")} required>
              <Input value={draft.name ?? ""} maxLength={80} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            </Field>
          </div>
          <Field label={ds("settings.avgMinutes", "Average minutes")}>
            <Input type="number" min={1} max={240} value={draft.avgMinutes ?? 5} onChange={(event) => setDraft({ ...draft, avgMinutes: Number(event.target.value) })} className="w-28" />
          </Field>
          <Field label={ds("settings.colour", "Colour")} group>
            <div className="flex gap-2">
              {SWATCHES.map((swatch) => (
                <PlainButton key={swatch} type="button" aria-label={swatch} aria-pressed={draft.colour === swatch} onClick={() => setDraft({ ...draft, colour: swatch })} className="size-8 rounded-full border-2 border-card ring-1 ring-border aria-pressed:ring-2 aria-pressed:ring-foreground" style={{ backgroundColor: swatch }} />
              ))}
            </div>
          </Field>
          <Field label={ds("settings.note", "One line shown on the issue page")}>
            <Input value={draft.note ?? ""} maxLength={160} onChange={(event) => setDraft({ ...draft, note: event.target.value })} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {ds("console.cancel", "Cancel")}
          </Button>
          <Button disabled={!draft.letter || !draft.name?.trim()} onClick={() => onSave(draft)}>
            {draft.id ? ds("settings.save", "Save changes") : ds("settings.addService", "Add service")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function CounterDialog({ form, services, onClose, onSave, ds }: { form: Partial<Counter> | null; services: Service[]; onClose: () => void; onSave: (form: Partial<Counter>) => void; ds: DsText }) {
  const [draft, setDraft] = React.useState<Partial<Counter>>({});
  React.useEffect(() => setDraft(form ?? {}), [form]);
  const chosen = new Set(draft.serviceIds ?? []);
  return (
    <Dialog open={form !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{draft.id ? ds("settings.editCounter", "Edit counter") : ds("settings.addCounter", "Add counter")}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <Field label={ds("settings.name", "Name")} required>
            <Input value={draft.name ?? ""} maxLength={80} placeholder="Counter 3" onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
          </Field>
          <Field label={ds("settings.boardLabel", "Board label")} required>
            <Input value={draft.boardLabel ?? ""} maxLength={8} placeholder="3" onChange={(event) => setDraft({ ...draft, boardLabel: event.target.value })} className="w-24" />
          </Field>
          <Field label={ds("settings.counterServices", "Services (none chosen: all)")} group>
            <div className="flex flex-wrap gap-2">
              {services.map((service) => (
                <Button
                  key={service.id}
                  type="button"
                  size="sm"
                  variant={chosen.has(service.id) ? "default" : "outline"}
                  aria-pressed={chosen.has(service.id)}
                  onClick={() => setDraft({ ...draft, serviceIds: chosen.has(service.id) ? [...chosen].filter((id) => id !== service.id) : [...chosen, service.id] })}
                >
                  {service.letter} · {service.name}
                </Button>
              ))}
            </div>
          </Field>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {ds("console.cancel", "Cancel")}
          </Button>
          <Button disabled={!draft.name?.trim() || !draft.boardLabel?.trim()} onClick={() => onSave(draft)}>
            {draft.id ? ds("settings.save", "Save changes") : ds("settings.addCounter", "Add counter")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
