"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { useMoney } from "@/components/accounting/accounting-ui";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { VariablePayOptions, VariablePayTypeList, VariablePayTypeView } from "@/lib/hr/variable-pay";
import { MUTED_BADGE, OPEN_BADGE } from "./pay-ui";
import { VariablePayEntries } from "./variable-pay-entries";
import { VariablePayGridView } from "./variable-pay-grid";
import { VariablePayTypeDialog } from "./variable-pay-type-dialog";
import { typeRule } from "./variable-pay-ui";

/**
 * HR → Payroll → Variable pay (docs/HRM2_PLAN.md §4.6, E3, Q16), while its
 * switch is on: the types; a grid of one day's hand-given amounts (people in
 * rows, types in columns); and the entries waiting for the next pay run, with
 * a CSV import. `hr.view_pay` sees it; `hr.manage_variable_pay` changes it.
 */
export function VariablePayTab({ permissions }: HrContentProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const money = useMoney();
  const canManage = hasPermission(permissions, "hr.manage_variable_pay");
  const [list, setList] = useState<VariablePayTypeList | null>(null);
  const [options, setOptions] = useState<VariablePayOptions | null>(null);
  const [editing, setEditing] = useState<VariablePayTypeView | "new" | null>(null);
  const [tab, setTab] = useState("types");
  const [version, setVersion] = useState(0);

  const load = useCallback(async () => {
    try {
      setList(await apiClient.get<VariablePayTypeList>("/api/hr/variable-pay/types"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.variablePay.loadFailed", "Variable pay could not be loaded")));
    }
  }, [tSafe]);

  useEffect(() => {
    void load();
    apiClient
      .get<VariablePayOptions>("/api/hr/variable-pay/options")
      .then(setOptions)
      .catch(() => undefined);
  }, [load]);

  const changed = () => {
    void load();
    setVersion((value) => value + 1);
  };

  if (!list) return <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" aria-hidden />;

  const header = buildAdminCommerceTableHeader({ title: tSafe("hr.variablePay.types", "Types") });
  const columns: DataTableColumn<VariablePayTypeView>[] = [
    {
      id: "name",
      header: tSafe("common.name", "Name"),
      cell: (type) => (
        <div data-testid={`variable-pay-type-${type.name}`}>
          <span className="font-medium">{type.name}</span>
          <span className="text-muted-foreground block text-xs">{typeRule(type, tSafe, money)}</span>
        </div>
      ),
    },
    {
      id: "section",
      header: tSafe("hr.variablePay.section", "Part"),
      cell: (type) => (type.section === "deduction" ? tSafe("hr.variablePay.deduction", "Deduction") : tSafe("hr.payRuns.sections.earning", "Earning")),
      className: "hidden sm:table-cell",
      headerClassName: "hidden sm:table-cell",
    },
    {
      id: "pending",
      header: tSafe("hr.variablePay.pending", "Waiting"),
      cell: (type) => (type.basis === "manual" ? String(type.pending) : "—"),
      className: "hidden text-right tabular-nums md:table-cell",
      headerClassName: "hidden text-right md:table-cell",
    },
    {
      id: "active",
      header: tSafe("hr.variablePay.state", "State"),
      cell: (type) => (
        <Badge variant="outline" className={type.active ? OPEN_BADGE : MUTED_BADGE}>
          {type.active ? tSafe("hr.variablePay.active", "In use") : tSafe("hr.variablePay.inactive", "Switched off")}
        </Badge>
      ),
    },
  ];

  return (
    <div className="space-y-4" data-testid="hr-variable-pay">
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="types">{tSafe("hr.variablePay.types", "Types")}</TabsTrigger>
          <TabsTrigger value="grid" data-testid="variable-pay-grid-tab">
            {tSafe("hr.variablePay.grid", "By day")}
          </TabsTrigger>
          <TabsTrigger value="entries" data-testid="variable-pay-entries-tab">
            {tSafe("hr.variablePay.entries", "Entries")}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="types" className="space-y-3">
          <p className="text-muted-foreground text-sm">
            {tSafe("hr.variablePay.typesHint", "A type by the day, the shift or the hour is worked out by each monthly pay run. A type given by hand takes amounts from the grid or a CSV file. Each type is one line on the payslip.")}
          </p>
          {canManage ? (
            <Button type="button" size="sm" onClick={() => setEditing("new")} data-testid="variable-pay-new-type">
              <Plus className="me-1.5 h-4 w-4" />
              {tSafe("hr.variablePay.newType", "New type")}
            </Button>
          ) : null}
          <DataTable
            data={list.types}
            columns={columns}
            keyField="id"
            toolbarLayout={header.toolbarLayout}
            appearance={header.appearance}
            onRowClick={canManage ? (type) => setEditing(type) : undefined}
            emptyMessage={tSafe("hr.variablePay.noTypes", "No types yet: tiffin by the day, a night shift allowance, a share of the service charge.")}
          />
        </TabsContent>
        <TabsContent value="grid">
          <VariablePayGridView key={version} canManage={canManage} onChanged={changed} />
        </TabsContent>
        <TabsContent value="entries">
          <VariablePayEntries key={version} canManage={canManage} types={list.types} people={options?.people ?? []} onChanged={changed} />
        </TabsContent>
      </Tabs>
      {editing ? (
        <VariablePayTypeDialog
          type={editing === "new" ? null : editing}
          options={options}
          onOpenChange={(open) => !open && setEditing(null)}
          onSaved={() => {
            setEditing(null);
            changed();
          }}
        />
      ) : null}
    </div>
  );
}
