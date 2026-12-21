import type { Industry } from "../catalogue";

/** CG3 W4-T11 (Q10 = A): trade sales by the carton to companies: sales orders, price lists, quotations. Retail stays on for the counter. */
export const WHOLESALE: Industry = {
  key: "wholesale",
  ready: true,
  name: "Wholesale and distribution",
  description: "Sells in bulk to trade customers, on orders, price lists and credit.",
  icon: "store",
  verticals: ["wholesale", "retail"],
  // BT port wave 3: the dealer network and supplier schemes are a wholesaler's own (posmic type-only features).
  features: ["wholesale.network", "wholesale.schemes"],
  highlights: ["Sales orders with delivery and picking", "Price lists by customer group", "Quotations and trade credit"],
  preset: {
    categories: [
      { name: "Food and beverages", icon: "grocery" },
      { name: "Household", icon: "household" },
      { name: "Personal care", icon: "personal-care" },
      { name: "Stationery", icon: "stationery" },
      { name: "Hardware", icon: "hardware" },
      { name: "Other goods", icon: "general" },
    ],
    units: [
      { name: "Carton", symbol: "ctn", decimals: 0 },
      { name: "Bag", symbol: "bag", decimals: 0 },
      { name: "Pallet", symbol: "plt", decimals: 0 },
    ],
    // Quotations first, valid a month; stock is never sold below zero by a till on a trade order.
    // 2026-12-12: no warranty claims (on by the platform's default): a wholesaler's goods go back to the supplier, not to a repair desk.
    settings: { "quotations.enabled": true, "quotations.validityDays": 30, "inventory.negativeStock": "refuse", "inventory.lowStockThreshold": 20, "inventory.warrantyClaims": false },
    roleStarters: ["salesRep", "warehousePicker"],
    // P3E (D-673): saved report views and pinned pages, each written once (packs are the products' own buying units).
    reportViews: [
      { name: "Customers who owe", report: "receivables-aging" },
      { name: "Sales by customer this month", report: "sales-by-customer", query: { period: "this_month" } },
      { name: "Quotations by status", report: "quotations", query: { period: "this_month", groupBy: "status" } },
    ],
    navPins: ["salesOrders", "quotations", "priceLists", "receivables", "warehouses", "purchaseOrders"],
  },
  // BT A shared (D-774): the shared base on from the start (00-shared spec, prices, F3), never over the owner's choice.
  // BT W2 Wholesale (D-764): the credit hold and credit and debit notes, minimum order quantities (W1), requisitions (W3),
  // invoice charges, delivery vehicles and the price floor (04-wholesale.md's defaults row).
  // 2026-12-12: sales orders and price lists too. Posmic has them on by every plan (`sales.orders`, `sales.price_lists`); Posify
  // made them shared switches, off for a new shop, so the type names them as hardware and auto parts do. The highlights, the menu's
  // lead page (manage-types.ts `leadPages`) and the Sales representative and Warehouse picker roles all work from them.
  typeDefaults: ["tradetype", "credit", "notes", "moq", "requisition", "charges", "vehicle", "prices", "onaccount", "promotions", "orders", "pricelists"],
};
