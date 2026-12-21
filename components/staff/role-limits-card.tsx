"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Gauge } from "@/components/icons/i/gauge";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError, ApiClientError } from "@/lib/api/client";
import { isPercentLimit, ROLE_LIMIT_KEYS, tillLimitValue, type RoleLimitKey, type RoleLimits } from "@/lib/access/role-limits";
import type { RoleLimitsView } from "@/lib/access/role-limits-service";
import { formatCurrency } from "@/lib/intl/money";

type Draft = Record<RoleLimitKey, string>;

const LABELS: Record<RoleLimitKey, { key: string; fallback: string; hintKey: string; hint: string }> = {
  maxDiscountPercent: { key: "roles.limits.maxDiscountPercent", fallback: "Most discount per sale", hintKey: "roles.limits.maxDiscountPercentHint", hint: "Share of the sale's subtotal, lines and sale discount together." },
  maxPriceChangePercent: { key: "roles.limits.maxPriceChangePercent", fallback: "Most price change", hintKey: "roles.limits.maxPriceChangePercentHint", hint: "How far a typed price may move from the item's own price, up or down." },
  maxRefundAmount: { key: "roles.limits.maxRefundAmount", fallback: "Most refund per return", hintKey: "roles.limits.maxRefundAmountHint", hint: "What one return gives back, however it is paid." },
  maxCashOutAmount: { key: "roles.limits.maxCashOutAmount", fallback: "Most cash out at once", hintKey: "roles.limits.maxCashOutAmountHint", hint: "What one cash-out takes from the drawer." },
};

const ORDER: RoleLimitKey[] = ["maxDiscountPercent", "maxPriceChangePercent", "maxRefundAmount", "maxCashOutAmount"];

const toDraft = (limits: RoleLimits): Draft =>
  Object.fromEntries(ROLE_LIMIT_KEYS.map((key) => [key, limits[key] === undefined || limits[key] === null ? "" : String(limits[key])])) as Draft;

/** A box's number, null when empty, undefined when it is not a usable number. */
function readBox(key: RoleLimitKey, text: string): number | null | undefined {
  const trimmed = text.trim().replace(",", ".");
  if (!trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0) return undefined;
  if (isPercentLimit(key) && value > 100) return undefined;
  return value;
}

/**
 * Roles review 11, on Staff → Roles: the most this role's holders do alone at
 * the till: discount per sale, price change, refund per return, cash out at
 * once. An empty box is the business default (the discount cap of Settings →
 * POS) or no limit. Past a limit, a colleague whose own limit covers it
 * approves with their register PIN (roles review 10). At a branch where
 * someone has a till role, that role's limits apply there. Saves on its own
 * (lib/access/role-limits-service.ts), apart from the permissions; the server
 * applies the role rules and lets nobody set a limit beyond their own.
 */
export function RoleLimitsCard({ roleId, frozen }: { roleId: string; frozen: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [view, setView] = useState<RoleLimitsView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    setView(null);
    setDraft(null);
    apiClient
      .get<{ limits: RoleLimitsView }>(`/api/staff/roles/${roleId}/limits`)
      .then((data) => {
        if (!live) return;
        setView(data.limits);
        setDraft(toDraft(data.limits.limits));
      })
      .catch((error) => toast.error(describeApiError(error, tSafe("roles.limits.loadFailed", "The till limits could not be loaded"))));
    return () => {
      live = false;
    };
  }, [roleId, tSafe]);

  const shown = (key: RoleLimitKey, value: number) =>
    isPercentLimit(key) ? `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value)}%` : formatCurrency(value, view?.currency ?? "USD");

  if (!view || !draft) {
    return (
      <Card>
        <CardContent className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          {tSafe("roles.limits.loading", "Loading the till limits…")}
        </CardContent>
      </Card>
    );
  }

  const values = Object.fromEntries(ORDER.map((key) => [key, readBox(key, draft[key])])) as Record<RoleLimitKey, number | null | undefined>;
  const invalid = ORDER.some((key) => values[key] === undefined);
  const beyondOwn = (key: RoleLimitKey) => {
    if (!view.editorLimits) return false;
    const value = values[key];
    const asked = value === null || value === undefined ? (key === "maxDiscountPercent" ? view.defaults.discountCapPercent : Number.POSITIVE_INFINITY) : value;
    return asked > tillLimitValue(view.editorLimits, key) + 0.000001;
  };
  const dirty = ORDER.some((key) => (values[key] ?? null) !== (view.limits[key] ?? null));

  const save = async () => {
    if (invalid) return;
    setSaving(true);
    try {
      const limits = Object.fromEntries(ORDER.map((key) => [key, values[key] ?? null]));
      const data = await apiClient.put<{ limits: RoleLimitsView }>(`/api/staff/roles/${roleId}/limits`, { limits, expectedVersion: view.version });
      setView(data.limits);
      setDraft(toDraft(data.limits.limits));
      toast.success(tSafe("roles.limits.saved", "Till limits saved"));
    } catch (error) {
      if (error instanceof ApiClientError && error.code === "ROLE_CHANGED") {
        toast.error(tSafe("roles.limits.changedElsewhere", "Someone else saved these limits meanwhile. Reload the page and make your change again."));
      } else {
        toast.error(describeApiError(error, tSafe("roles.limits.saveFailed", "The till limits could not be saved")));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Gauge className="h-4 w-4" />
          {tSafe("roles.limits.title", "Till limits")}
        </CardTitle>
        <CardDescription>
          {tSafe(
            "roles.limits.description",
            "The most this role's holders do alone at the till. Leave a box empty for the business default. Past a limit, a colleague whose own limit covers it approves with their PIN. At a branch where someone has a till role, that role's limits apply there.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          {ORDER.map((key) => {
            const label = LABELS[key];
            const value = values[key];
            const fallback =
              key === "maxDiscountPercent"
                ? tSafe("roles.limits.businessDefault", "Empty: the business default, {value}", { value: shown(key, view.defaults.discountCapPercent) })
                : tSafe("roles.limits.noLimit", "Empty: no limit");
            const id = `role-limit-${key}`;
            return (
              <div key={key} className="space-y-1.5">
                <Label htmlFor={id}>{tSafe(label.key, label.fallback)}</Label>
                <div className="relative">
                  <Input
                    id={id}
                    inputMode="decimal"
                    value={draft[key]}
                    onChange={(event) => setDraft((current) => (current ? { ...current, [key]: event.target.value } : current))}
                    placeholder={key === "maxDiscountPercent" ? String(view.defaults.discountCapPercent) : tSafe("roles.limits.none", "No limit")}
                    disabled={frozen || saving}
                    aria-invalid={value === undefined || undefined}
                    className="pe-14"
                  />
                  <span className="pointer-events-none absolute inset-y-0 end-3 flex items-center text-xs text-muted-foreground">
                    {isPercentLimit(key) ? "%" : view.currency}
                  </span>
                </div>
                <p className="text-xs text-muted-foreground">{tSafe(label.hintKey, label.hint)}</p>
                <p className="text-xs text-muted-foreground">
                  {value === null ? fallback : value === undefined ? tSafe("roles.limits.invalid", "Enter a number, 0 or more (at most 100 for a share)") : shown(key, value)}
                </p>
                {view.editorLimits && beyondOwn(key) ? (
                  <p className="text-xs text-status-warning-ink">
                    {tSafe("roles.limits.beyondOwn", "Beyond your own limit ({value}): only someone whose limit covers it can set this.", {
                      value: Number.isFinite(tillLimitValue(view.editorLimits, key)) ? shown(key, tillLimitValue(view.editorLimits, key)) : tSafe("roles.limits.none", "No limit"),
                    })}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
        {frozen ? (
          <p className="text-xs text-muted-foreground">{tSafe("roles.limits.frozen", "You cannot change this role's limits.")}</p>
        ) : (
          <div className="flex justify-end">
            <Button onClick={save} disabled={!dirty || invalid || saving}>
              {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
              {tSafe("roles.limits.save", "Save limits")}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
