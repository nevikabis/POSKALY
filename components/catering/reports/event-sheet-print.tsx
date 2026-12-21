"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { cGet, fmtDay, fmtQty, fmtTime, fmtWhen, type EventSheetData } from "../logistics/logistics-api";

/**
 * BT Catering C4 (D-808): the event sheet (BEO, banquet event order) on A4, for the kitchen, the hall and the drivers: each
 * session that is not cancelled with its times, venue and address, guests, vehicle, driver and departure, its menu (packages
 * with the dishes chosen, dishes and extras; portion per guest and quantity), the equipment going and the staff. No prices.
 */
export function EventSheetPrint({ eventId }: { eventId: string }) {
  const t = useTranslations("catering.c4.prints");
  const [sheet, setSheet] = useState<EventSheetData | null>(null);

  useEffect(() => {
    cGet<EventSheetData>(`/reports/events/${eventId}/sheet`)
      .then(setSheet)
      .catch((error: unknown) => toast.error(describeApiError(error, t("loadFailed"))));
  }, [eventId, t]);

  if (!sheet) return <Skeleton className="m-4 h-96" />;
  const { business, event } = sheet;

  return (
    <div className="flex flex-col items-center gap-4 p-4 print:p-0">
      <style>{"@media print { @page { size: A4; margin: 12mm; } body { background: white !important; } }"}</style>
      <div className="flex gap-2 print:hidden">
        <Button asChild size="sm" variant="ghost">
          <Link href={`/catering/events/${eventId}`}>{t("back")}</Link>
        </Button>
        <Button size="sm" onClick={() => window.print()}>
          {t("print")}
        </Button>
      </div>
      <article className="w-full max-w-[800px] bg-white p-8 text-small text-black print:p-0 print:shadow-none" data-testid="catering-event-sheet">
        <header className="flex items-start justify-between border-b border-black pb-3">
          <div>
            <h2 className="text-lg font-semibold">{business.name}</h2>
            <p>{[business.address, business.phone].filter(Boolean).join(" · ")}</p>
          </div>
          <div className="text-end">
            <h2 className="text-base font-semibold">{t("sheet.title")}</h2>
            <p>{event.number}</p>
            <p>{t("printedOn", { day: fmtDay(sheet.printedOn) })}</p>
          </div>
        </header>

        <section className="grid grid-cols-2 gap-x-6 gap-y-1 py-3">
          <p>
            <b>{t("customer")}:</b> {event.customerName ?? "—"}
            {event.customerPhone ? ` · ${event.customerPhone}` : ""}
          </p>
          <p>
            <b>{t("contact")}:</b> {[event.contactName, event.contactPhone].filter(Boolean).join(" · ") || "—"}
          </p>
          <p>
            <b>{t("occasion")}:</b> {event.eventType ?? "—"}
          </p>
          <p>
            <b>{t("branch")}:</b> {event.locationName ?? "—"}
          </p>
        </section>

        {sheet.sessions.map((session) => {
          const packages = [...new Set(session.menu.filter((line) => line.kind === "package").map((line) => line.packageName ?? ""))];
          const others = session.menu.filter((line) => line.kind !== "package");
          return (
            <section key={session.id} className="break-inside-avoid border-t border-black py-3">
              <h3 className="text-base font-semibold">
                {session.name} · {fmtDay(session.serveDate)}
              </h3>
              <div className="grid grid-cols-2 gap-x-6 gap-y-1 py-1">
                <p>
                  <b>{t("serve")}:</b> {session.serveAt ? fmtTime(session.serveAt) : "—"}
                  {session.endsAt ? ` – ${fmtTime(session.endsAt)}` : ""}
                </p>
                <p>
                  <b>{t("guests")}:</b> {t("guestsLine", { expected: session.guestsExpected ?? 0, guaranteed: session.guestsGuaranteed ?? 0 })}
                </p>
                <p className="col-span-2">
                  <b>{t("venue")}:</b> {[session.venue, session.address].filter(Boolean).join(", ") || "—"}
                </p>
                <p className="col-span-2">
                  <b>{t("transport")}:</b> {[session.vehicleName ?? t("noVehicle"), session.driverName, session.departAt ? t("departs", { time: fmtWhen(session.departAt) }) : null].filter(Boolean).join(" · ")}
                </p>
              </div>

              <h4 className="mt-2 font-semibold">{t("menu")}</h4>
              {session.menu.length === 0 ? <p>—</p> : null}
              {packages.map((name) => (
                <div key={name} className="mt-1">
                  <p className="font-medium">{name || t("package")}</p>
                  <ul className="list-disc ps-5">
                    {session.menu
                      .filter((line) => line.kind === "package" && (line.packageName ?? "") === name)
                      .map((line) => (
                        <li key={line.id}>
                          {line.sectionName ? `${line.sectionName}: ` : ""}
                          {line.itemName ?? "—"}
                          {line.portionPerGuest ? ` · ${t("perGuest", { qty: fmtQty(line.portionPerGuest), unit: line.unit ?? "" })}` : ""}
                          {` · ${t("total", { qty: fmtQty(line.qty), unit: line.unit ?? "" })}`}
                        </li>
                      ))}
                  </ul>
                </div>
              ))}
              {others.length > 0 ? (
                <ul className="mt-1 list-disc ps-5">
                  {others.map((line) => (
                    <li key={line.id}>
                      {line.itemName ?? "—"} · {t("total", { qty: fmtQty(line.qty), unit: line.unit ?? "" })}
                      {line.kind === "extra" ? ` (${t("extra")})` : ""}
                    </li>
                  ))}
                </ul>
              ) : null}

              <h4 className="mt-2 font-semibold">{t("equipment")}</h4>
              {session.equipment.length === 0 ? (
                <p>—</p>
              ) : (
                <table className="w-full">
                  <tbody>
                    {session.equipment.map((row) => (
                      <tr key={row.id}>
                        <td>{row.variantName ? `${row.productName} · ${row.variantName}` : row.productName}</td>
                        <td className="text-end tabular-nums">{fmtQty(row.qty)}</td>
                        <td className="ps-4">{t("dueBack", { time: fmtWhen(row.dueBackAt) })}</td>
                        <td className="w-24 border-b border-dotted border-black" />
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}

              <h4 className="mt-2 font-semibold">{t("staff")}</h4>
              {session.staff.length === 0 ? (
                <p>—</p>
              ) : (
                <ul className="list-disc ps-5">
                  {session.staff.map((row) => (
                    <li key={row.id}>
                      {row.headcount > 1 ? `${row.headcount} × ` : ""}
                      {row.name} · {t(`roles.${row.role}`)}
                      {row.shiftStartsAt ? ` · ${fmtTime(row.shiftStartsAt)}–${fmtTime(row.shiftEndsAt)}` : ""}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          );
        })}

        <footer className="mt-6 grid grid-cols-3 gap-6 pt-8 text-center">
          {[t("signKitchen"), t("signHall"), t("signDriver")].map((label) => (
            <div key={label} className="border-t border-black pt-1">
              {label}
            </div>
          ))}
        </footer>
      </article>
    </div>
  );
}
