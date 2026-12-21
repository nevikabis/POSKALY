"use client";

import { IconTile } from "@/components/common/icon-tile";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { ShieldCheck } from "@/components/icons/i/shield-check";
import { UserRound } from "@/components/icons/i/user-round";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { ProfilePhotoPicker } from "./profile-photo-picker";

/** The person's own name, editable; their role and email shown beside it. */
export function ProfileNameCard({
  user,
  disabled,
  disabledMessage,
}: {
  user: { name: string; email: string; roleName: string; isOwner: boolean; image?: string | null; canUploadMedia?: boolean };
  disabled?: boolean;
  disabledMessage?: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const [name, setName] = useState(user.name);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      await apiClient.patch("/api/profile", { name: name.trim() });
      toast.success(tSafe("profile.nameSaved", "Your name is saved"));
      // The header and every page read the name from the session.
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("profile.nameFailed", "Your name was not saved")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-3">
          <IconTile icon={<UserRound />} size="sm" />
          <div className="min-w-0">
            <CardTitle className="text-lg">{user.name}</CardTitle>
            <CardDescription className="flex flex-wrap items-center gap-2">
              {user.email}
              {user.isOwner ? (
                <Badge variant="outline" className="gap-1">
                  <ShieldCheck className="h-3 w-3" />
                  {tSafe("team.owner", "Owner")}
                </Badge>
              ) : null}
              {user.roleName ? <Badge variant="secondary">{user.roleName}</Badge> : null}
            </CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <ProfilePhotoPicker name={user.name} image={user.image} canUploadMedia={user.canUploadMedia} disabled={disabled} />
        <div className="grid gap-1.5 sm:max-w-sm">
          <Label htmlFor="profile-name" required>{tSafe("team.fields.name", "Name")}</Label>
          <Input
            id="profile-name"
            value={name}
            maxLength={100}
            disabled={disabled}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        {disabled && disabledMessage ? <p className="text-muted-foreground text-sm">{disabledMessage}</p> : null}
        <div className="flex justify-end">
          <Button
            type="button"
            disabled={disabled || saving || !name.trim() || name.trim() === user.name}
            onClick={() => void save()}
          >
            {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {tSafe("common.save", "Save")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
