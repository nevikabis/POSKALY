import { defineRelationsPart } from "drizzle-orm";
import * as schema from "../schema";

/**
 * Relations of the restaurant module's tables (lib/pg/schema/restaurant.ts),
 * read by `db.query`. See ./index.ts for the rules every part follows.
 *
 * A floor names its sections and tables, a tab its draft, table, sends and
 * tickets, a ticket its items; a relation into another domain's table sits
 * beside its foreign key, named after its column without `Id` (`location`,
 * `product`), or with `User` for a user column without `Id` (`markedByUser`).
 */
export const restaurantRelations = defineRelationsPart(schema, (r) => ({
  rstFloors: {
    location: r.one.locations({ from: r.rstFloors.locationId, to: r.locations._id, optional: false }),
    sections: r.many.rstSections({ from: r.rstFloors._id, to: r.rstSections.floorId }),
    tables: r.many.rstTables({ from: r.rstFloors._id, to: r.rstTables.floorId }),
  },
  rstSections: {
    floor: r.one.rstFloors({ from: r.rstSections.floorId, to: r.rstFloors._id, optional: false }),
    location: r.one.locations({ from: r.rstSections.locationId, to: r.locations._id, optional: false }),
    tables: r.many.rstTables({ from: r.rstSections._id, to: r.rstTables.sectionId }),
  },
  rstTables: {
    floor: r.one.rstFloors({ from: r.rstTables.floorId, to: r.rstFloors._id, optional: false }),
    section: r.one.rstSections({ from: r.rstTables.sectionId, to: r.rstSections._id }),
    location: r.one.locations({ from: r.rstTables.locationId, to: r.locations._id, optional: false }),
    tabs: r.many.rstTabs({ from: r.rstTables._id, to: r.rstTabs.tableId }),
  },
  rstModifierGroups: {
    options: r.many.rstModifierOptions({ from: r.rstModifierGroups._id, to: r.rstModifierOptions.groupId }),
    products: r.many.rstProductModifierGroups({ from: r.rstModifierGroups._id, to: r.rstProductModifierGroups.groupId }),
  },
  rstModifierOptions: {
    group: r.one.rstModifierGroups({ from: r.rstModifierOptions.groupId, to: r.rstModifierGroups._id, optional: false }),
  },
  rstProductModifierGroups: {
    product: r.one.products({ from: r.rstProductModifierGroups.productId, to: r.products._id, optional: false }),
    group: r.one.rstModifierGroups({ from: r.rstProductModifierGroups.groupId, to: r.rstModifierGroups._id, optional: false }),
  },
  rstStations: {
    location: r.one.locations({ from: r.rstStations.locationId, to: r.locations._id, optional: false }),
    categories: r.many.rstStationCategories({ from: r.rstStations._id, to: r.rstStationCategories.stationId }),
    tickets: r.many.rstKitchenTickets({ from: r.rstStations._id, to: r.rstKitchenTickets.stationId }),
  },
  rstStationCategories: {
    station: r.one.rstStations({ from: r.rstStationCategories.stationId, to: r.rstStations._id, optional: false }),
    category: r.one.categories({ from: r.rstStationCategories.categoryId, to: r.categories._id, optional: false }),
  },
  rstTabs: {
    draft: r.one.saleDrafts({ from: r.rstTabs.draftId, to: r.saleDrafts._id, optional: false }),
    location: r.one.locations({ from: r.rstTabs.locationId, to: r.locations._id, optional: false }),
    table: r.one.rstTables({ from: r.rstTabs.tableId, to: r.rstTables._id }),
    section: r.one.rstSections({ from: r.rstTabs.sectionId, to: r.rstSections._id }),
    server: r.one.users({ from: r.rstTabs.serverId, to: r.users.id }),
    ownerRegister: r.one.registers({ from: r.rstTabs.ownerRegisterId, to: r.registers._id }),
    sends: r.many.rstTabSends({ from: r.rstTabs.draftId, to: r.rstTabSends.draftId }),
    tickets: r.many.rstKitchenTickets({ from: r.rstTabs.draftId, to: r.rstKitchenTickets.draftId }),
  },
  rstTabSends: {
    draft: r.one.saleDrafts({ from: r.rstTabSends.draftId, to: r.saleDrafts._id, optional: false }),
    tickets: r.many.rstKitchenTickets({ from: r.rstTabSends._id, to: r.rstKitchenTickets.sendId }),
  },
  rstKitchenRefires: {
    location: r.one.locations({ from: r.rstKitchenRefires.locationId, to: r.locations._id, optional: false }),
    ticket: r.one.rstKitchenTickets({ from: r.rstKitchenRefires.ticketId, to: r.rstKitchenTickets._id }),
    draft: r.one.saleDrafts({ from: r.rstKitchenRefires.draftId, to: r.saleDrafts._id }),
    refiredByUser: r.one.users({ from: r.rstKitchenRefires.refiredBy, to: r.users.id }),
  },
  rstKitchenTickets: {
    items: r.many.rstKitchenTicketItems({ from: r.rstKitchenTickets._id, to: r.rstKitchenTicketItems.ticketId }),
    location: r.one.locations({ from: r.rstKitchenTickets.locationId, to: r.locations._id, optional: false }),
    station: r.one.rstStations({ from: r.rstKitchenTickets.stationId, to: r.rstStations._id, optional: false }),
    draft: r.one.saleDrafts({ from: r.rstKitchenTickets.draftId, to: r.saleDrafts._id }),
    sale: r.one.sales({ from: r.rstKitchenTickets.saleId, to: r.sales._id }),
    send: r.one.rstTabSends({ from: r.rstKitchenTickets.sendId, to: r.rstTabSends._id }),
    refire: r.one.rstKitchenRefires({ from: r.rstKitchenTickets.refireId, to: r.rstKitchenRefires._id }),
  },
  rstKitchenTicketItems: {
    ticket: r.one.rstKitchenTickets({ from: r.rstKitchenTicketItems.ticketId, to: r.rstKitchenTickets._id, optional: false }),
    draftLine: r.one.saleDraftLines({ from: r.rstKitchenTicketItems.draftLineId, to: r.saleDraftLines._id }),
    sales: r.many.rstKitchenItemSales({ from: r.rstKitchenTicketItems._id, to: r.rstKitchenItemSales.ticketItemId }),
  },
  rstKitchenItemSales: {
    ticketItem: r.one.rstKitchenTicketItems({ from: r.rstKitchenItemSales.ticketItemId, to: r.rstKitchenTicketItems._id, optional: false }),
    sale: r.one.sales({ from: r.rstKitchenItemSales.saleId, to: r.sales._id, optional: false }),
    saleLine: r.one.saleLines({ from: r.rstKitchenItemSales.saleLineId, to: r.saleLines._id, optional: false }),
  },
  rstTabRequests: {
    tab: r.one.rstTabs({ from: r.rstTabRequests.draftId, to: r.rstTabs.draftId, optional: false }),
    register: r.one.registers({ from: r.rstTabRequests.registerId, to: r.registers._id }),
  },
  rstSoldOut: {
    location: r.one.locations({ from: r.rstSoldOut.locationId, to: r.locations._id, optional: false }),
    product: r.one.products({ from: r.rstSoldOut.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.rstSoldOut.variantId, to: r.productVariants._id }),
    ticket: r.one.rstKitchenTickets({ from: r.rstSoldOut.ticketId, to: r.rstKitchenTickets._id }),
    markedByUser: r.one.users({ from: r.rstSoldOut.markedBy, to: r.users.id }),
    clearedByUser: r.one.users({ from: r.rstSoldOut.clearedBy, to: r.users.id }),
  },
  rstQrOrders: {
    lines: r.many.rstQrOrderLines({ from: r.rstQrOrders._id, to: r.rstQrOrderLines.orderId }),
    location: r.one.locations({ from: r.rstQrOrders.locationId, to: r.locations._id, optional: false }),
    table: r.one.rstTables({ from: r.rstQrOrders.tableId, to: r.rstTables._id, optional: false }),
    tab: r.one.saleDrafts({ from: r.rstQrOrders.tabId, to: r.saleDrafts._id }),
    send: r.one.rstTabSends({ from: r.rstQrOrders.sendId, to: r.rstTabSends._id }),
    decidedByUser: r.one.users({ from: r.rstQrOrders.decidedBy, to: r.users.id }),
  },
  rstQrOrderLines: {
    order: r.one.rstQrOrders({ from: r.rstQrOrderLines.orderId, to: r.rstQrOrders._id, optional: false }),
    product: r.one.products({ from: r.rstQrOrderLines.productId, to: r.products._id, optional: false }),
    variant: r.one.productVariants({ from: r.rstQrOrderLines.variantId, to: r.productVariants._id }),
    draftLine: r.one.saleDraftLines({ from: r.rstQrOrderLines.draftLineId, to: r.saleDraftLines._id }),
  },
  rstTableCalls: {
    location: r.one.locations({ from: r.rstTableCalls.locationId, to: r.locations._id, optional: false }),
    table: r.one.rstTables({ from: r.rstTableCalls.tableId, to: r.rstTables._id, optional: false }),
    acknowledgedByUser: r.one.users({ from: r.rstTableCalls.acknowledgedBy, to: r.users.id }),
  },
  rstChangeCounters: {
    location: r.one.locations({ from: r.rstChangeCounters.locationId, to: r.locations._id, optional: false }),
  },
}));
