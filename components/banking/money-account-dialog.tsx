"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { generateId } from "@/components/catalog/option-helpers";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { AccountView } from "@/lib/accounting/chart";

/** A branch a new cash account can become the cash of, with the account it keeps its cash in now (if its own). */
export interface MoneyAccountBranch {
  id: string;
  name: string;
  /** "1010 Main safe": the branch's own cash account today; none = the business's cash. */
  currentCash?: string | null;
}

/**
 * "Add bank account" / "Add cash account" (G2): an asset of subtype bank or
 * cash in the chart, at the next free code unless one is typed. A cash
 * account can become a branch's cash in the same step (Settings →
 * Accounting), for someone who may change that. Used by Cash and bank and
 * by the chart of accounts.
 */
export function MoneyAccountDialog({
  open,
  onOpenChange,
  kind,
  branches = [],
  canMapBranch = false,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  kind: "bank" | "cash";
  /** The branches a cash account may be made the cash of (with `canMapBranch`). */
  branches?: MoneyAccountBranch[];
  canMapBranch?: boolean;
  onCreated?: (account: AccountView) => void;
}) {
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => (saving ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto" data-testid="money-account-dialog">
        {/* The content unmounts when the dialog closes: each opening starts a fresh form. */}
        <MoneyAccountForm
          kind={kind}
          branches={canMapBranch && kind === "cash" ? branches : []}
          saving={saving}
          setSaving={setSaving}
          onClose={() => onOpenChange(false)}
          onCreated={onCreated}
        />
      </DialogContent>
    </Dialog>
  );
}

/** The form, mounted per opening: fresh fields and one request key while it stays open. */
function MoneyAccountForm({
  kind,
  branches,
  saving,
  setSaving,
  onClose,
  onCreated,
}: {
  kind: "bank" | "cash";
  branches: MoneyAccountBranch[];
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onClose: () => void;
  onCreated?: (account: AccountView) => void;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [description, setDescription] = useState("");
  const [locationId, setLocationId] = useState("");
  const [requestKey] = useState(() => `money-account-${generateId()}`);

  const branch = branches.find((entry) => entry.id === locationId) ?? null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) return toast.error(tSafe("banking.account.nameNeeded", "Enter a name"));
    setSaving(true);
    try {
      const { account } = await apiClient.post<{ account: AccountView }>(
        "/api/accounting/cash-bank/accounts",
        {
          kind,
          name: name.trim(),
          code: code.trim() || null,
          description: description.trim() || null,
          locationId: kind === "cash" && locationId ? locationId : null,
        },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(
        branch
          ? tSafe("banking.account.createdForBranch", "{code} {name} was added as the cash of {branch}", { code: account.code, name: account.name, branch: branch.name })
          : tSafe("banking.account.created", "{code} {name} was added", { code: account.code, name: account.name }),
      );
      setSaving(false);
      onClose();
      onCreated?.(account);
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("banking.account.failed", "The account was not added")));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4" data-testid="money-account-form">
      <DialogHeader>
        <DialogTitle>{kind === "bank" ? tSafe("banking.account.addBankTitle", "Add a bank account") : tSafe("banking.account.addCashTitle", "Add a cash account")}</DialogTitle>
        <DialogDescription>
          {kind === "bank"
            ? tSafe("banking.account.addBankHint", "A bank account in the chart of accounts. Payments, receipts and transfers can name it.")
            : tSafe("banking.account.addCashHint", "A cash account in the chart of accounts: a safe, a petty cash box, or one branch's cash kept apart.")}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="money-account-name">{tSafe("banking.account.name", "Name")}</Label>
          <Input
            id="money-account-name"
            value={name}
            maxLength={120}
            required
            autoFocus
            disabled={saving}
            placeholder={kind === "bank" ? tSafe("banking.account.bankPlaceholder", "e.g. Current account at your bank") : tSafe("banking.account.cashPlaceholder", "e.g. Main branch safe")}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="money-account-code">{tSafe("banking.account.code", "Code")}</Label>
          <Input
            id="money-account-code"
            value={code}
            maxLength={20}
            disabled={saving}
            placeholder={tSafe("banking.account.codePlaceholder", "Next free code")}
            onChange={(event) => setCode(event.target.value)}
          />
        </div>
        {branches.length > 0 ? (
          <div className="space-y-1.5">
            <Label htmlFor="money-account-branch">{tSafe("banking.account.branch", "Cash of a branch")}</Label>
            <NativeSelect id="money-account-branch" className="w-full" value={locationId} disabled={saving} onChange={(event) => setLocationId(event.target.value)}>
              <option value="">{tSafe("banking.account.noBranch", "No branch")}</option>
              {branches.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </NativeSelect>
          </div>
        ) : null}
        {branch ? (
          <p className="text-xs text-muted-foreground sm:col-span-2" data-testid="money-account-branch-hint">
            {branch.currentCash
              ? tSafe("banking.account.replacesCash", "{branch} keeps its cash in {account} now: this account takes its place for cash sales and pay-outs there.", {
                  branch: branch.name,
                  account: branch.currentCash,
                })
              : tSafe("banking.account.becomesCash", "Cash sales and pay-outs at {branch} will use this account.", { branch: branch.name })}
          </p>
        ) : null}
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="money-account-description">{tSafe("banking.account.description", "Description")}</Label>
          <Textarea
            id="money-account-description"
            rows={2}
            maxLength={500}
            value={description}
            disabled={saving}
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" disabled={saving || !name.trim()}>
          {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
          {tSafe("banking.account.submit", "Add account")}
        </Button>
      </DialogFooter>
    </form>
  );
}
