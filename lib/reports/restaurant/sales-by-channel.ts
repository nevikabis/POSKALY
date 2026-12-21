import { sql } from "drizzle-orm";

import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { branchWhere, num } from "../inventory/inventory-report-sql";
import { periodInstants } from "../report-context";
import { defineReport, NoParams, resultFrame } from "../report-module";
import type { ReportCell, ReportColumn, ReportRow } from "../report-types";
import { LINE_NET } from "../sales/sale-facts";

/**
 * CG-35 (D-469): sales by channel. Per channel the restaurant sells on, the orders rung up in the period, their net sales,
 * the average order, and the fees beside the bills (the service charge, the packaging and the delivery fees).
 *
 * An item's channel is its order's: a kiosk order (`kiosk`), a delivery tab (`delivery`), a pickup tab or a counter sale
 * (`takeaway`, handed over the counter), a table's or a dine-in tab (`dine_in`); an item a guest ordered from a table's QR
 * menu is the QR menu's (`qr`), though its table's sale is dine-in. Anything else (an invoice typed in the back office, an
 * online order) is `other`. So a table's sale with QR items counts as an order in both dine-in and QR, and the totals
 * line counts each sale once.
 *
 * Net sales are the sales reports' (each line after its discounts, before tax; gift cards left out), as the restaurant's
 * other reports read them (D-458): a sale counts when rung up, one voided in the period is left out, a later return is
 * not taken off. The fees are the sale's, counted on its own channel (none on dine-in, QR or the kiosk).
 */

type ChannelRow = {
  channel: string | null;
  total: boolean;
  orders: string;
  net: string | null;
  service_charge: string | null;
  packaging: string | null;
  delivery: string | null;
};

/** The channels in the order the report lists them. */
const ORDER = ["dine_in", "takeaway", "delivery", "kiosk", "qr", "other"] as const;

/** A sale's own channel (its fees' and its lines', unless a line came from a QR order). */
const SALE_CHANNEL = sql.raw(`case
  when s.kiosk_order_id is not null then 'kiosk'
  when sd.fulfillment_kind = 'delivery' then 'delivery'
  when sd.fulfillment_kind in ('pickup', 'counter') then 'takeaway'
  when sd.fulfillment_kind in ('table', 'dine_in') then 'dine_in'
  when s.draft_id is null and s.channel = 'pos' then 'takeaway'
  else 'other'
end`);

const feeOf = (kind: "packaging" | "delivery") =>
  sql.raw(`(select coalesce(sum((fee->>'amount')::numeric), 0) from jsonb_array_elements(coalesce(k.channel_fees_meta, '[]'::jsonb)) fee where fee->>'kind' = '${kind}')`);

export const salesByChannel = defineReport({
  key: "sales-by-channel",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const period = input.period!;
    const { start, end } = periodInstants(period, clock.timezone);
    const window = sql`s.sold_at >= ${start} and s.sold_at < ${end}
      and ${branchWhere(viewer.scope, input.locationId, sql`s.location_id`)}
      and (s.status <> 'voided' or s.voided_at >= ${end})`;
    const { rows: raw } = await getDb().execute<ChannelRow>(sql`
      with kept as (
        select s.id, s.kiosk_order_id, s.draft_id, s.channel, 0::numeric as service_charge, null::jsonb as channel_fees_meta, sd.fulfillment_kind, ${SALE_CHANNEL} as sale_channel
        from sales s
        left join sale_drafts sd on sd.id = s.draft_id
        where ${window}
      ),
      lines as (
        select k.id as sale_id,
          case when dl.extensions ? 'qrOrderId' then 'qr' else k.sale_channel end as channel,
          ${LINE_NET} as net
        from kept k
        join sale_lines l on l.sale_id = k.id
        left join sale_draft_lines dl on dl.id = l.draft_line_id
        where l.kind <> 'gift_card'
      ),
      fees as (
        select k.sale_channel as channel,
          sum(k.service_charge) as service_charge,
          sum(${feeOf("packaging")}) as packaging,
          sum(${feeOf("delivery")}) as delivery
        from kept k
        group by k.sale_channel
      ),
      sold as (
        select channel, count(distinct sale_id) as orders, sum(net) as net from lines group by channel
        union all
        select null, count(distinct sale_id), sum(net) from lines
      ),
      fees_all as (
        select channel, service_charge, packaging, delivery from fees
        union all
        select null, sum(service_charge), sum(packaging), sum(delivery) from fees
      )
      select coalesce(a.channel, f.channel) as channel, (a.channel is null and f.channel is null) as total,
        coalesce(a.orders, 0) as orders, coalesce(a.net, 0) as net,
        coalesce(f.service_charge, 0) as service_charge, coalesce(f.packaging, 0) as packaging, coalesce(f.delivery, 0) as delivery
      from sold a
      -- The totals rows (no channel) meet on '' (a full join needs a condition it can hash).
      full join fees_all f on coalesce(f.channel, '') = coalesce(a.channel, '')`);
    const money = (value: string | null) => quantizeToCurrency(num(value), clock.currency);
    const figures = (row: ChannelRow): Record<string, ReportCell> => {
      const orders = num(row.orders);
      const net = money(row.net);
      return {
        orders,
        net,
        averageOrder: orders > 0 ? quantizeToCurrency(net / orders, clock.currency) : null,
        serviceCharge: money(row.service_charge),
        packagingFees: money(row.packaging),
        deliveryFees: money(row.delivery),
      };
    };
    const parts = raw.filter((row) => !row.total && row.channel !== null);
    const whole = raw.find((row) => row.total);
    const rows: ReportRow[] = parts
      .filter((row) => num(row.orders) > 0 || num(row.service_charge) > 0 || num(row.packaging) > 0 || num(row.delivery) > 0)
      .sort((a, b) => ORDER.indexOf(a.channel as (typeof ORDER)[number]) - ORDER.indexOf(b.channel as (typeof ORDER)[number]))
      .map((row): ReportRow => ({ cells: { channel: `reports.values.channel_${row.channel}`, ...figures(row) }, translate: ["channel"] }));
    const columns: ReportColumn[] = [
      { key: "channel", kind: "text" },
      { key: "orders", kind: "number" },
      { key: "net", kind: "money" },
      { key: "averageOrder", kind: "money" },
      { key: "serviceCharge", kind: "money", label: "reports.columns.serviceCharge" },
      { key: "packagingFees", kind: "money" },
      { key: "deliveryFees", kind: "money" },
    ];
    return {
      ...resultFrame("sales-by-channel", input, viewer, clock),
      columns,
      rows: rows.slice(0, input.limit),
      totals: whole && rows.length > 0 ? figures(whole) : null,
      notes: [{ key: "reports.notes.salesByChannel" }],
      totalRows: rows.length,
    };
  },
});
