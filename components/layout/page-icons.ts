import { ArrowLeftRight } from "@/components/icons/i/arrow-left-right";
import { BarChart3 } from "@/components/icons/i/bar-chart-3";
import { BookText } from "@/components/icons/i/book-text";
import { Building2 } from "@/components/icons/i/building-2";
import { CalendarCheck } from "@/components/icons/i/calendar-check";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { CalendarOff } from "@/components/icons/i/calendar-off";
import { Contact } from "@/components/icons/i/contact";
import { FileBox } from "@/components/icons/i/file-box";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { History } from "@/components/icons/i/history";
import { Landmark } from "@/components/icons/i/landmark";
import { List } from "@/components/icons/i/list";
import { ListPlus } from "@/components/icons/i/list-plus";
import { LogIn } from "@/components/icons/i/log-in";
import { ListTree } from "@/components/icons/i/list-tree";
import { Megaphone } from "@/components/icons/i/megaphone";
import { Package } from "@/components/icons/i/package";
import { Percent } from "@/components/icons/i/percent";
import { PiggyBank } from "@/components/icons/i/piggy-bank";
import { Repeat } from "@/components/icons/i/repeat";
import { ScanBarcode } from "@/components/icons/i/scan-barcode";
import { ScrollText } from "@/components/icons/i/scroll-text";
import { ShoppingBag } from "@/components/icons/i/shopping-bag";
import { Store } from "@/components/icons/i/store";
import { UtensilsCrossed } from "@/components/icons/i/utensils-crossed";
import { Undo2 } from "@/components/icons/i/undo-2";
import { UserCog } from "@/components/icons/i/user-cog";
import { UserPlus } from "@/components/icons/i/user-plus";
import { Users } from "@/components/icons/i/users";
import { Vault } from "@/components/icons/i/vault";
import { Warehouse } from "@/components/icons/i/warehouse";
import { Wrench } from "@/components/icons/i/wrench";
import { NAV_ICONS } from "@/components/layout/nav-icons";
import type { LucideIcon } from "@/components/icons/types";

/**
 * The icons of a module's pages and of the settings menu: outline (owner, 30 Nov 2026, POS-067). Only the rail's
 * modules are solid (components/layout/nav-icons.ts); the secondary sidebar draws strokes, as it did before POS-057.
 *
 * Keyed by the icon name a menu entry carries (`NavEntry.icon`). The rail table's stand-ins exist because Tabler has
 * no solid twin; a page row has no need of one, so each name it stands in for draws its own `i/` glyph here. Every other
 * name is in the rail table with its own twin, which draws the outline when it is not asked for `filled` (the page
 * rows never ask). Append-only: a menu entry with a new icon is added to the rail table, and here too if it needs a
 * stand-in there.
 */
const OWN_GLYPHS: Readonly<Record<string, LucideIcon>> = {
  ArrowLeftRight,
  BarChart3,
  BookText,
  Building2,
  CalendarCheck,
  CalendarClock,
  CalendarOff,
  Contact,
  FileBox,
  HandCoins,
  History,
  Landmark,
  List,
  ListPlus,
  ListTree,
  LogIn,
  Megaphone,
  Package,
  Percent,
  PiggyBank,
  Repeat,
  ScanBarcode,
  ScrollText,
  ShoppingBag,
  Store,
  Undo2,
  UserCog,
  UserPlus,
  Users,
  Vault,
  Warehouse,
  Wrench,
  UtensilsCrossed,
};

/** The outline icon for a menu entry's icon name; a name neither table holds draws a box. */
export function pageIcon(name: string): LucideIcon {
  return OWN_GLYPHS[name] ?? NAV_ICONS[name] ?? Package;
}
