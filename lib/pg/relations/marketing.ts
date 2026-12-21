import { defineRelationsPart } from "drizzle-orm";
import * as schema from "../schema";

/**
 * Relations of the marketing domain's tables (docs/CRM_PLAN.md §4.1), read by
 * `db.query`. See ./index.ts for the rules every part follows. Those that
 * reach another domain sit beside their foreign key: a message's, a
 * recipient's, a code's and a use's customer, who made a record, a use's
 * sale and branch.
 */
export const marketingRelations = defineRelationsPart(schema, (r) => ({
  messageTemplates: {
    createdByUser: r.one.users({ from: r.messageTemplates.createdBy, to: r.users.id }),
  },
  customerMessages: {
    customer: r.one.customers({ from: r.customerMessages.customerId, to: r.customers._id, optional: false }),
    campaign: r.one.campaigns({ from: r.customerMessages.campaignId, to: r.campaigns._id }),
    template: r.one.messageTemplates({ from: r.customerMessages.templateId, to: r.messageTemplates._id }),
    sentByUser: r.one.users({ from: r.customerMessages.sentBy, to: r.users.id }),
  },
  campaigns: {
    template: r.one.messageTemplates({ from: r.campaigns.templateId, to: r.messageTemplates._id }),
    recipients: r.many.campaignRecipients({ from: r.campaigns._id, to: r.campaignRecipients.campaignId }),
    messages: r.many.customerMessages({ from: r.campaigns._id, to: r.customerMessages.campaignId }),
    createdByUser: r.one.users({ from: r.campaigns.createdBy, to: r.users.id }),
  },
  campaignRecipients: {
    campaign: r.one.campaigns({ from: r.campaignRecipients.campaignId, to: r.campaigns._id, optional: false }),
    customer: r.one.customers({ from: r.campaignRecipients.customerId, to: r.customers._id, optional: false }),
    message: r.one.customerMessages({ from: r.campaignRecipients.customerMessageId, to: r.customerMessages._id }),
  },
  customerSegments: {
    createdByUser: r.one.users({ from: r.customerSegments.createdBy, to: r.users.id }),
  },
  marketingAutomations: {
    template: r.one.messageTemplates({ from: r.marketingAutomations.templateId, to: r.messageTemplates._id }),
    segment: r.one.customerSegments({ from: r.marketingAutomations.segmentId, to: r.customerSegments._id }),
    campaign: r.one.campaigns({ from: r.marketingAutomations.campaignId, to: r.campaigns._id }),
    coupon: r.one.coupons({ from: r.marketingAutomations.couponId, to: r.coupons._id }),
  },
  coupons: {
    codes: r.many.couponCodes({ from: r.coupons._id, to: r.couponCodes.couponId }),
    redemptions: r.many.couponRedemptions({ from: r.coupons._id, to: r.couponRedemptions.couponId }),
    createdByUser: r.one.users({ from: r.coupons.createdBy, to: r.users.id }),
  },
  couponCodes: {
    coupon: r.one.coupons({ from: r.couponCodes.couponId, to: r.coupons._id, optional: false }),
    customer: r.one.customers({ from: r.couponCodes.customerId, to: r.customers._id }),
    campaign: r.one.campaigns({ from: r.couponCodes.campaignId, to: r.campaigns._id }),
  },
  couponRedemptions: {
    coupon: r.one.coupons({ from: r.couponRedemptions.couponId, to: r.coupons._id, optional: false }),
    sale: r.one.sales({ from: r.couponRedemptions.saleId, to: r.sales._id, optional: false }),
    customer: r.one.customers({ from: r.couponRedemptions.customerId, to: r.customers._id }),
    location: r.one.locations({ from: r.couponRedemptions.locationId, to: r.locations._id, optional: false }),
  },
  // CRM 2 (docs/CRM_PLAN.md §13.5).
  promotions: {
    createdByUser: r.one.users({ from: r.promotions.createdBy, to: r.users.id }),
  },
  customerFeedback: {
    sale: r.one.sales({ from: r.customerFeedback.saleId, to: r.sales._id, optional: false }),
    customer: r.one.customers({ from: r.customerFeedback.customerId, to: r.customers._id, optional: false }),
    location: r.one.locations({ from: r.customerFeedback.locationId, to: r.locations._id, optional: false }),
    cashier: r.one.users({ from: r.customerFeedback.cashierId, to: r.users.id }),
    handledByUser: r.one.users({ from: r.customerFeedback.handledBy, to: r.users.id }),
  },
  customerTasks: {
    customer: r.one.customers({ from: r.customerTasks.customerId, to: r.customers._id, optional: false }),
    assignedToUser: r.one.users({ from: r.customerTasks.assignedTo, to: r.users.id, optional: false }),
    location: r.one.locations({ from: r.customerTasks.locationId, to: r.locations._id }),
    createdByUser: r.one.users({ from: r.customerTasks.createdBy, to: r.users.id }),
  },
}));
