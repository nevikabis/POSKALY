import * as z from "zod";
import { AUDIT_ACTIONS, AUDIT_RESOURCES } from "@/config/audit.config";

/**
 * The Activity Log's query string, for the page and `/api/activity-log` alike.
 *
 * Runtime-free (zod only), so the list's toolbar can share it. The page parses
 * it with `parsePageQuery` and the API with `validateQuery`; both read the same
 * string the same way.
 */

/** A bare list opens on this many days. Every query is bounded by `createdAt`. */
export const ACTIVITY_LOG_DEFAULT_WINDOW_DAYS = 30;

const OBJECT_ID = /^[0-9a-f]{24}$/i;

/**
 * A filter value the toolbar can clear. The select sends "all" for "no filter",
 * and an "all" that reached an enum would fail it and take every other param
 * down with it.
 */
const clearable = <T extends z.ZodType>(schema: T) =>
  z.preprocess(
    (value) => (value === "all" || value === "" ? undefined : value),
    schema.optional(),
  );

const recordId = z.string().regex(OBJECT_ID, "Not a valid id");

export const ActivityLogQuerySchema = z.object({
  page: z.coerce.number().min(1).max(1000).default(1),
  limit: z.coerce.number().min(1).max(100).default(25),
  /** A named period or a picked day range; see `lib/dates/date-filter.ts`. */
  date: z.string().max(40).optional(),
  /** Words in the summary, the record's name or the actor's email. */
  search: clearable(z.string().trim().min(1).max(100)),
  /** Who acted: a user's id, from the person picker or a staff member's page. */
  actor: clearable(recordId),
  action: clearable(z.enum(AUDIT_ACTIONS)),
  resource: clearable(z.enum(AUDIT_RESOURCES)),
  /** What the action touched, with `resource`: a record's own history. */
  resourceId: clearable(z.string().trim().min(1).max(100)),
  outcome: clearable(z.enum(["success", "failed"])),
});

export type ActivityLogQuery = z.infer<typeof ActivityLogQuerySchema>;
