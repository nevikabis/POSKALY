"use client";

import { COMMON_EN, useKitWords } from "@/components/patterns/kit-words";

/** The one plain sentence under "could not load" when the server broke or did not answer (`failureKindOf`). Its own words alone: nearly every page holds an empty state. */
export function FailureSentence({ kind }: { kind: "offline" | "server" }) {
  const t = useKitWords(COMMON_EN);
  return <>{t(kind === "server" ? "common.faultServer" : "common.faultOffline")}</>;
}
