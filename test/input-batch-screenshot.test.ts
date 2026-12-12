/**
 * `inputBatch(actions, { screenshot })` (OPL-7059): the batch answers with the
 * screen after it, so a loop that acts and then looks makes one request.
 */

import { describe, expect, it } from 'vitest';
import { Client, InputBatchError, ValidationError } from '../src/index.js';
import { anyRoute, BASE, json, type Responder, recorder } from './harness.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const b64 = Buffer.from(PNG).toString('base64');
const SHOT = {
  media_type: 'image/png',
  data: b64,
  capture: '0123456789abcdef',
  capture_size: '1280x800',
};

const setup = (respond: Responder) => {
  const rec = recorder((call) => (call.path.endsWith('/input') ? respond(call) : anyRoute(call)));
  const client = new Client({ apiKey: 'com_test', baseUrl: BASE, fetch: rec.fetch });
  return { rec, computer: () => client.computers.get('vm-1') };
};

const done = (extra: Record<string, unknown>) => () =>
  json({ ok: true, completed: 1, results: [{ ok: true }], ...extra });

describe('computer.inputBatch() with screenshot', () => {
  it('asks with screenshot=1 and decodes the picture and its capture', async () => {
    const { rec, computer } = setup(done({ screenshot: SHOT }));
    const result = await (await computer()).inputBatch([{ type: 'wait' }], { screenshot: true });
    expect(rec.last().query).toEqual({ screenshot: '1' });
    expect(result.screenshot?.bytes).toEqual(PNG);
    expect(result.screenshot?.contentType).toBe('image/png');
    expect(result.screenshot?.suspended).toBe(false);
    expect(result.screenshot?.capture).toBe('0123456789abcdef');
    expect(result.screenshot?.captureSize).toEqual({ width: 1280, height: 800 });
    expect(result.screenshotError).toBeUndefined();
  });

  it('sends the settle and the shape by the screenshot route’s names, beside context', async () => {
    const { rec, computer } = setup(done({ screenshot: SHOT }));
    await (await computer()).inputBatch([{ type: 'wait' }], {
      screenshot: { settleMs: 0, scale: 0.5, format: 'jpeg', quality: 60 },
    });
    expect(rec.last().query).toEqual({
      screenshot: '1',
      settle_ms: '0',
      scale: '0.5',
      format: 'jpeg',
      quality: '60',
    });
    await (await computer()).inputBatch([{ type: 'wait' }], { screenshot: { width: 640 } });
    expect(rec.last().query).toEqual({ screenshot: '1', w: '640' });
  });

  it('sends nothing extra for screenshot: false', async () => {
    const { rec, computer } = setup(done({}));
    const result = await (await computer()).inputBatch([{ type: 'wait' }], { screenshot: false });
    expect(rec.last().query).toEqual({});
    expect(result.screenshot).toBeUndefined();
  });

  it('keeps a batch that ran when the picture could not be taken', async () => {
    const { computer } = setup(
      done({ screenshot_error: 'the screenshot could not be taken: busy' }),
    );
    const result = await (await computer()).inputBatch([{ type: 'wait' }], { screenshot: true });
    expect(result.ok).toBe(true);
    expect(result.screenshot).toBeUndefined();
    expect(result.screenshotError).toContain('busy');
  });

  it('carries the picture on a batch that stopped part-way', async () => {
    const { computer } = setup(() =>
      json(
        {
          ok: false,
          completed: 0,
          failed_index: 0,
          error: 'batch stopped at action 0',
          results: [],
          screenshot: SHOT,
        },
        { status: 409 },
      ),
    );
    const err = await (await computer())
      .inputBatch([{ type: 'wait' }], { screenshot: true })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InputBatchError);
    expect((err as InputBatchError).result.screenshot?.bytes).toEqual(PNG);
  });

  it.each([
    [{ settleMs: 5001 }, 'settleMs'],
    [{ settleMs: 1.5 }, 'settleMs'],
    [{ settleMs: -1 }, 'settleMs'],
    [{ width: 0 }, 'width'],
    [{ width: 10, scale: 0.5 }, 'scale'],
    [{ quality: 50 }, 'quality'],
    [{ region: { x: 0, y: 0, width: 1, height: 1 } }, 'region'],
  ])('refuses %j before anything is sent', async (opt, said) => {
    const { rec, computer } = setup(done({}));
    const c = await computer();
    const before = rec.calls.length;
    const err = await c
      .inputBatch([{ type: 'wait' }], { screenshot: opt as never })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toContain(said);
    expect(rec.calls.length).toBe(before);
  });

  it.each([
    [{ media_type: 'image/png', data: 'not base64!' }],
    [{ media_type: 'text/plain', data: b64 }],
    [{ media_type: 'image/png' }],
    ['a picture'],
  ])('keeps the batch when the picture %j cannot be read', async (picture) => {
    const { computer } = setup(done({ screenshot: picture }));
    const result = await (await computer()).inputBatch([{ type: 'wait' }], { screenshot: true });
    expect(result.ok).toBe(true);
    expect(result.completed).toBe(1);
    expect(result.screenshot).toBeUndefined();
    expect(result.screenshotError).toBe('the screenshot in the answer could not be read');
  });

  it('still raises InputBatchError for a stopped batch whose picture cannot be read', async () => {
    const { computer } = setup(() =>
      json(
        {
          ok: false,
          completed: 1,
          failed_index: 1,
          error: 'batch stopped at action 1',
          results: [{ ok: true }],
          screenshot: { media_type: 'image/png', data: 'not base64!' },
          screenshot_error: 7,
        },
        { status: 409 },
      ),
    );
    const err = await (await computer())
      .inputBatch([{ type: 'wait' }, { type: 'wait' }], { screenshot: true })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InputBatchError);
    const { result } = err as InputBatchError;
    expect(result.completed).toBe(1);
    expect(result.failedIndex).toBe(1);
    expect(result.screenshotError).toBe('the screenshot in the answer could not be read');
  });

  it('decodes a stopped batch whose answer, picture included, is just under 1 MiB', async () => {
    // The platform never sends a failed batch's picture in an answer over
    // 1 MiB (it sends screenshot_error instead), so the largest it sends must
    // reach InputBatchError whole.
    const body = {
      ok: false,
      completed: 0,
      failed_index: 0,
      error: 'stopped',
      results: [],
      screenshot: { media_type: 'image/png', data: '' },
    };
    const room = (1 << 20) - Buffer.byteLength(JSON.stringify(body));
    const bytes = new Uint8Array(Math.floor(room / 4) * 3).fill(7);
    body.screenshot.data = Buffer.from(bytes).toString('base64');
    expect(Buffer.byteLength(JSON.stringify(body))).toBeLessThanOrEqual(1 << 20);
    const { computer } = setup(() => json(body, { status: 409 }));
    const err = await (await computer())
      .inputBatch([{ type: 'wait' }], { screenshot: true })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InputBatchError);
    expect((err as InputBatchError).result.screenshot?.bytes).toEqual(bytes);
  });
});
