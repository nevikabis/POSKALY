"use client"

import * as React from "react"
import * as LabelPrimitive from "@radix-ui/react-label"

import { cn } from "@/lib/utils"

/**
 * `required` (owner, 26 Nov 2026: "show the required cue in every form"): the label ends in a red star (the
 * stylesheet's `[data-slot="label"][data-required]::after`, globals.css). A label whose field already holds a
 * `required` or `aria-required` control gets the same star without the prop.
 */
function Label({
  className,
  required,
  ...props
}: React.ComponentProps<typeof LabelPrimitive.Root> & { required?: boolean }) {
  return (
    <LabelPrimitive.Root
      data-slot="label"
      data-required={required ? "" : undefined}
      className={cn(
        "flex items-center gap-2 text-small leading-none font-medium text-foreground select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:text-disabled",
        className
      )}
      {...props}
    />
  )
}

export { Label }
