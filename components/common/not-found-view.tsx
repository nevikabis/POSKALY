import type { ElementType, ReactNode } from "react";
import { ArrowLeft } from "@/components/icons/i/arrow-left";
import { cn } from "@/lib/utils";
import { HistoryBackLink } from "@/components/common/history-back-link";
import { buttonVariants } from "@/components/ui/button";

/**
 * D-472: the one "not found" both apps draw, in the owner's reference look: a large rounded card, the owner's
 * illustration on the left and on the right a big "Oops!", one grey line and a primary pill "Go home" (a quiet
 * "Go back" beside it). Two variants:
 *
 * - `page`: the whole viewport on the page's background, the app's brand mark at the top corner, the card in
 *   the middle (an address that is no page, a business one is not a member of, the console outside its frame);
 * - `inline`: the card alone, centred both ways in the shell's whole content area (the viewport less the header's
 *   `--dashboard-header-height`, 4rem where a shell names none, and the content's 1.5rem padding above and below)
 *   (the back office's, the console's), so the menus stay and the person can go elsewhere.
 *
 * No card ground (the owner, 2026-11-24): the picture and the words stand on the page itself, the picture smaller
 * than the words' column and centred on them. The illustration is a transparent cut-out (its alpha kept). Its frame keeps the picture's 3:2 and `object-contain`, so the till is
 * never cut and the words beside it do not move while it loads.
 *
 * Words come from the app (translated where the app is); the heading is the page's one `h1`, and `srTitle`
 * finishes it for a screen reader ("Oops!" alone does not say what happened). Server-rendered: the only
 * script is "Go back" (HistoryBackLink). The home link is a plain anchor unless the app names its own
 * (`linkAs`: its Link, for a move inside the shell).
 */

/** The illustration each app serves at the same path (`public/illustrations/not-found-till.webp`, 1200×800). */
export const NOT_FOUND_ILLUSTRATION = { src: "/illustrations/not-found-till.webp", width: 1200, height: 800 } as const;

/**
 * The two links in the kit's button look, worked out here on the server: Next sends a not-found page's scripts with
 * every page under it, so the links carry no Button (Radix's Slot) and "Go back" no class helper of its own. The
 * pill is the kit's primary button, the app's one main action, with no colour of its own.
 */
const HOME_PILL = cn(buttonVariants(), "h-10 rounded-full px-5 has-[>svg]:ps-4 has-[>svg]:pe-5");
const BACK_LINK = cn(buttonVariants({ variant: "ghost" }), "h-10 rounded-full px-4 text-muted-foreground hover:text-foreground");

export type NotFoundVariant = "page" | "inline";

/** What draws the home link: the app's own link component, or a plain anchor. */
export type NotFoundLink = ElementType<{ href: string; className?: string; children?: ReactNode } & { [data: `data-${string}`]: string | undefined }>;

export type NotFoundViewProps = {
  variant?: NotFoundVariant;
  /** The big heading ("Oops!"). */
  title: string;
  /** Read after the title by screen readers only ("Page not found"). */
  srTitle?: string;
  /** The grey line under the heading. */
  description: string;
  homeHref: string;
  /** The primary pill ("Go home"). */
  homeLabel: string;
  /** The quiet "Go back" beside it; none without a label. */
  backLabel?: string;
  /** The picture beside the words; Posify has none (the words and the way home stand alone). */
  image?: { src: string; alt: string; width?: number; height?: number };
  /** `page` only: the app's brand mark, at the top corner. */
  brand?: ReactNode;
  linkAs?: NotFoundLink;
  className?: string;
} & { [data: `data-${string}`]: string | undefined };

export function NotFoundView({
  variant = "page",
  title,
  srTitle,
  description,
  homeHref,
  homeLabel,
  backLabel,
  image,
  brand,
  linkAs: HomeLink = "a",
  className,
  ...data
}: NotFoundViewProps) {
  // Two named containers, so the card reads the room it has, not the viewport: inside a shell the content area is
  // narrower than the screen. The card widens past a phone's column only where there is room for both halves
  // (54rem); it puts the picture beside the words once its own inside is 48rem wide, and sets them larger at 56rem.
  const card = (
    <div
      data-not-found-card=""
      className="@container/card w-full max-w-xl text-foreground @[54rem]/not-found:max-w-4xl"
    >
      <div className={cn("grid items-center gap-y-8", image && "@3xl/card:grid-cols-[minmax(0,24rem)_auto] @3xl/card:justify-center @3xl/card:gap-x-14")}>
        {/* The picture's frame: transparent, at the picture's 3:2; smaller than the words' column and centred on "Oops!" and its line. */}
        {image ? (
          <div data-not-found-stage="" className="relative aspect-[3/2] w-full max-w-xs @3xl/card:max-w-none">
            {/* eslint-disable-next-line @next/next/no-img-element -- a fixed, already optimised file each app serves itself; the kit renders no next/image on the server. */}
            <img
              src={image.src}
              alt={image.alt}
              width={image.width ?? NOT_FOUND_ILLUSTRATION.width}
              height={image.height ?? NOT_FOUND_ILLUSTRATION.height}
              decoding="async"
              className="absolute inset-0 size-full object-contain"
            />
          </div>
        ) : null}
        <div className="flex flex-col items-start">
          <h1 className="text-5xl font-bold tracking-tight text-foreground @4xl/card:text-6xl">
            {/* Its own direction: an English "Oops!" on a right-to-left page keeps its "!" at the end. */}
            <bdi>{title}</bdi>
            {srTitle ? (
              <>
                {" "}
                <span className="sr-only">{srTitle}</span>
              </>
            ) : null}
          </h1>
          <p className="mt-4 max-w-[30ch] text-lg leading-relaxed text-balance text-muted-foreground @3xl/card:mt-3 @3xl/card:text-base @4xl/card:mt-4 @4xl/card:text-lg">
            {description}
          </p>
          <div className="mt-8 flex flex-wrap items-center gap-2 @3xl/card:mt-6 @4xl/card:mt-8">
            <HomeLink href={homeHref} className={HOME_PILL} data-slot="button" data-variant="default" data-size="default">
              <ArrowLeft aria-hidden="true" className="rtl:rotate-180" />
              {homeLabel}
            </HomeLink>
            {backLabel ? <HistoryBackLink label={backLabel} fallbackHref={homeHref} className={BACK_LINK} /> : null}
          </div>
        </div>
      </div>
    </div>
  );

  if (variant === "inline") {
    return (
      <div data-not-found="inline" className={cn("@container/not-found flex min-h-[calc(100svh-var(--dashboard-header-height,4rem)-3rem)] w-full items-center justify-center", className)} {...data}>
        {card}
      </div>
    );
  }
  return (
    <div data-not-found="page" className={cn("relative flex min-h-svh flex-col bg-background text-foreground", className)} {...data}>
      {/* On a phone the mark takes its own row; wider, it sits over the page's corner and the card is centred in the whole viewport. */}
      {brand ? <header className="flex px-5 pt-5 sm:px-8 sm:pt-7 md:absolute md:inset-x-0 md:top-0">{brand}</header> : null}
      <main className="@container/not-found flex flex-1 items-center justify-center px-4 py-8 sm:px-8 sm:py-12 md:py-24">{card}</main>
    </div>
  );
}
