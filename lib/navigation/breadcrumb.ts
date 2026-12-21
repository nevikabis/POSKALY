import { SETTINGS_PATH } from "@/lib/navigation/nav";
import { activeLeaf, pathIsUnder, routeAlias, type RailModuleKey, type VisibleModule } from "@/lib/navigation/modules";
import { SETTINGS_SECTIONS, settingsSectionFromPath, type SettingsSection, type SettingsSectionId } from "@/components/settings/settings-sections";

/**
 * The top bar's breadcrumb (D-502, docs/web-glow-up/DESIGN.md §5.3, B8): "Stock › Transfers › TR-0042". Built from the
 * address and the person's modules (lib/navigation/modules.ts) in the menu's own words: module › group › page, so
 * two pages that share a word ("Plans", "Settings" under Installments and Subscriptions) are told apart, and no page
 * has to say where it is. A page with a record may name the last part itself (the header's `recordLabel`); otherwise
 * a record reads "Details". Every address has a place: a page of the menu, a group's own page (the Statements hub), a
 * section of Settings (named by the Settings menu's own words: one source), or one of the few standalone pages.
 * Pure: the header turns each crumb into words (`nav.<key>`, `glowUp.modules.<key>`, `glowUp.crumbs.<kind>`).
 */

export type Crumb =
  | { kind: "module"; key: RailModuleKey; href?: string; nameKey?: string }
  | { kind: "group"; key: string; href?: string }
  | { kind: "entry"; key: string; href?: string }
  | { kind: "settings"; id: SettingsSectionId; href?: string }
  | { kind: "standalone"; key: string }
  | { kind: "new" | "edit" | "record" | "import" | "preview" }
  | { kind: "segment"; segment: string };

/** Each settings section's address segment and menu words, by id: the Settings menu's own list, so crumb and menu never differ. */
export const SETTINGS_SECTION_LABELS: Readonly<Record<SettingsSectionId, Pick<SettingsSection, "path" | "labelKey" | "defaultLabel">>> = Object.fromEntries(
  SETTINGS_SECTIONS.map((section) => [section.id, section]),
) as Record<SettingsSectionId, SettingsSection>;

/** Posify's ids: 24 hex digits (CLAUDE.md, "Ids"). */
const RECORD_ID = /^[0-9a-f]{24}$/i;

/** Pages of the account itself, in no module: one crumb, `glowUp.crumbs.<key>`. By address prefix. */
const STANDALONE_PAGES: ReadonlyArray<{ prefix: string; key: string }> = [{ prefix: "/profile", key: "profile" }];

function partOf(segment: string): Crumb {
  if (segment === "new") return { kind: "new" };
  if (segment === "edit") return { kind: "edit" };
  if (segment === "import") return { kind: "import" };
  if (segment === "preview") return { kind: "preview" };
  if (RECORD_ID.test(segment) || /^\d+$/.test(segment)) return { kind: "record" };
  return { kind: "segment", segment: decodeURIComponent(segment) };
}

const segmentsOf = (path: string): string[] => path.split("/").filter(Boolean);

/** A settings section as a crumb, linking to its page. */
function settingsCrumb(id: SettingsSectionId): Crumb {
  return { kind: "settings", id, href: `${SETTINGS_PATH}/${SETTINGS_SECTION_LABELS[id].path}` };
}

function withoutLink(crumb: Crumb): Crumb {
  if (!("href" in crumb)) return crumb;
  const { href: _href, ...rest } = crumb;
  return rest as Crumb;
}

/** The last crumb is where the person is: it carries no link. */
function finish(crumbs: Crumb[]): Crumb[] {
  const last = crumbs.at(-1);
  if (last && "href" in last) delete last.href;
  return crumbs;
}

/**
 * The crumbs for `pathname` (the shop's own spelling: `/inventory/transfers/<id>`, no locale, no handle). The module comes
 * first; then the group the page sits in, when the menu has one; then the page, unless the module has only that one
 * page (Overview › Dashboard reads "Overview"); then what the address holds below the page (new, a record, edit). An address
 * no page of the person's menu holds gives no crumbs.
 */
export function breadcrumbFor(pathname: string, modules: readonly VisibleModule[]): Crumb[] {
  const path = pathname.replace(/\/+$/, "") || "/";
  const settings = modules.find((module) => module.key === "settings");
  const settingsModule: Crumb = { kind: "module", key: "settings", ...(settings ? { href: settings.href } : {}) };

  if (pathIsUnder(path, SETTINGS_PATH)) {
    const rest = segmentsOf(path.slice(SETTINGS_PATH.length));
    if (rest.length === 0) return [settingsModule];
    // An address that is no section of Settings is named by what it says, not taken for General.
    if (!Object.values(SETTINGS_SECTION_LABELS).some((section) => section.path === rest[0])) return finish([settingsModule, ...rest.map(partOf)]);
    return finish([settingsModule, settingsCrumb(settingsSectionFromPath(path) ?? "general"), ...rest.slice(1).map(partOf)]);
  }

  const alias = routeAlias(path);
  if (alias) {
    const section = settingsSectionFromPath(`${SETTINGS_PATH}/${alias.settingsPath}`) ?? "general";
    // A person with no Settings access reads where the page belongs but is not offered a link into it.
    const place = settings ? settingsCrumb(section) : withoutLink(settingsCrumb(section));
    return finish([settingsModule, place, ...segmentsOf(path.slice(alias.prefix.length)).map(partOf)]);
  }

  const standalone = STANDALONE_PAGES.find((page) => pathIsUnder(path, page.prefix));
  if (standalone) return [{ kind: "standalone", key: standalone.key }, ...segmentsOf(path.slice(standalone.prefix.length)).map(partOf)];

  const found = activeLeaf(path, modules);
  if (!found) return [];
  const { module: current, leaf } = found;
  // D-843: a module named otherwise for the business's type (a hotel's Items & extras) keeps that name here.
  const crumbs: Crumb[] = [{ kind: "module", key: current.key, href: current.href, ...(current.nameKey ? { nameKey: current.nameKey } : {}) }];
  // The group the page sits in, when the module has more than one (one group would only repeat the module); a group's own
  // page (the leaf is the group's entry) has none above it.
  const grouped = current.sections.filter((section) => section.label !== null).length > 1;
  const group = grouped ? current.sections.find((section) => section.label !== null && section.entries.includes(leaf)) : undefined;
  // A section that is a part of a frame links to its own first page, not to the frame's address (POS-095: Manage).
  const groupHref = group?.crumbHref ?? group?.parent?.href;
  if (group?.label) crumbs.push({ kind: "group", key: group.label, ...(groupHref ? { href: groupHref } : {}) });
  // D-843: a page's other words for the type (its `labelKey`, set by `visibleNavGroups`) name its crumb.
  if (current.leaves.length > 1 || group) crumbs.push({ kind: "entry", key: leaf.labelKey ?? leaf.key, href: leaf.href });
  for (const segment of segmentsOf(path.slice(leaf.href.length))) crumbs.push(partOf(segment));
  return finish(crumbs);
}
