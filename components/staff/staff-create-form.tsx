"use client";

import { useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Mail } from "@/components/icons/i/mail";
import { KeyRound } from "@/components/icons/i/key-round";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ActionBar } from "@/components/common/action-bar";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/auth/password-input";
import { PasswordRulesList, usePasswordProblemMessage } from "@/components/auth/password-rules-list";
import {
  checkPasswordRules,
  DEFAULT_PASSWORD_POLICY,
  passwordRuleStatus,
  type PasswordPolicy,
} from "@/lib/auth/password-rules";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/toast-notification";
import { Segmented } from "@/components/settings/fields/segmented";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { defaultBranchFor } from "@/lib/access/default-branch";
import type { RoleRow } from "@/lib/access/roles";
import { roleDisplayName } from "@/lib/access/role-presets";
import { defaultStaffRole } from "@/lib/access/default-staff-role";
import { useShell } from "@/components/shell/shell-provider";
import type { TeamUserRow } from "@/lib/access/team-users";
import type { LocationRow } from "@/lib/locations/locations";
import type { RegisterRow } from "@/lib/locations/registers";
import { ScopePicker, type ScopeValue } from "./scope-picker";
import { ExtraRolesPicker } from "./extra-roles-picker";

type Access = "invite" | "password";

/** HRM §4.2 "Give a login": the HR file the login is made for, its details filled in. */
export interface StaffCreatePrefill {
  employeeId: string;
  name: string;
  email: string;
  phone: string;
  jobTitle: string;
  locationIds: string[];
}

/**
 * Add a staff member (main-app's staff form, re-homed on roles): who they
 * are, their role, where they work, and how they get in — an emailed
 * invitation to set their own password (when email is set up), or a first
 * password handed over in person.
 *
 * Only roles the actor holds all of are offered, and only their own
 * branches; the server refuses the rest anyway.
 */
export function StaffCreateForm({
  actorPermissions,
  actorIsOwner,
  actorLocationIds,
  actorRegisterIds,
  emailReady,
  passwordPolicy = DEFAULT_PASSWORD_POLICY,
  prefill,
}: {
  actorPermissions: string[];
  actorIsOwner: boolean;
  /** Null: the actor works at every branch. */
  actorLocationIds: string[] | null;
  actorRegisterIds: string[] | null;
  emailReady: boolean;
  /** The store's password rules, for a first password (G5). */
  passwordPolicy?: PasswordPolicy;
  /** HRM: made from an HR file ("Give a login"); the new login joins that file. */
  prefill?: StaffCreatePrefill | null;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const problemMessage = usePasswordProblemMessage();
  const locale = useLocale();
  const router = useRouter();

  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [branches, setBranches] = useState<LocationRow[]>([]);
  const [registers, setRegisters] = useState<RegisterRow[]>([]);
  const [name, setName] = useState(prefill?.name ?? "");
  const [email, setEmail] = useState(prefill?.email ?? "");
  const [jobTitle, setJobTitle] = useState(prefill?.jobTitle ?? "");
  const [phone, setPhone] = useState(prefill?.phone ?? "");
  const [roleId, setRoleId] = useState("");
  // Clinic port D (posmic CLN-D, D-944): the role a new person starts on is the business type's (a clinic's Receptionist, a shop's Cashier).
  const shell = useShell();
  const industry = shell.industry ?? (shell.features.includes("clinic.records") ? "clinic" : undefined);
  // Roles review 20: roles carried beside the main one.
  const [extraRoleIds, setExtraRoleIds] = useState<string[]>([]);
  const [access, setAccess] = useState<Access>(emailReady ? "invite" : "password");
  const [password, setPassword] = useState("");
  // Roles review 14: temporary access (an outside auditor for 30 days); empty is no end.
  const [accessEndDate, setAccessEndDate] = useState("");
  const [accessEndTime, setAccessEndTime] = useState("18:00");
  const [scope, setScope] = useState<ScopeValue>({ locationIds: [], registerIds: [] });
  // The branches start once they have loaded: until then an empty list would read as "every branch".
  const [scopeReady, setScopeReady] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void Promise.all([
      apiClient.get<{ roles: RoleRow[] }>("/api/staff/roles"),
      apiClient.get<{ locations: LocationRow[] }>("/api/locations?includeInactive=false"),
      apiClient.get<{ registers: RegisterRow[] }>("/api/registers?includeInactive=false"),
    ])
      .then(([roleData, branchData, registerData]) => {
        setRoles(roleData.roles);
        setBranches(branchData.locations);
        setRegisters(registerData.registers);
        // G1: the creator's default branch is ticked; every branch is a switch turned on on purpose.
        // "Give a login": the HR file's branches, as far as the creator may give them.
        const fromFile = (prefill?.locationIds ?? []).filter(
          (id) => branchData.locations.some((branch) => branch.id === id) && (actorLocationIds === null || actorLocationIds.includes(id)),
        );
        if (fromFile.length > 0) {
          setScope({ locationIds: fromFile, registerIds: [] });
          setScopeReady(true);
          return;
        }
        let start = defaultBranchFor(actorLocationIds, branchData.locations);
        const ownRegisters = actorRegisterIds === null ? null : registerData.registers.filter((register) => actorRegisterIds.includes(register.id));
        if (ownRegisters && ownRegisters.length > 0 && !ownRegisters.some((register) => register.locationId === start)) {
          start = ownRegisters[0]!.locationId;
        }
        setScope({
          locationIds: start ? [start] : (actorLocationIds ?? []),
          registerIds: ownRegisters ? ownRegisters.filter((register) => register.locationId === start).map((register) => register.id) : [],
        });
        setScopeReady(true);
      })
      .catch((error) => toast.error(describeApiError(error, tSafe("team.loadFailed", "The team could not be loaded"))));
  }, [tSafe, actorLocationIds, actorRegisterIds, prefill]);

  const held = useMemo(() => new Set(actorPermissions), [actorPermissions]);
  const assignable = useMemo(
    // Roles review 7: an archived role is given to nobody new.
    () => roles.filter((role) => !role.archived && (actorIsOwner || role.permissions.every((key) => held.has(key)))),
    [actorIsOwner, held, roles],
  );
  useEffect(() => {
    if (!roleId && assignable.length > 0) {
      setRoleId(defaultStaffRole(industry, assignable)!.id);
    }
  }, [assignable, industry, roleId]);

  const passwordRules = passwordRuleStatus(password, passwordPolicy);
  const passwordRulesMet = passwordRules.every((row) => row.met);
  const emailValid = /.+@.+\..+/.test(email.trim());
  const canSave = scopeReady && name.trim() && emailValid && roleId && (access === "invite" || passwordRulesMet);

  // B3: the bar says which condition is holding Save off: the first one that fails, in the order of the form.
  const blockedReason = (() => {
    if (!name.trim() && !emailValid && !roleId) return tSafe("team.createBlocked", "Add a name, an email and a role to continue");
    if (!name.trim()) return tSafe("team.blocked.name", "Add a name to continue");
    if (!emailValid) return tSafe("team.blocked.email", "Add a valid email to continue");
    if (!roleId) return tSafe("team.blocked.role", "Choose a role to continue");
    if (!scopeReady) return tSafe("team.blocked.branches", "The branches are still loading");
    if (access === "invite" && !emailReady) {
      return tSafe("team.blocked.inviteNoEmail", "Email is not set up, so an invitation cannot go out. Give a first password instead");
    }
    const unmet = access === "password" ? passwordRules.find((row) => !row.met) : undefined;
    if (unmet) {
      const rule = t(`auth.passwordRules.${unmet.key}`, unmet.min !== undefined ? { min: unmet.min } : undefined);
      return tSafe("team.blocked.password", "Password rule not met: {rule}", { rule });
    }
    return undefined;
  })();

  const submit = async () => {
    if (!canSave) return;
    // G5: the store's rules before the round trip, in the page's language;
    // the server adds the common-password list.
    const ruleProblem =
      access === "password" ? checkPasswordRules(password, passwordPolicy, { email: email.trim(), name: name.trim() }) : null;
    if (ruleProblem) {
      toast.error(problemMessage(ruleProblem, ruleProblem.message));
      return;
    }
    setSaving(true);
    try {
      const { user, invitation } = await apiClient.post<{ user: TeamUserRow; invitation: { status: string } | null }>(
        "/api/staff",
        {
          name: name.trim(),
          email: email.trim(),
          jobTitle: jobTitle.trim() || undefined,
          phone: phone.trim() || undefined,
          roleId,
          extraRoleIds: extraRoleIds.filter((id) => id !== roleId),
          access,
          password: access === "password" ? password : undefined,
          locationIds: scope.locationIds,
          registerIds: scope.registerIds,
          locale,
          accessEnds: accessEndDate ? { date: accessEndDate, time: accessEndTime } : undefined,
          employeeId: prefill?.employeeId,
        },
      );
      if (invitation && invitation.status !== "sent") {
        toast.warning(
          tSafe("team.inviteNotSent", "{name} was added, but the invitation did not go out. Send it again from their page.", {
            name: user.name,
          }),
        );
      } else {
        toast.success(
          access === "invite"
            ? tSafe("team.createdInvited", "{name} was added and invited by email", { name: user.name })
            : tSafe("team.created", "{name} can sign in now", { name: user.name }),
        );
      }
      router.push(`/staff/${user.id}`);
    } catch (error) {
      // A password refusal carries its code (G5) and is said in the page's language.
      toast.error(problemMessage(error, tSafe("team.createFailed", "The account was not created")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageShell width="form" className="space-y-4">
      <PageHeader
        title={tSafe("team.add", "Add person")}
        description={
          prefill
            ? tSafe("team.hrLink.giveLoginSubtitle", "A login for {name}: it joins their HR file, so their hours, leave and notes stay together.", {
                name: prefill.name,
              })
            : tSafe("team.addSubtitle", "Who they are, what they may do, where they work, and how they get in.")
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("team.sections.person", "Person")}</CardTitle>
        </CardHeader>
        <CardContent className="grid max-w-[560px] gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="staff-name" required>{tSafe("team.fields.name", "Name")}</Label>
            <Input id="staff-name" value={name} maxLength={100} onChange={(event) => setName(event.target.value)} autoFocus />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="staff-email" required>{tSafe("team.fields.email", "Email")}</Label>
            <Input id="staff-email" type="email" value={email} maxLength={254} onChange={(event) => setEmail(event.target.value)} />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="staff-title">{tSafe("team.fields.jobTitle", "Job title")}</Label>
            <Input
              id="staff-title"
              value={jobTitle}
              maxLength={80}
              placeholder={tSafe("team.fields.jobTitlePlaceholder", "e.g. Shift lead")}
              onChange={(event) => setJobTitle(event.target.value)}
            />
          </div>
          {/* N1: where the person's text notifications go (also on their own profile). */}
          <div className="grid gap-1.5">
            <Label htmlFor="staff-phone">{tSafe("team.fields.phone", "Mobile number")}</Label>
            <Input
              id="staff-phone"
              type="tel"
              inputMode="tel"
              dir="ltr"
              value={phone}
              maxLength={40}
              onChange={(event) => setPhone(event.target.value)}
            />
            <p className="text-xs text-muted-foreground">{tSafe("team.fields.phoneHint", "For notifications sent by text. Optional.")}</p>
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="staff-role" required>{tSafe("team.fields.role", "Role")}</Label>
            <Select value={roleId} onValueChange={setRoleId}>
              <SelectTrigger id="staff-role" className="w-full min-w-60">
                <SelectValue placeholder={tSafe("team.pickRole", "Pick a role")} />
              </SelectTrigger>
              <SelectContent>
                {assignable.map((role) => (
                  <SelectItem key={role.id} value={role.id}>
                    {roleDisplayName(role, tSafe)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {assignable.length < roles.filter((role) => !role.archived).length ? (
              <p className="text-muted-foreground text-xs">
                {tSafe("team.rolesHidden", "Roles with permissions you do not hold yourself are not offered.")}
              </p>
            ) : null}
          </div>
          <div className="sm:col-span-2">
            <ExtraRolesPicker
              idPrefix="staff-create"
              mainRoleId={roleId}
              value={extraRoleIds.filter((id) => id !== roleId)}
              onChange={setExtraRoleIds}
              options={assignable}
              tSafe={tSafe}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="staff-access-end">{tSafe("team.accessEnd.createLabel", "Access ends (optional)")}</Label>
            <div className="flex flex-wrap gap-2">
              <DateField
                id="staff-access-end"
                value={accessEndDate}
                onChange={setAccessEndDate}
                disableBefore={new Date()}
                placeholder={tSafe("team.accessEnd.noEnd", "No end date")}
              />
              {accessEndDate ? (
                <Input
                  type="time"
                  aria-label={tSafe("team.accessEnd.time", "At")}
                  className="w-32"
                  value={accessEndTime}
                  onChange={(event) => setAccessEndTime(event.target.value || "00:00")}
                />
              ) : null}
              {accessEndDate ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => setAccessEndDate("")}>
                  {tSafe("team.accessEnd.clear", "No end")}
                </Button>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              {tSafe("team.accessEnd.createHint", "For temporary access, such as an outside auditor: after this they cannot sign in.")}
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("team.sections.where", "Where they work")}</CardTitle>
          <CardDescription>
            {tSafe("team.sections.whereDesc", "Their branches and registers limit what they see and sell, whatever their role allows.")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ScopePicker
            value={scope}
            onChange={setScope}
            branches={branches}
            registers={registers}
            canGiveEveryBranch={actorLocationIds === null}
            canGiveEveryRegister={actorRegisterIds === null}
            defaultBranchId={defaultBranchFor(actorLocationIds, branches) ?? undefined}
            disabled={!scopeReady}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("team.sections.signIn", "Signing in")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <span id="staff-access-label" className="sr-only">
            {tSafe("team.sections.signIn", "Signing in")}
          </span>
          <Segmented
            labelledBy="staff-access-label"
            className="grid-cols-2"
            value={access}
            options={[
              { id: "invite", label: tSafe("team.access.invite", "Email an invitation") },
              { id: "password", label: tSafe("team.access.password", "Give a first password") },
            ]}
            onChange={setAccess}
          />
          {access === "invite" ? (
            <p className="text-muted-foreground flex items-start gap-2 text-sm">
              <Mail className="mt-0.5 h-4 w-4 shrink-0" />
              {emailReady
                ? tSafe("team.access.inviteHint", "They get a link to set their own password. It works for 7 days.")
                : tSafe("team.access.inviteNoEmail", "Email is not set up yet (Settings → Email), so no invitation can go out. Give a first password instead.")}
            </p>
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="staff-password">{tSafe("team.fields.password", "First password")}</Label>
              <PasswordInput
                id="staff-password"
                autoComplete="new-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
              <PasswordRulesList policy={passwordPolicy} password={password} userInputs={[email, name]} />
              <p className="text-muted-foreground flex items-start gap-2 text-xs">
                <KeyRound className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {tSafe("team.addDescription", "Type a first password and hand it over; they change it from their profile.")}
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* A create page always shows its bar, with the reason Save is off (B3). */}
      <ActionBar note={blockedReason}>
        <Button type="button" variant="ghost" onClick={() => router.push("/staff")} disabled={saving}>
          {tSafe("common.cancel", "Cancel")}
        </Button>
        <Button
          type="button"
          variant="primary"
          onClick={() => void submit()}
          disabled={!canSave || saving || (access === "invite" && !emailReady)}
        >
          {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
          {tSafe("team.create", "Create account")}
        </Button>
      </ActionBar>
    </PageShell>
  );
}
