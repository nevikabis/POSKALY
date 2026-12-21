"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { KeyRound } from "@/components/icons/i/key-round";
import { Loader2 } from "@/components/icons/i/loader-2";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { PinInput } from "@/components/staff/pin-fields";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";

interface ClockPinState {
  hasLogin: boolean;
  hasPin: boolean;
  lockedUntil: string | null;
}

/**
 * The clock PIN on an HR file (docs/HRM_PLAN.md P9). Someone with a login
 * clocks in with their register PIN, set on the Team page or their profile:
 * the card says so and whether one is set. Someone without a login gets their
 * PIN here, from a manager with `hr.manage_employees`; typed twice, sent once,
 * never shown back.
 */
export function EmployeeClockPinCard({ employeeId, permissions }: EmployeeTabProps): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const { confirm } = useConfirmation();
  const canManage = hasPermission(permissions, "hr.manage_employees");
  const [state, setState] = useState<ClockPinState | null>(null);
  const [failed, setFailed] = useState(false);
  const [pin, setPin] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setState(await apiClient.get<ClockPinState>(`/api/hr/employees/${employeeId}/pin`));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [employeeId]);
  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    if (pin !== again) {
      toast.error(tSafe("hr.clock.pinMismatch", "The two PINs are not the same"));
      return;
    }
    setBusy(true);
    try {
      await apiClient.post(`/api/hr/employees/${employeeId}/pin`, { pin });
      setPin("");
      setAgain("");
      toast.success(tSafe("hr.clock.pinSaved", "Clock PIN saved"));
      await load();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.clock.failed", "That did not work. Try again.")));
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    const ok = await confirm({
      type: "danger",
      title: tSafe("hr.clock.clearTitle", "Clear the clock PIN?"),
      description: tSafe("hr.clock.clearDescription", "They cannot clock in at the POS until a new PIN is set."),
      confirmText: tSafe("hr.clock.clear", "Clear PIN"),
      confirmVariant: "destructive",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await apiClient.delete(`/api/hr/employees/${employeeId}/pin`);
      toast.success(tSafe("hr.clock.pinCleared", "Clock PIN cleared"));
      await load();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.clock.failed", "That did not work. Try again.")));
    } finally {
      setBusy(false);
    }
  };

  let status: string;
  if (!state) status = failed ? tSafe("hr.clock.loadFailed", "The PIN could not be checked.") : "";
  else if (state.hasLogin) {
    status = state.hasPin
      ? tSafe("hr.clock.loginPinSet", "Clocks in with their register PIN, which is set. They change it on their profile; a manager on the Team page.")
      : tSafe("hr.clock.loginPinNotSet", "Clocks in with their register PIN, not set yet. They set it on their profile; a manager on the Team page.");
  } else {
    status = state.hasPin
      ? tSafe("hr.clock.pinSet", "A PIN is set: they clock in at the POS with it.")
      : tSafe("hr.clock.pinNotSet", "No PIN yet: they cannot clock in at the POS until one is set.");
  }

  return (
    <Card data-testid="hr-clock-pin-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <KeyRound className="h-4 w-4" />
          {tSafe("hr.clock.title", "Clock PIN")}
        </CardTitle>
        <CardDescription>{state || failed ? status : <Loader2 className="h-4 w-4 animate-spin" />}</CardDescription>
      </CardHeader>
      {state ? (
        <CardContent className="space-y-3">
          {state.lockedUntil ? (
            <p className="rounded-lg bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
              {tSafe("hr.clock.locked", "Locked after wrong PINs until {time}.", {
                time: format.dateTime(new Date(state.lockedUntil), { hour: "2-digit", minute: "2-digit" }),
              })}
            </p>
          ) : null}
          {!state.hasLogin && canManage ? (
            <>
              <div className="grid gap-2 sm:grid-cols-2">
                <PinInput value={pin} onChange={setPin} label={tSafe("hr.clock.newPin", "New PIN")} />
                <PinInput value={again} onChange={setAgain} label={tSafe("hr.clock.confirmPin", "PIN again")} />
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                {state.hasPin ? (
                  <Button type="button" variant="ghost" disabled={busy} onClick={() => void clear()}>
                    {tSafe("hr.clock.clear", "Clear PIN")}
                  </Button>
                ) : null}
                <Button type="button" disabled={busy || pin.length < 4 || again.length < 4} onClick={() => void save()}>
                  {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
                  {state.hasPin ? tSafe("hr.clock.change", "Change PIN") : tSafe("hr.clock.save", "Save PIN")}
                </Button>
              </div>
            </>
          ) : null}
        </CardContent>
      ) : null}
    </Card>
  );
}
