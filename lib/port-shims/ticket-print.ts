"use client";

import { appendPrintFrame, printFrameDocument } from "@/lib/printing/print-frame";

/**
 * BT port wave 5: a queue ticket printed from the kiosk page. Posmic sent it to the desktop app's printer bridge or a
 * Bluetooth printer (apps/web/lib/kiosk/ticket-print.ts); Posify prints it through the browser, the kiosk's default
 * printer.
 */

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function queueTicketHtml(ticket: { label: string; serviceName: string; branchName: string; header: string; footer: string; issuedAt: string }): string {
  const when = new Date(ticket.issuedAt).toLocaleString();
  return `<!doctype html><html><body style="font-family:sans-serif;text-align:center;width:72mm;margin:0 auto">
${ticket.header ? `<p>${escape(ticket.header)}</p>` : ""}
<p style="margin:2mm 0">${escape(ticket.branchName)}</p>
<p style="font-size:28pt;font-weight:700;margin:3mm 0">${escape(ticket.label)}</p>
<p style="margin:2mm 0">${escape(ticket.serviceName)}</p>
<p style="font-size:9pt">${escape(when)}</p>
${ticket.footer ? `<p style="font-size:9pt">${escape(ticket.footer)}</p>` : ""}
</body></html>`;
}

/**
 * Prints the ticket from a hidden, sandboxed frame whose page is the ticket (lib/printing/print-frame.ts), once that page has
 * loaded; false when the frame could not be added or its page never came.
 */
export async function printKioskTicket(html: string): Promise<boolean> {
  try {
    const frame = appendPrintFrame(html, { title: "Queue ticket" });
    const doc = await printFrameDocument(frame);
    const view = frame.contentWindow;
    if (!doc || !view) {
      frame.remove();
      return false;
    }
    view.focus();
    view.print();
    window.setTimeout(() => frame.remove(), 1000);
    return true;
  } catch {
    return false;
  }
}
