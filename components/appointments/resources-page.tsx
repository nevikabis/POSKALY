"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { DoorOpen } from "@/components/icons/i/door-open";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Plus } from "@/components/icons/i/plus";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/common/empty-state";
import { IconTile } from "@/components/common/icon-tile";
import { PageHeader } from "@/components/common/page-header";
import { TableFrame } from "@/components/common/table-frame";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { describeApiError } from "@/lib/api/client";
import { blockResource, createResource, listBranches, listResources, listServiceProducts, updateResource, type Resource } from "./appointments-client";
import { fromLocal, useSay } from "./format";
import { PageShell } from "@/components/common/page-shell";

/**
 * SV2 Resources (A1, small list): the rooms, chairs and equipment appointments need, each with a capacity and the times they
 * are blocked. Tabs by type; add and edit in a modal 520; "Block time" and "Turn off" in the row menu. Needs `appointments.settings`.
 */
export function ResourcesPage({ zone }: { zone: string }) {
  const say = useSay();
  const [items, setItems] = useState<Resource[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [type, setType] = useState("all");
  const [branches, setBranches] = useState<Array<{ id: string; name: string }>>([]);
  const [editing, setEditing] = useState<Resource | "new" | null>(null);
  const [blocking, setBlocking] = useState<Resource | null>(null);
  const [turningOff, setTurningOff] = useState<Resource | null>(null);

  const load = useCallback(() => {
    setFailed(null);
    listResources().then((answer) => setItems(answer.items)).catch((caught) => setFailed(describeApiError(caught, say("resources.loadFailed", "Could not load resources"))));
  }, [say]);
  useEffect(() => {
    load();
    listBranches().then(setBranches).catch(() => setBranches([]));
  }, [load]);

  const types = useMemo(() => [...new Set((items ?? []).map((row) => row.resourceType))], [items]);
  const shown = (items ?? []).filter((row) => type === "all" || row.resourceType === type);
  const branchName = (id: string) => branches.find((branch) => branch.id === id)?.name ?? "";

  return (
    <PageShell data-testid="appointments-resources">
      <PageHeader title={say("resources.title", "Resources")} count={items?.length} description={say("resources.description", "Rooms, chairs and equipment your services need.")} primary={<Button onClick={() => setEditing("new")}><Plus className="me-1.5 size-4" aria-hidden />{say("resources.add", "Add resource")}</Button>} />
      {/* One kind of resource needs no tab to tell it from the others. */}
      {types.length > 1 ? (
        <Tabs value={type} onValueChange={setType}>
          <UnderlineTabsList>
            <UnderlineTabsTrigger value="all" count={items?.length}>{say("resources.all", "All")}</UnderlineTabsTrigger>
            {types.map((name) => <UnderlineTabsTrigger key={name} value={name} count={(items ?? []).filter((row) => row.resourceType === name).length}>{name}</UnderlineTabsTrigger>)}
          </UnderlineTabsList>
        </Tabs>
      ) : null}
      {failed ? <EmptyState kind="error" title={failed} onRetry={load} retryLabel={say("common.retry", "Retry")} /> : items === null ? <div className="space-y-2" aria-busy="true">{[0, 1, 2, 3, 4, 5].map((row) => <Skeleton key={row} className="h-11 w-full" />)}</div> : items.length === 0 ? (
        <EmptyState kind="empty" icon={<DoorOpen />} title={say("resources.empty", "Add the rooms and equipment your services need")} description={say("resources.emptyHelp", "Skip this if only your staff are booked.")} primary={<Button onClick={() => setEditing("new")}>{say("resources.add", "Add resource")}</Button>} />
      ) : (
        <TableFrame tableClassName="min-w-[760px]">
          <TableHeader><TableRow><TableHead>{say("resources.col.resource", "Resource")}</TableHead><TableHead>{say("resources.col.branch", "Branch")}</TableHead><TableHead className="text-end">{say("resources.capacity", "Capacity")}</TableHead><TableHead className="text-end">{say("resources.col.services", "Services")}</TableHead><TableHead>{say("resources.col.bookable", "Bookable")}</TableHead><TableHead className="w-10" /></TableRow></TableHeader>
          <TableBody>
            {shown.map((row) => (
              <TableRow key={row.id} className="cursor-pointer" onClick={() => setEditing(row)}>
                <TableCell><div className="flex items-center gap-3"><IconTile icon={<DoorOpen className="size-4" />} size="sm" /><div><div className="text-body font-medium text-ink">{row.name}</div><div className="text-caption text-ink-3">{row.resourceType}</div></div></div></TableCell>
                <TableCell className="text-small text-ink-2">{branchName(row.locationId)}</TableCell>
                <TableCell className="text-end tabular-nums">{row.capacity}</TableCell>
                <TableCell className="text-end tabular-nums">{row.serviceIds.length}</TableCell>
                <TableCell><Badge variant={row.isBookable ? "success" : "neutral"}>{row.isBookable ? say("resources.on", "On") : say("resources.off", "Off")}</Badge></TableCell>
                <TableCell onClick={(event) => event.stopPropagation()}>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={say("resources.actions", "Actions for {name}", { name: row.name })}><MoreHorizontal className="size-4" aria-hidden /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => setEditing(row)}>{say("resources.edit", "Edit")}</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => setBlocking(row)}>{say("resources.block", "Block time")}</DropdownMenuItem>
                      {row.isBookable ? <DropdownMenuItem onSelect={() => setTurningOff(row)}>{say("resources.turnOff", "Turn off")}</DropdownMenuItem> : <DropdownMenuItem onSelect={() => void updateResource(row.id, { isBookable: true }).then(load)}>{say("resources.turnOn", "Turn on")}</DropdownMenuItem>}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      )}

      {editing ? <ResourceDialog resource={editing === "new" ? null : editing} branches={branches} types={types} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} /> : null}
      {blocking ? <BlockDialog resource={blocking} zone={zone} onClose={() => setBlocking(null)} onSaved={() => { setBlocking(null); load(); }} /> : null}
      <ConfirmDialog open={Boolean(turningOff)} onOpenChange={(next) => !next && setTurningOff(null)} type="danger" title={say("resources.turnOffTitle", "Turn off {name}?", { name: turningOff?.name ?? "" })} description={say("resources.turnOffHelp", "{n} future appointments keep it. New appointments cannot use it.", { n: turningOff?.futureUses ?? 0 })} confirmText={say("resources.turnOff", "Turn off")} cancelText={say("common.cancel", "Cancel")} onConfirm={async () => { if (turningOff) { try { await updateResource(turningOff.id, { isBookable: false }); load(); } catch (caught) { toast.error(describeApiError(caught, say("drawer.failed", "That did not work"))); } } setTurningOff(null); }} />
    </PageShell>
  );
}

function ResourceDialog({ resource, branches, types, onClose, onSaved }: { resource: Resource | null; branches: Array<{ id: string; name: string }>; types: string[]; onClose: () => void; onSaved: () => void }) {
  const say = useSay();
  const [name, setName] = useState(resource?.name ?? "");
  const [resourceType, setResourceType] = useState(resource?.resourceType ?? types[0] ?? "Room");
  const [locationId, setLocationId] = useState(resource?.locationId ?? branches[0]?.id ?? "");
  const [capacity, setCapacity] = useState(resource?.capacity ?? 1);
  const [isBookable, setIsBookable] = useState(resource?.isBookable ?? true);
  const [serviceIds, setServiceIds] = useState<string[]>(resource?.serviceIds ?? []);
  const [services, setServices] = useState<Array<{ id: string; name: string }>>([]);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    listServiceProducts().then(setServices).catch(() => setServices([]));
  }, []);
  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const body = { name: name.trim(), resourceType: resourceType.trim(), capacity, isBookable, serviceIds };
      if (resource) await updateResource(resource.id, body);
      else await createResource({ locationId, ...body });
      onSaved();
    } catch (caught) {
      setProblem(describeApiError(caught, say("drawer.failed", "That did not work")));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-[520px]">
        <DialogHeader><DialogTitle>{resource ? say("resources.editTitle", "Edit resource") : say("resources.add", "Add resource")}</DialogTitle><DialogDescription>{say("resources.dialogHelp", "A resource can serve this many appointments at once.")}</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5"><Label htmlFor="res-name" required>{say("resources.name", "Name")}</Label><Input id="res-name" value={name} onChange={(event) => setName(event.target.value)} /></div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="res-type">{say("resources.type", "Type")}</Label><Input id="res-type" list="res-types" value={resourceType} onChange={(event) => setResourceType(event.target.value)} /><datalist id="res-types">{types.map((entry) => <option key={entry} value={entry} />)}</datalist></div>
            {!resource ? <div className="space-y-1.5"><Label htmlFor="res-branch">{say("resources.col.branch", "Branch")}</Label><NativeSelect id="res-branch" value={locationId} onChange={(event) => setLocationId(event.target.value)}>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</NativeSelect></div> : null}
          </div>
          <div className="space-y-1.5"><Label htmlFor="res-cap">{say("resources.capacity", "Capacity")}</Label><Input id="res-cap" type="number" min={1} max={200} className="max-w-32" value={capacity} onChange={(event) => setCapacity(Math.max(1, Number(event.target.value) || 1))} /><p className="text-caption text-ink-3">{say("resources.capacityHelp", "How many appointments can use it at once")}</p></div>
          <fieldset className="space-y-1.5"><legend className="text-small font-medium">{say("resources.servicesNeed", "Services that need it")}</legend><div className="max-h-40 space-y-1 overflow-y-auto rounded-field border border-border p-2">{services.map((service) => <label key={service.id} className="flex items-center gap-2 text-small"><input type="checkbox" checked={serviceIds.includes(service.id)} onChange={(event) => setServiceIds((current) => (event.target.checked ? [...current, service.id] : current.filter((entry) => entry !== service.id)))} />{service.name}</label>)}</div></fieldset>
          <label className="flex items-center justify-between text-small"><span>{say("resources.canBook", "Can be booked")}</span><Switch checked={isBookable} onCheckedChange={setIsBookable} /></label>
          {problem ? <p role="alert" className="text-small text-status-danger-ink">{problem}</p> : null}
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>{say("common.cancel", "Cancel")}</Button><Button disabled={busy || !name.trim()} onClick={() => void save()}>{resource ? say("common.save", "Save") : say("resources.add", "Add resource")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function BlockDialog({ resource, zone, onClose, onSaved }: { resource: Resource; zone: string; onClose: () => void; onSaved: () => void }) {
  const say = useSay();
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [reason, setReason] = useState("");
  const [repeat, setRepeat] = useState<"none" | "weekly">("none");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-[520px]">
        <DialogHeader><DialogTitle>{say("resources.blockTitle", "Block time on {name}", { name: resource.name })}</DialogTitle><DialogDescription>{say("resources.blockHelp", "Blocked time shows hatched on the calendar.")}</DialogDescription></DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5"><Label htmlFor="blk-from" required>{say("resources.from", "From")}</Label><Input id="blk-from" type="datetime-local" value={from} onChange={(event) => setFrom(event.target.value)} /></div>
          <div className="space-y-1.5"><Label htmlFor="blk-to" required>{say("resources.to", "To")}</Label><Input id="blk-to" type="datetime-local" value={to} onChange={(event) => setTo(event.target.value)} /></div>
        </div>
        <div className="space-y-1.5"><Label htmlFor="blk-reason" required>{say("resources.reason", "Reason")}</Label><Input id="blk-reason" value={reason} onChange={(event) => setReason(event.target.value)} /></div>
        <NativeSelect aria-label={say("create.repeat", "Repeat")} value={repeat} onChange={(event) => setRepeat(event.target.value as "none" | "weekly")}><option value="none">{say("create.noRepeat", "Does not repeat")}</option><option value="weekly">{say("create.weekly", "Every week")}</option></NativeSelect>
        <DialogFooter><Button variant="outline" onClick={onClose}>{say("common.cancel", "Cancel")}</Button><Button disabled={busy || !from || !to || !reason.trim()} onClick={async () => { setBusy(true); try { await blockResource(resource.id, { from: fromLocal(from, zone), to: fromLocal(to, zone), reason: reason.trim(), repeat }); onSaved(); } catch (caught) { toast.error(describeApiError(caught, say("drawer.failed", "That did not work"))); setBusy(false); } }}>{say("resources.block", "Block time")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
