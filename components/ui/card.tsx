import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * The card (DESIGN 4.4, 3.8): hairline edge, the phone's soft card shadow, 16px radius, 20px body.
 * Slots: CardHeader (optional `icon` tile, title, description, CardAction), CardContent, CardFooter
 * (on Subtle with a top hairline; the card drops its bottom padding so the footer sits flush).
 */
function Card({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card"
      className={cn(
        "bg-card text-card-foreground border-border rounded-card shadow-card flex flex-col gap-4 border py-5 has-[>[data-slot=card-footer]]:pb-0",
        className
      )}
      {...props}
    />
  )
}

type CardHeaderProps = React.ComponentProps<"div"> & {
  /** A lucide icon (or any node) shown in a 32px grey tile before the title. Optional. A header's icon is never coloured. */
  icon?: React.ReactNode
  /** "round": a 32px circle (the Overview's cards). Default: the rounded square. */
  iconShape?: "square" | "round"
}

function CardHeader({
  className,
  icon,
  iconShape = "square",
  children,
  ...props
}: CardHeaderProps) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        "@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-x-3 gap-y-1 px-5 has-data-[slot=card-action]:grid-cols-[1fr_auto] [.border-b]:pb-4",
        icon
          ? "grid-cols-[auto_1fr] has-data-[slot=card-action]:grid-cols-[auto_1fr_auto] *:data-[slot=card-title]:col-start-2 *:data-[slot=card-description]:col-start-2"
          : null,
        className
      )}
      {...props}
    >
      {icon ? (
        <div
          data-slot="card-icon"
          aria-hidden
          className={cn(
            "col-start-1 row-span-2 row-start-1 flex size-8 items-center justify-center bg-muted text-ink-2 [&_svg]:size-4",
            iconShape === "round" ? "rounded-full" : "rounded-tile"
          )}
        >
          {icon}
        </div>
      ) : null}
      {children}
    </div>
  )
}

function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-title"
      className={cn("text-title-3 text-ink", className)}
      {...props}
    />
  )
}

function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-description"
      className={cn("text-small text-ink-2", className)}
      {...props}
    />
  )
}

function CardAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-action"
      className={cn(
        "col-end-[-1] row-span-2 row-start-1 self-start justify-self-end",
        className
      )}
      {...props}
    />
  )
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-content"
      className={cn("px-5", className)}
      {...props}
    />
  )
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "bg-subtle border-border text-small text-ink-2 rounded-b-card flex items-center gap-2 border-t px-5 py-3 empty:hidden",
        className
      )}
      {...props}
    />
  )
}

export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
}
