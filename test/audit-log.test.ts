import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AuditLog,
  type AuditLogPage,
  Client,
  MandalaError,
  PermissionDeniedError,
  UnavailableError,
  ValidationError,
} from '../src/index.js';
import {
  AUDIT_ENTRY,
  AUDIT_LOG_CSV,
  AUDIT_LOG_PAGE,
  auditLogExport,
  BASE,
  errorJson,
  json,
  type Responder,
  recorder,
} from './harness.js';

const answering = (respond: Responder) => {
  const rec = recorder(respond);
  return { rec, client: new Client({ apiKey: 'com_test', baseUrl: BASE, fetch: rec.fetch }) };
};

describe('client.account.auditLog.list', () => {
  it('sends one bare GET and decodes the page', async () => {
    const { rec, client } = answering(() => json(AUDIT_LOG_PAGE));
    expect(client.account.auditLog).toBeInstanceOf(AuditLog);
    const page: AuditLogPage = await client.account.auditLog.list();
    expect(rec.routes()).toEqual([['GET', 'account/audit']]);
    expect(rec.last().query).toEqual({});
    expect(page.complete).toBe(true);
    expect(page.nextCursor).toBeNull();
    expect(page.retentionDays).toBe(90);
    expect(page.gaps).toEqual([]);
    expect(page.entries).toHaveLength(1);
    const [entry] = page.entries;
    expect(entry).toMatchObject({
      id: 'aud_1042',
      time: '2026-12-08T14:03:11.204Z',
      action: 'computer.start',
      target: 'vm-3f9a1c2e',
      result: 'ok',
      detail: null,
      actor: {
        type: 'user',
        id: 'usr-6b1e0c4d8a2f9e73',
        email: 'dev@example.com',
        role: 'member',
        via: 'api-key',
        keyId: 'key-8c2d4e6f0a1b',
        operator: null,
        ip: '203.0.113.24',
      },
    });
    expect(entry?.raw).toEqual(AUDIT_ENTRY);
  });

  it('sends every filter in its wire spelling, a Date as UTC', async () => {
    const { rec, client } = answering(() => json(AUDIT_LOG_PAGE));
    await client.account.auditLog.list({
      from: new Date('2026-12-01T00:00:00Z'),
      to: '2026-12-09',
      actor: 'op_7',
      action: 'computer.*',
      target: 'vm-1',
      cursor: 'abc',
      limit: 200,
    });
    expect(rec.last().query).toEqual({
      from: '2026-12-01T00:00:00.000Z',
      to: '2026-12-09',
      actor: 'op_7',
      action: 'computer.*',
      target: 'vm-1',
      cursor: 'abc',
      limit: '200',
    });
  });

  it('decodes an incomplete page with its gaps and the next cursor', async () => {
    const { client } = answering(() =>
      json({
        ...AUDIT_LOG_PAGE,
        next_cursor: 'next-1',
        complete: false,
        gaps: [
          {
            from: '2026-12-08T10:00:00.000Z',
            to: '2026-12-08T10:05:00.000Z',
            lost: null,
            reason: 'store-unavailable',
          },
          {
            from: '2026-09-01T00:00:00Z',
            to: '2026-09-02T00:00:00Z',
            lost: 12,
            reason: 'row-limit',
          },
        ],
      }),
    );
    const page = await client.account.auditLog.list();
    expect(page.complete).toBe(false);
    expect(page.nextCursor).toBe('next-1');
    expect(page.gaps).toEqual([
      {
        from: '2026-12-08T10:00:00.000Z',
        to: '2026-12-08T10:05:00.000Z',
        lost: null,
        reason: 'store-unavailable',
      },
      { from: '2026-09-01T00:00:00Z', to: '2026-09-02T00:00:00Z', lost: 12, reason: 'row-limit' },
    ]);
  });

  it('follows nextCursor with the same filters until it is null', async () => {
    const { rec, client } = answering((call) =>
      json(
        call.query.cursor === undefined
          ? { ...AUDIT_LOG_PAGE, next_cursor: 'p2' }
          : { ...AUDIT_LOG_PAGE, next_cursor: null },
      ),
    );
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await client.account.auditLog.list({ action: 'computer.*', cursor });
      for (const e of page.entries) seen.push(e.id);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(['aud_1042', 'aud_1042']);
    expect(rec.calls.map((c) => c.query)).toEqual([
      { action: 'computer.*' },
      { action: 'computer.*', cursor: 'p2' },
    ]);
  });

  it.each([
    ['limit 0', { limit: 0 }, /limit must be a whole number from 1 to 200/],
    ['limit 201', { limit: 201 }, /limit must be a whole number from 1 to 200/],
    ['limit 1.5', { limit: 1.5 }, /limit must be a whole number/],
    ['an empty actor', { actor: '' }, /actor must be 1 to 254 printable characters/],
    ['a long target', { target: 'x'.repeat(255) }, /target must be 1 to 254/],
    ['a control character', { action: 'computer.\nstart' }, /action must be 1 to 254 printable/],
    ['a zoneless time', { from: '2026-12-01T00:00:00' }, /from must be an RFC 3339 timestamp/],
    ['an invalid Date', { to: new Date('nope') }, /to is an Invalid Date/],
    ['an empty cursor', { cursor: '' }, /cursor must be the nextCursor/],
    ['a format', { format: 'csv' }, /format is for an export/],
  ])('refuses %s before sending anything', async (_, args, message) => {
    const { rec, client } = answering(() => json(AUDIT_LOG_PAGE));
    const err = await client.account.auditLog
      .list(args as Parameters<AuditLog['list']>[0])
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toMatch(message);
    expect(rec.calls).toHaveLength(0);
  });

  it.each([
    ['complete missing', { ...AUDIT_LOG_PAGE, complete: undefined }, /complete must be a boolean/],
    ['entries not a list', { ...AUDIT_LOG_PAGE, entries: {} }, /entries must be an array/],
    [
      'a numeric cursor',
      { ...AUDIT_LOG_PAGE, next_cursor: 7 },
      /next_cursor must be null or a nonempty string/,
    ],
    [
      'a zoneless time',
      { ...AUDIT_LOG_PAGE, entries: [{ ...AUDIT_ENTRY, time: '2026-12-08 14:03:11' }] },
      /entries\[0\]\.time must be an RFC 3339 UTC timestamp/,
    ],
    [
      'an actor without a via',
      {
        ...AUDIT_LOG_PAGE,
        entries: [{ ...AUDIT_ENTRY, actor: { ...AUDIT_ENTRY.actor, via: undefined } }],
      },
      /entries\[0\]\.actor\.via must be a nonempty string/,
    ],
    [
      'a negative loss',
      {
        ...AUDIT_LOG_PAGE,
        gaps: [{ from: AUDIT_ENTRY.time, to: AUDIT_ENTRY.time, lost: -1, reason: 'row-limit' }],
      },
      /gaps\[0\]\.lost must be null or a nonnegative safe integer/,
    ],
    ['no retention', { ...AUDIT_LOG_PAGE, retention_days: 0 }, /retention_days must be a positive/],
  ])('refuses a page with %s rather than guessing', async (_, body, message) => {
    const { client } = answering(() => json(body));
    const err = await client.account.auditLog.list().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MandalaError);
    expect((err as Error).message).toMatch(message);
    expect((err as Error).message).toMatch(/GET account\/audit/);
  });

  it('keeps an open-set action, result and via the SDK does not know yet', async () => {
    const { client } = answering(() =>
      json({
        ...AUDIT_LOG_PAGE,
        entries: [
          {
            ...AUDIT_ENTRY,
            action: 'thing.new_verb',
            result: 'later',
            actor: { ...AUDIT_ENTRY.actor, type: 'robot', via: 'carrier-pigeon' },
          },
        ],
      }),
    );
    const [entry] = (await client.account.auditLog.list()).entries;
    expect(entry).toMatchObject({
      action: 'thing.new_verb',
      result: 'later',
      actor: { type: 'robot', via: 'carrier-pigeon' },
    });
  });

  it('decodes an entry the platform wrote on its own: a system actor, no person, no target', async () => {
    const { client } = answering(() =>
      json({
        ...AUDIT_LOG_PAGE,
        entries: [
          {
            id: 'aud_2001',
            time: '2026-12-09T03:00:00.000Z',
            action: 'result.evicted',
            target: null,
            result: 'ok',
            actor: {
              type: 'system',
              id: 'result-store',
              email: null,
              role: null,
              via: 'system',
              key_id: null,
              operator: null,
              ip: null,
            },
            detail: 'objects=3 (artifacts=1, results=2), bytes=4096',
          },
        ],
      }),
    );
    const [entry] = (await client.account.auditLog.list({ action: 'result.evicted' })).entries;
    expect(entry).toMatchObject({
      action: 'result.evicted',
      target: null,
      actor: {
        type: 'system',
        id: 'result-store',
        email: null,
        role: null,
        via: 'system',
        keyId: null,
        operator: null,
        ip: null,
      },
    });
  });

  it.each([
    [403, PermissionDeniedError],
    [503, UnavailableError],
  ] as const)('maps HTTP %s to its error, without retrying', async (status, ErrorType) => {
    const { rec, client } = answering(() =>
      errorJson(status, 'The audit log cannot be read right now.'),
    );
    const err = await client.account.auditLog.list().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ErrorType);
    expect(rec.calls).toHaveLength(1);
  });
});

describe('client.account.auditLog.export', () => {
  it('asks for CSV by default and answers the text with paging and completeness', async () => {
    const { rec, client } = answering(() => auditLogExport(undefined, { 'x-next-cursor': 'more' }));
    const out = await client.account.auditLog.export();
    expect(rec.routes()).toEqual([['GET', 'account/audit/export']]);
    expect(rec.last().query).toEqual({});
    expect(out.format).toBe('csv');
    expect(out.text).toBe(AUDIT_LOG_CSV);
    expect(new TextDecoder().decode(out.bytes)).toBe(AUDIT_LOG_CSV);
    expect(out.contentType).toBe('text/csv; charset=utf-8');
    expect(out.filename).toBe('audit-log.csv');
    expect(out.nextCursor).toBe('more');
    expect(out.complete).toBe(true);
  });

  it('sends every filter and the format, and reads JSON Lines', async () => {
    const { rec, client } = answering((call) => auditLogExport(call.query.format));
    const out = await client.account.auditLog.export({
      from: '2026-12-01',
      to: new Date('2026-12-09T00:00:00Z'),
      actor: 'usr-1',
      action: 'api_key.*',
      target: 'key-1',
      cursor: 'c',
      format: 'jsonl',
    });
    expect(rec.last().query).toEqual({
      from: '2026-12-01',
      to: '2026-12-09T00:00:00.000Z',
      actor: 'usr-1',
      action: 'api_key.*',
      target: 'key-1',
      cursor: 'c',
      format: 'jsonl',
    });
    expect(out.format).toBe('jsonl');
    expect(out.nextCursor).toBeNull();
    expect(
      out.text
        .trimEnd()
        .split('\n')
        .map((l) => JSON.parse(l)),
    ).toEqual([AUDIT_ENTRY]);
  });

  it.each([
    ['false', false],
    ['TRUE', true],
    [undefined, false],
  ])(
    'reads X-Audit-Complete %s as %s: only an explicit true is whole',
    async (header, complete) => {
      const { client } = answering(
        () =>
          new Response(AUDIT_LOG_CSV, {
            headers: {
              'content-type': 'text/csv',
              ...(header === undefined ? {} : { 'x-audit-complete': header }),
            },
          }),
      );
      expect((await client.account.auditLog.export()).complete).toBe(complete);
    },
  );

  it('refuses a body that is not the format asked for', async () => {
    const { client } = answering(
      () =>
        new Response('<html>portal</html>', {
          headers: { 'content-type': 'text/html' },
        }),
    );
    await expect(client.account.auditLog.export()).rejects.toThrow(
      /expected text\/csv from GET account\/audit\/export, got text\/html/,
    );
    const jsonl = answering(() => auditLogExport(undefined));
    await expect(jsonl.client.account.auditLog.export({ format: 'jsonl' })).rejects.toThrow(
      /expected application\/x-ndjson/,
    );
  });

  it.each([
    ['a limit', { limit: 10 }, /an export takes no limit/],
    ['an unknown format', { format: 'xlsx' }, /format must be csv or jsonl/],
    ['an empty target', { target: '' }, /target must be 1 to 254/],
  ])('refuses %s before sending anything', async (_, args, message) => {
    const { rec, client } = answering(() => auditLogExport(undefined));
    const err = await client.account.auditLog
      .export(args as Parameters<AuditLog['export']>[0])
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ValidationError);
    expect((err as Error).message).toMatch(message);
    expect(rec.calls).toHaveLength(0);
  });

  it('maps a 403 to PermissionDeniedError', async () => {
    const { client } = answering(() => errorJson(403, 'Owners only.'));
    await expect(client.account.auditLog.export()).rejects.toBeInstanceOf(PermissionDeniedError);
  });
});

describe('the README audit log example', () => {
  // Review round 1: the example computed `from` inside the paging loop, so
  // each page asked about a later window than the cursor belonged to and
  // entries near the boundary were silently skipped.
  it('fixes the filters before the loop and sends the same ones with every cursor', () => {
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    const section = readme.slice(readme.indexOf('### Audit log'));
    const example = section.slice(section.indexOf('```ts'), section.indexOf('```\n', 6));
    const loop = example.slice(example.indexOf('do {'));
    expect(loop).toContain('list({ ...filters, cursor })');
    expect(loop).not.toMatch(/new Date|Date\.now/);
  });
});
