import { ALL_PERMISSIONS } from "@/config/permissions.config";

/**
 * Roles review 6: permissions that do nothing without another one.
 *
 * A pair is listed only when the code gives the key no use at all without
 * the other: every screen and route that reads it is reachable only by
 * someone holding the other too (checked 2026-10-19 against the routes, page
 * guards and services named beside each). A key that also works somewhere
 * else is left out on purpose, however natural the pair looks: e.g.
 * `products.edit` (its page opens from Inventory), `purchasing.pay`
 * (Payables), `sales.receipt` (Money in), `pos.return` (store credit cash-out
 * under Sales), `accounting.reverse` (receipts, bills, payments).
 *
 * Client-safe and pure: the role matrix ticks what a key needs, and a save
 * answers a warning (never an error) for a need left unmet; a role may still
 * be saved that way, since the owner may be part-way through.
 */
export const PERMISSION_DEPENDENCIES: Readonly<Record<string, readonly string[]>> = {
  // Every sale, the till's too, needs `sales.create` (lib/sales/create-sale.ts "You cannot take a sale").
  "pos.access": ["sales.create"],
  // Only through /api/pos/registers/… (pos.access): lib/pos/register-session.ts.
  "pos.open_register": ["pos.access"],
  "pos.close_register": ["pos.access"],
  "pos.cash_in_out": ["pos.access"],
  // The kiosk queue and kiosk-linked checkout are POS work, always guarded
  // by the actual switched-in operator in later waves.
  "pos.kiosk_orders": ["pos.access"],
  // Only a till void (channel "pos", /api/pos/sales/[id]/void); the back office voids with sales.edit.
  "pos.void": ["pos.access"],
  // Only the till offers a discount; the back-office sale form has none.
  "pos.discount": ["pos.access"],
  // A discount on a combo is a discount: it is refused without pos.discount and its limit (lib/access/role-limits.ts).
  "pos.combo_discount": ["pos.discount"],
  // Only the till sells tax-free on request (lib/tax/sale-tax.ts).
  "pos.tax_exempt": ["pos.access"],
  // A table's tab is opened, filled and billed from the till (the floor sits inside it), and billing is a sale.
  "restaurant.tables": ["pos.access"],
  // Its one screen is the void button on /sales/[id] (sales.view).
  "sales.edit": ["sales.view"],
  // Read only by dueScope, whose every caller requires sales.receipt (lib/receivables/customer-receipts.ts).
  "sales.receipt_any_branch": ["sales.receipt"],
  // Import and export sit only on the products, categories and brands lists (products.view).
  "products.import": ["products.view"],
  // A new count opens /inventory/counts/[id] (inventory.view), the only place to count.
  "inventory.count": ["inventory.view"],
  // Only on the customers list, detail and groups pages (customers.view).
  "customers.edit": ["customers.view"],
  "customers.delete": ["customers.view"],
  "customers.import": ["customers.view"],
  // Only on the suppliers list and detail pages (suppliers.view).
  "suppliers.edit": ["suppliers.view"],
  "suppliers.delete": ["suppliers.view"],
  "suppliers.import": ["suppliers.view"],
  // Only on /staff and /staff/[id] (staff.view): components/staff/staff-list-content.tsx, staff-detail.tsx.
  "staff.edit": ["staff.view"],
  "staff.suspend": ["staff.view"],
  "staff.delete": ["staff.view"],
  "staff.set_pin": ["staff.view"],
  // Only on /accounting/periods (accounting.view).
  "accounting.close_period": ["accounting.view"],
  // Its one screen is the customer's loyalty tab under /customers/[id].
  "loyalty.adjust": ["customers.view"],
  // Only on /gift-cards/[id] or the /gift-cards list (gift_cards.manage).
  "gift_cards.void": ["gift_cards.manage"],
  "gift_cards.block": ["gift_cards.manage"],
  "gift_cards.reveal": ["gift_cards.manage"],
  "gift_cards.issue": ["gift_cards.manage"],
  // "Gift cards are sold at the POS" (create-sale.ts), and a sale needs sales.create.
  "gift_cards.sell": ["pos.access", "sales.create"],
  // Taken as a tender of a sale, at the till or the back office.
  "gift_cards.redeem": ["sales.create"],
  // Quotations P16: every quotation page and route needs quotations.view; a conversion is a sale.
  "quotations.create": ["quotations.view"],
  "quotations.convert": ["quotations.view", "sales.create"],
  "quotations.cancel": ["quotations.view"],
  // HRM P5: every HR page and route needs hr.view; running payroll needs seeing pay.
  "hr.manage_employees": ["hr.view"],
  "hr.view_private": ["hr.view"],
  "hr.manage_roster": ["hr.view"],
  "hr.manage_attendance": ["hr.view"],
  "hr.manage_leave": ["hr.view"],
  "hr.view_pay": ["hr.view"],
  "hr.run_payroll": ["hr.view", "hr.view_pay"],
  // HRM2 §4.19: every new key needs hr.view, and the pay ones seeing pay.
  "hr.approve_payroll": ["hr.view", "hr.view_pay"],
  "hr.give_bonus": ["hr.view", "hr.view_pay", "hr.run_payroll"],
  "hr.manage_statutory": ["hr.view", "hr.view_pay"],
  "hr.manage_variable_pay": ["hr.view", "hr.view_pay"],
  "hr.propose_pay_change": ["hr.view", "hr.view_pay"],
  "hr.approve_pay_change": ["hr.view", "hr.view_pay"],
  "hr.manage_letters": ["hr.view"],
  "hr.manage_appraisals": ["hr.view", "hr.view_private"],
  "hr.manage_training": ["hr.view"],
  "hr.manage_recruitment": ["hr.view"],
  "hr.approve_claims": ["hr.view"],
  // CRM: every Marketing page and route needs marketing.view (docs/CRM_PLAN.md P21).
  "marketing.send": ["marketing.view"],
  "marketing.manage": ["marketing.view"],
  "marketing.coupons": ["marketing.view"],
  "marketing.promotions": ["marketing.view"],
  "hotel.cash_without_drawer": ["hotel.deposits"],
  "hotel.bill_corrections": ["hotel.folio"],
  // Catering port (D-805): every catering key reads the events first; booking changes are a manager's; the final bill is a sale.
  "catering.manage": ["catering.view"],
  "catering.confirm_override": ["catering.manage"],
  "catering.payments": ["catering.view"],
  "catering.cancel": ["catering.manage"],
  "catering.close": ["catering.view", "sales.create"],
  "catering.production": ["catering.view"],
  "catering.logistics": ["catering.view"],
  "catering.reports": ["catering.view"],
};

/** Everything `key` needs, directly or through what it needs, in catalogue order. */
export function requirementsOf(key: string): string[] {
  const found = new Set<string>();
  const visit = (current: string) => {
    for (const need of PERMISSION_DEPENDENCIES[current] ?? []) {
      if (found.has(need) || need === key) continue;
      found.add(need);
      visit(need);
    }
  };
  visit(key);
  return ALL_PERMISSIONS.filter((entry) => found.has(entry));
}

/** Every key that needs `key`, directly or through another, in catalogue order. */
export function dependentsOf(key: string): string[] {
  return ALL_PERMISSIONS.filter((entry) => entry !== key && requirementsOf(entry).includes(key));
}

export interface UnmetDependency {
  /** A key the role grants… */
  key: string;
  /** …that does nothing without these, which it does not grant. */
  missing: string[];
}

/** The keys of a role that do nothing as it stands, each with what it lacks. */
export function unmetDependencies(permissions: readonly string[]): UnmetDependency[] {
  const held = new Set(permissions);
  return ALL_PERMISSIONS.filter((key) => held.has(key)).flatMap((key) => {
    const missing = requirementsOf(key).filter((need) => !held.has(need));
    return missing.length > 0 ? [{ key, missing }] : [];
  });
}

/**
 * Ticking `keys` on a role: what else to tick so they work. `canTick` says
 * which keys the editor may change; a need they may not tick is `blocked`.
 */
export function ticksFor(
  permissions: readonly string[],
  keys: readonly string[],
  canTick: (key: string) => boolean,
): { added: string[]; blocked: string[] } {
  const held = new Set([...permissions, ...keys]);
  const needed = new Set(keys.flatMap(requirementsOf).filter((need) => !held.has(need)));
  const ordered = ALL_PERMISSIONS.filter((key) => needed.has(key));
  return { added: ordered.filter(canTick), blocked: ordered.filter((key) => !canTick(key)) };
}

/** Unticking `keys`: the ticked keys that would stop working. */
export function brokenByRemoving(permissions: readonly string[], keys: readonly string[]): string[] {
  const removed = new Set(keys);
  const remaining = new Set(permissions.filter((key) => !removed.has(key)));
  return ALL_PERMISSIONS.filter(
    (key) => remaining.has(key) && requirementsOf(key).some((need) => removed.has(need)),
  );
}
