import * as React from "react";

import { EmptyState } from "@/components/common/empty-state";
import { FeatureSwitchCard, type FeatureSwitchCardProps } from "@/components/common/feature-switch-card";
import { PageHeader } from "@/components/common/page-header";
import { Lock } from "@/components/icons/i/lock";
import { cn } from "@/lib/utils";

type CardWords = Pick<
  FeatureSwitchCardProps,
  "title" | "description" | "onLabel" | "offLabel" | "benefitsTitle" | "benefits" | "note" | "turnOn"
>;

export interface ModuleOffStateProps extends CardWords {
  /** The page's own title, drawn as the header so the page keeps its place in the shell. */
  pageTitle: React.ReactNode;
  className?: string;
}

/**
 * A page whose module is switched off (back-office plan B7): the page header and a `FeatureSwitchCard` in neutral
 * colour with up to three "what you get" lines and "Turn on …" (a link to where it is switched on). It renders inside
 * the shell like any page, never as a 404 or a blank error. Build from `einvoicing-off`'s pattern: nothing is read.
 * Someone who may not switch it on gets the same page with `turnOn` left out and `note` saying who can.
 */
function ModuleOffState({ pageTitle, className, ...card }: ModuleOffStateProps) {
  return (
    <div data-slot="module-off" className={cn("space-y-6", className)}>
      <PageHeader title={pageTitle} />
      <FeatureSwitchCard {...card} />
    </div>
  );
}

export interface ModuleLockedStateProps {
  /** "Country packs come with the Business plan". */
  title: React.ReactNode;
  /** One line on what the feature does. */
  description?: React.ReactNode;
  /** "See plans": a link button. */
  seePlans: React.ReactNode;
  className?: string;
}

/**
 * A feature the plan does not include (back-office plan B7): an inline panel with a lock icon and "See plans", in the
 * place the feature would be. Never a modal over an error, and never two messages for one cause.
 */
function ModuleLockedState({ title, description, seePlans, className }: ModuleLockedStateProps) {
  return (
    <div data-slot="module-locked" className={className}>
      <EmptyState kind="forbidden" icon={<Lock />} title={title} description={description} primary={seePlans} />
    </div>
  );
}

export { ModuleLockedState, ModuleOffState };
