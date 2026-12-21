import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"
import { Loader2 } from "@/components/icons/i/loader-2"

import { cn } from "@/lib/utils"

// Buttons (DESIGN §4.1; Timely buttons.md; the phone's Button.kt). Pill shape (Q3), accent blue main action (Q2).
// Old names keep working: default = primary, outline and secondary = the Secondary look, ghost = quiet.
// Heights are 30 / 36 / 44 (52 for entry screens); icon sizes are the same squares.
//
// One `default` (blue) button per view (B10): the page's next step. A row's or a card's action (Edit, Connect, Add,
// Approve) is `outline` or `ghost`; a state ("Published") is a status pill, not a button. Two blue buttons mean
// nothing stands out. Warning colour means blocked, danger a problem; a thing that is simply off is neutral.
//
// Disabled: the Primary shows the accent at 40%, the others show Muted with Disabled text. A loading button
// keeps its full look and size: its content is hidden (not removed) and the spinner sits over it, so the
// width never changes. The disabled looks skip a button whose `aria-busy` is "true". Never write `aria-busy` on a
// Button by hand: pass `loading` (React prints `aria-busy={false}` as "false", and a hand-made spinner would be hidden
// with the rest of the content); lint (no-restricted-syntax) refuses it.
// A Button is `type="button"` unless the caller says `type="submit"`: a click in a form never submits it by accident.

// The disabled looks are written out in full on purpose: Tailwind reads class names from the source text, so a name built with
// a template string is never generated and the disabled look silently went missing (tests/button-disabled-classes.test.ts).
const PRIMARY = "bg-action text-action-foreground shadow-e1 hover:bg-action-hover active:bg-action-pressed [&:disabled:not([aria-busy=true])]:bg-muted [&:disabled:not([aria-busy=true])]:text-disabled [&:disabled:not([aria-busy=true])]:shadow-none"
const SECONDARY = "border border-border-strong bg-card text-foreground shadow-e1 hover:bg-subtle hover:text-foreground active:bg-muted [&:disabled:not([aria-busy=true])]:border-transparent [&:disabled:not([aria-busy=true])]:bg-muted [&:disabled:not([aria-busy=true])]:text-disabled [&:disabled:not([aria-busy=true])]:shadow-none"
const QUIET = "text-ink-2 hover:bg-muted hover:text-foreground active:bg-border [&:disabled:not([aria-busy=true])]:text-disabled"

const buttonVariants = cva(
  "relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-button text-sm font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring-soft focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:cursor-not-allowed aria-invalid:border-status-danger aria-invalid:ring-status-danger/20 aria-busy:cursor-progress aria-busy:[&>*:not([data-spinner])]:invisible [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        /** Primary: the one blue main action of a surface (P1). */
        default: PRIMARY,
        primary: PRIMARY,
        /** Secondary: surface fill, strong-line edge. */
        secondary: SECONDARY,
        outline: SECONDARY,
        /** Quiet: no fill, Ink 2, muted on hover. */
        ghost: QUIET,
        quiet: QUIET,
        /** The phone's dark pill; only where the phone uses it on the same flow (the till). */
        strong: "bg-ink-fill text-ink-fill-foreground shadow-e1 hover:bg-ink-fill/85 active:bg-ink-fill/70 [&:disabled:not([aria-busy=true])]:bg-muted [&:disabled:not([aria-busy=true])]:text-disabled [&:disabled:not([aria-busy=true])]:shadow-none",
        /** Only the confirm button of a destructive dialog. */
        destructive: "bg-status-danger text-destructive-foreground shadow-e1 hover:bg-status-danger-ink active:bg-status-danger-ink focus-visible:ring-status-danger/30 [&:disabled:not([aria-busy=true])]:bg-muted [&:disabled:not([aria-busy=true])]:text-disabled [&:disabled:not([aria-busy=true])]:shadow-none",
        /** "Delete" in menus, rows and danger zones, before the confirm. */
        "destructive-quiet": "text-status-danger-ink hover:bg-status-danger-soft active:bg-status-danger-line focus-visible:ring-status-danger/30 [&:disabled:not([aria-busy=true])]:text-disabled",
        /** Inside a sentence: no padding, no height. */
        link: "text-action-ink underline-offset-4 hover:underline [&:disabled:not([aria-busy=true])]:text-disabled",
      },
      size: {
        /** 30px, 13px text. */
        sm: "h-[30px] gap-1.5 px-3 text-small font-medium has-[>svg]:px-2.5",
        /** 36px, 14px text (the default). */
        default: "h-9 px-4 has-[>svg]:px-3.5",
        md: "h-9 px-4 has-[>svg]:px-3.5",
        /** 44px, 15px text: the main action on phones. */
        lg: "h-11 px-6 text-title-3 font-medium has-[>svg]:px-5",
        /** 52px, 16px text: entry screens. */
        xl: "h-[52px] px-8 text-base has-[>svg]:px-6",
        icon: "size-9 px-0",
        "icon-sm": "size-[30px] px-0",
        "icon-lg": "size-10 px-0",
      },
    },
    // A link sits inside a sentence: no height, no padding, whatever the size.
    compoundVariants: [
      { variant: "link", class: "h-auto min-h-0 rounded-sm px-0 py-0 has-[>svg]:px-0" },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

type ButtonProps = React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    /** Shows a spinner over the content (the width stays) and disables the button. */
    loading?: boolean
  }

// A bare string child is wrapped while loading so the hidden-content rule (direct children) reaches it too.
function hideable(children: React.ReactNode) {
  return React.Children.map(children, (child) =>
    typeof child === "string" || typeof child === "number" ? <span>{child}</span> : child
  )
}

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  loading = false,
  disabled,
  children,
  ...props
}: ButtonProps) {
  const Comp = asChild ? Slot : "button"

  // data-slot goes after the spread: an asChild parent (PopoverTrigger,
  // SheetClose…) passes its own data-slot down through Slot, and the store
  // theme finds buttons by this one.
  if (asChild) {
    return (
      <Comp
        data-variant={variant}
        data-size={size}
        className={cn(buttonVariants({ variant, size, className }))}
        aria-busy={loading || undefined}
        {...props}
        data-slot="button"
      >
        {children}
      </Comp>
    )
  }

  return (
    <Comp
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }))}
      type="button"
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      {...props}
      data-slot="button"
    >
      {loading ? (
        <>
          {hideable(children)}
          <span
            data-spinner=""
            className="absolute inset-0 flex items-center justify-center"
          >
            <Loader2 className="animate-spin" aria-hidden="true" />
          </span>
        </>
      ) : (
        children
      )}
    </Comp>
  )
}

/**
 * finish-v2 W1-L4: the kit's plain button, for a control that draws itself (a row, a card, a text link in a sentence):
 * the native element with the kit's `data-slot`, no classes of its own and the native default type, so a page's raw
 * `<button>` becomes a kit part with nothing on screen or in a form changed. Anything that looks like a button is `Button`.
 */
function PlainButton(props: React.ComponentProps<"button">) {
  return <button data-slot="plain-button" {...props} />
}

export { Button, buttonVariants, PlainButton }
export type { ButtonProps }
