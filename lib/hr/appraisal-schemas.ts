import * as z from "zod";
import {
  APPRAISAL_COMMENT_MAX,
  APPRAISAL_CRITERIA_MAX,
  APPRAISAL_NAME_MAX,
  CRITERION_DESCRIPTION_MAX,
  CRITERION_NAME_MAX,
  WEIGHT_TOTAL,
} from "@/lib/hr/appraisal-rules";
import { TRAINING_MONTHS_MAX, TRAINING_NAME_MAX, TRAINING_NOTE_MAX } from "@/lib/hr/training-rules";

/**
 * Request shapes of appraisals and training (docs/HRM2_PLAN.md §4.13,
 * §4.14): forms, rounds, the steps of one appraisal, trainings and the
 * records of who did them (lib/hr/appraisals.ts, lib/hr/trainings.ts).
 * Client-safe.
 */

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const version = z.number().int().min(0);

/** Who a round or a training is for: everyone, or some departments, job titles, roles or people. */
export const HrGroupSchema = z.object({
  everyone: z.boolean(),
  departmentIds: z.array(recordId).max(200).optional(),
  jobTitles: z.array(z.string().trim().min(1).max(120)).max(200).optional(),
  roleIds: z.array(recordId).max(200).optional(),
  employeeIds: z.array(recordId).max(2000).optional(),
});

export const AppraisalCriterionSchema = z.object({
  name: z.string().trim().min(1, "Name the criterion").max(CRITERION_NAME_MAX),
  weight: z.number().finite().gt(0, "Give it a weight").max(WEIGHT_TOTAL),
  description: z.string().trim().max(CRITERION_DESCRIPTION_MAX).optional(),
});

export const AppraisalFormSchema = z.object({
  name: z.string().trim().min(1, "Name the form").max(APPRAISAL_NAME_MAX),
  criteria: z.array(AppraisalCriterionSchema).min(1, "Add a criterion").max(APPRAISAL_CRITERIA_MAX),
  scaleMax: z.number().int().min(2).max(10).default(5),
  isActive: z.boolean().default(true),
});
export const AppraisalFormUpdateSchema = AppraisalFormSchema.partial();
export type AppraisalFormInput = z.input<typeof AppraisalFormSchema>;
export type AppraisalFormUpdate = z.infer<typeof AppraisalFormUpdateSchema>;

export const AppraisalCycleSchema = z.object({
  name: z.string().trim().min(1, "Name the round").max(APPRAISAL_NAME_MAX),
  formId: recordId,
  fromDay: day,
  toDay: day,
  dueDay: day.nullish(),
  selfReview: z.boolean().default(true),
  appliesTo: HrGroupSchema.default({ everyone: true }),
});
export const AppraisalCycleUpdateSchema = AppraisalCycleSchema.partial();
export type AppraisalCycleInput = z.input<typeof AppraisalCycleSchema>;
export type AppraisalCycleUpdate = z.infer<typeof AppraisalCycleUpdateSchema>;

/** What a round does next: open it (one appraisal each), or close it. */
export const AppraisalCycleActionSchema = z.object({ action: z.enum(["open", "close"]) });

const scores = z.record(z.string().min(1).max(CRITERION_NAME_MAX), z.number().int().min(1).max(10));
const comment = z.string().trim().max(APPRAISAL_COMMENT_MAX).optional();

/** A step of one appraisal taken from HR → Performance or the HR file. */
export const AppraisalStepSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("skipSelf"), version }),
  z.object({ action: z.literal("save"), scores, comment, version }),
  z.object({ action: z.literal("submit"), scores, comment, version }),
  z.object({ action: z.literal("share"), version }),
  z.object({ action: z.literal("return"), version }),
  z.object({ action: z.literal("reviewer"), reviewerEmployeeId: recordId.nullable(), version }),
]);
export type AppraisalStepInput = z.infer<typeof AppraisalStepSchema>;

/** A step of one's own appraisal, from My work: one's own review, or "I have read it". */
export const MyAppraisalStepSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("self"), scores, comment, version }),
  z.object({ action: z.literal("acknowledge"), version }),
]);
export type MyAppraisalStepInput = z.infer<typeof MyAppraisalStepSchema>;

export const AppraisalListQuerySchema = z.object({
  cycleId: recordId.optional(),
  /** `reviewer`: the appraisals the viewer reviews. */
  mine: z.enum(["reviewer"]).optional(),
});

export const TrainingSchema = z.object({
  name: z.string().trim().min(1, "Name the training").max(TRAINING_NAME_MAX),
  validMonths: z.number().int().min(1).max(TRAINING_MONTHS_MAX).nullable().default(null),
  requiredFor: HrGroupSchema.default({ everyone: false }),
  isActive: z.boolean().default(true),
});
export const TrainingUpdateSchema = TrainingSchema.partial();
export type TrainingInput = z.input<typeof TrainingSchema>;
export type TrainingUpdate = z.infer<typeof TrainingUpdateSchema>;

/** A training someone did; the expiry is worked out from the training unless given. */
export const TrainingRecordSchema = z.object({
  trainingId: recordId,
  doneOn: day,
  expiresOn: day.nullish(),
  note: z.string().trim().max(TRAINING_NOTE_MAX).nullish(),
});
export type TrainingRecordInput = z.infer<typeof TrainingRecordSchema>;
