"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FilterField, FiltersBar } from "@/components/common/filters-bar";
import { RECORD_ROW, RecordCell, RecordFold, RecordLead, RecordList, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { List } from "@/components/icons/i/list";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { reasonTone, type Entry } from "@/lib/gym/access-sections";
import { gymGet, todayLocal, useBranches } from "@/lib/gym/gym-api";

/**
 * BT Wave 2 G2 Gym & Club (D-782): the entry log, newest first, 50 at a time (`/access/entries`, paged): every decision at a
 * gate, the desk, an override or an offline batch, with what was read, the reason, and the late and mismatch flags.
 */
export function EntriesSection() {
  const t = useTranslations("gym.access.entries");
  const tReason = useTranslations("gym.access.reasons");
  const branches = useBranches();
  const [filter, setFilter] = useState({ locationId: "", fromDay: todayLocal(), toDay: todayLocal(), decision: "", source: "", flagged: false });
  const [rows, setRows] = useState<Entry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);

  const columns: RecordColumn[] = [
    { key: "when", head: t("when"), width: "11rem" },
    { key: "who", head: t("who"), width: "minmax(0,1fr)" },
    { key: "where", head: t("where"), width: "minmax(0,1.2fr)" },
    { key: "how", head: t("how"), width: "minmax(0,1fr)" },
    { key: "decision", head: t("decision"), width: "minmax(0,1fr)" },
  ];

  const load = useCallback(
    async (after: string | null) => {
      try {
        const page = await gymGet<{ items: Entry[]; nextCursor: string | null }>("/access/entries", {
          locationId: filter.locationId || undefined,
          fromDay: filter.fromDay || undefined,
          toDay: filter.toDay || undefined,
          decision: filter.decision || undefined,
          source: filter.source || undefined,
          flagged: filter.flagged ? "true" : undefined,
          cursor: after ?? undefined,
          limit: 50,
        });
        setRows((current) => (after ? [...current, ...page.items] : page.items));
        setCursor(page.nextCursor);
      } catch (error) {
        toast.error(describeApiError(error, t("loadFailed")));
      }
    },
    [filter, t],
  );
  useEffect(() => void load(null), [load]);

  return (
    <section className="space-y-3" data-testid="gym-access-entries">
      <FiltersBar>
        {branches.length > 1 ? (
          <NativeSelect aria-label={t("branch")} value={filter.locationId} onChange={(event) => setFilter({ ...filter, locationId: event.target.value })}>
            <option value="">{t("allBranches")}</option>
            {branches.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </NativeSelect>
        ) : null}
        <FilterField id="gym-entries-from" label={t("fromDay")}><DateField id="gym-entries-from" value={filter.fromDay} onChange={(value) => setFilter({ ...filter, fromDay: value })} /></FilterField>
        <FilterField id="gym-entries-to" label={t("toDay")}><DateField id="gym-entries-to" value={filter.toDay} onChange={(value) => setFilter({ ...filter, toDay: value })} /></FilterField>
        <NativeSelect aria-label={t("decision")} value={filter.decision} onChange={(event) => setFilter({ ...filter, decision: event.target.value })}>
          <option value="">{t("anyDecision")}</option>
          <option value="allowed">{t("allowed")}</option>
          <option value="denied">{t("denied")}</option>
        </NativeSelect>
        <NativeSelect aria-label={t("source")} value={filter.source} onChange={(event) => setFilter({ ...filter, source: event.target.value })}>
          <option value="">{t("anySource")}</option>
          {(["gate", "desk", "override", "offline"] as const).map((source) => <option key={source} value={source}>{t(`sources.${source}`)}</option>)}
        </NativeSelect>
        <div className="flex items-center gap-2">
          <Checkbox id="gym-entries-flagged" checked={filter.flagged} onCheckedChange={(checked) => setFilter({ ...filter, flagged: checked === true })} />
          <Label htmlFor="gym-entries-flagged" className="cursor-pointer text-small font-normal">{t("flaggedOnly")}</Label>
        </div>
      </FiltersBar>
      {rows.length === 0 ? (
        <EmptyState kind="filtered" icon={<List />} title={t("empty")} />
      ) : (
        <RecordList columns={columns}>
          <RecordRows>
            {rows.map((row) => {
              const where = `${row.locationName}${row.facilityName ? ` · ${row.facilityName}` : ""} · ${t(`directions.${row.direction}`)}`;
              return (
                <li key={row.id}>
                  <div className={RECORD_ROW}>
                    <RecordLead>
                      <span className="block truncate text-body font-semibold text-ink">{row.customer?.name ?? row.note ?? t("unknown")}</span>
                      <RecordFold className="truncate text-caption">{new Date(row.occurredAt).toLocaleString()} · {where}</RecordFold>
                    </RecordLead>
                    <RecordCell className="text-body text-ink-2">{new Date(row.occurredAt).toLocaleString()}</RecordCell>
                    <RecordCell className="text-body text-ink">{where}</RecordCell>
                    <RecordCell className="text-body text-ink-2">{t(`sources.${row.source}`)} · {t(`kinds.${row.credentialKind}`)}{row.credentialText ? ` ${row.credentialText}` : ""}</RecordCell>
                    <RecordCell keep className="flex-wrap gap-1">
                      <Badge variant={reasonTone(row.reason, row.decision === "allowed")} dot>{tReason(row.reason)}</Badge>
                      {row.late ? <Badge variant="neutral">{t("late")}</Badge> : null}
                      {row.mismatch ? <Badge variant="danger">{t("mismatch")}</Badge> : null}
                      {row.overrideReason ? <span className="block text-ink-3">{row.overrideReason}</span> : null}
                    </RecordCell>
                  </div>
                </li>
              );
            })}
          </RecordRows>
        </RecordList>
      )}
      {cursor ? <Button variant="secondary" onClick={() => void load(cursor)}>{t("more")}</Button> : null}
    </section>
  );
}
