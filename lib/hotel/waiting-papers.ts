import type { PaperKind } from "./guest-papers-api";

/**
 * POS-167 (D-871): a paper that waits in this tab's memory because the guest it belongs to is not registered yet (a booking being
 * made). Nothing is stored anywhere: the file is held by the screen until the booking is made and the paper sent, or removed.
 */
export interface WaitingPaper {
  key: string;
  kind: PaperKind;
  name: string | null;
  file: File;
  /** An address of the picture in this tab's memory, for the small mark; null for a PDF. */
  thumb: string | null;
  /** Why the last try to send it failed (a refusal or an error), until it is sent. */
  problem: unknown;
}

/**
 * Sends papers one by one, in order. A paper that fails does not stop the ones after it. Each paper is tried once per call: the
 * caller keeps the failed ones and offers another try, and drops the sent ones, so a paper is never sent twice.
 */
export async function sendPapers<T extends { key: string }>(papers: readonly T[], send: (paper: T) => Promise<unknown>): Promise<{ sent: string[]; failed: Array<{ key: string; error: unknown }> }> {
  const sent: string[] = [];
  const failed: Array<{ key: string; error: unknown }> = [];
  for (const paper of papers) {
    try {
      await send(paper);
      sent.push(paper.key);
    } catch (error) {
      failed.push({ key: paper.key, error });
    }
  }
  return { sent, failed };
}
