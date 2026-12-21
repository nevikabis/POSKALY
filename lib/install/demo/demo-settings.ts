import "server-only";

import { locales } from "@/config/i18n.config";
import { DEMO_HR_SETTINGS } from "@/lib/install/demo/demo-hr";
import { TENDER_KINDS } from "@/lib/settings/sections/tenders";
import { updateSettings } from "@/lib/settings/settings-store";
import type { DemoShop } from "@/lib/install/demo/demo-shop";

/**
 * How the demo business is set up: its name and money, every tender, cash
 * rounding to the whole taka, deposits, loyalty (with tiers a month of its
 * trading reaches) and gift cards switched on, coupons switched on (CRM P22),
 * HR switched on with a Bangladeshi week (demo-hr.ts), the default tax group
 * and the till's quick keys. Settings → Marketing's limits stay at their
 * defaults.
 *
 * Business settings only. Nothing here is a credential: no SMTP, SMS or
 * storage keys, no license — those stay empty, as on a fresh install.
 * Written to the settings row directly, like the seed's other settings (no
 * request runs here, so there is no settings cache to expire): cast to the
 * schema's types, without its checks, as MongoDB's `updateOne` wrote them.
 */
export async function applyDemoSettings(shop: DemoShop): Promise<void> {
  const { business } = shop;
  const quickKeys = shop.products
    .filter((product) => product.kind === "stock" && product.variants.length === 0)
    .filter((_, index) => index % 4 === 0)
    .slice(0, 12)
    .map((product) => product._id);
  await updateSettings(
    {
      "general.storeName": business.name,
      "general.storeEmail": business.email,
      "general.storePhone": business.phone,
      "general.storeAddress": business.address,
      "general.defaultCurrency": business.currency,
      "general.defaultLanguage": "en",
      // Every language the app ships, so the switcher shows all of them.
      "general.supportedLanguages": [...locales],
      "general.timezone": business.timezone,
      "general.fiscalYearStart": business.fiscalYearStart,
      "general.pricesIncludeTax": business.pricesIncludeTax,
      "tax.defaultTaxGroupId": shop.defaultTaxGroupId,
      "tenders.enabled": [...TENDER_KINDS],
      "tenders.cashRounding": { increment: 1, mode: "nearest" },
      "tenders.allowDeposits": true,
      "tenders.storeCreditExpiryDays": 180,
      "pos.quickKeys": quickKeys,
      // The kiosk history is a report/demo fixture only. A freshly seeded
      // business never starts accepting public orders until staff switch it on.
      "pos.kiosk": { enabled: false },
      "loyalty.enabled": true,
      // One point for every 100 spent, worth 1 at the till: 1% back.
      "loyalty.pointsPerUnit": 0.01,
      "loyalty.rounding": "floor",
      "loyalty.valuePerPoint": 1,
      "loyalty.minRedeemPoints": 50,
      "loyalty.maxRedeemPercent": 50,
      "loyalty.earnOnServices": false,
      "loyalty.tiers": shop.marketing.tiers.map((tier) => ({ ...tier })),
      // CRM 2: expiry remains deliberately off in the demo.
      "loyalty.pointsExpireAfterMonths": null,
      "loyalty.pointsExpirySince": null,
      "giftCards.featureEnabled": true,
      "giftCards.enabled": true,
      "giftCards.minValue": 100,
      "giftCards.maxValue": 50_000,
      "giftCards.defaultExpiryDays": 365,
      "giftCards.pinRequired": false,
      // docs/QUOTATION_PLAN.md W2-C: on, so the demo's quotations show (off for a new business).
      "quotations.enabled": true,
      "quotations.validityDays": 15,
      "quotations.terms": "Prices hold until the date above. Delivery within Dhaka city is free on orders over 5,000. Payment on delivery, or on account for business customers.",
      ...Object.fromEntries(Object.entries(DEMO_HR_SETTINGS).map(([key, value]) => [`hr.${key}`, Array.isArray(value) ? [...value] : value])),
      // The PLAT10 coupon the history uses at the till (Marketing → Coupons shows only while this is on).
      "marketing.couponsEnabled": true,
      "marketing.promotionsEnabled": true,
      "marketing.feedbackEnabled": true,
      "notifications.customerDueSteps": [
        { afterDays: 7, templateEvent: "dueReminder" },
        { afterDays: 21, templateEvent: "dueReminderFirm" },
        { afterDays: 45, templateEvent: "dueReminderFinal" },
      ],
      "notifications.customerDueFollowUpTask": true,
      "pos.scaleBarcodes": { enabled: true, prefixes: ["20"], itemDigits: 5, valueDigits: 5, mode: "weight", decimals: 3 },
    },
    { validate: false },
  );
}
