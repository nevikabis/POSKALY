"use client";

import { useEffect } from "react";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { Columns3 } from "@/components/icons/i/columns-3";
import { registerTillExtension, type TillExtensionContext } from "@/components/pos/till-extensions";
import { Button } from "@/components/ui/button";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { api, native } from "@/lib/api/native";
import { setTillCompareState, tillCompareState, useTillCompareState } from "@/lib/electronics/till-compare-store";

/**
 * BT E2 Electronics (D-749): the till's Compare, mounted with the till's other modules (components/pos/pos-extensions.ts).
 * A shared feature: any shop whose Settings → Inventory "Specifications" is on gets a "Compare" button in the cart's
 * toolbar (online; the switch read once per till session through `GET /api/v1/till-devices/facets`), which opens the
 * dialog (a chunk of its own, fetched only when opened).
 */
const TillCompareDialog = dynamic(() => import("./till-compare-dialog").then((module) => module.TillCompareDialog), { ssr: false });

function CompareToolbarButton(context: TillExtensionContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { on } = useTillCompareState();

  useEffect(() => {
    if (context.isOffline || tillCompareState().on !== null) return;
    native(api.GET("/api/v1/till-devices/facets"))
      .then((answer) => setTillCompareState({ on: answer.on === true }))
      .catch(() => undefined);
  }, [context.isOffline]);

  if (on !== true || context.isOffline) return null;
  return (
    <Button type="button" variant="secondary" size="sm" onClick={() => setTillCompareState({ open: true })} data-testid="till-compare-button">
      <Columns3 aria-hidden />
      <span>{tSafe("electronics.tillCompare.button", "Compare")}</span>
    </Button>
  );
}

function CompareHost(context: TillExtensionContext) {
  const { open, on } = useTillCompareState();
  if (!open || on !== true || context.isOffline) return null;
  return <TillCompareDialog context={context} onClose={() => setTillCompareState({ open: false })} />;
}

registerTillExtension({ name: "till-compare", toolbar: CompareToolbarButton, host: CompareHost });
