"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { CustomerTaskView } from "@/lib/customers/customer-task-list";
import { TASK_NOTE_MAX, TASK_TITLE_MAX } from "@/lib/customers/customer-task-rules";
import { localDateToDay } from "@/lib/dates/date-filter";

/**
 * A follow-up made by hand on a customer's page (docs/CRM_PLAN.md P48): what
 * to do, the day it is due, an optional note, and who does it. Without
 * `customers.edit` it is always the viewer's own; with it, anyone who sees
 * customers at the customer's branch.
 */
export function NewTaskDialog({
  open,
  onOpenChange,
  customer,
  canAssign,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  customer: { id: string; name: string };
  canAssign: boolean;
  onCreated: (task: CustomerTaskView) => void | Promise<void>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [dueOn, setDueOn] = useState(() => localDateToDay(new Date()));
  const [assignedTo, setAssignedTo] = useState("");
  const [people, setPeople] = useState<Array<{ id: string; name: string; isSelf: boolean }>>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setNote("");
    setDueOn(localDateToDay(new Date()));
    setAssignedTo("");
    if (!canAssign) return;
    let current = true;
    apiClient
      .get<{ people: Array<{ id: string; name: string; isSelf: boolean }> }>(`/api/customer-tasks/assignees?customerId=${encodeURIComponent(customer.id)}`)
      .then((data) => {
        if (!current) return;
        setPeople(data.people);
        setAssignedTo(data.people[0]?.id ?? "");
      })
      .catch((error) => toast.error(describeApiError(error, tSafe("customers.tasks.peopleFailed", "The team could not be loaded"))));
    return () => {
      current = false;
    };
  }, [canAssign, customer.id, open, tSafe]);

  const save = async () => {
    if (!title.trim() || !dueOn) return;
    setSaving(true);
    try {
      const { task } = await apiClient.post<{ task: CustomerTaskView }>(
        "/api/customer-tasks",
        { customerId: customer.id, title: title.trim(), note: note.trim() || null, dueOn, assignedTo: canAssign && assignedTo ? assignedTo : null },
        { headers: { "Idempotency-Key": `customer-task-${crypto.randomUUID()}` } },
      );
      toast.success(tSafe("customers.tasks.created", "Follow-up added"));
      onOpenChange(false);
      await onCreated(task);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("customers.tasks.saveFailed", "The follow-up was not saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (saving ? null : onOpenChange(next))}>
      <DialogContent className="grid-cols-1" data-testid="new-task-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("customers.tasks.new.title", "New follow-up")}</DialogTitle>
          <DialogDescription>
            {tSafe("customers.tasks.new.description", "Something to do for {name}, such as a call or a visit. It shows on the day it is due.", { name: customer.name })}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="task-title">{tSafe("customers.tasks.fields.title", "What to do")}</Label>
            <Input
              id="task-title"
              value={title}
              maxLength={TASK_TITLE_MAX}
              placeholder={tSafe("customers.tasks.fields.titlePlaceholder", "Call about the new stock")}
              onChange={(event) => setTitle(event.target.value)}
              autoFocus
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="task-due">{tSafe("customers.tasks.fields.dueOn", "Due on")}</Label>
            <DateField id="task-due" value={dueOn} onChange={setDueOn} disabled={saving} />
          </div>
          {canAssign ? (
            <div className="grid gap-1.5">
              <Label htmlFor="task-assignee">{tSafe("customers.tasks.fields.assignedTo", "Given to")}</Label>
              <Select value={assignedTo} onValueChange={setAssignedTo} disabled={saving || people.length === 0}>
                <SelectTrigger id="task-assignee" className="w-full" data-testid="task-assignee">
                  <SelectValue placeholder={tSafe("customers.tasks.fields.assignedToPlaceholder", "Choose someone")} />
                </SelectTrigger>
                <SelectContent>
                  {people.map((person) => (
                    <SelectItem key={person.id} value={person.id}>
                      {person.isSelf ? tSafe("customers.tasks.fields.me", "{name} (me)", { name: person.name }) : person.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-muted-foreground text-xs">
                {tSafe("customers.tasks.fields.assignedToHint", "Only people who see customers and work at the customer's branch can take it.")}
              </p>
            </div>
          ) : null}
          <div className="grid gap-1.5">
            <Label htmlFor="task-note">{tSafe("customers.tasks.fields.note", "Note (optional)")}</Label>
            <Textarea id="task-note" value={note} maxLength={TASK_NOTE_MAX} rows={3} onChange={(event) => setNote(event.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
              {tSafe("common.cancel", "Cancel")}
            </Button>
            <Button type="submit" disabled={saving || !title.trim() || !dueOn} data-testid="new-task-save">
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {tSafe("customers.tasks.new.save", "Add follow-up")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
