"use client";

import { useTranslations } from "next-intl";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { SettingList, SettingSwitchItem } from "@/components/settings/fields/setting-row";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { inventorySwitchShown, inventorySwitchText, type InventorySwitchKey } from "@/lib/settings/inventory-switches-by-type";
import { posSwitchHiddenForType } from "@/lib/settings/food-service-settings";

/**
 * BT port wave 0: the shared-feature switches of lib/business-type/type-defaults.ts, as posmic places them
 * (Settings → Inventory and Settings → POS). Any business type may turn one on; a type's defaults turn some on
 * at install. Kept here, not imported from type-defaults (server-only), so the list stays client-safe.
 */
const SWITCHES = {
  inventory: [
    ["warrantyClaims", "Warranty claims", "Show Warranty claims in Inventory."],
    ["collections", "Seasons and collections", "Group products into seasons and collections, with dates, targets and a performance report."],
    ["rfid", "RFID tags", "Read and write RFID tags on products for counts and checkout."],
    ["serialNumbers", "Serial numbers", "Track each unit by its serial or IMEI number, from receiving to sale."],
    ["deviceModels", "Models", "File products under brand models (a phone model and its variants)."],
    ["specifications", "Specifications", "Keep technical specifications on products and compare them."],
    ["invoiceCharges", "Invoice charges", "Add typed charges to invoices: delivery, loading, cutting."],
    ["customerProjects", "Customer projects", "Sell and deliver against a customer's project or site."],
    ["deliveryVehicles", "Delivery vehicles", "Keep delivery vehicles and assign them to deliveries."],
    ["maxStock", "Maximum stock", "Set a most-to-hold level per product; reorders stop there."],
    ["salesOrders", "Sales orders", "Take orders for later delivery: stock is held for them and delivered in parts."],
    ["digitalGoods", "Digital goods", "Sell codes, licence keys and downloads, delivered after payment from a code pool."],
    ["customerMoq", "Customer minimum order", "Set a minimum order quantity per customer or product."],
    ["requisitions", "Purchase requisitions", "Staff request purchases; an approver turns them into purchase orders."],
    ["tags", "Tags", "Give members, assets and orders tags and cards (codes, QR, RFID)."],
    ["assetMaintenance", "Asset maintenance", "Keep assets with their maintenance schedule, tickets and downtime."],
  ],
  pos: [
    ["weighingTare", "Weighing tare", "The till takes the container's weight off goods sold by weight."],
    ["giftReceipts", "Gift receipts", "Print a receipt without prices for a gift."],
    ["warrantyCards", "Warranty cards", "Print a warranty card with a sale of a product that carries a warranty."],
    ["crossSell", "Cross-sell suggestions", "The till suggests products that go with what is in the cart."],
    ["serviceJobs", "Repair jobs", "Take items in for repair on a job card: quote, parts, labour and hand over."],
    ["installments", "Installments", "Sell on installments: applications, contracts with a payment schedule, collections and reminders."],
    ["priceFloor", "Price floor", "A sale below a product's lowest price needs a manager's PIN."],
    ["priceLists", "Price lists", "Special prices by customer, group, branch or quantity, with dates."],
    ["b2bPortal", "B2B portal", "Company customers sign in to order, approve orders and see their statement."],
    ["memberships", "Memberships and packages", "Sell memberships and prepaid packages, and take their uses at the till."],
    ["tradeTypes", "Customer trade types", "Price customers by trade type: retail, wholesale, contractor."],
    ["creditHold", "Credit hold", "Hold credit sales for a customer whose oldest due is overdue."],
    ["creditNotes", "Credit and debit notes", "Issue credit and debit notes against invoices."],
  ],
} as const;

export function SharedFeaturesCard(props: {
  section: keyof typeof SWITCHES;
  values: Readonly<Record<string, unknown>>;
  updateField: (path: string, value: unknown) => void;
  /** Posmic D-843: the business type (a hotel sees only the inventory switches its stores need, in its words). */
  industry?: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { section, values, updateField, industry } = props;
  // Posmic D-843: a type's card leaves out the inventory switches it has no use for, unless one is on (so it can be turned off),
  // and names some in its words (lib/settings/inventory-switches-by-type.ts). The POS card is every type's, but a food-service
  // shop's leaves out another trade's switches while they are off (lib/settings/food-service-settings.ts).
  const rows = SWITCHES[section].flatMap(([key, title, description]) => {
    // 2026-12-10: the installments switch is an electronics shop's (the retired installments type has it by its type), unless on.
    if (section === "pos" && key === "installments" && industry !== "electronics" && values[key] !== true) return [];
    if (section === "pos" && posSwitchHiddenForType(industry, key, values[key] === true)) return [];
    if (section !== "inventory") return [{ key, title: tSafe(`businessType.switches.${key}`, title), description: tSafe(`businessType.switches.${key}Desc`, description) }];
    const switchKey = key as InventorySwitchKey;
    if (!inventorySwitchShown(industry, switchKey, values[key] === true)) return [];
    const text = inventorySwitchText(industry, switchKey, { titleKey: `businessType.switches.${key}`, title, descriptionKey: `businessType.switches.${key}Desc`, description });
    return [{ key, title: tSafe(text.titleKey, text.title), description: tSafe(text.descriptionKey, text.description) }];
  });
  return (
    <Card data-testid={`shared-features-${section}`}>
      <CardHeader>
        <CardTitle>{tSafe("businessType.switches.title", "Features")}</CardTitle>
        <CardDescription>
          {tSafe("businessType.switches.description", "Extra features any shop may turn on. Each is off until you turn it on.")}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <SettingList>
          {rows.map(({ key, title, description }) => (
            <SettingSwitchItem
              key={key}
              title={title}
              description={description}
              checked={values[key] === true}
              onCheckedChange={(on) => updateField(`${section}.${key}`, on)}
            />
          ))}
        </SettingList>
      </CardContent>
    </Card>
  );
}
