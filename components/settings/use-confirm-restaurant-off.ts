"use client";

import { useTranslations } from "next-intl";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useRouter } from "@/hooks/use-locale-navigation";

/**
 * Asks before a save switches the restaurant off (Settings → Restaurant → Restaurant, docs/port-v1.1/ui-spec.md S3):
 * Tables, the kitchen display and the menu entry go, and nobody can open, change or pay a tab until it is on again. What
 * was set up is kept. Resolves true when the user agrees; saving stays allowed.
 */
export function useConfirmRestaurantOff() {
  const t = useTranslations("restaurant.settings.offConfirm");
  const { confirm } = useConfirmation();

  return (): Promise<boolean> =>
    confirm({
      type: "warning",
      title: t("title"),
      description: t("description"),
      confirmText: t("confirm"),
      cancelText: t("keep"),
    });
}

/**
 * O4 (ui-spec 11, D-72): switching the restaurant off is refused while orders are open on the floor (the server refuses it
 * too, 409 `RESTAURANT_TABS_OPEN`): an unpaid order nobody could see or pay is the worse outcome. Says how many and offers
 * the Tables board, where they are paid or cancelled. Resolves once the person has read it; the switch is not saved.
 */
export function useRefuseRestaurantOff() {
  const t = useTranslations("restaurant.settings.openTabs");
  const { confirm } = useConfirmation();
  const router = useRouter();

  return async (openTabs: number): Promise<void> => {
    const toTables = await confirm({
      type: "warning",
      title: t("title"),
      description: t("description", { count: openTabs }),
      confirmText: t("openTables"),
      cancelText: t("close"),
    });
    if (toTables) router.push("/restaurant/tables");
  };
}
