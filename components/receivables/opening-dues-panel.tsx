"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { History } from "@/components/icons/i/history";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Undo2 } from "@/components/icons/i/undo-2";
import { StatusBadge } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateCell } from "@/components/ui/data-table";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useMoney } from "@/components/accounting/accounting-ui";
import { ReverseReasonDialog } from "@/components/banking/fund-transfers-list";
import { generateId } from "@/components/catalog/option-helpers";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { OpeningDueView } from "@/lib/accounting/opening-dues";
import { addDays } from "@/lib/dates/business-time";

type OpeningDueParty = OpeningDueView["partyType"];

interface OpeningDuesAnswer {
  currency: string;
  items: OpeningDueView[];
  branches: Array<{ _id: string; name: string }>;
  today: string;
}

/** A business day ("YYYY-MM-DD") as a local date, for the date field's limits. */
function dayToDate(day: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date!);
}

/**
 * A customer's or supplier's opening dues (owner, 2026-10-13): what they owed,
 * or were owed, when the books started here. Listed with what is left of each;
 * "Add opening due" enters one and "Reverse" takes a wrong one back while
 * nothing has paid it (`accounting.journal`). Receipts and payments pay them
 * like any due; the statement above shows them. `onChanged` reloads it.
 */
export function OpeningDuesPanel({
  partyType,
  party,
  permissions,
  paymentTermsDays = 0,
  onChanged,
}: {
  partyType: OpeningDueParty;
  party: { id: string; name: string };
  permissions: readonly string[];
  /** A supplier's terms: the due day's default. */
  paymentTermsDays?: number;
  onChanged: () => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const money = useMoney();
  const [data, setData] = useState<OpeningDuesAnswer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const [adding, setAdding] = useState(0);
  const [reversing, setReversing] = useState<OpeningDueView | null>(null);
  const canWrite = hasPermission(permissions, "accounting.journal");

  useEffect(() => {
    let live = true;
    apiClient
      .get<OpeningDuesAnswer>("/api/accounting/opening-dues", { query: { partyType, partyId: party.id } })
      .then((answer) => {
        if (!live) return;
        setData(answer);
        setError(null);
      })
      .catch((caught: unknown) => live && setError(describeApiError(caught, tSafe("openingDues.loadFailed", "The opening dues could not be loaded"))));
    return () => {
      live = false;
    };
  }, [party.id, partyType, tSafe, version]);

  const reload = () => {
    setVersion((current) => current + 1);
    onChanged();
  };

  const items = data?.items ?? [];
  // Nothing to show to someone who cannot add one: the panel stays out of the way.
  if (!canWrite && items.length === 0) return null;

  return (
    <Card data-testid="opening-dues">
      <CardHeader>
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <History className="h-4 w-4 text-muted-foreground" />
            {tSafe("openingDues.title", "Opening dues")}
          </CardTitle>
          <CardDescription>
            {partyType === "customer"
              ? tSafe("openingDues.hintCustomer", "What they owed from before the books started here. Their receipts pay it like a sale's due.")
              : tSafe("openingDues.hintSupplier", "What the business owed them from before the books started here. Payments pay it like a bill.")}
          </CardDescription>
        </div>
        {canWrite && data ? (
          <CardAction>
            <Button type="button" size="sm" variant="secondary" onClick={() => setAdding((current) => current + 1)} data-testid="opening-due-add">
              <Plus className="me-1.5 h-4 w-4" />
              {tSafe("openingDues.add", "Add opening due")}
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        {error ? (
          <p className="text-sm text-destructive">{error}</p>
        ) : !data ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("openingDues.loading", "Loading…")}
          </p>
        ) : items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{tSafe("openingDues.none", "None entered.")}</p>
        ) : (
          <ul className="divide-y rounded-md border text-sm" data-testid="opening-due-rows">
            {items.map((row) => {
              const reversed = row.status === "reversed";
              return (
                <li key={row.id} className="grid gap-1 px-3 py-2 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center sm:gap-3" data-number={row.number}>
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-x-2">
                      <span className={reversed ? "font-mono font-medium line-through" : "font-mono font-medium"}>{row.number}</span>
                      {reversed ? (
                        <StatusBadge domain="receipt" state="reversed" label={tSafe("openingDues.reversed", "Reversed")} />
                      ) : null}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <DateCell date={`${row.day}T12:00:00`} format="medium" />
                      {row.location.name ? ` · ${row.location.name}` : ""}
                      {row.reference ? ` · ${row.reference}` : ""}
                      {partyType === "supplier" && row.dueDay !== row.day ? (
                        <>
                          {" · "}
                          {tSafe("openingDues.dueOn", "due")} <DateCell date={`${row.dueDay}T12:00:00`} format="medium" />
                        </>
                      ) : null}
                    </p>
                    {reversed && row.reversalReason ? <p className="text-xs text-muted-foreground">{row.reversalReason}</p> : null}
                  </div>
                  <div className="text-end tabular-nums sm:min-w-32">
                    <p className={reversed ? "text-muted-foreground line-through" : ""}>{money(row.amount)}</p>
                    {!reversed && row.paid > 0 ? (
                      <p className="text-xs text-muted-foreground">{tSafe("openingDues.left", "{amount} left", { amount: money(row.due) })}</p>
                    ) : null}
                  </div>
                  <div className="flex justify-end">
                    {row.can.reverse ? (
                      <Button type="button" size="sm" variant="ghost" onClick={() => setReversing(row)} data-testid="opening-due-reverse">
                        <Undo2 className="me-1.5 h-4 w-4" />
                        {tSafe("openingDues.reverse", "Reverse")}
                      </Button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
      {data ? (
        <Dialog open={adding > 0} onOpenChange={(open) => (open ? undefined : setAdding(0))}>
          <DialogContent data-testid="opening-due-dialog">
            {/* Keyed by each opening: a fresh form and a new Idempotency-Key every time. */}
            <OpeningDueForm
              key={adding}
              partyType={partyType}
              party={party}
              branches={data.branches}
              today={data.today}
              paymentTermsDays={paymentTermsDays}
              onClose={() => setAdding(0)}
              onSaved={reload}
            />
          </DialogContent>
        </Dialog>
      ) : null}
      <ReverseReasonDialog
        open={Boolean(reversing)}
        onOpenChange={(open) => (open ? undefined : setReversing(null))}
        title={tSafe("openingDues.reverseTitle", "Reverse {number}?", { number: reversing?.number ?? "" })}
        description={tSafe("openingDues.reverseHint", "It comes off what they owe, and the books get the mirror of its journal, on its own date. Enter it again if it was wrong.")}
        confirmLabel={tSafe("openingDues.reverse", "Reverse")}
        onConfirm={async (reason, requestKey) => {
          if (!reversing) return false;
          try {
            await apiClient.post(`/api/accounting/opening-dues/${reversing.id}/reverse`, { reason }, { headers: { "Idempotency-Key": requestKey } });
            toast.success(tSafe("openingDues.reversedDone", "{number} reversed", { number: reversing.number }));
            setReversing(null);
            reload();
            return true;
          } catch (caught) {
            toast.error(describeApiError(caught, tSafe("openingDues.reverseFailed", "The opening due was not reversed")));
            return false;
          }
        }}
      />
    </Card>
  );
}

function OpeningDueForm({
  partyType,
  party,
  branches,
  today,
  paymentTermsDays,
  onClose,
  onSaved,
}: {
  partyType: OpeningDueParty;
  party: { id: string; name: string };
  branches: Array<{ _id: string; name: string }>;
  today: string;
  paymentTermsDays: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const [locationId, setLocationId] = useState(branches[0]?._id ?? "");
  const [day, setDay] = useState(today);
  const [dueDay, setDueDay] = useState("");
  const [amount, setAmount] = useState<number | undefined>(undefined);
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [requestKey] = useState(() => `opening-due-${generateId()}`);
  const defaultDueDay = /^\d{4}-\d{2}-\d{2}$/.test(day) ? addDays(day, partyType === "supplier" ? paymentTermsDays : 0) : "";
  const ready = Boolean(locationId && day && amount && amount > 0) && !saving && (!dueDay || dueDay >= day);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || !amount) return;
    setSaving(true);
    try {
      const { openingDue } = await apiClient.post<{ openingDue: OpeningDueView }>(
        "/api/accounting/opening-dues",
        {
          partyType,
          partyId: party.id,
          locationId,
          day,
          dueDay: dueDay || null,
          amount,
          reference: reference.trim() || null,
          note: note.trim() || null,
        },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("openingDues.created", "Opening due {number} recorded", { number: openingDue.number }));
      onClose();
      onSaved();
    } catch (caught) {
      toast.error(describeApiError(caught, tSafe("openingDues.failed", "The opening due was not recorded")));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4" data-testid="opening-due-form">
      <DialogHeader>
        <DialogTitle>{tSafe("openingDues.addTitle", "Opening due for {name}", { name: party.name })}</DialogTitle>
        <DialogDescription>
          {partyType === "customer"
            ? tSafe("openingDues.addHintCustomer", "What they owed on the day the books started here, carried over from the old system. Posted against opening balance equity.")
            : tSafe("openingDues.addHintSupplier", "What the business owed them on the day the books started here, carried over from the old system. Posted against opening balance equity.")}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="opening-due-amount" required>{tSafe("openingDues.amount", "Amount owed")}</Label>
          <NumberInput id="opening-due-amount" inputMode="decimal" value={amount} min={0} step={0.01} disabled={saving} onValueChange={setAmount} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="opening-due-day" required>{tSafe("openingDues.day", "As of")}</Label>
          <DateField id="opening-due-day" value={day} onChange={setDay} disabled={saving} disableAfter={dayToDate(today)} yearPicker />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="opening-due-branch">{tSafe("openingDues.branch", "Branch")}</Label>
          <NativeSelect id="opening-due-branch" className="w-full" value={locationId} disabled={saving} onChange={(event) => setLocationId(event.target.value)}>
            {branches.map((branch) => (
              <option key={branch._id} value={branch._id}>
                {branch.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="opening-due-due-day">{tSafe("openingDues.dueDay", "Falls due")}</Label>
          <DateField
            id="opening-due-due-day"
            value={dueDay}
            onChange={setDueDay}
            disabled={saving}
            disableBefore={dayToDate(day)}
            placeholder={defaultDueDay}
            yearPicker
          />
          <p className="text-xs text-muted-foreground">
            {partyType === "supplier"
              ? tSafe("openingDues.dueDayHintSupplier", "Empty: the day plus their payment terms.")
              : tSafe("openingDues.dueDayHintCustomer", "Empty: the same day. It ages from the day it stood on.")}
          </p>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="opening-due-reference">{tSafe("openingDues.reference", "Old system's reference")}</Label>
          <Input id="opening-due-reference" maxLength={120} value={reference} disabled={saving} onChange={(event) => setReference(event.target.value)} />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="opening-due-note">{tSafe("openingDues.note", "Note")}</Label>
          <Textarea id="opening-due-note" rows={2} maxLength={1000} value={note} disabled={saving} onChange={(event) => setNote(event.target.value)} />
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" disabled={!ready}>
          {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Plus className="me-1.5 h-4 w-4" />}
          {tSafe("openingDues.submit", "Record opening due")}
        </Button>
      </DialogFooter>
    </form>
  );
}
