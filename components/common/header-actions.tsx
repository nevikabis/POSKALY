"use client";

import * as React from "react";
import { useTranslations } from "next-intl";

import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import Link from "@/components/language/link";
import { Info } from "@/components/icons/i/info";
import { Button, PlainButton } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/** One entry of a header's ⋯ menu: a link (`href`) or an action (`onSelect`). A destructive one goes last, alone. */
export interface HeaderMoreItem {
  key: string;
  label: string;
  icon?: React.ReactNode;
  href?: string;
  onSelect?: () => void;
  destructive?: boolean;
  disabled?: boolean;
}

/**
 * One Secondary slot: a button, or nothing. `undefined`, `null` and `false` are the same "not now" (a condition that is
 * off: `canEdit && <Button/>`, `cond ? <Button/> : undefined`); a slot that holds nothing draws nothing and no gap.
 */
export type HeaderSlot = React.ReactNode;

/** At most two Secondary buttons, by type: a third does not compile (B1). Empty slots are dropped. */
export type HeaderSecondary = readonly [HeaderSlot?, HeaderSlot?];

/** The ⋯ menu as a node (one the caller built) or as entries. */
export type HeaderMore = React.ReactNode | readonly HeaderMoreItem[];

/**
 * Entries, as against a list of nodes (a ReactNode may be an array too): an array whose every member is a plain object
 * with a `key` and a `label`, none of them a React element. An empty array is entries, and draws no menu.
 */
export function isMoreItems(more: HeaderMore): more is readonly HeaderMoreItem[] {
  return (
    Array.isArray(more) &&
    more.every((entry) => typeof entry === "object" && entry !== null && !React.isValidElement(entry) && typeof (entry as HeaderMoreItem).key === "string" && typeof (entry as HeaderMoreItem).label === "string")
  );
}

function MoreMenu({ items }: { items: readonly HeaderMoreItem[] }) {
  const tSafe = useFallbackTranslator(useTranslations());
  if (items.length === 0) return null;
  const ordinary = items.filter((item) => !item.destructive);
  const destructive = items.filter((item) => item.destructive);
  const entry = (item: HeaderMoreItem) => {
    const body = (
      <>
        {item.icon ? <span aria-hidden className="shrink-0 [&_svg]:size-4">{item.icon}</span> : null}
        {item.label}
      </>
    );
    return (
      <DropdownMenuItem
        key={item.key}
        asChild={Boolean(item.href) && !item.disabled}
        variant={item.destructive ? "destructive" : "default"}
        disabled={item.disabled}
        data-action={item.key}
        onSelect={item.onSelect}
      >
        {item.href && !item.disabled ? (
          <Link prefetch={false} href={item.href}>
            {body}
          </Link>
        ) : (
          body
        )}
      </DropdownMenuItem>
    );
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" size="icon" aria-label={tSafe("common.moreActions", "More actions")} data-slot="header-more">
          <MoreHorizontal aria-hidden className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {ordinary.map(entry)}
        {ordinary.length > 0 && destructive.length > 0 ? <DropdownMenuSeparator /> : null}
        {destructive.map(entry)}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The action cluster at the end of a page or record header (B1): at most two Secondary buttons, the ⋯ menu, and the
 * one Primary at the far right. On a phone the cluster drops under the title and the Primary spans the width.
 * `actions` stays for callers that build their own pair of buttons; `secondary` is the typed form.
 */
export function HeaderActions({
  slot,
  secondary,
  actions,
  more,
  primary,
}: {
  slot: string;
  secondary?: HeaderSecondary;
  /** @deprecated Use `secondary`: it is typed to two buttons. */
  actions?: React.ReactNode;
  more?: HeaderMore;
  primary?: React.ReactNode;
}) {
  const secondaries = (secondary ?? []).filter((slot): slot is Exclude<HeaderSlot, null | undefined | false | 0 | ""> => Boolean(slot));
  const menu = more === undefined || more === null || more === false ? null : isMoreItems(more) ? (more.length > 0 ? <MoreMenu items={more} /> : null) : more;
  // `actions` is the old way in: drawn in the same cluster, after the typed Secondary buttons.
  const extra = React.Children.toArray(actions);
  if (secondaries.length === 0 && extra.length === 0 && !menu && !primary) return null;
  return (
    <div data-slot={slot} className="flex w-full flex-wrap items-center gap-2 sm:w-auto sm:flex-nowrap sm:justify-end">
      {secondaries.map((node, index) => (
        <React.Fragment key={index}>{node}</React.Fragment>
      ))}
      {extra}
      {menu}
      {primary ? <div className="max-sm:w-full max-sm:[&>*]:w-full sm:contents">{primary}</div> : null}
    </div>
  );
}

/**
 * The ⓘ beside a header's one-line description: what does not fit the line (B1: the line is at most 90 characters)
 * opens in a popover, so it works on touch as well as by keyboard.
 */
export function HeaderInfo({ children }: { children: React.ReactNode }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <Popover>
      <PopoverTrigger asChild>
        <PlainButton
          type="button"
          aria-label={tSafe("common.aboutThisPage", "About this page")}
          data-slot="header-info"
          className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-ink-3 outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring-soft"
        >
          <Info aria-hidden className="size-4" />
        </PlainButton>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 text-small text-ink-2">
        {children}
      </PopoverContent>
    </Popover>
  );
}
