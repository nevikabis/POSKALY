import * as z from "zod";
import { defineRoute } from "@/lib/port-shims/contracts";
import { IdSchema, InstantSchema } from "@/lib/port-shims/contracts";

/**
 * BT Wave 1 Lane S (D-778; docs/business-types/00-shared-foundations.md row "tags"): the tag registry, one API module (`tags`).
 * The plan feature `tags.codes` (CONTRACT_FEATURES `tags.`, on in every plan by default); the owner's switch Settings →
 * Inventory `tags` (a write while off is 400; reads and the scan always answer).
 *
 * - `tags.find`, `tags.get`, `tags.ofSubject`: the registry and a tag's history.
 * - `tags.issue`, `tags.issueMany`, `tags.reissue`, `tags.lost`, `tags.retire`: one code per thing (the shop's next number of the
 *   kind, taken in the transaction, or a code typed in); a reissue replaces the old tag; nothing is deleted.
 * - `tags.resolve`: the scan box's lookup (the till and the back office): a code to its tag and what it stands for, read live,
 *   with the active successor of a replaced tag. An unknown code is `found: false`, not 404.
 * - `tags.labels`: barcode and QR labels, one or many, queued as a `label` print job at a branch or a printer, and answered
 *   for the browser to draw.
 */

const MEMBER = ["member"] as const;
const SEE_TAGS = ["inventory.view", "inventory.tags", "pos.access"] as const;
const SCAN = ["pos.access", "inventory.view", "inventory.tags", "customers.view", "appointments.view", "jobs.view"] as const;

export const TAG_KINDS = ["member_card", "garment", "room_key", "other"] as const;
export const TAG_STATUSES = ["active", "replaced", "lost", "retired"] as const;
export const TAG_EVENT_KINDS = ["issued", "reissued", "lost", "retired", "printed", "scanned"] as const;
export const TAG_LABEL_FORMATS = ["barcode", "qr", "both"] as const;

const SubjectType = z.string().regex(/^[a-z][a-z_]{1,39}$/, "Lower case letters and _");
const Code = z.string().trim().min(1).max(80);

export const TagSchema = z.object({
  id: IdSchema,
  code: z.string(),
  kind: z.enum(TAG_KINDS),
  subjectType: z.string(),
  subjectId: IdSchema.nullable(),
  subjectLabel: z.string().nullable(),
  status: z.enum(TAG_STATUSES),
  locationId: IdSchema.nullable(),
  locationName: z.string().nullable(),
  replacesId: IdSchema.nullable(),
  replacedById: IdSchema.nullable(),
  numbered: z.boolean(),
  prints: z.number().int(),
  note: z.string().nullable(),
  issuedBy: IdSchema.nullable(),
  issuedAt: InstantSchema,
  endedAt: InstantSchema.nullable(),
  endReason: z.string().nullable(),
  lastScannedAt: InstantSchema.nullable(),
});

const SubjectSchema = z.object({
  type: z.string(),
  id: IdSchema.nullable(),
  label: z.string(),
  detail: z.string().nullable(),
  status: z.string().nullable(),
  locationId: IdSchema.nullable(),
  href: z.string().nullable(),
  customerId: IdSchema.nullable(),
});

const EventSchema = z.object({
  id: IdSchema,
  kind: z.enum(TAG_EVENT_KINDS),
  locationId: IdSchema.nullable(),
  otherTagId: IdSchema.nullable(),
  printJobId: IdSchema.nullable(),
  note: z.string().nullable(),
  by: IdSchema.nullable(),
  at: InstantSchema,
});

const TagDetailSchema = TagSchema.extend({ events: z.array(EventSchema), subject: SubjectSchema.nullable() });

const IssueBody = z.object({
  kind: z.enum(TAG_KINDS),
  subjectType: SubjectType,
  subjectId: IdSchema.nullable().optional(),
  subjectLabel: z.string().max(200).nullable().optional(),
  code: Code.nullable().optional().describe("A code already on the card; absent: the shop's next number for the kind (MC-, GT-, RK-, TG-)."),
  locationId: IdSchema.nullable().optional(),
  note: z.string().max(500).nullable().optional(),
});

const Reason = z.string().max(500).nullable().optional();

export const tagsFindContract = defineRoute({
  id: "tags.find",
  method: "GET",
  path: "/api/v1/tags",
  auth: MEMBER,
  permission: SEE_TAGS,
  rateLimit: { action: "tags:read", preset: "browse" },
  tags: ["tags"],
  querystring: z.object({
    search: z.string().max(100).optional(),
    kind: z.enum(TAG_KINDS).optional(),
    status: z.enum([...TAG_STATUSES, "any"]).optional(),
    subjectType: SubjectType.optional(),
    subjectId: IdSchema.optional(),
    limit: z.coerce.number().int().min(1).max(500).optional(),
  }),
  summary: "The tags (active by default), newest first, by code or subject",
  response: z.object({ tags: z.array(TagSchema), enabled: z.boolean() }),
});

export const tagGetContract = defineRoute({
  id: "tags.get",
  method: "GET",
  path: "/api/v1/tags/:tagId",
  auth: MEMBER,
  permission: SEE_TAGS,
  rateLimit: { action: "tags:read", preset: "browse" },
  tags: ["tags"],
  params: z.object({ tagId: IdSchema }),
  summary: "A tag with its history and its subject read live",
  response: TagDetailSchema,
});

export const tagsOfSubjectContract = defineRoute({
  id: "tags.ofSubject",
  method: "GET",
  path: "/api/v1/tags/subjects/:subjectType/:subjectId",
  auth: MEMBER,
  permission: SCAN,
  rateLimit: { action: "tags:read", preset: "browse" },
  tags: ["tags"],
  params: z.object({ subjectType: SubjectType, subjectId: IdSchema }),
  summary: "Every tag a subject has had (active first)",
  response: z.object({ tags: z.array(TagSchema) }),
});

export const tagIssueContract = defineRoute({
  id: "tags.issue",
  method: "POST",
  path: "/api/v1/tags",
  auth: MEMBER,
  permission: "inventory.tags",
  rateLimit: { action: "tags:write", preset: "moderate" },
  tags: ["tags"],
  body: IssueBody,
  summary: "Issue a tag",
  description: "400 while Settings → Inventory `tags` is off, for a code already used or shaped like the shop's own numbering; 409 when the subject already has an active tag of the kind (reissue it).",
  response: TagSchema,
});

export const tagIssueManyContract = defineRoute({
  id: "tags.issueMany",
  method: "POST",
  path: "/api/v1/tags/batch",
  auth: MEMBER,
  permission: "inventory.tags",
  rateLimit: { action: "tags:write", preset: "moderate" },
  tags: ["tags"],
  body: z.object({ tags: z.array(IssueBody).min(1).max(200) }),
  summary: "Issue up to 200 tags at once (all or none)",
  response: z.object({ tags: z.array(TagSchema) }),
});

export const tagReissueContract = defineRoute({
  id: "tags.reissue",
  method: "POST",
  path: "/api/v1/tags/:tagId/reissue",
  auth: MEMBER,
  permission: "inventory.tags",
  rateLimit: { action: "tags:write", preset: "moderate" },
  tags: ["tags"],
  params: z.object({ tagId: IdSchema }),
  body: z.object({ reason: Reason, code: Code.nullable().optional(), locationId: IdSchema.nullable().optional() }),
  summary: "Reissue a tag: the old one replaced, a new one for the same subject (answered)",
  description: "409 when the tag is no longer active.",
  response: TagSchema,
});

export const tagLostContract = defineRoute({
  id: "tags.lost",
  method: "POST",
  path: "/api/v1/tags/:tagId/lost",
  auth: MEMBER,
  permission: "inventory.tags",
  rateLimit: { action: "tags:write", preset: "moderate" },
  tags: ["tags"],
  params: z.object({ tagId: IdSchema }),
  body: z.object({ reason: Reason, reissue: z.boolean().optional(), code: Code.nullable().optional(), locationId: IdSchema.nullable().optional() }),
  summary: "Mark a tag lost (with `reissue`, a new one at once, answered)",
  response: TagSchema,
});

export const tagRetireContract = defineRoute({
  id: "tags.retire",
  method: "POST",
  path: "/api/v1/tags/:tagId/retire",
  auth: MEMBER,
  permission: "inventory.tags",
  rateLimit: { action: "tags:write", preset: "moderate" },
  tags: ["tags"],
  params: z.object({ tagId: IdSchema }),
  body: z.object({ reason: Reason }),
  summary: "Retire a tag (the thing is gone or no longer tagged)",
  response: TagSchema,
});

export const tagResolveContract = defineRoute({
  id: "tags.resolve",
  method: "GET",
  path: "/api/v1/tags/resolve",
  auth: MEMBER,
  permission: SCAN,
  rateLimit: { action: "tags:scan", preset: "lenient" },
  tags: ["tags"],
  querystring: z.object({ code: z.string().min(1).max(120), locationId: IdSchema.optional() }),
  summary: "The scan: a code to its tag and subject",
  description: "An unknown code answers `found: false`. A scan naming its branch is written to the tag's history while the switch is on.",
  response: z.object({
    code: z.string(),
    found: z.boolean(),
    tag: TagSchema.nullable(),
    subject: SubjectSchema.nullable(),
    active: z.boolean(),
    current: TagSchema.nullable(),
  }),
});

const LabelSchema = z.object({
  code: z.string(),
  barcode: z.string().nullable(),
  qr: z.string().nullable(),
  title: z.string(),
  subtitle: z.string().nullable(),
  kind: z.enum(TAG_KINDS),
});

export const tagLabelsContract = defineRoute({
  id: "tags.labels",
  method: "POST",
  path: "/api/v1/tags/labels",
  auth: MEMBER,
  permission: ["inventory.tags", "pos.access"],
  rateLimit: { action: "tags:print", preset: "moderate" },
  tags: ["tags"],
  body: z.object({
    tagIds: z.array(IdSchema).min(1).max(500),
    format: z.enum(TAG_LABEL_FORMATS).optional(),
    copies: z.number().int().min(1).max(10).optional(),
    size: z.string().max(20).nullable().optional(),
    locationId: IdSchema.nullable().optional(),
    targetDeviceId: IdSchema.nullable().optional(),
  }),
  summary: "Barcode and QR labels for tags (single or bulk; a reprint is the same call)",
  description: "With `locationId` or `targetDeviceId` a `label` print job (template `tag`) is queued; the labels are answered either way.",
  response: z.object({ labels: z.array(LabelSchema), format: z.enum(TAG_LABEL_FORMATS), copies: z.number().int(), printJobId: IdSchema.nullable() }),
});

export const TAGS_CONTRACTS = [
  tagsFindContract,
  tagResolveContract,
  tagsOfSubjectContract,
  tagLabelsContract,
  tagIssueManyContract,
  tagGetContract,
  tagIssueContract,
  tagReissueContract,
  tagLostContract,
  tagRetireContract,
] as const;
