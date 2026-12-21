import "server-only";

import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { rstModifierGroups, rstModifierOptions, rstProductModifierGroups } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { ValidationError } from "@/lib/api/errors";
import { quantizeToCurrency } from "@/lib/intl/money";

/**
 * A unit's price with its options: the product's price (the customer's group price where it applies) plus the sum of
 * the options' changes, to the currency (Posmic till-core's `modifiedUnitPrice`, the same sum). The server refuses one
 * below nothing.
 */
export function modifiedUnitPrice(basePrice: number, priceDeltas: readonly number[], currency: string): number {
  const delta = quantizeToCurrency(priceDeltas.reduce((sum, change) => sum + change, 0), currency);
  return delta === 0 ? basePrice : quantizeToCurrency(basePrice + delta, currency);
}

/**
 * Modifiers on a sale line (RST2, D-326; docs/restaurant-plan.md): the options a line takes, checked
 * against the product's groups and priced on the server. A line's unit price is the product's price
 * (the customer's group price where it applies) plus its options' changes; a till never sends the
 * sum. The line keeps the options as sold (names and changes), so a receipt printed later, a return
 * and a report read what was sold whatever the groups say since.
 *
 * A sale rung up now is held to the groups as they stand: each option on and in a group the product
 * offers, each group's fewest and most choices, a required group answered. An offline sale replayed
 * already happened: its options need only exist, at the change they carry now.
 */

/** An option chosen on a line, as sold. */
export interface ChosenModifier {
  optionId: string;
  groupId: string;
  /** The group's name ("Spice level"). */
  group: string;
  /** The option's name ("Hot"). */
  name: string;
  /** What it adds to a unit's price (negative takes off). */
  priceDelta: number;
}

/** What a line asks for: the options by id. */
export interface ModifierChoice {
  optionId: string;
}

interface GroupFacts {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number | null;
  isActive: boolean;
}

interface OptionFacts {
  id: string;
  groupId: string;
  name: string;
  priceDelta: number;
  isActive: boolean;
}

/** What one sale's lines need to check their options: the products' groups and the options asked for. */
export interface LineModifierCatalog {
  groupsOfProduct: Map<string, GroupFacts[]>;
  options: Map<string, OptionFacts>;
  groups: Map<string, GroupFacts>;
}

const OPTION_ID = /^[0-9a-f]{24}$/i;

/** Reads, in two queries, the groups every product in the sale offers and the options its lines ask for. */
export async function loadLineModifierCatalog(lines: ReadonlyArray<{ productId: string; modifiers?: readonly ModifierChoice[] | null }>, executor: Executor = db): Promise<LineModifierCatalog> {
  const productIds = [...new Set(lines.map((line) => String(line.productId)))].filter((id) => OPTION_ID.test(id));
  const optionIds = [...new Set(lines.flatMap((line) => (line.modifiers ?? []).map((choice) => String(choice?.optionId ?? ""))))].filter((id) => OPTION_ID.test(id));
  const groupsOfProduct = new Map<string, GroupFacts[]>();
  const groups = new Map<string, GroupFacts>();
  const options = new Map<string, OptionFacts>();
  if (productIds.length) {
    const links = await executor
      .select({ productId: rstProductModifierGroups.productId, position: rstProductModifierGroups.position, group: rstModifierGroups })
      .from(rstProductModifierGroups)
      .innerJoin(rstModifierGroups, eq(rstModifierGroups._id, rstProductModifierGroups.groupId))
      .where(inArray(rstProductModifierGroups.productId, productIds));
    for (const link of links.sort((a, b) => a.position - b.position)) {
      const facts: GroupFacts = { id: link.group._id, name: link.group.name, minSelect: link.group.minSelect, maxSelect: link.group.maxSelect, isActive: link.group.isActive };
      groups.set(facts.id, facts);
      groupsOfProduct.set(link.productId, [...(groupsOfProduct.get(link.productId) ?? []), facts]);
    }
  }
  if (optionIds.length) {
    const rows = await executor
      .select({ option: rstModifierOptions, group: rstModifierGroups })
      .from(rstModifierOptions)
      .innerJoin(rstModifierGroups, eq(rstModifierGroups._id, rstModifierOptions.groupId))
      .where(inArray(rstModifierOptions._id, optionIds));
    for (const { option, group } of rows) {
      options.set(option._id, { id: option._id, groupId: option.groupId, name: option.name, priceDelta: option.priceDelta, isActive: option.isActive });
      if (!groups.has(group._id)) groups.set(group._id, { id: group._id, name: group.name, minSelect: group.minSelect, maxSelect: group.maxSelect, isActive: group.isActive });
    }
  }
  return { groupsOfProduct, options, groups };
}

/**
 * The options a line takes, checked and as sold (their sum is `modifiedUnitPrice`'s). [strict]
 * holds a sale rung up now to the groups as they stand; an offline replay only needs its options to
 * exist. A gift card and a combo take none.
 */
export function chooseLineModifiers(
  catalog: LineModifierCatalog,
  line: { productId: string; modifiers?: readonly ModifierChoice[] | null },
  item: { name: string; kind: string },
  { strict }: { strict: boolean },
): { chosen: ChosenModifier[] } {
  const asked = (line.modifiers ?? []).map((choice) => String(choice?.optionId ?? "").toLowerCase());
  const offered = (catalog.groupsOfProduct.get(String(line.productId)) ?? []).filter((group) => group.isActive);
  if (asked.length === 0) {
    const required = strict ? offered.find((group) => group.minSelect > 0) : undefined;
    if (required) throw new ValidationError(`${item.name}: choose ${required.name}`);
    return { chosen: [] };
  }
  if (item.kind === "gift_card" || item.kind === "combo") throw new ValidationError(`${item.name} takes no modifiers`);
  if (new Set(asked).size !== asked.length) throw new ValidationError(`${item.name}: an option is chosen twice`);
  const chosen = asked.map((id): ChosenModifier => {
    const option = catalog.options.get(id);
    const group = option ? catalog.groups.get(option.groupId) : undefined;
    if (!option || !group) throw new ValidationError(`${item.name}: an option chosen does not exist`);
    if (strict) {
      if (!option.isActive || !group.isActive) throw new ValidationError(`${item.name}: ${option.name} is no longer offered`);
      if (!offered.some((candidate) => candidate.id === group.id)) throw new ValidationError(`${item.name} does not offer ${option.name}`);
    }
    return { optionId: option.id, groupId: group.id, group: group.name, name: option.name, priceDelta: option.priceDelta };
  });
  if (strict) {
    for (const group of offered) {
      const count = chosen.filter((choice) => choice.groupId === group.id).length;
      if (count < group.minSelect) throw new ValidationError(`${item.name}: choose ${group.minSelect === 1 ? group.name : `at least ${group.minSelect} of ${group.name}`}`);
      if (group.maxSelect !== null && count > group.maxSelect) throw new ValidationError(`${item.name}: at most ${group.maxSelect} of ${group.name}`);
    }
  }
  return { chosen };
}
