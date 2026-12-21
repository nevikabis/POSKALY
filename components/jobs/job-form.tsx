"use client";

import { useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { Search } from "@/components/icons/i/search";
import { Button } from "@/components/ui/button";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { FormActionBar } from "@/components/common/action-bar";
import { PageHeader } from "@/components/common/page-header";
import { FormLayout, FormSection, SettingsCard } from "@/components/common/form-layout";
import { PageShell } from "@/components/common/page-shell";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useShell } from "@/components/shell/shell-provider";
import { formatCalendarDay } from "@/lib/dates/calendar-day";
import { useRouter } from "@/hooks/use-locale-navigation";
import { describeApiError } from "@/lib/api/client";
import { useCurrency } from "@/providers/currency-provider";
import { createJob, getSettings, lookupItem, type JobSettings, type Priority, type SoldItem } from "./jobs-client";
import { CustomerPicker, StaffSelect, useBranches, type PickedCustomer } from "./job-pickers";
import { formatDay, fromLocalInput, toLocalInput } from "./jobs-format";
import { JobVehicleFields, linkJobVehicle, NO_VEHICLE, useVehiclesOpen, type JobVehicleDraft } from "./job-vehicle";

const ACCESSORIES = ["Charger", "Case", "SIM", "Box"];
const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : `k${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`);

/**
 * SV15 New job (`/jobs/new`), archetype A3 (main 760, side 320, sticky action bar): who, what, the problem, when it is due and a
 * deposit. A sold item found by serial, IMEI or sale fills the product, the sale and the warranty line; a unit under warranty
 * can open today's warranty claim with the job. The due time is prefilled from the priority's service level (Job settings).
 * A deposit is taken on the record straight after the job is made (a receipt kept as the customer's advance, applied at hand
 * over). Photos are added on the record's Photos tab. Needs `jobs.create`.
 */
export function JobForm({ defaultBranchId }: { defaultBranchId: string | null }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const timeZone = useShell()?.timezone ?? "UTC";
  const router = useRouter();
  const { currency } = useCurrency();
  const branches = useBranches();
  const [settings, setSettings] = useState<JobSettings | null>(null);
  const [requestKey] = useState(newKey);
  const [branchId, setBranchId] = useState(defaultBranchId ?? "");
  const [customer, setCustomer] = useState<PickedCustomer | null>(null);
  const [finder, setFinder] = useState("");
  const [found, setFound] = useState<SoldItem[] | null>(null);
  const [sold, setSold] = useState<SoldItem | null>(null);
  const [itemName, setItemName] = useState("");
  const [serial, setSerial] = useState("");
  const [accessories, setAccessories] = useState<string[]>([]);
  const [ownAccessory, setOwnAccessory] = useState("");
  const [condition, setCondition] = useState("");
  const [complaint, setComplaint] = useState("");
  const [priority, setPriority] = useState<Priority>("normal");
  const [dueText, setDueText] = useState("");
  const [dueTouched, setDueTouched] = useState(false);
  const [technician, setTechnician] = useState("");
  const [field, setField] = useState(false);
  const [address, setAddress] = useState("");
  const [deposit, setDeposit] = useState<number | undefined>(undefined);
  const [openClaim, setOpenClaim] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const vehiclesOpen = useVehiclesOpen();
  const customerId = customer?.id ?? null;
  // The vehicle picked is for the customer it was picked for: another customer starts with none.
  const [picked, setPicked] = useState<{ customerId: string | null; draft: JobVehicleDraft }>({ customerId: null, draft: NO_VEHICLE });
  const vehicle = picked.customerId === customerId ? picked.draft : NO_VEHICLE;
  const setVehicle = (draft: JobVehicleDraft) => setPicked({ customerId, draft });
  useEffect(() => {
    getSettings().then(setSettings).catch(() => setSettings(null));
  }, []);
  useEffect(() => {
    if (!branchId && branches[0]) setBranchId(branches[0].id);
  }, [branches, branchId]);

  const hours = settings ? (priority === "urgent" ? settings.urgentHours : priority === "high" ? settings.highHours : settings.normalHours) : null;
  useEffect(() => {
    if (!dueTouched && hours) setDueText(toLocalInput(new Date(Date.now() + hours * 3_600_000).toISOString()));
  }, [hours, dueTouched]);

  const search = async () => {
    if (finder.trim().length < 3) return;
    try {
      setFound((await lookupItem(finder.trim())).items);
    } catch {
      setFound([]);
    }
  };
  const pickSold = (item: SoldItem) => {
    setSold(item);
    setItemName(item.name);
    setSerial(item.serial ?? "");
    setFound(null);
    if (!customer && item.customer.id && item.customer.name) setCustomer({ id: item.customer.id, name: item.customer.name, phone: null });
    setOpenClaim(item.inWarranty && !item.openClaim);
  };
  const toggleAccessory = (name: string) => setAccessories((current) => (current.includes(name) ? current.filter((a) => a !== name) : [...current, name]));
  const addOwn = () => {
    const name = ownAccessory.trim();
    if (name) setAccessories((current) => current.includes(name) ? current : [...current, name]);
    setOwnAccessory("");
  };

  const dueHelp = useMemo(() => (hours && dueText ? tSafe("cg3Jobs.form.dueHelp", "{n} h service level · {when}", { n: hours, when: formatDay(fromLocalInput(dueText), locale) }) : undefined), [hours, dueText, locale, tSafe]);

  const submit = async () => {
    const next: Record<string, string> = {};
    if (!customer) next.customer = tSafe("cg3Jobs.form.errCustomer", "Choose a customer");
    if (!itemName.trim() && !sold) next.item = tSafe("cg3Jobs.form.errItem", "Add the make and model or find a sold item");
    if (!complaint.trim()) next.complaint = tSafe("cg3Jobs.form.errComplaint", "Say what the customer says is wrong");
    if (!branchId) next.branch = tSafe("cg3Jobs.form.errBranch", "Choose the branch");
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    setBusy(true);
    setBanner(null);
    try {
      const job = await createJob(
        {
          locationId: branchId,
          customerId: customer!.id,
          itemName: itemName.trim() || null,
          sold: sold ? { saleId: sold.saleId, saleLineId: sold.saleLineId, productId: sold.productId, variantId: sold.variantId, serial: sold.serial } : null,
          serial: serial.trim() || null,
          accessories,
          condition: condition.trim() || null,
          complaint: complaint.trim(),
          priority,
          dueAt: dueText ? fromLocalInput(dueText) : null,
          technicianId: technician || null,
          isField: field,
          address: field ? address.trim() || null : null,
          openWarrantyClaim: openClaim && !!sold,
        },
        requestKey,
      );
      toast.success(tSafe("cg3Jobs.form.created", "{ref} created", { ref: job.number }));
      // The job stays made when the vehicle link is refused: a toast says so and the record can be opened.
      if (vehiclesOpen && vehicle.vehicleId) {
        try {
          await linkJobVehicle(job.id, vehicle);
        } catch (error) {
          toast.error(describeApiError(error, tSafe("jobVehicle.linkFailed", "The job was saved, but its vehicle was not linked")));
        }
      }
      router.push(`/jobs/${job.id}${deposit && deposit > 0 ? `?deposit=${deposit}` : ""}`);
    } catch (error) {
      setBanner(describeApiError(error, tSafe("cg3Jobs.saveFailed", "Could not save this")));
      setBusy(false);
    }
  };

  const err = (name: string) => (errors[name] ? <p className="text-small text-status-danger-ink" role="alert">{errors[name]}</p> : null);

  return (
    <PageShell data-testid="job-form">
      <PageHeader title={tSafe("cg3Jobs.form.title", "New job")} description={tSafe("cg3Jobs.form.help", "Take an item in: who, what, the problem and when it is due.")} />
      {banner ? (
        <div role="alert" className="flex items-start gap-2 rounded-field border border-status-danger-line bg-status-danger-soft px-3 py-2 text-small text-status-danger-ink">
          <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          {banner}
        </div>
      ) : null}
      <FormLayout
        side={
          <SettingsCard title={tSafe("cg3Jobs.form.warranty", "Warranty")}>
            {sold ? (
              <>
                <p className={`flex items-center gap-2 text-small ${sold.inWarranty ? "text-status-success-ink" : "text-ink-2"}`}>
                  {sold.inWarranty ? <CircleCheck className="size-4" aria-hidden /> : <CircleAlert className="size-4" aria-hidden />}
                  {sold.inWarranty ? tSafe("cg3Jobs.form.underWarranty", "Under warranty until {date}", { date: formatCalendarDay(sold.warrantyUntil, locale) }) : tSafe("cg3Jobs.form.outOfWarranty", "Not under warranty")}
                </p>
                <p className="text-small text-ink-2">{tSafe("cg3Jobs.form.soldOn", "Sold {date} · {sale}", { date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone }).format(new Date(sold.soldAt)), sale: sold.saleNumber })}</p>
                {sold.openClaim ? <p className="text-small text-ink-2">{tSafe("cg3Jobs.form.claimOpen", "Claim {number} is already open", { number: sold.openClaim.number })}</p> : (
                  <div className="flex items-center justify-between gap-3">
                    <Label htmlFor="job-claim" className="text-body">{tSafe("cg3Jobs.form.openClaim", "Open a warranty claim")}</Label>
                    <Switch id="job-claim" checked={openClaim} onCheckedChange={setOpenClaim} />
                  </div>
                )}
              </>
            ) : (
              <p className="text-small text-ink-3">{tSafe("electronics.jobs.warrantyPrompt", "Find a sold item to see its warranty")}</p>
            )}
          </SettingsCard>
        }
        actionBar={
          <FormActionBar
            mode="create"
            saving={busy}
            saveLabel={deposit && deposit > 0 ? tSafe("cg3Jobs.form.createDeposit", "Create job and take deposit") : tSafe("cg3Jobs.form.create", "Create job")}
            cancelLabel={tSafe("cg3Jobs.cancel", "Cancel")}
            onSave={() => void submit()}
            onCancel={() => router.push("/jobs")}
            saveTestId="job-create"
          />
        }
      >
        <FormSection title={tSafe("cg3Jobs.form.customer", "Customer")} fullWidth>
          <CustomerPicker value={customer} onChange={setCustomer} />
          {err("customer")}
          {vehiclesOpen && customerId ? <JobVehicleFields customerId={customerId} value={vehicle} onChange={setVehicle} /> : null}
          {branches.length > 1 ? (
            <div className="space-y-1.5">
              <Label htmlFor="job-branch">{tSafe("cg3Jobs.form.branch", "Branch")}</Label>
              <NativeSelect id="job-branch" value={branchId} onChange={(event) => setBranchId(event.target.value)}>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </NativeSelect>
              {err("branch")}
            </div>
          ) : null}
        </FormSection>

        <FormSection title={tSafe("cg3Jobs.form.item", "Item")} fullWidth>
          <div className="space-y-1.5">
            <Label htmlFor="job-find">{tSafe("cg3Jobs.form.findSold", "Find a sold item")}</Label>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
                <Input id="job-find" className="ps-9" value={finder} onChange={(event) => setFinder(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); void search(); } }} placeholder={tSafe("cg3Jobs.form.findPlaceholder", "Search serial, IMEI or sale")} />
              </div>
              <Button type="button" variant="outline" onClick={search} disabled={finder.trim().length < 3}>
                {tSafe("cg3Jobs.form.find", "Find")}
              </Button>
            </div>
            {found && found.length === 0 ? <p className="text-small text-ink-2">{tSafe("cg3Jobs.form.noSale", "No sale found for this serial")}</p> : null}
            {found && found.length > 0 ? (
              <ul className="divide-y divide-border rounded-field border border-border">
                {found.map((item) => (
                  <li key={item.saleLineId}>
                    <button type="button" className="flex w-full flex-col px-3 py-2 text-start hover:bg-muted" onClick={() => pickSold(item)}>
                      <span className="text-body">{item.name}{item.serial ? ` · ${item.serial}` : ""}</span>
                      <span className="text-small text-ink-2">{item.saleNumber}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="job-item">{tSafe("cg3Jobs.form.makeModel", "Make and model")}</Label>
              <Input id="job-item" value={itemName} onChange={(event) => setItemName(event.target.value)} maxLength={200} />
              {err("item")}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="job-serial">{tSafe("cg3Jobs.form.serial", "Serial or IMEI")}</Label>
              <Input id="job-serial" className="font-mono" value={serial} onChange={(event) => setSerial(event.target.value)} maxLength={120} />
            </div>
          </div>
          <div className="space-y-2">
            <Label>{tSafe("cg3Jobs.form.accessories", "Accessories left")}</Label>
            <div className="flex flex-wrap items-center gap-2">
              {[...ACCESSORIES, ...accessories.filter((a) => !ACCESSORIES.includes(a))].map((name) => (
                <label key={name} className={`cursor-pointer rounded-full border px-3 py-1 text-small focus-within:ring-2 focus-within:ring-primary ${accessories.includes(name) ? "border-primary bg-primary/10 font-medium" : "border-border text-ink-2"}`}>
                  <input type="checkbox" className="sr-only" checked={accessories.includes(name)} onChange={() => toggleAccessory(name)} />
                  {ACCESSORIES.includes(name) ? tSafe(`electronics.jobs.accessories.${name.toLowerCase()}`, name) : name}
                </label>
              ))}
              <Input className="h-8 w-32" value={ownAccessory} onChange={(event) => setOwnAccessory(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addOwn(); } }} placeholder={tSafe("cg3Jobs.form.addOwn", "Add other")} aria-label={tSafe("cg3Jobs.form.addOwn", "Add other")} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="job-condition">{tSafe("cg3Jobs.form.condition", "Condition")}</Label>
            <Textarea id="job-condition" rows={2} value={condition} onChange={(event) => setCondition(event.target.value)} maxLength={2000} />
            <p className="text-small text-ink-2">{tSafe("cg3Jobs.form.photosHelp", "Photos of the item as it came in are added on the job.")}</p>
          </div>
        </FormSection>

        <FormSection title={tSafe("cg3Jobs.form.problem", "Problem")} fullWidth>
          <div className="space-y-1.5">
            <Label htmlFor="job-complaint">{tSafe("cg3Jobs.form.complaint", "What the customer says")}</Label>
            <Textarea id="job-complaint" rows={3} value={complaint} onChange={(event) => setComplaint(event.target.value)} maxLength={2000} />
            {err("complaint")}
          </div>
          <div className="space-y-1.5">
            <Label>{tSafe("cg3Jobs.form.priority", "Priority")}</Label>
            <div role="radiogroup" aria-label={tSafe("cg3Jobs.form.priority", "Priority")} className="inline-flex rounded-field border border-border p-0.5">
              {(["normal", "high", "urgent"] as const).map((level) => (
                <button key={level} type="button" role="radio" aria-checked={priority === level} onClick={() => setPriority(level)} className={`rounded-sm px-4 py-1.5 text-small ${priority === level ? "bg-muted font-medium" : "text-ink-2"}`}>
                  {tSafe(`cg3Jobs.priority.${level}`, level[0]!.toUpperCase() + level.slice(1))}
                </button>
              ))}
            </div>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="job-due">{tSafe("cg3Jobs.form.due", "Due")}</Label>
              <Input id="job-due" type="datetime-local" value={dueText} onChange={(event) => { setDueTouched(true); setDueText(event.target.value); }} />
              {dueHelp ? <p className="text-small text-ink-2">{dueHelp}</p> : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="job-tech">{tSafe("cg3Jobs.form.technician", "Technician")} <span className="text-ink-3">({tSafe("cg3Jobs.optional", "Optional")})</span></Label>
              <StaffSelect id="job-tech" value={technician} onChange={setTechnician} optionalLabel={tSafe("cg3Jobs.unassigned", "Unassigned")} />
            </div>
          </div>
          <div className="flex items-center justify-between gap-3 rounded-field border border-border px-3 py-2">
            <Label htmlFor="job-field" className="text-body">{tSafe("cg3Jobs.form.field", "Work at the customer's place")}</Label>
            <Switch id="job-field" checked={field} onCheckedChange={setField} />
          </div>
          {field ? (
            <div className="space-y-1.5">
              <Label htmlFor="job-address">{tSafe("cg3Jobs.form.address", "Address")}</Label>
              <Textarea id="job-address" rows={2} value={address} onChange={(event) => setAddress(event.target.value)} maxLength={1000} />
              <p className="text-small text-ink-2">{tSafe("cg3Jobs.form.visitLater", "Plan the first visit on the job.")}</p>
            </div>
          ) : null}
        </FormSection>

        <FormSection title={tSafe("cg3Jobs.form.deposit", "Deposit")} fullWidth>
          <div className="max-w-xs space-y-1.5">
            <Label htmlFor="job-deposit">{tSafe("cg3Jobs.form.depositAmount", "Amount")} <span className="text-ink-3">({tSafe("cg3Jobs.optional", "Optional")})</span></Label>
            <CurrencyNumberInput id="job-deposit" currencySymbol={currency.symbol} value={deposit} min={0} onValueChange={setDeposit} />
            <p className="text-small text-ink-2">{tSafe("cg3Jobs.form.depositHelp", "Taken on the job right after you save.")}</p>
          </div>
        </FormSection>
      </FormLayout>
    </PageShell>
  );
}
