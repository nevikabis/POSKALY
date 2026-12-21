"use client";

import { useTranslations } from "next-intl";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { POS_SHORTCUT_GROUPS, POS_SHORTCUTS, shortcutKeys } from "@/lib/pos/shortcuts";

// i18n-prefix: pos.shortcuts.groups.
// i18n-prefix: pos.shortcuts.actions.

/**
 * Every till shortcut at once, opened by the toolbar's keyboard button or "?":
 * a wide sheet of groups in two columns, each a table of what a key does and
 * the key, all in sight with nothing to open or search.
 */
export function POSShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslations("pos.shortcuts");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[calc(100dvh-3rem)] w-[calc(100vw-2rem)] max-w-6xl flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-6xl">
        <DialogHeader className="shrink-0 px-6 pb-2 pt-6 text-start sm:px-8 sm:pt-7">
          <DialogTitle className="text-xl font-bold tracking-tight">{t("title")}</DialogTitle>
          <DialogDescription className="sr-only">{t("description")}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-4 sm:px-8 sm:pb-8">
          <div className="grid items-start gap-x-12 gap-y-9 md:grid-cols-2">
            {POS_SHORTCUT_GROUPS.map((group) => (
              <section key={group}>
                <h3 className="pb-3 text-small font-medium text-muted-foreground">{t(`groups.${group}`)}</h3>
                <table className="w-full border-collapse text-sm">
                  <tbody>
                    {POS_SHORTCUTS.filter((shortcut) => shortcut.group === group).map((shortcut) => (
                      <tr key={shortcut.id} className="border-t border-border/70">
                        <td className="py-2.5 pe-4 align-middle text-foreground/90">{t(`actions.${shortcut.id}`)}</td>
                        <td className="w-40 whitespace-nowrap py-2.5 align-middle font-mono text-[13px] font-semibold text-foreground">
                          {shortcutKeys(shortcut).join(" + ")}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            ))}
          </div>
          <p className="mt-8 text-xs text-muted-foreground">{t("scannerNote")}</p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
