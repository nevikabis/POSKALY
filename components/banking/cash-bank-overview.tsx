"use client";

import { useMemo, useState } from "react";
import { useLocale } from "next-intl";
import { ArrowLeftRight } from "@/components/icons/i/arrow-left-right";
import { BookOpen } from "@/components/icons/i/book-open";
import { Info } from "@/components/icons/i/info";
import { Landmark } from "@/components/icons/i/landmark";
import { Wallet } from "@/components/icons/i/wallet";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { FundTransferDialog, type TransferAccount } from "@/components/banking/fund-transfer-dialog";
import { FundTransfersList } from "@/components/banking/fund-transfers-list";
import { MoneyAccountDialog, type MoneyAccountBranch } from "@/components/banking/money-account-dialog";
import { OpeningBalanceDialog, OpeningBalancesCard } from "@/components/banking/opening-balances";
import type { ListResult } from "@/lib/api/list-query";
import type { CashBankOverview as Overview, MoneyAccountRow } from "@/lib/banking/cash-bank";
import type { FundTransferView } from "@/lib/banking/fund-transfers";
import type { OpeningBalanceView } from "@/lib/banking/opening-balances";
import { cn } from "@/lib/utils";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableFrame, TOTAL_ROW } from "@/components/common/table-frame";

/** A calendar day ("2026-10-12") in the viewer's words, never shifted by a timezone. */
function dayText(day: string, locale: string | undefined) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  const [year, month, date] = day.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(new Date(year!, month! - 1, date!));
}

/**
 * Accounting → Cash and bank (G2): the money accounts with their balances
 * today, which branch's cash each is and where the till's tenders land; the
 * till's cash in transit; money moved between them; the opening balances.
 * The actions follow what the viewer may do (`overview.can`).
 */
export function CashBankOverview({
  overview,
  transfers,
  openings,
  canViewLedger,
}: {
  overview: Overview;
  transfers: ListResult<FundTransferView>;
  openings: OpeningBalanceView[];
  /** The ledger is an `accounting.view` page: a person who only moves money gets no link. */
  canViewLedger: boolean;
}) {
  const locale = useLocale();
  const { tSafe, accountName, subtypeLabel } = useAccountingLabels();
  const money = useMoney();
  const { can } = overview;

  const [accountKind, setAccountKind] = useState<"bank" | "cash">("bank");
  const [accountOpen, setAccountOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [transferFrom, setTransferFrom] = useState<string | undefined>(undefined);
  const [openingOpen, setOpeningOpen] = useState(false);

  const tenderLabel: Record<string, string> = {
    card: tSafe("banking.tenders.card", "Card sales"),
    bank: tSafe("banking.tenders.bank", "Bank transfer sales"),
    manual: tSafe("banking.tenders.manual", "Other tender sales"),
  };

  const transitName = overview.transit ? accountName({ name: overview.transit.name, systemKey: "cash_in_transit" }) : "";
  const byId = useMemo(() => new Map(overview.accounts.map((account) => [account.id, account])), [overview.accounts]);

  /** An account a transfer names, with its translated name when it is a system one. */
  const nameOf = (account: { id: string; name: string }) => {
    if (overview.transit && account.id === overview.transit.id) return transitName;
    const known = byId.get(account.id);
    return accountName({ name: account.name, systemKey: known?.systemKey ?? null });
  };

  const transferAccounts: TransferAccount[] = useMemo(
    () => [
      ...overview.accounts
        .filter((account) => account.isActive)
        .map((account) => ({
          id: account.id,
          code: account.code,
          name: account.name,
          systemKey: account.systemKey,
          balance: account.balance,
          cashOf: account.cashOf,
          isDefaultBank: account.isDefaultBank,
        })),
      ...(overview.transit
        ? [{ id: overview.transit.id, code: overview.transit.code, name: overview.transit.name, systemKey: "cash_in_transit" as const, balance: overview.transit.balance, cashOf: [] }]
        : []),
    ],
    [overview.accounts, overview.transit],
  );

  const accountBranches: MoneyAccountBranch[] = overview.branches.map((branch) => {
    const current = branch.cashAccountId ? byId.get(branch.cashAccountId) : undefined;
    return { id: branch.id, name: branch.name, currentCash: current ? `${current.code} ${accountName(current)}` : null };
  });

  const activeTotal = overview.accounts.filter((account) => account.isActive).reduce((sum, account) => sum + account.balance, 0);
  const standingOpenings = openings.filter((row) => row.status === "posted");
  const showOpenings = can.open || openings.length > 0;

  const openAccount = (kind: "bank" | "cash") => {
    setAccountKind(kind);
    setAccountOpen(true);
  };
  const openTransfer = (fromId?: string) => {
    setTransferFrom(fromId);
    setTransferOpen(true);
  };

  const accountLink = (account: MoneyAccountRow) =>
    canViewLedger ? (
      <Link href={`/accounting/ledger?account=${account.id}`} className={cn("font-medium hover:underline", !account.isActive && "text-muted-foreground line-through")}>
        {accountName(account)}
      </Link>
    ) : (
      <span className={cn("font-medium", !account.isActive && "text-muted-foreground line-through")}>{accountName(account)}</span>
    );

  return (
    <PageShell data-testid="cash-bank">
      <PageHeader
        title={tSafe("banking.overview.title", "Cash and bank")}
        description={tSafe("banking.overview.asOf", "Balances as of {day}", { day: dayText(overview.asOfDay, locale) })}
        secondary={[
          can.addAccount ? (
            <Button key="bank" type="button" variant="secondary" onClick={() => openAccount("bank")} data-testid="add-bank-account">
              <Landmark className="me-1.5 h-4 w-4" />
              {tSafe("banking.overview.addBank", "Add bank account")}
            </Button>
          ) : undefined,
          can.addAccount ? (
            <Button key="cash" type="button" variant="secondary" onClick={() => openAccount("cash")} data-testid="add-cash-account">
              <Wallet className="me-1.5 h-4 w-4" />
              {tSafe("banking.overview.addCash", "Add cash account")}
            </Button>
          ) : undefined,
        ]}
        more={can.open ? [{ key: "opening", label: tSafe("banking.openings.add", "Add opening balance"), icon: <BookOpen className="size-4" />, onSelect: () => setOpeningOpen(true) }] : undefined}
        primary={
          can.transfer ? (
            <Button type="button" onClick={() => openTransfer()} data-testid="transfer-money">
              <ArrowLeftRight className="me-1.5 h-4 w-4" />
              {tSafe("banking.overview.transfer", "Transfer money")}
            </Button>
          ) : undefined
        }
      />

      {overview.scoped ? (
        <div className="flex items-start gap-2 rounded-control border border-status-info-line bg-status-info-soft px-3 py-2 text-small text-status-info-ink">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <p>{tSafe("banking.overview.scoped", "Balances of your branches only: what the other branches hold is not counted.")}</p>
        </div>
      ) : null}

      {overview.transit ? (
        <Card data-testid="cash-in-transit" role="region" aria-label={transitName}>
          <CardContent className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="font-medium">
                <span className="me-1.5 font-mono text-caption text-ink-3">{overview.transit.code}</span>
                {canViewLedger ? (
                  <Link href={`/accounting/ledger?account=${overview.transit.id}`} className="hover:underline">
                    {transitName}
                  </Link>
                ) : (
                  transitName
                )}
              </p>
              <p className="text-small text-ink-2">{tSafe("banking.overview.transitHint", "A POS's cash taken out of the drawer waits here until it is banked or spent.")}</p>
            </div>
            <div className="flex items-center justify-between gap-3 sm:justify-end">
              <span className={cn("text-figure-m tabular-nums", overview.transit.balance < 0 && "text-status-danger-ink")} data-testid="cash-in-transit-balance">
                {money(overview.transit.balance)}
              </span>
              {can.transfer && overview.transit.balance > 0 ? (
                <Button type="button" variant="secondary" size="sm" onClick={() => openTransfer(overview.transit!.id)} data-testid="bank-transit">
                  <Landmark className="me-1.5 h-4 w-4" />
                  {tSafe("banking.overview.bankIt", "Bank it")}
                </Button>
              ) : null}
            </div>
          </CardContent>
        </Card>
      ) : null}

      <Card data-testid="money-accounts">
        <CardHeader>
          <CardTitle>{tSafe("banking.overview.accounts", "Cash and bank accounts")}</CardTitle>
          <CardDescription>
            {tSafe("banking.overview.accountsHint", "Which branch's cash each one is and the default bank are set in Settings → Accounting.")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <TableFrame bare>
            <TableHeader>
              <TableRow>
                <TableHead className="hidden w-[90px] sm:table-cell">{tSafe("banking.overview.code", "Code")}</TableHead>
                <TableHead>{tSafe("banking.overview.account", "Account")}</TableHead>
                <TableHead className="hidden md:table-cell">{tSafe("banking.overview.kind", "Kind")}</TableHead>
                <TableHead className="text-end">{tSafe("banking.overview.balance", "Balance")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.accounts.map((account) => (
                <TableRow key={account.id} data-testid={`money-account-${account.code}`}>
                  <TableCell className="hidden align-top font-mono text-caption sm:table-cell">{account.code}</TableCell>
                  <TableCell className="align-top">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-mono text-caption text-ink-3 sm:hidden">{account.code}</span>
                      {accountLink(account)}
                      <span className="text-caption text-ink-3 md:hidden">{subtypeLabel(account.subtype)}</span>
                    </div>
                    {account.cashOf.length > 0 || account.isDefaultBank || account.tenders.length > 0 || !account.isActive ? (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {account.cashOf.map((branch) => (
                          <Badge key={branch.id} variant="neutral" className="whitespace-normal text-start">
                            {tSafe("banking.overview.cashOf", "Cash of {branch}", { branch: branch.name })}
                          </Badge>
                        ))}
                        {account.isDefaultBank ? (
                          <Badge variant="info">
                            {tSafe("banking.overview.defaultBank", "Default bank")}
                          </Badge>
                        ) : null}
                        {account.tenders.map((tender) => (
                          <Badge key={tender} variant="chip">
                            {tenderLabel[tender] ?? tender}
                          </Badge>
                        ))}
                        {!account.isActive ? <Badge variant="neutral" dot>{tSafe("banking.overview.inactive", "Deactivated")}</Badge> : null}
                      </div>
                    ) : null}
                  </TableCell>
                  <TableCell className="hidden align-top text-ink-3 md:table-cell">{subtypeLabel(account.subtype)}</TableCell>
                  <TableCell className={cn("text-end align-top font-medium tabular-nums", account.balance < 0 && "text-status-danger-ink")}>{money(account.balance)}</TableCell>
                </TableRow>
              ))}
              {overview.accounts.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={4} className="py-6 text-center text-small text-ink-3">
                    {tSafe("banking.overview.empty", "No cash or bank accounts yet.")}
                  </TableCell>
                </TableRow>
              ) : null}
            </TableBody>
            {overview.accounts.length > 0 ? (
              <tfoot>
                <TableRow className={TOTAL_ROW}>
                  <TableCell className="hidden sm:table-cell" />
                  <TableCell>{tSafe("banking.overview.total", "Total")}</TableCell>
                  <TableCell className="hidden md:table-cell" />
                  <TableCell className="text-end tabular-nums" data-testid="money-accounts-total">
                    {money(Math.round(activeTotal * 1e6) / 1e6)}
                  </TableCell>
                </TableRow>
              </tfoot>
            ) : null}
          </TableFrame>
        </CardContent>
      </Card>

      {can.transfer || transfers.total > 0 ? <FundTransfersList initial={transfers} nameOf={nameOf} /> : null}

      {showOpenings ? <OpeningBalancesCard openings={openings} canOpen={can.open} onAdd={() => setOpeningOpen(true)} /> : null}

      {can.addAccount ? (
        <MoneyAccountDialog open={accountOpen} onOpenChange={setAccountOpen} kind={accountKind} branches={accountBranches} canMapBranch={can.mapBranch} />
      ) : null}
      {can.transfer ? (
        <FundTransferDialog
          open={transferOpen}
          onOpenChange={setTransferOpen}
          accounts={transferAccounts}
          branches={overview.branches.map((branch) => ({ id: branch.id, name: branch.name }))}
          branchRequired={overview.scoped}
          asOfDay={overview.asOfDay}
          initialFromId={transferFrom}
        />
      ) : null}
      {can.open ? (
        <OpeningBalanceDialog
          open={openingOpen}
          onOpenChange={setOpeningOpen}
          branches={overview.branches.map((branch) => ({ id: branch.id, name: branch.name }))}
          asOfDay={overview.asOfDay}
          standing={standingOpenings}
        />
      ) : null}
    </PageShell>
  );
}
