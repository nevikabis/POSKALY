import { withApi } from "@/lib/api/handler";
import { audit, createAuditContext } from "@/lib/audit";
import { csvFileResponse, csvLine, datedCsvFilename } from "@/lib/catalog/csv";
import { campaignRecipientCsv, isMessageChannel, isRecipientStatus } from "@/lib/marketing/campaign-results";

type Params = { id: string };

/**
 * GET /api/marketing/campaigns/:id/results/export?status=&channel= — the
 * recipient list as CSV, with the filter the page shows. It holds phone
 * numbers and addresses, so it is audited: the row is the only trace a copy
 * was taken.
 */
export const GET = withApi<Params>(
  { auth: "user", permission: "marketing.view", rateLimit: { action: "marketing:campaigns:export", preset: "lenient" } },
  async ({ request, params, session }) => {
    const query = request.nextUrl.searchParams;
    const status = query.get("status");
    const channel = query.get("channel");
    const filter = { status: isRecipientStatus(status) ? status : undefined, channel: isMessageChannel(channel) ? channel : undefined };
    const file = await campaignRecipientCsv(params.id, filter);
    await audit(createAuditContext(request, session), {
      action: "EXPORT",
      resource: "campaign",
      resourceId: params.id.toLowerCase(),
      resourceName: file.name,
      changes: { summary: `Exported ${file.count} recipients of "${file.name}"${file.truncated ? " (the first 100,000)" : ""}` },
      metadata: filter,
    });
    return csvFileResponse(datedCsvFilename("campaign-recipients"), [csvLine(file.header), ...file.rows.map(csvLine)]);
  },
);
