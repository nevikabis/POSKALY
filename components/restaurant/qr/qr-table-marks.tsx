"use client";

import { createContext, useContext, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Bell } from "@/components/icons/i/bell";
import { QrCode } from "@/components/icons/i/qr-code";

/**
 * rst-t6: the tables with a guest's QR order waiting or a call not answered, for the floor's tiles to mark ("QR order",
 * a bell). The till's floor provides it from `useQrFloor`; without a provider no table is marked.
 */
export interface QrTableMarksValue {
  orders: ReadonlySet<string>;
  calls: ReadonlySet<string>;
}

const NONE: QrTableMarksValue = { orders: new Set(), calls: new Set() };
const QrTableMarksContext = createContext<QrTableMarksValue>(NONE);

export function QrTableMarksProvider({ value, children }: { value: QrTableMarksValue; children: ReactNode }) {
  return <QrTableMarksContext.Provider value={value}>{children}</QrTableMarksContext.Provider>;
}

export function useQrTableMark(tableId: string): { order: boolean; call: boolean } {
  const marks = useContext(QrTableMarksContext);
  return { order: marks.orders.has(tableId), call: marks.calls.has(tableId) };
}

/** The table's QR marks: a "QR order" chip and a bell; nothing when it has neither. */
export function QrTableMark({ tableId }: { tableId: string }) {
  const t = useTranslations("restaurant.qr.floor");
  const mark = useQrTableMark(tableId);
  if (!mark.order && !mark.call) return null;
  return (
    <span className="inline-flex items-center gap-1">
      {mark.order ? (
        <span className="inline-flex items-center gap-0.5 rounded-full bg-sky-600 px-1.5 py-0.5 text-[10px] font-semibold text-white" data-table-qr-order="">
          <QrCode className="size-3" aria-hidden />
          {t("badge")}
        </span>
      ) : null}
      {mark.call ? (
        <span className="inline-flex rounded-full bg-amber-500 p-0.5 text-white" data-table-qr-call="" title={t("callBadge")}>
          <Bell className="size-3" aria-hidden />
          <span className="sr-only">{t("callBadge")}</span>
        </span>
      ) : null}
    </span>
  );
}
