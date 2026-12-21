"use client";

import { useCallback, useState } from "react";
import { useTranslations } from "next-intl";
import { apiFetch } from "@/lib/api/fetch";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { Copy } from "@/components/icons/i/copy";
import { Download } from "@/components/icons/i/download";
import { FileText } from "@/components/icons/i/file-text";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ExpiredLinkActions, PublicDocumentCard, PublicPage, PublicStateCard, type PublicShop } from "@/components/patterns/public-page";
import type { PublicDownload } from "./digital-client";
import { formatBytes } from "./use-load";

type Envelope<T> = { success: true; data: T } | { success: false; code?: string; message?: string };

async function call<T>(handle: string, token: string, post: boolean): Promise<T> {
  const response = await apiFetch(`/api/v1/public/downloads/${encodeURIComponent(token)}${post ? "/download" : ""}`, {
    method: post ? "POST" : "GET",
    credentials: "omit",
    cache: "no-store",
    headers: { "X-Tenant-Handle": handle, ...(post ? { "content-type": "application/json", "idempotency-key": `dl-${token.slice(1, 13)}-${Date.now()}` } : {}) },
    ...(post ? { body: "{}" } : {}),
  });
  const json = (await response.json().catch(() => null)) as Envelope<T> | null;
  if (!response.ok || !json || !json.success) throw new Error(json && !json.success && json.message ? json.message : "DOWNLOAD_FAILED");
  return json.data;
}

/**
 * DG6 Download page (`/{handle}/download/{token}`), K16 `PublicPage` narrow with a `PublicDocumentCard`: what the customer
 * bought, as a file (Primary "Download", "3 of 5 downloads left", the expiry), a code (the code in mono, "Copy code", the shop's
 * instructions) or a credit ("Br 500.00 credit added", "Open your account"). Ended links are `PublicStateCard`s: expired, used
 * up, refunded, not found. Opening the page counts nothing; each download counts. Phone: the Primary sits in the sticky bar.
 * No sign-in; the link is the key, so the page is `noindex` and never shows anything but this one purchase.
 */
export function DownloadPage({ handle, token, shop, locale, initial }: { handle: string; token: string; shop: PublicShop; locale: string; initial: PublicDownload | null }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [view, setView] = useState<PublicDownload | null>(initial);
  const [failed, setFailed] = useState(initial === null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const retry = useCallback(async () => {
    setLoading(true);
    try {
      setView(await call<PublicDownload>(handle, token, false));
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [handle, token]);

  const title = tSafe("cg3Dg.public.pageTitle", "Your purchase");
  const wrap = (body: React.ReactNode) => (
    <PublicPage shop={shop} width="narrow" title={title}>
      {body}
    </PublicPage>
  );
  const date = (iso: string | null) => (iso ? new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" }).format(new Date(iso)) : "");

  if (loading && !view) return wrap(<Skeleton className="h-72 w-full" />);
  if (failed || !view) return wrap(<PublicStateCard kind="error" title={tSafe("cg3Dg.public.errorTitle", "We could not load this page")} actions={<Button onClick={() => void retry()}>{tSafe("cg3Dg.retry", "Try again")}</Button>} />);

  const contact = <ExpiredLinkActions phone={view.shop.phone ?? shop.contact?.phone} email={view.shop.email ?? shop.contact?.email} />;
  const shopName = view.shop.name || shop.name;
  if (view.state === "not_found") return wrap(<PublicStateCard kind="not_found" title={tSafe("cg3Dg.public.notFound", "We could not find this purchase")} body={tSafe("cg3Dg.public.notFoundHelp", "Check the link, or ask the shop for a new one.")} />);
  if (view.state === "expired") return wrap(<PublicStateCard kind="expired" shopName={shopName} title={tSafe("cg3Dg.public.expired", "This link has expired")} body={tSafe("cg3Dg.public.askNew", "Ask {shop} for a new link", { shop: shopName })} actions={contact} />);
  if (view.state === "used_up") return wrap(<PublicStateCard kind="done" title={tSafe("cg3Dg.public.usedUp", "You have used all {n} downloads", { n: view.maxDownloads ?? 0 })} body={tSafe("cg3Dg.public.askNew", "Ask {shop} for a new link", { shop: shopName })} actions={contact} />);
  // BT T2 (D-772): a purchase the shop checks first, or one it refused: nothing to show yet, or ever.
  if (view.state === "held") return wrap(<PublicStateCard kind="closed" title={tSafe("digitalReview.publicHeldTitle", "Your purchase is being checked")} body={tSafe("digitalReview.publicHeld", "{shop} checks this order before it is sent. Open this link again once they have approved it.", { shop: shopName })} actions={contact} />);
  if (view.state === "declined") return wrap(<PublicStateCard kind="closed" title={tSafe("digitalReview.publicDeclinedTitle", "This purchase was not approved")} body={tSafe("digitalReview.publicDeclined", "{shop} did not approve this order, so nothing will be sent. Ask them about your refund.", { shop: shopName })} actions={contact} />);
  if (view.state === "refunded") return wrap(<PublicStateCard kind="done" title={tSafe("cg3Dg.public.refundedTitle", "This purchase was refunded")} body={tSafe("cg3Dg.public.refunded", "This purchase was refunded, so the download is closed.")} actions={contact} />);

  const meta = tSafe("cg3Dg.public.meta", "Bought at {shop} on {date} · {sale}", { shop: shopName, date: date(view.boughtAt), sale: view.saleNumber ?? "" });
  const trust = tSafe("cg3Dg.public.secure", "Secure page from {shop}", { shop: shopName });

  const download = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await call<{ url: string; downloadsLeft: number }>(handle, token, true);
      setView((current) => (current ? { ...current, downloadsLeft: result.downloadsLeft } : current));
      window.location.assign(result.url);
    } catch (cause) {
      setError(cause instanceof Error && cause.message !== "DOWNLOAD_FAILED" ? cause.message : tSafe("cg3Dg.public.downloadFailed", "The download did not start. Try again."));
      void retry();
    } finally {
      setBusy(false);
    }
  };

  const copy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError(tSafe("cg3Dg.public.copyFailed", "Select the code and copy it by hand."));
    }
  };

  if (view.kind === "file" && view.file) {
    return wrap(
      <PublicDocumentCard
        title={view.product ?? title}
        meta={meta}
        trust={trust}
        {...(view.expiresOn ? { expiresOn: date(`${view.expiresOn}T00:00:00Z`) } : {})}
        primary={
          <Button onClick={() => void download()} disabled={busy} data-testid="download-primary">
            <Download className="me-1.5 size-4" aria-hidden />
            {tSafe("cg3Dg.public.download", "Download")}
          </Button>
        }
      >
        <div className="flex items-center gap-3 rounded-card border border-border p-3">
          <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-control bg-subtle text-ink-2">
            <FileText className="size-5" />
          </span>
          <div className="min-w-0">
            <p className="truncate text-body font-medium">{view.file.name}</p>
            <p className="text-small text-ink-2">{formatBytes(view.file.size)}</p>
          </div>
        </div>
        {view.region ? <p className="text-small font-medium text-status-warning-ink" data-testid="download-region">{view.region}</p> : null}
        <p className="text-small text-ink-2" role="status">
          {tSafe("cg3Dg.public.left", "{n} of {max} downloads left", { n: view.downloadsLeft ?? 0, max: view.maxDownloads ?? 0 })}
        </p>
        {error ? <p className="text-small text-status-danger-ink" role="alert">{error}</p> : null}
      </PublicDocumentCard>,
    );
  }

  if (view.kind === "code") {
    return wrap(
      <PublicDocumentCard
        title={tSafe("cg3Dg.public.codeTitle", "Your code for {product}", { product: view.product ?? "" })}
        meta={meta}
        trust={trust}
        primary={
          view.code ? (
            <Button onClick={() => void copy(view.code!)} data-testid="download-copy">
              {copied ? <CircleCheck className="me-1.5 size-4" aria-hidden /> : <Copy className="me-1.5 size-4" aria-hidden />}
              {copied ? tSafe("cg3Dg.public.copied", "Copied") : tSafe("cg3Dg.public.copy", "Copy code")}
            </Button>
          ) : undefined
        }
      >
        {view.code ? <p className="select-all break-all rounded-card bg-subtle px-4 py-3 font-mono text-figure-m leading-7" data-testid="download-code">{view.code}</p> : <p className="text-body">{tSafe("cg3Dg.public.codeSoon", "Your code is being prepared. Open this page again in a few minutes.")}</p>}
        {view.instructions ? <p className="whitespace-pre-line text-small text-ink-2">{view.instructions}</p> : null}
        {view.region ? <p className="text-small font-medium text-status-warning-ink" data-testid="download-region">{view.region}</p> : null}
        {error ? <p className="text-small text-status-danger-ink" role="alert">{error}</p> : null}
      </PublicDocumentCard>,
    );
  }

  if (view.kind === "credit" && view.credit) {
    return wrap(
      <PublicDocumentCard
        title={tSafe("cg3Dg.public.creditTitle", "{amount} credit added", { amount: `${view.credit.amount} ${view.credit.unit}`.trim() })}
        meta={meta}
        trust={trust}
      >
        <p className="text-body">{tSafe("cg3Dg.public.creditHelp", "It is on your account for {product}.", { product: view.product ?? "" })}</p>
        {view.credit.expiresOn ? <p className="text-small text-ink-2">{tSafe("cg3Dg.public.creditExpires", "Use it before {date}.", { date: date(`${view.credit.expiresOn}T00:00:00Z`) })}</p> : null}
        {view.region ? <p className="text-small font-medium text-status-warning-ink" data-testid="download-region">{view.region}</p> : null}
      </PublicDocumentCard>,
    );
  }

  return wrap(<PublicStateCard kind="done" title={view.product ?? title} body={tSafe("cg3Dg.public.delivered", "This purchase has been delivered to your account.")} />);
}
