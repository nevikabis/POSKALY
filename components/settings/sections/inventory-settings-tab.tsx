"use client";

import { useTranslations } from "next-intl";
import { ShoppingCart } from "@/components/icons/i/shopping-cart";
import { SlidersHorizontal } from "@/components/icons/i/sliders-horizontal";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { NumberInput } from "@/components/ui/number-input";
import type { Settings } from "@/components/settings/types";
import { Segmented } from "@/components/settings/fields/segmented";
import {
  SettingList,
  SettingRow,
  SettingSwitchItem,
  SettingUnit,
  SETTING_WARNING,
} from "@/components/settings/fields/setting-row";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import {
  LOW_STOCK_THRESHOLD_BOUNDS,
  normalizeInventorySettings,
  type NegativeStockPolicy,
} from "@/lib/settings/sections/inventory";
import { SettingsTabHeader } from "./settings-tab-header";
import { SharedFeaturesCard } from "./shared-features-card";
import { StickySaveFooter } from "./sticky-save-footer";

/**
 * Settings → Inventory: the policies the stock ledger and the inventory
 * screens follow. Selling past zero at the till is Settings → Point of sale;
 * a branch's own reorder point is set on its row in Inventory.
 */
export function InventorySettingsTab(props: {
  settings: Settings;
  isSaving: boolean;
  isDirty: boolean;
  updateField: (path: string, value: unknown) => void;
  onSave: () => void | Promise<unknown>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { settings, updateField } = props;
  const inventory = normalizeInventorySettings(settings.inventory);

  const negativeOptions: readonly { id: NegativeStockPolicy; label: string }[] = [
    { id: "refuse", label: tSafe("inventory.settings.negativeRefuse", "Refuse") },
    { id: "allow", label: tSafe("inventory.settings.negativeAllow", "Allow") },
  ];

  return (
    <div className="space-y-4" data-testid="inventory-settings">
      <SettingsTabHeader
        title={tSafe("inventory.settings.title", "Inventory")}
        description={tSafe(
          "inventory.settings.description",
          "How stock is kept: what happens when a level would fall below zero, when an item counts as low, and which changes wait for approval.",
        )}
      />

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("inventory.settings.levels", "Stock levels")}</CardTitle>
        </CardHeader>
        <CardContent>
          <SettingList>
            <SettingRow
              inputId="inventoryNegativeStock"
              label={tSafe("inventory.settings.negativeStock", "Stock below zero in the back office")}
              hint={
                inventory.negativeStock === "allow" ? (
                  <span className={SETTING_WARNING}>
                    {tSafe(
                      "inventory.settings.negativeAllowHint",
                      "Adjustments and transfers may take a level below zero. It shows negative, and is reported, until received goods or a count put it right. The POS keeps its own setting.",
                    )}
                  </span>
                ) : (
                  tSafe(
                    "inventory.settings.negativeRefuseHint",
                    "An adjustment or a transfer that would take a level below zero is refused. A stock count may always set what is really there.",
                  )
                )
              }
            >
              <span id="inventoryNegativeStockLabel" className="sr-only">
                {tSafe("inventory.settings.negativeStock", "Stock below zero in the back office")}
              </span>
              <Segmented
                labelledBy="inventoryNegativeStockLabel"
                className="w-full grid-cols-2"
                value={inventory.negativeStock}
                options={negativeOptions}
                onChange={(value) => updateField("inventory.negativeStock", value)}
              />
            </SettingRow>
            <SettingRow
              inputId="inventoryLowStockThreshold"
              label={tSafe("inventory.settings.lowStockThreshold", "Low stock at")}
              hint={tSafe(
                "inventory.settings.lowStockThresholdHint",
                "An item is low at a branch when what is on hand falls to this number or below, unless the branch, the variant or the product sets its own reorder point. People who may see stock are told when an item becomes low.",
              )}
            >
              <NumberInput
                id="inventoryLowStockThreshold"
                className="w-24 tabular-nums"
                min={LOW_STOCK_THRESHOLD_BOUNDS.min}
                max={LOW_STOCK_THRESHOLD_BOUNDS.max}
                step={1}
                value={inventory.lowStockThreshold}
                whenEmpty="keep"
                onValueChange={(next) => {
                  if (next !== undefined) updateField("inventory.lowStockThreshold", next);
                }}
              />
              <SettingUnit>{tSafe("inventory.settings.units", "units")}</SettingUnit>
            </SettingRow>
          </SettingList>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("inventory.settings.approvals", "Approvals")}</CardTitle>
          <CardDescription>
            {tSafe(
              "inventory.settings.approvalsDesc",
              "A change made by someone whose role cannot approve waits until someone whose role can (Approve adjustments and counts) approves it. Stock does not move while it waits.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <SettingList>
            <SettingSwitchItem
              title={tSafe("inventory.settings.adjustmentApproval", "Approve adjustments")}
              description={tSafe(
                "inventory.settings.adjustmentApprovalDesc",
                "Damaged, lost, found and other changes made by hand wait for approval.",
              )}
              checked={inventory.adjustmentApproval}
              onCheckedChange={(on) => updateField("inventory.adjustmentApproval", on)}
            />
            <SettingSwitchItem
              title={tSafe("inventory.settings.countApproval", "Approve stock counts")}
              description={tSafe(
                "inventory.settings.countApprovalDesc",
                "A finished count waits for approval before its differences are applied.",
              )}
              checked={inventory.countApproval}
              onCheckedChange={(on) => updateField("inventory.countApproval", on)}
            />
            <SettingSwitchItem
              title={tSafe("inventory.settings.separateApprover", "Another person approves")}
              description={tSafe(
                "inventory.settings.separateApproverDesc",
                "Whoever made an adjustment or finished a count cannot approve it themselves. A count waiting for approval is cancelled only by an approver, and only an approver imports opening stock.",
              )}
              checked={inventory.separateApprover}
              onCheckedChange={(on) => updateField("inventory.separateApprover", on)}
            />
          </SettingList>
        </CardContent>
      </Card>

      <SharedFeaturesCard
        section="inventory"
        values={inventory as unknown as Record<string, unknown>}
        updateField={updateField}
        // Posmic D-843: a hotel sees only the switches its stores need.
        industry={(settings as { businessType?: string }).businessType}
      />

      <p className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
        <span className="inline-flex items-center gap-1">
          <ShoppingCart className="h-3.5 w-3.5" />
          {tSafe("inventory.settings.seePos", "Selling past zero at the POS: Settings → Point of sale.")}
        </span>
        <span className="inline-flex items-center gap-1">
          <SlidersHorizontal className="h-3.5 w-3.5" />
          {tSafe("inventory.settings.seeReorder", "A branch's own reorder point: its row in Inventory.")}
        </span>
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
