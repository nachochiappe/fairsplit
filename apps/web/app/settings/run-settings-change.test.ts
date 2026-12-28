import { describe, expect, it, vi } from 'vitest';
import { runSettingsChange } from './run-settings-change';

async function run(options: { change?: () => Promise<void>; reload?: () => Promise<void> }) {
  const saving: boolean[] = [];
  const errors: Array<string | null> = [];
  const reload = vi.fn(options.reload ?? (async () => {}));
  await runSettingsChange({
    change: options.change ?? (async () => {}),
    reload,
    setSaving: (value) => saving.push(value),
    setError: (value) => errors.push(value),
    changeFailedMessage: 'Could not create.',
    reloadFailedMessage: 'Created, but not reloaded.',
  });
  return { saving, error: errors.at(-1), reload };
}

describe('runSettingsChange', () => {
  it('reloads and unlocks the panel after a change', async () => {
    const result = await run({});
    expect(result.reload).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ saving: [true, false], error: null });
  });

  it('unlocks the panel when the change is refused', async () => {
    const result = await run({ change: () => Promise.reject(new Error('Name already exists.')) });
    expect(result.reload).not.toHaveBeenCalled();
    expect(result).toMatchObject({ saving: [true, false], error: 'Name already exists.' });
  });

  it('unlocks the panel when the reload fails', async () => {
    const result = await run({ reload: () => Promise.reject(new Error('Offline.')) });
    expect(result).toMatchObject({
      saving: [true, false],
      error: 'Created, but not reloaded. Offline.',
    });
  });

  it('falls back to its own message', async () => {
    expect((await run({ change: () => Promise.reject(null) })).error).toBe('Could not create.');
  });
});
