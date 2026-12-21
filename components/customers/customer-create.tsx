"use client";

import { useEffect, useMemo, useState } from "react";
import { apiClient } from "@/lib/api/client";
import type { CustomerFormOptions } from "@/lib/customers/customer-types";
import { CustomerForm } from "./customer-form";

/** Customers → Add customer: the form, with the groups and the branches it offers. */
export function CustomerCreate({ canManageCredit }: { canManageCredit: boolean }) {
  const [options, setOptions] = useState<CustomerFormOptions | null>(null);
  useEffect(() => {
    apiClient
      .get<CustomerFormOptions>("/api/customers/form-options")
      .then(setOptions)
      .catch(() => undefined);
  }, []);
  const branches = useMemo(
    () => (options ? options.branches.filter((branch) => options.myBranchIds.includes(branch.id)) : []),
    [options],
  );
  return (
    <CustomerForm
      customer={null}
      groups={options?.groups ?? []}
      canManageCredit={canManageCredit}
      branches={branches}
      defaultLocationId={options?.defaultLocationId ?? null}
      languages={options?.languages ?? []}
      defaultLanguage={options?.defaultLanguage ?? null}
    />
  );
}
