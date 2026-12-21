/** BT port wave 8: a read as a page shows it (posmic lib/billing/billing-view.ts's `Read`). Posify has no billing. */
export type Read<T> = { ok: true; data: T } | { ok: false; status: number; code: string | null; message: string };
