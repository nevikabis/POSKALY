"use client";

import { IconTile } from "@/components/common/icon-tile";
import { useState } from "react";
import { useTranslations } from "next-intl";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Shield } from "@/components/icons/i/shield";
import { Loader2 } from "@/components/icons/i/loader-2";
import { CheckCircle } from "@/components/icons/i/check-circle";
import { XCircle } from "@/components/icons/i/x-circle";
import { authClient } from "@/lib/auth/auth-client";
import { TwoFactorEnrollment } from "@/components/account/two-factor-enrollment";

interface TwoFactorManagementCardProps {
  /** Whether this account has an authenticator enrolled (from the session). */
  twoFactorEnabled: boolean;
  /** Whether Settings → Security offers two-factor sign-in at all. */
  available: boolean;
  disabled?: boolean;
  disabledMessage?: string;
  /** Roles review 13: their role requires it, so it is not turned off here (the server refuses it too). */
  requiredByRole?: boolean;
}

/**
 * Self-service two-factor authentication, on the profile page.
 *
 * 2FA is a personal choice, never forced: the card appears only while
 * Settings → Security offers it (`available`), and a person already enrolled
 * can always manage or disable it, even after the switch is turned off.
 * The state arrives from the server render (the session), so the card draws
 * at once.
 */
export function TwoFactorManagementCard({
  twoFactorEnabled,
  available,
  disabled = false,
  disabledMessage,
  requiredByRole = false,
}: TwoFactorManagementCardProps) {
  const t = useTranslations();
  const [is2FAEnabled, setIs2FAEnabled] = useState(twoFactorEnabled);
  const [isEnrolling, setIsEnrolling] = useState(false);
  const [isDisabling, setIsDisabling] = useState(false);
  const [disablePassword, setDisablePassword] = useState("");
  const [showDisableConfirm, setShowDisableConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleDisable2FA = async () => {
    if (disabled) return;
    if (!disablePassword) return;

    setIsDisabling(true);
    setError(null);

    try {
      const res = await authClient.twoFactor.disable({
        password: disablePassword,
      });

      if (res.error) {
        setError(
          res.error.message ||
            t("account.disable2FAFailed"),
        );
        return;
      }

      setIs2FAEnabled(false);
      setShowDisableConfirm(false);
      setDisablePassword("");
      setSuccess(
        t("account.twoFactorDisabledSuccess"),
      );
    } catch {
      setError(
        t("account.genericTryAgain"),
      );
    } finally {
      setIsDisabling(false);
    }
  };

  // Personal preference: only surface 2FA when the admin has enabled it for this
  // role. Users already enrolled keep access so they can manage/disable it.
  if (!available && !is2FAEnabled) {
    return null;
  }

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <IconTile icon={<Shield />} size="sm" />
            <div>
              <CardTitle className="text-lg">
                {t("account.twoFactorAuth")}
              </CardTitle>
              <CardDescription>
                {t("account.twoFactorDescription")}
              </CardDescription>
            </div>
          </div>
          <Badge variant={is2FAEnabled ? "default" : "secondary"}>
            {is2FAEnabled
              ? t("common.enabled")
              : t("common.disabled")}
          </Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {success && (
          <div className="p-4 bg-status-success/10 border border-status-success/20 rounded-lg flex items-center gap-3">
            <CheckCircle className="h-5 w-5 text-status-success" />
            <span className="text-status-success-ink">{success}</span>
          </div>
        )}
        {error && (
          <div className="p-4 bg-destructive/10 border border-destructive/20 rounded-lg flex items-center gap-3">
            <XCircle className="h-5 w-5 text-destructive" />
            <span className="text-destructive">{error}</span>
          </div>
        )}

        {is2FAEnabled && !isEnrolling ? (
          <>
            <p className="text-sm text-muted-foreground">
              {t("account.twoFactorEnabledInfo")}
            </p>

            {requiredByRole ? (
              <p className="text-sm text-muted-foreground">{t("account.twoFactorRequiredByRole")}</p>
            ) : showDisableConfirm ? (
              <div className="space-y-4 max-w-sm">
                <p className="text-sm font-medium text-destructive">
                  {t("account.confirmDisable2FA")}
                </p>
                <div className="flex gap-2">
                  <Input
                    type="password"
                    value={disablePassword}
                    onChange={(e) => setDisablePassword(e.target.value)}
                    placeholder={t("auth.password")}
                    disabled={disabled || isDisabling}
                  />
                  <Button
                    variant="destructive"
                    onClick={handleDisable2FA}
                    disabled={disabled || !disablePassword || isDisabling}
                  >
                    {isDisabling ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      t("common.confirm")
                    )}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setShowDisableConfirm(false);
                      setDisablePassword("");
                    }}
                    disabled={isDisabling}
                  >
                    {t("common.cancel")}
                  </Button>
                </div>
              </div>
            ) : (
              <Button
                variant="destructive"
                onClick={() => setShowDisableConfirm(true)}
                disabled={disabled}
              >
                {t("account.disable2FA")}
              </Button>
            )}
          </>
        ) : (
          <TwoFactorEnrollment
            disabled={disabled}
            description={t("account.twoFactorDisabledInfo")}
            onEnabled={() => {
              setIs2FAEnabled(true);
              setIsEnrolling(true);
              setSuccess(
                t("account.twoFactorEnabledSuccess"),
              );
            }}
            onDone={() => setIsEnrolling(false)}
          />
        )}
        {disabled && disabledMessage && (
          <p className="text-xs text-muted-foreground">{disabledMessage}</p>
        )}
      </CardContent>
    </Card>
  );
}
