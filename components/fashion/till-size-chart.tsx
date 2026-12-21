"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { SizeChartTable } from "@/components/fashion/size-chart-table";
import { Button } from "@/components/ui/button";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import type { SizeChart } from "@/lib/fashion/fashion-view";

/**
 * BT T2 Fashion (D-766): the till's Size chart, for the customer: the product's own chart, else its category's, read when
 * asked (online only: `GET /fashion/products/:id/size-chart`, `pos.access`), in cm or inches. "No size chart" when it has
 * none.
 */
export function TillSizeChartButton({ productId }: { productId: string }) {
  const t = useTranslations("fashion.chart");
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ chart: SizeChart | null; error?: string } | null>(null);

  async function show() {
    setOpen(true);
    setState(null);
    try {
      const answer = await native(api.GET("/api/v1/fashion/products/{id}/size-chart", { params: { path: { id: productId } } }));
      setState({ chart: answer.chart });
    } catch (error) {
      setState({ chart: null, error: describeApiError(error, t("loadFailed")) });
    }
  }

  return (
    <>
      <Button type="button" size="sm" variant="outline" onClick={() => void show()} data-till-size-chart="">
        {t("open")}
      </Button>
      {open ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-label={t("open")} onClick={(event) => event.target === event.currentTarget && setOpen(false)}>
          <div className="w-full max-w-lg space-y-3 rounded-xl border bg-background p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold">{state?.chart?.name ?? t("open")}</h3>
              <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(false)}>
                {t("close")}
              </Button>
            </div>
            {state === null ? (
              <p className="text-sm text-muted-foreground">{t("loading")}</p>
            ) : state.error ? (
              <p className="text-sm text-destructive">{state.error}</p>
            ) : state.chart ? (
              <SizeChartTable chart={state.chart} />
            ) : (
              <p className="text-sm text-muted-foreground">{t("none")}</p>
            )}
          </div>
        </div>
      ) : null}
    </>
  );
}
