import type { BookingSlipData } from "@/lib/hotel/hotel-booking-api";
import { htmlObjectUrl, whenWindowLoads } from "@/lib/printing/print-frame";

/**
 * HC lane C (D-812, HC-36): a booking's confirmation slip, printed (or saved as PDF from the browser's print dialog) in a
 * window of its own: the shop, the booking number and status, the dates and nights, each room with its type, room, plan,
 * people and nights' prices, the total, the advance held, the agent and the cancellation and no-show policy the booking
 * keeps. The words come translated from the caller; every value is escaped.
 */

export interface SlipWords {
  title: string;
  booking: string;
  status: string;
  booker: string;
  phone: string;
  stay: string;
  room: string;
  notAssigned: string;
  plan: string;
  people: string;
  night: string;
  amount: string;
  total: string;
  advance: string;
  balance: string;
  agent: string;
  guests: string;
  requests: string;
  policy: string;
  printed: string;
  footer: string;
}

const escape = (value: unknown) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const money = (value: string | number) => Number(value).toFixed(2);

/** The slip as one HTML document (pure). `policyText` is the policy in the reader's words. */
export function slipHtml(data: BookingSlipData, words: SlipWords, policyText: string, stayText: string, statusText: string): string {
  const booking = data.reservation;
  const rooms = booking.rooms.filter((line) => line.status === "active");
  const balance = Math.max(0, Number(booking.roomTotal) - Number(data.advance));
  const rows = rooms
    .map((line) => {
      const nights = line.nights
        .map((night) => `<tr><td>${escape(night.night)}</td><td>${escape(night.room.number)}</td><td class="n">${escape(money(night.amount))}</td></tr>`)
        .join("");
      return `<section class="room"><h3>${escape(line.roomType.name)} · ${escape(line.room ? `${words.room} ${line.room.number}` : words.notAssigned)}</h3>
<p>${escape(words.plan)}: ${escape(line.ratePlan?.name ?? "—")} · ${escape(words.people)}: ${escape(line.adults)}+${escape(line.children)}${line.guest ? ` · ${escape(line.guest.fullName)}` : ""}</p>
<table><thead><tr><th>${escape(words.night)}</th><th>${escape(words.room)}</th><th class="n">${escape(words.amount)}</th></tr></thead><tbody>${nights}</tbody></table></section>`;
    })
    .join("");
  const guests = booking.guests.map((guest) => escape(guest.fullName)).join(", ");
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escape(words.title)} ${escape(booking.number)}</title>
<style>
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;margin:24px;color:#111;font-size:13px}
h1{font-size:18px;margin:0}h2{font-size:15px;margin:16px 0 4px}h3{font-size:13px;margin:10px 0 2px}
.muted{color:#555}.n{text-align:right}table{width:100%;border-collapse:collapse;margin-top:4px}
th,td{border-bottom:1px solid #ddd;padding:3px 4px;text-align:left}.sum td{border:none;padding:2px 4px}
.box{border:1px solid #bbb;border-radius:6px;padding:8px;margin-top:12px}
@media print{body{margin:10mm}}
</style></head><body>
<header><h1>${escape(data.shop.name)}</h1>${data.shop.address ? `<p class="muted">${escape(data.shop.address)}</p>` : ""}${data.shop.phone ? `<p class="muted">${escape(words.phone)}: ${escape(data.shop.phone)}</p>` : ""}</header>
<h2>${escape(words.title)}</h2>
<p><strong>${escape(words.booking)}: ${escape(booking.number)}</strong> · ${escape(words.status)}: ${escape(statusText)}</p>
<p>${escape(words.booker)}: ${escape(booking.booker.name)}${booking.booker.phone ? ` · ${escape(booking.booker.phone)}` : ""}</p>
<p>${escape(words.stay)}: ${escape(stayText)}</p>
${data.agentName ? `<p>${escape(words.agent)}: ${escape(data.agentName)}</p>` : ""}
${guests ? `<p>${escape(words.guests)}: ${guests}</p>` : ""}
${booking.specialRequests ? `<p>${escape(words.requests)}: ${escape(booking.specialRequests)}</p>` : ""}
${rows}
<table class="sum"><tbody>
<tr><td>${escape(words.total)}</td><td class="n"><strong>${escape(money(booking.roomTotal))}</strong></td></tr>
<tr><td>${escape(words.advance)}</td><td class="n">${escape(money(data.advance))}</td></tr>
<tr><td>${escape(words.balance)}</td><td class="n">${escape(money(balance))}</td></tr>
</tbody></table>
<div class="box"><strong>${escape(words.policy)}</strong><p>${escape(policyText)}</p></div>
<p class="muted">${escape(words.printed)}: ${escape(new Date(data.printedAt).toLocaleString())}</p>
<p class="muted">${escape(words.footer)}</p>
</body></html>`;
}

/**
 * Opens the slip in a window of its own and asks the browser to print it (print or save as PDF): the window opens a Blob URL
 * of the page and prints once it has loaded it (lib/printing/print-frame.ts), as the till's slips do. False: the browser
 * blocked the window.
 */
export function printSlip(html: string): boolean {
  const url = htmlObjectUrl(html);
  const view = window.open(url, "_blank", "width=800,height=900");
  if (!view) {
    URL.revokeObjectURL(url);
    return false;
  }
  whenWindowLoads(view, url, (loaded) => {
    loaded.focus();
    loaded.print();
  });
  return true;
}
