"use client";

import * as React from "react";
import { ArrowLeft } from "@/components/icons/i/arrow-left";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { Clock } from "@/components/icons/i/clock";
import { Lock } from "@/components/icons/i/lock";
import { SearchX } from "@/components/icons/i/search-x";
import { X } from "@/components/icons/i/x";
import { buildCustomColorVars, contrastRatio } from "@/lib/branding/appearance-colors";
import { cn } from "@/lib/utils";
import { useTheme } from "@/providers/theme-provider";
import { Button } from "@/components/port/ui";
import { IconButton } from "@/components/ui/icon-button";
import { STATUS_CLASSES, type StatusEntry, type StatusFamily } from "@/lib/status-registry";
import { StatusMark } from "./status-mark";
import { useKitText } from "./kit-text";

export interface PublicShop {
  name: string;
  logoUrl?: string;
  /** The shop's brand colour: repaints the accent (DESIGN §3.4). */
  primaryColor?: string;
  /** The brand colour in the dark theme, where the business set one (Settings → Branding). */
  primaryColorDark?: string;
  contact?: { address?: string; phone?: string; email?: string };
  policies?: { label: string; href: string }[];
  homeHref?: string;
}

export { PublicWhiteLabelProvider } from "./public-white-label";

const WIDTHS ={ narrow: "max-w-[560px]", regular: "max-w-[760px]", wide: "max-w-[1200px]" } as const;

/** The brand's colour variables; a colour under 3:1 on white falls back to the default ring so focus stays visible. */
function brandStyle(primary?: string): React.CSSProperties | undefined {
  if (!primary) return undefined;
  const vars = buildCustomColorVars({ primary });
  if (contrastRatio(primary, "#ffffff") < 3) delete vars["--ring"];
  return vars as React.CSSProperties;
}

/** K16 PublicPage: the frame of every page a customer or buyer opens outside the app, wearing the shop's brand. */
export function PublicPage({
  shop,
  width,
  mode = "page",
  step,
  onBack,
  onClose,
  headerEnd,
  title,
  surface = "background",
  footInset,
  subtitle,
  children,
}: {
  shop: PublicShop;
  /** The page's column: narrow (560) for a page, wide (1200) for a flow, which holds the Wizard's step list and summary. */
  width?: keyof typeof WIDTHS;
  mode?: "page" | "flow";
  /** Flow mode: "Step 2 of 5". */
  step?: { n: number; total: number };
  onBack?: () => void;
  onClose?: () => void;
  /** Portal tabs at 1024+, the CartButton, language select, sign in or the avatar menu. */
  headerEnd?: React.ReactNode;
  /** Sets `document.title` to "{title} · {shop}". */
  title?: string;
  /** The page's ground: the tinted background (default), or white (`card`) for a list read top to bottom, as the guest menu (POS-071 v2 §3). */
  surface?: "background" | "card";
  /** Room kept under the footer for bars the page fixes to the screen's foot (a tab bar, a basket bar), as a padding class, so they never cover the shop's name and contact (POS-071 pass 3). */
  footInset?: string;
  /**
   * A second line under the shop's name in the header, where the guest is (POS-086: "Table T1 · Main Branch" on a table's
   * menu). With it the logo is a mark beside the name, 28 high and at most 72 wide, so a wide wordmark never outsizes the name.
   */
  subtitle?: React.ReactNode;
  children: React.ReactNode;
}) {
  const k = useKitText();
  const dark = useTheme().resolvedTheme === "dark";
  React.useEffect(() => {
    if (title) document.title = `${title} · ${shop.name}`;
  }, [title, shop.name]);

  const logo = shop.logoUrl ? (
    // eslint-disable-next-line @next/next/no-img-element
    // With a subtitle the mark may shrink (object-contain keeps its shape): at 200% text the header's buttons keep their room.
    <img src={shop.logoUrl} alt="" className={subtitle ? "h-7 w-auto min-w-0 max-w-[4.5rem] object-contain" : "h-8 max-w-40 object-contain"} />
  ) : (
    <span aria-hidden className="flex size-8 items-center justify-center rounded-tile bg-action text-small font-semibold uppercase text-action-foreground">
      {shop.name.slice(0, 1)}
    </span>
  );

  return (
    <div data-slot="public-page" data-mode={mode} style={brandStyle((dark ? shop.primaryColorDark : undefined) || shop.primaryColor)} className={cn("flex min-h-dvh flex-col text-foreground", surface === "card" ? "bg-card" : "bg-background", footInset)}>
      <a href="#public-main" className="sr-only focus:not-sr-only focus:absolute focus:start-4 focus:top-2 focus:z-50 focus:rounded-lg focus:bg-card focus:px-3 focus:py-2 focus:shadow-e2">
        {k("public.skip")}
      </a>
      <header className="sticky top-0 z-30 border-b border-border bg-card">
        {mode === "flow" ? (
          <>
            <div className="mx-auto flex h-14 w-full max-w-[1200px] items-center gap-3 px-4 sm:h-16 sm:px-6">
              {onBack ? (
                <IconButton label={k("public.back")} onClick={onBack}>
                  <ArrowLeft aria-hidden />
                </IconButton>
              ) : null}
              <a href={shop.homeHref ?? "/"} className="flex min-w-0 items-center gap-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft">
                {logo}
                <span className="hidden truncate text-title-3 sm:block">{shop.name}</span>
              </a>
              {step ? <p className="ms-auto text-small text-ink-2">{k("public.stepOf", { n: step.n, total: step.total })}</p> : <span className="ms-auto" />}
              {onClose ? (
                <IconButton label={k("public.close")} onClick={onClose}>
                  <X aria-hidden />
                </IconButton>
              ) : null}
            </div>
            {step ? (
              <div role="progressbar" aria-valuemin={1} aria-valuemax={step.total} aria-valuenow={step.n} className="h-1 bg-subtle">
                <div className="h-full bg-action transition-[width] duration-(--motion-base)" style={{ width: `${(step.n / step.total) * 100}%` }} />
              </div>
            ) : null}
          </>
        ) : (
          // A size container, so the header's own parts can step down when the text is large (a container query in rem, POS-086).
          <div className="@container mx-auto flex h-14 w-full max-w-[1200px] items-center gap-3 px-4 sm:h-16 sm:px-6">
            <a href={shop.homeHref ?? "/"} className={cn("flex min-w-0 items-center gap-2 outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft", subtitle && "overflow-hidden")}>
              {logo}
              {subtitle ? (
                <span className="min-w-0" data-public-identity="">
                  <span className="block truncate text-title-3">{shop.name}</span>
                  <span className="flex min-w-0 text-caption text-ink-2">{subtitle}</span>
                </span>
              ) : (
                <span className="truncate text-title-3">{shop.name}</span>
              )}
            </a>
            <div className="ms-auto flex shrink-0 items-center gap-2">{headerEnd}</div>
          </div>
        )}
      </header>

      <main id="public-main" className={cn("mx-auto w-full flex-1 px-4 py-8 sm:px-6", WIDTHS[width ?? (mode === "flow" ? "wide" : "narrow")])}>
        {children}
      </main>

      <footer className="border-t border-border px-4 py-6 text-caption text-ink-3 sm:px-6">
        <div className="mx-auto flex w-full max-w-[1200px] flex-col gap-2">
          {/* E-C-15: the shop's name, its phone and its address; the owner's email stays off a page every customer reads. */}
          <p>{[shop.name, shop.contact?.phone, shop.contact?.address].filter(Boolean).join(" · ")}</p>
          {shop.policies?.length ? (
            <p className="flex flex-wrap gap-x-4">
              {shop.policies.map((policy) => (
                <a key={policy.href} href={policy.href} className="underline-offset-4 hover:underline">
                  {policy.label}
                </a>
              ))}
            </p>
          ) : null}
        </div>
      </footer>
    </div>
  );
}

/**
 * K16 PublicDocumentCard: a receipt, quote or pay request as one card (560). The page's one Primary is in the brand colour;
 * on a phone it sits in a sticky bottom bar with the safe-area padding.
 */
export function PublicDocumentCard({
  title,
  status,
  meta,
  children,
  primary,
  trust,
  expiresOn,
}: {
  title: string;
  status?: { entry: StatusEntry; label?: string };
  /** "Acme Coffee · 2 Dec 2026"; a list is one line each ("Acme Coffee · Main · Table T4", then "2 Dec 2026"). */
  meta?: string | readonly string[];
  children?: React.ReactNode;
  /** The page's one Primary button (Approve quote, Pay Br 1,250.00). */
  primary?: React.ReactNode;
  /** "Secure page from Acme Coffee": shown with a lock. */
  trust?: string;
  /** "9 Dec 2026". */
  expiresOn?: string;
}) {
  const k = useKitText();
  const metaLines = (typeof meta === "string" ? [meta] : (meta ?? [])).filter(Boolean);
  return (
    <article data-slot="public-document-card" className="mx-auto w-full max-w-[560px] rounded-card border border-border bg-card p-6 shadow-card">
      <header className="mb-4 space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-title-1">{title}</h1>
          {status ? <StatusMark entry={status.entry} label={status.label} /> : null}
        </div>
        {metaLines.map((line) => (
          <p key={line} className="text-small text-ink-2">
            {line}
          </p>
        ))}
      </header>
      <div className="space-y-4">{children}</div>
      {primary ? (
        <div className="mt-6 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-30 max-sm:border-t max-sm:border-border max-sm:bg-card max-sm:p-4 max-sm:pb-[max(1rem,env(safe-area-inset-bottom))] [&_button]:max-sm:w-full">{primary}</div>
      ) : null}
      {trust || expiresOn ? (
        <div className="mt-4 space-y-1 text-caption text-ink-3">
          {trust ? (
            <p className="flex items-center gap-1.5">
              <Lock aria-hidden className="size-3.5" /> {trust}
            </p>
          ) : null}
          {expiresOn ? <p>{k("public.expires", { date: expiresOn })}</p> : null}
        </div>
      ) : null}
    </article>
  );
}

const STATE_LOOK: Record<"expired" | "done" | "not_found" | "closed" | "error", { icon: typeof Clock; family: StatusFamily }> = {
  expired: { icon: Clock, family: "warning" },
  closed: { icon: Lock, family: "neutral" },
  done: { icon: CircleCheck, family: "success" },
  not_found: { icon: SearchX, family: "neutral" },
  error: { icon: CircleAlert, family: "danger" },
};

/**
 * K16 PublicStateCard: the one card of every public page that has no content to show (W6-P0, E-C-5): link expired, done,
 * not found, closed or an error: an icon tile, one bold line, one sentence and at most two buttons. Each kind has its own
 * words; `title` and `body` replace them where the page knows better. The next step is `actions`, or, when none is
 * given, "Try again" (`onRetry`) and "Call {shop}" (`phone`).
 */
export function PublicStateCard({
  kind,
  title,
  body,
  actions,
  shopName,
  phone,
  onRetry,
}: {
  kind: "expired" | "done" | "not_found" | "closed" | "error";
  title?: string;
  body?: string;
  /** At most two buttons (Call, Email, Try again). */
  actions?: React.ReactNode;
  /** Used in the default sentences: "Ask {shop} for a new link". */
  shopName?: string;
  /** With no `actions`: a "Call {shop}" button. */
  phone?: string;
  /** With no `actions`: a "Try again" button. */
  onRetry?: () => void;
}) {
  const k = useKitText();
  const look = STATE_LOOK[kind];
  const Icon = look.icon;
  const classes = STATUS_CLASSES[look.family];
  const shop = shopName ?? "";
  const defaults = {
    expired: [k("public.expired"), k("public.askNewLink", { shop })],
    done: [k("public.done"), ""],
    not_found: [k("public.notFound"), shop ? k("public.notFoundBody", { shop }) : k("public.notFoundBodyPlain")],
    closed: [k("public.closed"), shop ? k("public.closedBody", { shop }) : k("public.closedBodyPlain")],
    error: [k("public.error"), k("public.errorBody")],
  }[kind];
  const next =
    actions ??
    (onRetry || phone ? (
      <>
        {onRetry ? (
          <Button variant="secondary" onClick={onRetry}>
            {k("common.tryAgain")}
          </Button>
        ) : null}
        {phone ? (
          <Button variant="secondary" asChild>
            <a href={`tel:${phone}`}>{shop ? k("public.callShop", { shop }) : k("public.call")}</a>
          </Button>
        ) : null}
      </>
    ) : null);
  return (
    <section data-slot="public-state-card" data-kind={kind} role={kind === "error" ? "alert" : "status"} className="mx-auto flex w-full max-w-[560px] flex-col items-center gap-3 rounded-card border border-border bg-card p-8 text-center shadow-card">
      <span aria-hidden className={cn("flex size-12 items-center justify-center rounded-xl", classes.soft, classes.ink)}>
        <Icon className="size-6" />
      </span>
      <h1 className="text-title-2">{title ?? defaults[0]}</h1>
      {(body ?? defaults[1]) ? <p className="text-small text-ink-2">{body ?? defaults[1]}</p> : null}
      {next ? <div className="mt-2 flex flex-wrap justify-center gap-2">{next}</div> : null}
    </section>
  );
}

/** A small convenience for pages: the two buttons of an expired link. */
export function ExpiredLinkActions({ phone, email }: { phone?: string; email?: string }) {
  const k = useKitText();
  return (
    <>
      {phone ? (
        <Button variant="secondary" asChild>
          <a href={`tel:${phone}`}>{k("public.call")}</a>
        </Button>
      ) : null}
      {email ? (
        <Button variant="secondary" asChild>
          <a href={`mailto:${email}`}>{k("public.email")}</a>
        </Button>
      ) : null}
    </>
  );
}
