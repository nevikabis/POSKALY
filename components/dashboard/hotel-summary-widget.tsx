"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { hGet, num, type Deposit, type FolioListRow, type FrontDeskBoard, type Room } from "@/lib/hotel/hotel-api";
import type { NightAuditRun } from "@/components/hotel/front-office-view";

/**
 * HC lane A (D-810, hotel plan §2.2): Home's hotel summary for a hotel shop (`hotel.pms`): today's occupancy, the arrivals,
 * departures and guests in the house, the open folios' balance, the deposits held and when the night audit last ran, each a
 * link to Hotel → Today (the work list). It reads what Today reads (rooms, the front desk's board, folios, deposits, the
 * night audits) for the branch the dashboard shows, or every branch the person may filter by; nothing new is stored. Drawn
 * above the shop's other widgets, so the retail ones come below it. A read the person may not make counts as nothing.
 */

interface Summary {
  rooms: number;
  occupied: number;
  outOfOrder: number;
  arrivals: number;
  departures: number;
  inHouse: number;
  openBalance: number;
  held: number;
  lastAudit: string | null;
}

async function readBranch(locationId: string): Promise<Omit<Summary, "lastAudit">> {
  const [rooms, board, folios, deposits] = await Promise.all([
    hGet<{ rooms: Room[] }>("/rooms", { locationId }).then((answer) => answer.rooms).catch(() => [] as Room[]),
    hGet<FrontDeskBoard>("/front-desk", { locationId }).catch(() => null),
    hGet<{ folios: FolioListRow[] }>("/folios", { locationId }).then((answer) => answer.folios).catch(() => [] as FolioListRow[]),
    hGet<{ deposits: Deposit[] }>("/deposits", { locationId }).then((answer) => answer.deposits).catch(() => [] as Deposit[]),
  ]);
  return {
    rooms: rooms.length,
    occupied: rooms.filter((room) => room.occupancy === "occupied").length,
    outOfOrder: rooms.filter((room) => room.outOfOrder).length,
    arrivals: board?.arrivals.length ?? 0,
    departures: board?.departures.length ?? 0,
    inHouse: board?.inHouse.length ?? 0,
    openBalance: folios.filter((folio) => folio.status !== "closed").reduce((sum, folio) => sum + num(folio.balance), 0),
    held: deposits.filter((entry) => entry.status === "held").reduce((sum, entry) => sum + num(entry.heldAmount), 0),
  };
}

export function HotelSummaryWidget({ branchIds }: { branchIds: readonly string[] }) {
  const t = useTranslations("hotelHome");
  const [summary, setSummary] = useState<Summary | null>(null);
  const key = branchIds.join(",");

  useEffect(() => {
    let live = true;
    void (async () => {
      const parts = await Promise.all(branchIds.map(readBranch));
      const runs = await hGet<{ runs: NightAuditRun[] }>("/night-audits", { limit: 1 }).then((answer) => answer.runs).catch(() => [] as NightAuditRun[]);
      const total = parts.reduce<Omit<Summary, "lastAudit">>(
        (sum, part) => ({
          rooms: sum.rooms + part.rooms,
          occupied: sum.occupied + part.occupied,
          outOfOrder: sum.outOfOrder + part.outOfOrder,
          arrivals: sum.arrivals + part.arrivals,
          departures: sum.departures + part.departures,
          inHouse: sum.inHouse + part.inHouse,
          openBalance: sum.openBalance + part.openBalance,
          held: sum.held + part.held,
        }),
        { rooms: 0, occupied: 0, outOfOrder: 0, arrivals: 0, departures: 0, inHouse: 0, openBalance: 0, held: 0 },
      );
      if (live) setSummary({ ...total, lastAudit: runs[0]?.auditNight ?? null });
    })();
    return () => {
      live = false;
    };
    // The branches by their ids (a new array each render is the same branches).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const sellable = summary ? summary.rooms - summary.outOfOrder : 0;
  const occupancy = summary && sellable > 0 ? Math.round((summary.occupied / sellable) * 1000) / 10 : 0;
  const tiles: Array<{ id: string; label: string; value: string }> = summary
    ? [
        { id: "occupancy", label: t("occupancy"), value: `${occupancy}%` },
        { id: "arrivals", label: t("arrivals"), value: String(summary.arrivals) },
        { id: "departures", label: t("departures"), value: String(summary.departures) },
        { id: "in-house", label: t("inHouse"), value: String(summary.inHouse) },
        { id: "open-folios", label: t("openFolios"), value: summary.openBalance.toFixed(2) },
        { id: "deposits", label: t("depositsHeld"), value: summary.held.toFixed(2) },
        { id: "last-audit", label: t("lastAudit"), value: summary.lastAudit ?? t("never") },
      ]
    : [];

  return (
    <section className="space-y-3" data-testid="dashboard-hotel-summary" aria-busy={summary ? undefined : true}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">{t("title")}</h2>
        <Link href="/hotel/dashboard" className="text-small font-medium text-action hover:underline">
          {t("openToday")}
        </Link>
      </div>
      <div className="grid gap-3 sm:grid-cols-4 lg:grid-cols-7">
        {summary
          ? tiles.map((tile) => (
              <Link key={tile.id} href="/hotel/dashboard" className="rounded-md border p-3 hover:bg-surface-2" data-testid={`dashboard-hotel-${tile.id}`}>
                <p className="text-small text-ink-3">{tile.label}</p>
                <p className="text-lg font-semibold">{tile.value}</p>
              </Link>
            ))
          : Array.from({ length: 7 }, (_, index) => <div key={index} className="h-[68px] animate-pulse rounded-md border bg-surface-2" />)}
      </div>
    </section>
  );
}
