"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { Eye } from "@/components/icons/i/eye";
import { KeyRound } from "@/components/icons/i/key-round";
import { Loader2 } from "@/components/icons/i/loader-2";
import { UserCheck } from "@/components/icons/i/user-check";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SETTINGS_SECTIONS } from "@/components/settings/settings-sections";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient } from "@/lib/api/client";
import { PERMISSION_GROUP_LABELS, PERMISSION_LABELS, permissionGroupLabelKey, permissionLabelKey } from "@/lib/access/permission-labels";
import { previewRole, tillLimitFor } from "@/lib/access/role-preview";
import type { RoleLimitsView } from "@/lib/access/role-limits-service";
import type { RoleSecurity } from "@/lib/access/role-security";
import type { NavFeature } from "@/lib/navigation/nav";
import { reportTextKey } from "@/lib/reports/report-catalog";
import { formatCurrency } from "@/lib/intl/money";
import { cn } from "@/lib/utils";


// i18n-prefix: nav.
// i18n-prefix: roles.preview.tillActions.
// i18n-prefix: roles.dashboardFocuses.
// i18n-prefix: reports.list.
const FOCUS_FALLBACK: Record<string, string> = {
  overview: "Overview (owner, manager)",
  till: "Till",
  stock: "Stock",
  purchasing: "Buying",
  finance: "Money",
  hr: "HR",
};

const TILL_ACTION_FALLBACK: Record<string, string> = {
  void: "Void a sale",
  discount: "Give a discount",
  price_change: "Change a price",
  return: "Take a return",
  credit_sale: "Sell on account",
  cash_in: "Put cash in the drawer",
  cash_out: "Take cash out of the drawer",
  no_sale: "Open the drawer without a sale",
};

const WEEK = [1, 2, 3, 4, 5, 6, 0] as const;

/**
 * Roles review 17: "Preview this role". What someone holding the role would
 * get, from the permissions in the editor now (saved or not), read with the
 * app's own rules (lib/access/role-preview.ts). The till limits and sign-in
 * rules are the role's saved ones: they are saved on their own cards. Nobody
 * is signed in as anyone.
 */
export function RolePreviewDialog({
  open,
  onClose,
  roleId,
  roleName,
  draft,
  hiddenNavFeatures,
}: {
  open: boolean;
  onClose: () => void;
  roleId: string;
  roleName: string;
  draft: { permissions: readonly string[]; homePage: string; dashboardFocus: string };
  hiddenNavFeatures: readonly NavFeature[];
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [limits, setLimits] = useState<RoleLimitsView | null>(null);
  const [security, setSecurity] = useState<{ security: RoleSecurity; timeZone: string } | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoading(true);
    // Either may fail (a role deleted meanwhile): the preview still shows what the permissions give.
    void Promise.allSettled([
      apiClient.get<{ limits: RoleLimitsView }>(`/api/staff/roles/${roleId}/limits`),
      apiClient.get<{ security: RoleSecurity; timeZone: string }>(`/api/staff/roles/${roleId}/security`),
    ]).then(([limitsResult, securityResult]) => {
      if (!live) return;
      setLimits(limitsResult.status === "fulfilled" ? limitsResult.value.limits : null);
      setSecurity(securityResult.status === "fulfilled" ? securityResult.value : null);
      setLoading(false);
    });
    return () => {
      live = false;
    };
  }, [open, roleId]);

  const preview = useMemo(
    () =>
      previewRole({
        permissions: draft.permissions,
        homePage: draft.homePage,
        dashboardFocus: draft.dashboardFocus,
        hiddenNavFeatures,
        settingsSections: SETTINGS_SECTIONS,
      }),
    [draft.permissions, draft.homePage, draft.dashboardFocus, hiddenNavFeatures],
  );

  const dayNames = useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
    // 2023-01-01 was a Sunday.
    return Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((day) => [day, format.format(new Date(Date.UTC(2023, 0, 1 + day)))])) as Record<number, string>;
  }, [locale]);

  const money = (value: number) => formatCurrency(value, limits?.currency || "USD");
  const permissionLabel = (key: string) => tSafe(permissionLabelKey(key), PERMISSION_LABELS[key] ?? key);
  const focusLabel = (focus: string) => tSafe(`roles.dashboardFocuses.${focus}`, FOCUS_FALLBACK[focus] ?? focus);
  const homeLabel = (path: string) => {
    if (path === "/pos") return tSafe("roles.homePages.pos", "POS (the till)");
    if (path === "/dashboard") return tSafe("roles.homePages.dashboard", "Dashboard");
    // Without the dashboard: the first page of their menu, or their profile when they have none.
    const page = preview.pages.find((entry) => entry.href === path);
    return page ? tSafe(`nav.${page.key}`, page.key) : tSafe("common.profile", "Profile");
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Eye className="h-4 w-4" />
            {tSafe("roles.preview.title", "Preview: {name}", { name: roleName })}
          </DialogTitle>
          <DialogDescription>
            {tSafe(
              "roles.preview.description",
              "What someone with this role would see and be able to do, from the permissions ticked now, saved or not. Nobody is signed in as them.",
            )}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 text-sm">
          {preview.unmet.length > 0 ? (
            <Notice>
              {tSafe("roles.preview.unmet", "{count, plural, one {# permission does nothing as the role stands: it needs another one ticked.} other {# permissions do nothing as the role stands: they need others ticked.}}", {
                count: preview.unmet.length,
              })}
            </Notice>
          ) : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <Section title={tSafe("roles.preview.home", "Opens on sign-in")}>
              <p className="font-medium">{homeLabel(preview.home.path)}</p>
              {preview.home.tillRefused ? (
                <Notice>{tSafe("roles.preview.tillRefused", "The role is set to open the till, but it cannot use the POS, so it opens the dashboard.")}</Notice>
              ) : null}
            </Section>

            <Section title={tSafe("roles.preview.dashboard", "Dashboard")}>
              {preview.dashboard.opens ? (
                <>
                  <p className="font-medium">
                    {focusLabel(preview.dashboard.focus)}
                    {preview.dashboard.automatic ? (
                      <span className="text-muted-foreground font-normal"> · {tSafe("roles.preview.automatic", "picked from the permissions")}</span>
                    ) : null}
                  </p>
                  {preview.dashboard.sections.length > 1 ? (
                    <p className="text-muted-foreground text-xs">
                      {tSafe("roles.preview.alsoSections", "Also shows: {list}", {
                        list: preview.dashboard.sections.slice(1).map(focusLabel).join(", "),
                      })}
                    </p>
                  ) : null}
                  <p className="text-muted-foreground text-xs">
                    {tSafe("roles.preview.widgets", "{count, plural, =0 {No figures or lists: an empty dashboard.} one {# figure or list.} other {# figures and lists.}}", {
                      count: preview.dashboard.widgets,
                    })}
                  </p>
                </>
              ) : (
                <p className="text-muted-foreground">{tSafe("roles.preview.noDashboard", "Does not open.")}</p>
              )}
            </Section>
          </div>

          <Section title={tSafe("roles.preview.menu", "Their menu")}>
            {preview.menu.length === 0 && preview.settings.length === 0 ? (
              <p className="text-muted-foreground">{tSafe("roles.preview.noMenu", "Nothing: only their own profile and notifications open.")}</p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {preview.menu.map((group) => (
                  <div key={group.key}>
                    {group.key !== "main" ? (
                      <p className="text-muted-foreground mb-1 text-xs font-semibold uppercase">{tSafe(`nav.groups.${group.key}`, group.key)}</p>
                    ) : null}
                    <ul className="space-y-0.5">
                      {group.items.map((entry) => (
                        <li key={entry.key}>
                          <span className="font-medium">{tSafe(`nav.${entry.key}`, entry.key)}</span>
                          {entry.items?.length ? (
                            <span className="text-muted-foreground"> — {entry.items.map((child) => tSafe(`nav.${child.key}`, child.key)).join(", ")}</span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
                {preview.settings.length > 0 ? (
                  <div>
                    <p className="text-muted-foreground mb-1 text-xs font-semibold uppercase">{tSafe("nav.settings", "Settings")}</p>
                    <p>
                      {preview.settings
                        .map((section) => {
                          const full = SETTINGS_SECTIONS.find((entry) => entry.id === section.id);
                          return full ? tSafe(full.labelKey, full.defaultLabel) : section.id;
                        })
                        .join(", ")}
                    </p>
                  </div>
                ) : null}
              </div>
            )}
            <p className="text-muted-foreground mt-2 text-xs">
              {tSafe("roles.preview.pagesCount", "{count, plural, one {# page opens from the menu.} other {# pages open from the menu.}} Any other page answers \"no access\".", {
                count: preview.pages.length + preview.settings.length,
              })}
            </p>
          </Section>

          {preview.reportsHub ? (
            <Section title={tSafe("nav.reports", "Reports")}>
              <p>
                {[
                  ...preview.reports.map((key) => tSafe(`reports.list.${reportTextKey(key)}.title`, key)),
                  ...preview.reportLinks.map((key) => tSafe(`nav.${key}`, key)),
                ].join(", ")}
              </p>
            </Section>
          ) : null}

          {preview.till ? (
            <Section title={tSafe("roles.preview.till", "At the till")}>
              <ul className="divide-y rounded-md border">
                {preview.till.map((entry) => {
                  const limit = entry.alone ? tillLimitFor(entry.action, limits?.effective ?? null) : null;
                  return (
                    <li key={entry.action} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
                      <span>{tSafe(`roles.preview.tillActions.${entry.action}`, TILL_ACTION_FALLBACK[entry.action] ?? entry.action)}</span>
                      {entry.alone ? (
                        <span className="flex items-center gap-1 text-status-success-ink">
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          {limit
                            ? tSafe("roles.preview.aloneUpTo", "Alone, up to {limit}", {
                                limit: limit.kind === "percent" ? `${limit.value}%` : money(limit.value),
                              })
                            : tSafe("roles.preview.alone", "Alone")}
                        </span>
                      ) : (
                        <span className="text-muted-foreground flex items-center gap-1">
                          <UserCheck className="h-3.5 w-3.5" />
                          {tSafe("roles.preview.approved", "A colleague approves with their PIN")}
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
              <p className="text-muted-foreground mt-1 text-xs">
                {tSafe("roles.preview.tillNote", "Past a limit, a colleague whose own permissions and limits cover it approves with their PIN. At a branch where someone has a till role, that role applies there.")}
              </p>
            </Section>
          ) : null}

          <Section title={tSafe("roles.preview.actions", "What they can do")}>
            {preview.actions.length === 0 ? (
              <p className="text-muted-foreground">{tSafe("roles.preview.noActions", "Nothing: the role grants no permission.")}</p>
            ) : (
              <div className="space-y-2">
                {preview.actions.map((group) => (
                  <div key={group.group}>
                    <p className="text-muted-foreground text-xs font-semibold uppercase">
                      {tSafe(permissionGroupLabelKey(group.group), PERMISSION_GROUP_LABELS[group.group] ?? group.group)}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {group.keys.map((key) => (
                        <Badge key={key} variant="secondary" className="font-normal">
                          {permissionLabel(key)}
                        </Badge>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Section>

          <Section title={tSafe("roles.preview.signIn", "Sign-in rules")}>
            {loading ? (
              <p className="text-muted-foreground flex items-center gap-2">
                <Loader2 className="h-4 w-4 animate-spin" />
                {tSafe("common.loading", "Loading…")}
              </p>
            ) : security ? (
              <ul className="space-y-1">
                <li className="flex items-center gap-2">
                  <KeyRound className="h-3.5 w-3.5" />
                  {security.security.requireTwoFactor
                    ? tSafe("roles.preview.twoFactorRequired", "Two-step verification required")
                    : tSafe("roles.preview.twoFactorOptional", "Two-step verification not required")}
                </li>
                <li>
                  {security.security.signInHours.enabled
                    ? tSafe("roles.preview.hours", "Signs in only: {hours} ({timeZone})", {
                        hours: WEEK.flatMap((day) =>
                          security.security.signInHours.windows.filter((window) => window.day === day).map((window) => `${dayNames[day]} ${window.from}–${window.to}`),
                        ).join(", "),
                        timeZone: security.timeZone,
                      })
                    : tSafe("roles.preview.anyTime", "Signs in at any time")}
                </li>
              </ul>
            ) : (
              <p className="text-muted-foreground">{tSafe("roles.security.loadFailed", "The sign-in rules could not be loaded")}</p>
            )}
            <p className="text-muted-foreground mt-1 text-xs">{tSafe("roles.preview.savedRules", "Till limits and sign-in rules are shown as saved on their cards.")}</p>
          </Section>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {tSafe("roles.preview.close", "Close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h3 className="font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function Notice({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn("flex items-start gap-2 rounded-md border border-status-warning/40 bg-status-warning/10 px-3 py-2 text-xs text-status-warning-ink", className)}>
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <span>{children}</span>
    </p>
  );
}

