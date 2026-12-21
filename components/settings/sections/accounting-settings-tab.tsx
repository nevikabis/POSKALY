"use client";

import { useTranslations } from "next-intl";
import { ListTree } from "@/components/icons/i/list-tree";
import Link from "@/components/language/link";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NativeSelect } from "@/components/ui/native-select";
import type { Settings } from "@/components/settings/types";
import { SettingList, SettingRow, SettingSwitchItem } from "@/components/settings/fields/setting-row";
import { useAccountingLabels } from "@/components/accounting/accounting-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { normalizeAccountingSettings, type AccountingTenderKey } from "@/lib/settings/sections/accounting";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import { SettingsTabHeader } from "./settings-tab-header";
import { StickySaveFooter } from "./sticky-save-footer";

export interface AccountingSettingsOptions {
  branches: Array<{ id: string; name: string }>;
  /** Active cash and bank accounts. */
  accounts: Array<{ id: string; code: string; name: string; subtype: string; systemKey: SystemAccountKey | null; isSystem: boolean }>;
}

/**
 * Settings → Accounting: where the tills' money lands in the books. Each
 * branch's cash (drawers and safe), the default bank, and the account each
 * card, bank or other payment posts to. Unset, the system accounts take it.
 * And whether the menu offers the accountant's pages at all.
 */
export function AccountingSettingsTab(props: {
  settings: Settings;
  options: AccountingSettingsOptions;
  isSaving: boolean;
  isDirty: boolean;
  updateField: (path: string, value: unknown) => void;
  onSave: () => void | Promise<unknown>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { accountName } = useAccountingLabels();
  const { settings, updateField, options } = props;
  const accounting = normalizeAccountingSettings(settings.accounting);
  const cashAccounts = options.accounts.filter((account) => account.subtype === "cash");
  const bankAccounts = options.accounts.filter((account) => account.subtype === "bank");
  const label = (account: AccountingSettingsOptions["accounts"][number]) => `${account.code} · ${accountName(account)}`;

  const known = new Set(options.branches.map((branch) => branch.id));
  const setBranchCash = (locationId: string, accountId: string) => {
    // A mapping for a branch no longer listed would fail every save: it goes with the next one.
    const rest = accounting.branchCashAccounts.filter((entry) => entry.locationId !== locationId && known.has(entry.locationId));
    updateField("accounting.branchCashAccounts", accountId ? [...rest, { locationId, accountId }] : rest);
  };
  const tenderRows: Array<{ key: AccountingTenderKey; label: string; hint: string }> = [
    { key: "card", label: tSafe("accounting.settings.card", "Card payments"), hint: tSafe("accounting.settings.cardHint", "Unset: the default bank.") },
    { key: "bank", label: tSafe("accounting.settings.bank", "Bank transfers"), hint: tSafe("accounting.settings.bankHint", "Unset: the default bank.") },
    { key: "manual", label: tSafe("accounting.settings.manual", "Other payments"), hint: tSafe("accounting.settings.manualHint", "Unset: the default bank.") },
  ];

  return (
    <div className="space-y-4" data-testid="accounting-settings">
      <SettingsTabHeader
        title={tSafe("accounting.settings.title", "Accounting")}
        description={tSafe(
          "accounting.settings.description",
          "Which of your accounts the POS terminals and the back office post money to. Anything left unset uses the system's cash and bank accounts.",
        )}
      />

      <Card>
        <CardContent>
          <SettingList>
            <SettingSwitchItem
              title={tSafe("accounting.settings.accountantTools", "Accountant tools in the menu")}
              description={tSafe(
                "accounting.settings.accountantToolsHint",
                "Journals, chart of accounts, general ledger, trial balance, fiscal periods, books check, bank reconciliation and fixed assets. Switch it off when nobody keeps the books by hand: the statements and money in and out stay, the books still keep themselves, and the pages still open from a link.",
              )}
              checked={accounting.accountantTools}
              onCheckedChange={(on) => updateField("accounting.accountantTools", on)}
            />
          </SettingList>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("accounting.settings.cashTitle", "Each branch's cash")}</CardTitle>
          <CardDescription>{tSafe("accounting.settings.cashHint", "The cash its POS terminals take, give back and count. Add a cash account in the chart to give a branch its own.")}</CardDescription>
        </CardHeader>
        <CardContent>
          <SettingList>
            {options.branches.map((branch) => {
              const current = accounting.branchCashAccounts.find((entry) => entry.locationId === branch.id)?.accountId ?? "";
              return (
                <SettingRow key={branch.id} inputId={`cash-${branch.id}`} label={branch.name}>
                  <NativeSelect id={`cash-${branch.id}`} value={current} onChange={(event) => setBranchCash(branch.id, event.target.value)} className="w-full @xl:w-72">
                    <option value="">{tSafe("accounting.settings.systemCash", "Cash on hand (the system's)")}</option>
                    {cashAccounts.filter((account) => !account.isSystem).map((account) => (
                      <option key={account.id} value={account.id}>
                        {label(account)}
                      </option>
                    ))}
                  </NativeSelect>
                </SettingRow>
              );
            })}
          </SettingList>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("accounting.settings.bankTitle", "Bank")}</CardTitle>
        </CardHeader>
        <CardContent>
          <SettingList>
            <SettingRow inputId="accounting-default-bank" label={tSafe("accounting.settings.defaultBank", "Default bank account")}>
              <NativeSelect
                id="accounting-default-bank"
                value={accounting.defaultBankAccountId ?? ""}
                onChange={(event) => updateField("accounting.defaultBankAccountId", event.target.value || null)}
                className="w-full @xl:w-72"
              >
                <option value="">{tSafe("accounting.settings.systemBank", "Bank (the system's)")}</option>
                {bankAccounts.filter((account) => !account.isSystem).map((account) => (
                  <option key={account.id} value={account.id}>
                    {label(account)}
                  </option>
                ))}
              </NativeSelect>
            </SettingRow>
            {tenderRows.map((row) => (
              <SettingRow key={row.key} inputId={`accounting-tender-${row.key}`} label={row.label} hint={row.hint}>
                <NativeSelect
                  id={`accounting-tender-${row.key}`}
                  value={accounting.tenderAccounts[row.key] ?? ""}
                  onChange={(event) => updateField(`accounting.tenderAccounts.${row.key}`, event.target.value || null)}
                  className="w-full @xl:w-72"
                >
                  <option value="">{tSafe("accounting.settings.unset", "Not set")}</option>
                  {[...bankAccounts, ...cashAccounts].map((account) => (
                    <option key={account.id} value={account.id}>
                      {label(account)}
                    </option>
                  ))}
                </NativeSelect>
              </SettingRow>
            ))}
          </SettingList>
        </CardContent>
      </Card>

      <p className="text-muted-foreground flex items-center gap-1 text-xs">
        <ListTree className="h-3.5 w-3.5" />
        <Link href="/accounting/accounts" className="hover:underline">
          {tSafe("accounting.settings.seeChart", "Add cash and bank accounts in the chart of accounts.")}
        </Link>
      </p>

      <StickySaveFooter
        label={tSafe("admin.settings.general.save", "Save changes")}
        isSaving={props.isSaving}
        isDirty={props.isDirty}
        onSave={props.onSave}
      />
    </div>
  );
}
