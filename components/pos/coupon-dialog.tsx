"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { TicketPercent } from "@/components/icons/i/ticket-percent";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import { normalizeCouponCode } from "@/lib/marketing/coupons/coupon-rules";

/**
 * "Apply coupon" at the till and on the back-office invoice (docs/CRM_PLAN.md
 * §4.10): a code checked by the server against the lines and the customer
 * (POST /api/marketing/coupons/check), never by the till alone. The sale then
 * carries only the code (`coupon.code`); createSale checks it again and takes
 * its use. While a coupon is on, a change to the lines or the customer checks
 * it again (`useCouponRecheck`), so the till's total stays the server's.
 *
 * Online only: the till hides the button offline, a sale with a coupon is
 * never queued, and a coupon on the screen when the till goes offline comes off.
 */

/** A coupon the server accepted for these lines and this customer. */
export interface AppliedCoupon {
  couponId: string;
  name: string;
  /** Normalized, as the sale sends it. */
  code: string;
  /** The sale discount it gives, as computeSaleTotals takes it. */
  discount: { type: "percent" | "amount"; value: number };
  /** What it takes off this sale now. */
  amount: number;
  /** The sale's total with it (tax and rounding included), and its least once cash rounding works, as quoteSaleTotal answers. */
  total: number;
  lowestTotal: number;
  /** The gift card lines' part of the total. */
  giftCardLines: number;
}

/** What a code is checked against: the branch, the customer, the lines as the sale will send them. */
export interface CouponCheckBody {
  locationId: string;
  customerId: string | null;
  lines: {
    productId: string;
    variantId: string | null;
    qty: number;
    price: number | null;
    lineDiscount: { type: "percent" | "amount"; value: number } | null;
  }[];
}

type CheckedCoupon = Omit<AppliedCoupon, "couponId" | "total" | "lowestTotal" | "giftCardLines"> & { id: string };

/** Asks the server whether `code` applies; throws the refusal (`ApiClientError`, its message in the page's language). */
export async function checkCoupon(code: string, body: CouponCheckBody): Promise<AppliedCoupon> {
  const answer = await apiClient.post<{ total: number; lowestTotal: number; giftCardLines: number; coupon: CheckedCoupon | null }>("/api/marketing/coupons/check", {
    code,
    ...body,
  });
  if (!answer.coupon) throw new ApiClientError("This coupon code is not valid", { status: 400 });
  const { id, ...rest } = answer.coupon;
  return { ...rest, couponId: id, total: answer.total, lowestTotal: answer.lowestTotal, giftCardLines: answer.giftCardLines };
}

/** Whether the till offers "Apply coupon": coupons switched on (Settings → Marketing) and the till online. */
export function tillOffersCoupon(switchedOn: boolean | undefined, isOffline: boolean): boolean {
  return switchedOn === true && !isOffline;
}

/** How long a change to the lines settles before the coupon is checked again. */
const RECHECK_DELAY_MS = 600;

/**
 * Checks the applied coupon again whenever what it was checked against
 * changes. A refusal takes it off (`onRefused` with the server's reason); a
 * new figure (a percent's most, say) replaces it. Nothing while no coupon is on.
 */
export function useCouponRecheck({
  coupon,
  body,
  onChecked,
  onRefused,
}: {
  coupon: AppliedCoupon | null;
  body: CouponCheckBody | null;
  onChecked: (coupon: AppliedCoupon) => void;
  onRefused: (message: string) => void;
}): void {
  const bodyKey = body ? JSON.stringify(body) : null;
  const code = coupon?.code ?? null;
  // The callbacks change every render; only what the coupon was checked against starts a check.
  const latest = React.useRef({ onChecked, onRefused });
  React.useEffect(() => {
    latest.current = { onChecked, onRefused };
  });
  const checkedKey = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!code || !bodyKey) {
      checkedKey.current = null;
      return;
    }
    const key = `${code}|${bodyKey}`;
    // Just applied with this very body, or checked already: nothing to ask.
    if (checkedKey.current === null) {
      checkedKey.current = key;
      return;
    }
    if (checkedKey.current === key) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      checkCoupon(code, JSON.parse(bodyKey) as CouponCheckBody)
        .then((next) => {
          if (stale) return;
          checkedKey.current = key;
          latest.current.onChecked(next);
        })
        .catch((error: unknown) => {
          if (stale) return;
          // A refusal takes the coupon off; a lost connection leaves it for the sale to check.
          if (error instanceof ApiClientError && error.status >= 400 && error.status < 500 && error.status !== 429) {
            checkedKey.current = null;
            latest.current.onRefused(describeApiError(error, ""));
          }
        });
    }, RECHECK_DELAY_MS);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [code, bodyKey]);
}

/** A code typed and checked: the form both the till's dialog and the invoice's card show. */
export function CouponCodeForm({
  body,
  onApplied,
  autoFocus = false,
  compact = false,
}: {
  body: CouponCheckBody | null;
  onApplied: (coupon: AppliedCoupon) => void;
  autoFocus?: boolean;
  compact?: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [code, setCode] = React.useState("");
  const [checking, setChecking] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);
  const normalized = normalizeCouponCode(code);

  const apply = async () => {
    if (!normalized || !body || checking) return;
    setChecking(true);
    setProblem(null);
    try {
      const checked = await checkCoupon(normalized, body);
      setCode("");
      onApplied(checked);
    } catch (error) {
      setProblem(describeApiError(error, tSafe("pos.coupon.checkFailed", "The coupon could not be checked. Try again.")));
    } finally {
      setChecking(false);
    }
  };

  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        void apply();
      }}
    >
      {compact ? null : (
        <label className="block text-xs font-medium uppercase tracking-wide text-muted-foreground" htmlFor="coupon-code-input">
          {tSafe("pos.coupon.codeLabel", "Coupon code")}
        </label>
      )}
      <div className="flex gap-2">
        <Input
          id="coupon-code-input"
          value={code}
          onChange={(event) => {
            setCode(event.target.value.toUpperCase());
            setProblem(null);
          }}
          placeholder="PLAT10"
          autoComplete="off"
          spellCheck={false}
          maxLength={40}
          autoFocus={autoFocus}
          aria-label={tSafe("pos.coupon.codeLabel", "Coupon code")}
          aria-invalid={problem ? true : undefined}
          className="h-11 rounded-xl font-mono text-sm uppercase tracking-wider"
          data-testid="coupon-code-input"
        />
        <Button type="submit" className="h-11 rounded-xl" disabled={!normalized || !body || checking} data-testid="coupon-apply">
          {checking ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
          {tSafe("pos.coupon.apply", "Apply")}
        </Button>
      </div>
      {problem ? (
        <p className="text-sm text-destructive" role="alert" data-testid="coupon-problem">
          {problem}
        </p>
      ) : null}
    </form>
  );
}

/** The till's "Apply coupon" dialog. */
export function POSCouponDialog({
  open,
  onOpenChange,
  body,
  onApplied,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  body: CouponCheckBody | null;
  onApplied: (coupon: AppliedCoupon) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4 animate-in fade-in duration-200"
      onClick={(event) => {
        if (event.target === event.currentTarget) onOpenChange(false);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={tSafe("pos.coupon.title", "Apply coupon")}
        className="bg-background w-full max-w-md rounded-2xl border shadow-2xl animate-in zoom-in-95 slide-in-from-bottom-2 duration-300"
        data-testid="pos-coupon-dialog"
      >
        <div className="flex items-center justify-between border-b px-5 py-4">
          <h2 className="inline-flex items-center gap-2 text-base font-semibold">
            <TicketPercent className="h-4 w-4 text-primary" />
            {tSafe("pos.coupon.title", "Apply coupon")}
          </h2>
          <Button variant="ghost" size="icon" className="h-8 w-8 rounded-full" onClick={() => onOpenChange(false)} aria-label={tSafe("pos.coupon.close", "Close")}>
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="space-y-3 p-5">
          <CouponCodeForm
            body={body}
            autoFocus
            onApplied={(coupon) => {
              onApplied(coupon);
              onOpenChange(false);
            }}
          />
          <p className="text-xs text-muted-foreground">
            {tSafe(
              "pos.coupon.hint",
              "The coupon comes off the whole sale, after the lines' own discounts. Choose the customer first if the coupon is for some customers only.",
            )}
          </p>
        </div>
      </div>
    </div>
  );
}
