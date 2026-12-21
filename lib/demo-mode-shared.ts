export const DEMO_MODE_MESSAGE =
  "Demo mode is enabled. Deletes, settings edits and actions that reach outside services are disabled on this demo — everything else works normally.";

export const PROFILE_DEMO_MODE_MESSAGE =
  "Demo mode is enabled. Profile changes are disabled on this demo.";

export interface DemoModeState {
  enabled: boolean;
  message: string;
}

export const DEFAULT_PROFILE_DEMO_MODE: DemoModeState = {
  enabled: false,
  message: PROFILE_DEMO_MODE_MESSAGE,
};
