/**
 * The codes a tab write is refused with that the till acts on, not only shows (lib/restaurant/tab-store.ts raises them):
 * one spelling for the server that sends them and the screens that read them. Client-safe: constants only.
 */

/** 409: another register owns the tab (`details.ownerRegisterId`); the till offers to take it over. */
export const TAB_OWNED_ELSEWHERE = "TAB_OWNED_ELSEWHERE";

/** 409: the tab holds items that never went to the kitchen (`details.count`, `details.held`); it is not paid until they go. */
export const TAB_HAS_UNSENT = "TAB_HAS_UNSENT";

/**
 * 409: the sale comes to another sum than the bill the payment says it charges (`details.total`: what it now comes to).
 * Nothing was taken; the till reads the bill again and asks for the new sum.
 */
export const TAB_BILL_STALE = "TAB_BILL_STALE";
