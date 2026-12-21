"use client";

import { useState } from "react";
import { Ban } from "@/components/icons/i/ban";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Pause } from "@/components/icons/i/pause";
import { Play } from "@/components/icons/i/play";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Button } from "@/components/ui/button";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { toast } from "@/components/ui/toast-notification";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError, refusalMessage } from "@/lib/api/client";
import type { CampaignStatus } from "@/lib/marketing/marketing-values";
import { useCampaignLabels } from "./campaign-labels";

type Action = "pause" | "resume" | "cancel" | "delete";

/** The buttons a campaign in `status` offers (§4.6 step 7): a draft is deleted, the rest cancelled; only a sending one pauses. */
export function campaignActionsFor(status: CampaignStatus, kind: "one_off" | "automation" = "one_off"): Action[] {
  if (kind !== "one_off") return [];
  switch (status) {
    case "draft":
      return ["delete"];
    case "scheduled":
      return ["cancel"];
    case "sending":
      return ["pause", "cancel"];
    case "paused":
      return ["resume", "cancel"];
    default:
      return [];
  }
}

/**
 * Pause, resume and cancel on a campaign's results page (marketing.send).
 * Cancelling asks first: what went stays sent, what waits never goes.
 * `onChanged` re-reads the results.
 */
export function CampaignActions({
  campaignId,
  name,
  status,
  kind,
  onChanged,
}: {
  campaignId: string;
  name: string;
  status: CampaignStatus;
  kind: "one_off" | "automation";
  onChanged: () => void | Promise<void>;
}) {
  const { tSafe } = useCampaignLabels();
  const { confirm } = useConfirmation();
  const router = useRouter();
  const [busy, setBusy] = useState<Action | null>(null);
  const actions = campaignActionsFor(status, kind);
  if (actions.length === 0) return null;

  const run = async (action: Action) => {
    if (action === "cancel" || action === "delete") {
      const ok = await confirm({
        title:
          action === "cancel"
            ? tSafe("marketing.campaigns.actions.cancelTitle", "Cancel \"{name}\"?", { name })
            : tSafe("marketing.campaigns.actions.deleteTitle", "Delete the draft \"{name}\"?", { name }),
        description:
          action === "cancel"
            ? tSafe("marketing.campaigns.actions.cancelHint", "Messages already sent stay sent. Nobody else will get it, and it cannot be started again.")
            : tSafe("marketing.campaigns.actions.deleteHint", "Nothing was sent. The draft is removed."),
        confirmText: action === "cancel" ? tSafe("marketing.campaigns.actions.cancel", "Cancel campaign") : tSafe("marketing.campaigns.actions.delete", "Delete draft"),
        cancelText: tSafe("marketing.campaigns.actions.keep", "Keep it"),
        variant: "destructive",
      });
      if (!ok) return;
    }
    setBusy(action);
    try {
      if (action === "delete") {
        await apiClient.delete(`/api/marketing/campaigns/${campaignId}`);
        toast.success(tSafe("marketing.campaigns.actions.deleted", "Draft deleted"));
        router.push("/marketing/campaigns");
        return;
      }
      await apiClient.post(`/api/marketing/campaigns/${campaignId}/${action}`, undefined, {
        headers: { "Idempotency-Key": `campaign-${action}-${crypto.randomUUID()}` },
      });
      toast.success(
        {
          pause: tSafe("marketing.campaigns.actions.paused", "Paused: nothing more goes until you resume it"),
          resume: tSafe("marketing.campaigns.actions.resumed", "Resumed"),
          cancel: tSafe("marketing.campaigns.actions.cancelled", "Campaign cancelled"),
        }[action],
      );
      await onChanged();
    } catch (error) {
      toast.error(refusalMessage(error) ?? describeApiError(error, tSafe("marketing.campaigns.actions.failed", "The campaign was not changed")));
      await onChanged();
    } finally {
      setBusy(null);
    }
  };

  const label: Record<Action, string> = {
    pause: tSafe("marketing.campaigns.actions.pause", "Pause"),
    resume: tSafe("marketing.campaigns.actions.resume", "Resume"),
    cancel: tSafe("marketing.campaigns.actions.cancel", "Cancel campaign"),
    delete: tSafe("marketing.campaigns.actions.delete", "Delete draft"),
  };
  const icon: Record<Action, typeof Pause> = { pause: Pause, resume: Play, cancel: Ban, delete: Trash2 };

  return (
    <div className="flex flex-wrap gap-2" data-testid="campaign-actions">
      {actions.map((action) => {
        const Icon = icon[action];
        return (
          <Button
            key={action}
            type="button"
            size="sm"
            variant={action === "cancel" || action === "delete" ? "outline" : "default"}
            disabled={busy !== null}
            onClick={() => void run(action)}
            data-testid={`campaign-${action}`}
          >
            {busy === action ? <Loader2 className="size-4 animate-spin" /> : <Icon className="size-4" aria-hidden />}
            {label[action]}
          </Button>
        );
      })}
    </div>
  );
}
