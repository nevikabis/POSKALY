"use client";

import { useCallback, useEffect, useState } from "react";
import QRCode from "qrcode";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Printer } from "@/components/icons/i/printer";
import { QrCode } from "@/components/icons/i/qr-code";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { EmptyState } from "@/components/common/empty-state";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { BranchChoice } from "@/lib/restaurant/restaurant-view";
import type { QrCardSettings } from "@/lib/settings/sections/restaurant";
import { NoBranch, RestaurantPageHeader } from "../restaurant-page-header";

/**
 * rst-t6 (posmic qr-codes-sheet + qr-card-face, one template): the tables' QR codes, a sheet of cards to print. Each card
 * names the shop, the headline (Settings → Restaurant → QR ordering), the table, the code, the three steps, the shop's ways
 * to pay (Settings → Payments, the tenders a guest pays with at the table) and the page's address. Printed, only the cards
 * are. A manager replaces a table's code (asked once: the old code stops at once, so its card must be printed again).
 * `printView`: the cards alone, and the print dialog opens by itself (/restaurant/qr-codes/print).
 */

interface QrCodeTable {
  id: string;
  name: string;
  seats: number;
  url: string | null;
  rotatedAt: string | null;
}

interface QrCodesRead {
  branch: { id: string; name: string };
  floors: Array<{ id: string; name: string; tables: QrCodeTable[] }>;
}

export interface QrCardShop {
  name: string;
  logoUrl: string | null;
  /** The tenders a guest can pay with at the table (Settings → Payments), as tender kinds. */
  payWays: readonly string[];
}

function QrImage({ url, size = 180 }: { url: string; size?: number }) {
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void QRCode.toString(url, { type: "svg", margin: 1, errorCorrectionLevel: "M" }).then((text) => live && setSvg(text));
    return () => {
      live = false;
    };
  }, [url]);
  return <div style={{ width: size, height: size }} className="bg-white [&>svg]:size-full" aria-hidden dangerouslySetInnerHTML={svg ? { __html: svg } : undefined} />;
}

export function QrCardFace({ table, branchName, card, shop }: { table: QrCodeTable; branchName: string; card: QrCardSettings; shop: QrCardShop }) {
  const t = useTranslations("restaurant.qr.card");
  return (
    <article className="flex w-[90mm] break-inside-avoid flex-col items-center gap-2 rounded-xl border-2 border-black bg-white p-4 text-center text-black" data-qr-card={table.id}>
      {shop.logoUrl ? <img src={shop.logoUrl} alt="" className="h-10 object-contain" /> : <p className="text-lg font-bold">{shop.name}</p>}
      {card.headline ? <p className="text-xl font-semibold leading-tight">{card.headline}</p> : null}
      {card.subline ? <p className="text-sm">{card.subline}</p> : null}
      <span className="rounded-full bg-black px-4 py-1 text-lg font-bold text-white">{t("table", { table: table.name })}</span>
      {table.url ? <QrImage url={table.url} /> : <p className="py-16 text-sm">{t("noCode")}</p>}
      {card.showSteps ? (
        <ol className="flex w-full justify-around text-xs">
          <li>1. {t("steps.scan")}</li>
          <li>2. {t("steps.order")}</li>
          <li>3. {t("steps.pay")}</li>
        </ol>
      ) : null}
      {card.showPayNames && shop.payWays.length > 0 ? <p className="text-xs" data-qr-card-pay-names="">{t("payWith", { names: shop.payWays.map((way) => t.has(`ways.${way}`) ? t(`ways.${way}`) : way).join(", ") })}</p> : null}
      <p className="text-[10px] text-neutral-600">{branchName}</p>
      {table.url ? <p className="break-all font-mono text-[9px] text-neutral-500">{table.url}</p> : null}
    </article>
  );
}

export function QrCodesSheet({
  branches,
  branch,
  floorId = null,
  tableId = null,
  canRotate,
  card,
  shop,
  printView = false,
}: {
  branches: readonly BranchChoice[];
  branch: BranchChoice | null;
  floorId?: string | null;
  tableId?: string | null;
  canRotate: boolean;
  card: QrCardSettings;
  shop: QrCardShop;
  printView?: boolean;
}) {
  const t = useTranslations("restaurant.qr.codes");
  const [sheet, setSheet] = useState<QrCodesRead | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rotating, setRotating] = useState<QrCodeTable | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!branch) return;
    try {
      setSheet(await apiClient.get<QrCodesRead>("/api/restaurant/qr/codes", { query: { locationId: branch.id, ...(floorId ? { floorId } : {}), ...(tableId ? { tableId } : {}) } }));
      setError(null);
    } catch (cause) {
      setError(describeApiError(cause, t("loadFailed")));
    }
  }, [branch, floorId, tableId, t]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (printView && sheet) {
      const timer = window.setTimeout(() => window.print(), 600);
      return () => window.clearTimeout(timer);
    }
  }, [printView, sheet]);

  const rotate = async () => {
    if (!rotating) return;
    setBusy(true);
    try {
      await apiClient.post(`/api/restaurant/tables/${rotating.id}/qr`);
      toast.success(t("rotated", { table: rotating.name }));
      setRotating(null);
      await load();
    } catch (cause) {
      toast.error(describeApiError(cause, t("rotateFailed")));
    } finally {
      setBusy(false);
    }
  };

  const tables = sheet?.floors.flatMap((floor) => floor.tables) ?? [];
  const printHref = branch ? `/restaurant/qr-codes/print?branch=${encodeURIComponent(branch.id)}${floorId ? `&floor=${floorId}` : ""}${tableId ? `&table=${tableId}` : ""}` : "#";

  if (printView) {
    return (
      <div className="flex flex-wrap justify-center gap-4 bg-white p-4 print:p-0" data-qr-print="">
        {sheet ? tables.map((table) => <QrCardFace key={table.id} table={table} branchName={sheet.branch.name} card={card} shop={shop} />) : <Loader2 className="size-6 animate-spin" />}
      </div>
    );
  }

  return (
    <div className="space-y-4" data-qr-codes={branch?.id ?? ""}>
      <RestaurantPageHeader
        icon={QrCode}
        title={t("title")}
        description={t("blurb")}
        branches={branches}
        branch={branch}
        primary={
          tables.length > 0 ? (
            <Button asChild>
              <Link href={printHref} target="_blank" data-qr-print-link="">
                <Printer className="size-4" />
                {t("print")}
              </Link>
            </Button>
          ) : undefined
        }
      />
      {!branch ? (
        <NoBranch choose={branches.length > 1} />
      ) : error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : !sheet ? (
        <Loader2 className="size-6 animate-spin" />
      ) : tables.length === 0 ? (
        <div className="bg-card rounded-card shadow-card border">
          <EmptyState kind="empty" icon={<QrCode />} title={t("empty")} />
        </div>
      ) : (
        sheet.floors.map((floor) => (
          <section key={floor.id} className="space-y-2">
            <h2 className="text-base font-semibold">{floor.name}</h2>
            <div className="flex flex-wrap gap-4">
              {floor.tables.map((table) => (
                <div key={table.id} className="space-y-2">
                  <QrCardFace table={table} branchName={sheet.branch.name} card={card} shop={shop} />
                  {canRotate ? (
                    <Button variant="outline" size="sm" className="w-full" onClick={() => setRotating(table)} data-qr-rotate={table.id}>
                      <RefreshCw className="size-4" />
                      {table.url ? t("rotate") : t("make")}
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          </section>
        ))
      )}
      <ConfirmDialog
        open={rotating !== null}
        onOpenChange={(open) => !open && setRotating(null)}
        onConfirm={() => void rotate()}
        type="danger"
        title={t("rotateTitle", { table: rotating?.name ?? "" })}
        description={t("rotateHelp")}
        confirmText={t("rotateConfirm")}
        loading={busy}
      />
    </div>
  );
}
