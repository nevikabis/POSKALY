"use client";

import { useState } from "react";
import { Eye } from "@/components/icons/i/eye";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Plus } from "@/components/icons/i/plus";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { ShoppingCart } from "@/components/icons/i/shopping-cart";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import type { LucideIcon } from "@/components/icons/types";
import { EmptyState } from "@/components/common/empty-state";
import { OptionCard, OptionCardGroup } from "@/components/common/option-card";
import { StatusMark } from "@/components/patterns/status-mark";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { WarningBanner } from "@/components/ui/warning-banner";
import { describeApiError } from "@/lib/api/client";
import { b2b, dayText, money, type Contact, type PortalUser, type PortalUserStatus, type Role } from "./b2b-api";
import { PORTAL_USER_STATUS } from "./b2b-status";
import { useB2bText } from "./b2b-text";
import { useB2bLoad } from "./use-b2b-load";

const ROLE_ICON: Record<Role, LucideIcon> = { buyer: ShoppingCart, approver: ShieldCheck, viewer: Eye };

/**
 * CG3 W3-T10 (COM-B2): who at a company may sign in to the B2B portal. Written with `b2b.manage` (`canManage`), read
 * with `customers.view`. A buyer's own limit is blank for "company default".
 */
export function PortalUsersTab({ customerId, companyName, currency, canManage }: { customerId: string; companyName: string; currency: string; canManage: boolean }) {
  const bt = useB2bText();
  const list = useB2bLoad<{ items: PortalUser[]; companyApprovalOver: string | null; noApprover: boolean }>(`/api/v1/b2b/companies/${customerId}/portal-users`);
  const [inviting, setInviting] = useState(false);
  const [editing, setEditing] = useState<PortalUser | null>(null);

  const act = async (work: () => Promise<unknown>, done?: string) => {
    try {
      await work();
      if (done) toast.success(done);
      list.reload();
    } catch (error) {
      toast.error(describeApiError(error, bt("common.failed", "This did not save.")));
    }
  };

  const roleWord = (role: Role) => (role === "buyer" ? bt("portalUsers.buyer", "Buyer") : role === "approver" ? bt("portalUsers.approver", "Approver") : bt("portalUsers.viewer", "Viewer"));
  const statusWord = (status: PortalUserStatus) => (status === "invited" ? bt("portalUsers.invited", "Invited") : status === "active" ? bt("portalUsers.active", "Active") : bt("portalUsers.off", "Off"));

  return (
    <section className="flex flex-col gap-4" data-testid="b2b-portal-users">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-title-2">{bt("portalUsers.title", "Portal users")}</h2>
        {canManage ? (
          <Button variant="secondary" onClick={() => setInviting(true)}>
            <Plus aria-hidden className="size-4" />
            {bt("portalUsers.invite", "Invite a contact")}
          </Button>
        ) : null}
      </div>
      {list.status === "ready" && list.data.noApprover ? (
        <WarningBanner icon={TriangleAlert}>{bt("portalUsers.noApprover", "Orders over the limit will wait with no one to approve them. Add an approver.")}</WarningBanner>
      ) : null}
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
            <Button variant="secondary" size="sm" onClick={list.reload}>{bt("common.tryAgain", "Try again")}</Button>
          </div>
        )
      ) : null}
      {list.status === "ready" && list.data.items.length === 0 ? (
        <EmptyState
          kind="empty"
          icon={<ShoppingCart aria-hidden />}
          title={bt("portalUsers.empty", "Nobody from {company} can sign in yet", { company: companyName })}
          primary={canManage ? <Button variant="secondary" onClick={() => setInviting(true)}>{bt("portalUsers.invite", "Invite a contact")}</Button> : undefined}
        />
      ) : null}
      {list.status === "ready" && list.data.items.length > 0 ? (
        <div className="overflow-x-auto rounded-card border border-border bg-card shadow-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{bt("portalUsers.contact", "Contact")}</TableHead>
                <TableHead>{bt("portalUsers.role", "Role")}</TableHead>
                <TableHead className="text-end">{bt("portalUsers.approvalOver", "Approval over")}</TableHead>
                <TableHead>{bt("portalUsers.status", "Status")}</TableHead>
                <TableHead>{bt("portalUsers.lastSignIn", "Last sign-in")}</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.data.items.map((user) => {
                const Icon = ROLE_ICON[user.role];
                return (
                  <TableRow key={user.id}>
                    <TableCell>
                      <span className="block font-medium">{user.contactName}</span>
                      <span className="block text-caption text-ink-3">{user.email ?? user.phone ?? ""}</span>
                    </TableCell>
                    <TableCell>
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-0.5 text-small">
                        <Icon aria-hidden className="size-3.5" />
                        {roleWord(user.role)}
                      </span>
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      {user.role !== "buyer" ? "–" : user.approvalOver !== null ? money(user.approvalOver, currency) : bt("portalUsers.companyDefault", "Company default")}
                    </TableCell>
                    <TableCell>
                      <StatusMark entry={PORTAL_USER_STATUS[user.status]} look="cell" label={statusWord(user.status)} />
                    </TableCell>
                    <TableCell className="text-ink-2">{user.lastSignInAt ? dayText(user.lastSignInAt) : "–"}</TableCell>
                    <TableCell>
                      {canManage ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <IconButton label={bt("common.more", "More")} size="sm">
                              <MoreHorizontal aria-hidden />
                            </IconButton>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => setEditing(user)}>{bt("portalUsers.change", "Change role")}</DropdownMenuItem>
                            {user.status !== "off" ? <DropdownMenuItem onSelect={() => void act(() => b2b(`/api/v1/b2b/portal-users/${user.id}/resend`, { method: "POST", body: {} }), bt("portalUsers.resent", "Invitation sent"))}>{bt("portalUsers.resend", "Resend invite")}</DropdownMenuItem> : null}
                            <DropdownMenuItem onSelect={() => void act(() => b2b(`/api/v1/b2b/portal-users/${user.id}/active`, { method: "PUT", body: { active: user.status === "off" } }))}>
                              {user.status === "off" ? bt("portalUsers.turnOn", "Turn on") : bt("portalUsers.turnOff", "Turn off")}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : null}
      {inviting ? <InviteDialog customerId={customerId} currency={currency} companyDefault={list.status === "ready" ? list.data.companyApprovalOver : null} onClose={() => setInviting(false)} onSaved={() => { setInviting(false); list.reload(); }} /> : null}
      {editing ? <RoleDialog user={editing} currency={currency} companyDefault={list.status === "ready" ? list.data.companyApprovalOver : null} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); list.reload(); }} /> : null}
    </section>
  );
}

function RoleChoice({ role, onChange }: { role: Role; onChange: (role: Role) => void }) {
  const bt = useB2bText();
  return (
    <OptionCardGroup value={role} onValueChange={(value) => onChange(value as Role)} aria-label={bt("portalUsers.role", "Role")}>
      <OptionCard value="buyer" icon={<ShoppingCart aria-hidden />} title={bt("portalUsers.buyer", "Buyer")} description={bt("portalUsers.buyerHint", "Builds carts and orders. Orders over the limit wait for an approver.")} />
      <OptionCard value="approver" icon={<ShieldCheck aria-hidden />} title={bt("portalUsers.approver", "Approver")} description={bt("portalUsers.approverHint", "Orders, and approves other buyers' orders.")} />
      <OptionCard value="viewer" icon={<Eye aria-hidden />} title={bt("portalUsers.viewer", "Viewer")} description={bt("portalUsers.viewerHint", "Sees prices, orders and statements. Cannot order.")} />
    </OptionCardGroup>
  );
}

function InviteDialog({ customerId, currency, companyDefault, onClose, onSaved }: { customerId: string; currency: string; companyDefault: string | null; onClose: () => void; onSaved: () => void }) {
  const bt = useB2bText();
  const contacts = useB2bLoad<{ items: Contact[] }>(`/api/v1/b2b/companies/${customerId}/contacts`);
  const [contactId, setContactId] = useState("");
  const [role, setRole] = useState<Role>("buyer");
  const [limit, setLimit] = useState("");
  const [channel, setChannel] = useState<"email" | "sms">("email");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const available = contacts.status === "ready" ? contacts.data.items.filter((contact) => contact.isActive && !contact.portalUserId) : [];

  const send = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await b2b(`/api/v1/b2b/companies/${customerId}/portal-users`, { method: "POST", body: { contactId, role, approvalOver: role === "buyer" && limit.trim() ? Number(limit) : null, channel } });
      toast.success(bt("portalUsers.sent", "Invitation sent"));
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
          <DialogTitle>{bt("portalUsers.invite", "Invite a contact")}</DialogTitle>
          <DialogDescription>{bt("portalUsers.inviteHint", "They sign in with a code sent to their email or phone: there is no password.")}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="b2b-invite-contact" required>{bt("portalUsers.contact", "Contact")}</Label>
            <NativeSelect id="b2b-invite-contact" value={contactId} onChange={(event) => setContactId(event.target.value)}>
              <option value="">{bt("portalUsers.chooseContact", "Choose a contact")}</option>
              {available.map((contact) => (
                <option key={contact.id} value={contact.id}>{contact.name}{contact.email ? ` · ${contact.email}` : ""}</option>
              ))}
            </NativeSelect>
            {contacts.status === "ready" && available.length === 0 ? <p className="text-small text-ink-2">{bt("portalUsers.noContacts", "Every contact already has access. Add a contact first.")}</p> : null}
          </div>
          <RoleChoice role={role} onChange={setRole} />
          {role === "buyer" ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="b2b-invite-limit">{bt("portalUsers.needsApprovalOver", "Needs approval over")}</Label>
              <Input id="b2b-invite-limit" inputMode="decimal" value={limit} onChange={(event) => setLimit(event.target.value)} placeholder={companyDefault !== null ? money(companyDefault, currency) : bt("portalUsers.noLimit", "No limit")} />
              <p className="text-caption text-ink-3">{bt("portalUsers.limitHint", "Leave blank to use the company default.")}</p>
            </div>
          ) : null}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="b2b-invite-channel">{bt("portalUsers.sendBy", "Send invite by")}</Label>
            <NativeSelect id="b2b-invite-channel" value={channel} onChange={(event) => setChannel(event.target.value as "email" | "sms")}>
              <option value="email">{bt("portalUsers.email", "Email")}</option>
              <option value="sms">{bt("portalUsers.sms", "SMS")}</option>
            </NativeSelect>
          </div>
          {problem ? <p role="alert" className="text-small text-status-danger-ink">{problem}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{bt("common.cancel", "Cancel")}</Button>
          <Button onClick={() => void send()} disabled={busy || !contactId}>{bt("portalUsers.sendInvite", "Send invite")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RoleDialog({ user, currency, companyDefault, onClose, onSaved }: { user: PortalUser; currency: string; companyDefault: string | null; onClose: () => void; onSaved: () => void }) {
  const bt = useB2bText();
  const [role, setRole] = useState<Role>(user.role);
  const [limit, setLimit] = useState(user.approvalOver ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await b2b(`/api/v1/b2b/portal-users/${user.id}`, { method: "PUT", body: { role, approvalOver: role === "buyer" && String(limit).trim() ? Number(limit) : null } });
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
          <DialogTitle>{user.contactName}</DialogTitle>
          <DialogDescription>{bt("portalUsers.changeHint", "They sign in again to use the new role.")}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <RoleChoice role={role} onChange={setRole} />
          {role === "buyer" ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="b2b-role-limit">{bt("portalUsers.needsApprovalOver", "Needs approval over")}</Label>
              <Input id="b2b-role-limit" inputMode="decimal" value={limit} onChange={(event) => setLimit(event.target.value)} placeholder={companyDefault !== null ? money(companyDefault, currency) : bt("portalUsers.noLimit", "No limit")} />
            </div>
          ) : null}
          {problem ? <p role="alert" className="text-small text-status-danger-ink">{problem}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{bt("common.cancel", "Cancel")}</Button>
          <Button onClick={() => void save()} disabled={busy}>{bt("common.save", "Save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
