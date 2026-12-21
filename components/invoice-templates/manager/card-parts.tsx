"use client";

/**
 * The pieces every card on Invoice templates is built from (blank, preset and
 * template cards), so the three stay one card, top to bottom: the picture,
 * which opens the editor, says so on hover and shows a spinner while an
 * action on the card runs; the name with its kind (Preset, Built-in); the size
 * and a two-line detail; the default slot, Set as default or the Default it
 * already is; then the card's buttons. The picture comes first and has one
 * height, and the buttons sit at the bottom, so a row of cards lines up
 * whatever each one holds.
 */
import type { ReactNode } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Pencil } from "@/components/icons/i/pencil";
import { Star } from "@/components/icons/i/star";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { PILL_BUTTON_CLASS, THUMBNAIL_FRAME_CLASS } from "./card-styles";

export interface CardTitleProps {
  name: string;
  /** The kind of card beside the name (Preset, Built-in), if any. */
  chip?: string;
}

export function CardTitle({ name, chip }: CardTitleProps) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      <h3 className="min-w-0 flex-1 truncate text-sm font-semibold leading-6 text-foreground" title={name}>
        {name}
      </h3>
      {chip && <Badge variant="outline">{chip}</Badge>}
    </div>
  );
}

export interface CardDetailsProps {
  /** "A4 portrait · 210 × 297 mm". */
  size: string;
  /** What the card is, or when it last changed. */
  detail?: string;
}

export function CardDetails({ size, detail }: CardDetailsProps) {
  return (
    <div className="mt-0.5 space-y-1">
      <p className="truncate text-xs text-muted-foreground" title={size}>
        {size}
      </p>
      {/* Two lines kept whether or not the detail fills them, so the cards read alike. */}
      <p className="line-clamp-2 min-h-8 text-xs leading-4 text-muted-foreground" title={detail}>
        {detail}
      </p>
    </div>
  );
}

export interface DefaultSlotProps {
  isDefault: boolean;
  /** "Default": what the slot says on the category's default. */
  defaultLabel: string;
  /** "Set as default": the button on every other card. */
  setLabel: string;
  disabled?: boolean;
  onSet: () => void;
}

/** One place on every card for the default: the state on the default, the button on the rest. */
export function DefaultSlot({ isDefault, defaultLabel, setLabel, disabled, onSet }: DefaultSlotProps) {
  if (isDefault) {
    return (
      <p className="flex h-8 items-center justify-center gap-1.5 rounded-full bg-primary/10 text-xs font-semibold text-action-ink">
        <Star aria-hidden filled className="h-3.5 w-3.5" />
        {defaultLabel}
      </p>
    );
  }
  return (
    <Button size="sm" variant="secondary" className={cn(PILL_BUTTON_CLASS, "w-full")} disabled={disabled} onClick={onSet}>
      <Star aria-hidden />
      {setLabel}
    </Button>
  );
}

export interface CardPictureProps {
  /** Where the picture leads; none when the card is off. */
  href?: string;
  label: string;
  /** The hint shown over the picture on hover. */
  hint?: string;
  busy?: boolean;
  /** The card is the category's default. */
  highlighted?: boolean;
  children: ReactNode;
}

export function CardPicture({ href, label, hint, busy, highlighted, children }: CardPictureProps) {
  const frame = cn(
    THUMBNAIL_FRAME_CLASS,
    "group/picture relative overflow-hidden",
    highlighted && "bg-primary/5",
  );
  const body = (
    <>
      <div className="transition-transform duration-300 ease-out group-hover/picture:scale-[1.03] motion-reduce:transition-none motion-reduce:group-hover/picture:scale-100">
        {children}
      </div>
      {href && hint && !busy && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-3 flex justify-center opacity-0 transition-opacity duration-200 group-hover/picture:opacity-100 group-focus-visible/picture:opacity-100"
        >
          <span className="inline-flex items-center gap-1.5 rounded-full bg-foreground/85 px-3 py-1 text-xs font-medium text-background shadow-sm">
            <Pencil className="h-3 w-3" />
            {hint}
          </span>
        </span>
      )}
      {busy && (
        <span aria-hidden className="absolute inset-0 flex items-center justify-center bg-background/40">
          <Loader2 className="h-6 w-6 animate-spin text-action-ink" />
        </span>
      )}
    </>
  );

  if (!href) return <div className={frame}>{body}</div>;
  return (
    <Link
      href={href}
      className={cn(frame, "transition-colors hover:bg-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-ring")}
      aria-label={label}
    >
      {body}
    </Link>
  );
}
