"use client";

import { ArrowDown } from "@/components/icons/i/arrow-down";
import { ArrowUp } from "@/components/icons/i/arrow-up";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { useTranslations } from "next-intl";
import { SettingList, SettingSwitchItem } from "@/components/settings/fields/setting-row";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RESTAURANT_BOUNDS, type RestaurantSettings } from "@/lib/settings/sections/restaurant";

/**
 * CG-47 (D-500): Settings → Restaurant's service: whether the kitchen accepts a ticket before making it (the kitchen
 * display's new → accepted → preparing, off by default), and the courses a tab's items may be in (starter, main, dessert
 * by default, said in each screen's language, or the business's own words; empty: the till does not ask). Saved with the
 * section. "Late after" is the Kitchen card's (restaurant-settings-tab.tsx), which validates it on leaving the field.
 *
 * Posmic's card also holds the service periods waiters are given sections for and its own "Late after" field: waiters'
 * sections by period are not in this release (docs/port-v1.1/PLAN.md §2), and the Kitchen card already has the field.
 */
export function RestaurantServiceCard({ settings, updateField }: { settings: RestaurantSettings; updateField: (path: string, value: unknown) => void }) {
  const t = useTranslations("restaurant.settings.service");
  const tCourse = useTranslations("restaurant.courses");
  const courseShown = (name: string) => (tCourse.has(name) ? tCourse(name) : name);
  const setCourses = (next: string[]) => updateField("restaurant.courses", next);
  const moveCourse = (from: number, to: number) => {
    if (to < 0 || to >= settings.courses.length) return;
    const next = [...settings.courses];
    const [course] = next.splice(from, 1);
    next.splice(to, 0, course!);
    setCourses(next);
  };

  return (
    <Card data-restaurant-service="">
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("description")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <SettingList>
          <SettingSwitchItem
            title={t("kitchenAccept")}
            description={t("kitchenAcceptHint")}
            checked={settings.kitchenAccept}
            onCheckedChange={(value) => updateField("restaurant.kitchenAccept", value)}
          />
        </SettingList>

        <div className="space-y-2" data-restaurant-courses="">
          <Label>{t("courses")}</Label>
          <p className="text-sm text-muted-foreground">{t("coursesHint")}</p>
          {settings.courses.map((course, index) => (
            <div key={index} className="flex items-center gap-2" data-course-row={index + 1}>
              <span className="w-6 text-end text-sm tabular-nums text-muted-foreground">{index + 1}</span>
              <Input
                value={courseShown(course)}
                onChange={(event) => setCourses(settings.courses.map((each, at) => (at === index ? event.target.value : each)))}
                maxLength={RESTAURANT_BOUNDS.courses.name}
                className="h-9 max-w-xs"
                aria-label={t("courseName", { number: index + 1 })}
              />
              <IconButton label={t("moveUp")} disabled={index === 0} onClick={() => moveCourse(index, index - 1)} data-course-up="">
                <ArrowUp />
              </IconButton>
              <IconButton label={t("moveDown")} disabled={index === settings.courses.length - 1} onClick={() => moveCourse(index, index + 1)} data-course-down="">
                <ArrowDown />
              </IconButton>
              <IconButton variant="destructive-quiet" label={t("removeCourse")} onClick={() => setCourses(settings.courses.filter((_, at) => at !== index))}>
                <Trash2 />
              </IconButton>
            </div>
          ))}
          <Button type="button" size="sm" variant="secondary" disabled={settings.courses.length >= RESTAURANT_BOUNDS.courses.max} onClick={() => setCourses([...settings.courses, t("newCourse")])} data-course-add="">
            <Plus className="size-4" />
            {t("addCourse")}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
