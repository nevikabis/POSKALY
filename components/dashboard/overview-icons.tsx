import { CalendarRange } from "@/components/icons/i/calendar-range";
import { ChartColumn } from "@/components/icons/i/chart-column";
import { Divide } from "@/components/icons/i/divide";
import { Landmark } from "@/components/icons/i/landmark";
import { ReceiptText } from "@/components/icons/i/receipt-text";
import { ShoppingCart } from "@/components/icons/i/shopping-cart";
import { IconTile } from "@/components/common/icon-tile";

/**
 * The overview's one icon that a file outside the dashboard's sweep still
 * draws (the sales overview card's header). The Figma export's gradient
 * glyphs are gone (web glow-up W6-T1: P8, P9, P11): every widget leads with
 * the kit's icon tile, a grey lucide icon on a round grey fill (owner, 26 Nov: the dashboard's
 * round icon badges; 29 Nov: icon tiles are always grey).
 */

/** Sales overview. */
export function SalesChartIcon() {
  return <IconTile icon={<ChartColumn />} size="sm" shape="round" />;
}

/** Finance: cash and bank balance. */
export function CashBalanceIcon() {
  return <IconTile icon={<Landmark />} size="sm" shape="round" />;
}

/** Finance: month to date. */
export function MonthToDateIcon() {
  return <IconTile icon={<CalendarRange />} size="sm" shape="round" />;
}

/** Finance: supplier bills due. */
export function BillsCardIcon() {
  return <IconTile icon={<ReceiptText />} size="sm" shape="round" />;
}

/** Stock: items to reorder. */
export function CartAlertGradientIcon() {
  return <IconTile icon={<ShoppingCart />} size="sm" shape="round" />;
}

/** A KPI tile: the average sale, drawn as the icon inside the tile its caller gives it. */
export function KpiAverageGlyph() {
  return <Divide className="size-4" aria-hidden />;
}
