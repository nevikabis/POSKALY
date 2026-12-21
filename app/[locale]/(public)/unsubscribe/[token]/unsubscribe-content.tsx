"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { PublicDocumentCard, PublicStateCard } from "@/components/patterns/public-page";
import { PublicShopPage } from "@/components/port/public-shop-page";
import { Button } from "@/components/ui/button";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useAppSettings } from "@/providers/app-settings-provider";
import type { ConsentChannel } from "@/lib/marketing/marketing-values";

type Stage = "working" | "unsubscribed" | "subscribed" | "error";

/**
 * Unsubscribes on opening (posted from here, never on the server's GET), then
 * offers "Subscribe again" for a click made by mistake.
 */
export function UnsubscribeContent({ token, mode, channel }: { token: string; mode: "link" | "test" | "invalid"; channel: ConsentChannel }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { storeName } = useAppSettings();
  const [stage, setStage] = useState<Stage>("working");
  const [busy, setBusy] = useState(false);
  const posted = useRef(false);

  const post = useCallback(
    async (path: string, next: Stage) => {
      setBusy(true);
      try {
        const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
        const answer = (await response.json().catch(() => null)) as { data?: { valid?: boolean; receivesOffers?: boolean } } | null;
        if (!response.ok || !answer?.data?.valid) throw new Error("refused");
        setStage(answer.data.receivesOffers ? "subscribed" : next === "subscribed" ? "error" : "unsubscribed");
      } catch {
        setStage("error");
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (mode !== "link" || posted.current) return;
    posted.current = true;
    void post(`/api/unsubscribe/${encodeURIComponent(token)}`, "unsubscribed");
  }, [mode, post, token]);

  const business = storeName || tSafe("unsubscribe.theBusiness", "the business");
  const channelName = channel === "sms" ? tSafe("unsubscribe.bySms", "by SMS") : tSafe("unsubscribe.byEmail", "by email");

  if (mode !== "link") {
    return (
      <PublicShopPage>
        {mode === "test" ? (
          <PublicStateCard
            kind="closed"
            title={tSafe("unsubscribe.testTitle", "This was a test")}
            body={tSafe("unsubscribe.testText", "The link in a test message changes nothing. In a real offer, it stops the offers.")}
          />
        ) : (
          <PublicStateCard
            kind="not_found"
            title={tSafe("unsubscribe.invalidTitle", "This link does not work")}
            body={tSafe("unsubscribe.invalidText", "It may be cut short or out of date. To stop offers from {business}, reply to the message or ask the shop.", { business })}
          />
        )}
      </PublicShopPage>
    );
  }

  if (stage === "working") {
    return (
      <PublicShopPage>
        <PublicDocumentCard title={tSafe("unsubscribe.working", "One moment…")}>
          <Loader2 className="size-6 animate-spin text-ink-3" aria-hidden />
        </PublicDocumentCard>
      </PublicShopPage>
    );
  }

  const again = (
    <Button
      variant="secondary"
      disabled={busy}
      onClick={() =>
        void post(
          stage === "error" ? `/api/unsubscribe/${encodeURIComponent(token)}` : `/api/unsubscribe/${encodeURIComponent(token)}/resubscribe`,
          stage === "error" ? "unsubscribed" : "subscribed",
        )
      }
    >
      {busy ? <Loader2 className="me-2 size-4 animate-spin" aria-hidden /> : null}
      {stage === "error" ? tSafe("unsubscribe.retry", "Try again") : tSafe("unsubscribe.subscribeAgain", "Subscribe again")}
    </Button>
  );

  return (
    <PublicShopPage>
      {stage === "subscribed" ? (
        <PublicStateCard
          kind="done"
          title={tSafe("unsubscribe.subscribedTitle", "You are subscribed again")}
          body={tSafe("unsubscribe.subscribedText", "You will get offers from {business} {channel} again.", { business, channel: channelName })}
        />
      ) : stage === "error" ? (
        <PublicStateCard
          kind="error"
          title={tSafe("unsubscribe.errorTitle", "Something went wrong")}
          body={tSafe("unsubscribe.errorText", "Please try again in a moment, or ask the shop to stop the offers.")}
          actions={again}
        />
      ) : (
        <PublicStateCard
          kind="done"
          title={tSafe("unsubscribe.doneTitle", "You will get no more offers")}
          body={tSafe("unsubscribe.doneText", "{business} will send you no more offers {channel}. Receipts and messages about your own purchases still come.", {
            business,
            channel: channelName,
          })}
          actions={again}
        />
      )}
    </PublicShopPage>
  );
}
