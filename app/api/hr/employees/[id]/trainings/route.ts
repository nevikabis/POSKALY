import { withApi } from "@/lib/api/handler";
import { ValidationError } from "@/lib/api/errors";
import { readFormBody } from "@/lib/api/form-body";
import { createdResponse, successResponse } from "@/lib/api/response";
import { TrainingRecordSchema } from "@/lib/hr/appraisal-schemas";
import { hrActorOf } from "@/lib/hr/hr-actor";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";
import { addTrainingRecord, employeeTrainingRecords } from "@/lib/hr/trainings";

type Params = { id: string };

/**
 * An HR file's training (docs/HRM2_PLAN.md §4.14).
 *
 * GET  — the trainings they must have and where they stand, and every record (`hr.view`).
 * POST — a training they did: `trainingId`, `doneOn`, optional `expiresOn`
 *        and `note`, and an optional certificate `file` kept in private
 *        storage as a `training` document, in a multipart body
 *        (`hr.manage_training`).
 */
export const GET = withApi<Params>({ auth: "user", permission: "hr.view" }, async ({ request, session, params }) => {
  await assertHrOn();
  await assertHrFeature("training");
  return successResponse(await employeeTrainingRecords(hrActorOf(request, session), params.id));
});

export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "hr.manage_training",
    demo: "allow",
    rateLimit: { action: "hr:employees:trainings:add", preset: "moderate" },
  },
  async ({ request, session, params }) => {
    await assertHrOn();
    await assertHrFeature("training");
    const form = await readFormBody(request);
    const parsed = TrainingRecordSchema.safeParse({
      trainingId: form.get("trainingId"),
      doneOn: form.get("doneOn"),
      expiresOn: form.get("expiresOn") || null,
      note: form.get("note") || null,
    });
    if (!parsed.success) {
      throw new ValidationError(Object.fromEntries(parsed.error.issues.map((issue) => [issue.path.join(".") || "form", [issue.message]])));
    }
    const file = form.get("file");
    const certificate =
      file instanceof File && file.size > 0 ? { bytes: Buffer.from(await file.arrayBuffer()), name: file.name, contentType: file.type || "application/octet-stream" } : null;
    return createdResponse({ record: await addTrainingRecord(hrActorOf(request, session), params.id, parsed.data, certificate) });
  },
);
