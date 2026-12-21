import * as z from "zod";

/**
 * The template API's bodies (app/api/marketing/templates/*). The shape only:
 * what a template may say is `templateProblems` (template-catalog.ts), which
 * the service applies so its refusals name the field and the blanks allowed.
 */
const TemplateText = z
  .object({
    sms: z.string().optional(),
    emailSubject: z.string().optional(),
    emailBody: z.string().optional(),
    buttonLabel: z.string().optional(),
    buttonUrl: z.string().optional(),
  })
  .strict();

export const TemplateContentSchema = z.record(z.string(), TemplateText);

export const AutomaticTemplateBodySchema = z.object({ content: TemplateContentSchema });

export const PromotionalTemplateBodySchema = z.object({
  name: z.string().max(200),
  content: TemplateContentSchema,
});

export const PromotionalTemplatePatchSchema = z
  .object({
    name: z.string().max(200).optional(),
    content: TemplateContentSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .refine((body) => Object.keys(body).length > 0, "Nothing to change");
