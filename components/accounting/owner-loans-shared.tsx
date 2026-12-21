"use client";

import { useCallback } from "react";
import { cashShortOf, useCashShort } from "@/components/accounting/cash-short";
import { generateId } from "@/components/catalog/option-helpers";
import { isKeptRefusal } from "@/lib/api/client";
import { buildCsv } from "@/lib/exports/csv";

/**
 * What the owner's money and loans screens share (Money review gap 16): the
 * cash guard's "record anyway?" round trip, the date picker's limit, and a
 * CSV of what a list shows.
 */

/** A calendar day as a Date at local midnight, for the date picker's limit. */
export function dayToDate(day: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date!);
}

/** Saves rows as a CSV file (a byte-order mark first, so a spreadsheet reads the text as UTF-8). */
export function downloadCsv(name: string, headers: string[], rows: Array<Array<unknown>>): void {
  const url = URL.createObjectURL(new Blob([`﻿${buildCsv(headers, rows)}`], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

/**
 * Sends a write that money leaves a cash account by. When the books say the
 * cash is short (409 `CASH_SHORT`), someone who keeps the books is asked
 * whether it really left and the write goes again with `allowOverdraw`, under
 * a new request key (the server keeps the refusal for the old one); anyone
 * else is told why. Resolves to the result, or null when nothing was saved
 * and the person was already told. Other errors are thrown, with
 * `renewKey` called first when the server keeps that refusal.
 */
export function useCashGuardedPost() {
  const cashShort = useCashShort();
  const { askAnyway, message } = cashShort;
  return useCallback(
    async <T,>(
      send: (key: string, allowOverdraw: boolean) => Promise<T>,
      { key: firstKey, renewKey, onRefused }: { key: string; renewKey: (key: string) => void; onRefused: (message: string) => void },
    ): Promise<T | null> => {
      let key = firstKey;
      let allowOverdraw = false;
      for (;;) {
        try {
          return await send(key, allowOverdraw);
        } catch (error) {
          const short = cashShortOf(error);
          if (!short) {
            if (isKeptRefusal(error)) renewKey(`owner-loans-${generateId()}`);
            throw error;
          }
          key = `owner-loans-${generateId()}`;
          renewKey(key);
          if (!allowOverdraw && short.canOverride && (await askAnyway(short))) {
            allowOverdraw = true;
            continue;
          }
          if (!short.canOverride) onRefused(message(short));
          return null;
        }
      }
    },
    [askAnyway, message],
  );
}
