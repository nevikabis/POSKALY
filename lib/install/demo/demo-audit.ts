import { locales } from "@/config/i18n.config";
import { hasValidGtinCheckDigit } from "@/lib/barcode/standards";
import { DEMO_QUOTATIONS, type DemoQuotationPlan, type DemoQuotationState } from "@/lib/install/demo/demo-quotations";
import { demoHr, demoHr2, type DemoHr, type DemoHr2 } from "@/lib/install/demo/demo-hr";
import { isDemoPhone, type DemoShop } from "@/lib/install/demo/demo-shop";
import { CouponInputSchema, SHARED_CODE_LENGTH, normalizeCouponCode } from "@/lib/marketing/coupons/coupon-rules";
import { SegmentRulesSchema } from "@/lib/marketing/segment-rules";
import { templateProblems } from "@/lib/marketing/template-catalog";
import { comboItemsListTotal, comboValidationErrors, type ComboPartFacts } from "@/lib/products/combo-validation";
import { percentOffPrice } from "@/lib/sales/combo-pricing";
import { normalizePhoneNumber } from "@/lib/sms/phone";

/**
 * The contract the demo data keeps — a pure function over the data, so a
 * unit test pins it without a database (tests/demo-shop.test.ts) and the
 * seed checks it again before writing.
 *
 * The rules, each one a defect the seeded business would otherwise carry:
 * - the shape the prompt promised: 2 branches (one default), 3 registers, a
 *   person for each of the 6 roles, 8 categories, 62 products with variants
 *   (two of them combos: one at a fixed price, one at a percent off), 2
 *   units, 2 tax groups, 5 suppliers, 40 customers;
 * - every reference resolves (a product's category, unit, tax group, brand
 *   and supplier; a register's branch; a person's branches and registers; a
 *   customer's group and branch);
 * - every code is unique where the app makes it unique (ids, SKUs, barcodes
 *   across products and variants, customer phones and emails, supplier
 *   codes, category and brand slugs) and every barcode is a valid EAN-13;
 * - every phone is one the app's validation accepts as it is, on the demo's
 *   prefix that no operator serves;
 * - the counts the lists print are true (`productCount`);
 * - the kind's policy holds (a gift card is never taxed and holds no stock;
 *   a service holds no stock; a stock item has a cost; a combo holds no
 *   stock, unit or cost of its own and passes the combo rules against the
 *   demo's own parts, a percent-off one priced as its parts work out);
 * - NOTHING is a credential: no key anywhere in the data names a password,
 *   a PIN, a secret, a token or a hash. Sign-ins come only from
 *   config/demo-credentials.ts;
 * - the quotations the history writes (demo-quotations.ts): four, one in
 *   each state (draft, sent, converted, expired), naming the demo's own
 *   products (never a gift card) and customers, a walk-in on the demo's
 *   phone prefix, each written by someone whose role makes quotations.
 * - HR (P38, demo-hr.ts): an HR file for each of the 7 logins and 3 people
 *   without one, 3 departments, 3 leave types, 2 holidays ahead; every
 *   reference resolves (a login, a branch, a department, a shift), everyone
 *   but the owner is paid and on the roster, a person without a login has a
 *   name and a demo phone, and no PIN anywhere.
 * - HRM2 (docs/HRM2_PLAN.md W3-B, demo-hr.ts): the tax year is called
 *   "Sample", so nobody takes its made-up slabs for a real table (E1), and
 *   its slabs are ones the app would save; every person, department and
 *   branch the examples name exists; the candidate has a demo phone.
 * - the marketing (CRM P22) is what the pages promise: 3 offer templates, 2
 *   segments, 1 coupon and 2 campaigns, each one the app would save (the
 *   template, segment and coupon rules), a coupon with one shared code only,
 *   campaigns naming a template that has words for their channels, and
 *   customers whose birthdays are real days, whose language is one the app
 *   has, and who agreed to offers only on a channel they have an address for.
 */

export const DEMO_EXPECTED = {
  locations: 2,
  registers: 3,
  kiosks: 1,
  roles: ["administrator", "manager", "cashier", "accountant", "stock-keeper", "purchaser"],
  categories: 8,
  products: 62,
  units: 2,
  taxGroups: 2,
  suppliers: 5,
  customers: 40,
  quotations: 4,
  hr: { employees: 10, withoutLogin: 3, departments: 3, leaveTypes: 3, holidays: 2, claims: 2 },
  templates: 3,
  segments: 2,
  coupons: 1,
  campaigns: 2,
  promotions: 2,
  feedback: 3,
  followUps: 3,
} as const;

const QUOTATION_STATES: readonly DemoQuotationState[] = ["draft", "sent", "converted", "expired"];
const QUOTATION_WRITER_ROLES = ["administrator", "manager"];

/** The business's language (demo-settings.ts) and the one the demo's offers are also written in. */
const DEMO_TEMPLATE_LOCALES = ["en", "bn"] as const;

/** Whether `month`/`day` (and `year`) name a day there is; 29 February is a birthday in any year. */
function isBirthday(birthday: { month: number; day: number; year?: number }): boolean {
  const { month, day, year } = birthday;
  if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(day) || day < 1) return false;
  if (year !== undefined && (!Number.isInteger(year) || year < 1900 || year > 2010)) return false;
  // A leap year when none is given, so 29 February passes; a given year must have that day.
  const date = new Date(Date.UTC(year ?? 2000, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

const CREDENTIAL_KEY = /pass(word)?|^pin$|pinhash|secret|token|hash|salt|api[-_]?key|credential|otp/i;

/** Every key path in a value whose key looks like a credential. */
export function credentialPaths(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((entry, index) => credentialPaths(entry, `${path}[${index}]`));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([key, entry]) => [
    ...(CREDENTIAL_KEY.test(key) ? [`${path}.${key}`.replace(/^\./, "")] : []),
    ...credentialPaths(entry, `${path}.${key}`),
  ]);
}

function duplicates(values: Array<string | undefined | null>): string[] {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const value of values) {
    if (!value) continue;
    const folded = value.trim().toUpperCase();
    if (seen.has(folded)) twice.add(value);
    seen.add(folded);
  }
  return [...twice];
}

/** A combo against the rules the product service saves one by, its parts being the demo's own products. */
function auditCombo(product: DemoShop["products"][number], shop: DemoShop, fail: (message: string) => void) {
  if (product.trackStock || product.cost !== undefined || product.variants.length > 0) fail(`${product.name}: a combo holds no stock, cost or variants of its own`);
  if (!product.combo) {
    fail(`${product.name}: a combo with no parts`);
    return;
  }
  const unitDecimals = new Map(shop.units.map((unit) => [unit._id, unit.decimals]));
  const parts = new Map<string, ComboPartFacts>(
    shop.products.map((entry) => [
      entry._id,
      {
        productId: entry._id,
        name: entry.name,
        kind: entry.kind,
        status: entry.status,
        price: entry.price,
        unitDecimals: entry.unitId ? (unitDecimals.get(entry.unitId) ?? 0) : 0,
        variants: entry.variants.map((variant) => ({ _id: variant._id, name: variant.sku, price: variant.price })),
      },
    ]),
  );
  const currency = shop.business.currency;
  for (const [path, message] of comboValidationErrors({ comboId: product._id, price: product.price, combo: product.combo, parts, currency })) {
    fail(`${product.name} (${path}): ${message}`);
  }
  if (product.combo.priceMode === "percent_off") {
    const price = percentOffPrice(comboItemsListTotal(product.combo.items, parts, currency), product.combo.percentOff ?? 0, currency);
    if (price !== product.price) fail(`${product.name}: priced ${product.price}, its parts less ${product.combo.percentOff}% come to ${price}`);
  }
}

/** The demo's HR data against the shop's people and branches (P38). */
export function auditDemoHr(shop: DemoShop, hr: DemoHr): string[] {
  const errors: string[] = [];
  const fail = (message: string) => errors.push(message);
  const expect = DEMO_EXPECTED.hr;
  if (hr.people.length !== expect.employees) fail(`HR files: ${hr.people.length}, the demo promises ${expect.employees}`);
  const without = hr.people.filter((person) => person.userKey === null);
  if (without.length !== expect.withoutLogin) fail(`People without a login: ${without.length}, the demo promises ${expect.withoutLogin}`);
  if (hr.departments.length !== expect.departments) fail(`Departments: ${hr.departments.length}, the demo promises ${expect.departments}`);
  if (hr.leaveTypes.length !== expect.leaveTypes) fail(`Leave types: ${hr.leaveTypes.length}, the demo promises ${expect.leaveTypes}`);
  if (hr.holidays.length !== expect.holidays) fail(`Holidays: ${hr.holidays.length}, the demo promises ${expect.holidays}`);
  for (const user of shop.users) {
    const files = hr.people.filter((person) => person.userKey === user.key).length;
    if (files !== 1) fail(`${user.name} has ${files} HR files, not one`);
  }
  const branches = new Set(shop.locations.map((location) => location._id));
  const departments = new Set(hr.departments.map((department) => department.key));
  const shifts = new Set(hr.shifts.map((shift) => shift.key));
  for (const person of hr.people) {
    const label = person.name ?? person.userKey ?? person.key;
    if (person.userKey && !shop.users.some((user) => user.key === person.userKey)) fail(`${label}: no such login`);
    if (!person.userKey && (!person.name || !person.jobTitle)) fail(`${person.key}: someone without a login needs a name and a job title`);
    if (person.phone && !isDemoPhone(person.phone)) fail(`${label}'s phone ${person.phone} is not on the demo's prefix`);
    for (const id of [person.homeLocationId, ...person.otherLocationIds]) if (!branches.has(id)) fail(`${label} works at a branch that does not exist`);
    if (!departments.has(person.department)) fail(`${label} is in a department that does not exist`);
    if (person.shift && !shifts.has(person.shift)) fail(`${label} works a shift that does not exist`);
    if (person.shift && person.workDays.length === 0) fail(`${label} is on the roster with no working day`);
    if (!(person.hiredDaysBefore > 60)) fail(`${label} must have joined before last month`);
    const owner = shop.users.find((user) => user.key === person.userKey)?.isOwner === true;
    if (!owner && (!person.pay || !(person.pay.amount > 0) || !person.shift)) fail(`${label} must be paid and on the roster`);
  }
  for (const name of duplicates(hr.people.map((person) => person.name))) fail(`${name} has two HR files`);
  for (const name of duplicates(hr.leaveTypes.map((type) => type.name))) fail(`The leave type ${name} is there twice`);
  for (const holiday of hr.holidays) {
    if (!(holiday.inDays > 14)) fail(`${holiday.name} must lie past next week, after the roster the demo writes`);
    if (holiday.locationId && !branches.has(holiday.locationId)) fail(`${holiday.name} names a branch that does not exist`);
  }
  for (const path of credentialPaths(hr)) fail(`The demo's HR data holds a credential-like field: ${path}`);
  return errors;
}

/** The demo's HRM2 examples against its people (W3-B). */
export function auditDemoHr2(shop: DemoShop, hr: DemoHr, hr2: DemoHr2): string[] {
  const errors: string[] = [];
  const fail = (message: string) => errors.push(message);
  if (hr2.taxYear.name !== "Sample") fail(`The demo's tax year is called "${hr2.taxYear.name}": it must be "Sample", so nobody takes it for a real table`);
  const slabs = hr2.taxYear.slabs;
  if (slabs.length === 0 || slabs[slabs.length - 1]!.upTo !== null) fail("The sample tax year's last slab must have no upper limit");
  for (let index = 1; index < slabs.length; index += 1) {
    const before = slabs[index - 1]!.upTo;
    const upTo = slabs[index]!.upTo;
    if (before === null || (upTo !== null && upTo <= before)) fail(`The sample tax year's slab ${index + 1} must go higher than the one before`);
  }
  for (const slab of slabs) if (!(slab.rate >= 0 && slab.rate <= 100)) fail(`A sample tax rate of ${slab.rate}% is not a percent`);
  const people = new Map(hr.people.map((person) => [person.key, person]));
  const departments = new Set(hr.departments.map((department) => department.key));
  if (hr2.claims.length !== DEMO_EXPECTED.hr.claims) fail(`Expense claims: ${hr2.claims.length}, the demo promises ${DEMO_EXPECTED.hr.claims}`);
  for (const claim of hr2.claims) {
    const person = people.get(claim.personKey);
    if (!person) fail(`The ${claim.key} claim names nobody the demo has`);
    if (!(claim.amount > 0) || claim.inDays > 0) fail(`The ${claim.key} claim needs an amount and a day in the past`);
  }
  // The paid claim is made by HR for someone without a login; the waiting one by a login on My work.
  if (people.get(hr2.claims.find((claim) => claim.key === "paid")?.personKey ?? "")?.userKey !== null) fail("The paid claim must be someone's without a login");
  if (!people.get(hr2.claims.find((claim) => claim.key === "waiting")?.personKey ?? "")?.userKey) fail("The waiting claim must be a login's own");
  if (!departments.has(hr2.tiffin.department) || !departments.has(hr2.opening.department)) fail("An HRM2 example names a department that does not exist");
  if (!shop.locations.some((location) => location._id === hr2.opening.locationId)) fail("The job opening names a branch that does not exist");
  if (!people.get(hr2.training.personKey)?.jobTitle) fail("The training's person needs a job title it can be required for");
  if (!isDemoPhone(hr2.candidate.phone)) fail(`The candidate's phone ${hr2.candidate.phone} is not on the demo's prefix`);
  for (const path of credentialPaths(hr2)) fail(`The demo's HRM2 data holds a credential-like field: ${path}`);
  return errors;
}

export interface DemoAuditResult {
  errors: string[];
  counts: Record<string, number>;
}

export function auditDemoShop(shop: DemoShop, quotations: readonly DemoQuotationPlan[] = DEMO_QUOTATIONS): DemoAuditResult {
  const errors: string[] = [];
  const fail = (message: string) => errors.push(message);
  const ids = <T extends { _id: string }>(list: T[]) => new Set(list.map((entry) => entry._id));

  // ---- Shape -------------------------------------------------------------
  const expectCount = (label: string, actual: number, expected: number) => {
    if (actual !== expected) fail(`${label}: ${actual}, the demo promises ${expected}`);
  };
  expectCount("branches", shop.locations.length, DEMO_EXPECTED.locations);
  expectCount("registers", shop.registers.length, DEMO_EXPECTED.registers);
  expectCount("kiosks", shop.kiosks.length, DEMO_EXPECTED.kiosks);
  expectCount("categories", shop.categories.length, DEMO_EXPECTED.categories);
  expectCount("products", shop.products.length, DEMO_EXPECTED.products);
  expectCount("tax groups", shop.taxGroups.length, DEMO_EXPECTED.taxGroups);
  expectCount("suppliers", shop.suppliers.length, DEMO_EXPECTED.suppliers);
  expectCount("customers", shop.customers.length, DEMO_EXPECTED.customers);
  const unitsUsed = new Set(shop.products.flatMap((product) => (product.unitId ? [product.unitId] : [])));
  expectCount("units the products use", unitsUsed.size, DEMO_EXPECTED.units);
  if (shop.locations.filter((location) => location.isDefault).length !== 1) fail("Exactly one branch must be the default");
  for (const role of DEMO_EXPECTED.roles) {
    if (!shop.users.some((user) => user.roleSlug === role)) fail(`No one holds the ${role} role`);
  }
  if (shop.users.filter((user) => user.isOwner).length !== 1) fail("Exactly one person must be the owner");
  if (!shop.products.some((product) => product.variants.length > 0)) fail("No product has variants");
  if (!shop.products.some((product) => product.kind === "gift_card")) fail("No gift card product: the till cannot sell one");
  for (const mode of ["fixed", "percent_off"] as const) {
    if (!shop.products.some((product) => product.combo?.priceMode === mode)) fail(`No combo at a ${mode === "fixed" ? "fixed price" : "percent off"}`);
  }

  // ---- Uniqueness --------------------------------------------------------
  const allIds = [
    ...shop.locations, ...shop.registers, ...shop.kiosks, ...shop.users, ...shop.categories, ...shop.brands, ...shop.units,
    ...shop.taxRates, ...shop.taxGroups, ...shop.products, ...shop.products.flatMap((product) => product.variants),
    ...shop.suppliers, ...shop.customerGroups, ...shop.customers,
  ].map((entry) => entry._id);
  for (const id of duplicates(allIds)) fail(`The id ${id} is used twice`);
  for (const id of allIds) if (!/^[0-9a-f]{24}$/.test(id)) fail(`${id} is not a 24-hex id`);
  const skus = shop.products.flatMap((product) => [product.sku, ...product.variants.map((variant) => variant.sku)]);
  for (const sku of duplicates(skus)) fail(`The SKU ${sku} is used twice`);
  const barcodes = shop.products.flatMap((product) => [product.barcode, ...product.variants.map((variant) => variant.barcode)]);
  for (const code of duplicates(barcodes)) fail(`The barcode ${code} is used twice`);
  for (const code of barcodes) if (code && !hasValidGtinCheckDigit(code)) fail(`The barcode ${code} is not a valid EAN-13`);
  for (const product of shop.products) {
    if (product.variants.length === 0 && !product.barcode) fail(`${product.name} has no barcode`);
    if (product.variants.length > 0 && product.variants.some((variant) => !variant.barcode)) fail(`A variant of ${product.name} has no barcode`);
  }
  for (const phone of duplicates(shop.customers.map((customer) => customer.phone))) fail(`The phone ${phone} is on two customers`);
  for (const email of duplicates(shop.customers.map((customer) => customer.email))) fail(`The email ${email} is on two customers`);
  for (const email of duplicates(shop.users.map((user) => user.email))) fail(`The email ${email} is on two people`);
  for (const code of duplicates(shop.suppliers.map((supplier) => supplier.code))) fail(`The supplier code ${code} is used twice`);
  for (const slug of duplicates(shop.categories.map((category) => category.slug))) fail(`The category slug ${slug} is used twice`);
  for (const slug of duplicates(shop.brands.map((brand) => brand.slug))) fail(`The brand slug ${slug} is used twice`);
  // Every phone is the app's own E.164 (its validation takes it as it is) and on the
  // demo's prefix, which no operator serves: nothing the demo holds texts a person.
  const phones = [
    ["the business", shop.business.phone],
    ...shop.locations.map((location) => [location.name, location.phone]),
    ...shop.suppliers.map((supplier) => [supplier.name, supplier.phone]),
    ...shop.customers.map((customer) => [customer.name, customer.phone]),
  ] as const;
  for (const [owner, phone] of phones) {
    if (normalizePhoneNumber(phone) !== phone) fail(`${owner}'s phone ${phone} is not one the app accepts`);
    if (!isDemoPhone(phone)) fail(`${owner}'s phone ${phone} is not on the demo's prefix`);
  }

  // ---- References ----------------------------------------------------------
  const locationIds = ids(shop.locations);
  const categoryIds = ids(shop.categories);
  const brandIds = ids(shop.brands);
  const unitIds = ids(shop.units);
  const taxGroupIds = ids(shop.taxGroups);
  const taxRateIds = ids(shop.taxRates);
  const supplierIds = ids(shop.suppliers);
  const groupIds = ids(shop.customerGroups);
  for (const register of shop.registers) if (!locationIds.has(register.locationId)) fail(`Register ${register.code} names a branch that does not exist`);
  for (const kiosk of shop.kiosks) {
    if (!locationIds.has(kiosk.locationId)) fail(`Kiosk ${kiosk.name} names a branch that does not exist`);
    if (kiosk.kind !== "order" && kiosk.kind !== "board") fail(`Kiosk ${kiosk.name} has an unknown kind`);
    for (const categoryId of kiosk.categoryIds) if (!categoryIds.has(categoryId)) fail(`Kiosk ${kiosk.name} names a category that does not exist`);
  }
  for (const user of shop.users) {
    for (const id of user.locationIds) if (!locationIds.has(id)) fail(`${user.name} works at a branch that does not exist`);
    for (const id of user.registerIds) {
      const register = shop.registers.find((entry) => entry._id === id);
      if (!register) fail(`${user.name} works a register that does not exist`);
      else if (user.locationIds.length > 0 && !user.locationIds.includes(register.locationId)) fail(`${user.name} works a register outside their branches`);
    }
  }
  for (const group of shop.taxGroups) {
    if (group.components.length === 0) fail(`Tax group ${group.name} has no rate`);
    for (const component of group.components) if (!taxRateIds.has(component.rateId)) fail(`Tax group ${group.name} names a rate that does not exist`);
  }
  if (!taxGroupIds.has(shop.defaultTaxGroupId)) fail("The default tax group does not exist");
  for (const category of shop.categories) {
    if (category.taxGroupId && !taxGroupIds.has(category.taxGroupId)) fail(`${category.name} names a tax group that does not exist`);
    const filed = shop.products.filter((product) => product.categoryId === category._id).length;
    if (category.productCount !== filed) fail(`${category.name} says ${category.productCount} products, ${filed} are filed there`);
  }
  for (const brand of shop.brands) {
    const filed = shop.products.filter((product) => product.brandId === brand._id).length;
    if (brand.productCount !== filed) fail(`${brand.name} says ${brand.productCount} products, ${filed} carry it`);
  }
  for (const product of shop.products) {
    if (product.categoryId && !categoryIds.has(product.categoryId)) fail(`${product.name} names a category that does not exist`);
    if (product.brandId && !brandIds.has(product.brandId)) fail(`${product.name} names a brand that does not exist`);
    if (product.kind === "combo" ? product.unitId !== null : !product.unitId || !unitIds.has(product.unitId)) {
      fail(product.kind === "combo" ? `${product.name}: a combo has no unit of its own` : `${product.name} names a unit that does not exist`);
    }
    if (product.defaultSupplierId && !supplierIds.has(product.defaultSupplierId)) fail(`${product.name} names a supplier that does not exist`);
    if (product.kind === "gift_card" && (product.chargeTax || product.trackStock)) fail(`${product.name}: a gift card is never taxed and holds no stock`);
    if (product.kind === "service" && product.trackStock) fail(`${product.name}: a service holds no stock`);
    if (product.kind === "stock" && !(typeof product.cost === "number" && product.cost > 0) && product.variants.length === 0) fail(`${product.name} has no cost`);
    if (product.kind === "combo") auditCombo(product, shop, fail);
    else if (product.combo) fail(`${product.name} is not a combo but holds a combo's parts`);
    const optionIds = new Map(product.options.map((option) => [option._id, new Set(option.values.map((value) => value._id))]));
    const combos = new Set<string>();
    for (const variant of product.variants) {
      if (!(variant.cost > 0)) fail(`${product.name} ${variant.sku} has no cost`);
      if (variant.optionValues.length !== product.options.length) fail(`${variant.sku} does not name a value of every option`);
      for (const entry of variant.optionValues) {
        if (!optionIds.get(entry.optionId)?.has(entry.valueId)) fail(`${variant.sku} names an option value that does not exist`);
      }
      const combo = variant.optionValues.map((entry) => entry.valueId).join("|");
      if (combos.has(combo)) fail(`${product.name} has two variants for ${combo}`);
      combos.add(combo);
    }
  }
  for (const customer of shop.customers) {
    if (customer.groupId && !groupIds.has(customer.groupId)) fail(`${customer.name} is in a group that does not exist`);
    if (!locationIds.has(customer.createdLocationId)) fail(`${customer.name} was added at a branch that does not exist`);
    if (customer.creditLimit < 0) fail(`${customer.name} has a negative credit limit`);
  }

  // ---- Quotations -----------------------------------------------------------
  expectCount("quotations", quotations.length, DEMO_EXPECTED.quotations);
  for (const state of QUOTATION_STATES) {
    if (quotations.filter((quotation) => quotation.state === state).length !== 1) fail(`Not exactly one ${state} quotation`);
  }
  for (const quotation of quotations) {
    const label = `The ${quotation.state} quotation`;
    if ("name" in quotation.customer) {
      const name = quotation.customer.name;
      if (!shop.customers.some((customer) => customer.name === name)) fail(`${label} names no demo customer: ${name}`);
    } else if (!isDemoPhone(quotation.customer.walkIn.phone)) {
      fail(`${label}'s walk-in phone is not on the demo prefix`);
    }
    const writer = shop.users.find((user) => user.key === quotation.writer);
    if (!writer || !QUOTATION_WRITER_ROLES.includes(writer.roleSlug)) fail(`${label} is written by someone who cannot make quotations`);
    if (quotation.lines.length === 0) fail(`${label} has no lines`);
    for (const line of quotation.lines) {
      const product = shop.products.find((entry) => entry.name === line.product);
      if (!product) fail(`${label} names no demo product: ${line.product}`);
      else if (product.kind === "gift_card") fail(`${label} quotes a gift card`);
      if (!(line.qty > 0)) fail(`${label}: ${line.product} at a quantity of ${line.qty}`);
    }
  }
  // ---- Marketing -------------------------------------------------------------
  const marketing = shop.marketing;
  expectCount("offer templates", marketing.templates.length, DEMO_EXPECTED.templates);
  expectCount("segments", marketing.segments.length, DEMO_EXPECTED.segments);
  expectCount("coupons", marketing.coupons.length, DEMO_EXPECTED.coupons);
  expectCount("campaigns", marketing.campaigns.length, DEMO_EXPECTED.campaigns);
  expectCount("promotions", marketing.promotions.length, DEMO_EXPECTED.promotions);
  expectCount("feedback", marketing.feedback.length, DEMO_EXPECTED.feedback);
  expectCount("follow-ups", marketing.followUps.length, DEMO_EXPECTED.followUps);
  for (const customer of shop.customers) {
    if (!isBirthday(customer.birthday)) fail(`${customer.name}'s birthday is not a day of the year`);
    if (customer.language !== undefined && !(locales as readonly string[]).includes(customer.language)) fail(`${customer.name} reads ${customer.language}, a language the app does not have`);
    if (customer.offers.email !== "not_asked" && !customer.email) fail(`${customer.name} answered about email offers without an email address`);
    if (customer.offers.sms !== "not_asked" && !customer.phone) fail(`${customer.name} answered about SMS offers without a phone`);
  }
  for (const channel of ["sms", "email"] as const) {
    if (!shop.customers.some((customer) => customer.offers[channel] === "subscribed")) fail(`Nobody agreed to ${channel} offers: a campaign would reach no one`);
  }
  const tierNames = new Set(marketing.tiers.map((tier) => tier.name));
  const thresholds = marketing.tiers.map((tier) => tier.threshold);
  if (thresholds[0] !== 0 || thresholds.some((value, index) => index > 0 && value <= thresholds[index - 1]!)) {
    fail("The tiers must start at 0 points and rise");
  }
  const tiersKnown = (names: readonly string[], owner: string) => {
    for (const name of names) if (!tierNames.has(name)) fail(`${owner} names the tier ${name}, which the demo's loyalty settings do not have`);
  };
  for (const template of marketing.templates) {
    const problems = templateProblems({
      template: { kind: "promotional", name: template.name },
      content: template.content,
      locales: DEMO_TEMPLATE_LOCALES,
      defaultLocale: DEMO_TEMPLATE_LOCALES[0],
    });
    for (const [field, problem] of Object.entries(problems)) fail(`The template "${template.name}" would not save: ${field} (${problem.code})`);
  }
  for (const name of duplicates(marketing.templates.map((template) => template.name))) fail(`Two templates are named ${name}`);
  for (const segment of marketing.segments) {
    // The birthday segment's month is the seed's: every month must pass.
    const months = segment.birthdayThisMonth ? Array.from({ length: 12 }, (_, index) => index + 1) : [null];
    for (const month of months) {
      const rules = { ...segment.rules, ...(month ? { birthdayMonths: [month] } : {}) };
      if (!SegmentRulesSchema.safeParse(rules).success) fail(`The segment "${segment.name}" would not save`);
    }
    tiersKnown(segment.rules.tiers ?? [], `The segment "${segment.name}"`);
  }
  for (const name of duplicates(marketing.segments.map((segment) => segment.name))) fail(`Two segments are named ${name}`);
  for (const coupon of marketing.coupons) {
    // Shared codes only: a per-person code is made when a campaign sends it, never by the seed.
    if (!coupon.code || normalizeCouponCode(coupon.code) !== coupon.code) fail(`The coupon "${coupon.name}" needs one shared code, as typed at the till`);
    else if (coupon.code.length < SHARED_CODE_LENGTH.min || coupon.code.length > SHARED_CODE_LENGTH.max) fail(`The coupon code ${coupon.code} is not ${SHARED_CODE_LENGTH.min}–${SHARED_CODE_LENGTH.max} characters`);
    const parsed = CouponInputSchema.safeParse({
      code: coupon.code,
      name: coupon.name,
      type: coupon.type,
      value: coupon.value,
      minSpend: coupon.minSpend,
      maxDiscount: coupon.maxDiscount,
      perCustomerLimit: coupon.perCustomerLimit,
      eligibility: coupon.eligibility,
    });
    if (!parsed.success) fail(`The coupon "${coupon.name}" would not save: ${parsed.error.issues.map((issue) => issue.path.join(".")).join(", ")}`);
    if (!(coupon.endsAfterDays > 0)) fail(`The coupon "${coupon.name}" ends before the demo starts`);
    tiersKnown(coupon.eligibility.tiers, `The coupon "${coupon.name}"`);
  }
  for (const code of duplicates(marketing.coupons.map((coupon) => coupon.code))) fail(`The coupon code ${code} is used twice`);
  for (const campaign of marketing.campaigns) {
    const template = marketing.templates.find((entry) => entry.key === campaign.template);
    if (!template) fail(`The campaign "${campaign.name}" names a template that does not exist`);
    else {
      const words = template.content[DEMO_TEMPLATE_LOCALES[0]];
      if (campaign.channels.includes("sms") && !words.sms) fail(`The campaign "${campaign.name}" goes by SMS, its template has no SMS`);
      if (campaign.channels.includes("email") && !(words.emailSubject && words.emailBody)) fail(`The campaign "${campaign.name}" goes by email, its template has no email`);
    }
    if (campaign.channels.length === 0) fail(`The campaign "${campaign.name}" goes by no channel`);
    if (!(campaign.at >= 0 && campaign.at <= 1)) fail(`The campaign "${campaign.name}" falls outside the demo's days`);
    if (!/^(1[0-9]|20):[0-5]\d$/.test(campaign.hhmm)) fail(`The campaign "${campaign.name}" goes out at ${campaign.hhmm}, not between 10:00 and 20:59 (quiet hours, closed shop)`);
    if ("rules" in campaign.audience) tiersKnown(campaign.audience.rules.tiers, `The campaign "${campaign.name}"`);
  }
  for (const name of duplicates(marketing.campaigns.map((campaign) => campaign.name))) fail(`Two campaigns are named ${name}`);
  const productsByName = new Map(shop.products.map((product) => [product.name, product]));
  for (const promotion of marketing.promotions) {
    if (!productsByName.has(promotion.productName)) fail(`The promotion "${promotion.name}" names a product that does not exist`);
    if (promotion.key === "happyHour" && !(promotion.schedule?.days.includes(5) && promotion.schedule.from === "17:00" && promotion.schedule.to === "19:00")) fail("The happy hour is not Friday 17:00–19:00");
  }
  for (const feedback of marketing.feedback) {
    if (!shop.customers.some((customer) => customer.no === feedback.customerNo)) fail(`Feedback names customer ${feedback.customerNo}, who does not exist`);
    if (!Number.isInteger(feedback.rating) || feedback.rating < 1 || feedback.rating > 5) fail(`Feedback for customer ${feedback.customerNo} has an invalid rating`);
  }
  for (const task of marketing.followUps) if (!shop.customers.some((customer) => customer.no === task.customerNo) || task.dueAfterDays < 0) fail(`Follow-up "${task.title}" is invalid`);
  const serialProducts = shop.products.filter((product) => product.trackSerials);
  if (serialProducts.length !== 2 || serialProducts.some((product) => !product.warrantyMonths || product.demoSerials?.length !== 1 || !/^\d{15}$/.test(product.demoSerials[0]!.imei))) fail("The demo needs two warrantied serial-tracked phones with IMEIs");
  const scaleProducts = shop.products.filter((product) => product.scaleCode);
  if (scaleProducts.length !== 2 || new Set(scaleProducts.map((product) => product.scaleCode)).size !== 2) fail("The demo needs two scale-barcode products with distinct PLUs");

  // ---- No credentials -------------------------------------------------------
  for (const path of credentialPaths(shop)) fail(`The demo data holds a credential-like field: ${path}`);

  // ---- HR (P38) ------------------------------------------------------------
  const hr = demoHr();
  errors.push(...auditDemoHr(shop, hr));
  errors.push(...auditDemoHr2(shop, hr, demoHr2()));

  return {
    errors,
    counts: {
      locations: shop.locations.length,
      registers: shop.registers.length,
      users: shop.users.length,
      categories: shop.categories.length,
      brands: shop.brands.length,
      units: unitsUsed.size,
      taxGroups: shop.taxGroups.length,
      products: shop.products.length,
      variants: shop.products.reduce((sum, product) => sum + product.variants.length, 0),
      suppliers: shop.suppliers.length,
      customers: shop.customers.length,
      quotations: quotations.length,
      employees: hr.people.length,
      departments: hr.departments.length,
      templates: marketing.templates.length,
      segments: marketing.segments.length,
      coupons: marketing.coupons.length,
      campaigns: marketing.campaigns.length,
      promotions: marketing.promotions.length,
      feedback: marketing.feedback.length,
      followUps: marketing.followUps.length,
    },
  };
}
