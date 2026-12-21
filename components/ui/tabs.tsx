"use client"

import * as React from "react"
import * as TabsPrimitive from "@radix-ui/react-tabs"

import type { LucideIcon } from "@/components/icons/types"
import { cn } from "@/lib/utils"

/**
 * The kit's segmented tabs (owner, 26 Nov 2026: "use better tab design than some random chips";
 * tmp/ref/ICONS-TABS.md, tmp/ref/tabs-21.png): one pill track on the muted fill, each tab an icon and a
 * label, the chosen one a card pill with the e1 shadow and ink text (its icon filled), the others Ink 2.
 * For two to five fixed views or scopes, one at a time (Floor / Grid / List, Photos / Compact, a list's
 * status scope). Page sections keep the underline look (common/underline-tabs.tsx); several values at once
 * stay chips (common/choice-chips.tsx, common/filter-chip.tsx).
 *
 * A row that is not a Radix Tabs (its own buttons or links, a toggle that clears when pressed again) takes
 * the same look from `TABS_LIST_CLASS` and `TABS_TRIGGER_CLASS`: role="tablist" on the row, role="tab",
 * aria-selected and `data-state="active" | "inactive"` on each tab, and `TabsCount` for a count.
 */

/** The track: muted fill, radius full, padding 4. */
const TABS_LIST_CLASS = "bg-muted text-ink-2 inline-flex h-(--segment-h) w-fit max-w-full items-center justify-center gap-0.5 rounded-button p-1"

/** A tab: icon 18px + label (Small, medium), 36 high, padding 12, radius full; chosen = card, e1, ink. */
const TABS_TRIGGER_CLASS =
  "group/tab text-ink-2 hover:text-foreground data-[state=active]:bg-card data-[state=active]:text-foreground data-[state=active]:shadow-e1 focus-visible:ring-ring-soft inline-flex h-full min-h-0 flex-1 items-center justify-center gap-2 rounded-segment border border-transparent px-3 text-small font-medium whitespace-nowrap outline-none transition-[color,background-color,box-shadow] duration-(--motion-fast) focus-visible:ring-[3px] disabled:pointer-events-none disabled:text-disabled [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-[18px]"

/** The value of the Tabs around a trigger, so its icon is drawn filled while it is the chosen tab. */
const TabsValueContext = React.createContext<string | undefined>(undefined)

function Tabs({
  className,
  value,
  defaultValue,
  onValueChange,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  const [inner, setInner] = React.useState(defaultValue)
  const current = value ?? inner
  const change = React.useCallback(
    (next: string) => {
      if (value === undefined) setInner(next)
      onValueChange?.(next)
    },
    [value, onValueChange]
  )
  return (
    <TabsValueContext.Provider value={current}>
      <TabsPrimitive.Root
        data-slot="tabs"
        className={cn("flex flex-col gap-2", className)}
        {...(value !== undefined ? { value } : {})}
        {...(defaultValue !== undefined ? { defaultValue } : {})}
        onValueChange={change}
        {...props}
      />
    </TabsValueContext.Provider>
  )
}

function TabsList({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List>) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      className={cn(TABS_LIST_CLASS, className)}
      {...props}
    />
  )
}

/** A tab's count after its label: a small neutral pill (hidden by the caller while there is nothing to count). */
function TabsCount({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="tabs-count"
      className={cn(
        "bg-background text-ink-2 group-data-[state=active]/tab:bg-muted inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1.5 text-micro font-medium tabular-nums",
        className
      )}
      {...props}
    />
  )
}

function TabsTrigger({
  className,
  icon: Icon,
  count,
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger> & {
  /** The tab's icon, drawn at 18px before the label; filled while the tab is the chosen one. */
  icon?: LucideIcon
  /** A count after the label, as a small neutral pill; nothing when absent. */
  count?: React.ReactNode
}) {
  const chosen = React.useContext(TabsValueContext) === props.value
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(TABS_TRIGGER_CLASS, className)}
      {...props}
    >
      {Icon ? <Icon aria-hidden filled={chosen} /> : null}
      {children}
      {count !== undefined && count !== null ? <TabsCount>{count}</TabsCount> : null}
    </TabsPrimitive.Trigger>
  )
}

function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("flex-1 outline-none", className)}
      {...props}
    />
  )
}

export { Tabs, TabsList, TabsTrigger, TabsContent, TabsCount, TABS_LIST_CLASS, TABS_TRIGGER_CLASS }
