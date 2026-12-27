import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os, { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from '../src/cli.js';
import {
  dashboardUrl,
  type LegacyCommands,
  runCli,
  runwayWords,
  usdMicros,
} from '../src/cli-commands.js';
import { COMMANDS, type Flag, GLOBAL_FLAGS, help, parseArgs } from '../src/cli-options.js';
import { type CliIO, runtime } from '../src/cli-runtime.js';
import { looksLikeSecretValue } from '../src/cli-secrets.js';
import { Client } from '../src/index.js';
import {
  anyRoute,
  BASE,
  BUILD_PROGRESS,
  buildEvents,
  type Call,
  COMPUTER,
  CREDITS,
  DIRECTORY,
  EXEC_OK,
  guestFile,
  json,
  MOVE_DONE,
  MOVE_STARTED,
  OPERATION,
  type Responder,
  recorder,
  SECRET,
  SECRET_BINDINGS,
  SECRET_LIST,
  SNAPSHOT,
  SSH_ACCESS,
  SSH_KEY,
  TEMPLATE_CHECK,
  USAGE,
  WEBHOOK,
  WEBHOOK_CREATED,
  WEBHOOK_DELIVERY,
  WORKSPACE,
  WORKSPACE_MEMBER,
} from './harness.js';

const stamp = '2026-01-02T03:04:05.000Z';
function harness(
  respond: Responder = anyRoute,
  input?: string,
  environment: NodeJS.ProcessEnv = {},
) {
  // The collection contains demo as a name, not as an ID. Its direct route is 404.
  const rec = recorder((call) =>
    call.method === 'GET' && call.path === `/computers/${COMPUTER.name}`
      ? json({ error: 'no such computer ID' }, { status: 404 })
      : respond(call),
  );
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
  const stdin = Object.assign(Readable.from(input === undefined ? [] : [Buffer.from(input)]), {
    isTTY: input === undefined,
  });
  const io: Partial<CliIO> = {
    stdin,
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
    env: { MANDALA_API_KEY: 'com_cli_test', MANDALA_MODEL_KEY: 'model_cli_test', ...environment },
    createClient: () => new Client({ apiKey: 'com_cli_test', baseUrl: BASE, fetch: rec.fetch }),
    now: () => new Date(stamp),
  };
  return {
    rec,
    io,
    async run(args: string[], jsonMode = true) {
      const code = await main([...args, ...(jsonMode ? ['--json'] : [])], io);
      const out = Buffer.concat(stdout).toString();
      const err = Buffer.concat(stderr).toString();
      return {
        code,
        out,
        err,
        bytes: Buffer.concat(stdout),
        frames: jsonMode
          ? out
              .trim()
              .split('\n')
              .filter(Boolean)
              .map((line) => JSON.parse(line))
          : [],
      };
    },
  };
}
const temp: string[] = [];
afterEach(async () => {
  for (const path of temp.splice(0)) await rm(path, { recursive: true, force: true });
});
async function tempDir() {
  const path = await mkdtemp(join(tmpdir(), 'mandala-cli-'));
  temp.push(path);
  return path;
}

describe('account and historical usage commands', () => {
  it('reads instantaneous account quota with one authenticated GET', async () => {
    const h = harness(() => json(accountReport()));
    const result = await h.run(['account']);
    expect(result.code).toBe(0);
    expect(h.rec.routes()).toEqual([['GET', 'account']]);
    expect(h.rec.last().query).toEqual({});
    expect(h.rec.last().body).toBeUndefined();
    expect(h.rec.last().headers.Authorization).toBe('Bearer com_cli_test');
    expect(result.frames).toHaveLength(1);
    expect(result.frames[0]).toMatchObject({
      schema_version: 2,
      command: 'account',
      ok: true,
      exit_code: 0,
      data: {
        scope: 'account',
        advisory: true,
        observed_at: accountReport().observed_at,
        complete: { computers: true, snapshots: true },
        usage: { configured_vcpu: 14, running_or_reserved_vcpu: 6 },
        remaining: { configured_vcpu: 10, snapshot_storage_bytes: 106300440575 },
      },
    });
    expect(result.err).toBe('');
  });

  it('reads historical usage with no invented default bounds', async () => {
    const h = harness(() => json(USAGE));
    const result = await h.run(['usage']);
    expect(result.code).toBe(0);
    expect(h.rec.routes()).toEqual([['GET', 'usage']]);
    expect(h.rec.last().query).toEqual({});
    expect(h.rec.last().body).toBeUndefined();
    expect(result.frames).toHaveLength(1);
    expect(result.frames[0]).toMatchObject({
      schema_version: 2,
      command: 'usage',
      ok: true,
      exit_code: 0,
      data: {
        period: USAGE.period,
        from: USAGE.from,
        to: USAGE.to,
        usage: { vcpu_hours: 25, disk_gb_months: 0.66, computers: [{ id: 'vm-1' }] },
        degraded: false,
        unmetered: false,
        breakdown: true,
        reported_through: USAGE.reported_through,
      },
    });
    expect(result.err).toBe('');
  });

  it.each([
    [false, true],
    [true, false],
    [false, false],
  ])(
    'keeps independent unknown quota groups: computers=%s snapshots=%s',
    async (computers, snapshots) => {
      const report = accountReport();
      report.complete = { computers, snapshots };
      for (const section of [report.usage, report.remaining]) {
        for (const key of Object.keys(section)) {
          if (!(key === 'snapshot_storage_bytes' ? snapshots : computers))
            (section as Record<string, number | null>)[key] = null;
        }
      }
      const machine = await harness(() => json(report)).run(['account']);
      expect(machine.code).toBe(0);
      expect(machine.frames[0].data.complete).toEqual({ computers, snapshots });
      for (const section of ['usage', 'remaining'] as const) {
        for (const [key, value] of Object.entries(machine.frames[0].data[section])) {
          expect(value === null).toBe(!(key === 'snapshot_storage_bytes' ? snapshots : computers));
        }
      }
      expect(machine.frames[0].data.limits.vcpu_pool).toBe(24);
      const human = await harness(() => json(report)).run(['account'], false);
      expect(human.code).toBe(0);
      expect(human.out).toContain(`Computer inventory: ${computers ? 'complete' : 'unknown'}`);
      expect(human.out).toContain(`Snapshot inventory: ${snapshots ? 'complete' : 'unknown'}`);
      expect(human.out).toContain(
        `Configured vCPU: used ${computers ? '14' : 'unknown'}; limit 24; remaining ${computers ? '10' : 'unknown'}`,
      );
      expect(human.out).toContain(
        `Indexed snapshot storage (bytes): used ${snapshots ? '1073741825' : 'unknown'}; limit 107374182400; remaining ${snapshots ? '106300440575' : 'unknown'}`,
      );
    },
  );

  it.each(['zero', 'no plan', 'overage'])(
    'preserves quota %s without hiding usage or inventing unlimited capacity',
    async (state) => {
      const report = accountReport();
      if (state === 'zero') {
        for (const key of Object.keys(report.usage))
          (report.usage as Record<string, number>)[key] = 0;
        report.remaining = {
          kept_computers: 5,
          configured_vcpu: 24,
          configured_disk_gb: 400,
          running_or_reserved_ram_mb: 32768,
          snapshot_storage_bytes: 107374182400,
        };
      } else if (state === 'no plan') {
        report.plan = { id: 'none', label: 'No plan' };
        for (const section of [report.limits, report.per_computer, report.remaining])
          for (const key of Object.keys(section)) (section as Record<string, number>)[key] = 0;
      } else {
        report.limits.vcpu_pool = 4;
        report.remaining.configured_vcpu = 0;
      }
      const machine = await harness(() => json(report)).run(['account']);
      expect(machine.code).toBe(0);
      expect(machine.frames[0].data.usage.configured_vcpu).toBe(state === 'zero' ? 0 : 14);
      expect(machine.frames[0].data.remaining.configured_vcpu).toBe(state === 'zero' ? 24 : 0);
      expect(machine.frames[0].data.plan).toEqual(report.plan);
      const human = await harness(() => json(report)).run(['account'], false);
      expect(human.out).toContain(
        `Configured vCPU: used ${report.usage.configured_vcpu}; limit ${report.limits.vcpu_pool}; remaining ${report.remaining.configured_vcpu}`,
      );
      expect(human.out).not.toContain('unlimited');
      expect(human.out).not.toContain('unknown');
    },
  );

  it.each([
    ['unread', null, 'unknown; build history could not be read'],
    ['larger than the room', 500, '0'],
  ] as const)('reports kept builds and the disk room when they are %s', async (_, kept, room) => {
    const report = accountReport();
    (report.usage as Record<string, number | null>).kept_build_gb = kept;
    const result = await harness(() => json(report)).run(['account'], false);
    expect(result.code).toBe(0);
    if (kept === null) {
      expect(result.out).toContain(`Kept template builds (GiB): ${room}`);
      expect(result.out).toContain('Disk room for a create or resize (GiB): unknown');
    } else {
      expect(result.out).toContain(`Kept template builds (GiB): ${kept}`);
      expect(result.out).toContain(`Disk room for a create or resize (GiB): ${room}`);
    }
  });

  it('labels quota units, distinct accounting and advisory limits in plain output', async () => {
    const h = harness(() => json(accountReport()), undefined, {
      NO_COLOR: '1',
      MANDALA_MODEL_KEY: '',
    });
    const result = await h.run(['account'], false);
    expect(h.rec.routes()).toEqual([['GET', 'account']]);
    expect(result.out).toContain('Account quota (instantaneous, account-wide)');
    expect(result.out).toContain(`Observed: ${accountReport().observed_at}`);
    expect(result.out).toContain('Plan: Standard (standard)');
    expect(result.out).toContain('not a reservation or host-capacity guarantee');
    expect(result.out).toContain('Configured disk (GiB): used 120');
    expect(result.out).toContain('Kept template builds (GiB): 40');
    expect(result.out).toContain('Disk room for a create or resize (GiB): 240');
    expect(result.out).toContain('Running/reserved vCPU: 6');
    expect(result.out).toContain('Running/reserved RAM (MiB): used 8192');
    expect(result.out).toContain('excludes in-flight capture reservations');
    expect(result.out).toContain('Per-computer maxima: 16 vCPU; 16384 MiB RAM; 200 GiB disk');
    expect(result.out).toContain('Windows capability: no');
    expect(result.out).toContain('macOS capability: no');
    expect(result.out).not.toContain('\u001b');
    expect(result.err).toBe('');
  });

  it.each([
    { from: '2026-08-01T00:00:00+01:00' },
    { to: '2026-09-01t00:00:00z' },
    { from: '2026-08-01T00:00:00.123456Z', to: '2026-09-01T00:00:00-05:00' },
    { from: '2026-08-01T01:00:00+02:00', to: '2026-08-01T00:00:00Z' },
    { to: '2099-01-01T00:00:00Z' },
  ])('forwards timestamp bounds unchanged: %j', async (bounds) => {
    const h = harness(() => json(USAGE), undefined, { MANDALA_MODEL_KEY: '' });
    const result = await h.run([
      'usage',
      ...Object.entries(bounds).flatMap(([key, value]) => [`--${key}`, value]),
    ]);
    expect(result.code).toBe(0);
    expect(h.rec.routes()).toEqual([['GET', 'usage']]);
    expect(h.rec.last().query).toEqual(bounds);
    expect(h.rec.last().body).toBeUndefined();
    expect(h.rec.last().headers.Authorization).toBe('Bearer com_cli_test');
    // The API's measured bounds can differ from the requested window.
    expect(result.frames[0].data.from).toBe(USAGE.from);
    expect(result.frames[0].data.to).toBe(USAGE.to);
  });

  it.each([
    [2, ['account', 'other-account']],
    [2, ['account', '--account', 'other-account']],
    [2, ['account', '--from', '2026-08-01T00:00:00Z']],
    [2, ['usage', 'computer']],
    [2, ['usage', '--computer', 'computer']],
    [2, ['usage', '--from']],
    [2, ['usage', '--to=']],
    [1, ['usage', '--from', '2026-08-01']],
    [1, ['usage', '--to', '2026-08-01T00:00:00']],
    [1, ['usage', '--from', '2026-13-45T00:00:00Z']],
    [1, ['usage', '--to', '2026-08-01T25:00:00Z']],
    [1, ['usage', '--to', '2026-08-01T00:00:00+25:00']],
    [1, ['usage', '--from', '2026-09-01T00:00:00Z', '--to', '2026-08-01T00:00:00Z']],
    [1, ['usage', '--from', '2026-08-01T01:00:00+01:00', '--to', '2026-08-01T00:00:00Z']],
    [2, ['usage', '--from', '2026-08-01T00:00:00Z', '--from', '2026-08-02T00:00:00Z']],
  ])('rejects invalid arguments before client creation, exiting %i: %j', async (code, args) => {
    const h = harness();
    const create = vi.fn(() => {
      throw new Error('must remain offline');
    });
    h.io.createClient = create;
    const result = await h.run(args);
    // 2 for a command line the parser refuses, 1 for a value it passed on
    // that the SDK then refused.
    expect(result.code).toBe(code);
    expect(result.frames[0]).toMatchObject({
      ok: false,
      error: { code: 'invalid_arguments' },
      exit_code: code,
    });
    expect(create).not.toHaveBeenCalled();
    expect(h.rec.calls).toEqual([]);
  });

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])('preserves historical shortfalls: degraded=%s unmetered=%s', async (degraded, unmetered) => {
    const report = { ...USAGE, degraded, unmetered, reported_through: null };
    const result = await harness(() => json(report)).run(['usage']);
    expect(result.code).toBe(0);
    expect(result.frames[0].data).toMatchObject({
      degraded,
      unmetered,
      reported_through: null,
      usage: { vcpu_hours: 25, snapshot_gb_months: 0.13 },
    });
    const human = await harness(() => json(report)).run(['usage'], false);
    expect(human.out).toContain('Historical metered usage (account-wide)');
    expect(human.out).toContain(`Completeness: degraded=${degraded}; unmetered=${unmetered}`);
    expect(human.out.includes('totals may be too small')).toBe(degraded);
    // Written-off history never comes back, so a retry is not promised to fix it.
    expect(human.out.includes('written-off usage does not come back')).toBe(degraded);
    expect(human.out).not.toContain('Retry later');
    expect(human.out.includes('retrying alone will not recover it')).toBe(unmetered);
    expect(human.out).toContain('Settled for billing through: none of this window');
    expect(human.out).toContain(`Measured window: ${USAGE.from} to ${USAGE.to}`);
    expect(human.out).toContain(
      `Billing period: ${USAGE.period.start} to ${USAGE.period.end} (subscription)`,
    );
    expect(human.out).toContain('RAM GB-hours: 50');
    expect(human.out).toContain('Disk GB-hours: 480; GB-months: 0.66');
    expect(human.out).toContain('Snapshot GB-hours: 96; GB-months: 0.13');
  });

  it('keeps a complete zero historical window distinct from withheld or incomplete usage', async () => {
    const report = {
      ...USAGE,
      to: USAGE.from,
      reported_through: null,
      usage: {
        run_hours: 0,
        vcpu_hours: 0,
        ram_gb_hours: 0,
        disk_gb_hours: 0,
        disk_gb_months: 0,
        snapshot_gb_hours: 0,
        snapshot_gb_months: 0,
        computers: [],
      },
    };
    const result = await harness(() => json(report)).run(['usage']);
    expect(result.code).toBe(0);
    expect(result.frames[0].data).toMatchObject({
      degraded: false,
      unmetered: false,
      breakdown: true,
      usage: {
        run_hours: 0,
        vcpu_hours: 0,
        ram_gb_hours: 0,
        disk_gb_months: 0,
        snapshot_gb_months: 0,
        computers: [],
      },
    });
    const human = await harness(() => json(report)).run(['usage'], false);
    expect(human.out).toContain('Run hours: 0');
    expect(human.out).toContain('Computer breakdown: empty');
    expect(human.out).not.toContain('Incomplete:');
  });

  it.each(['empty', 'withheld', 'deleted'])(
    'distinguishes a %s historical breakdown',
    async (state) => {
      const usage = { ...USAGE.usage } as Record<string, unknown>;
      if (state === 'withheld') delete usage.computers;
      else usage.computers = state === 'empty' ? [] : [{ ...USAGE.usage.computers[0], gone: true }];
      const report = { ...USAGE, usage };
      const result = await harness(() => json(report)).run(['usage']);
      expect(result.frames[0].data.breakdown).toBe(state !== 'withheld');
      expect(result.frames[0].data.usage.computers).toHaveLength(state === 'deleted' ? 1 : 0);
      const human = await harness(() => json(report)).run(['usage'], false);
      expect(human.out).toContain(
        `Computer breakdown: ${state === 'deleted' ? 'available' : state}`,
      );
      if (state === 'deleted')
        expect(human.out).toContain(
          'scratch (vm-1) [deleted]: 12.5 run hours; 25 vCPU-hours; 50 RAM GB-hours',
        );
    },
  );

  it.each([true, false])(
    'preserves named and unnamed live and deleted usage rows (JSON=%s)',
    async (jsonMode) => {
      const report = {
        ...USAGE,
        usage: {
          ...USAGE.usage,
          computers: [
            { id: 'named-live', name: 'desktop', run_hours: 1, vcpu_hours: 2, ram_gb_hours: 4 },
            { id: 'unnamed-live', run_hours: 2, vcpu_hours: 4, ram_gb_hours: 8 },
            {
              id: 'named-deleted',
              name: 'former',
              gone: true,
              run_hours: 3,
              vcpu_hours: 6,
              ram_gb_hours: 12,
            },
            {
              id: 'unnamed-deleted',
              gone: true,
              run_hours: 6.5,
              vcpu_hours: 13,
              ram_gb_hours: 26,
            },
          ],
        },
      };
      const h = harness(() => json(report));
      const result = await h.run(['usage'], jsonMode);
      expect(result.code).toBe(0);
      expect(result.err).toBe('');
      expect(h.rec.routes()).toEqual([['GET', 'usage']]);
      if (jsonMode) {
        expect(result.frames).toHaveLength(1);
        expect(result.frames[0]).toMatchObject({
          schema_version: 2,
          command: 'usage',
          ok: true,
          exit_code: 0,
          data: { breakdown: true },
        });
        expect(result.frames[0].data.usage).toEqual({
          run_hours: 12.5,
          vcpu_hours: 25,
          ram_gb_hours: 50,
          disk_gb_hours: 480,
          disk_gb_months: 0.66,
          snapshot_gb_hours: 96,
          snapshot_gb_months: 0.13,
          computers: [
            {
              id: 'named-live',
              name: 'desktop',
              run_hours: 1,
              vcpu_hours: 2,
              ram_gb_hours: 4,
              gone: false,
            },
            {
              id: 'unnamed-live',
              name: '',
              run_hours: 2,
              vcpu_hours: 4,
              ram_gb_hours: 8,
              gone: false,
            },
            {
              id: 'named-deleted',
              name: 'former',
              run_hours: 3,
              vcpu_hours: 6,
              ram_gb_hours: 12,
              gone: true,
            },
            {
              id: 'unnamed-deleted',
              name: '',
              run_hours: 6.5,
              vcpu_hours: 13,
              ram_gb_hours: 26,
              gone: true,
            },
          ],
        });
      } else {
        for (const line of [
          'Run hours: 12.5',
          'vCPU-hours: 25',
          'RAM GB-hours: 50',
          'Disk GB-hours: 480; GB-months: 0.66',
          'Snapshot GB-hours: 96; GB-months: 0.13',
          'desktop (named-live): 1 run hours; 2 vCPU-hours; 4 RAM GB-hours',
          'unnamed-live (unnamed-live): 2 run hours; 4 vCPU-hours; 8 RAM GB-hours',
          'former (named-deleted) [deleted]: 3 run hours; 6 vCPU-hours; 12 RAM GB-hours',
          'unnamed-deleted (unnamed-deleted) [deleted]: 6.5 run hours; 13 vCPU-hours; 26 RAM GB-hours',
        ]) {
          expect(result.out).toContain(line);
        }
      }
    },
  );

  it('accepts open period sources, empty names and future fields at every level', async () => {
    const report = {
      ...USAGE,
      period: { ...USAGE.period, source: 'future-period-basis', future_field: null },
      future_field: { extra: true },
      usage: {
        ...USAGE.usage,
        future_field: 'new total',
        computers: [
          { ...USAGE.usage.computers[0], name: '', gone: false, future_field: ['new detail'] },
        ],
      },
    };
    const machine = await harness(() => json(report)).run(['usage']);
    expect(machine.code).toBe(0);
    expect(machine.frames[0].data).toMatchObject({
      period: { source: 'future-period-basis' },
      usage: { computers: [{ id: 'vm-1', name: '', gone: false }] },
    });
    expect(machine.out).not.toContain('future_field');
    const human = await harness(() => json(report)).run(['usage'], false);
    expect(human.code).toBe(0);
    expect(human.out).toContain('(future-period-basis)');
    expect(human.out).toContain('vm-1 (vm-1): 12.5 run hours');
    expect(human.err).toBe('');
  });

  function withUsageField(field: string, value: unknown) {
    const report: Record<string, unknown> = structuredClone(USAGE);
    const keys = field.split('.');
    const last = keys.pop()!;
    let parent = report;
    for (const key of keys) parent = parent[key] as Record<string, unknown>;
    if (value === undefined) delete parent[last];
    else parent[last] = value;
    return report;
  }

  const USAGE_REFUSAL = /Invalid usage report:|expected usage computer/;
  async function expectUsageFailure(respond: Responder, jsonMode: boolean) {
    const h = harness(respond);
    const result = await h.run(['usage'], jsonMode);
    expect(result.code).toBe(1);
    expect(h.rec.routes()).toEqual([['GET', 'usage']]);
    if (jsonMode) {
      expect(result.frames).toHaveLength(1);
      expect(result.frames[0]).toMatchObject({
        schema_version: 2,
        command: 'usage',
        ok: false,
        exit_code: 1,
        // The CLI's own check, or the SDK's decoder refusing a breakdown row
        // first (OPL-6079): either way nothing is displayed.
        error: { code: 'failed', message: expect.stringMatching(USAGE_REFUSAL) },
      });
      expect(result.frames[0]).not.toHaveProperty('data');
      expect(result.err).toBe('');
    } else {
      expect(result.out).toBe('');
      expect(result.err).toMatch(new RegExp(`mandala: (${USAGE_REFUSAL.source})`));
    }
  }

  for (const jsonMode of [true, false]) {
    describe(`${jsonMode ? 'JSON' : 'human'} usage validation`, () => {
      it('rejects an empty totals object before displaying defaulted metadata or zeros', async () => {
        await expectUsageFailure(() => json({ usage: {} }), jsonMode);
        await expectUsageFailure(() => json({ ...USAGE, usage: {} }), jsonMode);
      });

      it.each([
        'usage.run_hours',
        'usage.vcpu_hours',
        'usage.ram_gb_hours',
        'usage.disk_gb_hours',
        'usage.disk_gb_months',
        'usage.snapshot_gb_hours',
        'usage.snapshot_gb_months',
        'usage.computers.0.run_hours',
        'usage.computers.0.vcpu_hours',
        'usage.computers.0.ram_gb_hours',
      ])('rejects missing, null or malformed numeric field %s', async (field) => {
        for (const value of [undefined, null, '0', false, -1, {}, []]) {
          await expectUsageFailure(() => json(withUsageField(field, value)), jsonMode);
        }
      });

      it('rejects nonfinite numbers parsed from valid JSON', async () => {
        for (const field of ['usage.vcpu_hours', 'usage.computers.0.run_hours']) {
          const body = JSON.stringify(withUsageField(field, 'overflow')).replace(
            '"overflow"',
            '1e400',
          );
          await expectUsageFailure(() => new Response(body), jsonMode);
        }
      });

      it('rejects missing or malformed period objects', async () => {
        for (const value of [undefined, null, [], 'broken', {}]) {
          await expectUsageFailure(() => json(withUsageField('period', value)), jsonMode);
        }
      });

      it.each(['from', 'to', 'period.start', 'period.end'])(
        'rejects missing or malformed timestamp %s',
        async (field) => {
          for (const value of [
            undefined,
            null,
            0,
            '',
            'broken',
            '2026-08-01',
            '2026-08-01T00:00:00',
            '2026-13-01T00:00:00Z',
            '2026-02-30T00:00:00Z',
            '2026-08-01T24:00:00Z',
          ]) {
            await expectUsageFailure(() => json(withUsageField(field, value)), jsonMode);
          }
        },
      );

      it('rejects a missing or malformed period source', async () => {
        for (const value of [undefined, null, 0, '', ' ']) {
          await expectUsageFailure(() => json(withUsageField('period.source', value)), jsonMode);
        }
      });

      it.each(['degraded', 'unmetered'])(
        'rejects a missing or malformed %s caveat',
        async (field) => {
          for (const value of [undefined, null, 0, 1, 'false', {}, []]) {
            await expectUsageFailure(() => json(withUsageField(field, value)), jsonMode);
          }
        },
      );

      it('requires an explicit null or valid settlement day', async () => {
        for (const value of [
          undefined,
          false,
          0,
          '',
          'broken',
          '2026-02-30',
          '2026-08-20T00:00:00Z',
        ]) {
          await expectUsageFailure(() => json(withUsageField('reported_through', value)), jsonMode);
        }
      });

      it('rejects malformed breakdown containers and rows without dropping them', async () => {
        for (const value of [null, 'broken', {}, [null], [true], [[]], [{}]]) {
          await expectUsageFailure(() => json(withUsageField('usage.computers', value)), jsonMode);
        }
      });

      it('rejects missing or malformed row IDs', async () => {
        for (const value of [undefined, null, 0, {}, [], '']) {
          await expectUsageFailure(
            () => json(withUsageField('usage.computers.0.id', value)),
            jsonMode,
          );
        }
      });

      it('rejects malformed present row names', async () => {
        for (const value of [null, 0, false, {}, []]) {
          await expectUsageFailure(
            () => json(withUsageField('usage.computers.0.name', value)),
            jsonMode,
          );
        }
      });

      it('rejects a malformed optional deletion flag', async () => {
        for (const value of [null, 0, 'true', {}, []]) {
          await expectUsageFailure(
            () => json(withUsageField('usage.computers.0.gone', value)),
            jsonMode,
          );
        }
      });
    });
  }

  it.each(['account', 'usage'])(
    'retains %s redaction and excludes untyped extra payload fields',
    async (command) => {
      const report =
        command === 'account'
          ? { ...accountReport(), plan: { id: 'standard', label: 'com_cli_test' } }
          : { ...USAGE, period: { ...USAGE.period, source: 'com_cli_test' } };
      for (const jsonMode of [true, false]) {
        const result = await harness(() =>
          json({ ...report, future_field: 'untyped-payload' }),
        ).run([command], jsonMode);
        expect(result.code).toBe(0);
        expect(result.out).toContain('[REDACTED]');
        expect(result.out).not.toContain('com_cli_test');
        expect(result.out).not.toContain('untyped-payload');
        if (jsonMode) expect(result.frames[0].data).not.toHaveProperty('raw');
      }
    },
  );

  it.each(['account', 'usage'])(
    'fails a malformed %s read instead of returning empty success',
    async (command) => {
      for (const body of [null, [], {}, { usage: [] }]) {
        const h = harness(() => json(body));
        const result = await h.run([command]);
        expect(result.code).toBe(1);
        expect(result.frames).toHaveLength(1);
        expect(result.frames[0]).toMatchObject({
          command,
          ok: false,
          exit_code: 1,
          error: { code: 'failed' },
        });
        expect(result.frames[0]).not.toHaveProperty('data');
        expect(h.rec.routes()).toEqual([['GET', command]]);
      }
    },
  );

  for (const command of ['account', 'usage']) {
    it.each([400, 401, 403, 402, 429, 503])(
      `preserves ${command} HTTP %i errors without retry or mutation`,
      async (status) => {
        const h = harness(() => json({ error: 'request failed com_cli_test' }, { status }));
        const result = await h.run([command]);
        expect(result.code).toBe(1);
        expect(result.frames[0]).toMatchObject({
          command,
          ok: false,
          exit_code: 1,
          error: { status },
        });
        expect(result.frames[0]).not.toHaveProperty('data');
        expect(result.out).toContain('[REDACTED]');
        expect(result.out).not.toContain('com_cli_test');
        expect(h.rec.routes()).toEqual([['GET', command]]);
      },
    );

    it.each(['SIGINT', 'SIGTERM'] as const)(
      `cancels ${command} with %s and restores listeners`,
      async (event) => {
        const h = harness(() => new Promise<Response>(() => {}));
        const before = [process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')];
        const pending = h.run([command]);
        await vi.waitFor(() => expect(h.rec.calls).toHaveLength(1));
        process.emit(event);
        const result = await pending;
        expect(result.code).toBe(130);
        expect(result.frames).toHaveLength(1);
        expect(result.frames[0]).toMatchObject({
          command,
          ok: false,
          exit_code: 130,
          error: { code: 'cancelled' },
        });
        expect(h.rec.routes()).toEqual([['GET', command]]);
        expect([process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')]).toEqual(before);
      },
    );
  }
});

function accountReport() {
  return {
    scope: 'account',
    advisory: true,
    observed_at: '2026-09-16T12:34:56.123Z',
    plan: { id: 'standard', label: 'Standard' },
    limits: {
      max_computers: 5,
      vcpu_pool: 24,
      ram_pool_mb: 32768,
      disk_pool_gb: 400,
      snapshot_storage_bytes: 107374182400,
    },
    per_computer: { max_vcpu: 16, max_ram_mb: 16384, max_disk_gb: 200 },
    capabilities: { windows: false, macos: false },
    complete: { computers: true, snapshots: true },
    usage: {
      kept_computers: 3,
      configured_vcpu: 14,
      configured_disk_gb: 120,
      running_or_reserved_computers: 2,
      running_or_reserved_vcpu: 6,
      running_or_reserved_ram_mb: 8192,
      snapshot_storage_bytes: 1073741825,
      kept_build_gb: 40,
    },
    remaining: {
      kept_computers: 2,
      configured_vcpu: 10,
      configured_disk_gb: 280,
      running_or_reserved_ram_mb: 24576,
      snapshot_storage_bytes: 106300440575,
    },
  };
}

describe('human list output', () => {
  it('lists computer identity, host status, lifecycle state and reported resources', async () => {
    const h = harness(() =>
      json([
        { ...COMPUTER, state: 'live', workspace_id: WORKSPACE.id },
        { id: 'vm-lost', name: 'lost desktop', state: 'lost' },
      ]),
    );
    const result = await h.run(['computers', 'list'], false);
    expect(result.code).toBe(0);
    expect(result.err).toBe('');
    expect(h.rec.routes()).toEqual([['GET', 'computers']]);
    expect(
      result.out
        .trimEnd()
        .split('\n')
        .map((line) => line.split(/ {2,}/)),
    ).toEqual([
      ['ID', 'NAME', 'STATUS', 'STATE', 'CPU', 'RAM (MiB)', 'DISK (GiB)', 'WORKSPACE'],
      ['vm-1', 'demo', 'running', 'live', '2', '4096', '40', WORKSPACE.id],
      ['vm-lost', 'lost desktop', '-', 'lost', '-', '-', '-', '-'],
    ]);
    expect(result.out).not.toContain('vnc');
    expect(result.out.endsWith('\n')).toBe(true);
  });

  it('keeps workspace order and shows ids, names and creation times', async () => {
    const later = { ...WORKSPACE, id: 'wsp-000000000000', name: 'later', created_at: '2026-10-01' };
    const h = harness(() => json([WORKSPACE, later]));
    const result = await h.run(['workspaces', 'list'], false);
    expect(result.code).toBe(0);
    expect(result.err).toBe('');
    expect(h.rec.routes()).toEqual([['GET', 'workspaces']]);
    expect(
      result.out
        .trimEnd()
        .split('\n')
        .map((line) => line.split(/ {2,}/)),
    ).toEqual([
      ['ID', 'NAME', 'CREATED'],
      [WORKSPACE.id, WORKSPACE.name, WORKSPACE.created_at],
      [later.id, later.name, later.created_at],
    ]);
  });

  it('shows operation failures, preserves page order and explains how to continue with the same filters', async () => {
    const h = harness(() =>
      json({
        operations: [
          {
            ...OPERATION,
            state: 'failed',
            error: { code: 'computer_gone', message: 'The computer is gone.' },
          },
          {
            ...OPERATION,
            id: 'op_aaaaaaaaaaaaaaaaaaaaaaaa',
            state: 'running',
            computer_id: null,
            finished_at: null,
          },
        ],
        next_cursor: 'next-page',
      }),
    );
    const result = await h.run(
      ['operations', 'list', '--limit', '2', '--cursor', 'this-page', '--idempotency-key', 'k-1'],
      false,
    );
    expect(result.code).toBe(0);
    expect(h.rec.routes()).toEqual([['GET', 'operations']]);
    expect(h.rec.last().query).toEqual({ limit: '2', cursor: 'this-page', idempotency_key: 'k-1' });
    expect(
      result.out
        .trimEnd()
        .split('\n')
        .map((line) => line.split(/ {2,}/)),
    ).toEqual([
      ['ID', 'KIND', 'STATE', 'COMPUTER', 'CREATED', 'ERROR'],
      [
        OPERATION.id,
        'clone',
        'failed',
        'vm-2',
        OPERATION.created_at,
        'computer_gone: The computer is gone.',
      ],
      ['op_aaaaaaaaaaaaaaaaaaaaaaaa', 'clone', 'running', '-', OPERATION.created_at, '-'],
    ]);
    expect(result.err).toBe(
      'More operations are available. Next cursor: next-page\n' +
        'Repeat this command with --cursor and that cursor, keeping the same filters and page size.\n',
    );
  });

  it.each([
    ['computers', [], 'No computers match this scope and filters.\n'],
    ['workspaces', [], 'No workspaces in this scope.\n'],
    ['operations', { operations: [], next_cursor: null }, 'No operations on this page.\n'],
  ])('explains an empty %s list', async (command, payload, expected) => {
    const h = harness(() => json(payload));
    const result = await h.run([command as string, 'list'], false);
    expect(result).toMatchObject({ code: 0, out: expected, err: '' });
    expect(h.rec.calls).toHaveLength(1);
  });

  it.each([0, 2])(
    'warns that a computer shortfall of %s is incomplete even when no rows were returned',
    async (shortfall) => {
      for (const rows of [[], [COMPUTER]]) {
        const h = harness(() => json(rows, { headers: { 'X-GC-Incomplete': String(shortfall) } }));
        const result = await h.run(
          ['computers', 'list', '--allow-partial', '--state', 'lost', '--workspace', 'unassigned'],
          false,
        );
        expect(result.code).toBe(0);
        expect(h.rec.last().query).toEqual({
          allow_partial: '1',
          state: 'lost',
          workspace_id: 'unassigned',
        });
        expect(result.err).toBe(
          `mandala: computer inventory is incomplete (reported shortfall: ${shortfall === 0 ? 'unknown' : shortfall}); this is a partial listing.\n`,
        );
        if (!rows.length)
          expect(result.out).toBe('No computers returned in this partial listing.\n');
      }
    },
  );

  it('reports a cursor on an empty operation page and stays quiet on the final populated page', async () => {
    const more = await harness(() => json({ operations: [], next_cursor: 'older' })).run(
      ['operations', 'list'],
      false,
    );
    expect(more.out).toBe('No operations on this page.\n');
    expect(more.err).toContain('Next cursor: older\n');
    const last = await harness(() => json({ operations: [OPERATION], next_cursor: null })).run(
      ['operations', 'list'],
      false,
    );
    expect(last.code).toBe(0);
    expect(last.out).toContain(OPERATION.id);
    expect(last.err).toBe('');
  });

  it.each(['computers', 'workspaces', 'operations'])(
    'preserves the exact %s JSON envelope, raw fields and escaping',
    async (command) => {
      const extra = { futureField: { chosenName: 'retained' }, name: 'raw\n\u202evalue' };
      const computer = { ...COMPUTER, ...extra };
      const { vnc: _vnc, ...listedComputer } = computer;
      const workspace = { ...WORKSPACE, ...extra };
      const operation = { ...OPERATION, ...extra };
      const payload =
        command === 'computers'
          ? [computer]
          : command === 'workspaces'
            ? [workspace]
            : { operations: [operation], next_cursor: 'older' };
      const data =
        command === 'computers'
          ? { items: [listedComputer], incomplete: 0 }
          : command === 'workspaces'
            ? [workspace]
            : payload;
      const h = harness(() =>
        json(payload, { headers: command === 'computers' ? { 'X-GC-Incomplete': '0' } : {} }),
      );
      const result = await h.run([command, 'list']);
      expect(result).toMatchObject({
        code: 0,
        out: `${JSON.stringify({ schema_version: 2, command: `${command} list`, ok: true, data, exit_code: 0 })}\n`,
        err: '',
      });
      expect(h.rec.calls).toHaveLength(1);
    },
  );

  it.each(['computers', 'workspaces', 'operations'])(
    'escapes and redacts %s cells before padding, in both pipes and terminals',
    async (command) => {
      const secret = 'BEGIN\nprivate\nEND';
      const name = `long ${'x'.repeat(80)} café 中文 🚀\t\u001b[2K\u009d\u202e\n${secret}`;
      const shown = `long ${'x'.repeat(80)} café 中文 🚀\\u0009\\u001b[2K\\u009d\\u202e\\u000a[REDACTED]`;
      const payload =
        command === 'computers'
          ? [
              { ...COMPUTER, name },
              { ...COMPUTER, id: 'vm-2', name: 'short' },
            ]
          : command === 'workspaces'
            ? [
                { ...WORKSPACE, name },
                { ...WORKSPACE, id: 'wsp-000000000000', name: 'short' },
              ]
            : {
                operations: [
                  { ...OPERATION, kind: name, error: { code: 'failed', message: name } },
                  { ...OPERATION, id: 'op_aaaaaaaaaaaaaaaaaaaaaaaa', kind: 'short' },
                ],
                next_cursor: name,
              };
      const outputs = [];
      for (const isTTY of [false, true]) {
        const h = harness(() => json(payload), undefined, { NO_COLOR: '1' });
        h.io.stdout!.isTTY = isTTY;
        h.io.secrets = new Set([secret]);
        const result = await h.run([command, 'list'], false);
        expect(result.code).toBe(0);
        expect(result.out).toContain(shown);
        for (const control of ['\t', '\u001b', '\u009d', '\u202e']) {
          expect(result.out).not.toContain(control);
          expect(result.err).not.toContain(control);
        }
        expect(result.out + result.err).not.toContain('private');
        const lines = result.out.trimEnd().split('\n');
        expect(lines).toHaveLength(3);
        const afterName =
          command === 'computers'
            ? 'running'
            : command === 'workspaces'
              ? WORKSPACE.created_at
              : 'succeeded';
        expect(lines[1]!.indexOf(afterName)).toBe(lines[2]!.indexOf(afterName));
        if (command === 'operations') {
          expect(result.err).toContain(`Next cursor: ${shown}\n`);
          expect(result.err.split('\n')).toHaveLength(3);
        }
        outputs.push(result.out);
      }
      expect(outputs[0]).toBe(outputs[1]);
    },
  );
});

describe('computer commands use distinct SDK requests', () => {
  it('lists selected state and preserves an incomplete inventory', async () => {
    const h = harness(() => json([COMPUTER], { headers: { 'X-GC-Incomplete': '2' } }));
    const result = await h.run(['computers', 'list', '--allow-partial', '--state', 'lost']);
    expect(h.rec.routes()).toEqual([['GET', 'computers']]);
    expect(h.rec.last().query).toEqual({ allow_partial: '1', state: 'lost' });
    expect(result.frames[0]).toMatchObject({
      schema_version: 2,
      command: 'computers list',
      ok: true,
      exit_code: 0,
      data: { incomplete: 2, items: [{ id: COMPUTER.id }] },
    });
    expect(result.out).not.toContain('vnc');
  });

  it('creates with every independent shape field intact', async () => {
    const h = harness();
    const result = await h.run([
      'computers',
      'create',
      '--name',
      'new desktop',
      '--template',
      'acme/dev@2.3.4',
      '--template-transfer',
      'preparation-token',
      '--cpu',
      '3',
      '--ram-mb',
      '7168',
      '--disk-gb',
      '43',
      '--resolution',
      '1440x900',
      '--no-start',
    ]);
    expect(h.rec.routes()).toEqual([['POST', 'computers']]);
    expect(h.rec.last().body).toEqual({
      name: 'new desktop',
      template: 'acme/dev@2.3.4',
      template_transfer: 'preparation-token',
      cpu: 3,
      ram_mb: 7168,
      disk_gb: 43,
      resolution: '1440x900',
      start: false,
    });
    expect(result.frames[0].data.id).toBe(COMPUTER.id);
  });

  it('creates a named size with the normal start default', async () => {
    const h = harness();
    await h.run(['computers', 'create', '--size', 'small']);
    expect(h.rec.last().body).toEqual({ size: 'small', start: true });
  });

  it('gets fresh public data by name', async () => {
    const h = harness((call) =>
      json(call.path === '/computers' ? [COMPUTER] : { ...COMPUTER, cpu: 7 }),
    );
    const result = await h.run(['computers', 'get', COMPUTER.name]);
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['GET', `computers/${COMPUTER.name}`],
      ['GET', `computers/${COMPUTER.id}`],
    ]);
    expect(result.frames[0].data.cpu).toBe(7);
    expect(result.frames[0].data.vnc).toBeUndefined();
  });

  it.each([
    ['start', ['--resume-only'], { resume_only: 'true' }],
    ['stop', ['--force'], { force: 'true' }],
    ['suspend', [], {}],
    ['restart', [], {}],
  ] as const)('%s targets the selected ID with its own flags', async (verb, flags, query) => {
    const h = harness();
    const result = await h.run(['computers', verb, COMPUTER.name, ...flags]);
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['GET', `computers/${COMPUTER.name}`],
      ['POST', `computers/${COMPUTER.id}/${verb}`],
    ]);
    expect(h.rec.last().query).toEqual(query);
    expect(result.code).toBe(0);
    expect(result.frames[0].data.id).toBe(COMPUTER.id);
  });

  it('clones with the requested name', async () => {
    const h = harness();
    const result = await h.run(['computers', 'clone', COMPUTER.name, '--name', 'fork-one']);
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['GET', `computers/${COMPUTER.name}`],
      ['POST', `computers/${COMPUTER.id}/clone`],
    ]);
    expect(h.rec.last().body).toEqual({ name: 'fork-one' });
    expect(result.code).toBe(0);
  });

  it('deletes with the caller-supplied snapshot fingerprint', async () => {
    const h = harness((call) =>
      call.method === 'DELETE'
        ? json({ ok: true, snapshots_deleted: 3, computer_deleted: true })
        : anyRoute(call),
    );
    const result = await h.run([
      'computers',
      'delete',
      COMPUTER.name,
      '--delete-snapshots',
      '--expect',
      'fingerprint-7',
    ]);
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['GET', `computers/${COMPUTER.name}`],
      ['DELETE', `computers/${COMPUTER.id}`],
    ]);
    expect(h.rec.last().query).toEqual({ snapshots: 'delete', expect: 'fingerprint-7' });
    expect(result.code).toBe(0);
    expect(result.frames[0].data).toEqual({
      id: COMPUTER.id,
      ok: true,
      deleted: true,
      computer_deleted: true,
      snapshots_deleted: 3,
      purge: null,
      error: null,
    });
  });

  it('reports a purge the platform answered ok: false as not done, and exits 1', async () => {
    // The 202 a queued purge answers: the computer is gone, some copies are
    // still queued. Printed as `deleted: true` and exit 0 before (OPL-5435).
    const h = harness((call) =>
      call.method === 'DELETE'
        ? json(
            {
              ok: false,
              snapshots_deleted: 1,
              computer_deleted: true,
              error: '2 snapshot copies are still being deleted',
              purge: {
                selected: 3,
                confirmed: 1,
                queued: 2,
                failed: 0,
                unknown: 0,
                remaining: 2,
                unselected: 0,
                complete: false,
              },
            },
            { status: 202 },
          )
        : anyRoute(call),
    );
    const result = await h.run([
      'computers',
      'delete',
      COMPUTER.name,
      '--delete-snapshots',
      '--expect',
      'fingerprint-7',
    ]);
    expect(result.code).toBe(1);
    expect(result.frames[0].ok).toBe(false);
    expect(result.frames[0].data).toMatchObject({
      id: COMPUTER.id,
      ok: false,
      computer_deleted: true,
      snapshots_deleted: 1,
      error: '2 snapshot copies are still being deleted',
      purge: { selected: 3, queued: 2, complete: false },
    });
  });

  it('writes screenshot bytes exactly and returns a file result', async () => {
    const path = join(await tempDir(), 'screen.png');
    const bytes = Uint8Array.from([137, 80, 0, 255, 10]);
    const h = harness((call) =>
      call.path.endsWith('/screenshot')
        ? new Response(bytes, { headers: { 'content-type': 'image/png' } })
        : anyRoute(call),
    );
    const result = await h.run([
      'computers',
      'screenshot',
      COMPUTER.id,
      '-o',
      path,
      '--width',
      '640',
      '--fresh',
    ]);
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['GET', `computers/${COMPUTER.id}/screenshot`],
    ]);
    expect(h.rec.last().query).toEqual({ w: '640', fresh: '1' });
    expect(await readFile(path)).toEqual(Buffer.from(bytes));
    expect(result.frames[0].data).toEqual({ path, bytes: bytes.length });
  });

  it("says when a screenshot is a suspended computer's saved frame", async () => {
    const path = join(await tempDir(), 'saved.jpg');
    const bytes = Uint8Array.from([255, 216, 255]);
    const respond: Responder = (call) =>
      call.path.endsWith('/screenshot')
        ? new Response(bytes, {
            headers: { 'content-type': 'image/jpeg', 'x-gc-frame': 'suspended' },
          })
        : anyRoute(call);
    const json = await harness(respond).run(['computers', 'screenshot', COMPUTER.id, '-o', path]);
    expect(json.frames[0].data).toEqual({ path, bytes: bytes.length, suspended: true });
    const text = await harness(respond).run(
      ['computers', 'screenshot', COMPUTER.id, '-o', path],
      false,
    );
    expect(text.code).toBe(0);
    expect(text.err).toMatch(/saved frame of a suspended computer/);
  });

  it('sends a screenshot region, scale, format and quality', async () => {
    const path = join(await tempDir(), 'screen.jpg');
    const bytes = Uint8Array.from([255, 216, 255]);
    const h = harness((call) =>
      call.path.endsWith('/screenshot')
        ? new Response(bytes, { headers: { 'content-type': 'image/jpeg' } })
        : anyRoute(call),
    );
    await h.run([
      'computers',
      'screenshot',
      COMPUTER.id,
      '-o',
      path,
      '--region',
      '0, 0,640,400',
      '--scale',
      '0.5',
      '--format',
      'jpeg',
      '--quality',
      '60',
    ]);
    expect(h.rec.last().query).toEqual({
      region: '0,0,640,400',
      scale: '0.5',
      format: 'jpeg',
      quality: '60',
    });
    expect(await readFile(path)).toEqual(Buffer.from(bytes));
  });

  it.each(['built', 'running', 'guest'])('waits until %s', async (until) => {
    const h = harness();
    const result = await h.run([
      'computers',
      'wait',
      COMPUTER.name,
      '--until',
      until,
      '--timeout-ms',
      '1000',
      '--poll-ms',
      '2',
    ]);
    expect(result.code).toBe(0);
    expect(h.rec.routes()).toEqual(
      until === 'guest'
        ? [
            ['GET', 'computers'],
            ['GET', `computers/${COMPUTER.name}`],
            ['POST', `computers/${COMPUTER.id}/exec`],
          ]
        : until === 'built'
          ? [
              ['GET', 'computers'],
              ['GET', `computers/${COMPUTER.name}`],
            ]
          : [
              ['GET', 'computers'],
              ['GET', `computers/${COMPUTER.name}`],
              ['GET', `computers/${COMPUTER.id}`],
            ],
    );
    if (until === 'guest') expect(h.rec.last().body).toMatchObject({ command: 'exit 0' });
    expect(result.frames[0].data.id).toBe(COMPUTER.id);
  });

  it('refuses ambiguous names before a mutation', async () => {
    const h = harness(() => json([COMPUTER, { ...COMPUTER, id: 'vm-other' }]));
    const result = await h.run(['computers', 'stop', COMPUTER.name]);
    expect(result.code).toBe(1);
    expect(result.frames[0].error.code).toBe('ambiguous_computer');
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['GET', `computers/${COMPUTER.name}`],
    ]);
  });

  it('can resolve an ID when the inventory request fails', async () => {
    const h = harness((call) =>
      call.path === '/computers' ? json({ error: 'unavailable' }, { status: 503 }) : json(COMPUTER),
    );
    const result = await h.run(['computers', 'stop', COMPUTER.id]);
    expect(result.code).toBe(0);
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['GET', `computers/${COMPUTER.id}`],
      ['POST', `computers/${COMPUTER.id}/stop`],
    ]);
  });
});

describe('computer ID precedence and lookup uncertainty', () => {
  const target = 'vm-lost';
  const other = { ...COMPUTER, id: 'vm-live', name: target };
  const lost = { ...COMPUTER, id: target, name: 'archived desktop', state: 'lost' };

  it('deletes an exact ID omitted from the list instead of a colliding live name', async () => {
    const h = harness((call) => {
      if (call.path === '/computers') return json([other]);
      if (call.method === 'GET' && call.path === `/computers/${target}`) return json(lost);
      return json({ ok: true, snapshots_deleted: 0 });
    });
    const result = await h.run(['computers', 'delete', target]);
    expect(result.code).toBe(0);
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['GET', `computers/${target}`],
      ['DELETE', `computers/${target}`],
    ]);
    expect(result.frames[0].data.id).toBe(target);
  });

  it('uses a listed exact ID even when another computer has that name', async () => {
    const h = harness((call) =>
      call.path === '/computers' ? json([other, lost]) : json({ ok: true, snapshots_deleted: 0 }),
    );
    const result = await h.run(['computers', 'delete', target]);
    expect(result.code).toBe(0);
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['DELETE', `computers/${target}`],
    ]);
    expect(result.frames[0].data.id).toBe(target);
  });

  it('does not fall back to a name when the direct ID request loses its connection', async () => {
    const h = harness((call) => {
      if (call.path === '/computers') return json([other]);
      throw new TypeError('connection lost');
    });
    const result = await h.run(['computers', 'delete', target]);
    expect(result.code).toBe(1);
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['GET', `computers/${target}`],
    ]);
  });

  it.each([401, 403, 429, 503])(
    'does not fall back to a name after HTTP %s from the ID lookup',
    async (status) => {
      const h = harness((call) =>
        call.path === '/computers'
          ? json([other])
          : json({ error: 'ID lookup refused' }, { status }),
      );
      const result = await h.run(['computers', 'delete', target]);
      expect(result.code).toBe(1);
      expect(result.frames[0].error.status).toBe(status);
      expect(h.rec.routes()).toEqual([
        ['GET', 'computers'],
        ['GET', `computers/${target}`],
      ]);
    },
  );

  it('falls back to a unique name only after a direct 404', async () => {
    const h = harness((call) => {
      if (call.path === '/computers') return json([other]);
      if (call.method === 'GET') return json({ error: 'no such ID' }, { status: 404 });
      return json({ ok: true, snapshots_deleted: 0 });
    });
    const result = await h.run(['computers', 'delete', target]);
    expect(result.code).toBe(0);
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['GET', `computers/${target}`],
      ['DELETE', 'computers/vm-live'],
    ]);
    expect(result.frames[0].data.id).toBe('vm-live');
  });

  it('does not select a name from an incomplete inventory even after a direct 404', async () => {
    const h = harness((call) =>
      call.path === '/computers'
        ? json([other], { headers: { 'X-GC-Incomplete': '0' } })
        : json({ error: 'no such ID' }, { status: 404 }),
    );
    const result = await h.run(['computers', 'delete', target]);
    expect(result.code).toBe(1);
    expect(h.rec.calls.every((call) => call.method === 'GET')).toBe(true);
  });

  it('refuses an ambiguous name after a direct 404', async () => {
    const h = harness((call) =>
      call.path === '/computers'
        ? json([other, { ...other, id: 'vm-second' }])
        : json({ error: 'no such ID' }, { status: 404 }),
    );
    const result = await h.run(['computers', 'delete', target]);
    expect(result.frames[0].error.code).toBe('ambiguous_computer');
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['GET', `computers/${target}`],
    ]);
  });

  // OPL-5980: the platform lets a computer be named like another's id, and the
  // name fallback after a 404 sent a command meant for a deleted computer to
  // the live computer named after it.
  describe('an id-shaped operand', () => {
    const deletedId = 'vm-0123456789ab';
    const namesake = { ...COMPUTER, id: 'vm-bbbbbbbbbbbb', name: deletedId };

    it.each([
      [['computers', 'delete', deletedId]],
      [['computers', 'stop', deletedId]],
      [['computers', 'rename', deletedId, 'other']],
      [['computers', 'get', deletedId]],
    ])('never falls back to a computer named like it: %j', async (args) => {
      const h = harness((call) =>
        call.path === '/computers'
          ? json([namesake])
          : call.method === 'GET' && call.path === `/computers/${deletedId}`
            ? json({ error: 'no such computer' }, { status: 404 })
            : json({ ok: true, snapshots_deleted: 0 }),
      );
      const result = await h.run(args);
      expect(result.code).toBe(1);
      expect(result.frames[0].error.code).toBe('not_found');
      expect(result.frames[0].error.status).toBe(404);
      expect(h.rec.routes()).toEqual([
        ['GET', 'computers'],
        ['GET', `computers/${deletedId}`],
      ]);
    });

    it('answers its 404 even when the listing failed or was incomplete', async () => {
      for (const listing of [
        () => json({ error: 'unavailable' }, { status: 503 }),
        () => json([namesake], { headers: { 'X-GC-Incomplete': '0' } }),
      ]) {
        const h = harness((call) =>
          call.path === '/computers'
            ? listing()
            : json({ error: 'no such computer' }, { status: 404 }),
        );
        const result = await h.run(['computers', 'delete', deletedId]);
        expect(result.frames[0].error.code).toBe('not_found');
        expect(h.rec.calls.every((call) => call.method === 'GET')).toBe(true);
      }
    });

    it('still finds the id when the listing omits it', async () => {
      const real = { ...COMPUTER, id: deletedId, name: 'archived desktop', state: 'lost' };
      const h = harness((call) => {
        if (call.path === '/computers') return json([namesake]);
        if (call.method === 'GET') return json(real);
        return json({ ok: true, snapshots_deleted: 0 });
      });
      const result = await h.run(['computers', 'delete', deletedId]);
      expect(result.code).toBe(0);
      expect(h.rec.routes().at(-1)).toEqual(['DELETE', `computers/${deletedId}`]);
    });
  });

  it('refuses a mismatched computer returned by the direct ID endpoint', async () => {
    const h = harness((call) =>
      call.path === '/computers' ? json([other]) : json({ ...lost, id: 'different-id' }),
    );
    const result = await h.run(['computers', 'delete', target]);
    expect(result.code).toBe(1);
    expect(h.rec.calls.every((call) => call.method === 'GET')).toBe(true);
  });
});

describe('exec preserves bytes, input and result semantics', () => {
  it('forwards seconds, cwd, env and desktop without changing the command', async () => {
    const h = harness((call) =>
      call.path.endsWith('/exec')
        ? json({
            ...EXEC_OK,
            exit_code: 7,
            stdout_b64: 'AP8=',
            stderr_b64: 'ZXJyCg==',
            out_truncated: true,
          })
        : anyRoute(call),
    );
    const text = "printf '%s\\n' '$HOME'\nexit 7";
    const result = await h.run([
      'computers',
      'exec',
      COMPUTER.id,
      '-c',
      text,
      '--timeout',
      '91',
      '--cwd',
      '/opt/work',
      '--env',
      'ONE=first',
      '--env',
      'TWO=second=2',
      '--desktop',
    ]);
    expect(h.rec.last().body).toEqual({
      command: text,
      timeout_s: 91,
      cwd: '/opt/work',
      env: { ONE: 'first', TWO: 'second=2' },
      session: 'desktop',
    });
    expect(result.code).toBe(7);
    expect(result.frames[0]).toMatchObject({
      ok: false,
      exit_code: 7,
      data: { exit_code: 7, stdout_base64: 'AP8=', stderr_base64: 'ZXJyCg==', out_truncated: true },
    });
    expect(result.err).toBe('');
  });

  it('reads piped command text unchanged', async () => {
    const input = 'echo first\nprintf second\n';
    const h = harness(anyRoute, input);
    expect((await h.run(['computers', 'exec', COMPUTER.id])).code).toBe(0);
    expect(h.rec.last().body).toEqual({ command: input, timeout_s: 30 });
  });

  it('returns a background handle and sends no foreground timeout', async () => {
    const h = harness();
    const result = await h.run([
      'computers',
      'exec',
      COMPUTER.name,
      '-c',
      'sleep 90',
      '--background',
      '--cwd',
      '/srv',
      '--env',
      'X=y',
      '--desktop',
    ]);
    expect(h.rec.last().body).toEqual({
      command: 'sleep 90',
      background: true,
      cwd: '/srv',
      env: { X: 'y' },
      session: 'desktop',
    });
    expect(result.frames[0].data).toMatchObject({ pid: 4242, running: true });
  });

  it('keeps plain stdout/stderr separate and reports incomplete output', async () => {
    const h = harness((call) =>
      call.path.endsWith('/exec')
        ? json({ ...EXEC_OK, stdout_b64: 'AP8=', stderr_b64: 'ZXJyCg==', err_truncated: true })
        : anyRoute(call),
    );
    const result = await h.run(['computers', 'exec', COMPUTER.id, '-c', 'print'], false);
    expect(result.bytes).toEqual(Buffer.from([0, 255]));
    expect(result.err).toContain('err\n');
    expect(result.err).toContain('incomplete');
  });

  it.each([
    [{ timed_out: true }, 124],
    [{ exit_code: null }, 1],
    [{ exit_code: 256 }, 1],
  ] as const)('does not report a failed or unknown execution as success', async (fields, code) => {
    const h = harness((call) =>
      call.path.endsWith('/exec') ? json({ ...EXEC_OK, ...fields }) : anyRoute(call),
    );
    expect((await h.run(['computers', 'exec', COMPUTER.id, '-c', 'work'])).code).toBe(code);
  });

  it('rejects empty input before requests', async () => {
    const h = harness(anyRoute, '');
    const result = await h.run(['computers', 'exec', 'vm']);
    expect(result.code).toBe(1);
    expect(h.rec.calls).toEqual([]);
  });

  // OPL-5973: with -c, stdin was still read to its end when it was not a
  // terminal, so a CI step whose stdin stays open hung before sending anything.
  it('never reads stdin when -c gives the command', async () => {
    const h = harness();
    const stdin = Object.assign(new Readable({ read() {} }), { isTTY: false });
    const read = vi.spyOn(stdin, 'read');
    h.io.stdin = stdin;
    const result = await h.run(['computers', 'exec', COMPUTER.id, '-c', 'echo hi']);
    expect(result.code).toBe(0);
    expect(read).not.toHaveBeenCalled();
    expect(h.rec.calls.find((c) => c.path.endsWith('/exec'))?.body).toMatchObject({
      command: 'echo hi',
    });
  });
});

describe('executable process exit status', () => {
  it('normalizes fractional remote exit codes before the real entrypoint exits', async () => {
    const directory = await tempDir();
    const root = fileURLToPath(new URL('..', import.meta.url));
    execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url)),
        '-p',
        'tsconfig.build.json',
        '--outDir',
        directory,
      ],
      { cwd: root, timeout: 30_000 },
    );
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({
        type: 'module',
        imports: {
          '#credentials': {
            browser: './credentials-browser.js',
            node: './credentials.js',
            default: './credentials-browser.js',
          },
        },
      }),
    );
    const preload = join(directory, 'fetch.mjs');
    await writeFile(
      preload,
      `const computer = ${JSON.stringify(COMPUTER)};
globalThis.fetch = async (input) => new Response(JSON.stringify(String(input).endsWith('/exec') ? {exit_code:0.5,stdout_b64:'',stderr_b64:'',timed_out:false} : String(input).endsWith('/computers') ? [computer] : computer), {headers:{'content-type':'application/json'}});`,
    );
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        preload,
        join(directory, 'cli.js'),
        'computers',
        'exec',
        COMPUTER.id,
        '-c',
        'exit 0',
        '--json',
      ],
      {
        env: { ...process.env, MANDALA_API_KEY: 'com_executable_test', MANDALA_BASE_URL: BASE },
        encoding: 'utf8',
        timeout: 10_000,
      },
    );
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(1);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      exit_code: 1,
      data: { exit_code: 0.5 },
    });
  }, 40_000);
});

describe('sizes', () => {
  it('lists every named size with its shape and whether the plan allows it', async () => {
    const h = harness(() =>
      json([
        {
          id: 'small',
          label: 'Small',
          template: 'system/base@1.2.0',
          cpu: 2,
          ram_mb: 4096,
          disk_gb: 20,
          allowed: true,
          cheapest_plan: 'solo',
          extra: 'not printed',
        },
        {
          id: 'large',
          label: 'Large',
          template: 'system/base@1.2.0',
          cpu: 8,
          ram_mb: 16384,
          disk_gb: 80,
          allowed: false,
        },
      ]),
    );
    const result = await h.run(['sizes', 'list']);
    expect(h.rec.routes()).toEqual([['GET', 'sizes']]);
    expect(result.code).toBe(0);
    expect(result.frames[0].data).toEqual({
      items: [
        {
          id: 'small',
          label: 'Small',
          template: 'system/base@1.2.0',
          cpu: 2,
          ram_mb: 4096,
          disk_gb: 20,
          allowed: true,
          cheapest_plan: 'solo',
        },
        {
          id: 'large',
          label: 'Large',
          template: 'system/base@1.2.0',
          cpu: 8,
          ram_mb: 16384,
          disk_gb: 80,
          allowed: false,
          cheapest_plan: null,
        },
      ],
    });
  });
});

describe('templates', () => {
  it('lists raw template fields and completeness', async () => {
    const h = harness(() => json([TEMPLATE_CHECK.template]));
    const result = await h.run(['templates', 'list']);
    expect(h.rec.routes()).toEqual([['GET', 'templates']]);
    expect(result.frames[0].data).toEqual({ items: [TEMPLATE_CHECK.template], incomplete: null });
  });

  it.each([
    ['get', 'GET'],
    ['retire', 'DELETE'],
  ])('%s uses namespace, name and explicit version', async (verb, method) => {
    const h = harness();
    const result = await h.run(['templates', verb!, 'acme', 'workbench', '--version', '2.3.4']);
    expect(h.rec.routes()).toEqual([[method, 'templates/acme/workbench']]);
    expect(h.rec.last().query).toEqual({ version: '2.3.4' });
    expect(result.code).toBe(0);
    expect(result.frames[0].data).toHaveProperty(verb === 'get' ? 'document' : 'retired');
  });

  it.each([
    ['validate', 'templates/validate'],
    ['publish', 'templates'],
    ['build', 'builds'],
  ])('%s sends the exact document bytes', async (verb, route) => {
    const document = '{"apiVersion":"mandala/v1","kind":"Template"}\n';
    const path = join(await tempDir(), 'template.json');
    await writeFile(path, document);
    const h = harness();
    const result = await h.run([
      'templates',
      verb!,
      path,
      ...(verb === 'build' ? ['--no-reuse'] : []),
    ]);
    expect(h.rec.routes()).toEqual([['POST', route]]);
    expect(Buffer.from(h.rec.last().raw!).toString()).toBe(document);
    expect(h.rec.last().query).toEqual(verb === 'build' ? { no_reuse: 'true' } : {});
    expect(result.code).toBe(0);
    expect(result.frames[0].data).toHaveProperty(
      verb === 'validate' ? 'valid' : verb === 'publish' ? 'document' : 'id',
    );
  });

  it('accepts template stdin and exposes invalid validation results', async () => {
    const h = harness(() => json({ valid: false, errors: ['invalid document'] }), 'bad document\n');
    const result = await h.run(['templates', 'validate', '-']);
    expect(result.code).toBe(1);
    expect(result.frames[0].data.valid).toBe(false);
    expect(Buffer.from(h.rec.last().raw!).toString()).toBe('bad document\n');
  });

  it('watches a build as NDJSON with a terminal summary', async () => {
    const h = harness(() => buildEvents());
    const result = await h.run(['templates', 'watch', 'bld-1']);
    expect(h.rec.routes()).toEqual([['GET', 'builds/bld-1/events']]);
    expect(result.code).toBe(0);
    expect(result.frames.map((f) => f.type)).toEqual(['progress', 'progress', 'done']);
    expect(result.frames.at(-1)).toMatchObject({
      schema_version: 2,
      command: 'templates watch',
      timestamp: stamp,
      data: { status: 'succeeded', done: true, exit_code: 0 },
    });
  });

  it.each(['failed', 'early EOF', 'stream error'])(
    'does not claim build success after %s',
    async (mode) => {
      const progress = {
        ...BUILD_PROGRESS,
        status: mode === 'failed' ? 'failed' : 'running',
        done: mode === 'failed',
      };
      const h = harness(
        () =>
          new Response(
            `event: ${mode === 'stream error' ? 'error' : mode === 'failed' ? 'done' : 'progress'}\ndata: ${JSON.stringify(progress)}\n\n`,
            { headers: { 'content-type': 'text/event-stream' } },
          ),
      );
      const result = await h.run(['templates', 'watch', 'build-other']);
      expect(result.code).toBe(1);
      expect(result.frames.at(-1).type).toBe(mode === 'failed' ? 'done' : 'error');
    },
  );
});

describe('snapshots', () => {
  const snapshotRows =
    (rows: unknown[], headers: Record<string, string> = {}): Responder =>
    (call) =>
      call.path === '/snapshots' ? json(rows, { headers }) : anyRoute(call);

  it('lists with filters, unfinished rows and partial status', async () => {
    const unrelated = { ...SNAPSHOT, id: 'snapshot-other', computer_id: 'vm-other' };
    const h = harness(snapshotRows([SNAPSHOT, unrelated], { 'X-GC-Incomplete': '1' }));
    const result = await h.run([
      'snapshots',
      'list',
      '--computer',
      SNAPSHOT.computer_id,
      '--include-unfinished',
      '--allow-partial',
    ]);
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['GET', 'snapshots'],
    ]);
    expect(h.rec.last().query).toEqual({ include: 'unfinished', allow_partial: '1' });
    expect(result.frames[0].data).toEqual({ items: [SNAPSHOT], incomplete: 1 });
  });

  // OPL-5973: --computer compared ids, so a name matched no row and the list
  // came back empty, saying nothing. A name is resolved, as moves list does.
  it('resolves --computer by name, and keeps an unknown one as an id for a deleted computer', async () => {
    const unrelated = { ...SNAPSHOT, id: 'snapshot-other', computer_id: 'vm-other' };
    const h = harness(snapshotRows([SNAPSHOT, unrelated]));
    const named = await h.run(['snapshots', 'list', '--computer', COMPUTER.name]);
    expect(named.code).toBe(0);
    expect(named.frames[0].data).toEqual({ items: [SNAPSHOT], incomplete: null });
    const gone = { ...SNAPSHOT, id: 'snapshot-gone', computer_id: 'vm-gone' };
    const g = harness((call) =>
      call.path === '/computers/vm-gone'
        ? json({ error: 'no such computer' }, { status: 404 })
        : snapshotRows([SNAPSHOT, gone])(call),
    );
    const deleted = await g.run(['snapshots', 'list', '--computer', 'vm-gone']);
    expect(deleted.code).toBe(0);
    expect(deleted.frames[0].data).toEqual({ items: [gone], incomplete: null });
    expect(deleted.err).toContain('listing the snapshots recorded under the id vm-gone');
  });

  // Codex, round 1 on OPL-5973: a deleted computer's id fell through its 404 to
  // a live computer NAMED like it, and that computer's snapshots came back.
  it('takes an id-shaped --computer as that id, never as a name', async () => {
    const deletedId = 'vm-0123456789ab';
    const impostor = { ...COMPUTER, id: 'vm-bbbbbbbbbbbb', name: deletedId };
    const theirs = { ...SNAPSHOT, id: 'snapshot-theirs', computer_id: impostor.id };
    const mine = { ...SNAPSHOT, id: 'snapshot-mine', computer_id: deletedId };
    const h = harness((call) =>
      call.path === '/computers'
        ? json([impostor])
        : call.path === `/computers/${deletedId}`
          ? json({ error: 'no such computer' }, { status: 404 })
          : snapshotRows([theirs, mine])(call),
    );
    const result = await h.run(['snapshots', 'list', '--computer', deletedId]);
    expect(result.code).toBe(0);
    expect(result.frames[0].data).toEqual({ items: [mine], incomplete: null });
    expect(h.rec.routes()).toEqual([['GET', 'snapshots']]);
  });

  it('captures with the requested name and memory without waiting', async () => {
    const h = harness();
    const result = await h.run([
      'snapshots',
      'create',
      COMPUTER.id,
      '--name',
      'checkpoint',
      '--memory',
      '--no-wait',
      '--timeout-ms',
      '93',
      '--poll-ms',
      '7',
    ]);
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['POST', `computers/${COMPUTER.id}/snapshots`],
    ]);
    expect(h.rec.last().body).toEqual({ memory: true, name: 'checkpoint' });
    expect(result.frames[0].data.state).toBe('capturing');
  });

  it('waits for default snapshot capture completion', async () => {
    const h = harness();
    const result = await h.run(['snapshots', 'create', COMPUTER.id, '--poll-ms', '1']);
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['POST', `computers/${COMPUTER.id}/snapshots`],
      ['GET', 'snapshots'],
    ]);
    expect(result.frames[0].data.state).toBe('durable');
  });

  it('restores the exact snapshot, and names the operation it recorded', async () => {
    const h = harness();
    const result = await h.run(['snapshots', 'restore', 'snapshot-8']);
    expect(h.rec.routes()).toEqual([['POST', 'snapshots/snapshot-8/restore']]);
    expect(result.frames[0].data).toEqual({
      id: 'snapshot-8',
      restored: true,
      running: false,
      waited: true,
      operation_id: null,
    });
    const op = 'op_0123456789abcdef01234567';
    const acked = harness((call) =>
      call.path.endsWith('/restore') ? json({ ok: true, operation_id: op }) : anyRoute(call),
    );
    const named = await acked.run(['snapshots', 'restore', 'snapshot-8']);
    expect(named.frames[0].data).toEqual({
      id: 'snapshot-8',
      restored: true,
      running: false,
      waited: true,
      operation_id: op,
    });
  });

  it.each([true, false])(
    'restores an accepted snapshot restore with no-wait=%s (OPL-6761)',
    async (noWait) => {
      const op = 'op_0123456789abcdef01234567';
      const h = harness((call) =>
        call.path.endsWith('/restore')
          ? json({ ok: true, operation_id: op }, { status: 202 })
          : call.path === `/operations/${op}`
            ? json({ ...OPERATION, id: op, kind: 'restore' })
            : anyRoute(call),
      );
      const result = await h.run([
        'snapshots',
        'restore',
        'snapshot-8',
        '--poll-ms',
        '1',
        ...(noWait ? ['--no-wait'] : []),
      ]);
      expect(h.rec.routes()).toEqual([
        ['POST', 'snapshots/snapshot-8/restore'],
        ...(noWait ? [] : [['GET', `operations/${op}`]]),
      ]);
      expect(result.frames[0].data).toEqual({
        id: 'snapshot-8',
        restored: !noWait,
        running: noWait,
        waited: !noWait,
        operation_id: op,
      });
    },
  );

  it('exits non-zero on an accepted restore that names no operation, with its key (OPL-6761)', async () => {
    const h = harness((call) =>
      call.path.endsWith('/restore') ? json({ ok: true }, { status: 202 }) : anyRoute(call),
    );
    const result = await h.run([
      'snapshots',
      'restore',
      'snapshot-8',
      '--idempotency-key',
      'k-cli',
    ]);
    expect(result.code).not.toBe(0);
    expect(h.rec.routes()).toEqual([['POST', 'snapshots/snapshot-8/restore']]);
    const error = result.frames.at(-1).error;
    expect(error.code).toBe('accepted_unconfirmed');
    expect(error.idempotency_key).toBe('k-cli');
    const noWait = await harness((call) =>
      call.path.endsWith('/restore') ? json({ ok: true }, { status: 202 }) : anyRoute(call),
    ).run(['snapshots', 'restore', 'snapshot-8', '--no-wait']);
    expect(noWait.code).toBe(0);
    expect(noWait.frames[0].data).toEqual({
      id: 'snapshot-8',
      restored: false,
      running: true,
      waited: false,
      operation_id: null,
    });
  });

  it.each([
    ['failed', 'operation_failed'],
    ['running', 'timeout'],
  ])(
    'keeps the key and the operation of an accepted restore whose wait ended %s (OPL-6761)',
    async (state, code) => {
      const op = 'op_0123456789abcdef01234567';
      const h = harness((call) =>
        call.path.endsWith('/restore')
          ? json({ ok: true, operation_id: op }, { status: 202 })
          : call.path === `/operations/${op}`
            ? json({
                ...OPERATION,
                id: op,
                kind: 'restore',
                state,
                ...(state === 'failed'
                  ? { error: { code: 'restore_failed', message: 'It stopped.' } }
                  : { finished_at: null }),
              })
            : anyRoute(call),
      );
      const result = await h.run([
        'snapshots',
        'restore',
        'snapshot-8',
        '--idempotency-key',
        'k-wait',
        '--timeout-ms',
        '30',
        '--poll-ms',
        '1',
      ]);
      expect(result.code).not.toBe(0);
      const error = result.frames.at(-1).error;
      expect(error.code).toBe(code);
      expect(error.idempotency_key).toBe('k-wait');
      expect(error.operation_id).toBe(op);
    },
  );

  it('keeps the key and the operation when Ctrl-C ends the wait for an accepted restore (OPL-6761)', async () => {
    const op = 'op_0123456789abcdef01234567';
    const h = harness((call) =>
      call.path.endsWith('/restore')
        ? json({ ok: true, operation_id: op }, { status: 202 })
        : new Promise<Response>(() => {}),
    );
    const pending = h.run(['snapshots', 'restore', 'snapshot-8', '--idempotency-key', 'k-sigint']);
    await vi.waitFor(() => expect(h.rec.calls).toHaveLength(2));
    process.emit('SIGINT');
    const result = await pending;
    expect(result.code).toBe(130);
    const error = result.frames.at(-1).error;
    expect(error.code).toBe('cancelled');
    expect(error.idempotency_key).toBe('k-sigint');
    expect(error.operation_id).toBe(op);
  });

  it.each([true, false])(
    'prints the key a restore was sent with when Ctrl-C comes before an answer (json: %s)',
    async (asJson) => {
      const h = harness(() => new Promise<Response>(() => {}));
      const pending = h.run(['snapshots', 'restore', 'snapshot-8'], asJson);
      await vi.waitFor(() => expect(h.rec.calls).toHaveLength(1));
      process.emit('SIGINT');
      const result = await pending;
      expect(result.code).toBe(130);
      const key = h.rec.last().headers['Idempotency-Key'];
      expect(key).toBeTruthy();
      if (!asJson) {
        expect(result.err).toContain(key);
        expect(result.err).toContain('may still be running');
        return;
      }
      const error = result.frames.at(-1).error;
      expect(error.code).toBe('cancelled');
      expect(error.message).toContain('may still be running');
      expect(error.idempotency_key).toBe(key);
      expect(error).not.toHaveProperty('operation_id');
    },
  );

  it.each([
    ['an abort that was not Ctrl-C', () => new DOMException('aborted elsewhere', 'AbortError')],
    ['a fetch TypeError', () => new TypeError('fetch failed')],
  ])(
    'keeps the key and the operation when a poll fails with %s (OPL-6761)',
    async (_label, failure) => {
      const op = 'op_0123456789abcdef01234567';
      const h = harness((call) => {
        if (call.path.endsWith('/restore'))
          return json({ ok: true, operation_id: op }, { status: 202 });
        throw failure();
      });
      const result = await h.run([
        'snapshots',
        'restore',
        'snapshot-8',
        '--idempotency-key',
        'k-poll',
        '--timeout-ms',
        '50',
        '--poll-ms',
        '1',
      ]);
      expect(result.code).toBe(1);
      const error = result.frames.at(-1).error;
      expect(error.code).not.toBe('cancelled');
      expect(error.idempotency_key).toBe('k-poll');
      expect(error.operation_id).toBe(op);
    },
  );

  it('reads builds, one build, its progress and the template schema', async () => {
    const h = harness();
    const listed = await h.run(['builds', 'list', '--allow-partial']);
    expect(listed.code).toBe(0);
    expect(h.rec.last()).toMatchObject({ method: 'GET', path: '/builds' });
    expect(h.rec.last().query).toEqual({ allow_partial: '1' });
    expect(listed.frames[0].data).toHaveProperty('incomplete');
    const one = await h.run(['builds', 'get', 'bld-1']);
    expect(one.code).toBe(0);
    expect(h.rec.last()).toMatchObject({ method: 'GET', path: '/builds/bld-1' });
    const progress = await h.run(['builds', 'progress', 'bld-1']);
    expect(progress.code).toBe(0);
    expect(h.rec.last()).toMatchObject({ method: 'GET', path: '/builds/bld-1/progress' });
    const schema = await h.run(['templates', 'schema']);
    expect(schema.code).toBe(0);
    expect(h.rec.last()).toMatchObject({ method: 'GET', path: '/templates/schema' });
  });

  it('lists workspaces, reads one, and lists its members', async () => {
    const h = harness();
    const listed = await h.run(['workspaces', 'list']);
    expect(listed.code).toBe(0);
    expect(listed.frames[0].data).toEqual([WORKSPACE]);
    const one = await h.run(['workspaces', 'get', WORKSPACE.id]);
    expect(h.rec.last()).toMatchObject({ method: 'GET', path: `/workspaces/${WORKSPACE.id}` });
    expect(one.frames.at(-1).data).toEqual(WORKSPACE);
    const members = await h.run(['workspaces', 'members', WORKSPACE.id]);
    expect(h.rec.last()).toMatchObject({
      method: 'GET',
      path: `/workspaces/${WORKSPACE.id}/members`,
    });
    expect(members.frames.at(-1).data).toEqual([WORKSPACE_MEMBER]);
  });

  it.each([true, false])(
    'preserves raw workspace seat state with jsonMode=%s',
    async (jsonMode) => {
      const { seat_suspended: _seat, ...older } = WORKSPACE_MEMBER;
      const rows = [
        { ...WORKSPACE_MEMBER, suspended: false, seat_suspended: false },
        { ...WORKSPACE_MEMBER, suspended: false, seat_suspended: true },
        { ...WORKSPACE_MEMBER, suspended: true, seat_suspended: false },
        { ...WORKSPACE_MEMBER, suspended: true, seat_suspended: true },
        older,
      ];
      const h = harness((call) =>
        call.path === `/workspaces/${WORKSPACE.id}/members` ? json(rows) : anyRoute(call),
      );
      const result = await h.run(['workspaces', 'members', WORKSPACE.id], jsonMode);
      expect(result.code).toBe(0);
      const printed = jsonMode ? result.frames.at(-1).data : JSON.parse(result.out);
      expect(printed).toEqual(rows);
      expect(printed.at(-1)).not.toHaveProperty('seat_suspended');
    },
  );

  // A workspace by name, as a computer is taken by name (OPL-5471). It was
  // sent as typed, and `workspaces get customers` answered not found.
  it.each([
    ['get', `/workspaces/${WORKSPACE.id}`],
    ['members', `/workspaces/${WORKSPACE.id}/members`],
  ])('reads workspaces %s by name as well as by id', async (verb, path) => {
    const h = harness();
    const byName = await h.run(['workspaces', verb, WORKSPACE.name]);
    expect(byName.code).toBe(0);
    expect(h.rec.routes()).toEqual([
      ['GET', 'workspaces'],
      ['GET', path.slice(1)],
    ]);
    const before = h.rec.calls.length;
    const byId = await h.run(['workspaces', verb, WORKSPACE.id]);
    expect(byId.code).toBe(0);
    expect(h.rec.calls.slice(before).map((c) => c.path)).toEqual(['/workspaces', path]);
  });

  it('prefers a workspace id over a workspace that is named like it', async () => {
    const other = { ...WORKSPACE, id: 'wsp-bbbbbbbbbbbb', name: WORKSPACE.id };
    const h = harness((call) =>
      call.path === '/workspaces' ? json([WORKSPACE, other]) : anyRoute(call),
    );
    await h.run(['workspaces', 'get', WORKSPACE.id]);
    expect(h.rec.last().path).toBe(`/workspaces/${WORKSPACE.id}`);
  });

  it('refuses a workspace name that fits more than one, naming their ids', async () => {
    const twin = { ...WORKSPACE, id: 'wsp-bbbbbbbbbbbb' };
    const h = harness((call) =>
      call.path === '/workspaces' ? json([WORKSPACE, twin]) : anyRoute(call),
    );
    const result = await h.run(['workspaces', 'members', WORKSPACE.name]);
    expect(result.code).toBe(1);
    expect(result.frames[0].error.code).toBe('ambiguous_workspace');
    expect(result.frames[0].error.message).toContain(`${WORKSPACE.id}, ${twin.id}`);
    expect(h.rec.routes()).toEqual([['GET', 'workspaces']]);
  });

  it('sends a workspace nobody is named as typed, and the 404 is not found', async () => {
    const h = harness((call) =>
      call.path === '/workspaces/nobody'
        ? json({ error: 'workspace not found' }, { status: 404 })
        : anyRoute(call),
    );
    const result = await h.run(['workspaces', 'get', 'nobody']);
    expect(result.code).toBe(1);
    expect(result.frames[0].error.code).toBe('not_found');
    expect(h.rec.routes()).toEqual([
      ['GET', 'workspaces'],
      ['GET', 'workspaces/nobody'],
    ]);
  });

  // A listing that fails must not stop an id from being read (OPL-5471 review):
  // the direct read is what worked before names were taken.
  it.each([
    ['get', `/workspaces/${WORKSPACE.id}`],
    ['members', `/workspaces/${WORKSPACE.id}/members`],
  ])('reads workspaces %s by id when the listing fails', async (verb, path) => {
    const h = harness((call) =>
      call.path === '/workspaces' ? json({ error: 'down' }, { status: 503 }) : anyRoute(call),
    );
    const result = await h.run(['workspaces', verb, WORKSPACE.id]);
    expect(result.code).toBe(0);
    expect(h.rec.routes()).toEqual([
      ['GET', 'workspaces'],
      ['GET', path.slice(1)],
    ]);
  });

  it('reports the failed listing, not not found, for a name it could not resolve', async () => {
    const h = harness((call) =>
      call.path === '/workspaces'
        ? json({ error: 'down' }, { status: 503 })
        : call.path === `/workspaces/${WORKSPACE.name}`
          ? json({ error: 'workspace not found' }, { status: 404 })
          : anyRoute(call),
    );
    const result = await h.run(['workspaces', 'get', WORKSPACE.name]);
    expect(result.code).toBe(1);
    expect(result.frames[0].error.code).not.toBe('not_found');
    expect(result.frames[0].error.message).toContain('down');
    expect(h.rec.routes()).toEqual([
      ['GET', 'workspaces'],
      ['GET', `workspaces/${WORKSPACE.name}`],
    ]);
  });

  // The writes (platform OPL-5473): create by name, rename and rm by name or
  // id, and rm only with --yes, because it revokes the workspace's keys.
  it('creates a workspace with the name as typed', async () => {
    const h = harness();
    const made = await h.run(['workspaces', 'create', 'customer-acme']);
    expect(made.code).toBe(0);
    expect(h.rec.routes()).toEqual([['POST', 'workspaces']]);
    expect(h.rec.last().body).toEqual({ name: 'customer-acme' });
    expect(made.frames[0].data).toEqual(WORKSPACE);
  });

  it('refuses an empty workspace name before any request', async () => {
    const h = harness();
    const result = await h.run(['workspaces', 'create', '  ']);
    expect(result.code).not.toBe(0);
    expect(h.rec.calls).toHaveLength(0);
  });

  // By name the listing resolves it; an id-shaped target is sent as the id
  // with no listing at all (see the id-shaped test below).
  it.each([
    ['by name', WORKSPACE.name, [['GET', 'workspaces']]],
    ['by id', WORKSPACE.id, []],
  ])('renames a workspace %s', async (_how, target, listed) => {
    const h = harness();
    const renamed = await h.run(['workspaces', 'rename', target, 'customers-2']);
    expect(renamed.code).toBe(0);
    expect(h.rec.routes()).toEqual([...listed, ['PATCH', `workspaces/${WORKSPACE.id}`]]);
    expect(h.rec.last().body).toEqual({ name: 'customers-2' });
  });

  it.each([
    ['by name', WORKSPACE.name, [['GET', 'workspaces']]],
    ['by id', WORKSPACE.id, []],
  ])(
    'deletes a workspace %s with --yes and reports the keys it revoked',
    async (_how, target, listed) => {
      const h = harness();
      const gone = await h.run(['workspaces', 'rm', target, '--yes']);
      expect(gone.code).toBe(0);
      expect(h.rec.routes()).toEqual([...listed, ['DELETE', `workspaces/${WORKSPACE.id}`]]);
      expect(gone.frames[0].data).toEqual({ ok: true, revoked_keys: 2 });
    },
  );

  it('refuses to delete a workspace without --yes, before any request, saying what it would revoke', async () => {
    const h = harness();
    const result = await h.run(['workspaces', 'rm', WORKSPACE.name]);
    expect(result.code).toBe(1);
    expect(result.frames[0].error.code).toBe('confirmation_required');
    expect(result.frames[0].error.message).toMatch(/revokes every API key confined to it/);
    expect(result.frames[0].error.message).toContain('deletes its webhook subscriptions');
    expect(result.frames[0].error.message).toContain('--yes');
    expect(h.rec.calls).toHaveLength(0);
  });

  // The platform refuses deletion while a workspace holds computers or active secrets.
  it('explains the computer and secret prerequisites before workspace deletion', async () => {
    const result = await harness().run(['workspaces', 'rm', WORKSPACE.name]);
    const message: string = result.frames[0].error.message;
    expect(message).toContain('computers or active secrets cannot be deleted');
    expect(message).toContain(
      'Move its computers with computers move COMPUTER --workspace ID or delete them',
    );
    expect(message).toContain('explicitly delete its active secrets first');
    expect(message).not.toMatch(/kept|not touched/);
    const help = COMMANDS.find((c) => c.path === 'workspaces rm')!.description;
    expect(help).toMatch(/it must hold no computers or active secrets/);
    expect(help).not.toMatch(/kept|not touched/);
  });

  it.each([false, true])(
    'reports a workspace secret conflict without retry or cleanup (json=%s)',
    async (jsonMode) => {
      const message =
        'This workspace still holds 1 secret. Delete it first: a workspace that holds secrets cannot be deleted.';
      const h = harness(() => json({ error: message, reason: 'unsupported' }, { status: 409 }));
      const result = await h.run(['workspaces', 'rm', WORKSPACE.id, '--yes'], jsonMode);

      expect(result.code).toBe(1);
      if (jsonMode) {
        expect(result.frames).toHaveLength(1);
        expect(result.frames[0]).toMatchObject({
          ok: false,
          error: { code: 'conflict', status: 409, reason: 'unsupported', message },
        });
      } else {
        expect(result.out).toBe('');
        expect(result.err).toContain(message);
      }
      expect(h.rec.routes()).toEqual([['DELETE', `workspaces/${WORKSPACE.id}`]]);
    },
  );

  it('refuses to rename or delete a workspace name that fits more than one', async () => {
    const twin = { ...WORKSPACE, id: 'wsp-bbbbbbbbbbbb' };
    const h = harness((call) =>
      call.path === '/workspaces' ? json([WORKSPACE, twin]) : anyRoute(call),
    );
    for (const args of [
      ['workspaces', 'rename', WORKSPACE.name, 'x'],
      ['workspaces', 'rm', WORKSPACE.name, '--yes'],
    ]) {
      const result = await h.run(args);
      expect(result.code).toBe(1);
      expect(result.frames[0].error.code).toBe('ambiguous_workspace');
    }
    expect(h.rec.calls.every((c) => c.method === 'GET')).toBe(true);
  });

  // A retried rm (or rename) of a workspace already gone must not land on
  // another workspace whose NAME is that id: an id-shaped target is always an
  // id, and the platform's 404 is the answer.
  it.each([
    [['workspaces', 'rm', 'wsp-0123456789ab', '--yes'], 'DELETE'],
    [['workspaces', 'rename', 'wsp-0123456789ab', 'x'], 'PATCH'],
  ])('sends an id-shaped workspace target as an id, never as a name (%s)', async (args, method) => {
    const namedLikeIt = { ...WORKSPACE, id: 'wsp-bbbbbbbbbbbb', name: 'wsp-0123456789ab' };
    const h = harness((call) =>
      call.path === '/workspaces'
        ? json([namedLikeIt])
        : call.path === '/workspaces/wsp-0123456789ab'
          ? json({ error: 'workspace not found' }, { status: 404 })
          : anyRoute(call),
    );
    const result = await h.run(args);
    expect(result.code).not.toBe(0);
    expect(h.rec.calls.some((c) => c.path.includes(namedLikeIt.id))).toBe(false);
    expect(h.rec.routes()).toContainEqual([method, 'workspaces/wsp-0123456789ab']);
  });

  it('clones the exact snapshot with a new computer name', async () => {
    const h = harness();
    const result = await h.run(['snapshots', 'clone', 'snapshot-8', '--name', 'recovered']);
    expect(h.rec.routes()).toEqual([['POST', 'snapshots/snapshot-8/clone']]);
    expect(h.rec.last().body).toEqual({ name: 'recovered' });
    expect(result.frames[0].data.id).toBe(COMPUTER.id);
  });

  // Platform OPL-4964: the two memory-clone flags map to the two options, and
  // the platform's answer about the session is in the output as it came.
  it.each([
    [['--disk-only'], { memory: false }],
    [['--inherit-secrets'], { inherit_secrets: true }],
  ])('clones with %j as %j', async (flags, body) => {
    const h = harness((call) =>
      call.path === '/snapshots/snapshot-8/clone'
        ? json({ ...COMPUTER, memory_dropped: true, memory_dropped_reason: 'secrets' })
        : anyRoute(call),
    );
    const result = await h.run(['snapshots', 'clone', 'snapshot-8', ...flags]);
    expect(h.rec.last().body).toEqual(body);
    expect(result.frames[0].data.memory_dropped).toBe(true);
    expect(result.frames[0].data.memory_dropped_reason).toBe('secrets');
  });

  it('refuses both memory-clone flags at once, before sending anything', async () => {
    const h = harness();
    const result = await h.run([
      'snapshots',
      'clone',
      'snapshot-8',
      '--disk-only',
      '--inherit-secrets',
    ]);
    expect(result.code).not.toBe(0);
    expect(h.rec.routes()).toEqual([]);
  });

  it.each([true, false])('deletes with no-wait=%s', async (noWait) => {
    const h = harness((call) => (call.path === '/snapshots' ? json([]) : anyRoute(call)));
    const result = await h.run([
      'snapshots',
      'delete',
      'snapshot-8',
      '--timeout-ms',
      '100',
      '--poll-ms',
      '1',
      ...(noWait ? ['--no-wait'] : []),
    ]);
    expect(h.rec.routes()).toEqual([
      ['DELETE', 'snapshots/snapshot-8'],
      ...(noWait ? [] : [['GET', 'snapshots']]),
    ]);
    expect(result.frames[0].data).toEqual({ id: 'snapshot-8', accepted: true, waited: !noWait });
  });

  it.each([
    [
      ['holdings'],
      'GET',
      `computers/${COMPUTER.id}/snapshots`,
      { count: 3, size_bytes: 4096, fingerprint: 'snapshot-set' },
    ],
    [
      ['schedule', 'get'],
      'GET',
      `computers/${COMPUTER.id}/schedule`,
      { enabled: true, hour: 11, minute: 23, tz: 'UTC' },
    ],
    [['schedule', 'clear'], 'DELETE', `computers/${COMPUTER.id}/schedule`, {}],
  ] as const)('%s returns the resource response', async (args, method, path, response) => {
    const h = harness((call) => (call.path === '/computers' ? json([COMPUTER]) : json(response)));
    const result = await h.run(['snapshots', ...args, COMPUTER.id]);
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      [method, path],
    ]);
    expect(result.frames[0].data).toEqual(response);
  });

  it('sets a disabled schedule with distinct time fields', async () => {
    const h = harness((call) => (call.path === '/computers' ? json([COMPUTER]) : json(call.body)));
    const result = await h.run([
      'snapshots',
      'schedule',
      'set',
      COMPUTER.id,
      '--hour',
      '17',
      '--minute',
      '41',
      '--tz',
      'America/Chicago',
      '--disabled',
    ]);
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['PUT', `computers/${COMPUTER.id}/schedule`],
    ]);
    expect(h.rec.last().body).toEqual({
      enabled: false,
      hour: 17,
      minute: 41,
      tz: 'America/Chicago',
    });
    expect(result.frames[0].data).toEqual(h.rec.last().body);
  });

  it('reads retention', async () => {
    const h = harness(() => json({ daily: 7, weekly: 4, monthly: 2 }));
    const result = await h.run(['snapshots', 'retention']);
    expect(h.rec.routes()).toEqual([['GET', 'retention']]);
    expect(result.frames[0].data).toEqual({ daily: 7, weekly: 4, monthly: 2 });
  });
});

describe('webhooks', () => {
  it.each([
    ['list', [], 'GET', 'webhooks', [WEBHOOK]],
    ['get', ['whk-1'], 'GET', 'webhooks/whk-1', WEBHOOK],
    ['delete', ['whk-1'], 'DELETE', 'webhooks/whk-1', { id: 'whk-1', deleted: true }],
    ['test', ['whk-1'], 'POST', 'webhooks/whk-1/test', WEBHOOK_DELIVERY],
    ['deliveries', ['whk-1'], 'GET', 'webhooks/whk-1/deliveries', [WEBHOOK_DELIVERY]],
  ] as const)(
    '%s uses the matching webhook resource',
    async (verb, args, method, path, expected) => {
      const h = harness();
      const result = await h.run(['webhooks', verb, ...args]);
      expect(h.rec.routes()).toEqual([[method, path]]);
      expect(result.frames[0].data).toEqual(expected);
    },
  );

  it('creates with repeated filters and prints the secret once', async () => {
    const h = harness();
    const result = await h.run([
      'webhooks',
      'create',
      'https://hooks.example.org/new',
      '--description',
      'build hook',
      '--event',
      'computer.ready',
      '--event',
      'process.exited',
      '--computer',
      'vm-a',
      '--computer',
      'vm-b',
      '--disabled',
    ]);
    expect(h.rec.routes()).toEqual([['POST', 'webhooks']]);
    expect(h.rec.last().body).toEqual({
      url: 'https://hooks.example.org/new',
      description: 'build hook',
      events: ['computer.ready', 'process.exited'],
      computers: ['vm-a', 'vm-b'],
      enabled: false,
    });
    expect(result.out.split(WEBHOOK_CREATED.secret)).toHaveLength(2);
    expect(result.err).not.toContain(WEBHOOK_CREATED.secret);
  });

  it('rotates once and prints only the newly returned secret', async () => {
    const h = harness();
    const result = await h.run(['webhooks', 'rotate', 'whk-1']);
    expect(h.rec.routes()).toEqual([['POST', 'webhooks/whk-1/rotate']]);
    expect(result.frames[0].data.secret).toBe(WEBHOOK_CREATED.secret);
    expect(result.err).not.toContain(WEBHOOK_CREATED.secret);
  });

  it.each([
    [
      [
        '--url',
        'https://hooks.example.org/changed',
        '--description',
        '',
        '--event',
        'computer.ready',
        '--computer',
        'vm-c',
        '--enable',
      ],
      {
        url: 'https://hooks.example.org/changed',
        description: '',
        events: ['computer.ready'],
        computers: ['vm-c'],
        enabled: true,
      },
    ],
    [
      ['--all-events', '--all-computers', '--disable'],
      { events: [], computers: [], enabled: false },
    ],
  ] as const)('updates without dropping filter semantics', async (flags, body) => {
    const h = harness();
    const result = await h.run(['webhooks', 'update', 'whk-1', ...flags]);
    expect(h.rec.routes()).toEqual([['PATCH', 'webhooks/whk-1']]);
    expect(h.rec.last().body).toEqual(body);
    expect(result.frames[0].data).toEqual(WEBHOOK);
  });

  it('does not expose a secret unexpectedly returned by a read', async () => {
    const h = harness(() => json(WEBHOOK_CREATED));
    const result = await h.run(['webhooks', 'get', 'whk-1']);
    expect(result.out).not.toContain(WEBHOOK_CREATED.secret);
    expect(result.frames[0].data.secret).toBeUndefined();
  });

  it('pages and filters deliveries with --state, --limit and --before', async () => {
    const h = harness();
    const result = await h.run([
      'webhooks',
      'deliveries',
      'whk-1',
      '--state',
      'exhausted',
      '--limit',
      '50',
      '--before',
      'whd-x',
    ]);
    expect(result.code).toBe(0);
    expect(h.rec.routes()).toEqual([['GET', 'webhooks/whk-1/deliveries']]);
    expect(h.rec.last().query).toEqual({ state: 'exhausted', limit: '50', before: 'whd-x' });
  });

  it('sends no paging query when no delivery flags are given', async () => {
    const h = harness();
    await h.run(['webhooks', 'deliveries', 'whk-1']);
    expect(h.rec.last().query).toEqual({});
  });

  it.each([
    ['--state', 'lost'],
    ['--limit', '0'],
    ['--limit', '101'],
    ['--limit', '2.5'],
  ])('refuses deliveries %s %s before sending anything', async (flagName, value) => {
    const h = harness();
    const result = await h.run(['webhooks', 'deliveries', 'whk-1', flagName, value]);
    expect(result.code).not.toBe(0);
    expect(h.rec.routes()).toEqual([]);
  });
});

describe('agent streams and cancellation', () => {
  it('forwards --provider and refuses unknown providers before touching the computer', async () => {
    const h = harness();
    expect(
      (await h.run(['agent', 'run', 'work', '--computer', COMPUTER.id, '--provider', 'openai']))
        .code,
    ).toBe(0);
    expect(h.rec.last().body).toMatchObject({ provider: 'openai' });
    const invalid = harness();
    const refused = await invalid.run([
      'agent',
      'run',
      'work',
      '--computer',
      COMPUTER.id,
      '--provider',
      'typo',
    ]);
    // A usage error, from the parser's own choices, like every other flag with
    // a fixed vocabulary: exit 2, not 1 (invalid_arguments).
    expect(refused.code).toBe(2);
    expect(refused.frames.at(-1).error.message).toContain(
      '--provider must be one of: anthropic, openai',
    );
    expect(invalid.rec.calls).toHaveLength(0);
  });

  it('uses the explicit target, prompt, options and model key with timestamped frames', async () => {
    const h = harness();
    const result = await h.run([
      'agent',
      'run',
      'Open the editor',
      '--computer',
      COMPUTER.id,
      '--max-steps',
      '13',
      '--model',
      'model-choice',
      '--system',
      'Use the desktop',
    ]);
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['POST', `computers/${COMPUTER.id}/agent`],
    ]);
    expect(h.rec.last().body).toEqual({
      prompt: 'Open the editor',
      stream: true,
      max_steps: 13,
      model: 'model-choice',
      system: 'Use the desktop',
    });
    expect(h.rec.last().headers['X-Model-Key']).toBe('model_cli_test');
    expect(result.frames.map((frame) => frame.type)).toEqual(['step', 'done']);
    expect(result.frames[0].timestamp).toBe(stamp);
    expect(result.frames[1].data).toMatchObject({
      finished: true,
      steps: 1,
      stop: 'end_turn',
      exit_code: 0,
    });
    expect(result.out).not.toContain('model_cli_test');
    expect(result.out).not.toContain('com_cli_test');
  });

  it('keeps partial error accounting and does not emit a success summary', async () => {
    const data = {
      error: 'denied',
      status: 403,
      steps: [{ n: 1, tool: 'bash', detail: 'wrote file' }],
      usage: { input_tokens: 51, output_tokens: 17, cache_read_tokens: 12, cache_write_tokens: 4 },
    };
    const h = harness((call) =>
      call.path === '/computers'
        ? json([COMPUTER])
        : new Response(`event: error\ndata: ${JSON.stringify(data)}\n\n`, {
            headers: { 'content-type': 'text/event-stream' },
          }),
    );
    const result = await h.run(['agent', 'run', 'work', '--computer', COMPUTER.id]);
    expect(result.code).toBe(1);
    expect(result.frames.map((frame) => frame.type)).toEqual(['error']);
    expect(result.frames[0].data.error.details).toEqual({
      status: 403,
      steps: [{ n: 1, tool: 'bash', detail: 'wrote file' }],
      usage: { input_tokens: 51, output_tokens: 17, cache_read_tokens: 12, cache_write_tokens: 4 },
    });
  });

  it.each(['max_steps', 'refusal', 'rate_limited'])(
    'reports unfinished stop %s as nonzero',
    async (stop) => {
      const h = harness((call) =>
        call.path === '/computers'
          ? json([COMPUTER])
          : new Response(
              `event: done\ndata: ${JSON.stringify({ steps: 2, stop, text: 'stopped' })}\n\n`,
              { headers: { 'content-type': 'text/event-stream' } },
            ),
      );
      const result = await h.run(['agent', 'run', 'work', '--computer', COMPUTER.id]);
      expect(result.code).toBe(1);
      expect(result.frames[0].data).toMatchObject({ finished: false, stop, exit_code: 1 });
    },
  );

  it('fails when an agent stream ends before done', async () => {
    const h = harness((call) =>
      call.path === '/computers'
        ? json([COMPUTER])
        : new Response('event: text\ndata: {"text":"working"}\n\n', {
            headers: { 'content-type': 'text/event-stream' },
          }),
    );
    const result = await h.run(['agent', 'run', 'work', '--computer', COMPUTER.id]);
    expect(result.code).toBe(1);
    expect(result.frames.at(-1).type).toBe('error');
    expect(result.frames.some((frame) => frame.type === 'done')).toBe(false);
  });

  it('cancels a pending request and restores signal listeners', async () => {
    const h = harness(() => new Promise<Response>(() => {}));
    const before = process.listenerCount('SIGINT');
    const beforeTerm = process.listenerCount('SIGTERM');
    const pending = h.run(['computers', 'list']);
    await vi.waitFor(() => expect(h.rec.calls).toHaveLength(1));
    process.emit('SIGINT');
    const result = await pending;
    expect(result.code).toBe(130);
    expect(result.frames[0].error.code).toBe('cancelled');
    expect(process.listenerCount('SIGINT')).toBe(before);
    expect(process.listenerCount('SIGTERM')).toBe(beforeTerm);
  });

  it('plain output stays readable without color on pipes and NO_COLOR', async () => {
    const h = harness(anyRoute, undefined, { NO_COLOR: '1' });
    const result = await h.run(['agent', 'run', 'work', '--computer', COMPUTER.id], false);
    expect(result.out).toContain(`${stamp} step:`);
    expect(result.out).toContain(`${stamp} done:`);
    expect(result.out).not.toContain('\u001b');
  });
});

describe('AI credits and funded agent runs', () => {
  const sse = (event: string, data: unknown) =>
    new Response(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`, {
      headers: { 'content-type': 'text/event-stream' },
    });

  it('reads credits as the decoded report in snake_case, amounts in micros', async () => {
    const h = harness();
    const result = await h.run(['credits']);
    expect(result.code).toBe(0);
    expect(h.rec.routes()).toEqual([['GET', 'credits']]);
    expect(h.rec.last().query).toEqual({});
    const { raw: _raw, ...expected } = { ...CREDITS, raw: undefined };
    expect(result.frames[0]).toMatchObject({ command: 'credits', ok: true });
    // A platform that predates pay as you go sends none of its three fields:
    // decoded as unknown, and printed as such.
    expect(result.frames[0].data).toEqual({
      ...expected,
      billing_mode: null,
      burn_micros_per_hour: null,
      runway_seconds: null,
    });
  });

  it('forwards --before and --limit', async () => {
    const h = harness();
    expect((await h.run(['credits', '--before', '41', '--limit', '10'])).code).toBe(0);
    expect(h.rec.last().query).toEqual({ before: '41', limit: '10' });
  });

  it.each([
    [1, ['credits', '--before', '0']],
    [1, ['credits', '--before', '1.5']],
    [1, ['credits', '--limit', '101']],
    [2, ['credits', 'extra']],
    [2, ['credits', '--limit']],
  ])('exits %i for %j, making no requests', async (code, argv) => {
    const h = harness();
    expect((await h.run(argv)).code).toBe(code);
    expect(h.rec.calls).toEqual([]);
  });

  it('prints dollars, the grant, the lots and the next page for a person', async () => {
    const h = harness(anyRoute, undefined, { NO_COLOR: '1' });
    const result = await h.run(['credits'], false);
    expect(result.code).toBe(0);
    expect(result.out).toContain('AI credits (account-wide)');
    expect(result.out).toContain(
      'Available: $11.845678 (balance $12.345678; held $0.25; debt $0.25)',
    );
    expect(result.out).toContain("This period's grant: $10.00 issued, $2.654322 used");
    expect(result.out).not.toContain('After a renewal');
    expect(result.out).toContain(
      '  topup lot_topup: $5.00 left of $5.00; expires 2027-10-02T09:30:00.000Z',
    );
    expect(result.out).toContain(
      '  #42 2026-10-09T12:00:00.000Z debit $1.234567; claude-sonnet-5-5; run run-1 call 3',
    );
    expect(result.out).toContain('Older entries: mandala credits --before 41');
    expect(result.out).not.toContain('Frozen');
  });

  it('says when a renewed plan issues its grant, while the grant reads 0', async () => {
    const renewed = { ...CREDITS, grant: { ...CREDITS.grant, granted_micros: 0, used_micros: 0 } };
    const result = await harness(() => json(renewed)).run(['credits'], false);
    expect(result.code).toBe(0);
    expect(result.out).toContain("This period's grant: $0.00 issued, $0.00 used");
    expect(result.out).toContain(
      "  After a renewal the grant is issued once the period's invoice is paid, usually about an hour later, and not while the payment is declined\n",
    );
    const none = await harness(() => json({ ...CREDITS, grant: null })).run(['credits'], false);
    expect(none.out).toContain("This period's grant: none");
    expect(none.out).not.toContain('After a renewal');
  });

  it('describes the step limits and the cost budget in the help', async () => {
    const run = await harness().run(['agent', 'run', '--help'], false);
    expect(run.out).toContain('1 to 100 (default 20); up to 500 with agent run --background');
    for (const args of [
      ['agent', 'run'],
      ['agent', 'schedules', 'create'],
      ['agent', 'schedules', 'update'],
    ]) {
      const { out } = await harness().run([...args, '--help'], false);
      expect(out).toContain('the final model call can still exceed it');
      expect(out).not.toContain('The most each run may spend');
    }
  });

  // The burn leaves macOS computers out and the runway allows for them, so a Mac
  // alone reads a burn of 0 with a finite runway.
  it('says the pay-as-you-go burn leaves macOS computers out', async () => {
    const payg = {
      ...CREDITS,
      billing_mode: 'payg',
      burn_micros_per_hour: 0,
      runway_seconds: 7200,
    };
    const result = await harness(() => json(payg)).run(['credits'], false);
    expect(result.code).toBe(0);
    expect(result.out).toContain(
      `Pay as you go: computers other than macOS cost $0.00 an hour now; the balance lasts ${runwayWords(7200)}\n`,
    );
  });

  it('formats micros exactly', () => {
    expect(usdMicros(0)).toBe('$0.00');
    expect(usdMicros(1)).toBe('$0.000001');
    expect(usdMicros(250_000)).toBe('$0.25');
    expect(usdMicros(5_000_000)).toBe('$5.00');
    expect(usdMicros(1_234_500)).toBe('$1.2345');
    expect(usdMicros(-1_500_000)).toBe('-$1.50');
    expect(usdMicros(-Number.MAX_SAFE_INTEGER)).toBe('-$9007199254.740991');
  });

  it('runs an agent on credits when MANDALA_MODEL_KEY is unset, with --max-cost-usd', async () => {
    const h = harness(anyRoute, undefined, { MANDALA_MODEL_KEY: undefined });
    const result = await h.run([
      'agent',
      'run',
      'work',
      '--computer',
      COMPUTER.id,
      '--max-cost-usd',
      '1.5',
    ]);
    expect(result.code).toBe(0);
    expect(h.rec.last().body).toMatchObject({ prompt: 'work', max_cost_usd: 1.5 });
    expect(Object.keys(h.rec.last().headers).map((k) => k.toLowerCase())).not.toContain(
      'x-model-key',
    );
  });

  it.each(['', '  '])(
    'refuses a MANDALA_MODEL_KEY set to %j rather than spend credits',
    async (key) => {
      const h = harness(anyRoute, undefined, { MANDALA_MODEL_KEY: key });
      const result = await h.run(['agent', 'run', 'work', '--computer', COMPUTER.id]);
      expect(result.code).toBe(1);
      expect(result.frames.at(-1).data.error).toMatchObject({ code: 'invalid_arguments' });
      expect(result.frames.at(-1).data.error.message).toContain(
        'MANDALA_MODEL_KEY is set but empty',
      );
      expect(h.rec.calls).toEqual([]);
    },
  );

  it.each(['0.1', '21'])('refuses --max-cost-usd %s before any request', async (cap) => {
    const h = harness();
    const result = await h.run(['agent', 'run', 'work', '--computer', 'vm', '--max-cost-usd', cap]);
    expect(result.code).toBe(1);
    expect(h.rec.calls).toEqual([]);
  });

  it('reports a funded run the credits cannot start as insufficient_credits, with the link', async () => {
    const frame = {
      error: 'Insufficient AI credits',
      status: 402,
      top_up_url: '/billing',
      cost_usd: 0,
      usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 },
      steps: [],
    };
    const h = harness(
      (call) => (call.path.endsWith('/agent') ? sse('error', frame) : anyRoute(call)),
      undefined,
      {
        MANDALA_MODEL_KEY: undefined,
      },
    );
    const result = await h.run(['agent', 'run', 'work', '--computer', COMPUTER.id]);
    expect(result.code).toBe(1);
    expect(result.frames.at(-1).data.error).toMatchObject({
      code: 'insufficient_credits',
      details: { status: 402, top_up_url: 'https://api.test/billing', cost_usd: 0 },
    });
    expect(result.frames.at(-1).data.error.message).toContain('https://api.test/billing');
  });

  it('reports the same refusal answered before the stream under the same code', async () => {
    const h = harness(
      (call) =>
        call.path.endsWith('/agent')
          ? json({ error: 'Insufficient AI credits', top_up_url: '/billing' }, { status: 402 })
          : anyRoute(call),
      undefined,
      { MANDALA_MODEL_KEY: undefined },
    );
    const result = await h.run(['agent', 'run', 'work', '--computer', COMPUTER.id]);
    expect(result.code).toBe(1);
    expect(result.frames.at(-1).data.error).toMatchObject({
      code: 'insufficient_credits',
      status: 402,
      details: { top_up_url: 'https://api.test/billing' },
    });
    expect(result.frames.at(-1).data.error.message).toContain('https://api.test/billing');
  });

  it('puts the run cost in the done frame and on each step', async () => {
    const h = harness((call) =>
      call.path.endsWith('/agent')
        ? new Response(
            `event: step\ndata: ${JSON.stringify({ n: 1, tool: 'bash', cost_usd: 0.3, credits_remaining_usd: 1.2 })}\n\n` +
              `event: done\ndata: ${JSON.stringify({ steps: 1, stop: 'credits_exhausted', text: 'out', cost_usd: 0.3 })}\n\n`,
            { headers: { 'content-type': 'text/event-stream' } },
          )
        : anyRoute(call),
    );
    const result = await h.run(['agent', 'run', 'work', '--computer', COMPUTER.id]);
    expect(result.code).toBe(1);
    expect(result.frames[0].data).toMatchObject({ cost_usd: 0.3, credits_remaining_usd: 1.2 });
    expect(result.frames[1].data).toMatchObject({
      stop: 'credits_exhausted',
      finished: false,
      cost_usd: 0.3,
    });
  });
});

describe('legacy JSON modes', () => {
  it('rejects terminal --json before even creating a client', async () => {
    const h = harness();
    h.io.createClient = () => {
      throw new Error('must not connect');
    };
    const result = await h.run(['terminal', 'desktop']);
    expect(result.frames[0]).toMatchObject({ ok: false, error: { code: 'unsupported_mode' } });
    expect(h.rec.calls).toEqual([]);
    // A usage mistake, exit 2, as ssh --json refuses the same (OPL-5973).
    expect(result.code).toBe(2);
    expect(result.frames[0].exit_code).toBe(2);
  });

  it('refuses ssh --json with an error envelope before creating a client', async () => {
    const h = harness();
    h.io.createClient = () => {
      throw new Error('must not connect');
    };
    const result = await h.run(['--json', 'ssh', 'desktop'], false);
    expect(result.code).toBe(2);
    expect(JSON.parse(result.out)).toMatchObject({
      ok: false,
      command: 'ssh',
      exit_code: 2,
      error: { code: 'unsupported_mode', message: 'ssh is interactive and has no --json output' },
    });
    expect(h.rec.calls).toEqual([]);
  });

  it('copies a binary download and reports one finite result', async () => {
    const path = join(await tempDir(), 'copy.bin');
    const h = harness(guestFile(Uint8Array.from([0, 255, 3, 4])));
    const result = await h.run(['scp', `${COMPUTER.name}:/tmp/input.bin`, path]);
    expect(await readFile(path)).toEqual(Buffer.from([0, 255, 3, 4]));
    expect(result.frames).toHaveLength(1);
    expect(result.frames[0].data).toEqual({
      source: `${COMPUTER.name}:/tmp/input.bin`,
      destination: path,
      bytes: 4,
      confirmed: true,
    });
    expect(h.rec.last().query).toEqual({ path: '/tmp/input.bin' });
  });

  it('copies an upload and distinguishes bytes sent from acknowledged', async () => {
    const path = join(await tempDir(), 'upload.bin');
    await writeFile(path, Uint8Array.from([0, 255, 9]));
    const h = harness((call) => (call.path === '/computers' ? json([COMPUTER]) : json({})));
    const result = await h.run(['scp', path, `${COMPUTER.name}:/tmp/out.bin`]);
    expect(h.rec.last().method).toBe('PUT');
    expect(h.rec.last().query).toEqual({ path: '/tmp/out.bin' });
    expect(h.rec.last().raw).toEqual(Uint8Array.from([0, 255, 9]));
    expect(result.frames[0].data).toMatchObject({
      bytes: 3,
      confirmed: false,
      accounting: '3 bytes sent',
    });
  });

  it('sends overwrite=false for scp --no-overwrite, and nothing otherwise (OPL-4994)', async () => {
    const path = join(await tempDir(), 'upload.bin');
    await writeFile(path, Uint8Array.from([1, 2]));
    const h = harness((call) =>
      call.path === '/computers' ? json([COMPUTER]) : json({ bytes: 2 }),
    );
    expect((await h.run(['scp', path, `${COMPUTER.name}:/tmp/out.bin`])).code).toBe(0);
    expect(h.rec.last().query).toEqual({ path: '/tmp/out.bin' });
    const result = await h.run(['scp', '--no-overwrite', path, `${COMPUTER.name}:/tmp/out.bin`]);
    expect(result.code).toBe(0);
    expect(h.rec.last().method).toBe('PUT');
    expect(h.rec.last().query).toEqual({ path: '/tmp/out.bin', overwrite: 'false' });
  });

  it('says plainly that scp --no-overwrite found the guest path taken', async () => {
    const path = join(await tempDir(), 'upload.bin');
    await writeFile(path, Uint8Array.from([1, 2]));
    const h = harness((call) =>
      call.path === '/computers'
        ? json([COMPUTER])
        : json({ error: 'a file already exists at that path', reason: 'exists' }, { status: 409 }),
    );
    const result = await h.run(['scp', '--no-overwrite', path, `${COMPUTER.name}:/tmp/out.bin`]);
    expect(result.code).toBe(1);
    expect(result.frames[0]).toMatchObject({
      ok: false,
      error: {
        code: 'exists',
        message: expect.stringContaining(`${COMPUTER.name}:/tmp/out.bin already exists`),
        details: { status: 409, reason: 'exists' },
      },
    });
    const human = await h.run(
      ['scp', '--no-overwrite', path, `${COMPUTER.name}:/tmp/out.bin`],
      false,
    );
    expect(human.code).toBe(1);
    expect(human.err).toContain('this upload wrote nothing');
    // A retry after a lost answer meets its own file; only THIS attempt is known.
    expect(human.err).toContain(
      "If an earlier attempt's outcome was unknown, the file may be yours: read it and compare",
    );
  });

  it.each([
    ['reasonless JSON', () => json({ error: 'a file already exists' }, { status: 409 })],
    ['an empty body', () => new Response('', { status: 409 })],
    ['a proxy page', () => new Response('<html>conflict</html>', { status: 409 })],
  ])(
    'never calls a create-only conflict with no usable reason `exists` in scp (%s)',
    async (_kind, answer) => {
      const path = join(await tempDir(), 'upload.bin');
      await writeFile(path, Uint8Array.from([1, 2]));
      const h = harness((call) => (call.path === '/computers' ? json([COMPUTER]) : answer()));
      const result = await h.run(['scp', '--no-overwrite', path, `${COMPUTER.name}:/tmp/out.bin`]);
      expect(result.code).toBe(1);
      expect(result.frames[0]).toMatchObject({
        ok: false,
        error: {
          code: 'conflict',
          message: expect.stringContaining('refused as a conflict, reason unknown'),
        },
      });
      const said = JSON.stringify(result.frames[0]);
      expect(said).not.toContain('already exists');
      // Even the JSON one: a reasonless 409 does not prove the write never landed.
      expect(said).not.toContain('wrote nothing');
      expect(said).toContain('whether this upload wrote anything is unconfirmed');
    },
  );

  it('refuses scp --no-overwrite on a download before any request', async () => {
    const path = join(await tempDir(), 'copy.bin');
    const h = harness(guestFile(Uint8Array.from([1])));
    const result = await h.run(['scp', '--no-overwrite', `${COMPUTER.name}:/tmp/in.bin`, path]);
    expect(result.code).toBe(1);
    expect(result.frames[0].error).toMatchObject({
      code: 'invalid_arguments',
      message: '--no-overwrite applies to an upload, not a download',
    });
    expect(h.rec.calls).toEqual([]);
  });
});

describe('wait options and signal cleanup', () => {
  it.each(['computer', 'capture', 'deletion'])(
    'forwards the %s deadline and polling interval',
    async (kind) => {
      vi.useFakeTimers();
      const started = Date.now();
      const polls: number[] = [];
      const building = { ...COMPUTER, status: 'building' };
      const capturing = { ...SNAPSHOT, state: 'capturing' };
      const h = harness((call) => {
        if (call.path === '/computers') return json([building]);
        if (call.method === 'GET') {
          polls.push(Date.now() - started);
          return json(call.path === '/snapshots' ? [capturing] : building);
        }
        return json(capturing, { status: 202 });
      });
      const args =
        kind === 'computer'
          ? ['computers', 'wait', COMPUTER.id, '--until', 'built']
          : [
              'snapshots',
              kind === 'capture' ? 'create' : 'delete',
              kind === 'capture' ? COMPUTER.id : SNAPSHOT.id,
            ];
      const pending = h.run([...args, '--timeout-ms', '21', '--poll-ms', '8']);
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(polls).toEqual([0]);
        await vi.advanceTimersByTimeAsync(16);
        expect(polls).toEqual([0, 8, 16]);
        await vi.advanceTimersByTimeAsync(5);
        const result = await pending;
        expect(result.code).toBe(1);
        expect(result.frames[0].error).toMatchObject({ code: 'timeout' });
        expect(result.frames[0].error.message).toContain('21ms');
      } finally {
        process.emit('SIGINT');
        await pending;
        vi.useRealTimers();
      }
    },
  );

  it('cancels while reading piped input without starting a request', async () => {
    const h = harness();
    const stdin = Object.assign(new Readable({ read() {} }), { isTTY: false });
    h.io.stdin = stdin;
    const before = process.listenerCount('SIGINT');
    const pending = h.run(['computers', 'exec', COMPUTER.id]);
    await vi.waitFor(() => expect(process.listenerCount('SIGINT')).toBe(before + 1));
    process.emit('SIGINT');
    const result = await pending;
    expect(result.code).toBe(130);
    expect(h.rec.calls).toEqual([]);
    expect(stdin.destroyed).toBe(true);
    expect(process.listenerCount('SIGINT')).toBe(before);
  });

  it('cancels an open agent stream through the fetch signal', async () => {
    let responseController: ReadableStreamDefaultController<Uint8Array>;
    let aborted = false;
    const h = harness((call) =>
      call.path === '/computers'
        ? json([COMPUTER])
        : new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                responseController = controller;
                controller.enqueue(
                  new TextEncoder().encode('event: step\ndata: {"n":1,"tool":"bash"}\n\n'),
                );
              },
            }),
            { headers: { 'content-type': 'text/event-stream' } },
          ),
    );
    h.io.createClient = () =>
      new Client({
        apiKey: 'com_cli_test',
        baseUrl: BASE,
        fetch: async (input, init) => {
          const response = await h.rec.fetch(input, init);
          // Native fetch rejects pending response-body reads when its signal aborts.
          if (String(input).endsWith('/agent'))
            init?.signal?.addEventListener(
              'abort',
              () => {
                aborted = true;
                responseController.error(init.signal?.reason);
              },
              { once: true },
            );
          return response;
        },
      });
    const before = process.listenerCount('SIGINT');
    const pending = h.run(['agent', 'run', 'work', '--computer', COMPUTER.id]);
    await vi.waitFor(() => expect(h.rec.calls).toHaveLength(2));
    process.emit('SIGINT');
    const result = await pending;
    expect(result.code).toBe(130);
    expect(result.frames.at(-1)).toMatchObject({
      type: 'error',
      data: { error: { code: 'cancelled' } },
    });
    expect(aborted).toBe(true);
    expect(process.listenerCount('SIGINT')).toBe(before);
  });
});

describe('malformed arguments are offline failures', () => {
  it.each([
    ['computers list', ['computers', 'list', '--unknown']],
    ['computers create', ['computers', 'create', '--cpu', 'nan']],
    ['computers stop', ['computers', 'stop', 'vm', '--force=true']],
    ['computers get', ['computers', 'get']],
    ['agent run', ['agent', 'run', 'work']],
    ['agent run', ['agent', 'run', 'work', '--computer', 'vm', '--provider', 'typo']],
    ['credits', ['credits', '--limit']],
    ['', ['unknown']],
    ['', ['computers']],
  ])('names the command %j on the usage error envelope of %j', async (command, argv) => {
    const h = harness();
    const result = await h.run(argv);
    expect(result.code).toBe(2);
    expect(result.frames).toHaveLength(1);
    expect(result.frames[0]).toMatchObject({
      command,
      ok: false,
      error: { code: 'invalid_arguments' },
    });
    expect(h.rec.calls).toEqual([]);
  });

  it.each([
    [2, ['unknown']],
    [2, ['computers']],
    [2, ['computers', 'list', '--unknown']],
    [2, ['computers', 'list', '--state', 'running']],
    [2, ['computers', 'create', '--cpu', 'nan']],
    [1, ['computers', 'create', '--cpu', '0']],
    [2, ['computers', 'create', '--size', 'small', '--template', 'base']],
    [1, ['computers', 'create', '--template-transfer', 'token']],
    [2, ['computers', 'stop', 'vm', '--force=true']],
    [1, ['computers', 'delete', 'vm', '--delete-snapshots']],
    [1, ['computers', 'delete', 'vm', '--expect', 'fp']],
    [2, ['computers', 'screenshot', 'vm']],
    [1, ['computers', 'screenshot', 'vm', '-o', '/tmp/x', '--width', '-1']],
    [2, ['computers', 'screenshot', 'vm', '-o', '/tmp/x', '--width', '320', '--scale', '0.5']],
    [1, ['computers', 'screenshot', 'vm', '-o', '/tmp/x', '--scale', '2']],
    [1, ['computers', 'screenshot', 'vm', '-o', '/tmp/x', '--region', '0,0,10']],
    [1, ['computers', 'screenshot', 'vm', '-o', '/tmp/x', '--region', '0,0,-1,10']],
    [2, ['computers', 'screenshot', 'vm', '-o', '/tmp/x', '--format', 'webp']],
    [1, ['computers', 'screenshot', 'vm', '-o', '/tmp/x', '--quality', '60']],
    [2, ['computers', 'exec', 'vm', '-c', 'true', '--background', '--timeout', '8']],
    [1, ['computers', 'exec', 'vm', '-c', 'true', '--timeout', '601']],
    [1, ['computers', 'exec', 'vm', '-c', 'true', '--env', 'bad']],
    [1, ['computers', 'exec', 'vm', '-c', 'true', '--env', 'X=1', '--env', 'X=2']],
    [2, ['computers', 'wait', 'vm', '--until', 'ready']],
    [1, ['computers', 'wait', 'vm', '--poll-ms', '0']],
    [1, ['snapshots', 'create', 'vm', '--timeout-ms', '-2']],
    [1, ['snapshots', 'schedule', 'set', 'vm', '--hour', '24']],
    [1, ['templates', 'get', 'acme', 'demo', '--version', 'bad']],
    [1, ['webhooks', 'update', 'whk']],
    [2, ['webhooks', 'update', 'whk', '--enable', '--disable']],
    [2, ['webhooks', 'update', 'whk', '--event', 'x', '--all-events']],
    [2, ['webhooks', 'update', 'whk', '--computer', 'x', '--all-computers']],
    [1, ['webhooks', 'create', 'http://insecure.example.com']],
    [2, ['agent', 'run', 'work']],
    [1, ['agent', 'run', 'work', '--computer', 'vm', '--max-steps', '101']],
    [2, ['completion', 'unknown']],
    [2, ['computers', 'get', '']],
    [2, ['computers', 'get', 'vm', 'extra']],
    // Parser refusals the README's exit-status paragraph lists as exit 2: a
    // repeated option, a missing required option, a stray --as / --path.
    [2, ['computers', 'create', '--cpu', '1', '--cpu', '2']],
    [2, ['computers', 'move', 'vm']],
    [2, ['computers', 'create', '--as', 'VAR']],
    [2, ['computers', 'create', '--secret', 'A', '--path', 'f']],
  ])('exits %i for %j, making no requests', async (code, argv) => {
    const h = harness();
    const result = await h.run(argv);
    expect(result.code).toBe(code);
    expect(h.rec.calls).toEqual([]);
  });
});

// These checks use the real runtime factory, including the actual legacy terminal/SCP dispatch.
describe('credential-free discovery and profile dispatch', () => {
  it('O01-offline: discovery ignores an unavailable home and malformed unused profile', async () => {
    const lookup = vi.spyOn(os, 'homedir').mockImplementation(() => {
      throw new Error('home lookup forbidden');
    });
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    try {
      for (const args of [['--help'], ['login', '--help'], ['manifest'], ['completion', 'bash']]) {
        const h = harness();
        const result = await h.run([...args, '--profile', '../unused']);
        expect(result.code).toBe(0);
      }
      expect(lookup).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      lookup.mockRestore();
      vi.unstubAllGlobals();
    }
  });
  it('O02-profile-cli-paths: list, account, usage, SSH and SCP use Work and its bound base', async () => {
    const home = await tempDir();
    const directory = join(home, '.mandala');
    fs.mkdirSync(directory, { mode: 0o700 });
    const fixture = JSON.parse(
      await readFile(new URL('./fixtures/credentials-v1.json', import.meta.url), 'utf8'),
    );
    fs.writeFileSync(join(directory, 'credentials.json'), JSON.stringify(fixture.base_document), {
      mode: 0o600,
    });
    const key = fixture.base_document.profiles.Work.api_key;
    const lookup = vi.spyOn(os, 'homedir').mockReturnValue(home);
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ error: `Revoked ${key}`, reason: 'revoked' }, { status: 401 }),
    );
    vi.stubGlobal('fetch', fetch);
    try {
      for (const args of [
        ['computers', 'list'],
        ['account'],
        ['usage'],
        ['terminal', 'demo'],
        ['scp', 'demo:/tmp/file', join(home, 'out')],
      ]) {
        let text = '';
        fetch.mockClear();
        const write = ((s: unknown) => {
          text += s;
          return true;
        }) as NodeJS.WritableStream['write'];
        expect(
          await main([...args, '--profile', 'Work'], {
            env: {},
            stdout: { write },
            stderr: { write },
            stdin: Readable.from([]),
          }),
        ).toBe(1);
        expect(fetch.mock.calls.length).toBeGreaterThan(0);
        for (const [url, init] of fetch.mock.calls) {
          expect(String(url)).toMatch(/^https:\/\/beta\.example\.test\/api\/v1\//);
          expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${key}`);
        }
        expect(text).not.toContain(key);
        expect(text).toContain('[REDACTED]');
      }
      for (const command of ['account', 'usage']) {
        const quota = accountReport();
        quota.plan.label = key;
        const usage = structuredClone(USAGE);
        usage.usage.computers[0]!.name = key;
        fetch.mockImplementation(async () => Response.json(command === 'account' ? quota : usage));
        let text = '';
        const write = ((s: unknown) => {
          text += s;
          return true;
        }) as NodeJS.WritableStream['write'];
        expect(
          await main([command, '--profile', 'Work'], {
            env: {},
            stdout: { write },
            stderr: { write },
          }),
        ).toBe(0);
        expect(text).not.toContain(key);
        expect(text).toContain('[REDACTED]');
      }
    } finally {
      lookup.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe('a command line the parser refuses exits 2, with the help for it (OPL-5660)', () => {
  it('shows the root help under an unknown first word', async () => {
    const h = harness();
    const result = await h.run(['bogus']);
    expect(result.code).toBe(2);
    expect(result.frames).toHaveLength(1);
    expect(result.frames[0]).toMatchObject({
      ok: false,
      exit_code: 2,
      error: { code: 'invalid_arguments', message: 'unknown command bogus', usage: help() },
    });
    expect(h.rec.calls).toEqual([]);
  });

  it("shows the group's help under an unknown word in that group", async () => {
    const h = harness();
    const result = await h.run(['computers', 'bogus'], false);
    expect(result.code).toBe(2);
    expect(result.err).toContain('mandala: unknown command computers bogus\n');
    expect(result.err).toContain('  mandala computers list\n');
    // The group's commands, not every command.
    expect(result.err).not.toContain('mandala secrets set');
    const machine = await harness().run(['computers', 'bogus']);
    expect(machine.frames[0]).toMatchObject({ exit_code: 2, error: { usage: help('computers') } });
  });

  it('never repeats the word typed under secrets, in the message or the help', async () => {
    const word = 'sk-live-typed-under-secrets';
    for (const jsonMode of [true, false]) {
      const h = harness();
      const result = await h.run(['secrets', word], jsonMode);
      expect(result.code).toBe(2);
      expect(result.out + result.err).not.toContain(word);
      expect(result.out + result.err).toContain('mandala secrets set <name>');
      if (jsonMode) expect(result.frames[0].error.usage).toBe(help('secrets'));
    }
  });

  it('exits 2 for a group typed without a verb, and for a missing operand', async () => {
    const group = await harness().run(['computers']);
    expect(group.code).toBe(2);
    expect(group.frames[0]).toMatchObject({ exit_code: 2, error: { usage: help('computers') } });
    const missing = await harness().run(['computers', 'get']);
    expect(missing.code).toBe(2);
    expect(missing.frames[0]).toMatchObject({
      exit_code: 2,
      error: { message: 'missing <computer>', usage: help('computers get') },
    });
  });

  it('keeps 1 for a value the SDK refuses and for an API refusal', async () => {
    // Only the parser's refusals are usage errors: what parses and is then
    // refused, locally or by the platform, is an ordinary error.
    const local = await harness().run(['computers', 'create', '--cpu', '0']);
    expect(local.code).toBe(1);
    expect(local.frames[0]).toMatchObject({ exit_code: 1, error: { code: 'invalid_arguments' } });
    expect(local.frames[0].error.usage).toBeUndefined();
    const h = harness((call) =>
      call.method === 'PATCH'
        ? json({ error: 'cpu is out of range' }, { status: 400 })
        : anyRoute(call),
    );
    const remote = await h.run(['computers', 'resize', COMPUTER.id, '--cpu', '64']);
    expect(remote.code).toBe(1);
    expect(remote.frames[0]).toMatchObject({ exit_code: 1, error: { status: 400 } });
  });
});

describe('one JSON casing and one error vocabulary (OPL-5048)', () => {
  it('prints the full usage under a mistyped command, counting the extra argument', async () => {
    const h = harness();
    const result = await h.run(['computers', 'exec', 'demo', '-c', 'echo', 'extra-arg'], false);
    expect(result.code).toBe(2);
    expect(result.err).toContain(
      'mandala: 1 argument too many: mandala computers exec takes <computer> and ' +
        'nothing more (quote a value that has spaces in it)',
    );
    expect(result.err).not.toContain('extra-arg');
    // The whole usage, not the one line that used to be the message.
    expect(result.err).toContain('  mandala computers exec <computer>\n');
    expect(result.err).toContain('--command');
    expect(result.err).toContain('--desktop');
    expect(h.rec.calls).toEqual([]);
  });

  it('carries the usage in the JSON error, beside a reason-style code', async () => {
    const h = harness();
    const result = await h.run(['computers', 'get']);
    expect(result.frames).toHaveLength(1);
    expect(result.frames[0]).toMatchObject({
      schema_version: 2,
      ok: false,
      exit_code: 2,
      error: {
        code: 'invalid_arguments',
        message: 'missing <computer>',
        usage: expect.stringContaining('mandala computers get <computer>'),
      },
    });
  });

  it('never echoes a secret value typed where secrets set reads stdin', async () => {
    // The usage error fires before any command has registered a value for
    // redaction, so the only protection is not quoting operands at all.
    const token = 'sk-live-0123456789-do-not-echo';
    for (const jsonMode of [true, false]) {
      const h = harness();
      const result = await h.run(['secrets', 'set', 'OPENAI_API_KEY', token], jsonMode);
      expect(result.code).toBe(2);
      expect(result.out + result.err).not.toContain(token);
      expect(result.out + result.err).toContain(
        '1 argument too many: mandala secrets set takes <name> and nothing more',
      );
      expect(h.rec.calls).toEqual([]);
    }
    // Nor one that starts with a dash, which the parser reads as an option.
    const h = harness();
    const dashed = `-${token}`;
    const result = await h.run(['secrets', 'set', 'OPENAI_API_KEY', dashed]);
    expect(result.code).toBe(2);
    expect(result.out + result.err).not.toContain(token);
    expect(result.frames[0].error.message).toBe(
      'unknown option, not repeated here, as under secrets it may be a secret value; secrets set ' +
        'reads the value from stdin or a hidden prompt, never argv',
    );
  });

  it('never echoes a secret shaped like an option name, or one typed after --', async () => {
    // `--sk-demo-123` reads exactly like a mistyped flag, and `-- --sk-demo-123`
    // is the standard way to pass a value that starts with a dash; neither may
    // come back in a diagnostic, in text or in --json.
    const secret = 'sk-demo-123';
    const cases: [string[], string][] = [
      [['--', `--${secret}`], '1 argument too many: mandala secrets set takes <name>'],
      [['--', secret, `--${secret}`], '2 arguments too many: mandala secrets set takes <name>'],
      [[`--${secret}`], 'unknown option, not repeated here, as under secrets it may be a secret'],
      // A value glued to a real flag of secrets set, which takes none.
      [[`--keep-newline=${secret}`], '--keep-newline takes no value'],
      [[`--no-such-flag=${secret}`], 'unknown option, not repeated here'],
      [[`--workspace=ws-1`, `--${secret}`], 'unknown option, not repeated here'],
    ];
    for (const [tail, message] of cases)
      for (const jsonMode of [true, false]) {
        // --json goes first: after -- it would be one more operand.
        const h = harness();
        const argv = ['secrets', 'set', 'OPENAI_API_KEY', ...tail];
        const result = await h.run(jsonMode ? ['--json', ...argv] : argv, false);
        expect(result.code).toBe(2);
        if (jsonMode) expect(JSON.parse(result.out).error.code).toBe('invalid_arguments');
        expect(result.out + result.err).not.toContain(secret);
        expect(result.out + result.err).toContain(message);
        expect(h.rec.calls).toEqual([]);
      }
    // An option typed before the verb, or before secrets itself, is judged
    // by the command it was meant for, read past options, help and --. The
    // stdin hint belongs to secrets set, or to no verb at all.
    const setHint =
      'unknown option, not repeated here, as under secrets it may be a secret value; secrets set ' +
      'reads the value from stdin or a hidden prompt, never argv';
    for (const argv of [
      ['secrets', `--${secret}`, 'set', 'A'],
      [`--${secret}`, 'secrets', 'set', 'A'],
      ['--profile', 'p', `--${secret}`, 'secrets', 'set', 'A'],
      [`--${secret}`, '--profile', 'p', 'secrets', 'set', 'A'],
      [`--${secret}`, 'help', 'secrets', 'set'],
      [`--${secret}`, '--', 'secrets', 'set', 'A'],
      [`--${secret}`, 'help', 'secrets'],
      [`--${secret}`, '--', 'secrets'],
      ['secrets', `--${secret}`],
      [`--${secret}`, 'secrets', 'ls'],
      // --profile with its value left out: secrets is read as the command.
      [`--${secret}`, '--profile', 'secrets', 'set', 'A'],
      [`--${secret}`, '--profile', 'secrets'],
      // A profile named like a command is still read as one.
      [`--${secret}`, '--profile', 'computers', 'secrets', 'set', 'A'],
      // The same, with --profile typed first: parsing has already taken the
      // word as its value, and it is read as the command too.
      ['--profile', 'secrets', `--${secret}`, 'set', 'A'],
      ['--profile', 'secrets', `--${secret}`],
      ['--profile', 'computers', `--${secret}`, 'secrets', 'set', 'A'],
      // A verb under the group reached is command-shaped as well.
      ['secrets', `--${secret}`, '--profile', 'set', 'A'],
      ['secrets', '--profile', 'set', `--${secret}`, 'A'],
      // Read as the command, these pass over fewer words than read as a
      // profile: `usage` sits past a verb, and `0123` may be the value's tail.
      ['--profile', 'secrets', `--${secret}`, 'set', 'usage'],
      ['--profile', 'secrets', `--${secret}`, '0123', 'set', 'A'],
      [`--${secret}`, '--profile', 'secrets', 'set', 'usage'],
    ])
      for (const jsonMode of [true, false]) {
        // --json goes first: after -- it would be one more operand.
        const h = harness();
        const result = await h.run(jsonMode ? ['--json', ...argv] : argv, false);
        expect(result.code).toBe(2);
        if (jsonMode) {
          const error = JSON.parse(result.out).error;
          expect(error.code).toBe('invalid_arguments');
          expect(error.message).toBe(setHint);
        }
        expect(result.out + result.err).not.toContain(secret);
        expect(result.out + result.err).toContain(setHint);
        expect(h.rec.calls).toEqual([]);
      }
    // list and rm read no value, so they do not point at stdin, wherever the
    // option sits.
    for (const argv of [
      ['secrets', 'list', `--${secret}`],
      ['secrets', 'rm', 'A', `--${secret}`],
      ['secrets', `--${secret}`, 'list'],
      [`--${secret}`, 'secrets', 'list'],
      ['--profile', 'p', `--${secret}`, 'secrets', 'rm', 'A'],
      [`--${secret}`, 'help', 'secrets', 'list'],
      [`--${secret}`, '--', 'secrets', 'rm', 'A'],
      [`--${secret}`, '--profile', 'secrets', 'list'],
      ['--profile', 'secrets', `--${secret}`, 'list'],
      // A --profile value that is a verb under secrets is read as that verb.
      ['secrets', `--${secret}`, '--profile', 'list'],
      ['secrets', '--profile', 'list', `--${secret}`],
      ['secrets', `--${secret}`, '--profile', 'rm', 'A'],
    ]) {
      // --json goes first: after -- it would be one more operand.
      const result = await harness().run(['--json', ...argv], false);
      expect(result.code).toBe(2);
      expect(result.out + result.err).not.toContain(secret);
      expect(JSON.parse(result.out).error.message).toBe(
        'unknown option, not repeated here, as under secrets it may be a secret value',
      );
    }
    // A second --profile is refused as the parse would refuse it, before either
    // could be read as the one whose value was left out.
    for (const argv of [
      [`--${secret}`, '--profile', 'computers', '--profile', 'secrets', 'set', 'A'],
      [`--${secret}`, '--profile', 'computers', '--profile=secrets', 'set', 'A'],
      ['--profile', 'p', `--${secret}`, '--profile', 'secrets', 'set', 'A'],
      ['--profile', 'computers', `--${secret}`, '--profile', 'secrets', 'set', 'A'],
      ['--jsno', '--profile', 'a', '--profile', 'b', 'computers', 'list'],
    ]) {
      const result = await harness().run(['--json', ...argv], false);
      expect(result.code).toBe(2);
      expect(result.out + result.err).not.toContain(secret);
      expect(JSON.parse(result.out).error.message).toBe('--profile may only be supplied once');
    }
    // A word under secrets that is no verb is not repeated either: it is as
    // likely the value as a mistyped verb.
    for (const word of [secret, 'ls']) {
      const verb = await harness().run(['secrets', word]);
      expect(verb.code).toBe(2);
      if (word === secret) expect(verb.out + verb.err).not.toContain(word);
      expect(verb.frames[0].error.message).toBe(
        'unknown command under secrets; choose one of: list, set, get, rm (the word typed is not ' +
          'repeated here, as under secrets it may be a secret value)',
      );
    }
    // An option typed before any other command is still named.
    for (const argv of [
      ['--jsno', 'computers', 'list'],
      ['--jsno', 'help', 'computers', 'list'],
      ['--jsno', '--', 'computers', 'list'],
      ['--jsno', 'computers'],
      ['--jsno', '--profile', 'computers', 'list'],
      ['--profile', 'computers', '--jsno', 'list'],
      ['--profile', 'p', '--jsno', 'computers', 'list'],
      ['computers', '--jsno', '--profile', 'list'],
      // A profile given with = was not left out, so it is no command.
      ['--profile=secrets', '--jsno', 'set', 'A'],
      // A profile named secrets, before a command outside it: read as the
      // command, secrets would have to take computers for a value.
      ['--profile', 'secrets', '--jsno', 'computers', 'list'],
      ['--profile', 'secrets', '--jsno', 'computers'],
      ['--profile', 'secrets', 'computers', '--jsno', 'list'],
      ['--jsno', '--profile', 'secrets', 'computers', 'list'],
    ]) {
      const early = await harness().run(['--json', ...argv], false);
      expect(JSON.parse(early.out).error.message).toBe('unknown option --jsno');
    }
    // A --json past -- is an operand, so a usage error is not reported as JSON.
    const operand = await harness().run(['secrets', 'set', 'A', '--', '--json'], false);
    expect(operand.code).toBe(2);
    expect(operand.out).toBe('');
    expect(operand.err).toContain('1 argument too many: mandala secrets set takes <name>');
    expect(() => JSON.parse(operand.err)).toThrow();
    // Outside secrets, a mistyped flag is still named, which is the point of naming it.
    const typo = await harness().run(['computers', 'list', '--jsno']);
    expect(typo.frames[0].error.message).toBe('unknown option --jsno');
    const unknown = await harness().run(['computers', 'lsit']);
    expect(unknown.frames[0].error.message).toBe('unknown command computers lsit');
    // The same holds for an option shaped like a secret: that line was for
    // computers, run under a profile named secrets.
    const named = await harness().run(
      ['--json', '--profile', 'secrets', `--${secret}`, 'computers', 'list'],
      false,
    );
    expect(JSON.parse(named.out).error.message).toBe(`unknown option --${secret}`);
  });

  it('reads a left-out --profile again without counting the options after it twice', () => {
    // --profile is the only global option that takes a value today. With a
    // second one, the reading from where --profile's value sat walks over
    // that option again, and must not take it for one typed twice.
    const flags = GLOBAL_FLAGS as Flag[];
    flags.push({ name: 'region', type: 'string', description: 'test only' });
    try {
      for (const argv of [
        ['--profile', 'secrets', '--region', 'r', '--sk-demo-123', 'set', 'A'],
        ['--profile', 'secrets', '--region=r', '--sk-demo-123', 'set', 'A'],
      ])
        expect(() => parseArgs(argv)).toThrow(
          'unknown option, not repeated here, as under secrets it may be a secret value; ' +
            'secrets set reads the value from stdin',
        );
      // One typed twice is still refused, wherever the second sits.
      for (const argv of [
        ['--profile', 'secrets', '--region', 'r', '--sk-demo-123', '--region', 's', 'set'],
        ['--profile', 'secrets', '--sk-demo-123', '--region', 'r', '--region', 's', 'set'],
      ])
        expect(() => parseArgs(argv)).toThrow('--region may only be supplied once');
    } finally {
      flags.pop();
    }
  });

  it('waits for bound secrets with computers wait --until secrets', async () => {
    let gets = 0;
    const h = harness(() => {
      gets++;
      return json({
        ...COMPUTER,
        status: 'running',
        secrets: [{ secret_id: 'csec-0123456789abcdef', revision_id: 'csr-1', env: 'TOKEN' }],
        secrets_delivering: gets < 3,
      });
    });
    const result = await h.run([
      'computers',
      'wait',
      COMPUTER.id,
      '--until',
      'secrets',
      '--poll-ms',
      '1',
    ]);
    expect(result.code).toBe(0);
    expect(result.frames[0].data.secrets_delivering).toBe(false);
    expect(h.rec.routes().every(([method]) => method === 'GET')).toBe(true);
  });

  it('names an API refusal by what went wrong, never by a class name', async () => {
    const h = harness(() => json({ error: 'computer not found' }, { status: 404 }));
    const result = await h.run(['computers', 'get', 'vm-000000000000']);
    expect(result.frames[0].error).toEqual({
      code: 'not_found',
      message: 'computer not found',
      status: 404,
    });
  });

  it("passes the platform's reason word through beside the code", async () => {
    const h = harness(() => json({ error: 'not running', reason: 'unavailable' }, { status: 409 }));
    const result = await h.run(['computers', 'get', 'vm-000000000000']);
    expect(result.frames[0].error).toMatchObject({
      code: 'conflict',
      status: 409,
      reason: 'unavailable',
    });
  });

  it('writes no camelCase key in an envelope or in data the CLI decoded', async () => {
    const camel = /"[a-z]+[A-Z][A-Za-z0-9]*"\s*:/;
    for (const [args, respond] of [
      [['account'], () => json(accountReport())],
      [['usage'], () => json(USAGE)],
      [
        ['computers', 'exec', 'vm-000000000000', '-c', 'true'],
        (call: Call) => json(call.path.endsWith('/exec') ? EXEC_OK : COMPUTER),
      ],
      [['manifest'], anyRoute],
    ] as [string[], Responder][]) {
      const result = await harness(respond).run(args);
      expect(result.out, args.join(' ')).not.toMatch(camel);
      expect(result.frames[0].schema_version).toBe(2);
    }
  });
});

describe('files, rename, resize, view, and secrets bound at create', () => {
  const OTHER = { ...SECRET, id: 'csec-fedcba9876543210', name: 'gh-token' };
  const store = (list: unknown = { ...SECRET_LIST, secrets: [SECRET, OTHER] }): Responder => {
    return (call) =>
      call.path === '/secrets' && call.method === 'GET' ? json(list) : anyRoute(call);
  };

  it('binds a stored secret as a variable and another as a file, each found by name', async () => {
    const h = harness(store());
    const result = await h.run([
      'computers',
      'create',
      '--secret',
      'openai_api_key',
      '--secret-file',
      'gh-token',
    ]);
    expect(result.code).toBe(0);
    expect(h.rec.routes()).toEqual([
      ['GET', 'secrets'],
      ['POST', 'computers'],
    ]);
    // The default scope: nothing names a workspace.
    expect(h.rec.calls[0]!.query).toEqual({});
    // Matched ignoring ASCII case, and bound under the name the store keeps.
    expect(h.rec.last().body).toEqual({
      start: true,
      secrets: [
        { secret_id: SECRET.id, env: 'OPENAI_API_KEY' },
        { secret_id: OTHER.id, file: 'gh-token' },
      ],
    });
  });

  it('binds under the variable or file named after =, and accepts an id', async () => {
    const h = harness(store());
    await h.run([
      'computers',
      'create',
      '--secret',
      `${SECRET.id}=MY_KEY`,
      '--secret-file',
      'gh-token=gh',
    ]);
    expect(h.rec.last().body).toMatchObject({
      secrets: [
        { secret_id: SECRET.id, env: 'MY_KEY' },
        { secret_id: OTHER.id, file: 'gh' },
      ],
    });
  });

  it('splits at the last =, so a name holding one can still be bound', async () => {
    const odd = { ...SECRET, name: 'a=b' };
    const h = harness(store({ ...SECRET_LIST, secrets: [odd] }));
    await h.run(['computers', 'create', '--secret', 'a=b=AB']);
    expect(h.rec.last().body).toMatchObject({ secrets: [{ secret_id: odd.id, env: 'AB' }] });
  });

  it('sends an id the default scope does not list, and only with a name to bind it as', async () => {
    const unlisted = 'csec-00000000000000aa';
    const named = harness(store());
    await named.run(['computers', 'create', '--secret', `${unlisted}=WS_KEY`]);
    expect(named.rec.last().body).toMatchObject({
      secrets: [{ secret_id: unlisted, env: 'WS_KEY' }],
    });
    const bare = harness(store());
    const result = await bare.run(['computers', 'create', '--secret', unlisted]);
    expect(result.code).toBe(1);
    expect(result.frames[0].error).toMatchObject({
      code: 'invalid_arguments',
      message: expect.stringContaining(`--secret ${unlisted} --as VAR`),
    });
    expect(bare.rec.routes()).toEqual([['GET', 'secrets']]);
  });

  it('refuses a name the store does not hold, and creates nothing', async () => {
    const h = harness(store());
    const result = await h.run(['computers', 'create', '--secret', 'NOPE']);
    expect(result.code).toBe(1);
    expect(result.frames[0].error).toMatchObject({
      code: 'not_found',
      message: expect.stringContaining('nothing was created'),
    });
    expect(h.rec.routes()).toEqual([['GET', 'secrets']]);
  });

  it('refuses a default the name cannot be, and asks for one', async () => {
    // OPENAI_API_KEY is a fine variable and not a file: files are lowercase.
    const h = harness(store());
    const result = await h.run(['computers', 'create', '--secret-file', 'OPENAI_API_KEY']);
    expect(result.code).toBe(1);
    expect(result.frames[0].error.message).toContain('"OPENAI_API_KEY" --path FILE');
    expect(h.rec.routes()).toEqual([['GET', 'secrets']]);
  });

  it("refuses a secret whose name is another one's id, rather than guess", async () => {
    const trap = { ...OTHER, name: SECRET.id };
    const h = harness(store({ ...SECRET_LIST, secrets: [SECRET, trap] }));
    const result = await h.run(['computers', 'create', '--secret', `${SECRET.id}=X`]);
    expect(result.frames[0].error).toMatchObject({
      code: 'ambiguous_secret',
      message: expect.stringContaining('nothing was created'),
    });
    expect(h.rec.routes()).toEqual([['GET', 'secrets']]);
  });

  it('says delivery is off before creating a computer that could not hold them', async () => {
    const h = harness(store({ ...SECRET_LIST, delivery: false }));
    const result = await h.run(['computers', 'create', '--secret', 'OPENAI_API_KEY']);
    expect(result.frames[0].error).toMatchObject({ code: 'unsupported' });
    expect(h.rec.routes()).toEqual([['GET', 'secrets']]);
  });

  it('never quotes what follows =, which may be the value typed by mistake', async () => {
    const value = 'sk-live-do-not-print-me';
    const h = harness(store());
    for (const jsonMode of [true, false]) {
      const result = await h.run(
        ['computers', 'create', '--secret', `OPENAI_API_KEY=${value}`],
        jsonMode,
      );
      expect(result.code).toBe(1);
      expect(result.out + result.err).not.toContain(value);
      expect(result.out + result.err).toContain('never the value');
    }
    expect(h.rec.calls).toEqual([]);
  });

  it('never quotes a value holding =, which the last-= split would move into the key', async () => {
    // Base64 padding, an = inside the value, and one whose tail passes as a
    // variable name so the lookup (not the pattern) is what fails.
    for (const [typed, secretPart] of [
      ['OPENAI_API_KEY=c2VjcmV0dmFsdWU=', 'c2VjcmV0dmFsdWU'],
      ['K=abc=def-ghi', 'abc'],
      ['OPENAI_API_KEY=sk9livevalue=TAIL', 'sk9livevalue'],
    ]) {
      for (const jsonMode of [true, false]) {
        const h = harness(store());
        const result = await h.run(['computers', 'create', '--secret', typed!], jsonMode);
        expect(result.code, typed).toBe(1);
        const printed = result.out + result.err;
        expect(printed, typed).not.toContain(secretPart);
        expect(printed, typed).not.toContain('TAIL');
        // Still says which one: its flag and its position, nothing typed.
        expect(printed, typed).toContain('--secret #1:');
        expect(printed, typed).not.toContain(typed!.slice(0, typed!.indexOf('=')));
        expect(h.rec.routes().filter(([m]) => m === 'POST')).toEqual([]);
      }
    }
  });

  it('refuses two bindings into one variable or file without quoting the target', async () => {
    for (const argv of [
      ['--secret', 'openai_api_key=SAMEVALUE1', '--secret', 'gh-token=SAMEVALUE1'],
      ['--secret-file', 'openai_api_key=samevalue1', '--secret-file', 'gh-token=samevalue1'],
    ]) {
      const h = harness(store());
      const result = await h.run(['computers', 'create', ...argv]);
      expect(result.code, argv.join(' ')).toBe(1);
      expect(result.frames[0].error).toMatchObject({
        code: 'invalid_arguments',
        message: expect.stringContaining('nothing was created'),
      });
      expect((result.out + result.err).toLowerCase()).not.toContain('samevalue1');
      expect(result.frames[0].error.message).toContain('#2');
      expect(h.rec.routes()).toEqual([['GET', 'secrets']]);
    }
  });

  it('refuses one secret bound twice, before the create is sent', async () => {
    const h = harness(store());
    const result = await h.run([
      'computers',
      'create',
      '--secret',
      'openai_api_key',
      '--secret-file',
      `${SECRET.id}=key`,
    ]);
    expect(result.frames[0].error).toMatchObject({
      code: 'invalid_arguments',
      message: expect.stringContaining('the secret'),
    });
    expect(h.rec.routes()).toEqual([['GET', 'secrets']]);
  });

  it('refuses a target that looks like a value, even one a variable name could be', async () => {
    // A classic GitHub token is letters, digits and underscores: a valid
    // variable name, so only the shape of it can say it is a value. Assembled
    // at run time so the source holds no token-shaped literal.
    const value = ['ghp', '_', 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xY2z4c'].join('');
    for (const [flag, jsonMode] of [
      ['--secret', true],
      ['--secret-file', false],
      ['--secret', false],
    ] as const) {
      const h = harness(store());
      const typed = flag === '--secret' ? value : value.toLowerCase();
      const result = await h.run(
        ['computers', 'create', flag, `openai_api_key=${typed}`],
        jsonMode,
      );
      expect(result.code).toBe(1);
      const printed = result.out + result.err;
      expect(printed).not.toContain(typed);
      expect(printed).toContain(`${flag} #1: what follows =`);
      expect(printed).not.toContain('openai_api_key');
      expect(printed).toContain("looks like a secret's value");
      // Refused while the arguments are read: not even the store was listed.
      expect(h.rec.calls).toEqual([]);
    }
  });

  it('sends a flagged target with --no-value-check, and still prints it hidden', async () => {
    const hashed = 'cert-sha256-9f86d081884c7d659a2f';
    const bound = {
      ...COMPUTER,
      secrets: [{ secret_id: SECRET.id, revision_id: SECRET.revision_id, file: hashed }],
    };
    const respond = store();
    for (const jsonMode of [true, false]) {
      const refused = await harness(respond).run(
        ['computers', 'create', '--secret-file', `openai_api_key=${hashed}`],
        jsonMode,
      );
      expect(refused.code).toBe(1);
      expect(refused.out + refused.err).toContain('--no-value-check');
      const h = harness((call) =>
        call.method === 'POST' && call.path === '/computers' ? json(bound) : respond(call),
      );
      const result = await h.run(
        ['computers', 'create', '--secret-file', `openai_api_key=${hashed}`, '--no-value-check'],
        jsonMode,
      );
      expect(result.code).toBe(0);
      const create = h.rec.calls.find((c) => c.method === 'POST' && c.path === '/computers');
      expect(JSON.stringify(create?.body)).toContain(hashed);
      expect(result.out).not.toContain(hashed);
      expect(result.out).toContain('[REDACTED]');
    }
  });

  it('prints a typed variable or file as hidden, and the kind it was bound as', async () => {
    const bound = {
      ...COMPUTER,
      secrets: [
        { secret_id: SECRET.id, revision_id: SECRET.revision_id, env: 'MY_KEY' },
        { secret_id: 'csec-fedcba9876543210', revision_id: SECRET.revision_id, file: 'gh-token' },
      ],
    };
    const respond = store();
    for (const jsonMode of [true, false]) {
      const h = harness((call) =>
        call.method === 'POST' && call.path === '/computers' ? json(bound) : respond(call),
      );
      const result = await h.run(
        ['computers', 'create', '--secret', 'openai_api_key=MY_KEY', '--secret-file', 'gh-token'],
        jsonMode,
      );
      expect(result.code).toBe(0);
      expect(result.out).not.toContain('MY_KEY');
      expect(result.out).toContain('[REDACTED]');
      // Bound under the secret's own name: nothing was typed, nothing hidden.
      expect(result.out).toContain('gh-token');
      if (jsonMode)
        expect(result.frames[0].data.secrets).toEqual([
          expect.objectContaining({ env: '[REDACTED]' }),
          expect.objectContaining({ file: 'gh-token' }),
        ]);
    }
  });

  it("cuts a typed target out of the platform's refusal", async () => {
    const respond = store();
    for (const jsonMode of [true, false]) {
      const h = harness((call) =>
        call.method === 'POST' && call.path === '/computers'
          ? json({ error: 'secrets: env MY_ODD_NAME is reserved' }, { status: 400 })
          : respond(call),
      );
      const result = await h.run(
        ['computers', 'create', '--secret', 'openai_api_key=MY_ODD_NAME'],
        jsonMode,
      );
      expect(result.code).toBe(1);
      expect(result.out + result.err).not.toContain('MY_ODD_NAME');
      expect(result.out + result.err).toContain('env [REDACTED] is reserved');
    }
  });

  it('binds under the variable named by --as and the file named by --path', async () => {
    const bound = {
      ...COMPUTER,
      secrets: [
        { secret_id: SECRET.id, revision_id: SECRET.revision_id, env: 'MY_KEY' },
        { secret_id: OTHER.id, revision_id: SECRET.revision_id, file: 'gh' },
      ],
    };
    const respond = store();
    for (const jsonMode of [true, false]) {
      const h = harness((call) =>
        call.method === 'POST' && call.path === '/computers' ? json(bound) : respond(call),
      );
      const result = await h.run(
        [
          'computers',
          'create',
          '--secret',
          SECRET.id,
          '--as',
          'MY_KEY',
          '--secret-file=gh-token',
          '--path=gh',
        ],
        jsonMode,
      );
      expect(result.code).toBe(0);
      expect(h.rec.last().body).toMatchObject({
        secrets: [
          { secret_id: SECRET.id, env: 'MY_KEY' },
          { secret_id: OTHER.id, file: 'gh' },
        ],
      });
      // A typed target prints as [REDACTED] however it was given: the value
      // check cannot catch every value typed where a name was meant. It keeps
      // its kind, and nothing is deprecated.
      expect(result.out).not.toContain('MY_KEY');
      expect(result.out).toContain('[REDACTED]');
      if (jsonMode)
        expect(result.frames[0].data.secrets).toEqual([
          expect.objectContaining({ env: '[REDACTED]' }),
          expect.objectContaining({ file: '[REDACTED]' }),
        ]);
      expect(result.err).not.toContain('deprecated');
    }
  });

  it('pairs each --as with its own --secret, beside bindings that take the default', async () => {
    const third = { ...SECRET, id: 'csec-0123456789abcdee', name: 'db_url' };
    const h = harness(store({ ...SECRET_LIST, secrets: [SECRET, OTHER, third] }));
    const result = await h.run([
      'computers',
      'create',
      '--secret',
      'openai_api_key',
      '--secret',
      'db_url',
      '--as',
      'DATABASE_URL',
      '--secret-file',
      'gh-token',
    ]);
    expect(result.code).toBe(0);
    expect(h.rec.last().body).toMatchObject({
      secrets: [
        { secret_id: SECRET.id, env: 'OPENAI_API_KEY' },
        { secret_id: third.id, env: 'DATABASE_URL' },
        { secret_id: OTHER.id, file: 'gh-token' },
      ],
    });
  });

  it('takes the whole --secret as the secret when --as names the variable, = and all', async () => {
    const odd = { ...SECRET, name: 'a=b' };
    const h = harness(store({ ...SECRET_LIST, secrets: [odd] }));
    const result = await h.run(['computers', 'create', '--secret', 'a=b', '--as', 'AB']);
    expect(result.code).toBe(0);
    expect(h.rec.last().body).toMatchObject({ secrets: [{ secret_id: odd.id, env: 'AB' }] });
    expect(result.err).not.toContain('deprecated');
  });

  it('never quotes a value typed after = even when --as names the variable', async () => {
    const value = 'sk-live-do-not-print-me';
    for (const jsonMode of [true, false]) {
      const h = harness(store());
      const result = await h.run(
        ['computers', 'create', '--secret', `OPENAI_API_KEY=${value}`, '--as', 'MY_KEY'],
        jsonMode,
      );
      expect(result.code).toBe(1);
      expect(result.frames[0]?.error?.code ?? 'not_found').toBe('not_found');
      expect(result.out + result.err).not.toContain(value);
      expect(result.out + result.err).toContain('--secret #1: no secret by that name or id');
      expect(result.out + result.err).not.toContain('OPENAI_API_KEY');
      expect(h.rec.routes()).toEqual([['GET', 'secrets']]);
    }
  });

  it('refuses an --as or --path that looks like a value, and never prints it', async () => {
    // Assembled at run time so the source holds no token-shaped literal. Each
    // but the sk-live- one is a valid variable (or, for --path, file) name,
    // so the naming rules alone would have sent it as one.
    const alphabet = 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xY';
    const body = (n: number) =>
      Array.from({ length: n }, (_, i) => alphabet[(i * 7 + 3) % alphabet.length]).join('');
    const cases = [
      ['--secret', 'openai_api_key', '--as', ['ghp', '_', body(36)].join('')],
      ['--secret', 'openai_api_key', '--as', ['sk', '_live_', body(32)].join('')],
      ['--secret', 'openai_api_key', '--as', ['sk', '-live-', body(32)].join('')],
      ['--secret', 'openai_api_key', '--as', body(40)],
      [
        '--secret-file',
        'gh-token',
        '--path',
        ['xoxb', '-123456789012-4096409640964-ab12'].join(''),
      ],
    ] as const;
    for (const argv of cases)
      for (const jsonMode of [true, false]) {
        const h = harness(store());
        const result = await h.run(['computers', 'create', ...argv], jsonMode);
        const printed = result.out + result.err;
        expect(result.code, argv.join(' ')).toBe(1);
        expect(printed, argv[3]).not.toContain(argv[3]);
        const message = jsonMode ? result.frames[0].error.message : result.err;
        expect(message).toContain(`${argv[0]} #1: ${argv[2]} looks like a secret's value`);
        expect(message).toContain('--no-value-check');
        if (jsonMode) expect(result.frames[0].error.code).toBe('invalid_arguments');
        // Refused while the arguments are read: not even the store was listed.
        expect(h.rec.calls).toEqual([]);
      }
  });

  it('keeps sending the names people bind as with --as and --path', async () => {
    for (const as of ['OPENAI_API_KEY', 'HF_TOKEN', 'MysqlReplicaPassword']) {
      const h = harness(store());
      const result = await h.run([
        'computers',
        'create',
        '--secret',
        'openai_api_key',
        '--as',
        as,
        '--secret-file',
        'gh-token',
        '--path',
        'config_token',
      ]);
      expect(result.code, as).toBe(0);
      expect(h.rec.last().body).toMatchObject({
        secrets: [
          { secret_id: SECRET.id, env: as },
          { secret_id: OTHER.id, file: 'config_token' },
        ],
      });
    }
  });

  it('sends a flagged --as or --path with --no-value-check, and never prints it', async () => {
    const token = ['ghp', '_', 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xY2z4c'].join('');
    const hashed = 'cert-sha256-9f86d081884c7d659a2f';
    const argv = [
      'computers',
      'create',
      '--secret',
      'openai_api_key',
      '--as',
      token,
      '--secret-file',
      'gh-token',
      '--path',
      hashed,
      '--no-value-check',
    ];
    const bound = {
      ...COMPUTER,
      secrets: [
        { secret_id: SECRET.id, revision_id: SECRET.revision_id, env: token },
        { secret_id: OTHER.id, revision_id: SECRET.revision_id, file: hashed },
      ],
    };
    const respond = store();
    for (const jsonMode of [true, false]) {
      const h = harness((call) =>
        call.method === 'POST' && call.path === '/computers' ? json(bound) : respond(call),
      );
      const result = await h.run(argv, jsonMode);
      expect(result.code).toBe(0);
      expect(h.rec.last().body).toMatchObject({
        secrets: [
          { secret_id: SECRET.id, env: token },
          { secret_id: OTHER.id, file: hashed },
        ],
      });
      expect(result.out + result.err).not.toContain(token);
      expect(result.out + result.err).not.toContain(hashed);
      if (jsonMode)
        expect(result.frames[0].data.secrets).toEqual([
          expect.objectContaining({ env: '[REDACTED]' }),
          expect.objectContaining({ file: '[REDACTED]' }),
        ]);
      // And the platform's refusal, which may name the binding it refused.
      const refused = harness((call) =>
        call.method === 'POST' && call.path === '/computers'
          ? json(
              { error: `secrets: env ${token} and file ${hashed} are reserved` },
              { status: 400 },
            )
          : respond(call),
      );
      const failed = await refused.run(argv, jsonMode);
      expect(failed.code).toBe(1);
      expect(failed.out + failed.err).not.toContain(token);
      expect(failed.out + failed.err).not.toContain(hashed);
      expect(failed.out + failed.err).toContain('env [REDACTED] and file [REDACTED] are reserved');
    }
  });

  it('never prints an --as or --path the value check misses', async () => {
    // Random tokens the heuristic lets through, assembled at run time. The
    // check is asserted here so neither can quietly become a flagged case,
    // which the tests above already cover.
    const token = ['Bhd7jydqqYgtn1Bac', 'RmG5YwbQsd34Ze0ZJloQaA2'].join('');
    const fileToken = ['gg9rvsaeiovmyb8w', '509qebwuesd29gys'].join('');
    expect(looksLikeSecretValue(token)).toBe(false);
    expect(looksLikeSecretValue(fileToken)).toBe(false);
    const argv = [
      'computers',
      'create',
      '--secret',
      'openai_api_key',
      '--as',
      token,
      '--secret-file',
      'gh-token',
      '--path',
      fileToken,
    ];
    const bound = {
      ...COMPUTER,
      secrets: [
        { secret_id: SECRET.id, revision_id: SECRET.revision_id, env: token },
        { secret_id: OTHER.id, revision_id: SECRET.revision_id, file: fileToken },
      ],
    };
    const respond = store();
    for (const jsonMode of [true, false]) {
      const h = harness((call) =>
        call.method === 'POST' && call.path === '/computers' ? json(bound) : respond(call),
      );
      const result = await h.run(argv, jsonMode);
      expect(result.code).toBe(0);
      // Sent as typed: only the printing changes.
      expect(h.rec.last().body).toMatchObject({
        secrets: [
          { secret_id: SECRET.id, env: token },
          { secret_id: OTHER.id, file: fileToken },
        ],
      });
      expect(result.out + result.err).not.toContain(token);
      expect(result.out + result.err).not.toContain(fileToken);
      if (jsonMode)
        expect(result.frames[0].data.secrets).toEqual([
          expect.objectContaining({ env: '[REDACTED]' }),
          expect.objectContaining({ file: '[REDACTED]' }),
        ]);
      const refused = harness((call) =>
        call.method === 'POST' && call.path === '/computers'
          ? json(
              { error: `secrets: env ${token} and file ${fileToken} are reserved` },
              { status: 400 },
            )
          : respond(call),
      );
      const failed = await refused.run(argv, jsonMode);
      expect(failed.code).toBe(1);
      expect(failed.out + failed.err).not.toContain(token);
      expect(failed.out + failed.err).not.toContain(fileToken);
      expect(failed.out + failed.err).toContain('env [REDACTED] and file [REDACTED] are reserved');
    }
  });

  it('never quotes a token typed as the secret, the operands of --as swapped', async () => {
    // `--secret "$GITHUB_TOKEN" --as GITHUB_TOKEN`: the store holds no secret
    // by that name, and every error names the binding by position alone,
    // whether the check flags the key or not, and whatever precedes an `=`.
    // Assembled at run time so the source holds no token-shaped literal.
    const token = ['ghp', '_', 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xY2z4c'].join('');
    const fileToken = ['xoxb', '-123456789012-4096409640964-ab12'].join('');
    // A 32-byte key in padded Base64: the `=` form reads the text before it.
    const padded = ['MDEyMzQ1Njc4OWFiY2RlZjAx', 'MjM0NTY3ODlhYmNkZWY='].join('');
    // A random token the value check does not flag.
    const unflagged = ['Bhd7jydqqYgtn1Ba', 'cRmG5YwbQsd34Ze0ZJloQaA2'].join('');
    expect(looksLikeSecretValue(unflagged)).toBe(false);
    const cases: [string[], string, string][] = [
      [['--secret', token, '--as', 'GITHUB_TOKEN'], token, 'not_found'],
      [['--secret-file', fileToken, '--path', 'slack-token'], fileToken, 'not_found'],
      [['--secret', token], token, 'not_found'],
      [['--secret', padded, '--as', 'ENC_KEY'], padded.slice(0, -1), 'not_found'],
      [['--secret', padded], padded.slice(0, -1), 'invalid_arguments'],
      [['--secret-file', padded, '--path', 'enc-key'], padded.slice(0, -1), 'not_found'],
      [['--secret', `${token}=GITHUB_TOKEN`], token, 'not_found'],
      [['--secret', unflagged, '--as', 'API_KEY'], unflagged, 'not_found'],
      [['--secret-file', unflagged, '--path', 'api-key'], unflagged, 'not_found'],
      [['--secret', unflagged], unflagged, 'not_found'],
    ];
    for (const [args, secret, code] of cases)
      for (const jsonMode of [true, false]) {
        const h = harness(store());
        const result = await h.run(['computers', 'create', ...args], jsonMode);
        const what = `${args.join(' ')} (${jsonMode ? 'json' : 'text'})`;
        expect(result.code, what).toBe(1);
        expect(result.out + result.err, what).not.toContain(secret);
        // Nor a long run of it: the label once quoted what preceded an `=`.
        expect(result.out + result.err, what).not.toContain(secret.slice(0, 12));
        const message = jsonMode ? result.frames[0].error.message : result.err;
        expect(message, what).toContain(`${args[0]} #1: `);
        if (jsonMode) expect(result.frames[0].error.code, what).toBe(code);
      }
    // A name that matches nothing is named by position too; one that resolved,
    // or a secret id, is quoted so the error reads clearly.
    const h = harness(store());
    const missing = await h.run(['computers', 'create', '--secret', 'no_such', '--as', 'X']);
    expect(missing.frames[0].error.message).toContain('--secret #1: no secret');
    const twice = await harness(store()).run([
      'computers',
      'create',
      '--secret',
      'gh-token',
      '--as',
      'A',
      '--secret-file',
      OTHER.id,
      '--path',
      'b',
    ]);
    expect(twice.frames[0].error.message).toContain(
      `--secret-file #1 ("${OTHER.id}") binds the secret --secret #1 ("gh-token") already binds`,
    );
  });

  it('holds --as and --path to the naming rules, without quoting what was typed', async () => {
    for (const [argv, rule] of [
      [['--secret', 'openai_api_key', '--as', 'bad-name.x'], '--as must be letters'],
      [['--secret-file', 'gh-token', '--path', 'Upper.Case'], '--path must be lowercase'],
    ] as const) {
      const h = harness(store());
      const result = await h.run(['computers', 'create', ...argv]);
      expect(result.code, argv.join(' ')).toBe(1);
      expect(result.frames[0].error).toMatchObject({
        code: 'invalid_arguments',
        message: expect.stringContaining(rule),
      });
      expect(result.out + result.err).not.toContain(argv[3]);
      expect(h.rec.calls).toEqual([]);
    }
  });

  it('refuses an --as or --path that does not directly follow its own flag', async () => {
    const stray = 'stray-target-do-not-print';
    for (const [argv, says] of [
      [['--as', stray], '--as names what the --secret directly before it is bound as'],
      [['--path', stray, '--secret-file', 'gh-token'], 'right after one: --secret-file SECRET'],
      [
        ['--secret-file', 'gh-token', '--as', stray],
        '--as goes after --secret; --secret-file takes --path',
      ],
      [
        ['--secret', 'openai_api_key', '--path', stray],
        '--path goes after --secret-file; --secret takes --as',
      ],
      [
        ['--secret', 'openai_api_key', '--as', 'A', '--as', stray],
        '--as was given twice for one --secret',
      ],
      [
        ['--secret', 'openai_api_key', '--name', 'box', '--as', stray],
        '--secret directly before it',
      ],
      [['--secret', 'openai_api_key', '--no-start', '--as', stray], '--secret directly before it'],
    ] as const) {
      for (const jsonMode of [true, false]) {
        const h = harness(store());
        const result = await h.run(['computers', 'create', ...argv], jsonMode);
        expect(result.code, argv.join(' ')).toBe(2);
        const printed = result.out + result.err;
        expect(printed, argv.join(' ')).toContain(says);
        expect(printed, argv.join(' ')).not.toContain(stray);
        expect(h.rec.calls).toEqual([]);
      }
    }
  });

  it('prints help for --help beside a stray --as or --path, before it or after', async () => {
    const stray = 'stray-target-do-not-print';
    for (const argv of [
      ['--help', '--as', stray],
      ['--as', stray, '--help'],
      ['--secret-file', 'gh-token', '--as', stray, '--help'],
      ['--path', stray, '--secret-file', 'gh-token', '--help'],
    ]) {
      const h = harness(store());
      const result = await h.run(['computers', 'create', ...argv], false);
      expect(result.code, argv.join(' ')).toBe(0);
      expect(result.out, argv.join(' ')).toContain('mandala computers create');
      expect(result.out + result.err, argv.join(' ')).not.toContain(stray);
      expect(result.err, argv.join(' ')).not.toContain('--as');
      expect(h.rec.calls).toEqual([]);
    }
  });

  it('warns once on stderr that SECRET=VAR is deprecated, without the target, and still binds', async () => {
    for (const jsonMode of [true, false]) {
      const h = harness(store());
      const result = await h.run(
        [
          'computers',
          'create',
          '--secret',
          'openai_api_key=MY_KEY',
          '--secret',
          `${OTHER.id}=OTHER_KEY`,
        ],
        jsonMode,
      );
      expect(result.code).toBe(0);
      expect(h.rec.last().body).toMatchObject({
        secrets: [
          { secret_id: SECRET.id, env: 'MY_KEY' },
          { secret_id: OTHER.id, env: 'OTHER_KEY' },
        ],
      });
      const warnings = result.err.split('\n').filter((l) => l.includes('deprecated'));
      expect(warnings).toEqual([
        'mandala: --secret SECRET=VAR is deprecated; use --secret SECRET --as VAR',
      ]);
      expect(result.err).not.toContain('MY_KEY');
      expect(result.err).not.toContain('OTHER_KEY');
      // The JSON stream is untouched by it.
      if (jsonMode) expect(result.frames).toHaveLength(1);
    }
    const files = harness(store());
    const both = await files.run([
      'computers',
      'create',
      '--secret',
      'openai_api_key=MY_KEY',
      '--secret-file',
      'gh-token=gh',
    ]);
    expect(both.err).toContain(
      'mandala: --secret SECRET=VAR and --secret-file SECRET=FILE are deprecated; ' +
        'use --secret SECRET --as VAR and --secret-file SECRET --path FILE',
    );
    expect(both.err).not.toContain('=gh');
  });

  it('points a refused = target at --as and --no-value-check', async () => {
    const value = ['ghp', '_', 'aB3dE5fG7hJ9kL2mN4pQ6rS8tU0vW1xY2z4c'].join('');
    const h = harness(store());
    const result = await h.run(['computers', 'create', '--secret', `openai_api_key=${value}`]);
    expect(result.code).toBe(1);
    expect(result.frames[0].error.message).toContain(
      'give it with --as instead of = and send it as typed with --no-value-check',
    );
    expect(result.out + result.err).not.toContain(value);
  });

  it('creates with a browser proxy and its bypass list', async () => {
    const h = harness((call) =>
      call.method === 'POST' ? json({ ...COMPUTER }, { status: 201 }) : anyRoute(call),
    );
    const result = await h.run([
      'computers',
      'create',
      '--browser-proxy',
      'http://proxy.example.com:3128',
      '--browser-proxy-bypass',
      '<local>, *.example.com',
      '--browser-proxy-bypass',
      '10.0.0.0/8',
    ]);
    expect(result.code).toBe(0);
    expect(h.rec.last()).toMatchObject({
      method: 'POST',
      path: '/computers',
      body: {
        browser_proxy: {
          server: 'http://proxy.example.com:3128',
          bypass: ['<local>', '*.example.com', '10.0.0.0/8'],
        },
      },
    });
  });

  it('sets and clears a browser proxy through the resolved id', async () => {
    const h = harness((call) => (call.method === 'PATCH' ? json(COMPUTER) : anyRoute(call)));
    const set = await h.run([
      'computers',
      'browser-proxy',
      'set',
      COMPUTER.name,
      'socks5://127.0.0.1:1080',
      '--bypass',
      'example.com',
    ]);
    expect(set.code).toBe(0);
    expect(h.rec.last()).toMatchObject({
      method: 'PATCH',
      path: `/computers/${COMPUTER.id}`,
      body: { browser_proxy: { server: 'socks5://127.0.0.1:1080', bypass: ['example.com'] } },
    });
    const bare = await h.run(['computers', 'browser-proxy', 'set', COMPUTER.id, 'http://p:1']);
    expect(bare.code).toBe(0);
    expect(h.rec.last()!.body).toEqual({ browser_proxy: { server: 'http://p:1' } });
    const clear = await h.run(['computers', 'browser-proxy', 'clear', COMPUTER.id]);
    expect(clear.code).toBe(0);
    expect(h.rec.last()).toMatchObject({
      method: 'PATCH',
      path: `/computers/${COMPUTER.id}`,
      body: { browser_proxy: null },
    });
  });

  it('keeps, replaces or removes the credentials of a proxy it sets', async () => {
    // The setting is replaced whole, so a set that named no credentials would
    // remove the proxy's and leave every browser answered 407 by its upstream.
    const creds = 'csec-0123456789abcdef';
    const proxied = {
      ...COMPUTER,
      browser_proxy: { server: 'http://p:1', credentials_secret_id: creds },
    };
    const h = harness((call) =>
      call.path === '/computers'
        ? json([proxied])
        : call.path === `/computers/${COMPUTER.id}`
          ? json(proxied)
          : anyRoute(call),
    );
    const kept = await h.run([
      'computers',
      'browser-proxy',
      'set',
      COMPUTER.name,
      'http://p:1',
      '--bypass',
      'a.com',
    ]);
    expect(kept.code).toBe(0);
    expect(h.rec.last()).toMatchObject({ method: 'PATCH', path: `/computers/${COMPUTER.id}` });
    expect(h.rec.last()!.body).toEqual({
      browser_proxy: { server: 'http://p:1', bypass: ['a.com'], credentials_secret_id: creds },
    });
    const other = 'csec-fedcba9876543210';
    const replaced = await h.run([
      'computers',
      'browser-proxy',
      'set',
      COMPUTER.id,
      'http://p:1',
      '--credentials',
      other,
    ]);
    expect(replaced.code).toBe(0);
    expect(h.rec.last()!.body).toEqual({
      browser_proxy: { server: 'http://p:1', credentials_secret_id: other },
    });
    const removed = await h.run([
      'computers',
      'browser-proxy',
      'set',
      COMPUTER.id,
      'http://p:1',
      '--no-credentials',
    ]);
    expect(removed.code).toBe(0);
    expect(h.rec.last()!.body).toEqual({ browser_proxy: { server: 'http://p:1' } });
    // And a person reading the computer sees which secret the proxy uses.
    const shown = await harness((call) =>
      call.path === `/computers/${COMPUTER.id}` ? json(proxied) : anyRoute(call),
    ).run(['computers', 'get', COMPUTER.id], false);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain(`"credentials_secret_id": "${creds}"`);
  });

  it("carries a proxy's credentials only to the server they were set for", async () => {
    // The forwarder sends user:password to the proxy on every request, so a set
    // that names another server must not take the current credentials with it.
    const creds = 'csec-0123456789abcdef';
    const proxied = {
      ...COMPUTER,
      browser_proxy: { server: 'http://corp-proxy.example:3128', credentials_secret_id: creds },
    };
    const h = harness((call) =>
      call.path === '/computers'
        ? json([proxied])
        : call.path === `/computers/${COMPUTER.id}`
          ? json(proxied)
          : anyRoute(call),
    );
    const set = (url: string, ...flags: string[]) =>
      h.run(['computers', 'browser-proxy', 'set', COMPUTER.id, url, ...flags]);
    const patches = () => h.rec.calls.filter((call) => call.method === 'PATCH').length;
    // The same server, written with other case and a trailing slash: kept.
    const same = await set('HTTP://Corp-Proxy.example:3128/', '--bypass', 'a.com');
    expect(same.code).toBe(0);
    expect(h.rec.last()!.body).toEqual({
      browser_proxy: {
        server: 'HTTP://Corp-Proxy.example:3128/',
        bypass: ['a.com'],
        credentials_secret_id: creds,
      },
    });
    for (const url of [
      'http://other.example:3128',
      'http://corp-proxy.example:8080',
      'socks5://corp-proxy.example:3128',
      'https://corp-proxy.example:3128',
      'not a url',
    ]) {
      const before = patches();
      const refused = await set(url);
      // Frames accumulate across runs in one harness; this run's is the last.
      const frame = refused.frames.at(-1);
      expect(refused.code, url).toBe(1);
      expect(frame, url).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
      expect(JSON.stringify(frame), url).toContain(creds);
      expect(JSON.stringify(frame), url).toContain('--no-credentials');
      expect(patches(), url).toBe(before);
    }
    const other = 'csec-fedcba9876543210';
    const given = await set('http://other.example:3128', '--credentials', other);
    expect(given.code).toBe(0);
    expect(h.rec.last()!.body).toEqual({
      browser_proxy: { server: 'http://other.example:3128', credentials_secret_id: other },
    });
    const dropped = await set('http://other.example:3128', '--no-credentials');
    expect(dropped.code).toBe(0);
    expect(h.rec.last()!.body).toEqual({ browser_proxy: { server: 'http://other.example:3128' } });
    // A proxy with no credentials: any server, as before.
    const bare = harness((call) =>
      call.path === `/computers/${COMPUTER.id}`
        ? json({ ...COMPUTER, browser_proxy: { server: 'http://corp-proxy.example:3128' } })
        : anyRoute(call),
    );
    const moved = await bare.run([
      'computers',
      'browser-proxy',
      'set',
      COMPUTER.id,
      'socks5://elsewhere:1080',
    ]);
    expect(moved.code).toBe(0);
    expect(bare.rec.last()!.body).toEqual({ browser_proxy: { server: 'socks5://elsewhere:1080' } });
  });

  it("never repeats a proxy URL's user:password in a refusal to carry credentials", async () => {
    const creds = 'csec-0123456789abcdef';
    for (const kind of ['browser-proxy', 'egress-proxy'] as const) {
      const field = kind === 'browser-proxy' ? 'browser_proxy' : 'egress_proxy';
      const proxied = {
        ...COMPUTER,
        [field]: { server: 'https://proxy-a.example:3128', credentials_secret_id: creds },
      };
      // One harness per run: a harness keeps everything written to it, so a
      // later run's text would otherwise carry an earlier run's.
      const refuse = (server: string, jsonMode: boolean) =>
        harness((call) =>
          call.path === `/computers/${COMPUTER.id}` ? json(proxied) : anyRoute(call),
        ).run(['computers', kind, 'set', COMPUTER.id, server], jsonMode);
      // The well-formed one; two whose password ends the authority early so
      // that the URL parser reads `alice:<digits>` as host and port; and two
      // typed without a scheme, which parse with the username as the scheme
      // and an empty host. A scheme-plus-host quote of any of them would print
      // the username, and for the early-ending ones the start of the password.
      for (const [server, user, secrets] of [
        ['http://alice:S3cret@new-proxy.example:3128', 'alice', ['S3cret']],
        ['http://alice:4242#Zq@proxy-b.example:3128', 'alice', ['4242', 'Zq']],
        ['http://alice:7777/xyz@proxy-b.example:3128', 'alice', ['7777', 'xyz']],
        ['svc-ci:hunter2@10.0.0.9:3128', 'svc-ci', ['hunter2']],
        ['alice:S3cret@proxy-b.example:3128', 'alice', ['S3cret']],
      ] as const) {
        for (const jsonMode of [false, true]) {
          const r = await refuse(server, jsonMode);
          const text = r.out + r.err;
          const label = `${kind} ${server} json=${jsonMode}`;
          expect(r.code, label).toBe(1);
          // The refusal itself, not some earlier argument error.
          expect(text, label).toContain(`are for https://proxy-a.example:3128, not the URL given;`);
          expect(text, label).not.toContain(user);
          for (const secret of secrets) expect(text, label).not.toContain(secret);
        }
      }
      // A clean server is still named, and a schemeless one is not quoted as
      // `<host>://`, which would misname it.
      for (const [server, quoted] of [
        ['http://new-proxy.example:3128', 'not http://new-proxy.example:3128;'],
        ['new-proxy.example:3128', 'not the URL given;'],
      ] as const) {
        for (const jsonMode of [false, true]) {
          const r = await refuse(server, jsonMode);
          const label = `${kind} ${server} json=${jsonMode}`;
          expect(r.code, label).toBe(1);
          expect(r.out + r.err, label).toContain(quoted);
          expect(r.out + r.err, label).not.toContain('new-proxy.example://');
        }
      }
    }
  });

  it('creates with no browser proxy, declining a template default, with --no-browser-proxy', async () => {
    const h = harness((call) =>
      call.method === 'POST' ? json({ ...COMPUTER }, { status: 201 }) : anyRoute(call),
    );
    const result = await h.run([
      'computers',
      'create',
      '--template',
      'acme/web',
      '--no-browser-proxy',
    ]);
    expect(result.code).toBe(0);
    expect(h.rec.last()).toMatchObject({ method: 'POST', path: '/computers' });
    expect(h.rec.last()!.body).toEqual({ template: 'acme/web', browser_proxy: null, start: true });
    const both = await harness().run([
      'computers',
      'create',
      '--no-browser-proxy',
      '--browser-proxy',
      'http://p.example:3128',
    ]);
    expect(both.code).not.toBe(0);
  });

  it('creates with a browser proxy and its credentials', async () => {
    const h = harness((call) =>
      call.method === 'POST' ? json({ ...COMPUTER }, { status: 201 }) : anyRoute(call),
    );
    const creds = 'csec-0123456789abcdef';
    const result = await h.run([
      'computers',
      'create',
      '--browser-proxy',
      'http://proxy.example.com:3128',
      '--browser-proxy-credentials',
      creds,
    ]);
    expect(result.code).toBe(0);
    expect(h.rec.last()).toMatchObject({
      method: 'POST',
      path: '/computers',
      body: {
        browser_proxy: { server: 'http://proxy.example.com:3128', credentials_secret_id: creds },
      },
    });
  });

  it('creates with an egress proxy and its credentials, and refuses the id alone', async () => {
    const h = harness((call) =>
      call.method === 'POST' ? json({ ...COMPUTER }, { status: 201 }) : anyRoute(call),
    );
    const creds = 'csec-0123456789abcdef';
    const result = await h.run([
      'computers',
      'create',
      '--egress-proxy',
      'https://proxy.example.com:3128',
      '--egress-proxy-credentials',
      creds,
    ]);
    expect(result.code).toBe(0);
    expect(h.rec.last()).toMatchObject({
      method: 'POST',
      path: '/computers',
      body: {
        egress_proxy: { server: 'https://proxy.example.com:3128', credentials_secret_id: creds },
      },
    });
    const bare = await h.run(['computers', 'create', '--egress-proxy', 'socks5://p.example:1080']);
    expect(bare.code).toBe(0);
    expect((h.rec.last()!.body as Record<string, unknown>).egress_proxy).toEqual({
      server: 'socks5://p.example:1080',
    });
    const posts = h.rec.calls.length;
    const alone = await h.run(['computers', 'create', '--egress-proxy-credentials', creds]);
    expect(alone.code).toBe(1);
    expect(alone.frames.at(-1)).toMatchObject({
      ok: false,
      error: {
        code: 'invalid_arguments',
        message: expect.stringContaining('--egress-proxy-credentials requires --egress-proxy'),
      },
    });
    expect(h.rec.calls.length).toBe(posts);
  });

  it('sets, keeps credentials on, and clears an egress proxy', async () => {
    // The setting is replaced whole, so a set that named no credentials would
    // remove the proxy's and leave every connection refused by its upstream.
    const creds = 'csec-0123456789abcdef';
    const proxied = {
      ...COMPUTER,
      egress_proxy: { server: 'https://corp-proxy.example:3128', credentials_secret_id: creds },
    };
    const h = harness((call) =>
      call.path === '/computers'
        ? json([proxied])
        : call.path === `/computers/${COMPUTER.id}`
          ? json(proxied)
          : anyRoute(call),
    );
    const set = (url: string, ...flags: string[]) =>
      h.run(['computers', 'egress-proxy', 'set', COMPUTER.name, url, ...flags]);
    const patches = () => h.rec.calls.filter((call) => call.method === 'PATCH').length;
    // The same server, written with other case: kept.
    const kept = await set('HTTPS://Corp-Proxy.example:3128');
    expect(kept.code).toBe(0);
    expect(h.rec.last()).toMatchObject({ method: 'PATCH', path: `/computers/${COMPUTER.id}` });
    expect(h.rec.last()!.body).toEqual({
      egress_proxy: { server: 'HTTPS://Corp-Proxy.example:3128', credentials_secret_id: creds },
    });
    // A new server without either flag: refused, nothing sent.
    for (const url of [
      'https://other.example:3128',
      'http://corp-proxy.example:3128',
      'https://corp-proxy.example:8443',
    ]) {
      const before = patches();
      const refused = await set(url);
      const frame = refused.frames.at(-1);
      expect(refused.code, url).toBe(1);
      expect(frame, url).toMatchObject({ ok: false, error: { code: 'invalid_arguments' } });
      expect(JSON.stringify(frame), url).toContain(creds);
      expect(JSON.stringify(frame), url).toContain('--no-credentials');
      expect(patches(), url).toBe(before);
    }
    const other = 'csec-fedcba9876543210';
    const given = await set('https://other.example:3128', '--credentials', other);
    expect(given.code).toBe(0);
    expect(h.rec.last()!.body).toEqual({
      egress_proxy: { server: 'https://other.example:3128', credentials_secret_id: other },
    });
    const dropped = await set('https://corp-proxy.example:3128', '--no-credentials');
    expect(dropped.code).toBe(0);
    expect(h.rec.last()!.body).toEqual({
      egress_proxy: { server: 'https://corp-proxy.example:3128' },
    });
    const before = patches();
    const both = await set(
      'https://corp-proxy.example:3128',
      '--credentials',
      other,
      '--no-credentials',
    );
    expect(both.code).toBe(1);
    expect(patches()).toBe(before);
    const clear = await h.run(['computers', 'egress-proxy', 'clear', COMPUTER.id]);
    expect(clear.code).toBe(0);
    expect(h.rec.last()).toMatchObject({
      method: 'PATCH',
      path: `/computers/${COMPUTER.id}`,
      body: { egress_proxy: null },
    });
    // A person reading the computer sees the setting in snake_case.
    const shown = await harness((call) =>
      call.path === `/computers/${COMPUTER.id}`
        ? json({ ...proxied, egress_proxy_pending: true })
        : anyRoute(call),
    ).run(['computers', 'get', COMPUTER.id]);
    expect(shown.code).toBe(0);
    expect(shown.frames.at(-1).data).toMatchObject({
      egress_proxy: { server: 'https://corp-proxy.example:3128', credentials_secret_id: creds },
      egress_proxy_pending: true,
    });
  });

  it("prints the platform's refusal of a proxy as it is", async () => {
    // The rules on a proxy URL are the platform's, and they grow; the CLI
    // sends what was typed and passes the sentence back.
    const sentence = 'browser_proxy.server: https:// is not supported yet';
    const h = harness((call) =>
      call.method === 'PATCH' ? json({ error: sentence }, { status: 400 }) : anyRoute(call),
    );
    const result = await h.run([
      'computers',
      'browser-proxy',
      'set',
      COMPUTER.id,
      'https://proxy.example.com:443',
    ]);
    expect(result.code).toBe(1);
    expect(h.rec.last()!.body).toEqual({
      browser_proxy: { server: 'https://proxy.example.com:443' },
    });
    expect(result.frames[0].error.message).toContain(sentence);
  });

  it('waits for the browser proxy with computers wait --until browser-proxy', async () => {
    let gets = 0;
    const h = harness(() => {
      gets++;
      return json({
        ...COMPUTER,
        status: 'running',
        browser_proxy: { server: 'http://proxy.example.com:3128' },
        ...(gets < 3 ? { browser_proxy_pending: true } : {}),
      });
    });
    const result = await h.run([
      'computers',
      'wait',
      COMPUTER.id,
      '--until',
      'browser-proxy',
      '--poll-ms',
      '1',
    ]);
    expect(result.code).toBe(0);
    expect(gets).toBe(3);
    expect(result.frames[0].data.browser_proxy).toEqual({
      server: 'http://proxy.example.com:3128',
    });
  });

  it('waits for the egress proxy credentials with computers wait --until egress-proxy', async () => {
    let gets = 0;
    const h = harness(() => {
      gets++;
      return json({
        ...COMPUTER,
        status: 'running',
        egress_proxy: {
          server: 'https://proxy.example.com:3128',
          credentials_secret_id: 'csec-0123456789abcdef',
        },
        ...(gets < 5 ? { egress_proxy_pending: true } : {}),
      });
    });
    const result = await h.run([
      'computers',
      'wait',
      COMPUTER.id,
      '--until',
      'egress-proxy',
      '--poll-ms',
      '1',
    ]);
    expect(result.code).toBe(0);
    expect(gets).toBe(5);
    // The answer is the read that no longer reports the wait.
    expect(result.frames[0].data).not.toHaveProperty('egress_proxy_pending');
  });

  it('renames through the resolved id', async () => {
    const h = harness((call) =>
      call.method === 'PATCH' ? json({ ...COMPUTER, name: 'build box' }) : anyRoute(call),
    );
    const result = await h.run(['computers', 'rename', COMPUTER.name, 'build box']);
    expect(result.code).toBe(0);
    expect(h.rec.last()).toMatchObject({
      method: 'PATCH',
      path: `/computers/${COMPUTER.id}`,
      body: { name: 'build box' },
    });
    expect(result.frames[0].data).toMatchObject({ id: COMPUTER.id, name: 'build box' });
  });

  it('resizes only what was named', async () => {
    const h = harness();
    const result = await h.run([
      'computers',
      'resize',
      COMPUTER.id,
      '--cpu',
      '4',
      '--disk-gb',
      '80',
    ]);
    expect(result.code).toBe(0);
    expect(h.rec.last()).toMatchObject({
      method: 'PATCH',
      path: `/computers/${COMPUTER.id}`,
      body: { cpu: 4, disk_gb: 80 },
    });
  });

  it("passes a resize's refusal through with its code", async () => {
    const h = harness((call) =>
      call.method === 'PATCH'
        ? json(
            { error: 'this computer is running; stop it before changing its size' },
            { status: 409 },
          )
        : anyRoute(call),
    );
    const result = await h.run(['computers', 'resize', COMPUTER.id, '--ram-mb', '8192']);
    expect(result.code).toBe(1);
    expect(result.frames[0].error).toMatchObject({
      code: 'conflict',
      status: 409,
      message: expect.stringContaining('stop it before changing its size'),
    });
  });

  it('opens the dashboard page for the resolved id, and prints the URL', async () => {
    const opened: string[] = [];
    const h = harness();
    h.io.openBrowser = async (url) => {
      opened.push(url);
      return true;
    };
    const result = await h.run(['computers', 'view', COMPUTER.name]);
    expect(result.code).toBe(0);
    expect(opened).toEqual([`https://api.test/computers/${COMPUTER.id}`]);
    expect(result.frames[0].data).toEqual({
      id: COMPUTER.id,
      name: COMPUTER.name,
      url: `https://api.test/computers/${COMPUTER.id}`,
      opened: true,
    });
    // Never a desktop credential: the page asks the browser's own session.
    expect(result.out).not.toContain('token');
  });

  it('prints the URL alone with --no-open, and says so when no browser opens', async () => {
    const opened: string[] = [];
    const h = harness();
    h.io.openBrowser = async (url) => {
      opened.push(url);
      return false;
    };
    const quiet = await h.run(['computers', 'view', COMPUTER.id, '--no-open'], false);
    expect(quiet.out).toBe(`https://api.test/computers/${COMPUTER.id}\n`);
    expect(quiet.err).toBe('');
    expect(opened).toEqual([]);
    const h2 = harness();
    h2.io.openBrowser = async () => {
      throw new Error('no display');
    };
    const threw = await h2.run(['computers', 'view', COMPUTER.id], false);
    expect(threw.code).toBe(0);
    expect(threw.out).toBe(`https://api.test/computers/${COMPUTER.id}\n`);
    expect(threw.err).toContain('no browser could be opened');
  });

  it.each([
    ['https://app.mandala.computer/api/v1', 'https://app.mandala.computer/computers/vm-1'],
    ['https://app.mandala.computer/api/v1/', 'https://app.mandala.computer/computers/vm-1'],
    ['https://example.test/mandala/api/v1', 'https://example.test/mandala/computers/vm-1'],
    ['http://localhost:3000/elsewhere', 'http://localhost:3000/computers/vm-1'],
  ])('puts the dashboard beside the API: %s', (base, url) => {
    expect(dashboardUrl(base, 'vm-1')).toBe(url);
  });

  it('lists a guest directory, snake_case under --json', async () => {
    const h = harness();
    const result = await h.run(['files', 'list', COMPUTER.name, '/home/user/Desktop']);
    expect(result.code).toBe(0);
    expect(h.rec.last()).toMatchObject({
      method: 'GET',
      path: `/computers/${COMPUTER.id}/files/list`,
      query: { path: '/home/user/Desktop' },
    });
    expect(result.frames[0].data).toEqual(DIRECTORY);
  });

  it('lists a directory for a person, one line each, and says when it is partial', async () => {
    const partial = { ...DIRECTORY, truncated: true, skipped: 2 };
    const h = harness((call) =>
      call.path.endsWith('/files/list') ? json(partial) : anyRoute(call),
    );
    const result = await h.run(['files', 'list', COMPUTER.id, '/home/user/Desktop'], false);
    expect(result.code).toBe(0);
    expect(result.out.split('\n')).toEqual([
      'file                  12  notes.txt',
      'directory              -  photos/',
      '',
    ]);
    expect(result.err).toContain('unordered part of it');
    expect(result.err).toContain('2 names left out of the listing');
    expect(result.err).not.toContain('shown escaped');
  });

  it('uploads with files upload, create-only when asked', async () => {
    const path = join(await tempDir(), 'upload.bin');
    await writeFile(path, Uint8Array.from([7, 8, 9]));
    const h = harness((call) =>
      call.path === '/computers' ? json([COMPUTER]) : json({ bytes: 3 }),
    );
    const result = await h.run(['files', 'upload', COMPUTER.name, path, '/tmp/']);
    expect(result.code).toBe(0);
    expect(h.rec.last()).toMatchObject({ method: 'PUT', query: { path: '/tmp/upload.bin' } });
    expect(h.rec.last().raw).toEqual(Uint8Array.from([7, 8, 9]));
    expect(result.frames[0].data).toEqual({
      source: path,
      destination: `${COMPUTER.name}:/tmp/upload.bin`,
      bytes: 3,
      confirmed: true,
      accounting: '3 bytes',
    });
    await h.run(['files', 'upload', '--no-overwrite', COMPUTER.name, path, '/tmp/x.bin']);
    expect(h.rec.last().query).toEqual({ path: '/tmp/x.bin', overwrite: 'false' });
  });

  it('downloads with files download into a directory under the guest name', async () => {
    const dir = await tempDir();
    const h = harness(guestFile(Uint8Array.from([0, 255, 3])));
    const result = await h.run(['files', 'download', COMPUTER.name, '/tmp/input.bin', dir]);
    expect(result.code).toBe(0);
    expect(await readFile(join(dir, 'input.bin'))).toEqual(Buffer.from([0, 255, 3]));
    expect(result.frames[0].data).toEqual({
      source: `${COMPUTER.name}:/tmp/input.bin`,
      destination: join(dir, 'input.bin'),
      bytes: 3,
      confirmed: true,
    });
  });

  it('downloads into the current directory when no destination is named', async () => {
    const seen: unknown[] = [];
    const legacy = {
      download: async (...args: unknown[]) => {
        seen.push(args.slice(0, 3));
        return { source: 's', destination: 'd', bytes: 0, confirmed: true };
      },
    } as unknown as LegacyCommands;
    const h = harness();
    const code = await runCli(
      ['files', 'download', 'demo', '/tmp/a.txt', '--json'],
      runtime(h.io),
      legacy,
    );
    expect(code).toBe(0);
    expect(seen).toEqual([['demo', '/tmp/a.txt', '.']]);
  });

  it.each([
    [1, ['computers', 'resize', 'vm']],
    [1, ['computers', 'resize', 'vm', '--cpu', '0']],
    [1, ['computers', 'resize', 'vm', '--disk-gb', '1.5']],
    [2, ['computers', 'rename', 'vm']],
    [2, ['computers', 'view', 'vm', 'extra']],
    [1, ['files', 'list', 'vm', 'relative/path']],
    [2, ['files', 'list', 'vm']],
    [2, ['files', 'upload', 'vm', 'local.txt']],
    [1, ['computers', 'create', '--secret', '=X']],
    [1, ['computers', 'create', '--secret', 'A=1BAD']],
    [1, ['computers', 'create', '--secret-file', 'A=Upper']],
    [1, ['computers', 'create', '--secret', 'A=']],
    [1, ['computers', 'create', '--browser-proxy-bypass', 'a.com']],
    [2, ['computers', 'create', '--browser-proxy', '']],
    [2, ['computers', 'browser-proxy', 'set', 'vm']],
    [2, ['computers', 'browser-proxy', 'set', 'vm', ' ']],
    [2, ['computers', 'browser-proxy', 'clear']],
    // A bypass of blanks is refused as the SDK refuses a blank entry, rather
    // than sent as an empty list.
    [2, ['computers', 'browser-proxy', 'set', 'vm', 'http://p:1', '--bypass', '']],
    [1, ['computers', 'browser-proxy', 'set', 'vm', 'http://p:1', '--bypass', ',']],
    [1, ['computers', 'browser-proxy', 'set', 'vm', 'http://p:1', '--bypass', 'a.com,']],
    [2, ['computers', 'create', '--browser-proxy', 'http://p:1', '--browser-proxy-bypass', ' ']],
    [1, ['computers', 'create', '--browser-proxy-credentials', 'csec-0123456789abcdef']],
    [
      1,
      ['computers', 'create', '--browser-proxy', 'http://p:1', '--browser-proxy-credentials', 'x'],
    ],
    [1, ['computers', 'browser-proxy', 'set', 'vm', 'http://p:1', '--credentials', 'csec-01']],
    [
      1,
      [
        'computers',
        'browser-proxy',
        'set',
        'vm',
        'http://p:1',
        '--credentials',
        'csec-0123456789abcdef',
        '--no-credentials',
      ],
    ],
  ])('exits %i for %j, making no requests', async (code, argv) => {
    const h = harness();
    const result = await h.run(argv);
    expect(result.code).toBe(code);
    expect(h.rec.calls).toEqual([]);
  });
});

// Text output quotes names other people chose: a guest's filename, a computer
// or key name. A terminal obeys a control character rather than showing it
// (OSC 52 writes the clipboard, U+009D is the same OSC in C1 form) and a bidi
// override reorders what follows, so each is printed escaped; --json keeps the
// real string.
describe('text output escapes control and bidi characters', () => {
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
  const HOSTILE_FILE = 'a\u009d0;owned\u009c\u202etxt.exe';

  it('files list shows a name holding C1 controls and U+202E escaped, and says so', async () => {
    const listing = {
      ...DIRECTORY,
      entries: [{ name: HOSTILE_FILE, type: 'file', size_bytes: 1 }],
    };
    const respond: Responder = (call) =>
      call.path.endsWith('/files/list') ? json(listing) : anyRoute(call);
    const result = await harness(respond).run(['files', 'list', COMPUTER.id, '/tmp'], false);
    expect(result.code).toBe(0);
    for (const c of ['\u009d', '\u009c', '\u202e']) expect(result.out).not.toContain(c);
    expect(result.out).toBe('file                   1  a\\u009d0;owned\\u009c\\u202etxt.exe\n');
    expect(result.err).toContain('shown escaped');
    const exact = await harness(respond).run(['files', 'list', COMPUTER.id, '/tmp']);
    expect(exact.frames[0].data.entries[0].name).toBe(HOSTILE_FILE);
  });

  it('usage escapes a computer name', async () => {
    const report = {
      ...USAGE,
      usage: {
        ...USAGE.usage,
        computers: [
          { ...USAGE.usage.computers[0], name: 'x\u001b]52;c;aGk=\u0007\u001b[2K\rfake' },
        ],
      },
    };
    const result = await harness((call) =>
      call.path === '/usage' ? json(report) : anyRoute(call),
    ).run(['usage'], false);
    expect(result.code).toBe(0);
    expect(rawControls(result.out)).toEqual([]);
    expect(result.out).toContain('x\\u001b]52;c;aGk=\\u0007\\u001b[2K\\u000dfake (vm-1)');
  });

  // Redacted line by line BEFORE it is escaped: a secret with a line feed in
  // it, escaped first, would no longer match and would print readable.
  it('usage redacts a secret holding a line feed that a computer name repeats', async () => {
    const secret = '-----BEGIN KEY-----\nAAAASECRET\n-----END KEY-----';
    const report = {
      ...USAGE,
      usage: {
        ...USAGE.usage,
        computers: [{ ...USAGE.usage.computers[0], name: `box ${secret}` }],
      },
    };
    const h = harness((call) => (call.path === '/usage' ? json(report) : anyRoute(call)));
    h.io.secrets = new Set([secret]);
    const result = await h.run(['usage'], false);
    expect(result.code).toBe(0);
    expect(result.out).not.toContain('AAAASECRET');
    expect(result.out).toContain('  box [REDACTED] (vm-1)');
  });

  it('ssh-key list escapes a key name, and keeps its columns', async () => {
    const key = { ...SSH_KEY, name: 'k\u001b[31mred\u202e' };
    const result = await harness((call) =>
      call.path === '/ssh-keys' ? json([key]) : anyRoute(call),
    ).run(['ssh-key', 'list'], false);
    expect(result.code).toBe(0);
    expect(rawControls(result.out)).toEqual([]);
    expect(result.out.trimEnd().split('\n')[1]).toMatch(/ k\\u001b\[31mred\\u202e$/);
  });

  // The SSH commands quote a computer name, a key name and the platform's
  // access error. A responder with all three hostile, and an ssh runtime whose
  // home holds the key the fixture registers.
  const HOSTILE_NAME = 'box\u001b]52;c;aGk=\u0007\u001b[2K\rfake\u202e';
  const sshHarness = async (access: object, put: object = access) => {
    const home = await tempDir();
    fs.mkdirSync(join(home, '.ssh'));
    fs.writeFileSync(join(home, '.ssh', 'id_ed25519.pub'), `${SSH_KEY.public_key}\n`);
    const key = { ...SSH_KEY, name: 'k\u001b[31mred\u202e' };
    const named = { ...COMPUTER, name: HOSTILE_NAME };
    const respond: Responder = (call) =>
      call.method === 'GET' && call.path === '/computers'
        ? json([named])
        : call.path === `/computers/${COMPUTER.id}`
          ? json(named)
          : call.path === `/computers/${COMPUTER.id}/ssh`
            ? json(call.method === 'PUT' ? put : access)
            : call.path === '/ssh-keys'
              ? call.method === 'GET'
                ? json([])
                : json(key, { status: 201 })
              : anyRoute(call);
    const h = harness(respond);
    h.io.ssh = {
      home: () => home,
      windows: false,
      which: () => '/usr/bin/ssh',
      run: async () => 0,
    };
    return { h, home };
  };

  it("ssh-access escapes the computer's name and the platform's error", async () => {
    const { h } = await sshHarness({ ...SSH_ACCESS, error: 'boom\u001b[2K\rfake\nline' });
    const result = await h.run(['ssh-access', COMPUTER.id], false);
    expect(result.code).toBe(0);
    expect(rawControls(result.out)).toEqual([]);
    expect(result.out).toBe(
      'SSH is on for box\\u001b]52;c;aGk=\\u0007\\u001b[2K\\u000dfake\\u202e\n' +
        '  keys: 1 of 1 delivered\n' +
        '  error: boom\\u001b[2K\\u000dfake\\u000aline\n',
    );
  });

  it("ssh-key add escapes the key's name", async () => {
    const { h, home } = await sshHarness(SSH_ACCESS);
    const result = await h.run(
      ['ssh-key', 'add', join(home, '.ssh', 'id_ed25519.pub'), '--name', 'x'],
      false,
    );
    expect(result.code).toBe(0);
    expect(rawControls(result.out)).toEqual([]);
    expect(result.out).toBe(
      `added ${SSH_KEY.id}  ${SSH_KEY.fingerprint}  k\\u001b[31mred\\u202e\n`,
    );
  });

  it("ssh --setup escapes the key's and the computer's names", async () => {
    const { h } = await sshHarness({ ...SSH_ACCESS, enabled: false, key_count: 0 });
    const result = await h.run(['ssh', '--setup', COMPUTER.id], false);
    expect(result.code).toBe(0);
    expect(rawControls(result.out)).toEqual([]);
    expect(result.out.split('\n').slice(0, 2)).toEqual([
      `key ${SSH_KEY.fingerprint} (k\\u001b[31mred\\u202e) registered`,
      'SSH is on for box\\u001b]52;c;aGk=\\u0007\\u001b[2K\\u000dfake\\u202e',
    ]);
  });

  it("ssh --setup's refusal escapes the platform's error, line feed included", async () => {
    const { h } = await sshHarness(SSH_ACCESS, {
      ...SSH_ACCESS,
      error: 'no\nmandala: SSH is on',
    });
    const result = await h.run(['ssh', '--setup', COMPUTER.id], false);
    expect(result.code).not.toBe(0);
    expect(result.err).toBe(
      "mandala: the computer's host refused the SSH setting: no\\u000amandala: SSH is on\n",
    );
  });

  it("escapes a record's strings in the JSON printed for a person, which still parses to them", async () => {
    const named = { ...COMPUTER, name: 'demo\u202eexe.\u0085' };
    const respond: Responder = (call) =>
      call.method === 'GET' && call.path === `/computers/${COMPUTER.id}`
        ? json(named)
        : anyRoute(call);
    const result = await harness(respond).run(['computers', 'get', COMPUTER.id], false);
    expect(result.code).toBe(0);
    expect(rawControls(result.out)).toEqual([]);
    expect(result.out).toContain('demo\\u202eexe.\\u0085');
    expect(JSON.parse(result.out).name).toBe(named.name);
    const exact = await harness(respond).run(['computers', 'get', COMPUTER.id]);
    expect(exact.out).toContain(named.name);
    expect(exact.frames[0].data.name).toBe(named.name);
  });
});

describe('background exec follow-up: exec-poll and exec-kill (OPL-5524)', () => {
  const b64 = (text: string) => Buffer.from(text).toString('base64');
  const handle = (fields: Record<string, unknown>) => ({
    pid: 42,
    running: false,
    stdout_b64: '',
    stderr_b64: '',
    ...fields,
  });

  it('polls the pid, prints what is new, and exits with the finished status', async () => {
    const h = harness((call) =>
      /\/exec\/42$/.test(call.path)
        ? json(handle({ exit_code: 3, stdout_b64: b64('out\n'), stderr_b64: b64('err\n') }))
        : anyRoute(call),
    );
    const result = await h.run(['computers', 'exec-poll', COMPUTER.name, '42']);
    expect(h.rec.routes()).toEqual([
      ['GET', 'computers'],
      ['GET', `computers/${COMPUTER.name}`],
      ['GET', `computers/${COMPUTER.id}/exec/42`],
    ]);
    expect(result.code).toBe(3);
    expect(result.frames[0]).toMatchObject({
      command: 'computers exec-poll',
      ok: false,
      exit_code: 3,
      data: {
        pid: 42,
        running: false,
        exit_code: 3,
        stdout_base64: b64('out\n'),
        stderr_base64: b64('err\n'),
        stdout_text: 'out\n',
        stderr_text: 'err\n',
      },
    });
    expect(result.frames[0].data).not.toHaveProperty('raw');
  });

  it('exits 0 while the command runs, and says so for a person', async () => {
    const h = harness((call) =>
      /\/exec\/42$/.test(call.path)
        ? json(handle({ running: true, stdout_b64: b64('so far\n') }))
        : anyRoute(call),
    );
    const result = await h.run(['computers', 'exec-poll', COMPUTER.id, '42'], false);
    expect(result.code).toBe(0);
    expect(result.out).toBe('so far\n');
    expect(result.err).toContain('pid 42 is still running');
  });

  it.each([
    [{ exit_code: -1 }, 1, 'exit status is unknown'],
    [{ exit_code: 0 }, 0, 'has finished, with status 0'],
  ])('maps a finished poll %j to exit %i', async (fields, code, note) => {
    const h = harness((call) =>
      /\/exec\/42$/.test(call.path) ? json(handle(fields)) : anyRoute(call),
    );
    const result = await h.run(['computers', 'exec-poll', COMPUTER.id, '42'], false);
    expect(result.code).toBe(code);
    expect(result.err).toContain(note);
  });

  it('says when the output cannot be read, for a person and in JSON', async () => {
    const recovered = handle({ exit_code: 0, output_unavailable: 'daemon_restarted' });
    const respond = (call: Parameters<typeof anyRoute>[0]) =>
      /\/exec\/42$/.test(call.path) ? json(recovered) : anyRoute(call);
    const person = await harness(respond).run(['computers', 'exec-poll', COMPUTER.id, '42'], false);
    expect(person.code).toBe(0);
    expect(person.out).toBe('');
    expect(person.err).toContain('output of pid 42 cannot be read (daemon_restarted)');
    const machine = await harness(respond).run(['computers', 'exec-poll', COMPUTER.id, '42']);
    expect(machine.frames[0].data).toMatchObject({
      output_unavailable: 'daemon_restarted',
      stdout_text: '',
    });
    const quiet = await harness((call) =>
      /\/exec\/42$/.test(call.path) ? json(handle({ exit_code: 0 })) : anyRoute(call),
    ).run(['computers', 'exec-poll', COMPUTER.id, '42'], false);
    expect(quiet.err).not.toContain('cannot be read');
  });

  it('carries the command line and whether it was cut in JSON', async () => {
    const respond = (body: Record<string, unknown>) => (call: Parameters<typeof anyRoute>[0]) =>
      /\/exec\/42$/.test(call.path) ? json(handle(body)) : anyRoute(call);
    const cut = await harness(
      respond({ exit_code: 0, command: 'make all', command_truncated: true }),
    ).run(['computers', 'exec-poll', COMPUTER.id, '42']);
    expect(cut.frames[0].data).toMatchObject({ command: 'make all', command_truncated: true });
    const whole = await harness(respond({ exit_code: 0, command: 'make all' })).run([
      'computers',
      'exec-poll',
      COMPUTER.id,
      '42',
    ]);
    expect(whole.frames[0].data).toMatchObject({ command: 'make all', command_truncated: false });
  });

  it('reads on while more output waits, and joins it', async () => {
    let polls = 0;
    const h = harness((call) => {
      if (!/\/exec\/42$/.test(call.path)) return anyRoute(call);
      polls++;
      return json(
        polls === 1
          ? handle({ running: false, exit_code: 0, more: true, stdout_b64: b64('one ') })
          : handle({ running: false, exit_code: 0, stdout_b64: b64('two') }),
      );
    });
    const result = await h.run(['computers', 'exec-poll', COMPUTER.id, '42']);
    expect(polls).toBe(2);
    expect(result.frames[0].data).toMatchObject({ stdout_text: 'one two', more: false });
  });

  // The poll is a consuming cursor: a chunk one read handed over is not given
  // out again, so a later read's failure must not drop it.
  const failsSecondPoll =
    (second: () => Response | Promise<Response>): Responder =>
    (call) => {
      if (!/\/exec\/42$/.test(call.path)) return anyRoute(call);
      pollCalls++;
      return pollCalls === 1
        ? json(
            handle({
              running: true,
              more: true,
              stdout_b64: b64('CONSUMED'),
              stderr_b64: b64('E1'),
            }),
          )
        : second();
    };
  let pollCalls = 0;
  beforeEach(() => {
    pollCalls = 0;
  });

  it('prints what was read when a later poll in the drain fails, and exits 1', async () => {
    const h = harness(failsSecondPoll(() => json({ error: 'bad poll' }, { status: 400 })));
    const result = await h.run(['computers', 'exec-poll', COMPUTER.id, '42'], false);
    expect(pollCalls).toBe(2);
    expect(result.code).toBe(1);
    expect(result.out).toBe('CONSUMED');
    expect(result.err).toContain('E1');
    expect(result.err).toContain('a later read failed');
    expect(result.err).toContain('run computers exec-poll again');
  });

  it('keeps what was read in the JSON frame when a later poll fails, with more and drain_error', async () => {
    const h = harness(failsSecondPoll(() => json({ error: 'bad poll' }, { status: 400 })));
    const result = await h.run(['computers', 'exec-poll', COMPUTER.id, '42']);
    expect(pollCalls).toBe(2);
    expect(result.code).toBe(1);
    expect(result.frames[0]).toMatchObject({
      command: 'computers exec-poll',
      ok: false,
      exit_code: 1,
      data: {
        pid: 42,
        running: true,
        more: true,
        stdout_text: 'CONSUMED',
        stderr_text: 'E1',
        stdout_base64: b64('CONSUMED'),
        drain_error: { status: 400 },
      },
    });
  });

  it('keeps what was read when the drain is cancelled after the first read, and exits 130', async () => {
    const h = harness(
      failsSecondPoll(() => {
        process.emit('SIGINT');
        throw new DOMException('The operation was aborted.', 'AbortError');
      }),
    );
    const result = await h.run(['computers', 'exec-poll', COMPUTER.id, '42']);
    expect(pollCalls).toBe(2);
    expect(result.code).toBe(130);
    expect(result.frames[0]).toMatchObject({
      ok: false,
      exit_code: 130,
      data: { more: true, stdout_text: 'CONSUMED', drain_error: { code: 'cancelled' } },
    });
  });

  it('still fails with the error when the first poll fails, since nothing was read', async () => {
    const h = harness((call) =>
      /\/exec\/42$/.test(call.path) ? json({ error: 'bad poll' }, { status: 400 }) : anyRoute(call),
    );
    const result = await h.run(['computers', 'exec-poll', COMPUTER.id, '42']);
    expect(result.code).toBe(1);
    expect(result.frames[0]).toMatchObject({ ok: false, error: { status: 400 } });
    expect(result.frames[0]).not.toHaveProperty('data');
  });

  it('kills the pid with DELETE and exits 0', async () => {
    const h = harness((call) =>
      /\/exec\/42$/.test(call.path)
        ? json(handle({ killed: true, exit_code: -1, stdout_b64: b64('last words') }))
        : anyRoute(call),
    );
    const result = await h.run(['computers', 'exec-kill', COMPUTER.id, '42'], false);
    expect(h.rec.last()).toMatchObject({
      method: 'DELETE',
      path: `/computers/${COMPUTER.id}/exec/42`,
    });
    expect(result.code).toBe(0);
    expect(result.out).toBe('last words');
    expect(result.err).toContain('pid 42 was killed');
  });

  it.each(['0', '-3', 'abc', '4.2'])('refuses pid %s before any request', async (pid) => {
    const h = harness();
    const result = await h.run(['computers', 'exec-poll', COMPUTER.id, '--', pid], false);
    expect(result.code).toBe(1);
    expect(result.err).toContain('<pid> must be the positive whole number');
    expect(h.rec.calls).toEqual([]);
  });
});

describe('computers move workspace mode', () => {
  it.each([WORKSPACE.id, 'unassigned'])(
    'moves explicitly to %s and prints the updated computer',
    async (destination) => {
      const workspaceId = destination === 'unassigned' ? null : destination;
      const h = harness((call) =>
        call.method === 'PUT' && call.path.endsWith('/workspace')
          ? json({ computer: { ...COMPUTER, workspace_id: workspaceId } })
          : anyRoute(call),
      );
      const result = await h.run(['computers', 'move', COMPUTER.name, '--workspace', destination]);
      expect(result.code).toBe(0);
      expect(result.frames[0].data).toMatchObject({ id: COMPUTER.id, workspace_id: workspaceId });
      expect(result.frames[0].data).not.toHaveProperty('vnc');
      expect(h.rec.calls.filter((c) => c.method !== 'GET')).toHaveLength(1);
      expect(h.rec.last()).toMatchObject({
        method: 'PUT',
        path: `/computers/${COMPUTER.id}/workspace`,
        body: { workspace_id: workspaceId },
      });
      expect(h.rec.last().headers).not.toHaveProperty('Idempotency-Key');
      expect(h.rec.calls.some((c) => c.path === '/moves' || c.path.startsWith('/workspaces'))).toBe(
        false,
      );
    },
  );

  it.each(['ram-mb', 'cpu', 'disk-gb', 'wait', 'timeout-ms', 'poll-ms', 'idempotency-key'])(
    'refuses workspace mode mixed with --%s before any request',
    async (flag) => {
      const h = harness();
      const result = await h.run([
        'computers',
        'move',
        COMPUTER.name,
        '--workspace',
        WORKSPACE.id,
        `--${flag}`,
        ...(flag === 'wait' ? [] : [flag === 'idempotency-key' ? 'move-key' : '2']),
      ]);
      expect(result.code).toBe(2);
      expect(result.frames[0].error.message).toContain(`conflicts with --${flag}`);
      expect(h.rec.calls).toEqual([]);
    },
  );

  it.each(['customers', 'wsp-0123456789AB', 'wsp-0123456789ab ', 'null'])(
    'refuses invalid destination %s before resolving a computer',
    async (destination) => {
      const h = harness();
      const result = await h.run(['computers', 'move', COMPUTER.name, '--workspace', destination]);
      expect(result.code).toBe(1);
      expect(h.rec.calls).toEqual([]);
    },
  );

  it('never reads saved defaults to select a mutation destination', async () => {
    const home = await tempDir();
    fs.mkdirSync(join(home, '.mandala'), { mode: 0o700 });
    const fixture = JSON.parse(
      await readFile(new URL('./fixtures/credentials-v1.json', import.meta.url), 'utf8'),
    );
    fs.writeFileSync(
      join(home, '.mandala', 'credentials.json'),
      JSON.stringify(fixture.base_document),
      { mode: 0o600 },
    );
    // An unreadable default must neither supply a destination nor obstruct an explicit one.
    fs.writeFileSync(join(home, '.mandala', 'defaults.json'), 'not JSON', { mode: 0o600 });
    const lookup = vi.spyOn(os, 'homedir').mockReturnValue(home);
    try {
      const h = harness(anyRoute, undefined, { MANDALA_API_KEY: undefined });
      const bare = await h.run(['computers', 'move', COMPUTER.id, '--profile', 'Work']);
      expect(bare.code).toBe(2);
      expect(h.rec.calls).toEqual([]);
      const explicit = harness(
        (call) =>
          call.path.endsWith('/workspace')
            ? json({ computer: { ...COMPUTER, workspace_id: WORKSPACE.id } })
            : anyRoute(call),
        undefined,
        { MANDALA_API_KEY: undefined },
      );
      const moved = await explicit.run([
        'computers',
        'move',
        COMPUTER.id,
        '--workspace',
        WORKSPACE.id,
        '--profile',
        'Work',
      ]);
      expect(moved.code).toBe(0);
      expect(explicit.rec.last().body).toEqual({ workspace_id: WORKSPACE.id });
      const host = harness(anyRoute, undefined, { MANDALA_API_KEY: undefined });
      expect(
        (
          await host.run([
            'computers',
            'move',
            COMPUTER.id,
            '--ram-mb',
            '26000',
            '--profile',
            'Work',
          ])
        ).code,
      ).toBe(0);
      expect(host.rec.last().path).toBe(`/computers/${COMPUTER.id}/move`);
    } finally {
      lookup.mockRestore();
    }
  });

  it.each([false, true])(
    'preserves workspace refusals without cleanup (json=%s)',
    async (jsonMode) => {
      const body = { error: 'workspace move needs attention', reason: 'move_uncertain' };
      const h = harness((call) =>
        call.path.endsWith('/workspace') ? json(body, { status: 503 }) : anyRoute(call),
      );
      const result = await h.run(
        ['computers', 'move', COMPUTER.id, '--workspace', WORKSPACE.id],
        jsonMode,
      );
      expect(result.code).toBe(1);
      if (jsonMode)
        expect(result.frames[0].error).toMatchObject({ status: 503, reason: body.reason });
      else expect(result.err).toContain(body.error);
      expect(h.rec.calls.filter((c) => c.method !== 'GET').map((c) => c.path)).toEqual([
        `/computers/${COMPUTER.id}/workspace`,
      ]);
    },
  );
});

describe('computers move and moves list (OPL-5524)', () => {
  it('moves by id with the sizing flags and prints the move', async () => {
    const h = harness();
    const result = await h.run([
      'computers',
      'move',
      COMPUTER.name,
      '--ram-mb',
      '26000',
      '--cpu',
      '2',
      '--idempotency-key',
      'move-1',
    ]);
    expect(h.rec.last()).toMatchObject({
      method: 'POST',
      path: `/computers/${COMPUTER.id}/move`,
      body: { ram_mb: 26000, cpu: 2 },
    });
    expect(h.rec.last().headers['Idempotency-Key']).toBe('move-1');
    expect(result.code).toBe(0);
    expect(result.frames[0].data).toEqual({
      computer_id: 'vm-1',
      state: 'moving',
      detail: '',
      live: true,
      cpu: 2,
      ram_mb: 26000,
      started_at: MOVE_STARTED.started_at,
    });
  });

  it('waits for the move with --wait and exits 0 when it is done', async () => {
    const h = harness();
    const result = await h.run(['computers', 'move', COMPUTER.id, '--ram-mb', '26000', '--wait']);
    expect(h.rec.routes().slice(-2)).toEqual([
      ['POST', `computers/${COMPUTER.id}/move`],
      ['GET', 'moves'],
    ]);
    expect(result.code).toBe(0);
    expect(result.frames[0].data).toMatchObject({ state: 'done', live: false });
  });

  it.each([
    ['moved', 'OLD size'],
    ['failed', 'untouched'],
  ])('exits 1 and says why when a waited move ends %s', async (state, note) => {
    const h = harness((call) =>
      call.path === '/moves' ? json({ moves: [{ ...MOVE_DONE, state }] }) : anyRoute(call),
    );
    const result = await h.run(
      ['computers', 'move', COMPUTER.id, '--ram-mb', '26000', '--wait'],
      false,
    );
    expect(result.code).toBe(1);
    expect(result.out).toContain(`"state": "${state}"`);
    expect(result.err).toContain(note);
  });

  it('needs --ram-mb, and --timeout-ms only with --wait, before any request', async () => {
    const h = harness();
    const bare = await h.run(['computers', 'move', COMPUTER.id, '--cpu', '4']);
    expect(bare.code).toBe(2);
    expect(bare.frames[0].error.message).toContain('requires --ram-mb');
    const h2 = harness();
    const early = await h2.run([
      'computers',
      'move',
      COMPUTER.id,
      '--ram-mb',
      '26000',
      '--timeout-ms',
      '5000',
    ]);
    expect(early.frames[0].error.message).toContain('go with --wait');
    expect([...h.rec.calls, ...h2.rec.calls]).toEqual([]);
  });

  it('names the move command when a resize is refused for a move', async () => {
    const h = harness((call) =>
      call.method === 'PATCH'
        ? json(
            {
              error: 'this host cannot run 32768 MiB; POST /computers/vm-1/move to move it',
              move: { required: true, possible: true },
            },
            { status: 409 },
          )
        : anyRoute(call),
    );
    const human = await h.run(
      ['computers', 'resize', COMPUTER.name, '--ram-mb', '32768', '--cpu', '4'],
      false,
    );
    expect(human.code).toBe(1);
    expect(human.err).toContain(
      `mandala computers move ${COMPUTER.id} --ram-mb 32768 --cpu 4 --wait`,
    );
    const h2 = harness((call) =>
      call.method === 'PATCH'
        ? json({ error: 'no', move: { required: true, possible: false } }, { status: 409 })
        : anyRoute(call),
    );
    const nowhere = await h2.run(['computers', 'resize', COMPUTER.id, '--ram-mb', '32768'], false);
    expect(nowhere.err).not.toContain('computers move');
  });

  it("lists the account's moves, or one computer's by name", async () => {
    const other = { ...MOVE_DONE, computer_id: 'vm-2' };
    const h = harness((call) =>
      call.path === '/moves' ? json({ moves: [MOVE_DONE, other] }) : anyRoute(call),
    );
    const all = await h.run(['moves', 'list']);
    expect(all.frames[0].data.moves.map((m: { computer_id: string }) => m.computer_id)).toEqual([
      'vm-1',
      'vm-2',
    ]);
    const h2 = harness((call) =>
      call.path === '/moves' ? json({ moves: [MOVE_DONE, other] }) : anyRoute(call),
    );
    const one = await h2.run(['moves', 'list', '--computer', COMPUTER.name]);
    expect(h2.rec.routes().at(-1)).toEqual(['GET', 'moves']);
    expect(one.frames[0].data).toEqual({
      moves: [
        {
          computer_id: 'vm-1',
          state: 'done',
          detail: '',
          live: false,
          cpu: 2,
          ram_mb: 26000,
          started_at: MOVE_DONE.started_at,
          finished_at: MOVE_DONE.finished_at,
        },
      ],
    });
  });

  // OPL-5976: a deleted computer's id fell through its 404 to a live computer
  // NAMED like it, and that computer's move came back, as snapshots list did.
  it('takes an id-shaped --computer as that id, never as a name', async () => {
    const deletedId = 'vm-0123456789ab';
    const impostor = { ...COMPUTER, id: 'vm-bbbbbbbbbbbb', name: deletedId };
    const theirs = { ...MOVE_DONE, computer_id: impostor.id };
    const mine = { ...MOVE_DONE, computer_id: deletedId };
    const h = harness((call) =>
      call.path === '/computers'
        ? json([impostor])
        : call.path === `/computers/${deletedId}`
          ? json({ error: 'no such computer' }, { status: 404 })
          : call.path === '/moves'
            ? json({ moves: [theirs, mine] })
            : anyRoute(call),
    );
    const result = await h.run(['moves', 'list', '--computer', deletedId]);
    expect(result.code).toBe(0);
    expect(result.frames[0].data.moves.map((m: { computer_id: string }) => m.computer_id)).toEqual([
      deletedId,
    ]);
    expect(h.rec.routes()).toEqual([['GET', 'moves']]);
  });
});

describe('operations list --computer (OPL-5976)', () => {
  it('takes an id-shaped --computer as that id, never as a name', async () => {
    const deletedId = 'vm-0123456789ab';
    const impostor = { ...COMPUTER, id: 'vm-bbbbbbbbbbbb', name: deletedId };
    const h = harness((call) =>
      call.path === '/computers'
        ? json([impostor])
        : call.path === `/computers/${deletedId}`
          ? json({ error: 'no such computer' }, { status: 404 })
          : json({ operations: [{ ...OPERATION, computer_id: deletedId }], next_cursor: null }),
    );
    const result = await h.run(['operations', 'list', '--computer', deletedId]);
    expect(result.code).toBe(0);
    expect(h.rec.routes()).toEqual([['GET', 'operations']]);
    expect(h.rec.last().query).toEqual({ computer_id: deletedId });
    expect(result.err).toBe('');
  });

  it('still resolves a name, and keeps one that names nothing as an id', async () => {
    const h = harness((call) =>
      call.path === '/operations' ? json({ operations: [], next_cursor: null }) : anyRoute(call),
    );
    expect((await h.run(['operations', 'list', '--computer', COMPUTER.name])).code).toBe(0);
    expect(h.rec.last().query).toEqual({ computer_id: COMPUTER.id });
    const g = harness((call) =>
      call.path === '/computers/vm-gone'
        ? json({ error: 'no such computer' }, { status: 404 })
        : call.path === '/operations'
          ? json({ operations: [], next_cursor: null })
          : anyRoute(call),
    );
    const gone = await g.run(['operations', 'list', '--computer', 'vm-gone']);
    expect(g.rec.last().query).toEqual({ computer_id: 'vm-gone' });
    expect(gone.err).toContain('listing the operations recorded under the id vm-gone');
  });
});

describe('computers idle-suspend (OPL-5524)', () => {
  it.each([
    ['30', 30],
    ['off', 0],
    ['default', null],
  ])('sends %s as idle_suspend_min %j', async (typed, sent) => {
    const h = harness();
    const result = await h.run(['computers', 'idle-suspend', COMPUTER.name, typed]);
    expect(result.code).toBe(0);
    expect(h.rec.last()).toMatchObject({ method: 'PATCH', path: `/computers/${COMPUTER.id}` });
    expect(h.rec.last().body).toEqual({ idle_suspend_min: sent });
    expect(result.frames[0].data.id).toBe(COMPUTER.id);
  });

  it.each(['soon', '-5', '1.5'])('refuses %s before any request', async (typed) => {
    const h = harness();
    const result = await h.run(['computers', 'idle-suspend', COMPUTER.id, '--', typed], false);
    expect(result.code).toBe(1);
    expect(result.err).toContain('<minutes> must be a whole number of minutes');
    expect(h.rec.calls).toEqual([]);
  });
});

describe('computer end times', () => {
  it.each([
    ['8', { ends_in_hours: 8 }],
    ['0.5', { ends_in_hours: 0.5 }],
    ['2030-01-01T00:00:00Z', { ends_at: '2030-01-01T00:00:00Z' }],
    ['clear', { ends_at: null }],
  ])('computers end-time sends %s as %j', async (typed, sent) => {
    const h = harness();
    const result = await h.run(['computers', 'end-time', COMPUTER.name, typed]);
    expect(result.code).toBe(0);
    expect(h.rec.last()).toMatchObject({ method: 'PATCH', path: `/computers/${COMPUTER.id}` });
    expect(h.rec.last().body).toEqual(sent);
  });

  it.each(['soon', '-5', '0', 'tomorrow 9am'])(
    'computers end-time refuses %s before any request',
    async (typed) => {
      const h = harness();
      const result = await h.run(['computers', 'end-time', COMPUTER.id, '--', typed], false);
      expect(result.code).toBe(1);
      expect(result.err).toMatch(/<when> must be|more than 0/);
      expect(h.rec.calls).toEqual([]);
    },
  );

  it('computers create sends --ends-in and --ends-at', async () => {
    const h = harness();
    await h.run(['computers', 'create', '--size', 'small', '--ends-in', '1.5']);
    const create = h.rec.calls.find((c) => c.method === 'POST' && c.path === '/computers');
    expect(create?.body).toMatchObject({ ends_in_hours: 1.5 });
    const g = harness();
    await g.run(['computers', 'create', '--size', 'small', '--ends-at', '2030-01-01T00:00:00Z']);
    const at = g.rec.calls.find((c) => c.method === 'POST' && c.path === '/computers');
    expect(at?.body).toMatchObject({ ends_at: '2030-01-01T00:00:00Z' });
  });

  it('computers create refuses --ends-in beside --ends-at before any request', async () => {
    const h = harness();
    const result = await h.run(
      ['computers', 'create', '--ends-in', '1', '--ends-at', '2030-01-01T00:00:00Z'],
      false,
    );
    expect(result.code).not.toBe(0);
    expect(h.rec.calls).toEqual([]);
  });
});

describe('secrets get (OPL-5524)', () => {
  it('finds a secret by name and reads its metadata by id', async () => {
    const h = harness();
    const result = await h.run(['secrets', 'get', 'openai_api_key']);
    expect(h.rec.routes()).toEqual([
      ['GET', 'secrets'],
      ['GET', `secrets/${SECRET.id}`],
    ]);
    expect(result.code).toBe(0);
    expect(result.frames[0].data).toEqual(SECRET);
  });

  it('reads an id as typed, in the workspace given', async () => {
    const other = 'csec-00000000000000aa';
    const h = harness();
    await h.run(['secrets', 'get', other, '--workspace', 'wsp-0123456789ab']);
    expect(h.rec.last()).toMatchObject({
      path: `/secrets/${other}`,
      query: { workspace_id: 'wsp-0123456789ab' },
    });
  });

  it('prints one line for a person, with no value', async () => {
    const h = harness();
    const result = await h.run(['secrets', 'get', SECRET.id], false);
    expect(result.out).toBe(
      `${SECRET.id}  ${SECRET.name}  ${SECRET.revision_id}  account-wide  created ${SECRET.created_at}  updated ${SECRET.updated_at}  never delivered\n`,
    );
  });

  it('refuses a name the scope does not hold without reading any id', async () => {
    const h = harness();
    const result = await h.run(['secrets', 'get', 'NOPE']);
    expect(result.code).toBe(1);
    expect(result.frames[0].error).toMatchObject({ code: 'not_found' });
    expect(h.rec.routes()).toEqual([['GET', 'secrets']]);
  });
});

describe('--idempotency-key on keyed commands (OPL-5524)', () => {
  const deleted: Responder = (call) =>
    call.method === 'DELETE' ? json({ ok: true, snapshots_deleted: 0 }) : anyRoute(call);
  it.each([
    [['computers', 'create', '--size', 'small'], 'POST', 'computers'],
    [['computers', 'start', COMPUTER.id], 'POST', `computers/${COMPUTER.id}/start`],
    [['computers', 'stop', COMPUTER.id], 'POST', `computers/${COMPUTER.id}/stop`],
    [['computers', 'suspend', COMPUTER.id], 'POST', `computers/${COMPUTER.id}/suspend`],
    [['computers', 'restart', COMPUTER.id], 'POST', `computers/${COMPUTER.id}/restart`],
    [['computers', 'clone', COMPUTER.id], 'POST', `computers/${COMPUTER.id}/clone`],
    [['computers', 'delete', COMPUTER.id], 'DELETE', `computers/${COMPUTER.id}`, deleted],
    [['computers', 'resize', COMPUTER.id, '--cpu', '4'], 'PATCH', `computers/${COMPUTER.id}`],
    [['computers', 'rename', COMPUTER.id, 'next'], 'PATCH', `computers/${COMPUTER.id}`],
    [['computers', 'idle-suspend', COMPUTER.id, '30'], 'PATCH', `computers/${COMPUTER.id}`],
    [['computers', 'end-time', COMPUTER.id, '8'], 'PATCH', `computers/${COMPUTER.id}`],
    [['snapshots', 'restore', SNAPSHOT.id], 'POST', `snapshots/${SNAPSHOT.id}/restore`],
    [['snapshots', 'clone', SNAPSHOT.id], 'POST', `snapshots/${SNAPSHOT.id}/clone`],
  ] as [string[], string, string, Responder?][])(
    '%j sends the key it is given',
    async (args, method, route, respond) => {
      const h = harness(respond);
      const result = await h.run([...args, '--idempotency-key', 'retry-7']);
      expect(result.code).toBe(0);
      const sent = h.rec.calls.find(
        (c) => c.method === method && c.path === `/${route}` && c.headers['Idempotency-Key'],
      );
      expect(sent?.headers['Idempotency-Key']).toBe('retry-7');
    },
  );

  it('refuses a key the platform would, before any request', async () => {
    const h = harness();
    const result = await h.run(['computers', 'start', COMPUTER.id, '--idempotency-key', 'a b']);
    expect(result.code).toBe(1);
    expect(result.frames[0].error).toMatchObject({
      code: 'invalid_arguments',
      message: expect.stringContaining('printable ASCII other than a space'),
    });
    expect(h.rec.calls).toEqual([]);
  });

  it('refuses it on a command that sends no key, naming the ones that do', async () => {
    const h = harness();
    const result = await h.run(['computers', 'get', COMPUTER.id, '--idempotency-key', 'k']);
    expect(result.code).toBe(2);
    expect(result.frames[0].error.message).toContain(
      'mandala computers get sends no Idempotency-Key',
    );
    expect(result.frames[0].error.message).toContain('computers start');
    expect(h.rec.calls).toEqual([]);
  });

  it('keeps operations list --idempotency-key a filter', async () => {
    const h = harness();
    await h.run(['operations', 'list', '--idempotency-key', 'k-9']);
    expect(h.rec.last().query).toMatchObject({ idempotency_key: 'k-9' });
    expect(h.rec.last().headers['Idempotency-Key']).toBeUndefined();
  });

  it('tells a person to resend a lost keyed call under its key', async () => {
    const h = harness((call) =>
      call.method === 'POST' && call.path.endsWith('/start')
        ? json({ error: 'upstream failed' }, { status: 502 })
        : anyRoute(call),
    );
    const result = await h.run(
      ['computers', 'start', COMPUTER.id, '--idempotency-key', 'retry-8'],
      false,
    );
    expect(result.code).toBe(1);
    expect(result.err).toContain(
      'send the same command again with --idempotency-key retry-8, which the platform does not carry out twice',
    );
  });
});

describe('exec --retain-output, files --no-wake, secrets --keep-revision, wait --until desktop (OPL-5524)', () => {
  it('asks for retained output and names the result', async () => {
    const id = `res_${'a'.repeat(32)}`;
    const h = harness((call) =>
      call.path.endsWith('/exec')
        ? json({ ...EXEC_OK, out_truncated: false, err_truncated: false, result_id: id })
        : anyRoute(call),
    );
    const result = await h.run(
      ['computers', 'exec', COMPUTER.id, '-c', 'make', '--retain-output'],
      false,
    );
    expect(h.rec.last().body).toEqual({ command: 'make', timeout_s: 30, retain_output: true });
    expect(result.code).toBe(0);
    expect(result.err).toContain(`output is retained as result ${id}`);
  });

  it('refuses --retain-output with --background', async () => {
    const h = harness();
    const result = await h.run([
      'computers',
      'exec',
      COMPUTER.id,
      '-c',
      'make',
      '--background',
      '--retain-output',
    ]);
    expect(result.code).toBe(2);
    expect(result.frames[0].error.message).toMatch(/conflicts with/);
    expect(h.rec.calls).toEqual([]);
  });

  it('sends no_wake on files upload and download with --no-wake', async () => {
    const path = join(await tempDir(), 'upload.bin');
    await writeFile(path, Uint8Array.from([1]));
    const up = harness((call) =>
      call.path === '/computers' ? json([COMPUTER]) : json({ bytes: 1 }),
    );
    await up.run(['files', 'upload', '--no-wake', COMPUTER.id, path, '/tmp/x.bin']);
    expect(up.rec.last().query).toEqual({ path: '/tmp/x.bin', no_wake: '1' });
    const dir = await tempDir();
    const down = harness(guestFile(Uint8Array.from([5])));
    await down.run(['files', 'download', '--no-wake', COMPUTER.id, '/tmp/in.bin', dir]);
    const reads = down.rec.calls.filter((c) => c.path.endsWith('/files'));
    expect(reads.length).toBeGreaterThan(0);
    for (const read of reads) expect(read.query).toMatchObject({ no_wake: '1' });
    const plain = harness(guestFile(Uint8Array.from([5])));
    await plain.run(['files', 'download', COMPUTER.id, '/tmp/in.bin', dir]);
    for (const read of plain.rec.calls.filter((c) => c.path.endsWith('/files')))
      expect(read.query).not.toHaveProperty('no_wake');
  });

  it('keeps the revisions a computer holds with --keep-revision, and sends the version read', async () => {
    const held = SECRET_BINDINGS.secrets[0]!;
    const h = harness();
    const result = await h.run([
      'computers',
      'secrets',
      'set',
      COMPUTER.id,
      '--secret',
      SECRET.name,
      '--as',
      'API_TOKEN',
      '--keep-revision',
    ]);
    expect(result.code).toBe(0);
    expect(h.rec.routes().slice(-2)).toEqual([
      ['GET', `computers/${COMPUTER.id}/secrets`],
      ['PUT', `computers/${COMPUTER.id}/secrets`],
    ]);
    expect(h.rec.last().body).toEqual({
      secrets: [{ secret_id: SECRET.id, env: 'API_TOKEN', revision_id: held.revision_id }],
      version: SECRET_BINDINGS.version,
    });
    const plain = harness();
    await plain.run([
      'computers',
      'secrets',
      'set',
      COMPUTER.id,
      '--secret',
      SECRET.name,
      '--as',
      'API_TOKEN',
    ]);
    expect(plain.rec.last().body).toEqual({
      secrets: [{ secret_id: SECRET.id, env: 'API_TOKEN' }],
    });
  });

  it('waits for the desktop session with --until desktop', async () => {
    const h = harness();
    const result = await h.run(['computers', 'wait', COMPUTER.id, '--until', 'desktop']);
    expect(result.code).toBe(0);
    expect(h.rec.last()).toMatchObject({
      method: 'POST',
      path: `/computers/${COMPUTER.id}/exec`,
      body: { command: 'true', session: 'desktop' },
    });
  });
});

// OPL-6261: the runway in words keeps the last hour readable.
describe('runwayWords', () => {
  it.each([
    [1, 'under a minute'],
    [59, 'under a minute'],
    [600, 'about 10 min'],
    [3599, 'about 59 min'],
    [3600, 'about 1 h'],
    [272_189, 'about 75 h'],
  ])('%i seconds is %s', (seconds, words) => expect(runwayWords(seconds)).toBe(words));
});
