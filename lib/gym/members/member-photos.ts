import { eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { gymMembers } from "@/lib/pg/schema";
import { NotFoundError } from "../../api/errors";
import { actorId, failIf, idOrNotFound, requireAny, type GymViewer } from "../gym-access";

/**
 * BT Wave 3 G3 (D-786, 09 "Member attendance and gate"): a member's photo taken with the desk's camera or uploaded there. The
 * picture goes up through the files upload path (the web's `uploadFile`: the bucket's signed PUT, then completed), and the
 * member record keeps the stored image's permanent address in its photo (`gym_members.photo_url`, the address products keep
 * for their image), so the desk's decision card and the gate's answer show it (`GatePerson.photoUrl`). An upload still
 * pending, another member's pending upload, a document, or a file of another business is refused (`fileAccess`: 404).
 *
 * Written with `gym.gate` (the desk) or `gym.members` (the record); a customer who is not a member is 404.
 */
export const WRITE_PHOTO = ["gym.gate", "gym.members"] as const;

export async function setMemberPhoto(customerId: string, input: { fileId?: string | null; photoUrl?: string | null }, viewer: GymViewer): Promise<{ customerId: string; photoUrl: string | null }> {
  requireAny(viewer, WRITE_PHOTO);
  const id = idOrNotFound(customerId, "Customer");
  // BT port wave 6: posmic checks a stored file of the business (`fileAccess`); Posify has no file registry, so the desk
  // sends the uploaded image's address. Only an http(s) image address is kept.
  const photoUrl = input.photoUrl?.trim() || null;
  if (photoUrl && !/^https?:\/\//i.test(photoUrl) && !photoUrl.startsWith("/")) failIf({ photoUrl: ["A photo (JPEG, PNG or WebP)"] });
  const rows = await db.update(gymMembers).set({ photoUrl, updatedAt: new Date() }).where(eq(gymMembers.customerId, id)).returning({ id: gymMembers._id });
  if (!rows.length) throw new NotFoundError("Member");
  return { customerId: id, photoUrl };
}
