"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { IconTile } from "@/components/common/icon-tile";
import { RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, RECORD_ROW, type RecordColumn } from "@/components/common/record-list";
import { DialogFoot, DialogProblem, RowMenu, UnitInput } from "@/components/gym/gym-ui";
import { Calendar } from "@/components/icons/i/calendar";
import { Package } from "@/components/icons/i/package";
import { Undo2 } from "@/components/icons/i/undo-2";
import { User } from "@/components/icons/i/user";
import { Wallet } from "@/components/icons/i/wallet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useDebouncedValue } from "@/lib/auto-parts/use-debounced-value";
import { apiClient, describeApiError } from "@/lib/api/client";
import { apPost, depositMethodsOf, num, type CoreDeposit, type DepositMethod } from "@/lib/auto-parts/auto-parts-api";
import { coreBackOf } from "@/lib/auto-parts/auto-parts-view";
import { useAutoPartsRead } from "@/lib/auto-parts/use-auto-parts-read";
import { useDays } from "@/lib/format/use-days";
import { useMoney } from "@/lib/format/use-money";
import type { AutoPartsCan } from "./auto-parts-page";

/**
 * BT P Auto Parts (D-777): core deposits: the outstanding list (overdue first, what is held), the old part coming back
 * (refund of its units' share, by the way it was taken or another), and the customer keeping it (forfeit now). Settled
 * deposits on request. A deposit is set per part on Vehicles and fitment; it is taken at the till after the sale.
 * POS-107 3D: a list with the held total in its bar; giving the old part back and keeping it are one dialog each.
 */

const STATUSES = ["outstanding", "returned", "forfeited", "all"] as const;
type Status = (typeof STATUSES)[number];
const statusVariant = (status: CoreDeposit["status"]) => (status === "returned" ? "success" : status === "forfeited" ? "warning" : "neutral");

/** `methods`: the shop's tenders (Settings → Tenders); a refund is offered in those only. */
export function CoresSection({ can, methods }: { can: AutoPartsCan; methods?: readonly string[] }) {
  const t = useTranslations("autoParts.cores");
  const money = useMoney();
  const [status, setStatus] = useState<Status>("outstanding");
  const [word, setWord] = useState("");
  const q = useDebouncedValue(word.trim());
  const { data, failure, reload } = useAutoPartsRead<{ deposits: CoreDeposit[]; heldTotal: string; overdue: number }>("/cores", { status, q });
  const rows = data?.deposits ?? null;
  const filtered = status !== "outstanding" || word.trim() !== "";
  const [giving, setGiving] = useState<CoreDeposit | null>(null);
  const [keeping, setKeeping] = useState<CoreDeposit | null>(null);

  const columns: RecordColumn[] = [
    { key: "part", head: t("heads.part"), icon: Package, width: "minmax(0,1fr)" },
    { key: "customer", head: t("heads.customer"), icon: User, width: "10.5rem" },
    { key: "due", head: t("heads.due"), icon: Calendar, width: "9.5rem" },
    { key: "held", head: t("heads.held"), icon: Wallet, width: "7.5rem", end: true },
    { key: "act", head: <span className="sr-only">{t("heads.act")}</span>, width: "12rem" },
  ];
  const clear = () => { setStatus("outstanding"); setWord(""); };
  const showBar = Boolean(data && (rows!.length > 0 || filtered)) || (!data && !failure);
  const total = data && status === "outstanding" ? (
    <span data-testid="auto-parts-cores-held-total">
      {t("heldTotal", { amount: money(data.heldTotal) })}
      {data.overdue > 0 ? <span className="ms-2 text-status-warning-ink">{t("lateCount", { count: data.overdue })}</span> : null}
    </span>
  ) : undefined;

  return (
    <section className="space-y-4" data-testid="auto-parts-cores">
      {showBar ? (
        <FiltersBar onClear={filtered ? clear : undefined} end={total}>
          <SearchField label={t("search")} value={word} onChange={setWord} />
          <NativeSelect aria-label={t("status")} value={status} onChange={(event) => setStatus(event.target.value as Status)}>
            {STATUSES.map((value) => <option key={value} value={value}>{t(`statuses.${value}`)}</option>)}
          </NativeSelect>
        </FiltersBar>
      ) : null}
      {failure ? (
        <EmptyState kind="error" title={t("loadFailed")} failure={failure} onRetry={() => void reload()} retryLabel={t("retry")} />
      ) : rows && rows.length === 0 ? (
        filtered ? (
          <EmptyState kind="filtered" title={t("noneTitle")} primary={<Button variant="secondary" onClick={clear}>{t("clearFilters")}</Button>} />
        ) : (
          <EmptyState kind="empty" icon={<Undo2 />} title={t("emptyTitle")} description={t("emptyText")} />
        )
      ) : (
        <RecordList columns={columns} aria-busy={!rows}>
          {rows ? (
            <RecordRows>
              {rows.map((row) => <CoreRow key={row.id} row={row} can={can} onGive={() => setGiving(row)} onKeep={() => setKeeping(row)} />)}
            </RecordRows>
          ) : <RecordLoading rows={5} />}
        </RecordList>
      )}
      {giving ? <GiveBackDialog deposit={giving} methods={methods} onClose={() => setGiving(null)} onSaved={() => { setGiving(null); void reload(); }} /> : null}
      {keeping ? <KeepDialog deposit={keeping} onClose={() => setKeeping(null)} onSaved={() => { setKeeping(null); void reload(); }} /> : null}
    </section>
  );
}

/** When the old part is due: the day, and under it how late it is (amber) or how long is left. */
function DueCell({ row }: { row: CoreDeposit }) {
  const t = useTranslations("autoParts.cores");
  const days = useDays();
  const left = row.daysLeft ?? 0;
  return (
    <>
      <span className="w-full truncate text-body text-ink">{days.short(row.dueOn)}</span>
      {row.status !== "outstanding" ? null : left < 0 ? (
        <span className="w-full truncate text-caption text-status-warning-ink">{t("late", { count: -left })}</span>
      ) : (
        <span className="w-full truncate text-caption text-ink-3">{left === 0 ? t("dueToday") : t("daysToGo", { count: left })}</span>
      )}
    </>
  );
}

function CoreRow({ row, can, onGive, onKeep }: { row: CoreDeposit; can: AutoPartsCan; onGive: () => void; onKeep: () => void }) {
  const t = useTranslations("autoParts.cores");
  const days = useDays();
  const money = useMoney();
  const late = row.status === "outstanding" && (row.daysLeft ?? 0) < 0;
  const back = num(row.returnedQty);
  const customer = row.customer.name ?? "";
  return (
    <li className={RECORD_ROW} data-testid="auto-parts-core-row">
      <RecordLead className="row-span-2 @3xl/records:row-span-1" mark={<IconTile size="sm" icon={<Package />} />}>
        <span className="block truncate text-body font-semibold text-ink">
          {row.itemName} <span className="font-normal text-ink-3">× {num(row.qty)}</span>
        </span>
        <span className="block truncate text-caption font-normal text-ink-3">
          {t("saleNo", { number: row.saleNumber })}
          {back > 0 ? ` · ${t("back", { count: back })}` : ""}
        </span>
        <RecordFold className="line-clamp-2 text-caption font-normal text-ink-2">
          {[customer, late ? t("late", { count: -(row.daysLeft ?? 0) }) : t("dueOn", { day: days.short(row.dueOn) }), money(row.heldAmount)].filter(Boolean).join(" · ")}
        </RecordFold>
      </RecordLead>
      <RecordCell className="text-body text-ink-2">
        <span className="truncate">{customer}</span>
      </RecordCell>
      <RecordCell className="flex-col items-start justify-center gap-0">
        <DueCell row={row} />
      </RecordCell>
      <RecordCell end className="text-body font-semibold text-ink">{money(row.heldAmount)}</RecordCell>
      <RecordEnd className="row-span-1 self-end @3xl/records:justify-end">
        {row.status === "outstanding" ? (
          can.settleCores ? (
            <>
              <Button size="sm" variant="secondary" className="max-sm:hidden" onClick={onGive}>{t("oldBack")}</Button>
              <RowMenu label={t("actionsFor", { part: row.itemName })} actions={[{ label: t("oldBack"), onSelect: onGive }, { label: t("keep"), onSelect: onKeep }]} />
            </>
          ) : null
        ) : (
          <Badge variant={statusVariant(row.status)} dot>{t(`statuses.${row.status}`)}</Badge>
        )}
      </RecordEnd>
    </li>
  );
}

/** The old part comes back: how many, the way the money goes back and, for cash, the drawer it comes out of. The server settles it and posts it. */
function GiveBackDialog({ deposit, methods: enabled, onClose, onSaved }: { deposit: CoreDeposit; methods?: readonly string[]; onClose: () => void; onSaved: () => void }) {
  const t = useTranslations("autoParts.cores");
  const money = useMoney();
  const cameBy = deposit.method as DepositMethod;
  const methodLabel = useTranslations("autoParts.till.deposit");
  const methods = depositMethodsOf(enabled, cameBy);
  const [method, setMethod] = useState<DepositMethod | undefined>(methods.includes(cameBy) ? cameBy : methods[0]);
  const [qty, setQty] = useState(String(num(deposit.qty) - num(deposit.returnedQty)));
  const [drawerId, setDrawerId] = useState("");
  const [drawers, setDrawers] = useState<Array<{ _id: string; registerName: string; number: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const back = coreBackOf(deposit, Number(qty));
  const tooMany = qty !== "" && Number(qty) > back.left;
  const ready = back.ok && Boolean(method);

  useEffect(() => {
    let active = true;
    void apiClient.get<{ rows: Array<{ _id: string; registerName: string; number: string; status: string; locationId: string }> }>("/api/v1/sales/register-sessions", { query: { status: "open", locationId: deposit.locationId, limit: 100 } })
      .then((result) => { if (active) setDrawers(result.rows.filter((row) => row.status === "open" && row.locationId === deposit.locationId)); })
      .catch(() => { if (active) setDrawers([]); });
    return () => { active = false; };
  }, [deposit.locationId]);

  const save = async () => {
    if (!ready || !method) return;
    setBusy(true);
    setProblem(null);
    try {
      await apPost(`/cores/${deposit.id}/return`, { qty, method, registerSessionId: method === "cash" ? drawerId || null : null });
      toast.success(t("gaveBack", { amount: money(back.amount) }));
      onSaved();
    } catch (error) {
      setProblem(describeApiError(error, t("saveFailed")));
      setBusy(false);
    }
  };

  return (
    <FormDialog
      size="sm"
      testId="auto-parts-core-back"
      title={t("backTitle", { part: deposit.itemName })}
      description={t("backText", { sale: deposit.saleNumber, held: money(deposit.heldAmount) })}
      onClose={onClose}
      footStart={ready ? <span data-testid="auto-parts-core-back-amount" className="font-semibold text-ink">{t("backAmount", { amount: money(back.amount) })}</span> : undefined}
      foot={<DialogFoot formId="auto-parts-core-back-form" cancel={t("cancel")} verb={t("backVerb")} onCancel={onClose} busy={busy} disabled={!ready} />}
    >
      <form id="auto-parts-core-back-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <FormSection>
          <FormField id="auto-parts-core-qty" label={t("qty")} help={t("qtyHelp", { count: back.left })} error={tooMany ? t("atMost", { count: back.left }) : undefined}>
            <UnitInput id="auto-parts-core-qty" className="pe-20" unit={t("ofUnits", { count: back.left })} inputMode="decimal" autoFocus value={qty} onChange={(event) => setQty(event.target.value.replace(/[^\d.]/g, ""))} />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="auto-parts-core-method" label={t("method")}>
              <NativeSelect id="auto-parts-core-method" value={method} onChange={(event) => setMethod(event.target.value as DepositMethod)}>
                {methods.map((value) => <option key={value} value={value}>{methodLabel(`methods.${value}`)}</option>)}
              </NativeSelect>
            </FormField>
            {method === "cash" ? (
              <FormField id="auto-parts-core-drawer" label={t("drawer")}>
                <NativeSelect id="auto-parts-core-drawer" value={drawerId} onChange={(event) => setDrawerId(event.target.value)}>
                  <option value="">{t("cashOnHand")}</option>
                  {drawers.map((drawer) => <option key={drawer._id} value={drawer._id}>{drawer.registerName} · {drawer.number}</option>)}
                </NativeSelect>
              </FormField>
            ) : null}
          </div>
          <DialogProblem>{problem}</DialogProblem>
        </FormSection>
      </form>
    </FormDialog>
  );
}

/** The customer keeps the old part: what is held stays with the business, saying why if wanted. */
function KeepDialog({ deposit, onClose, onSaved }: { deposit: CoreDeposit; onClose: () => void; onSaved: () => void }) {
  const t = useTranslations("autoParts.cores");
  const money = useMoney();
  const days = useDays();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await apPost(`/cores/${deposit.id}/forfeit`, { note: note.trim() || null });
      toast.success(t("kept", { amount: money(deposit.heldAmount) }));
      onSaved();
    } catch (error) {
      setProblem(describeApiError(error, t("saveFailed")));
      setBusy(false);
    }
  };

  return (
    <FormDialog
      size="sm"
      testId="auto-parts-core-keep"
      title={t("keepTitle", { part: deposit.itemName })}
      description={t("keepConfirm", { amount: money(deposit.heldAmount), day: days.short(deposit.dueOn) })}
      onClose={onClose}
      foot={<DialogFoot formId="auto-parts-core-keep-form" cancel={t("cancel")} verb={t("confirmKeep")} onCancel={onClose} busy={busy} />}
    >
      <form id="auto-parts-core-keep-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <FormSection>
          <FormField id="auto-parts-core-note" label={t("keepNote")}>
            <Input id="auto-parts-core-note" maxLength={300} autoFocus value={note} onChange={(event) => setNote(event.target.value)} />
          </FormField>
          <DialogProblem>{problem}</DialogProblem>
        </FormSection>
      </form>
    </FormDialog>
  );
}
