// Not real credentials. These accounts exist only on a database seeded as a
// demo (`pnpm db:seed`, refused on a production server unless DEMO_MODE=true);
// the install wizard, the staff form and `pnpm create-admin` refuse these
// passwords when they create or restore a real owner or staff account.

/**
 * Demo account credentials — the one source every seeded login is built from.
 *
 * The demo seed (`pnpm db:seed` with the demo snapshot) and the DEMO_MODE
 * quick-login card on the sign-in page both read this list, so changing an
 * email or password here changes it for both at once. Nothing else may
 * hard-code a demo login.
 */

interface DemoAccount {
  /** User document `name`. Brand-free: emails greet the recipient by it. */
  name: string;
  email: string;
  password: string;
  /** The system role preset the seed gives the account (config/permissions.config.ts). */
  roleSlug: string;
}

type DemoRole = "owner" | "manager" | "cashier";

export const DEMO_ACCOUNTS = {
  owner: {
    name: "Demo Owner",
    email: "owner@example.com",
    password: "Owner@123",
    roleSlug: "administrator",
  },
  manager: {
    name: "Demo Manager",
    email: "manager@example.com",
    password: "Manager@123",
    roleSlug: "manager",
  },
  cashier: {
    name: "Demo Cashier",
    email: "cashier@example.com",
    password: "Cashier@123",
    roleSlug: "cashier",
  },
} as const satisfies Record<DemoRole, DemoAccount>;

/**
 * Order the quick-login card lists the accounts in — most-privileged first,
 * which is the order a reviewer clicks through them.
 */
export const DEMO_LOGIN_ORDER = [
  "owner",
  "manager",
  "cashier",
] as const satisfies readonly DemoRole[];

/** Human label for each row of the quick-login card. */
export const DEMO_ROLE_LABELS = {
  owner: "Owner",
  manager: "Manager",
  cashier: "Cashier",
} as const satisfies Record<DemoRole, string>;
