"use client";

import { useCallback, useEffect, useState } from "react";
import { EmptyState } from "@/components/common/empty-state";
import { FactList } from "@/components/common/fact-list";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { IconTile } from "@/components/common/icon-tile";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { RecordHeader } from "@/components/common/record-header";
import { RecordLayout } from "@/components/common/record-layout";
import { RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, RECORD_ROW, type RecordColumn } from "@/components/common/record-list";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { DialogFoot, DialogProblem, RowMenu, UnitInput } from "@/components/gym/gym-ui";
import { Briefcase } from "@/components/icons/i/briefcase";
import { Calendar } from "@/components/icons/i/calendar";
import { FileText } from "@/components/icons/i/file-text";
import { MapPin } from "@/components/icons/i/map-pin";
import { User } from "@/components/icons/i/user";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { useOpenByAddress } from "@/hooks/use-open-by-address";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { useDays } from "@/lib/format/use-days";
import { useMoney } from "@/lib/format/use-money";
import { useShopToday } from "@/lib/format/use-shop-today";
import { blankProject, marginViewOf, num, projectBodyOf, type Decimal, type Project, type ProjectDraft, type ProjectStatement } from "@/lib/hardware/hardware-view";
import { TRADE_WORDS } from "@/lib/hardware/trade-api";
import { useCurrency } from "@/providers/currency-provider";
import { CustomerSearch, useHardwareT, type Ref } from "./pickers";

const STATUSES = ["open", "completed", "closed", "cancelled"] as const;
type Status = (typeof STATUSES)[number];
const DOC_KINDS = ["quotation", "sales_order", "delivery", "sale", "payment"] as const;
const COST_KINDS = ["material", "labour", "transport", "equipment", "other"] as const;

const STATUS_WORDS: Record<Status, string> = { open: "Open", completed: "Completed", closed: "Closed", cancelled: "Cancelled" };
const statusVariant = (status: Status) => (status === "open" ? "info" : status === "completed" ? "success" : "neutral");

/** The project's state as a dot and its word, the same in the list and on the record. */
function StatusBadge({ status }: { status: Status }) {
  const t = useHardwareT();
  return (
    <Badge variant={statusVariant(status)} dot>
      {t(`hardware.projects.statuses.${status}`, STATUS_WORDS[status])}
    </Badge>
  );
}

/**
 * BT Lane H Hardware (D-776): Sales → Projects, at `/sales/projects` (Settings → Inventory "Customer projects"; hardware
 * starts with it on). A customer's jobs, open first; `customers.edit` starts one. A project's page is its statement.
 *
 * POS-107 3E: a list that opens the record by its row; a new project is a dialog; a failed read says so with a retry.
 */
export function ProjectsPage({ canEdit }: { canEdit: boolean }) {
  const t = useHardwareT();
  const [status, setStatus] = useState<Status | "any">("open");
  const [word, setWord] = useState("");
  // BT HP2 (D-750): the projects of one trade's customers (every Contractor's sites).
  const [tradeType, setTradeType] = useState("");
  const [items, setItems] = useState<Project[] | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [adding, setAdding] = useState(false);
  const filtered = status !== "open" || word.trim() !== "" || tradeType !== "";

  const load = useCallback(async () => {
    try {
      const answer = await native(api.GET("/api/v1/projects", { params: { query: { status, ...(word.trim() ? { q: word.trim() } : {}), ...(tradeType ? { tradeType } : {}) } as never } }));
      setItems(answer.projects as Project[]);
      setFailure(null);
    } catch (error) {
      setFailure(error);
    }
  }, [status, word, tradeType]);
  useEffect(() => {
    const timer = setTimeout(() => void load(), 200);
    return () => clearTimeout(timer);
  }, [load]);
  const clear = () => {
    setStatus("open");
    setWord("");
    setTradeType("");
  };

  const columns: RecordColumn[] = [
    { key: "project", head: t("hardware.projects.projectHead", "Project"), icon: Briefcase, width: "minmax(0,1fr)" },
    { key: "customer", head: t("hardware.projects.customerHead", "Customer"), icon: User, width: "12rem" },
    { key: "site", head: t("hardware.projects.siteHead", "Site"), icon: MapPin, width: "10rem" },
    { key: "status", head: t("hardware.common.status", "Status"), width: "7.5rem" },
  ];
  const showBar = Boolean(items && (items.length > 0 || filtered)) || (!items && !failure);

  useOpenByAddress(() => setAdding(true), canEdit);
  return (
    <PageShell data-testid="hardware-projects">
      <PageHeader
        title={t("hardware.projects.title", "Projects")}
        count={items?.length}
        description={t("hardware.projects.shortDescription", "A customer's job in one place: orders, deliveries, payments and the profit.")}
        primary={canEdit ? <Button onClick={() => setAdding(true)}>{t("hardware.projects.add", "New project")}</Button> : undefined}
      />
      {showBar ? (
        <FiltersBar onClear={filtered ? clear : undefined}>
          <SearchField label={t("hardware.projects.search", "Search by name, number or customer")} value={word} onChange={setWord} />
          <NativeSelect aria-label={t("hardware.common.status", "Status")} value={status} onChange={(event) => setStatus(event.target.value as typeof status)}>
            <option value="any">{t("hardware.projects.anyStatus", "Any status")}</option>
            {STATUSES.map((value) => (
              <option key={value} value={value}>
                {t(`hardware.projects.statuses.${value}`, STATUS_WORDS[value])}
              </option>
            ))}
          </NativeSelect>
          <NativeSelect aria-label={t("hardware.trade.title", "Trade type")} value={tradeType} onChange={(event) => setTradeType(event.target.value)} data-testid="projects-trade-filter">
            <option value="">{t("hardware.trade.anyTrade", "Any trade")}</option>
            {TRADE_WORDS.map((entry) => (
              <option key={entry.key} value={entry.key}>
                {t(`hardware.trade.words.${entry.key}`, entry.label)}
              </option>
            ))}
          </NativeSelect>
        </FiltersBar>
      ) : null}
      {failure ? (
        <EmptyState kind="error" title={t("hardware.projects.loadFailed", "The projects could not be loaded")} failure={failure} onRetry={() => void load()} retryLabel={t("hardware.common.retry", "Try again")} />
      ) : items && items.length === 0 ? (
        filtered ? (
          <EmptyState kind="filtered" icon={<Briefcase />} title={t("hardware.projects.noMatch", "No project matches")} primary={<Button variant="secondary" onClick={clear}>{t("hardware.common.clearFilters", "Clear filters")}</Button>} />
        ) : (
          <EmptyState
            kind="empty"
            icon={<Briefcase />}
            title={t("hardware.projects.emptyTitle", "No projects yet")}
            description={t("hardware.projects.emptyHelp", "A project gathers one customer's job: the quotation, orders, deliveries and payments, and the costs you carry.")}
            primary={canEdit ? <Button onClick={() => setAdding(true)}>{t("hardware.projects.add", "New project")}</Button> : undefined}
          />
        )
      ) : (
        <RecordList columns={columns} aria-busy={!items}>
          {items ? (
            <RecordRows>
              {items.map((project) => (
                <li key={project.id} data-testid="project-row">
                  <Link href={`/sales/projects/${project.id}`} className={`${RECORD_ROW} outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset`}>
                    <RecordLead mark={<IconTile size="sm" icon={<Briefcase />} />}>
                      <span className="block truncate text-body font-semibold text-ink">{project.name}</span>
                      <span className="block truncate text-caption font-normal text-ink-3">{project.number}</span>
                      <RecordFold className="truncate text-caption">{[project.customerName, project.siteAddress].filter(Boolean).join(" · ")}</RecordFold>
                    </RecordLead>
                    <RecordCell className="flex-col items-start justify-center gap-0 text-body text-ink">
                      <span className="w-full truncate">{project.customerName}</span>
                      {project.tradeTypeLabel ? <span className="w-full truncate text-caption text-ink-3">{project.tradeTypeLabel}</span> : null}
                    </RecordCell>
                    <RecordCell className="text-body text-ink-2">
                      <span className="truncate">{project.siteAddress}</span>
                    </RecordCell>
                    <RecordEnd>
                      <StatusBadge status={project.status} />
                    </RecordEnd>
                  </Link>
                </li>
              ))}
            </RecordRows>
          ) : (
            <RecordLoading rows={6} face />
          )}
        </RecordList>
      )}
      {adding ? (
        <NewProjectDialog
          onClose={() => setAdding(false)}
          onSaved={() => {
            setAdding(false);
            void load();
          }}
        />
      ) : null}
    </PageShell>
  );
}

function NewProjectDialog({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const t = useHardwareT();
  const { currency } = useCurrency();
  const [draft, setDraft] = useState<ProjectDraft>(blankProject());
  const [customer, setCustomer] = useState<Ref | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ready = Boolean(customer && draft.name.trim());

  const save = async () => {
    if (!customer || !ready) return;
    setBusy(true);
    setProblem(null);
    try {
      await native(api.POST("/api/v1/projects", { body: projectBodyOf({ ...draft, customerId: customer.id }) as never }));
      toast.success(t("hardware.projects.startedToast", "{name} started", { name: draft.name.trim() }));
      onSaved();
    } catch (error) {
      setProblem(describeApiError(error, t("hardware.projects.saveFailed", "The project could not be saved")));
      setBusy(false);
    }
  };

  return (
    <FormDialog
      size="sm"
      testId="project-editor"
      title={t("hardware.projects.newTitle", "New project")}
      description={t("hardware.projects.newText", "A customer's job. Link its documents and add its costs once it is started.")}
      onClose={onClose}
      foot={<DialogFoot formId="new-project-form" cancel={t("hardware.common.cancel", "Cancel")} verb={t("hardware.projects.startVerb", "Start project")} onCancel={onClose} busy={busy} disabled={!ready} />}
    >
      <form
        id="new-project-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <FormSection>
          <CustomerSearch label={t("hardware.projects.customer", "Customer")} picked={customer} onPick={setCustomer} />
          <FormField id="new-project-name" label={t("hardware.projects.name", "Project name")}>
            <Input id="new-project-name" value={draft.name} maxLength={120} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
          </FormField>
          <FormField id="new-project-site" label={t("hardware.projects.site", "Site address")}>
            <Input id="new-project-site" value={draft.siteAddress} maxLength={200} onChange={(event) => setDraft({ ...draft, siteAddress: event.target.value })} />
          </FormField>
          <FormField id="new-project-budget" label={t("hardware.projects.budget", "Budget")} help={t("hardware.projects.budgetHelp", "Leave empty if there is none.")}>
            <UnitInput id="new-project-budget" unit={currency.code} inputMode="decimal" value={draft.budget} onChange={(event) => setDraft({ ...draft, budget: event.target.value.replace(/[^\d.]/g, "") })} />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="new-project-start" label={t("hardware.projects.start", "Start")}>
              <DateField id="new-project-start" clearable value={draft.startOn} onChange={(value) => setDraft({ ...draft, startOn: value })} />
            </FormField>
            <FormField id="new-project-end" label={t("hardware.projects.end", "End")}>
              <DateField id="new-project-end" clearable value={draft.endOn} onChange={(value) => setDraft({ ...draft, endOn: value })} />
            </FormField>
          </div>
          <DialogProblem>{problem}</DialogProblem>
        </FormSection>
      </form>
    </FormDialog>
  );
}

/** A project's statement: its figures, documents (with "link a document"), its own costs, and its status. */
export function ProjectStatementPage({ projectId, canEdit }: { projectId: string; canEdit: boolean }) {
  const t = useHardwareT();
  const money = useMoney();
  const days = useDays();
  const [statement, setStatement] = useState<ProjectStatement | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [linking, setLinking] = useState(false);
  const [adding, setAdding] = useState(false);
  const [voiding, setVoiding] = useState<ProjectStatement["costs"][number] | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setStatement((await native(api.GET("/api/v1/projects/{projectId}", { params: { path: { projectId } } }))) as ProjectStatement);
      setFailure(null);
    } catch (error) {
      setFailure(error);
    }
  }, [projectId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (failure) {
    return (
      <PageShell width="record" data-testid="project-statement">
        <EmptyState kind="error" title={t("hardware.projects.recordFailed", "The project could not be loaded")} failure={failure} onRetry={() => void load()} retryLabel={t("hardware.common.retry", "Try again")} />
      </PageShell>
    );
  }
  if (!statement) {
    return (
      <PageShell width="record" data-testid="project-statement" aria-busy="true">
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </PageShell>
    );
  }

  const { project, documents, costs, figures } = statement;
  const amountOf = (key: string) => num(figures[key] as Decimal | null);
  const margin = marginViewOf(figures);
  const changeStatus = async (status: Status) => {
    setBusy(true);
    try {
      await native(api.PUT("/api/v1/projects/{projectId}", { params: { path: { projectId } }, body: { name: project.name, siteAddress: project.siteAddress, budget: project.budget === null ? null : num(project.budget), startOn: project.startOn, endOn: project.endOn, note: project.note, status } as never }));
      setCancelling(false);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("hardware.projects.saveFailed", "The project could not be saved")));
    } finally {
      setBusy(false);
    }
  };
  const voidCost = async (cost: ProjectStatement["costs"][number]) => {
    setBusy(true);
    try {
      setStatement((await native(api.POST("/api/v1/projects/{projectId}/costs/{costId}/void", { params: { path: { projectId, costId: cost.id } } }))) as ProjectStatement);
      setVoiding(null);
    } catch (error) {
      toast.error(describeApiError(error, t("hardware.projects.costFailed", "The cost could not be changed")));
    } finally {
      setBusy(false);
    }
  };

  const more = canEdit
    ? [
        project.status === "open" ? { key: "completed", label: t("hardware.projects.mark.completed", "Mark completed"), onSelect: () => void changeStatus("completed") } : null,
        project.status !== "open" ? { key: "open", label: t("hardware.projects.mark.open", "Reopen"), onSelect: () => void changeStatus("open") } : null,
        project.status === "open" || project.status === "completed" ? { key: "closed", label: t("hardware.projects.mark.closed", "Close"), onSelect: () => void changeStatus("closed") } : null,
        project.status !== "cancelled" ? { key: "cancelled", label: t("hardware.projects.mark.cancelled", "Cancel"), destructive: true, onSelect: () => setCancelling(true) } : null,
      ].filter((entry): entry is NonNullable<typeof entry> => entry !== null)
    : [];

  const documentColumns: RecordColumn[] = [
    { key: "document", head: t("hardware.projects.documentHead", "Document"), icon: FileText, width: "minmax(0,1fr)" },
    { key: "state", head: t("hardware.common.status", "Status"), width: "8rem" },
    { key: "total", head: t("hardware.projects.totalHead", "Total"), width: "9rem", end: true },
    { key: "due", head: t("hardware.projects.dueHead", "Due"), width: "9rem", end: true },
  ];
  const costColumns: RecordColumn[] = [
    { key: "what", head: t("hardware.projects.costDescription", "What it was"), width: "minmax(0,1fr)" },
    { key: "day", head: t("hardware.projects.costDay", "Day"), icon: Calendar, width: "7rem" },
    { key: "kind", head: t("hardware.projects.costKind", "Kind"), width: "8rem" },
    { key: "amount", head: t("hardware.projects.costAmount", "Amount"), width: "9rem", end: true },
    { key: "act", width: "4rem" },
  ];

  return (
    <PageShell width="record" data-testid="project-statement">
      <RecordHeader
        thumb={<IconTile size="lg" icon={<Briefcase />} />}
        title={project.name}
        status={<StatusBadge status={project.status} />}
        meta={[project.customerName, project.siteAddress, project.number]}
        primary={canEdit ? <Button onClick={() => setLinking(true)}>{t("hardware.projects.addDocument", "Add document")}</Button> : undefined}
        more={more}
      >
        <StatStrip hideWhenEmpty>
          <StatStripCell strong label={t("hardware.projects.figures.invoiced", "Invoiced")} value={money(amountOf("invoiced"))} empty={amountOf("invoiced") === 0} />
          <StatStripCell label={t("hardware.projects.figures.paidOnSales", "Paid")} value={money(amountOf("paidOnSales"))} empty={amountOf("paidOnSales") === 0} />
          <StatStripCell label={t("hardware.projects.figures.outstanding", "Outstanding")} value={money(amountOf("outstanding"))} empty={amountOf("outstanding") === 0} />
          {figures.budgetLeft !== null ? <StatStripCell label={t("hardware.projects.figures.budgetLeft", "Budget left")} value={money(amountOf("budgetLeft"))} tone={amountOf("budgetLeft") < 0 ? "rose" : undefined} /> : null}
        </StatStrip>
      </RecordHeader>
      {margin.kind === "costsAhead" ? (
        <p className="text-small text-ink-2" data-testid="project-costs-ahead">
          {t("hardware.projects.costsAhead", "Costs are ahead of invoices by {amount}.", { amount: money(margin.by) })}
        </p>
      ) : null}
      <RecordLayout
        railLabel={t("hardware.projects.railLabel", "Project details")}
        rail={
          <FactList
            title={t("hardware.projects.details", "Details")}
            facts={[
              { key: "quoted", label: t("hardware.projects.figures.quoted", "Quoted"), value: amountOf("quoted") > 0 ? money(amountOf("quoted")) : "" },
              { key: "ordered", label: t("hardware.projects.figures.ordered", "Ordered"), value: amountOf("ordered") > 0 ? money(amountOf("ordered")) : "" },
              { key: "returned", label: t("hardware.projects.figures.returned", "Returned"), value: amountOf("returned") > 0 ? money(amountOf("returned")) : "" },
              { key: "cost", label: t("hardware.projects.figures.cost", "Cost"), value: amountOf("cost") > 0 ? money(amountOf("cost")) : "" },
              { key: "profit", label: t("hardware.projects.figures.profit", "Profit"), value: amountOf("cost") > 0 || amountOf("invoiced") > 0 ? money(amountOf("profit")) : "" },
              { key: "margin", label: t("hardware.projects.figures.margin", "Margin"), value: margin.kind === "margin" ? `${margin.percent.toLocaleString("en-US", { maximumFractionDigits: 1 })}%` : "" },
              { key: "budget", label: t("hardware.projects.budget", "Budget"), value: project.budget !== null ? money(num(project.budget)) : "" },
              { key: "dates", label: t("hardware.projects.dates", "Dates"), value: project.startOn && project.endOn ? days.range(project.startOn, project.endOn) : project.startOn ? t("hardware.projects.startsOn", "From {day}", { day: days.short(project.startOn) }) : project.endOn ? t("hardware.projects.endsOn", "Until {day}", { day: days.short(project.endOn) }) : "" },
              { key: "note", label: t("hardware.common.note", "Note"), value: project.note ?? "" },
            ]}
          />
        }
      >
        <section className="space-y-3" data-testid="project-documents">
          <h2 className="text-title-3 font-semibold text-ink">{t("hardware.projects.documents", "Documents")}</h2>
          {documents.length === 0 ? (
            <EmptyState
              kind="empty"
              variant="inline"
              icon={<FileText />}
              title={t("hardware.projects.noDocumentsTitle", "No document linked")}
              description={t("hardware.projects.noDocuments", "Link the quotation, orders, deliveries, invoices and payments of this job by their numbers.")}
              primary={canEdit ? <Button variant="secondary" onClick={() => setLinking(true)}>{t("hardware.projects.addDocument", "Add document")}</Button> : undefined}
            />
          ) : (
            <RecordList columns={documentColumns}>
              <RecordRows>
                {documents.map((doc) => (
                  <li key={`${doc.kind}-${doc.id}`} className={RECORD_ROW}>
                    <RecordLead>
                      <span className="block truncate text-body font-semibold text-ink">{doc.number}</span>
                      <span className="block truncate text-caption text-ink-3">
                        {t(`hardware.projects.docKinds.${doc.kind}`, doc.kind)}
                        {doc.viaOrder ? ` · ${t("hardware.projects.viaOrder", "from the order")}` : ""}
                        <span className="@3xl/records:hidden">{` · ${doc.status}`}</span>
                      </span>
                    </RecordLead>
                    <RecordCell className="text-ink-2">{doc.status}</RecordCell>
                    <RecordCell end>{doc.kind === "delivery" ? "" : money(doc.total)}</RecordCell>
                    <RecordCell end>{doc.due !== null && num(doc.due) > 0 ? money(doc.due) : ""}</RecordCell>
                    <RecordEnd className="@3xl/records:hidden">
                      <span className="text-body tabular-nums text-ink">{doc.kind === "delivery" ? "" : money(doc.total)}</span>
                    </RecordEnd>
                  </li>
                ))}
              </RecordRows>
            </RecordList>
          )}
        </section>
        <section className="space-y-3" data-testid="project-costs">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-title-3 font-semibold text-ink">{t("hardware.projects.costs", "Costs")}</h2>
            {canEdit && costs.length > 0 ? (
              <Button variant="secondary" size="sm" onClick={() => setAdding(true)}>
                {t("hardware.projects.addCost", "Add cost")}
              </Button>
            ) : null}
          </div>
          {costs.length === 0 ? (
            <EmptyState
              kind="empty"
              variant="inline"
              icon={<Briefcase />}
              title={t("hardware.projects.noCostsTitle", "No costs yet")}
              description={t("hardware.projects.noCosts", "Labour, transport and anything else you pay for this job. They count against its profit.")}
              primary={canEdit ? <Button variant="secondary" onClick={() => setAdding(true)}>{t("hardware.projects.addCost", "Add cost")}</Button> : undefined}
            />
          ) : (
            <RecordList columns={costColumns}>
              <RecordRows>
                {costs.map((row) => (
                  <li key={row.id} className={RECORD_ROW} data-testid="project-cost-row">
                    <RecordLead>
                      <span className={`block truncate text-body font-semibold ${row.status === "void" ? "text-ink-3 line-through" : "text-ink"}`}>{row.description}</span>
                      <span className="block truncate text-caption text-ink-3 @3xl/records:hidden">
                        {days.short(row.day)} · {t(`hardware.projects.costKinds.${row.kind}`, row.kind)} · {money(row.amount)}
                      </span>
                    </RecordLead>
                    <RecordCell className="text-ink-2">{days.short(row.day)}</RecordCell>
                    <RecordCell className="text-ink-2">{t(`hardware.projects.costKinds.${row.kind}`, row.kind)}</RecordCell>
                    <RecordCell end className={row.status === "void" ? "text-ink-3 line-through" : undefined}>
                      {money(row.amount)}
                    </RecordCell>
                    <RecordEnd className="@3xl/records:justify-center">
                      {row.status === "void" ? (
                        <Badge variant="neutral" dot>
                          {t("hardware.common.voided", "Voided")}
                        </Badge>
                      ) : canEdit ? (
                        <RowMenu label={t("hardware.projects.costActions", "More actions for {what}", { what: row.description })} actions={[{ label: t("hardware.common.void", "Void"), destructive: true, onSelect: () => setVoiding(row) }]} />
                      ) : null}
                    </RecordEnd>
                  </li>
                ))}
              </RecordRows>
            </RecordList>
          )}
        </section>
      </RecordLayout>
      {linking ? (
        <LinkDocumentDialog
          projectId={projectId}
          onClose={() => setLinking(false)}
          onLinked={(next) => {
            setStatement(next);
            setLinking(false);
          }}
        />
      ) : null}
      {adding ? (
        <AddCostDialog
          projectId={projectId}
          onClose={() => setAdding(false)}
          onAdded={(next) => {
            setStatement(next);
            setAdding(false);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={voiding !== null}
        onOpenChange={(open) => (open ? undefined : setVoiding(null))}
        type="warning"
        title={t("hardware.projects.voidCostAsk", "Void this cost?")}
        description={t("hardware.projects.voidCostHelp", "{what}, {amount}. It stays on the list, struck through, and no longer counts against the profit.", { what: voiding?.description ?? "", amount: money(voiding?.amount ?? 0) })}
        confirmText={t("hardware.common.void", "Void")}
        cancelText={t("hardware.common.cancel", "Cancel")}
        loading={busy}
        onConfirm={() => voiding && void voidCost(voiding)}
      />
      <ConfirmDialog
        open={cancelling}
        onOpenChange={setCancelling}
        type="warning"
        title={t("hardware.projects.cancelAsk", "Cancel {name}?", { name: project.name })}
        description={t("hardware.projects.cancelHelp", "The project is marked cancelled. Its documents and costs stay as they are, and you can reopen it.")}
        confirmText={t("hardware.projects.cancelVerb", "Cancel project")}
        cancelText={t("hardware.projects.keepProject", "Keep it")}
        loading={busy}
        onConfirm={() => void changeStatus("cancelled")}
      />
    </PageShell>
  );
}

const DOC_WORDS: Record<(typeof DOC_KINDS)[number], string> = { quotation: "Quotation", sales_order: "Sales order", delivery: "Delivery", sale: "Invoice", payment: "Payment" };
const COST_WORDS: Record<(typeof COST_KINDS)[number], string> = { material: "Material", labour: "Labour", transport: "Transport", equipment: "Equipment", other: "Other" };

/** Link a document to the project by its number (the server finds it). */
function LinkDocumentDialog({ projectId, onClose, onLinked }: { projectId: string; onClose: () => void; onLinked: (statement: ProjectStatement) => void }) {
  const t = useHardwareT();
  const [docKind, setDocKind] = useState<(typeof DOC_KINDS)[number]>("sale");
  const [docNumber, setDocNumber] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async () => {
    if (!docNumber.trim()) return;
    setBusy(true);
    setProblem(null);
    try {
      const next = (await native(api.POST("/api/v1/projects/{projectId}/links", { params: { path: { projectId } }, body: { docKind, docNumber: docNumber.trim() } }))) as ProjectStatement;
      toast.success(t("hardware.projects.linkedToast", "{number} added", { number: docNumber.trim() }));
      onLinked(next);
    } catch (error) {
      setProblem(describeApiError(error, t("hardware.projects.linkFailed", "The document could not be linked")));
      setBusy(false);
    }
  };
  return (
    <FormDialog
      size="sm"
      testId="project-link"
      title={t("hardware.projects.addDocument", "Add document")}
      description={t("hardware.projects.linkText", "Type the document's number as printed on it.")}
      onClose={onClose}
      foot={<DialogFoot formId="link-document-form" cancel={t("hardware.common.cancel", "Cancel")} verb={t("hardware.projects.link", "Add to project")} onCancel={onClose} busy={busy} disabled={!docNumber.trim()} />}
    >
      <form
        id="link-document-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <FormSection>
          <FormField id="link-doc-kind" label={t("hardware.projects.docKind", "Document")}>
            <NativeSelect id="link-doc-kind" value={docKind} onChange={(event) => setDocKind(event.target.value as typeof docKind)}>
              {DOC_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {t(`hardware.projects.docKinds.${kind}`, DOC_WORDS[kind])}
                </option>
              ))}
            </NativeSelect>
          </FormField>
          <FormField id="link-doc-number" label={t("hardware.projects.docNumber", "Document number")} help={t("hardware.projects.docNumberHelp", "For example INV-0012 or DN-0031.")}>
            <Input id="link-doc-number" autoFocus autoComplete="off" value={docNumber} onChange={(event) => setDocNumber(event.target.value)} />
          </FormField>
          <DialogProblem>{problem}</DialogProblem>
        </FormSection>
      </form>
    </FormDialog>
  );
}

/** A cost the shop carries for the job: its kind, the day, what it was and the amount. */
function AddCostDialog({ projectId, onClose, onAdded }: { projectId: string; onClose: () => void; onAdded: (statement: ProjectStatement) => void }) {
  const t = useHardwareT();
  const today = useShopToday();
  const { currency } = useCurrency();
  const [cost, setCost] = useState({ kind: "labour" as (typeof COST_KINDS)[number], day: today, description: "", amount: "" });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ready = cost.description.trim() !== "" && Number(cost.amount) > 0;
  const save = async () => {
    if (!ready) return;
    setBusy(true);
    setProblem(null);
    try {
      const next = (await native(api.POST("/api/v1/projects/{projectId}/costs", { params: { path: { projectId } }, body: { kind: cost.kind, day: cost.day, description: cost.description.trim(), amount: Number(cost.amount) } }))) as ProjectStatement;
      toast.success(t("hardware.projects.costAdded", "Cost added"));
      onAdded(next);
    } catch (error) {
      setProblem(describeApiError(error, t("hardware.projects.costFailed", "The cost could not be added")));
      setBusy(false);
    }
  };
  return (
    <FormDialog
      size="sm"
      testId="project-cost"
      title={t("hardware.projects.addCost", "Add cost")}
      description={t("hardware.projects.costText", "Something you paid for this job. It counts against the profit.")}
      onClose={onClose}
      foot={<DialogFoot formId="add-cost-form" cancel={t("hardware.common.cancel", "Cancel")} verb={t("hardware.projects.addCost", "Add cost")} onCancel={onClose} busy={busy} disabled={!ready} />}
    >
      <form
        id="add-cost-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <FormSection>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="cost-kind" label={t("hardware.projects.costKind", "Kind")}>
              <NativeSelect id="cost-kind" value={cost.kind} onChange={(event) => setCost({ ...cost, kind: event.target.value as typeof cost.kind })}>
                {COST_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {t(`hardware.projects.costKinds.${kind}`, COST_WORDS[kind])}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
            <FormField id="cost-day" label={t("hardware.projects.costDay", "Day")}>
              <DateField id="cost-day" value={cost.day} onChange={(value) => setCost({ ...cost, day: value })} />
            </FormField>
          </div>
          <FormField id="cost-what" label={t("hardware.projects.costDescription", "What it was")}>
            <Input id="cost-what" autoFocus maxLength={200} value={cost.description} onChange={(event) => setCost({ ...cost, description: event.target.value })} />
          </FormField>
          <FormField id="cost-amount" label={t("hardware.projects.costAmount", "Amount")}>
            <UnitInput id="cost-amount" unit={currency.code} inputMode="decimal" value={cost.amount} onChange={(event) => setCost({ ...cost, amount: event.target.value.replace(/[^\d.]/g, "") })} />
          </FormField>
          <DialogProblem>{problem}</DialogProblem>
        </FormSection>
      </form>
    </FormDialog>
  );
}
