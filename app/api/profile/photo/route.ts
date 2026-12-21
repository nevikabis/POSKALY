import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { auditUpdate, createAuditContext } from "@/lib/audit";
import {
  PROFILE_PHOTO_MAX_SIZE_MB,
  readLibraryImage,
  removeOwnProfilePhoto,
  setOwnProfilePhoto,
} from "@/lib/account/profile-photo";
import { readUploadForm, UploadTooLargeError } from "@/lib/media-upload/upload-policy";

/** Room for the multipart envelope around the largest photo accepted. */
const BODY_LIMIT = PROFILE_PHOTO_MAX_SIZE_MB * 1024 * 1024 + 64 * 1024;

/**
 * POST /api/profile/photo — the signed-in person's own profile photo, as
 * `file` in a multipart body, or `{ key }` of a media-library image in JSON
 * (re-encoded the same way). Like PATCH /api/profile it needs no permission
 * (it changes only the caller), so a cashier without media access can set
 * theirs. DELETE takes the photo off.
 */
export const POST = withApi(
  {
    auth: "user",
    demo: "block-mutations",
    rateLimit: { action: "profile:photo", preset: "moderate" },
  },
  async ({ request, session }) => {
    // "Select existing": `{ key }` of a media-library image, in JSON.
    if (request.headers.get("content-type")?.includes("application/json")) {
      const body = (await request.json().catch(() => null)) as { key?: unknown } | null;
      if (typeof body?.key !== "string" || !body.key) {
        return NextResponse.json({ success: false, message: "Choose an image" }, { status: 400 });
      }
      const change = await setOwnProfilePhoto(session.user.id, await readLibraryImage(body.key));
      await auditUpdate(
        createAuditContext(request, session),
        "user",
        session.user.id,
        { image: change.before },
        { image: change.after },
        session.user.email,
      );
      return successResponse({ image: change.after });
    }

    let formData: FormData;
    try {
      formData = await readUploadForm(request, BODY_LIMIT);
    } catch (error) {
      if (error instanceof UploadTooLargeError) {
        return NextResponse.json(
          { success: false, message: `That image is larger than ${PROFILE_PHOTO_MAX_SIZE_MB} MB` },
          { status: 413 },
        );
      }
      throw error;
    }
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json({ success: false, message: "Choose an image" }, { status: 400 });
    }

    const change = await setOwnProfilePhoto(session.user.id, {
      bytes: Buffer.from(await file.arrayBuffer()),
      contentType: file.type,
    });
    await auditUpdate(
      createAuditContext(request, session),
      "user",
      session.user.id,
      { image: change.before },
      { image: change.after },
      session.user.email,
    );
    return successResponse({ image: change.after });
  },
);

export const DELETE = withApi(
  {
    auth: "user",
    demo: "block-mutations",
    rateLimit: { action: "profile:photo", preset: "moderate" },
  },
  async ({ request, session }) => {
    const change = await removeOwnProfilePhoto(session.user.id);
    if (change.before) {
      await auditUpdate(
        createAuditContext(request, session),
        "user",
        session.user.id,
        { image: change.before },
        { image: null },
        session.user.email,
      );
    }
    return successResponse({ image: null });
  },
);
