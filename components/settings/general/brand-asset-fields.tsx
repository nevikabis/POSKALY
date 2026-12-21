"use client";

import { useTranslations } from "next-intl";
import type { Settings } from "@/components/settings/types";
import { BrandAssetCard } from "./brand-asset-card";
import type { PictureSpec } from "@/components/settings/sections/appearance/look/picture-crop";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { NativeSelect } from "@/components/ui/native-select";
import { LOGIN_SLIDE_SECONDS, MAX_LOGIN_SLIDES } from "@/lib/settings/login-slides";

/** The places a picture is cropped for: the logo's wide frame (400 × 120 is the size the pages are drawn for) and the icon's square. */
const LOGO_CROP: PictureSpec = { ratio: 10 / 3, minWidth: 200, maxWidth: 800, maxBytes: 5 * 1024 * 1024 };
const FAVICON_CROP: PictureSpec = { ratio: 1, minWidth: 64, maxWidth: 256, maxBytes: 1024 * 1024 };
/** The sign-in page's slide: the whole panel beside the form, drawn to cover it (1200 × 1500 fills it on a wide screen). */
const SLIDE_CROP: PictureSpec = { ratio: 4 / 5, minWidth: 600, maxWidth: 1600, maxBytes: 5 * 1024 * 1024 };

/**
 * The three brand assets, as Settings → Appearance edits them. Their size
 * and format rules are enforced here, not only printed.
 *
 * Each may be an SVG (RC-4, Posmic POS-056): the picture's address is then
 * the PNG the server drew from it, which every receipt, email, PDF and app
 * icon reads, and `<asset>VectorUrl` the sanitized SVG beside it, which the
 * pages draw. Any other picture clears the vector.
 */
export function BrandAssetFields(props: {
  general: Settings["general"] | undefined;
  updateNestedField: (path: string, value: unknown) => void;
}) {
  const t = useTranslations("admin.settings.brandAssets");
  const general = props.general;
  const setAsset = (field: "logoUrl" | "darkModeLogoUrl" | "faviconUrl", vectorField: "logoVectorUrl" | "darkModeLogoVectorUrl" | "faviconVectorUrl") =>
    (value: string, vectorUrl?: string) => {
      props.updateNestedField(`general.${field}`, value);
      props.updateNestedField(`general.${vectorField}`, vectorUrl ?? "");
    };
  // The slides are kept as a list with no gaps: a slot cleared moves the ones after it up.
  const slides = (general?.loginSlides ?? []).filter(Boolean);
  // Every slide, and one open slot after them for the next (none past the settings row's bound).
  const slots = Array.from({ length: Math.min(slides.length + 1, MAX_LOGIN_SLIDES) }, (_, index) => index);
  const setSlide = (index: number) => (value: string) => {
    const next = [...slides];
    if (value) next[index] = value;
    else next.splice(index, 1);
    props.updateNestedField("general.loginSlides", next.filter(Boolean));
  };

  return (
    <>
      {/* As many columns as fit, none narrower than 12 rem: beside a sidebar the page is narrow, and three fixed columns overflowed. */}
      <div className="grid gap-6 [grid-template-columns:repeat(auto-fit,minmax(12rem,1fr))]">
        <BrandAssetCard
          label={t("lightLogo.label")}
          value={general?.logoUrl ?? ""}
          onChange={setAsset("logoUrl", "logoVectorUrl")}
          alt={t("lightLogo.alt")}
          uploadText={t("lightLogo.upload")}
          replaceText={t("lightLogo.replace")}
          maxSizeMB={5}
          formats={["png", "jpg", "jpeg", "svg", "webp"]}
          recommended="400x120px"
          vectorShape="logo"
          crop={{ spec: LOGO_CROP, place: t("lightLogo.label"), name: "logo" }}
        />
        <BrandAssetCard
          label={t("darkLogo.label")}
          value={general?.darkModeLogoUrl ?? ""}
          onChange={setAsset("darkModeLogoUrl", "darkModeLogoVectorUrl")}
          alt={t("darkLogo.alt")}
          uploadText={t("darkLogo.upload")}
          replaceText={t("darkLogo.replace")}
          maxSizeMB={5}
          formats={["png", "jpg", "jpeg", "svg", "webp"]}
          recommended="400x120px"
          vectorShape="logo"
          darkPreview
          crop={{ spec: LOGO_CROP, place: t("darkLogo.label"), name: "logo-dark" }}
        />
        <BrandAssetCard
          label={t("favicon.label")}
          value={general?.faviconUrl ?? ""}
          onChange={setAsset("faviconUrl", "faviconVectorUrl")}
          alt={t("favicon.alt")}
          uploadText={t("favicon.upload")}
          replaceText={t("favicon.replace")}
          maxSizeMB={1}
          formats={["png", "ico", "svg", "jpg", "jpeg", "webp"]}
          recommended="32x32px"
          vectorShape="square"
          crop={{ spec: FAVICON_CROP, place: t("favicon.label"), name: "favicon" }}
        />
      </div>

      <div className="mt-8 space-y-1">
        <h3 className="text-sm font-semibold text-foreground">{t("loginSlides.title")}</h3>
        <p className="text-sm text-muted-foreground">{t("loginSlides.description")}</p>
      </div>
      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="login-slide-seconds">{t("loginSlides.seconds")}</Label>
          <NumberInput
            id="login-slide-seconds"
            inputMode="numeric"
            min={LOGIN_SLIDE_SECONDS.min}
            max={LOGIN_SLIDE_SECONDS.max}
            whenEmpty={LOGIN_SLIDE_SECONDS.default}
            normalize={Math.round}
            value={general?.loginSlideSeconds ?? LOGIN_SLIDE_SECONDS.default}
            onValueChange={(value) => props.updateNestedField("general.loginSlideSeconds", value ?? LOGIN_SLIDE_SECONDS.default)}
          />
          <p className="text-caption text-muted-foreground">{t("loginSlides.secondsHint", { min: LOGIN_SLIDE_SECONDS.min, max: LOGIN_SLIDE_SECONDS.max })}</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="login-slide-transition">{t("loginSlides.transition")}</Label>
          <NativeSelect
            id="login-slide-transition"
            className="w-full"
            value={general?.loginSlideTransition ?? "slide"}
            onChange={(event) => props.updateNestedField("general.loginSlideTransition", event.target.value)}
          >
            <option value="slide">{t("loginSlides.transitionSlide")}</option>
            <option value="fade">{t("loginSlides.transitionFade")}</option>
          </NativeSelect>
        </div>
      </div>
      <div className="mt-6 grid gap-6 [grid-template-columns:repeat(auto-fit,minmax(12rem,1fr))]">
        {/* One slot past the last slide is open, so the next upload lands after the others. */}
        {slots.map((index) => (
          <BrandAssetCard
            key={index}
            label={t("loginSlides.label", { number: index + 1 })}
            value={slides[index] ?? ""}
            onChange={setSlide(index)}
            alt={t("loginSlides.label", { number: index + 1 })}
            uploadText={t("loginSlides.upload")}
            replaceText={t("loginSlides.replace")}
            maxSizeMB={5}
            formats={["png", "jpg", "jpeg", "webp"]}
            recommended="1200x1500px"
            crop={{ spec: SLIDE_CROP, place: t("loginSlides.label", { number: index + 1 }), name: `login-slide-${index + 1}` }}
          />
        ))}
      </div>
    </>
  );
}
