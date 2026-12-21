"use client";

import { useTranslations } from "next-intl";
import { BookOpen } from "@/components/icons/i/book-open";
import { ExternalLink } from "@/components/icons/i/external-link";

import { Button } from "@/components/ui/button";
import {
  SetupGuide,
  SetupGuideCaution,
  SetupGuideSection,
  SetupGuideSteps,
} from "@/components/settings/setup-guide";
import { STORAGE_PROVIDER_LABELS } from "@/lib/storage/types";
import type { StorageProvider } from "@/components/settings/sections/storage/storage-provider-toggle";

/**
 * The account-setup checklist for the selected provider, plus the one thing a
 * store owner has to do that no form can do for them: move the media that is
 * already on disk.
 *
 * Local storage was retired in v1.5, so every install now has to reach an
 * object-storage provider before it can accept a single upload — and two of the
 * four (MinIO, DigitalOcean Spaces) are new enough that nobody has done them
 * before. The steps are here rather than only in `docs/STORAGE_SETUP.md`
 * because they are needed at exactly the moment the fields above are empty.
 */

/** A step, with an optional command or config fragment shown verbatim. */
interface GuideStep {
  key: string;
  fallback: string;
  code?: string;
}

/** Where the provider's own dashboard lives. MinIO has none — it is software. */
const CONSOLE: Record<
  StorageProvider,
  { url: string; key: string; fallback: string }
> = {
  cloudflare_r2: {
    url: "https://dash.cloudflare.com/?to=/:account/r2",
    key: "setup.console.cloudflare_r2",
    fallback: "Open the Cloudflare dashboard",
  },
  s3: {
    url: "https://s3.console.aws.amazon.com/s3/buckets",
    key: "setup.console.s3",
    fallback: "Open the AWS S3 console",
  },
  minio: {
    url: "https://min.io/docs/minio/container/index.html",
    key: "setup.console.minio",
    fallback: "Open the MinIO install guide",
  },
  digitalocean: {
    url: "https://cloud.digitalocean.com/spaces",
    key: "setup.console.digitalocean",
    fallback: "Open DigitalOcean Spaces",
  },
};

const SETUP: Record<
  StorageProvider,
  { steps: GuideStep[]; caution: { key: string; fallback: string } }
> = {
  cloudflare_r2: {
    steps: [
      {
        key: "setup.cloudflare_r2.bucket",
        fallback:
          "In the Cloudflare dashboard open R2 → Create bucket. Its name goes in Bucket Name above.",
      },
      {
        key: "setup.cloudflare_r2.token",
        fallback:
          "R2 → Manage R2 API Tokens → Create API token, permission Object Read & Write, scoped to that bucket. Copy both halves into Access Key ID and Secret Access Key — the secret is shown once.",
      },
      {
        key: "setup.cloudflare_r2.account",
        fallback:
          "Copy the 32-character Account ID from the R2 overview sidebar into R2 Account ID.",
      },
      {
        key: "setup.cloudflare_r2.public",
        fallback:
          "Bucket → Settings → Public access: enable the r2.dev subdomain or connect a custom domain, then paste that address into Public URL.",
      },
      {
        key: "setup.cloudflare_r2.test",
        fallback:
          "Press Test connection, then save. The test uploads a probe object and fetches it back over the public URL, so it fails if the step above was skipped.",
      },
    ],
    caution: {
      key: "setup.cloudflare_r2.caution",
      fallback:
        "Without a Public URL every product image returns 403 in the browser while the credentials still look correct — uploads fall back to the private R2 endpoint, which is never anonymously readable. A custom domain beats r2.dev: Cloudflare's CDN then answers cached requests without billing the bucket.",
    },
  },
  s3: {
    steps: [
      {
        key: "setup.s3.bucket",
        fallback:
          "Create a bucket in the S3 console and note its region — it has to match the region selected above.",
      },
      {
        key: "setup.s3.iam",
        fallback:
          "IAM → create a user with programmatic access and a policy granting these actions on that bucket:",
        code: "s3:PutObject, s3:GetObject, s3:DeleteObject, s3:ListBucket",
      },
      {
        key: "setup.s3.public",
        fallback:
          "Allow public reads with a bucket policy, or put CloudFront in front of the bucket, and paste the resulting address into Public URL.",
      },
      {
        key: "setup.s3.test",
        fallback:
          "Paste the access key pair above, press Test connection, then save.",
      },
    ],
    caution: {
      key: "setup.s3.caution",
      fallback:
        "New buckets have Block all public access switched on. Leave it on only if you serve through CloudFront — otherwise every image in the app returns 403.",
    },
  },
  minio: {
    steps: [
      {
        key: "setup.minio.run",
        fallback:
          "Run MinIO next to the app — Coolify and Dokploy both have a one-click template. Mount a volume at /data, or the next redeploy takes every uploaded file with it.",
        code: "volumes:\n  - minio-data:/data",
      },
      {
        key: "setup.minio.keys",
        fallback:
          "Open the MinIO console (port 9001 by default), create a bucket, then Access Keys → Create access key.",
      },
      {
        key: "setup.minio.public",
        fallback: "Let browsers read the bucket:",
        code: "mc anonymous set download myminio/<bucket>",
      },
      {
        key: "setup.minio.fields",
        fallback:
          "Endpoint URL is the API address (port 9000), not the console. Region can stay us-east-1 — MinIO ignores it. Public URL is where browsers reach the bucket.",
      },
      {
        key: "setup.minio.test",
        fallback: "Press Test connection, then save.",
      },
    ],
    caution: {
      key: "setup.minio.caution",
      fallback:
        "Serve MinIO over HTTPS on its own subdomain. Browsers block mixed content, so an http:// endpoint breaks every image on an HTTPS install.",
    },
  },
  digitalocean: {
    steps: [
      {
        key: "setup.digitalocean.space",
        fallback:
          "Spaces Object Storage → Create a Space. The datacenter you pick is the endpoint (nyc3, fra1, sgp1…), so choose one near your branches and select the same region above.",
      },
      {
        key: "setup.digitalocean.keys",
        fallback:
          "API → Spaces Keys → Generate New Key, and copy both halves into Access Key ID and Secret Access Key.",
      },
      {
        key: "setup.digitalocean.public",
        fallback:
          "Space → Settings → set File Listing to public, or enable the CDN.",
      },
      {
        key: "setup.digitalocean.test",
        fallback:
          "Leave Public URL blank to serve from the Space itself, or paste the CDN endpoint (…cdn.digitaloceanspaces.com) to serve from the edge. Then Test connection and save.",
      },
    ],
    caution: {
      key: "setup.digitalocean.caution",
      fallback:
        "The Space name is the Bucket Name above, and a Space cannot be moved between datacenters afterwards — its region is fixed when you create it.",
    },
  },
};

// The steps name their keys in the tables above, which the locale pruner
// cannot read as calls; keep the whole family.
// i18n-prefix: admin.settings.storage.setup.
export function StorageSetupGuide({
  provider,
  configured,
}: {
  provider: StorageProvider;
  /** Credentials are already on file, so the steps are reference, not work. */
  configured: boolean;
}) {
  const t = useTranslations("admin.settings.storage");
  // Long instructional copy is the first thing to lag behind in a locale, and
  // `t()` on a missing key renders the key path. Fall back to the English the
  // steps are authored in instead.
  const tr = (key: string, fallback: string, values?: Record<string, string>) => {
    if (t.has(key)) return t(key as never, values as never);
    if (!values) return fallback;
    return Object.entries(values).reduce(
      (text, [name, value]) => text.replaceAll(`{${name}}`, value),
      fallback,
    );
  };

  const setup = SETUP[provider];
  const consoleLink = CONSOLE[provider];
  const copyLabel = tr("setup.copy", "Copy");
  const copyFailed = tr("setup.copyFailed", "Unable to copy");

  // Open what is actually unfinished: the steps while the provider has no
  // credentials. Evaluated once per provider — retyping a key must not fold
  // the panel shut under the cursor, but switching provider starts the
  // question over.
  const defaultOpen = configured ? [] : ["setup"];

  const copy = { label: copyLabel, failed: copyFailed };
  const steps = (list: GuideStep[]) =>
    list.map((step) => ({
      key: step.key,
      text: tr(step.key, step.fallback),
      code: step.code,
    }));

  return (
    <SetupGuide
      key={provider}
      defaultOpen={defaultOpen}
      className="rounded-xl bg-muted/30 px-5"
    >
      <SetupGuideSection
        value="setup"
        icon={BookOpen}
        titleClassName="text-sm font-semibold"
        title={tr("setup.title", "{provider} setup guide", {
          provider: STORAGE_PROVIDER_LABELS[provider],
        })}
      >
        <SetupGuideSteps steps={steps(setup.steps)} copy={copy} />
        <SetupGuideCaution>{tr(setup.caution.key, setup.caution.fallback)}</SetupGuideCaution>
        <div className="flex flex-wrap items-center gap-3">
          <Button asChild type="button" variant="outline" size="sm">
            <a href={consoleLink.url} target="_blank" rel="noopener noreferrer">
              {tr(consoleLink.key, consoleLink.fallback)}
              <ExternalLink className="ml-2 size-3.5" />
            </a>
          </Button>
          <p className="text-xs text-muted-foreground">
            {tr("setup.docs", "Full walkthrough: docs/STORAGE_SETUP.md")}
          </p>
        </div>
      </SetupGuideSection>
    </SetupGuide>
  );
}
