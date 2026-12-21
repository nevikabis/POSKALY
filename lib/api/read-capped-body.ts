/**
 * Read a request's body up to `maxBytes`, refusing a longer one before it is
 * held in memory. For the routes anyone can post to: an error report, a
 * webhook. Throws `BodyTooLargeError`; the route turns it into a 413.
 */
export class BodyTooLargeError extends Error {
  constructor() {
    super("Request body is too large");
    this.name = "BodyTooLargeError";
  }
}

export async function readCappedBody(
  source: Pick<Request, "headers" | "body">,
  maxBytes: number,
): Promise<Buffer> {
  const declaredLength = Number(source.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await source.body?.cancel().catch(() => undefined);
    throw new BodyTooLargeError();
  }
  if (!source.body) return Buffer.alloc(0);
  const reader = source.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new BodyTooLargeError();
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks, totalBytes);
}
