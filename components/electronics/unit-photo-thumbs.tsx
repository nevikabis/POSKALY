"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { api, native } from "@/lib/api/native";

/** Each file's display link, read once per file (the files service's public or signed link). */
export function useFileLinks(fileIds: readonly string[]): Record<string, string> {
  const [links, setLinks] = useState<Record<string, string>>({});
  const key = fileIds.join(",");
  useEffect(() => {
    let live = true;
    for (const id of fileIds) {
      if (links[id]) continue;
      native(api.GET("/api/v1/files/{id}", { params: { path: { id } } }))
        .then((file) => live && setLinks((current) => ({ ...current, [id]: (file.publicUrl ?? file.url) as string })))
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return links;
}

/**
 * BT E (D-775): a unit's condition photos at the till's pick. A "Photos (n)" toggle under the unit's grade; open, the
 * thumbnails in a row, each opening the full photo in a new tab. Nothing while the unit has none.
 */
export function UnitPhotoThumbs({ fileIds }: { fileIds: readonly string[] }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [open, setOpen] = useState(false);
  const links = useFileLinks(open ? fileIds : []);
  if (fileIds.length === 0) return null;
  return (
    <div className="px-3 pb-2" data-till-unit-photos={fileIds.length}>
      <button type="button" className="text-xs text-primary underline-offset-2 hover:underline" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        {tSafe("electronics.photos.till", "Photos ({count})", { count: fileIds.length })}
      </button>
      {open ? (
        <div className="mt-1 flex gap-1 overflow-x-auto">
          {fileIds.map((id) =>
            links[id] ? (
              <a key={id} href={links[id]} target="_blank" rel="noreferrer" className="shrink-0">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={links[id]} alt={tSafe("electronics.photos.photo", "Photo")} className="size-16 rounded border object-cover" />
              </a>
            ) : (
              <span key={id} className="size-16 shrink-0 animate-pulse rounded border bg-muted" />
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}
