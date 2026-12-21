import * as React from "react"

import { Button, type ButtonProps } from "./button"
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip"

type IconButtonProps = Omit<ButtonProps, "variant" | "size" | "children" | "asChild"> & {
  /** The accessible name, also shown as the tooltip. Required: an icon alone says nothing to a screen reader. */
  label: string
  /** The icon. */
  children: React.ReactNode
  /** Quiet by default; Secondary when the button stands alone. */
  variant?: "quiet" | "secondary" | "destructive-quiet"
  /** sm 30, md 36, lg 40. */
  size?: "sm" | "md" | "lg"
  /** false only where the name is already written beside the button. */
  tooltip?: boolean
}

const SIZE = { sm: "icon-sm", md: "icon", lg: "icon-lg" } as const

/** A round button with one icon, its name as a tooltip (DESIGN §4.1). */
function IconButton({
  label,
  children,
  variant = "quiet",
  size = "md",
  tooltip = true,
  ...props
}: IconButtonProps) {
  const button = (
    <Button variant={variant} size={SIZE[size]} aria-label={label} {...props}>
      {children}
    </Button>
  )
  if (!tooltip) return button
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export { IconButton }
export type { IconButtonProps }
