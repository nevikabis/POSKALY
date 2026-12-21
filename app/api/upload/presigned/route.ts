import { NextResponse } from "next/server";
import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { validateBody } from "@/lib/api/validate";
import { getStorageConfig, getStorageService, validateUpload } from "@/lib/storage";
import { isSafeUploadDirectory } from "@/lib/storage/key";
import { cleanContentType, isVectorImageType } from "@/lib/storage/content-type";
import { MEDIA_UPLOAD_PERMISSIONS } from "@/lib/storage/media-access";

const PresignedUploadSchema = z.object({
  fileName: z.string().min(1).max(512),
  contentType: z.string().min(1).max(200),
  fileSize: z.number().finite().positive(),
  customPath: z.string().max(200).optional(),
});

/**
 * POST /api/upload/presigned — a short-lived PUT URL so the browser sends
 * the bytes straight to the bucket, which is how a 500 MB video gets past a
 * server that reads request bodies into memory. The bucket must allow the
 * app's origin in its CORS rules; when the PUT fails, the browser falls back
 * to `/api/upload`.
 *
 * An SVG never goes direct: the server rasterises it (or keeps it, for the
 * logo) because a stored SVG can carry script.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: MEDIA_UPLOAD_PERMISSIONS,
    permissionMode: "any",
    rateLimit: { action: "upload:create", preset: "moderate" },
  },
  async ({ request, session }) => {
    const { fileName, contentType, fileSize, customPath } = await validateBody(
      request,
      PresignedUploadSchema,
    );

    if (customPath !== undefined && !isSafeUploadDirectory(customPath)) {
      return NextResponse.json(
        {
          success: false,
          message:
            'customPath must be a folder path of letters, digits, "-" or "_" ending with "/" (e.g. "avatars/")',
        },
        { status: 400 },
      );
    }

    const config = await getStorageConfig();

    // Refuse a declared list (`image/png,image/svg+xml`) outright, before the
    // vector check would send it on to the server path.
    if (!cleanContentType(contentType)) {
      const { error } = validateUpload(config, fileSize, contentType);
      return NextResponse.json({ success: false, message: error }, { status: 400 });
    }

    if (isVectorImageType(contentType)) {
      return NextResponse.json({ success: true, supportsDirectUpload: false, data: null });
    }

    const validation = validateUpload(config, fileSize, contentType);
    if (!validation.valid || !validation.contentType) {
      return NextResponse.json({ success: false, message: validation.error }, { status: 400 });
    }
    // The cleaned type is the one signed into the URL, so the PUT has to send
    // exactly it and the bucket serves nothing else.
    const storedType = validation.contentType;

    const storage = await getStorageService();
    const result = await storage.getPresignedUploadUrl({
      fileName,
      contentType: storedType,
      fileSize,
      customPath,
      metadata: { uploadedBy: session.user.id, originalName: fileName },
    });

    return NextResponse.json({
      success: true,
      supportsDirectUpload: true,
      data: {
        uploadUrl: result.uploadUrl,
        publicUrl: result.publicUrl,
        key: result.key,
        filename: fileName,
        contentType: storedType,
        expiresIn: result.expiresIn,
        provider: config.provider,
      },
    });
  },
);
