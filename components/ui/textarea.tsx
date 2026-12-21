import * as React from "react"

import { cn } from "@/lib/utils"
import { fieldClasses } from "@/components/ui/input"

function Textarea({ className, ...props }: React.ComponentProps<"textarea">) {
  // data-slot goes after the spread: FormControl passes its own down through
  // Slot, and the store theme finds fields by this one.
  // Three rows to start, grows to eight, then scrolls.
  return (
    <textarea
      className={cn(
        fieldClasses,
        "flex field-sizing-content min-h-[calc(3lh+1.25rem+2px)] max-h-[calc(8lh+1.25rem+2px)] px-3 py-2.5",
        className
      )}
      {...props}
      data-slot="textarea"
    />
  )
}

export { Textarea }
