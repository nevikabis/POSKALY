"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { DEVICE_SUBTYPES, type DeviceProfile, type DeviceSubtype } from "@/lib/electronics/electronics-view";

const SIM: readonly DeviceSubtype[] = ["mobile", "tablet", "wearable"];

/** The kind's words, English until the translation run. */
const SUBTYPE_WORDS: Record<DeviceSubtype, string> = {
  mobile: "Mobile phone",
  tablet: "Tablet",
  laptop: "Laptop",
  desktop: "Desktop computer",
  tv: "TV",
  audio: "Audio",
  camera: "Camera",
  wearable: "Wearable",
  appliance: "Appliance",
  accessory: "Accessory",
  other: "Other",
};

/**
 * BT T1 Electronics (D-769): a stock item's Device card on its product page, an electronics shop's alone
 * (`electronics.devices`): what it is (a mobile phone, a laptop, …) and how many IMEIs one unit carries. With one or two,
 * receiving asks for IMEI 1 (and IMEI 2) of every unit and checks each; the till asks for one when it sells it. IMEIs need
 * "Track serial numbers" on (the product form's Inventory card): the card says so and the server refuses otherwise.
 */
export function DeviceProfileCard({ productId, initial, canEdit }: { productId: string; initial: DeviceProfile; canEdit: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [subtype, setSubtype] = useState<DeviceSubtype | "">(initial.subtype ?? "");
  const [slots, setSlots] = useState<0 | 1 | 2>(initial.imeiSlots);
  // BT T3 Electronics (D-771): the warranty runs from the sale, or from the unit's first activation when one is recorded.
  const [basis, setBasis] = useState<"sale" | "activation">(initial.warrantyBasis ?? "sale");
  const [busy, setBusy] = useState(false);

  async function save() {
    if (!subtype) return toast.error(tSafe("electronics.device.pickKind", "Choose what kind of device it is"));
    setBusy(true);
    try {
      const saved = (await native(api.PUT("/api/v1/electronics/devices/{productId}", { params: { path: { productId } }, body: { subtype, imeiSlots: slots, warrantyBasis: basis } }))) as DeviceProfile;
      setSubtype(saved.subtype ?? "");
      setSlots(saved.imeiSlots);
      setBasis(saved.warrantyBasis ?? "sale");
      toast.success(tSafe("electronics.device.saved", "Device saved"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("electronics.device.failed", "The device was not saved")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card data-device-card="">
      <CardHeader>
        <CardTitle>{tSafe("electronics.device.title", "Device")}</CardTitle>
        <CardDescription>
          {tSafe("electronics.device.description", "What this item is, and how many IMEIs each unit carries. With IMEIs, every unit is received and sold by them, each checked.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-xs">
            <span className="text-muted-foreground">{tSafe("electronics.device.kind", "Kind")}</span>
            <select
              aria-label={tSafe("electronics.device.kind", "Kind")}
              className="h-9 w-full rounded-md border border-line bg-background px-2 text-sm"
              value={subtype}
              disabled={!canEdit || busy}
              onChange={(event) => {
                const next = event.target.value as DeviceSubtype | "";
                setSubtype(next);
                // A phone carries an IMEI; the first choice suggests it (the owner may say otherwise).
                if (next && initial.subtype === null && slots === 0 && SIM.includes(next) && initial.trackSerials) setSlots(next === "mobile" ? 2 : 1);
              }}
            >
              <option value="">{tSafe("electronics.device.notSaid", "Not said")}</option>
              {DEVICE_SUBTYPES.map((value) => (
                <option key={value} value={value}>
                  {tSafe(`electronics.device.kinds.${value}`, SUBTYPE_WORDS[value])}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs">
            <span className="text-muted-foreground">{tSafe("electronics.device.imeis", "IMEIs per unit")}</span>
            <select
              aria-label={tSafe("electronics.device.imeis", "IMEIs per unit")}
              className="h-9 w-full rounded-md border border-line bg-background px-2 text-sm"
              value={String(slots)}
              disabled={!canEdit || busy}
              onChange={(event) => setSlots(Number(event.target.value) as 0 | 1 | 2)}
            >
              <option value="0">{tSafe("electronics.device.imei0", "None")}</option>
              <option value="1">{tSafe("electronics.device.imei1", "One IMEI")}</option>
              <option value="2">{tSafe("electronics.device.imei2", "Two IMEIs (dual SIM)")}</option>
            </select>
          </label>
          <label className="space-y-1 text-xs sm:col-span-2">
            <span className="text-muted-foreground">{tSafe("electronics.device.warrantyBasis", "Warranty runs from")}</span>
            <select
              aria-label={tSafe("electronics.device.warrantyBasis", "Warranty runs from")}
              className="h-9 w-full rounded-md border border-line bg-background px-2 text-sm"
              value={basis}
              disabled={!canEdit || busy}
              onChange={(event) => setBasis(event.target.value as "sale" | "activation")}
              data-warranty-basis=""
            >
              <option value="sale">{tSafe("electronics.device.basisSale", "The day it is sold")}</option>
              <option value="activation">{tSafe("electronics.device.basisActivation", "The day it was first activated (when recorded)")}</option>
            </select>
          </label>
        </div>
        {slots > 0 && !initial.trackSerials ? (
          <p className="text-xs text-destructive" data-device-needs-serials="">
            {tSafe("electronics.device.needsSerials", "Switch on \"Track serial numbers\" in Inventory above and save the product first: each unit's IMEI is its serial number.")}
          </p>
        ) : null}
        {canEdit ? (
          <Button type="button" disabled={busy} onClick={() => void save()} data-save-device="">
            {tSafe("electronics.device.save", "Save device")}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}
