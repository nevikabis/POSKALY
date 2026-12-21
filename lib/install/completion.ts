/**
 * What the finish step reports back to the wizard, besides success: the
 * things that did not go to plan but did not stop the install. Codes, not
 * sentences — the wizard words them in the buyer's language.
 */
export const INSTALL_WARNING_CODES = [
  /** The default branch, register and units could not be created. */
  "defaults_failed",
  /** Sample data was asked for, but nothing ships yet (or every installer created nothing). */
  "sample_data_empty",
  /** Sample data was asked for and an installer threw. */
  "sample_data_failed",
] as const;

export type InstallWarningCode = (typeof INSTALL_WARNING_CODES)[number];

/** What an installed-but-unfinished setup asks the owner to do. */
export const INSTALL_RECOVERY = "sign_in_and_save_general_settings" as const;

export type InstallCompletion =
  | { ok: true; setupComplete: true; warnings: InstallWarningCode[] }
  | {
      ok: false;
      setupComplete: false;
      warnings: InstallWarningCode[];
      recovery: typeof INSTALL_RECOVERY;
    };

export function installCompletion(
  setupComplete: boolean,
  warnings: InstallWarningCode[],
): InstallCompletion {
  return setupComplete
    ? { ok: true, setupComplete: true, warnings }
    : { ok: false, setupComplete: false, warnings, recovery: INSTALL_RECOVERY };
}

/** The wizard's reading of the finish's answer; an unknown warning code is dropped. */
export function readInstallCompletion(data: unknown): InstallCompletion {
  const value = (data ?? {}) as { setupComplete?: unknown; warnings?: unknown };
  const warnings = Array.isArray(value.warnings)
    ? value.warnings.filter((code): code is InstallWarningCode =>
        (INSTALL_WARNING_CODES as readonly unknown[]).includes(code),
      )
    : [];
  return installCompletion(value.setupComplete !== false, warnings);
}
