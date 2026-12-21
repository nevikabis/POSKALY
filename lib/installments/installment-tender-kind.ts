import { normalizeTenderSettings } from "@/lib/settings/sections/tenders";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * CG3 W3-T1: the tender kind `installment` (the rest of a sale on an installment contract), named apart from its
 * registration (./installment-tender.ts) so the services that make a contract's sale read it without a cycle.
 *
 * Settings → Payments does not switch it on: installments do (the plan feature, the licence, IN14's "Offer installments at
 * the till"). A caller that sells on installments passes the kind as on, as online payments do for `paymate`.
 */

export const INSTALLMENT_TENDER = "installment";

/** The settings a sale on installments is made with: the kind switched on, no open drawer needed for the back office. */
export function withInstallmentTender(settings: ISettingsData, options: { backOffice?: boolean } = { backOffice: true }): ISettingsData {
  const tenders = normalizeTenderSettings(settings.tenders);
  const enabled = (tenders.enabled as string[]).includes(INSTALLMENT_TENDER) ? tenders.enabled : [...tenders.enabled, INSTALLMENT_TENDER];
  const withKind = { ...settings, tenders: { ...settings.tenders, ...tenders, enabled } } as ISettingsData;
  if (!options.backOffice) return withKind;
  return { ...withKind, pos: { ...(withKind.pos ?? {}), requireOpenRegister: false } } as ISettingsData;
}

/**
 * CG3 W3-T1 / W3-J2: the settings a till's sale is taken with when one of its tenders is `installment`: Settings → Payments with
 * the kind switched on (the open drawer stays required: the down payment is the till's); `settings` unchanged when no tender is.
 * The tender itself refuses what the plan feature, the licence and IN14 do not allow.
 */
export async function installmentTenderSettings(tenders: ReadonlyArray<{ kind?: unknown }> | null | undefined, settings?: ISettingsData): Promise<ISettingsData | undefined> {
  if (!(tenders ?? []).some((tender) => tender?.kind === INSTALLMENT_TENDER)) return settings;
  return withInstallmentTender(settings ?? (await getSettingsLean()), { backOffice: false });
}

/** What a till sale's `installment` tender carries (IN16): the plan, the first due day, the signature, a manager's PIN. */
export interface TillInstallmentMeta {
  planId: string;
  firstDueOn?: string | null;
  signatureFileId?: string | null;
  signedOnPaper?: boolean;
  /** A flagged check approved at the till by a colleague with `installments.approve` (their PIN). */
  approval?: { userId: string; pin: string } | null;
}

/** What the back office's down payment carries: the contract and the money taken (F1 step 6). */
export interface ActivationMeta {
  contractId: string;
  down: { amount: number; method: string; accountId: string; reference: string | null; paidOn: string; paidAt: string; idempotencyKey: string };
}
