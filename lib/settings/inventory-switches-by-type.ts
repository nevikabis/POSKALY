/**
 * D-843: Settings → Inventory's feature switches for a business type. Every type's shared switches (fashion's collections and
 * RFID, electronics' warranty claims, serial numbers, models and specifications, hardware's invoice charges, projects and
 * vehicles, wholesale's customer minimum order) used to show to every shop. A hotel's card keeps what its stores need
 * (purchase requisitions, maximum stock, tags as "Room keys", asset maintenance as "Room maintenance") and leaves the rest
 * out. A switch left out still shows while it is on, so the owner can turn it off. Only what the page shows: the settings,
 * their defaults and the API are unchanged. A restaurant, café or quick-service shop's card leaves out the other trades'
 * switches the same way (2026-12-10), and so do a general shop's and a grocery's (2026-12-13). Every other type sees every switch, under its
 * own words.
 */

/** The `inventory.<key>` switches of the Features card. */
export type InventorySwitchKey =
  | "collections"
  | "rfid"
  | "warrantyClaims"
  | "serialNumbers"
  | "deviceModels"
  | "specifications"
  | "invoiceCharges"
  | "customerProjects"
  | "deliveryVehicles"
  | "maxStock"
  // Posify's Features card also holds these two (posmic keeps them elsewhere): a hotel's leaves them out too.
  | "salesOrders"
  | "digitalGoods"
  | "customerMoq"
  | "requisitions"
  | "tags"
  | "assetMaintenance";

export interface InventorySwitchType {
  /** The switches the type's card leaves out while they are off. */
  hidden: readonly InventorySwitchKey[];
  /** A switch's other words for the type: `inventory.settings.<words>` and `<words>Desc`, with their English. */
  words: Readonly<Partial<Record<InventorySwitchKey, { key: string; title: string; description: string }>>>;
}

/**
 * A restaurant, café or quick-service shop keeps what its kitchen's stores need (maximum stock, purchase requisitions, tags,
 * the kitchen equipment's maintenance) and leaves out the other trades' switches. Its deliveries are the restaurant's own
 * (Restaurant → Deliveries), and it takes no sales orders (their menu entry is not a restaurant's, nav.ts `notForRestaurant`).
 */
const FOOD_SERVICE_INVENTORY_SWITCHES: InventorySwitchType = {
  hidden: ["collections", "rfid", "warrantyClaims", "serialNumbers", "deviceModels", "specifications", "invoiceCharges", "customerProjects", "deliveryVehicles", "salesOrders", "digitalGoods", "customerMoq"],
  words: {},
};

/**
 * 2026-12-10: a pharmacy keeps what its stores need (maximum stock, purchase requisitions, sales orders for the clinics it
 * supplies, the fridges' maintenance) and leaves out the other trades' switches the same way.
 */
const PHARMACY_INVENTORY_SWITCHES: InventorySwitchType = {
  hidden: ["collections", "rfid", "warrantyClaims", "serialNumbers", "deviceModels", "specifications", "invoiceCharges", "customerProjects", "deliveryVehicles", "digitalGoods", "customerMoq", "tags"],
  words: {},
};

/**
 * 2026-12-10: a fashion shop keeps its own switches (seasons and collections, RFID, tags for its garment labels) and what its
 * stores need (maximum stock, purchase requisitions, sales orders for the shops it supplies, asset maintenance), and leaves out
 * the electronics shop's, the hardware shop's, the wholesaler's and the digital seller's switches the same way.
 */
const FASHION_INVENTORY_SWITCHES: InventorySwitchType = {
  hidden: ["warrantyClaims", "serialNumbers", "deviceModels", "specifications", "invoiceCharges", "customerProjects", "deliveryVehicles", "digitalGoods", "customerMoq"],
  words: {},
};

/**
 * 2026-12-10: an electronics shop keeps its own switches (warranty claims, serial numbers, models, specifications) and what its
 * stores need (maximum stock, purchase requisitions, sales orders, tags, asset maintenance), and leaves out the fashion shop's,
 * the hardware shop's, the wholesaler's and the digital seller's switches the same way.
 */
const ELECTRONICS_INVENTORY_SWITCHES: InventorySwitchType = {
  hidden: ["collections", "rfid", "invoiceCharges", "customerProjects", "deliveryVehicles", "digitalGoods", "customerMoq"],
  words: {},
};

/**
 * 2026-12-12: a hardware shop keeps its own switches (invoice charges, customer projects, delivery vehicles, maximum stock,
 * specifications for its sizes and grades) and what its stores need (sales orders, purchase requisitions, tags, asset
 * maintenance), and leaves out the fashion shop's, the electronics shop's, the wholesaler's and the digital seller's switches.
 */
const HARDWARE_INVENTORY_SWITCHES: InventorySwitchType = {
  hidden: ["collections", "rfid", "warrantyClaims", "serialNumbers", "deviceModels", "digitalGoods", "customerMoq"],
  words: {},
};

/**
 * 2026-12-12: a wholesaler keeps its own switches (sales orders, customer minimum order, purchase requisitions, invoice charges,
 * delivery vehicles) and what its warehouse needs (maximum stock, tags, asset maintenance), and leaves out the fashion shop's,
 * the electronics shop's, the hardware shop's projects and the digital seller's switches.
 */
const WHOLESALE_INVENTORY_SWITCHES: InventorySwitchType = {
  hidden: ["collections", "rfid", "warrantyClaims", "serialNumbers", "deviceModels", "specifications", "customerProjects", "digitalGoods"],
  words: {},
};

/**
 * 2026-12-12: an auto parts shop keeps what its counter needs (warranty claims for batteries and tyres, serial numbers,
 * specifications, invoice charges, delivery vehicles, maximum stock, sales orders, requisitions, asset maintenance) and leaves
 * out the fashion shop's, the electronics shop's models, the hardware shop's projects, the digital seller's and the wholesaler's
 * switches, and tags.
 */
const AUTO_PARTS_INVENTORY_SWITCHES: InventorySwitchType = {
  hidden: ["collections", "rfid", "deviceModels", "customerProjects", "digitalGoods", "customerMoq", "tags"],
  words: {},
};

/**
 * 2026-12-13: a general shop keeps what a mixed shelf needs (seasons and collections, serial numbers and warranty claims for the
 * small appliances it sells, specifications, maximum stock, sales orders, purchase requisitions) and leaves out RFID, the
 * electronics shop's models, the hardware shop's charges, projects and vehicles, the digital seller's, the wholesaler's minimum
 * order, and the gym's and hotel's tags and asset maintenance.
 */
const GENERAL_RETAIL_INVENTORY_SWITCHES: InventorySwitchType = {
  hidden: ["rfid", "deviceModels", "invoiceCharges", "customerProjects", "deliveryVehicles", "digitalGoods", "customerMoq", "tags", "assetMaintenance"],
  words: {},
};

/**
 * 2026-12-13: a grocery keeps what its stores need (maximum stock, purchase requisitions, sales orders, the fridges' and freezers'
 * maintenance, delivery vehicles for its home deliveries) and leaves out the fashion shop's, the electronics shop's, the hardware
 * shop's charges and projects, the digital seller's, the wholesaler's minimum order, and tags.
 */
const GROCERY_INVENTORY_SWITCHES: InventorySwitchType = {
  hidden: ["collections", "rfid", "warrantyClaims", "serialNumbers", "deviceModels", "specifications", "invoiceCharges", "customerProjects", "digitalGoods", "customerMoq", "tags"],
  words: {},
};

export const INVENTORY_SWITCH_TYPES: Readonly<Record<string, InventorySwitchType>> = {
  general_retail: GENERAL_RETAIL_INVENTORY_SWITCHES,
  grocery: GROCERY_INVENTORY_SWITCHES,
  hardware: HARDWARE_INVENTORY_SWITCHES,
  auto_parts: AUTO_PARTS_INVENTORY_SWITCHES,
  wholesale: WHOLESALE_INVENTORY_SWITCHES,
  pharmacy: PHARMACY_INVENTORY_SWITCHES,
  electronics: ELECTRONICS_INVENTORY_SWITCHES,
  electronics_installments: ELECTRONICS_INVENTORY_SWITCHES,
  fashion: FASHION_INVENTORY_SWITCHES,
  restaurant: FOOD_SERVICE_INVENTORY_SWITCHES,
  cafe: FOOD_SERVICE_INVENTORY_SWITCHES,
  quick_service: FOOD_SERVICE_INVENTORY_SWITCHES,
  hotel: {
    hidden: ["collections", "rfid", "warrantyClaims", "serialNumbers", "deviceModels", "specifications", "invoiceCharges", "customerProjects", "deliveryVehicles", "customerMoq", "salesOrders", "digitalGoods"],
    words: {
      tags: {
        key: "hotelRoomKeys",
        title: "Room keys",
        description: "Give each room key or card a code of its own (Inventory → Room keys): issue and reissue it, mark it lost, print its barcode or QR label, and scan it to find its room.",
      },
      assetMaintenance: {
        key: "hotelRoomMaintenance",
        title: "Room maintenance",
        description: "Look after the rooms' equipment (Hotel → Room maintenance): tickets with the technician and cost, service every so many days, and downtime that takes a linked room out of booking.",
      },
    },
  },
};

function typeOf(industry: string | undefined): InventorySwitchType | null {
  return industry !== undefined && Object.hasOwn(INVENTORY_SWITCH_TYPES, industry) ? INVENTORY_SWITCH_TYPES[industry]! : null;
}

/** Whether the Features card shows a switch to a business of this type: always while it is on. */
export function inventorySwitchShown(industry: string | undefined, key: InventorySwitchKey, on: boolean): boolean {
  return on || !typeOf(industry)?.hidden.includes(key);
}

/** A switch's title and description (i18n key and English) for the type, or the given ones when the type names it no otherwise. */
export function inventorySwitchText(
  industry: string | undefined,
  key: InventorySwitchKey,
  own: { titleKey?: string; title: string; descriptionKey?: string; description: string },
): { titleKey: string; title: string; descriptionKey: string; description: string } {
  const words = typeOf(industry)?.words[key];
  return words
    ? { titleKey: `inventory.settings.${words.key}`, title: words.title, descriptionKey: `inventory.settings.${words.key}Desc`, description: words.description }
    : {
        titleKey: own.titleKey ?? `inventory.settings.${key}`,
        title: own.title,
        descriptionKey: own.descriptionKey ?? `inventory.settings.${key}Desc`,
        description: own.description,
      };
}
