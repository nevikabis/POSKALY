/** BT P Auto Parts (D-777): the auto parts page's tabs (`/auto-parts/<section>`), readable by the server route and the page. */
// BT HP2 (D-750): + "numbers" (part numbers: the lookup and the bulk import of chains).
export const AUTO_PARTS_SECTIONS = ["vehicles", "numbers", "customers", "cores", "fleets", "diagrams", "labels", "wrong-fit", "settings"] as const;
export type AutoPartsSection = (typeof AUTO_PARTS_SECTIONS)[number];

/** The menu entry each page is (`nav.<key>`, lib/navigation/nav.ts): the page's title says the menu's words. */
export const AUTO_PARTS_NAV_KEYS: Readonly<Record<AutoPartsSection, string>> = {
  numbers: "autoParts",
  vehicles: "autoPartsVehicles",
  customers: "autoPartsCustomers",
  cores: "autoPartsCores",
  fleets: "autoPartsFleets",
  diagrams: "autoPartsDiagrams",
  labels: "autoPartsLabels",
  "wrong-fit": "autoPartsWrongFit",
  settings: "autoPartsSettings",
};
