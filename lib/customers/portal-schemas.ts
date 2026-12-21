import * as z from "zod";
import { FEEDBACK_COMMENT_MAX } from "@/lib/customers/feedback-values";

/**
 * The bodies the customer's own page and the feedback page post (CRM 2 P45,
 * P46), and the staff's: what each one may carry, nothing more.
 */

export const PortalConsentBodySchema = z.object({
  channel: z.enum(["sms", "email"]),
  to: z.enum(["subscribed", "unsubscribed"]),
});

export const PortalLanguageBodySchema = z.object({
  language: z.string().trim().min(2).max(10),
});

export const FeedbackAnswerBodySchema = z.object({
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(FEEDBACK_COMMENT_MAX).nullish(),
});

export const FeedbackOptOutBodySchema = z.object({
  optOut: z.boolean(),
});

export const FeedbackHandledBodySchema = z.object({
  handled: z.boolean(),
});
