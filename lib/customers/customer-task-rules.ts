import * as z from "zod";
import { DAY_PATTERN } from "@/lib/dates/business-time";

/**
 * What the follow-up routes and forms accept (docs/CRM_PLAN.md P48, X2-D).
 * Client-safe. The lengths are lib/customers/customer-tasks.ts
 * `CUSTOMER_TASK_LIMITS`, which checks them again on the server.
 */

export const TASK_TITLE_MAX = 200;
export const TASK_NOTE_MAX = 2000;

export const TaskFilterValues = ["open", "overdue", "done", "cancelled", "all"] as const;

export const NewTaskSchema = z.object({
  customerId: z.string().trim().min(1).max(64),
  title: z.string().trim().min(1).max(TASK_TITLE_MAX),
  note: z.string().trim().max(TASK_NOTE_MAX).nullish(),
  dueOn: z.string().regex(DAY_PATTERN),
  assignedTo: z.string().trim().max(64).nullish(),
});

export const CloseTaskSchema = z.object({
  status: z.enum(["done", "cancelled"]),
});

export const TaskListSchema = z.object({
  who: z.enum(["mine", "everyone"]).optional(),
  status: z.enum(TaskFilterValues).optional(),
  from: z.string().regex(DAY_PATTERN).optional(),
  to: z.string().regex(DAY_PATTERN).optional(),
  locationId: z.string().trim().max(64).optional(),
  customerId: z.string().trim().max(64).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
