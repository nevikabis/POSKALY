"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Gift } from "@/components/icons/i/gift";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { TableFrame } from "@/components/common/table-frame";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { BonusFormOptions, BonusTemplateView } from "@/lib/hr/bonus";
import type { PayRunList, PayRunSummary } from "@/lib/hr/pay-runs";
import { cn } from "@/lib/utils";
import { BonusTemplateDialog, NewBonusRunDialog } from "./bonus-dialogs";
import { useBonusLabels } from "./bonus-ui";
import { RUN_STATUS_BADGE } from "./pay-run-ui";
import { MUTED_BADGE } from "./pay-ui";

/**
 * HR → Payroll → Bonus (docs/HRM2_PLAN.md §4.5, E2): the bonus runs, each
 * a pay run of its own (a row opens its page), and the templates an owner
 * keeps for each festival. Shown only while Settings → HR → Festival
 * bonuses is on; `hr.give_bonus` makes them.
 */
export function BonusTab(_props: HrContentProps): ReactNode {
  const { tSafe, money, runStatus, basis } = useBonusLabels();
  const router = useRouter();
  const [options, setOptions] = useState<BonusFormOptions | null>(null);
  const [templates, setTemplates] = useState<BonusTemplateView[] | null>(null);
  const [runs, setRuns] = useState<PayRunList | null>(null);
  const [editing, setEditing] = useState<{ template: BonusTemplateView | null } | null>(null);
  const [creating, setCreating] = useState(false);
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload((value) => value + 1), []);

  useEffect(() => {
    let live = true;
    Promise.all([
      apiClient.get<BonusFormOptions>("/api/hr/bonus/form-options"),
      apiClient.get<{ items: BonusTemplateView[] }>("/api/hr/bonus/templates"),
      apiClient.get<PayRunList>("/api/hr/pay-runs", { query: { kind: "bonus" } }),
    ])
      .then(([form, list, bonusRuns]) => {
        if (!live) return;
        setOptions(form);
        setTemplates(list.items);
        setRuns(bonusRuns);
      })
      .catch((error) => live && toast.error(describeApiError(error, tSafe("hr.bonus.loadFailed", "The bonuses could not be loaded"))));
    return () => {
      live = false;
    };
  }, [reload, tSafe]);

  const canGive = options?.canGive ?? false;
  const header = buildAdminCommerceTableHeader({ title: tSafe("hr.bonus.runsTitle", "Bonus runs") });
  const columns: DataTableColumn<PayRunSummary>[] = [
    {
      id: "run",
      header: tSafe("hr.bonus.title", "Name of the bonus"),
      cell: (run) => (
        <div data-testid={`bonus-run-${run.number}`}>
          <span className={cn("font-medium", run.status === "void" && "text-muted-foreground line-through")}>{run.title ?? run.number}</span>
          <span className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
            <span className="font-mono">{run.number}</span>
            <span>· {tSafe("hr.payRuns.payDayIs", "Pay day {day}", { day: run.payDay })}</span>
            <span>· {run.location?.name ?? tSafe("hr.payRuns.everyBranch", "Every branch")}</span>
            <Badge variant="outline" className={RUN_STATUS_BADGE[run.status]}>
              {runStatus(run.status)}
            </Badge>
          </span>
        </div>
      ),
    },
    { id: "people", header: tSafe("hr.payRuns.people", "People"), cell: (run) => run.people, className: "hidden text-right tabular-nums sm:table-cell", headerClassName: "hidden text-right sm:table-cell" },
    { id: "net", header: tSafe("hr.payRuns.net", "Net pay"), cell: (run) => <span className="font-medium">{money(run.net)}</span>, className: "text-right tabular-nums", headerClassName: "text-right" },
  ];

  const rulesText = (template: BonusTemplateView) =>
    [
      template.basis === "fixed" ? money(template.value) : `${template.value}% · ${basis(template.basis)}`,
      template.minServiceMonths > 0 ? tSafe("hr.bonus.afterMonths", "after {months} months", { months: template.minServiceMonths }) : "",
      template.prorateByService ? tSafe("hr.bonus.prorated", "less under a year") : "",
      template.appliesTo.everyone ? "" : tSafe("hr.bonus.someDepartments", "Some departments"),
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <div className="space-y-6" data-testid="hr-bonus">
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-muted-foreground text-sm">{tSafe("hr.bonus.intro", "A festival bonus is paid in its own pay run, with its own payslips and payment, beside the month's pay.")}</p>
          {canGive && options ? (
            <Button type="button" size="sm" className="sm:ml-auto" onClick={() => setCreating(true)} data-testid="bonus-run-new">
              <Gift className="mr-1.5 h-4 w-4" />
              {tSafe("hr.bonus.newRun", "New bonus run")}
            </Button>
          ) : null}
        </div>
        <DataTable
          data={runs?.items ?? []}
          columns={columns}
          keyField="id"
          isLoading={!runs}
          toolbarLayout={header.toolbarLayout}
          appearance={header.appearance}
          onRowClick={(run) => router.push(`/hr/payroll/${run.id}`)}
          emptyMessage={tSafe("hr.bonus.runsEmpty", "No bonus runs yet.")}
        />
      </div>

      <div className="space-y-2" data-testid="bonus-templates">
        <div className="flex flex-wrap items-center gap-2">
          <div>
            <p className="font-medium">{tSafe("hr.bonus.templatesTitle", "Templates")}</p>
            <p className="text-muted-foreground text-xs">{tSafe("hr.bonus.templateHint", "How much the bonus is and who qualifies, kept to use again each festival.")}</p>
          </div>
          {canGive && options ? (
            <Button type="button" size="sm" variant="outline" className="sm:ml-auto" onClick={() => setEditing({ template: null })} data-testid="bonus-template-new">
              <Plus className="mr-1.5 h-4 w-4" />
              {tSafe("hr.bonus.newTemplate", "New template")}
            </Button>
          ) : null}
        </div>
        {templates && templates.length === 0 ? (
          <p className="text-muted-foreground text-sm">{tSafe("hr.bonus.templatesEmpty", "No templates yet: make your own for each festival.")}</p>
        ) : (
          <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("hr.bonus.templateName", "Name")}</TableHead>
                <TableHead>{tSafe("hr.bonus.basisLabel", "Amount")}</TableHead>
                <TableHead className="w-[1%]">
                  <span className="sr-only">{tSafe("common.actions", "Actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(templates ?? []).map((template) => (
                <TableRow key={template.id} data-testid={`bonus-template-${template.id}`}>
                  <TableCell className={cn("align-top whitespace-normal", !template.isActive && "text-muted-foreground")}>
                    {template.name}
                    {!template.isActive ? (
                      <Badge variant="outline" className={cn("ml-2", MUTED_BADGE)}>
                        {tSafe("hr.bonus.notInUse", "Not in use")}
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell className="align-top text-sm whitespace-normal">{rulesText(template)}</TableCell>
                  <TableCell className="align-top">
                    {canGive && options ? (
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => setEditing({ template })}
                        aria-label={tSafe("hr.bonus.editTemplate", "Change the template")}
                        title={tSafe("hr.bonus.editTemplate", "Change the template")}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
        )}
      </div>

      {editing && options ? <BonusTemplateDialog template={editing.template} options={options} onOpenChange={(open) => (open ? null : setEditing(null))} onSaved={refresh} /> : null}
      {creating && options ? <NewBonusRunDialog options={options} onOpenChange={setCreating} /> : null}
    </div>
  );
}
