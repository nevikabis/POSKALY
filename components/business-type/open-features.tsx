"use client";

import { useEffect } from "react";
import { setOpenFeatures } from "@/lib/business-type/open-features-store";

/** BT port wave 2: hands the server's open business-type features to the browser (lib/business-type/open-features-store.ts). */
export function OpenFeatures({ keys }: { keys: string[] }) {
  const joined = keys.join("|");
  useEffect(() => {
    setOpenFeatures(joined ? joined.split("|") : []);
  }, [joined]);
  return null;
}
