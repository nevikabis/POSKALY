/**
 * The header a till names its register in on a tab write: only the tab's owning register writes to it (Posmic F3). Its
 * own module so the till's browser code can name it without the contracts' zod (`contracts.ts` re-exports it).
 */
export const TAB_REGISTER_HEADER = "x-register-id";
