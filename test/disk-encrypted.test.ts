import { describe, expect, it } from 'vitest';
import { Client, MandalaError } from '../src/index.js';
import { BASE, json, recorder } from './harness.js';

// diskEncrypted: true, false, and unknown kept apart.
describe('diskEncrypted', () => {
  const read = async (extra: Record<string, unknown>) => {
    const rec = recorder(() =>
      json({ id: 'vm-1', name: 'demo', status: 'stopped', os: 'linux', ...extra }),
    );
    const client = new Client({ apiKey: 'com_test', baseUrl: BASE, fetch: rec.fetch });
    return client.computers.get('vm-1');
  };

  it('reads true and false as the platform says them', async () => {
    expect((await read({ disk_encrypted: true })).diskEncrypted).toBe(true);
    expect((await read({ disk_encrypted: false })).diskEncrypted).toBe(false);
  });

  it('is undefined, not false, when the platform did not say', async () => {
    expect((await read({})).diskEncrypted).toBeUndefined();
    expect((await read({ disk_encrypted: null })).diskEncrypted).toBeUndefined();
  });

  it('refuses a value that is not a boolean', async () => {
    const c = await read({ disk_encrypted: 'yes' });
    expect(() => c.diskEncrypted).toThrow(MandalaError);
  });
});
