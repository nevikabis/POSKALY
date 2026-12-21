"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { Dumbbell } from "@/components/icons/i/dumbbell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import type { AccessCan, Equipment, Facility } from "@/lib/gym/access-sections";
import { gymGet, gymPost, useBranches } from "@/lib/gym/gym-api";
import { DialogFoot } from "../gym-ui";

interface EquipmentDetail {
  asset: Equipment;
  tickets: { id: string; number: string; status: string; priority: string; title: string; technician: string | null; cost: string; openedAt: string; closedAt: string | null; underWarranty: boolean; warrantyProvider: string | null }[];
  plans: { id: string; title: string; everyDays: number; nextDueDay: string | null; status: string }[];
  available: boolean;
}

/**
 * BT Wave 2 G2 Gym & Club (D-782, 09 "Equipment and maintenance"): the gym's machines (accounting's fixed assets read through
 * Lane S's maintenance) with the facility each stands in, its open tickets, planned service and whether it is down now. A
 * broken machine is reported from the floor (a maintenance ticket that takes it out of use); the ticket is closed with its
 * cost from Inventory → Maintenance.
 */
export function EquipmentSection({ can }: { can: AccessCan }) {
  const t = useTranslations("gym.access.equipment");
  const money = useCurrencyFormatter();
  const branches = useBranches();
  const [filter, setFilter] = useState({ locationId: "", facilityId: "", search: "", downOnly: false });
  const [facilities, setFacilities] = useState<Facility[]>([]);
  const [rows, setRows] = useState<Equipment[]>([]);
  const [detail, setDetail] = useState<EquipmentDetail | null>(null);
  const [report, setReport] = useState<{ assetId: string; title: string; problem: string } | null>(null);
  // D-786: the machine reported, for its warranty line on the floor's form.
  const reported = report ? rows.find((row) => row.id === report.assetId) ?? null : null;
  const canReport = can.facilities || can.gate;

  const load = useCallback(async () => {
    try {
      setRows((await gymGet<{ equipment: Equipment[] }>("/access/equipment", { locationId: filter.locationId || undefined, facilityId: filter.facilityId || undefined, search: filter.search || undefined, downOnly: filter.downOnly ? "true" : undefined })).equipment);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [filter, t]);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    gymGet<{ facilities: Facility[] }>("/access/facilities", { locationId: filter.locationId || undefined })
      .then((result) => setFacilities(result.facilities))
      .catch(() => setFacilities([]));
  }, [filter.locationId]);

  const columns: RecordColumn[] = [
    { key: "machine", head: t("machine"), icon: Dumbbell, width: "minmax(0,1.3fr)" },
    { key: "facility", head: t("facility"), width: "minmax(0,1fr)" },
    { key: "tickets", head: t("tickets"), width: "6rem", end: true },
    { key: "next", head: t("nextService"), width: "9rem" },
    { key: "warranty", head: t("warranty"), width: "minmax(0,1.2fr)" },
    { key: "actions", width: "14rem" },
  ];

  const open = async (assetId: string) => {
    try {
      setDetail(await gymGet<EquipmentDetail>(`/access/equipment/${assetId}`));
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  };

  return (
    <section className="space-y-4" data-testid="gym-access-equipment">
      <FiltersBar>
        <SearchField label={t("search")} value={filter.search} onChange={(value) => setFilter({ ...filter, search: value })} />
        {branches.length > 1 ? (
          <NativeSelect aria-label={t("branch")} value={filter.locationId} onChange={(event) => setFilter({ ...filter, locationId: event.target.value, facilityId: "" })}>
            <option value="">{t("allBranches")}</option>
            {branches.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </NativeSelect>
        ) : null}
        <NativeSelect aria-label={t("facility")} value={filter.facilityId} onChange={(event) => setFilter({ ...filter, facilityId: event.target.value })}>
          <option value="">{t("allFacilities")}</option>
          {facilities.map((facility) => <option key={facility.id} value={facility.id}>{facility.name}</option>)}
        </NativeSelect>
        <div className="flex items-center gap-2">
          <Checkbox id="gym-equipment-down" checked={filter.downOnly} onCheckedChange={(checked) => setFilter({ ...filter, downOnly: checked === true })} />
          <Label htmlFor="gym-equipment-down" className="cursor-pointer text-small font-normal">{t("downOnly")}</Label>
        </div>
      </FiltersBar>

      {rows.length === 0 ? (
        <EmptyState kind="empty" icon={<Dumbbell />} title={t("empty")} />
      ) : (
        <RecordList columns={columns}>
          <RecordRows>
            {rows.map((row) => (
              <li key={row.id}>
                <div className={RECORD_ROW}>
                  <RecordLead>
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate text-body font-semibold text-ink">{row.name}</span>
                      <span className="shrink-0 text-ink-3">{row.number}</span>
                      {row.downNow ? <Badge variant="danger" dot>{t("down")}</Badge> : <Badge variant="success" dot>{t("inUse")}</Badge>}
                    </span>
                    <RecordFold className="truncate text-caption">{row.facilityName ?? t("noFacility")}</RecordFold>
                  </RecordLead>
                  <RecordCell className="text-body text-ink-2">{row.facilityName ?? <span className="text-ink-3">{t("noFacility")}</span>}</RecordCell>
                  <RecordCell end className="text-body text-ink-2">{row.openTickets}</RecordCell>
                  <RecordCell className="text-body text-ink-2">{row.nextDueDay ?? ""}</RecordCell>
                  <RecordCell className="text-body text-ink-2"><WarrantyCell warranty={row.warranty} /></RecordCell>
                  <RecordEnd>
                    <Button size="sm" variant="secondary" onClick={() => void open(row.id)}>{t("history")}</Button>
                    {canReport ? <Button size="sm" variant="secondary" onClick={() => setReport({ assetId: row.id, title: "", problem: "" })}>{t("reportProblem")}</Button> : null}
                  </RecordEnd>
                </div>
              </li>
            ))}
          </RecordRows>
        </RecordList>
      )}

      {report ? (
        <FormDialog size="sm" testId="gym-equipment-report" title={t("reportProblem")} description={reported ? `${reported.name} ${reported.number}` : undefined} onClose={() => setReport(null)} foot={<DialogFoot formId="gym-equipment-report-form" cancel={t("cancel")} verb={t("takeOutOfUse")} onCancel={() => setReport(null)} disabled={!report.title.trim()} />}>
          <form
            id="gym-equipment-report-form"
            onSubmit={async (event) => {
              event.preventDefault();
              try {
                const ticket = await gymPost<{ underWarranty: boolean; warrantyProvider: string | null }>(`/access/equipment/${report.assetId}/report`, { title: report.title.trim(), problem: report.problem.trim() || null, takeDown: true, requestKey: crypto.randomUUID() });
                toast.success(ticket.underWarranty ? t("reportedUnderWarranty", { provider: ticket.warrantyProvider ?? "" }) : t("reported"));
                setReport(null);
                await load();
              } catch (error) {
                toast.error(describeApiError(error, t("saveFailed")));
              }
            }}
          >
            <FormSection>
              {reported?.warranty ? <p className="text-small" data-testid="gym-report-warranty"><WarrantyCell warranty={reported.warranty} /></p> : null}
              <FormField id="gym-equipment-title" label={t("whatIsWrong")}><Input id="gym-equipment-title" autoFocus value={report.title} onChange={(event) => setReport({ ...report, title: event.target.value })} /></FormField>
              <FormField id="gym-equipment-details" label={t("details")}><Input id="gym-equipment-details" value={report.problem} onChange={(event) => setReport({ ...report, problem: event.target.value })} /></FormField>
            </FormSection>
          </form>
        </FormDialog>
      ) : null}

      {detail ? (
        <FormDialog
          testId="gym-equipment-detail"
          title={detail.asset.name}
          badge={detail.available ? <Badge variant="success" dot>{t("inUse")}</Badge> : <Badge variant="danger" dot>{t("down")}</Badge>}
          description={detail.asset.warranty ? <WarrantyCell warranty={detail.asset.warranty} /> : undefined}
          onClose={() => setDetail(null)}
          foot={<Button type="button" variant="secondary" onClick={() => setDetail(null)}>{t("close")}</Button>}
        >
          <FormSection title={t("tickets")}>
            {detail.tickets.length === 0 ? <p className="text-small text-ink-3">{t("noTickets")}</p> : null}
            <ul className="space-y-1 text-small">
              {detail.tickets.map((ticket) => (
                <li key={ticket.id}>
                  {ticket.number} · {ticket.title} · {t(`ticketStatuses.${ticket.status}`)}{ticket.technician ? ` · ${ticket.technician}` : ""} · {money(Number(ticket.cost))} · {ticket.openedAt.slice(0, 10)}
                  {ticket.underWarranty ? <> <Badge variant="info">{t("ticketUnderWarranty", { provider: ticket.warrantyProvider ?? "" })}</Badge></> : null}
                </li>
              ))}
            </ul>
          </FormSection>
          <FormSection title={t("plans")}>
            {detail.plans.length === 0 ? <p className="text-small text-ink-3">{t("noPlans")}</p> : null}
            <ul className="space-y-1 text-small">
              {detail.plans.map((plan) => <li key={plan.id}>{plan.title} · {t("everyDays", { days: plan.everyDays })} · {plan.nextDueDay ?? ""}</li>)}
            </ul>
          </FormSection>
        </FormDialog>
      ) : null}
    </section>
  );
}

/** D-786: a machine's warranty: the provider and its last day, marked while it covers today. */
function WarrantyCell({ warranty }: { warranty: Equipment["warranty"] }) {
  const t = useTranslations("gym.access.equipment");
  if (!warranty) return <span className="text-ink-3">{t("noWarranty")}</span>;
  return (
    <span>
      {warranty.underWarranty ? <Badge variant="info">{t("underWarranty")}</Badge> : <Badge variant="neutral">{t("warrantyEnded")}</Badge>} {t("warrantyUntil", { provider: warranty.provider, day: warranty.endsOn })}
    </span>
  );
}
