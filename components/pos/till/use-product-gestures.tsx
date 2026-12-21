"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { MapPin } from "@/components/icons/i/map-pin";
import { Pill } from "@/components/icons/i/pill";
import { Info } from "@/components/icons/i/info";
import { Star } from "@/components/icons/filled/star";
import { Trash2 } from "@/components/icons/i/trash-2";
import { SlidersHorizontal } from "@/components/icons/i/sliders-horizontal";
import { CardMenu, type CardMenuItem } from "@/components/pos/till/card-menu";
import type { HoldTarget } from "@/components/pos/till/hold-drop-bar";
import { useHoldToLift } from "@/components/pos/till/use-hold-to-lift";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

export interface ProductGestureOptions {
  name: string;
  favourite: boolean;
  /** The seat may edit the quick keys (and the till is online: `usePOSQuickKeys.canEdit`). */
  canEditFavourites: boolean;
  /** Offline: Favourite is shown, disabled, with the reason in its tooltip. */
  favouritesOffline?: boolean;
  favouriteSaving?: boolean;
  /** Turns the favourite on or off; absent where there are no favourites to keep. */
  onToggleFavourite?: () => void;
  /** How many units of the product the sale holds (the "x3" of "Remove from sale"); 0: nothing to remove. */
  unitsInSale: number;
  /** Takes every line of the product off, with an Undo. */
  onRemoveFromSale?: () => void;
  /** A product with options or variants: its picker. */
  onOptions?: () => void;
  /** What Remove reads: "Remove from sale (×3)" at the Counter, this round's at a table. */
  removeLabel?: string;
  /** Held in other branches and out here: ask for it. */
  onRequest?: () => void;
  /** Posmic BT T2 Pharmacy (D-758): a medicine with generics, online: its alternative brands. */
  onAlternatives?: () => void;
  /** Posmic D-836: an electronics or auto parts shop's product, online: its details (RAM and storage, or condition and viscosity; warranty). */
  onDetails?: () => void;
  /** Whether a touch hold lifts the card (the grid's cards and rows; not a closed card). */
  holdEnabled?: boolean;
  /** Focus goes back to the card when the menu closes. */
  onMenuClosed?: () => void;
}

/**
 * Everything a product card, a product row and the Aisle picker share for the hold gesture and the card menu (COUNTER-2
 * §4.7): the touch hold (it lifts, the drop bar offers Favourite and Remove from sale), the menu those same actions are in
 * for the mouse (right-click) and the keyboard (the Context Menu key, Shift+F10) and a hold let go without moving, and the
 * words. The menu's rows are the only route for what the gesture does (D-37); the gesture is a quicker way.
 */
export function useProductGestures({ name, favourite, canEditFavourites, favouritesOffline = false, favouriteSaving = false, onToggleFavourite, unitsInSale, onRemoveFromSale, onOptions, removeLabel: removeWords, onRequest, onAlternatives, onDetails, holdEnabled = true, onMenuClosed }: ProductGestureOptions) {
  const t = useTranslations();
  const tf = useFallbackTranslator(t);
  const [menuOpen, setMenuOpen] = React.useState(false);

  const favouriteOffered = onToggleFavourite !== undefined && (canEditFavourites || favouritesOffline);
  const favouriteBlocked = favouriteSaving || !canEditFavourites;
  const favouriteLabel = favourite ? t("pos.quickKeys.remove") : t("pos.quickKeys.add");
  const removeLabel = removeWords ?? tf("pos.till2.removeFromSale", "Remove from sale (×{count})", { count: unitsInSale });
  const favouriteWhy = favouritesOffline && !canEditFavourites ? tf("pos.till2.favouritesOnline", "Favourites change when you are online") : undefined;

  const targets = React.useMemo<HoldTarget[]>(() => {
    const list: HoldTarget[] = [];
    if (favouriteOffered && !favouriteBlocked) list.push({ id: "favourite", label: favouriteLabel, icon: <Star filled aria-hidden />, tone: "warning" });
    if (unitsInSale > 0 && onRemoveFromSale) list.push({ id: "remove", label: removeLabel, icon: <Trash2 aria-hidden />, tone: "danger" });
    return list;
  }, [favouriteOffered, favouriteBlocked, favouriteLabel, unitsInSale, onRemoveFromSale, removeLabel]);

  const items = React.useMemo<CardMenuItem[]>(() => {
    const list: CardMenuItem[] = [];
    if (favouriteOffered) {
      list.push({ id: "favourite", label: favouriteLabel, icon: <Star filled={favourite} aria-hidden />, onSelect: () => onToggleFavourite?.(), disabled: favouriteBlocked, title: favouriteWhy });
    }
    if (unitsInSale > 0 && onRemoveFromSale) list.push({ id: "remove", label: removeLabel, icon: <Trash2 aria-hidden />, tone: "danger", onSelect: onRemoveFromSale });
    if (onOptions) list.push({ id: "options", label: tf("pos.till2.options", "Options"), icon: <SlidersHorizontal aria-hidden />, onSelect: onOptions });
    if (onRequest) list.push({ id: "request", label: tf("pos.till2.requestElsewhere", "Request from another branch"), icon: <MapPin aria-hidden />, onSelect: onRequest });
    if (onAlternatives) list.push({ id: "alternatives", label: tf("pharmacy.alternatives.title", "Alternative brands"), icon: <Pill aria-hidden />, onSelect: onAlternatives });
    if (onDetails) list.push({ id: "details", label: tf("productProfile.facts.title", "Product details"), icon: <Info aria-hidden />, onSelect: onDetails });
    return list;
  }, [favouriteOffered, favouriteLabel, favourite, favouriteBlocked, favouriteWhy, onToggleFavourite, unitsInSale, onRemoveFromSale, removeLabel, onOptions, onRequest, onAlternatives, onDetails, tf]);

  const hold = useHoldToLift({
    enabled: holdEnabled && (targets.length > 0 || items.length > 0),
    targets,
    onDrop: (id) => {
      if (id === "favourite") onToggleFavourite?.();
      else if (id === "remove") onRemoveFromSale?.();
    },
    onMenu: () => {
      if (items.length > 0) setMenuOpen(true);
    },
  });

  const menu = items.length > 0 ? <CardMenu open={menuOpen} onOpenChange={setMenuOpen} items={items} label={name} onClosed={onMenuClosed} /> : null;

  return { lifted: hold.lifted, handlers: hold.handlers, menu, hasMenu: items.length > 0, favouriteLabel };
}
