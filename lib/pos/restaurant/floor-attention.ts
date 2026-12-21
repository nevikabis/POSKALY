import type { TabSummary } from "./tables-model";

/**
 * RT (A1): the floor's attention band: what waits for a person, oldest first. In v1.1 that is food ready at the pass. A
 * guest's QR order, a guest's call for the bill or a waiter and a tab the guests paid online join it with the guest QR wave (Q),
 * as Posmic's `AttentionKind` lists them. Pure; the screen says the words.
 */

export type AttentionKind = "foodReady";

export interface AttentionRow {
  /** `${kind}:${id}`: the tab's id. */
  key: string;
  kind: AttentionKind;
  tableId: string | null;
  /** The table's name, or the tab's label at no table. */
  tableName: string;
  /** The tab with food ready. */
  tabId: string | null;
  /** ISO: `kitchen.readySince ?? updatedAt` ("" when unknown: sorted last). */
  since: string;
  readyLines?: number;
}

function sinceTime(since: string): number {
  const time = Date.parse(since);
  return Number.isFinite(time) ? time : Number.POSITIVE_INFINITY;
}

/** Every row that waits: the open tabs with food ready, oldest first, ties by key. */
export function attentionRows(input: { tabs: readonly TabSummary[] }): AttentionRow[] {
  const rows: AttentionRow[] = [];
  for (const tab of input.tabs) {
    if (tab.status !== "open" || tab.kitchen.readyLines <= 0) continue;
    rows.push({ key: `foodReady:${tab.id}`, kind: "foodReady", tableId: tab.tableId, tableName: tab.tableName ?? tab.label, tabId: tab.id, since: tab.kitchen.readySince ?? tab.updatedAt, readyLines: tab.kitchen.readyLines });
  }
  return rows.sort((a, b) => sinceTime(a.since) - sinceTime(b.since) || a.key.localeCompare(b.key));
}
