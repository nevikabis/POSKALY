"use client";

import { registerReceiptSlot } from "@/components/pos/receipt-slots";

/**
 * BT port wave 1 (grocery, the shared `weights` switch): each weighed line's gross, tare and net on the receipt
 * ("1.250 − 0.050 = 1.200 kg"), from the sale as the server wrote it.
 */

interface WeighedLine {
  name: string;
  unit?: string;
  decimals?: number;
  qty: number;
  weight?: { gross: number; tare: number; tareSource: string };
}

registerReceiptSlot({
  name: "bt-weights",
  printedLines: (sale) => {
    const lines = ((sale as { lines?: WeighedLine[] } | null)?.lines ?? []).filter((line) => line.weight);
    return lines.map((line) => {
      const places = Math.max(0, Math.min(6, line.decimals ?? 3));
      const n = (value: number) => value.toFixed(places);
      return { label: line.name, value: `${n(line.weight!.gross)} − ${n(line.weight!.tare)} = ${n(line.qty)} ${line.unit ?? ""}`.trim() };
    });
  },
});

export {};
