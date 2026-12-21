# Posify — Point of Sale ERP

Posify is a self-hosted point-of-sale and back-office system for one business
with many branches and registers. You install it on your own server, with your
own PostgreSQL database. It is built with **Next.js 16**, **React 19**,
**TypeScript**, **PostgreSQL** with **Drizzle ORM**, and **Tailwind CSS**.

**New in 1.1:** business types. The install wizard asks what kind of business
this is (17 types, from general retail and grocery to restaurant, hotel, clinic
and gym) and sets Posify up for that trade. Restaurants get floors and tables,
orders at the table and a kitchen display. There is also a new look. See the
[changelog](CHANGELOG.md).

This guide covers installing, configuring and running Posify. The other guides
are listed under [Documentation](#documentation).

---

## Contents

1. [What Posify does](#what-posify-does)
2. [Requirements](#requirements)
3. [Install](#install)
4. [Environment variables](#environment-variables)
5. [Scripts](#scripts)
6. [Background jobs](#background-jobs)
7. [Hardware](#hardware)
8. [Deployment](#deployment)
9. [Troubleshooting](#troubleshooting)
10. [Documentation](#documentation)
11. [For contributors](#for-contributors)
12. [Credits](#credits)
13. [License](#license)

---

## What Posify does

- **Business types.** The install wizard asks what kind of business this is
  and sets up its categories, units, roles, menus and features to match:
  General retail, Grocery or supermarket, Pharmacy, Fashion and apparel,
  Electronics and mobile, Restaurant, Café, Quick service, Wholesale and
  distribution, Salon & Spa, Clinic, Digital goods, Hardware and building
  supplies, Gym or club, Hotel or guest house, Laundry and dry cleaning, and
  Auto parts. The type is chosen once and cannot be changed later. See the
  [changelog](CHANGELOG.md) for what each one adds.
- **One business, many branches.** Each branch has its own registers, stock
  and staff. Reports can show one branch or all of them.
- **Point of sale, online and offline.** The till keeps selling when the
  internet drops and sends the queued sales when it comes back. Cash, card and
  other tenders, deposits, credit sales, returns, voids, holds, cash in/out,
  and register opening and closing (X and Z reports). See
  [docs/OFFLINE.md](docs/OFFLINE.md).
- **Sales** — every sale, return and receipt in the back office. Receipts by
  print, email or text message.
- **Quotations** — written price offers before a sale, printed, as a
  pro-forma invoice or by email, turned into a sale at the till or in the back
  office (off until switched on). See [docs/QUOTATIONS.md](docs/QUOTATIONS.md).
- **Products** — categories, brands, units, variants, barcodes, labels, and
  CSV import and export.
- **Inventory** — stock per branch with a moving average cost. Adjustments,
  transfers between branches, stock counts, a full movement history, low-stock
  lists and an opening stock import. See [docs/INVENTORY.md](docs/INVENTORY.md).
- **Purchasing** — purchase orders, goods receipts, supplier bills, supplier
  payments and purchase returns.
- **Customers and suppliers** — balances, statements, credit limits, opening
  dues, CSV export, and CSV import of customers.
- **CRM and marketing** — each customer's SMS and email consent with its
  history, customer segments built from rules, one-off campaigns by SMS or
  email with their results, automations (birthday, "we miss you", thank-you
  after a first purchase, tier-up), and coupon codes taken at the till.
  Messages go out through your own SMS and email. See
  [docs/MARKETING.md](docs/MARKETING.md).
- **Loyalty points, store credit and gift cards** — earned and spent at the
  till. See [docs/LOYALTY_GIFT_CARDS.md](docs/LOYALTY_GIFT_CARDS.md).
- **Double-entry accounting** — every sale, purchase, payment and stock change
  posts a journal. Chart of accounts, manual journals, expenses (including
  repeating ones), cash and bank accounts, profit and loss, balance sheet, cash
  book, receivables and payables aging, and a books check. See
  [docs/FINANCE.md](docs/FINANCE.md).
- **Tax** — tax rates and groups, prices with or without tax, exemptions, and
  a tax report by month and rate.
- **Staff, roles and permissions** — sixteen built-in roles (Administrator,
  Manager, Cashier, Accountant, Stock Keeper, Purchaser, Supervisor, Read-only,
  External Accountant, HR Manager, HR Officer, Payroll Officer, Team Lead,
  Waiter, Kitchen and Rider), your own roles, staff limited to their branches
  and registers, two-factor sign-in, and an activity log.
- **HR** (switched on in Settings → HR) — employees with or without a login,
  a time clock at the till with a PIN, the roster, leave and holidays, and pay
  runs with payslips, a bank file and journals in the books. See
  [docs/HR.md](docs/HR.md).
- **Reports** — sales, profit, stock, purchasing, loyalty and gift cards, and
  HR (attendance, leave, payroll), with CSV and PDF export.
- **Notifications** — an in-app bell, email, text messages through your own
  Twilio account, and browser push for staff once the server has a push key
  pair (see [Browser push](#browser-push-optional)). Settings → Notifications
  decides who hears of what.
- **18 languages** — English, Bengali, Arabic (right-to-left), Spanish,
  French, German, Turkish, Hindi, Dutch, Chinese (Simplified), Japanese, Zulu,
  Xhosa, Afrikaans, Swahili, Hausa, Yoruba and Igbo.
- **Light and dark themes**, and an installable app: Chrome and Edge offer
  "Install app" once the business has a favicon or logo (Settings →
  Branding); Safari installs from its Share menu.

---

## Requirements

### 1. PostgreSQL 16 or newer

Posify keeps everything in one PostgreSQL database: version **16 or newer**.
It is tested on PostgreSQL 17. It needs no extensions, and one server is
enough.

- **Your own server**: install PostgreSQL, then create a user and an empty
  database that the user owns:

  ```bash
  sudo -u postgres psql -c "CREATE ROLE posify LOGIN PASSWORD 'a-strong-password'"
  sudo -u postgres createdb --owner=posify posify
  ```

- **A managed database** (Neon, Supabase, AWS RDS, DigitalOcean and others):
  create a database there and use the connection string it gives you.

The connection string goes into `DATABASE_URL`:

```
DATABASE_URL=postgresql://posify:a-strong-password@127.0.0.1:5432/posify
```

Posify creates its own tables with `pnpm db:migrate` (step 3 of
[Install](#install)). Linux, macOS, Windows and Docker set-ups are in
[docs/DATABASE_COMMANDS.md](docs/DATABASE_COMMANDS.md#the-database-postgresql).

### 2. Node.js and pnpm

| Tool | Version | Notes |
| --- | --- | --- |
| **Node.js** | 24.11.0 or newer; **26 (LTS) recommended** | `engines` in `package.json`. Node 24 is supported until April 2028 and Node 26 until April 2029. `.nvmrc` names 26, which the CI build and the Docker image use. Node 22 is no longer supported. |
| **pnpm** | 10.24.0 | Run `corepack enable` once; it then uses the version pinned in `package.json`. |

### 3. Chromium (optional, for PDFs)

PDF exports of reports and statements, and the PDF copy attached to emailed
receipts, are printed by a headless Chrome or Chromium on the server. Without
one, CSV exports still work, the PDF button says PDF is unavailable, and
receipt emails go out without the PDF. Details and package names:
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#pdf-exports-chromium-and-fonts).

### 4. A server

- Building Posify (`pnpm build`) needs several GB of RAM. On a small server,
  set `BUILD_MAX_CPUS=2`, or build in CI and run the prebuilt image (see
  [Deployment](#deployment)).
- In production, run it behind a reverse proxy with HTTPS. Browsers only allow
  the offline till over HTTPS (or on `localhost`).
- An S3-compatible bucket for product images, logos and documents (Cloudflare
  R2, AWS S3, DigitalOcean Spaces or MinIO). You can add it after installing.
- An SMTP account for password resets, receipts and notifications.

---

## Install

### 1. Unpack and install dependencies

Unzip the download into a new folder, open a terminal there, and run:

```bash
corepack enable
pnpm install --frozen-lockfile
```

### 2. Create `.env`

```bash
cp .env.example .env
```

On Windows (PowerShell):

```powershell
Copy-Item .env.example .env
```

Then open `.env` and fill in at least these:

| Variable | What to put |
| --- | --- |
| `DATABASE_URL` | Your PostgreSQL connection string (see [Requirements](#1-postgresql-16-or-newer)). |
| `BETTER_AUTH_SECRET` | A random value of 32+ characters. |
| `BETTER_AUTH_URL` | The address people open Posify on, e.g. `https://pos.example.com`. |
| `NEXT_PUBLIC_APP_URL` | The same address. It is built into the app: rebuild after changing it. |
| `INSTALL_TOKEN` | A random value of 32+ characters. The install wizard asks for it. |
| `CRON_SECRET` | A random value of 16+ characters (32 hex is better) for the background jobs. |

To make random values:

```bash
openssl rand -base64 48   # BETTER_AUTH_SECRET
openssl rand -hex 32      # INSTALL_TOKEN, CRON_SECRET
```

No `openssl` (for example on Windows)? Node works everywhere:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

`.env.example` ships the SMTP and storage lines commented out. Uncomment and
fill them in, or set mail and storage up later in Settings. **Never uncomment
them with the example values** (`smtp.example.com`, `your-bucket-name`, …):
Posify treats any value there as a real setting.

The full list is under [Environment variables](#environment-variables).

### 3. Create the tables

```bash
pnpm db:migrate
```

It creates every table in the empty database named by `DATABASE_URL`; its
first line names the database and server it reached. Afterwards
`pnpm db:migrate --list` ends with "… applied, 0 pending." Posify never
creates or changes tables by itself, so run this once now and again after
every upgrade ([docs/UPGRADE.md](docs/UPGRADE.md)). Running it twice is
harmless: the second run says "The database is up to date. Nothing to
apply."

### 4. Build and start

```bash
pnpm build
pnpm start
```

The app listens on port 3000. Use another port with `PORT=3001 pnpm start`
(PowerShell: `$env:PORT = "3001"; pnpm start`).

To try Posify without a production build, `pnpm dev` starts a development
server instead. The offline till only works in a production build.

### 5. Run the install wizard

Open the address you set in `NEXT_PUBLIC_APP_URL`. Until the business is set
up, every page sends you to the install wizard. Its steps:

1. **System check.** The wizard checks Node.js (24.11 or newer), the database
   (it must reach PostgreSQL and read Posify's tables, so step 3 must have
   run), `BETTER_AUTH_SECRET`, `INSTALL_TOKEN` and the application URL.
   The first four must pass: fix them in `.env`, restart the app and press
   "Check again". The application URL check only warns, but sign-in fails
   until it passes. Then enter the **installation token** — the
   `INSTALL_TOKEN` value from `.env`. It proves that whoever runs the wizard
   owns the server. Posify 1.1 asks for no purchase code.
2. **About your business.** Business name, business email (printed on
   receipts and used as the sender; leave it blank to use your own email
   address), default language, currency, time zone, and whether prices include
   tax. Reports, receipts and the register's day follow this time zone.
3. **Business type.** What kind of business this is (see
   [What Posify does](#what-posify-does)). It sets up the categories, units,
   roles, menus and features to start with. **It cannot be changed later.**
4. **Owner account.** Your name, email and password. This account holds every
   permission and cannot be removed or suspended by anyone else. Staff are
   added later under Team.
5. **Where media is stored.** Pick Cloudflare R2, AWS S3, DigitalOcean Spaces
   or MinIO, paste the bucket's keys and press "Test connection". Or tick "Set
   storage up later" and add it under Settings → Storage. Uploads are off until
   storage is set. If `.env` already holds storage keys, the wizard says so
   and you can skip this step.
6. **Ready to install.** Check the summary. "Add sample data" (on by default)
   adds a sample catalogue, suppliers and customers to try the till with. It
   adds no stock, no sales, no tax settings and no extra sign-ins. Untick it
   to start empty. Press **Install**.

Installing creates the business, your owner account, a "Main Branch" with one
register ("Counter 1"), the default units, the system accounts of the chart of
accounts and the first expense categories. Then sign in. From then on the
wizard is closed for good: its address answers "not found".

### 6. After installing

- **Set up the background jobs** — see [Background jobs](#background-jobs).
  Emails and texts that fail their first try are only retried by them.
- **Email** — Settings → Email, or the `SMTP_*` variables.
- **Text messages** (optional) — Settings → SMS. Text messages go out only
  after SMS is switched on and one test message has been sent from
  Settings → SMS.
- **Tax** — a new business charges no tax until you add rates and groups under
  Settings → Tax.
- **Opening balances** — moving from another system? See
  [docs/FINANCE.md](docs/FINANCE.md).
- **Hardware** — see [Hardware](#hardware).

### If you are locked out

`pnpm create-admin` restores an owner account from the command line, for
example when the password of your owner account is lost:

```bash
pnpm create-admin you@example.com "a-new-password"
```

It puts the account on the Administrator role, makes it the business's owner
if no other active owner exists, sets the password and ends the account's open
sessions. The password must pass the same rules as one set in the app
(Settings → Security, no common passwords); leave it out and a strong one is
generated and printed once. Lost the authenticator app and the backup codes as well? Add
`--reset-2fa` to turn two-step verification off. More in
[docs/DATABASE_COMMANDS.md](docs/DATABASE_COMMANDS.md#owner-account-recovery-pnpm-create-admin).

---

## Environment variables

Every variable in `.env.example`, grouped as in that file.

**Two sources for credentials.** SMTP, SMS and storage can be set in `.env`
or in Settings. A value saved in Settings always wins. The `.env` variable is
a fallback for each field, so a server can start from `.env` and you can
change single fields in Settings later.

### Database

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `DATABASE_URL` | **Yes** | — | The PostgreSQL connection string, `postgresql://user:password@host:5432/database`. The app, `pnpm db:migrate` and every database script read it. A managed database gives you one; most want `?sslmode=require` at its end. Percent-encode `@ : / # %` in the password. |
| `DATABASE_POOL_MAX` | No | `10` (`3` on Vercel or AWS Lambda) | Connections one app instance may hold open. It caps how much the instance does at once. With several instances, keep instances × pool size under PostgreSQL's `max_connections` (100 by default), with room for `pnpm db:migrate` and your own sessions. |
| `DATABASE_DEBUG` | No | off | `true` logs every SQL statement and its parameters. Development only — never in production. |
| `RATE_LIMIT_STORE` | No | the database | Where API rate-limit counters live. Unset, they are in the database and shared by every app instance. `memory` only if you run exactly one instance. |
| `TRUSTED_PROXIES` | No | — | Extra proxies whose `X-Forwarded-For` is believed when finding a visitor's IP address (rate limits, the sign-in lockout and the maintenance allow-list use it). A proxy on the same machine or private network (nginx, Caddy, Traefik, Docker) is trusted already, and Cloudflare needs nothing. Set it when another CDN or a load balancer forwards from a public address: comma-separated IPs and CIDR ranges (`cloudflare` stands for its ranges). |

### Authentication

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `BETTER_AUTH_SECRET` | **Yes** | — | Signs sessions. 32+ random characters. In production, sign-in refuses to work while it is empty, a known placeholder or too short, and the install wizard will not continue. |
| `BETTER_AUTH_URL` | **Yes** | `NEXT_PUBLIC_APP_URL` | The public address of the app, e.g. `https://pos.example.com`. Links in emails are built from it. It must match the address people open. |

### App

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_APP_URL` | **Yes** | `http://localhost:3000` | The public address of the app. Built into the app by `pnpm build`: **rebuild after changing it.** |

### Installer

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `INSTALL_TOKEN` | **Yes, for a new business** | — | 32+ random characters. The wizard asks for it to prove you own the server. Not used once the business is installed. |
| `LICENSE_SERVER_URL` | No | — | Not used in 1.1: the install asks for no purchase code. Only matters if the purchase-code check is switched on (`LICENSE_CHECK_ENABLED` in `lib/install/license.ts`); then it is where the wizard checks the code. `.env.example` ships it commented out. |
| `ENVATO_ITEM_ID` | No | — | Not used in 1.1, like `LICENSE_SERVER_URL`. With the check switched on, it names Posify's CodeCanyon item to the license server. `.env.example` ships it commented out. |

### Scheduled jobs

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `CRON_SECRET` | **Yes, for the jobs** | — | Your scheduler sends it as `Authorization: Bearer <CRON_SECRET>`. 16+ random characters. The placeholder from `.env.example`, or a shorter value, is refused and every job call answers 401. |

### Demo mode

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `DEMO_MODE` | No | off | `true` turns the site into a public demo: deletes, settings saves and profile changes are refused, and the sign-in page shows the demo accounts. **Never set it on a real business.** |

### Owner account (fallbacks for `pnpm create-admin`)

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `ADMIN_NAME` | No | the part of the email before `@` | The name for a new account when you give none. `.env.example` sets `Owner`. |
| `ADMIN_PASSWORD` | No | — | The password when you give none on the command line. It must pass the app's password rules (Settings → Security, no common passwords), and `change-me` or a demo password is refused. Unset, a new account gets a random password, printed once. `.env.example` ships it commented out; delete it from `.env` once used. |

### Email (SMTP)

Needed for password resets, emailed receipts and notifications. Settings →
Email overrides these.

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `SMTP_HOST` | Yes, for email | `smtp.gmail.com` | Your SMTP server. |
| `SMTP_PORT` | Yes, for email | `587` | `587` uses STARTTLS, `465` uses TLS. |
| `SMTP_USER` | Yes, for email | — | SMTP user name. |
| `SMTP_PASS` | Yes, for email | — | SMTP password. |
| `SMTP_FROM` | Yes, for email | — | The sender, e.g. `"Your Business <no-reply@example.com>"`. |

### SMS through Twilio (optional)

These only supply credentials. SMS stays off until you switch it on in
Settings → SMS and send one test message from there.

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `TWILIO_ACCOUNT_SID` | For SMS | — | Your Twilio account SID (`AC…`). |
| `TWILIO_AUTH_TOKEN` | For SMS | — | Your Twilio auth token. |
| `TWILIO_MESSAGING_SERVICE_SID` | One of these two | — | A Twilio Messaging Service (`MG…`). Preferred when you have one. |
| `TWILIO_FROM_NUMBER` | One of these two | — | A Twilio number in international form (`+15551234567`) or a sender ID. |

### Object storage (optional)

Product images, logos and documents live in an S3-compatible bucket. You can
also set this in the wizard or in Settings → Storage, which win over these.

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `STORAGE_ACCESS_KEY_ID` | For uploads | — | The bucket's access key ID. |
| `STORAGE_SECRET_ACCESS_KEY` | For uploads | — | The bucket's secret key. |
| `STORAGE_ACCOUNT_ID` | Cloudflare R2 | — | Your R2 account ID. |
| `STORAGE_ENDPOINT` | MinIO | — | Your server's S3 API URL. Leave blank for AWS S3. |
| `STORAGE_REGION` | AWS S3 | — | e.g. `us-east-1` for S3; `auto` for R2 (as `.env.example` sets it). |
| `STORAGE_BUCKET` | For uploads | — | The bucket name. |
| `STORAGE_PUBLIC_URL` | No | — | The public base URL (or CDN) uploaded files are served from. |
| `STORAGE_PRIVATE_BUCKET` | No | `STORAGE_BUCKET` | A second bucket, with no public access, for private files (expense receipts, journal attachments). They are only handed out through short-lived signed links. Same keys and endpoint as the main bucket. Unset, they are kept in the main bucket, where anyone holding a file's address can open it if that bucket is public. |

### QZ Tray (optional)

For printing receipts straight to a printer, opening the cash drawer and
sending labels to a thermal printer. How to make the pair and set up each
till: [docs/HARDWARE.md](docs/HARDWARE.md#4-qz-tray).

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `QZ_TRAY_CERTIFICATE` | For QZ Tray | — | The certificate each till's QZ Tray trusts. PEM text on one line, `\n` for each line break. |
| `QZ_TRAY_PRIVATE_KEY` | For QZ Tray | — | The key that signs the till's print jobs, in the same form. Keep it secret. |

Unset, receipts print through the browser's dialog and the drawer stays shut.

### Browser push (optional)

Lets each member of staff turn on browser notifications from the bell. Make
the key pair once, on any machine with the app's dependencies installed:

```bash
pnpm exec web-push generate-vapid-keys
```

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `WEB_PUSH_PUBLIC_KEY` | For push | — | The public half of the pair. The browser receives it when someone turns push on. |
| `WEB_PUSH_PRIVATE_KEY` | For push | — | The private half. Keep it secret. |
| `WEB_PUSH_SUBJECT` | No | `NEXT_PUBLIC_APP_URL` | A `mailto:` or `https:` address the push services can reach you at. |
| `NEXT_PUBLIC_WEB_PUSH_PUBLIC_KEY` | No | — | The same public key under the name the Docker workflow passes to the build ([docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)). Read only when `WEB_PUSH_PUBLIC_KEY` is empty. |

Unset, the bell says push is not configured; the bell, email and text messages
work as before. Restart the app after setting them.

### Build and cache

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `BUILD_MAX_CPUS` | No | one per core | Caps the workers `pnpm build` starts. Set `2` when you build on the server that runs the app, or on any host with 8 GB RAM or less. |
| `BUILD_SOURCE_MAPS` | No | off | `true` adds server-side source maps to the build. |
| `PAGE_CACHE_MEMORY_MB` | No | `50` | Memory, in MB, for pages and data the app keeps ready. `0` keeps none. Read when the app starts. |
| `IMAGE_CACHE_DISK_MB` | No | `1024` | Disk, in MB, for optimized images (`.next/cache/images`). |
| `IMAGE_FETCH_TIMEOUT_S` | No | `20` | Seconds the image optimizer waits for storage to send an image before it gives up ("upstream image response timed out"). Read when the app starts. |

### Not in `.env.example`

| Variable | Required | Default | What it does |
| --- | --- | --- | --- |
| `CHROME_PATH` | No | the usual install paths | The Chrome or Chromium that prints PDFs. Set it when yours is not in a standard place. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#pdf-exports-chromium-and-fonts). |
| `NEXT_PUBLIC_DEMO_MODE` | No | off | The same switch as `DEMO_MODE`: either one turns demo mode on. **Never set it on a real business.** |
| `NEXT_PUBLIC_APP_NAME` | No | a generic name | The sender name in emails and texts while the business has no name in Settings → General. |
| `NEXT_PUBLIC_SUPPORT_EMAIL` | No | — | An address the "no access" page offers for help. |
| `CLOUDFLARE_R2_PUBLIC_URL` | No | — | An older name for a public bucket URL: images from it are allowed like `STORAGE_PUBLIC_URL`'s. |
| `AUTH_SECRET`, `NEXTAUTH_SECRET` | No | — | Older names read only when `BETTER_AUTH_SECRET` is empty. Set `BETTER_AUTH_SECRET` instead. |

---

## Scripts

Run each with `pnpm <script>` from the app's folder. The database scripts read
`DATABASE_URL` from `.env`.

### Running the app

| Script | What it does |
| --- | --- |
| `pnpm dev` | Development server on http://localhost:3000. No offline till. |
| `pnpm build` | Production build. It also repairs the build's preload lists (see `check:chunks`). |
| `pnpm start` | Production server, port 3000. |

### Database and maintenance

Details for each: [docs/DATABASE_COMMANDS.md](docs/DATABASE_COMMANDS.md).

| Script | What it does |
| --- | --- |
| `pnpm db:migrate` | Creates and updates Posify's tables: applies every migration the database lacks, in one transaction. `--list` and `--dry-run` write nothing. Run it on a new install and after every upgrade ([docs/UPGRADE.md](docs/UPGRADE.md)). |
| `pnpm create-admin <email> [password] [name] [--reset-2fa]` | Creates or restores an owner account. |
| `pnpm accounting:reconcile` | Checks the books against the documents and posts any journal that is missing. `--dry-run` writes nothing. |
| `pnpm db:seed` | A small demo business with three demo sign-ins, for trying Posify out. Refuses a database the wizard has set up, and refuses to run with `NODE_ENV=production` unless `DEMO_MODE=true`. **Not for a live business.** |
| `pnpm db:seed --template=demo` | The full demo business with 30 days of trading. Wants an empty database. |
| `pnpm db:seed:audit` | Checks a demo database: the books balance and the stock adds up. Reads only. |
| `pnpm db:reset` | **Deletes every record** in Posify's tables, and keeps the tables. Never on a live business. |

### For people who change the code

| Script | What it does |
| --- | --- |
| `pnpm typecheck` | The type check. `pnpm build` skips it on purpose, so run this before you ship a change. |
| `pnpm lint` | ESLint, errors only. |
| `pnpm test` | Unit tests (Vitest). |
| `pnpm check:i18n` | Every language file has every key of `locales/en.json`, with the same arguments. |
| `pnpm check:chunks` | After a build: every script a page preloads exists. |
| `pnpm check:build-db` | Builds with the database address pointed at a counter: the build must make no database connection. |
| `pnpm dev:license` | A stand-in license server for development only, needed only when the purchase-code check is switched on (`LICENSE_CHECK_ENABLED` in `lib/install/license.ts`, off in 1.1). Point `LICENSE_SERVER_URL` at `http://127.0.0.1:4100/api/license/activate`. Never on a live server. |
| `pnpm dev:sync-roles` | Development only: gives the preset roles of a database made earlier the keys their presets gained since (reports only; `--apply` writes, `--only gift_cards.` narrows). |

`pnpm source:record` and `pnpm source:verify` maintain the file records in
`src-map/`. You do not need them to run Posify.

---

## Background jobs

Posify runs its background work when a scheduler calls these URLs. Use the
server's crontab, your container platform's cron, or any hosted cron service.
Each call must send the `CRON_SECRET` from your `.env`:

```
Authorization: Bearer <CRON_SECRET>
```

| Job | Schedule | What it does |
| --- | --- | --- |
| `/api/cron/email-deliveries` | every 5 minutes | Retries queued email and text messages. |
| `/api/cron/store-credit` | every 15 minutes | Expires store credit past its date and gives back abandoned till holds. |
| `/api/cron/recurring-expenses` | hourly, at :10 | Records the copies repeating expenses owe, each on the day it fell due. |
| `/api/cron/notification-digests` | hourly, at :05 | Sends the day's digests (low stock, late orders, bills due, customers' dues, expiring store credit). |
| `/api/cron/register-watch` | hourly, at :20 | Reports registers still open past Settings → Notifications "Registers closed by". |
| `/api/cron/housekeeping` | daily, 03:40 | Deletes old delivery logs, spent request keys, expired rate-limit counters and old notifications. Never a business document. |
| `/api/cron/accounting-reconcile` | daily, 02:15 | Posts any journal a document is missing, rebuilds the balance caches, and tells the accountants when the books need a look. |
| `/api/cron/accounting-recoveries` | every 15 minutes | Posts the journals that failed to post as soon as each is due to be tried again (Books check → Postings waiting). |
| `/api/cron/gift-card-expiry` | daily, 04:00 | Reminds holders of gift cards that expire soon, and, when Settings → Gift cards books breakage, takes what expired cards still hold into income. |
| `/api/cron/staff-access` | hourly, :25 | Warns the people who manage a staff member a few days before their access end date, and logs the end and signs them out once it passes. |
| `/api/cron/hr-attendance` | hourly, :30 | Marks time entries nobody clocked out of as "clock out missing" and tells the managers; once a day, the offline entries still to confirm. |
| `/api/cron/hr-leave` | daily, 02:50 | Gives the year's and month's leave ahead of time, and carries leave over or expires it at the end of a leave year. |
| `/api/cron/hr-notices` | hourly, :35 | Sends the HR digests, such as employee documents about to expire, once the business's clock reaches Settings → Notifications "Daily digests from". |
| `/api/cron/hr-housekeeping` | daily, 03:55 | Erases the private details of people who left longer ago than Settings → HR says, when it says to. |
| `/api/cron/marketing-send` | every minute | Starts the campaigns whose time has come and sends the next batch of each (100 a channel), outside the quiet hours and within the daily SMS limit of Settings → Marketing. Sends nothing on a demo. |
| `/api/cron/report-schedules` | hourly, at :00 | Emails due scheduled reports as each recipient, with their own report permission and branch scope. |
| `/api/cron/port-jobs` | every 5 minutes | Runs the business type's scheduled work: appointment reminders, restaurant orders for later, service job and installment checks, digital deliveries, memberships, gym visits, asset maintenance, and the hotel's night audit. A job for a module the shop does not use finds nothing to do. |

The four `hr-` jobs do nothing while Settings → HR is off ([docs/HR.md](docs/HR.md#14-background-jobs)).

A crontab for all of them (replace `YOUR-DOMAIN` and the secret):

```
CRON_SECRET=paste-the-value-from-your-.env
*/5 * * * *   curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/email-deliveries > /dev/null
*/15 * * * *  curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/store-credit > /dev/null
10 * * * *    curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/recurring-expenses > /dev/null
5 * * * *     curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/notification-digests > /dev/null
20 * * * *    curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/register-watch > /dev/null
40 3 * * *    curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/housekeeping > /dev/null
15 2 * * *    curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/accounting-reconcile > /dev/null
*/15 * * * *  curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/accounting-recoveries > /dev/null
0 4 * * *     curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/gift-card-expiry > /dev/null
25 * * * *    curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/staff-access > /dev/null
30 * * * *    curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/hr-attendance > /dev/null
50 2 * * *    curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/hr-leave > /dev/null
35 * * * *    curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/hr-notices > /dev/null
55 3 * * *    curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/hr-housekeeping > /dev/null
* * * * *     curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/marketing-send > /dev/null
0 * * * *     curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/report-schedules > /dev/null
*/5 * * * *   curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/port-jobs > /dev/null
```

Settings → Maintenance → Background jobs shows the same lines with your real
address, ready to copy, and when each job last ran.

- The daily digests and reminders are called every hour on purpose. They go
  out once the business's own clock reaches Settings → Notifications "Daily
  digests from", whatever time zone the server keeps.
- `marketing-send` is called every minute so that "Send now" and a
  campaign's scheduled time are kept. A run with nothing to send reads a
  little and returns. Without this job a scheduled campaign never starts and
  a large one stops after its first batch; receipts, reminders and the
  automatic messages (birthday and the rest) do not depend on it. See
  [docs/MARKETING.md](docs/MARKETING.md).
- **Calling a job twice is harmless.**
- A job that stops running is shown on the dashboard and in the bell to
  whoever has the permission to manage maintenance.
- Crontab treats `%` as a special character. A hex secret
  (`openssl rand -hex 32`) has none.

Test one job by hand:

```bash
curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-DOMAIN/api/cron/housekeeping
```

```powershell
Invoke-RestMethod -Uri https://YOUR-DOMAIN/api/cron/housekeeping -Headers @{ Authorization = "Bearer $env:CRON_SECRET" }
```

A right secret answers `{"success":true,…}`. A missing or wrong one answers
401. On Windows, create one Task Scheduler task per job that runs `curl.exe`
with the same arguments.

---

## Hardware

Posify works with barcode scanners (including the device's camera), receipt
printers, label printers and a cash drawer opened through the receipt printer.
Receipts print through the browser's print dialog, or straight to a printer
through QZ Tray on the till's computer; the cash drawer needs QZ Tray. How to
set each up is in [docs/HARDWARE.md](docs/HARDWARE.md).

---

## Deployment

There are two ways to run Posify in production, both covered in
[docs/DEPLOYMENT.md](docs/DEPLOYMENT.md):

- **A prebuilt Docker image.** GitHub Actions builds the app and pushes an
  image (`.github/workflows/deploy-image.yml`, `deploy/Dockerfile`). Your
  server only pulls and runs it, so it never needs the memory a build takes.
- **A plain Node server.** `pnpm build && pnpm start` under systemd or pm2,
  behind nginx or Caddy with HTTPS. On a small server, set `BUILD_MAX_CPUS=2`
  for the build.

Either way: run `pnpm db:migrate` before the first start and after every
upgrade, `NEXT_PUBLIC_APP_URL` is built into the app (rebuild after changing
it), set up the [background jobs](#background-jobs), and add Chromium if you
want PDFs.

---

## Troubleshooting

| You see | Do this |
| --- | --- |
| "Please define the DATABASE_URL environment variable inside .env" | Put `DATABASE_URL` in `.env`, then restart. See [Requirements](#1-postgresql-16-or-newer). |
| The wizard's database check is red | Its line names the cause: `DATABASE_URL` not set, a server that did not answer, a refused user or password, a database that does not exist, no tables yet, or a user that may not read them. Fix that one, then press **Check again**. If it gives no cause, check `DATABASE_URL` (user, password, host, port, database name), that PostgreSQL accepts connections from this server, and that `pnpm db:migrate` ran against that same database. |
| `relation "…" does not exist` in the log | The tables are missing, or older than the code. Run `pnpm db:migrate`. |
| A database command (`db:seed`, `create-admin`, `accounting:reconcile`, …) says to run `pnpm db:migrate` first | The database `DATABASE_URL` names has none of Posify's tables yet, or not all of them. Run `pnpm db:migrate`, then the command again. |
| `password authentication failed for user "…"` | The user or password in `DATABASE_URL` is wrong, or the password holds a character that must be percent-encoded (`@ : / # %`). |
| `permission denied for schema public` from `pnpm db:migrate` | The user in `DATABASE_URL` must own the database: `ALTER DATABASE posify OWNER TO posify;`, run as the `postgres` user. |
| `pnpm db:migrate` says the database has a migration this code does not know | The database was migrated by a newer or different build of Posify. Run that build, or restore the backup you took before upgrading. |
| "INSTALL_TOKEN is not set…" or "…characters. Use at least 32" | Put a 32+ character value in `INSTALL_TOKEN`, then restart the app. |
| "That installation token does not match…" | Paste the exact `INSTALL_TOKEN` value from the server's `.env`. |
| "NEXT_PUBLIC_APP_URL is …, but this installer is open on …" | Make `NEXT_PUBLIC_APP_URL` and `BETTER_AUTH_URL` the address you open, then **rebuild** and restart. |
| "BETTER_AUTH_SECRET is …" | Set a unique random value of 32+ characters, then restart. |
| Background jobs answer 401 | `CRON_SECRET` is missing, still the placeholder, shorter than 16 characters, or the scheduler sends a different value. |
| "PDF export needs Chrome or Chromium on the server" | Install Chromium and fonts; see [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#pdf-exports-chromium-and-fonts). CSV works without it. |

---

## Documentation

- [docs/UPGRADE.md](docs/UPGRADE.md) — upgrading an installed business to a
  newer release, and the migrations.
- [docs/DATABASE_COMMANDS.md](docs/DATABASE_COMMANDS.md) — setting up
  PostgreSQL, the tables, seeding, reset, `create-admin`, the books check,
  backups.
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — the prebuilt Docker image, a Node
  server behind a reverse proxy, PDFs, memory.
- [docs/HARDWARE.md](docs/HARDWARE.md) — scanners, receipt and label printers,
  QZ Tray, the cash drawer.
- [docs/FINANCE.md](docs/FINANCE.md) — accounting, tax, statements and the
  books check.
- [docs/INVENTORY.md](docs/INVENTORY.md) — stock per branch, costs,
  adjustments, transfers, counts and the opening stock import.
- [docs/LOYALTY_GIFT_CARDS.md](docs/LOYALTY_GIFT_CARDS.md) — loyalty points,
  store credit and gift cards.
- [docs/HR.md](docs/HR.md) — employees, the time clock, the roster, leave,
  pay runs and payslips.
- [docs/MARKETING.md](docs/MARKETING.md) — consent, templates, segments,
  campaigns, automations and coupons.
- [docs/QUOTATIONS.md](docs/QUOTATIONS.md) — quotations, pro-forma invoices and
  turning them into sales.
- [docs/KIOSK.md](docs/KIOSK.md) — the self-service kiosk: orders built on a
  paired device and paid at the counter.
- [docs/hotel-port/cron.md](docs/hotel-port/cron.md) — the hotel's night audit
  and the scheduled job it needs.
- [docs/OFFLINE.md](docs/OFFLINE.md) — selling while the internet is down.

---

## For contributors

For anyone who changes Posify's code.

### Project structure

```
app/[locale]/(auth)      sign-in (with two-factor), forgot/reset password
app/[locale]/install     the install wizard
app/[locale]/(app)       the dashboard: every page goes through requirePermission
app/api                  route handlers, every one through withApi
app/api/cron             the background jobs (listed in config/cron.config.ts)
lib/                     services by domain; the root holds infrastructure only
lib/pg/schema            the tables (Drizzle), one file per domain
lib/pg/relations         relations v2: one defineRelationsPart() per domain
lib/pg/migrations        the reviewed SQL that pnpm db:migrate applies
components/              UI (components/ui is the shadcn kit), layout, screens
config/                  permissions catalogue, i18n locales, branding, cron jobs
locales/*.json           18 locale files with identical key sets
scripts/                 migrate, seed, reset, reconcile, i18n and build checks
deploy/Dockerfile        runtime image for a CI-prebuilt app
tests/                   Vitest suites
```

### Gates

`pnpm build` skips the type check on purpose (`next.config.ts`), so run these
before you ship a change:

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm check:i18n
```

- Low on memory for the type check:
  `NODE_OPTIONS=--max-old-space-size=8192 ./node_modules/.bin/tsc --noEmit -p tsconfig.check.json`.
- Database-backed test suites (`*.pg.test.ts`) run only through
  `pnpm test:pg [files…]`, against a PostgreSQL test database named by
  `POSIFY_PG_TEST_URL`, never by `DATABASE_URL` or `.env`. Before each file
  it empties that whole database and applies the migrations, so it refuses
  any host but `127.0.0.1` and any database whose name does not end in
  `_test`. No files runs them all, one at a time; `--bail` stops at the first
  failing file.

  ```bash
  POSIFY_PG_TEST_URL=postgresql://posify:…@127.0.0.1:5432/posify_test pnpm test:pg
  ```

  PowerShell: `$env:POSIFY_PG_TEST_URL = "postgresql://…"; pnpm test:pg`.
- `pnpm test:e2e:gift-cards` drives a browser through the till (sell a gift
  card, look it up, pay part of a sale with it, return the sale) against a
  dev server on the same test database (`POSIFY_PG_TEST_URL`, emptied and
  demo-seeded first). It needs a Chromium build
  (`npx playwright-core install chromium`) or Edge, and skips without one.
- After `pnpm build`, `pnpm check:chunks` confirms every preloaded chunk
  exists. `pnpm check:build-db` proves the build makes no database connection.

`.github/workflows/ci.yml` runs the same gates on every pull request: type
check, lint, tests, locale files, the `src-map/` records, a build without a
database, and the preloaded chunks. Against a PostgreSQL 17 service it also
runs `pnpm db:migrate` twice (the second run must find nothing to apply),
`drizzle-kit check`, a check that the schema and the migrations agree, and
every `*.pg.test.ts` suite.

### Changing the tables

The tables are defined in TypeScript under `lib/pg/schema`. A change reaches
a database only as a reviewed SQL migration:

1. Change the schema in `lib/pg/schema`, and its relations in
   `lib/pg/relations` with `r.one` and `r.many`. Never use Drizzle's old
   per-table `relations()`.
2. `pnpm exec drizzle-kit generate --name=what_changed` writes a new folder
   under `lib/pg/migrations` with its `migration.sql`. For SQL drizzle-kit
   cannot write (a trigger, a function), `--custom` makes an empty one to
   fill by hand.
3. **Read every line of `migration.sql` before you commit it.** Look for a
   `DROP` you did not mean; a renamed column written as drop-and-add, which
   loses its data (write `RENAME` by hand); a new `NOT NULL` column with no
   default on a table that has rows; a `numeric` column not made with the
   helpers in `lib/pg/columns.ts` (`money()` 19,4; `qty()` 20,6; `cost()`
   21,6 for money per unit; `rate()` 9,4); and how long a new index or
   constraint locks a big table. You may edit the SQL before committing. The committed
   file is final.
4. Never edit a migration that was released. Fix a mistake with a new one.
5. `drizzle-kit push` (the schema straight into a database, with no file)
   only against a throwaway database on your own machine. A business's
   database gets the committed migrations through `pnpm db:migrate`, and
   nothing else. The app never changes tables when it starts.

`drizzle-orm` and `drizzle-kit` are pinned to the same 1.0 release
candidate. Upgrade both together, in a change of their own, after reading the
changelog, and follow that version's documentation rather than older
tutorials.

### Translations

Posify ships 18 languages in `locales/*.json`, and `pnpm check:i18n` (a CI
gate) holds them to one rule: **every file has exactly the keys of
`locales/en.json`, every key is used by the code, and every key the code
names exists.**

- **Add a string in all 18 files at once.** Put the English in `en.json` and
  a translation in each of the other 17. A key missing from a file fails the
  check; so does an extra key a file kept after English dropped it.
- **Keep the arguments and tags.** A translation must keep every
  `{placeholder}`, every `select`/`plural` branch name and every rich-text tag
  of the English, and must parse as ICU.
- **No unused keys.** When code stops using a key, the check fails until the
  key is gone from all 18 files: `node scripts/i18n/unused-keys.mjs` lists
  them, `node scripts/i18n/unused-keys.mjs --remove` deletes them in place
  (order, indentation and line endings kept).
- **No key the code names without English.** A key passed to a translator
  (`t("a.b")`, `tSafe("a.b", "Fallback")`) or kept in a table for later
  (`labelKey: "a.b"`, `descKey`, `titleKey`, …) must be in `en.json`.
  Otherwise English readers see the fallback and everybody else sees English
  (or the raw key) in that spot — the check is what makes that visible.
- **A key built at runtime** (`` t(`status.${value}`) ``) counts every key
  under its static prefix. When a key is assembled some other way, say so
  next to the code: `// i18n-keys: a.b.c, a.b.d` or `// i18n-prefix: a.b.`.
- **Dates and numbers** come from the formatter in the page's language
  (`useLocale()`, next-intl's formatters), never from the runtime's default.
- **Right-to-left.** Arabic sets `dir="rtl"`. Prefer the logical classes
  (`ms-`, `me-`, `ps-`, `pe-`, `start-`, `end-`, `text-start`, `text-end`)
  over `ml-`/`mr-`/`left-`/`right-` in new code, so a screen mirrors without
  extra rules.

---

## Credits

Posify ships these fonts and icons, each under its own license:

| What | Used for | License | License text |
| --- | --- | --- | --- |
| [Inter](https://github.com/rsms/inter) | The app's text and invoice templates | SIL Open Font License 1.1 | `app/fonts/OFL-Inter.txt`, `public/fonts/inter/OFL.txt`, `public/fonts/templates/OFL-inter.txt` |
| [Geist Mono](https://github.com/vercel/geist-font) | Figures and codes in fixed-width type | SIL Open Font License 1.1 | `app/fonts/OFL-GeistMono.txt` |
| [Noto Sans Bengali](https://github.com/notofonts/bengali) | Bengali text in invoice templates | SIL Open Font License 1.1 | `public/fonts/templates/OFL-noto-sans-bengali.txt` |
| [Noto Serif Bengali](https://github.com/notofonts/bengali) | Bengali text in invoice templates | SIL Open Font License 1.1 | `public/fonts/templates/OFL-noto-serif-bengali.txt` |
| [Tabler Icons](https://tabler.io/icons) glyph data, copied into the icon modules | Icons throughout the app | MIT | `components/icons/i/` and `components/icons/filled/` (each file names its glyph) |

The npm packages `pnpm install` adds are under permissive licenses (MIT,
Apache-2.0, ISC, BSD, 0BSD, MIT-0; the browser data in `caniuse-lite` is
CC-BY-4.0), with two exceptions:

- **`qz-tray`** (silent printing and the cash drawer) is LGPL-2.1.
- **`sharp`** is Apache-2.0, but the prebuilt **libvips** binaries it
  installs (`@img/sharp-libvips-*`) are LGPL-3.0-or-later.

Both are used unchanged, as separate packages. `pnpm licenses list --prod`
lists every package with its license.

---

## License

Commercial, sold on CodeCanyon. What you may do with Posify is set by the
Envato Market license you bought (Regular or Extended; see
https://codecanyon.net/licenses/standard). Posify 1.1 asks for no purchase
code when you install it.
