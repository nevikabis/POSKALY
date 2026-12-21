/**
 * A journal's files (lib/accounting/journal-attachments.ts).
 *
 * GET  — the files kept with a journal the caller may see.
 * POST — keeps one more (`file` in a multipart body; `accounting.journal`).
 */

import { withApi } from "@/lib/api/handler";
import { ValidationError } from "@/lib/api/errors";
import { readFormBody } from "@/lib/api/form-body";
import { createdResponse, successResponse } from "@/lib/api/response";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { addJournalAttachment, listJournalAttachments } from "@/lib/accounting/journal-attachments";

export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "accounting.view", rateLimit: { action: "accounting:journal-attachments:list", preset: "lenient" } },
  async ({ params, session }) => successResponse({ attachments: await listJournalAttachments(params.id, accountingViewerOf(session.user)) }),
);

export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "accounting.journal", rateLimit: { action: "accounting:journal-attachments:upload", preset: "moderate" } },
  async ({ request, params, session }) => {
    const formData = await readFormBody(request);
    const file = formData.get("file");
    if (!(file instanceof File)) throw new ValidationError({ file: ["No file provided"] });
    const attachment = await addJournalAttachment(
      params.id,
      { bytes: Buffer.from(await file.arrayBuffer()), name: file.name, contentType: file.type || "application/octet-stream" },
      accountingActorOf(request, session),
    );
    return createdResponse({ attachment });
  },
);
