/**
 * `mandala agent schedules` and `mandala computers guest-token`: the
 * command-line side of agent schedules and guest token settings, which the
 * SDK has as `client.agentSchedules` and `Computer.guestTokenSetting()`.
 */

import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import { manifest } from '../src/cli-manifest.js';
import { help } from '../src/cli-options.js';
import type { CliIO } from '../src/cli-runtime.js';
import { Client } from '../src/index.js';
import {
  AGENT_SCHEDULE,
  anyRoute,
  BASE,
  COMPUTER,
  GUEST_TOKEN_SETTING,
  json,
  type Responder,
  recorder,
} from './harness.js';

function harness(respond: Responder = anyRoute) {
  const rec = recorder(respond);
  const stdout: Uint8Array[] = [];
  const stderr: Uint8Array[] = [];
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
  };
  return {
    rec,
    async run(args: string[], jsonMode = true) {
      const code = await main([...args, ...(jsonMode ? ['--json'] : [])], io);
      const out = Buffer.concat(stdout).toString();
      const err = Buffer.concat(stderr).toString();
      return { code, out, err, frame: jsonMode && out.trim() ? JSON.parse(out) : undefined };
    },
  };
}

/** The computer every route of the harness answers as. */
const ID = COMPUTER.id;
const SCHEDULE = AGENT_SCHEDULE.id;

describe('agent schedules', () => {
  it('creates one on a computer from the prompt and the flags, in the API’s field names', async () => {
    const h = harness();
    const result = await h.run([
      'agent',
      'schedules',
      'create',
      'Check the overnight build',
      '--computer',
      ID,
      '--cron',
      '0 9 * * MON-FRI',
      '--timezone',
      'Europe/London',
      '--max-steps',
      '30',
      '--max-cost-usd',
      '1.5',
      '--name',
      'nightly',
      '--paused',
    ]);
    expect(result.code).toBe(0);
    const post = h.rec.calls.find((c) => c.method === 'POST');
    expect(post?.path).toBe(`/computers/${ID}/agent/schedules`);
    expect(post?.body).toEqual({
      cron: '0 9 * * MON-FRI',
      timezone: 'Europe/London',
      prompt: 'Check the overnight build',
      max_steps: 30,
      max_cost_usd: 1.5,
      name: 'nightly',
      paused: true,
    });
    expect(result.frame.data).toMatchObject({
      id: SCHEDULE,
      computer_id: 'vm-1',
      cron: '0 9 * * *',
    });
    expect(result.frame.data).not.toHaveProperty('raw');
  });

  it('looks a computer up by name, as agent run does', async () => {
    // A name is not an id: its own route is 404, and the listing finds it.
    const h = harness((call) =>
      call.method === 'GET' && call.path === `/computers/${COMPUTER.name}`
        ? json({ error: 'no such computer ID' }, { status: 404 })
        : anyRoute(call),
    );
    const result = await h.run([
      'agent',
      'schedules',
      'create',
      'p',
      '--computer',
      COMPUTER.name,
      '--cron',
      '*/5 * * * *',
    ]);
    expect(result.code).toBe(0);
    expect(h.rec.calls.find((c) => c.method === 'POST')?.path).toBe(
      `/computers/${COMPUTER.id}/agent/schedules`,
    );
  });

  it('needs --computer and --cron before any request', async () => {
    for (const missing of [
      ['agent', 'schedules', 'create', 'p', '--cron', '0 9 * * *'],
      ['agent', 'schedules', 'create', 'p', '--computer', ID],
    ]) {
      const h = harness();
      const result = await h.run(missing);
      expect(result.code).not.toBe(0);
      expect(result.frame.error.code).toMatch(/^(invalid_arguments|usage)$/);
      expect(h.rec.calls).toEqual([]);
    }
  });

  // Codex, round 1 on OPL-7054: a bad --max-steps was sent after a
  // computer lookup, whose failure then hid the real mistake.
  it('refuses a value the SDK refuses before looking up the computer', async () => {
    for (const bad of [
      ['--max-steps', '1.5'],
      ['--max-steps', '0'],
    ]) {
      const h = harness();
      const result = await h.run([
        'agent',
        'schedules',
        'create',
        'p',
        '--computer',
        'some-name',
        '--cron',
        '0 9 * * *',
        ...bad,
      ]);
      expect(result.code).not.toBe(0);
      expect(result.frame.error.code).toBe('invalid_arguments');
      expect(h.rec.calls).toEqual([]);
    }
  });

  it('lists a page, with --computer as a filter and the next page token', async () => {
    const h = harness();
    const result = await h.run(['agent', 'schedules', 'list', '--computer', ID, '--limit', '5']);
    expect(result.code).toBe(0);
    const get = h.rec.calls.find((c) => c.path === '/agent/schedules');
    expect(get?.query).toMatchObject({ computer_id: ID, limit: '5' });
    expect(result.frame.data).toMatchObject({ has_more: false, next_before: null });
    expect(result.frame.data.schedules[0]).toMatchObject({ id: SCHEDULE, paused: false });
  });

  it('prints a table and a schedule for a person', async () => {
    const h = harness();
    const listed = await h.run(['agent', 'schedules', 'list'], false);
    expect(listed.code).toBe(0);
    expect(listed.out).toMatch(/ID\s+STATE\s+COMPUTER\s+CRON/);
    expect(listed.out).toContain(SCHEDULE);
    expect(listed.out).toContain('active');
    const got = await harness().run(['agent', 'schedules', 'get', SCHEDULE], false);
    expect(got.code).toBe(0);
    expect(got.out).toContain(`${SCHEDULE} on vm-1: active`);
    expect(got.out).toContain('cron: 0 9 * * * (UTC)');
    expect(got.out).toContain('thread: none (each fire starts afresh)');
  });

  it('masks a key the prompt carries, as a run’s prompt is masked', async () => {
    const leaky: Responder = (call) =>
      call.path === `/agent/schedules/${SCHEDULE}`
        ? json({ ...AGENT_SCHEDULE, prompt: 'use com_cli_test to log in' })
        : anyRoute(call);
    const h = harness(leaky);
    const result = await h.run(['agent', 'schedules', 'get', SCHEDULE]);
    expect(result.out).not.toContain('com_cli_test');
  });

  it('updates only what is given, and clears the thread and the name on request', async () => {
    const h = harness();
    const result = await h.run([
      'agent',
      'schedules',
      'update',
      SCHEDULE,
      '--cron',
      '30 8 * * *',
      '--prompt',
      'new task',
      '--no-thread',
      '--no-name',
    ]);
    expect(result.code).toBe(0);
    const patch = h.rec.calls.find((c) => c.method === 'PATCH');
    expect(patch?.path).toBe(`/agent/schedules/${SCHEDULE}`);
    expect(patch?.body).toEqual({
      cron: '30 8 * * *',
      prompt: 'new task',
      thread_id: null,
      name: null,
    });
  });

  it('refuses an update with nothing to change, and conflicting flags, before any request', async () => {
    for (const args of [
      ['agent', 'schedules', 'update', SCHEDULE],
      ['agent', 'schedules', 'update', SCHEDULE, '--thread', 'thr_1', '--no-thread'],
      ['agent', 'schedules', 'update', SCHEDULE, '--name', 'x', '--no-name'],
    ]) {
      const h = harness();
      const result = await h.run(args);
      expect(result.code).not.toBe(0);
      expect(result.frame.error.code).toMatch(/^(invalid_arguments|usage)$/);
      expect(h.rec.calls).toEqual([]);
    }
  });

  it('pauses and resumes by changing paused alone', async () => {
    for (const [verb, paused] of [
      ['pause', true],
      ['resume', false],
    ] as const) {
      const h = harness();
      const result = await h.run(['agent', 'schedules', verb, SCHEDULE]);
      expect(result.code).toBe(0);
      expect(h.rec.calls.find((c) => c.method === 'PATCH')?.body).toEqual({ paused });
    }
  });

  it('deletes only with --yes', async () => {
    const refused = harness();
    const no = await refused.run(['agent', 'schedules', 'delete', SCHEDULE]);
    expect(no.code).not.toBe(0);
    expect(no.frame.error).toMatchObject({ code: 'confirmation_required' });
    expect(refused.rec.calls).toEqual([]);
    const h = harness();
    const yes = await h.run(['agent', 'schedules', 'delete', SCHEDULE, '--yes']);
    expect(yes.code).toBe(0);
    expect(h.rec.routes()).toEqual([['DELETE', `agent/schedules/${SCHEDULE}`]]);
    expect(yes.frame.data).toEqual({ id: SCHEDULE, deleted: true });
  });

  it('is in the manifest and the help', () => {
    const paths = manifest().commands.map((c) => c.path.join(' '));
    for (const verb of ['create', 'list', 'get', 'update', 'pause', 'resume', 'delete'])
      expect(paths).toContain(`agent schedules ${verb}`);
    const create = manifest().commands.find((c) => c.path.join(' ') === 'agent schedules create');
    expect(create?.flags.find((f) => f.name === 'cron')).toMatchObject({ required: true });
    expect(help('agent schedules')).toContain('schedules create');
  });
});

describe('computers guest-token', () => {
  it('reads the setting', async () => {
    const h = harness();
    const result = await h.run(['computers', 'guest-token', ID]);
    expect(result.code).toBe(0);
    expect(h.rec.routes()).toContainEqual(['GET', `computers/${ID}/guest-token`]);
    expect(result.frame.data).toEqual(GUEST_TOKEN_SETTING);
  });

  it('turns it off, saying how many tokens that revoked', async () => {
    const h = harness();
    const result = await h.run(['computers', 'guest-token', ID, 'off'], false);
    expect(result.code).toBe(0);
    const put = h.rec.calls.find((c) => c.method === 'PUT');
    expect(put?.path).toBe(`/computers/${ID}/guest-token`);
    expect(put?.body).toEqual({ enabled: false });
    expect(result.out).toContain('guest tokens off');
    expect(result.out).toContain('revoked 2 tokens');
  });

  it('turns it on', async () => {
    const h = harness();
    const result = await h.run(['computers', 'guest-token', ID, 'on']);
    expect(result.code).toBe(0);
    expect(h.rec.calls.find((c) => c.method === 'PUT')?.body).toEqual({ enabled: true });
  });

  it('says how to fetch a token, except on a macOS computer, where none can be', async () => {
    const linux = await harness().run(['computers', 'guest-token', ID], false);
    expect(linux.out).toContain('fetch from inside the computer: GET ');
    expect(linux.out).not.toContain('macOS');
    const mac = { ...COMPUTER, os: 'macos' };
    const respond: Responder = (call) =>
      call.method === 'GET' && call.path === '/computers'
        ? json([mac])
        : call.method === 'GET' && call.path === `/computers/${ID}`
          ? json(mac)
          : anyRoute(call);
    for (const args of [[ID], [ID, 'on']]) {
      const said = await harness(respond).run(['computers', 'guest-token', ...args], false);
      expect(said.code).toBe(0);
      expect(said.out).toContain('no effect on a macOS computer');
      expect(said.out).not.toContain('fetch from inside');
    }
    const asJson = await harness(respond).run(['computers', 'guest-token', ID]);
    expect(asJson.frame.data).toEqual(GUEST_TOKEN_SETTING);
  });

  it('refuses a state other than on or off before any request', async () => {
    const h = harness();
    const result = await h.run(['computers', 'guest-token', ID, 'maybe']);
    expect(result.code).not.toBe(0);
    expect(h.rec.calls).toEqual([]);
  });
});
