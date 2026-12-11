/**
 * `client.account.policy()` and `client.account.updatePolicy()`: the account's
 * policy switches, read by any role and changed by an owner.
 */

import { describe, expect, it } from 'vitest';
import {
  type AccountPolicy,
  Client,
  MandalaError,
  PermissionDeniedError,
  UnavailableError,
  ValidationError,
} from '../src/index.js';
import {
  ACCOUNT_POLICY,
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

const NOTHING_SET = {
  disable_agent: false,
  disable_snapshot_schedules: false,
  require_mfa: false,
  locked_by_operator: [],
  pending: {},
};

describe('client.account.policy', () => {
  it('sends one bare GET and decodes every switch', async () => {
    const { rec, client } = answering(() => json(ACCOUNT_POLICY));
    const policy: AccountPolicy = await client.account.policy();
    expect(rec.routes()).toEqual([['GET', 'account/policy']]);
    expect(rec.last().query).toEqual({});
    expect(policy).toEqual({
      disableAgent: true,
      disableSnapshotSchedules: true,
      requireMfa: false,
      lockedByOperator: ['disable_agent'],
      pending: { disable_snapshot_schedules: 2 },
      raw: ACCOUNT_POLICY,
    });
  });

  it('keeps a switch name it does not know, and fields added later in raw', async () => {
    const { client } = answering(() =>
      json({ ...NOTHING_SET, locked_by_operator: ['disable_browsers'], disable_browsers: true }),
    );
    const policy = await client.account.policy();
    expect(policy.lockedByOperator).toEqual(['disable_browsers']);
    expect(policy.raw.disable_browsers).toBe(true);
    expect(policy.pending).toEqual({});
  });

  it.each([
    ['a switch missing', { ...NOTHING_SET, require_mfa: undefined }, 'require_mfa'],
    ['a switch that is not a boolean', { ...NOTHING_SET, disable_agent: 'yes' }, 'disable_agent'],
    [
      'locked_by_operator missing',
      { ...NOTHING_SET, locked_by_operator: undefined },
      'locked_by_operator',
    ],
    [
      'locked_by_operator with a non-string',
      { ...NOTHING_SET, locked_by_operator: [1] },
      'locked_by_operator',
    ],
    ['pending missing', { ...NOTHING_SET, pending: undefined }, 'pending'],
    ['pending as a list', { ...NOTHING_SET, pending: [] }, 'pending'],
    [
      'a pending count of zero',
      { ...NOTHING_SET, pending: { disable_snapshot_schedules: 0 } },
      'pending',
    ],
    ['a pending count that is not an integer', { ...NOTHING_SET, pending: { x: 1.5 } }, 'pending'],
  ])('refuses an answer with %s rather than guessing', async (_what, body, field) => {
    const { client } = answering(() => json(body));
    const err = await client.account.policy().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MandalaError);
    expect((err as Error).message).toContain(field);
  });

  it('refuses an answer that is not an object', async () => {
    const { client } = answering(() => json(['disable_agent']));
    await expect(client.account.policy()).rejects.toThrow(/account policy.*an object/);
  });
});

describe('client.account.updatePolicy', () => {
  it('sends only the switches given, in the wire spelling, and decodes the answer', async () => {
    const { rec, client } = answering(() => json({ ...NOTHING_SET, require_mfa: true }));
    const policy = await client.account.updatePolicy({ requireMfa: true });
    expect(rec.routes()).toEqual([['PATCH', 'account/policy']]);
    expect(rec.last().body).toEqual({ require_mfa: true });
    expect(policy.requireMfa).toBe(true);
    expect(policy.disableAgent).toBe(false);
  });

  it('sends false as false, and every switch at once', async () => {
    const { rec, client } = answering(() => json(NOTHING_SET));
    await client.account.updatePolicy({
      disableAgent: false,
      disableSnapshotSchedules: true,
      requireMfa: false,
    });
    expect(rec.last().body).toEqual({
      disable_agent: false,
      disable_snapshot_schedules: true,
      require_mfa: false,
    });
  });

  it('leaves out a switch given as undefined', async () => {
    const { rec, client } = answering(() => json(NOTHING_SET));
    await client.account.updatePolicy({ disableAgent: true, requireMfa: undefined });
    expect(rec.last().body).toEqual({ disable_agent: true });
  });

  it.each([
    ['nothing to change', {}],
    ['only undefined', { requireMfa: undefined }],
    ['a misspelt switch', { disableAgents: true }],
    ['a misspelt switch beside a real one', { disableAgent: false, requireMFA: true }],
    ['the wire spelling beside a real one', { requireMfa: true, disable_agent: true }],
    ['a value that is not a boolean', { disableAgent: 'true' }],
    ['a value of null', { requireMfa: null }],
    ['an inherited key name beside a real one', { requireMfa: true, toString: true }],
  ])('refuses %s before anything is sent', async (_what, args) => {
    const { rec, client } = answering(() => json(NOTHING_SET));
    await expect(client.account.updatePolicy(args as any)).rejects.toBeInstanceOf(ValidationError);
    expect(rec.calls).toHaveLength(0);
  });

  it('refuses arguments that are not an object', async () => {
    const { rec, client } = answering(() => json(NOTHING_SET));
    await expect(client.account.updatePolicy(null as any)).rejects.toBeInstanceOf(ValidationError);
    expect(rec.calls).toHaveLength(0);
  });

  it.each([
    ['POLICY_LOCKED', 'An operator turned this policy on for this account.'],
    ['MFA_NOT_ENROLLED', 'Set up two-factor authentication for yourself first.'],
  ])('a 403 with code %s is a PermissionDeniedError carrying the code', async (code, error) => {
    const { client } = answering(() => codedError(403, code, error));
    const err = await client.account.updatePolicy({ disableAgent: false }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PermissionDeniedError);
    expect((err as PermissionDeniedError).code).toBe(code);
    expect((err as Error).message).toContain(error);
  });

  it('a 503 is an UnavailableError, and the write is not sent twice', async () => {
    const { rec, client } = answering(
      () => errorJson(503, 'The change could not be recorded in the audit trail.'),
      3,
    );
    await expect(client.account.updatePolicy({ requireMfa: true })).rejects.toBeInstanceOf(
      UnavailableError,
    );
    expect(rec.calls).toHaveLength(1);
  });

  it('refuses an answer it cannot read', async () => {
    const { client } = answering(() => json({ ok: true }));
    await expect(client.account.updatePolicy({ requireMfa: true })).rejects.toThrow(
      /expected the account policy from PATCH account\/policy/,
    );
  });
});
