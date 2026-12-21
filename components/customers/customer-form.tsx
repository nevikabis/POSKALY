"use client";

import { useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { FormActionBar } from "@/components/common/action-bar";
import { AdminFormStickyHeader } from "@/components/common/admin-form-sticky-header";
import { FormSection } from "@/components/common/form-layout";
import { AddressFields, addressBody, addressValueOf, type AddressValue } from "@/components/parties/address-fields";
import { TagsInput } from "@/components/parties/tags-input";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useCurrency } from "@/providers/currency-provider";
import { ApiClientError, apiClient, describeApiError, isKeptRefusal } from "@/lib/api/client";
import { MAX_PAYMENT_TERMS_DAYS, NOTE_BODY_MAX, formatPartyPhone } from "@/lib/parties/contact";
import { DUE_REMINDERS_NOTE_MAX } from "@/lib/customers/customer-schemas";
import type { CustomerDetail, CustomerGroupRow } from "@/lib/customers/customer-types";
import { isSameNameHold, type SameNameMatch } from "@/lib/customers/customer-duplicates";
import { BirthdayLanguageFields, birthdayBody, birthdayLanguageValueOf, type BirthdayLanguageValue } from "./marketing-card";
// The salon client card (a business with appointments).
import { SalonDetailsCard, salonBody, salonEmpty, salonValueOf, type SalonValue } from "./salon-details-card";
// Clinic port C (posmic CLN-C, D-943): a clinic's patient card, in place of the salon card.
import { PatientDetailsCard, patientBody, patientEmpty, patientValueOf, type PatientValue } from "./patient-details-card";
import { useShell } from "@/components/shell/shell-provider";

const NO_GROUP = "none";

interface FormValues {
  name: string;
  phone: string;
  email: string;
  company: string;
  taxId: string;
  groupId: string;
  tags: string[];
  address: AddressValue;
  creditLimit: number;
  paymentTermsDays: number;
  taxExempt: boolean;
  /** G19: their certificate's number; G7: its last day ("" for none). */
  taxExemptReference: string;
  taxExemptUntil: string;
  /** CRM 2 P25: no automatic due reminder; ticking it asks why (`dueRemindersNote`). */
  dueRemindersOff: boolean;
  dueRemindersNote: string;
  note: string;
  /**
   * §4.2: "agrees to offers" by SMS / email. A new customer: ticked as they
   * agreed. An edit: only for a new number or address, whose owner never
   * agreed (the Marketing card changes it otherwise).
   */
  smsConsent: boolean;
  emailConsent: boolean;
  /** A new customer's birthday and language (the Marketing card keeps them after). */
  marketing: BirthdayLanguageValue;
  /** The salon card; sent only where the appointments module is on. */
  salon: SalonValue;
  /** Clinic port C: the patient card; sent only in a clinic (feature `clinic.records`). */
  patient: PatientValue;
}

function valuesOf(customer: CustomerDetail | null): FormValues {
  return {
    name: customer?.name ?? "",
    phone: customer?.phone ?? "",
    email: customer?.email ?? "",
    company: customer?.company ?? "",
    taxId: customer?.taxId ?? "",
    groupId: customer?.groupId ?? NO_GROUP,
    tags: customer?.tags ?? [],
    address: addressValueOf(customer?.address),
    creditLimit: customer?.creditLimit ?? 0,
    paymentTermsDays: customer?.paymentTermsDays ?? 0,
    taxExempt: customer?.taxExempt ?? false,
    taxExemptReference: customer?.taxExemptReference ?? "",
    taxExemptUntil: customer?.taxExemptUntil ?? "",
    dueRemindersOff: customer?.dueRemindersOff ?? false,
    dueRemindersNote: "",
    note: "",
    smsConsent: false,
    emailConsent: false,
    marketing: birthdayLanguageValueOf(null, null),
    salon: salonValueOf(customer),
    patient: patientValueOf(customer),
  };
}

/** A consent tick under a phone or email field. */
function ConsentTick({
  id,
  checked,
  disabled,
  label,
  hint,
  onChange,
}: {
  id: string;
  checked: boolean;
  disabled: boolean;
  label: string;
  hint?: string;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-start gap-2">
      <Checkbox id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} className="mt-0.5" />
      <div className="space-y-0.5">
        <Label htmlFor={id} className="text-sm font-normal">
          {label}
        </Label>
        {hint ? <p className="text-muted-foreground text-xs">{hint}</p> : null}
      </div>
    </div>
  );
}

/**
 * A customer's details (main-app's customer form, on the ERP's customer):
 * who they are, how to reach them, their group and tags, their address, and
 * — for someone holding `customers.manage_credit` — their credit limit and
 * tax exemption. Adds a customer, or edits one on their page.
 *
 * A phone or an email another customer has is refused by the server with who
 * has it; the form then offers to open that customer instead.
 */
export function CustomerForm({
  customer,
  groups,
  canManageCredit,
  readOnly = false,
  onSaved,
  branches = [],
  defaultLocationId = null,
  languages = [],
  defaultLanguage = null,
}: {
  /** Null: a new customer. */
  customer: CustomerDetail | null;
  groups: CustomerGroupRow[];
  canManageCredit: boolean;
  readOnly?: boolean;
  onSaved?: (customer: CustomerDetail) => void;
  /** A new customer: the branches the viewer may add them at. */
  branches?: Array<{ id: string; name: string }>;
  /** A new customer: the branch picked until the viewer picks another. */
  defaultLocationId?: string | null;
  /** A new customer: the languages their messages may go out in (P5), the business's default first. */
  languages?: string[];
  defaultLanguage?: string | null;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const { currency } = useCurrency();
  const [values, setValues] = useState<FormValues>(() => valuesOf(customer));
  const [initialValues] = useState<FormValues>(() => valuesOf(customer));
  const [saving, setSaving] = useState(false);
  const [taken, setTaken] = useState<{ customerId: string; customerName: string; field: string } | null>(null);
  const [sameName, setSameName] = useState<SameNameMatch[] | null>(null);
  const [pickedLocationId, setPickedLocationId] = useState<string | null>(null);
  // One key per customer being added: a retry after a lost answer is answered
  // with the customer the first try made, never a second one.
  const [requestKey, setRequestKey] = useState(() => `customer-${crypto.randomUUID()}`);
  const isNew = customer === null;
  // "Salon details" for a business with the appointments module.
  const shellFeatures = useShell()?.features;
  const appointmentsOn = shellFeatures?.includes("appointments.booking") === true;
  // Clinic port C (posmic CLN-C, D-943): a clinic (its type-only feature `clinic.records`) gets "Patient details" instead (date
  // of birth or age, sex, blood group, allergies, conditions, emergency contact); a Salon & Spa keeps the salon card.
  const isClinic = shellFeatures?.includes("clinic.records") === true;
  const patientMoved = isClinic && (isNew ? !patientEmpty(values.patient) : JSON.stringify(values.patient) !== JSON.stringify(patientValueOf(customer)));
  const salonMoved = appointmentsOn && !isClinic && (isNew ? !salonEmpty(values.salon) : JSON.stringify(values.salon) !== JSON.stringify(salonValueOf(customer)));
  // CRM 2 P25: the tick moved by this edit (a new customer owes nothing yet).
  const dueRemindersMoved = !isNew && values.dueRemindersOff !== (customer?.dueRemindersOff ?? false);
  // An edit's new number or address: its consent starts again unless ticked here.
  const phoneChanged = !isNew && values.phone.trim() !== (customer?.phone ?? "");
  const emailChanged = !isNew && values.email.trim().toLowerCase() !== (customer?.email ?? "").toLowerCase();
  // Until the viewer picks one: the server's default when they may add there,
  // else their first branch.
  const locationId =
    pickedLocationId ??
    (defaultLocationId && branches.some((branch) => branch.id === defaultLocationId) ? defaultLocationId : (branches[0]?.id ?? null));

  const set = <K extends keyof FormValues>(key: K, value: FormValues[K]) => {
    // Another name: the customers held for the old one no longer apply.
    if (key === "name") setSameName(null);
    setValues((current) => ({ ...current, [key]: value }));
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void save(false);
  };

  // `confirmSameName`: "Add anyway" after a same-name hold. The hold is a
  // refusal kept for its key, so the key was already renewed (below) and the
  // resend goes through as a new request.
  const save = async (confirmSameName: boolean) => {
    if (readOnly || !values.name.trim()) return;
    const birthday = isNew ? birthdayBody(values.marketing) : null;
    if (birthday && "problem" in birthday) {
      toast.error(tSafe(birthday.problem.key, birthday.problem.words));
      return;
    }
    if (dueRemindersMoved && values.dueRemindersOff && !values.dueRemindersNote.trim()) {
      toast.error(tSafe("customers.dueReminders.noteRequired", "Say why this customer gets no due reminders"));
      return;
    }
    setSaving(true);
    setTaken(null);
    setSameName(null);
    const body = {
      name: values.name.trim(),
      phone: values.phone.trim(),
      email: values.email.trim(),
      company: values.company.trim(),
      taxId: values.taxId.trim(),
      groupId: values.groupId === NO_GROUP ? null : values.groupId,
      tags: values.tags,
      address: addressBody(values.address),
      ...(canManageCredit
        ? {
            creditLimit: values.creditLimit,
            paymentTermsDays: values.paymentTermsDays,
            taxExempt: values.taxExempt,
            // G19/G7: both optional; cleared with the exemption.
            taxExemptReference: values.taxExempt ? values.taxExemptReference.trim() : "",
            taxExemptUntil: values.taxExempt && values.taxExemptUntil ? values.taxExemptUntil : null,
          }
        : {}),
      ...(dueRemindersMoved
        ? { dueRemindersOff: values.dueRemindersOff, ...(values.dueRemindersNote.trim() ? { dueRemindersNote: values.dueRemindersNote.trim() } : {}) }
        : {}),
      // §4.2: a tick counts only with the number or the address it is for.
      ...((isNew || phoneChanged) && values.smsConsent && values.phone.trim() ? { smsConsent: "subscribed" } : {}),
      ...((isNew || emailChanged) && values.emailConsent && values.email.trim() ? { emailConsent: "subscribed" } : {}),
      ...(birthday && "birthday" in birthday && birthday.birthday ? { birthday: birthday.birthday } : {}),
      ...(isNew && values.marketing.language ? { language: values.marketing.language } : {}),
      // The salon card, whole, when it was filled in (new) or changed (edit).
      ...(salonMoved ? { profile: salonBody(values.salon) } : {}),
      // Clinic port C: the patient card's keys, whole, when filled in (new) or changed (edit); a salon key on the profile stays.
      ...(patientMoved ? { profile: patientBody(values.patient) } : {}),
      ...(isNew && values.note.trim() ? { note: values.note.trim() } : {}),
      ...(isNew && locationId ? { locationId } : {}),
      ...(isNew && confirmSameName ? { confirmSameName: true } : {}),
    };
    try {
      if (isNew) {
        const { customer: created } = await apiClient.post<{ customer: CustomerDetail }>("/api/customers", body, {
          headers: { "Idempotency-Key": requestKey },
        });
        toast.success(tSafe("customers.form.created", "{name} was added", { name: created.name }));
        router.push(`/customers/${created.id}`);
      } else {
        const { customer: updated } = await apiClient.patch<{ customer: CustomerDetail }>(`/api/customers/${customer.id}`, body);
        setValues(valuesOf(updated));
        toast.success(tSafe("customers.form.saved", "Changes saved"));
        onSaved?.(updated);
      }
    } catch (error) {
      // A refusal the server keeps for its key: the corrected form is sent as a new request.
      if (isNew && isKeptRefusal(error)) setRequestKey(`customer-${crypto.randomUUID()}`);
      if (isNew && error instanceof ApiClientError && error.status === 409 && isSameNameHold(error.details)) {
        // Not an error: who they might be, and the choice to add anyway.
        setSameName(error.details.matches);
        return;
      }
      if (error instanceof ApiClientError && error.status === 409 && typeof error.details?.customerId === "string") {
        setTaken({
          customerId: error.details.customerId,
          customerName: String(error.details.customerName ?? ""),
          field: String(error.details.field ?? ""),
        });
      }
      toast.error(describeApiError(error, tSafe("customers.form.saveFailed", "The customer was not saved")));
    } finally {
      setSaving(false);
    }
  };

  const disabled = readOnly || saving;
  // The save bar of an edit shows once something differs from what was loaded (the Profile tab remounts the form on each save).
  const dirty = JSON.stringify(values) !== JSON.stringify(initialValues);
  const discard = () => {
    setValues(initialValues);
    setTaken(null);
    setSameName(null);
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-4" data-testid="customer-form">
      {isNew ? (
        <AdminFormStickyHeader
          title={tSafe("customers.form.newTitle", "Add customer")}
          description={tSafe("customers.form.newDescription", "A name and a phone number are enough to start.")}
        />
      ) : null}

      {taken ? (
        <div className="border-status-danger-line bg-status-danger-soft rounded-lg border p-3 text-sm" role="alert">
          {taken.field === "email"
            ? tSafe("customers.form.emailTaken", "{name} already has this email.", { name: taken.customerName })
            : tSafe("customers.form.phoneTaken", "{name} already has this phone number.", { name: taken.customerName })}{" "}
          <Link href={`/customers/${taken.customerId}`} className="text-action-ink font-medium underline-offset-4 hover:underline">
            {tSafe("customers.form.openExisting", "Open {name}", { name: taken.customerName })}
          </Link>
        </div>
      ) : null}

      {sameName && sameName.length > 0 ? (
        <div className="rounded-lg border border-status-warning/40 bg-status-warning/5 p-3 text-sm" role="alert" data-testid="customer-same-name">
          <p className="font-medium">
            {sameName.length === 1
              ? tSafe("customers.form.sameNameOne", "A customer with this name already exists. Is it the same person?")
              : tSafe("customers.form.sameNameMany", "{count} customers with this name already exist. Is it one of them?", {
                  count: sameName.length,
                })}
          </p>
          <ul className="mt-2 space-y-1.5">
            {sameName.map((match) => (
              <li key={match.id} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0">
                  <span className="font-medium">{match.name}</span>
                  {!match.isActive ? (
                    <span className="text-muted-foreground"> · {tSafe("customers.status.archived", "Archived")}</span>
                  ) : null}
                  <span className="text-muted-foreground block truncate text-xs">
                    {[formatPartyPhone(match.phone), match.email, match.company].filter(Boolean).join(" · ") ||
                      tSafe("customers.form.sameNameNoContact", "No phone or email")}
                  </span>
                </span>
                <Link href={`/customers/${match.id}`} className="text-action-ink shrink-0 font-medium underline-offset-4 hover:underline">
                  {tSafe("customers.open", "Open")}
                </Link>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" disabled={saving} onClick={() => void save(true)} data-testid="customer-add-anyway">
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {tSafe("customers.form.addAnyway", "Add anyway")}
            </Button>
            <span className="text-muted-foreground text-xs">
              {tSafe("customers.form.sameNameHint", "Two records of one person can be merged later from the customer's page.")}
            </span>
          </div>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Who they are and where: what most customers need. */}
        <div className="grid content-start gap-4">
          <FormSection title={tSafe("customers.form.contact", "Contact")} description={tSafe("customers.form.contactHint", "A phone number or an email belongs to one customer only.")} fullWidth>
              <div className="space-y-2">
                <Label htmlFor="customer-name">{tSafe("customers.fields.name", "Name")}</Label>
                <Input id="customer-name" value={values.name} maxLength={120} disabled={disabled} required onChange={(event) => set("name", event.target.value)} />
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="customer-phone">{tSafe("customers.fields.phone", "Phone")}</Label>
                  <Input
                    id="customer-phone"
                    type="tel"
                    inputMode="tel"
                    value={values.phone}
                    maxLength={40}
                    disabled={disabled}
                    onChange={(event) => set("phone", event.target.value)}
                  />
                  {(isNew || phoneChanged) && values.phone.trim() ? (
                    <ConsentTick
                      id="customer-sms-consent"
                      checked={values.smsConsent}
                      disabled={disabled}
                      onChange={(checked) => set("smsConsent", checked)}
                      label={tSafe("customers.marketing.tickSms", "Agrees to get offers by SMS")}
                      hint={
                        phoneChanged
                          ? tSafe("customers.marketing.newNumberHint", "A new number starts at Not asked: tick only if its owner agreed.")
                          : undefined
                      }
                    />
                  ) : null}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="customer-email">{tSafe("customers.fields.email", "Email")}</Label>
                  <Input id="customer-email" type="email" value={values.email} maxLength={254} disabled={disabled} onChange={(event) => set("email", event.target.value)} />
                  {(isNew || emailChanged) && values.email.trim() ? (
                    <ConsentTick
                      id="customer-email-consent"
                      checked={values.emailConsent}
                      disabled={disabled}
                      onChange={(checked) => set("emailConsent", checked)}
                      label={tSafe("customers.marketing.tickEmail", "Agrees to get offers by email")}
                      hint={
                        emailChanged
                          ? tSafe("customers.marketing.newEmailHint", "A new address starts at Not asked: tick only if its owner agreed.")
                          : undefined
                      }
                    />
                  ) : null}
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="customer-company">{tSafe("customers.fields.company", "Company")}</Label>
                  <Input id="customer-company" value={values.company} maxLength={120} disabled={disabled} onChange={(event) => set("company", event.target.value)} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="customer-tax-id">{tSafe("customers.fields.taxId", "Tax ID")}</Label>
                  <Input id="customer-tax-id" value={values.taxId} maxLength={50} disabled={disabled} onChange={(event) => set("taxId", event.target.value)} />
                </div>
              </div>
          </FormSection>

          <FormSection title={tSafe("customers.form.address", "Address")} description={tSafe("customers.form.addressHint", "Printed on their invoices and statements.")} fullWidth>
              <AddressFields idPrefix="customer-address" value={values.address} disabled={disabled} onChange={(address) => set("address", address)} />
          </FormSection>
          {isClinic ? (
            <PatientDetailsCard value={values.patient} onChange={(patient) => set("patient", patient)} disabled={disabled} />
          ) : appointmentsOn ? (
            <SalonDetailsCard value={values.salon} onChange={(salon) => set("salon", salon)} disabled={disabled} currentStaffName={customer?.profile?.preferredStaffName ?? null} />
          ) : null}
        </div>

        {/* How the business treats them. */}
        <div className="grid content-start gap-4">
          <FormSection title={tSafe("customers.form.grouping", "Group and tags")} description={tSafe("customers.form.groupingHint", "Groups and tags filter the list and the reports.")} fullWidth>
              <div className="space-y-2">
                <Label htmlFor="customer-group">{tSafe("customers.fields.group", "Group")}</Label>
                <Select value={values.groupId} disabled={disabled} onValueChange={(groupId) => set("groupId", groupId)}>
                  <SelectTrigger id="customer-group" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_GROUP}>{tSafe("customers.noGroup", "No group")}</SelectItem>
                    {groups.map((group) => (
                      <SelectItem key={group.id} value={group.id}>
                        {group.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="customer-tags">{tSafe("customers.fields.tags", "Tags")}</Label>
                <TagsInput
                  id="customer-tags"
                  value={values.tags}
                  disabled={disabled}
                  onChange={(tags) => set("tags", tags)}
                  placeholder={tSafe("customers.form.tagsPlaceholder", "Type a tag and press comma")}
                  removeLabel={(tag) => tSafe("customers.form.removeTag", "Remove {tag}", { tag })}
                />
              </div>
              {isNew && branches.length > 0 && locationId ? (
                <div className="space-y-2">
                  <Label htmlFor="customer-branch">{tSafe("customers.form.branch", "Added at")}</Label>
                  <Select value={locationId} disabled={disabled || branches.length === 1} onValueChange={setPickedLocationId}>
                    <SelectTrigger id="customer-branch" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {branches.map((branch) => (
                        <SelectItem key={branch.id} value={branch.id}>
                          {branch.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-muted-foreground text-xs">
                    {tSafe("customers.form.branchHint", "Where the customer was first added. It never changes, and every branch sees them.")}
                  </p>
                </div>
              ) : null}
          </FormSection>

          <FormSection
            title={tSafe("customers.form.credit", "Credit and tax")}
            description={
              canManageCredit
                ? tSafe("customers.form.creditHint", "A credit limit of 0 means no sales on account.")
                : tSafe("customers.form.creditLocked", "Only someone allowed to set credit terms can change these.")
            }
            fullWidth
          >
              <div className="space-y-2">
                <Label htmlFor="customer-credit-limit">{tSafe("customers.fields.creditLimit", "Credit limit")}</Label>
                <CurrencyNumberInput
                  id="customer-credit-limit"
                  currencySymbol={currency.symbol}
                  value={values.creditLimit}
                  min={0}
                  whenEmpty={0}
                  disabled={disabled || !canManageCredit}
                  onValueChange={(creditLimit) => set("creditLimit", creditLimit ?? 0)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="customer-terms">{tSafe("customers.fields.paymentTermsDays", "Payment terms (days)")}</Label>
                <NumberInput
                  id="customer-terms"
                  value={values.paymentTermsDays}
                  min={0}
                  max={MAX_PAYMENT_TERMS_DAYS}
                  whenEmpty={0}
                  normalize={(value) => Math.round(value)}
                  disabled={disabled || !canManageCredit}
                  onValueChange={(days) => set("paymentTermsDays", days ?? 0)}
                />
                <p className="text-muted-foreground text-xs">
                  {tSafe("customers.form.termsHint", "A sale on account falls due this many days after it; 0 means at once. Receivables age from that day.")}
                </p>
              </div>
              <div className="flex items-start justify-between gap-4">
                <div className="space-y-0.5">
                  <Label htmlFor="customer-tax-exempt">{tSafe("customers.fields.taxExempt", "Tax exempt")}</Label>
                  <p className="text-muted-foreground text-xs">
                    {tSafe("customers.form.taxExemptHint", "Their sales carry no tax, without a reason asked at the POS.")}
                  </p>
                </div>
                <Switch
                  id="customer-tax-exempt"
                  checked={values.taxExempt}
                  disabled={disabled || !canManageCredit}
                  onCheckedChange={(taxExempt) => set("taxExempt", taxExempt)}
                />
              </div>
              {values.taxExempt ? (
                <div className="grid gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="customer-tax-exempt-reference">
                      {tSafe("customers.fields.taxExemptReference", "Exemption certificate number (optional)")}
                    </Label>
                    <Input
                      id="customer-tax-exempt-reference"
                      value={values.taxExemptReference}
                      maxLength={120}
                      disabled={disabled || !canManageCredit}
                      onChange={(event) => set("taxExemptReference", event.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="customer-tax-exempt-until">{tSafe("customers.fields.taxExemptUntil", "Valid until (optional)")}</Label>
                    <Input
                      id="customer-tax-exempt-until"
                      type="date"
                      value={values.taxExemptUntil}
                      disabled={disabled || !canManageCredit}
                      onChange={(event) => set("taxExemptUntil", event.target.value)}
                    />
                  </div>
                  <p className="text-muted-foreground text-xs sm:col-span-2">
                    {tSafe(
                      "customers.form.taxExemptUntilHint",
                      "The number is printed with the exemption on their sales. After the last day their sales carry tax again; leave it empty for no end.",
                    )}
                  </p>
                </div>
              ) : null}
              {!isNew ? (
                <div className="space-y-2 border-t pt-4" data-testid="customer-due-reminders">
                  <div className="flex items-start gap-2">
                    <Checkbox
                      id="customer-due-reminders-off"
                      checked={values.dueRemindersOff}
                      disabled={disabled}
                      onCheckedChange={(checked) => set("dueRemindersOff", checked === true)}
                      className="mt-0.5"
                    />
                    <div className="space-y-0.5">
                      <Label htmlFor="customer-due-reminders-off" className="text-sm font-normal">
                        {tSafe("customers.dueReminders.off", "No due reminders")}
                      </Label>
                      <p className="text-muted-foreground text-xs">
                        {tSafe(
                          "customers.dueReminders.offHint",
                          "posify sends them no reminder about what they owe, and makes no follow-up task for it. A reminder sent by hand still goes.",
                        )}
                      </p>
                    </div>
                  </div>
                  {dueRemindersMoved ? (
                    <div className="space-y-1.5">
                      <Label htmlFor="customer-due-reminders-note">
                        {values.dueRemindersOff
                          ? tSafe("customers.dueReminders.note", "Why (kept in the activity log)")
                          : tSafe("customers.dueReminders.noteOptional", "Why (optional, kept in the activity log)")}
                      </Label>
                      <Textarea
                        id="customer-due-reminders-note"
                        value={values.dueRemindersNote}
                        rows={2}
                        maxLength={DUE_REMINDERS_NOTE_MAX}
                        disabled={disabled}
                        placeholder={tSafe("customers.dueReminders.notePlaceholder", "A relative, a wholesaler we trust, …")}
                        onChange={(event) => set("dueRemindersNote", event.target.value)}
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}
          </FormSection>
        </div>

        {isNew ? (
          <FormSection
            title={tSafe("customers.marketing.title", "Marketing")}
            description={tSafe(
              "customers.marketing.formHint",
              "Ask before ticking an offers box above: offers go only to a customer who agrees. A birthday and a language make messages personal.",
            )}
            fullWidth
            className="lg:col-span-2"
          >
              <BirthdayLanguageFields
                idPrefix="customer-new"
                value={values.marketing}
                onChange={(marketing) => set("marketing", marketing)}
                languages={languages}
                defaultLanguage={defaultLanguage}
                disabled={disabled}
              />
          </FormSection>
        ) : null}

        {isNew ? (
          <FormSection title={tSafe("customers.form.firstNote", "A first note")} description={tSafe("customers.form.firstNoteHint", "Signed with your name. Notes are never edited or deleted.")} fullWidth className="lg:col-span-2">
              <Textarea value={values.note} rows={3} maxLength={NOTE_BODY_MAX} disabled={disabled} onChange={(event) => set("note", event.target.value)} />
          </FormSection>
        ) : null}
      </div>

      {readOnly ? null : (
        <FormActionBar
          mode={isNew ? "create" : "edit"}
          dirty={dirty}
          saving={saving}
          canSave={values.name.trim() !== ""}
          reason={tSafe("customers.form.nameToContinue", "Add a name to continue")}
          note={tSafe("admin.settings.saveBar.unsaved", "Unsaved changes")}
          saveLabel={isNew ? tSafe("customers.form.create", "Add customer") : tSafe("common.save", "Save")}
          cancelLabel={isNew ? tSafe("common.cancel", "Cancel") : tSafe("admin.settings.saveBar.discard", "Discard")}
          onCancel={isNew ? () => router.push("/customers") : discard}
          saveTestId="customer-save"
        />
      )}
    </form>
  );
}
