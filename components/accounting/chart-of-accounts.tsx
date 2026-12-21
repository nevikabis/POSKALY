"use client";

import { useMemo, useState, type FormEvent } from "react";
import { Landmark } from "@/components/icons/i/landmark";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Power } from "@/components/icons/i/power";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { Lock } from "@/components/icons/i/lock";
import { Ellipsis } from "@/components/icons/i/ellipsis";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { subtypesOf, useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { MoneyAccountDialog } from "@/components/banking/money-account-dialog";
import { generateId } from "@/components/catalog/option-helpers";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import { ACCOUNT_TYPES, type AccountSubtype, type AccountType } from "@/lib/accounting/account-types";
import type { AccountView } from "@/lib/accounting/chart";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TableFrame } from "@/components/common/table-frame";

interface Draft {
  id: string | null;
  code: string;
  name: string;
  type: AccountType;
  subtype: AccountSubtype;
  parentId: string;
  description: string;
}

/** Parents before their children, by code; each with its depth for the indent. */
function ordered(accounts: AccountView[]): Array<{ account: AccountView; depth: number }> {
  const byParent = new Map<string, AccountView[]>();
  const ids = new Set(accounts.map((account) => account.id));
  for (const account of accounts) {
    const parent = account.parentId && ids.has(account.parentId) ? account.parentId : "";
    byParent.set(parent, [...(byParent.get(parent) ?? []), account]);
  }
  const out: Array<{ account: AccountView; depth: number }> = [];
  const walk = (parent: string, depth: number) => {
    for (const account of (byParent.get(parent) ?? []).sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }))) {
      out.push({ account, depth });
      walk(account.id, depth + 1);
    }
  };
  walk("", 0);
  return out;
}

/** Accounting → Chart of accounts: every account by type, with its balance; the business's own accounts added and looked after. */
export function ChartOfAccounts({ accounts, canManage }: { accounts: AccountView[]; canManage: boolean }) {
  const { t, tSafe, accountName, typeLabel, subtypeLabel } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [toggling, setToggling] = useState<AccountView | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  // G2: a bank account in one step (Cash and bank's dialog); it refreshes the chart when added.
  const [addingBank, setAddingBank] = useState(false);

  const byType = useMemo(
    () =>
      ACCOUNT_TYPES.map((type) => ({
        type,
        rows: ordered(accounts.filter((account) => account.type === type && (showInactive || account.isActive))),
        total: accounts.filter((account) => account.type === type).reduce((sum, account) => sum + account.balance, 0),
      })),
    [accounts, showInactive],
  );
  const inactiveCount = accounts.filter((account) => !account.isActive).length;

  const openNew = (type: AccountType = "expense") =>
    setDraft({ id: null, code: "", name: "", type, subtype: subtypesOf(type)[0]!, parentId: "", description: "" });
  const openEdit = (account: AccountView) =>
    setDraft({
      id: account.id,
      code: account.code,
      name: account.name,
      type: account.type,
      subtype: account.subtype,
      parentId: account.parentId ?? "",
      description: account.description,
    });
  const editing = draft?.id ? accounts.find((account) => account.id === draft.id) ?? null : null;
  const typeLocked = Boolean(editing && (editing.isSystem || editing.used));

  /** An account cannot sit under itself or one of its own children. */
  const parentChoices = useMemo(() => {
    if (!draft) return [];
    const blocked = new Set<string>();
    if (draft.id) {
      blocked.add(draft.id);
      let grew = true;
      while (grew) {
        grew = false;
        for (const account of accounts) {
          if (account.parentId && blocked.has(account.parentId) && !blocked.has(account.id)) {
            blocked.add(account.id);
            grew = true;
          }
        }
      }
    }
    return ordered(accounts.filter((account) => account.type === draft.type && account.isActive && !blocked.has(account.id)));
  }, [accounts, draft]);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    setSaving(true);
    const body = {
      code: draft.code.trim(),
      name: draft.name.trim(),
      ...(typeLocked ? {} : { type: draft.type, subtype: draft.subtype }),
      parentId: draft.parentId || null,
      description: draft.description.trim() || null,
    };
    try {
      if (draft.id) {
        await apiClient.patch(`/api/accounting/accounts/${draft.id}`, body);
        toast.success(tSafe("accounting.accounts.saved", "{code} was saved", { code: body.code }));
      } else {
        await apiClient.post("/api/accounting/accounts", body, { headers: { "Idempotency-Key": `account-${generateId()}` } });
        toast.success(tSafe("accounting.accounts.created", "{code} {name} was added", { code: body.code, name: body.name }));
      }
      setDraft(null);
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.accounts.saveFailed", "The account was not saved")));
    } finally {
      setSaving(false);
    }
  };

  const toggle = async () => {
    if (!toggling) return;
    const account = toggling;
    try {
      await apiClient.patch(`/api/accounting/accounts/${account.id}`, { isActive: !account.isActive });
      toast.success(
        account.isActive
          ? tSafe("accounting.accounts.deactivated", "{code} was deactivated", { code: account.code })
          : tSafe("accounting.accounts.activated", "{code} is active again", { code: account.code }),
      );
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.accounts.saveFailed", "The account was not saved")));
    } finally {
      setToggling(null);
    }
  };

  return (
    <PageShell data-testid="chart-of-accounts">
      <PageHeader
        title={tSafe("accounting.accounts.title", "Chart of accounts")}
        description={tSafe(
          "accounting.accounts.description",
          "System accounts are the ones sales, purchases and stock post to; add your own beside them. Balances are as of today.",
        )}
        secondary={[
          inactiveCount > 0 ? (
            <Button key="inactive" type="button" variant="secondary" onClick={() => setShowInactive((value) => !value)}>
              {showInactive
                ? tSafe("accounting.accounts.hideInactive", "Hide deactivated")
                : tSafe("accounting.accounts.showInactive", "Show deactivated ({count})", { count: inactiveCount })}
            </Button>
          ) : undefined,
          canManage ? (
            <Button key="bank" type="button" variant="secondary" onClick={() => setAddingBank(true)} data-testid="chart-add-bank-account">
              <Landmark className="me-1.5 h-4 w-4" />
              {tSafe("accounting.accounts.addBank", "Add bank account")}
            </Button>
          ) : undefined,
        ]}
        primary={
          canManage ? (
            <Button type="button" onClick={() => openNew()}>
              <Plus className="me-1.5 h-4 w-4" />
              {tSafe("accounting.accounts.add", "Add account")}
            </Button>
          ) : undefined
        }
      />

      {byType.map(({ type, rows, total }) => (
        <Card key={type} data-testid={`accounts-${type}`}>
          <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
            <CardTitle>{typeLabel(type)}</CardTitle>
            <span className="text-small font-medium tabular-nums">{money(total)}</span>
          </CardHeader>
          <CardContent>
            <TableFrame bare>
              <TableHeader>
                <TableRow>
                  <TableHead className="hidden w-[90px] sm:table-cell">{tSafe("accounting.accounts.code", "Code")}</TableHead>
                  <TableHead>{tSafe("accounting.accounts.name", "Name")}</TableHead>
                  <TableHead className="hidden md:table-cell">{tSafe("accounting.accounts.subtype", "Kind")}</TableHead>
                  <TableHead className="text-end">{tSafe("accounting.accounts.balance", "Balance")}</TableHead>
                  <TableHead className="w-[1%]" aria-label={t("common.actions")} />
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(({ account, depth }) => (
                  <TableRow key={account.id} data-testid={`account-${account.code}`}>
                    <TableCell className="hidden font-mono text-caption sm:table-cell">{account.code}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1.5" style={{ paddingInlineStart: `${depth * 1.25}rem` }}>
                        <span className="font-mono text-caption text-ink-3 sm:hidden">{account.code}</span>
                        <Link
                          href={`/accounting/ledger?account=${account.id}`}
                          title={tSafe("accounting.accounts.openLedger", "Ledger of {name}", { name: accountName(account) })}
                          className={account.isActive ? "font-medium hover:underline" : "font-medium text-ink-3 line-through hover:underline"}
                        >
                          {accountName(account)}
                        </Link>
                        {/* P-B-17: a system account is marked once, by a small lock; your own accounts carry no mark. */}
                        {account.isSystem ? (
                          <span title={tSafe("accounting.accounts.system", "System")} className="inline-flex text-ink-3">
                            <Lock aria-hidden className="size-3.5" />
                            <span className="sr-only">{tSafe("accounting.accounts.system", "System")}</span>
                          </span>
                        ) : null}
                        {!account.isActive ? <Badge variant="neutral" dot>{tSafe("accounting.accounts.inactive", "Deactivated")}</Badge> : null}
                      </div>
                      {account.description ? <p className="mt-0.5 text-caption text-ink-3" style={{ paddingInlineStart: `${depth * 1.25}rem` }}>{account.description}</p> : null}
                    </TableCell>
                    <TableCell className="hidden text-ink-3 md:table-cell">{subtypeLabel(account.subtype)}</TableCell>
                    <TableCell className="text-end tabular-nums">{money(account.balance)}</TableCell>
                    <TableCell>
                      <div className="flex justify-end gap-1">
                        {canManage ? (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 px-2.5 text-ink-2 hover:text-foreground"
                            onClick={() => openEdit(account)}
                            aria-label={tSafe("accounting.accounts.edit", "Edit {name}", { name: accountName(account) })}
                          >
                            {tSafe("accounting.accounts.editShort", "Edit")}
                          </Button>
                        ) : null}
                        {canManage && !account.isSystem ? (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button variant="quiet" size="icon-sm" className="size-8 text-ink-2" aria-label={tSafe("accounting.accounts.moreFor", "More for {name}", { name: accountName(account) })}>
                                <Ellipsis className="size-4" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onSelect={() => setToggling(account)}>
                                <Power className="size-4" />
                                {account.isActive ? tSafe("accounting.accounts.deactivateShort", "Deactivate") : tSafe("accounting.accounts.activateShort", "Activate")}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
                {rows.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="py-6 text-center text-small text-ink-3">
                      {tSafe("accounting.accounts.empty", "No accounts of this type")}
                    </TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </TableFrame>
          </CardContent>
        </Card>
      ))}

      <Dialog open={draft !== null} onOpenChange={(open) => (open ? null : setDraft(null))}>
        <DialogContent>
          <form onSubmit={(event) => void save(event)} className="space-y-4">
            <DialogHeader>
              <DialogTitle>
                {draft?.id ? tSafe("accounting.accounts.editTitle", "Edit account") : tSafe("accounting.accounts.addTitle", "Add an account")}
              </DialogTitle>
              <DialogDescription>
                {typeLocked
                  ? tSafe("accounting.accounts.typeLocked", "Journals name this account, or it is a system account: its type stays.")
                  : tSafe("accounting.accounts.typeHint", "The type decides where the account shows in the reports.")}
              </DialogDescription>
            </DialogHeader>
            {draft ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="account-code">{tSafe("accounting.accounts.code", "Code")}</Label>
                  <Input id="account-code" value={draft.code} maxLength={20} required onChange={(event) => setDraft({ ...draft, code: event.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="account-name">{tSafe("accounting.accounts.name", "Name")}</Label>
                  <Input id="account-name" value={draft.name} maxLength={120} required onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="account-type">{tSafe("accounting.accounts.type", "Type")}</Label>
                  <NativeSelect
                    id="account-type"
                    value={draft.type}
                    disabled={typeLocked}
                    onChange={(event) => {
                      const type = event.target.value as AccountType;
                      setDraft({ ...draft, type, subtype: subtypesOf(type)[0]!, parentId: "" });
                    }}
                  >
                    {ACCOUNT_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {typeLabel(type)}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="account-subtype">{tSafe("accounting.accounts.subtype", "Kind")}</Label>
                  <NativeSelect
                    id="account-subtype"
                    value={draft.subtype}
                    disabled={typeLocked}
                    onChange={(event) => setDraft({ ...draft, subtype: event.target.value as AccountSubtype })}
                  >
                    {subtypesOf(draft.type).map((subtype) => (
                      <option key={subtype} value={subtype}>
                        {subtypeLabel(subtype)}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="account-parent">{tSafe("accounting.accounts.parent", "Under")}</Label>
                  <NativeSelect id="account-parent" value={draft.parentId} onChange={(event) => setDraft({ ...draft, parentId: event.target.value })}>
                    <option value="">{tSafe("accounting.accounts.noParent", "Nothing (top level)")}</option>
                    {parentChoices.map(({ account, depth }) => (
                      <option key={account.id} value={account.id}>
                        {`${"— ".repeat(depth)}${account.code} ${accountName(account)}`}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="account-description">{tSafe("accounting.accounts.descriptionLabel", "Description")}</Label>
                  <Textarea id="account-description" rows={2} maxLength={500} value={draft.description} onChange={(event) => setDraft({ ...draft, description: event.target.value })} />
                </div>
              </div>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="secondary" disabled={saving} onClick={() => setDraft(null)}>
                {t("common.cancel")}
              </Button>
              <Button type="submit" disabled={saving}>
                {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
                {t("common.save")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={toggling !== null}
        onOpenChange={(open) => (open ? null : setToggling(null))}
        onConfirm={() => void toggle()}
        title={
          toggling?.isActive
            ? tSafe("accounting.accounts.deactivateTitle", "Deactivate {code}?", { code: toggling?.code ?? "" })
            : tSafe("accounting.accounts.activateTitle", "Activate {code}?", { code: toggling?.code ?? "" })
        }
        description={
          toggling?.isActive
            ? tSafe("accounting.accounts.deactivateBody", "It leaves the pickers. Its journals stay. An account with a balance cannot be deactivated.")
            : tSafe("accounting.accounts.activateBody", "It comes back to the pickers.")
        }
        confirmText={toggling?.isActive ? tSafe("accounting.accounts.deactivateConfirm", "Deactivate") : tSafe("accounting.accounts.activateConfirm", "Activate")}
      />

      {canManage ? <MoneyAccountDialog open={addingBank} onOpenChange={setAddingBank} kind="bank" /> : null}
    </PageShell>
  );
}
