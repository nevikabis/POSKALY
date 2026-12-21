"use client";

import { SettingSwitchItem } from "@/components/settings/fields/setting-row";

/**
 * BT Wave 1 Lane S (D-778): Settings → Inventory's two shared switches gym, laundry and hotel start with on (00-shared's tags and
 * maintenance rows). Drawn by the Inventory tab (one element there); each saves with the section as the tab's other switches do.
 */
export function TagsMaintenanceSwitches({
  inventory,
  updateField,
  tSafe,
}: {
  inventory: { tags?: boolean; assetMaintenance?: boolean };
  updateField: (path: string, value: unknown) => void;
  tSafe: (key: string, fallback: string) => string;
}) {
  const rows = [
    { key: "tags", title: "Tags", description: "Give member cards, garments, room keys and other things a code of their own (Inventory → Tags): issue, reissue, mark lost, print barcode or QR labels, and scan one to find what it belongs to." },
    { key: "assetMaintenance", title: "Asset maintenance", description: "Look after your equipment (Inventory → Maintenance): tickets with the technician and cost, service every so many days, and downtime that blocks a linked room or resource from being booked." },
  ] as const;
  return (
    <>
      {rows.map((row) => (
        <SettingSwitchItem
          key={row.key}
          title={tSafe(`inventory.settings.${row.key}`, row.title)}
          description={tSafe(`inventory.settings.${row.key}Desc`, row.description)}
          checked={inventory[row.key] === true}
          onCheckedChange={(on) => updateField(`inventory.${row.key}`, on)}
        />
      ))}
    </>
  );
}
