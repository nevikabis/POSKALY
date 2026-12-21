import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { ApiError, ValidationError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { BodyTooLargeError, readCappedBody } from "@/lib/api/read-capped-body";
import { withRequestScope } from "@/lib/api/request-scope";
import { audit, createAuditContext } from "@/lib/audit";
import { getDemoModeMutationResponse } from "@/lib/demo-mode";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { importOpeningDueRows } from "@/lib/accounting/opening-due-import";
import {
  OPENING_DUE_IMPORT_CHUNK_ROWS,
  OPENING_DUE_IMPORT_MAX_CELL_LENGTH,
  OPENING_DUE_IMPORT_MAX_COLUMNS,
} from "@/lib/accounting/opening-due-import-format";

/** One chunk of a file: a hundred rows, far under this. */
const MAX_BODY_BYTES = 2 * 1024 * 1024;

const cells = z.array(z.string().max(OPENING_DUE_IMPORT_MAX_CELL_LENGTH)).max(OPENING_DUE_IMPORT_MAX_COLUMNS);

const ImportChunkSchema = z.object({
  partyType: z.enum(["customer", "supplier"]),
  fileName: z.string().trim().max(200).optional(),
  headers: cells.min(1),
  rows: z
    .array(z.object({ row: z.number().int().min(2), cells }))
    .min(1)
    .max(OPENING_DUE_IMPORT_CHUNK_ROWS),
  options: z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), locationId: z.string().regex(/^[0-9a-f]{24}$/i) }),
  importKey: z.string().regex(/^[A-Za-z0-9_.:-]{8,80}$/),
  dryRun: z.boolean(),
});

/**
 * POST /api/accounting/opening-dues/import — one chunk of an opening dues file
 * (customers' or suppliers'), read and judged row by row
 * (lib/accounting/opening-due-import.ts). The dialog sends every chunk with
 * `dryRun` first (nothing written) for the preview, then for real; a row is
 * keyed by the run's `importKey` and its row number, so a chunk sent twice
 * writes nothing twice. A chunk that wrote anything leaves one audit row.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "accounting.journal",
    // The preview writes nothing: a demo shows it; the import itself is refused below.
    demo: "allow",
    rateLimit: { action: "accounting:opening-dues:import", preset: "lenient" },
  },
  async ({ request, session }) => {
    let raw: unknown;
    try {
      raw = JSON.parse((await readCappedBody(request, MAX_BODY_BYTES)).toString("utf8"));
    } catch (error) {
      if (error instanceof BodyTooLargeError) throw new ApiError("This part of the file is too large.", 413);
      throw new ValidationError("Invalid JSON in request body");
    }
    const parsed = ImportChunkSchema.safeParse(raw);
    if (!parsed.success) throw new ValidationError("This part of the file could not be read.");
    const body = parsed.data;
    if (!body.dryRun) {
      const demoBlock = getDemoModeMutationResponse();
      if (demoBlock) return demoBlock;
    }
    const actor = accountingActorOf(request, session);
    const result = await withRequestScope(() =>
      importOpeningDueRows(
        { partyType: body.partyType, headers: body.headers, rows: body.rows, options: body.options, importKey: body.importKey, dryRun: body.dryRun },
        actor,
      ),
    );
    if (!body.dryRun && result.counts.create > 0) {
      await audit(createAuditContext(request, session), {
        action: "IMPORT",
        resource: "openingDue",
        changes: {
          summary: `Imported ${body.partyType} opening dues from "${body.fileName || "a file"}" (rows ${body.rows[0]!.row}–${body.rows.at(-1)!.row}): ${result.counts.create} entered, ${result.counts.error} with errors, ${result.amount} in all`,
        },
        metadata: { importKey: body.importKey, counts: result.counts },
      });
    }
    return successResponse(result);
  },
);
