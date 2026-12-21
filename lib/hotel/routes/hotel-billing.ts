import {
  folioCreditNoteContract,
  folioGuestBillContract,
  folioPreviewContract,
  folioSupplementalContract,
  HOTEL_BILLING_CONTRACTS,
  hotelBillingGetContract,
  hotelFolioTaxGroupsContract,
  hotelFolioTaxMapContract,
  hotelServiceChargeSaveContract,
} from "@/lib/hotel/contracts";
import { registerContractRoute, respond } from "@/lib/port-shims/contract-routes";
import { issueCreditNote, issueSupplementalInvoice } from "@/lib/hotel/folio/bill-corrections";
import { folioTaxGroupsFor, hotelBillingFor, saveFolioTaxMap, saveServiceCharge } from "@/lib/hotel/folio/billing-settings";
import { previewFolioBill } from "@/lib/hotel/folio/folio-bill";
import { guestBill } from "@/lib/hotel/folio/guest-bill"; // Posmic POS-096/POS-181: the guest bill to print.
import { hotelDeskActorOf } from "./hotel";
import { API_CACHE_CONTROL } from "@/lib/port-shims/contract-routes";

import { defineModule } from "@/lib/port-shims/contract-routes";

/**
 * HC lane B (D-811; packages/contracts/src/routes/hotel-billing.ts): a hotel's bill under `hotel.pms`: the service charge and
 * the folio tax map (read only: the platform writes it), the bill's preview before it is confirmed, and its corrections after
 * (credit notes, supplemental invoices). HTTP only: each route calls a core service with the till's actor (a member at a
 * browser or a cashier on a paired till). Never cached.
 */

const NO_STORE = { headers: { "cache-control": API_CACHE_CONTROL } } as const;

/** Who acts at the desk: the till's actor, without the till's own key (the contract named the hotel's keys). */

export default defineModule({
  name: "hotel-billing",
  contracts: HOTEL_BILLING_CONTRACTS,
  register(app) {
    registerContractRoute(app, hotelFolioTaxGroupsContract, async ({ request }) => respond(await folioTaxGroupsFor((await hotelDeskActorOf(request)).viewer), NO_STORE));
    registerContractRoute(app, hotelFolioTaxMapContract, async ({ request, body }) => {
      const actor = await hotelDeskActorOf(request);
      return respond(await saveFolioTaxMap(body.map, actor.viewer, actor.audit), NO_STORE);
    });
    registerContractRoute(app, hotelBillingGetContract, async ({ request }) => respond(await hotelBillingFor((await hotelDeskActorOf(request)).viewer), NO_STORE));
    registerContractRoute(app, hotelServiceChargeSaveContract, async ({ request, body }) => {
      const actor = await hotelDeskActorOf(request);
      return respond(await saveServiceCharge(body, actor.viewer, actor.audit), NO_STORE);
    });
    registerContractRoute(app, folioPreviewContract, async ({ request, params, body }) => respond(await previewFolioBill(params.id, body, await hotelDeskActorOf(request)), NO_STORE));
    registerContractRoute(app, folioGuestBillContract, async ({ request, params }) => respond(await guestBill(params.id, (await hotelDeskActorOf(request)).viewer), NO_STORE));
    registerContractRoute(app, folioCreditNoteContract, async ({ request, params, body }) => respond(await issueCreditNote(params.id, body, await hotelDeskActorOf(request)), { status: 201, ...NO_STORE }));
    registerContractRoute(app, folioSupplementalContract, async ({ request, params, body }) => respond(await issueSupplementalInvoice(params.id, body, await hotelDeskActorOf(request)), { status: 201, ...NO_STORE }));
  },
});
