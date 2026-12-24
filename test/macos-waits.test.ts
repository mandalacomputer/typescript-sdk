/**
 * The readiness waits on a macOS computer, which never reports
 * `running_ram_mb`: it reads `building` while it boots, and `stopped` (or
 * `suspended`, for a resume) once a boot has failed.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client, MandalaError, TimeoutError } from '../src/index.js';
import { BASE, json, type Responder, recorder } from './harness.js';

const mac = (status: string) => ({ id: 'vm-1', os: 'macos', status });
const guest = { exit_code: 0, stdout_b64: '', stderr_b64: '' };
const notRunning = () =>
  json({ error: 'the computer is not running', reason: 'unavailable' }, { status: 409 });

const setup = (respond: Responder) => {
  const rec = recorder(respond);
  return { rec, client: new Client({ apiKey: 'com_test', baseUrl: BASE, fetch: rec.fetch }) };
};

/** Answers each read with the next status, and the last one from then on. */
const reading = (statuses: string[], row: (status: string) => unknown = mac) => {
  let at = 0;
  return setup((call) => {
    if (call.path.endsWith('/exec')) {
      const now = statuses[Math.max(0, at - 1)];
      return now === 'running' ? json(guest) : notRunning();
    }
    if (call.path.endsWith('/start')) return json({ ok: true });
    return json(row(statuses[Math.min(at++, statuses.length - 1)]!));
  });
};

/** Settles `call` under fake timers, and says how long it took. */
const timed = async (call: Promise<unknown>) => {
  const started = Date.now();
  let took = -1;
  const settled = call.then(
    (value) => {
      took = Date.now() - started;
      return value;
    },
    (error: unknown) => {
      took = Date.now() - started;
      return error;
    },
  );
  while (took < 0) await vi.advanceTimersByTimeAsync(500);
  return { value: await settled, took };
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('what a wait that ran out says about a macOS computer', () => {
  it('waitUntilBuilt says it was booting', async () => {
    const { client } = reading(['building']);
    const { value } = await timed(
      client.computers.get('vm-1').then((c) => c.waitUntilBuilt({ timeoutMs: 20_000 })),
    );
    expect(value).toBeInstanceOf(TimeoutError);
    expect(String(value)).toMatch(
      /was still booting \(or, for a clone, copying its disk\) after 20000ms/,
    );
    expect(String(value)).not.toMatch(/still building/);
  });

  it('waitUntilBuilt says it was booting when it last answered', async () => {
    let reads = 0;
    const { client } = setup(() => {
      reads += 1;
      return reads <= 2 ? json(mac('building')) : json({ error: 'try again' }, { status: 503 });
    });
    const { value } = await timed(
      client.computers.get('vm-1').then((c) => c.waitUntilBuilt({ timeoutMs: 20_000 })),
    );
    expect(value).toBeInstanceOf(TimeoutError);
    expect(String(value)).toMatch(/when it last answered it was still booting/);
    expect(String(value)).not.toMatch(/its disk was still being copied/);
  });

  it('waitForGuest says the boot used the budget', async () => {
    let reads = 0;
    const { client } = setup(async () => {
      reads += 1;
      if (reads === 1) return json(mac('building'));
      // Answers `running`, and the clock passes the deadline as it does.
      vi.setSystemTime(Date.now() + 60_000);
      return json(mac('running'));
    });
    const { value } = await timed(
      client.computers.get('vm-1').then((c) => c.waitForGuest({ timeoutMs: 20_000 })),
    );
    expect(value).toBeInstanceOf(TimeoutError);
    expect(String(value)).toMatch(/boot used the whole 20000ms, so its guest was never probed/);
    expect(String(value)).not.toMatch(/disk copy/);
  });
});

const waits = ['waitUntilRunning', 'waitForGuest'] as const;

describe('a macOS boot that failed', () => {
  for (const status of ['stopped', 'suspended']) {
    it.each(waits)(`is thrown by %s as soon as it reads ${status}`, async (wait) => {
      const { client } = reading(['building', 'building', status]);
      const c = await client.computers.get('vm-1');
      const { value, took } = await timed(c[wait]());
      expect(value).toBeInstanceOf(MandalaError);
      expect(value).not.toBeInstanceOf(TimeoutError);
      expect((value as Error).message).toContain(`vm-1 is ${status}:`);
      expect((value as Error).message).toContain('start()');
      expect(took).toBeLessThan(15_000);
    });

    it(`is thrown by launch() as soon as it reads ${status}`, async () => {
      const { rec, client } = reading(['building', 'building', status]);
      const { value, took } = await timed(client.computers.launch());
      expect(value).toBeInstanceOf(MandalaError);
      expect(value).not.toBeInstanceOf(TimeoutError);
      expect((value as Error).message).toContain(`launch of vm-1 failed: vm-1 is ${status}:`);
      expect(took).toBeLessThan(15_000);
      // A failed boot is not retried within one call.
      expect(rec.calls.filter((call) => call.path.endsWith('/start'))).toEqual([]);
    });
  }

  it('is not concluded by waitForGuest from an old handle, only from a fresh read', async () => {
    const stopped = reading(['stopped']);
    const c = await stopped.client.computers.get('vm-1');
    const { value } = await timed(c.waitForGuest());
    expect(value).toBeInstanceOf(MandalaError);
    expect(value).not.toBeInstanceOf(TimeoutError);
    // The handle was read before the wait, so the guest is asked once first.
    expect(stopped.rec.calls.filter((call) => call.path.endsWith('/exec'))).toHaveLength(1);
  });
});

describe('a macOS boot that is slow', () => {
  // Fake time moves with the reads: the computer boots after four minutes.
  const slow = () => {
    const started = Date.now();
    return setup((call) => {
      const up = Date.now() - started >= 240_000;
      if (call.path.endsWith('/exec')) return up ? json(guest) : notRunning();
      return json(mac(up ? 'running' : 'building'));
    });
  };

  it.each(waits)('is waited for by %s under its default', async (wait) => {
    const { client } = slow();
    const c = await client.computers.get('vm-1');
    const { value, took } = await timed(c[wait]());
    expect(value).toBe(c);
    expect(took).toBeGreaterThan(180_000);
  });

  it('is waited for by launch() under its default', async () => {
    const { value, took } = await timed(slow().client.computers.launch());
    expect(value).toMatchObject({ id: 'vm-1', status: 'running' });
    expect(took).toBeGreaterThan(180_000);
  });
});

describe('what stays as it was', () => {
  it('a stopped Linux computer with no figure is still waited on', async () => {
    const { client } = reading(['stopped'], (status) => ({ id: 'vm-1', os: 'linux', status }));
    const c = await client.computers.get('vm-1');
    const { value, took } = await timed(c.waitUntilRunning());
    expect(value).toBeInstanceOf(TimeoutError);
    expect((value as Error).message).toContain('after 120000ms');
    expect(took).toBeGreaterThanOrEqual(120_000);
  });

  it('waitForGuest wakes a macOS computer that is only suspended', async () => {
    let up = false;
    const { client } = setup((call) => {
      if (call.path.endsWith('/exec')) {
        if (up) return json(guest);
        up = true;
        return notRunning();
      }
      return json(mac('suspended'));
    });
    const c = await client.computers.get('vm-1');
    const { value } = await timed(c.waitForGuest());
    expect(value).toBe(c);
  });
});

describe('a macOS launch resent under its key', () => {
  const resent = (first: string[], replay: unknown = mac('building')) => {
    let started = false;
    let at = 0;
    return setup((call) => {
      if (call.path.endsWith('/start')) {
        started = true;
        return json({ ok: true });
      }
      if (call.path.endsWith('/exec')) return json(guest);
      if (call.method === 'POST')
        return json(replay, { headers: { 'Idempotent-Replayed': 'true' } });
      return json(mac(started ? 'running' : first[Math.min(at++, first.length - 1)]!));
    });
  };

  it.each(['stopped', 'suspended'])('starts a computer that is now %s', async (status) => {
    const { rec, client } = resent([status]);
    const { value } = await timed(client.computers.launch({}, { idempotencyKey: 'k' }));
    expect(value).toMatchObject({ id: 'vm-1', status: 'running' });
    expect(rec.calls.filter((call) => call.path.endsWith('/start'))).toHaveLength(1);
  });

  it('does not start again a boot it saw fail', async () => {
    const { rec, client } = resent(['building', 'stopped']);
    const { value } = await timed(client.computers.launch({}, { idempotencyKey: 'k' }));
    expect(value).toBeInstanceOf(MandalaError);
    expect(rec.calls.filter((call) => call.path.endsWith('/start'))).toEqual([]);
  });

  // Answered with the operation, the create reads the computer afresh itself.
  const operation = { operation_id: 'op-1', operation: { id: 'op-1', computer_id: 'vm-1' } };

  it('does not start again a boot it saw fail, first read through the operation', async () => {
    const { rec, client } = resent(['building', 'stopped'], operation);
    const { value } = await timed(client.computers.launch({}, { idempotencyKey: 'k' }));
    expect(value).toBeInstanceOf(MandalaError);
    expect(value).not.toBeInstanceOf(TimeoutError);
    expect(rec.calls.filter((call) => call.path.endsWith('/start'))).toEqual([]);
  });

  it('starts a computer the operation leads to that is already stopped', async () => {
    const { rec, client } = resent(['stopped'], operation);
    const { value } = await timed(client.computers.launch({}, { idempotencyKey: 'k' }));
    expect(value).toMatchObject({ id: 'vm-1', status: 'running' });
    expect(rec.calls.filter((call) => call.path.endsWith('/start'))).toHaveLength(1);
  });

  it('still starts one created with start: false', async () => {
    const { rec, client } = resent(['building', 'stopped']);
    await timed(client.computers.launch({ start: false }, { idempotencyKey: 'k' }));
    expect(rec.calls.filter((call) => call.path.endsWith('/start'))).toHaveLength(1);
  });
});
