import { notFound } from "next/navigation";
import { TemplateEditorScreen } from "@/components/invoice-templates/editor";
import { requirePermission } from "@/lib/access/page-guard";
import { mayChangeBusinessSettings } from "@/lib/access/scope";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { savedEditorSource } from "@/lib/invoice-templates/editor-pages";

/** A saved template in the editor (D-P08). `settings.receipt`; an unknown id is a 404. */
interface PageProps {
  params: Promise<{ locale: string; id: string }>;
}

export default async function EditInvoiceTemplatePage({ params }: PageProps) {
  const { locale, id } = await params;
  const session = await requirePermission(locale, "settings.receipt");
  const saved = await savedEditorSource(id);
  if (!saved) notFound();
  return (
    <TemplateEditorScreen
      source={saved.source}
      words={saved.words}
      presetOptions={saved.presetOptions}
      takenNames={saved.takenNames}
      demo={isDemoModeEnabled()}
      readOnly={!mayChangeBusinessSettings(session.user)}
    />
  );
}
