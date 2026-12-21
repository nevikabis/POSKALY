"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { IconTile } from "@/components/common/icon-tile";
import { PagePrimary } from "@/components/common/section-page";
import { RECORD_ROW, RecordCell, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { FileUp } from "@/components/icons/i/file-up";
import { Boxes } from "@/components/icons/i/boxes";
import { Coins } from "@/components/icons/i/coins";
import { Package } from "@/components/icons/i/package";
import { ScanSearch } from "@/components/icons/i/scan-search";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { Button } from "@/components/ui/button";
import { useBranches } from "@/components/jobs/job-pickers";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useRecentLookups } from "@/hooks/use-recent-lookups";
import { num } from "@/lib/auto-parts/auto-parts-api";
import { useAutoPartsRead } from "@/lib/auto-parts/use-auto-parts-read";
import { useMoney } from "@/lib/format/use-money";
import type { AutoPartsCan } from "./auto-parts-page";
import { NumbersImportDialog } from "./numbers-import-dialog";
import { PartConditionBadge } from "./part-condition";

/**
 * BT HP2 (D-750; 10-auto-parts.md "OEM, aftermarket ও supersession"): Auto parts › Part numbers. Find: an old OEM number, an
 * aftermarket number, an SKU or a barcode → the part it leads to now, the chain it came by and the alternates (the till's dialog reads
 * the same). Import (one fact a line: `SKU,kind,value[,maker]`): a dialog of its own, previewed before it writes.
 * POS-107 3C (design 4.7): one large field, the parts as a list with what matched and what is in stock, and the last five numbers
 * looked up before anything is typed.
 */

interface LookupItem {
  id: string;
  name: string;
  sku: string | null;
  price: string;
  stockHere: string | null;
  condition: string | null;
  spec: string;
}
interface PartNumber {
  id: string;
  kind: string;
  number: string;
  maker: string | null;
}
interface LookupResult {
  matched: LookupItem & { via?: "sku" | "barcode" | "part_number"; partNumber?: PartNumber | null };
  chain: LookupItem[];
  current: LookupItem;
  alternates: LookupItem[];
  partNumbers: PartNumber[];
}
interface Lookup {
  number: string;
  results: LookupResult[];
}

const LEAST_LETTERS = 2;

export function NumbersSection({ can }: { can: AutoPartsCan }) {
  const t = useTranslations("autoParts.numbers");
  const money = useMoney();
  const { recent, remember } = useRecentLookups("posmic.autoParts.numbers");
  const [typed, setTyped] = useState("");
  const [asked, setAsked] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  // Stock is read for one branch: the only one, or the one chosen beside the field.
  const branches = useBranches();
  const [branch, setBranch] = useState("");
  const found = useAutoPartsRead<Lookup>("/numbers/lookup", { number: asked, locationId: branch || branches[0]?.id }, asked !== null);

  useEffect(() => {
    if (asked && found.data && found.data.results.length > 0) remember(asked);
  }, [asked, found.data, remember]);

  const ask = (number: string) => {
    const clean = number.trim();
    if (clean.length < LEAST_LETTERS) return;
    setTyped(clean);
    setAsked(clean);
  };

  const columns: RecordColumn[] = [
    { key: "part", head: t("heads.part"), icon: Package, width: "minmax(0,1fr)" },
    { key: "matched", head: t("heads.matched"), icon: ScanSearch, width: "13rem" },
    { key: "stock", head: t("heads.stock"), icon: Boxes, width: "7rem", end: true },
    { key: "price", head: t("heads.price"), icon: Coins, width: "8rem", end: true },
  ];

  const matchedText = (result: LookupResult) => {
    const via = result.matched.via;
    if (via === "part_number" && result.matched.partNumber) return t("matchedNumber", { kind: t(`kinds.${result.matched.partNumber.kind}`), number: result.matched.partNumber.number });
    if (via === "barcode") return t("matchedBarcode");
    if (result.matched.id !== result.current.id) return t("matchedOld", { number: found.data?.number ?? "" });
    return t("matchedSku");
  };

  const row = (part: LookupItem, matched: string, alternate: boolean) => {
    const stock = part.stockHere === null ? "" : String(num(part.stockHere));
    return (
      <li key={`${alternate ? "alt" : "now"}${part.id}`} className={RECORD_ROW} data-testid="auto-parts-number-row">
        <RecordLead mark={<IconTile size="sm" icon={<Package />} />}>
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-body font-semibold text-ink">{part.name}</span>
            <PartConditionBadge condition={part.condition} />
          </span>
          <span className="block truncate text-caption font-normal text-ink-3">{[part.sku, part.spec].filter(Boolean).join(" · ")}</span>
          <RecordFold className="line-clamp-2 text-caption">{[matched, stock ? t("inStock", { count: num(part.stockHere) }) : "", money(part.price)].filter(Boolean).join(" · ")}</RecordFold>
        </RecordLead>
        <RecordCell className={alternate ? "text-body text-ink-3" : "text-body text-ink-2"}><span className="truncate">{matched}</span></RecordCell>
        <RecordCell end className="text-body text-ink">{stock}</RecordCell>
        <RecordCell end className="text-body text-ink">{money(part.price)}</RecordCell>
      </li>
    );
  };

  return (
    <section className="space-y-4" data-testid="auto-parts-numbers">
      <PagePrimary>{can.editCatalogue ? <Button variant="secondary" onClick={() => setImporting(true)} data-testid="auto-parts-numbers-import-open"><FileUp aria-hidden />{t("importAction")}</Button> : null}</PagePrimary>
      <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(event) => { event.preventDefault(); ask(typed); }}>
        <Input className="h-12 shrink-0 sm:shrink sm:flex-1 text-body" type="search" autoFocus autoComplete="off" aria-label={t("number")} placeholder={t("placeholder")} value={typed} maxLength={60} onChange={(event) => setTyped(event.target.value)} />
        {branches.length > 1 ? (
          <NativeSelect aria-label={t("branch")} className="h-12 sm:w-48" value={branch || branches[0]?.id || ""} onChange={(event) => setBranch(event.target.value)}>
            {branches.map((each) => <option key={each.id} value={each.id}>{each.name}</option>)}
          </NativeSelect>
        ) : null}
        <Button type="submit" className="h-12 px-6" disabled={typed.trim().length < LEAST_LETTERS}>{t("find")}</Button>
      </form>
      {asked === null ? (
        recent.length > 0 ? (
          <div className="space-y-2" data-testid="auto-parts-numbers-recent">
            <p className="text-small text-ink-2">{t("recent")}</p>
            <ul className="flex flex-wrap gap-2">
              {recent.map((number) => <li key={number}><Button type="button" size="sm" variant="secondary" onClick={() => ask(number)}>{number}</Button></li>)}
            </ul>
          </div>
        ) : (
          <EmptyState kind="empty" icon={<ScanSearch />} title={t("startTitle")} description={t("startText")} />
        )
      ) : found.failure ? (
        <EmptyState kind="error" title={t("failed")} failure={found.failure} onRetry={() => void found.reload()} retryLabel={t("retry")} />
      ) : !found.data ? (
        <RecordList columns={columns} aria-busy="true"><RecordLoading rows={3} face /></RecordList>
      ) : found.data.results.length === 0 ? (
        <EmptyState kind="filtered" title={t("noneTitle", { number: found.data.number })} description={t("noneText")} />
      ) : (
        found.data.results.map((result) => (
          <RecordList key={result.current.id} columns={columns}>
            {result.matched.id !== result.current.id ? (
              <p className="flex items-start gap-2 border-b border-border bg-status-warning-soft px-3 py-2 text-small text-status-warning-ink" data-superseded="">
                <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                <span>{t("replacedBy", { old: result.matched.name, chain: result.chain.map((each) => each.sku ?? each.name).join(" → ") })}</span>
              </p>
            ) : null}
            <RecordRows>
              {row(result.current, matchedText(result), false)}
              {result.alternates.map((each) => row(each, t("alternate"), true))}
            </RecordRows>
            {result.partNumbers.length ? <p className="border-t border-border px-3 py-2 text-caption text-ink-3">{t("numbers", { list: result.partNumbers.map((each) => (each.maker ? `${each.number} (${each.maker})` : each.number)).join(", ") })}</p> : null}
          </RecordList>
        ))
      )}
      {importing ? <NumbersImportDialog onClose={() => setImporting(false)} /> : null}
    </section>
  );
}
