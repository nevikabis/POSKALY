import * as z from "zod";
import { isGroupDiscountPercent } from "@/lib/customers/group-pricing";
import { CONSENT_STATES } from "@/lib/marketing/marketing-values";
import { MAX_PAYMENT_TERMS_DAYS, MAX_TAG_LENGTH, MAX_TAGS, NOTE_BODY_MAX } from "@/lib/parties/contact";
import { PartyAddressBodySchema } from "@/lib/parties/party-schemas";
import { BADGE_COLOURS, CONSENT_CHANNELS } from "@/lib/marketing/marketing-values";
import { CONSENT_NOTE_MAX } from "@/lib/customers/marketing-consent-rules";
import { BirthdayBodySchema, LanguageBodySchema, STAFF_CONSENT_STATES } from "@/lib/customers/customer-marketing-fields";
import { BLOOD_GROUPS, dateOfBirthProblem, PATIENT_PROFILE_MAX, PATIENT_SEXES } from "@/lib/customers/patient-profile";

/**
 * The request bodies and queries of the customer and customer-group routes.
 * The models refuse the same bounds; these answer first, field by field, so a
 * form can say which field is wrong. The services normalize what passes
 * (lib/parties/contact.ts): a phone to E.164, a country to its code.
 */

export const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");
const text = (max: number) => z.string().trim().max(max);
/** The largest credit limit a form may set: far above any shop's, below float trouble. */
export const MAX_CREDIT_LIMIT = 1_000_000_000;
/** CRM 2 P25: the note given with "no due reminders". */
export const DUE_REMINDERS_NOTE_MAX = 500;

const email = z.union([z.literal(""), z.string().trim().toLowerCase().email("Enter a valid email address").max(254)]);
const tags = z.array(z.string().trim().min(1).max(MAX_TAG_LENGTH)).max(MAX_TAGS, `At most ${MAX_TAGS} tags`);

/** The salon client card's body; the bounds are CUSTOMER_PROFILE_MAX's. */
export const CustomerProfileBodySchema = z
  .object({
    allergies: text(500).nullable().optional(),
    hairType: text(80).nullable().optional(),
    skinType: text(80).nullable().optional(),
    preferredStaffId: z.union([z.literal(""), recordId]).nullable().optional(),
    serviceNotes: text(2000).nullable().optional(),
    // CLN-C (D-943): a clinic's patient card (lib/customers/patient-profile.ts). "" or null clears a key.
    dateOfBirth: z
      .union([z.literal(""), z.string().trim().superRefine((value, context) => {
          const problem = dateOfBirthProblem(value, todayUtc());
          if (problem) context.addIssue({ code: "custom", message: problem });
        })])
      .nullable()
      .optional(),
    sex: z.union([z.literal(""), z.enum(PATIENT_SEXES)]).nullable().optional(),
    bloodGroup: z.union([z.literal(""), z.enum(BLOOD_GROUPS)]).nullable().optional(),
    conditions: text(PATIENT_PROFILE_MAX.conditions).nullable().optional(),
    emergencyName: text(PATIENT_PROFILE_MAX.emergencyName).nullable().optional(),
    emergencyPhone: text(PATIENT_PROFILE_MAX.emergencyPhone).nullable().optional(),
  })
  .strict();

/** Today in UTC, a day ahead at most of any business's own day: a day of birth typed today in UTC+14 still passes. */
function todayUtc(): string {
  return new Date(Date.now() + 14 * 3_600_000).toISOString().slice(0, 10);
}

export const CustomerBodySchema = z.object({
  name: z.string().trim().min(1, "Customer name is required").max(120),
  /** As typed; "" clears it. The service reads it to E.164. */
  phone: text(40).optional(),
  email: email.optional(),
  company: text(120).optional(),
  taxId: text(50).optional(),
  address: PartyAddressBodySchema.nullable().optional(),
  groupId: recordId.nullable().optional(),
  taxExempt: z.boolean().optional(),
  /** G19: their exemption certificate's number; "" clears it. */
  taxExemptReference: text(120).optional(),
  /** G7: the last business day the exemption holds ("YYYY-MM-DD"); "" or null: no end. */
  taxExemptUntil: z.union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a day")]).nullable().optional(),
  creditLimit: z.number().finite().min(0, "Credit limit cannot be negative").max(MAX_CREDIT_LIMIT).optional(),
  /** Days a sale on account has before it falls due (0: at once); set with the credit limit. */
  paymentTermsDays: z.number().int("Payment terms are whole days").min(0).max(MAX_PAYMENT_TERMS_DAYS).optional(),
  tags: tags.optional(),
  isActive: z.boolean().optional(),
  /**
   * Marketing consent per channel (docs/CRM_PLAN.md §4.2), written through
   * `setMarketingConsent`. On an edit that changes the phone (the email) the
   * channel starts again at "not asked" unless this ticks it for the new one.
   */
  smsConsent: z.enum(STAFF_CONSENT_STATES).optional(),
  emailConsent: z.enum(STAFF_CONSENT_STATES).optional(),
  /** Why someone who asked for no more offers agrees again (P3). */
  consentNote: text(CONSENT_NOTE_MAX).optional(),
  /** P5: month and day, the year optional; null clears it. */
  birthday: BirthdayBodySchema.nullable().optional(),
  /** P5: one of the business's languages; null: its default. */
  language: LanguageBodySchema.nullable().optional(),
  /**
   * The salon client card (lib/customers/salon-profile.ts). A key absent keeps it, null or
   * "" clears it; null clears the whole card.
   */
  profile: CustomerProfileBodySchema.nullable().optional(),
  /** A first note, signed by whoever adds the customer. */
  note: text(NOTE_BODY_MAX).optional(),
  /** The branch they are added at (create only); absent, the actor's branch. */
  locationId: recordId.optional(),
  /**
   * Create only: add them although customers with the same name exist. Without
   * it such an add is held (409, `details.code: "same_name"`) with who they are.
   */
  confirmSameName: z.boolean().optional(),
});
export type CustomerBody = z.infer<typeof CustomerBodySchema>;

// The branch a customer was first added at is a record of where they came
// from: an edit never moves it.
export const CustomerPatchSchema = CustomerBodySchema.omit({ note: true, locationId: true, confirmSameName: true })
  .partial()
  .extend({
    /** CRM 2 P25: no automatic due reminder goes to them; ticking it needs `dueRemindersNote`. */
    dueRemindersOff: z.boolean().optional(),
    /** Why they are not reminded (or are again): kept in the activity log. */
    dueRemindersNote: text(DUE_REMINDERS_NOTE_MAX).optional(),
  });
export type CustomerPatch = z.infer<typeof CustomerPatchSchema>;

/**
 * The till's quick add: a name and a phone (or an email). Found, not refused,
 * when the number or the email is someone's already. `clientRequestId` is the
 * offline outbox's id for the create.
 */
export const CounterCustomerSchema = z
  .object({
    name: z.string().trim().min(1, "Customer name is required").max(120),
    phone: text(40).optional(),
    email: email.optional(),
    clientRequestId: z
      .string()
      .regex(/^[A-Za-z0-9_.:-]{8,128}$/, "Not a valid client id")
      .optional(),
    /** The till's branch; absent, the actor's branch. */
    locationId: recordId.optional(),
    /** §4.2: the till's "agrees to offers" ticks, for the number and the email typed. */
    smsConsent: z.boolean().optional(),
    emailConsent: z.boolean().optional(),
    /** When the ticks were given: an offline till's own time, so a late replay loses to a newer change. */
    consentAt: z.iso.datetime({ offset: true }).optional(),
  })
  .refine((body) => Boolean(body.phone?.trim() || body.email?.trim()), {
    message: "Enter a phone number or an email for the customer",
    path: ["phone"],
  });

/** POST /api/customers/:id/consent — one channel's consent from the profile's Marketing card. */
export const CustomerConsentBodySchema = z.object({
  channel: z.enum(CONSENT_CHANNELS),
  to: z.enum(STAFF_CONSENT_STATES),
  note: text(CONSENT_NOTE_MAX).optional(),
});

export const NoteBodySchema = z.object({
  body: z.string().trim().min(1, "A note cannot be empty").max(NOTE_BODY_MAX),
});

export const CustomerListQuerySchema = z.object({
  search: text(100).optional(),
  status: z.enum(["all", "active", "archived", "owing", "credit"]).optional(),
  groupId: recordId.optional(),
  tag: text(MAX_TAG_LENGTH).optional(),
  /** Customers first added at this branch. */
  locationId: recordId.optional(),
  /** CRM §4.3: a loyalty tier by name (a range on the lifetime points), refused while loyalty is off. */
  tier: text(40).min(1).optional(),
  smsConsent: z.enum(CONSENT_STATES).optional(),
  emailConsent: z.enum(CONSENT_STATES).optional(),
  birthdayMonth: z.coerce.number().int().min(1).max(12).optional(),
  /** CRM §4.7: the customers a saved segment matches today, for the viewer (W2-A). */
  segmentId: recordId.optional(),
  /** `spent` and `lastVisit` (at the viewer's branches) need `sales.view`, as the Purchases tab. */
  sortBy: z.enum(["createdAt", "name", "due", "storeCredit", "lifetimePoints", "spent", "lastVisit"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
export type CustomerListQuery = z.infer<typeof CustomerListQuerySchema>;

export const CustomerSearchQuerySchema = z.object({
  q: z.string().trim().max(100).default(""),
  limit: z.coerce.number().int().min(1).max(25).optional(),
  includeArchived: z.enum(["true", "false"]).optional(),
  /** BT port wave 5: one customer by id (an appointment or lab order brought to the till). */
  id: z.string().trim().max(40).optional(),
});

export const CustomerGroupBodySchema = z.object({
  name: z.string().trim().min(1, "Group name is required").max(60),
  description: text(300).optional(),
  /** % off the catalogue price for the group's customers (lib/customers/group-pricing.ts); needs `customers.manage_credit`. */
  discountPercent: z
    .number()
    .finite()
    .min(0, "The group discount cannot be below 0%")
    .max(100, "The group discount cannot be above 100%")
    .refine((value) => isGroupDiscountPercent(value), "The group discount takes at most 2 decimals")
    .optional(),
  /** The badge's colour (P8), one of the fixed list; null: grey. */
  colour: z.enum(BADGE_COLOURS).nullable().optional(),
});
export const CustomerGroupPatchSchema = CustomerGroupBodySchema.partial();

/** One page of the list at most: what a selection can hold. */
export const CUSTOMER_BULK_MAX = 100;
export const CUSTOMER_BULK_ACTIONS = ["set_group", "add_tag", "remove_tag", "archive", "restore"] as const;
export type CustomerBulkAction = (typeof CUSTOMER_BULK_ACTIONS)[number];

/** POST /api/customers/bulk: one change to the selected customers. */
export const CustomerBulkSchema = z
  .object({
    ids: z
      .array(recordId)
      .min(1, "Select at least one customer")
      .max(CUSTOMER_BULK_MAX, `At most ${CUSTOMER_BULK_MAX} customers at once`)
      .transform((ids) => [...new Set(ids.map((id) => id.toLowerCase()))]),
    action: z.enum(CUSTOMER_BULK_ACTIONS),
    /** set_group: the group, or null for "No group". */
    groupId: recordId.nullable().optional(),
    /** add_tag, remove_tag. */
    tag: z.string().trim().min(1, "Enter a tag").max(MAX_TAG_LENGTH).optional(),
  })
  .superRefine((body, context) => {
    if (body.action === "set_group" && body.groupId === undefined) {
      context.addIssue({ code: "custom", path: ["groupId"], message: "Choose a group, or No group" });
    }
    if ((body.action === "add_tag" || body.action === "remove_tag") && !body.tag) {
      context.addIssue({ code: "custom", path: ["tag"], message: "Enter a tag" });
    }
  });
export type CustomerBulkBody = z.infer<typeof CustomerBulkSchema>;

/** POST /api/customers/:id/merge — `dropId` is merged into `:id` and deleted. */
export const CustomerMergeSchema = z.object({ dropId: recordId });
export const CustomerMergeQuerySchema = z.object({ dropId: recordId });

/** DELETE /api/customer-groups/:id?moveTo= — a group id, or "none" for No group. */
export const CustomerGroupDeleteQuerySchema = z.object({
  moveTo: z.union([recordId, z.literal("none")]).optional(),
});
