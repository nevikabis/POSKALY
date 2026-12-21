import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { serviceJobs } from "@/lib/pg/schema";
import { lookupWarranty, openWarrantyClaim, type WarrantyLookupLine } from "@/lib/warranty/warranty-claims";
import { inventoryActorOf, type JobActor } from "./job-actor";
import { intakeJob, type IntakeJobInput } from "./job-store";
import { readJobCardFor, type JobCardView } from "./job-read";

/**
 * CG3 W3-T5 (G2.8; SV15 "Find a sold item", "Warranty" card): looking up a sold unit by serial, IMEI or sale number to fill the
 * intake (the product, the sale, the warranty), and opening today's warranty claim together with the job when the person asks.
 * Both use the warranty claims' own services (`core/warranty`); nothing about claims is rebuilt here.
 */

/** A serial or IMEI is mostly digits or letters without a sale prefix; a sale number carries its prefix and a dash. */
export async function findSoldItems(query: string, actor: JobActor): Promise<WarrantyLookupLine[]> {
  const q = query.trim();
  if (q.length < 3) return [];
  const viewer = inventoryActorOf(actor);
  const bySerial = await lookupWarranty({ serial: q }, viewer).catch(() => [] as WarrantyLookupLine[]);
  if (bySerial.length > 0) return bySerial;
  return lookupWarranty({ saleNumber: q }, viewer).catch(() => [] as WarrantyLookupLine[]);
}

export interface IntakeWithClaimInput extends IntakeJobInput {
  /** The sold unit found, when the job is for an item bought here. */
  sold?: { saleId: string; saleLineId: string; productId: string; variantId?: string | null; serial?: string | null } | null;
  /** The "Open a warranty claim" switch: the claim is opened with the job and linked to it. */
  openWarrantyClaim?: boolean;
}

export async function intakeJobWithWarranty(input: IntakeWithClaimInput, actor: JobActor): Promise<{ job: JobCardView; replayed: boolean }> {
  const base: IntakeJobInput = {
    ...input,
    ...(input.sold ? { originSaleId: input.sold.saleId, productId: input.sold.productId, serial: input.serial ?? input.sold.serial ?? null } : {}),
  };
  const made = await intakeJob(base, actor);
  if (made.replayed || !input.openWarrantyClaim || !input.sold) return made;
  const claim = await openWarrantyClaim(
    {
      saleId: input.sold.saleId,
      saleLineId: input.sold.saleLineId,
      serial: input.sold.serial ?? input.serial ?? null,
      locationId: input.locationId,
      customerId: input.customerId,
      fault: input.complaint,
      condition: input.condition ?? null,
      requestKey: `job:${made.job.id}`,
    },
    inventoryActorOf(actor),
  );
  await getDb().update(serviceJobs).set({ warrantyClaimId: claim.id }).where(eq(serviceJobs._id, made.job.id));
  return { job: await readJobCardFor(made.job.id, actor.scope), replayed: false };
}
