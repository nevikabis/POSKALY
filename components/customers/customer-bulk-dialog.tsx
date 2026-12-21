"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SuggestInput } from "@/components/ui/suggest-input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { MAX_TAG_LENGTH } from "@/lib/parties/contact";
import type { CustomerGroupRow } from "@/lib/customers/customer-types";

export type CustomerBulkPrompt = "set_group" | "add_tag" | "remove_tag";

const NO_GROUP = "none";

/**
 * What a bulk change needs asked first (gap B): the group to move the
 * selected customers to (or No group), or the tag to add or take off.
 * `onApply` gets the group id (null: No group) or the tag.
 */
export function CustomerBulkDialog({
  prompt,
  count,
  groups,
  tags,
  onCancel,
  onApply,
}: {
  prompt: CustomerBulkPrompt | null;
  count: number;
  groups: CustomerGroupRow[];
  /** Tags in use, offered as suggestions (removing: the ones to pick from). */
  tags: string[];
  onCancel: () => void;
  onApply: (value: string | null) => Promise<void>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [groupId, setGroupId] = useState(NO_GROUP);
  const [tag, setTag] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!prompt) return;
    setGroupId(NO_GROUP);
    setTag("");
  }, [prompt]);

  const title =
    prompt === "set_group"
      ? tSafe("customers.bulk.groupTitle", "Change the group of {count} customers", { count })
      : prompt === "add_tag"
        ? tSafe("customers.bulk.addTagTitle", "Add a tag to {count} customers", { count })
        : tSafe("customers.bulk.removeTagTitle", "Remove a tag from {count} customers", { count });

  const apply = async () => {
    if (prompt !== "set_group" && !tag.trim()) return;
    setSaving(true);
    try {
      await onApply(prompt === "set_group" ? (groupId === NO_GROUP ? null : groupId) : tag.trim());
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={prompt !== null} onOpenChange={(next) => (next || saving ? null : onCancel())}>
      <DialogContent className="grid-cols-1" data-testid="customer-bulk-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {prompt === "add_tag"
              ? tSafe("customers.bulk.addTagHint", "Customers who already have it, or have 20 tags, are left as they are.")
              : prompt === "remove_tag"
                ? tSafe("customers.bulk.removeTagHint", "Taken off whatever its case.")
                : tSafe("customers.bulk.groupHint", "Pick No group to take them out of their group.")}
          </DialogDescription>
        </DialogHeader>
        {prompt === "set_group" ? (
          <div className="grid gap-1.5 py-2">
            <Label htmlFor="customer-bulk-group">{tSafe("customers.fields.group", "Group")}</Label>
            <Select value={groupId} onValueChange={setGroupId}>
              <SelectTrigger id="customer-bulk-group" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_GROUP}>{tSafe("customers.noGroup", "No group")}</SelectItem>
                {groups.map((group) => (
                  <SelectItem key={group.id} value={group.id}>
                    {group.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : prompt ? (
          <div className="grid gap-1.5 py-2">
            <Label htmlFor="customer-bulk-tag" required>{tSafe("customers.bulk.tag", "Tag")}</Label>
            <SuggestInput
              id="customer-bulk-tag"
              value={tag}
              maxLength={MAX_TAG_LENGTH}
              suggestions={tags}
              autoFocus
              onValueChange={setTag}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void apply();
                }
              }}
            />
          </div>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={onCancel}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={saving || (prompt !== "set_group" && !tag.trim())} onClick={() => void apply()}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {tSafe("customers.bulk.apply", "Apply")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
