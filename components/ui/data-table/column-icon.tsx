import type { LucideIcon } from "@/components/icons/types";
import { Boxes } from "@/components/icons/i/boxes";
import { Calendar } from "@/components/icons/i/calendar";
import { CircleDot } from "@/components/icons/i/circle-dot";
import { Coins } from "@/components/icons/i/coins";
import { Hash } from "@/components/icons/i/hash";
import { Layers } from "@/components/icons/i/layers";
import { MapPin } from "@/components/icons/i/map-pin";
import { Package } from "@/components/icons/i/package";
import { Phone } from "@/components/icons/i/phone";
import { Tag } from "@/components/icons/i/tag";
import { User } from "@/components/icons/i/user";

/**
 * A column's small icon before its name (POS-106; AT1, IN12), in the back office: what kind of thing the column holds, from the
 * column's own id (the same ids name the same things across the lists). An id that is not here gets none.
 */
const ICONS: Readonly<Record<string, LucideIcon>> = {
  product: Package,
  item: Package,
  customer: User,
  supplier: User,
  employee: User,
  guest: User,
  cashier: User,
  user: User,
  name: Tag,
  category: Tag,
  brand: Tag,
  stock: Boxes,
  quantity: Boxes,
  qty: Boxes,
  kind: Layers,
  type: Layers,
  price: Coins,
  cost: Coins,
  total: Coins,
  amount: Coins,
  paid: Coins,
  due: Coins,
  balance: Coins,
  date: Calendar,
  createdAt: Calendar,
  number: Hash,
  code: Hash,
  sku: Hash,
  branch: MapPin,
  location: MapPin,
  phone: Phone,
  status: CircleDot,
};

export function ColumnIcon({ id, role }: { id: string; role?: "money" | "status" }) {
  const Icon = Object.hasOwn(ICONS, id) ? ICONS[id] : role === "money" ? Coins : role === "status" ? CircleDot : undefined;
  return Icon ? <Icon aria-hidden className="hidden size-3.5 shrink-0 text-ink-3 office:inline" /> : null;
}
