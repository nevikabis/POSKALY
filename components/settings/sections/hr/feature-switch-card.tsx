"use client";

import type { ReactNode } from "react";
import { SettingList, SettingSwitchItem } from "@/components/settings/fields/setting-row";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/** One switch of an HRM2 card: the settings path of its `enabled`, its words and its state. */
export interface HrFeatureSwitch {
  path: string;
  title: string;
  description: string;
  checked: boolean;
}

/**
 * The frame every HRM2 card of Settings → HR is built in (docs/HRM2_PLAN.md
 * §6.2, Q28): a title, what the feature does, its switch (or switches), and
 * under them the rules its tab adds, shown only while a switch is on. W0 made
 * each card with its switch alone; the tab that owns the card fills `children`.
 */
export function HrFeatureSwitchCard({
  testId,
  title,
  description,
  switches,
  updateField,
  children,
}: {
  testId: string;
  title: string;
  description: string;
  switches: readonly HrFeatureSwitch[];
  updateField: (path: string, value: unknown) => void;
  children?: ReactNode;
}): ReactNode {
  const anyOn = switches.some((entry) => entry.checked);
  return (
    <Card data-testid={testId}>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <SettingList>
          {switches.map((entry) => (
            <SettingSwitchItem
              key={entry.path}
              title={entry.title}
              description={entry.description}
              checked={entry.checked}
              onCheckedChange={(on) => updateField(entry.path, on)}
            />
          ))}
        </SettingList>
        {anyOn && children ? <div className="mt-4">{children}</div> : null}
      </CardContent>
    </Card>
  );
}
