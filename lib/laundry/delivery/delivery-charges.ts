import { and, eq, ne, sql } from "drizzle-orm";
import { jobLines, laundryErrands, laundryJobProfiles, serviceJobs } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import type { JobActor } from "../../service-jobs/job-actor";
import { totalsOf } from "../../service-jobs/job-rules";
import { readLaundrySettings } from "../laundry-settings";
import { jobDeliveryCharge } from "./delivery-rules";

/**
 * BT Wave 2 Lane L2 (D-783): the job's pickup and delivery charge as one labour line (Settings → Laundry "the charge line's
 * text"), kept in step the way the minimum order's top-up is (garments.ts `syncMinimumLine` calls this first, on every
 * intake, void, profile change, and on every errand made, changed or cancelled): added, repriced or taken off. The charge is
 * the errands not cancelled, added up; nothing once the job's garments reach the shop's free-over amount. The garments'
 * total is the job's lines less this line and the minimum's top-up; the minimum then tops up the garments alone, so a
 * delivery charge never counts toward it. Nothing changes once the job has its hand-over sale.
 *
 * Answers the charge line's id now (null: none) for the caller's profile.
 */
export async function syncDeliveryLineInTx(
  tx: Tx,
  job: typeof serviceJobs.$inferSelect,
  profile: typeof laundryJobProfiles.$inferSelect,
  actor: JobActor,
): Promise<string | null> {
  if (job.balanceSaleId || job.stage === "collected" || job.stage === "cancelled") return profile.deliveryLineId ?? null;
  const lines = await tx.select().from(jobLines).where(eq(jobLines.jobId, job._id));
  const garmentLines = lines.filter((line) => line._id !== profile.deliveryLineId && line._id !== profile.minimumLineId);
  const errands = await tx.select({ charge: laundryErrands.charge }).from(laundryErrands).where(and(eq(laundryErrands.jobId, job._id), ne(laundryErrands.status, "cancelled")));
  const settings = await readLaundrySettings(tx);
  const charge = jobDeliveryCharge(errands.map((row) => Number(row.charge)), totalsOf(garmentLines).total, settings.freeDeliveryOver);
  const current = profile.deliveryLineId ? lines.find((line) => line._id === profile.deliveryLineId) : undefined;
  if (charge > 0) {
    if (current) {
      if (Number(current.unitPrice) !== charge || Number(current.qty) !== 1) await tx.update(jobLines).set({ unitPrice: charge, qty: 1, updatedAt: new Date() }).where(eq(jobLines._id, current._id));
      return current._id;
    }
    const [{ next }] = await tx.select({ next: sql<number>`coalesce(max(${jobLines.position}), -1) + 1` }).from(jobLines).where(eq(jobLines.jobId, job._id));
    const [line] = await tx
      .insert(jobLines)
      .values({ jobId: job._id, kind: "labour", productId: null, variantId: null, label: settings.deliveryLabel, qty: 1, unitPrice: charge, position: Number(next), afterApproval: job.approvedTotal !== null, addedBy: actor.operator.id })
      .returning({ id: jobLines._id });
    await tx.update(laundryJobProfiles).set({ deliveryLineId: line!.id, updatedAt: new Date() }).where(eq(laundryJobProfiles._id, profile._id));
    return line!.id;
  }
  if (current) {
    // Job lines are taken off, not voided (job-work.ts removeJobLine): the charge line is one of them.
    await tx.delete(jobLines).where(eq(jobLines._id, current._id));
  }
  if (profile.deliveryLineId) await tx.update(laundryJobProfiles).set({ deliveryLineId: null, updatedAt: new Date() }).where(eq(laundryJobProfiles._id, profile._id));
  return null;
}
