import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { importGiftCardBatch } from "@/lib/gift-cards/gift-card-issue-service";
import { GiftCardImportBatchSchema } from "@/lib/gift-cards/gift-card-issue-schemas";
import { assertGiftCardsOn } from "@/lib/gift-cards/gift-card-switch";

/**
 * POST /api/gift-cards/import — step 2 of an import (R6, `gift_cards.import`):
 * one batch of the file's valid rows, written in one transaction under the
 * batch's id; sent again, it answers what it wrote and writes nothing more
 * (the rows are keyed `import:<batchId>:<row>`). Codes the server made for
 * rows without one come back once, as a new card's do — so, like the issue
 * route, the answer is not kept for replay. Each batch is audited: how many
 * cards and how much, never a code.
 */
export const POST = withApi(
  { auth: "user", permission: "gift_cards.import", rateLimit: { action: "gift-cards:import", preset: "lenient" }, demo: "block-mutations" },
  async ({ request, session }) => {
    await assertGiftCardsOn();
    const { batchId, rows } = await validateBody(request, GiftCardImportBatchSchema);
    const result = await importGiftCardBatch({
      batchId,
      rows,
      actor: { id: session.user.id, name: session.user.name || session.user.email },
    });
    if (!result.replayed && result.imported > 0) {
      await audit(createAuditContext(request, session), {
        action: "IMPORT",
        resource: "giftCard",
        resourceName: `import ${batchId}`.slice(0, 120),
        changes: {
          after: { cards: result.imported, amount: result.amount },
          summary: `Imported ${result.imported} gift cards (${result.amount} in all)${result.problems.length ? `; ${result.problems.length} rows left out` : ""}`,
        },
        metadata: { batchId, imported: result.imported, amount: result.amount, leftOut: result.problems.map((entry) => entry.row) },
      });
    }
    return successResponse(result);
  },
);
