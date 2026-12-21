import "server-only";

import type { NextRequest } from "next/server";
import type { ApiSession } from "@/lib/api/handler";
import { createAuditContext, type AuditContext } from "@/lib/audit";
import { segmentViewerOf, type SegmentViewer } from "@/lib/marketing/segments";

/** Who works a campaign from a route: their id, their activity-log context, and the branches their audience is limited to (P20). */
export interface CampaignActor {
  userId: string;
  audit: AuditContext;
  viewer: SegmentViewer;
}

export function campaignActorOf(request: NextRequest, session: ApiSession): CampaignActor {
  return { userId: session.user.id, audit: createAuditContext(request, session), viewer: segmentViewerOf(session.user) };
}
