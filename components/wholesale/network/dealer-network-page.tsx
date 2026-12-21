"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { PageHeader } from "@/components/common/page-header";
import { useBranches, useHardwareT, type Ref } from "@/components/hardware/pickers";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { apiClient, describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import {
  money,
  networkGet,
  networkPatch,
  networkPost,
  networkPut,
  WHOLESALE_TRADES,
  type CustomerPlace,
  type NetworkOrder,
  type OfferTerms,
  type Pickers,
  type ReportGroup,
  type ReportRow,
  type Territory,
} from "./network-api";

/**
 * BT W1 Wholesale (D-763; 04-wholesale.md "Customer type & terms", "Territory & area", "Dealer/distributor offers"):
 * Customers → Dealer network, the type-only `wholesale.network` (a wholesale shop's).
 *
 * - Customers: the list by trade type, territory, area, rep and parent; a customer's parent Dealer/Distributor, area and
 *   own rep (the server refuses a parent whose trade may not hold the customer's, and a loop).
 * - Territories: territory → area, each with its rep; close one (refused while customers are in it).
 * - Offers: an automatic offer (Marketing → Promotions) kept to some trades and/or territories.
 * - Orders: the sales orders of the customers the filter names.
 * - Report: sales and gross profit by dealer (sub-dealers rolled up), distributor, territory, area or rep.
 *
 * Price order (written down in core network-rules.ts): contract > trade terms' price list > group > list.
 */

type Tab = "customers" | "territories" | "offers" | "orders" | "report";
const TABS: Tab[] = ["customers", "territories", "offers", "orders", "report"];
const monthStart = () => `${new Date().toISOString().slice(0, 8)}01`;

interface Filter {
  tradeType: string;
  territoryId: string;
  areaId: string;
  repId: string;
  parentId: string;
  search: string;
}
const NO_FILTER: Filter = { tradeType: "", territoryId: "", areaId: "", repId: "", parentId: "", search: "" };

export function DealerNetworkPage({ canEdit, canOffers, canOrders, canReport }: { canEdit: boolean; canOffers: boolean; canOrders: boolean; canReport: boolean }) {
  const t = useHardwareT();
  const [tab, setTab] = useState<Tab>("customers");
  const [territories, setTerritories] = useState<Territory[]>([]);
  const [pickers, setPickers] = useState<Pickers>({ reps: [], parents: [] });

  const loadMap = useCallback(async () => {
    try {
      setTerritories((await networkGet<{ territories: Territory[] }>("/territories")).territories);
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.network.loadFailed", "The network could not be loaded")));
    }
  }, [t]);

  useEffect(() => {
    void loadMap();
    networkGet<Pickers>("/pickers")
      .then(setPickers)
      .catch(() => setPickers({ reps: [], parents: [] }));
  }, [loadMap]);

  const shown = TABS.filter((each) => (each === "offers" ? canOffers : each === "orders" ? canOrders : each === "report" ? canReport : true));
  const tradeLabel = (key: string | null) => (key ? t(`wholesale.network.trades.${key}`, WHOLESALE_TRADES.find((word) => word.key === key)?.label ?? key) : "—");

  return (
    <div className="mx-auto w-full max-w-[1200px] space-y-6 px-4 py-6 sm:px-6" data-testid="dealer-network-page">
      <PageHeader title={t("wholesale.network.pageTitle", "Dealer network")} description={t("wholesale.network.pageDescription", "Who buys under whom, where they sell, their offers and what they bring in.")} />
      <div className="flex flex-wrap gap-2" role="tablist">
        {shown.map((each) => (
          <Button key={each} role="tab" aria-selected={tab === each} size="sm" variant={tab === each ? "default" : "secondary"} onClick={() => setTab(each)}>
            {t(`wholesale.network.tabs.${each}`, each.charAt(0).toUpperCase() + each.slice(1))}
          </Button>
        ))}
      </div>
      <p className="text-caption text-ink-3">{t("wholesale.network.precedence", "Price order for a customer: their contract price, then their trade's price list, then their group's, then the list price.")}</p>
      {tab === "customers" ? <CustomersTab canEdit={canEdit} territories={territories} pickers={pickers} tradeLabel={tradeLabel} onChanged={loadMap} /> : null}
      {tab === "territories" ? <TerritoriesTab canEdit={canEdit} territories={territories} pickers={pickers} onChanged={loadMap} /> : null}
      {tab === "offers" ? <OffersTab territories={territories} tradeLabel={tradeLabel} /> : null}
      {tab === "orders" ? <OrdersTab territories={territories} pickers={pickers} /> : null}
      {tab === "report" ? <ReportTab territories={territories} /> : null}
    </div>
  );
}

function FilterBar({ filter, setFilter, territories, pickers, withParent = true }: { filter: Filter; setFilter: (next: Filter) => void; territories: Territory[]; pickers: Pickers; withParent?: boolean }) {
  const t = useHardwareT();
  const areas = territories.filter((each) => !filter.territoryId || each.id === filter.territoryId).flatMap((each) => each.areas);
  return (
    <div className="flex flex-wrap items-end gap-3">
      <NativeSelect aria-label={t("wholesale.network.tradeType", "Trade type")} value={filter.tradeType} onChange={(event) => setFilter({ ...filter, tradeType: event.target.value })}>
        <option value="">{t("wholesale.network.anyTrade", "Any trade")}</option>
        {WHOLESALE_TRADES.map((word) => (
          <option key={word.key} value={word.key}>
            {t(`wholesale.network.trades.${word.key}`, word.label)}
          </option>
        ))}
      </NativeSelect>
      <NativeSelect aria-label={t("wholesale.network.territory", "Territory")} value={filter.territoryId} onChange={(event) => setFilter({ ...filter, territoryId: event.target.value, areaId: "" })}>
        <option value="">{t("wholesale.network.anyTerritory", "Any territory")}</option>
        {territories.map((each) => (
          <option key={each.id} value={each.id}>
            {each.name}
          </option>
        ))}
      </NativeSelect>
      <NativeSelect aria-label={t("wholesale.network.area", "Area")} value={filter.areaId} onChange={(event) => setFilter({ ...filter, areaId: event.target.value })}>
        <option value="">{t("wholesale.network.anyArea", "Any area")}</option>
        {areas.map((each) => (
          <option key={each.id} value={each.id}>
            {each.name}
          </option>
        ))}
      </NativeSelect>
      <NativeSelect aria-label={t("wholesale.network.rep", "Rep")} value={filter.repId} onChange={(event) => setFilter({ ...filter, repId: event.target.value })}>
        <option value="">{t("wholesale.network.anyRep", "Any rep")}</option>
        {pickers.reps.map((each) => (
          <option key={each.id} value={each.id}>
            {each.name}
          </option>
        ))}
      </NativeSelect>
      {withParent ? (
        <NativeSelect aria-label={t("wholesale.network.parent", "Buys under")} value={filter.parentId} onChange={(event) => setFilter({ ...filter, parentId: event.target.value })}>
          <option value="">{t("wholesale.network.anyParent", "Under anyone")}</option>
          {pickers.parents.map((each) => (
            <option key={each.id} value={each.id}>
              {each.name}
            </option>
          ))}
        </NativeSelect>
      ) : null}
      <Input aria-label={t("wholesale.network.search", "Search")} className="h-9 w-[200px]" placeholder={t("wholesale.network.searchPlaceholder", "Name or phone")} value={filter.search} onChange={(event) => setFilter({ ...filter, search: event.target.value })} />
    </div>
  );
}

function CustomersTab({ canEdit, territories, pickers, tradeLabel, onChanged }: { canEdit: boolean; territories: Territory[]; pickers: Pickers; tradeLabel: (key: string | null) => string; onChanged: () => void }) {
  const t = useHardwareT();
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  const [rows, setRows] = useState<CustomerPlace[] | null>(null);
  const [editing, setEditing] = useState<CustomerPlace | null>(null);

  const load = useCallback(async () => {
    try {
      setRows((await networkGet<{ customers: CustomerPlace[] }>("/customers", { ...filter })).customers);
    } catch (error) {
      setRows([]);
      toast.error(describeApiError(error, t("wholesale.network.loadFailed", "The network could not be loaded")));
    }
  }, [filter, t]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 200);
    return () => clearTimeout(timer);
  }, [load]);

  return (
    <section className="space-y-3">
      <FilterBar filter={filter} setFilter={setFilter} territories={territories} pickers={pickers} />
      {editing ? (
        <PlaceEditor
          place={editing}
          territories={territories}
          pickers={pickers}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void load();
            onChanged();
          }}
        />
      ) : null}
      {rows === null ? (
        <Skeleton className="h-40 w-full" />
      ) : rows.length === 0 ? (
        <p className="text-small text-ink-2">{t("wholesale.network.noCustomers", "No customer matches.")}</p>
      ) : (
        <table className="w-full text-small" data-testid="network-customers">
          <thead className="text-start text-ink-3">
            <tr>
              <th className="py-1">{t("wholesale.network.customer", "Customer")}</th>
              <th className="py-1">{t("wholesale.network.tradeType", "Trade type")}</th>
              <th className="py-1">{t("wholesale.network.parent", "Buys under")}</th>
              <th className="py-1">{t("wholesale.network.territory", "Territory")}</th>
              <th className="py-1">{t("wholesale.network.area", "Area")}</th>
              <th className="py-1">{t("wholesale.network.rep", "Rep")}</th>
              <th className="py-1 text-end">{t("wholesale.network.under", "Under them")}</th>
              <th />
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((row) => (
              <tr key={row.customerId} data-customer-row={row.customerId}>
                <td className="py-1 font-medium">{row.name}</td>
                <td className="py-1">{tradeLabel(row.tradeType)}</td>
                <td className="py-1">{row.parentName ?? "—"}</td>
                <td className="py-1">{row.territoryName ?? "—"}</td>
                <td className="py-1">{row.areaName ?? "—"}</td>
                <td className="py-1">{row.repName ?? "—"}</td>
                <td className="py-1 text-end">{row.children}</td>
                <td className="py-1 text-end">
                  {canEdit ? (
                    <Button size="sm" variant="secondary" onClick={() => setEditing(row)}>
                      {t("wholesale.network.edit", "Place")}
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function PlaceEditor({ place, territories, pickers, onClose, onSaved }: { place: CustomerPlace; territories: Territory[]; pickers: Pickers; onClose: () => void; onSaved: () => void }) {
  const t = useHardwareT();
  const [parentId, setParentId] = useState(place.parentId ?? "");
  const [areaId, setAreaId] = useState(place.areaId ?? "");
  const [repId, setRepId] = useState(place.ownRepId ?? "");
  const [saving, setSaving] = useState(false);
  const areas = territories.flatMap((each) => each.areas.filter((area) => area.status === "active").map((area) => ({ ...area, label: `${each.name} › ${area.name}` })));
  const save = async () => {
    setSaving(true);
    try {
      await networkPut(`/customers/${place.customerId}`, { parentId: parentId || null, areaId: areaId || null, repId: repId || null });
      toast.success(t("wholesale.network.saved", "Saved"));
      onSaved();
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.network.saveFailed", "Not saved")));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="space-y-3 rounded-md border border-line p-3" data-testid="place-editor">
      <h3 className="text-small font-semibold">{t("wholesale.network.placeOf", "Place of {name}", { name: place.name })}</h3>
      <div className="flex flex-wrap items-end gap-3">
        <NativeSelect aria-label={t("wholesale.network.parent", "Buys under")} value={parentId} onChange={(event) => setParentId(event.target.value)}>
          <option value="">{t("wholesale.network.noParent", "No one")}</option>
          {pickers.parents
            .filter((each) => each.id !== place.customerId)
            .map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
        </NativeSelect>
        <NativeSelect aria-label={t("wholesale.network.area", "Area")} value={areaId} onChange={(event) => setAreaId(event.target.value)}>
          <option value="">{t("wholesale.network.noArea", "No area")}</option>
          {areas.map((each) => (
            <option key={each.id} value={each.id}>
              {each.label}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect aria-label={t("wholesale.network.ownRep", "Own rep")} value={repId} onChange={(event) => setRepId(event.target.value)}>
          <option value="">{t("wholesale.network.areaRep", "The area's rep")}</option>
          {pickers.reps.map((each) => (
            <option key={each.id} value={each.id}>
              {each.name}
            </option>
          ))}
        </NativeSelect>
        <Button size="sm" disabled={saving} onClick={() => void save()}>
          {t("wholesale.network.save", "Save")}
        </Button>
        <Button size="sm" variant="secondary" onClick={onClose}>
          {t("wholesale.network.cancel", "Cancel")}
        </Button>
      </div>
    </div>
  );
}

function TerritoriesTab({ canEdit, territories, pickers, onChanged }: { canEdit: boolean; territories: Territory[]; pickers: Pickers; onChanged: () => void }) {
  const t = useHardwareT();
  const [name, setName] = useState("");
  const [repId, setRepId] = useState("");
  const [areaNames, setAreaNames] = useState<Record<string, string>>({});
  const run = async (work: () => Promise<unknown>) => {
    try {
      await work();
      toast.success(t("wholesale.network.saved", "Saved"));
      onChanged();
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.network.saveFailed", "Not saved")));
    }
  };
  return (
    <section className="space-y-4">
      {canEdit ? (
        <div className="flex flex-wrap items-end gap-3">
          <Input aria-label={t("wholesale.network.territoryName", "New territory")} className="h-9 w-[220px]" placeholder={t("wholesale.network.territoryName", "New territory")} value={name} onChange={(event) => setName(event.target.value)} />
          <NativeSelect aria-label={t("wholesale.network.rep", "Rep")} value={repId} onChange={(event) => setRepId(event.target.value)}>
            <option value="">{t("wholesale.network.noRep", "No rep")}</option>
            {pickers.reps.map((each) => (
              <option key={each.id} value={each.id}>
                {each.name}
              </option>
            ))}
          </NativeSelect>
          <Button
            size="sm"
            disabled={!name.trim()}
            onClick={() =>
              void run(async () => {
                await networkPost("/territories", { name: name.trim(), repId: repId || null });
                setName("");
              })
            }
          >
            {t("wholesale.network.addTerritory", "Add territory")}
          </Button>
        </div>
      ) : null}
      {territories.length === 0 ? <p className="text-small text-ink-2">{t("wholesale.network.noTerritories", "No territory yet.")}</p> : null}
      {territories.map((territory) => (
        <div key={territory.id} className="space-y-2 rounded-md border border-line p-3" data-territory={territory.id}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">
              {territory.name}
              {territory.code ? ` (${territory.code})` : ""} · {territory.repName ?? t("wholesale.network.noRep", "No rep")}
            </span>
            {canEdit ? (
              <span className="flex flex-wrap items-center gap-2">
                <NativeSelect aria-label={t("wholesale.network.rep", "Rep")} value={territory.repId ?? ""} onChange={(event) => void run(() => networkPatch(`/territories/${territory.id}`, { repId: event.target.value || null }))}>
                  <option value="">{t("wholesale.network.noRep", "No rep")}</option>
                  {pickers.reps.map((each) => (
                    <option key={each.id} value={each.id}>
                      {each.name}
                    </option>
                  ))}
                </NativeSelect>
                <Button size="sm" variant="secondary" onClick={() => void run(() => networkPatch(`/territories/${territory.id}`, { status: "closed" }))}>
                  {t("wholesale.network.close", "Close")}
                </Button>
              </span>
            ) : null}
          </div>
          <ul className="divide-y divide-line text-small">
            {territory.areas.map((area) => (
              <li key={area.id} className="flex flex-wrap items-center justify-between gap-2 py-1" data-area={area.id}>
                <span>
                  {area.name} · {area.repName ?? t("wholesale.network.territoryRep", "the territory's rep")} · {t("wholesale.network.customersCount", "{count} customers", { count: area.customers })}
                </span>
                {canEdit ? (
                  <span className="flex items-center gap-2">
                    <NativeSelect aria-label={t("wholesale.network.rep", "Rep")} value={area.repId ?? ""} onChange={(event) => void run(() => networkPatch(`/areas/${area.id}`, { repId: event.target.value || null }))}>
                      <option value="">{t("wholesale.network.territoryRep", "the territory's rep")}</option>
                      {pickers.reps.map((each) => (
                        <option key={each.id} value={each.id}>
                          {each.name}
                        </option>
                      ))}
                    </NativeSelect>
                    <Button size="sm" variant="secondary" onClick={() => void run(() => networkPatch(`/areas/${area.id}`, { status: "closed" }))}>
                      {t("wholesale.network.close", "Close")}
                    </Button>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
          {canEdit ? (
            <div className="flex items-center gap-2">
              <Input aria-label={t("wholesale.network.areaName", "New area")} className="h-8 w-[200px]" placeholder={t("wholesale.network.areaName", "New area")} value={areaNames[territory.id] ?? ""} onChange={(event) => setAreaNames({ ...areaNames, [territory.id]: event.target.value })} />
              <Button
                size="sm"
                variant="secondary"
                disabled={!(areaNames[territory.id] ?? "").trim()}
                onClick={() =>
                  void run(async () => {
                    await networkPost("/areas", { territoryId: territory.id, name: (areaNames[territory.id] ?? "").trim() });
                    setAreaNames({ ...areaNames, [territory.id]: "" });
                  })
                }
              >
                {t("wholesale.network.addArea", "Add area")}
              </Button>
            </div>
          ) : null}
        </div>
      ))}
    </section>
  );
}

function OffersTab({ territories, tradeLabel }: { territories: Territory[]; tradeLabel: (key: string | null) => string }) {
  const t = useHardwareT();
  const [offers, setOffers] = useState<OfferTerms[]>([]);
  const [promotions, setPromotions] = useState<Ref[]>([]);
  const [promotionId, setPromotionId] = useState("");
  const [trades, setTrades] = useState<string[]>([]);
  const [places, setPlaces] = useState<string[]>([]);

  const load = useCallback(async () => {
    try {
      setOffers((await networkGet<{ offers: OfferTerms[] }>("/offers")).offers);
    } catch {
      setOffers([]);
    }
  }, []);

  useEffect(() => {
    void load();
    native(api.GET("/api/v1/marketing/promotions", { params: { query: { limit: 100 } } }))
      .then((answer: { items: Array<{ id: string; name: string }> }) => setPromotions(answer.items.map((row) => ({ id: row.id, name: row.name }))))
      .catch(() => setPromotions([]));
  }, [load]);

  useEffect(() => {
    const current = offers.find((offer) => offer.promotionId === promotionId);
    setTrades(current ? current.tradeTypes.map((each) => each.key) : []);
    setPlaces(current ? current.territories.map((each) => each.id) : []);
  }, [promotionId, offers]);

  const toggle = (list: string[], value: string) => (list.includes(value) ? list.filter((each) => each !== value) : [...list, value]);
  const save = async () => {
    try {
      await networkPut(`/offers/${promotionId}`, { tradeTypes: trades, territoryIds: places });
      toast.success(t("wholesale.network.saved", "Saved"));
      void load();
    } catch (error) {
      toast.error(describeApiError(error, t("wholesale.network.saveFailed", "Not saved")));
    }
  };

  return (
    <section className="space-y-4">
      <p className="text-small text-ink-2">{t("wholesale.network.offersHelp", "Keep an automatic offer to some trades and/or territories. With none chosen, the offer is for everyone as before. The offline till never gives such an offer.")}</p>
      <div className="space-y-3 rounded-md border border-line p-3">
        <NativeSelect aria-label={t("wholesale.network.offer", "Offer")} value={promotionId} onChange={(event) => setPromotionId(event.target.value)}>
          <option value="">{t("wholesale.network.chooseOffer", "Choose an offer")}</option>
          {promotions.map((each) => (
            <option key={each.id} value={each.id}>
              {each.name}
            </option>
          ))}
        </NativeSelect>
        {promotionId ? (
          <>
            <div className="flex flex-wrap gap-3 text-small">
              {WHOLESALE_TRADES.map((word) => (
                <label key={word.key} className="inline-flex items-center gap-1">
                  <input type="checkbox" checked={trades.includes(word.key)} onChange={() => setTrades(toggle(trades, word.key))} />
                  {tradeLabel(word.key)}
                </label>
              ))}
            </div>
            <div className="flex flex-wrap gap-3 text-small">
              {territories.map((each) => (
                <label key={each.id} className="inline-flex items-center gap-1">
                  <input type="checkbox" checked={places.includes(each.id)} onChange={() => setPlaces(toggle(places, each.id))} />
                  {each.name}
                </label>
              ))}
            </div>
            <Button size="sm" onClick={() => void save()}>
              {t("wholesale.network.save", "Save")}
            </Button>
          </>
        ) : null}
      </div>
      <ul className="divide-y divide-line rounded-md border border-line text-small" data-testid="network-offers">
        {offers.map((offer) => (
          <li key={offer.promotionId} className="px-3 py-2">
            <span className="font-medium">{offer.promotionName}</span> · {offer.tradeTypes.length ? offer.tradeTypes.map((each) => tradeLabel(each.key)).join(", ") : t("wholesale.network.anyTrade", "Any trade")} ·{" "}
            {offer.territories.length ? offer.territories.map((each) => each.name).join(", ") : t("wholesale.network.anyTerritory", "Any territory")}
          </li>
        ))}
      </ul>
    </section>
  );
}

function OrdersTab({ territories, pickers }: { territories: Territory[]; pickers: Pickers }) {
  const t = useHardwareT();
  const [filter, setFilter] = useState<Filter>(NO_FILTER);
  const [orders, setOrders] = useState<NetworkOrder[] | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => {
      networkGet<{ orders: NetworkOrder[] }>("/orders", { tradeType: filter.tradeType, territoryId: filter.territoryId, areaId: filter.areaId, repId: filter.repId, parentId: filter.parentId })
        .then((answer) => setOrders(answer.orders))
        .catch((error: unknown) => {
          setOrders([]);
          toast.error(describeApiError(error, t("wholesale.network.loadFailed", "The network could not be loaded")));
        });
    }, 200);
    return () => clearTimeout(timer);
  }, [filter, t]);
  return (
    <section className="space-y-3">
      <FilterBar filter={filter} setFilter={setFilter} territories={territories} pickers={pickers} />
      {orders === null ? (
        <Skeleton className="h-40 w-full" />
      ) : orders.length === 0 ? (
        <p className="text-small text-ink-2">{t("wholesale.network.noOrders", "No sales order matches.")}</p>
      ) : (
        <table className="w-full text-small" data-testid="network-orders">
          <thead className="text-start text-ink-3">
            <tr>
              <th className="py-1">{t("wholesale.network.number", "Number")}</th>
              <th className="py-1">{t("wholesale.network.customer", "Customer")}</th>
              <th className="py-1">{t("wholesale.network.status", "Status")}</th>
              <th className="py-1 text-end">{t("wholesale.network.total", "Total")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {orders.map((order) => (
              <tr key={order.id}>
                <td className="py-1">
                  <a className="underline" href={`../sales/orders/${order.id}`}>
                    {order.number}
                  </a>
                </td>
                <td className="py-1">{order.customerName}</td>
                <td className="py-1">{order.status}</td>
                <td className="py-1 text-end">{money(order.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function ReportTab({ territories }: { territories: Territory[] }) {
  const t = useHardwareT();
  const branches = useBranches();
  const [by, setBy] = useState<ReportGroup>("dealer");
  const [fromDay, setFromDay] = useState(monthStart());
  const [toDay, setToDay] = useState(new Date().toISOString().slice(0, 10));
  const [locationId, setLocationId] = useState("");
  const [territoryId, setTerritoryId] = useState("");
  const [rows, setRows] = useState<ReportRow[] | null>(null);
  const areas = useMemo(() => territories.filter((each) => !territoryId || each.id === territoryId).flatMap((each) => each.areas), [territories, territoryId]);
  const [areaId, setAreaId] = useState("");
  useEffect(() => {
    setRows(null);
    networkGet<{ rows: ReportRow[] }>("/report", { by, fromDay, toDay, locationId, territoryId, areaId })
      .then((answer) => setRows(answer.rows))
      .catch((error: unknown) => {
        setRows([]);
        toast.error(describeApiError(error, t("wholesale.network.reportFailed", "The report could not be loaded")));
      });
  }, [by, fromDay, toDay, locationId, territoryId, areaId, t]);
  const groups: ReportGroup[] = ["dealer", "distributor", "territory", "area", "rep"];
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <NativeSelect aria-label={t("wholesale.network.by", "By")} value={by} onChange={(event) => setBy(event.target.value as ReportGroup)}>
          {groups.map((each) => (
            <option key={each} value={each}>
              {t(`wholesale.network.groups.${each}`, each.charAt(0).toUpperCase() + each.slice(1))}
            </option>
          ))}
        </NativeSelect>
        <Input aria-label={t("hardware.common.from", "From")} type="date" className="h-9 w-[170px]" value={fromDay} onChange={(event) => setFromDay(event.target.value)} />
        <Input aria-label={t("hardware.common.to", "To")} type="date" className="h-9 w-[170px]" value={toDay} onChange={(event) => setToDay(event.target.value)} />
        <NativeSelect aria-label={t("hardware.common.branch", "Branch")} value={locationId} onChange={(event) => setLocationId(event.target.value)}>
          <option value="">{t("hardware.common.allBranches", "All branches")}</option>
          {branches.map((branch) => (
            <option key={branch.id} value={branch.id}>
              {branch.name}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect
          aria-label={t("wholesale.network.territory", "Territory")}
          value={territoryId}
          onChange={(event) => {
            setTerritoryId(event.target.value);
            setAreaId("");
          }}
        >
          <option value="">{t("wholesale.network.anyTerritory", "Any territory")}</option>
          {territories.map((each) => (
            <option key={each.id} value={each.id}>
              {each.name}
            </option>
          ))}
        </NativeSelect>
        <NativeSelect aria-label={t("wholesale.network.area", "Area")} value={areaId} onChange={(event) => setAreaId(event.target.value)}>
          <option value="">{t("wholesale.network.anyArea", "Any area")}</option>
          {areas.map((each) => (
            <option key={each.id} value={each.id}>
              {each.name}
            </option>
          ))}
        </NativeSelect>
      </div>
      {by === "dealer" ? <p className="text-caption text-ink-3">{t("wholesale.network.rollUp", "A dealer's row holds its sub-dealers' and retailers' sales.")}</p> : null}
      {rows === null ? (
        <Skeleton className="h-40 w-full" />
      ) : rows.length === 0 ? (
        <p className="text-small text-ink-2">{t("wholesale.network.noSales", "No sale in these days.")}</p>
      ) : (
        <table className="w-full text-small" data-testid="network-report">
          <thead className="text-start text-ink-3">
            <tr>
              <th className="py-1">{t(`wholesale.network.groups.${by}`, by)}</th>
              <th className="py-1 text-end">{t("wholesale.network.customers", "Customers")}</th>
              <th className="py-1 text-end">{t("wholesale.network.sales", "Sales")}</th>
              <th className="py-1 text-end">{t("wholesale.network.net", "Net")}</th>
              <th className="py-1 text-end">{t("wholesale.network.cost", "Cost")}</th>
              <th className="py-1 text-end">{t("wholesale.network.grossProfit", "Gross profit")}</th>
              <th className="py-1 text-end">{t("wholesale.network.margin", "Margin")}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((row) => (
              <tr key={row.key} data-report-row={row.key}>
                <td className="py-1">{row.key === "none" ? t(`wholesale.network.none.${by}`, row.label) : row.label}</td>
                <td className="py-1 text-end">{row.customers}</td>
                <td className="py-1 text-end">{row.sales}</td>
                <td className="py-1 text-end">{money(row.net)}</td>
                <td className="py-1 text-end">{money(row.cost)}</td>
                <td className="py-1 text-end font-medium">{money(row.grossProfit)}</td>
                <td className="py-1 text-end">{row.margin === null ? "—" : `${row.margin.toFixed(1)}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

