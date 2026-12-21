"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { PagePrimary } from "@/components/common/section-page";
import { EmptyState } from "@/components/common/empty-state";
import { FilterField, FiltersBar } from "@/components/common/filters-bar";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { UserPlus } from "@/components/icons/i/user-plus";
import type { PickedCustomer } from "@/components/jobs/job-pickers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { gymGet, gymPost, num, todayLocal, useBranches, type GuestPass } from "@/lib/gym/gym-api";
import type { GymCan } from "./gym-page";
import { CustomerField, DialogActions } from "./gym-ui";

/**
 * BT G Gym & Club (D-779, 09 row 5): members' guests. Pick the member (their free guests left this month show), the guest's
 * name and phone, the day and the branch: within the quota the pass is free; beyond it, it is due until the guest product is
 * sold at the till and that sale's id named. The day's list with cancel.
 */

interface Quota {
  planName: string;
  quota: number;
  used: number;
  left: number;
  fee: string | null;
}

export function GuestsSection({ can }: { can: GymCan }) {
  const t = useTranslations("gym.guests");
  const money = useCurrencyFormatter();
  const branches = useBranches();
  const [day, setDay] = useState(todayLocal());
  const [passes, setPasses] = useState<GuestPass[] | null>(null);
  const [host, setHost] = useState<PickedCustomer | null>(null);
  const [quota, setQuota] = useState<Quota | null | undefined>(undefined);
  const [guest, setGuest] = useState({ name: "", phone: "", locationId: "" });
  const [issuing, setIssuing] = useState(false);
  const [paying, setPaying] = useState<{ id: string; saleId: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setPasses((await gymGet<{ passes: GuestPass[] }>("/club/guests", { day })).passes);
    } catch (error) {
      setPasses([]);
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [day, t]);
  useEffect(() => void load(), [load]);

  useEffect(() => {
    setQuota(undefined);
    if (!host) return;
    gymGet<{ quota: Quota | null }>("/club/guests/quota", { hostCustomerId: host.id, day })
      .then((answer) => setQuota(answer.quota))
      .catch(() => setQuota(null));
  }, [host, day]);

  const act = async (run: () => Promise<unknown>) => {
    try {
      await run();
      setPaying(null);
      setIssuing(false);
      await load();
      if (host) setQuota((await gymGet<{ quota: Quota | null }>("/club/guests/quota", { hostCustomerId: host.id, day })).quota);
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const columns: RecordColumn[] = [
    { key: "guest", head: t("guestName"), icon: UserPlus, width: "minmax(0,1.2fr)" },
    { key: "host", head: t("host"), width: "minmax(0,1fr)" },
    { key: "fee", head: t("fee"), width: "9rem", end: true },
    { key: "status", head: t("status"), width: "8rem" },
    { key: "actions", width: "14rem" },
  ];

  return (
    <section className="space-y-3" data-testid="gym-guests">
      <PagePrimary>{can.club ? <Button onClick={() => setIssuing(true)}>{t("issue")}</Button> : null}</PagePrimary>
      <FiltersBar>
        <FilterField id="gym-guests-day" label={t("day")}><DateField id="gym-guests-day" value={day} onChange={setDay} /></FilterField>
      </FiltersBar>

      {passes && passes.length === 0 ? (
        <EmptyState kind="empty" icon={<UserPlus />} title={t("empty")} />
      ) : (
        <RecordList columns={columns} aria-busy={!passes}>
          {passes ? (
            <RecordRows>
              {passes.map((row) => (
                <li key={row.id}>
                  <div className={RECORD_ROW}>
                    <RecordLead>
                      <span className="block truncate text-body font-semibold text-ink">{row.guestName}{row.guestPhone ? <span className="font-normal text-ink-3"> · {row.guestPhone}</span> : null}</span>
                      <RecordFold className="truncate text-caption">{row.host.name} · {t(`statuses.${row.status}`)}</RecordFold>
                    </RecordLead>
                    <RecordCell className="text-body text-ink-2">{row.host.name}</RecordCell>
                    <RecordCell end className="text-body text-ink">{money(num(row.fee))}</RecordCell>
                    <RecordCell><Badge variant={row.status === "due" ? "warning" : undefined}>{t(`statuses.${row.status}`)}</Badge></RecordCell>
                    <RecordEnd>
                      {can.club && row.status === "due" ? <Button size="sm" variant="secondary" onClick={() => setPaying({ id: row.id, saleId: "" })}>{t("pay")}</Button> : null}
                      {can.club && (row.status === "free" || row.status === "due") ? <Button size="sm" variant="quiet" onClick={() => void act(() => gymPost(`/club/guests/${row.id}/cancel`))}>{t("cancel")}</Button> : null}
                    </RecordEnd>
                  </div>
                </li>
              ))}
            </RecordRows>
          ) : <RecordLoading rows={4} />}
        </RecordList>
      )}

      {issuing ? (
        <FormDialog
          size="sm"
          testId="gym-guest-issue"
          title={t("issue")}
          onClose={() => setIssuing(false)}
          foot={
            <DialogActions
              cancel={t("cancel")}
              verb={t("issue")}
              onCancel={() => setIssuing(false)}
              disabled={!host || !guest.name.trim() || quota === null}
              onConfirm={() =>
                void act(async () => {
                  await gymPost("/club/guests", { hostCustomerId: host!.id, guestName: guest.name, guestPhone: guest.phone.trim() || null, visitOn: day, locationId: guest.locationId || branches[0]?.id });
                  setGuest({ ...guest, name: "", phone: "" });
                })
              }
            />
          }
        >
          <FormSection>
            <CustomerField value={host} onChange={setHost} />
            {host && quota === null ? <p className="text-small text-status-danger-ink">{t("notMember")}</p> : null}
            {quota ? <p className="text-small text-ink-2">{t("quotaLine", { plan: quota.planName, left: quota.left, quota: quota.quota, fee: quota.fee === null ? "—" : money(num(quota.fee)) })}</p> : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="gym-guest-name" label={t("guestName")}><Input id="gym-guest-name" value={guest.name} onChange={(event) => setGuest({ ...guest, name: event.target.value })} /></FormField>
              <FormField id="gym-guest-phone" label={t("guestPhone")}><Input id="gym-guest-phone" value={guest.phone} onChange={(event) => setGuest({ ...guest, phone: event.target.value })} /></FormField>
              {branches.length > 1 ? (
                <FormField id="gym-guest-branch" label={t("branch")} className="sm:col-span-2">
                  <NativeSelect id="gym-guest-branch" value={guest.locationId || branches[0]?.id || ""} onChange={(event) => setGuest({ ...guest, locationId: event.target.value })}>
                    {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                  </NativeSelect>
                </FormField>
              ) : null}
            </div>
          </FormSection>
        </FormDialog>
      ) : null}

      {paying ? (
        <FormDialog
          size="sm"
          testId="gym-guest-pay"
          title={t("pay")}
          onClose={() => setPaying(null)}
          foot={<DialogActions cancel={t("cancel")} verb={t("paid")} onCancel={() => setPaying(null)} disabled={!/^[0-9a-f]{24}$/i.test(paying.saleId)} onConfirm={() => void act(() => gymPost(`/club/guests/${paying.id}/pay`, { saleId: paying.saleId }))} />}
        >
          <FormSection>
            <FormField id="gym-guest-sale" label={t("saleId")}><Input id="gym-guest-sale" autoFocus value={paying.saleId} onChange={(event) => setPaying({ ...paying, saleId: event.target.value.trim() })} /></FormField>
          </FormSection>
        </FormDialog>
      ) : null}
    </section>
  );
}
