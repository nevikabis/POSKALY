import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { EMPLOYEE_IMPORT_CHUNK_ROWS } from "@/lib/hr/employee-csv-columns";
import { importEmployeeRows } from "@/lib/hr/employee-import";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrOn } from "@/lib/hr/hr-switch";

const cells = z.array(z.string().max(2000)).max(40);

const ImportChunkSchema = z.object({
  fileName: z.string().trim().max(200).optional(),
  headers: cells.min(1),
  rows: z
    .array(z.object({ row: z.number().int().min(2), cells }))
    .min(1)
    .max(EMPLOYEE_IMPORT_CHUNK_ROWS),
  dryRun: z.boolean(),
});

/**
 * POST /api/hr/employees/import — one chunk of an employees CSV (P39,
 * lib/hr/employee-import.ts): the dialog sends every chunk with `dryRun`
 * first (nothing written) for the preview, then for real. Private columns
 * take `hr.view_private`, bank and tax columns `hr.view_pay`.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "hr.manage_employees",
    demo: "block-mutations",
    rateLimit: { action: "hr:employees:import", preset: "lenient" },
  },
  async ({ request, session }) => {
    await assertHrOn();
    const chunk = await validateBody(request, ImportChunkSchema);
    return successResponse(await importEmployeeRows(hrActorOf(request, session), chunk));
  },
);
