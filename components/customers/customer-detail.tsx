"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Archive } from "@/components/icons/i/archive";
import { ArchiveRestore } from "@/components/icons/i/archive-restore";
import { Merge } from "@/components/icons/i/merge";
import { MessageSquare } from "@/components/icons/i/message-square";
import { Stethoscope } from "@/components/icons/i/stethoscope";
import Link from "@/components/language/link";
import { Trash2 } from "@/components/icons/i/trash-2";
import { PersonAvatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";
import { PageHeaderSkeleton } from "@/components/common/page-header";
import { RecordHeader } from "@/components/common/record-header";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { StatusBadge } from "@/components/common/status-badge";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useCurrency } from "@/providers/currency-provider";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import { formatPartyPhone } from "@/lib/parties/contact";
import { creditAvailable } from "@/lib/customers/customer-credit";
import type { CustomerDetail, CustomerGroupRow } from "@/lib/customers/customer-types";
import type { NavFeature } from "@/lib/navigation/nav";
import type { PartyNoteRow } from "@/lib/parties/party-notes";
import { useShell } from "@/components/shell/shell-provider";
import { CUSTOMER_DETAIL_TABS } from "./customer-tabs";
import { CustomerBadges } from "./customer-badges";
import { CustomerMergeDialog } from "./customer-merge-dialog";
import { SendMessageDialog } from "./send-message-dialog";
import { useConfirmArchivePoints } from "./use-confirm-archive-points";

const NO_HIDDEN_FEATURES: readonly NavFeature[] = [];

/**
 * One customer (main-app's customer detail shell, on the ERP's customer):
 * who they are and what they owe or hold at a glance, then the tabs of
 * `CUSTOMER_DETAIL_TABS` the viewer may see — M3's Profile, Notes and Store
 * credit, and the ones T1, G2 and L1 append.
 */
export function CustomerDetailView({
  customerId,
  permissions,
  hiddenFeatures = NO_HIDDEN_FEATURES,
}: {
  customerId: string;
  permissions: string[];
  /** The parts of the app switched off (lib/navigation/nav-features.ts): their tabs stay out. */
  hiddenFeatures?: readonly NavFeature[];
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const { confirm } = useConfirmation();
  const confirmArchivePoints = useConfirmArchivePoints();
  const { formatPrice } = useCurrency();
  const shellFeatures = useShell()?.features;
  const b2bOn = shellFeatures?.includes("b2b") === true;

  const [customer, setCustomer] = useState<CustomerDetail | null>(null);
  const [notes, setNotes] = useState<PartyNoteRow[]>([]);
  const [groups, setGroups] = useState<CustomerGroupRow[]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("profile");
  const [mergeOpen, setMergeOpen] = useState(false);
  const [messageOpen, setMessageOpen] = useState(false);
  const mergeKeep = useMemo(() => (customer ? { id: customer.id, name: customer.name } : null), [customer]);

  const refresh = useCallback(async () => {
    const data = await apiClient.get<{ customer: CustomerDetail; notes: PartyNoteRow[] }>(`/api/customers/${customerId}`);
    setCustomer(data.customer);
    setNotes(data.notes);
  }, [customerId]);

  useEffect(() => {
    void Promise.all([refresh(), apiClient.get<{ groups: CustomerGroupRow[] }>("/api/customer-groups").then((data) => setGroups(data.groups))]).catch(
      (error) => {
        setFailed(true);
        toast.error(describeApiError(error, tSafe("customers.loadFailed", "The customer could not be loaded")));
      },
    );
  }, [refresh, tSafe]);

  const tabs = useMemo(
    () =>
      CUSTOMER_DETAIL_TABS.filter(
        (entry) => (!entry.permission || hasPermission(permissions, entry.permission)) && !(entry.feature && hiddenFeatures.includes(entry.feature)) && (entry.feature !== "bt:b2b" || b2bOn) && (!entry.openFeature || shellFeatures?.includes(entry.openFeature) === true),
      ),
    [permissions, hiddenFeatures, b2bOn, shellFeatures],
  );

  if (failed) {
    return <p className="text-muted-foreground py-12 text-center">{tSafe("customers.notFound", "This customer was not found.")}</p>;
  }
  if (!customer) {
    return (
      <div className="space-y-6">
        <PageHeaderSkeleton description={false} actions={2} />
        <DetailFormSkeleton cards={4} />
      </div>
    );
  }

  const canEdit = hasPermission(permissions, "customers.edit");
  const canDelete = hasPermission(permissions, "customers.delete");
  // A merge edits this customer and deletes the other one: both permissions.
  const canMerge = canEdit && canDelete;
  // CRM P15: one customer, a service message or an offer.
  const canSendMessage = hasPermission(permissions, "marketing.send");
  // Clinic port C (posmic CLN-C, D-943): a clinic's customer page leads to the patient's medical record for whoever may read records.
  const isClinic = shellFeatures?.includes("clinic.records") === true;
  const canReadRecord = isClinic && hasPermission(permissions, "clinic.view_records");

  const setArchived = async (archived: boolean) => {
    if (archived && !(await confirmArchivePoints(customer))) return;
    setBusy(true);
    try {
      const { customer: updated } = await apiClient.patch<{ customer: CustomerDetail }>(`/api/customers/${customer.id}`, {
        isActive: !archived,
      });
      setCustomer(updated);
      toast.success(archived ? tSafe("customers.archived", "Customer archived") : tSafe("customers.restored", "Customer restored"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("customers.form.saveFailed", "The customer was not saved")));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const confirmed = await confirm({
      title: tSafe("customers.deleteTitle", "Delete {name}?", { name: customer.name }),
      description: tSafe(
        "customers.deleteDescription",
        "Only a customer with no history can be deleted. Anyone with sales, notes or store credit is archived instead.",
      ),
      confirmText: tSafe("customers.delete", "Delete"),
      cancelText: tSafe("common.cancel", "Cancel"),
      variant: "destructive",
    });
    if (!confirmed) return;
    setBusy(true);
    try {
      await apiClient.delete(`/api/customers/${customer.id}`);
      toast.success(tSafe("customers.deleted", "{name} was deleted", { name: customer.name }));
      router.push("/customers");
    } catch (error) {
      toast.error(describeApiError(error, tSafe("customers.deleteFailed", "The customer was not deleted")));
    } finally {
      setBusy(false);
    }
  };

  const contact = [formatPartyPhone(customer.phone), customer.email, customer.company].filter(Boolean).join(" · ");
  const taxExemptEnded = Boolean(customer.taxExemptUntil && customer.taxExemptUntil < new Date().toLocaleDateString("en-CA"));
  const available = creditAvailable({ creditLimit: customer.creditLimit, due: customer.balances.due });

  return (
    <div className="space-y-6" data-testid="customer-detail">
      <RecordHeader
        title={customer.name}
        // The list draws the same person with the colour their id picks: the header does too (D-69).
        thumb={<PersonAvatar name={customer.name} id={customer.id} className="size-14 [&_[data-slot=avatar-fallback]]:text-title-3" />}
        status={
          <span className="flex flex-wrap items-center gap-1.5">
            {!customer.isActive ? <StatusBadge domain="customer" state="archived" /> : null}
            {/* CRM D2: the tier (while loyalty is on) and the group, each in its colour. */}
            <CustomerBadges tier={customer.tier} group={customer.groupName ? { name: customer.groupName, colour: customer.groupColour ?? null } : null} />
            {/* The salon card's allergies, before anything else is done to them; the words on hover. */}
            {customer.profile?.allergies ? (
              <Badge variant="danger" title={customer.profile.allergies} data-testid="customer-allergy-badge">
                {tSafe("customers.salon.allergyBadge", "Allergy")}
              </Badge>
            ) : null}
            {/* Clinic port C: a clinic's patient with a long-term condition; the words on hover. */}
            {isClinic && customer.profile?.conditions ? (
              <Badge variant="warning" title={customer.profile.conditions} data-testid="customer-condition-badge">
                {tSafe("customers.patient.conditionBadge", "Long-term condition")}
              </Badge>
            ) : null}
            {customer.taxExempt ? (
              <Badge
                variant={taxExemptEnded ? "warning" : "outline"}
                title={customer.taxExemptReference ? tSafe("customers.taxExemptCertificate", "Certificate {number}", { number: customer.taxExemptReference }) : undefined}
              >
                {customer.taxExemptUntil
                  ? taxExemptEnded
                    ? tSafe("customers.taxExemptEnded", "Tax exemption ended {date}", { date: customer.taxExemptUntil })
                    : tSafe("customers.taxExemptUntil", "Tax exempt until {date}", { date: customer.taxExemptUntil })
                  : tSafe("customers.fields.taxExempt", "Tax exempt")}
              </Badge>
            ) : null}
          </span>
        }
        meta={[contact, customer.createdLocationName ? tSafe("customers.addedAt", "Added at {branch}", { branch: customer.createdLocationName }) : null]}
        secondary={[
          canReadRecord ? (
            <Button key="record" type="button" variant="secondary" asChild data-testid="customer-medical-record">
              <Link href={`/clinic/visits/patients/${customer.id}`}>
                <Stethoscope className="h-4 w-4" />
                {tSafe("customers.patient.medicalRecord", "Medical record")}
              </Link>
            </Button>
          ) : undefined,
          canSendMessage ? (
            <Button key="message" type="button" variant="secondary" onClick={() => setMessageOpen(true)} data-testid="customer-send-message">
              <MessageSquare className="h-4 w-4" />
              {tSafe("marketing.sendMessage.open", "Send message")}
            </Button>
          ) : undefined,
        ]}
        more={[
          ...(canMerge ? [{ key: "merge", label: tSafe("customers.merge.open", "Merge…"), icon: <Merge />, disabled: busy, onSelect: () => setMergeOpen(true) }] : []),
          ...(canEdit
            ? [
                {
                  key: "archive",
                  label: customer.isActive ? tSafe("customers.archive", "Archive") : tSafe("customers.restore", "Restore"),
                  icon: customer.isActive ? <Archive /> : <ArchiveRestore />,
                  disabled: busy,
                  onSelect: () => void setArchived(customer.isActive),
                },
              ]
            : []),
          ...(canDelete ? [{ key: "delete", label: tSafe("customers.delete", "Delete"), icon: <Trash2 />, destructive: true, disabled: busy, onSelect: () => void remove() }] : []),
        ]}
      >
        <StatStrip>
          <StatStripCell label={tSafe("customers.kpi.due", "Owes")} value={formatPrice(customer.balances.due)} tone={customer.balances.due > 0 ? "rose" : undefined} />
          <StatStripCell
            label={tSafe("customers.kpi.creditLimit", "Credit limit")}
            value={customer.creditLimit > 0 ? formatPrice(customer.creditLimit) : tSafe("customers.kpi.noCredit", "No credit")}
            hint={customer.creditLimit > 0 ? tSafe("customers.kpi.available", "{amount} available", { amount: formatPrice(available) }) : undefined}
          />
          <StatStripCell label={tSafe("customers.kpi.storeCredit", "Store credit")} value={formatPrice(customer.balances.storeCredit)} />
          <StatStripCell label={tSafe("customers.kpi.loyaltyPoints", "Points")} value={new Intl.NumberFormat().format(customer.balances.loyaltyPoints)} />
        </StatStrip>
      </RecordHeader>

      <Tabs value={tab} onValueChange={setTab}>
        <UnderlineTabsList>
          {tabs.map((entry) => (
            <UnderlineTabsTrigger key={entry.key} value={entry.key} icon={entry.icon}>
              {tSafe(`customers.tabs.${entry.key}`, entry.label)}
            </UnderlineTabsTrigger>
          ))}
        </UnderlineTabsList>
        {tabs.map((entry) => (
          <TabsContent key={entry.key} value={entry.key} className="pt-4">
            {entry.render({
              customer,
              notes,
              groups,
              permissions,
              refresh,
              onCustomerChange: setCustomer,
              onNoteAdded: (note) => setNotes((current) => [note, ...current]),
              openTab: setTab,
            })}
          </TabsContent>
        ))}
      </Tabs>

      {canSendMessage ? <SendMessageDialog customer={customer} open={messageOpen} onOpenChange={setMessageOpen} /> : null}
      {canMerge ? (
        <CustomerMergeDialog
          open={mergeOpen}
          onOpenChange={setMergeOpen}
          keep={mergeKeep}
          onMerged={(merged) => {
            setCustomer(merged);
            // Their notes gained the merge note and the duplicate's; the tabs re-read on their own.
            void refresh().catch(() => undefined);
          }}
        />
      ) : null}
    </div>
  );
}
