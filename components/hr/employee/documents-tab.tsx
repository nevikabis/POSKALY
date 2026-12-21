"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ExternalLink } from "@/components/icons/i/external-link";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Upload } from "@/components/icons/i/upload";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { TableFrame } from "@/components/common/table-frame";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { formatDay } from "@/components/hr/employees/employee-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import {
  EMPLOYEE_DOCUMENT_ACCEPT,
  EMPLOYEE_DOCUMENT_LIMIT,
  EMPLOYEE_DOCUMENT_MAX_SIZE_MB,
  employeeDocumentUrl,
  employeeDocumentsUrl,
  type EmployeeDocumentView,
} from "@/lib/hr/employee-document-rules";
import { UPLOADED_DOCUMENT_KINDS, type EmployeeDocumentKind } from "@/lib/hr/hr-values";

const KIND_FALLBACK: Record<EmployeeDocumentKind, string> = {
  contract: "Contract",
  id: "ID document",
  certificate: "Certificate",
  other: "Other",
  letter: "Letter",
  training: "Training certificate",
  claim_receipt: "Expense receipt",
};

/** Sends one document; throws the server's own words when it is refused. */
async function uploadDocument(employeeId: string, file: File, meta: { kind: string; title: string; expiresOn: string }, fallback: string) {
  const body = new FormData();
  body.append("file", file);
  body.append("kind", meta.kind);
  body.append("title", meta.title);
  if (meta.expiresOn) body.append("expiresOn", meta.expiresOn);
  const response = await fetch(employeeDocumentsUrl(employeeId), { method: "POST", body });
  const json = (await response.json().catch(() => null)) as {
    success?: boolean;
    message?: string;
    errors?: Record<string, string[]>;
    data?: { document?: EmployeeDocumentView };
  } | null;
  const document = json?.data?.document;
  if (!response.ok || !json?.success || !document) throw new Error(Object.values(json?.errors ?? {})[0]?.[0] || json?.message || fallback);
  return document;
}

/**
 * An employee's documents (docs/HRM_PLAN.md P7): a contract, a copy of an ID,
 * a certificate. Private storage only, never the media library; "Open" goes
 * through the file's own route, which hands out a five-minute link. Seen with
 * `hr.view_private`; added and removed with `hr.manage_employees` too.
 */
export function EmployeeDocumentsTab({ employeeId, permissions }: EmployeeTabProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const { confirm } = useConfirmation();
  const canEdit = hasPermission(permissions, "hr.manage_employees") && hasPermission(permissions, "hr.view_private");
  const [documents, setDocuments] = useState<EmployeeDocumentView[] | null>(null);
  const [kind, setKind] = useState<EmployeeDocumentKind>("contract");
  const [title, setTitle] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  // i18n-prefix: hr.documents.kinds.
  const kindLabel = (value: EmployeeDocumentKind) => tSafe(`hr.documents.kinds.${value}`, KIND_FALLBACK[value]);

  const load = useCallback(async () => {
    try {
      setDocuments((await apiClient.get<{ documents: EmployeeDocumentView[] }>(employeeDocumentsUrl(employeeId))).documents);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.documents.loadFailed", "The documents could not be loaded")));
      setDocuments([]);
    }
  }, [employeeId, tSafe]);
  useEffect(() => {
    void load();
  }, [load]);

  const upload = async () => {
    if (!file) return;
    setBusy("upload");
    try {
      const added = await uploadDocument(employeeId, file, { kind, title: title.trim() || file.name, expiresOn }, tSafe("hr.documents.uploadFailed", "The document was not added"));
      setDocuments((current) => [...(current ?? []), added]);
      setTitle("");
      setExpiresOn("");
      setFile(null);
      if (picker.current) picker.current.value = "";
      toast.success(tSafe("hr.documents.added", "Added {title}", { title: added.title }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tSafe("hr.documents.uploadFailed", "The document was not added"));
    } finally {
      setBusy(null);
    }
  };

  const remove = async (document: EmployeeDocumentView) => {
    const sure = await confirm({
      title: tSafe("hr.documents.removeTitle", "Remove {title}?", { title: document.title }),
      description: tSafe("hr.documents.removeHint", "The file is deleted. The activity log keeps a note that it was there."),
      confirmText: tSafe("hr.documents.remove", "Remove"),
      cancelText: tSafe("common.cancel", "Cancel"),
      variant: "destructive",
    });
    if (!sure) return;
    setBusy(document.id);
    try {
      await apiClient.delete(employeeDocumentUrl(employeeId, document.id));
      setDocuments((current) => (current ?? []).filter((entry) => entry.id !== document.id));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.documents.removeFailed", "The document was not removed")));
    } finally {
      setBusy(null);
    }
  };

  const today = new Date().toISOString().slice(0, 10);
  const full = (documents?.length ?? 0) >= EMPLOYEE_DOCUMENT_LIMIT;

  return (
    <div className="space-y-4" data-testid="hr-employee-documents">
      {canEdit ? (
        <Card>
          <CardHeader>
            <CardTitle>{tSafe("hr.documents.addTitle", "Add a document")}</CardTitle>
            <CardDescription>
              {tSafe("hr.documents.addHint", "PDF, PNG, JPG or WebP, up to {size} MB; at most {limit} on a file. Kept privately, never in the media library.", {
                size: EMPLOYEE_DOCUMENT_MAX_SIZE_MB,
                limit: EMPLOYEE_DOCUMENT_LIMIT,
              })}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor="document-kind">{tSafe("hr.documents.kind", "Kind")}</Label>
              <Select value={kind} onValueChange={(value) => setKind(value as EmployeeDocumentKind)} disabled={busy !== null}>
                <SelectTrigger id="document-kind" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {UPLOADED_DOCUMENT_KINDS.map((value) => (
                    <SelectItem key={value} value={value}>
                      {kindLabel(value)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="document-title">{tSafe("hr.documents.titleField", "Title")}</Label>
              <Input
                id="document-title"
                value={title}
                maxLength={120}
                disabled={busy !== null}
                placeholder={tSafe("hr.documents.titlePlaceholder", "e.g. Employment contract 2026")}
                onChange={(event) => setTitle(event.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="document-expires">{tSafe("hr.documents.expiresOn", "Expires on (optional)")}</Label>
              <DateField id="document-expires" value={expiresOn} yearPicker endMonth={new Date(new Date().getFullYear() + 30, 11, 1)} disabled={busy !== null} onChange={setExpiresOn} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="document-file" required>{tSafe("hr.documents.file", "File")}</Label>
              <Input
                id="document-file"
                ref={picker}
                type="file"
                accept={EMPLOYEE_DOCUMENT_ACCEPT}
                disabled={busy !== null || full}
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              />
            </div>
            <div className="flex justify-end sm:col-span-2">
              <Button type="button" disabled={!file || busy !== null || full} onClick={() => void upload()}>
                {busy === "upload" ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Upload className="me-2 h-4 w-4" />}
                {tSafe("hr.documents.upload", "Add document")}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {documents === null ? (
        <p className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 className="h-4 w-4 animate-spin" />
        </p>
      ) : documents.length === 0 ? (
        <p className="text-muted-foreground py-8 text-center text-sm">{tSafe("hr.documents.empty", "No documents on this file.")}</p>
      ) : (
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("hr.documents.titleField", "Title")}</TableHead>
              <TableHead>{tSafe("hr.documents.kind", "Kind")}</TableHead>
              <TableHead>{tSafe("hr.documents.expires", "Expires")}</TableHead>
              <TableHead className="hidden md:table-cell">{tSafe("hr.documents.addedBy", "Added")}</TableHead>
              <TableHead className="w-[1%]" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {documents.map((document) => (
              <TableRow key={document.id}>
                <TableCell>
                  <p className="font-medium">{document.title}</p>
                  <p className="text-muted-foreground text-xs">
                    {document.fileName} · {Math.max(1, Math.round(document.size / 1024))} KB
                  </p>
                </TableCell>
                <TableCell>{kindLabel(document.kind)}</TableCell>
                <TableCell>
                  {document.expiresOn ? (
                    <span className="inline-flex items-center gap-2">
                      {formatDay(document.expiresOn, locale)}
                      {document.expiresOn < today ? <Badge variant="destructive">{tSafe("hr.documents.expired", "Expired")}</Badge> : null}
                    </span>
                  ) : (
                    "—"
                  )}
                </TableCell>
                <TableCell className="text-muted-foreground hidden text-sm md:table-cell">
                  {document.uploadedBy ?? "—"} · {formatDay(document.createdAt.slice(0, 10), locale)}
                </TableCell>
                <TableCell>
                  <div className="flex justify-end gap-1">
                    <Button asChild variant="ghost" size="icon" aria-label={tSafe("hr.documents.open", "Open")}>
                      <a href={employeeDocumentUrl(employeeId, document.id)} target="_blank" rel="noopener noreferrer">
                        <ExternalLink className="h-4 w-4" />
                      </a>
                    </Button>
                    {canEdit ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        disabled={busy !== null}
                        aria-label={tSafe("hr.documents.remove", "Remove")}
                        onClick={() => void remove(document)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    ) : null}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      )}
    </div>
  );
}
