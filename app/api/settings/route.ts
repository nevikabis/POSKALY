import * as z from "zod";
import { AuthorizationError, ValidationError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { createAuditContext } from "@/lib/audit";
import { withApi } from "@/lib/api/handler";
import { isPlainObject } from "@/lib/utils";
import { validateBody } from "@/lib/api/validate";
import {
  isSettingsSection,
  settingsSectionPermission,
  type SettingsSectionKey,
} from "@/lib/settings/section-registry";
import { readSettingsFor, saveSettingsSections } from "@/lib/settings/settings-save";
import { assertMayChangeBusinessSettings } from "@/lib/access/scope";
import { dropCateringAddon, mentionsBusinessType } from "@/lib/business-type/lock";

/**
 * The settings API: one document, written a section at a time.
 *
 * Every section goes through the registry's allow-list
 * (lib/settings/section-registry.ts), its own validator
 * (lib/settings/section-validation.ts), and the credential markers ("" keeps
 * a stored secret, null clears it). A section's permission is
 * `settings.<section>`; `appearance` rides with `general`.
 *
 * To add a section: the schema, the registry, a validator if its values
 * need checking beyond the settings schema, and the permission.
 */

export const GET = withApi({ auth: "user", permission: ["settings.*", "appointments.view", "appointments.settings"] }, async ({ session }) => {
  return successResponse(await readSettingsFor(session.user.permissions));
});

// Envelope only: `data` is allow-listed per section further down.
const SettingsUpdateSchema = z.object({
  section: z.string().max(80).optional(),
  data: z.unknown().optional(),
  /** `_meta.sectionVersions` as loaded; a moved section answers 409. */
  expectedVersions: z.record(z.string(), z.string()).optional(),
  /** Overwrite knowingly after a 409 — the conflict dialog's "save anyway". */
  force: z.boolean().optional(),
});

/**
 * PUT /api/settings
 * Update settings by section (`{ section, data }`), or several at once
 * (`{ data: { general: {…}, appearance: {…} } }`).
 */
export const PUT = withApi(
  {
    auth: "user",
    permission: ["settings.*", "appointments.settings"], // BT port wave 5: Appointments → Policies saves its own section
    demo: "block-mutations",
    rateLimit: { action: "settings:update", preset: "moderate" },
  },
  async ({ request, session }) => {
    const { section, data, expectedVersions, force } = await validateBody(
      request,
      SettingsUpdateSchema,
    );

    // Which sections this request writes, each checked against the caller's
    // permission before anything is touched.
    const writes: Array<[SettingsSectionKey, unknown]> = [];
    // BT port wave 0: the business type is locked; only setBusinessType() (lib/business-type) writes it.
    if (mentionsBusinessType(section, data)) throw new ValidationError("The business type cannot be changed");
    // Posmic D-854: a restaurant's catering add-on is the Owner's switch on Catering → Settings (POST /api/business/addons):
    // a settings save that carries it back (the form sends its section whole) keeps the stored value.
    dropCateringAddon(section, data);
    if (section !== undefined && data !== undefined) {
      if (!isSettingsSection(section)) throw new ValidationError(`Invalid section: ${section}`);
      writes.push([section, data]);
    } else if (data !== undefined) {
      if (!isPlainObject(data)) throw new ValidationError("Invalid data payload");
      for (const [key, value] of Object.entries(data)) {
        if (!isSettingsSection(key)) throw new ValidationError(`Invalid section: ${key}`);
        writes.push([key, value]);
      }
    }
    if (writes.length === 0) throw new ValidationError("Nothing to save");
    for (const [key] of writes) {
      if (!session.user.permissions.includes(settingsSectionPermission(key))) {
        throw new AuthorizationError(`You do not have permission to change ${key} settings`);
      }
    }
    // The settings are one document for the business: every section applies
    // at every branch (Settings → Accounting names where every branch's money
    // posts; General whether prices include tax), so an account limited to
    // some branches reads them but does not change them (Q1).
    assertMayChangeBusinessSettings(session.user);

    const saved = await saveSettingsSections({
      writes,
      expectedVersions,
      force,
      userId: session.user.id,
      permissions: session.user.permissions,
      auditContext: createAuditContext(request, session),
    });

    return successResponse(saved, "Settings updated successfully");
  },
);
