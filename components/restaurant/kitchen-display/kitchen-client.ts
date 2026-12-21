"use client";

import { ApiClientError, apiClient } from "@/lib/api/client";
import type { BoardMove, KitchenTicket } from "@/lib/restaurant/kitchen-board";
import type { KitchenSetup } from "@/lib/restaurant/restaurant-view";
import type { HeldCourseView } from "./ticket-card";

/**
 * RST7 (D-337): the kitchen display's calls (the kitchen tickets' routes of W3-T2, `/api/restaurant/kitchen/**`, and the
 * recall list): a cook's `restaurant.kitchen`, a waiter's `restaurant.tables`, or a paired screen's cookie opens them.
 * The display is online only (D7): a call that cannot reach the server throws, and the screen says so.
 *
 * Posmic's client calls its generated OpenAPI client; this app's routes answer `{ success, data }`, which `apiClient`
 * unwraps. A paired screen sends nothing of its own: its httpOnly cookie rides on every call.
 */

const BASE = "/api/restaurant/kitchen";

/** A board holds this many pages of a branch's open tickets at most: a busy kitchen has tens, never thousands. */
const BOARD_PAGES = 5;
const BOARD_PAGE = 200;
export const RECALL_PAGE = 20;

interface TicketPage {
  items: KitchenTicket[];
  nextCursor: string | null;
}

/** Every ticket of the branch not yet served, every station's (the screen filters by station itself). `signal` abandons the read. */
export async function readBoard(branchId: string, signal?: AbortSignal): Promise<KitchenTicket[]> {
  const tickets: KitchenTicket[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < BOARD_PAGES; page += 1) {
    const answer: TicketPage = await apiClient.get<TicketPage>(`${BASE}/tickets`, { query: { locationId: branchId, status: "active", limit: BOARD_PAGE, cursor }, signal });
    tickets.push(...answer.items);
    cursor = answer.nextCursor;
    if (!cursor) break;
  }
  return tickets;
}

export async function readTicket(id: string): Promise<KitchenTicket> {
  return apiClient.get<KitchenTicket>(`${BASE}/tickets/${id}`);
}

export async function moveTicket(id: string, move: BoardMove): Promise<KitchenTicket> {
  return apiClient.post<KitchenTicket>(`${BASE}/tickets/${id}/move`, { status: move.to });
}

/** RST11 (RG-09, D-374): one item of a ticket ready, or back to new; the ticket follows its items on the server. */
export async function moveItem(ticketId: string, itemId: string, status: "ready" | "new"): Promise<KitchenTicket> {
  return apiClient.post<KitchenTicket>(`${BASE}/tickets/${ticketId}/items/${itemId}/move`, { status });
}

/** CG-10 (D-460): rush a ticket, or put it back in its turn. */
export async function setPriority(ticketId: string, priority: "normal" | "rush"): Promise<KitchenTicket> {
  return apiClient.post<KitchenTicket>(`${BASE}/tickets/${ticketId}/priority`, { priority });
}

/** CG-10 (D-460): a ticket's items made again, as a new `refire` ticket; the same key again answers that one. */
export async function refireTicket(
  ticketId: string,
  body: { itemIds: string[]; reason: "wrong" | "dropped" | "returned" | "cold" | "other"; note: string | null; priority?: "normal" | "rush"; clientRequestId: string },
): Promise<KitchenTicket[]> {
  const answer = await apiClient.post<{ tickets: KitchenTicket[] }>(`${BASE}/tickets/${ticketId}/refire`, { ...body, note: body.note ?? undefined });
  return answer.tickets;
}

/** CG-08 (D-460): an item on a ticket marked sold out at the ticket's branch until its day ends. A person's call, not a paired screen's. */
export async function markSoldOut(ticketId: string, item: { productId: string; variantId: string | null }): Promise<void> {
  await apiClient.post(`${BASE}/tickets/${ticketId}/sold-out`, { productId: item.productId, variantId: item.variantId });
}

/** The branch's tickets served lately, the last served first (a station's alone when one is named). */
export async function readRecall(branchId: string, stationId: string | null): Promise<KitchenTicket[]> {
  const answer = await apiClient.get<TicketPage>(`${BASE}/tickets/recall`, { query: { locationId: branchId, limit: RECALL_PAGE, stationId } });
  return answer.items;
}

/** Another screen moved the ticket first: the server answers 409 with the status it found. */
export function isMovedElsewhere(error: unknown): boolean {
  return error instanceof ApiClientError && error.status === 409;
}

/** The branch's kitchen set-up again: a running screen follows a change of Late after and of the time zone without a reload. */
export async function readSetup(branchId: string): Promise<KitchenSetup> {
  return apiClient.get<KitchenSetup>(`${BASE}/setup`, { query: { locationId: branchId } });
}

/** CG-47 (D-500): the courses the branch's open tabs hold back, routed to their stations: greyed under the tab's tickets. */
export async function readHeldCourses(branchId: string): Promise<HeldCourseView[]> {
  const answer = await apiClient.get<{ courses: HeldCourseView[] }>(`${BASE}/tickets/held-courses`, { query: { locationId: branchId } });
  return answer.courses;
}
