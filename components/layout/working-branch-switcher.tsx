"use client";

import { useTranslations } from "next-intl";
import { Store } from "@/components/icons/i/store";
import { NativeSelect } from "@/components/ui/native-select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import { WORKING_BRANCH_COOKIE, WORKING_BRANCH_MAX_AGE } from "@/lib/access/working-branch-cookie";

/**
 * G7 (branch scope audit): the header's working branch, for someone who
 * works at more than one. Picking one opens every list at it; "All my
 * branches" shows them together again. The lists check the pick against the
 * person's branches (lib/access/working-branch.ts): it never shows more. B8: the box is at least 160px wide, so "All branches"
 * and a branch's name are read in full (the audit found them cut), and the first option says what it shows.
 */
export function WorkingBranchSwitcher({ branches, current }: { branches: Array<{ id: string; name: string }>; current: string | null }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const pathname = usePathname();

  const pick = (value: string) => {
    try {
      document.cookie = value
        ? `${WORKING_BRANCH_COOKIE}=${value}; path=/; max-age=${WORKING_BRANCH_MAX_AGE}; samesite=lax`
        : `${WORKING_BRANCH_COOKIE}=; path=/; max-age=0; samesite=lax`;
    } catch {
      return;
    }
    // This page again without its branch (and back to its first page): it opens at the new pick.
    const search = new URLSearchParams(window.location.search);
    search.delete("location");
    search.delete("locationId");
    search.delete("page");
    const query = search.toString();
    router.replace(query ? `${pathname}?${query}` : pathname);
    router.refresh();
  };

  return (
    <label className="hidden items-center gap-1.5 md:flex" title={tSafe("workingBranch.hint", "The branch the lists open at")}>
      <Store className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="sr-only">{tSafe("workingBranch.label", "Working at")}</span>
      <NativeSelect
        size="sm"
        // py-0: the small select's height leaves no room for the default padding (the text was clipped).
        className="min-w-40 max-w-56 truncate py-0"
        value={current ?? ""}
        data-testid="working-branch"
        onChange={(event) => pick(event.target.value)}
      >
        <option value="">{tSafe("workingBranch.all", "All my branches")}</option>
        {branches.map((branch) => (
          <option key={branch.id} value={branch.id}>
            {branch.name}
          </option>
        ))}
      </NativeSelect>
    </label>
  );
}
