import { Apple } from "@/components/icons/filled/apple"; // POS-095: a grocery's Manage tab
import { Archive } from "@/components/icons/filled/archive";
import { Asset } from "@/components/icons/filled/asset";
import { Award } from "@/components/icons/filled/award";
import { BedDouble } from "@/components/icons/filled/bed-double"; // HC lane A (D-810): the Hotel module
import { BadgeCheck } from "@/components/icons/filled/badge-check";
import { BadgeDollarSign } from "@/components/icons/filled/badge-dollar-sign";
import { BadgePercent } from "@/components/icons/filled/badge-percent";
import { Banknote } from "@/components/icons/filled/banknote";
import { Bell } from "@/components/icons/filled/bell";
import { Binoculars } from "@/components/icons/filled/binoculars";
import { BookOpen } from "@/components/icons/filled/book-open";
import { Boxes } from "@/components/icons/filled/boxes";
import { Briefcase } from "@/components/icons/filled/briefcase";
import { BuildingBroadcastTower } from "@/components/icons/filled/building-broadcast-tower";
import { Calculator } from "@/components/icons/filled/calculator";
import { Calendar } from "@/components/icons/filled/calendar";
import { CalendarDays } from "@/components/icons/filled/calendar-days";
import { CalendarEvent } from "@/components/icons/filled/calendar-event";
import { CalendarRange } from "@/components/icons/filled/calendar-range";
import { Category } from "@/components/icons/filled/category";
import { ChartPie } from "@/components/icons/filled/chart-pie";
import { ChefHat } from "@/components/icons/filled/chef-hat";
import { CircleArrowLeft } from "@/components/icons/filled/circle-arrow-left";
import { CircleArrowRight } from "@/components/icons/filled/circle-arrow-right";
import { CirclePercentage } from "@/components/icons/filled/circle-percentage";
import { ClipboardCheck } from "@/components/icons/filled/clipboard-check";
import { ClipboardList } from "@/components/icons/filled/clipboard-list";
import { ClipboardPlus } from "@/components/icons/filled/clipboard-plus";
import { Clock } from "@/components/icons/filled/clock";
import { Copy } from "@/components/icons/filled/copy";
import { Car } from "@/components/icons/filled/car"; // POS-095: an auto parts shop's Manage tab
import { CreditCard } from "@/components/icons/filled/credit-card";
import { DeviceHeartMonitor } from "@/components/icons/filled/device-heart-monitor"; // POS-095: a clinic's Manage tab
import { Download } from "@/components/icons/filled/download"; // POS-095: a digital goods shop's Manage tab
import { Dumbbell } from "@/components/icons/filled/dumbbell"; // POS-095: a gym's Manage tab
import { Exchange } from "@/components/icons/filled/exchange";
import { FileCheck } from "@/components/icons/filled/file-check";
import { FileDescription } from "@/components/icons/filled/file-description";
import { FileText } from "@/components/icons/filled/file-text";
import { Files } from "@/components/icons/filled/files";
import { Filter } from "@/components/icons/filled/filter";
import { Flower } from "@/components/icons/filled/flower"; // POS-095: a salon's Manage tab
import { Gift } from "@/components/icons/filled/gift";
import { Globe } from "@/components/icons/filled/globe";
import { House } from "@/components/icons/filled/house";
import { IdCard } from "@/components/icons/filled/id-card";
import { KanbanSquare } from "@/components/icons/filled/kanban-square";
import { KeyRound } from "@/components/icons/filled/key-round";
import { Layers } from "@/components/icons/filled/layers";
import { LayoutDashboard } from "@/components/icons/filled/layout-dashboard";
import { LayoutGrid } from "@/components/icons/filled/layout-grid";
import { LayoutTemplate } from "@/components/icons/filled/layout-template";
import { LifeBuoy } from "@/components/icons/filled/life-buoy";
import { ListChecks } from "@/components/icons/filled/list-checks";
import { List } from "@/components/icons/filled/list";
import { Lock } from "@/components/icons/filled/lock";
import { MapPin } from "@/components/icons/filled/map-pin";
import { MessageSquareText } from "@/components/icons/filled/message-square-text";
import { Monitor } from "@/components/icons/filled/monitor";
import { Pig } from "@/components/icons/filled/pig";
import { PhoneCall } from "@/components/icons/filled/phone-call";
import { Receipt } from "@/components/icons/filled/receipt";
import { ReceiptText } from "@/components/icons/filled/receipt-text";
import { Replace } from "@/components/icons/filled/replace";
import { ScanSearch } from "@/components/icons/filled/scan-search";
import { Scale } from "@/components/icons/filled/scale";
import { Send } from "@/components/icons/filled/send";
import { Settings } from "@/components/icons/filled/settings";
import { Shirt } from "@/components/icons/filled/shirt"; // BT L Laundry (D-780)
import { Pill } from "@/components/icons/filled/pill"; // BT T1 Pharmacy (D-757), tabled at the Gym, Laundry and Hotel merge
import { Smartphone } from "@/components/icons/filled/smartphone"; // BT T2 Electronics (D-770), tabled at the same merge
import { ShieldCheck } from "@/components/icons/filled/shield-check";
import { ShoppingBasket } from "@/components/icons/filled/shopping-basket";
import { ShoppingCart } from "@/components/icons/filled/shopping-cart";
import { Sitemap } from "@/components/icons/filled/sitemap";
import { SlidersHorizontal } from "@/components/icons/filled/sliders-horizontal";
import { Star } from "@/components/icons/filled/star";
import { Tag } from "@/components/icons/filled/tag";
import { Tags } from "@/components/icons/filled/tags";
import { Ticket } from "@/components/icons/filled/ticket";
import { TicketPercent } from "@/components/icons/filled/ticket-percent";
import { TimelineEvent } from "@/components/icons/filled/timeline-event";
import { TriangleAlert } from "@/components/icons/filled/triangle-alert";
import { ToyBrick } from "@/components/icons/filled/toy-brick"; // POS-095: a hardware shop's Manage tab
import { Truck } from "@/components/icons/filled/truck";
import { Umbrella } from "@/components/icons/filled/umbrella";
import { User } from "@/components/icons/filled/user";
import { Utensils } from "@/components/icons/filled/utensils";
import type { LucideIcon } from "@/components/icons/types";

/**
 * The rail's icons, solid (owner, 29 Nov 2026: "make the left sidebar icon filled as Timely"; Timely's
 * `navFilledIcons.ts` is the model). The rail's modules are drawn filled all the time, not only while current: the
 * current one is told apart by its pill and the accent. Only the rail is solid (owner, 30 Nov, POS-067): the module
 * sidebar's pages and the settings menu draw outline (page-icons.ts), whose table reads this one for the names that have
 * their own twin.
 *
 * Keyed by the icon name a menu entry carries (`NavEntry.icon`, a lucide name; lib/navigation/nav.ts, modules.ts). Every
 * value is a `filled/` module of the kit's icons, so the solid twin is always there. Tabler ships no solid twin for some of
 * the icons the menu uses; each of those draws the closest Tabler glyph that has one (the comment beside it says what is
 * replaced by what). A menu entry whose icon is not here falls back to a catalogue grid; a test holds every icon the
 * menu names in this table, each drawing a solid glyph.
 *
 * Append-only: a session adding a menu entry with a new icon adds it here, from `filled/`, never from `i/`.
 */
export const NAV_ICONS: Readonly<Record<string, LucideIcon>> = {
  // Own solid twin.
  Apple,
  Award,
  BadgeCheck,
  BadgePercent,
  Banknote,
  Bell,
  BookOpen,
  Boxes,
  Briefcase,
  Calculator,
  CalendarDays,
  CalendarRange,
  Car,
  ChefHat,
  ClipboardCheck,
  ClipboardList,
  Clock,
  Copy,
  CreditCard,
  Download,
  Dumbbell,
  FileText,
  Filter,
  Flower,
  Gift,
  Globe,
  House,
  BedDouble,
  IdCard,
  KeyRound,
  Layers,
  LayoutDashboard,
  LayoutGrid,
  LifeBuoy,
  List, // POS-107 (0C): a gym's entries
  ListChecks,
  MapPin,
  MessageSquareText,
  Monitor,
  PhoneCall,
  Receipt,
  ReceiptText,
  Scale,
  Send,
  Settings,
  Shirt,
  Pill,
  Smartphone,
  ShieldCheck,
  ShoppingCart,
  SlidersHorizontal,
  Star,
  Tag,
  Tags,
  Ticket,
  TicketPercent,
  TriangleAlert,
  Truck,
  // Stand-ins: Tabler has no solid twin for the glyph the name draws outline, so a close solid one is drawn.
  ArrowLeftRight: Exchange, // arrows left and right: two opposed arrows
  BarChart3: ChartPie, // bar chart: pie chart (Timely's reports)
  BookText: FileDescription, // ledger book: a document with lines
  Building2: Asset, // building: an asset
  CalendarCheck: Calendar, // calendar with a tick: the calendar
  CalendarClock: CalendarEvent, // calendar with a clock: a calendar with an event
  CalendarOff: Umbrella, // days off: an umbrella
  Contact: User, // address book (customers): a person (Timely's customers)
  FileBox: Files, // file box: stacked files
  HandCoins: BadgeDollarSign, // hand with coins: a coin
  History: TimelineEvent, // clock with a back arrow: a timeline
  Landmark: Banknote, // bank (Money): a banknote
  ListPlus: ClipboardPlus, // list with a plus (modifiers): a clipboard with a plus
  ListTodo: ListChecks, // list with a to-do (queue, follow-ups): a list with ticks
  Map: LayoutTemplate, // map (the floor plan): a layout
  ListTree: Sitemap, // tree list: a sitemap
  Megaphone: BuildingBroadcastTower, // megaphone: a broadcast tower
  Package: Category, // box (products): a catalogue grid
  Percent: CirclePercentage, // percent sign: a percent in a circle
  PiggyBank: Pig, // piggy bank: a pig
  Repeat: Replace, // loop arrows (recurring): replace
  ScanBarcode: ScanSearch, // scan frame (POS, QR codes): a scan frame with a lens
  QrCode: ScanSearch, // QR code (rst-t6: the restaurant's table QR codes): a scan frame with a lens
  ScrollText: FileCheck, // contract scroll: a document with a tick
  ShoppingBag: ShoppingBasket, // bag (Sell): a basket
  Store: ShoppingBasket, // shop front: a basket
  Undo2: CircleArrowLeft, // undo arrow (returns): an arrow in a circle
  UserCog: User, // person with a cog: a person
  UserPlus: Binoculars, // person with a plus (recruitment): binoculars
  Users: IdCard, // two people (Team): an ID card (Timely's team)
  Vault: Lock, // safe: a padlock
  Warehouse: Archive, // warehouse (Stock): a storage box
  Wrench: KanbanSquare, // wrench (jobs): a board
  UtensilsCrossed: Utensils, // fork and knife crossed: fork and knife
  // POS-095 (D-818): the Manage tab's icon by business type (manage-types.ts), none of them a glyph another rail item draws.
  Stethoscope: DeviceHeartMonitor, // stethoscope (a clinic): a heart monitor
  BrickWall: ToyBrick, // brick wall (hardware and building supplies): a brick
  // BT L Laundry (D-780): washing machine (wash batches): a batch of items.
  WashingMachine: Boxes,
  // Earlier BT menu entries' icons, tabled at the Gym, Laundry and Hotel merge (the kit has no filled twin).
  Columns3: LayoutGrid, // columns (specifications): a grid
  Ruler: Scale, // ruler (size charts, cut pieces): a measure
  Snowflake: ShieldCheck, // snowflake (the medicine fridge): kept safe
  GitFork: Sitemap, // fork (distribute by size): a branching map
  Nfc: ScanSearch, // NFC (RFID): a scan frame
  LogIn: CircleArrowRight, // door and arrow in (a gym's check-in): an arrow in a circle
};

/** The solid icon for a menu entry's icon name; a name the table does not hold draws a box. */
export function navIcon(name: string): LucideIcon {
  return NAV_ICONS[name] ?? Category;
}
