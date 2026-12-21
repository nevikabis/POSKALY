/**
 * Every PostgreSQL table, one module per domain. drizzle-kit reads this file
 * to generate migrations (drizzle.config.ts), and lib/pg/relations reads it
 * to build the relations. A new domain file is added here, nowhere else.
 */
export * from "./system";
export * from "./identity";
export * from "./catalog";
export * from "./parties";
export * from "./stock";
export * from "./sales";
export * from "./accounting";
export * from "./hr";
export * from "./marketing";
export * from "./restaurant";
export * from "./pharmacy";
export * from "./fashion";
export * from "./collections";
export * from "./rfid";
export * from "./product-relations";
export * from "./specs";
export * from "./trade-types";
export * from "./appointments";
export * from "./clinic";
export * from "./clinical-records";
export * from "./queue";
export * from "./price-lists";
export * from "./price-floors";
export * from "./stock-reservations";
export * from "./sales-orders";
export * from "./cost-centres";
export * from "./hardware";
export * from "./auto-parts";
export * from "./trade-policies";
export * from "./device-models";
export * from "./device-units";
export * from "./electronics";
export * from "./unit-photos";
export * from "./installments";
export * from "./service-jobs";
export * from "./warranty";
export * from "./wholesale-network";
export * from "./wholesale-credit";
export * from "./wholesale-schemes";
export * from "./requisitions";
export * from "./contract-prices";
export * from "./b2b";
export * from "./customer-portal";
export * from "./digital";
export * from "./tags";
export * from "./asset-maintenance";
export * from "./memberships";
export * from "./gym";
export * from "./gym-access";
export * from "./laundry";
export * from "./hotel";
export * from "./hotel-folio";
export * from "./hotel-front-office";
export * from "./hotel-ops";
export * from "./hotel-channels";

export * from "./hotel-onboarding";
export * from "./recipes";
export * from "./catering";
export * from "./catering-money";
export * from "./catering-production";
export * from "./catering-logistics";
