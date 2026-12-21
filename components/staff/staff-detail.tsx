"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { IdCard } from "@/components/icons/i/id-card";
import { KeyRound } from "@/components/icons/i/key-round";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Mail } from "@/components/icons/i/mail";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { Trash2 } from "@/components/icons/i/trash-2";
import { UserRoundCheck } from "@/components/icons/i/user-round-check";
import { UserRoundX } from "@/components/icons/i/user-round-x";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { DetailFormSkeleton } from "@/components/common/detail-form-skeleton";
import { RecordHeader } from "@/components/common/record-header";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError, ApiClientError } from "@/lib/api/client";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { resolveMemberStatus } from "@/lib/access/staff-member-status";
import type { RoleRow } from "@/lib/access/roles";
import { roleDisplayName } from "@/lib/access/role-presets";
import { SALES_TARGET_PERIODS, type SalesTargetPeriod, type SalesTargets } from "@/lib/dashboard/till-home";
import type { StaffNote, TeamUserDetail } from "@/lib/access/team-users";
import type { LocationRow } from "@/lib/locations/locations";
import type { RegisterRow } from "@/lib/locations/registers";
import { PasswordInput } from "@/components/auth/password-input";
import { PinInput } from "./pin-fields";
import { ScopePicker, type ScopeValue } from "./scope-picker";
import { BranchRolesCard } from "./branch-roles-card";
import { StaffAccessBadges, StaffAccessCard } from "./staff-access-card";
import { ExtraRolesPicker } from "./extra-roles-picker";
import { CommissionHistory } from "./commission-history";

/** The removal card's English: the fallback when a locale lacks the key. */
const REMOVE_DESCRIPTION =
  "Only an account that has recorded nothing can be removed: it is deleted and every signed-in session ends. Someone with sales, drawers or other records in their name is suspended instead, so those records keep their name.";
const REMOVE_HAS_RECORDS =
  "{name} has sales, drawers or other records in their name, so the account cannot be removed. Suspend it instead: they can no longer sign in, and the records keep their name.";

/**
 * One staff member (main-app's staff detail, re-homed on roles and scope).
 * Each card saves on its own. What a card offers follows the server's rules:
 * the Owner's record is read-only to everyone else, nobody changes their own
 * role, status or branches, and roles and branches are offered only within
 * the actor's own (lib/access/staff-rules.ts) — the server refuses the rest.
 */
export function StaffDetail({
  memberId,
  currentUserId,
  actorPermissions,
  actorIsOwner,
  actorLocationIds,
  actorRegisterIds,
}: {
  memberId: string;
  currentUserId: string;
  actorPermissions: string[];
  actorIsOwner: boolean;
  actorLocationIds: string[] | null;
  actorRegisterIds: string[] | null;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const router = useRouter();
  const { confirm } = useConfirmation();

  const [member, setMember] = useState<TeamUserDetail | null>(null);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [branches, setBranches] = useState<LocationRow[]>([]);
  const [registers, setRegisters] = useState<RegisterRow[]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const [name, setName] = useState("");
  const [jobTitle, setJobTitle] = useState("");
  const [phone, setPhone] = useState("");
  const [targets, setTargets] = useState<Record<SalesTargetPeriod, string>>({ daily: "", weekly: "", monthly: "" });
  const [roleId, setRoleId] = useState("");
  // Roles review 20: roles carried beside the main one.
  const [extraRoleIds, setExtraRoleIds] = useState<string[]>([]);
  const [scope, setScope] = useState<ScopeValue>({ locationIds: [], registerIds: [] });
  const [pin, setPin] = useState("");
  const [pinAgain, setPinAgain] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [resetTwoFactorToo, setResetTwoFactorToo] = useState(false);
  const [note, setNote] = useState("");

  const adopt = useCallback((next: TeamUserDetail) => {
    setMember(next);
    setName(next.name);
    setJobTitle(next.jobTitle);
    setPhone(next.phone);
    const stored = next.salesTargets;
    setTargets({ daily: stored?.daily ? String(stored.daily) : "", weekly: stored?.weekly ? String(stored.weekly) : "", monthly: stored?.monthly ? String(stored.monthly) : "" });
    setRoleId(next.role?.id ?? "");
    setExtraRoleIds((next.extraRoles ?? []).map((role) => role.id));
    setScope({ locationIds: next.locationIds, registerIds: next.registerIds });
  }, []);

  useEffect(() => {
    void Promise.all([
      apiClient.get<{ user: TeamUserDetail }>(`/api/staff/${memberId}`),
      apiClient.get<{ roles: RoleRow[] }>("/api/staff/roles"),
      apiClient.get<{ locations: LocationRow[] }>("/api/locations"),
      apiClient.get<{ registers: RegisterRow[] }>("/api/registers"),
    ])
      .then(([memberData, roleData, branchData, registerData]) => {
        adopt(memberData.user);
        setRoles(roleData.roles);
        setBranches(branchData.locations);
        setRegisters(registerData.registers);
      })
      .catch((error) => {
        setFailed(true);
        toast.error(describeApiError(error, tSafe("team.loadFailed", "The team could not be loaded")));
      });
  }, [adopt, memberId, tSafe]);

  const held = useMemo(() => new Set(actorPermissions), [actorPermissions]);
  const outranks = (keys: readonly string[]) => actorIsOwner || keys.every((key) => held.has(key));
  // Roles review 19: each action by its own key; the server refuses the rest anyway.
  const holdsKey = (key: string) => actorIsOwner || held.has(key);

  if (failed) {
    return <p className="text-muted-foreground py-12 text-center">{tSafe("team.notFound", "This person was not found.")}</p>;
  }
  if (!member) return <DetailFormSkeleton cards={4} />;

  const self = member.id === currentUserId;
  // Cashier dashboard audit R5: an empty box is no target; only the periods that changed are sent.
  const targetValues = Object.fromEntries(
    SALES_TARGET_PERIODS.map((period) => [period, targets[period].trim() === "" ? null : Number(targets[period])]),
  ) as SalesTargets;
  const targetsValid = SALES_TARGET_PERIODS.every((period) => targetValues[period] === null || (Number.isFinite(targetValues[period]) && targetValues[period]! > 0));
  const changedTargets = Object.fromEntries(
    SALES_TARGET_PERIODS.filter((period) => targetValues[period] !== (member.salesTargets?.[period] ?? null)).map((period) => [period, targetValues[period]]),
  ) as Partial<SalesTargets>;
  const targetsChanged = Object.keys(changedTargets).length > 0;
  const ownerLocked = member.isOwner && !self;
  // Someone else's name and number are the server's to refuse unless the
  // viewer holds every key they hold (updateStaffMember, G6).
  const personLocked = ownerLocked || !holdsKey("staff.edit") || (!self && !outranks(member.permissions));
  const canChangeMember = !member.isOwner && !self && outranks(member.permissions);
  const canChangeAccess = canChangeMember && holdsKey("staff.edit");
  const canSuspend = canChangeMember && holdsKey("staff.suspend");
  const canRemove = canChangeMember && holdsKey("staff.delete");
  const canSendLink = holdsKey("staff.create") || holdsKey("staff.edit");
  // Roles review 7: an archived role is given to nobody new; whoever holds it keeps it.
  const assignable = roles.filter((role) => outranks(role.permissions) && (!role.archived || role.id === member.role?.id));
  // Roles review 20: extras the viewer may give, and those they carry that the viewer could not (kept, locked).
  const extraOptions = roles.filter((role) => outranks(role.permissions) && !role.archived);
  const lockedExtras = roles.filter(
    (role) => (member.extraRoles ?? []).some((extra) => extra.id === role.id) && !extraOptions.some((option) => option.id === role.id),
  );
  const savedExtras = (member.extraRoles ?? []).map((role) => role.id);
  const nextExtras = extraRoleIds.filter((id) => id !== roleId);
  const extrasChanged = nextExtras.length !== savedExtras.length || nextExtras.some((id) => !savedExtras.includes(id));
  const status = resolveMemberStatus(member);
  const suspended = member.status === USER_ACCOUNT_STATUS.SUSPENDED;
  // HRM §4.3: with HR on, the PIN is the time clock's too, so everyone may have one.
  const worksTill = member.isOwner || member.permissions.includes("pos.access") || member.hrOn;
  const hrFile = member.hrOn && member.employee && holdsKey("hr.view") ? member.employee : null;
  const canSetPin = !self && !member.isOwner && worksTill && outranks(member.permissions) && holdsKey("staff.set_pin");
  const dateTime = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

  const save = async (key: string, body: Record<string, unknown>, done: string) => {
    setBusy(key);
    try {
      const { user } = await apiClient.patch<{ user: TeamUserDetail }>(`/api/staff/${member.id}`, body);
      adopt({ ...member, ...user });
      toast.success(done);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("team.updateFailed", "The change was not saved")));
    } finally {
      setBusy(null);
    }
  };

  const sendLink = async () => {
    setBusy("link");
    try {
      await apiClient.post(`/api/staff/${member.id}/invite?locale=${encodeURIComponent(locale)}`);
      toast.success(
        member.hasPassword
          ? tSafe("team.resetSent", "A password reset link went to {email}", { email: member.email })
          : tSafe("team.inviteSent", "An invitation went to {email}", { email: member.email }),
      );
    } catch (error) {
      toast.error(describeApiError(error, tSafe("team.linkFailed", "The email was not sent")));
    } finally {
      setBusy(null);
    }
  };

  // The way back in without email: the manager types a password and hands it
  // over in person. It is never shown again after saving.
  const savePassword = async () => {
    setBusy("password");
    try {
      const result = await apiClient.post<{ hasPassword: boolean; twoFactorEnabled: boolean }>(
        `/api/staff/${member.id}/password`,
        { password: newPassword, resetTwoFactor: resetTwoFactorToo },
      );
      setMember({ ...member, hasPassword: true, twoFactorEnabled: result.twoFactorEnabled });
      setNewPassword("");
      setResetTwoFactorToo(false);
      toast.success(
        tSafe("team.password.saved", "{name} has a new password. Every device of theirs was signed out.", { name: member.name }),
      );
    } catch (error) {
      toast.error(describeApiError(error, tSafe("team.updateFailed", "The change was not saved")));
    } finally {
      setBusy(null);
    }
  };

  const savePin = async () => {
    if (pin !== pinAgain) {
      toast.error(tSafe("pos.operator.pinMismatch", "The two PINs are not the same"));
      return;
    }
    setBusy("pin");
    try {
      await apiClient.post(`/api/staff/${member.id}/pin`, { pin });
      setMember({ ...member, hasPin: true, pinLockedUntil: null });
      setPin("");
      setPinAgain("");
      toast.success(tSafe("team.pin.saved", "{name}'s register PIN is set", { name: member.name }));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("team.updateFailed", "The change was not saved")));
    } finally {
      setBusy(null);
    }
  };

  const clearPin = async () => {
    setBusy("pin");
    try {
      await apiClient.delete(`/api/staff/${member.id}/pin`);
      setMember({ ...member, hasPin: false, pinLockedUntil: null });
      toast.success(tSafe("team.pin.cleared", "The register PIN was cleared"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("team.updateFailed", "The change was not saved")));
    } finally {
      setBusy(null);
    }
  };

  const addNote = async () => {
    if (!note.trim()) return;
    setBusy("note");
    try {
      const { notes } = await apiClient.post<{ notes: StaffNote[] }>(`/api/staff/${member.id}/notes`, { body: note });
      setMember({ ...member, notes });
      setNote("");
    } catch (error) {
      toast.error(describeApiError(error, tSafe("team.notes.failed", "The note was not added")));
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    const confirmed = await confirm({
      title: tSafe("team.removeTitle", "Remove {name}?", { name: member.name }),
      description: tSafe(
        "team.removeDescription",
        REMOVE_DESCRIPTION,
      ),
      confirmText: tSafe("team.remove", "Remove"),
      cancelText: tSafe("common.cancel", "Cancel"),
      variant: "destructive",
    });
    if (!confirmed) return;
    setBusy("remove");
    try {
      await apiClient.delete(`/api/staff/${member.id}`);
      toast.success(tSafe("team.removed", "{name} was removed", { name: member.name }));
      router.push("/staff");
    } catch (error) {
      toast.error(
        error instanceof ApiClientError && error.code === "STAFF_HAS_RECORDS"
          ? tSafe("team.removeHasRecords", REMOVE_HAS_RECORDS, { name: member.name })
          : describeApiError(error, tSafe("team.removeFailed", "The account was not removed")),
      );
      setBusy(null);
    }
  };

  const spinner = (key: string) => (busy === key ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null);

  return (
    <div className="space-y-6">
      <RecordHeader
        title={member.name}
        avatar={{ name: member.name, image: member.image }}
        status={
          <span className="flex flex-wrap items-center gap-2">
            {member.isOwner ? (
              <Badge variant="outline" className="gap-1">
                <ShieldCheck className="h-3 w-3" />
                {tSafe("team.owner", "Owner")}
              </Badge>
            ) : null}
            {self ? <Badge variant="secondary">{tSafe("team.you", "You")}</Badge> : null}
            <Badge variant={status === "suspended" ? "destructive" : status === "invited" ? "secondary" : "default"}>
              {tSafe(`team.status.${status}`, status)}
            </Badge>
            <StaffAccessBadges accessEndsAt={member.accessEndsAt} needsTwoFactor={member.needsTwoFactor} />
          </span>
        }
        meta={[
          member.email,
          member.role
            ? `${roleDisplayName(member.role, tSafe)}${
                (member.extraRoles ?? []).length > 0 ? ` + ${(member.extraRoles ?? []).map((role) => roleDisplayName(role, tSafe)).join(", ")}` : ""
              }`
            : null,
        ]}
        secondary={
          hrFile
            ? [
                <Button key="hr" asChild variant="outline" data-testid="staff-hr-file-link">
                  <Link href={`/hr/employees/${hrFile.id}`}>
                    <IdCard className="me-2 h-4 w-4" />
                    {tSafe("team.hrLink.open", "HR file")} · {hrFile.code}
                  </Link>
                </Button>,
              ]
            : undefined
        }
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{tSafe("team.sections.person", "Person")}</CardTitle>
            {ownerLocked ? (
              <CardDescription>{tSafe("team.ownerReadOnly", "The owner's account is changed by the owner.")}</CardDescription>
            ) : personLocked ? (
              <CardDescription>
                {tSafe("team.personOutranked", "Their role grants permissions you do not hold, so their details are changed by someone who holds them.")}
              </CardDescription>
            ) : null}
          </CardHeader>
          <CardContent className="max-w-[560px] space-y-4">
            <div className="grid gap-1.5">
              <Label htmlFor="member-name" required>{tSafe("team.fields.name", "Name")}</Label>
              <Input id="member-name" value={name} maxLength={100} disabled={personLocked} onChange={(event) => setName(event.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="member-title">{tSafe("team.fields.jobTitle", "Job title")}</Label>
              <Input
                id="member-title"
                value={jobTitle}
                maxLength={80}
                disabled={personLocked}
                placeholder={tSafe("team.fields.jobTitlePlaceholder", "e.g. Shift lead")}
                onChange={(event) => setJobTitle(event.target.value)}
              />
            </div>
            {/* N1: where the person's text notifications go. */}
            <div className="grid gap-1.5">
              <Label htmlFor="member-phone">{tSafe("team.fields.phone", "Mobile number")}</Label>
              <Input
                id="member-phone"
                type="tel"
                inputMode="tel"
                dir="ltr"
                value={phone}
                maxLength={40}
                disabled={personLocked}
                onChange={(event) => setPhone(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">{tSafe("team.fields.phoneHint", "For notifications sent by text. Optional.")}</p>
            </div>
            {/* G12, HRM P28 a: commission from a day on, saved on its own, with its history; nobody but the owner sets their own. */}
            <CommissionHistory
              memberId={member.id}
              disabled={personLocked || (self && !actorIsOwner)}
              onSaved={(user) => setMember((current) => (current ? { ...current, commissionRate: user.commissionRate } : current))}
            />
            {/* Cashier dashboard audit R5: set by a manager, shown on the person's own dashboard. */}
            <fieldset className="grid gap-1.5">
              <legend className="mb-1.5 text-sm font-medium">{tSafe("team.fields.salesTargets", "Sales targets")}</legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {SALES_TARGET_PERIODS.map((period) => (
                  <div key={period} className="grid gap-1">
                    <Label htmlFor={`member-target-${period}`} className="text-xs text-muted-foreground">
                      {period === "daily"
                        ? tSafe("team.fields.targetDaily", "Daily")
                        : period === "weekly"
                          ? tSafe("team.fields.targetWeekly", "Weekly (Mon–Sun)")
                          : tSafe("team.fields.targetMonthly", "Monthly")}
                    </Label>
                    <Input
                      id={`member-target-${period}`}
                      type="number"
                      inputMode="decimal"
                      min={0}
                      step="0.01"
                      dir="ltr"
                      value={targets[period]}
                      disabled={personLocked || (self && !actorIsOwner)}
                      onChange={(event) => setTargets((current) => ({ ...current, [period]: event.target.value }))}
                    />
                  </div>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                {tSafe("team.fields.salesTargetsHint", "Net sales (after returns, before tax) they should ring up, shown on their dashboard. Leave empty for none.")}
              </p>
            </fieldset>
            <div className="flex justify-end">
              <Button
                type="button"
                disabled={
                  personLocked ||
                  busy !== null ||
                  !name.trim() ||
                  !targetsValid ||
                  (name === member.name && jobTitle === member.jobTitle && phone.trim() === member.phone && !targetsChanged)
                }
                onClick={() =>
                  void save(
                    "person",
                    {
                      name: name.trim(),
                      jobTitle: jobTitle.trim(),
                      phone: phone.trim() || null,
                      ...(targetsChanged ? { salesTargets: changedTargets } : {}),
                    },
                    tSafe("team.saved", "Saved"),
                  )
                }
              >
                {spinner("person")}
                {tSafe("common.save", "Save")}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{tSafe("team.sections.signIn", "Signing in")}</CardTitle>
            <CardDescription>
              {member.hasPassword
                ? tSafe("team.signIn.hasPassword", "Signs in with their own password.")
                : tSafe("team.signIn.invited", "Has not set a password yet: the invitation is still open.")}{" "}
              {member.twoFactorEnabled
                ? tSafe("team.signIn.twoFactorOn", "Two-factor sign-in is on.")
                : tSafe("team.signIn.twoFactorOff", "Two-factor sign-in is off.")}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {!self && !member.isOwner && !suspended && canSendLink ? (
              <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void sendLink()}>
                {busy === "link" ? spinner("link") : <Mail className="me-2 h-4 w-4" />}
                {member.hasPassword
                  ? tSafe("team.sendReset", "Send a password reset")
                  : tSafe("team.resendInvite", "Send the invitation again")}
              </Button>
            ) : null}
            {canSuspend ? (
              <Button
                type="button"
                variant={suspended ? "default" : "outline"}
                disabled={busy !== null}
                onClick={() =>
                  void save(
                    "status",
                    { status: suspended ? USER_ACCOUNT_STATUS.ACTIVE : USER_ACCOUNT_STATUS.SUSPENDED },
                    suspended ? tSafe("team.reactivated", "Sign-in allowed again") : tSafe("team.suspended", "Sign-in suspended"),
                  )
                }
              >
                {busy === "status" ? spinner("status") : suspended ? <UserRoundCheck className="me-2 h-4 w-4" /> : <UserRoundX className="me-2 h-4 w-4" />}
                {suspended ? tSafe("team.reactivate", "Reactivate") : tSafe("team.suspend", "Suspend")}
              </Button>
            ) : null}
            {suspended ? (
              <p className="text-muted-foreground w-full text-sm">
                {tSafe("team.suspendedHint", "Suspended: every session ended and they cannot sign in until reactivated.")}
              </p>
            ) : null}
            {canChangeAccess && !suspended ? (
              <div className="w-full space-y-3 border-t pt-4" data-testid="staff-set-password">
                <div className="space-y-1">
                  <Label htmlFor="staff-new-password">{tSafe("team.password.title", "Set a new password")}</Label>
                  <p className="text-muted-foreground text-sm">
                    {tSafe(
                      "team.password.hint",
                      "For someone who forgot theirs and cannot get an email. Tell them the new password in person; they can change it from their profile.",
                    )}
                  </p>
                </div>
                <PasswordInput
                  id="staff-new-password"
                  autoComplete="new-password"
                  maxLength={128}
                  value={newPassword}
                  disabled={busy !== null}
                  onChange={(event) => setNewPassword(event.target.value)}
                />
                {member.twoFactorEnabled ? (
                  <label className="flex items-start gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="accent-primary mt-0.5 size-4"
                      checked={resetTwoFactorToo}
                      disabled={busy !== null}
                      onChange={(event) => setResetTwoFactorToo(event.target.checked)}
                    />
                    <span>
                      {tSafe(
                        "team.password.resetTwoFactor",
                        "Also turn off two-step verification (they lost the phone with the authenticator app and their backup codes)",
                      )}
                    </span>
                  </label>
                ) : null}
                <div className="flex justify-end">
                  <Button type="button" disabled={busy !== null || newPassword.length < 8} onClick={() => void savePassword()}>
                    {busy === "password" ? spinner("password") : <KeyRound className="me-2 h-4 w-4" />}
                    {tSafe("team.password.save", "Set password")}
                  </Button>
                </div>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("team.sections.access", "Role and where they work")}</CardTitle>
          <CardDescription>
            {member.isOwner
              ? tSafe("team.access.owner", "The owner holds every permission at every branch.")
              : self
                ? tSafe("team.access.self", "Your own role and branches are changed by someone else.")
                : !canChangeMember
                  ? tSafe("team.access.outranked", "Their role grants permissions you do not hold, so you cannot change their access.")
                  : !canChangeAccess
                    ? tSafe("team.access.noEditKey", "You can see their roles and branches, but changing them takes the “Edit staff” permission.")
                  : tSafe("team.access.desc", "Takes effect on their next click; no sign-out needed.")}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-1.5 sm:max-w-sm">
            <Label htmlFor="member-role">{tSafe("team.fields.role", "Role")}</Label>
            <Select value={roleId} onValueChange={setRoleId} disabled={!canChangeAccess}>
              <SelectTrigger id="member-role" className="w-full">
                <SelectValue placeholder={member.isOwner ? tSafe("team.owner", "Owner") : tSafe("team.pickRole", "Pick a role")} />
              </SelectTrigger>
              <SelectContent>
                {(canChangeAccess ? assignable : roles).map((role) => (
                  <SelectItem key={role.id} value={role.id}>
                    {roleDisplayName(role, tSafe)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {!member.isOwner ? (
            <ExtraRolesPicker
              idPrefix="member"
              mainRoleId={roleId}
              value={nextExtras}
              onChange={setExtraRoleIds}
              options={canChangeAccess ? extraOptions : []}
              locked={canChangeAccess ? lockedExtras : roles.filter((role) => savedExtras.includes(role.id))}
              disabled={!canChangeAccess}
              tSafe={tSafe}
            />
          ) : null}
          {!member.isOwner ? (
            <ScopePicker
              value={scope}
              onChange={setScope}
              branches={branches}
              registers={registers}
              canGiveEveryBranch={actorLocationIds === null}
              canGiveEveryRegister={actorRegisterIds === null}
              disabled={!canChangeAccess}
            />
          ) : null}
          {canChangeAccess ? (
            <div className="flex justify-end">
              <Button
                type="button"
                disabled={busy !== null || !roleId}
                onClick={() =>
                  void save(
                    "access",
                    {
                      ...(roleId !== member.role?.id ? { roleId } : {}),
                      ...(extrasChanged || roleId !== member.role?.id ? { extraRoleIds: nextExtras } : {}),
                      locationIds: scope.locationIds,
                      registerIds: scope.registerIds,
                    },
                    tSafe("team.accessSaved", "Access saved"),
                  )
                }
              >
                {spinner("access")}
                {tSafe("common.save", "Save")}
              </Button>
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* G6: a different till role at some of their branches. */}
      {!member.isOwner ? (
        <BranchRolesCard
          memberId={member.id}
          memberLocationIds={member.locationIds}
          branches={branches}
          roles={roles}
          mainRoleName={member.role ? roleDisplayName(member.role, tSafe) : ""}
          canEdit={canChangeAccess}
          actorPermissions={actorPermissions}
          actorIsOwner={actorIsOwner}
        />
      ) : null}

      {/* Roles review 14 (+ 12's extension): when their access ends; never the Owner's. */}
      {!member.isOwner ? <StaffAccessCard memberId={member.id} /> : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <KeyRound className="h-4 w-4" />
              {member.hrOn ? tSafe("team.hrLink.pinTitle", "Clock and till PIN") : tSafe("team.pin.title", "Register PIN")}
            </CardTitle>
            <CardDescription>
              {!worksTill
                ? tSafe("team.pin.noTill", "Their role does not work the POS, so they need no PIN.")
                : member.hasPin
                  ? member.pinLockedUntil
                    ? tSafe("team.pin.locked", "Set, and locked after wrong tries until {time}.", { time: dateTime(member.pinLockedUntil) })
                    : tSafe("team.pin.isSet", "Set. Colleagues switch to them at the POS with it.")
                  : tSafe("team.pin.notSet", "Not set. They can set it themselves from their profile.")}
            </CardDescription>
          </CardHeader>
          {canSetPin ? (
            <CardContent className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <PinInput value={pin} onChange={setPin} label={tSafe("pos.operator.newPin", "New PIN")} />
                <PinInput value={pinAgain} onChange={setPinAgain} label={tSafe("pos.operator.confirmPin", "PIN again")} />
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                {member.hasPin ? (
                  <Button type="button" variant="outline" disabled={busy !== null} onClick={() => void clearPin()}>
                    {tSafe("team.pin.clear", "Clear PIN")}
                  </Button>
                ) : null}
                <Button type="button" disabled={busy !== null || pin.length < 4 || pinAgain.length < 4} onClick={() => void savePin()}>
                  {spinner("pin")}
                  {member.hasPin ? tSafe("team.pin.replace", "Replace PIN") : tSafe("pos.operator.savePin", "Save PIN")}
                </Button>
              </div>
            </CardContent>
          ) : null}
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{tSafe("team.notes.title", "Notes")}</CardTitle>
            <CardDescription>{tSafe("team.notes.desc", "Dated and signed. A note is never edited or removed.")}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <Textarea
              rows={2}
              maxLength={2000}
              value={note}
              placeholder={tSafe("team.notes.placeholder", "Add a note…")}
              onChange={(event) => setNote(event.target.value)}
            />
            <div className="flex justify-end">
              <Button type="button" variant="outline" disabled={busy !== null || !note.trim() || !holdsKey("staff.edit")} onClick={() => void addNote()}>
                {spinner("note")}
                {tSafe("team.notes.add", "Add note")}
              </Button>
            </div>
            {member.notes.length === 0 ? (
              <p className="text-muted-foreground text-sm">{tSafe("team.notes.empty", "No notes yet.")}</p>
            ) : (
              <ul className="max-h-80 space-y-3 overflow-y-auto">
                {member.notes.map((entry) => (
                  <li key={entry.id} className="rounded-lg border p-3">
                    {entry.kind && entry.kind !== "note" ? (
                      <Badge variant={entry.kind === "warning" ? "destructive" : "secondary"} className="mb-1.5">
                        {/* i18n-keys: hr.notes.kinds.warning, hr.notes.kinds.praise, hr.notes.kinds.review */}
                        {tSafe(`hr.notes.kinds.${entry.kind}`, entry.kind)}
                        {entry.kind === "review" && entry.rating ? ` · ${entry.rating}/5` : ""}
                      </Badge>
                    ) : null}
                    <p className="text-sm whitespace-pre-line">{entry.body}</p>
                    <p className="text-muted-foreground mt-1 text-xs">
                      {entry.authorName || "—"} · {dateTime(entry.createdAt)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {canRemove ? (
        <Card className="border-destructive/40">
          <CardContent className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-muted-foreground text-sm">
              {tSafe(
                "team.removeDescription",
                REMOVE_DESCRIPTION,
              )}
            </p>
            <Button type="button" variant="destructive" disabled={busy !== null} onClick={() => void remove()}>
              {busy === "remove" ? spinner("remove") : <Trash2 className="me-2 h-4 w-4" />}
              {tSafe("team.remove", "Remove")}
            </Button>
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}
