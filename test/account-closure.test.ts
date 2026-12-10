/**
 * `client.account.closure()` and `client.account.cancelClosure()`: whether the
 * account is scheduled to be closed, and the cancellation. And the CLI on top
 * of them, `closure get` and `closure cancel`.
 */

import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { COMMANDS } from '../src/cli-options.js';
import type { CliIO } from '../src/cli-runtime.js';
import {
  type AccountClosure,
  type AccountClosureCancelled,
  Client,
  ConflictError,
  isTransient,
  MandalaError,
  NotFoundError,
  PermissionDeniedError,
  UnavailableError,
} from '../src/index.js';
import {
  ACCOUNT_CLOSURE_CANCELLED,
  ACCOUNT_CLOSURE_NONE,
  ACCOUNT_CLOSURE_SCHEDULED,
  anyRoute,
  BASE,
  codedError,
  errorJson,
  json,
  type Responder,
  recorder,
} from './harness.js';

const answering = (respond: Responder, retries = 0) => {
  const rec = recorder(respond);
  return {
    rec,
    client: new Client({
      apiKey: 'com_test',
      baseUrl: BASE,
      fetch: rec.fetch,
      retries: { idempotent: retries },
    }),
  };
};

describe('client.account.closure', () => {
  it('sends one bare GET and decodes a scheduled closure', async () => {
    const { rec, client } = answering(() => json(ACCOUNT_CLOSURE_SCHEDULED));
    const closure: AccountClosure = await client.account.closure();
    expect(rec.routes()).toEqual([['GET', 'account/closure']]);
    expect(rec.last().query).toEqual({});
    expect(closure).toEqual({
      status: 'scheduled',
      requestedAt: '2026-12-10T14:05:00.000Z',
      requestedBy: 'owner@example.com',
      purgeAt: '2026-12-17T14:05:00.000Z',
      cancellable: true,
      raw: ACCOUNT_CLOSURE_SCHEDULED,
    });
  });

  it('decodes an account that is not being closed', async () => {
    const { client } = answering(() => json(ACCOUNT_CLOSURE_NONE));
    expect(await client.account.closure()).toMatchObject({
      status: 'none',
      requestedAt: null,
      requestedBy: null,
      purgeAt: null,
      cancellable: false,
    });
  });

  it('keeps a status it does not know, and fields added later in raw', async () => {
    const { client } = answering(() =>
      json({ ...ACCOUNT_CLOSURE_SCHEDULED, status: 'paused', note: 'new' }),
    );
    const closure = await client.account.closure();
    expect(closure.status).toBe('paused');
    expect(closure.raw.note).toBe('new');
  });

  it.each([
    ['not an object', [], /the response must be an object/],
    ['no status', { ...ACCOUNT_CLOSURE_SCHEDULED, status: undefined }, /status must be a nonempty/],
    ['an empty status', { ...ACCOUNT_CLOSURE_SCHEDULED, status: '' }, /status must be a nonempty/],
    [
      'no cancellable',
      { ...ACCOUNT_CLOSURE_SCHEDULED, cancellable: undefined },
      /cancellable must be a boolean/,
    ],
    [
      'a cancellable that is not a boolean',
      { ...ACCOUNT_CLOSURE_SCHEDULED, cancellable: 'true' },
      /cancellable must be a boolean/,
    ],
    [
      'a zoneless purge time',
      { ...ACCOUNT_CLOSURE_SCHEDULED, purge_at: '2026-12-17 14:05:00' },
      /purge_at must be null or an RFC 3339 UTC timestamp/,
    ],
    [
      'a purge time that is no date',
      { ...ACCOUNT_CLOSURE_SCHEDULED, purge_at: '2026-13-45T00:00:00Z' },
      /purge_at must be null or an RFC 3339 UTC timestamp/,
    ],
    [
      'a missing purge time',
      { ...ACCOUNT_CLOSURE_SCHEDULED, purge_at: undefined },
      /purge_at must be null or an RFC 3339 UTC timestamp/,
    ],
    [
      'a numeric request time',
      { ...ACCOUNT_CLOSURE_SCHEDULED, requested_at: 1765375500 },
      /requested_at must be null or an RFC 3339 UTC timestamp/,
    ],
    [
      'a requester that is not text',
      { ...ACCOUNT_CLOSURE_SCHEDULED, requested_by: { email: 'owner@example.com' } },
      /requested_by must be null or a string/,
    ],
  ])('refuses an answer with %s rather than guessing', async (_, body, message) => {
    const { client } = answering(() => json(body));
    const err = await client.account.closure().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MandalaError);
    expect((err as Error).message).toMatch(message);
    expect((err as Error).message).toMatch(/GET account\/closure/);
  });

  it('is PermissionDeniedError for a member or a confined key', async () => {
    const { client } = answering(() => errorJson(403, 'Owners only.'));
    await expect(client.account.closure()).rejects.toBeInstanceOf(PermissionDeniedError);
  });

  it('is NotFoundError with its code where closing from the dashboard is not offered', async () => {
    const { client } = answering(() =>
      codedError(404, 'ACCOUNT_CLOSURE_DISABLED', 'Account closure is not enabled.'),
    );
    const err = await client.account.closure().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotFoundError);
    expect((err as NotFoundError).code).toBe('ACCOUNT_CLOSURE_DISABLED');
  });
});

describe('client.account.cancelClosure', () => {
  it('sends one POST with no body and decodes what became of renewal', async () => {
    const { rec, client } = answering(() => json(ACCOUNT_CLOSURE_CANCELLED));
    const cancelled: AccountClosureCancelled = await client.account.cancelClosure();
    expect(rec.routes()).toEqual([['POST', 'account/closure/cancel']]);
    expect(rec.last().query).toEqual({});
    expect(rec.last().body).toBeUndefined();
    expect(cancelled).toEqual({
      status: 'none',
      requestedAt: null,
      requestedBy: null,
      purgeAt: null,
      cancellable: false,
      renewal: 'restored',
      raw: ACCOUNT_CLOSURE_CANCELLED,
    });
  });

  it.each(['pending', 'ended', 'unchanged', 'something-new'])(
    'keeps renewal %s as sent',
    async (renewal) => {
      const { client } = answering(() => json({ ...ACCOUNT_CLOSURE_CANCELLED, renewal }));
      expect((await client.account.cancelClosure()).renewal).toBe(renewal);
    },
  );

  it.each([
    [
      'a closure that is still scheduled',
      { ...ACCOUNT_CLOSURE_SCHEDULED, renewal: 'restored' },
      /status must be "none"/,
    ],
    ['no renewal', ACCOUNT_CLOSURE_NONE, /renewal must be a nonempty string/],
    ['an empty body', {}, /status must be a nonempty string/],
    ['a list', [], /the response must be an object/],
  ])('never reports a cancellation from an answer with %s', async (_, body, message) => {
    const { client } = answering(() => json(body));
    const err = await client.account.cancelClosure().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MandalaError);
    expect((err as Error).message).toMatch(message);
    expect((err as Error).message).toMatch(/POST account\/closure\/cancel/);
    expect((err as Error).message).toMatch(/Read the closure to see where it stands/);
  });

  it.each([
    [403, undefined, PermissionDeniedError],
    [404, 'ACCOUNT_CLOSURE_NOT_REQUESTED', NotFoundError],
    [404, 'ACCOUNT_CLOSURE_DISABLED', NotFoundError],
    [409, 'ACCOUNT_CLOSURE_IN_PROGRESS', ConflictError],
    [503, undefined, UnavailableError],
  ] as const)(
    'maps HTTP %s %s to its error, with the code, and does not send it twice',
    async (status, code, ErrorType) => {
      const { rec, client } = answering(
        () => (code ? codedError(status, code, 'Refused.') : errorJson(status, 'Refused.')),
        3,
      );
      const err = await client.account.cancelClosure().catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ErrorType);
      expect((err as NotFoundError).code).toBe(code);
      expect(rec.calls).toHaveLength(1);
    },
  );

  it('does not call a deletion that has started something waiting clears', async () => {
    const { client } = answering(() =>
      codedError(409, 'ACCOUNT_CLOSURE_IN_PROGRESS', 'The deletion has started.'),
    );
    const err = await client.account.cancelClosure().catch((e: unknown) => e);
    expect(isTransient(err)).toBe(false);
  });
});

describe('the client has no call that asks for a closure', () => {
  it('offers the read and the cancel, and nothing that starts one', () => {
    const { client } = answering(anyRoute);
    const names = Object.getOwnPropertyNames(Object.getPrototypeOf(client.account));
    expect(names.filter((n) => /clos/i.test(n)).sort()).toEqual(['cancelClosure', 'closure']);
    expect(COMMANDS.map((c) => c.path).filter((p) => p.startsWith('closure'))).toEqual([
      'closure get',
      'closure cancel',
    ]);
  });

  it('says so in the README', () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    expect(readme).toContain('There is no call that asks for a closure');
  });
});

// --- the CLI ------------------------------------------------------------------

function cli(respond: Responder = anyRoute) {
  const rec = recorder(respond);
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  const io: Partial<CliIO> = {
    stdin: Object.assign(Readable.from([]), { isTTY: true }),
    stdout: {
      write: ((s: string | Uint8Array) => {
        stdout.push(Buffer.from(s));
        return true;
      }) as NodeJS.WritableStream['write'],
    },
    stderr: {
      write: ((s: string | Uint8Array) => {
        stderr.push(Buffer.from(s));
        return true;
      }) as NodeJS.WritableStream['write'],
    },
    env: { MANDALA_API_KEY: 'com_cli_test' },
    createClient: () => new Client({ apiKey: 'com_cli_test', baseUrl: BASE, fetch: rec.fetch }),
    now: () => new Date('2026-01-02T03:04:05.000Z'),
  };
  return {
    rec,
    async run(args: string[]) {
      stdout.length = 0;
      stderr.length = 0;
      const code = await main(args, io);
      const out = Buffer.concat(stdout).toString();
      return {
        code,
        out,
        err: Buffer.concat(stderr).toString(),
        json: args.includes('--json') && out.trim() ? JSON.parse(out) : undefined,
      };
    },
  };
}

describe('mandala closure get', () => {
  it('says when the account will be deleted, who asked, and how to cancel', async () => {
    const h = cli(() => json(ACCOUNT_CLOSURE_SCHEDULED));
    const r = await h.run(['closure', 'get']);
    expect(r.code).toBe(0);
    expect(h.rec.routes()).toEqual([['GET', 'account/closure']]);
    expect(r.out).toBe(
      [
        'Account closure: scheduled. The account and everything in it will be deleted unless an owner cancels first.',
        'Requested: 2026-12-10T14:05:00.000Z by owner@example.com',
        'Deletion: 2026-12-17T14:05:00.000Z',
        'Cancel: mandala closure cancel, or the dashboard, until the deletion starts.',
        '',
      ].join('\n'),
    );
  });

  it('says so when the account is not being closed', async () => {
    const r = await cli(() => json(ACCOUNT_CLOSURE_NONE)).run(['closure', 'get']);
    expect(r.code).toBe(0);
    expect(r.out).toBe('Account closure: none. The account is not scheduled to be closed.\n');
  });

  it('says a deletion that has started cannot be cancelled', async () => {
    const r = await cli(() =>
      json({ ...ACCOUNT_CLOSURE_SCHEDULED, status: 'in_progress', cancellable: false }),
    ).run(['closure', 'get']);
    expect(r.out.split('\n')[0]).toBe(
      'Account closure: in progress. The deletion has started and cannot be cancelled.',
    );
    expect(r.out).not.toContain('mandala closure cancel');
  });

  it('shows a status it does not know as sent, never as none', async () => {
    const r = await cli(() => json({ ...ACCOUNT_CLOSURE_SCHEDULED, status: 'paused' })).run([
      'closure',
      'get',
    ]);
    expect(r.out.split('\n')[0]).toBe('Account closure: paused');
    expect(r.out).toContain('Deletion: 2026-12-17T14:05:00.000Z');
  });

  it('does not let a requester address write to the terminal', async () => {
    const r = await cli(() =>
      json({
        ...ACCOUNT_CLOSURE_SCHEDULED,
        requested_by: 'a@example.com\u001b[2J\nDeletion: never',
      }),
    ).run(['closure', 'get']);
    expect(r.out).not.toContain('\u001b');
    expect(r.out.split('\n').filter((line) => line.startsWith('Deletion:'))).toEqual([
      'Deletion: 2026-12-17T14:05:00.000Z',
    ]);
  });

  it('answers the decoded fields in snake_case under --json', async () => {
    const r = await cli(() => json(ACCOUNT_CLOSURE_SCHEDULED)).run(['closure', 'get', '--json']);
    expect(r.json).toMatchObject({ command: 'closure get', ok: true });
    expect(r.json.data).toEqual(ACCOUNT_CLOSURE_SCHEDULED);
  });

  it("prints the platform's refusal and its code where closure is not offered", async () => {
    const h = cli(() =>
      codedError(404, 'ACCOUNT_CLOSURE_DISABLED', 'Account closure is not enabled.'),
    );
    const r = await h.run(['closure', 'get']);
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toBe(
      'mandala: Account closure is not enabled. (HTTP 404, ACCOUNT_CLOSURE_DISABLED)\n',
    );
    const j = await h.run(['closure', 'get', '--json']);
    expect(j.json).toMatchObject({
      ok: false,
      error: { status: 404, api_code: 'ACCOUNT_CLOSURE_DISABLED' },
    });
  });
});

describe('mandala closure cancel', () => {
  it.each([
    ['restored', 'Subscription: renewal is back on. The closure request had stopped it.'],
    [
      'pending',
      'Subscription: renewal is being turned back on. The Billing page shows when it is done.',
    ],
    [
      'ended',
      'Subscription: it ended while the closure was scheduled, so there was no renewal to turn back on. Choose a plan to continue.',
    ],
    [
      'unchanged',
      'Subscription: unchanged. The closure request had not changed renewal, so billing is as it was.',
    ],
    ['later', 'Subscription renewal: later'],
    ['constructor', 'Subscription renewal: constructor'],
  ])('says what it did, with renewal %s in words', async (renewal, sentence) => {
    const h = cli(() => json({ ...ACCOUNT_CLOSURE_CANCELLED, renewal }));
    const r = await h.run(['closure', 'cancel']);
    expect(r.code).toBe(0);
    expect(h.rec.routes()).toEqual([['POST', 'account/closure/cancel']]);
    expect(r.out).toBe(
      `Closure cancelled. The account is kept, and nothing in it was deleted.\n${sentence}\n`,
    );
  });

  it('answers the decoded fields, renewal included, under --json', async () => {
    const r = await cli(() => json(ACCOUNT_CLOSURE_CANCELLED)).run(['closure', 'cancel', '--json']);
    expect(r.json).toMatchObject({ command: 'closure cancel', ok: true });
    expect(r.json.data).toEqual(ACCOUNT_CLOSURE_CANCELLED);
  });

  it.each([
    [404, 'ACCOUNT_CLOSURE_NOT_REQUESTED', 'The account is not scheduled to be closed.'],
    [409, 'ACCOUNT_CLOSURE_IN_PROGRESS', 'The deletion has started and cannot be cancelled.'],
    [503, undefined, 'The cancellation could not be recorded.'],
  ] as const)('reports no cancellation on HTTP %s %s', async (status, code, sentence) => {
    const h = cli(() => (code ? codedError(status, code, sentence) : errorJson(status, sentence)));
    const r = await h.run(['closure', 'cancel']);
    expect(r.code).not.toBe(0);
    expect(r.out).toBe('');
    expect(r.err).toContain(sentence);
    expect(r.err).not.toContain('Closure cancelled');
    expect(h.rec.calls).toHaveLength(1);
    const j = await h.run(['closure', 'cancel', '--json']);
    expect(j.json).toMatchObject({ ok: false, error: { status } });
    if (code) expect(j.json.error.api_code).toBe(code);
  });

  it('reports no cancellation when the answer still says scheduled', async () => {
    const r = await cli(() => json({ ...ACCOUNT_CLOSURE_SCHEDULED, renewal: 'restored' })).run([
      'closure',
      'cancel',
    ]);
    expect(r.code).not.toBe(0);
    expect(r.out).toBe('');
    expect(r.err).toContain('Read the closure to see where it stands');
  });

  it('takes no argument', async () => {
    const h = cli();
    const r = await h.run(['closure', 'cancel', 'now']);
    expect(r.code).toBe(2);
    expect(h.rec.calls).toEqual([]);
  });
});
