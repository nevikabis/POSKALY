"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { KeyRound } from "@/components/icons/i/key-round";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Lock } from "@/components/icons/i/lock";
import { LogOut } from "@/components/icons/i/log-out";
import { UserRound } from "@/components/icons/i/user-round";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { PinInput } from "@/components/staff/pin-fields";
import { useClockInReminder } from "@/components/pos/time-clock/clock-reminders";
import { cn } from "@/lib/utils";
import type { TillLimits } from "@/lib/access/role-limits";
import { rememberOfflinePass } from "@/lib/pos/offline-pass-store";

/** Who is working the till, as the terminal keeps it. */
export interface POSOperator {
  id: string;
  name: string;
  /** A colleague switched in over the signed-in account. */
  switched: boolean;
  /** The operator's own permissions: what the till offers them. */
  permissions: string[];
  canApplyDiscounts: boolean;
  /** Roles review 11: their role's limits at this register's branch. */
  tillLimits?: TillLimits;
}

interface OperatorState {
  operator: { id: string; name: string; switched: boolean };
  sessionUser: { id: string; name: string };
  permissions: string[];
  canApplyDiscounts: boolean;
  tillLimits?: TillLimits;
  /** The server's pass naming who is at the till now, for sales queued offline (lib/pos/offline-pass.ts). */
  offlinePass?: string;
  operators: Array<{ id: string; name: string }>;
  hasPin: boolean;
}

interface POSOperatorDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  isOffline: boolean;
  onSwitched: (operator: POSOperator) => void;
  /** The register this device stands at: only colleagues who work there are offered. */
  registerId?: string;
  /**
   * "switch" (the default) hands the till over; "unlock" is the idle lock
   * (Settings → POS): it cannot be dismissed, and whoever types their PIN —
   * the last cashier or a colleague — gets the till.
   */
  mode?: "switch" | "unlock";
  /**
   * Unlocking starts at this person when they may still take the till: the
   * lock hands a colleague's switch back on the server, so the server's
   * current operator is the signed-in account by then.
   */
  preferOperatorId?: string;
}

/**
 * Hand the till to a colleague: pick their name, type their PIN. Or hand it
 * back to the signed-in account, or set your own PIN. All of it needs the
 * server (lib/pos/operator.ts), so none of it is offered offline; offline the
 * till stays with its last operator. Ported from main-app's F7 dialog.
 */
export function POSOperatorDialog({
  open,
  onOpenChange,
  isOffline,
  onSwitched,
  registerId,
  mode = "switch",
  preferOperatorId,
}: POSOperatorDialogProps) {
  const t = useTranslations("pos.operator");
  const remindClockIn = useClockInReminder();
  const unlocking = mode === "unlock";
  const [state, setState] = React.useState<OperatorState | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [chosen, setChosen] = React.useState<string | null>(null);
  const [pin, setPin] = React.useState("");
  const [newPin, setNewPin] = React.useState("");
  const [confirmPin, setConfirmPin] = React.useState("");
  const [settingPin, setSettingPin] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  const [wasOpen, setWasOpen] = React.useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setState(null);
      setLoadError(null);
      setChosen(null);
      setPin("");
      setNewPin("");
      setConfirmPin("");
      setSettingPin(false);
    }
  }

  React.useEffect(() => {
    if (!open || isOffline) return;
    const controller = new AbortController();
    const query = registerId ? `?registerId=${encodeURIComponent(registerId)}` : "";
    fetch(`/api/pos/operator${query}`, { signal: controller.signal })
      .then(async (res) => {
        const json = await res.json().catch(() => null);
        if (!res.ok || !json?.success) throw new Error(json?.message || t("loadFailed"));
        const data = json.data as OperatorState;
        setState(data);
        // Unlocking starts at whoever was working the till.
        if (unlocking) {
          const preferred = preferOperatorId && data.operators.some((row) => row.id === preferOperatorId) ? preferOperatorId : null;
          setChosen(preferred ?? data.operator.id);
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : t("loadFailed"));
      });
    return () => controller.abort();
  }, [open, isOffline, registerId, t, unlocking, preferOperatorId]);

  if (!open) return null;

  const apply = (data: Omit<OperatorState, "operators" | "hasPin">) => {
    rememberOfflinePass(registerId, data.offlinePass);
    onSwitched({
      id: data.operator.id,
      name: data.operator.name,
      switched: data.operator.switched,
      permissions: data.permissions,
      canApplyDiscounts: data.canApplyDiscounts,
      tillLimits: data.tillLimits,
    });
  };

  const call = async (url: string, init: RequestInit) => {
    const res = await fetch(url, {
      ...init,
      headers: init.body ? { "Content-Type": "application/json" } : undefined,
    });
    const json = await res.json().catch(() => null);
    if (!res.ok || !json?.success) throw new Error(json?.message || t("failed"));
    return json.data;
  };

  const switchTo = async () => {
    if (!chosen || pin.length < 4) return;
    setBusy(true);
    try {
      const data = await call("/api/pos/operator", {
        method: "POST",
        body: JSON.stringify({ userId: chosen, pin, ...(registerId ? { registerId } : {}) }),
      });
      apply(data);
      toast.success(t("switched", { name: data.operator.name }));
      // HRM W1-B: a cashier who took over and has not clocked in hears so.
      remindClockIn(isOffline);
      onOpenChange(false);
    } catch (error) {
      setPin("");
      toast.error(error instanceof Error ? error.message : t("failed"));
    } finally {
      setBusy(false);
    }
  };

  const switchBack = async () => {
    setBusy(true);
    try {
      // G6: with the register, so the rights that come back are this branch's till role.
      const data = await call(`/api/pos/operator${registerId ? `?registerId=${encodeURIComponent(registerId)}` : ""}`, { method: "DELETE" });
      apply(data);
      toast.success(t("switched", { name: data.operator.name }));
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("failed"));
    } finally {
      setBusy(false);
    }
  };

  const savePin = async () => {
    if (newPin !== confirmPin) {
      toast.error(t("pinMismatch"));
      return;
    }
    setBusy(true);
    try {
      await call("/api/pos/operator/pin", { method: "POST", body: JSON.stringify({ pin: newPin }) });
      toast.success(t("pinSaved"));
      setState((prev) => (prev ? { ...prev, hasPin: true } : prev));
      setSettingPin(false);
      setNewPin("");
      setConfirmPin("");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("failed"));
    } finally {
      setBusy(false);
    }
  };

  const pinField = (value: string, onChange: (next: string) => void, label: string, autoFocus = false) => (
    <PinInput
      value={value}
      onChange={onChange}
      label={label}
      autoFocus={autoFocus}
      className="h-11 rounded-xl text-lg"
    />
  );

  let body: React.ReactNode;
  if (isOffline) {
    body = <p className="text-muted-foreground p-5 text-sm">{t("offline")}</p>;
  } else if (loadError) {
    body = <p className="p-5 text-sm text-status-danger-ink">{loadError}</p>;
  } else if (!state) {
    body = (
      <div className="flex justify-center p-10">
        <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" />
      </div>
    );
  } else if (settingPin) {
    body = (
      <div className="space-y-3 p-5">
        <p className="text-muted-foreground text-sm">{t("pinIntro", { name: state.sessionUser.name })}</p>
        {pinField(newPin, setNewPin, t("newPin"), true)}
        {pinField(confirmPin, setConfirmPin, t("confirmPin"))}
        <div className="flex gap-2">
          <Button type="button" variant="ghost" className="h-11 flex-1 rounded-xl" onClick={() => setSettingPin(false)}>
            {t("back")}
          </Button>
          <Button variant="strong"
            type="button"
            className="h-11 flex-1 rounded-xl"
            disabled={busy || newPin.length < 4 || confirmPin.length < 4}
            onClick={savePin}
          >
            {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {t("savePin")}
          </Button>
        </div>
      </div>
    );
  } else {
    // Unlocking offers everyone with a PIN, the last cashier first; switching
    // offers everyone else.
    const people = unlocking
      ? [
          state.operator,
          ...state.operators.filter((row) => row.id !== state.operator.id),
        ]
      : state.operators.filter((row) => row.id !== state.operator.id);
    body = (
      <div className="space-y-4 p-5">
        {!unlocking ? (
          <div className="bg-muted/50 flex items-center gap-3 rounded-xl px-3 py-2.5">
            <UserRound className="text-muted-foreground h-4 w-4" />
            <div className="min-w-0 flex-1 text-sm">
              <p className="text-muted-foreground text-xs">{t("workingNow")}</p>
              <p className="truncate font-semibold">{state.operator.name}</p>
            </div>
            {state.operator.switched ? (
              <Button type="button" variant="outline" size="sm" className="rounded-full" disabled={busy} onClick={switchBack}>
                <LogOut className="me-1 h-3.5 w-3.5" />
                {t("switchBack", { name: state.sessionUser.name })}
              </Button>
            ) : null}
          </div>
        ) : (
          <p className="text-muted-foreground text-sm">{t("lockedIntro")}</p>
        )}

        <div className="space-y-2">
          {!unlocking ? (
            <p className="text-muted-foreground text-small font-medium">{t("takeOver")}</p>
          ) : null}
          {people.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t("nobody")}</p>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {people.map((row) => (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => {
                    setChosen(row.id);
                    setPin("");
                  }}
                  aria-pressed={chosen === row.id}
                  className={cn(
                    "truncate rounded-xl border px-3 py-2 text-start text-sm",
                    chosen === row.id ? "border-primary bg-primary/5 font-medium" : "hover:bg-muted",
                  )}
                >
                  {row.name}
                </button>
              ))}
            </div>
          )}
          {chosen ? (
            <div className="space-y-2 pt-1">
              {pinField(pin, setPin, t("pin"), true)}
              <Button variant="strong" type="button" className="h-11 w-full rounded-xl" disabled={busy || pin.length < 4} onClick={switchTo}>
                {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <KeyRound className="me-2 h-4 w-4" />}
                {unlocking ? t("unlock") : t("switch")}
              </Button>
            </div>
          ) : null}
        </div>

        {!state.operator.switched && !unlocking ? (
          <button
            type="button"
            className="text-action-ink text-xs font-medium hover:underline"
            onClick={() => setSettingPin(true)}
          >
            {state.hasPin ? t("changePin") : t("setPin")}
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className="animate-in fade-in fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 duration-200"
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy && !unlocking) onOpenChange(false);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={unlocking ? t("lockedTitle") : t("title")}
        className="bg-background w-full max-w-md overflow-hidden rounded-2xl border shadow-2xl"
      >
        <div className="flex items-center justify-between border-b px-5 py-3.5">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            {unlocking ? <Lock className="h-4 w-4" /> : null}
            {unlocking ? t("lockedTitle") : t("title")}
          </h2>
          {!unlocking ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8 rounded-full"
              onClick={() => onOpenChange(false)}
              disabled={busy}
              aria-label={t("close")}
            >
              <X className="h-4 w-4" />
            </Button>
          ) : null}
        </div>
        {body}
      </div>
    </div>
  );
}
