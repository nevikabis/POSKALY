import * as z from "zod";
import { EmployeeCreateSchema, type EmployeeCreateInput } from "@/lib/hr/employee-schemas";
import { EMPLOYMENT_TYPES, JOB_OPENING_STATUSES } from "@/lib/hr/hr-values";
import {
  CANDIDATE_EMAIL_MAX,
  CANDIDATE_NAME_MAX,
  CANDIDATE_NOTE_MAX,
  CANDIDATE_PHONE_MAX,
  CANDIDATE_SOURCE_MAX,
  INTERVIEW_CRITERIA_MAX,
  INTERVIEW_CRITERION_MAX,
  OPENING_DESCRIPTION_MAX,
  OPENING_TITLE_MAX,
  REJECT_REASON_MAX,
} from "@/lib/hr/recruitment-rules";

/**
 * What the recruitment routes take (docs/HRM2_PLAN.md §4.15): openings,
 * candidates, a move on the board, a note or an interview, a rejection and a
 * hire. A change to a candidate carries the `version` it was read at, so a
 * save over someone else's change is refused (409).
 */

const id = z.string().trim().min(1).max(64);
const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((value) => (value ? value : null));
const version = z.number().int().min(0);

export const OpeningSchema = z.object({
  title: z.string().trim().min(1, "Give the opening a title").max(OPENING_TITLE_MAX),
  locationId: id.nullish(),
  departmentId: id.nullish(),
  headcount: z.number().int().min(1).max(999).default(1),
  employmentType: z.enum(EMPLOYMENT_TYPES).default("full_time"),
  description: optionalText(OPENING_DESCRIPTION_MAX),
});
export type OpeningInput = z.input<typeof OpeningSchema>;

export const OpeningUpdateSchema = z
  .object({
    title: z.string().trim().min(1, "Give the opening a title").max(OPENING_TITLE_MAX),
    locationId: id.nullable(),
    departmentId: id.nullable(),
    headcount: z.number().int().min(1).max(999),
    employmentType: z.enum(EMPLOYMENT_TYPES),
    description: optionalText(OPENING_DESCRIPTION_MAX),
    status: z.enum(JOB_OPENING_STATUSES),
  })
  .partial()
  .refine((input) => Object.keys(input).length > 0, "Nothing to change");
export type OpeningUpdate = z.infer<typeof OpeningUpdateSchema>;

const candidateFields = {
  openingId: id.nullish(),
  name: z.string().trim().min(1, "Give the candidate's name").max(CANDIDATE_NAME_MAX),
  phone: optionalText(CANDIDATE_PHONE_MAX),
  email: z
    .string()
    .trim()
    .max(CANDIDATE_EMAIL_MAX)
    .nullish()
    .transform((value) => (value ? value : null))
    .refine((value) => value === null || z.email().safeParse(value).success, "Use an email address such as name@example.com"),
  source: optionalText(CANDIDATE_SOURCE_MAX),
  rating: z.number().int().min(1).max(5).nullish(),
};

export const CandidateCreateSchema = z.object({
  ...candidateFields,
  /** A stage of Settings → HR's list; the first step when left out. */
  stage: z.string().trim().min(1).max(60).optional(),
  /** Add them although the phone or email matches someone already kept (the screen asked first). */
  allowDuplicate: z.boolean().default(false),
});
export type CandidateCreateInput = z.input<typeof CandidateCreateSchema>;

export const CandidateUpdateSchema = z
  .object({ ...candidateFields, allowDuplicate: z.boolean().default(false), version })
  .partial({ openingId: true, name: true, phone: true, email: true, source: true, rating: true })
  .refine((input) => Object.keys(input).some((key) => key !== "version" && key !== "allowDuplicate"), "Nothing to change");
export type CandidateUpdateInput = z.input<typeof CandidateUpdateSchema>;

export const CANDIDATE_LIST_STATUSES = ["active", "hired", "rejected", "all"] as const;

export const CandidateListQuerySchema = z.object({
  openingId: id.optional(),
  status: z.enum(CANDIDATE_LIST_STATUSES).default("all"),
  q: z.string().trim().max(120).optional(),
});
export type CandidateListQuery = z.infer<typeof CandidateListQuerySchema>;

export const CandidateMoveSchema = z.object({ stage: z.string().trim().min(1).max(60), version });

export const CandidateEventSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("note"), note: z.string().trim().min(1, "Write the note").max(CANDIDATE_NOTE_MAX) }),
  z.object({
    kind: z.literal("interview"),
    note: optionalText(CANDIDATE_NOTE_MAX),
    /** An appraisal form whose criteria and scale were used, or none for criteria typed in. */
    formId: id.nullish(),
    scores: z.record(z.string().trim().min(1).max(INTERVIEW_CRITERION_MAX), z.number().int()).refine((scores) => Object.keys(scores).length <= INTERVIEW_CRITERIA_MAX, {
      message: `Score at most ${INTERVIEW_CRITERIA_MAX} criteria`,
    }),
  }),
]);
export type CandidateEventInput = z.infer<typeof CandidateEventSchema>;

export const CandidateRejectSchema = z.object({ reason: z.string().trim().min(1, "Say why").max(REJECT_REASON_MAX), version });

/** "Hire": the Add employee form, filled in from the candidate, and the candidate's version. */
export const CandidateHireSchema = EmployeeCreateSchema.extend({ version });
export type CandidateHireInput = EmployeeCreateInput & { version: number };
