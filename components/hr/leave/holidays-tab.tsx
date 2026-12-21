"use client";

import { useCallback, useEffect, useState } from "react";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { Copy } from "@/components/icons/i/copy";
import { FileUp } from "@/components/icons/i/file-up";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { TableFrame } from "@/components/common/table-frame";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient } from "@/lib/api/client";
import type { HolidayImportResult, HolidayImportRow, HolidayView } from "@/lib/hr/holidays";
import { useLeaveText, type LeaveSetup, type LeaveText } from "./leave-ui";

const ALL = "all";

/** A sample holiday file: the columns of P22 and two rows. */
const SAMPLE_CSV = "day,name,branch code,paid\n2027-01-01,New Year's Day,,yes\n2027-03-26,Branch anniversary,MAIN,no\n";

/**
 * HR → Leave → Holidays (P22): the year's holidays, for every branch or one,
 * paid or not. "Copy from last year" moves last year's days one year on and
 * shows them to check first; a CSV file (day, name, branch code, paid)
 * brings a list in. Every branch's holidays need someone at every branch.
 */
export function HolidaysTab({ setup, canManage }: { setup: LeaveSetup; canManage: boolean }) {
  const text = useLeaveText();
  const { tSafe } = text;
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [rows, setRows] = useState<HolidayView[] | null>(null);
  const [editing, setEditing] = useState<HolidayView | "new" | null>(null);
  const [deleting, setDeleting] = useState<HolidayView | null>(null);
  const [importing, setImporting] = useState<"copy" | "csv" | null>(null);

  const load = useCallback(async () => {
    try {
      setRows((await apiClient.get<{ holidays: HolidayView[] }>("/api/hr/holidays", { query: { year } })).holidays);
    } catch (error) {
      toast.error(text.error(error));
      setRows([]);
    }
  }, [text, year]);

  useEffect(() => {
    setRows(null);
    void load();
  }, [load]);

  const mayChange = (holiday: HolidayView) => canManage && (holiday.locationId === null ? setup.wholeBusiness : true);

  const remove = async () => {
    if (!deleting) return;
    try {
      await apiClient.delete(`/api/hr/holidays/${deleting.id}`);
      toast.success(tSafe("hr.holidays.deleted", "Holiday removed"));
      setDeleting(null);
      void load();
    } catch (error) {
      toast.error(text.error(error));
    }
  };

  return (
    <div className="space-y-3" data-testid="leave-holidays">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button type="button" variant="outline" size="icon" aria-label={tSafe("hr.holidays.previousYear", "Previous year")} onClick={() => setYear((value) => value - 1)}>
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="min-w-16 text-center font-medium tabular-nums">{year}</span>
          <Button type="button" variant="outline" size="icon" aria-label={tSafe("hr.holidays.nextYear", "Next year")} onClick={() => setYear((value) => value + 1)}>
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        {canManage ? (
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setImporting("copy")}>
              <Copy className="mr-1.5 h-4 w-4" />
              {tSafe("hr.holidays.copy", "Copy from last year")}
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={() => setImporting("csv")}>
              <FileUp className="mr-1.5 h-4 w-4" />
              {tSafe("hr.holidays.import", "Import CSV")}
            </Button>
            <Button type="button" size="sm" onClick={() => setEditing("new")}>
              <Plus className="mr-1.5 h-4 w-4" />
              {tSafe("hr.holidays.add", "Add holiday")}
            </Button>
          </div>
        ) : null}
      </div>
      <p className="text-sm text-muted-foreground">
        {tSafe("hr.holidays.hint", "Holidays are left out when leave is counted: a person's home branch's and every branch's.")}
      </p>
      {rows === null ? (
        <Skeleton className="h-32 w-full" />
      ) : rows.length === 0 ? (
        <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">{tSafe("hr.holidays.none", "No holidays this year.")}</p>
      ) : (
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("hr.holidays.day", "Day")}</TableHead>
              <TableHead>{tSafe("hr.holidays.name", "Name")}</TableHead>
              <TableHead>{tSafe("hr.leave.list.branch", "Branch")}</TableHead>
              <TableHead>{tSafe("hr.holidays.paid", "Paid")}</TableHead>
              {canManage ? <TableHead className="w-0" /> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((holiday) => (
              <TableRow key={holiday.id}>
                <TableCell className="whitespace-nowrap">{text.day(holiday.day)}</TableCell>
                <TableCell className="font-medium">{holiday.name}</TableCell>
                <TableCell>{holiday.locationName ?? <span className="text-muted-foreground">{tSafe("hr.leave.list.allBranches", "All branches")}</span>}</TableCell>
                <TableCell>{holiday.paid ? tSafe("hr.holidays.yes", "Yes") : <Badge variant="outline">{tSafe("hr.leave.types.unpaid", "unpaid")}</Badge>}</TableCell>
                {canManage ? (
                  <TableCell className="whitespace-nowrap text-right">
                    {mayChange(holiday) ? (
                      <>
                        <Button type="button" variant="ghost" size="icon" aria-label={tSafe("hr.leave.types.edit", "Change")} onClick={() => setEditing(holiday)}>
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button type="button" variant="ghost" size="icon" aria-label={tSafe("hr.holidays.delete", "Remove")} onClick={() => setDeleting(holiday)}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </>
                    ) : null}
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      )}
      <HolidayDialog editing={editing} setup={setup} year={year} onOpenChange={(open) => !open && setEditing(null)} onSaved={() => void load()} />
      <HolidayImportDialog mode={importing} year={year} onOpenChange={(open) => !open && setImporting(null)} onSaved={() => void load()} />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        type="danger"
        title={tSafe("hr.holidays.deleteTitle", "Remove this holiday?")}
        description={deleting ? `${text.day(deleting.day)} · ${deleting.name}` : ""}
        confirmText={tSafe("hr.holidays.delete", "Remove")}
        cancelText={tSafe("common.cancel", "Cancel")}
        onConfirm={() => void remove()}
      />
    </div>
  );
}

function BranchSelect({ id, value, onChange, setup, text }: { id: string; value: string; onChange: (value: string) => void; setup: LeaveSetup; text: LeaveText }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {setup.wholeBusiness ? <SelectItem value={ALL}>{text.tSafe("hr.leave.list.allBranches", "All branches")}</SelectItem> : null}
        {setup.branches.map((branch) => (
          <SelectItem key={branch.id} value={branch.id}>
            {branch.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function HolidayDialog({
  editing,
  setup,
  year,
  onOpenChange,
  onSaved,
}: {
  editing: HolidayView | "new" | null;
  setup: LeaveSetup;
  year: number;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const text = useLeaveText();
  const { tSafe } = text;
  const requestKey = useRequestKey("holiday");
  const [day, setDay] = useState("");
  const [name, setName] = useState("");
  const [location, setLocation] = useState(ALL);
  const [paid, setPaid] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!editing) return;
    requestKey.reset();
    if (editing === "new") {
      setDay("");
      setName("");
      setLocation(setup.wholeBusiness ? ALL : (setup.branches[0]?.id ?? ALL));
      setPaid(true);
    } else {
      setDay(editing.day);
      setName(editing.name);
      setLocation(editing.locationId ?? ALL);
      setPaid(editing.paid);
    }
  }, [editing, requestKey, setup.branches, setup.wholeBusiness]);

  const valid = day !== "" && name.trim() !== "";
  const save = async () => {
    if (!editing || !valid) return;
    setBusy(true);
    const body = { day, name: name.trim(), locationId: location === ALL ? null : location, paid };
    try {
      if (editing === "new") await apiClient.post("/api/hr/holidays", body, { headers: { "Idempotency-Key": requestKey.current() } });
      else await apiClient.patch(`/api/hr/holidays/${editing.id}`, body, { headers: { "Idempotency-Key": requestKey.current() } });
      requestKey.settle();
      toast.success(tSafe("hr.holidays.saved", "Holiday saved"));
      onOpenChange(false);
      onSaved();
    } catch (error) {
      requestKey.settle(error);
      toast.error(text.error(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={editing !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="holiday-dialog">
        <DialogHeader>
          <DialogTitle>{editing === "new" ? tSafe("hr.holidays.add", "Add holiday") : tSafe("hr.holidays.editTitle", "Change holiday")}</DialogTitle>
          <DialogDescription>{tSafe("hr.holidays.dialogHint", "One holiday a day for each branch.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="holiday-day" required>{tSafe("hr.holidays.day", "Day")}</Label>
            <DateField id="holiday-day" value={day} onChange={setDay} className="w-full" startMonth={new Date(year, 0, 1)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="holiday-name" required>{tSafe("hr.holidays.name", "Name")}</Label>
            <Input id="holiday-name" maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="holiday-branch">{tSafe("hr.leave.list.branch", "Branch")}</Label>
            <BranchSelect id="holiday-branch" value={location} onChange={setLocation} setup={setup} text={text} />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={paid} onCheckedChange={setPaid} />
            {tSafe("hr.holidays.paidLabel", "Paid holiday")}
          </label>
        </div>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={!valid || busy} onClick={() => void save()}>
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.leave.save", "Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function problemText(row: HolidayImportRow, text: LeaveText): string | null {
  const { tSafe } = text;
  switch (row.problem) {
    case "badDay":
      return tSafe("hr.holidays.problems.badDay", "The day is not a date (YYYY-MM-DD)");
    case "noName":
      return tSafe("hr.holidays.problems.noName", "No name");
    case "unknownBranch":
      return tSafe("hr.holidays.problems.unknownBranch", "No branch has that code");
    case "notAllowed":
      return tSafe("hr.holidays.problems.notAllowed", "Not a branch you work at");
    case "exists":
      return tSafe("hr.holidays.problems.exists", "Already on the list");
    case "repeated":
      return tSafe("hr.holidays.problems.repeated", "Given twice");
    default:
      return null;
  }
}

/** Last year's holidays one year on, or a CSV file's: read and checked first, then added. */
function HolidayImportDialog({ mode, year, onOpenChange, onSaved }: { mode: "copy" | "csv" | null; year: number; onOpenChange: (open: boolean) => void; onSaved: () => void }) {
  const text = useLeaveText();
  const { tSafe } = text;
  const requestKey = useRequestKey("holiday-import");
  const [rows, setRows] = useState<HolidayImportRow[] | null>(null);
  const [csv, setCsv] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!mode) return;
    setRows(null);
    setCsv(null);
    requestKey.reset();
    if (mode === "copy") {
      apiClient
        .get<{ rows: HolidayImportRow[] }>("/api/hr/holidays/copy", { query: { year } })
        .then((data) => setRows(data.rows))
        .catch((error: unknown) => toast.error(text.error(error)));
    }
  }, [mode, requestKey, text, year]);

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    const content = await file.text();
    setCsv(content);
    try {
      const data = await apiClient.post<HolidayImportResult>("/api/hr/holidays/import", { csv: content, dryRun: true });
      setRows(data.rows);
    } catch (error) {
      toast.error(text.error(error));
    }
  };

  const ready = rows?.filter((row) => !row.problem) ?? [];
  const add = async () => {
    if (ready.length === 0) return;
    setBusy(true);
    try {
      const body =
        mode === "csv" && csv !== null
          ? { csv }
          : { rows: ready.map(({ day, name, locationId, paid }) => ({ day, name, locationId, paid })) };
      const result = await apiClient.post<HolidayImportResult>("/api/hr/holidays/import", body, { headers: { "Idempotency-Key": requestKey.current() } });
      requestKey.settle();
      toast.success(tSafe("hr.holidays.added", "{count, plural, one {# holiday added} other {# holidays added}}", { count: result.added }));
      onOpenChange(false);
      onSaved();
    } catch (error) {
      requestKey.settle(error);
      toast.error(text.error(error));
    } finally {
      setBusy(false);
    }
  };

  const sampleHref = `data:text/csv;charset=utf-8,${encodeURIComponent(SAMPLE_CSV)}`;

  return (
    <Dialog open={mode !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl" data-testid="holiday-import-dialog">
        <DialogHeader>
          <DialogTitle>
            {mode === "copy" ? tSafe("hr.holidays.copyTitle", "Copy the holidays of {from} to {to}", { from: year - 1, to: year }) : tSafe("hr.holidays.importTitle", "Import holidays")}
          </DialogTitle>
          <DialogDescription>
            {mode === "copy"
              ? tSafe("hr.holidays.copyHint", "Each day moves one year on. Holidays that follow the moon or a lunar calendar move: check every day before adding.")
              : tSafe("hr.holidays.importHint", "Columns: day (YYYY-MM-DD), name, branch code (empty for every branch), paid (yes or no).")}
          </DialogDescription>
        </DialogHeader>
        {mode === "csv" ? (
          <div className="flex flex-wrap items-center gap-3">
            <Input type="file" accept=".csv,text/csv" className="max-w-xs" onChange={(event) => void readFile(event.target.files?.[0])} />
            <a href={sampleHref} download="holidays-sample.csv" className="text-sm text-action-ink hover:underline">
              {tSafe("hr.holidays.sample", "Download a sample file")}
            </a>
          </div>
        ) : null}
        {rows === null ? (
          mode === "copy" ? (
            <Skeleton className="h-24 w-full" />
          ) : null
        ) : rows.length === 0 ? (
          <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">{tSafe("hr.holidays.nothingToAdd", "Nothing to add.")}</p>
        ) : (
          <TableFrame className="max-h-80 overflow-y-auto">
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("hr.holidays.day", "Day")}</TableHead>
                <TableHead>{tSafe("hr.holidays.name", "Name")}</TableHead>
                <TableHead>{tSafe("hr.leave.list.branch", "Branch")}</TableHead>
                <TableHead>{tSafe("hr.holidays.check", "Check")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row, index) => {
                const problem = problemText(row, text);
                return (
                  <TableRow key={`${row.row ?? index}-${row.day}-${row.locationId ?? ""}`} className={problem ? "opacity-60" : undefined}>
                    <TableCell className="whitespace-nowrap">{/^\d{4}-\d{2}-\d{2}$/.test(row.day) ? text.day(row.day) : row.day}</TableCell>
                    <TableCell>{row.name}</TableCell>
                    <TableCell>{row.locationName ?? tSafe("hr.leave.list.allBranches", "All branches")}</TableCell>
                    <TableCell className={problem ? "text-rose-600 dark:text-rose-400" : "text-green-700 dark:text-green-400"}>
                      {problem ?? tSafe("hr.holidays.ready", "Ready")}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </TableFrame>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={ready.length === 0 || busy} onClick={() => void add()}>
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.holidays.addCount", "{count, plural, one {Add # holiday} other {Add # holidays}}", { count: ready.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
