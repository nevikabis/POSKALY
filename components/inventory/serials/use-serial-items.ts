"use client";

import { useEffect, useMemo, useState } from "react";
import { apiClient } from "@/lib/api/client";

/**
 * CRM 2 P35 (X2-B): which of a document's items keep serial numbers, so its
 * screen asks for serials only on their lines. Asked once per set of items;
 * a business with no such item gets an empty set back and the screen stays
 * as it was.
 */
export function useSerialItems(productIds: readonly string[]): ReadonlySet<string> {
  const key = useMemo(() => [...new Set(productIds.filter(Boolean))].sort().join(","), [productIds]);
  const [tracked, setTracked] = useState<{ key: string; ids: ReadonlySet<string> }>({ key: "", ids: new Set() });

  useEffect(() => {
    if (!key) return;
    let live = true;
    apiClient
      .get<{ items: Array<{ productId: string }> }>("/api/serials/items", { query: { ids: key } })
      .then((data) => {
        if (live) setTracked({ key, ids: new Set(data.items.map((item) => item.productId)) });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [key]);

  return tracked.ids;
}
