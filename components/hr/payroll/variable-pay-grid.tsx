"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Lock } from "@/components/icons/i/lock";
import { Save } from "@/components/icons/i/save";
import { useMoney } from "@/components/accounting/accounting-ui";
import { TableFrame } from "@/components/common/table-frame";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { VariablePayGrid, VariablePayGridResult } from "@/lib/hr/variable-pay";

const keyOf = (employeeId: string, typeId: string) => `${employeeId}|${typeId}`;

/**
 * One day's hand-given variable pay (docs/HRM2_PLAN.md §4.6): people in rows,
 * the hand-given types in columns. A type with an amount each takes how many;
 * one without, the amount. Saving adds, changes or (emptied) cancels each
 * cell's pending entry; a cell a pay run already paid is locked.
 */
export function VariablePayGridView({ canManage, onChanged }: { canManage: boolean; onChanged: () => void }): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const money = useMoney();
  const requestKey = useRequestKey("hr-variable-pay-grid");
  const [day, setDay] = useState<string | null>(null);
  const [grid, setGrid] = useState<VariablePayGrid | null>(null);
  const [edits, setEdits] = useState<Map<string, number | null>>(new Map());
  const [saving, setSaving] = useState(false);

  const load = useCallback(
    async (next: string | null) => {
      try {
        const answer = await apiClient.get<VariablePayGrid>("/api/hr/variable-pay/grid", { query: next ? { day: next } : undefined });
        setGrid(answer);
        setDay(answer.day);
        setEdits(new Map());
        requestKey.reset();
      } catch (error) {
        toast.error(describeApiError(error, tSafe("hr.variablePay.loadFailed", "Variable pay could not be loaded")));
      }
    },
    [requestKey, tSafe],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  if (!grid || !day) return <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" aria-hidden />;

  const cellOf = new Map(grid.cells.map((cell) => [keyOf(cell.employeeId, cell.typeId), cell]));
  const save = async () => {
    const cells = [...edits].map(([key, value]) => {
      const [employeeId, typeId] = key.split("|") as [string, string];
      const type = grid.types.find((entry) => entry.id === typeId)!;
      return type.rate !== null ? { employeeId, typeId, quantity: value, amount: null } : { employeeId, typeId, quantity: null, amount: value };
    });
    if (cells.length === 0) return;
    setSaving(true);
    try {
      const result = await apiClient.put<VariablePayGridResult>("/api/hr/variable-pay/grid", { day, cells }, { headers: { "Idempotency-Key": requestKey.current() } });
      requestKey.settle();
      toast.success(tSafe("hr.variablePay.gridSaved", "Saved: {added} added, {changed} changed, {cancelled} cancelled", { added: result.added, changed: result.changed, cancelled: result.cancelled }));
      if (result.locked) toast.warning(tSafe("hr.variablePay.gridLocked", "{count, plural, one {# cell was} other {# cells were}} already paid by a pay run and left as they were", { count: result.locked }));
      onChanged();
      await load(day);
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.variablePay.saveFailed", "It was not saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3" data-testid="variable-pay-grid">
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor="vp-grid-day">{tSafe("hr.variablePay.gridDay", "Day")}</Label>
          <DateField id="vp-grid-day" value={day} onChange={(next) => void load(next)} disabled={saving} yearPicker />
        </div>
        {canManage && grid.types.length > 0 ? (
          <Button type="button" disabled={saving || edits.size === 0} onClick={() => void save()} data-testid="variable-pay-grid-save">
            {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Save className="me-1.5 h-4 w-4" />}
            {tSafe("hr.variablePay.gridSave", "Save {count, plural, one {# change} other {# changes}}", { count: edits.size })}
          </Button>
        ) : null}
      </div>
      <p className="text-muted-foreground text-sm">
        {tSafe("hr.variablePay.gridHint", "What is typed here waits for the next monthly pay run, dated this day. A number under a type with an amount each is how many; otherwise it is the amount. Empty a cell to cancel it.")}
      </p>
      {grid.types.length === 0 ? (
        <p className="text-muted-foreground rounded-md border p-6 text-sm">{tSafe("hr.variablePay.noManualTypes", "No type is given by hand: add one under Types.")}</p>
      ) : (
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("hr.payRuns.employee", "Employee")}</TableHead>
              {grid.types.map((type) => (
                <TableHead key={type.id} className="text-right">
                  {type.name}
                  {type.rate !== null ? <span className="text-muted-foreground block text-xs font-normal">{tSafe("hr.variablePay.howManyAt", "How many × {rate}", { rate: money(type.rate) })}</span> : null}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {grid.people.map((person) => (
              <TableRow key={person.id}>
                <TableCell className="whitespace-nowrap">
                  {person.name}
                  <span className="text-muted-foreground block font-mono text-xs">{person.code}</span>
                </TableCell>
                {grid.types.map((type) => {
                  const key = keyOf(person.id, type.id);
                  const cell = cellOf.get(key);
                  const locked = cell !== undefined && cell.status !== "pending";
                  const saved = cell ? (type.rate !== null ? cell.quantity : cell.amount) : null;
                  const value = edits.has(key) ? edits.get(key) : saved;
                  return (
                    <TableCell key={type.id} className="text-right">
                      {locked ? (
                        <span className="text-muted-foreground inline-flex items-center gap-1 tabular-nums" title={tSafe("hr.variablePay.paidCell", "Paid by a pay run")}>
                          <Lock className="h-3 w-3" aria-hidden />
                          {money(cell.amount)}
                        </span>
                      ) : (
                        <NumberInput
                          aria-label={`${person.name} · ${type.name}`}
                          className="ms-auto w-28 text-right tabular-nums"
                          inputMode="decimal"
                          min={0}
                          step={type.rate !== null ? 1 : 0.01}
                          value={value ?? undefined}
                                                    disabled={!canManage || saving}
                          onValueChange={(next) => {
                            setEdits((current) => {
                              const copy = new Map(current);
                              const normalized = next === undefined || next === 0 ? null : next;
                              if (normalized === (saved ?? null)) copy.delete(key);
                              else copy.set(key, normalized);
                              return copy;
                            });
                          }}
                        />
                      )}
                    </TableCell>
                  );
                })}
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      )}
      {grid.truncated ? <p className="text-muted-foreground text-xs">{tSafe("hr.variablePay.truncated", "Only the first 500 people are shown.")}</p> : null}
    </div>
  );
}
