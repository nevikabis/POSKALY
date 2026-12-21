/**
 * BT Wave 1 Lane S (D-778): the words of asset maintenance (`schema/asset-maintenance.ts` re-exports them). Pure, so the web
 * reaches them through core's `asset-maintenance/maintenance-rules` without the database schema.
 */

export const ASSET_LINK_STATUSES = ["active", "unlinked"] as const;
export type AssetLinkStatus = (typeof ASSET_LINK_STATUSES)[number];
export const MAINTENANCE_TICKET_STATUSES = ["open", "closed", "cancelled"] as const;
export type MaintenanceTicketStatus = (typeof MAINTENANCE_TICKET_STATUSES)[number];
export const MAINTENANCE_PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export type MaintenancePriority = (typeof MAINTENANCE_PRIORITIES)[number];
/** How a ticket's cost was paid: from the branch's cash, from the bank, or owed (accounts payable). */
export const MAINTENANCE_PAID_WITH = ["cash", "bank", "payable"] as const;
export type MaintenancePaidWith = (typeof MAINTENANCE_PAID_WITH)[number];
export const SERVICE_PLAN_STATUSES = ["active", "paused", "ended"] as const;
export type ServicePlanStatus = (typeof SERVICE_PLAN_STATUSES)[number];
export const DOWNTIME_STATUSES = ["open", "ended", "cancelled"] as const;
export type DowntimeStatus = (typeof DOWNTIME_STATUSES)[number];
export const MAINTENANCE_COST_KINDS = ["cost", "reversal"] as const;
export type MaintenanceCostKind = (typeof MAINTENANCE_COST_KINDS)[number];
