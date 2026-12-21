"use client"

import * as React from "react"
import { ChevronDown } from "@/components/icons/i/chevron-down"

import { cn } from "@/lib/utils"
import { Button, type ButtonProps } from "./button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "./dropdown-menu"

type SplitButtonProps = Omit<ButtonProps, "variant" | "size" | "asChild"> & {
  /** The menu's items (DropdownMenuItem …): "Schedule", "Save as template". */
  menu: React.ReactNode
  /** The name of the caret part ("More send options"). */
  menuLabel: string
  variant?: "primary" | "secondary"
  size?: "sm" | "md" | "lg"
}

/** A Primary or Secondary with a divider and a caret part that opens more ways to do the same thing ("Send · Schedule"). */
function SplitButton({
  menu,
  menuLabel,
  variant = "primary",
  size = "md",
  disabled,
  loading,
  className,
  children,
  ...props
}: SplitButtonProps) {
  return (
    <div
      data-slot="split-button"
      className={cn("inline-flex items-stretch", className)}
    >
      <Button
        variant={variant}
        size={size}
        disabled={disabled}
        loading={loading}
        className="rounded-e-none"
        {...props}
      >
        {children}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant={variant}
            size={size}
            disabled={disabled || loading}
            aria-label={menuLabel}
            className={cn(
              "rounded-s-none px-2.5 has-[>svg]:px-2.5",
              variant === "primary"
                ? "border-s border-s-action-foreground/30"
                : "-ms-px"
            )}
          >
            <ChevronDown aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export { SplitButton }
export type { SplitButtonProps }
