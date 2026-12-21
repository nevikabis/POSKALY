import { getDb } from "@/lib/pg/client";
import { jobSettings } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import type { JobActor } from "./job-actor";
import { money4, type ServiceLevels } from "./job-rules";

/**
 * CG3 W3-T5 (SV22; G8.5): the defaults every job starts from: service level hours per priority, how long a quote is valid, the
 * check fee when a customer declines, whether the customer may approve online, whether hand over asks for a signature, the
 * default warranty on the work, the terms on the intake slip and its QR. One row per business, made on the first save; until
 * then the defaults below answer.
 */
export interface JobSettingsView extends ServiceLevels {
  quoteValidDays: number;
  checkFee: number;
  onlineApproval: boolean;
  askSignature: boolean;
  defaultWarrantyDays: number;
  terms: string | null;
  printQr: boolean;
}

export const JOB_SETTINGS_DEFAULTS: JobSettingsView = {
  normalHours: 48,
  highHours: 24,
  urgentHours: 8,
  quoteValidDays: 7,
  checkFee: 0,
  onlineApproval: true,
  askSignature: false,
  defaultWarrantyDays: 0,
  terms: null,
  printQr: true,
};

export const WARRANTY_CHOICES = [0, 30, 90, 180] as const;

export async function readJobSettings(executor: Executor = getDb()): Promise<JobSettingsView> {
  const [row] = await executor.select().from(jobSettings).limit(1);
  if (!row) return { ...JOB_SETTINGS_DEFAULTS };
  return {
    normalHours: row.normalHours,
    highHours: row.highHours,
    urgentHours: row.urgentHours,
    quoteValidDays: row.quoteValidDays,
    checkFee: row.checkFee,
    onlineApproval: row.onlineApproval,
    askSignature: row.askSignature,
    defaultWarrantyDays: row.defaultWarrantyDays,
    terms: row.terms ?? null,
    printQr: row.printQr,
  };
}

function hours(value: unknown, field: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 2160) throw new ValidationError({ [field]: ["Hours from 1 to 2160"] });
  return n;
}

export async function updateJobSettings(input: Partial<JobSettingsView>, actor: JobActor): Promise<JobSettingsView> {
  const before = await readJobSettings();
  const next: JobSettingsView = { ...before };
  if (input.normalHours !== undefined) next.normalHours = hours(input.normalHours, "normalHours");
  if (input.highHours !== undefined) next.highHours = hours(input.highHours, "highHours");
  if (input.urgentHours !== undefined) next.urgentHours = hours(input.urgentHours, "urgentHours");
  if (input.quoteValidDays !== undefined) {
    const days = Number(input.quoteValidDays);
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new ValidationError({ quoteValidDays: ["Days from 1 to 365"] });
    next.quoteValidDays = days;
  }
  if (input.checkFee !== undefined) {
    const fee = Number(input.checkFee);
    if (!Number.isFinite(fee) || fee < 0) throw new ValidationError({ checkFee: ["An amount of at least 0"] });
    next.checkFee = money4(fee);
  }
  if (input.onlineApproval !== undefined) next.onlineApproval = !!input.onlineApproval;
  if (input.askSignature !== undefined) next.askSignature = !!input.askSignature;
  if (input.printQr !== undefined) next.printQr = !!input.printQr;
  if (input.defaultWarrantyDays !== undefined) {
    const days = Number(input.defaultWarrantyDays);
    if (!Number.isInteger(days) || days < 0 || days > 3650) throw new ValidationError({ defaultWarrantyDays: ["Days from 0 to 3650"] });
    next.defaultWarrantyDays = days;
  }
  if (input.terms !== undefined) {
    const terms = String(input.terms ?? "").trim();
    if (terms.length > 4000) throw new ValidationError({ terms: ["At most 4000 characters"] });
    next.terms = terms || null;
  }
  await withTransaction("service-job.settings", async (tx) => {
    await tx
      .insert(jobSettings)
      .values({ ...next, _id: "job-settings" })
      .onConflictDoUpdate({ target: [jobSettings._id], set: { ...next, updatedAt: new Date() } });
    await audit(
      actor.audit,
      { action: "UPDATE", resource: "serviceJobSettings" as never, resourceId: "job-settings", resourceName: "Job settings", changes: { before, after: next } as never },
      { tx },
    );
  });
  return next;
}
