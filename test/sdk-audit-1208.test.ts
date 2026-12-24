/**
 * The 12-08 SDK audit: a clipboard write's busy 503 is worth sending again, a
 * suspend refused before saving began is recognisable, and a trial's credit
 * lots have a named kind.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { errorForStatus, markRedirected } from '../src/errors.js';
import {
  APIError,
  Client,
  ConflictError,
  type CreditLotKind,
  isTransient,
  suspendNotStarted,
  UnavailableError,
} from '../src/index.js';
import { anyRoute, BASE, type Responder, recorder } from './harness.js';

const client = (respond: Responder) => {
  const rec = recorder(respond);
  return { rec, client: new Client({ apiKey: 'com_test', baseUrl: BASE, fetch: rec.fetch }) };
};

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });

const BUSY = {
  error:
    "the host is holding as much guest-agent output as it can; the guest's answer could not be read",
  reason: 'contention',
};

describe('setClipboard: the busy 503', () => {
  it('is transient, with its Retry-After, on the clipboard write', async () => {
    const { rec, client: c } = client((call) =>
      call.method === 'PUT' && call.path.endsWith('/clipboard')
        ? answer(503, BUSY, { 'retry-after': '1' })
        : anyRoute(call),
    );
    const computer = await c.computers.get('vm-1');
    const err = await computer.setClipboard('hello').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnavailableError);
    expect((err as UnavailableError).reason).toBe('contention');
    expect((err as UnavailableError).retryAfterMs).toBe(1000);
    expect(isTransient(err)).toBe(true);
    // The SDK does not resend a PUT itself.
    expect(rec.calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
  });

  it('stays final on another 503 of the clipboard write, and on the same 503 elsewhere', async () => {
    const { client: c } = client((call) =>
      call.method === 'PUT' && call.path.endsWith('/clipboard')
        ? answer(503, { error: 'host unavailable' })
        : call.method === 'POST' && call.path.endsWith('/exec')
          ? answer(503, BUSY, { 'retry-after': '1' })
          : anyRoute(call),
    );
    const computer = await c.computers.get('vm-1');
    const plain = await computer.setClipboard('hello').catch((e: unknown) => e);
    expect(plain).toBeInstanceOf(UnavailableError);
    expect(isTransient(plain)).toBe(false);

    const exec = await computer.exec('true').catch((e: unknown) => e);
    expect(exec).toBeInstanceOf(UnavailableError);
    expect(isTransient(exec)).toBe(false);

    // Built by hand, with no route behind it: the rule for a change stands.
    expect(isTransient(errorForStatus(503, 'x', BUSY, { method: 'PUT' }))).toBe(false);
  });

  // The caller's own abort reason is rethrown as-is; marking it would turn
  // another route's final 503 (a synchronous command's) into a transient one.
  const abortHarness = () => {
    const controller = { current: undefined as AbortController | undefined };
    const state = { execErr: undefined as unknown };
    const { rec, client: c } = client((call) => {
      if (call.method === 'POST' && call.path.endsWith('/exec')) {
        return answer(503, BUSY, { 'retry-after': '1' });
      }
      if (call.method === 'PUT' && call.path.endsWith('/clipboard')) {
        // Cancelled while the write is out, with the exec's error as the reason.
        controller.current?.abort(state.execErr);
        return answer(503, BUSY, { 'retry-after': '1' });
      }
      return anyRoute(call);
    });
    const setup = async () => {
      const computer = await c.computers.get('vm-1');
      state.execErr = await computer.exec('true').catch((e: unknown) => e);
      expect(state.execErr).toBeInstanceOf(UnavailableError);
      expect(isTransient(state.execErr)).toBe(false);
      return { computer, execErr: state.execErr };
    };
    return { rec, controller, setup };
  };

  it("leaves an already-aborted signal's reason unmarked", async () => {
    const { rec, setup } = abortHarness();
    const { computer, execErr } = await setup();
    const thrown = await computer
      .setClipboard('x', { signal: AbortSignal.abort(execErr) })
      .catch((e: unknown) => e);
    expect(thrown).toBe(execErr);
    expect(rec.calls.filter((call) => call.method === 'PUT')).toHaveLength(0);
    expect(isTransient(execErr)).toBe(false);
  });

  it('leaves the reason of a signal aborted during the write unmarked', async () => {
    const { rec, controller, setup } = abortHarness();
    const { computer, execErr } = await setup();
    controller.current = new AbortController();
    const thrown = await computer
      .setClipboard('x', { signal: controller.current.signal })
      .catch((e: unknown) => e);
    expect(thrown).toBe(execErr);
    expect(rec.calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
    expect(isTransient(execErr)).toBe(false);
  });

  it('checks the signal the write used, not one swapped onto the options later', async () => {
    const { rec, setup } = abortHarness();
    const { computer, execErr } = await setup();
    const opts: { signal?: AbortSignal } = { signal: AbortSignal.abort(execErr) };
    const pending = computer.setClipboard('x', opts).catch((e: unknown) => e);
    opts.signal = new AbortController().signal;
    expect(await pending).toBe(execErr);
    expect(rec.calls.filter((call) => call.method === 'PUT')).toHaveLength(0);
    expect(isTransient(execErr)).toBe(false);
  });

  it('documents the 503 on setClipboard', () => {
    const source = readFileSync(new URL('../src/computer.ts', import.meta.url), 'utf8');
    const at = source.indexOf('  async setClipboard(');
    const docblock = source.slice(source.lastIndexOf('/**', at), at).replace(/\s*\*\s*/g, ' ');
    expect(docblock).toMatch(/503/);
    expect(docblock).toMatch(/clears in about a second/);
    expect(docblock).toMatch(/sending the same text again is safe/);
  });
});

describe('suspendNotStarted', () => {
  const refusal = (status: number, extra: object = {}) =>
    errorForStatus(status, 'x', { error: 'x', ...extra }, { method: 'POST' });

  it.each([400, 409, 503])('recognises a %i refused before saving began', (status) => {
    expect(suspendNotStarted(refusal(status, { suspend_outcome: 'not_started' }))).toBe(true);
  });

  it('declines a refusal without the field, another value, another status, or a redirect', () => {
    expect(suspendNotStarted(refusal(503))).toBe(false);
    expect(suspendNotStarted(refusal(409, { reason: 'contention' }))).toBe(false);
    expect(suspendNotStarted(refusal(503, { suspend_outcome: 'started' }))).toBe(false);
    expect(suspendNotStarted(refusal(500, { suspend_outcome: 'not_started' }))).toBe(false);
    expect(
      suspendNotStarted(
        markRedirected(refusal(503, { suspend_outcome: 'not_started' }) as UnavailableError),
      ),
    ).toBe(false);
    expect(suspendNotStarted(new Error('x'))).toBe(false);
    // Only the top-level field counts.
    expect(suspendNotStarted(refusal(503, { error: { suspend_outcome: 'not_started' } }))).toBe(
      false,
    );
  });

  it('reads the answer to suspend(), and isTransient stays false for its 503', async () => {
    const { client: c } = client((call) =>
      call.method === 'POST' && call.path.endsWith('/suspend')
        ? answer(503, {
            error: "this host does not have room to write this computer's memory to disk right now",
            suspend_outcome: 'not_started',
          })
        : anyRoute(call),
    );
    const computer = await c.computers.get('vm-1');
    const err = await computer.suspend().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UnavailableError);
    expect(suspendNotStarted(err)).toBe(true);
    expect(isTransient(err)).toBe(false);
  });

  it('declines the 507 a macOS computer short of disk answers, which carries its code', async () => {
    const { client: c } = client((call) =>
      call.method === 'POST' && call.path.endsWith('/suspend')
        ? answer(507, { error: 'too little free disk', code: 'insufficient_storage' })
        : anyRoute(call),
    );
    const computer = await c.computers.get('vm-1');
    const err = await computer.suspend().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(APIError);
    expect((err as APIError).status).toBe(507);
    expect((err as APIError).code).toBe('insufficient_storage');
    expect(suspendNotStarted(err)).toBe(false);
  });

  it('documents which 409s clear, the disk-space 503, and reading the computer first', () => {
    const source = readFileSync(new URL('../src/computer.ts', import.meta.url), 'utf8');
    const at = source.indexOf('  async suspend(');
    const docblock = source.slice(source.lastIndexOf('/**', at), at).replace(/\s*\*\s*/g, ' ');
    expect(docblock).not.toMatch(/Raises `ConflictError` for the states that clear on their own/);
    for (const needle of [
      'unsupported',
      'unclassified',
      'disk space',
      'suspendNotStarted',
      'discards a saved session',
      'insufficient_storage',
    ]) {
      expect(docblock).toContain(needle);
    }
    // ConflictError is still what a 409 arrives as.
    expect(refusal(409)).toBeInstanceOf(ConflictError);
  });
});

describe('CreditLotKind', () => {
  it('names trial_grant', () => {
    const kind: CreditLotKind = 'trial_grant';
    expect(kind).toBe('trial_grant');
    const source = readFileSync(new URL('../src/models.ts', import.meta.url), 'utf8');
    const union = source.slice(source.indexOf('export type CreditLotKind'));
    expect(union.slice(0, union.indexOf(';'))).toContain("'trial_grant'");
  });
});
