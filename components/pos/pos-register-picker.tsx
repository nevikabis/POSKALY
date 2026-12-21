"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Check } from "@/components/icons/i/check";
import { Loader2 } from "@/components/icons/i/loader-2";
import { MonitorSmartphone } from "@/components/icons/i/monitor-smartphone";
import { Store } from "@/components/icons/i/store";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { TillBranch } from "@/lib/locations/registers";

interface POSRegisterPickerProps {
  branches: TillBranch[];
  recentRegisterIds: string[];
  preselectedRegisterId?: string;
  cashierName: string | null;
  onConfirm: (registerId: string) => void;
  /**
   * Put the question away and stay at the register the device has: given only
   * when it has one (a switch asked for), never for the first pick.
   */
  onCancel?: () => void;
  /** The list is being read again. */
  isRefreshing?: boolean;
}

/**
 * The shift-start question: which register does this device stand at
 * (branch → register, from M2's `/api/pos/registers`). Covers the terminal
 * until answered; the pick is kept per device (lib/pos/register-device.ts).
 * Asked again to switch, it also closes by ✕, Esc or a click beside it.
 */
export function POSRegisterPicker({ branches, recentRegisterIds, preselectedRegisterId, cashierName, onConfirm, onCancel, isRefreshing }: POSRegisterPickerProps) {
  const t = useTranslations("pos.register");
  const tc = useTranslations("common");
  const allRegisters = branches.flatMap((branch) => branch.registers.map((register) => ({ ...register, branch })));
  const [chosen, setChosen] = React.useState<string>(preselectedRegisterId && allRegisters.some((r) => r.id === preselectedRegisterId) ? preselectedRegisterId : (recentRegisterIds.find((id) => allRegisters.some((r) => r.id === id)) ?? ""));
  const recent = new Set(recentRegisterIds);

  React.useEffect(() => {
    if (!onCancel) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onCancel]);

  return (
    <div
      className="absolute inset-0 z-40 flex items-center justify-center bg-background/80 p-4 backdrop-blur-sm"
      onClick={(event) => {
        // Beside the card, not on it.
        if (onCancel && event.target === event.currentTarget) onCancel();
      }}
    >
      <div role="dialog" aria-modal="true" aria-label={t("pickTitle")} className="relative w-full max-w-lg overflow-hidden rounded-2xl border bg-background shadow-2xl">
        {onCancel ? (
          <Button type="button" variant="ghost" size="icon" onClick={onCancel} aria-label={tc("close")} title={tc("close")} className="absolute end-3 top-3 h-8 w-8 rounded-full text-muted-foreground">
            <X className="h-4 w-4" />
          </Button>
        ) : null}
        <div className="border-b px-5 py-4 pe-12">
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <MonitorSmartphone className="h-4 w-4" />
            {t("pickTitle")}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{cashierName ? t("pickIntroNamed", { name: cashierName }) : t("pickIntro")}</p>
        </div>
        <div className="max-h-[60vh] space-y-4 overflow-y-auto p-5">
          {branches.length === 0 ? (
            <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">{isRefreshing ? <Loader2 className="mx-auto h-5 w-5 animate-spin" /> : t("pickNone")}</p>
          ) : (
            branches.map((branch) => (
              <div key={branch.id}>
                <p className="mb-2 flex items-center gap-1.5 text-small font-medium text-muted-foreground">
                  <Store className="h-3.5 w-3.5" />
                  {branch.name}
                  {branch.code ? <span className="font-mono">({branch.code})</span> : null}
                </p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {branch.registers.map((register) => {
                    const active = chosen === register.id;
                    return (
                      <button
                        key={register.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setChosen(register.id)}
                        className={cn("flex items-center gap-3 rounded-xl border px-3 py-2.5 text-start transition-colors", active ? "border-action bg-action-soft" : "border-border/60 hover:bg-muted/60")}
                      >
                        <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg font-mono text-xs", active ? "bg-action-soft text-action-ink" : "bg-muted text-muted-foreground")}>{register.code}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium">{register.name}</span>
                          {recent.has(register.id) ? <span className="block text-xs text-muted-foreground">{t("pickRecent")}</span> : null}
                        </span>
                        {active ? <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-full bg-card text-foreground ring-2 ring-action"><Check className="size-3.5" /></span> : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
        <div className="border-t px-5 py-4">
          <Button variant="strong" type="button" className="h-11 w-full rounded-xl" disabled={!chosen} onClick={() => chosen && onConfirm(chosen)}>
            {t("pickConfirm")}
          </Button>
        </div>
      </div>
    </div>
  );
}
