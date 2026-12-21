"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Info } from "@/components/icons/i/info";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Lock } from "@/components/icons/i/lock";
import { Sparkles } from "@/components/icons/i/sparkles";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError, ApiClientError } from "@/lib/api/client";
import { PERMISSION_LABELS, permissionLabelKey } from "@/lib/access/permission-labels";
import type { UnmetDependency } from "@/lib/access/permission-dependencies";
import { roleDisplayName } from "@/lib/access/role-presets";
import { toastUnmetDependencies } from "@/components/staff/role-save-warnings";
import type { RoleUpgradeNotice as Notice } from "@/lib/access/role-upgrade-notice";
import type { RoleRow } from "@/lib/access/roles";

/**
 * Roles review 3: the roles that have not picked up permissions a newer
 * version added. A preset lists the keys its preset now grants and it lacks,
 * with "add these" (an ordinary save: the editor must hold them, never on
 * their own role, Activity log) and "dismiss" (not offered again for those
 * keys). A custom role lists the keys added since it was last saved, for
 * information only.
 */
export function RoleUpgradeNotice({
  roles,
  dirty,
  onRolesChanged,
}: {
  /** The page's roles: a new list (after any save) fetches the notices again. */
  roles: readonly RoleRow[];
  /** The open role has unsaved changes, which a reload would throw away. */
  dirty: boolean;
  onRolesChanged: () => void | Promise<void>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [notices, setNotices] = useState<Notice[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const { notices: list } = await apiClient.get<{ notices: Notice[] }>("/api/staff/roles/upgrade-notices");
      setNotices(Array.isArray(list) ? list : []);
    } catch {
      // A notice only: the page works without it.
      setNotices([]);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh, roles]);

  if (notices.length === 0) return null;

  const list = (keys: readonly string[]) => {
    const labels = keys.map((key) => tSafe(permissionLabelKey(key), PERMISSION_LABELS[key] ?? key));
    try {
      return new Intl.ListFormat(locale, { type: "conjunction" }).format(labels);
    } catch {
      return labels.join(", ");
    }
  };
  const nameOf = (notice: Notice) => roleDisplayName({ name: notice.name, slug: notice.slug, isSystem: notice.isSystem }, tSafe);

  const add = async (notice: Notice) => {
    const addable = notice.keys.filter((key) => !notice.beyond.includes(key));
    setBusy(notice.roleId);
    try {
      const { warnings } = await apiClient.patch<{ warnings?: UnmetDependency[] }>(`/api/staff/roles/${notice.roleId}`, {
        permissions: [...notice.permissions, ...addable],
        expectedUpdatedAt: notice.updatedAt,
      });
      toast.success(
        tSafe("roles.upgrade.added", "{count, plural, one {# permission added to {name}} other {# permissions added to {name}}}", {
          count: addable.length,
          name: nameOf(notice),
        }),
      );
      toastUnmetDependencies(warnings, tSafe, locale);
      await onRolesChanged();
    } catch (error) {
      if (error instanceof ApiClientError && error.code === "ROLE_CHANGED") {
        toast.error(tSafe("roles.upgrade.changed", "Someone else saved this role just now. The list is reloaded: try again."));
        await onRolesChanged();
      } else {
        toast.error(describeApiError(error, tSafe("roles.saveFailed", "The role was not saved")));
      }
    } finally {
      setBusy(null);
    }
  };

  const dismiss = async (notice: Notice) => {
    setBusy(notice.roleId);
    try {
      await apiClient.post(`/api/staff/roles/${notice.roleId}/upgrade-notice`, { keys: notice.keys });
      setNotices((current) => current.filter((entry) => entry.roleId !== notice.roleId));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("roles.upgrade.dismissFailed", "The notice was not dismissed")));
    } finally {
      setBusy(null);
    }
  };

  const presets = notices.filter((notice) => notice.isSystem);
  const custom = notices.filter((notice) => !notice.isSystem);

  return (
    <div
      className="space-y-3 rounded-lg border border-status-info/40 bg-status-info/5 p-3 text-sm"
      role="status"
      data-testid="role-upgrade-notice"
    >
      <div className="flex items-start gap-2">
        <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-status-info-ink" />
        <div className="min-w-0">
          <p className="font-medium">{tSafe("roles.upgrade.title", "New permissions to review")}</p>
          <p className="text-muted-foreground text-xs">
            {tSafe(
              "roles.upgrade.subtitle",
              "This version added permissions that your roles do not have yet. Roles never change by themselves: add them, or dismiss the notice.",
            )}
          </p>
        </div>
      </div>

      {presets.map((notice) => {
        const addable = notice.keys.filter((key) => !notice.beyond.includes(key));
        const reason =
          notice.refusal === "branch_limited"
            ? tSafe("roles.upgrade.branchLimited", "Only someone who works at every branch can change roles.")
            : notice.refusal === "own_role"
              ? tSafe("roles.upgrade.ownRole", "This is your own role, so you cannot change it.")
              : dirty
                ? tSafe("roles.upgrade.saveFirst", "Save or undo the changes to the open role first.")
                : null;
        return (
          <div key={notice.roleId} className="bg-background/60 space-y-2 rounded-md border p-2.5" data-testid={`role-upgrade-${notice.slug}`}>
            <p>
              <span className="font-medium">{nameOf(notice)}</span>
              {" · "}
              {tSafe("roles.upgrade.presetLacks", "{count, plural, one {its preset now grants # permission it does not have:} other {its preset now grants # permissions it does not have:}}", {
                count: notice.keys.length,
              })}
            </p>
            <ul className="flex flex-wrap gap-1.5">
              {notice.keys.map((key) => (
                <li key={key} className="bg-muted inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs">
                  {notice.beyond.includes(key) ? <Lock className="text-muted-foreground h-3 w-3" /> : null}
                  {tSafe(permissionLabelKey(key), PERMISSION_LABELS[key] ?? key)}
                </li>
              ))}
            </ul>
            {notice.beyond.length > 0 && !notice.refusal ? (
              <p className="text-muted-foreground text-xs">
                {tSafe("roles.upgrade.beyond", "You do not hold {keys}, so you cannot add them; someone who holds them can.", {
                  keys: list(notice.beyond),
                })}
              </p>
            ) : null}
            {reason ? <p className="text-muted-foreground text-xs">{reason}</p> : null}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                disabled={busy !== null || Boolean(reason) || addable.length === 0}
                onClick={() => void add(notice)}
              >
                {busy === notice.roleId ? <Loader2 className="me-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                {tSafe("roles.upgrade.addThese", "Add these")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy !== null || notice.refusal !== null}
                onClick={() => void dismiss(notice)}
              >
                {tSafe("roles.upgrade.dismiss", "Dismiss")}
              </Button>
            </div>
          </div>
        );
      })}

      {custom.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <Info className="h-3.5 w-3.5" />
            {tSafe("roles.upgrade.customIntro", "Added to the list since these roles were last saved, for your information:")}
          </p>
          <ul className="space-y-1">
            {custom.map((notice) => (
              <li key={notice.roleId} className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs" data-testid={`role-upgrade-custom-${notice.roleId}`}>
                <span className="font-medium">{notice.name}</span>
                <span className="text-muted-foreground min-w-0 flex-1">{list(notice.keys)}</span>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2"
                  disabled={busy !== null || notice.refusal !== null}
                  onClick={() => void dismiss(notice)}
                >
                  {tSafe("roles.upgrade.gotIt", "Got it")}
                </Button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
