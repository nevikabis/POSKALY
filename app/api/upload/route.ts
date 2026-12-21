import { NextResponse } from "next/server";
import { withApi } from "@/lib/api/handler";
import { isInternalError, publicErrorMessage } from "@/lib/api/errors";
import { auditDelete, createAuditContext } from "@/lib/audit";
import { getStorageConfig, getStorageService } from "@/lib/storage";
import { isPublicMediaKey } from "@/lib/storage/private-prefixes";
import { MEDIA_DELETE_PERMISSIONS, MEDIA_UPLOAD_PERMISSIONS } from "@/lib/storage/media-access";
import { uploadMediaFile, type UploadedMediaRecord } from "@/lib/media-upload/upload-file";
import {
  maxFilesPerUpload,
  readUploadForm,
  uploadBodyLimit,
  UploadTooLargeError,
} from "@/lib/media-upload/upload-policy";

/**
 * POST /api/upload — files through the server, as `files` (several) or
 * `file` (one) in a multipart body. The browser tries a presigned direct
 * upload first (`/api/upload/presigned`) and falls back to this when the
 * bucket is not reachable from the browser or the file is an SVG.
 *
 * Answers per file: what was stored and, for the rest, why not — one bad
 * file does not fail the batch.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: MEDIA_UPLOAD_PERMISSIONS,
    permissionMode: "any",
    rateLimit: { action: "upload:create", preset: "moderate" },
  },
  async ({ request, session }) => {
    const config = await getStorageConfig();

    let formData: FormData;
    try {
      formData = await readUploadForm(request, uploadBodyLimit(config));
    } catch (error) {
      if (error instanceof UploadTooLargeError) {
        return NextResponse.json({ success: false, message: error.message }, { status: 413 });
      }
      throw error;
    }

    // An SVG is never kept as sent here: it is sanitized and stored as the PNG
    // drawn from it (lib/media-upload/upload-file.ts). A logo or an icon keeps
    // its sanitized vector through its own route, POST /api/upload/vector.
    const files = formData.getAll("files") as File[];
    const singleFile = formData.get("file") as File | null;
    const allFiles = singleFile ? [singleFile, ...files] : files;

    if (!allFiles || allFiles.length === 0) {
      return NextResponse.json({ success: false, message: "No files provided" }, { status: 400 });
    }

    const maxFiles = maxFilesPerUpload();
    if (allFiles.length > maxFiles) {
      return NextResponse.json(
        { success: false, message: `Upload at most ${maxFiles} files at a time` },
        { status: 400 },
      );
    }

    const storage = await getStorageService();
    const uploaded: UploadedMediaRecord[] = [];
    const errors: string[] = [];

    for (const file of allFiles) {
      if (!(file instanceof File)) continue;
      try {
        uploaded.push(
          await uploadMediaFile(file, {
            config,
            storage,
            uploadedBy: session.user.id,
            signal: request.signal,
          }),
        );
      } catch (error) {
        if (error instanceof Error && isInternalError(error)) {
          console.error(`Upload of "${file.name}" failed:`, error);
        }
        errors.push(`${file.name}: ${publicErrorMessage(error, "Upload failed")}`);
      }
    }

    if (uploaded.length === 0) {
      return NextResponse.json(
        { success: false, message: "No valid files were uploaded", errors },
        { status: 400 },
      );
    }

    return NextResponse.json({
      success: true,
      data: uploaded,
      message: `${uploaded.length} file(s) uploaded successfully`,
      provider: config.provider,
      errors: errors.length > 0 ? errors : undefined,
    });
  },
);

/**
 * DELETE /api/upload?key=<object key> — remove a media-library file. Only
 * keys under the public upload prefix: private documents have their own
 * routes, and nothing outside the prefix is this app's to delete.
 */
export const DELETE = withApi(
  {
    auth: "user",
    permission: MEDIA_DELETE_PERMISSIONS,
    demo: "block-mutations",
    rateLimit: { action: "upload:delete", preset: "moderate" },
  },
  async ({ request, session }) => {
    const { searchParams } = new URL(request.url);
    const key = searchParams.get("key") || searchParams.get("filename");
    if (!key) {
      return NextResponse.json(
        { success: false, message: "File key or filename is required" },
        { status: 400 },
      );
    }

    const config = await getStorageConfig();
    if (!isPublicMediaKey(key, config.pathPrefix || "")) {
      return NextResponse.json(
        { success: false, message: "Only files in the media library can be deleted here" },
        { status: 400 },
      );
    }

    const storage = await getStorageService();
    const result = await storage.deleteFile(key);
    await auditDelete(createAuditContext(request, session), "media", key, { key }, key.split("/").pop());

    return NextResponse.json({ success: true, data: result, message: "File deleted successfully" });
  },
);
