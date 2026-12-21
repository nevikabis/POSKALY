"use client";

import { useTranslations } from "next-intl";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { cn } from "@/lib/utils";
import type { LocationRow } from "@/lib/locations/locations";
import type { RegisterRow } from "@/lib/locations/registers";

export interface ScopeValue {
  /** Empty: every branch. */
  locationIds: string[];
  /** Empty: every register (of the branches above). */
  registerIds: string[];
}

/**
 * Where a staff member works: every branch, or some; every register of them,
 * or some. Empty lists mean "every" (lib/access/scope.ts), which is offered
 * only to someone who works everywhere themselves (`canGiveEvery…`); the
 * server refuses the rest anyway (lib/access/staff-rules.ts).
 *
 * The branches are always listed with their ticks (G1): with every branch on
 * they show all ticked; turning it off goes back to `defaultBranchId`.
 */
export function ScopePicker({
  value,
  onChange,
  branches,
  registers,
  canGiveEveryBranch,
  canGiveEveryRegister,
  defaultBranchId,
  disabled,
}: {
  value: ScopeValue;
  onChange: (next: ScopeValue) => void;
  branches: LocationRow[];
  registers: RegisterRow[];
  canGiveEveryBranch: boolean;
  canGiveEveryRegister: boolean;
  /** Where "every branch" turned off starts: the creator's default branch. Absent: the first listed. */
  defaultBranchId?: string;
  disabled?: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const everyBranch = value.locationIds.length === 0;
  const everyRegister = value.registerIds.length === 0;

  // Registers of the chosen branches (all of them when every branch is chosen).
  const offeredRegisters = registers.filter(
    (register) => register.isActive && (everyBranch || value.locationIds.includes(register.locationId)),
  );

  const toggleBranch = (id: string, on: boolean) => {
    const locationIds = on ? [...value.locationIds, id] : value.locationIds.filter((entry) => entry !== id);
    // A register at a branch no longer chosen goes with it.
    const registerIds = value.registerIds.filter((registerId) => {
      const register = registers.find((entry) => entry.id === registerId);
      return register && (locationIds.length === 0 || locationIds.includes(register.locationId));
    });
    onChange({ locationIds, registerIds });
  };

  const toggleRegister = (id: string, on: boolean) =>
    onChange({
      ...value,
      registerIds: on ? [...value.registerIds, id] : value.registerIds.filter((entry) => entry !== id),
    });

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-4">
          <div>
            <Label htmlFor="scope-every-branch" className="text-sm font-medium">
              {tSafe("team.scope.everyBranch", "Every branch")}
            </Label>
            <p className="text-muted-foreground text-xs">
              {canGiveEveryBranch
                ? tSafe("team.scope.everyBranchHint", "Works at every branch, including ones added later.")
                : tSafe("team.scope.everyBranchLocked", "Only someone who works at every branch can give this.")}
            </p>
          </div>
          <Switch
            id="scope-every-branch"
            checked={everyBranch}
            disabled={disabled || (!canGiveEveryBranch && !everyBranch)}
            onCheckedChange={(on) => {
              const start = branches.find((branch) => branch.id === defaultBranchId) ?? branches[0];
              onChange(on ? { locationIds: [], registerIds: [] } : { locationIds: start ? [start.id] : [], registerIds: [] });
            }}
          />
        </div>
        {branches.length > 0 ? (
          <div className="grid gap-2 rounded-lg border p-3 sm:grid-cols-2">
            {branches.map((branch) => (
              <label
                key={branch.id}
                className={cn("flex min-w-0 items-center gap-2 text-sm", everyBranch ? "text-muted-foreground" : "cursor-pointer")}
              >
                <Checkbox
                  checked={everyBranch || value.locationIds.includes(branch.id)}
                  disabled={disabled || everyBranch || (value.locationIds.length === 1 && value.locationIds[0] === branch.id)}
                  onCheckedChange={(on) => toggleBranch(branch.id, on === true)}
                />
                <span className="truncate">{branch.name}</span>
                {branch.isDefault ? (
                  <span className="text-muted-foreground shrink-0 text-xs">· {tSafe("team.scope.defaultBranch", "Default")}</span>
                ) : null}
              </label>
            ))}
          </div>
        ) : null}
        {!everyBranch ? (
          <p className="text-muted-foreground text-xs">
            {tSafe("team.scope.pickBranchesHint", "Tick every branch they work at. They see and sell only there.")}
          </p>
        ) : null}
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-4">
          <div>
            <Label htmlFor="scope-every-register" className="text-sm font-medium">
              {tSafe("team.scope.everyRegister", "Every register")}
            </Label>
            <p className="text-muted-foreground text-xs">
              {tSafe("team.scope.everyRegisterHint", "Any POS at the branches above. Narrow it to tie someone to particular POS terminals.")}
            </p>
          </div>
          <Switch
            id="scope-every-register"
            checked={everyRegister}
            disabled={disabled || offeredRegisters.length === 0 || (!canGiveEveryRegister && !everyRegister)}
            onCheckedChange={(on) =>
              onChange({ ...value, registerIds: on ? [] : offeredRegisters[0] ? [offeredRegisters[0].id] : [] })
            }
          />
        </div>
        {!everyRegister ? (
          <div className="grid gap-2 rounded-lg border p-3 sm:grid-cols-2">
            {offeredRegisters.map((register) => (
              <label key={register.id} className="flex min-w-0 cursor-pointer items-center gap-2 text-sm">
                <Checkbox
                  checked={value.registerIds.includes(register.id)}
                  disabled={disabled || (value.registerIds.length === 1 && value.registerIds[0] === register.id)}
                  onCheckedChange={(on) => toggleRegister(register.id, on === true)}
                />
                <span className="min-w-0 truncate">
                  {register.name}
                  <span className="text-muted-foreground ms-1 text-xs">· {register.locationName}</span>
                </span>
              </label>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
