"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale } from "next-intl";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { Download } from "@/components/icons/i/download";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Plus } from "@/components/icons/i/plus";
import { Search } from "@/components/icons/i/search";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { TableFrame } from "@/components/common/table-frame";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { StatusMark } from "@/components/patterns/status-mark";
import { describeApiError } from "@/lib/api/client";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { listAppointments, listBranches, type Appointment } from "./appointments-client";
import { AppointmentDrawer, type DrawerMode } from "./appointment-drawer";
import { addDays, clockOf, dayLabel, fromLocal, num, relative, todayIn, useSay } from "./format";
import { APPOINTMENT_STATES, APPOINTMENT_STATE_WORDS, DEPOSIT_STATES, DEPOSIT_STATE_WORDS } from "./states";
import { PageShell } from "@/components/common/page-shell";
import { useShell } from "@/components/shell/shell-provider";

type Tab = "upcoming" | "today" | "past" | "cancelled";
type Load = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; items: Appointment[]; total: number };

/**
 * SV8 Appointments list (A1): find, filter and export appointments, the table view of the calendar. Tabs Upcoming · Today ·
 * Past · Cancelled and no-shows; search by name, phone or A-number; status, deposit and source filters. A row opens SV7 over
 * the list. "Export CSV" writes the loaded rows. Phone: stacked cards.
 */
export function AppointmentsListPage({ zone, canBook, canManage, canRecord = false, canPackages }: { zone: string; canBook: boolean; canManage: boolean; canRecord?: boolean; canPackages?: boolean }) {
  const say = useSay();
  // Clinic port fixes (posmic CLN-C left this list out): a clinic's list names the patient and the doctor.
  const isClinic = useShell()?.features?.includes("clinic.records") === true;
  const locale = useLocale();
  const fp = useCurrencyFormatter();
  const [tab, setTab] = useState<Tab>("upcoming");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [deposit, setDeposit] = useState("");
  const [source, setSource] = useState("");
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [drawer, setDrawer] = useState<DrawerMode>(null);
  const [locationId, setLocationId] = useState("");

  useEffect(() => {
    listBranches().then((rows) => setLocationId(rows[0]?.id ?? "")).catch(() => undefined);
  }, []);

  const fetchRows = useCallback(() => {
    setLoad({ state: "loading" });
    const today = todayIn(zone);
    const startOfToday = fromLocal(`${today}T00:00`, zone);
    const startOfTomorrow = fromLocal(`${addDays(today, 1)}T00:00`, zone);
    const range: Record<string, string | undefined> =
      tab === "upcoming" ? { from: startOfToday, order: "asc", status: "live" } : tab === "today" ? { from: startOfToday, to: startOfTomorrow, order: "asc" } : tab === "past" ? { to: startOfToday, order: "desc" } : { status: "cancelled,no_show", order: "desc" };
    listAppointments({ ...range, ...(search.trim() ? { q: search.trim() } : {}), ...(status && tab !== "upcoming" && tab !== "cancelled" ? { status } : {}), ...(deposit ? { deposit } : {}), ...(source ? { source } : {}) })
      .then((page) => setLoad({ state: "ready", items: page.items, total: page.total ?? page.items.length }))
      .catch((caught) => setLoad({ state: "error", message: describeApiError(caught, say("list.loadFailed", "Could not load appointments")) }));
  }, [tab, search, status, deposit, source, zone, say]);
  useEffect(() => {
    const timer = setTimeout(fetchRows, 200);
    return () => clearTimeout(timer);
  }, [fetchRows]);

  const filtered = Boolean(search.trim() || status || deposit || source);
  const clear = () => { setSearch(""); setStatus(""); setDeposit(""); setSource(""); };
  const rows = load.state === "ready" ? load.items : [];

  const exportCsv = () => {
    const header = ["Number", "When", isClinic ? "Patient" : "Customer", "Phone", "Services", isClinic ? "Doctor" : "Staff", "Status", "Deposit", "Total", "Source"];
    const body = rows.map((row) => [row.number, row.startsAt, row.customerName, row.customerPhone ?? "", row.items.map((item) => item.name).join(" + "), [...new Set(row.items.map((item) => item.employeeName).filter(Boolean))].join(" + "), row.status, row.deposit?.status ?? "", row.total, row.source]);
    const csv = [header, ...body].map((line) => line.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(",")).join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "appointments.csv";
    link.click();
    URL.revokeObjectURL(url);
    toast.success(say("list.exported", "Exported {n} appointments", { n: rows.length }));
  };

  const sourceWord = (value: string) => (value === "booking_page" ? say("list.sourcePage", "Booking page") : value === "portal" ? say("list.sourcePortal", "Portal") : say("list.sourceStaff", "Staff"));

  return (
    <PageShell data-testid="appointments-list">
      <PageHeader
        title={say("list.title", "Appointments")}
        count={load.state === "ready" ? load.total.toLocaleString(locale) : undefined}
        more={
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={say("drawer.more", "More actions")}><MoreHorizontal className="size-4" aria-hidden /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end"><DropdownMenuItem onSelect={exportCsv}><Download className="me-2 size-4" aria-hidden />{say("list.export", "Export CSV")}</DropdownMenuItem></DropdownMenuContent>
          </DropdownMenu>
        }
        primary={canBook ? <Button onClick={() => setDrawer({ kind: "create", locationId })}><Plus className="me-1.5 size-4" aria-hidden />{say("calendar.new", "New appointment")}</Button> : undefined}
      />
      <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
        <UnderlineTabsList>
          <UnderlineTabsTrigger value="upcoming">{say("list.upcoming", "Upcoming")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="today">{say("list.today", "Today")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="past">{say("list.past", "Past")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="cancelled">{say("list.cancelled", "Cancelled and no-shows")}</UnderlineTabsTrigger>
        </UnderlineTabsList>
      </Tabs>
      <FiltersBar onClear={filtered ? clear : undefined}>
        <SearchField label={say("list.search", "Search name, phone or A-number")} value={search} onChange={setSearch} />
        {tab === "today" || tab === "past" ? (
          <NativeSelect aria-label={say("list.status", "Status")} value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">{say("list.anyStatus", "Any status")}</option>
            {Object.keys(APPOINTMENT_STATE_WORDS).map((key) => <option key={key} value={key}>{say(`status.${key}`, APPOINTMENT_STATE_WORDS[key]!)}</option>)}
          </NativeSelect>
        ) : null}
        <NativeSelect aria-label={say("list.deposit", "Deposit")} value={deposit} onChange={(event) => setDeposit(event.target.value)}>
          <option value="">{say("list.anyDeposit", "Any deposit")}</option>
          {Object.keys(DEPOSIT_STATE_WORDS).map((key) => <option key={key} value={key}>{say(`deposit.${key}`, DEPOSIT_STATE_WORDS[key]!)}</option>)}
        </NativeSelect>
        <NativeSelect aria-label={say("list.source", "Source")} value={source} onChange={(event) => setSource(event.target.value)}>
          <option value="">{say("list.anySource", "Any source")}</option>
          <option value="staff">{sourceWord("staff")}</option>
          <option value="booking_page">{sourceWord("booking_page")}</option>
          <option value="portal">{sourceWord("portal")}</option>
        </NativeSelect>
      </FiltersBar>

      {load.state === "loading" ? <div className="space-y-2" aria-busy="true">{[0, 1, 2, 3, 4, 5].map((row) => <Skeleton key={row} className="h-11 w-full" />)}</div> : load.state === "error" ? (
        <EmptyState kind="error" title={load.message} onRetry={fetchRows} retryLabel={say("common.retry", "Retry")} />
      ) : rows.length === 0 ? (
        filtered ? <EmptyState kind="filtered" icon={<Search />} title={say("list.noMatch", "No appointments match these filters")} primary={<Button variant="outline" onClick={clear}>{say("list.clear", "Clear filters")}</Button>} /> : (
          <EmptyState kind="empty" icon={<CalendarClock />} title={say("list.empty", "No appointments yet")} description={say("list.emptyHelp", "Appointments made on the calendar or the booking page show here.")} primary={canBook ? <Button onClick={() => setDrawer({ kind: "create", locationId })}>{say("calendar.new", "New appointment")}</Button> : undefined} />
        )
      ) : (
        <TableFrame tableClassName="min-w-[900px]">
          <TableHeader>
            <TableRow>
              <TableHead>{say("list.col.when", "When")}</TableHead>
              <TableHead>{isClinic ? say("create.patient", "Patient") : say("list.col.customer", "Customer")}</TableHead>
              <TableHead>{say("list.col.service", "Service")}</TableHead>
              <TableHead>{isClinic ? say("create.doctor", "Doctor") : say("list.col.staff", "Staff")}</TableHead>
              <TableHead>{say("list.col.status", "Status")}</TableHead>
              <TableHead>{say("list.col.deposit", "Deposit")}</TableHead>
              <TableHead className="text-end">{say("list.col.total", "Total")}</TableHead>
              <TableHead>{say("list.col.source", "Source")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id} className="cursor-pointer" onClick={() => setDrawer({ kind: "view", id: row.id })} data-testid={`appointment-row-${row.id}`}>
                <TableCell><div className="text-body">{dayLabel(row.startsAt, zone, locale)} · {clockOf(row.startsAt, zone, locale)}</div><div className="text-caption text-ink-3">{relative(row.startsAt)}</div></TableCell>
                <TableCell><div className="text-body font-medium text-ink">{row.customerName}</div><div className="text-caption text-ink-3">{row.customerPhone}</div></TableCell>
                <TableCell className="text-small text-ink-2">{row.items[0]?.name}{row.items.length > 1 ? ` +${row.items.length - 1}` : ""}</TableCell>
                <TableCell className="text-small text-ink-2">{[...new Set(row.items.map((item) => item.employeeName).filter(Boolean))].join(", ") || "–"}</TableCell>
                <TableCell><StatusMark entry={APPOINTMENT_STATES[row.status]!} look="cell" label={say(`status.${row.status}`, APPOINTMENT_STATE_WORDS[row.status]!)} /></TableCell>
                <TableCell>{row.deposit ? <StatusMark entry={DEPOSIT_STATES[row.deposit.status]!} look="cell" label={say(`deposit.${row.deposit.status}`, DEPOSIT_STATE_WORDS[row.deposit.status]!)} /> : <span className="text-ink-3">–</span>}</TableCell>
                <TableCell className="text-end tabular-nums">{fp(num(row.total))}</TableCell>
                <TableCell className="text-caption text-ink-2">{sourceWord(row.source)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      )}

      <AppointmentDrawer mode={drawer} zone={zone} locationId={locationId} canBook={canBook} canManage={canManage} canRecord={canRecord} canPackages={canPackages} onClose={() => setDrawer(null)} onChanged={fetchRows} />
    </PageShell>
  );
}
