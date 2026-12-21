import type { PortRequest as FastifyRequest } from "@/lib/port-shims/contract-routes";
import {
  TAGS_CONTRACTS,
  tagGetContract,
  tagIssueContract,
  tagIssueManyContract,
  tagLabelsContract,
  tagLostContract,
  tagReissueContract,
  tagResolveContract,
  tagRetireContract,
  tagsFindContract,
  tagsOfSubjectContract,
} from "@/lib/tags/contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { printTagLabels } from "@/lib/tags/tag-labels";
import { issueTag, issueTags, listTags, markTagLost, readTag, reissueTag, resolveTag, retireTag, tagsOfSubject, tagsOn } from "@/lib/tags/tags";
import { memberSession } from "@/lib/port-shims/contract-routes";
import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * BT Wave 1 Lane S (D-778; packages/contracts/src/routes/tags.ts): the tag registry (the plan feature `tags.codes` the contract
 * gate checks; the owner's switch core checks on a write). HTTP only: each route calls a core service with the member's viewer.
 * Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

async function viewerOf(request: FastifyRequest) {
  const session = await memberSession(request);
  return inventoryViewerOf(session.user);
}

export default defineModule({
  name: "tags",
  contracts: TAGS_CONTRACTS,
  register(app) {
    registerContractRoute(app, tagsFindContract, async ({ query }) => respond({ tags: await listTags(query), enabled: await tagsOn() }, NO_STORE));
    registerContractRoute(app, tagResolveContract, async ({ request, query }) => respond(await resolveTag(query.code, { locationId: query.locationId ?? null, actor: await viewerOf(request) }), NO_STORE));
    registerContractRoute(app, tagsOfSubjectContract, async ({ params }) => respond({ tags: await tagsOfSubject(params.subjectType, params.subjectId) }, NO_STORE));
    registerContractRoute(app, tagGetContract, async ({ params }) => respond(await readTag(params.tagId), NO_STORE));
    registerContractRoute(app, tagIssueContract, async ({ request, body }) => respond(await issueTag(body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, tagIssueManyContract, async ({ request, body }) => respond({ tags: await issueTags(body.tags, await viewerOf(request)) }, NO_STORE));
    registerContractRoute(app, tagReissueContract, async ({ request, params, body }) => respond(await reissueTag(params.tagId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, tagLostContract, async ({ request, params, body }) => respond(await markTagLost(params.tagId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, tagRetireContract, async ({ request, params, body }) => respond(await retireTag(params.tagId, body, await viewerOf(request)), NO_STORE));
    registerContractRoute(app, tagLabelsContract, async ({ request, body }) => respond(await printTagLabels(body, await viewerOf(request)), NO_STORE));
  },
});
