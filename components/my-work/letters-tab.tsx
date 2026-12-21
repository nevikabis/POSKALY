"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { LetterList } from "@/components/hr/employee/letter-ui";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { LetterView } from "@/lib/hr/letters";

/**
 * My work → Letters: the letters the person was given (docs/HRM2_PLAN.md
 * §4.12, Q30), newest first, each opened as its PDF or printed. Found by
 * their session, never by an id sent.
 */
export function MyLettersTab(): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const [letters, setLetters] = useState<LetterView[] | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const { letters: list } = await apiClient.get<{ letters: LetterView[] }>("/api/my-work/letters");
        setLetters(list);
      } catch (error) {
        toast.error(describeApiError(error, tSafe("hr.letters.loadFailed", "The letters could not be loaded")));
        setLetters([]);
      }
    })();
  }, [tSafe]);

  return (
    <Card data-testid="my-work-letters">
      <CardHeader>
        <CardTitle>{tSafe("hr.letters.myTitle", "My letters")}</CardTitle>
        <CardDescription>{tSafe("hr.letters.myDescription", "Letters the business gave you: appointment, confirmation, certificates and more.")}</CardDescription>
      </CardHeader>
      <CardContent>
        <LetterList letters={letters} base="/api/my-work/letters" testId="my-letter-list" />
      </CardContent>
    </Card>
  );
}
