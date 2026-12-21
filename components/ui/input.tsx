import * as React from "react"

import { cn } from "@/lib/utils"

// Fields (DESIGN §4.3): 40px, radius 12, white, the control edge (3.45:1); the accent edge and a soft ring on
// focus; the danger edge and ring on error; disabled and read-only on Muted / Subtle. 16px text on phones so iOS
// does not zoom on focus. Other field-like parts (selects, date fields, uploads) reuse `fieldClasses`.
export const fieldClasses =
  "border-control bg-card text-foreground placeholder:text-ink-3 data-[placeholder]:text-ink-3 selection:bg-action selection:text-action-foreground w-full min-w-0 rounded-control border text-base shadow-e1 transition-[color,box-shadow,border-color] outline-none hover:border-ink-3 focus-visible:border-action focus-visible:ring-[3px] focus-visible:ring-ring-soft aria-invalid:border-status-danger aria-invalid:ring-status-danger/20 disabled:pointer-events-none disabled:cursor-not-allowed disabled:border-border disabled:bg-muted disabled:text-disabled disabled:shadow-none read-only:bg-subtle read-only:shadow-none aria-busy:animate-pulse aria-busy:cursor-progress md:text-body"

function Input({ className, type, ...props }: React.ComponentProps<"input">) {
  // data-slot goes after the spread: FormControl passes its own down through
  // Slot, and the store theme finds fields by this one.
  return (
    <input
      type={type}
      className={cn(
        fieldClasses,
        "h-(--field-h) px-3 py-1 file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-small file:font-medium file:text-foreground",
        className
      )}
      {...props}
      data-slot="input"
    />
  )
}

export { Input }
