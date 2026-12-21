"use client";

import { useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import { ChevronsDownUp } from "@/components/icons/i/chevrons-down-up";
import { ChevronsUpDown } from "@/components/icons/i/chevrons-up-down";
import { Link2 } from "@/components/icons/i/link-2";
import { Lock } from "@/components/icons/i/lock";
import { Search } from "@/components/icons/i/search";
import { X } from "@/components/icons/i/x";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { RoleUpgradeNotice } from "@/components/staff/role-upgrade-notice";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { isRetiredPermission, PERMISSION_GROUPS } from "@/config/permissions.config";
import {
  PERMISSION_GROUP_LABELS,
  PERMISSION_HELP,
  PERMISSION_LABELS,
  RISKY_PERMISSIONS,
  permissionGroupLabelKey,
  permissionHelpKey,
  permissionLabelKey,
  permissionRiskKey,
} from "@/lib/access/permission-labels";
import { brokenByRemoving, requirementsOf, ticksFor, unmetDependencies } from "@/lib/access/permission-dependencies";
import type { RoleRow } from "@/lib/access/roles";
import { cn } from "@/lib/utils";

/**
 * Staff → Roles: the permission checkboxes of the role being edited, grouped
 * as the catalogue groups them (roles review 3, 5, 6).
 *
 * Each key shows a one-line explanation, risky keys a badge and a warning,
 * and what it needs to work (lib/access/permission-dependencies.ts). Ticking
 * a key ticks what it needs; unticking one asks first when ticked keys stop
 * working without it. A search, "show only ticked" and per-group collapse
 * keep ~100 keys readable.
 *
 * A key the editor does not hold is shown locked: the server refuses both
 * granting and taking away a key the editor lacks (rule 2,
 * lib/access/staff-rules.ts), so the screen offers neither.
 */
const NO_HIDDEN_KEYS: ReadonlySet<string> = new Set();

export function RolePermissionGrid({
  roles,
  permissions,
  onChange,
  holds,
  hiddenKeys = NO_HIDDEN_KEYS,
  frozen,
  dirty,
  onRolesChanged,
}: {
  role: RoleRow;
  roles: readonly RoleRow[];
  /** The draft's keys. */
  permissions: readonly string[];
  onChange: (permissions: string[]) => void;
  /** Whether the editor holds a key (the owner holds every one). */
  holds: (key: string) => boolean;
  /**
   * Posmic D-845: keys this business is not shown (a hotel: another business's work, and what it has not switched on;
   * lib/access/hotel-permission-scope.ts). A role keeps a hidden key it holds: the draft carries it through a save.
   */
  hiddenKeys?: ReadonlySet<string>;
  /** Their own role, or an account limited to some branches: read only. */
  frozen: boolean;
  /** The draft has unsaved changes. */
  dirty: boolean;
  /** Reload the roles after a write made from here. */
  onRolesChanged: () => void | Promise<void>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { confirm } = useConfirmation();
  const [query, setQuery] = useState("");
  const [onlyTicked, setOnlyTicked] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());

  const ticked = useMemo(() => new Set(permissions), [permissions]);
  const unmet = useMemo(() => unmetDependencies(permissions), [permissions]);
  const unmetOf = useMemo(() => new Map(unmet.map((entry) => [entry.key, entry.missing])), [unmet]);

  const label = (key: string) => tSafe(permissionLabelKey(key), PERMISSION_LABELS[key] ?? key);
  const help = (key: string) => tSafe(permissionHelpKey(key), PERMISSION_HELP[key] ?? "");
  const risk = (key: string) => (RISKY_PERMISSIONS[key] ? tSafe(permissionRiskKey(key), RISKY_PERMISSIONS[key]) : null);
  const list = (keys: readonly string[]) => {
    const labels = keys.map(label);
    try {
      return new Intl.ListFormat(locale, { type: "conjunction" }).format(labels);
    } catch {
      return labels.join(", ");
    }
  };

  const editable = (key: string) => !frozen && holds(key);

  /** Ticks `keys` and what they need; says what was ticked too, and what could not be. */
  const tick = (keys: readonly string[]) => {
    if (keys.length === 0) return;
    const { added, blocked } = ticksFor(permissions, keys, editable);
    onChange([...new Set([...permissions, ...keys, ...added])]);
    if (added.length > 0) {
      toast.info(tSafe("roles.grid.autoTicked", "Also ticked, because it is needed to work: {keys}", { keys: list(added) }));
    }
    if (blocked.length > 0) {
      toast.warning(
        tSafe(
          "roles.grid.blockedNeeds",
          "{keys} could not be ticked: you do not hold it yourself. Until someone who holds it ticks it, what needs it does nothing.",
          { keys: list(blocked) },
        ),
      );
    }
  };

  /** Unticks `keys`, after asking when ticked keys would stop working without them. */
  const untick = async (keys: readonly string[]) => {
    if (keys.length === 0) return;
    const broken = brokenByRemoving(permissions, keys);
    if (broken.length > 0) {
      const confirmed = await confirm({
        title: tSafe("roles.grid.untickTitle", "Untick {keys}?", { keys: list(keys) }),
        description: tSafe(
          "roles.grid.untickDescription",
          "These ticked permissions stop working without it. They stay ticked but do nothing until it is ticked again.",
        ),
        details: (
          <ul className="list-disc space-y-0.5 ps-5 text-sm">
            {broken.map((key) => (
              <li key={key}>{label(key)}</li>
            ))}
          </ul>
        ),
        confirmText: tSafe("roles.grid.untickAnyway", "Untick anyway"),
        cancelText: tSafe("common.cancel", "Cancel"),
        variant: "destructive",
      });
      if (!confirmed) return;
    }
    const removed = new Set(keys);
    onChange(permissions.filter((key) => !removed.has(key)));
  };

  const toggle = (key: string, on: boolean) => (on ? tick([key]) : void untick([key]));

  // On while any key the editor may change is off, else off: a locked key
  // never leaves the group stuck half-ticked with no way to clear it.
  const toggleGroup = (keys: readonly string[]) => {
    const changeable = keys.filter(editable);
    if (changeable.some((key) => !ticked.has(key))) tick(changeable.filter((key) => !ticked.has(key)));
    else void untick(changeable.filter((key) => ticked.has(key)));
  };

  /** Ticks every need the editor may tick, for all the keys that do nothing now. */
  const fixUnmet = () => tick(unmet.flatMap((entry) => entry.missing).filter(editable));

  const needle = query.trim().toLocaleLowerCase(locale);
  const searching = needle.length > 0;
  const matches = (key: string) =>
    !searching ||
    [label(key), help(key), PERMISSION_LABELS[key] ?? "", PERMISSION_HELP[key] ?? "", key].some((text) =>
      text.toLocaleLowerCase(locale).includes(needle),
    );
  // Posmic D-845: a group's keys this business is shown; a group left with none is not drawn.
  const shownOf = (group: (typeof PERMISSION_GROUPS)[number]) => group.permissions.filter((key) => !hiddenKeys.has(key));
  const visibleGroups = PERMISSION_GROUPS.map((group) => ({
    group,
    shown: shownOf(group),
    // Roles review 19: a retired key is never offered (it grants nothing itself).
    keys: shownOf(group).filter((key) => !isRetiredPermission(key) && matches(key) && (!onlyTicked || ticked.has(key))),
  })).filter((entry) => entry.keys.length > 0);

  const setGroupCollapsed = (key: string, value: boolean) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (value) next.add(key);
      else next.delete(key);
      return next;
    });
  const fixable = unmet.some((entry) => entry.missing.some(editable));

  return (
    <div className="space-y-4">
      <RoleUpgradeNotice roles={roles} dirty={dirty} onRolesChanged={onRolesChanged} />

      <div className="flex flex-wrap items-center gap-2" data-testid="role-grid-toolbar">
        <div className="relative min-w-[12rem] flex-1">
          <Search className="text-muted-foreground pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2" />
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={tSafe("roles.grid.search", "Search permissions")}
            aria-label={tSafe("roles.grid.search", "Search permissions")}
            className="ps-8 pe-8"
          />
          {query ? (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="text-muted-foreground hover:text-foreground absolute end-2 top-1/2 -translate-y-1/2"
              aria-label={tSafe("roles.grid.clearSearch", "Clear the search")}
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <Switch checked={onlyTicked} onCheckedChange={setOnlyTicked} />
          {tSafe("roles.grid.onlyTicked", "Show only ticked")}
        </label>
        <Button type="button" variant="ghost" size="sm" className="gap-1.5" onClick={() => setCollapsed(new Set())}>
          <ChevronsUpDown className="h-4 w-4" />
          {tSafe("roles.grid.expandAll", "Expand all")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="gap-1.5"
          onClick={() => setCollapsed(new Set(PERMISSION_GROUPS.map((group) => group.key)))}
        >
          <ChevronsDownUp className="h-4 w-4" />
          {tSafe("roles.grid.collapseAll", "Collapse all")}
        </Button>
      </div>

      {unmet.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-900 dark:text-amber-200"
          data-testid="role-grid-unmet"
        >
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1">
            {tSafe(
              "roles.grid.unmetSummary",
              "{count, plural, one {# ticked permission does nothing as this role stands:} other {# ticked permissions do nothing as this role stands:}} {keys}",
              { count: unmet.length, keys: list(unmet.map((entry) => entry.key)) },
            )}
          </span>
          {fixable && !frozen ? (
            <Button type="button" size="sm" variant="outline" onClick={fixUnmet}>
              {tSafe("roles.grid.fixUnmet", "Tick what they need")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {visibleGroups.length === 0 ? (
        <p className="text-muted-foreground py-8 text-center text-sm">
          {searching
            ? tSafe("roles.grid.noMatch", "No permission matches “{query}”.", { query: query.trim() })
            : tSafe("roles.grid.noneTicked", "This role has no permission ticked.")}
        </p>
      ) : null}

      <div className="grid items-start gap-4 xl:grid-cols-2">
        {visibleGroups.map(({ group, shown, keys }) => {
          const tickedCount = shown.filter((key) => ticked.has(key)).length;
          const allOn = tickedCount === shown.length;
          const groupLabel = tSafe(permissionGroupLabelKey(group.key), PERMISSION_GROUP_LABELS[group.key] ?? group.key);
          // A search or "only ticked" shows what it found, whatever was collapsed.
          const open = searching || onlyTicked || !collapsed.has(group.key);
          return (
            <Card key={group.key} data-testid={`role-group-${group.key}`}>
              <CardHeader className={cn(open ? "pb-2" : "pb-6")}>
                <div className="flex items-center gap-2">
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                    <Checkbox
                      checked={allOn}
                      indeterminate={!allOn && tickedCount > 0}
                      disabled={!shown.some(editable)}
                      onCheckedChange={() => toggleGroup(shown)}
                      aria-label={groupLabel}
                    />
                    <span className="flex-1 text-sm font-semibold">{groupLabel}</span>
                    <span className="text-muted-foreground text-xs tabular-nums">
                      {tickedCount}/{shown.length}
                    </span>
                  </label>
                  <button
                    type="button"
                    onClick={() => setGroupCollapsed(group.key, !collapsed.has(group.key))}
                    disabled={searching || onlyTicked}
                    aria-expanded={open}
                    aria-label={
                      open
                        ? tSafe("roles.grid.collapseGroup", "Collapse {group}", { group: groupLabel })
                        : tSafe("roles.grid.expandGroup", "Expand {group}", { group: groupLabel })
                    }
                    className="text-muted-foreground hover:text-foreground rounded p-1 disabled:opacity-40"
                  >
                    <ChevronDown className={cn("h-4 w-4 transition-transform", open ? "" : "-rotate-90")} />
                  </button>
                </div>
              </CardHeader>
              {open ? (
                <CardContent className="grid gap-3">
                  {keys.map((key) => {
                    const canEdit = editable(key);
                    const locked = !holds(key);
                    const warning = risk(key);
                    const needs = requirementsOf(key);
                    const missing = ticked.has(key) ? (unmetOf.get(key) ?? []) : [];
                    return (
                      <div key={key} className="grid gap-0.5" data-testid={`role-key-${key}`}>
                        <label
                          className={cn("flex items-center gap-2 text-sm", canEdit ? "cursor-pointer" : "cursor-default opacity-70")}
                          title={locked ? tSafe("roles.lockedKey", "You do not hold this permission, so you cannot grant it or take it away.") : undefined}
                        >
                          <Checkbox
                            checked={ticked.has(key)}
                            disabled={!canEdit}
                            onCheckedChange={(on) => toggle(key, on === true)}
                            aria-label={label(key)}
                          />
                          <span className="min-w-0 flex-1">{label(key)}</span>
                          {warning ? (
                            <Badge
                              variant="outline"
                              className="gap-1 border-amber-500/50 px-1.5 py-0 text-[10px] text-amber-700 dark:text-amber-300"
                            >
                              <AlertTriangle className="h-3 w-3" />
                              {tSafe("roles.grid.risky", "Risky")}
                            </Badge>
                          ) : null}
                          {locked ? <Lock className="text-muted-foreground h-3.5 w-3.5" /> : null}
                        </label>
                        <div className="text-muted-foreground ps-6 text-xs">
                          <p>{help(key)}</p>
                          {warning ? <p className="text-amber-700 dark:text-amber-300">{warning}</p> : null}
                          {missing.length > 0 ? (
                            <p className="font-medium text-amber-700 dark:text-amber-300">
                              {tSafe("roles.grid.doesNothingWithout", "Does nothing without: {keys}", { keys: list(missing) })}
                            </p>
                          ) : needs.length > 0 ? (
                            <p className="flex items-center gap-1">
                              <Link2 className="h-3 w-3 shrink-0" />
                              {tSafe("roles.grid.needs", "Needs: {keys}", { keys: list(needs) })}
                            </p>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </CardContent>
              ) : null}
            </Card>
          );
        })}
      </div>
    </div>
  );
}
