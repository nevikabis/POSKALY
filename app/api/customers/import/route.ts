import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { ApiError, AuthorizationError, ValidationError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { BodyTooLargeError, readCappedBody } from "@/lib/api/read-capped-body";
import { withRequestScope } from "@/lib/api/request-scope";
import { hasPermission } from "@/lib/access/permissions";
import { audit, createAuditContext } from "@/lib/audit";
import { customerActorOf } from "@/lib/customers/customer-actor";
import { resolveCreatedLocation } from "@/lib/customers/customers";
import {
  CustomerImportFileError,
  importCustomerRows,
  summarizeRows,
} from "@/lib/customers/customer-import";
import {
  CUSTOMER_IMPORT_CHUNK_ROWS,
  CUSTOMER_IMPORT_MAX_CELL_LENGTH,
  CUSTOMER_IMPORT_MAX_COLUMNS,
  normalizeImportTag,
} from "@/lib/customers/customer-import-format";

/** One chunk of a file: a few hundred rows, far under this. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

const cells = z.array(z.string().max(CUSTOMER_IMPORT_MAX_CELL_LENGTH)).max(CUSTOMER_IMPORT_MAX_COLUMNS);

const ImportChunkSchema = z.object({
  fileName: z.string().trim().max(200).optional(),
  headers: cells.min(1),
  rows: z
    .array(z.object({ row: z.number().int().min(2), cells }))
    .min(1)
    .max(CUSTOMER_IMPORT_CHUNK_ROWS),
  /** `consentAgreed`: the "they really agreed" tick (docs/CRM_PLAN.md P4); without it consent columns are left out. */
  options: z.object({ updateExisting: z.boolean(), tag: z.string(), consentAgreed: z.boolean().optional() }),
  dryRun: z.boolean(),
});

/**
 * POST /api/customers/import — one chunk of a customer file, read and judged
 * row by row (lib/customers/customer-import.ts). The dialog sends every chunk
 * with `dryRun` first (nothing written) for the preview, then for real.
 * Updating the customers a file matches is editing them: it also needs
 * `customers.edit`. Credit columns count only for `customers.manage_credit`.
 * A chunk that wrote anything leaves one audit row with what it did.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "customers.import",
    demo: "block-mutations",
    rateLimit: { action: "customers:import", preset: "lenient" },
  },
  async ({ request, session, permissions }) => {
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
    const tag = normalizeImportTag(body.options.tag);
    if (!tag) throw new ValidationError({ tag: ["Enter one tag, without commas"] });
    if (body.options.updateExisting && !hasPermission(permissions, "customers.edit")) {
      throw new AuthorizationError("Updating existing customers needs the permission to edit them");
    }

    const actor = customerActorOf(session.user);
    // New customers from a file are recorded at the importer's branch.
    const createdLocationId = body.dryRun ? null : await resolveCreatedLocation(actor.scope);
    let results;
    try {
      results = await withRequestScope(() =>
        importCustomerRows({
          headers: body.headers,
          rows: body.rows,
          options: { updateExisting: body.options.updateExisting, tag, consentAgreed: body.options.consentAgreed === true },
          dryRun: body.dryRun,
          author: actor,
          canSetCredit: actor.canManageCredit,
          createdLocationId: createdLocationId ? String(createdLocationId) : null,
        }),
      );
    } catch (error) {
      if (error instanceof CustomerImportFileError) {
        const refusal = new ValidationError(error.reason.code);
        refusal.details = { reason: error.reason };
        throw refusal;
      }
      throw error;
    }
    const summary = summarizeRows(results);
    const { create, update } = summary.counts;
    if (!body.dryRun && create + update > 0) {
      const first = body.rows[0]!.row;
      const last = body.rows.at(-1)!.row;
      await audit(createAuditContext(request, session), {
        action: "IMPORT",
        resource: "customer",
        changes: {
          summary: `Imported customers from "${body.fileName || "a file"}" (rows ${first}–${last}): ${create} created, ${update} updated, ${summary.counts.skip} skipped, ${summary.counts.error} failed`,
        },
        metadata: {
          tag,
          updateExisting: body.options.updateExisting,
          ...(body.options.consentAgreed ? { consentAgreed: true } : {}),
          counts: summary.counts,
        },
      });
    }
    return successResponse(summary);
  },
);
