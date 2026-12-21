"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { registerTillExtension, type TillExtensionContext } from "@/components/pos/till-extensions";
import { markPackageUse, usePackageState } from "@/components/pos/packages/package-store";
import { takeLabCart } from "@/components/clinic/lab-till";
import { comboCartFields } from "@/lib/pos/combo-cart";
import { toTillCustomer } from "@/lib/pos/till-customer";
import type { POSCartItem, POSProduct } from "@/lib/pos/pos-types";
import { takeAppointmentCart } from "./till-handoff";

/**
 * BT port wave 5: the till's side of posmic's appointment and lab handoff (posmic pos-terminal + cart-sources host). The
 * calendar's "Complete and take payment" opens `/pos?appointment=<id>`, the lab page's "Bill" opens `/pos?lab=<orderId>`;
 * each stashed its cart in sessionStorage (./till-handoff.ts, ../clinic/lab-till.ts). Read once: the customer is attached,
 * the lines go in at the prices handed over, and a line the drawer marked "Use package" takes that package once the
 * customer's packages are read. The sale hook (lib/appointments/sale-hooks.ts) then links the sale to the appointment and
 * bills the lab tests. Online only. No deposit: online deposits are not ported (wave 7 is dropped).
 */

type Handoff = {
  customerId: string;
  locationId: string;
  lines: Array<{ key: string; productId: string; name: string; unitPrice: number; holdingId: string | null }>;
};

function readHandoff(): Handoff | null {
  const url = new URL(window.location.href);
  const appointment = url.searchParams.get("appointment");
  const lab = url.searchParams.get("lab");
  if (!appointment && !lab) return null;
  url.searchParams.delete("appointment");
  url.searchParams.delete("lab");
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  if (lab) {
    const cart = takeLabCart(lab);
    return cart && { customerId: cart.customerId, locationId: cart.locationId, lines: cart.lines.map((line) => ({ key: `lab:${line.labOrderId}:${line.labOrderItemId}`, productId: line.productId, name: line.name, unitPrice: line.unitPrice, holdingId: null })) };
  }
  const cart = takeAppointmentCart(appointment ?? undefined);
  // Clinic port B (posmic CLN-B, D-942): "Bill the visit" hands the visit's unbilled tests beside the consultation: one bill.
  const tests = (cart?.labLines ?? []).map((line) => ({ key: `lab:${line.labOrderId}:${line.labOrderItemId}`, productId: line.productId, name: line.name, unitPrice: line.unitPrice, holdingId: null }));
  return cart && { customerId: cart.customerId, locationId: cart.locationId, lines: [...cart.lines.map((line) => ({ key: `appointment:${cart.appointmentId}:${line.appointmentItemId}`, productId: line.productId, name: line.name, unitPrice: line.unitPrice, holdingId: line.holdingId })), ...tests] };
}

function TillHandoffHost(ctx: TillExtensionContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const started = useRef(false);
  const marks = useRef<Array<{ lineId: string; holdingId: string }>>([]);
  const packages = usePackageState();

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    let handoff: Handoff | null = null;
    try {
      handoff = readHandoff();
    } catch {
      return;
    }
    if (!handoff || handoff.lines.length === 0) return;
    const taken = handoff;
    if (ctx.isOffline) {
      toast.error(tSafe("appointments.till.offline", "The till is offline: add the services by hand, or try again once it is back online."));
      return;
    }
    if (taken.locationId !== ctx.branchId) toast.warning(tSafe("appointments.till.otherBranch", "This was booked at another branch: the sale is made at this till's branch."));
    void (async () => {
      try {
        const ids = Array.from(new Set(taken.lines.map((line) => line.productId)));
        const [productsRes, customerRes] = await Promise.all([
          fetch(`/api/pos/products?${new URLSearchParams({ registerId: ctx.registerId, ids: ids.join(",") }).toString()}`),
          fetch(`/api/customers/search?${new URLSearchParams({ id: taken.customerId }).toString()}`),
        ]);
        const productsJson = (await productsRes.json().catch(() => null)) as { success?: boolean; data?: { products?: POSProduct[] } } | null;
        const customerJson = (await customerRes.json().catch(() => null)) as { success?: boolean; data?: { customers?: Parameters<typeof toTillCustomer>[0][] } } | null;
        const found = customerJson?.success ? customerJson.data?.customers?.[0] : undefined;
        if (found) ctx.onCustomerChange(toTillCustomer(found));
        const products = productsJson?.success ? (productsJson.data?.products ?? []) : [];
        let missing = 0;
        for (const line of taken.lines) {
          const product = products.find((entry) => entry._id === line.productId) ?? ctx.productById?.(line.productId);
          if (!product) {
            missing += 1;
            continue;
          }
          const item: POSCartItem = {
            id: line.key,
            productId: line.productId,
            kind: product.kind ?? "service",
            name: line.name || product.name,
            price: line.unitPrice,
            listPrice: line.unitPrice,
            shelfPrice: line.unitPrice,
            quantity: 1,
            unit: product.unit ?? { name: "item", symbol: "", decimals: 0 },
            maxStock: product.stock ?? 0,
            taxGroupId: product.taxGroupId ?? null,
            chargeTax: product.chargeTax ?? false,
            ...comboCartFields(product),
          };
          ctx.addLine?.(item);
          if (line.holdingId) marks.current.push({ lineId: line.key, holdingId: line.holdingId });
        }
        if (missing > 0) toast.warning(tSafe("appointments.till.missing", "{count} item(s) are not sold at this till and were left out.", { count: missing }));
      } catch {
        toast.error(tSafe("appointments.till.failed", "The services could not be brought to the till: add them by hand."));
      }
    })();
  }, [ctx, tSafe]);

  // A line marked "Use package" in the drawer takes its package once the customer's packages are read and the line is in.
  useEffect(() => {
    if (marks.current.length === 0) return;
    if (packages.status === "error") {
      marks.current = [];
      return;
    }
    if (packages.status !== "ready") return;
    marks.current = marks.current.filter((mark) => {
      if (!packages.lines.some((line) => line.id === mark.lineId)) return true;
      markPackageUse(mark.lineId, mark.holdingId);
      return false;
    });
  }, [packages]);

  return null;
}

registerTillExtension({ name: "appointment-handoff", host: TillHandoffHost });
