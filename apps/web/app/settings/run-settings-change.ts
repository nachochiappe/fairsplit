export interface SettingsChangeOptions {
  change: () => Promise<void>;
  reload: () => Promise<void>;
  setSaving: (saving: boolean) => void;
  setError: (message: string | null) => void;
  /** Shown when a failure carries no message of its own. */
  changeFailedMessage: string;
  reloadFailedMessage: string;
}

/**
 * Saves a change and reloads the lists. Every control of the panel is disabled while
 * saving, so `setSaving(false)` has to run however this ends.
 */
export async function runSettingsChange(options: SettingsChangeOptions): Promise<void> {
  options.setSaving(true);
  options.setError(null);
  try {
    try {
      await options.change();
    } catch (error) {
      options.setError(error instanceof Error ? error.message : options.changeFailedMessage);
      return;
    }

    try {
      await options.reload();
    } catch (error) {
      options.setError(
        error instanceof Error
          ? `${options.reloadFailedMessage} ${error.message}`
          : options.reloadFailedMessage,
      );
    }
  } finally {
    options.setSaving(false);
  }
}
