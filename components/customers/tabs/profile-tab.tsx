"use client";

import { hasPermission } from "@/lib/access/permissions";
import { CustomerForm } from "../customer-form";
import type { CustomerTabContext } from "../customer-tabs";
import { MarketingCard } from "../marketing-card";
import { CustomerFeedbackCard } from "../feedback/customer-feedback-card";
import { CustomerPortalCard } from "../feedback/customer-portal-card";
import { CustomerMembershipsCard } from "@/components/memberships/customer-memberships-card";
import { useShell } from "@/components/shell/shell-provider";
import { CustomerUpcomingAppointment } from "./overview-upcoming-appointment";

/**
 * The customer's details, editable for someone who may edit customers, and
 * their Marketing card: consent, its history, birthday and language
 * (docs/CRM_PLAN.md §4.2).
 */
export function CustomerProfileTab({ customer, groups, permissions, onCustomerChange, openTab }: CustomerTabContext) {
  const canEdit = hasPermission(permissions, "customers.edit");
  // A business with appointments: the next visit (the salon card's facts are in the form's "Salon details").
  const appointmentsOn = useShell()?.features?.includes("appointments.booking") === true;
  const canSeeAppointments = appointmentsOn && hasPermission(permissions, "appointments.view");
  return (
    <div className="space-y-6">
      {canSeeAppointments ? <CustomerUpcomingAppointment customerId={customer.id} onOpen={() => openTab?.("appointments")} /> : null}
      <CustomerForm
        key={customer.updatedAt}
        customer={customer}
        groups={groups}
        canManageCredit={hasPermission(permissions, "customers.manage_credit")}
        readOnly={!canEdit}
        onSaved={onCustomerChange}
      />
      <MarketingCard customerId={customer.id} canEdit={canEdit} refreshKey={customer.updatedAt} onCustomerChange={onCustomerChange} />
      {/* CRM 2 P45, P47: what they said after their sales, and their own page's links. */}
      <CustomerMembershipsCard customerId={customer.id} permissions={permissions} />
      <CustomerFeedbackCard customerId={customer.id} canEdit={canEdit} />
      {canEdit ? <CustomerPortalCard customerId={customer.id} /> : null}
    </div>
  );
}
