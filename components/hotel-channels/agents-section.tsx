"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { PagePrimary } from "@/components/common/section-page";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { Briefcase } from "@/components/icons/i/briefcase";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { hGet, hPost, hPut, num } from "@/lib/hotel/hotel-api";
import { AGENT_KINDS, COMMISSION_BASES, PAY_METHODS, termsOf, type Agent, type AgentStatement, type ChannelBranch, type ChannelCan } from "./channel-view";
import { cn } from "@/lib/utils";
import { useCurrencyFormatter } from "@/providers/currency-provider";

interface AgentDraft {
  id: string | null;
  kind: Agent["kind"];
  name: string;
  commissionBasis: Agent["commissionBasis"];
  value: string;
  paymentTermsDays: string;
  phone: string;
  email: string;
  note: string;
}

const blank = (): AgentDraft => ({ id: null, kind: "agent", name: "", commissionBasis: "percent", value: "10", paymentTermsDays: "30", phone: "", email: "", note: "" });
const draftOf = (agent: Agent): AgentDraft => ({
  id: agent.id,
  kind: agent.kind,
  name: agent.name,
  commissionBasis: agent.commissionBasis,
  value: String(termsOf(agent).value),
  paymentTermsDays: String(agent.paymentTermsDays),
  phone: agent.phone ?? "",
  email: agent.email ?? "",
  note: agent.note ?? "",
});

/**
 * BT Wave 3 Lane H4 (D-788): travel agents, companies and OTAs: the list, add or change one (commission percent or per
 * room-night, payment terms), archive; an agent's statement (bookings, room-nights, revenue, commission accrued, paid, due) and
 * a commission payment (once per request key). The commission itself accrues at check-out.
 */
export function AgentsSection({ can, branches, workingBranchId }: { can: ChannelCan; branches: ChannelBranch[]; workingBranchId: string | null }) {
  const t = useFallbackTranslator(useTranslations());
  const money = useCurrencyFormatter();
  const [agents, setAgents] = useState<Agent[]>([]);
  const [q, setQ] = useState("");
  const [draft, setDraft] = useState<AgentDraft | null>(null);
  const [statement, setStatement] = useState<AgentStatement | null>(null);
  const [pay, setPay] = useState<{ amount: string; method: string; reference: string; locationId: string; key: string } | null>(null);
  const columns: RecordColumn[] = [
    { key: "name", head: t("hotelChannels.agents.name", "Name"), width: "minmax(0,1fr)" },
    { key: "kind", head: t("hotelChannels.agents.kindLabel", "Kind"), width: "9rem" },
    { key: "commission", head: t("hotelChannels.agents.basis", "Commission"), width: "minmax(0,14rem)" },
    { key: "terms", head: t("hotelChannels.agents.terms", "Payment terms (days)"), width: "10rem" },
    ...(can.agents ? [{ key: "actions", width: "17rem" }] : []),
  ];

  const load = useCallback(async () => {
    try {
      setAgents((await hGet<{ agents: Agent[] }>("/agents", { q: q.trim() || undefined })).agents);
    } catch (error) {
      toast.error(describeApiError(error, t("hotelChannels.loadFailed", "It could not be loaded")));
    }
  }, [q, t]);
  useEffect(() => void load(), [load]);

  const open = async (agent: Agent) => {
    try {
      setStatement(await hGet<AgentStatement>(`/agents/${agent.id}/statement`));
    } catch (error) {
      toast.error(describeApiError(error, t("hotelChannels.loadFailed", "It could not be loaded")));
    }
  };

  const save = async (value: AgentDraft) => {
    const body = {
      kind: value.kind,
      name: value.name.trim(),
      commissionBasis: value.commissionBasis,
      ...(value.commissionBasis === "percent" ? { commissionPercent: Number(value.value) } : {}),
      ...(value.commissionBasis === "per_night" ? { commissionPerNight: Number(value.value) } : {}),
      paymentTermsDays: Number(value.paymentTermsDays) || 0,
      phone: value.phone.trim() || null,
      email: value.email.trim() || null,
      note: value.note.trim() || null,
    };
    try {
      if (value.id) await hPut(`/agents/${value.id}`, body);
      else await hPost("/agents", body);
      setDraft(null);
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("hotelChannels.saveFailed", "It could not be saved")));
    }
  };

  const archive = async (agent: Agent) => {
    try {
      await hPost(`/agents/${agent.id}/status`, { status: agent.status === "active" ? "archived" : "active" });
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("hotelChannels.saveFailed", "It could not be saved")));
    }
  };

  const recordPayment = async () => {
    if (!statement || !pay) return;
    try {
      setStatement(await hPost<AgentStatement>(`/agents/${statement.agent.id}/payments`, { locationId: pay.locationId, amount: Number(pay.amount), method: pay.method, reference: pay.reference.trim() || null, requestKey: pay.key }));
      setPay(null);
    } catch (error) {
      toast.error(describeApiError(error, t("hotelChannels.saveFailed", "It could not be saved")));
    }
  };

  const kindLabel = (kind: Agent["kind"]) => ({ agent: t("hotelChannels.agents.kinds.agent", "Travel agent"), company: t("hotelChannels.agents.kinds.company", "Company"), ota: t("hotelChannels.agents.kinds.ota", "OTA") })[kind];
  const termsLabel = (agent: Agent) => {
    const terms = termsOf(agent);
    if (terms.basis === "percent") return t("hotelChannels.agents.percentOf", "{value}% of room revenue", { value: terms.value });
    if (terms.basis === "per_night") return t("hotelChannels.agents.perNight", "{value} per room-night", { value: terms.value.toLocaleString() });
    return t("hotelChannels.agents.noCommission", "No commission");
  };

  return (
    <div className="space-y-4">
      <PagePrimary>{can.agents ? <Button onClick={() => setDraft(blank())}>{t("hotelChannels.agents.add", "Add an agent")}</Button> : null}</PagePrimary>
      <FiltersBar>
        <SearchField label={t("hotelChannels.agents.search", "Search by name or phone")} value={q} onChange={setQ} />
      </FiltersBar>

      {agents.length === 0 ? (
        q.trim() ? (
          <EmptyState kind="filtered" icon={<Briefcase />} title={t("hotelChannels.agents.noMatch", "No agent matches this search")} />
        ) : (
          <EmptyState kind="empty" icon={<Briefcase />} title={t("hotelChannels.agents.empty", "No agents yet")} description={t("hotelChannels.agents.emptyText", "Travel agents, companies and OTAs that send you guests are listed here, with their commission and payment terms.")} />
        )
      ) : (
        <RecordList columns={columns}>
          <RecordRows>
            {agents.map((agent) => (
              <li key={agent.id}>
                <div className={cn(RECORD_ROW, "hover:bg-card")}>
                  <RecordLead>
                    <span className="block truncate text-body font-semibold text-ink">{agent.name}</span>
                    <RecordFold className="text-caption">{kindLabel(agent.kind)} · {termsLabel(agent)}</RecordFold>
                  </RecordLead>
                  <RecordCell><Badge variant="secondary">{kindLabel(agent.kind)}</Badge></RecordCell>
                  <RecordCell className="text-ink-2">{termsLabel(agent)}</RecordCell>
                  <RecordCell className="text-ink-2">{agent.paymentTermsDays}</RecordCell>
                  {can.agents ? (
                    <RecordEnd>
                      <span className="flex flex-wrap justify-end gap-1">
                        <Button variant="secondary" onClick={() => void open(agent)}>{t("hotelChannels.agents.statement", "Statement")}</Button>
                        <Button variant="ghost" onClick={() => setDraft(draftOf(agent))}>{t("hotelChannels.edit", "Edit")}</Button>
                        <Button variant="ghost" onClick={() => void archive(agent)}>{t("hotelChannels.agents.archive", "Archive")}</Button>
                      </span>
                    </RecordEnd>
                  ) : null}
                </div>
              </li>
            ))}
          </RecordRows>
        </RecordList>
      )}

      {draft ? (
        <FormDialog
          size="lg"
          title={draft.id ? t("hotelChannels.edit", "Edit") : t("hotelChannels.agents.add", "Add an agent")}
          onClose={() => setDraft(null)}
          testId="agent-form"
          foot={
            <>
              <Button variant="secondary" onClick={() => setDraft(null)}>{t("hotelChannels.cancel", "Cancel")}</Button>
              <Button onClick={() => void save(draft)} disabled={!draft.name.trim()}>{t("hotelChannels.save", "Save")}</Button>
            </>
          }
        >
          <FormSection>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="agent-kind" label={t("hotelChannels.agents.kindLabel", "Kind")}>
                <NativeSelect id="agent-kind" value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as Agent["kind"] })}>
                  {AGENT_KINDS.map((kind) => <option key={kind} value={kind}>{kindLabel(kind)}</option>)}
                </NativeSelect>
              </FormField>
              <FormField id="agent-name" label={t("hotelChannels.agents.name", "Name")}>
                <Input id="agent-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
              </FormField>
              <FormField id="agent-basis" label={t("hotelChannels.agents.basis", "Commission")}>
                <NativeSelect id="agent-basis" value={draft.commissionBasis} onChange={(event) => setDraft({ ...draft, commissionBasis: event.target.value as Agent["commissionBasis"] })}>
                  {COMMISSION_BASES.map((basis) => <option key={basis} value={basis}>{{ percent: t("hotelChannels.agents.bases.percent", "Percent of room revenue"), per_night: t("hotelChannels.agents.bases.perNight", "Fixed per room-night"), none: t("hotelChannels.agents.bases.none", "None") }[basis]}</option>)}
                </NativeSelect>
              </FormField>
              {/* HC lane C (D-812, L-03): the commission and the payment days say what they are, with their unit. */}
              {draft.commissionBasis !== "none" ? (
                <FormField id="agent-value" label={draft.commissionBasis === "percent" ? t("hotelChannels.agents.valuePercent", "Commission (% of room revenue)") : t("hotelChannels.agents.valuePerNight", "Commission per room-night (amount)")}>
                  <Input id="agent-value" inputMode="decimal" value={draft.value} onChange={(event) => setDraft({ ...draft, value: event.target.value })} />
                </FormField>
              ) : null}
              <FormField id="agent-terms" label={t("hotelChannels.agents.termsLabel", "Pay the commission within (days after check-out)")}>
                <Input id="agent-terms" inputMode="numeric" value={draft.paymentTermsDays} onChange={(event) => setDraft({ ...draft, paymentTermsDays: event.target.value })} />
              </FormField>
              <FormField id="agent-phone" label={t("hotelChannels.agents.phone", "Phone")}>
                <Input id="agent-phone" value={draft.phone} onChange={(event) => setDraft({ ...draft, phone: event.target.value })} />
              </FormField>
              <FormField id="agent-email" label={t("hotelChannels.agents.email", "Email")}>
                <Input id="agent-email" value={draft.email} onChange={(event) => setDraft({ ...draft, email: event.target.value })} />
              </FormField>
              <FormField id="agent-note" label={t("hotelChannels.agents.note", "Note")} className="sm:col-span-2">
                <Input id="agent-note" value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} />
              </FormField>
            </div>
          </FormSection>
        </FormDialog>
      ) : null}

      {statement ? (
        <FormDialog
          size="lg"
          title={statement.agent.name}
          onClose={() => { setStatement(null); setPay(null); }}
          testId="agent-statement"
          foot={
            <>
              <Button variant="secondary" onClick={() => { setStatement(null); setPay(null); }}>{t("hotelChannels.close", "Close")}</Button>
              <Button onClick={() => setPay({ amount: statement.totals.due, method: "bank", reference: "", locationId: workingBranchId ?? branches[0]?.id ?? "", key: `agent-pay-${crypto.randomUUID()}` })} disabled={num(statement.totals.due) <= 0}>
                {t("hotelChannels.agents.pay", "Pay commission")}
              </Button>
            </>
          }
        >
          <FormSection>
            <StatStrip>
              <StatStripCell label={t("hotelChannels.agents.bookings", "Bookings")} value={statement.totals.bookings} />
              <StatStripCell label={t("hotelChannels.agents.roomNights", "Room-nights")} value={statement.totals.roomNights} />
              <StatStripCell label={t("hotelChannels.agents.revenue", "Room revenue")} value={money(num(statement.totals.revenue))} />
              <StatStripCell label={t("hotelChannels.agents.accrued", "Commission")} value={money(num(statement.totals.accrued))} />
              <StatStripCell label={t("hotelChannels.agents.paid", "Paid")} value={money(num(statement.totals.paid))} />
              <StatStripCell label={t("hotelChannels.agents.due", "Due")} value={money(num(statement.totals.due))} strong />
            </StatStrip>
          </FormSection>
          {pay ? (
            <FormSection title={t("hotelChannels.agents.pay", "Pay commission")}>
              <div className="grid gap-4 sm:grid-cols-2">
                {branches.length > 1 ? (
                  <FormField id="agent-pay-branch" label={t("hotelChannels.branch", "Branch")}>
                    <NativeSelect id="agent-pay-branch" value={pay.locationId} onChange={(event) => setPay({ ...pay, locationId: event.target.value })}>
                      {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                    </NativeSelect>
                  </FormField>
                ) : null}
                <FormField id="agent-pay-amount" label={t("hotelChannels.agents.amount", "Amount")}>
                  <Input id="agent-pay-amount" inputMode="decimal" value={pay.amount} onChange={(event) => setPay({ ...pay, amount: event.target.value })} />
                </FormField>
                <FormField id="agent-pay-method" label={t("hotelChannels.method", "Paid by")}>
                  <NativeSelect id="agent-pay-method" value={pay.method} onChange={(event) => setPay({ ...pay, method: event.target.value })}>
                    {PAY_METHODS.map((method) => <option key={method} value={method}>{method}</option>)}
                  </NativeSelect>
                </FormField>
                <FormField id="agent-pay-reference" label={t("hotelChannels.reference", "Reference")}>
                  <Input id="agent-pay-reference" value={pay.reference} onChange={(event) => setPay({ ...pay, reference: event.target.value })} />
                </FormField>
              </div>
              <div className="flex justify-end">
                <Button onClick={() => void recordPayment()} disabled={!(Number(pay.amount) > 0) || !pay.locationId}>{t("hotelChannels.save", "Save")}</Button>
              </div>
            </FormSection>
          ) : null}
          <FormSection>
            {statement.lines.length === 0 ? (
              <EmptyState kind="empty" variant="inline" title={t("hotelChannels.agents.noLines", "No bookings or payments yet")} />
            ) : (
              <ul className="divide-y divide-border rounded-card border border-border bg-card text-small">
                {statement.lines.map((line) => (
                  <li key={line.id} className="grid grid-cols-[6rem_minmax(0,1fr)_auto] items-center gap-3 px-3 py-2 sm:grid-cols-[6rem_minmax(0,1fr)_auto_6rem]">
                    <span className="text-ink-2">{line.at.slice(0, 10)}</span>
                    <span className="min-w-0 truncate">{line.kind === "accrual" ? `${line.reservationNumber ?? ""} · ${line.arrival ?? ""} → ${line.departure ?? ""} · ${line.nights}` : `${t("hotelChannels.agents.payment", "Payment")} · ${line.method ?? ""} ${line.reference ?? ""}`}</span>
                    <span className="text-end font-semibold tabular-nums">{line.kind === "accrual" ? money(num(line.amount)) : `−${money(num(line.amount))}`}</span>
                    <span className="text-ink-2 max-sm:hidden">{line.dueDay ?? ""}</span>
                  </li>
                ))}
              </ul>
            )}
            {statement.upcoming.length ? <p className="text-small text-ink-2">{t("hotelChannels.agents.upcoming", "{count} bookings not checked out yet", { count: statement.upcoming.length })}</p> : null}
          </FormSection>
        </FormDialog>
      ) : null}
    </div>
  );
}
