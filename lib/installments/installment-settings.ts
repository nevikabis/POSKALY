import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { INSTALLMENT_REMINDER_CHANNELS, installmentPlans, installmentSettings, type InstallmentReminderChannel } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { ConflictError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { newId } from "@/lib/ids";
import { normalizeNumberPrefix } from "@/lib/numbering";
import { INSTALLMENT_KEYS, LICENCE_WARNING_DAYS, assertInstallmentsOnPlan, installmentLicenceState, requireId, requireInstallmentKey, type InstallmentActor, type InstallmentLicenceState } from "./installment-gate";
import { daysBetween } from "./installment-rules";
import { installmentClock, readInstallmentSettings, settingsViewOf, type InstallmentSettingsView } from "./installment-support";

/**
 * CG3 W3-T1 (IN14, IN15): the rules every contract shares, one row per shop (`installment_settings`; none: the defaults),
 * read with `installments.view` and written with `installments.approve` (IN-DG nearest rule). The licence card and the
 * banners read `licenceNotice` (never written here: Posmic records licences in the console).
 */

export interface SettingsInput {
  remindBefore?: boolean;
  remindOnDay?: boolean;
  remindLate3?: boolean;
  remindLate7?: boolean;
  channels?: InstallmentReminderChannel[];
  defaultAfterDays?: number;
  lateFeeHour?: number;
  signOnReschedule?: boolean;
  contractTerms?: string | null;
  tillPlanId?: string | null;
  offerAtTill?: boolean;
  contractPrefix?: string;
  applicationPrefix?: string;
  /** The `version` read (0: never saved). */
  version?: number | null;
}

/** IN15: none, a warning (ends within 30 days), or lapsed (expired or revoked: new contracts paused). */
export type LicenceNotice = "none" | "no_licence" | "expiring" | "lapsed";

export interface LicenceView extends InstallmentLicenceState {
  notice: LicenceNotice;
  /** Days left on a live licence with an end date. */
  daysLeft: number | null;
}

export async function licenceView(now: Date = new Date()): Promise<LicenceView> {
  const state = await installmentLicenceState(now);
  const clock = await installmentClock(now);
  if (state.outcome === "not_regulated") return { ...state, notice: "none", daysLeft: null };
  if (state.outcome === "needs_licence") return { ...state, notice: state.licence ? "lapsed" : "no_licence", daysLeft: null };
  const ends = state.licence?.expiresOn ? state.licence.expiresOn.slice(0, 10) : null;
  const daysLeft = ends ? daysBetween(clock.today, ends) : null;
  return { ...state, notice: daysLeft !== null && daysLeft <= LICENCE_WARNING_DAYS ? "expiring" : "none", daysLeft };
}

export async function readSettings(): Promise<{ settings: InstallmentSettingsView; licence: LicenceView }> {
  await assertInstallmentsOnPlan();
  return { settings: await readInstallmentSettings(), licence: await licenceView() };
}

export async function updateSettings(input: SettingsInput, actor: InstallmentActor): Promise<{ settings: InstallmentSettingsView; licence: LicenceView }> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.approve, "You cannot change installment settings");
  const errors: Record<string, string[]> = {};
  if (input.channels && input.channels.some((channel) => !(INSTALLMENT_REMINDER_CHANNELS as readonly string[]).includes(channel))) errors.channels = ["SMS, email or portal push"];
  if (input.defaultAfterDays !== undefined && !(Number.isInteger(input.defaultAfterDays) && input.defaultAfterDays >= 1 && input.defaultAfterDays <= 3650)) errors.defaultAfterDays = ["From 1 to 3,650 days"];
  if (input.lateFeeHour !== undefined && !(Number.isInteger(input.lateFeeHour) && input.lateFeeHour >= 0 && input.lateFeeHour <= 23)) errors.lateFeeHour = ["An hour from 0 to 23"];
  if (input.contractTerms && input.contractTerms.length > 20_000) errors.contractTerms = ["At most 20,000 characters"];
  const tillPlanId = input.tillPlanId === undefined ? undefined : input.tillPlanId === null ? null : requireId(input.tillPlanId, "tillPlanId");
  if (tillPlanId) {
    const [plan] = await getDb().select({ status: installmentPlans.status }).from(installmentPlans).where(eq(installmentPlans._id, tillPlanId)).limit(1);
    if (!plan || plan.status !== "active") errors.tillPlanId = ["Choose an active plan"];
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const patch = {
    ...(input.remindBefore !== undefined ? { remindBefore: input.remindBefore } : {}),
    ...(input.remindOnDay !== undefined ? { remindOnDay: input.remindOnDay } : {}),
    ...(input.remindLate3 !== undefined ? { remindLate3: input.remindLate3 } : {}),
    ...(input.remindLate7 !== undefined ? { remindLate7: input.remindLate7 } : {}),
    ...(input.channels ? { channels: [...new Set(input.channels)] } : {}),
    ...(input.defaultAfterDays !== undefined ? { defaultAfterDays: input.defaultAfterDays } : {}),
    ...(input.lateFeeHour !== undefined ? { lateFeeHour: input.lateFeeHour } : {}),
    ...(input.signOnReschedule !== undefined ? { signOnReschedule: input.signOnReschedule } : {}),
    ...(input.contractTerms !== undefined ? { contractTerms: input.contractTerms?.trim() || null } : {}),
    ...(tillPlanId !== undefined ? { tillPlanId } : {}),
    ...(input.offerAtTill !== undefined ? { offerAtTill: input.offerAtTill } : {}),
    ...(input.contractPrefix !== undefined ? { contractPrefix: normalizeNumberPrefix(input.contractPrefix, "IC-").slice(0, 10) } : {}),
    ...(input.applicationPrefix !== undefined ? { applicationPrefix: normalizeNumberPrefix(input.applicationPrefix, "IA-").slice(0, 10) } : {}),
  };
  await withTransaction("installments.settings.update", async (tx) => {
    const [current] = await tx.select().from(installmentSettings).limit(1).for("update");
    const read = current?.version ?? 0;
    if (input.version !== undefined && input.version !== null && input.version !== read) throw new ConflictError("The installment settings were changed since you opened them. Reload to see the change.");
    if (current) await tx.update(installmentSettings).set({ ...patch, version: current.version + 1, updatedBy: actor.userId }).where(eq(installmentSettings._id, current._id));
    else await tx.insert(installmentSettings).values({ _id: newId(), ...patch, version: 1, updatedBy: actor.userId });
    await audit(actor.audit, { action: "UPDATE", resource: "settings", resourceId: "installments", resourceName: "Installment settings", changes: { summary: "Installment settings changed", after: patch } }, { tx });
  });
  const [row] = await getDb().select().from(installmentSettings).limit(1);
  return { settings: settingsViewOf(row), licence: await licenceView() };
}
