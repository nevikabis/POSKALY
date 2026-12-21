/** BT L Laundry (D-780): the laundry page's tabs (`/laundry/<section>`), readable by the server route and the page. BT L2 (D-783): + machines, deliveries, reports. */
export const LAUNDRY_SECTIONS = ["garments", "queues", "batches", "machines", "deliveries", "packages", "complaints", "reports", "settings"] as const;
export type LaundrySection = (typeof LAUNDRY_SECTIONS)[number];

/** The menu entry each page is (`nav.<key>`, lib/navigation/nav.ts): the page's title says the menu's words. */
export const LAUNDRY_NAV_KEYS: Readonly<Record<LaundrySection, string>> = {
  garments: "laundryGarments",
  queues: "laundryQueues",
  batches: "laundryBatches",
  machines: "laundryMachines",
  deliveries: "laundryDeliveries",
  packages: "laundryPackages",
  complaints: "laundryComplaints",
  reports: "laundryReports",
  settings: "laundrySettings",
};

/** The departments a route passes through, in the order the queue page shows their tabs. */
export const LAUNDRY_DEPARTMENTS = ["sorting", "spotting", "wash", "dry_clean", "dry", "iron", "press", "fold", "repair", "qc", "packing"] as const;
export type LaundryDepartment = (typeof LAUNDRY_DEPARTMENTS)[number];

export const LAUNDRY_BATCH_DEPARTMENTS = ["wash", "dry_clean", "dry"] as const;

export const LAUNDRY_MARK_KINDS = ["stain", "damage", "tear", "missing_button", "missing_zip", "colour_bleed", "shrink_risk", "other"] as const;
export const LAUNDRY_STAIN_TYPES = ["oil", "ink", "wine", "blood", "food", "rust", "sweat", "paint", "makeup", "mud", "unknown"] as const;

/** BT L2 (D-783): what a machine of the register does, and why a pickup or drop-off failed. */
export const LAUNDRY_MACHINE_TYPES = ["wash", "dry", "dry_clean", "press", "iron"] as const;
export const LAUNDRY_FAIL_REASONS = ["not_home", "wrong_address", "refused", "unreachable", "not_ready", "weather", "other"] as const;

/** The machine types a batch of a department runs in (core's machine-rules.ts says the same). */
export function machineTypesFor(department: string): string[] {
  if (department === "wash") return ["wash"];
  if (department === "dry_clean") return ["dry_clean"];
  return ["dry"];
}

/** A pin's place on a photo from a click: percent of the image, two places, inside 0–100. */
export function pinAt(clickX: number, clickY: number, box: { left: number; top: number; width: number; height: number }): { x: number; y: number } {
  const clamp = (value: number) => Math.min(100, Math.max(0, Math.round(value * 100) / 100));
  if (!(box.width > 0) || !(box.height > 0)) return { x: 0, y: 0 };
  return { x: clamp(((clickX - box.left) / box.width) * 100), y: clamp(((clickY - box.top) / box.height) * 100) };
}
