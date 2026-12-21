/**
 * The PDF fallback for a server without Chrome (export-response.ts): the
 * printable page the server would have handed Chrome, printed by the
 * reader's own browser, whose "Save as PDF" makes the file. The page is the
 * same report-html.ts page, fonts and all, so Bangla and Arabic shape as
 * they do on the screen.
 *
 * The page goes into a hidden frame of its own (srcdoc, the app's origin)
 * rather than a new tab: no pop-up to be blocked, and the page's own
 * Content-Security-Policy still refuses every request and script in it.
 */

/** The page a PDF refusal carries, if it carries one. */
export function printHtmlOf(body: unknown): string | null {
  const html = (body as { details?: { printHtml?: unknown } } | null)?.details?.printHtml;
  return typeof html === "string" && html ? html : null;
}

export function printInBrowser(html: string): void {
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  frame.style.cssText = "position:fixed;inset-inline-end:0;bottom:0;width:0;height:0;border:0;";
  let done = false;
  const remove = () => {
    if (done) return;
    done = true;
    frame.remove();
  };
  frame.addEventListener(
    "load",
    () => {
      const view = frame.contentWindow;
      if (!view) return remove();
      view.addEventListener("afterprint", () => setTimeout(remove, 0), { once: true });
      view.focus();
      view.print();
      // A browser that never says "afterprint" still loses the frame.
      setTimeout(remove, 120_000);
    },
    { once: true },
  );
  frame.srcdoc = html;
  document.body.appendChild(frame);
}
