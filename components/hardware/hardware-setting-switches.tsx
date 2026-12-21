"use client";

import { SettingSwitchItem } from "@/components/settings/fields/setting-row";

/**
 * BT Lane H Hardware (D-776): Settings → Inventory's four shared switches hardware starts with on (00-shared's charges,
 * project, vehicle and max rows). Drawn by the Inventory tab (one element there); each saves with the section as the
 * tab's other switches do.
 */
export function HardwareSettingSwitches({
  inventory,
  updateField,
  tSafe,
}: {
  inventory: { invoiceCharges?: boolean; customerProjects?: boolean; deliveryVehicles?: boolean; maxStock?: boolean };
  updateField: (path: string, value: unknown) => void;
  tSafe: (key: string, fallback: string) => string;
}) {
  const rows = [
    { key: "invoiceCharges", title: "Invoice charges", description: "Add transport, loading, cutting and other charges as typed lines at the till, and plan them on quotations and sales orders; read them by code in Sales → Charges." },
    { key: "customerProjects", title: "Customer projects", description: "Keep a customer's job together (Sales → Projects): its quotations, orders, deliveries, invoices, payments and costs, with what is owed and the profit." },
    { key: "deliveryVehicles", title: "Delivery vehicles", description: "Register your trucks and vans (Sales → Vehicles) and give each delivery its vehicle and driver." },
    { key: "maxStock", title: "Maximum stock", description: "Set the most of an item a branch should hold (on the product page); a receipt or transfer above it raises an alert in Inventory → Overstock." },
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
