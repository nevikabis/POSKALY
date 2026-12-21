"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useTranslations } from "next-intl";
import { Camera } from "@/components/icons/i/camera";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MediaUploader } from "@/components/ui/media-uploader";
import { toast } from "@/components/ui/toast-notification";
import { MAX_ROOM_PICTURES, pictureShows } from "@/lib/hotel/room-pictures";
import { uploadFile } from "@/lib/media-upload/direct-upload";

/**
 * POS-146: the pictures of a room type or a room, in the product form's uploader (upload, drop, paste, the media library;
 * drag to reorder, a tile opens to remove it or make it the cover), with the camera on a touch screen and a picture's address.
 * Loaded only when such a form opens.
 */
export function RoomPicturesField({ value, hint, onChange, onBusy }: { value: string[]; hint: string; onChange: (urls: string[]) => void; onBusy: (busy: boolean) => void }) {
  const t = useTranslations("roomPictures");
  const camera = useRef<HTMLInputElement>(null);
  const [shooting, setShooting] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [link, setLink] = useState("");
  const [refused, setRefused] = useState(false);
  // An upload ends after later changes: it adds to the list as it is then.
  const latest = useRef(value);
  useEffect(() => {
    latest.current = value;
  }, [value]);
  const put = (urls: string[]) => {
    latest.current = [...new Set(urls)].slice(0, MAX_ROOM_PICTURES);
    onChange(latest.current);
  };
  const full = value.length >= MAX_ROOM_PICTURES;
  const hidden = value.filter((url) => !pictureShows(url)).length;

  const shoot = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setShooting(true);
    onBusy(true);
    try {
      const uploaded = await uploadFile(file);
      put([...latest.current, uploaded.url]);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("uploadFailed"));
    } finally {
      setShooting(false);
      onBusy(uploading);
    }
  };

  const addLink = () => {
    const address = link.trim();
    if (!address) return;
    if (!pictureShows(address)) return setRefused(true);
    put([...latest.current, address]);
    setLink("");
    setRefused(false);
    setLinkOpen(false);
  };

  return (
    <div className="space-y-3" data-testid="room-pictures-field">
      <p className="text-small text-ink-2">{hint}</p>
      <MediaUploader
        value={value.map((url, position) => ({ _id: url, url, type: "image" as const, mimeType: "image/*", position }))}
        onChange={(items) => put([...items].sort((a, b) => (a.position ?? 0) - (b.position ?? 0)).map((item) => item.url))}
        onBusyChange={(busy) => {
          setUploading(busy);
          onBusy(busy || shooting);
        }}
        maxFiles={MAX_ROOM_PICTURES}
        acceptTypes={["image"]}
        allowMediaLibrary
        // The kit's line speaks of a product: the field's own hint says which picture is the cover.
        coverHint={false}
        mediaGridClassName="grid-cols-3 md:grid-cols-4"
        previewAspectRatio="4 / 3"
      />
      {hidden ? <p className="text-small text-status-warning-ink">{t("hidden", { count: hidden })}</p> : null}
      {full ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="secondary" size="lg" className="hidden pointer-coarse:inline-flex" loading={shooting} onClick={() => camera.current?.click()}>
            <Camera aria-hidden />
            {t("takePhoto")}
          </Button>
          <input ref={camera} type="file" accept="image/*" capture="environment" className="hidden" onChange={(event) => void shoot(event)} data-testid="room-pictures-camera" />
          {linkOpen ? null : <Button type="button" variant="quiet" size="sm" onClick={() => setLinkOpen(true)}>{t("addLink")}</Button>}
        </div>
      )}
      {linkOpen && !full ? (
        <div className="space-y-1.5">
          <Label htmlFor="room-picture-link">{t("linkLabel")}</Label>
          <div className="flex gap-2">
            <Input
              id="room-picture-link"
              type="url"
              inputMode="url"
              autoFocus
              value={link}
              aria-invalid={refused}
              onChange={(event) => {
                setLink(event.target.value);
                setRefused(false);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                addLink();
              }}
            />
            <Button type="button" variant="secondary" disabled={!link.trim()} onClick={addLink}>{t("add")}</Button>
          </div>
          {refused ? <p role="alert" className="text-small text-status-danger-ink">{t("linkBlocked")}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
