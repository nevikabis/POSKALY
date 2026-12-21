"use client"

import * as React from "react"
import * as AvatarPrimitive from "@radix-ui/react-avatar"

import { cn } from "@/lib/utils"

/**
 * The eight category colours (soft fill + ink), written out in full so Tailwind sees every class.
 * A person or thing gets one from a stable hash of its id (or its name where it has none), so it keeps the same
 * colour on every screen and never turns grey (P8, DESIGN 4.10). They are category colours, not status colours: an
 * avatar never reads as a warning or a success (B12).
 */
export const CATEGORY_TONES = [
  { name: "blue", className: "bg-cat-blue-soft text-cat-blue-ink" },
  { name: "green", className: "bg-cat-green-soft text-cat-green-ink" },
  { name: "amber", className: "bg-cat-amber-soft text-cat-amber-ink" },
  { name: "red", className: "bg-cat-red-soft text-cat-red-ink" },
  { name: "violet", className: "bg-cat-violet-soft text-cat-violet-ink" },
  { name: "cyan", className: "bg-cat-cyan-soft text-cat-cyan-ink" },
  { name: "pink", className: "bg-cat-pink-soft text-cat-pink-ink" },
  { name: "lime", className: "bg-cat-lime-soft text-cat-lime-ink" },
] as const

/** FNV-1a, 32 bits: the same text always gives the same number. */
function hashText(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h >>> 0
}

/** The category tone for a piece of text (a name, an id). Empty text gets the first tone. */
export function categoryToneFor(seed: string | null | undefined) {
  const text = (seed ?? "").trim().toLowerCase()
  return CATEGORY_TONES[text ? hashText(text) % CATEGORY_TONES.length : 0]
}

function textOf(node: React.ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node)
  if (Array.isArray(node)) return node.map(textOf).join("")
  return ""
}

function Avatar({
  className,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Root>) {
  return (
    <AvatarPrimitive.Root
      data-slot="avatar"
      className={cn(
        "relative flex size-8 shrink-0 overflow-hidden rounded-full",
        className
      )}
      {...props}
    />
  )
}

function AvatarImage({
  className,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Image>) {
  return (
    <AvatarPrimitive.Image
      data-slot="avatar-image"
      className={cn("aspect-square size-full", className)}
      {...props}
    />
  )
}

/**
 * Initials on a colour. The colour comes from `seed`: pass the record's id, so two people with the same initials
 * ("CC") still differ and one person is the same colour on every screen. With no seed it comes from the fallback
 * text itself. A caller that passes its own `bg-*` keeps it, but a grey or state-coloured avatar is a mistake (B12).
 */
function AvatarFallback({
  className,
  seed,
  children,
  ...props
}: React.ComponentProps<typeof AvatarPrimitive.Fallback> & {
  /** Text that picks the colour; defaults to the fallback's own text. */
  seed?: string
}) {
  const tone = categoryToneFor(seed ?? textOf(children))
  return (
    <AvatarPrimitive.Fallback
      data-slot="avatar-fallback"
      data-tone={tone.name}
      className={cn(
        "text-caption flex size-full items-center justify-center rounded-full font-semibold uppercase",
        tone.className,
        className
      )}
      {...props}
    >
      {children}
    </AvatarPrimitive.Fallback>
  )
}

/** Titles that come before a name and are not part of it: "Dr Aster Assefa" is "AA", not "DA". */
const TITLES = new Set(["dr", "prof", "eng", "mr", "mrs", "ms", "miss", "ato", "w/ro", "w/rt", "w/t", "weyzero", "woizero", "sir", "madam"])

/** The letters an avatar shows: the first of the first word and the first of the last ("Sadia Rahman" is "SR"), titles skipped. */
export function initialsOf(name: string | null | undefined): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean)
  // A title is dropped only when a name follows it ("Dr" alone stays "D").
  const named = words.filter((word) => !TITLES.has(word.toLowerCase().replace(/\.$/, "")))
  const parts = named.length > 0 ? named : words
  if (parts.length === 0) return "?"
  const first = Array.from(parts[0]!)[0] ?? ""
  const last = parts.length > 1 ? (Array.from(parts[parts.length - 1]!)[0] ?? "") : ""
  return `${first}${last}`
}

/**
 * A person's (or a business's) avatar: the photo, or their initials on the colour their id picks. The one way a list,
 * a header or a picker draws someone, so the same person is the same colour everywhere (B12).
 */
function PersonAvatar({
  name,
  id,
  image,
  company = false,
  className,
}: {
  name: string
  /** The record's id: what picks the colour (the name when there is none). */
  id?: string | null
  image?: string | null
  /** A business: a rounded logo tile and its first letter, not a round face. */
  company?: boolean
  className?: string
}) {
  return (
    <Avatar className={cn(company && "rounded-tile", className)}>
      {image ? <AvatarImage src={image} alt="" className={cn(company && "object-contain")} /> : null}
      <AvatarFallback seed={id || name} className={cn(company && "rounded-tile")}>
        {company ? (Array.from(name.trim())[0] ?? "?") : initialsOf(name)}
      </AvatarFallback>
    </Avatar>
  )
}

export { Avatar, AvatarImage, AvatarFallback, PersonAvatar }
