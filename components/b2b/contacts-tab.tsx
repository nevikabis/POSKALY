"use client";

import { useState } from "react";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Plus } from "@/components/icons/i/plus";
import { Star } from "@/components/icons/filled/star";
import { UserRound } from "@/components/icons/i/user-round";
import { EmptyState } from "@/components/common/empty-state";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { b2b, type Contact } from "./b2b-api";
import { useB2bText } from "./b2b-text";
import { useB2bLoad } from "./use-b2b-load";

/**
 * CG3 W3-T10 (COM-B1 Contacts): a company account's people. Add and change need `customers.edit` (`canEdit`); the table
 * reads with `customers.view`. A contact is turned off, never deleted; the main contact is the star.
 */
export function ContactsTab({ customerId, companyName, canEdit, onChanged }: { customerId: string; companyName: string; canEdit: boolean; onChanged?: () => void }) {
  const bt = useB2bText();
  const list = useB2bLoad<{ items: Contact[] }>(`/api/v1/b2b/companies/${customerId}/contacts`);
  const [editing, setEditing] = useState<Contact | "new" | null>(null);

  const changed = () => {
    list.reload();
    onChanged?.();
  };

  const toggle = async (contact: Contact) => {
    try {
      await b2b(`/api/v1/b2b/contacts/${contact.id}/active`, { method: "PUT", body: { active: !contact.isActive } });
      changed();
    } catch (error) {
      toast.error(describeApiError(error, bt("common.failed", "This did not save.")));
    }
  };

  return (
    <section className="flex flex-col gap-4" data-testid="b2b-contacts">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-title-2">{bt("contacts.title", "Contacts")}</h2>
        {canEdit ? (
          <Button variant="secondary" onClick={() => setEditing("new")}>
            <Plus aria-hidden className="size-4" />
            {bt("contacts.add", "Add contact")}
          </Button>
        ) : null}
      </div>
      {list.status === "loading" ? (
        <div className="flex flex-col gap-2 rounded-card border border-border bg-card p-4" aria-busy="true">
          {Array.from({ length: 3 }, (_, index) => (
            <Skeleton key={index} className="h-11 w-full" />
          ))}
        </div>
      ) : null}
      {list.status === "error" ? (
        list.forbidden ? (
          <EmptyState kind="forbidden" title={bt("common.noAccess", "You cannot see this")} description={bt("common.askOwner", "Ask the owner for access to customers.")} />
        ) : (
          <div role="alert" className="flex items-center justify-between gap-3 rounded-card border border-status-danger-line bg-status-danger-soft px-4 py-3 text-body text-status-danger-ink">
            <span>{list.message || bt("common.loadFailed", "This did not load.")}</span>
            <Button variant="secondary" size="sm" onClick={list.reload}>
              {bt("common.tryAgain", "Try again")}
            </Button>
          </div>
        )
      ) : null}
      {list.status === "ready" && list.data.items.length === 0 ? (
        <EmptyState
          kind="empty"
          icon={<UserRound aria-hidden />}
          title={bt("contacts.empty", "Add the people you deal with at {company}", { company: companyName })}
          primary={canEdit ? <Button variant="secondary" onClick={() => setEditing("new")}>{bt("contacts.add", "Add contact")}</Button> : undefined}
        />
      ) : null}
      {list.status === "ready" && list.data.items.length > 0 ? (
        <div className="overflow-x-auto rounded-card border border-border bg-card shadow-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{bt("contacts.name", "Name")}</TableHead>
                <TableHead>{bt("contacts.jobTitle", "Job title")}</TableHead>
                <TableHead>{bt("contacts.email", "Email")}</TableHead>
                <TableHead>{bt("contacts.phone", "Phone")}</TableHead>
                <TableHead>{bt("contacts.roles", "Roles")}</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data.items.map((contact) => (
                <TableRow key={contact.id} className={contact.isActive ? undefined : "text-ink-3"}>
                  <TableCell>
                    <span className="flex items-center gap-2">
                      <Avatar className="size-8">
                        <AvatarFallback>{contact.name.slice(0, 2).toUpperCase()}</AvatarFallback>
                      </Avatar>
                      <span className="font-medium">{contact.name}</span>
                      {contact.isMain ? (
                        <span className="inline-flex items-center gap-1 text-caption text-ink-2">
                          <Star aria-hidden filled className="size-3.5" />
                          {bt("contacts.main", "Main contact")}
                        </span>
                      ) : null}
                      {!contact.isActive ? <span className="text-caption">{bt("contacts.off", "Off")}</span> : null}
                    </span>
                  </TableCell>
                  <TableCell>{contact.jobTitle ?? ""}</TableCell>
                  <TableCell>{contact.email ?? ""}</TableCell>
                  <TableCell className="tabular-nums">{contact.phone ?? ""}</TableCell>
                  <TableCell>
                    <span className="flex flex-wrap gap-1">
                      {contact.getsInvoices ? <span className="rounded-full border border-border px-2 py-0.5 text-caption">{bt("contacts.billing", "Billing")}</span> : null}
                      {contact.getsDeliveries ? <span className="rounded-full border border-border px-2 py-0.5 text-caption">{bt("contacts.delivery", "Delivery")}</span> : null}
                    </span>
                  </TableCell>
                  <TableCell>
                    {canEdit ? (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <IconButton label={bt("common.more", "More")} size="sm">
                            <MoreHorizontal aria-hidden />
                          </IconButton>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => setEditing(contact)}>{bt("common.edit", "Edit")}</DropdownMenuItem>
                          {!contact.isMain ? <DropdownMenuItem onSelect={() => void toggle(contact)}>{contact.isActive ? bt("contacts.turnOff", "Turn off") : bt("contacts.turnOn", "Turn on")}</DropdownMenuItem> : null}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
      {editing ? <ContactDialog customerId={customerId} contact={editing === "new" ? null : editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); changed(); }} /> : null}
    </section>
  );
}

function ContactDialog({ customerId, contact, onClose, onSaved }: { customerId: string; contact: Contact | null; onClose: () => void; onSaved: () => void }) {
  const bt = useB2bText();
  const [form, setForm] = useState({
    name: contact?.name ?? "",
    jobTitle: contact?.jobTitle ?? "",
    email: contact?.email ?? "",
    phone: contact?.phone ?? "",
    isMain: contact?.isMain ?? false,
    getsInvoices: contact?.getsInvoices ?? false,
    getsDeliveries: contact?.getsDeliveries ?? false,
  });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => setForm((current) => ({ ...current, [key]: value }));

  const save = async () => {
    setBusy(true);
    setProblem(null);
    const body = { name: form.name, jobTitle: form.jobTitle || null, email: form.email || null, phone: form.phone || null, isMain: form.isMain, getsInvoices: form.getsInvoices, getsDeliveries: form.getsDeliveries };
    try {
      if (contact) await b2b(`/api/v1/b2b/contacts/${contact.id}`, { method: "PUT", body });
      else await b2b(`/api/v1/b2b/companies/${customerId}/contacts`, { method: "POST", body });
      onSaved();
    } catch (error) {
      setProblem(describeApiError(error, bt("common.failed", "This did not save.")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-[520px]">
        <DialogHeader>
          <DialogTitle>{contact ? bt("contacts.edit", "Change contact") : bt("contacts.add", "Add contact")}</DialogTitle>
          <DialogDescription>{bt("contacts.hint", "They sign in to order with a code sent to their email or phone.")}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="b2b-contact-name" required>{bt("contacts.name", "Name")}</Label>
            <Input id="b2b-contact-name" value={form.name} onChange={(event) => set("name", event.target.value)} autoFocus />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="b2b-contact-title">{bt("contacts.jobTitle", "Job title")}</Label>
            <Input id="b2b-contact-title" value={form.jobTitle} onChange={(event) => set("jobTitle", event.target.value)} />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="b2b-contact-email">{bt("contacts.email", "Email")}</Label>
              <Input id="b2b-contact-email" type="email" value={form.email} onChange={(event) => set("email", event.target.value)} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="b2b-contact-phone">{bt("contacts.phone", "Phone")}</Label>
              <Input id="b2b-contact-phone" type="tel" value={form.phone} onChange={(event) => set("phone", event.target.value)} />
            </div>
          </div>
          <label className="flex items-center gap-2 text-body">
            <Checkbox checked={form.isMain} disabled={contact?.isMain} onCheckedChange={(value) => set("isMain", value === true)} />
            {bt("contacts.main", "Main contact")}
          </label>
          <label className="flex items-center gap-2 text-body">
            <Checkbox checked={form.getsInvoices} onCheckedChange={(value) => set("getsInvoices", value === true)} />
            {bt("contacts.getsInvoices", "Gets invoices")}
          </label>
          <label className="flex items-center gap-2 text-body">
            <Checkbox checked={form.getsDeliveries} onCheckedChange={(value) => set("getsDeliveries", value === true)} />
            {bt("contacts.getsDeliveries", "Gets delivery notes")}
          </label>
          {problem ? <p role="alert" className="text-small text-status-danger-ink">{problem}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{bt("common.cancel", "Cancel")}</Button>
          <Button onClick={() => void save()} disabled={busy || !form.name.trim()}>{bt("common.save", "Save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
