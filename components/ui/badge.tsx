import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

// Badges (web glow-up, DESIGN §4.2): a soft pill in a status family (soft fill, ink words, line edge) or a
// dot chip (a solid dot and the word, the phone's "• 2 paired"). Old variant names keep working:
// default = info, secondary = neutral, destructive = danger, outline = a neutral outline. Colour is never
// alone (P3): a status badge also carries its word, usually its icon (StatusBadge, common/status-badge.tsx).
const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden whitespace-nowrap rounded-badge border px-2 py-0.5 text-caption font-medium transition-[color,box-shadow] [&>svg]:pointer-events-none [&>svg]:size-3.5 focus-visible:ring-[3px] focus-visible:ring-ring-soft aria-invalid:border-status-danger",
  {
    variants: {
      variant: {
        default: "border-status-info-line bg-status-info-soft text-status-info-ink [a&]:hover:bg-status-info-line/60",
        info: "border-status-info-line bg-status-info-soft text-status-info-ink [a&]:hover:bg-status-info-line/60",
        secondary: "border-status-neutral-line bg-status-neutral-soft text-status-neutral-ink [a&]:hover:bg-status-neutral-line/60",
        neutral: "border-status-neutral-line bg-status-neutral-soft text-status-neutral-ink [a&]:hover:bg-status-neutral-line/60",
        success: "border-status-success-line bg-status-success-soft text-status-success-ink [a&]:hover:bg-status-success-line/60",
        warning: "border-status-warning-line bg-status-warning-soft text-status-warning-ink [a&]:hover:bg-status-warning-line/60",
        destructive: "border-status-danger-line bg-status-danger-soft text-status-danger-ink [a&]:hover:bg-status-danger-line/60",
        danger: "border-status-danger-line bg-status-danger-soft text-status-danger-ink [a&]:hover:bg-status-danger-line/60",
        violet: "border-status-violet-line bg-status-violet-soft text-status-violet-ink [a&]:hover:bg-status-violet-line/60",
        cyan: "border-status-cyan-line bg-status-cyan-soft text-status-cyan-ink [a&]:hover:bg-status-cyan-line/60",
        outline: "border-border-strong bg-transparent text-ink-2 [a&]:hover:bg-accent [a&]:hover:text-foreground",
        /** The phone's dot chip: no fill, a hairline, a solid dot (pass `dot`) and the word in Ink 2. */
        chip: "border-border bg-card text-ink-2",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

/** The dot of a dot chip, by family. */
const DOT_CLASSES = {
  default: "bg-status-info",
  info: "bg-status-info",
  secondary: "bg-status-neutral",
  neutral: "bg-status-neutral",
  success: "bg-status-success",
  warning: "bg-status-warning",
  destructive: "bg-status-danger",
  danger: "bg-status-danger",
  violet: "bg-status-violet",
  cyan: "bg-status-cyan",
  outline: "bg-status-neutral",
  chip: "bg-status-neutral",
} as const

type BadgeVariant = NonNullable<VariantProps<typeof badgeVariants>["variant"]>

function Badge({
  className,
  variant,
  asChild = false,
  dot,
  children,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & {
    asChild?: boolean
    /** A solid dot before the word, in this family's colour (the phone's status chip). */
    dot?: Exclude<BadgeVariant, "chip" | "outline"> | true
  }) {
  const Comp = asChild ? Slot : "span"
  const dotClass = dot ? DOT_CLASSES[dot === true ? (variant ?? "default") : dot] : null

  return (
    <Comp
      data-slot="badge"
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    >
      {asChild ? (
        children
      ) : (
        <>
          {dotClass ? <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", dotClass)} /> : null}
          {children}
        </>
      )}
    </Comp>
  )
}

export { Badge, badgeVariants }
export type { BadgeVariant }
