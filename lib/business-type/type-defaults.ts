import { settingsDefaults } from "@/lib/settings/settings-schema";
import { ensureSettingsRow, readStoredSettings, updateSettings } from "@/lib/settings/settings-store";
import type { Executor, Tx } from "@/lib/pg/transaction";
import type { Industry } from "./catalogue";

/**
 * BT F1 (D-751): a shared feature's first-time default by business type (docs/business-types/00-shared-foundations.md,
 * its "চাওয়া default ON" column). A shared feature any type may use is switched by the owner in Settings; a type that
 * wants it on from the start names it in `Industry.typeDefaults`, and the switch is set on:
 *
 *   at provisioning        in the new shop's one settings save, under the sign-up form's (../provisioning/provision.ts);
 *   on an admin type change in the business's scope with the change's other rows (../admin/shop-industry.ts), the
 *                          preview saying beforehand what it will do.
 *
 * Always within the plan: a switch bounded by a plan feature (`planFeature`) is written only while the shop's plan,
 * its exception and its type leave that feature on (../plans/effective.ts `featureEnabledFor`). Never over the
 * shop's own choice: a settings row stores every default when it is made, so a value cannot say who chose it; a
 * setting is the shop's own once its Settings section was saved (every save of a section from Settings counts it in
 * `sectionRevisions`, and the form sends the whole section) or its value is not the platform's default. The owner
 * switches it as before afterwards; nothing here runs again on its own.
 *
 * A type's plain starting settings (a fashion shop's low-stock alert at 3) stay in its preset's `settings`, written
 * for a new shop only.
 */

/** A shared feature the owner switches with one setting. */
export interface SharedFeatureSwitch {
  /** The shared feature's anchor in 00-shared-foundations.md (`weights`, `emi`, `serial`, …). */
  key: string;
  /** English, for the console's preview and the shop's Activity log. */
  label: string;
  /** The settings path that holds the owner's switch (as `updateSettings` takes it). */
  setting: string;
  /** The value that switches it on (with `adds`: the entry the list gains). */
  on: boolean | number | string;
  /**
   * BT T1 Electronics (D-769): the setting is a list and the feature is on while it holds `on` (Settings → Payments'
   * ways to pay: `tenders.enabled` with `trade_in`); switching it on adds the entry and keeps the rest.
   */
  adds?: true;
  /** The plan feature (../plans/feature-catalogue.ts) whose absence leaves the default unwritten; null: every plan. */
  planFeature: string | null;
}

// BT port: "tradein" (the trade_in tender) and "jobs" (repair job cards) came with wave 4.
// Plans do not exist in Posify: every planFeature is null.
export const SHARED_FEATURE_SWITCHES: readonly SharedFeatureSwitch[] = Object.freeze([
  // BT port wave 4 (posmic BT T1 Electronics, D-769): the trade-in way to pay (Settings → Payments); both electronics types
  // start with it on.
  { key: "tradein", label: "Trade-ins", setting: "tenders.enabled", on: "trade_in", adds: true, planFeature: null },
  // BT P2 (D-768): Settings → POS "Weighing tare"; a grocery's was the preset's setting, folded in here.
  { key: "weights", label: "Weighing tare", setting: "pos.weighingTare", on: true, planFeature: null },
  // BT T1 (D-752): Settings → Gift cards and Settings → Loyalty, off for a new shop; a salon starts with both on.
  { key: "gift_cards", label: "Gift cards", setting: "giftCards.featureEnabled", on: true, planFeature: null },
  { key: "loyalty", label: "Loyalty points", setting: "loyalty.enabled", on: true, planFeature: null },
  // BT T2 Clinic (D-755): Appointments → Staff and skills' doctor profiles, off for a new shop; a clinic starts with them on.
  // Unbounded: it only shows a screen of Appointments, which its own plan feature gates.
  { key: "doctor_profiles", label: "Doctor profiles", setting: "appointments.doctorProfiles", on: true, planFeature: null },
  // BT T3 Fashion (D-767): Settings → Inventory "Collections" and "RFID", Settings → POS "Gift receipts", off for a new
  // shop; a fashion shop starts with all three on (00-shared's collection, gift and rfid rows).
  { key: "collection", label: "Seasons and collections", setting: "inventory.collections", on: true, planFeature: null },
  { key: "gift", label: "Gift receipts", setting: "pos.giftReceipts", on: true, planFeature: null },
  { key: "rfid", label: "RFID tags", setting: "inventory.rfid", on: true, planFeature: null },
  // BT T1 Electronics (D-769): Settings → Inventory "Serial numbers", Settings → POS "Warranty cards" and the trade-in way to
  // pay (Settings → Payments), off for a new shop; both electronics types start with all three on (00-shared's serial,
  // warranty and tradein rows). Repair (`services.jobs`) is on by every plan's default already; installments (`emi`) are a
  // plan feature whose default is on for Electronics with installments alone (../plans/feature-catalogue.ts `typeDefaultOn`).
  { key: "serial", label: "Serial numbers", setting: "inventory.serialNumbers", on: true, planFeature: null },
  { key: "warranty", label: "Warranty cards", setting: "pos.warrantyCards", on: true, planFeature: null },
  // BT T2 Electronics (D-770): Settings → Inventory "Models" and "Specifications", off for a new shop; both electronics types
  // start with them on (00-shared's model and spec rows).
  { key: "model", label: "Models", setting: "inventory.deviceModels", on: true, planFeature: null },
  { key: "spec", label: "Specifications", setting: "inventory.specifications", on: true, planFeature: null },
  // BT T3 Electronics (D-771): the till's cross-sell suggestions, a shared switch both electronics types start with on
  // (00-shared's cross row).
  { key: "crosssell", label: "Cross-sell suggestions", setting: "pos.crossSell", on: true, planFeature: null },
  // BT port wave 4: repair job cards (posmic `services.jobs`, on by every plan there): a shared switch here, Settings → POS
  // "Repair jobs", off for a new shop; both electronics types start with it on.
  { key: "jobs", label: "Repair jobs", setting: "pos.serviceJobs", on: true, planFeature: null },
  // 2026-12-10: installment selling, Settings → POS "Installments", off for a new shop; the owner of an electronics shop turns it
  // on. The retired Electronics with installments type keeps it by its type features (index.ts `hasFeature`).
  { key: "installments", label: "Installments", setting: "pos.installments", on: true, planFeature: null },
  // BT A shared (D-774): Settings → POS "Price floor" and "Customer trade type", off for a new shop; the specification
  // (`spec`, above) on for hardware and auto parts too, the price floor for hardware and auto parts, trade types for
  // wholesale, hardware and auto parts (00-shared's spec and prices rows, F3).
  { key: "prices", label: "Price floor", setting: "pos.priceFloor", on: true, planFeature: null },
  { key: "tradetype", label: "Customer trade types", setting: "pos.tradeTypes", on: true, planFeature: null },
  // BT Lane H Hardware (D-776): Settings → Inventory "Invoice charges", "Customer projects", "Delivery vehicles" and "Maximum
  // stock", off for a new shop; hardware starts with all four on, and with Weighing tare (00-shared's charges, project,
  // vehicle, max and weights rows).
  { key: "charges", label: "Invoice charges", setting: "inventory.invoiceCharges", on: true, planFeature: null },
  { key: "project", label: "Customer projects", setting: "inventory.customerProjects", on: true, planFeature: null },
  { key: "vehicle", label: "Delivery vehicles", setting: "inventory.deliveryVehicles", on: true, planFeature: null },
  { key: "max", label: "Maximum stock", setting: "inventory.maxStock", on: true, planFeature: null },
  // BT port wave 2: posmic's plan features `sales.price_lists` and `sales.orders` are shared switches here (Posify has no
  // plans): Settings → POS "Price lists" and Settings → Inventory "Sales orders", off for a new shop; hardware and auto
  // parts start with both on (lib/port-shims/features.ts maps the posmic keys).
  { key: "pricelists", label: "Price lists", setting: "pos.priceLists", on: true, planFeature: null },
  { key: "orders", label: "Sales orders", setting: "inventory.salesOrders", on: true, planFeature: null },
  // BT port wave 3: posmic's plan features `digital.goods` and `crm.b2b_portal` are shared switches here: Settings → Inventory
  // "Digital goods" and Settings → POS "B2B portal", off for a new shop; digital goods starts with "Digital goods" on.
  { key: "digital", label: "Digital goods", setting: "inventory.digitalGoods", on: true, planFeature: null },
  { key: "b2b", label: "B2B portal", setting: "pos.b2bPortal", on: true, planFeature: null },
  // BT port wave 6: posmic's plan feature `sales.memberships` (memberships and packages) is Settings → POS "Memberships and
  // packages", off for a new shop; gym and salon start with it on.
  { key: "memberships", label: "Memberships and packages", setting: "pos.memberships", on: true, planFeature: null },
  // BT W1 Wholesale (D-763): Settings → Inventory "Customer minimum order", off for a new shop; wholesale starts with it on
  // (00-shared's moq row; the preset names it, lane W2).
  { key: "moq", label: "Customer minimum order", setting: "inventory.customerMoq", on: true, planFeature: null },

  // BT W2 Wholesale (D-764): Settings → POS "Credit hold" (oldest due past N days, a credit blacklist) and "Credit and debit
  // notes", off for a new shop; wholesale starts with both on (04-wholesale.md's defaults row).
  { key: "credit", label: "Credit hold", setting: "pos.creditHold", on: true, planFeature: null },
  { key: "notes", label: "Credit and debit notes", setting: "pos.creditNotes", on: true, planFeature: null },

  // BT W3 Wholesale (D-765): Settings → Inventory "Purchase requisitions", off for a new shop; wholesale starts with it on
  // (00-shared's requisition row; lane W2 names it in presets/wholesale.ts).
  { key: "requisition", label: "Purchase requisitions", setting: "inventory.requisitions", on: true, planFeature: null },
  { key: "onaccount", label: "On account", setting: "tenders.enabled", on: "credit", adds: true, planFeature: null },
  // Clinic port D (posmic CLN-D, D-944): bKash and Nagad join Cash and Card for a clinic (never over the shop's own saved Payments
  // list). A shop outside Bangladesh is not offered them anyway: lib/payments/shop-tenders.ts keeps a wallet to its currency (BDT).
  { key: "bkash", label: "bKash", setting: "tenders.enabled", on: "bkash", adds: true, planFeature: null },
  { key: "nagad", label: "Nagad", setting: "tenders.enabled", on: "nagad", adds: true, planFeature: null },
  { key: "promotions", label: "Promotions", setting: "marketing.promotionsEnabled", on: true, planFeature: null },
  // Gym & Club fixes (A2): store credit as a way to pay (Settings → Payments), off for a new shop; a gym starts with it on, since a
  // plan change gives the unused days back as store credit and the till must be able to spend it.
  { key: "storecredit", label: "Store credit", setting: "tenders.enabled", on: "store_credit", adds: true, planFeature: null },

  // BT Wave 1 Lane S (D-778): Settings → Inventory "Tags" and "Asset maintenance", off for a new shop; gym, laundry and hotel start
  // with both on (00-shared's tags and maintenance rows). Bounded by their plan features (`tags.codes`, `assets.maintenance`).
  { key: "tags", label: "Tags", setting: "inventory.tags", on: true, planFeature: null },
  { key: "maintenance", label: "Asset maintenance", setting: "inventory.assetMaintenance", on: true, planFeature: null },
]);

const BY_KEY: ReadonlyMap<string, SharedFeatureSwitch> = new Map(SHARED_FEATURE_SWITCHES.map((entry) => [entry.key, entry]));

export function sharedFeatureSwitch(key: string): SharedFeatureSwitch | undefined {
  return BY_KEY.get(key);
}

/**
 * What became of one default:
 *   `switch_on`    written (the preview: would be written);
 *   `on_already`   the switch is on;
 *   `kept`         the shop's own choice stands (its section was saved, or its value is not the platform's default);
 *   `not_in_plan`  the plan, its exception or the type leaves the bounding feature off.
 */
export type TypeDefaultOutcome = "switch_on" | "on_already" | "kept" | "not_in_plan";

export interface TypeDefaultResult {
  key: string;
  label: string;
  setting: string;
  outcome: TypeDefaultOutcome;
}

export interface TypeDefaults {
  /** The settings to write, in one save (empty: nothing to write). */
  settings: Record<string, unknown>;
  results: TypeDefaultResult[];
  /**
   * BT T1 Electronics (D-769): the list entries written (`adds` switches), so a caller that lays other settings over
   * `settings` (provisioning's country preset may name the ways to pay) adds them again to the list it ends with.
   */
  adds: Array<{ setting: string; value: string | number | boolean }>;
}

/** `list` with `value` once (a list that is not one: `fallback`'s). */
export function listWith(list: unknown, value: unknown, fallback: unknown): unknown[] {
  const base = Array.isArray(list) ? list : Array.isArray(fallback) ? fallback : [];
  return base.includes(value) ? [...base] : [...base, value];
}

/** `settings` with every list entry of `adds` in its list (provisioning, after the country's settings). */
export function withListAdds(settings: Record<string, unknown>, adds: TypeDefaults["adds"], defaults: Readonly<Record<string, unknown>> = settingsDefaults()): Record<string, unknown> {
  if (adds.length === 0) return settings;
  const out = { ...settings };
  for (const add of adds) out[add.setting] = listWith(out[add.setting], add.value, valueAt(defaults, add.setting));
  return out;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);

function valueAt(target: unknown, path: string): unknown {
  let node = target;
  for (const key of path.split(".")) {
    if (!isRecord(node)) return undefined;
    node = node[key];
  }
  return node;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * The rule, pure: the type's defaults for a shop. `stored` is the shop's settings as read (every default filled in,
 * with `sectionRevisions`); null for a shop being made, which has no choice of its own yet. `featureOn` answers for
 * a plan feature as the gate would after the change. `switches` is the list of switches (a test names its own).
 */
export function typeDefaultsFor(
  industry: Pick<Industry, "typeDefaults"> | null | undefined,
  facts: {
    featureOn: (feature: string) => boolean;
    stored: Readonly<Record<string, unknown>> | null;
    defaults?: Readonly<Record<string, unknown>>;
    switches?: readonly SharedFeatureSwitch[];
  },
): TypeDefaults {
  const keys = industry?.typeDefaults ?? [];
  if (keys.length === 0) return { settings: {}, results: [], adds: [] };
  const defaults = facts.defaults ?? settingsDefaults();
  const switches = facts.switches ? new Map(facts.switches.map((entry) => [entry.key, entry])) : BY_KEY;
  const saved = isRecord(facts.stored?.sectionRevisions) ? (facts.stored.sectionRevisions as Record<string, unknown>) : {};
  const settings: Record<string, unknown> = {};
  const results: TypeDefaultResult[] = [];
  const adds: TypeDefaults["adds"] = [];
  for (const key of keys) {
    const entry = switches.get(key);
    if (!entry) continue;
    const result = (outcome: TypeDefaultOutcome) => results.push({ key: entry.key, label: entry.label, setting: entry.setting, outcome });
    if (entry.planFeature !== null && !facts.featureOn(entry.planFeature)) {
      result("not_in_plan");
      continue;
    }
    if (facts.stored) {
      const current = valueAt(facts.stored, entry.setting);
      if (entry.adds ? Array.isArray(current) && current.includes(entry.on) : same(current, entry.on)) {
        result("on_already");
        continue;
      }
      const section = entry.setting.split(".")[0]!;
      if (Number(saved[section] ?? 0) > 0 || !same(current, valueAt(defaults, entry.setting))) {
        result("kept");
        continue;
      }
    }
    if (entry.adds) {
      // Two switches of one list (none yet) would each start from the stored list: the later one adds to the earlier's.
      settings[entry.setting] = listWith(settings[entry.setting] ?? valueAt(facts.stored, entry.setting), entry.on, valueAt(defaults, entry.setting));
      adds.push({ setting: entry.setting, value: entry.on });
    } else settings[entry.setting] = entry.on;
    result("switch_on");
  }
  return { settings, results, adds };
}

/** Bangladesh's wallets: a type's default only for a shop that sells in taka. */
const BDT_WALLET_DEFAULTS: ReadonlySet<string> = new Set(["bkash", "nagad"]);

/**
 * Gym & Club fixes (A2): the type with only the defaults that fit the shop: bKash and Nagad are left out for a shop whose currency
 * is not the taka (unknown currency: kept, lib/payments/shop-tenders.ts still offers a wallet only in its currency).
 */
export function typeDefaultKeysFor<T extends Pick<Industry, "typeDefaults">>(industry: T, currency: string | null | undefined): T {
  if (!currency || currency.toUpperCase() === "BDT" || !(industry.typeDefaults ?? []).some((key) => BDT_WALLET_DEFAULTS.has(key))) return industry;
  return { ...industry, typeDefaults: (industry.typeDefaults ?? []).filter((key) => !BDT_WALLET_DEFAULTS.has(key)) };
}

/** The shop's settings as stored (null: no row yet), read in the business's scope on `executor`. */
export async function storedSettingsOf(executor: Executor): Promise<Record<string, unknown> | null> {
  return (await readStoredSettings(executor)) as unknown as Record<string, unknown> | null;
}

/** The type's defaults written into the business in scope, in the caller's transaction (the tills are told by the save). */
export async function applyTypeDefaults(industry: Pick<Industry, "typeDefaults">, featureOn: (feature: string) => boolean, tx: Tx): Promise<TypeDefaults> {
  if ((industry.typeDefaults ?? []).length === 0) return { settings: {}, results: [], adds: [] };
  const outcome = typeDefaultsFor(industry, { featureOn, stored: await storedSettingsOf(tx) });
  if (Object.keys(outcome.settings).length > 0) {
    await ensureSettingsRow(tx);
    await updateSettings(outcome.settings, { validate: false, tx });
  }
  return outcome;
}

/** What is wrong with the switches and the types' defaults, for the catalogue's test. */
export function typeDefaultProblems(industries: ReadonlyArray<Pick<Industry, "key" | "typeDefaults">>, defaults: Readonly<Record<string, unknown>> = settingsDefaults()): string[] {
  const problems: string[] = [];
  const keys = new Set<string>();
  for (const entry of SHARED_FEATURE_SWITCHES) {
    if (keys.has(entry.key)) problems.push(`shared feature "${entry.key}" is defined twice`);
    keys.add(entry.key);
    const current = valueAt(defaults, entry.setting);
    if (current === undefined) problems.push(`shared feature "${entry.key}" names the unknown setting "${entry.setting}"`);
    else if (entry.adds) {
      if (!Array.isArray(current)) problems.push(`shared feature "${entry.key}" adds to "${entry.setting}", which is not a list`);
      else if (current.includes(entry.on)) problems.push(`shared feature "${entry.key}" is on by the platform's default already`);
    } else if (typeof current !== typeof entry.on) problems.push(`shared feature "${entry.key}" switches "${entry.setting}" with a ${typeof entry.on}`);
    else if (same(current, entry.on)) problems.push(`shared feature "${entry.key}" is on by the platform's default already`);
  }
  for (const industry of industries) {
    const named = new Set<string>();
    for (const key of industry.typeDefaults ?? []) {
      if (!BY_KEY.has(key)) problems.push(`"${industry.key}" defaults on the unknown shared feature "${key}"`);
      if (named.has(key)) problems.push(`"${industry.key}" names the default "${key}" twice`);
      named.add(key);
    }
  }
  return problems;
}
