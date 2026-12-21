"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { KeyRound } from "@/components/icons/i/key-round";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/toast-notification";
import { PinInput } from "@/components/staff/pin-fields";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";

/**
 * The person's own register PIN: what colleagues' tills ask for when they
 * take over (lib/pos/operator.ts). Typed twice, sent once, never shown back.
 *
 * While HR is on (docs/HRM_PLAN.md P9) the same PIN clocks them in and out at
 * the till's time clock, and the card says so (`timeClock`); someone who does
 * not work the till sets it for the clock alone (`clockOnly`).
 */
export function RegisterPinCard({
  hasPin,
  disabled,
  disabledMessage,
  timeClock = false,
  clockOnly = false,
}: {
  hasPin: boolean;
  disabled?: boolean;
  disabledMessage?: string;
  /** HR is on: the PIN is also the time clock's. */
  timeClock?: boolean;
  /** HR is on and they do not work the till: the PIN is the time clock's only. */
  clockOnly?: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [isSet, setIsSet] = useState(hasPin);
  const [pin, setPin] = useState("");
  const [again, setAgain] = useState("");
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (pin !== again) {
      toast.error(tSafe("pos.operator.pinMismatch", "The two PINs are not the same"));
      return;
    }
    setSaving(true);
    try {
      await apiClient.post(clockOnly ? "/api/hr/clock/pin" : "/api/pos/operator/pin", { pin });
      setIsSet(true);
      setPin("");
      setAgain("");
      toast.success(tSafe("pos.operator.pinSaved", "Your register PIN is set"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("pos.operator.failed", "That did not work. Try again.")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <KeyRound className="h-5 w-5" />
          {clockOnly
            ? tSafe("hr.clock.profile.clockOnlyTitle", "Time clock PIN")
            : timeClock
              ? tSafe("hr.clock.profile.title", "Time clock and register PIN")
              : tSafe("profile.pin.title", "Register PIN")}
        </CardTitle>
        <CardDescription>
          {clockOnly
            ? isSet
              ? tSafe("hr.clock.profile.clockOnlyIsSet", "Set. Type it at the POS's time clock to clock in and out.")
              : tSafe("hr.clock.profile.clockOnlyNotSet", "Not set yet. Choose 4 to 8 digits to clock in and out at the POS's time clock.")
            : timeClock
              ? isSet
                ? tSafe("hr.clock.profile.isSet", "Set. Type it at the POS's time clock to clock in and out, and at a colleague's POS to take over.")
                : tSafe("hr.clock.profile.notSet", "Not set yet. Choose 4 to 8 digits: you clock in and out with it at the POS, and take over a POS from a colleague.")
              : isSet
                ? tSafe("profile.pin.isSet", "Set. Type it at a colleague's POS to take over, or to unlock a POS that locked itself.")
                : tSafe("profile.pin.notSet", "Not set yet. Choose 4 to 8 digits to take over a POS from a colleague without signing them out.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-2 sm:max-w-md sm:grid-cols-2">
          <PinInput value={pin} onChange={setPin} label={tSafe("pos.operator.newPin", "New PIN")} />
          <PinInput value={again} onChange={setAgain} label={tSafe("pos.operator.confirmPin", "PIN again")} />
        </div>
        {disabled && disabledMessage ? <p className="text-muted-foreground text-sm">{disabledMessage}</p> : null}
        <div className="flex justify-end">
          <Button type="button" disabled={disabled || saving || pin.length < 4 || again.length < 4} onClick={() => void save()}>
            {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {isSet ? tSafe("pos.operator.changePin", "Change my register PIN") : tSafe("pos.operator.savePin", "Save PIN")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
