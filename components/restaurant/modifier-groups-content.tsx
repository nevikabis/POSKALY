"use client";

import { useState } from "react";
import { ListPlus } from "@/components/icons/i/list-plus";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Pencil } from "@/components/icons/i/pencil";
import { CookingPot } from "@/components/icons/i/cooking-pot";
import { Plus } from "@/components/icons/i/plus";
import { Utensils } from "@/components/icons/i/utensils";
import { useTranslations } from "next-intl";
import { PageShell } from "@/components/common/page-shell";
import { DataTable, type DataTableAction, type DataTableColumn } from "@/components/ui/data-table";
import { WarningBanner } from "@/components/ui/warning-banner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { useCurrency } from "@/providers/currency-provider";
import { describeApiError } from "@/lib/api/client";
import { toggledGroupBody } from "@/lib/restaurant/modifier-draft";
import { isFreeOption, usageOf } from "@/lib/restaurant/modifier-items";
import { restaurantApi } from "@/lib/restaurant/restaurant-client";
import { selectionRuleOf, type CategoryChoice, type GroupsPage, type ModifierGroup, type ModifierGroupListItem } from "@/lib/restaurant/restaurant-view";
import { cn } from "@/lib/utils";
import { ModifierGroupDialog } from "./modifier-group-dialog";
import { ModifierGroupItemsDialog } from "./modifier-group-items-dialog";
import { ModifierOptionIngredientsDialog } from "./modifier-option-ingredients-dialog";
import { RestaurantPageHeader } from "./restaurant-page-header";

const PAGE = 200;
/** How many options a row names before "+3 more". */
const OPTIONS_SHOWN = 4;

/**
 * RST5 (D-330): Restaurant → Modifiers (`/restaurant/modifiers`): the business's modifier groups ("Spice
 * level", "Extras"), each with how many options a line takes and its options with their price changes.
 * Make a group, change it, switch it off (the till then stops offering it; a sale that named it keeps it).
 * Which products offer a group is set on the product's page, or, RST13 (RG-08, D-371), here for many at
 * once ("Add to items"); each group says how many items offer it, and warns when none does.
 *
 * W5 (D-712): a table like the coupons (name and rule, the options, how many items offer the group, a labelled
 * on/off switch); one banner says how many groups no item offers, and the row's next step is "Add to items"
 * for those. A free option shows its name only, a priced one its "+৳20".
 */
export function ModifierGroupsContent({ initial, categories = [] }: { initial: GroupsPage; categories?: readonly CategoryChoice[] }) {
  const t = useTranslations("restaurant.modifiers");
  const { formatPrice } = useCurrency();
  const [groups, setGroups] = useState<ModifierGroupListItem[]>(initial.items);
  const [cursor, setCursor] = useState<string | null>(initial.nextCursor);
  const [loadingMore, setLoadingMore] = useState(false);
  const [dialog, setDialog] = useState<{ group: ModifierGroup | null } | null>(null);
  const [switching, setSwitching] = useState<string | null>(null);
  const [itemsOf, setItemsOf] = useState<ModifierGroup | null>(null);
  // rst-t2 (posmic CG-32): what each option takes from the shelves.
  const [ingredientsOf, setIngredientsOf] = useState<ModifierGroup | null>(null);

  const ruleText = (group: ModifierGroup) => {
    const rule = selectionRuleOf(group);
    switch (rule.kind) {
      case "exactly":
        return t("rule.exactly", { count: rule.count });
      case "between":
        return t("rule.between", { min: rule.min, max: rule.max });
      case "upTo":
        return t("rule.upTo", { max: rule.max });
      case "atLeast":
        return t("rule.atLeast", { min: rule.min });
      default:
        return t("rule.any");
    }
  };

  // A saved group keeps its count of items (the group's own routes do not answer it).
  const keep = (saved: ModifierGroup) =>
    setGroups((current) =>
      current.some((group) => group.id === saved.id)
        ? current.map((group) => (group.id === saved.id ? { ...saved, productCount: group.productCount } : group))
        : [...current, { ...saved, productCount: 0 }],
    );
  const counted = (groupId: string, productCount: number) => setGroups((current) => current.map((group) => (group.id === groupId ? { ...group, productCount } : group)));

  async function loadMore() {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await restaurantApi.modifierGroups({ limit: PAGE, cursor });
      setGroups((current) => [...current, ...page.items.filter((item) => !current.some((group) => group.id === item.id))]);
      setCursor(page.nextCursor);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    } finally {
      setLoadingMore(false);
    }
  }

  async function toggle(group: ModifierGroup) {
    if (switching) return;
    setSwitching(group.id);
    try {
      keep(await restaurantApi.updateModifierGroup(group.id, toggledGroupBody(group, !group.isActive)));
    } catch (error) {
      toast.error(describeApiError(error, t("dialog.failed")));
    } finally {
      setSwitching(null);
    }
  }

  const unusedCount = groups.filter((group) => usageOf(group).kind === "unused").length;

  const columns: DataTableColumn<ModifierGroupListItem>[] = [
    {
      id: "name",
      header: t("columns.group"),
      cell: (group) => (
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1" data-group={group.name}>
          <span className={cn("text-body font-medium", group.isActive ? "text-ink" : "text-ink-3")}>{group.name}</span>
          {group.minSelect > 0 ? <Badge variant="info">{t("requiredBadge")}</Badge> : null}
        </div>
      ),
    },
    {
      id: "rule",
      header: t("columns.rule"),
      cell: (group) => <span className="text-small text-ink-2">{ruleText(group)}</span>,
    },
    {
      id: "options",
      header: t("columns.options"),
      className: "hidden lg:table-cell",
      headerClassName: "hidden lg:table-cell",
      cell: (group) => {
        const options = group.options.filter((option) => option.isActive);
        if (options.length === 0) return <span className="text-caption text-ink-3">{t("noOptions")}</span>;
        const shown = options.slice(0, OPTIONS_SHOWN);
        return (
          <ul className={cn("flex flex-wrap gap-1.5", group.isActive ? null : "opacity-70")}>
            {shown.map((option) => {
              const delta = Number(option.priceDelta);
              const free = isFreeOption(option);
              return (
                <li key={option.id}>
                  <Badge variant="chip" title={free ? t("freeHint") : undefined} data-price-zero={free ? "" : undefined}>
                    {option.name}
                    {delta !== 0 ? <span className="tabular-nums text-ink-3">{`${delta > 0 ? "+" : "−"}${formatPrice(Math.abs(delta))}`}</span> : null}
                  </Badge>
                </li>
              );
            })}
            {options.length > shown.length ? <li className="text-caption text-ink-3">{t("moreOptions", { count: options.length - shown.length })}</li> : null}
          </ul>
        );
      },
    },
    {
      id: "items",
      header: t("columns.items"),
      cell: (group) => {
        const usage = usageOf(group);
        if (usage.kind === "unused") {
          return (
            <Badge variant="warning" data-usage="unused">
              {t("notOnItemsPill")}
            </Badge>
          );
        }
        if (usage.kind === "used") return <span className="text-small text-ink-2 tabular-nums" data-usage="used">{t("usedBy", { count: usage.count })}</span>;
        return <span className="text-small text-ink-3">{t("off")}</span>;
      },
    },
    {
      id: "active",
      header: t("columns.active"),
      className: "w-[110px]",
      cell: (group) => (
        <div className="flex items-center gap-2">
          <Switch
            checked={group.isActive}
            onCheckedChange={() => void toggle(group)}
            disabled={switching !== null}
            aria-label={group.isActive ? t("switchOff", { name: group.name }) : t("switchOn", { name: group.name })}
            data-toggle-group={group.isActive ? "off" : "on"}
          />
          {switching === group.id ? <Loader2 className="size-4 animate-spin text-ink-3" aria-hidden /> : null}
        </div>
      ),
    },
  ];

  const rowActions = (group: ModifierGroupListItem): DataTableAction[] => {
    const unused = usageOf(group).kind === "unused";
    const addToItems: DataTableAction = {
      id: "items",
      label: unused ? t("addToItemsShort") : t("changeItems"),
      icon: <Utensils className="size-4" />,
      onClick: () => setItemsOf(group),
    };
    const edit: DataTableAction = { id: "edit", label: t("editShort"), icon: <Pencil className="size-4" />, onClick: () => setDialog({ group }) };
    const ingredients: DataTableAction = { id: "ingredients", label: t("ingredientsShort"), icon: <CookingPot className="size-4" />, onClick: () => setIngredientsOf(group) };
    if (!group.isActive) return [edit, ingredients];
    return unused ? [addToItems, edit, ingredients] : [edit, addToItems, ingredients];
  };

  return (
    <PageShell data-modifier-groups="">
      <RestaurantPageHeader
        title={t("title")}
        description={t("description")}
        primary={
          <Button type="button" onClick={() => setDialog({ group: null })} data-add-group="">
            <Plus className="size-4" />
            {t("add")}
          </Button>
        }
      />

      {unusedCount > 0 ? (
        <WarningBanner data-unused-groups="">{t("unusedBanner", { count: unusedCount })}</WarningBanner>
      ) : null}

      <DataTable
        data={groups}
        columns={columns}
        keyField="id"
        rowActions={rowActions}
        rowActionsHeader=""
        emptyIcon={<ListPlus className="h-10 w-10" />}
        emptyMessage={t("empty")}
      />

      {cursor ? (
        <div className="flex justify-center">
          <Button type="button" variant="secondary" onClick={() => void loadMore()} disabled={loadingMore}>
            {loadingMore ? <Loader2 className="size-4 animate-spin" /> : null}
            {t("more")}
          </Button>
        </div>
      ) : null}

      <ModifierOptionIngredientsDialog open={ingredientsOf !== null} onOpenChange={(open) => !open && setIngredientsOf(null)} group={ingredientsOf} />
      <ModifierGroupItemsDialog open={itemsOf !== null} onOpenChange={(open) => !open && setItemsOf(null)} group={itemsOf} categories={categories} onSaved={counted} />
      <ModifierGroupDialog open={dialog !== null} onOpenChange={(open) => !open && setDialog(null)} group={dialog?.group ?? null} onSaved={keep} />
    </PageShell>
  );
}
