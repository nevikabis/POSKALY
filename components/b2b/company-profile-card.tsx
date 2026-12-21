"use client";

import { useEffect, useState } from "react";
import { Building2 } from "@/components/icons/i/building-2";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { describeApiError } from "@/lib/api/client";
import { b2b, dayText, money, num, type CompanyProfile } from "./b2b-api";
import { useB2bText } from "./b2b-text";
import { useB2bLoad } from "./use-b2b-load";

/**
 * CG3 W3-T10 (COM-B1): the company's stat strip (balance due, credit available, orders this year, last order) and the
 * "Credit and ordering" card: legal name, registration number, "Orders need approval over" and delivery addresses.
 * Credit limit and payment terms are the customer's own fields (the Profile tab). `canEdit` is `customers.edit`.
 * A person account shows a button that makes it a company account.
 */
export function CompanyProfileCard({ customerId, currency, canEdit, onType }: { customerId: string; currency: string; canEdit: boolean; onType?: () => void }) {
  const bt = useB2bText();
  const load = useB2bLoad<CompanyProfile>(`/api/v1/b2b/companies/${customerId}`);
  const [form, setForm] = useState({ legalName: "", registrationNumber: "", orderApprovalOver: "", addresses: [] as Array<{ id: string | null; label: string; text: string }> });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (load.status !== "ready") return;
    const profile = load.data;
    setForm({ legalName: profile.legalName ?? "", registrationNumber: profile.registrationNumber ?? "", orderApprovalOver: profile.orderApprovalOver ?? "", addresses: profile.deliveryAddresses.map((address) => ({ ...address })) });
  }, [load.status, load.data]);

  if (load.status === "loading") return <Skeleton className="h-48 w-full rounded-card" />;
  if (load.status === "error") return null;
  const profile = load.data;

  if (profile.accountType !== "company") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-border bg-card p-4 shadow-card">
        <p className="text-body text-ink-2">{bt("profile.person", "This is a person account. A company account has contacts, portal users and prices for its buyers.")}</p>
        {canEdit ? (
          <Button
            variant="secondary"
            onClick={async () => {
              try {
                await b2b(`/api/v1/b2b/companies/${customerId}/account-type`, { method: "PUT", body: { accountType: "company" } });
                load.reload();
                onType?.();
              } catch (error) {
                toast.error(describeApiError(error, bt("common.failed", "This did not save.")));
              }
            }}
          >
            <Building2 aria-hidden className="size-4" />
            {bt("profile.makeCompany", "Make a company account")}
          </Button>
        ) : null}
      </div>
    );
  }

  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await b2b(`/api/v1/b2b/companies/${customerId}`, {
        method: "PUT",
        body: { legalName: form.legalName || null, registrationNumber: form.registrationNumber || null, orderApprovalOver: form.orderApprovalOver.trim() ? Number(form.orderApprovalOver) : null, deliveryAddresses: form.addresses.filter((address) => address.label.trim() && address.text.trim()) },
      });
      toast.success(bt("common.saved", "Saved"));
      load.reload();
    } catch (error) {
      setProblem(describeApiError(error, bt("common.failed", "This did not save.")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4" data-testid="b2b-company-profile">
      <StatStrip>
        <StatStripCell label={bt("profile.balanceDue", "Balance due")} value={money(profile.balanceDue, currency)} />
        <StatStripCell label={bt("profile.creditAvailable", "Credit available")} value={money(profile.creditAvailable, currency)} hint={bt("profile.creditOf", "of {limit}", { limit: money(profile.creditLimit, currency) })} />
        <StatStripCell label={bt("profile.ordersThisYear", "Orders this year")} value={String(num(profile.ordersThisYear))} />
        <StatStripCell label={bt("profile.lastOrder", "Last order")} value={profile.lastOrderAt ? dayText(profile.lastOrderAt) : "–"} />
      </StatStrip>
      <section className="flex max-w-[760px] flex-col gap-4 rounded-card border border-border bg-card p-6 shadow-card">
        <h2 className="text-title-2">{bt("profile.creditAndOrdering", "Credit and ordering")}</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="b2b-legal">{bt("profile.legalName", "Legal name")}</Label>
            <Input id="b2b-legal" value={form.legalName} disabled={!canEdit} onChange={(event) => setForm((current) => ({ ...current, legalName: event.target.value }))} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="b2b-reg">{bt("profile.registrationNumber", "Registration number")}</Label>
            <Input id="b2b-reg" value={form.registrationNumber} disabled={!canEdit} onChange={(event) => setForm((current) => ({ ...current, registrationNumber: event.target.value }))} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="b2b-tin">{bt("profile.tin", "TIN")}</Label>
            <Input id="b2b-tin" value={profile.tin ?? ""} disabled readOnly />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="b2b-approval">{bt("profile.approvalOver", "Orders need approval over")}</Label>
            <Input id="b2b-approval" inputMode="decimal" value={form.orderApprovalOver} disabled={!canEdit} onChange={(event) => setForm((current) => ({ ...current, orderApprovalOver: event.target.value }))} placeholder={bt("profile.noLimit", "No limit")} />
            <p className="text-caption text-ink-3">{bt("profile.approvalHint", "The default for the company's buyers. Each buyer can have their own.")}</p>
          </div>
        </div>
        <div className="flex flex-col gap-3">
          <Label>{bt("profile.addresses", "Delivery addresses")}</Label>
          {form.addresses.map((address, index) => (
            <div key={address.id ?? `new-${index}`} className="flex flex-col gap-2 rounded-control border border-border p-3 sm:flex-row sm:items-start">
              <Input aria-label={bt("profile.addressName", "Name")} className="sm:w-48" value={address.label} disabled={!canEdit} placeholder={bt("profile.addressName", "Name")} onChange={(event) => setForm((current) => ({ ...current, addresses: current.addresses.map((item, at) => (at === index ? { ...item, label: event.target.value } : item)) }))} />
              <Textarea aria-label={bt("profile.addressText", "Address")} rows={2} className="flex-1" value={address.text} disabled={!canEdit} placeholder={bt("profile.addressText", "Address")} onChange={(event) => setForm((current) => ({ ...current, addresses: current.addresses.map((item, at) => (at === index ? { ...item, text: event.target.value } : item)) }))} />
              {canEdit ? (
                <Button variant="ghost" size="sm" aria-label={bt("profile.removeAddress", "Remove address")} onClick={() => setForm((current) => ({ ...current, addresses: current.addresses.filter((_, at) => at !== index) }))}>
                  <Trash2 aria-hidden className="size-4" />
                </Button>
              ) : null}
            </div>
          ))}
          {canEdit ? (
            <Button variant="secondary" className="self-start" onClick={() => setForm((current) => ({ ...current, addresses: [...current.addresses, { id: null, label: "", text: "" }] }))}>
              <Plus aria-hidden className="size-4" />
              {bt("profile.addAddress", "Add address")}
            </Button>
          ) : null}
        </div>
        {problem ? <p role="alert" className="text-small text-status-danger-ink">{problem}</p> : null}
        {canEdit ? (
          <div>
            <Button onClick={() => void save()} disabled={busy}>{bt("common.save", "Save")}</Button>
          </div>
        ) : null}
      </section>
    </div>
  );
}
