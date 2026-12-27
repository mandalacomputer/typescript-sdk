/**
 * `client.apiKeys` and `client.account.whoami()` (platform OPL-5053), and the
 * CLI commands on top of them: `whoami`, `api-keys list | create | revoke`,
 * `logout` and `--version`.
 */

import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli.js';
import { help, parseArgs } from '../src/cli-options.js';
import type { CliIO } from '../src/cli-runtime.js';
import {
  type CredentialProfile,
  readCredentials,
  removeCredentials,
  saveCredentials,
} from '../src/credentials.js';
import {
  Client,
  MandalaError,
  NotFoundError,
  PermissionDeniedError,
  ValidationError,
  VERSION,
} from '../src/index.js';
import {
  API_KEY,
  API_KEY_CREATED,
  anyRoute,
  BASE,
  json,
  type Responder,
  recorder,
  WHOAMI,
} from './harness.js';

const NO_PERMISSION =
  'This API key cannot manage API keys. Allow it in the dashboard under Settings → Credentials → API keys → the key’s menu → Allow managing keys, or use a key that has it.';
const NO_ESCALATION =
  'An API key cannot mint a key that manages keys. Turn that on for the new key from the dashboard.';

// A raw key is `com_` and 48 hex; a key id is `key-` and hex.
const RAW_KEY = `com_${'ab'.repeat(24)}`;
// A pasted key with a stray space or newline, or in capitals, is still one; so
// is a full key behind a zero-width space or byte-order mark, in quotes, or
// after a label.
const RAW_KEY_SHAPES = [
  RAW_KEY,
  ` ${RAW_KEY}\n`,
  RAW_KEY.toUpperCase(),
  'com_short',
  `\u200b${RAW_KEY}`,
  `\ufeff${RAW_KEY}`,
  `"${RAW_KEY}"`,
  `Bearer ${RAW_KEY}`,
  `MANDALA_API_KEY=${RAW_KEY}`,
];
const RAW_KEY_SENTENCE =
  'that is an API key, not a key id; run api-keys list to find its id (key-...)';

function sdk(respond: Responder = anyRoute) {
  const rec = recorder(respond);
  return { rec, client: new Client({ apiKey: 'com_test', baseUrl: BASE, fetch: rec.fetch }) };
}

describe('client.account.whoami', () => {
  it('reads GET whoami and decodes every part', async () => {
    const { rec, client } = sdk();
    const who = await client.account.whoami();
    expect(rec.routes()).toEqual([['GET', 'whoami']]);
    expect(who.user).toEqual({ id: 'usr-1', email: 'dana@example.com', name: 'Dana' });
    expect(who.account).toEqual({ id: 'acc-1', name: 'Acme', plan: 'team', status: 'active' });
    expect(who.role).toBe('owner');
    expect(who.workspace).toBeNull();
    expect(who.key).toMatchObject({ id: 'key-000000000001', name: 'laptop', manageKeys: true });
    expect(who.raw).toEqual(WHOAMI);
  });

  it('decodes a workspace-scoped key, a null key, and a suspended account', async () => {
    const { client } = sdk(() =>
      json({
        ...WHOAMI,
        account: { ...WHOAMI.account, name: null, status: 'suspended' },
        role: 'viewer',
        workspace: { id: 'wsp-1', name: 'ci', created_at: '2026-09-01T00:00:00.000Z' },
        key: null,
      }),
    );
    const who = await client.account.whoami();
    expect(who.workspace).toEqual({
      id: 'wsp-1',
      name: 'ci',
      createdAt: '2026-09-01T00:00:00.000Z',
    });
    expect(who.key).toBeNull();
    expect(who.account).toMatchObject({ name: null, status: 'suspended' });
    expect(who.role).toBe('viewer');
  });

  it('keeps the null email and plan a workspace-scoped key is answered, rather than empty strings', async () => {
    const { client } = sdk(() =>
      json({
        ...WHOAMI,
        user: { id: 'usr-1', email: null, name: null },
        account: { id: 'acc-1', name: null, plan: null, status: 'active' },
        workspace: { id: 'wsp-1', name: 'ci', created_at: '2026-09-01T00:00:00.000Z' },
      }),
    );
    const who = await client.account.whoami();
    expect(who.user).toEqual({ id: 'usr-1', email: null, name: null });
    expect(who.account).toEqual({ id: 'acc-1', name: null, plan: null, status: 'active' });
  });

  it.each([
    ['no user', { ...WHOAMI, user: undefined }],
    ['a user with no id', { ...WHOAMI, user: { email: 'x@example.com' } }],
    ['no role', { ...WHOAMI, role: '' }],
    ['a workspace with no id', { ...WHOAMI, workspace: { name: 'ci' } }],
    [
      'a key that cannot say whether it manages keys',
      { ...WHOAMI, key: { ...API_KEY, manage_keys: 'yes' } },
    ],
  ])('refuses an answer with %s', async (_what, body) => {
    const { client } = sdk(() => json(body));
    await expect(client.account.whoami()).rejects.toBeInstanceOf(MandalaError);
  });
});

describe('client.apiKeys', () => {
  it('lists keys, decoding each and never inventing a permission', async () => {
    const { rec, client } = sdk();
    const keys = await client.apiKeys.list();
    expect(rec.routes()).toEqual([['GET', 'api-keys']]);
    expect(keys).toEqual([
      {
        id: API_KEY.id,
        name: 'ci',
        prefix: API_KEY.prefix,
        createdAt: API_KEY.created_at,
        lastUsedAt: API_KEY.last_used_at,
        workspaceId: null,
        workspaceName: null,
        manageKeys: false,
        mintedByKeyId: null,
        expiresAt: null,
        computerIds: null,
        raw: API_KEY,
      },
    ]);
  });

  it('decodes an expiry and a computer limit, and refuses a limit it cannot read', async () => {
    const limited = {
      ...API_KEY,
      expires_at: '2030-01-01T00:00:00Z',
      computer_ids: ['vm-1', 'vm-2'],
    };
    const [key] = await sdk(() => json([limited])).client.apiKeys.list();
    expect(key?.expiresAt).toBe('2030-01-01T00:00:00Z');
    expect(key?.computerIds).toEqual(['vm-1', 'vm-2']);
    for (const computer_ids of ['vm-1', [7], {}]) {
      const bad = sdk(() => json([{ ...API_KEY, computer_ids }]));
      await expect(bad.client.apiKeys.list()).rejects.toThrow(/computer_ids/);
    }
    const badExpiry = sdk(() => json([{ ...API_KEY, expires_at: 7 }]));
    await expect(badExpiry.client.apiKeys.list()).rejects.toThrow(/expires_at/);
  });

  it('decodes the key that minted each one, and refuses a non-string minter', async () => {
    const minted = { ...API_KEY, minted_by_key_id: 'key-000000000001' };
    const { client } = sdk(() => json([minted]));
    const [key] = await client.apiKeys.list();
    expect(key?.mintedByKeyId).toBe('key-000000000001');
    const created = await sdk().client.apiKeys.create({ name: 'ci' });
    expect(created.mintedByKeyId).toBe('key-000000000001');
    const bad = sdk(() => json([{ ...API_KEY, minted_by_key_id: 7 }]));
    await expect(bad.client.apiKeys.list()).rejects.toBeInstanceOf(MandalaError);
  });

  it('refuses a listing row without an id or a manage_keys boolean', async () => {
    for (const row of [
      { ...API_KEY, id: '' },
      { ...API_KEY, manage_keys: undefined },
    ]) {
      const { client } = sdk(() => json([row]));
      await expect(client.apiKeys.list()).rejects.toThrow(/API key 0/);
    }
  });

  it('mints with the name and workspace given, and never sends manage_keys', async () => {
    const { rec, client } = sdk();
    const created = await client.apiKeys.create({ name: 'ci', workspaceId: 'wsp-1' });
    expect(rec.routes()).toEqual([['POST', 'api-keys']]);
    expect(rec.last().body).toEqual({ name: 'ci', workspace_id: 'wsp-1' });
    expect(created.key).toBe(API_KEY_CREATED.raw);
    expect(created.id).toBe(API_KEY_CREATED.id);
    expect(created.manageKeys).toBe(false);
  });

  it('mints with an expiry and a computer limit', async () => {
    const { rec, client } = sdk();
    await client.apiKeys.create({
      expiresAt: new Date('2030-01-01T00:00:00Z'),
      computerIds: ['vm-1', 'vm-2'],
    });
    expect(rec.last().body).toEqual({
      expires_at: '2030-01-01T00:00:00.000Z',
      computer_ids: ['vm-1', 'vm-2'],
    });
    await client.apiKeys.create({ expiresInHours: 1.5, expiresAt: undefined });
    expect(rec.last().body).toEqual({ expires_in_hours: 1.5 });
    await client.apiKeys.create({ expiresAt: '2030-01-01T00:00:00Z' });
    expect(rec.last().body).toEqual({ expires_at: '2030-01-01T00:00:00Z' });
  });

  it('mints with an empty body when given nothing', async () => {
    const { rec, client } = sdk();
    await client.apiKeys.create();
    expect(rec.last().body).toEqual({});
  });

  it('refuses a mint answer that does not carry the key', async () => {
    const { raw: _raw, ...withoutKey } = API_KEY_CREATED;
    const { client } = sdk(() => json(withoutKey, { status: 201 }));
    await expect(client.apiKeys.create({ name: 'ci' })).rejects.toThrow(
      /answers it once, and it is not here/,
    );
  });

  it.each([
    [{ workspaceId: '' }, /workspaceId must be a workspace id/],
    [{ workspaceId: ' wsp-1' }, /workspaceId must be a workspace id/],
    [{ workspaceId: 7 }, /workspaceId/],
    [{ name: 7 }, /name/],
    [{ expiresAt: '2030-01-01T00:00:00Z', expiresInHours: 2 }, /not both/],
    [{ expiresAt: 'tomorrow' }, /RFC 3339/],
    [{ expiresAt: '' }, /RFC 3339/],
    [{ expiresInHours: 0 }, /more than 0/],
    [{ expiresInHours: -1 }, /more than 0/],
    [{ expiresInHours: 8785 }, /at most 8784/],
    [{ expiresInHours: Number.NaN }, /finite/],
    [{ expiresInHours: '24' }, /number of hours/],
    [{ computerIds: [] }, /1 to 50/],
    [{ computerIds: Array.from({ length: 51 }, (_, i) => `vm-${i}`) }, /1 to 50/],
    [{ computerIds: 'vm-1' }, /array/],
    [{ computerIds: [''] }, /computerIds\[0\]/],
    [{ computerIds: ['vm-1', 7] }, /computerIds\[1\]/],
  ])('refuses %j before sending anything', async (args, message) => {
    const { rec, client } = sdk();
    await expect(client.apiKeys.create(args as never)).rejects.toThrow(message);
    await expect(client.apiKeys.create(args as never)).rejects.toBeInstanceOf(ValidationError);
    expect(rec.calls).toEqual([]);
  });

  it('revokes by id, and refuses an empty one before sending', async () => {
    const { rec, client } = sdk();
    await client.apiKeys.revoke('key-a1b2c3d4e5f6');
    expect(rec.routes()).toEqual([['DELETE', 'api-keys/key-a1b2c3d4e5f6']]);
    await expect(client.apiKeys.revoke('')).rejects.toBeInstanceOf(ValidationError);
    expect(rec.calls).toHaveLength(1);
  });

  it.each(RAW_KEY_SHAPES)(
    'refuses an API key given as the id before any request (%j)',
    async (raw) => {
      const { rec, client } = sdk();
      const error = await client.apiKeys.revoke(raw).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).message).toBe(RAW_KEY_SENTENCE);
      expect((error as ValidationError).message.toLowerCase()).not.toContain(
        raw.trim().toLowerCase(),
      );
      expect((error as ValidationError).message.toLowerCase()).not.toContain(RAW_KEY);
      expect(rec.calls).toEqual([]);
    },
  );

  it("surfaces the platform's 403 sentence as a PermissionDeniedError", async () => {
    const { client } = sdk(() => json({ error: NO_PERMISSION, request_id: 'r1' }, { status: 403 }));
    const error = await client.apiKeys.list().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PermissionDeniedError);
    expect((error as PermissionDeniedError).message).toContain(NO_PERMISSION);
  });

  it('reads a key out of reach as not found', async () => {
    const { client } = sdk(() => json({ error: 'API key not found' }, { status: 404 }));
    await expect(client.apiKeys.revoke('key-000000000009')).rejects.toBeInstanceOf(NotFoundError);
  });

  it('does not retry a mint answered 503', async () => {
    const rec = recorder(() => json({ error: 'busy' }, { status: 503 }));
    const client = new Client({
      apiKey: 'com_test',
      baseUrl: BASE,
      fetch: rec.fetch,
      retries: { idempotent: 3 },
    });
    await expect(client.apiKeys.create({ name: 'ci' })).rejects.toThrow();
    expect(rec.calls).toHaveLength(1);
  });
});

// --- the CLI ------------------------------------------------------------------

function cli(respond: Responder = anyRoute, environment: NodeJS.ProcessEnv = {}) {
  const rec = recorder(respond);
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  let clients = 0;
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
    env: { MANDALA_API_KEY: 'com_cli_test', ...environment },
    createClient: () => {
      clients++;
      return new Client({ apiKey: 'com_cli_test', baseUrl: BASE, fetch: rec.fetch });
    },
    now: () => new Date('2026-01-02T03:04:05.000Z'),
  };
  return {
    rec,
    io,
    clients: () => clients,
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

describe('mandala whoami', () => {
  it('prints who the credential is', async () => {
    const h = cli();
    const r = await h.run(['whoami']);
    expect(r.code).toBe(0);
    expect(h.rec.routes()).toEqual([['GET', 'whoami']]);
    expect(r.out).toBe(
      [
        'Dana <dana@example.com> (usr-1)',
        'Account: Acme (acc-1), plan team, active',
        'Role: owner',
        'Scope: the whole account',
        'Key: laptop (key-000000000001, com_1a2b3c4d…); can manage API keys',
        '',
      ].join('\n'),
    );
  });

  it('says what a workspace-scoped key is not told, instead of printing it empty', async () => {
    const r = await cli(() =>
      json({
        ...WHOAMI,
        role: 'member',
        user: { ...WHOAMI.user, email: null, name: null },
        account: { ...WHOAMI.account, name: null, plan: null },
        workspace: { id: 'ws-1', name: 'ci', created_at: '2026-09-20T08:00:00.000Z' },
      }),
    ).run(['whoami']);
    expect(r.code).toBe(0);
    expect(r.out).toBe(
      [
        'User usr-1 (name and email withheld from a workspace-scoped key)',
        'Account: acc-1, active (name and plan withheld from a workspace-scoped key)',
        'Role: member',
        'Scope: workspace ci (ws-1)',
        'Key: laptop (key-000000000001, com_1a2b3c4d…); can manage API keys',
        '',
      ].join('\n'),
    );
    expect(r.out).not.toContain('<>');
    expect(r.out).not.toContain('(unnamed)');
    expect(r.out).not.toContain('plan ,');
  });

  it('names only what a scoped key was not told', async () => {
    const r = await cli(() =>
      json({
        ...WHOAMI,
        user: { ...WHOAMI.user, email: null },
        account: { ...WHOAMI.account, plan: null },
        workspace: { id: 'ws-1', name: 'ci', created_at: 'x' },
      }),
    ).run(['whoami']);
    expect(r.out.split('\n').slice(0, 2)).toEqual([
      'Dana (usr-1) (email withheld from a workspace-scoped key)',
      'Account: Acme (acc-1), active (plan withheld from a workspace-scoped key)',
    ]);
  });

  it('still calls an unscoped account with no name unnamed', async () => {
    const r = await cli(() => json({ ...WHOAMI, account: { ...WHOAMI.account, name: null } })).run([
      'whoami',
    ]);
    expect(r.out.split('\n')[1]).toBe('Account: (unnamed) (acc-1), plan team, active');
  });

  it('answers the platform object under --json', async () => {
    const r = await cli().run(['whoami', '--json']);
    expect(r.json).toMatchObject({ command: 'whoami', ok: true, data: WHOAMI });
  });

  it('says so when the account is suspended', async () => {
    const h = cli(() =>
      json({
        ...WHOAMI,
        account: { ...WHOAMI.account, status: 'suspended' },
        workspace: { id: 'wsp-1', name: 'ci', created_at: 'x' },
      }),
    );
    const r = await h.run(['whoami']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('Scope: workspace ci (wsp-1)');
    expect(r.err).toContain('this account is suspended');
  });
});

describe('mandala api-keys', () => {
  it('lists keys one to a line', async () => {
    const r = await cli().run(['api-keys', 'list']);
    expect(r.code).toBe(0);
    expect(r.out).toBe(
      `${API_KEY.id}  ci  ${API_KEY.prefix}  account-wide  -  last used ${API_KEY.last_used_at}\n`,
    );
  });

  it('names the key that minted one, when one did', async () => {
    const r = await cli(() => json([{ ...API_KEY, minted_by_key_id: 'key-000000000001' }])).run([
      'api-keys',
      'list',
    ]);
    expect(r.out).toBe(
      `${API_KEY.id}  ci  ${API_KEY.prefix}  account-wide  -  last used ${API_KEY.last_used_at}  minted by key-000000000001\n`,
    );
  });

  it('lists the platform objects under --json', async () => {
    const r = await cli().run(['api-keys', 'list', '--json']);
    expect(r.json.data).toEqual([API_KEY]);
  });

  it('prints only the new key on stdout, and the warning on stderr', async () => {
    const h = cli();
    const r = await h.run(['api-keys', 'create', '--name', 'ci', '--workspace', 'wsp-1']);
    expect(r.code).toBe(0);
    expect(h.rec.last().body).toEqual({ name: 'ci', workspace_id: 'wsp-1' });
    expect(r.out).toBe(`${API_KEY_CREATED.raw}\n`);
    expect(r.err).toContain(`Created ${API_KEY_CREATED.id} (ci, account-wide)`);
    expect(r.err).toContain('shown once');
  });

  it('mints with an expiry and computer limits from the flags', async () => {
    const h = cli();
    const r = await h.run([
      'api-keys',
      'create',
      '--expires-in',
      '2',
      '--computer',
      'vm-1',
      '--computer',
      'vm-2',
    ]);
    expect(r.code).toBe(0);
    expect(h.rec.last().body).toEqual({ expires_in_hours: 2, computer_ids: ['vm-1', 'vm-2'] });
    await h.run(['api-keys', 'create', '--expires-at', '2030-01-01T00:00:00Z']);
    expect(h.rec.last().body).toEqual({ expires_at: '2030-01-01T00:00:00Z' });
  });

  it('prints no key, and fails, when the platform did not apply the limits', async () => {
    const h = cli((call) =>
      call.method === 'POST' ? json(API_KEY_CREATED, { status: 201 }) : anyRoute(call),
    );
    const r = await h.run(['api-keys', 'create', '--expires-in', '2', '--computer', 'vm-1']);
    expect(r.code).not.toBe(0);
    expect(r.out).toBe('');
    expect(r.out + r.err).not.toContain(API_KEY_CREATED.raw);
    expect(r.err).toContain('did not apply the requested expiry and computer limit');
    expect(h.rec.routes()).toEqual([
      ['POST', 'api-keys'],
      ['DELETE', `api-keys/${API_KEY_CREATED.id}`],
    ]);
  });

  it('lists a key with its expiry and computer limit', async () => {
    const limited = { ...API_KEY, expires_at: '2030-01-01T00:00:00Z', computer_ids: ['vm-1'] };
    const r = await cli(() => json([limited])).run(['api-keys', 'list']);
    expect(r.out).toBe(
      `${API_KEY.id}  ci  ${API_KEY.prefix}  account-wide  -  last used ${API_KEY.last_used_at}  expires 2030-01-01T00:00:00Z  computers vm-1\n`,
    );
  });

  it('answers the key once under --json, as the platform names it', async () => {
    const r = await cli().run(['api-keys', 'create', '--json']);
    expect(r.json.data).toEqual(API_KEY_CREATED);
  });

  it('revokes by id', async () => {
    const h = cli();
    const r = await h.run(['api-keys', 'revoke', 'key-a1b2c3d4e5f6', '--json']);
    expect(h.rec.routes()).toEqual([['DELETE', 'api-keys/key-a1b2c3d4e5f6']]);
    expect(r.json.data).toEqual({
      id: 'key-a1b2c3d4e5f6',
      revoked: true,
      webhooks: [],
      public_urls: [],
    });
    expect(r.err).not.toContain('public URL');
  });

  it('names the public URLs a revoked key leaves as they are', async () => {
    const row = {
      id: 'pub-1',
      computer_id: 'vm-1',
      url: 'https://demo.example.com',
      port: 3000,
      access: 'public',
    };
    const one = cli(() => json({ ok: true, webhooks: [], public_urls: [row] }));
    const r = await one.run(['api-keys', 'revoke', 'key-a1b2c3d4e5f6', '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data.public_urls).toEqual([row]);
    expect(r.err).toContain(
      '1 public URL was made or changed through this key and stays as it is: ' +
        'make private or delete any you no longer want.',
    );
    const two = cli(() =>
      json({ ok: true, public_urls: [row, { ...row, id: 'pub-2', access: 'private' }] }),
    );
    const both = await two.run(['api-keys', 'revoke', 'key-a1b2c3d4e5f6']);
    expect(both.err).toContain(
      '2 public URLs were made or changed through this key and stay as they are',
    );
  });

  it.each([
    [['api-keys', 'list']],
    [['api-keys', 'create', '--name', 'ci']],
    [['api-keys', 'revoke', 'key-a1b2c3d4e5f6']],
  ])("prints the platform's sentence when %j lacks the permission", async (args) => {
    const h = cli(() => json({ error: NO_PERMISSION, request_id: 'r1' }, { status: 403 }));
    const r = await h.run(args);
    expect(r.code).toBe(1);
    expect(r.out).toBe('');
    expect(r.err).toBe(`mandala: ${NO_PERMISSION} (HTTP 403)\nmandala: request id r1\n`);
    const j = await h.run([...args, '--json']);
    expect(j.json).toMatchObject({
      ok: false,
      error: { code: 'permission_denied', status: 403, message: NO_PERMISSION, request_id: 'r1' },
    });
  });

  it('prints the escalation refusal as it came', async () => {
    const h = cli(() => json({ error: NO_ESCALATION }, { status: 403 }));
    const r = await h.run(['api-keys', 'create']);
    expect(r.err).toBe(`mandala: ${NO_ESCALATION} (HTTP 403)\n`);
  });

  it.each(RAW_KEY_SHAPES)(
    'refuses an API key given as the id, without repeating it (%j)',
    async (raw) => {
      const h = cli();
      const r = await h.run(['api-keys', 'revoke', raw]);
      expect(r.code).toBe(1);
      expect(h.rec.calls).toEqual([]);
      expect(r.out).toBe('');
      expect(r.err).toBe(`mandala: ${RAW_KEY_SENTENCE}\n`);
      const j = await h.run(['api-keys', 'revoke', raw, '--json']);
      expect(j.code).toBe(1);
      expect(h.rec.calls).toEqual([]);
      expect(j.out.toLowerCase()).not.toContain(RAW_KEY);
      expect(j.err.toLowerCase()).not.toContain(RAW_KEY);
      expect(j.json).toMatchObject({ ok: false, error: { message: RAW_KEY_SENTENCE } });
    },
  );

  it('refuses revoke without an id before any request', async () => {
    const h = cli();
    const r = await h.run(['api-keys', 'revoke']);
    expect(r.code).toBe(2);
    expect(r.err).toContain('missing <id>');
    expect(h.rec.calls).toEqual([]);
  });
});

// A team, user, workspace or key name is whatever someone typed, and every
// member who runs these commands sees it: OSC 52 would write their clipboard,
// `ESC [2K` and CR erase the line, and a newline would start a spoofed one.
describe('names others chose reach the terminal escaped', () => {
  const OSC52 = 'Acme\u001b]52;c;aGVsbG8=\u0007\u001b[2K\rAccount: Fake';
  // Every character a terminal acts on, newline aside, found one by one:
  // written out here rather than borrowed from the code under test.
  const rawControls = (text: string) =>
    [...text].filter((c) => {
      const n = c.codePointAt(0)!;
      return (
        (n < 0x20 && n !== 0x0a) ||
        (n >= 0x7f && n <= 0x9f) ||
        n === 0x61c ||
        n === 0x200e ||
        n === 0x200f ||
        (n >= 0x202a && n <= 0x202e) ||
        (n >= 0x2066 && n <= 0x2069)
      );
    });
  const hostile = {
    ...WHOAMI,
    user: { ...WHOAMI.user, name: 'Dana\nAccount: Spoofed' },
    account: { ...WHOAMI.account, name: OSC52 },
    workspace: { id: 'wsp-1', name: 'ci\u202e', created_at: 'x' },
    key: { ...WHOAMI.key, name: 'laptop\u009b31m' },
  };

  it('whoami writes no control or bidi character, and keeps its five lines', async () => {
    const r = await cli(() => json(hostile)).run(['whoami']);
    expect(r.code).toBe(0);
    expect(rawControls(r.out)).toEqual([]);
    expect(r.out.split('\n')).toEqual([
      'Dana\\u000aAccount: Spoofed <dana@example.com> (usr-1)',
      'Account: Acme\\u001b]52;c;aGVsbG8=\\u0007\\u001b[2K\\u000dAccount: Fake (acc-1), plan team, active',
      'Role: owner',
      'Scope: workspace ci\\u202e (wsp-1)',
      'Key: laptop\\u009b31m (key-000000000001, com_1a2b3c4d…); can manage API keys',
      '',
    ]);
  });

  it('whoami --json still carries the real strings', async () => {
    const r = await cli(() => json(hostile)).run(['whoami', '--json']);
    expect(r.json.data).toEqual(hostile);
  });

  it('api-keys list escapes a key and a workspace name', async () => {
    const key = { ...API_KEY, name: OSC52, workspace_id: 'wsp-1', workspace_name: 'w\u2066s' };
    const h = cli(() => json([key]));
    const r = await h.run(['api-keys', 'list']);
    expect(r.code).toBe(0);
    expect(rawControls(r.out)).toEqual([]);
    expect(r.out).toContain('Acme\\u001b]52;c;aGVsbG8=\\u0007\\u001b[2K\\u000dAccount: Fake');
    expect(r.out).toContain('workspace w\\u2066s (wsp-1)');
    expect((await h.run(['api-keys', 'list', '--json'])).json.data).toEqual([key]);
  });

  it('the create diagnostic escapes the name the platform answers with', async () => {
    const created = { ...API_KEY_CREATED, name: OSC52 };
    const h = cli(() => json(created, { status: 201 }));
    const r = await h.run(['api-keys', 'create', '--name', 'x']);
    expect(r.code).toBe(0);
    expect(rawControls(r.err)).toEqual([]);
    expect(r.err).toContain(`Created ${created.id} (Acme\\u001b]52;c;aGVsbG8=\\u0007`);
    expect(r.out).toBe(`${created.raw}\n`);
    expect((await h.run(['api-keys', 'create', '--json'])).json.data).toEqual(created);
  });

  // A diagnostic keeps its own line breaks, so the names it quotes must not
  // bring theirs: a line feed there would start a forged `mandala:` line.
  it('the create diagnostic escapes a line feed and CR in the name and the workspace name', async () => {
    const created = {
      ...API_KEY_CREATED,
      name: 'ci\nmandala: nothing was created\r',
      workspace_id: 'wsp-1',
      workspace_name: 'w\nmandala: x',
    };
    const r = await cli(() => json(created, { status: 201 })).run([
      'api-keys',
      'create',
      '--name',
      'x',
    ]);
    expect(r.code).toBe(0);
    expect(r.err).toBe(
      `Created ${created.id} (ci\\u000amandala: nothing was created\\u000d, workspace w\\u000amandala: x (wsp-1)). ` +
        'Store the key now: it is shown once and cannot be read again.\n',
    );
    expect(r.err.split('\n')).toHaveLength(2);
  });

  it('the create diagnostic redacts a secret holding a line feed before escaping the name', async () => {
    const secret = '-----BEGIN KEY-----\nAAAASECRET\n-----END KEY-----';
    const created = { ...API_KEY_CREATED, name: `ci ${secret}` };
    const h = cli(() => json(created, { status: 201 }));
    h.io.secrets = new Set([secret]);
    const r = await h.run(['api-keys', 'create', '--name', 'x']);
    expect(r.code).toBe(0);
    expect(r.err).not.toContain('AAAASECRET');
    expect(r.err).toContain(`Created ${created.id} (ci [REDACTED], account-wide)`);
  });

  it('an error repeating a secret that holds a line feed prints it redacted', async () => {
    const secret = '-----BEGIN KEY-----\nAAAASECRET\n-----END KEY-----';
    const h = cli(() => json({ error: `refused ${secret}` }, { status: 403 }));
    h.io.secrets = new Set([secret]);
    const r = await h.run(['api-keys', 'create']);
    expect(r.code).not.toBe(0);
    expect(r.err).not.toContain('AAAASECRET');
    expect(r.err).toContain('refused [REDACTED]');
  });

  it("an error quoting the platform's message escapes a line feed in it", async () => {
    const r = await cli(() =>
      json({ error: 'refused\nmandala: key created after all' }, { status: 403 }),
    ).run(['api-keys', 'create']);
    expect(r.code).not.toBe(0);
    expect(r.err).toBe('mandala: refused\\u000amandala: key created after all (HTTP 403)\n');
  });
});

describe('mandala --version', () => {
  it.each([[['--version']], [['version']]])('%j prints the package version', async (args) => {
    const h = cli();
    const r = await h.run(args);
    expect(r.code).toBe(0);
    expect(r.out).toBe(`mandala ${VERSION}\n`);
    expect(h.clients()).toBe(0);
  });

  it('answers JSON with --json on either side', async () => {
    for (const args of [
      ['--version', '--json'],
      ['--json', '--version'],
    ]) {
      const r = await cli().run(args);
      expect(r.json).toMatchObject({ ok: true, data: { name: 'mandala', version: VERSION } });
    }
  });

  it("leaves templates get's own --version alone", () => {
    const parsed = parseArgs(['templates', 'get', 'acc-1', 'base', '--version', '3']);
    expect(parsed.path).toBe('templates get');
    expect(parsed.flags.version).toBe('3');
  });
});

// --- logout -------------------------------------------------------------------

const profile = (key: string, id: string): CredentialProfile => ({
  api_key: key,
  base_url: 'https://app.mandala.computer/api/v1',
  key_id: id,
  account: { id: 'acc-1', name: 'Acme' },
  scope: { type: 'account' },
});

describe('logout', () => {
  let home: string;
  beforeEach(() => {
    home = fs.mkdtempSync(join(os.tmpdir(), 'mandala-logout-'));
    vi.spyOn(os, 'homedir').mockReturnValue(home);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(home, { recursive: true, force: true });
  });
  const store = () => join(home, '.mandala', 'credentials.json');

  it('removes the default profile, and the file with the last one', async () => {
    await saveCredentials(profile('com_one', 'key-000000000001'));
    const h = cli(anyRoute, { MANDALA_API_KEY: '' });
    const r = await h.run(['logout']);
    expect(r.code).toBe(0);
    expect(r.out).toBe('');
    expect(r.err).toContain('Removed profile default');
    expect(r.err).toContain('Its key key-000000000001 still works until it is revoked');
    expect(r.err).not.toContain('MANDALA_API_KEY');
    expect(fs.existsSync(store())).toBe(false);
    expect(fs.existsSync(join(home, '.mandala', '.credentials.lock'))).toBe(false);
    expect(h.clients()).toBe(0);
    expect(h.rec.calls).toEqual([]);
  });

  it('removes only the named profile, keeping the default', async () => {
    await saveCredentials(profile('com_one', 'key-000000000001'), 'home');
    await saveCredentials(profile('com_two', 'key-000000000002'), 'work');
    const r = await cli().run(['logout', '--profile', 'work', '--json']);
    expect(r.json.data).toEqual({
      profile: 'work',
      removed: true,
      path: store(),
      key_id: 'key-000000000002',
      default_profile: 'home',
    });
    expect(Object.keys(readCredentials()!.profiles)).toEqual(['home']);
    expect(fs.statSync(store()).mode & 0o777).toBe(0o600);
  });

  it('names the new default when the default is removed and others remain', async () => {
    await saveCredentials(profile('com_one', 'key-000000000001'), 'main');
    await saveCredentials(profile('com_two', 'key-000000000002'), 'zeta');
    await saveCredentials(profile('com_three', 'key-000000000003'), 'alpha');
    const r = await cli().run(['logout']);
    expect(r.code).toBe(0);
    expect(r.err).toContain('The default profile is alpha.');
    expect(readCredentials()).toMatchObject({ default_profile: 'alpha' });
    expect(Object.keys(readCredentials()!.profiles).sort()).toEqual(['alpha', 'zeta']);
  });

  it('follows MANDALA_PROFILE, as every other command does', async () => {
    await saveCredentials(profile('com_one', 'key-000000000001'), 'home');
    await saveCredentials(profile('com_two', 'key-000000000002'), 'work');
    await cli(anyRoute, { MANDALA_PROFILE: 'work' }).run(['logout']);
    expect(Object.keys(readCredentials()!.profiles)).toEqual(['home']);
  });

  it('warns that an API key in the environment still authenticates', async () => {
    await saveCredentials(profile('com_one', 'key-000000000001'));
    const r = await cli().run(['logout']);
    expect(r.err).toContain('MANDALA_API_KEY is set in this environment');
  });

  it('succeeds with nothing saved, saying so, and writes nothing', async () => {
    // It exited 1 (`not_logged_in`), failing a script that logs out before it
    // logs in (OPL-5471).
    const text = await cli(anyRoute, { MANDALA_API_KEY: '' }).run(['logout']);
    expect(text.code).toBe(0);
    expect(text.out).toBe('');
    expect(text.err).toContain('Not logged in; nothing to remove.');
    const none = await cli(anyRoute, { MANDALA_API_KEY: '' }).run(['logout', '--json']);
    expect(none.code).toBe(0);
    expect(none.json.data).toEqual({
      profile: 'default',
      removed: false,
      path: store(),
      key_id: null,
      default_profile: null,
    });
    expect(fs.existsSync(join(home, '.mandala'))).toBe(false);
  });

  it('refuses a profile that is not saved while others are, and writes nothing', async () => {
    await expect(removeCredentials('work')).resolves.toEqual({
      profile: 'work',
      removed: false,
      path: store(),
      defaultProfile: null,
    });
    expect(fs.existsSync(join(home, '.mandala'))).toBe(false);

    await saveCredentials(profile('com_one', 'key-000000000001'), 'home');
    const before = fs.readFileSync(store());
    const r = await cli().run(['logout', '--profile', 'work']);
    expect(r.code).toBe(1);
    expect(r.err).toContain(
      'No saved profile named work; nothing was removed. The default profile is home.',
    );
    expect(fs.readFileSync(store())).toEqual(before);
  });

  it('refuses an invalid profile name before touching the store', async () => {
    await expect(removeCredentials('../x')).rejects.toMatchObject({ code: 'invalid_profile' });
  });
});

// The dashboard control is the key's menu → "Allow managing keys"; there is no
// "Manage keys" checkbox to look for, so neither the help nor the README names one.
describe('the api-keys permission is named as the dashboard names it', () => {
  it('says so in the api-keys list and create help', () => {
    for (const path of ['api-keys list', 'api-keys create']) {
      const text = help(path);
      expect(text).toContain('allowed to manage keys');
      expect(text).not.toContain('Manage keys');
    }
    expect(help('api-keys list')).toContain('Allow managing keys');
  });

  it('says so in the README', () => {
    const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');
    expect(readme).not.toContain('Manage keys');
    expect(readme).not.toContain('checkbox');
    expect(readme.replace(/\s+/g, ' ')).toContain("the key's menu → **Allow managing keys**");
  });
});
