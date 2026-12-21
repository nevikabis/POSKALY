"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { TableFrame } from "@/components/common/table-frame";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient } from "@/lib/api/client";
import { HR_COLOURS, type HrColour, type LeaveAccrual } from "@/lib/hr/hr-values";
import { cn } from "@/lib/utils";
import { ColourDot, LEAVE_COLOURS, useLeaveText, type LeaveSetup, type LeaveTypeOption } from "./leave-ui";

/**
 * HR → Leave → Types (P20): each kind of leave and its rules. A type is never
 * deleted, since its balances name it; switching it off stops new requests
 * and new grants. Changed only by someone who works at every branch.
 */
export function LeaveTypesTab({ setup, canManage, onChanged }: { setup: LeaveSetup; canManage: boolean; onChanged: () => void }) {
  const text = useLeaveText();
  const { tSafe } = text;
  const [editing, setEditing] = useState<LeaveTypeOption | "new" | null>(null);
  const mayChange = canManage && setup.wholeBusiness;

  const toggle = async (type: LeaveTypeOption, on: boolean) => {
    try {
      await apiClient.patch(`/api/hr/leave/types/${type.id}`, { isActive: on });
      onChanged();
    } catch (error) {
      toast.error(text.error(error));
    }
  };

  return (
    <div className="space-y-3" data-testid="leave-types">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {canManage && !setup.wholeBusiness
            ? tSafe("hr.leave.types.wholeBusiness", "Leave types apply at every branch, so only someone who works at every branch changes them.")
            : tSafe("hr.leave.types.hint", "Days are given at the start of each leave year, or a twelfth each month. A type with 0 days has no limit, such as unpaid leave.")}
        </p>
        {mayChange ? (
          <Button type="button" size="sm" onClick={() => setEditing("new")}>
            <Plus className="mr-1.5 h-4 w-4" />
            {tSafe("hr.leave.types.add", "Add leave type")}
          </Button>
        ) : null}
      </div>
      {setup.types.length === 0 ? (
        <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">{tSafe("hr.leave.types.none", "No leave types yet. Add them under Types.")}</p>
      ) : (
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("hr.leave.types.name", "Name")}</TableHead>
              <TableHead className="text-right">{tSafe("hr.leave.types.yearlyDays", "Days a year")}</TableHead>
              <TableHead className="hidden md:table-cell">{tSafe("hr.leave.types.given", "Given")}</TableHead>
              <TableHead className="hidden md:table-cell text-right">{tSafe("hr.leave.types.carryOver", "Carries over")}</TableHead>
              <TableHead>{tSafe("hr.leave.types.active", "On")}</TableHead>
              {mayChange ? <TableHead className="w-0" /> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {setup.types.map((type) => (
              <TableRow key={type.id} className={type.isActive ? undefined : "opacity-60"}>
                <TableCell>
                  <span className="flex flex-wrap items-center gap-2">
                    <ColourDot colour={type.colour} />
                    <span className="font-medium">{type.name}</span>
                    {type.paid ? null : <Badge variant="outline">{tSafe("hr.leave.types.unpaid", "unpaid")}</Badge>}
                    {type.allowNegative ? <Badge variant="outline">{tSafe("hr.leave.types.negativeBadge", "may go below zero")}</Badge> : null}
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums">{type.yearlyDays > 0 ? type.yearlyDays : tSafe("hr.leave.noLimit", "No limit")}</TableCell>
                <TableCell className="hidden md:table-cell">{type.yearlyDays > 0 ? text.accrual(type.accrual) : "—"}</TableCell>
                <TableCell className="hidden md:table-cell text-right tabular-nums">
                  {type.yearlyDays === 0 ? "—" : type.carryOverMaxDays === null ? tSafe("hr.leave.types.carryAll", "All") : type.carryOverMaxDays}
                </TableCell>
                <TableCell>
                  <Switch
                    checked={type.isActive}
                    disabled={!mayChange}
                    aria-label={tSafe("hr.leave.types.active", "On")}
                    onCheckedChange={(on) => void toggle(type, on)}
                  />
                </TableCell>
                {mayChange ? (
                  <TableCell className="text-right">
                    <Button type="button" variant="ghost" size="icon" aria-label={tSafe("hr.leave.types.edit", "Change")} onClick={() => setEditing(type)}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      )}
      <LeaveTypeDialog editing={editing} onOpenChange={(open) => !open && setEditing(null)} onSaved={onChanged} />
    </div>
  );
}

interface TypeForm {
  name: string;
  paid: boolean;
  yearlyDays: number | undefined;
  accrual: LeaveAccrual;
  carryAll: boolean;
  carryOverMaxDays: number | undefined;
  allowNegative: boolean;
  documentAfterDays: number | undefined;
  colour: HrColour;
}

const EMPTY: TypeForm = {
  name: "",
  paid: true,
  yearlyDays: 14,
  accrual: "upfront",
  carryAll: false,
  carryOverMaxDays: 0,
  allowNegative: false,
  documentAfterDays: undefined,
  colour: "green",
};

function LeaveTypeDialog({ editing, onOpenChange, onSaved }: { editing: LeaveTypeOption | "new" | null; onOpenChange: (open: boolean) => void; onSaved: () => void }) {
  const text = useLeaveText();
  const { tSafe } = text;
  const requestKey = useRequestKey("leave-type");
  const [form, setForm] = useState<TypeForm>(EMPTY);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof TypeForm>(key: K, value: TypeForm[K]) => setForm((current) => ({ ...current, [key]: value }));

  useEffect(() => {
    if (!editing) return;
    requestKey.reset();
    setForm(
      editing === "new"
        ? EMPTY
        : {
            name: editing.name,
            paid: editing.paid,
            yearlyDays: editing.yearlyDays,
            accrual: editing.accrual,
            carryAll: editing.carryOverMaxDays === null,
            carryOverMaxDays: editing.carryOverMaxDays ?? 0,
            allowNegative: editing.allowNegative,
            documentAfterDays: editing.documentAfterDays ?? undefined,
            colour: editing.colour,
          },
    );
  }, [editing, requestKey]);

  const limited = (form.yearlyDays ?? 0) > 0;
  const valid = form.name.trim() !== "" && form.yearlyDays !== undefined && Math.round(form.yearlyDays * 2) === form.yearlyDays * 2;
  const save = async () => {
    if (!editing || !valid) return;
    setBusy(true);
    const body = {
      name: form.name.trim(),
      paid: form.paid,
      yearlyDays: form.yearlyDays ?? 0,
      accrual: form.accrual,
      carryOverMaxDays: form.carryAll ? null : (form.carryOverMaxDays ?? 0),
      allowNegative: form.allowNegative,
      documentAfterDays: form.documentAfterDays ?? null,
      colour: form.colour,
    };
    try {
      if (editing === "new") await apiClient.post("/api/hr/leave/types", body, { headers: { "Idempotency-Key": requestKey.current() } });
      else await apiClient.patch(`/api/hr/leave/types/${editing.id}`, body, { headers: { "Idempotency-Key": requestKey.current() } });
      requestKey.settle();
      toast.success(tSafe("hr.leave.types.saved", "Leave type saved"));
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
      <DialogContent className="sm:max-w-lg" data-testid="leave-type-dialog">
        <DialogHeader>
          <DialogTitle>{editing === "new" ? tSafe("hr.leave.types.add", "Add leave type") : tSafe("hr.leave.types.editTitle", "Change leave type")}</DialogTitle>
          <DialogDescription>{tSafe("hr.leave.types.dialogHint", "Days already given stay as they are; a change counts from the next grant.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="leave-type-name" required>{tSafe("hr.leave.types.name", "Name")}</Label>
            <Input id="leave-type-name" maxLength={60} value={form.name} onChange={(event) => set("name", event.target.value)} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="leave-type-days" required>{tSafe("hr.leave.types.yearlyDays", "Days a year")}</Label>
              <NumberInput id="leave-type-days" className="w-28 tabular-nums" min={0} max={366} step={0.5} value={form.yearlyDays} onValueChange={(value) => set("yearlyDays", value)} />
              <p className="text-xs text-muted-foreground">{tSafe("hr.leave.types.zeroHint", "0: no limit, nothing granted.")}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="leave-type-accrual">{tSafe("hr.leave.types.given", "Given")}</Label>
              <Select value={form.accrual} onValueChange={(value) => set("accrual", value as LeaveAccrual)} disabled={!limited}>
                <SelectTrigger id="leave-type-accrual" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="upfront">{text.accrual("upfront")}</SelectItem>
                  <SelectItem value="monthly">{text.accrual("monthly")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {limited ? (
            <div className="space-y-1.5">
              <Label htmlFor="leave-type-carry">{tSafe("hr.leave.types.carryOverLabel", "Most days carried into the next year")}</Label>
              <div className="flex flex-wrap items-center gap-3">
                <NumberInput
                  id="leave-type-carry"
                  className="w-28 tabular-nums"
                  min={0}
                  max={366}
                  step={0.5}
                  disabled={form.carryAll}
                  value={form.carryOverMaxDays}
                  onValueChange={(value) => set("carryOverMaxDays", value)}
                />
                <label className="flex items-center gap-2 text-sm">
                  <Switch checked={form.carryAll} onCheckedChange={(on) => set("carryAll", on)} />
                  {tSafe("hr.leave.types.carryAllLabel", "Carry every day left")}
                </label>
              </div>
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="leave-type-document">{tSafe("hr.leave.types.documentAfter", "Ask for a document after (days)")}</Label>
            <NumberInput
              id="leave-type-document"
              className="w-28 tabular-nums"
              min={0}
              max={366}
              step={1}
              value={form.documentAfterDays}
              onValueChange={(value) => set("documentAfterDays", value)}
            />
            <p className="text-xs text-muted-foreground">{tSafe("hr.leave.types.documentHint", "Empty: never. Longer leave only warns; it is never refused for this.")}</p>
          </div>
          <div className="space-y-2 text-sm">
            <label className="flex items-center gap-2">
              <Switch checked={form.paid} onCheckedChange={(on) => set("paid", on)} />
              {tSafe("hr.leave.types.paid", "Paid leave")}
            </label>
            {limited ? (
              <label className="flex items-center gap-2">
                <Switch checked={form.allowNegative} onCheckedChange={(on) => set("allowNegative", on)} />
                {tSafe("hr.leave.types.allowNegative", "May go below zero")}
              </label>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <Label>{tSafe("hr.leave.types.colour", "Colour")}</Label>
            <div className="flex flex-wrap gap-2">
              {HR_COLOURS.map((colour) => (
                <button
                  key={colour}
                  type="button"
                  aria-label={colour}
                  aria-pressed={form.colour === colour}
                  onClick={() => set("colour", colour)}
                  className={cn("size-7 rounded-full ring-offset-2 ring-offset-background", LEAVE_COLOURS[colour].dot, form.colour === colour && "ring-2 ring-primary")}
                />
              ))}
            </div>
          </div>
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
