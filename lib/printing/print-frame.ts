/**
 * Putting a print document in front of the browser without writing it into a
 * blank page: the till's receipt, an invoice template and the barcode labels
 * print from a hidden iframe whose page is its `srcdoc`; the receipt view and
 * the till's slips open a window on a Blob URL of the page.
 *
 * Every value in those pages is escaped where it is built. The frame is
 * sandboxed on top of that: no script inside it can run whatever the markup
 * holds. `allow-same-origin` lets this page read the frame's fonts and images
 * and call its print(); `allow-modals` is what lets print() open the dialog.
 *
 * Client only.
 */

export const PRINT_FRAME_SANDBOX = "allow-same-origin allow-modals";

/** How often the frame or window is looked at while its page loads. */
const POLL_MS = 25;

/**
 * A zero-size iframe at the page's corner showing `html`, already in the
 * page. `attributes` are set before it is added, so whoever watches the page
 * for it can tell it apart.
 */
export function appendPrintFrame(
  html: string,
  init: { title: string; attributes?: Readonly<Record<string, string>> },
): HTMLIFrameElement {
  const iframe = document.createElement("iframe");
  iframe.title = init.title;
  iframe.setAttribute("sandbox", PRINT_FRAME_SANDBOX);
  iframe.setAttribute("aria-hidden", "true");
  iframe.tabIndex = -1;
  for (const [name, value] of Object.entries(init.attributes ?? {})) iframe.setAttribute(name, value);
  Object.assign(iframe.style, {
    position: "fixed",
    right: "0",
    bottom: "0",
    width: "0",
    height: "0",
    border: "0",
    opacity: "0",
    pointerEvents: "none",
  });
  iframe.srcdoc = html;
  document.body.appendChild(iframe);
  return iframe;
}

/** The frame's page once it is the srcdoc one, not the empty page every frame starts on. */
function srcdocDocument(iframe: HTMLIFrameElement): Document | null {
  const doc = iframe.contentDocument;
  return doc && doc.URL === "about:srcdoc" ? doc : null;
}

/**
 * The frame's page, once it has loaded (images included); or, with
 * `settleMs`, once it has been parsed and that long has passed, so a logo
 * that is slow to answer does not hold the paper. Null when neither happened
 * within `timeoutMs`, or the frame left the page.
 */
export function printFrameDocument(
  iframe: HTMLIFrameElement,
  { settleMs = Number.POSITIVE_INFINITY, timeoutMs = 10_000 }: { settleMs?: number; timeoutMs?: number } = {},
): Promise<Document | null> {
  return new Promise((resolve) => {
    let settled = settleMs <= 0;
    let poll: ReturnType<typeof setTimeout> | undefined;
    const timers: Array<ReturnType<typeof setTimeout>> = [];
    let done = false;
    const finish = (doc: Document | null) => {
      if (done) return;
      done = true;
      if (poll !== undefined) clearTimeout(poll);
      for (const timer of timers) clearTimeout(timer);
      iframe.removeEventListener("load", check);
      resolve(doc);
    };
    function check() {
      if (done) return;
      if (poll !== undefined) clearTimeout(poll);
      poll = undefined;
      const doc = srcdocDocument(iframe);
      if (doc && (doc.readyState === "complete" || (settled && doc.readyState === "interactive"))) return finish(doc);
      if (!iframe.isConnected) return finish(null);
      poll = setTimeout(check, POLL_MS);
    }
    iframe.addEventListener("load", check);
    if (Number.isFinite(settleMs) && !settled) {
      timers.push(
        setTimeout(() => {
          settled = true;
          check();
        }, settleMs),
      );
    }
    timers.push(setTimeout(() => finish(null), timeoutMs));
    check();
  });
}

/** A page of HTML as a Blob URL, for a window to open; revoke it once the window has it. */
export function htmlObjectUrl(html: string): string {
  return URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
}

/**
 * Calls `onLoaded` once `win` shows `url` and has loaded it. Polled, since a
 * listener added to a window that is still navigating may not see its new
 * page. Gives up when the window is closed or after `timeoutMs`; the URL is
 * revoked either way.
 */
export function whenWindowLoads(
  win: Window,
  url: string,
  onLoaded: (win: Window) => void,
  { timeoutMs = 15_000 }: { timeoutMs?: number } = {},
): void {
  let expired = false;
  const limit = setTimeout(() => {
    expired = true;
  }, timeoutMs);
  const check = () => {
    let loaded = false;
    try {
      loaded = !win.closed && win.document.URL === url && win.document.readyState === "complete";
    } catch {
      // Not this page's origin (an error page): keep waiting until the limit.
    }
    if (loaded) {
      clearTimeout(limit);
      URL.revokeObjectURL(url);
      onLoaded(win);
      return;
    }
    if (win.closed || expired) {
      clearTimeout(limit);
      URL.revokeObjectURL(url);
      return;
    }
    setTimeout(check, POLL_MS);
  };
  check();
}
