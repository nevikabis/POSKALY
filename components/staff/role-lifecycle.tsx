"use client";

import { useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ExternalLink } from "@/components/icons/i/external-link";
import { History } from "@/components/icons/i/history";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Users } from "@/components/icons/i/users";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError, ApiClientError } from "@/lib/api/client";
import { PERMISSION_LABELS, permissionLabelKey } from "@/lib/access/permission-labels";
import { roleDisplayName } from "@/lib/access/role-presets";
import { actionLabelKey, ACTION_LABELS_EN } from "@/lib/activity-log/labels";
import { formatRelativeTime } from "@/lib/activity-log/time";
import type { RoleHandoverRefusal } from "@/lib/access/role-guards";
import type { RoleHistoryRow, RoleHolderRow, RoleRow } from "@/lib/access/roles";

/**
 * Staff → Roles, around the permission grid (roles review 4, 7, 8, 9): who
 * holds a role, moving them all to another role before a delete, the role's
 * recent changes, and the list of keys a save or a reset adds and takes away.
 * Every rule is the server's (lib/access/roles.ts); the screen says it first.
 */

type Translate = ReturnType<typeof useFallbackTranslator>;

/** How many keys a change list names before "and N more". */
const LIST_LIMIT = 12;

const REFUSAL_FALLBACK: Record<RoleHandoverRefusal, string> = {
  built_in: "A preset cannot be deleted.",
  no_target: "Pick the role to move everyone to.",
  same_role: "Pick a different role.",
  target_missing: "That role no longer exists.",
  target_archived: "That role is archived, so nobody new can be given it.",
  target_beyond_actor: "You can only move people to a role whose permissions you hold yourself.",
  owner: "The owner's role cannot be changed.",
  self: "You cannot change your own role.",
  out_of_reach: "Some people holding it work where you cannot manage them.",
  outranked: "They hold permissions you do not, so you cannot change their role.",
  branch: "You cannot change their till role at that branch.",
};

// i18n-prefix: roles.move.refusals.
export function refusalText(code: RoleHandoverRefusal, tSafe: Translate): string {
  return tSafe(`roles.move.refusals.${code}`, REFUSAL_FALLBACK[code] ?? code);
}

const permissionLabel = (key: string, tSafe: Translate) => tSafe(permissionLabelKey(key), PERMISSION_LABELS[key] ?? key);

function KeyList({ keys, tSafe }: { keys: readonly string[]; tSafe: Translate }) {
  const shown = keys.slice(0, LIST_LIMIT);
  return (
    <ul className="text-muted-foreground mt-1 list-disc space-y-0.5 ps-5 text-xs">
      {shown.map((key) => (
        <li key={key}>{permissionLabel(key, tSafe)}</li>
      ))}
      {keys.length > shown.length ? (
        <li className="list-none">{tSafe("roles.changes.more", "and {count} more", { count: keys.length - shown.length })}</li>
      ) : null}
    </ul>
  );
}

/** The keys a save or a reset grants and takes away, for a confirm dialog. */
export function PermissionChangeList({ added, removed }: { added: readonly string[]; removed: readonly string[] }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <div className="max-h-64 space-y-3 overflow-y-auto rounded-md border p-3 text-sm" data-testid="permission-change-list">
      {added.length > 0 ? (
        <div>
          <p className="font-medium text-status-success-ink">
            {tSafe("roles.changes.added", "Added ({count})", { count: added.length })}
          </p>
          <KeyList keys={added} tSafe={tSafe} />
        </div>
      ) : null}
      {removed.length > 0 ? (
        <div>
          <p className="text-destructive font-medium">{tSafe("roles.changes.removed", "Taken away ({count})", { count: removed.length })}</p>
          <KeyList keys={removed} tSafe={tSafe} />
        </div>
      ) : null}
      {added.length === 0 && removed.length === 0 ? (
        <p className="text-muted-foreground">{tSafe("roles.changes.none", "No permission changes.")}</p>
      ) : null}
    </div>
  );
}

function HolderLine({ holder, tSafe }: { holder: RoleHolderRow; tSafe: Translate }) {
  return (
    <div className="min-w-0 flex-1">
      <p className="truncate text-sm font-medium">{holder.name || holder.email}</p>
      {holder.name ? <p className="text-muted-foreground truncate text-xs">{holder.email}</p> : null}
      <div className="mt-1 flex flex-wrap gap-1">
        {holder.main ? (
          <Badge variant="secondary" className="text-[10px]">
            {tSafe("roles.holdersList.main", "Main role")}
          </Badge>
        ) : null}
        {holder.extra ? (
          <Badge variant="secondary" className="text-[10px]">
            {tSafe("roles.holdersList.extra", "Extra role")}
          </Badge>
        ) : null}
        {holder.tillAt.length > 0 ? (
          <Badge variant="outline" className="text-[10px]">
            {tSafe("roles.holdersList.tillAt", "Till role at {branches}", {
              branches: holder.tillAt.map((branch) => branch.name || "—").join(", "),
            })}
          </Badge>
        ) : null}
        {holder.isOwner ? (
          <Badge variant="outline" className="text-[10px]">
            {tSafe("team.owner", "Owner")}
          </Badge>
        ) : null}
      </div>
    </div>
  );
}

function HiddenNote({ hidden, tSafe }: { hidden: number; tSafe: Translate }) {
  if (hidden <= 0) return null;
  return (
    <p className="text-muted-foreground text-xs">
      {tSafe("roles.holdersList.hidden", "{count, plural, one {# more person works where you cannot see them.} other {# more people work where you cannot see them.}}", {
        count: hidden,
      })}
    </p>
  );
}

/** Review 4: everyone holding the role, main role and till role marked. */
export function RoleHoldersDialog({ role, open, onClose }: { role: RoleRow; open: boolean; onClose: () => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [data, setData] = useState<{ holders: RoleHolderRow[]; hidden: number } | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setData(null);
    apiClient
      .get<{ holders: RoleHolderRow[]; hidden: number }>(`/api/staff/roles/${role.id}/holders`)
      .then((result) => live && setData({ holders: result?.holders ?? [], hidden: result?.hidden ?? 0 }))
      .catch((error) => {
        if (!live) return;
        toast.error(describeApiError(error, tSafe("roles.holdersList.loadFailed", "Who holds this role could not be loaded")));
        setData({ holders: [], hidden: 0 });
      });
    return () => {
      live = false;
    };
  }, [open, role.id, tSafe]);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tSafe("roles.holdersList.title", "Who holds {name}", { name: roleDisplayName(role, tSafe) })}</DialogTitle>
          <DialogDescription>
            {tSafe("roles.holdersList.description", "Their main role, an extra role, or their till role at a branch. A change to this role changes their access at once.")}
          </DialogDescription>
        </DialogHeader>
        {data ? (
          <div className="space-y-2">
            {data.holders.length === 0 && data.hidden === 0 ? (
              <p className="text-muted-foreground py-4 text-center text-sm">{tSafe("roles.holdersList.nobody", "Nobody holds this role.")}</p>
            ) : (
              <ul className="max-h-80 divide-y overflow-y-auto rounded-md border">
                {data.holders.map((holder) => (
                  <li key={holder.id} className="flex items-start gap-2 px-3 py-2">
                    <HolderLine holder={holder} tSafe={tSafe} />
                  </li>
                ))}
              </ul>
            )}
            <HiddenNote hidden={data.hidden} tSafe={tSafe} />
          </div>
        ) : (
          <div className="flex justify-center py-6">
            <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" />
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {tSafe("common.close", "Close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Review 7: a role people hold is deleted by moving them all to another role
 * first, in one go. The roles offered are the ones the editor may give (every
 * key held, not archived); each person who cannot be moved is named with the
 * reason, and then nothing is sent.
 */
export function RoleMoveAndDeleteDialog({
  role,
  roles,
  open,
  canGive,
  onClose,
  onDeleted,
}: {
  role: RoleRow;
  roles: readonly RoleRow[];
  open: boolean;
  /** Whether the editor holds every key of a role. */
  canGive: (role: RoleRow) => boolean;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [target, setTarget] = useState("");
  const [check, setCheck] = useState<{ holders: RoleHolderRow[]; hidden: number; moveRefusal: RoleHandoverRefusal | null } | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const targets = useMemo(
    () => roles.filter((entry) => entry.id !== role.id && !entry.archived && canGive(entry)),
    [roles, role.id, canGive],
  );

  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setTarget("");
      setCheck(null);
    }
  }

  useEffect(() => {
    if (!open) return;
    let live = true;
    const query = target ? `?moveTo=${encodeURIComponent(target)}` : "";
    apiClient
      .get<{ holders: RoleHolderRow[]; hidden: number; moveRefusal: RoleHandoverRefusal | null }>(`/api/staff/roles/${role.id}/holders${query}`)
      .then((result) => live && setCheck({ holders: result?.holders ?? [], hidden: result?.hidden ?? 0, moveRefusal: result?.moveRefusal ?? null }))
      .catch((error) => live && toast.error(describeApiError(error, tSafe("roles.holdersList.loadFailed", "Who holds this role could not be loaded"))));
    return () => {
      live = false;
    };
  }, [open, role.id, target, tSafe]);

  const blocked = !target || !check || Boolean(check.moveRefusal) || check.holders.some((holder) => holder.refusal);
  const targetRole = targets.find((entry) => entry.id === target);

  const submit = async () => {
    if (blocked || !targetRole) return;
    setSubmitting(true);
    try {
      const result = await apiClient.delete<{ moved: number }>(`/api/staff/roles/${role.id}?moveTo=${encodeURIComponent(target)}`);
      toast.success(
        tSafe("roles.move.done", "{count, plural, one {# person moved} other {# people moved}} to {target}; {name} deleted", {
          count: result?.moved ?? check?.holders.length ?? 0,
          target: roleDisplayName(targetRole, tSafe),
          name: roleDisplayName(role, tSafe),
        }),
      );
      onDeleted();
    } catch (error) {
      if (error instanceof ApiClientError && error.code === "ROLE_MOVE_REFUSED") {
        const refusal = error.details?.refusal as RoleHandoverRefusal | undefined;
        const who = typeof error.details?.holderName === "string" ? error.details.holderName : "";
        const reason = refusal ? refusalText(refusal, tSafe) : error.message;
        toast.error(who ? `${who}: ${reason}` : reason);
        // Show the reason against each person: someone's access changed meanwhile.
        setCheck(null);
        const fresh = await apiClient
          .get<{ holders: RoleHolderRow[]; hidden: number; moveRefusal: RoleHandoverRefusal | null }>(`/api/staff/roles/${role.id}/holders?moveTo=${encodeURIComponent(target)}`)
          .catch(() => null);
        if (fresh) setCheck({ holders: fresh.holders ?? [], hidden: fresh.hidden ?? 0, moveRefusal: fresh.moveRefusal ?? null });
      } else {
        toast.error(describeApiError(error, tSafe("roles.deleteFailed", "The role was not deleted")));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const name = roleDisplayName(role, tSafe);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !submitting && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{tSafe("roles.move.title", "Move everyone off {name} and delete it", { name })}</DialogTitle>
          <DialogDescription>
            {tSafe(
              "roles.move.description",
              "{count, plural, one {# person holds this role.} other {# people hold this role.}} Pick the role they move to: everyone moves and the role is deleted in one step, or nothing changes. To keep it for them instead, archive it.",
              { count: role.users },
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="grid gap-1.5">
            <Label htmlFor="move-target" required>{tSafe("roles.move.target", "Move everyone to")}</Label>
            <Select value={target} onValueChange={setTarget}>
              <SelectTrigger id="move-target" className="w-full">
                <SelectValue placeholder={tSafe("roles.move.pickTarget", "Pick a role")} />
              </SelectTrigger>
              <SelectContent>
                {targets.map((entry) => (
                  <SelectItem key={entry.id} value={entry.id}>
                    {roleDisplayName(entry, tSafe)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {targets.length === 0 ? (
              <p className="text-muted-foreground text-xs">
                {tSafe("roles.move.noTargets", "There is no other role you can give. Archive this role instead.")}
              </p>
            ) : null}
          </div>
          {check ? (
            <>
              <ul className="max-h-64 divide-y overflow-y-auto rounded-md border">
                {check.holders.map((holder) => (
                  <li key={holder.id} className="flex items-start gap-2 px-3 py-2">
                    <HolderLine holder={holder} tSafe={tSafe} />
                    {target && holder.refusal ? (
                      <p className="text-destructive max-w-[45%] text-end text-xs">{refusalText(holder.refusal, tSafe)}</p>
                    ) : null}
                  </li>
                ))}
              </ul>
              <HiddenNote hidden={check.hidden} tSafe={tSafe} />
              {target && check.moveRefusal ? <p className="text-destructive text-sm">{refusalText(check.moveRefusal, tSafe)}</p> : null}
              {target && !blocked ? (
                <p className="text-muted-foreground text-xs">
                  {tSafe("roles.move.ready", "Their access becomes what {target} grants as soon as you confirm.", {
                    target: targetRole ? roleDisplayName(targetRole, tSafe) : "",
                  })}
                </p>
              ) : null}
            </>
          ) : (
            <div className="flex justify-center py-4">
              <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" />
            </div>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={submitting}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" variant="destructive" className="gap-1.5" disabled={blocked || submitting} onClick={() => void submit()}>
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            {tSafe("roles.move.confirm", "Move everyone and delete")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const FIELD_FALLBACK: Record<string, string> = {
  name: "Name",
  description: "Description",
  homePage: "Opens on sign-in",
  dashboardFocus: "Dashboard",
};

// i18n-prefix: roles.history.
function historyWhat(row: RoleHistoryRow, tSafe: Translate): string {
  if (row.action === "STATUS_CHANGE" && row.archived !== null) {
    return row.archived ? tSafe("roles.history.archived", "Archived") : tSafe("roles.history.restored", "Restored");
  }
  if (row.action === "UPDATE" && row.fields.length > 0) {
    return tSafe("roles.history.changedFields", "Changed: {fields}", {
      fields: row.fields.map((field) => (FIELD_FALLBACK[field] ? tSafe(`roles.${field}`, FIELD_FALLBACK[field]) : field)).join(", "),
    });
  }
  if (row.action === "PERMISSION_CHANGE" && row.reset) return tSafe("roles.history.reset", "Reset to default");
  return tSafe(actionLabelKey(row.action), ACTION_LABELS_EN[row.action] ?? row.action);
}

/** Review 9: the role's latest changes, and the whole of them in the Activity log. */
export function RoleHistoryCard({ role, canOpenActivityLog }: { role: RoleRow; canOpenActivityLog: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [rows, setRows] = useState<RoleHistoryRow[] | null>(null);

  useEffect(() => {
    let live = true;
    setRows(null);
    apiClient
      .get<{ history?: RoleHistoryRow[] }>(`/api/staff/roles/${role.id}/history`)
      .then((result) => live && setRows(Array.isArray(result?.history) ? result.history : []))
      .catch(() => live && setRows([]));
    return () => {
      live = false;
    };
    // `updatedAt`: a save, a reset or an archive adds a row.
  }, [role.id, role.updatedAt]);

  const now = new Date();
  return (
    <Card data-testid="role-history">
      <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0 pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <History className="h-4 w-4" />
          {tSafe("roles.history.title", "Recent changes")}
        </CardTitle>
        {canOpenActivityLog ? (
          <Link
            href={`/staff/activity?resource=role&resourceId=${role.id}`}
            className="text-action-ink inline-flex items-center gap-1 text-xs font-medium hover:underline"
          >
            {tSafe("roles.history.openLog", "All changes in the Activity log")}
            <ExternalLink className="h-3 w-3" />
          </Link>
        ) : null}
      </CardHeader>
      <CardContent>
        {rows === null ? (
          <div className="flex justify-center py-3">
            <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" />
          </div>
        ) : rows.length === 0 ? (
          <p className="text-muted-foreground text-sm">{tSafe("roles.history.empty", "No changes recorded yet.")}</p>
        ) : (
          <ul className="divide-y">
            {rows.map((row) => (
              <li key={row.id} className="py-2 text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="font-medium">{historyWhat(row, tSafe)}</span>
                  <span className="text-muted-foreground text-xs" title={new Date(row.at).toLocaleString(locale)}>
                    {tSafe("roles.history.byWhen", "{who} · {when}", {
                      who: row.actorName || tSafe("roles.history.someone", "Someone"),
                      when: formatRelativeTime(row.at, now, locale),
                    })}
                  </span>
                </div>
                {row.added.length > 0 ? (
                  <p className="text-xs text-status-success-ink">
                    {tSafe("roles.history.granted", "Granted: {keys}", { keys: listKeys(row.added, tSafe) })}
                  </p>
                ) : null}
                {row.removed.length > 0 ? (
                  <p className="text-destructive text-xs">{tSafe("roles.history.withdrew", "Took away: {keys}", { keys: listKeys(row.removed, tSafe) })}</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function listKeys(keys: readonly string[], tSafe: Translate): string {
  const shown = keys.slice(0, 5).map((key) => permissionLabel(key, tSafe));
  const rest = keys.length - shown.length;
  return rest > 0 ? `${shown.join(", ")} ${tSafe("roles.changes.more", "and {count} more", { count: rest })}` : shown.join(", ");
}

/** The count in the role card: a button that opens who holds it. */
export function HoldersButton({ count, onClick }: { count: number; onClick: () => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={count === 0}
      className="text-action-ink inline-flex items-center gap-1 font-medium underline-offset-2 hover:underline disabled:text-muted-foreground disabled:no-underline"
    >
      <Users className="h-3.5 w-3.5" />
      {tSafe("roles.holders", "{count, plural, =0 {Nobody holds it yet.} one {# person holds it.} other {# people hold it.}}", { count })}
    </button>
  );
}
