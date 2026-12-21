"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { TenderSlotContext } from "@/components/pos/tender-slots";
import { apiFetch } from "@/lib/api/fetch";
import { readDeviceRegister } from "@/lib/pos/register-device";
import { hGet } from "@/lib/hotel/hotel-api";
import { exactInHouse, matchInHouse, type InHouseStay } from "./room-charge-rules";

// BT Wave 3 Lane H6 (D-790): Room charge's panel in the till's payment dialog (see room-charge-slot.tsx), loaded when picked.

// B9 (hotel QA 10 Dec): the branch of a register, once found, for the rest of the page's life (the panel opens on every sale).
const branchByRegister = new Map<string, string>();

async function branchOfRegister(registerId: string | null | undefined): Promise<string | null> {
  if (!registerId) return null;
  const known = branchByRegister.get(registerId);
  if (known) return known;
  // B9: the drawer open at this register names its branch: one row, not the whole list of branches and registers (which took
  // ~10 s on the first Room charge).
  const open = await apiFetch(`/api/pos/registers/session?registerId=${encodeURIComponent(registerId)}`, { method: "GET" }).catch(() => null);
  if (open?.ok) {
    const json = (await open.json().catch(() => null)) as { data?: { locationId?: string } | null } | null;
    const locationId = json?.data?.locationId;
    if (locationId) {
      branchByRegister.set(registerId, locationId);
      return locationId;
    }
  }
  // BT port wave 9: no drawer open: Posify's till lists its branches and registers at /api/pos/registers (pos.access).
  const response = await apiFetch("/api/pos/registers");
  if (!response.ok) return null;
  const json = (await response.json().catch(() => null)) as { data?: { branches?: Array<{ id: string; registers: Array<{ id: string }> }> } } | null;
  const branches = json?.data?.branches ?? [];
  const branch = branches.find((candidate) => candidate.registers.some((register) => register.id === registerId))?.id ?? null;
  if (branch) branchByRegister.set(registerId, branch);
  return branch;
}

export function RoomChargePanel(context: TenderSlotContext) {
  const t = useTranslations("pos.roomCharge");
  const { setMeta, setAmount, setBlocked, remaining, amount } = context;
  const registerId = readDeviceRegister();
  const [stays, setStays] = React.useState<InHouseStay[] | null>(null);
  const [text, setText] = React.useState("");
  const [chosen, setChosen] = React.useState<InHouseStay | null>(null);

  React.useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const locationId = await branchOfRegister(registerId);
        if (!locationId) return live ? setStays([]) : undefined;
        const answer = await hGet<{ stays: InHouseStay[] }>("/in-house", { locationId });
        if (live) setStays(answer.stays);
      } catch {
        if (live) setStays([]);
      }
    })();
    return () => {
      live = false;
    };
  }, [registerId]);

  React.useEffect(() => {
    if (!(amount > 0)) setAmount(remaining);
    // The first amount is what is left; the cashier may type less (a split payment).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A room or booking number typed exactly names its stay; else the cashier picks one from the list.
  const exact = chosen ?? exactInHouse(stays ?? [], text);
  React.useEffect(() => {
    if (exact) {
      setMeta({ reservationId: exact.reservationId });
      setBlocked(null);
    } else {
      setMeta({});
      setBlocked(t("pickRoom"));
    }
  }, [exact, setMeta, setBlocked, t]);

  const matches = matchInHouse(stays ?? [], text).slice(0, 8);
  return (
    <div className="space-y-3" data-testid="room-charge-slot">
      <div>
        <label className="mb-1 block text-caption font-medium text-ink-2" htmlFor="room-charge-amount">
          {t("amount")}
        </label>
        <Input id="room-charge-amount" inputMode="decimal" className="h-11 rounded-xl text-small" value={amount ? String(amount) : ""} onChange={(event) => setAmount(Number(event.target.value) || 0)} />
      </div>
      <div>
        <label className="mb-1 block text-caption font-medium text-ink-2" htmlFor="room-charge-find">
          {t("find")}
        </label>
        <Input
          id="room-charge-find"
          className="h-11 rounded-xl text-small"
          placeholder={t("findPlaceholder")}
          value={chosen ? `${chosen.rooms.join(", ")} · ${chosen.number}` : text}
          onChange={(event) => {
            setChosen(null);
            setText(event.target.value);
          }}
          maxLength={40}
        />
      </div>
      {stays === null ? <p className="text-caption text-ink-2">{t("loading")}</p> : null}
      {stays && !chosen ? (
        <ul className="max-h-48 space-y-1 overflow-y-auto" aria-label={t("inHouse")}>
          {matches.map((stay) => (
            <li key={stay.reservationId}>
              <Button type="button" variant="outline" className="h-auto w-full justify-between gap-2 px-3 py-2 text-start text-small font-normal" onClick={() => setChosen(stay)}>
                <span className="font-medium">{stay.rooms.length ? t("rooms", { rooms: stay.rooms.join(", ") }) : stay.number}</span>
                <span className="truncate text-caption text-ink-2">
                  {stay.guest} · {stay.number}
                </span>
              </Button>
            </li>
          ))}
          {matches.length === 0 ? <li className="text-caption text-ink-2">{stays.length ? t("noMatch") : t("noneInHouse")}</li> : null}
        </ul>
      ) : null}
      <p className="text-caption text-ink-2">{t("note")}</p>
    </div>
  );
}
