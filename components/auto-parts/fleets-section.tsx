"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { IconTile } from "@/components/common/icon-tile";
import { PagePrimary } from "@/components/common/section-page";
import { RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, RECORD_ROW, type RecordColumn } from "@/components/common/record-list";
import { DialogFoot, DialogProblem } from "@/components/gym/gym-ui";
import { Car } from "@/components/icons/i/car";
import { Phone } from "@/components/icons/i/phone";
import { Tag } from "@/components/icons/i/tag";
import { Truck } from "@/components/icons/i/truck";
import { CustomerPicker, type PickedCustomer } from "@/components/jobs/job-pickers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { useDebouncedValue } from "@/lib/auto-parts/use-debounced-value";
import { useOpenByAddress } from "@/hooks/use-open-by-address";
import { describeApiError } from "@/lib/api/client";
import { apPost, type FleetSummary } from "@/lib/auto-parts/auto-parts-api";
import { useAutoPartsRead } from "@/lib/auto-parts/use-auto-parts-read";
import type { AutoPartsCan } from "./auto-parts-page";
import { FleetRecordDialog } from "./fleet-record-dialog";

/**
 * BT P Auto Parts (D-777): fleets. A company customer made a fleet; its vehicles are its customer vehicles (Customers'
 * vehicles adds them with the fleet); a maintenance plan (a task every km and/or days, one vehicle or all); the schedule
 * (overdue, soon, ok); a task recorded as done (its cost, the odometer); the cost per vehicle in a month.
 * POS-107 3D: a list of fleets full width; a row opens the fleet's record (its vehicles, its plans, its cost) in a dialog.
 */
export function FleetsSection({ can }: { can: AutoPartsCan }) {
  const t = useTranslations("autoParts.fleets");
  const [word, setWord] = useState("");
  const q = useDebouncedValue(word.trim().toLowerCase());
  const { data, failure, reload } = useAutoPartsRead<{ fleets: FleetSummary[] }>("/fleets");
  const [adding, setAdding] = useState(false);
  const [opened, setOpened] = useState<FleetSummary | null>(null);
  useOpenByAddress(() => setAdding(true), can.editCustomers);

  const all = data?.fleets ?? null;
  const rows = all && (q ? all.filter((fleet) => [fleet.name, fleet.customer.name, fleet.contactName].some((text) => text?.toLowerCase().includes(q))) : all);
  const hasTrade = Boolean(all?.some((fleet) => fleet.tradeTypeLabel));
  const columns: RecordColumn[] = [
    { key: "fleet", head: t("heads.fleet"), icon: Truck, width: "minmax(0,1fr)" },
    { key: "contact", head: t("heads.contact"), icon: Phone, width: "13rem" },
    ...(hasTrade ? [{ key: "trade", head: t("heads.trade"), icon: Tag, width: "9rem" }] : []),
    { key: "vehicles", head: t("heads.vehicles"), icon: Car, width: "6.5rem", end: true },
  ];
  const searching = word.trim() !== "";

  return (
    <section className="space-y-4" data-testid="auto-parts-fleets">
      <PagePrimary>{can.editCustomers ? <Button onClick={() => setAdding(true)}>{t("add")}</Button> : null}</PagePrimary>
      {all && all.length > 0 ? (
        <FiltersBar onClear={searching ? () => setWord("") : undefined}>
          <SearchField label={t("search")} value={word} onChange={setWord} />
        </FiltersBar>
      ) : null}
      {failure ? (
        <EmptyState kind="error" title={t("loadFailed")} failure={failure} onRetry={() => void reload()} retryLabel={t("retry")} />
      ) : rows && rows.length === 0 ? (
        searching ? (
          <EmptyState kind="filtered" title={t("noneTitle")} primary={<Button variant="secondary" onClick={() => setWord("")}>{t("clearFilters")}</Button>} />
        ) : (
          <EmptyState kind="empty" icon={<Truck />} title={t("emptyTitle")} description={t("emptyText")} primary={can.editCustomers ? <Button onClick={() => setAdding(true)}>{t("add")}</Button> : undefined} />
        )
      ) : (
        <RecordList columns={columns} aria-busy={!rows}>
          {rows ? (
            <RecordRows>
              {rows.map((fleet) => (
                <li key={fleet.id} className={`${RECORD_ROW} relative`} data-testid="auto-parts-fleet-row">
                  <RecordLead className="row-span-2 @3xl/records:row-span-1" mark={<IconTile size="sm" icon={<Truck />} />}>
                    <button type="button" className="block w-full truncate rounded-field text-start text-body font-semibold text-ink outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset" onClick={() => setOpened(fleet)}>{fleet.name}</button>
                    <span className="block truncate text-caption font-normal text-ink-3">{fleet.customer.name}</span>
                    <RecordFold className="truncate text-caption">{[t("vehicles", { count: fleet.vehicleCount }), fleet.contactName, fleet.tradeTypeLabel].filter(Boolean).join(" · ")}</RecordFold>
                  </RecordLead>
                  <RecordCell className="flex-col items-start justify-center gap-0">
                    <span className="w-full truncate text-body text-ink">{fleet.contactName}</span>
                    {fleet.contactPhone ? <span className="w-full truncate text-caption text-ink-3">{fleet.contactPhone}</span> : null}
                  </RecordCell>
                  {hasTrade ? <RecordCell>{fleet.tradeTypeLabel ? <Badge variant="violet">{fleet.tradeTypeLabel}</Badge> : null}</RecordCell> : null}
                  <RecordCell end className="text-body text-ink">{fleet.vehicleCount}</RecordCell>
                  <RecordEnd className="@3xl/records:hidden">
                    <span className="text-body tabular-nums text-ink-2">{t("vehicles", { count: fleet.vehicleCount })}</span>
                  </RecordEnd>
                </li>
              ))}
            </RecordRows>
          ) : <RecordLoading rows={5} />}
        </RecordList>
      )}
      {adding ? <AddFleetDialog onClose={() => setAdding(false)} onSaved={(fleet) => { setAdding(false); void reload(); setOpened(fleet); }} /> : null}
      {opened ? <FleetRecordDialog fleet={opened} can={can} onClose={() => setOpened(null)} onChanged={() => void reload()} /> : null}
    </section>
  );
}

/** A company customer's fleet: who it belongs to and its name. */
function AddFleetDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (fleet: FleetSummary) => void }) {
  const t = useTranslations("autoParts.fleets");
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ready = Boolean(customer && name.trim());

  const save = async () => {
    if (!customer || !ready) return;
    setBusy(true);
    setProblem(null);
    try {
      const fleet = await apPost<FleetSummary>("/fleets", { customerId: customer.id, name: name.trim() });
      toast.success(t("addedToast", { name: name.trim() }));
      onSaved(fleet);
    } catch (error) {
      setProblem(describeApiError(error, t("saveFailed")));
      setBusy(false);
    }
  };

  return (
    <FormDialog size="sm" testId="auto-parts-fleet-add" title={t("addTitle")} description={t("addText")} onClose={onClose} foot={<DialogFoot formId="auto-parts-fleet-add-form" cancel={t("cancel")} verb={t("addVerb")} onCancel={onClose} busy={busy} disabled={!ready} />}>
      <form id="auto-parts-fleet-add-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <FormSection>
          <FormField id="auto-parts-fleet-customer" label={t("customer")}>
            <CustomerPicker inputId="auto-parts-fleet-customer" value={customer} onChange={(picked) => { setCustomer(picked); setName((now) => now || picked?.name || ""); }} />
          </FormField>
          <FormField id="auto-parts-fleet-name" label={t("name")}>
            <Input id="auto-parts-fleet-name" maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />
          </FormField>
          <DialogProblem>{problem}</DialogProblem>
        </FormSection>
      </form>
    </FormDialog>
  );
}
