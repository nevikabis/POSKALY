"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Armchair } from "@/components/icons/i/armchair";
import { Clock } from "@/components/icons/i/clock";
import { Hourglass } from "@/components/icons/i/hourglass";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Phone } from "@/components/icons/i/phone";
import { Plus } from "@/components/icons/i/plus";
import { UserMinus } from "@/components/icons/i/user-minus";
import { Users } from "@/components/icons/i/users";
import { X } from "@/components/icons/i/x";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import type { TabSummary as Tab } from "@/lib/pos/restaurant/tables-model";
import { EMPTY_WAITLIST_DRAFT, overQuoted, WAITLIST_FORM_LIMITS, waitedMinutes, waitlistBody, waitlistProblems, type WaitlistDraft, type WaitlistEntry, type WaitlistTable } from "@/lib/restaurant/waitlist-view";
import { cn } from "@/lib/utils";

/** How often the list is read again (another device's party, the minutes waited). */
const REFRESH_MS = 30_000;

/**
 * CG-16 (D-463): a branch's waitlist: the walk-in parties waiting for a table, in the order they came, each with the
 * minutes waited (and the wait they were told); a party is added, seated at one of the free tables offered by size
 * (its tab opens, once), marked as left or taken off the list. "Earlier today" shows those seated or closed. Beside
 * Reservations in the back office, and on the till's floor (`registerId`: the tab opens at the till, and the till
 * goes to it). Seating needs the till's key (`pos.access`); without it the server says so.
 */
export function WaitlistPanel({
  locationId,
  registerId = null,
  onSeated,
  className,
}: {
  locationId: string;
  /** At the till: its register (the tab's owner). */
  registerId?: string | null;
  /** A party seated: its tab (the till opens it). */
  onSeated?: (tab: Tab) => void;
  className?: string;
}) {
  const t = useTranslations("restaurant.waitlist");
  const [entries, setEntries] = useState<WaitlistEntry[] | null>(null);
  const [earlier, setEarlier] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [adding, setAdding] = useState(false);
  const [seating, setSeating] = useState<WaitlistEntry | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const page = await native(api.GET("/api/restaurant/waitlist", { params: { query: { locationId, status: earlier ? "all" : "waiting", limit: 200 } } }));
      setEntries(page.items);
      setNow(Date.now());
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [locationId, earlier, t]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const waiting = useMemo(() => (entries ?? []).filter((entry) => entry.status === "waiting"), [entries]);
  const closed = useMemo(() => (entries ?? []).filter((entry) => entry.status !== "waiting"), [entries]);

  const close = async (entry: WaitlistEntry, status: "left" | "cancelled") => {
    if (busy) return;
    setBusy(entry.id);
    try {
      await native(api.POST("/api/restaurant/waitlist/{id}/close", { params: { path: { id: entry.id } }, body: { status } }));
      toast.success(status === "left" ? t("leftDone", { name: entry.name }) : t("removedDone", { name: entry.name }));
    } catch (error) {
      toast.error(describeApiError(error, t("actionFailed")));
    } finally {
      setBusy(null);
      void load();
    }
  };

  return (
    <Card className={className} data-waitlist={locationId}>
      <CardHeader className="flex flex-row items-center gap-2 space-y-0 pb-3">
        <CardTitle className="flex items-center gap-2 text-body">
          <Hourglass className="size-4" />
          {t("title")}
          <Badge variant="neutral" data-waitlist-count={waiting.length}>
            {waiting.length}
          </Badge>
        </CardTitle>
        <Button type="button" size="sm" variant="secondary" className="ms-auto" onClick={() => setAdding(true)} data-waitlist-add="">
          <Plus className="size-4" />
          {t("add")}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {entries === null ? (
          <div className="flex justify-center py-6">
            <Loader2 className="size-5 animate-spin text-ink-3" />
          </div>
        ) : waiting.length === 0 ? (
          <p className="py-4 text-center text-small text-ink-3">{t("empty")}</p>
        ) : (
          <ol className="divide-y rounded-control border">
            {waiting.map((entry, index) => {
              const minutes = waitedMinutes(entry, now);
              return (
                <li key={entry.id} className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2" data-waitlist-entry={entry.name}>
                  <span className="w-5 shrink-0 text-caption text-ink-3 tabular-nums">{index + 1}</span>
                  <span className="min-w-0 flex-1 basis-40">
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium">{entry.name}</span>
                      <span className="inline-flex items-center gap-1 text-caption text-ink-3">
                        <Users className="size-3" />
                        {entry.partySize}
                      </span>
                    </span>
                    <span className="mt-0.5 flex flex-wrap items-center gap-x-3 text-caption text-ink-3">
                      <span className={cn("inline-flex items-center gap-1", overQuoted(entry, now) ? "font-medium text-status-danger-ink" : null)} data-waited={minutes}>
                        <Clock className="size-3" />
                        {entry.quotedMinutes !== null ? t("waitedOf", { minutes, quoted: entry.quotedMinutes }) : t("waited", { minutes })}
                      </span>
                      {entry.phone ? (
                        <span className="inline-flex items-center gap-1">
                          <Phone className="size-3" />
                          {entry.phone}
                        </span>
                      ) : null}
                      {entry.note ? <span className="truncate">{entry.note}</span> : null}
                    </span>
                  </span>
                  <span className="flex shrink-0 gap-1">
                    <Button type="button" size="sm" onClick={() => setSeating(entry)} disabled={busy !== null} data-waitlist-seat={entry.name}>
                      <Armchair className="size-4" />
                      {t("seat")}
                    </Button>
                    <Button type="button" size="icon" variant="quiet" aria-label={t("left", { name: entry.name })} onClick={() => void close(entry, "left")} disabled={busy !== null} data-waitlist-left={entry.name}>
                      <UserMinus className="size-4" />
                    </Button>
                    <Button type="button" size="icon" variant="quiet" aria-label={t("remove", { name: entry.name })} onClick={() => void close(entry, "cancelled")} disabled={busy !== null} data-waitlist-remove={entry.name}>
                      <X className="size-4" />
                    </Button>
                  </span>
                </li>
              );
            })}
          </ol>
        )}
        <Button type="button" size="sm" variant="quiet" className="h-7 px-2 text-caption" onClick={() => setEarlier((value) => !value)} data-waitlist-earlier={earlier ? "on" : "off"}>
          {earlier ? t("hideEarlier") : t("showEarlier")}
        </Button>
        {earlier && closed.length > 0 ? (
          <ul className="space-y-1 text-caption text-ink-3" data-waitlist-closed="">
            {closed.map((entry) => (
              <li key={entry.id} className="flex flex-wrap gap-x-2">
                <span className="font-medium text-foreground">{entry.name}</span>
                <span>{t(`statuses.${entry.status}`)}</span>
                {entry.tableName ? <span>{entry.tableName}</span> : null}
                <span>{t("waited", { minutes: entry.waitedMinutes })}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </CardContent>
      <AddPartyDialog
        open={adding}
        locationId={locationId}
        onOpenChange={setAdding}
        onAdded={(entry) => {
          toast.success(t("added", { name: entry.name }));
          void load();
        }}
      />
      <SeatPartyDialog
        entry={seating}
        locationId={locationId}
        registerId={registerId}
        onClose={() => setSeating(null)}
        onSeated={(tab) => {
          setSeating(null);
          void load();
          onSeated?.(tab);
        }}
      />
    </Card>
  );
}

function AddPartyDialog({ open, locationId, onOpenChange, onAdded }: { open: boolean; locationId: string; onOpenChange: (open: boolean) => void; onAdded: (entry: WaitlistEntry) => void }) {
  const t = useTranslations("restaurant.waitlist.form");
  const tc = useTranslations("common");
  const [draft, setDraft] = useState<WaitlistDraft>(EMPTY_WAITLIST_DRAFT);
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    setDraft(EMPTY_WAITLIST_DRAFT);
    setTried(false);
    setBusy(false);
    setProblem(null);
  }, [open]);
  const problems = waitlistProblems(draft);
  const shown = (field: keyof WaitlistDraft) => (tried && problems[field] ? t(`problems.${problems[field]!}`, { max: field === "phone" ? WAITLIST_FORM_LIMITS.phone : WAITLIST_FORM_LIMITS.name }) : null);
  const set = (change: Partial<WaitlistDraft>) => setDraft((current) => ({ ...current, ...change }));

  async function submit() {
    setTried(true);
    if (busy || Object.keys(problems).length > 0) return;
    setBusy(true);
    setProblem(null);
    try {
      const entry = await native(api.POST("/api/restaurant/waitlist", { body: waitlistBody(draft, locationId) }));
      onOpenChange(false);
      onAdded(entry);
    } catch (error) {
      setBusy(false);
      setProblem(describeApiError(error, t("failed")));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-md" data-waitlist-form="">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="waitlist-name" required>{t("name")}</Label>
              <Input id="waitlist-name" value={draft.name} maxLength={WAITLIST_FORM_LIMITS.name} onChange={(event) => set({ name: event.target.value })} disabled={busy} autoComplete="off" autoFocus aria-invalid={Boolean(shown("name"))} />
              {shown("name") ? <p className="text-caption text-status-danger-ink">{shown("name")}</p> : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="waitlist-phone">{t("phone")}</Label>
              <Input id="waitlist-phone" type="tel" value={draft.phone} maxLength={WAITLIST_FORM_LIMITS.phone} onChange={(event) => set({ phone: event.target.value })} disabled={busy} autoComplete="off" />
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="waitlist-party">{t("partySize")}</Label>
              <Input
                id="waitlist-party"
                type="number"
                inputMode="numeric"
                min={WAITLIST_FORM_LIMITS.partySize.min}
                max={WAITLIST_FORM_LIMITS.partySize.max}
                value={Number.isFinite(draft.partySize) ? String(draft.partySize) : ""}
                onChange={(event) => set({ partySize: event.target.value === "" ? Number.NaN : Number(event.target.value) })}
                disabled={busy}
                aria-invalid={Boolean(shown("partySize"))}
              />
              {shown("partySize") ? <p className="text-caption text-status-danger-ink">{shown("partySize")}</p> : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="waitlist-quoted">{t("quoted")}</Label>
              <Input id="waitlist-quoted" type="number" inputMode="numeric" min={0} max={WAITLIST_FORM_LIMITS.quotedMinutes.max} value={draft.quotedMinutes} placeholder={t("quotedPlaceholder")} onChange={(event) => set({ quotedMinutes: event.target.value })} disabled={busy} aria-invalid={Boolean(shown("quotedMinutes"))} />
              {shown("quotedMinutes") ? <p className="text-caption text-status-danger-ink">{shown("quotedMinutes")}</p> : null}
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="waitlist-note">{t("note")}</Label>
            <Textarea id="waitlist-note" rows={2} value={draft.note} maxLength={WAITLIST_FORM_LIMITS.note} onChange={(event) => set({ note: event.target.value })} disabled={busy} />
          </div>
          {problem ? (
            <p role="alert" className="text-small text-status-danger-ink">
              {problem}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={busy} data-waitlist-save="">
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              {t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function SeatPartyDialog({
  entry,
  locationId,
  registerId,
  onClose,
  onSeated,
}: {
  entry: WaitlistEntry | null;
  locationId: string;
  registerId: string | null;
  onClose: () => void;
  onSeated: (tab: Tab) => void;
}) {
  const t = useTranslations("restaurant.waitlist.seating");
  const tc = useTranslations("common");
  const [tables, setTables] = useState<WaitlistTable[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!entry) return;
    setTables(null);
    setProblem(null);
    setBusy(false);
    let live = true;
    native(api.GET("/api/restaurant/waitlist/tables", { params: { query: { locationId, partySize: entry.partySize } } }))
      .then((answer) => live && setTables(answer.tables))
      .catch((error: unknown) => live && setProblem(describeApiError(error, t("tablesFailed"))));
    return () => {
      live = false;
    };
  }, [entry, locationId, t]);

  if (!entry) return null;

  async function seat(tableId: string | null) {
    if (!entry || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const answer = await native(api.POST("/api/restaurant/waitlist/{id}/seat", { params: { path: { id: entry.id } }, body: { tableId, registerId } }));
      toast.success(t("seated", { name: entry.name }));
      onSeated(answer.tab as Tab);
    } catch (error) {
      setBusy(false);
      setProblem(describeApiError(error, t("failed")));
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md" data-waitlist-seating={entry.name}>
        <DialogHeader>
          <DialogTitle>{t("title", { name: entry.name })}</DialogTitle>
          <DialogDescription>{t("description", { count: entry.partySize })}</DialogDescription>
        </DialogHeader>
        {tables === null && !problem ? (
          <div className="flex justify-center py-6">
            <Loader2 className="size-5 animate-spin text-ink-3" />
          </div>
        ) : null}
        {tables && tables.length === 0 ? <p className="text-small text-ink-3">{t("noFreeTables")}</p> : null}
        {tables && tables.length > 0 ? (
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {tables.map((table) => (
              <li key={table.id}>
                <Button
                  type="button"
                  variant={table.fits && !table.bookedAt ? "primary" : "secondary"}
                  className="h-auto w-full flex-col items-start gap-0.5 py-2"
                  disabled={busy}
                  onClick={() => void seat(table.id)}
                  data-seat-table={table.name}
                  data-fits={table.fits ? "" : undefined}
                >
                  <span className="font-semibold">{table.name}</span>
                  <span className="text-caption opacity-80">{t("seats", { count: table.seats })}</span>
                  {table.bookedAt ? <span className="text-micro opacity-80">{t("bookedSoon")}</span> : null}
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
        {problem ? (
          <p role="alert" className="text-small text-status-danger-ink">
            {problem}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="quiet" className="sm:me-auto" disabled={busy} onClick={() => void seat(null)} data-seat-no-table="">
            {t("noTable")}
          </Button>
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
            {tc("cancel")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
