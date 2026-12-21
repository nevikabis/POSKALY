/**
 * The business types whose services are their trade (a haircut, a facial, a consultation): a salon and a clinic. Their
 * service form leaves out the goods' fields, and their recipes are what a service uses up (consumables). Pure: the
 * server and the browser read it.
 */
export const SERVICE_TRADE_TYPES: readonly string[] = ["salon_clinic", "clinic"];

/** Whether a business of this type has services as its trade. */
export function isServiceTrade(businessType: string | null | undefined): boolean {
  return Boolean(businessType) && SERVICE_TRADE_TYPES.includes(businessType!);
}
