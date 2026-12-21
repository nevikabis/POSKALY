"use client";

import { useState, type ReactNode } from "react";
import { Building2 } from "@/components/icons/i/building-2";
import { UserRound } from "@/components/icons/i/user-round";
import { OptionCard, OptionCardGroup } from "@/components/common/option-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { b2b } from "./b2b-api";
import { useB2bText } from "./b2b-text";

/**
 * CG3 W3-T10 (COM-B1 Create): "Person · Company" at the top of the New customer form, and the company's own fields
 * (legal name, registration number) when Company is chosen. The customer's name, TIN, phone, email and address are the
 * form's own fields (the company's name is the name; the TIN is its Tax ID).
 *
 * `useNewCompanyAccount` is the form's one call site: `{company.node}` where the choice goes, and
 * `await company.afterCreate(created.id)` once the customer exists (it makes the customer a company and saves the fields).
 * A failure there is a toast, never a lost customer: the person can set the type from the customer's own page.
 */
export function useNewCompanyAccount(enabled: boolean): { node: ReactNode; isCompany: boolean; afterCreate: (customerId: string) => Promise<void> } {
  const bt = useB2bText();
  const [type, setType] = useState<"person" | "company">("person");
  const [legalName, setLegalName] = useState("");
  const [registrationNumber, setRegistrationNumber] = useState("");

  const node = enabled ? (
    <section className="flex flex-col gap-4 rounded-card border border-border bg-card p-6 shadow-card" data-testid="b2b-account-type">
      <OptionCardGroup value={type} onValueChange={(value) => setType(value as "person" | "company")} className="sm:grid-cols-2" aria-label={bt("accountType.label", "Who is the customer")}>
        <OptionCard value="person" icon={<UserRound aria-hidden />} title={bt("accountType.person", "Person")} description={bt("accountType.personHint", "Someone who buys for themselves.")} />
        <OptionCard value="company" icon={<Building2 aria-hidden />} title={bt("accountType.company", "Company")} description={bt("accountType.companyHint", "A business with contacts, its own prices and credit.")} />
      </OptionCardGroup>
      {type === "company" ? (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="b2b-new-legal">{bt("profile.legalName", "Legal name")}</Label>
            <Input id="b2b-new-legal" value={legalName} onChange={(event) => setLegalName(event.target.value)} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="b2b-new-reg">{bt("profile.registrationNumber", "Registration number")}</Label>
            <Input id="b2b-new-reg" value={registrationNumber} onChange={(event) => setRegistrationNumber(event.target.value)} />
          </div>
        </div>
      ) : null}
    </section>
  ) : null;

  const afterCreate = async (customerId: string) => {
    if (!enabled || type !== "company") return;
    try {
      await b2b(`/api/v1/b2b/companies/${customerId}/account-type`, {
        method: "PUT",
        body: { accountType: "company", profile: { legalName: legalName.trim() || null, registrationNumber: registrationNumber.trim() || null } },
      });
    } catch (error) {
      toast.error(describeApiError(error, bt("accountType.failed", "The customer was added but not made a company account. Open the customer to try again.")));
    }
  };

  return { node, isCompany: enabled && type === "company", afterCreate };
}
