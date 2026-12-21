"use client";

import { useEffect, useState } from "react";
import { apiClient } from "@/lib/api/client";

/**
 * An option template (Products → Options) in the shape the option editor
 * offers it as a suggestion: picking one fills an option's name and values.
 */
export interface GlobalVariantOption {
  _id: string;
  name: string;
  type: "text" | "color";
  values: { _id: string; value: string; colorCode?: string; position: number }[];
  position: number;
}

interface RawGlobalVariant {
  _id: unknown;
  name?: string;
  type?: string;
  position?: number;
  values?: { _id?: unknown; value?: string; colorCode?: string; position?: number }[];
}

// Module-level cache so every option editor on the page shares one fetch
// instead of each re-requesting the (rarely-changing) template list.
let cache: GlobalVariantOption[] | null = null;
let inflight: Promise<GlobalVariantOption[]> | null = null;

function normalize(raw: RawGlobalVariant): GlobalVariantOption {
  return {
    _id: String(raw._id),
    name: raw.name ?? "",
    type: raw.type === "color" ? "color" : "text",
    position: raw.position ?? 0,
    values: (raw.values ?? [])
      .map((v, index) => ({
        _id: String(v._id ?? index),
        value: v.value ?? "",
        ...(v.colorCode ? { colorCode: v.colorCode } : {}),
        position: v.position ?? index,
      }))
      .sort((a, b) => a.position - b.position),
  };
}

async function fetchGlobalVariants(): Promise<GlobalVariantOption[]> {
  const data = await apiClient.get<{ variants?: RawGlobalVariant[] }>(
    "/api/global-variants",
    { query: { active: 1 } },
  );
  return (Array.isArray(data?.variants) ? data.variants : [])
    .map(normalize)
    .sort((a, b) => a.position - b.position);
}

/**
 * Loads the active option templates for the option editors, stale-while-
 * revalidate: the last-known list (module cache) paints instantly, and the
 * list is refetched on mount and on window focus, so a template edited on the
 * Options page shows up as soon as you come back to the product form.
 */
export function useGlobalVariants(): {
  variants: GlobalVariantOption[];
  loading: boolean;
} {
  const [variants, setVariants] = useState<GlobalVariantOption[]>(cache ?? []);
  // Only the very first load counts as loading; revalidations paint over the
  // cached list silently.
  const [loading, setLoading] = useState(cache === null);

  useEffect(() => {
    let cancelled = false;

    const revalidate = () => {
      (inflight ??= fetchGlobalVariants())
        .then((data) => {
          cache = data;
          if (!cancelled) setVariants(data);
        })
        .catch((error) => {
          // Templates are a convenience: without them the editor still works.
          console.error("Failed to load option templates:", error);
        })
        .finally(() => {
          inflight = null;
          if (!cancelled) setLoading(false);
        });
    };

    revalidate();
    window.addEventListener("focus", revalidate);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", revalidate);
    };
  }, []);

  return { variants, loading };
}
