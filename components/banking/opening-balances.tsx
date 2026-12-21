"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useLocale } from "next-intl";
import { BookOpen } from "@/components/icons/i/book-open";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Undo2 } from "@/components/icons/i/undo-2";
import { StatusBadge } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { ReverseReasonDialog } from "@/components/banking/fund-transfers-list";
import { generateId } from "@/components/catalog/option-helpers";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, ApiClientError, describeApiError } from "@/lib/api/client";
import type { AccountType } from "@/lib/accounting/account-types";
import type { AccountView } from "@/lib/accounting/chart";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import type { OpeningBalanceView, OpeningExistsDetails } from "@/lib/banking/opening-balances";
import { cn } from "@/lib/utils";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableFrame } from "@/components/common/table-frame";

/** Cash and bank: they open once (Money review gap 5, lib/banking/opening-balances.ts); a loan or capital may open in parts. */
const OPENS_ONCE: ReadonlySet<string> = new Set(["cash", "bank"]);

/** The opening the server says already stands on the account (409 `OPENING_EXISTS`), or null for any other failure. */
function openingExistsOf(error: unknown): OpeningExistsDetails | null {
  if (!(error instanceof ApiClientError) || error.code !== "OPENING_EXISTS") return null;
  return (error.details?.existing as OpeningExistsDetails | undefined) ?? null;
}

/**
 * The accounts that never take an opening balance here: the ones a
 * sub-ledger keeps (their documents are the figure) and the equity the
 * openings post against. Copied from `SUB_LEDGER_KEYS` in
 * lib/accounting/manual-journal.ts (a server-only file), plus
 * `opening_balance_equity`, as lib/banking/opening-balances.ts refuses them.
 */
const NOT_OPENED: ReadonlySet<SystemAccountKey> = new Set<SystemAccountKey>([
  "accounts_receivable",
  "accounts_payable",
  "goods_received_not_billed",
  "inventory",
  "gift_card_liability",
  "loyalty_liability",
  "store_credit_payable",
  "customer_advances",
  "supplier_advances",
  "opening_balance_equity",
]);

/** Balance-sheet types: an income or an expense has no opening balance. */
const OPENED_TYPES: readonly AccountType[] = ["asset", "liability", "equity"];

/** A calendar day as a Date at local midnight, for the date picker's limit. */
function dayToDate(day: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date!);
}

function useDayText() {
  const locale = useLocale();
  return useCallback(
    (day: string) => {
      const date = dayToDate(day);
      return date ? new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(date) : day;
    },
    [locale],
  );
}

/**
 * Cash and bank → Opening balances (G2): what an account held on the day the
 * business started keeping its books here, against opening balance equity.
 * Never edited; a wrong one is reversed and entered again (the whole
 * business, `accounting.journal`).
 */
export function OpeningBalancesCard({ openings, canOpen, onAdd }: { openings: OpeningBalanceView[]; canOpen: boolean; onAdd: () => void }) {
  const { t, tSafe, accountName, typeLabel } = useAccountingLabels();
  const money = useMoney();
  const dayText = useDayText();
  const router = useRouter();
  // Kept after the dialog closes, so its words do not blank while it fades out.
  const [reversing, setReversing] = useState<OpeningBalanceView | null>(null);
  const [reverseOpen, setReverseOpen] = useState(false);

  const nameOf = (account: OpeningBalanceView["account"]) => `${account.code} ${accountName(account)}`;
  const typeOf = (type: string) => (OPENED_TYPES.includes(type as AccountType) ? typeLabel(type as AccountType) : type);

  const reverse = async (reason: string, requestKey: string) => {
    if (!reversing) return false;
    try {
      const { opening } = await apiClient.post<{ opening: OpeningBalanceView }>(
        `/api/accounting/opening-balances/${reversing.id}/reverse`,
        { reason },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("banking.openings.reversed", "{number} was reversed", { number: opening.number }));
      router.refresh();
      return true;
    } catch (error) {
      toast.error(describeApiError(error, tSafe("banking.openings.reverseFailed", "The opening balance was not reversed")));
      return false;
    }
  };

  return (
    <Card data-testid="opening-balances">
      <CardHeader className="gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1.5">
          <CardTitle>{tSafe("banking.openings.title", "Opening balances")}</CardTitle>
          <CardDescription>
            {tSafe(
              "banking.openings.hint",
              "What each account held on the day you started keeping your books here: cash in a safe, the bank, a loan, the owner's capital. Customers, suppliers and stock open from their own documents.",
            )}
          </CardDescription>
        </div>
        {canOpen ? (
          <Button type="button" variant="secondary" size="sm" className="shrink-0" onClick={onAdd}>
            <Plus className="me-1.5 h-4 w-4" />
            {tSafe("banking.openings.add", "Add opening balance")}
          </Button>
        ) : null}
      </CardHeader>
      <CardContent>
        {openings.length === 0 ? (
          <p className="text-sm text-muted-foreground">{tSafe("banking.openings.empty", "No opening balances yet.")}</p>
        ) : (
          <TableFrame bare>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("banking.openings.account", "Account")}</TableHead>
                <TableHead className="hidden md:table-cell">{tSafe("banking.openings.entry", "Entry")}</TableHead>
                <TableHead className="hidden lg:table-cell">{tSafe("banking.openings.branch", "Branch")}</TableHead>
                <TableHead className="text-end">{tSafe("banking.openings.amount", "Amount")}</TableHead>
                <TableHead className="w-[1%]" aria-label={t("common.actions")} />
              </TableRow>
            </TableHeader>
            <TableBody>
              {openings.map((row) => {
                const reversed = row.status === "reversed";
                return (
                  <TableRow key={row.id} data-testid={`opening-${row.number}`}>
                    <TableCell className="align-top">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={cn("font-medium", reversed && "text-muted-foreground line-through")}>{nameOf(row.account)}</span>
                        {reversed ? (
                          <StatusBadge domain="receipt" state="reversed" label={tSafe("banking.status.reversed", "Reversed")} />
                        ) : null}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {typeOf(row.account.type)}
                        <span className="md:hidden">{` · ${row.number} · ${dayText(row.day)}`}</span>
                        <span className="lg:hidden">{row.location ? ` · ${row.location.name}` : ""}</span>
                      </p>
                      {row.note ? <p className="text-xs text-muted-foreground">{row.note}</p> : null}
                      {reversed && row.reversalReason ? (
                        <p className="text-xs text-status-danger-ink">
                          {tSafe("banking.openings.reversedWhy", "Reversed: {reason}", { reason: row.reversalReason })}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell className="hidden align-top md:table-cell">
                      <span className="font-mono">{row.number}</span>
                      <p className="text-xs text-muted-foreground">{dayText(row.day)}</p>
                    </TableCell>
                    <TableCell className="hidden align-top text-muted-foreground lg:table-cell">
                      {row.location?.name ?? tSafe("banking.openings.wholeBusiness", "The whole business")}
                    </TableCell>
                    <TableCell className={cn("px-2 py-2 text-end align-top font-medium tabular-nums", reversed && "text-muted-foreground line-through")}>
                      {money(row.amount)}
                    </TableCell>
                    <TableCell className="align-top">
                      {canOpen && !reversed ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => {
                            setReversing(row);
                            setReverseOpen(true);
                          }}
                          aria-label={tSafe("banking.openings.reverse", "Reverse {number}", { number: row.number })}
                          title={tSafe("banking.openings.reverse", "Reverse {number}", { number: row.number })}
                        >
                          <Undo2 className="h-4 w-4" />
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </TableFrame>
        )}
      </CardContent>

      <ReverseReasonDialog
        open={reverseOpen}
        onOpenChange={setReverseOpen}
        title={tSafe("banking.openings.reverseTitle", "Reverse {number}?", { number: reversing?.number ?? "" })}
        description={tSafe(
          "banking.openings.reverseBody",
          "Takes {account}'s opening balance back out, on its own date. It stays in the list, marked reversed; enter the right one after.",
          { account: reversing ? nameOf(reversing.account) : "" },
        )}
        confirmLabel={tSafe("banking.openings.reverseConfirm", "Reverse opening balance")}
        onConfirm={reverse}
      />
    </Card>
  );
}

/** "Add opening balance": a balance-sheet account a sub-ledger does not keep, its balance, the day. */
export function OpeningBalanceDialog({
  open,
  onOpenChange,
  branches,
  asOfDay,
  standing,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  branches: Array<{ id: string; name: string }>;
  /** The business's today: the latest day an opening may carry. */
  asOfDay: string;
  /** The openings standing (posted): their accounts are marked in the picker; a cash or bank one blocks another (gap 5). */
  standing: readonly OpeningBalanceView[];
}) {
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => (saving ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl" data-testid="opening-balance-dialog">
        {/* The content unmounts when the dialog closes: each opening starts a fresh form. */}
        <OpeningBalanceForm
          branches={branches}
          asOfDay={asOfDay}
          standing={standing}
          saving={saving}
          setSaving={setSaving}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

function OpeningBalanceForm({
  branches,
  asOfDay,
  standing,
  saving,
  setSaving,
  onClose,
}: {
  branches: Array<{ id: string; name: string }>;
  asOfDay: string;
  standing: readonly OpeningBalanceView[];
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onClose: () => void;
}) {
  const { t, tSafe, accountName, typeLabel } = useAccountingLabels();
  const money = useMoney();
  const dayText = useDayText();
  const router = useRouter();
  const [chart, setChart] = useState<AccountView[] | null>(null);
  const [chartError, setChartError] = useState<string | null>(null);
  const [accountId, setAccountId] = useState("");
  const [amount, setAmount] = useState<number | undefined>(undefined);
  const [day, setDay] = useState(asOfDay);
  const [locationId, setLocationId] = useState("");
  const [note, setNote] = useState("");
  const [requestKey, setRequestKey] = useState(() => `opening-balance-${generateId()}`);

  useEffect(() => {
    let live = true;
    apiClient
      .get<{ accounts: AccountView[] }>("/api/accounting/accounts")
      .then((data) => {
        if (live) setChart(data.accounts);
      })
      .catch((error) => {
        if (live) setChartError(describeApiError(error, tSafe("banking.openings.chartFailed", "The accounts could not be loaded")));
      });
    return () => {
      live = false;
    };
  }, [tSafe]);

  const groups = useMemo(() => {
    const eligible = (chart ?? []).filter(
      (account) => account.isActive && OPENED_TYPES.includes(account.type) && !(account.systemKey && NOT_OPENED.has(account.systemKey)),
    );
    return OPENED_TYPES.map((type) => ({
      type,
      accounts: eligible.filter((account) => account.type === type).sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true })),
    })).filter((group) => group.accounts.length > 0);
  }, [chart]);
  // Reversed from this form (gap 5): gone from the block before the page's refresh brings the list.
  const [reversedIds, setReversedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [refused, setRefused] = useState<OpeningExistsDetails | null>(null);
  const [reverseOpen, setReverseOpen] = useState(false);
  const live = useMemo(() => standing.filter((row) => row.status === "posted" && !reversedIds.has(row.id)), [reversedIds, standing]);
  const opened = useMemo(() => new Set(live.map((row) => row.account.id)), [live]);
  const account = chart?.find((entry) => entry.id === accountId) ?? null;
  /** Gap 5: the opening a cash or bank account already has (the list's, or the server's 409): it blocks another. */
  const blocking = useMemo(() => {
    if (!account || !OPENS_ONCE.has(account.subtype)) return null;
    if (refused && refused.account.id === account.id && !reversedIds.has(refused.id)) {
      return { id: refused.id, number: refused.number, day: refused.day, amount: refused.amount };
    }
    const row = live.find((entry) => entry.account.id === account.id);
    return row ? { id: row.id, number: row.number, day: row.day, amount: row.amount } : null;
  }, [account, live, refused, reversedIds]);
  const ready = Boolean(account && amount !== undefined && amount !== 0 && day && !blocking);

  const reverseBlocking = async (reason: string, requestKey: string) => {
    if (!blocking) return false;
    try {
      const { opening } = await apiClient.post<{ opening: OpeningBalanceView }>(
        `/api/accounting/opening-balances/${blocking.id}/reverse`,
        { reason },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("banking.openings.reversed", "{number} was reversed", { number: opening.number }));
      setReversedIds((current) => new Set([...current, opening.id]));
      setRefused(null);
      router.refresh();
      return true;
    } catch (error) {
      toast.error(describeApiError(error, tSafe("banking.openings.reverseFailed", "The opening balance was not reversed")));
      return false;
    }
  };

  const sideHint = !account
    ? tSafe("banking.openings.amountHint", "On the account's usual side. Below zero for the other side.")
    : account.type === "asset"
      ? tSafe("banking.openings.amountHintAsset", "What it held. Below zero if it was overdrawn (a bank).")
      : account.type === "liability"
        ? tSafe("banking.openings.amountHintLiability", "What the business owed on it. Below zero for the other side.")
        : tSafe("banking.openings.amountHintEquity", "What it stood at. Below zero for the other side.");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!account) return toast.error(tSafe("banking.openings.chooseAccount", "Choose the account"));
    if (amount === undefined || amount === 0) return toast.error(tSafe("banking.openings.amountNeeded", "Enter the balance"));
    setSaving(true);
    try {
      const { opening } = await apiClient.post<{ opening: OpeningBalanceView }>(
        "/api/accounting/opening-balances",
        { accountId: account.id, amount, day, locationId: locationId || null, note: note.trim() || null },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("banking.openings.created", "Opening balance {number} recorded", { number: opening.number }));
      setSaving(false);
      onClose();
      router.refresh();
    } catch (error) {
      // Gap 5: someone opened this account meanwhile: the form shows that one, to reverse first.
      const exists = openingExistsOf(error);
      if (exists) {
        setRefused(exists);
        // The server keeps that refusal for its key: the next try is a new request.
        setRequestKey(`opening-balance-${generateId()}`);
      } else toast.error(describeApiError(error, tSafe("banking.openings.failed", "The opening balance was not recorded")));
      setSaving(false);
    }
  };

  return (
    <>
      <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4" data-testid="opening-balance-form">
        <DialogHeader>
          <DialogTitle>{tSafe("banking.openings.addTitle", "Add an opening balance")}</DialogTitle>
          <DialogDescription>
            {tSafe("banking.openings.addHintDues", "Posted against opening balance equity. What customers or suppliers owed is an opening due on their page; stock opens with the opening stock import.")}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="opening-account" required>{tSafe("banking.openings.account", "Account")}</Label>
            {chartError ? (
              <p className="text-sm text-destructive">{chartError}</p>
            ) : chart === null ? (
              <p className="flex h-9 items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("banking.openings.loadingAccounts", "Loading the accounts…")}
              </p>
            ) : (
              <NativeSelect id="opening-account" className="w-full" value={accountId} disabled={saving} onChange={(event) => setAccountId(event.target.value)}>
                <option value="" disabled>
                  {tSafe("banking.openings.chooseAccount", "Choose the account")}
                </option>
                {groups.map((group) => (
                  <optgroup key={group.type} label={typeLabel(group.type)}>
                    {group.accounts.map((entry) => (
                      <option key={entry.id} value={entry.id}>
                        {opened.has(entry.id)
                          ? tSafe("banking.openings.optionOpened", "{code} · {name} (has one)", { code: entry.code, name: accountName(entry) })
                          : `${entry.code} · ${accountName(entry)}`}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </NativeSelect>
            )}
            {account && blocking ? (
              <div className="space-y-2 rounded-md border border-status-warning-line bg-status-warning-soft px-3 py-2 text-xs text-status-warning-ink" role="alert" data-testid="opening-exists">
                <p>
                  {tSafe(
                    "banking.openings.existsBlocked",
                    "{account} already has an opening balance: {number} on {date}, {amount}. A cash or bank account opens once: reverse that one first, then enter the right figure.",
                    { account: `${account.code} · ${accountName(account)}`, number: blocking.number, date: dayText(blocking.day), amount: money(blocking.amount) },
                  )}
                </p>
                <Button type="button" variant="secondary" size="sm" disabled={saving} onClick={() => setReverseOpen(true)}>
                  <Undo2 className="me-1.5 h-3.5 w-3.5" />
                  {tSafe("banking.openings.reverse", "Reverse {number}", { number: blocking.number })}
                </Button>
              </div>
            ) : account && opened.has(account.id) ? (
              <p className="text-xs text-status-warning-ink">
                {tSafe("banking.openings.alreadyOpened", "This account has an opening balance already: a second one adds to it. Reverse the first if it was wrong.")}
              </p>
            ) : account ? (
              <p className="text-xs text-muted-foreground">{tSafe("banking.openings.balanceNow", "Balance today: {amount}", { amount: money(account.balance) })}</p>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="opening-amount" required>{tSafe("banking.openings.amount", "Amount")}</Label>
            <NumberInput id="opening-amount" inputMode="decimal" value={amount} step={0.01} disabled={saving} onValueChange={setAmount} />
            <p className="text-xs text-muted-foreground">{sideHint}</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="opening-day">{tSafe("banking.openings.day", "As of")}</Label>
            <DateField id="opening-day" value={day} onChange={setDay} disabled={saving} disableAfter={dayToDate(asOfDay)} yearPicker />
          </div>
          {branches.length > 0 ? (
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="opening-branch">{tSafe("banking.openings.branch", "Branch")}</Label>
              <NativeSelect id="opening-branch" className="w-full" value={locationId} disabled={saving} onChange={(event) => setLocationId(event.target.value)}>
                <option value="">{tSafe("banking.openings.wholeBusiness", "The whole business")}</option>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </NativeSelect>
              <p className="text-xs text-muted-foreground">{tSafe("banking.openings.branchHint", "A branch's cash belongs to that branch; a bank or a loan to the whole business.")}</p>
            </div>
          ) : null}
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="opening-note">{tSafe("banking.openings.note", "Note")}</Label>
            <Textarea id="opening-note" rows={2} maxLength={1000} value={note} disabled={saving} onChange={(event) => setNote(event.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={saving || !ready}>
            {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <BookOpen className="me-1.5 h-4 w-4" />}
            {tSafe("banking.openings.submit", "Record opening balance")}
          </Button>
        </DialogFooter>
      </form>

      {/* Outside the form: its own submit must not bubble into this one's. */}
      <ReverseReasonDialog
        open={reverseOpen}
        onOpenChange={setReverseOpen}
        title={tSafe("banking.openings.reverseTitle", "Reverse {number}?", { number: blocking?.number ?? "" })}
        description={tSafe(
          "banking.openings.reverseBody",
          "Takes {account}'s opening balance back out, on its own date. It stays in the list, marked reversed; enter the right one after.",
          { account: account ? `${account.code} ${accountName(account)}` : "" },
        )}
        confirmLabel={tSafe("banking.openings.reverseConfirm", "Reverse opening balance")}
        onConfirm={reverseBlocking}
      />
    </>
  );
}
