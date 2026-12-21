/**
 * BT G Gym & Club (D-779): the gym page's tabs (`/gym/<section>`), readable by the server route and the page. Each belongs to
 * one type-only feature: members, plans, deposits and changes to `gym.members`; fitness to `gym.fitness`; guests, events,
 * committee and applications to `gym.club`.
 */
export const GYM_SECTIONS = ["members", "plans", "deposits", "changes", "fitness", "guests", "events", "committee", "applications"] as const;
export type GymSection = (typeof GYM_SECTIONS)[number];

export const GYM_SECTION_FEATURES: Readonly<Record<GymSection, string>> = {
  members: "gym.members",
  plans: "gym.members",
  deposits: "gym.members",
  changes: "gym.members",
  fitness: "gym.fitness",
  guests: "gym.club",
  events: "gym.club",
  committee: "gym.club",
  applications: "gym.club",
};
