import "server-only";

import { notFound, redirect } from "next/navigation";
import { getLocale } from "next-intl/server";
import { localeHref } from "@/lib/i18n/locale-routing";
import { BUSINESS_TYPES, hasFeature, sharedFeatureSwitch, typeFeatures } from "./index";

/** Show the business-type message for a feature the shop's type does not offer. */
export async function requireFeaturePage(key: string): Promise<void> {
  if (await hasFeature(key)) return;
  if (!sharedFeatureSwitch(key) && BUSINESS_TYPES.some((type) => typeFeatures(type).includes(key))) {
    redirect(await localeHref(await getLocale(), "/forbidden?cause=type"));
  }
  notFound();
}
