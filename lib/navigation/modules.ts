import { isFullscreenPath } from "@/lib/navigation/fullscreen-paths";
import { manageLeadPages, manageOpenSections, managePulls, manageSectionOrder, manageTitleKey, manageTypeOf, MANAGE_LIFTS, NEUTRAL_MANAGE_TYPE } from "@/lib/navigation/manage-types";
import { navLabelKey, NAV_GROUPS, SETTINGS_NAV, SETTINGS_PATH, type NavEntry, type NavGroup, type NavIcon } from "@/lib/navigation/nav";

/**
 * The web glow-up's navigation (D-502, docs/web-glow-up/DESIGN.md §5.2): a labelled rail of modules, each
 * opening a sidebar of its own pages. Derived from the menu the person is already offered
 * (`visibleNavGroups`: permissions and the business's switches), so it shows
 * exactly what the old tree showed (K1), only arranged by module. Nothing here decides access.
 *
 * PSY-007 (card N): Posify's own menu feeds it. The keys below are Posify's (`btLaundry`, `btJobs`, `btSalesOrders`...), the rail's
 * Help module and the pages Posify has no menu entry for (My work, notifications, Getting started) are left out, and a business
 * type's own words and order inside Products, Inventory and Money stay where lib/navigation/nav.ts already puts them
 * (`hotelLabel`, `hotelOrder`), so inventory-types, products-types and money-types are not ported. A frame whose children are
 * themselves groups (the hotel's) shows each group as a section of its own.
 *
 * A module lists the menu's top-level entries it holds, by key. A top-level entry with children becomes a
 * labelled section of the module's sidebar; a top-level entry without children joins the unlabelled
 * section around it. An entry the table does not name falls back to its menu group's module, so a later
 * menu entry still shows somewhere (a test holds every entry of today's menu named here).
 *
 * POS-095 (D-818): the rail starts with POS (the till, alone), Overview (the dashboard and its pages) and Manage: the
 * sales pages, the pages of each business type and the modules sold on their own, in sections ordered by the business's
 * type (./manage-types.ts). Manage lifts the pages that only one type has out of the frame that holds them
 * (`MANAGE_LIFTS`) and splits the restaurant's, the appointments' and the sales frames into sections here
 * (`SECTION_SPLITS`); the menu's own tree (./nav.ts) is not changed: the role preview, the search and the back trail read it.
 */

export type RailModuleKey =
  | "sell"
  | "home"
  | "manage"
  | "products"
  | "stock"
  | "buy"
  | "customers"
  | "money"
  | "team"
  | "hr"
  | "reports"
  | "settings";

interface RailModuleDefinition {
  key: RailModuleKey;
  /** A lucide icon name (the sidebar's icon map holds it). */
  icon: NavIcon;
  /** The menu's top-level entry keys, in the order the module's sidebar shows them. */
  entries: readonly string[];
  /** Drawn at the rail's foot (Settings). */
  foot?: boolean;
  /** POS-095: the rail item opens its page even where a click would open a flyout (POS opens the till, which has no menu). */
  direct?: boolean;
  /**
   * POS-095: the business type's say over the module: its icon, the panel's title and the order and openness of its sections
   * (Manage). Called with the shell's `industry`, undefined when the shell names none.
   */
  forIndustry?: (industry: string | undefined, sections: ModuleSection[], pulled: ReadonlyMap<string, NavEntry>) => { icon: NavIcon; titleKey?: string; opensOn?: string; sections: ModuleSection[] };
}

export const RAIL_MODULES: readonly RailModuleDefinition[] = [
  // PSY-011 (owner, 10 Dec): Overview first, then POS. POS stays alone: its item opens the till, a full-screen page, so nothing
  // else may be filed under it.
  { key: "home", icon: "House", entries: ["dashboard"] },
  { key: "sell", icon: "ShoppingBag", entries: ["pos"], direct: true },
  // POS-095 (D-818): every page that is not the till, the day's work of the business: the sales pages, the modules sold on
  // their own and the pages of the business's type (HC lane A, D-810: the hotel's and the restaurant's, once modules of their own).
  // The sections and their order come from the type (manage-types.ts); the entries below only say which top-level entries it holds.
  {
    key: "manage",
    icon: NEUTRAL_MANAGE_TYPE.icon,
    entries: ["sales", "btInstallments", "appointments", "clinic", "btJobs", "btLaundry", "catering", "autoPartsShop", "restaurant", "hotel", "giftCards"],
    forIndustry: arrangeManage,
  },
  // D-843: a hotel's tab is "Items & extras": the frame's own `labelKey` names the module (`nameKey`).
  { key: "products", icon: "Package", entries: ["products"] },
  { key: "stock", icon: "Warehouse", entries: ["inventory"] },
  { key: "buy", icon: "ShoppingCart", entries: ["purchases", "suppliers"] },
  { key: "customers", icon: "Contact", entries: ["customers", "marketing"] },
  // B8: the daily pages first (money in and out), then the statements, then the books; the accountant's setup folds.
  // D-847: a hotel's money (`hotelMoney`, a hotel's alone) after money in and out; its pages' words are the entries' own `hotelLabel`s.
  { key: "money", icon: "Landmark", entries: ["moneyInOut", "hotelMoney", "statements", "accounting"] },
  { key: "team", icon: "Users", entries: ["team", "roles", "activityLog"] },
  // HR is a module of its own on the rail, directly below Team: the frame and its pages, gated as before (permission, Settings → HR, the plan's hrm module).
  { key: "hr", icon: "Briefcase", entries: ["hr"] },
  { key: "reports", icon: "BarChart3", entries: ["reports"] },
];

/**
 * B8: a top-level entry whose pages are two kinds of work becomes two sections of its module's sidebar, each named by a
 * key of its own (`nav.<key>`). A page the split does not name stays with the last section, so a later entry still shows.
 * POS-095: a part may say it takes those pages instead (`rest`), and a split may say each part lists its pages in the order
 * its list gives (`ordered`), not the frame's.
 */
interface SectionPart {
  key: string;
  entries: readonly string[];
  /** The pages the split does not name join this part (the last when no part says so). */
  rest?: boolean;
}
interface SectionSplit {
  parts: readonly SectionPart[];
  /** Each part's pages follow its list's order, not the menu frame's. */
  ordered?: boolean;
}

export const SECTION_SPLITS: Readonly<Record<string, SectionSplit>> = {
  accounting: {
    parts: [
      { key: "accountingBooks", entries: ["journals", "chartOfAccounts", "generalLedger", "trialBalance"] },
      { key: "accountingSetup", entries: ["fixedAssets", "fiscalPeriods", "booksCheck"] },
    ],
  },
  // The laundry's day (garments to complaints) apart from its set-up; the order is the lists'.
  btLaundry: {
    ordered: true,
    parts: [
      { key: "laundry", rest: true, entries: ["laundryGarments", "laundryQueues", "laundryBatches", "laundryDeliveries", "laundryComplaints"] },
      { key: "laundrySetup", entries: ["laundryMachines", "laundryPackages", "laundryReports", "laundrySettings"] },
    ],
  },
  // Posmic POS-107 (0C): an auto parts shop's day (finding a part, vehicles, fleets, cores) apart from its set-up.
  autoPartsShop: {
    ordered: true,
    parts: [
      { key: "autoPartsWork", rest: true, entries: ["autoParts", "autoPartsVehicles", "autoPartsCustomers", "autoPartsFleets", "autoPartsCores"] },
      { key: "autoPartsSetup", entries: ["autoPartsWrongFit", "autoPartsDiagrams", "autoPartsLabels", "autoPartsSettings"] },
    ],
  },
  // The catering's events and kitchen apart from its set-up.
  catering: {
    ordered: true,
    parts: [
      { key: "catering", rest: true, entries: ["cateringCalendar", "cateringEvents", "cateringProduction", "cateringEquipment"] },
      { key: "cateringSetup", entries: ["cateringPackages", "cateringReports", "cateringSettings"] },
    ],
  },
  // The restaurant's day (tables, the kitchen, the menu) apart from its set-up.
  restaurant: {
    ordered: true,
    parts: [
      { key: "restaurantService", rest: true, entries: ["restaurantTables", "kitchenDisplay", "menuAvailability"] },
      { key: "restaurantSetup", entries: ["floorPlan", "modifierGroups", "kitchenStations"] },
    ],
  },
  // The bookings apart from their set-up (the clinic's records are a frame of their own in Posify's menu).
  appointments: {
    ordered: true,
    parts: [
      { key: "appointments", rest: true, entries: ["appointmentCalendar", "appointmentList", "appointmentReports"] },
      { key: "appointmentsSetup", entries: ["appointmentResources", "appointmentStaff", "appointmentPolicies", "queueSettings"] },
    ],
  },
  // The sales pages, and the trade and delivery pages the types that deal in bulk add to them.
  sales: {
    ordered: true,
    parts: [
      { key: "sales", rest: true, entries: ["allSales", "returns", "quotations", "btSalesOrders", "registerSessions", "tillReports"] },
      { key: "salesTrade", entries: ["btProjects", "btVehicles", "btCharges", "btWeighSlips", "btTradeTypes", "btCustomerMoq", "btCreditHold", "btCreditNotes"] },
    ],
  },
};

/**
 * POS-095: the sections that open before anyone has chosen, though none of their pages is current: a module's daily pages.
 * (Manage's come from the business type, ./manage-types.ts.)
 */
const DEFAULT_OPEN_SECTIONS: ReadonlySet<string> = new Set(["moneyInOut", "statements", "accountingBooks"]);

/** Where a top-level entry no module names goes: its menu group's module. */
const GROUP_FALLBACK: Readonly<Record<string, RailModuleKey>> = {
  main: "home",
  operations: "manage",
  finance: "money",
  people: "customers",
  team: "team",
};

const MODULE_OF_ENTRY: ReadonlyMap<string, RailModuleKey> = new Map(
  RAIL_MODULES.flatMap((module) => module.entries.map((entry) => [entry, module.key] as const)),
);

/** The module a top-level menu entry belongs to by name; undefined when no module names it. */
export function moduleKeyOf(entryKey: string): RailModuleKey | undefined {
  return MODULE_OF_ENTRY.get(entryKey);
}

/** One part of a module's sidebar: the entries of a top-level parent (labelled by its key) or loose leaves. */
export interface ModuleSection {
  /** The parent entry's key (its `nav.<key>` label), or a split's own key; null for top-level entries without children. */
  label: string | null;
  /** The top-level entry the section's pages are the children of: its own address is the section's hub page. */
  parent?: NavEntry;
  /** Open before anyone has chosen (B8). */
  defaultOpen?: boolean;
  /**
   * POS-095: where the section's crumb goes, when that is not its frame's own address: the section's first page. A section
   * that is a part of a frame (the restaurant's set-up, the hotel's rooms) must not link to an unrelated page of the frame.
   */
  crumbHref?: string;
  entries: NavEntry[];
}

export interface VisibleModule {
  key: RailModuleKey;
  icon: NavIcon;
  foot: boolean;
  /** Where the rail item goes: the module's first page, never a full-screen one while it has another (POS-095). */
  href: string;
  /** POS-095: the rail item opens `href` in every state of the sidebar, never a flyout (POS). */
  direct: boolean;
  /** POS-095: the i18n key of the panel's title when it is not the module's own name (Manage: the business type's full name). */
  titleKey?: string;
  /** D-843: the i18n key of the module's name when the business's type names it otherwise (a hotel's "Items & extras"). */
  nameKey?: string;
  sections: ModuleSection[];
  /** Every page of the module, in order (the sections' entries). */
  leaves: NavEntry[];
}

/** The pages of a split part, as the part lists them (`ordered`) or as the frame holds them; the pages no part names go to the `rest` part. */
function partEntries(entry: NavEntry, split: SectionSplit, index: number): NavEntry[] {
  const part = split.parts[index]!;
  const named = new Set(split.parts.flatMap((other) => other.entries));
  const restAt = split.parts.some((other) => other.rest) ? split.parts.findIndex((other) => other.rest) : split.parts.length - 1;
  const children = entry.items!;
  const mine = children.filter((child) => part.entries.includes(child.key) || (index === restAt && !named.has(child.key)));
  if (!split.ordered) return mine;
  const place = (child: NavEntry) => {
    const at = part.entries.indexOf(child.key);
    return at === -1 ? part.entries.length : at;
  };
  return [...mine].sort((a, b) => place(a) - place(b));
}

function sectionsOf(entries: readonly NavEntry[]): ModuleSection[] {
  const sections: ModuleSection[] = [];
  for (const entry of entries) {
    if (entry.items?.length) {
      const split = SECTION_SPLITS[entry.key];
      if (split) {
        split.parts.forEach((part, index) => {
          const parts = partEntries(entry, split, index);
          if (parts.length > 0) sections.push({ label: part.key, parent: entry, defaultOpen: DEFAULT_OPEN_SECTIONS.has(part.key), entries: parts });
        });
        continue;
      }
      // Posify's hotel frame holds groups of pages (Front office, Billing...): each group is a section of its own, in the
      // menu's order, as Posmic's split of the hotel does. A group no one is offered a page of is already gone from the tree.
      if (entry.items.every((child) => child.items?.length)) {
        for (const group of entry.items) sections.push({ label: group.key, parent: entry, defaultOpen: DEFAULT_OPEN_SECTIONS.has(group.key), entries: [...group.items!] });
        continue;
      }
      // A frame with pages and groups mixed shows the groups' pages flat: no page is left out of the module.
      const flat = entry.items.flatMap((child) => (child.items?.length ? child.items : [child]));
      sections.push({ label: entry.key, parent: entry, defaultOpen: DEFAULT_OPEN_SECTIONS.has(entry.key), entries: flat });
      continue;
    }
    const last = sections.at(-1);
    if (last && last.label === null) last.entries.push(entry);
    else sections.push({ label: null, entries: [entry] });
  }
  return sections;
}

/** The pages Manage lifts for a type: the ones only one type has, and the shared ones the type pulls into a section of its own (`ManageType.pulls`). */
function liftedPagesOf(industry: string | undefined): ReadonlySet<string> {
  return new Set([...MANAGE_LIFTS.flatMap((lift) => lift.pages), ...Object.values(managePulls(industry)).flat()]);
}

/**
 * POS-095: the menu without the pages Manage lifts (each taken out of the frame that holds it, or off the top level; a
 * frame left with no page goes), and the pages taken, by key. Pure: the menu given is not changed.
 */
function withoutLiftedPages(groups: readonly NavGroup[], liftedPages: ReadonlySet<string>): { groups: NavGroup[]; lifted: Map<string, NavEntry> } {
  const lifted = new Map<string, NavEntry>();
  const kept = groups.map((group) => ({
    ...group,
    items: group.items.flatMap((entry): NavEntry[] => {
      if (liftedPages.has(entry.key)) {
        lifted.set(entry.key, entry);
        return [];
      }
      if (!entry.items?.some((child) => liftedPages.has(child.key))) return [entry];
      const items = entry.items.filter((child) => {
        if (!liftedPages.has(child.key)) return true;
        lifted.set(child.key, child);
        return false;
      });
      return items.length > 0 ? [{ ...entry, items }] : [];
    }),
  }));
  return { groups: kept, lifted };
}

/**
 * POS-095: the lifted pages as frames of their own (`MANAGE_LIFTS`), each a section of Manage; the frame's address is its first page's.
 * Clinic port D (posmic D-944): a page the type pulls into a section of its own (a clinic's Queue) is there, not in its lifted frame too.
 */
function liftedFrames(lifted: ReadonlyMap<string, NavEntry>, industry?: string): NavEntry[] {
  const pulled = new Set(Object.values(managePulls(industry)).flat());
  return MANAGE_LIFTS.flatMap(({ key, pages }): NavEntry[] => {
    const items = pages.flatMap((page) => (pulled.has(page) ? [] : (lifted.get(page) ?? [])));
    return items.length > 0 ? [{ key, href: items[0]!.href, icon: items[0]!.icon, items }] : [];
  });
}

/**
 * POS-107 (0C): the shared pages a type pulls into a section of its own (`ManageType.pulls`) joined to the section, after its pages;
 * a section the person is offered no other page of is made for them. A page the person is not offered is not there to pull.
 * Clinic port D (posmic D-944): a pulled page takes its place in the section's order (`PULLED_ORDER`: the clinic's Queue between Lab and Doctors' pay).
 */
function withPulledPages(industry: string | undefined, sections: ModuleSection[], pulled: ReadonlyMap<string, NavEntry>): ModuleSection[] {
  const out = [...sections];
  for (const [label, pages] of Object.entries(managePulls(industry))) {
    const entries = pages.flatMap((page) => pulled.get(page) ?? []);
    if (entries.length === 0) continue;
    const at = out.findIndex((section) => section.label === label);
    if (at === -1) out.push({ label, entries });
    else out[at] = { ...out[at]!, entries: inPartOrder(label, [...out[at]!.entries, ...entries]) };
  }
  return out;
}

/** Clinic port D: the order of a section a type pulls a page into (Posify's clinic is a frame of its own, `clinic`). */
const PULLED_ORDER: Readonly<Record<string, readonly string[]>> = { clinic: ["clinicVisits", "clinicLab", "queue", "clinicSettlements"] };

/** Entries in the order `PULLED_ORDER` names for the section (pages it does not name last, as they came); as given when none. */
function inPartOrder(label: string, entries: NavEntry[]): NavEntry[] {
  const order = PULLED_ORDER[label];
  if (!order) return entries;
  const place = (entry: NavEntry) => {
    const at = order.indexOf(entry.key);
    return at === -1 ? order.length : at;
  };
  return [...entries].sort((a, b) => place(a) - place(b));
}

/**
 * POS-095 (D-818): Manage for a business type: the icon, the panel's title, the sections in the type's order (its own first,
 * set-up and the rest after), its daily ones open, the pages the type opens with first in their section, and each section's
 * crumb linking to its own first page. A type the table does not know gets the neutral icon, the title "Manage" and the default order.
 * (D-854's pages a restaurant leaves out of Manage are already out of Posify's tree: `notForRestaurant`, lib/navigation/nav.ts.)
 */
function arrangeManage(industry: string | undefined, plain: ModuleSection[], pulled: ReadonlyMap<string, NavEntry>): { icon: NavIcon; titleKey?: string; opensOn?: string; sections: ModuleSection[] } {
  const sections = withPulledPages(industry, plain, pulled);
  const order = manageSectionOrder(industry);
  const open = manageOpenSections(industry);
  const lead = manageLeadPages(industry);
  const unknown = order.indexOf("manageMore") - 0.5;
  const rank = (label: string | null) => (label === null ? order.length : order.includes(label) ? order.indexOf(label) : unknown);
  const arranged = [...sections]
    .sort((a, b) => rank(a.label) - rank(b.label))
    .map((section) => {
      if (section.label === null) return section;
      const entries = [...section.entries.filter((entry) => lead.includes(entry.key)), ...section.entries.filter((entry) => !lead.includes(entry.key))];
      return { ...section, entries, defaultOpen: open.has(section.label), crumbHref: entries[0]!.href };
    });
  const titleKey = manageTitleKey(industry);
  const type = manageTypeOf(industry) ?? NEUTRAL_MANAGE_TYPE;
  return { icon: type.icon, ...(titleKey ? { titleKey } : {}), ...(type.opensOn ? { opensOn: type.opensOn } : {}), sections: arranged };
}

/**
 * The rail's modules for a menu already narrowed to what the person is offered (`visibleNavGroups`), with
 * Settings at the foot when `settings` is given (the sidebar's own check of `SETTINGS_NAV`). A module with
 * no page drops out. Pure.
 */
export function visibleModules(groups: readonly NavGroup[], options: { settings?: boolean; industry?: string } = {}): VisibleModule[] {
  const { groups: kept, lifted } = withoutLiftedPages(groups, liftedPagesOf(options.industry));
  const byModule = new Map<RailModuleKey, NavEntry[]>();
  for (const group of kept) {
    for (const entry of group.items) {
      const key = moduleKeyOf(entry.key) ?? GROUP_FALLBACK[group.key] ?? "home";
      const list = byModule.get(key) ?? [];
      list.push(entry);
      byModule.set(key, list);
    }
  }
  const frames = liftedFrames(lifted, options.industry);
  if (frames.length > 0) byModule.set("manage", [...(byModule.get("manage") ?? []), ...frames]);
  const modules: VisibleModule[] = [];
  for (const definition of RAIL_MODULES) {
    const found = byModule.get(definition.key);
    if (!found?.length) continue;
    const order = new Map(definition.entries.map((key, index) => [key, index]));
    const entries = [...found].sort((a, b) => (order.get(a.key) ?? 99) - (order.get(b.key) ?? 99));
    const plain = sectionsOf(entries);
    const own = definition.forIndustry?.(options.industry, plain, lifted);
    const sections = own?.sections ?? plain;
    const leaves = sections.flatMap((section) => section.entries);
    if (leaves.length === 0) continue;
    // POS-095: the item opens the type's own choice, else the first page that has a menu beside it; a full-screen page only when the
    // person is offered nothing else.
    const beside = leaves.filter((leaf) => !isFullscreenPath(leaf.href));
    const landing = beside.find((leaf) => leaf.key === own?.opensOn) ?? beside[0] ?? leaves[0]!;
    // D-843: a module that is one frame takes that frame's own words for the business's type (a hotel's "Items & extras").
    const nameKey = entries.length === 1 && entries[0]!.labelKey ? navLabelKey(entries[0]!) : undefined;
    modules.push({
      key: definition.key,
      icon: own?.icon ?? definition.icon,
      foot: definition.foot ?? false,
      href: landing.href,
      direct: definition.direct ?? false,
      ...(own?.titleKey ? { titleKey: own.titleKey } : {}),
      ...(nameKey ? { nameKey } : {}),
      sections,
      leaves,
    });
  }
  if (options.settings) {
    modules.push({ key: "settings", icon: SETTINGS_NAV.icon, foot: true, href: SETTINGS_NAV.href, direct: false, sections: [{ label: null, entries: [SETTINGS_NAV] }], leaves: [SETTINGS_NAV] });
  }
  return modules;
}

/** Whether `pathname` (the shop's own spelling, no locale or handle) is `href` or under it. */
export function pathIsUnder(pathname: string, href: string): boolean {
  const path = pathname.replace(/\/+$/, "") || "/";
  return path === href || path.startsWith(`${href}/`);
}

/**
 * The page of a module that `pathname` is on: the leaf with the longest matching address. A group's own address (the
 * Statements hub, `/accounting`) belongs to its module too when no page of it matches: the leaf is then the group's
 * entry, which the sidebar draws no row for.
 */
export function activeLeaf(pathname: string, modules: readonly VisibleModule[]): { module: VisibleModule; leaf: NavEntry } | undefined {
  let best: { module: VisibleModule; leaf: NavEntry } | undefined;
  for (const candidate of modules) {
    for (const leaf of candidate.leaves) {
      if (!pathIsUnder(pathname, leaf.href)) continue;
      if (!best || leaf.href.length > best.leaf.href.length) best = { module: candidate, leaf };
    }
  }
  if (best) return best;
  for (const candidate of modules) {
    for (const section of candidate.sections) {
      const hub = section.parent;
      if (!hub || !pathIsUnder(pathname, hub.href)) continue;
      if (!best || hub.href.length > best.leaf.href.length) best = { module: candidate, leaf: hub };
    }
  }
  return best;
}

/**
 * Pages that are not in the menu but belong to a module's area: the invoice template editor opens from Settings →
 * Invoice templates (B8: every route maps to a menu entry or a section of Settings, so the rail and the breadcrumb
 * know where they are). By address prefix.
 */
export const ROUTE_ALIASES: ReadonlyArray<{ prefix: string; module: "settings"; settingsPath: string }> = [
  { prefix: "/invoice-templates", module: "settings", settingsPath: "invoices" },
];

/** The alias an address falls under, if any. */
export function routeAlias(pathname: string): (typeof ROUTE_ALIASES)[number] | undefined {
  return ROUTE_ALIASES.find((alias) => pathIsUnder(pathname, alias.prefix));
}

/**
 * The module an address belongs to in the whole menu, whatever the person is offered: a page the business hid from
 * the menu (Settings → Accounting "Accountant tools in the menu") still opens inside its own module, which then
 * shows the pages the person is offered. Only the module's key; nothing hidden is shown.
 */
export function moduleKeyForPath(pathname: string): RailModuleKey | undefined {
  if (pathIsUnder(pathname, SETTINGS_PATH) || routeAlias(pathname)) return "settings";
  return activeLeaf(pathname, visibleModules(NAV_GROUPS))?.module.key;
}

/**
 * POS-095: the module whose pages show beside a page that is in none (the profile): Overview. The first module is POS, which
 * opens the till and has no panel, so it is never the fallback while another module is there.
 */
export function fallbackModule(modules: readonly VisibleModule[]): VisibleModule | undefined {
  return modules.find((module) => module.key === "home") ?? modules.find((module) => !module.direct) ?? modules[0];
}

/** The module `pathname` belongs to: Settings for every settings page, else the module of its page. */
export function activeModule(pathname: string, modules: readonly VisibleModule[]): VisibleModule | undefined {
  if (pathIsUnder(pathname, SETTINGS_PATH) || routeAlias(pathname)) return modules.find((module) => module.key === "settings");
  return activeLeaf(pathname, modules)?.module;
}
