/**
 * The 12-13 SDK audit: a stopped computer says when it ran out of memory, a
 * window action's or browser connection's busy 503 is worth sending again, and
 * uploadFile waits out the 503s that staged nothing.
 */

import { describe, expect, it } from 'vitest';
import { Client, isTransient, UnavailableError } from '../src/index.js';
import { anyRoute, BASE, COMPUTER, json, type Responder, recorder } from './harness.js';

const client = (respond: Responder) => {
  const rec = recorder(respond);
  return {
    rec,
    client: new Client({
      apiKey: 'com_test',
      baseUrl: BASE,
      fetch: rec.fetch,
      retries: { idempotent: 0 },
    }),
  };
};

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const BUSY = {
  error: 'the host is holding as much guest-agent output as it can; try again shortly',
  reason: 'contention',
};

describe('Computer.outOfMemoryStop', () => {
  const read = async (extra: Record<string, unknown>) => {
    const { client: c } = client((call) =>
      call.path === '/computers/vm-1' ? json({ ...COMPUTER, ...extra }) : anyRoute(call),
    );
    return c.computers.get('vm-1');
  };

  it('reads out_of_memory on a stopped computer', async () => {
    const c = await read({
      status: 'stopped',
      out_of_memory: { reason: 'memory_limit', at: '2026-12-12T10:00:00Z' },
    });
    expect(c.outOfMemoryStop).toEqual({ reason: 'memory_limit', at: '2026-12-12T10:00:00Z' });
    expect((await read({ status: 'stopped' })).outOfMemoryStop).toBeUndefined();
    expect((await read({ out_of_memory: null })).outOfMemoryStop).toBeUndefined();
  });

  it.each([['killed'], [{ reason: 'host_memory' }], [{ reason: '', at: 'x' }]])(
    'refuses an out_of_memory it cannot read (%j)',
    async (bad) => {
      const c = await read({ status: 'stopped', out_of_memory: bad });
      expect(() => c.outOfMemoryStop).toThrow(/out_of_memory/);
    },
  );
});

describe('the busy 503 on a window action and a browser connection', () => {
  const harness = (status = 503, body: unknown = BUSY) =>
    client((call) =>
      call.method === 'POST' &&
      (call.path.includes('/windows/') || call.path.endsWith('/browser-connections'))
        ? answer(status, body, { 'retry-after': '1' })
        : anyRoute(call),
    );

  it('is transient on windowAction, and the SDK does not resend it', async () => {
    const { rec, client: c } = harness();
    const computer = await c.computers.get('vm-1');
    const err = await computer.windowAction('0x1', 'focus').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnavailableError);
    expect((err as UnavailableError).reason).toBe('contention');
    expect((err as UnavailableError).retryAfterMs).toBe(1000);
    expect(isTransient(err)).toBe(true);
    expect(rec.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
  });

  it('is transient on createBrowserConnection, and the SDK does not resend it', async () => {
    const { rec, client: c } = harness();
    const computer = await c.computers.get('vm-1');
    const err = await computer.createBrowserConnection().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnavailableError);
    expect(isTransient(err)).toBe(true);
    expect(rec.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
  });

  it('stays final on another 503 of the same calls', async () => {
    const { client: c } = harness(503, { error: 'host unavailable' });
    const computer = await c.computers.get('vm-1');
    const win = await computer.windowAction('0x1', 'focus').catch((e: unknown) => e);
    expect(win).toBeInstanceOf(UnavailableError);
    expect(isTransient(win)).toBe(false);
    const conn = await computer.createBrowserConnection().catch((e: unknown) => e);
    expect(conn).toBeInstanceOf(UnavailableError);
    expect(isTransient(conn)).toBe(false);
  });

  it("leaves an aborted signal's reason unmarked", async () => {
    const { client: c } = client((call) =>
      call.method === 'POST' && call.path.endsWith('/exec')
        ? answer(503, BUSY, { 'retry-after': '1' })
        : anyRoute(call),
    );
    const computer = await c.computers.get('vm-1');
    const execErr = await computer.exec('true').catch((e: unknown) => e);
    expect(isTransient(execErr)).toBe(false);
    const signal = AbortSignal.abort(execErr);
    expect(await computer.windowAction('0x1', 'focus', {}, { signal }).catch((e) => e)).toBe(
      execErr,
    );
    expect(await computer.createBrowserConnection({ signal }).catch((e) => e)).toBe(execErr);
    expect(isTransient(execErr)).toBe(false);
  });
});

describe('uploadFile and the 503s that staged nothing', () => {
  const path = '/tmp/file';
  const uploadId = 'a'.repeat(32);
  const receipt = (offset: number, size: number) => ({
    path,
    upload_id: uploadId,
    offset,
    size,
    complete: offset === size,
  });
  const unavailable = (body: Record<string, unknown>) => answer(503, body, { 'retry-after': '0' });
  const buffersBusy = () =>
    unavailable({ error: 'upload buffers are busy; read upload status before retrying' });

  const upload = async (respond: Responder) => {
    const { rec, client: c } = client((call) =>
      call.path === '/computers/vm-1' ? json(COMPUTER) : respond(call),
    );
    const computer = await c.computers.get('vm-1');
    rec.calls.length = 0;
    const result = await computer
      .uploadFile(path, { size: 3, read: async () => new Uint8Array(3) }, { uploadId })
      .catch((e: unknown) => e);
    return { result, calls: rec.calls.map((call) => call.method) };
  };

  it.each([
    ['busy upload buffers', buffersBusy],
    ['guest-agent reply contention', () => unavailable(BUSY)],
  ])('waits out a chunk refused for %s, reads status and resumes', async (_, refusal) => {
    let refused = false;
    const { result, calls } = await upload((call) => {
      if (call.method === 'GET') return json(receipt(0, 3));
      if (!refused) {
        refused = true;
        return refusal();
      }
      return json(receipt(3, 3));
    });
    expect(result).toEqual(receipt(3, 3));
    expect(calls).toEqual(['GET', 'PUT', 'GET', 'PUT']);
  });

  it('waits out the same 503 on the status read', async () => {
    let gets = 0;
    let refused = false;
    const { result, calls } = await upload((call) => {
      if (call.method === 'GET') {
        gets++;
        return gets === 2 ? buffersBusy() : json(receipt(0, 3));
      }
      if (!refused) {
        refused = true;
        return buffersBusy();
      }
      return json(receipt(3, 3));
    });
    expect(result).toEqual(receipt(3, 3));
    expect(calls).toEqual(['GET', 'PUT', 'GET', 'GET', 'PUT']);
  });

  it.each([
    ['draining', { error: 'updating', reason: 'draining' }],
    ['another reason', { error: 'not running', reason: 'unavailable' }],
    ['a suspend outcome', { error: 'suspending', suspend_outcome: 'not_started' }],
  ])('does not wait out a 503 carrying %s', async (_, body) => {
    const { result, calls } = await upload((call) =>
      call.method === 'GET' ? json(receipt(0, 3)) : unavailable(body),
    );
    expect(result).toBeInstanceOf(UnavailableError);
    expect(result).toMatchObject({ uploadId });
    expect(calls).toEqual(['GET', 'PUT']);
  });

  // A fresh upload: no uploadId is passed, so no chunk has been acknowledged
  // when the first one is answered with the reasonless 503. That shape also
  // answers a chunk whose reply was lost, so status decides where to go on.
  const freshUpload = async (respond: Responder) => {
    const { rec, client: c } = client((call) =>
      call.path === '/computers/vm-1' ? json(COMPUTER) : respond(call),
    );
    const computer = await c.computers.get('vm-1');
    rec.calls.length = 0;
    const result = await computer
      .uploadFile(path, { size: 3, read: async () => new Uint8Array(3) })
      .catch((e: unknown) => e);
    return {
      result,
      calls: rec.calls.map((call) => `${call.method} ${call.query.offset ?? ''}`.trim()),
    };
  };
  const freshReceipt = (offset: number) => ({
    ...receipt(offset, 3),
    upload_id: expect.any(String),
  });

  it('reads status after a first chunk answered with a reasonless 503 and returns a completed upload', async () => {
    const { result, calls } = await freshUpload((call) =>
      call.method === 'GET'
        ? json({ ...receipt(3, 3), upload_id: call.query.upload_id })
        : buffersBusy(),
    );
    expect(result).toEqual(freshReceipt(3));
    expect(calls).toEqual(['PUT 0', 'GET']);
  });

  it('starts over at offset 0 when status after that first-chunk 503 is a 404', async () => {
    let refused = false;
    const { result, calls } = await freshUpload((call) => {
      if (call.method === 'GET') return answer(404, { error: 'upload not found' });
      if (!refused) {
        refused = true;
        return buffersBusy();
      }
      return json({ ...receipt(3, 3), upload_id: call.query.upload_id });
    });
    expect(result).toEqual(freshReceipt(3));
    expect(calls).toEqual(['PUT 0', 'GET', 'PUT 0']);
  });

  it('still resends a first chunk refused with a 429 without reading status', async () => {
    let refused = false;
    const { result, calls } = await freshUpload((call) => {
      if (!refused) {
        refused = true;
        return answer(429, { error: 'busy' }, { 'retry-after': '0' });
      }
      return json({ ...receipt(3, 3), upload_id: call.query.upload_id });
    });
    expect(result).toEqual(freshReceipt(3));
    expect(calls).toEqual(['PUT 0', 'PUT 0']);
  });

  it('gives up after the shared budget of busy 503s', async () => {
    const { result, calls } = await upload((call) =>
      call.method === 'GET' ? json(receipt(0, 3)) : buffersBusy(),
    );
    expect(result).toBeInstanceOf(UnavailableError);
    expect(result).toMatchObject({ uploadId });
    expect(calls.filter((m) => m === 'PUT')).toHaveLength(13);
  });
});
