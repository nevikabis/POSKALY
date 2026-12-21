"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import type { PickedCustomer } from "@/components/jobs/job-pickers";
import { PagePrimary } from "@/components/common/section-page";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar } from "@/components/common/filters-bar";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { KeyRound } from "@/components/icons/i/key-round";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import type { AccessCan, Locker } from "@/lib/gym/access-sections";
import { gymGet, gymPost, gymPut, numOrNull, useBranches, useGymPayWays } from "@/lib/gym/gym-api";
import { useRouter } from "@/hooks/use-locale-navigation";
import { tillLinkFor } from "@/lib/pos/till-handoff-link";
import { CustomerField, DialogFoot, RowMenu } from "../gym-ui";

/**
 * BT Wave 2 G2 Gym & Club (D-782): lockers by branch: free, taken (by whom, until when, key no. or code, the deposit held) or
 * out of order. Give one to a member (to a day) or a day user (a customer or a name) with a key or a code and, with
 * `gym.money`, a security deposit (D-779's deposits); take it back, refunding the deposit with it. Add lockers as a run
 * (B-1 … B-40) with `gym.facilities`.
 */
export function LockersSection({ can }: { can: AccessCan }) {
  const t = useTranslations("gym.access.lockers");
  const tc = useTranslations("gym.common");
  const money = useCurrencyFormatter();
  const branches = useBranches();
  const router = useRouter();
  const tTender = useTranslations("pos.tenders");
  // Gym & Club fixes (B11, F23): a locker's deposit is paid by any money tender the shop has on.
  const payWays = useGymPayWays();
  const [locationId, setLocationId] = useState("");
  const [state, setState] = useState("");
  const [rows, setRows] = useState<Locker[]>([]);
  const [addingRun, setAddingRun] = useState(false);
  const [run, setRun] = useState({ prefix: "", from: "1", to: "20", lock: "key" });
  const [giving, setGiving] = useState<{ locker: Locker; holder: "member" | "day"; customer: PickedCustomer | null; dayName: string; untilOn: string; keyNo: string; code: string; amount: string; method: string } | null>(null);
  const branch = locationId || branches[0]?.id || "";

  const load = useCallback(async () => {
    if (!branch) return;
    try {
      setRows((await gymGet<{ lockers: Locker[] }>("/access/lockers", { locationId: branch, state: state || undefined })).lockers);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [branch, state, t]);
  useEffect(() => void load(), [load]);

  const columns: RecordColumn[] = [
    { key: "number", head: t("number"), icon: KeyRound, width: "minmax(0,1fr)" },
    { key: "holder", head: t("holder"), width: "minmax(0,1.4fr)" },
    { key: "until", head: t("until"), width: "10rem" },
    { key: "deposit", head: t("deposit"), width: "9rem", end: true },
    { key: "more", width: "12rem" },
  ];
  const holderText = (row: Locker) => (row.current ? `${row.current.customer?.name ?? row.current.dayName ?? ""}${row.current.keyNo ? ` · ${t("key")} ${row.current.keyNo}` : ""}${row.current.code ? ` · ${t("code")} ${row.current.code}` : ""}` : t("free"));

  const act = async (work: () => Promise<unknown>) => {
    try {
      await work();
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  return (
    <section className="space-y-4" data-testid="gym-access-lockers">
      <PagePrimary>{can.facilities ? <Button onClick={() => setAddingRun(true)}>{t("addRun")}</Button> : null}</PagePrimary>
      <FiltersBar>
        {branches.length > 1 ? (
          <NativeSelect aria-label={t("branch")} value={branch} onChange={(event) => setLocationId(event.target.value)}>
            {branches.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </NativeSelect>
        ) : null}
        <NativeSelect aria-label={t("state")} value={state} onChange={(event) => setState(event.target.value)}>
          <option value="">{t("all")}</option>
          <option value="free">{t("free")}</option>
          <option value="taken">{t("taken")}</option>
          <option value="out_of_order">{t("outOfOrder")}</option>
        </NativeSelect>
      </FiltersBar>

      {rows.length === 0 ? (
        <EmptyState kind={state ? "filtered" : "empty"} icon={<KeyRound />} title={t("empty")} />
      ) : (
        <RecordList columns={columns}>
          <RecordRows>
            {rows.map((row) => (
              <li key={row.id}>
                <div className={RECORD_ROW}>
                  <RecordLead>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-body font-semibold text-ink">{row.number}</span>
                      <span className="shrink-0 text-ink-3">· {t(`locks.${row.lock}`)}</span>
                      {row.status === "out_of_order" ? <Badge variant="warning" dot>{t("outOfOrder")}</Badge> : null}
                    </span>
                    <RecordFold className="truncate text-caption">{holderText(row)}</RecordFold>
                  </RecordLead>
                  <RecordCell className={row.current ? "text-body text-ink" : "text-body text-ink-3"}>{holderText(row)}</RecordCell>
                  <RecordCell className="text-body text-ink-2">{row.current?.untilOn ?? ""} {row.current?.overdue ? <Badge variant="danger" dot>{t("overdue")}</Badge> : null}</RecordCell>
                  <RecordCell end className="text-body text-ink-2">{row.current?.deposit ? `${money(Number(row.current.deposit.amount))} · ${row.current.deposit.status}` : ""}</RecordCell>
                  <RecordEnd>
                    {can.lockers && !row.current && row.status === "available" ? (
                      <Button size="sm" onClick={() => setGiving({ locker: row, holder: "member", customer: null, dayName: "", untilOn: "", keyNo: "", code: "", amount: "", method: payWays[0] ?? "cash" })}>{t("give")}</Button>
                    ) : null}
                    <RowMenu
                      label={tc("actionsFor", { name: row.number })}
                      actions={[
                        // Gym & Club fixes (F23): the locker's rent is sold at the till, the holder attached.
                        row.current?.customer ? { label: t("sellRent"), onSelect: () => router.push(tillLinkFor({ customerId: row.current!.customer!.id })) } : null,
                        can.lockers && row.current ? { label: t("takeBack"), onSelect: () => void act(() => gymPost(`/access/locker-assignments/${row.current!.id}/release`, { refundDeposit: Boolean(row.current!.deposit && can.money) })) } : null,
                        can.facilities && !row.current ? { label: row.status === "out_of_order" ? t("backInUse") : t("markOutOfOrder"), onSelect: () => void act(() => gymPut(`/access/lockers/${row.id}`, { status: row.status === "out_of_order" ? "available" : "out_of_order" })) } : null,
                      ]}
                    />
                  </RecordEnd>
                </div>
              </li>
            ))}
          </RecordRows>
        </RecordList>
      )}

      {addingRun ? (
        <FormDialog size="sm" testId="gym-locker-run" title={t("addRun")} onClose={() => setAddingRun(false)} foot={<DialogFoot formId="gym-locker-run-form" cancel={t("cancel")} verb={t("addRun")} onCancel={() => setAddingRun(false)} disabled={!branch} />}>
          <form
            id="gym-locker-run-form"
            onSubmit={(event) => {
              event.preventDefault();
              void act(async () => {
                await gymPost("/access/lockers", { locationId: branch, prefix: run.prefix || null, from: Number(run.from), to: Number(run.to), lock: run.lock });
                setAddingRun(false);
              });
            }}
          >
            <FormSection>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField id="gym-locker-prefix" label={t("prefix")} className="sm:col-span-2"><Input id="gym-locker-prefix" value={run.prefix} onChange={(event) => setRun({ ...run, prefix: event.target.value })} /></FormField>
                <FormField id="gym-locker-from" label={t("from")}><Input id="gym-locker-from" type="number" min={0} value={run.from} onChange={(event) => setRun({ ...run, from: event.target.value })} /></FormField>
                <FormField id="gym-locker-to" label={t("to")}><Input id="gym-locker-to" type="number" min={0} value={run.to} onChange={(event) => setRun({ ...run, to: event.target.value })} /></FormField>
                <FormField id="gym-locker-lock" label={t("lock")}>
                  <NativeSelect id="gym-locker-lock" value={run.lock} onChange={(event) => setRun({ ...run, lock: event.target.value })}>
                    {(["key", "code", "card"] as const).map((lock) => <option key={lock} value={lock}>{t(`locks.${lock}`)}</option>)}
                  </NativeSelect>
                </FormField>
              </div>
            </FormSection>
          </form>
        </FormDialog>
      ) : null}

      {giving ? (
        <FormDialog size="sm" testId="gym-locker-give" title={t("giveLocker", { number: giving.locker.number })} onClose={() => setGiving(null)} foot={<DialogFoot formId="gym-locker-give-form" cancel={t("cancel")} verb={t("give")} onCancel={() => setGiving(null)} disabled={giving.holder === "member" ? !giving.customer : !giving.customer && !giving.dayName.trim()} />}>
          <form
            id="gym-locker-give-form"
            onSubmit={(event) => {
              event.preventDefault();
              void act(async () => {
                const amount = numOrNull(giving.amount);
                await gymPost(`/access/lockers/${giving.locker.id}/assign`, {
                  holder: giving.holder,
                  customerId: giving.customer?.id ?? null,
                  dayName: giving.dayName.trim() || null,
                  untilOn: giving.holder === "member" && giving.untilOn ? giving.untilOn : null,
                  keyNo: giving.keyNo.trim() || null,
                  code: giving.code.trim() || null,
                  deposit: amount && amount > 0 && giving.customer ? { amount, method: giving.method } : null,
                  requestKey: crypto.randomUUID(),
                });
                setGiving(null);
              });
            }}
          >
            <FormSection>
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField id="gym-locker-holder" label={t("holder")}>
                  <NativeSelect id="gym-locker-holder" value={giving.holder} onChange={(event) => setGiving({ ...giving, holder: event.target.value as "member" | "day" })}>
                    <option value="member">{t("holders.member")}</option>
                    <option value="day">{t("holders.day")}</option>
                  </NativeSelect>
                </FormField>
                {giving.holder === "member" ? (
                  <FormField id="gym-locker-until" label={t("until")}><DateField id="gym-locker-until" clearable value={giving.untilOn} onChange={(value) => setGiving({ ...giving, untilOn: value })} /></FormField>
                ) : null}
                <CustomerField className="space-y-1.5 sm:col-span-2" value={giving.customer} onChange={(customer) => setGiving({ ...giving, customer })} />
                {giving.holder === "day" && !giving.customer ? (
                  <FormField id="gym-locker-day-name" label={t("dayName")} className="sm:col-span-2"><Input id="gym-locker-day-name" value={giving.dayName} onChange={(event) => setGiving({ ...giving, dayName: event.target.value })} /></FormField>
                ) : null}
                <FormField id="gym-locker-key" label={t("key")}><Input id="gym-locker-key" value={giving.keyNo} onChange={(event) => setGiving({ ...giving, keyNo: event.target.value })} /></FormField>
                <FormField id="gym-locker-code" label={t("code")}><Input id="gym-locker-code" value={giving.code} onChange={(event) => setGiving({ ...giving, code: event.target.value })} /></FormField>
                {can.money && giving.customer ? (
                  <>
                    <FormField id="gym-locker-deposit" label={t("depositAmount")}><Input id="gym-locker-deposit" type="number" min={0} value={giving.amount} onChange={(event) => setGiving({ ...giving, amount: event.target.value })} /></FormField>
                    <FormField id="gym-locker-method" label={t("method")}>
                      <NativeSelect id="gym-locker-method" value={giving.method} onChange={(event) => setGiving({ ...giving, method: event.target.value })}>
                        {payWays.map((method) => <option key={method} value={method}>{tTender.has(method) ? tTender(method) : method}</option>)}
                      </NativeSelect>
                    </FormField>
                  </>
                ) : null}
              </div>
            </FormSection>
          </form>
        </FormDialog>
      ) : null}
    </section>
  );
}
