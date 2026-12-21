import { notFound } from "next/navigation";
import { TemplateEditorScreen } from "@/components/invoice-templates/editor";
import { requirePermission } from "@/lib/access/page-guard";
import { mayChangeBusinessSettings } from "@/lib/access/scope";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { draftEditorSource } from "@/lib/invoice-templates/editor-pages";

/**
 * A new template, unsaved until its first Save (D-P08): `?category=` receipt
 * | invoice, `?preset=` a preset of that category, `?lang=` its language.
 * `settings.receipt`; outside the settings layout.
 */
interface PageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

export default async function NewInvoiceTemplatePage({ params, searchParams }: PageProps) {
  const { locale } = await params;
  const session = await requirePermission(locale, "settings.receipt");
  const draft = await draftEditorSource({ locale, search: await searchParams });
  if (!draft) notFound();
  return (
    <TemplateEditorScreen
      source={draft.source}
      words={draft.words}
      presetOptions={draft.presetOptions}
      takenNames={draft.takenNames}
      demo={isDemoModeEnabled()}
      readOnly={!mayChangeBusinessSettings(session.user)}
    />
  );
}
