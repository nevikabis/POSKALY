/**
 * D-363 (DEC-7, DEC-8 of D-361): the plan modules a business's back office areas belong to. The menu
 * (`ENTRY_MODULES`, lib/navigation/nav.ts), the areas' segment layouts (`moduleLayout`) and the settings
 * sections name them from here; the API refuses the same areas' routes (403 MODULE_DISABLED).
 */
export const POS_MODULE = "pos";
export const INVENTORY_MODULE = "inventory";
export const ACCOUNTING_MODULE = "accounting";
export const HRM_MODULE = "hrm";
