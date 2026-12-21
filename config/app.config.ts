/**
 * Application constants that are neither branding (config/branding.config.ts)
 * nor a permission (config/permissions.config.ts). Runtime-free, like the rest
 * of `config/`, so client bundles can import it.
 */

/**
 * The states a staff account can be in. `suspended` is the admin's lock: the
 * account keeps its role and assignments, but every session read refuses it,
 * so suspending someone signs them out everywhere on their next request.
 */
export const USER_ACCOUNT_STATUS = {
  ACTIVE: "active",
  SUSPENDED: "suspended",
} as const;

export type UserAccountStatus =
  (typeof USER_ACCOUNT_STATUS)[keyof typeof USER_ACCOUNT_STATUS];

export const USER_ACCOUNT_STATUSES = Object.values(
  USER_ACCOUNT_STATUS,
) as UserAccountStatus[];

export function isUserAccountStatus(value: unknown): value is UserAccountStatus {
  return (
    typeof value === "string" &&
    (USER_ACCOUNT_STATUSES as readonly string[]).includes(value)
  );
}

export const appConfig = {
  pagination: {
    defaultLimit: 20,
    maxLimit: 100,
  },
  /** App-wide paths, locale-less: `localeHref` / `Link` add the prefix. */
  urls: {
    home: "/dashboard",
    login: "/login",
    forbidden: "/forbidden",
  },
} as const;
