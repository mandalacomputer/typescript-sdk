/**
 * `client.operations` (platform OPL-5055): the read, the page, the wait, and
 * the `operationId` every lifecycle answer now carries.
 */

import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { main } from '../src/cli.js';
import type { CliIO } from '../src/cli-runtime.js';
import {
  AcceptedUnconfirmedError,
  Client,
  ConnectionInterruptedError,
  isTransient,
  MandalaError,
  NotFoundError,
  OperationFailedError,
  TimeoutError,
  ValidationError,
  WaitCancelledError,
  WaitFailedError,
} from '../src/index.js';
import {
  anyRoute,
  BASE,
  COMPUTER,
  json,
  MOVE_STARTED,
  OPERATION,
  type Responder,
  recorder,
} from './harness.js';

function sdk(respond: Responder = anyRoute) {
  const rec = recorder(respond);
  return { rec, client: new Client({ apiKey: 'com_test', baseUrl: BASE, fetch: rec.fetch }) };
}

const OP_ID = OPERATION.id;
const RUNNING = { ...OPERATION, state: 'running', finished_at: null };
const FAILED = {
  ...OPERATION,
  kind: 'create',
  state: 'failed',
  error: { code: 'start_failed', message: 'The computer was created and would not start.' },
};

/** Answers each read with the next body in turn, and the last one forever. */
const sequence = (...bodies: unknown[]): Responder => {
  let i = 0;
  return () => json(bodies[Math.min(i++, bodies.length - 1)]);
};

describe('client.operations.get', () => {
  it('reads GET operations/:id and decodes every field', async () => {
    const { rec, client } = sdk();
    const op = await client.operations.get(OP_ID);
    expect(rec.routes()).toEqual([['GET', `operations/${OP_ID}`]]);
    expect(rec.last().query).toEqual({});
    expect(op).toEqual({
      id: OP_ID,
      kind: 'clone',
      computerId: 'vm-2',
      state: 'succeeded',
      error: null,
      // Absent from this answer, as from a platform that predates the field.
      idempotencyKey: null,
      createdAt: OPERATION.created_at,
      updatedAt: OPERATION.updated_at,
      finishedAt: OPERATION.finished_at,
      raw: OPERATION,
    });
  });

  it('keeps a kind and a state it does not know, as the platform says it may add them', async () => {
    const { client } = sdk(() => json({ ...OPERATION, kind: 'delete', state: 'queued' }));
    const op = await client.operations.get(OP_ID);
    expect(op.kind).toBe('delete');
    expect(op.state).toBe('queued');
  });

  it('decodes a failed one with its error, and a restore with no computer', async () => {
    const { client } = sdk(() => json({ ...FAILED, kind: 'restore', computer_id: null }));
    const op = await client.operations.get(OP_ID);
    expect(op.error).toEqual(FAILED.error);
    expect(op.computerId).toBeNull();
  });

  it('refuses an answer a wait could not decide on', async () => {
    for (const bad of [
      { ...OPERATION, id: '' },
      { ...OPERATION, state: 7 },
      { ...OPERATION, kind: undefined },
      { ...OPERATION, error: 'start_failed' },
      { ...OPERATION, error: { code: 'start_failed' } },
      ['not', 'an', 'operation'],
    ]) {
      const { client } = sdk(() => json(bad));
      await expect(client.operations.get(OP_ID)).rejects.toThrow(MandalaError);
    }
  });

  it('refuses an empty id before sending anything', async () => {
    const { rec, client } = sdk();
    await expect(client.operations.get('')).rejects.toThrow(ValidationError);
    expect(rec.calls).toEqual([]);
  });
});

describe('client.operations.list', () => {
  it('sends every parameter in its wire spelling and decodes the page', async () => {
    const { rec, client } = sdk(() =>
      json({ operations: [OPERATION, RUNNING], next_cursor: 'op_00000000000000000000000a' }),
    );
    const page = await client.operations.list({
      computerId: 'vm-1',
      limit: 2,
      cursor: 'op_00000000000000000000000b',
    });
    expect(rec.routes()).toEqual([['GET', 'operations']]);
    expect(rec.last().query).toEqual({
      computer_id: 'vm-1',
      limit: '2',
      cursor: 'op_00000000000000000000000b',
    });
    expect(page.operations.map((o) => o.state)).toEqual(['succeeded', 'running']);
    expect(page.operations[1]?.finishedAt).toBeNull();
    expect(page.nextCursor).toBe('op_00000000000000000000000a');
  });

  it('sends nothing it was not given, and reads a last page as a null cursor', async () => {
    const { rec, client } = sdk();
    const page = await client.operations.list();
    expect(rec.last().query).toEqual({});
    expect(page.nextCursor).toBeNull();
  });

  it('refuses arguments the platform would 400, before sending', async () => {
    const { rec, client } = sdk();
    for (const args of [
      { limit: 0 },
      { limit: 101 },
      { limit: 1.5 },
      { computerId: '' },
      { computerId: ' vm-1' },
      { cursor: '' },
    ]) {
      await expect(client.operations.list(args)).rejects.toThrow(ValidationError);
    }
    expect(rec.calls).toEqual([]);
  });

  it('refuses a page whose cursor could not be walked', async () => {
    for (const next_cursor of [7, '', { id: 'x' }]) {
      const { client } = sdk(() => json({ operations: [], next_cursor }));
      await expect(client.operations.list()).rejects.toThrow(/next_cursor/);
    }
    const { client } = sdk(() => json([OPERATION]));
    await expect(client.operations.list()).rejects.toThrow(/list of operations/);
  });
});

describe('client.operations.wait', () => {
  it('polls through pending and running, and resolves on succeeded', async () => {
    const { rec, client } = sdk(
      sequence({ ...RUNNING, state: 'pending' }, RUNNING, RUNNING, OPERATION),
    );
    const op = await client.operations.wait(OP_ID, { timeoutMs: 5_000, pollMs: 1 });
    expect(op.state).toBe('succeeded');
    expect(rec.calls).toHaveLength(4);
    expect(new Set(rec.routes().map((r) => r[1]))).toEqual(new Set([`operations/${OP_ID}`]));
  });

  it('takes the operation itself as well as its id', async () => {
    const { rec, client } = sdk();
    const op = await client.operations.get(OP_ID);
    await client.operations.wait(op, { pollMs: 1 });
    expect(rec.calls).toHaveLength(2);
  });

  it('throws OperationFailedError carrying the code and the sentence on failed', async () => {
    const { rec, client } = sdk(sequence(RUNNING, FAILED));
    const err = await client.operations
      .wait(OP_ID, { timeoutMs: 5_000, pollMs: 1 })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(OperationFailedError);
    expect(err).toBeInstanceOf(MandalaError);
    const failed = err as OperationFailedError;
    expect(failed.code).toBe('start_failed');
    expect(failed.detail).toBe('The computer was created and would not start.');
    expect(failed.operation.id).toBe(OP_ID);
    expect(failed.message).toContain('start_failed');
    expect(failed.message).toContain('would not start');
    // A failed step is the platform's verdict, not a moment to retry through.
    expect(isTransient(failed)).toBe(false);
    expect(rec.calls).toHaveLength(2);
  });

  it('throws on a failed one with no error, rather than reporting it as succeeded', async () => {
    const { client } = sdk(() => json({ ...FAILED, error: null }));
    const err = (await client.operations
      .wait(OP_ID, { pollMs: 1 })
      .catch((e: unknown) => e)) as OperationFailedError;
    expect(err).toBeInstanceOf(OperationFailedError);
    expect(err.code).toBe('');
  });

  it('refuses a finished operation in a state it does not know, rather than polling it to the deadline', async () => {
    const { rec, client } = sdk(() => json({ ...OPERATION, state: 'cancelled' }));
    await expect(client.operations.wait(OP_ID, { timeoutMs: 5_000, pollMs: 1 })).rejects.toThrow(
      /finished in state "cancelled"/,
    );
    expect(rec.calls).toHaveLength(1);
  });

  it('polls through a live state it does not know', async () => {
    const { client } = sdk(sequence({ ...RUNNING, state: 'queued' }, OPERATION));
    await expect(client.operations.wait(OP_ID, { pollMs: 1 })).resolves.toMatchObject({
      state: 'succeeded',
    });
  });

  it('rides out a transient failure of a poll', async () => {
    let i = 0;
    const { client } = sdk(() =>
      i++ === 0 ? json({ error: 'down for a moment' }, { status: 503 }) : json(OPERATION),
    );
    await expect(client.operations.wait(OP_ID, { pollMs: 1 })).resolves.toMatchObject({
      state: 'succeeded',
    });
  });

  it('stops at once on an id it cannot see', async () => {
    const { rec, client } = sdk(() => json({ error: 'operation not found' }, { status: 404 }));
    await expect(client.operations.wait(OP_ID, { pollMs: 1 })).rejects.toThrow(NotFoundError);
    expect(rec.calls).toHaveLength(1);
  });

  it('times out on one that stays live, saying the operation did not stop', async () => {
    const { client } = sdk(() => json(RUNNING));
    await expect(client.operations.wait(OP_ID, { timeoutMs: 30, pollMs: 5 })).rejects.toThrow(
      TimeoutError,
    );
    await expect(client.operations.wait(OP_ID, { timeoutMs: 30, pollMs: 5 })).rejects.toThrow(
      /still running.*only this wait has/,
    );
  });

  it('refuses a missing id with a sentence about an answer that carried none', async () => {
    const { rec, client } = sdk();
    const vm = await client.computers.get('vm-1');
    await expect(client.operations.wait(vm.operationId as string)).rejects.toThrow(
      /carried no operationId/,
    );
    await expect(client.operations.wait(OP_ID, { pollMs: 0 })).rejects.toThrow(ValidationError);
    expect(rec.calls).toHaveLength(1);
  });
});

describe('operationId on lifecycle answers', () => {
  const WITH_OP = { ...COMPUTER, operation_id: 'op_000000000000000000000001' };

  it('is on a created and a cloned computer, and survives the refresh after it', async () => {
    const { client } = sdk((call) =>
      call.method === 'POST' ? json(WITH_OP, { status: 201 }) : json(COMPUTER),
    );
    const vm = await client.computers.create({ name: 'demo' });
    expect(vm.operationId).toBe('op_000000000000000000000001');
    await vm.refresh();
    expect(vm.operationId).toBe('op_000000000000000000000001');
    const copy = await vm.clone('copy');
    expect(copy.operationId).toBe('op_000000000000000000000001');
  });

  it('is on a create that would not boot, where it sits on the envelope', async () => {
    const { client } = sdk(() =>
      json(
        {
          computer: { ...COMPUTER, status: 'stopped' },
          start_error: 'no',
          operation_id: 'op_000000000000000000000002',
        },
        { status: 201 },
      ),
    );
    const vm = await client.computers.create();
    expect(vm.startError).toBe('no');
    expect(vm.operationId).toBe('op_000000000000000000000002');
  });

  it('is taken from a start, stop, suspend or restart acknowledgement before the refresh', async () => {
    for (const action of ['start', 'stop', 'suspend', 'restart'] as const) {
      const { rec, client } = sdk((call) =>
        call.method === 'POST'
          ? json({ ok: true, operation_id: `op_${action.padEnd(24, '0')}` })
          : json(COMPUTER),
      );
      const vm = await client.computers.get('vm-1');
      expect(vm.operationId).toBeUndefined();
      await vm[action]();
      expect(vm.operationId).toBe(`op_${action.padEnd(24, '0')}`);
      // The acknowledgement was followed by a read, which carries none.
      expect(rec.routes().at(-1)).toEqual(['GET', 'computers/vm-1']);
    }
  });

  it('is replaced by each lifecycle call, and cleared by one that answered none', async () => {
    let answer: unknown = { ok: true, operation_id: 'op_aaaaaaaaaaaaaaaaaaaaaaaa' };
    const { client } = sdk((call) => (call.method === 'GET' ? json(COMPUTER) : json(answer)));
    const vm = await client.computers.get('vm-1');
    await vm.stop();
    expect(vm.operationId).toBe('op_aaaaaaaaaaaaaaaaaaaaaaaa');
    answer = { ...COMPUTER, ram_mb: 8192, operation_id: 'op_bbbbbbbbbbbbbbbbbbbbbbbb' };
    await vm.update({ ramMb: 8192 });
    expect(vm.operationId).toBe('op_bbbbbbbbbbbbbbbbbbbbbbbb');
    // A rename starts no operation, and an older platform sends none.
    answer = { ...COMPUTER, name: 'renamed' };
    await vm.update({ name: 'renamed' });
    expect(vm.operationId).toBeUndefined();
  });

  it('reads anything that is not a non-empty string as absent, since the call already happened', async () => {
    for (const operation_id of [null, '', 7, { id: 'op' }]) {
      const { client } = sdk(() => json({ ...COMPUTER, operation_id }, { status: 201 }));
      const vm = await client.computers.create();
      expect(vm.operationId).toBeUndefined();
    }
  });

  it('is on a snapshot restore, which now answers what it acknowledged', async () => {
    const { client } = sdk(() => json({ ok: true, operation_id: 'op_cccccccccccccccccccccccc' }));
    const ack = await client.snapshots.restore('snap-1');
    expect(ack).toEqual({
      operationId: 'op_cccccccccccccccccccccccc',
      raw: { ok: true, operation_id: 'op_cccccccccccccccccccccccc' },
      running: false,
    });
    const { client: older } = sdk(() => json({ ok: true }));
    expect(await older.snapshots.restore('snap-1')).toEqual({ raw: { ok: true }, running: false });
  });

  it('is on the move a relocate accepted, and never on a listed one', async () => {
    const { client } = sdk((call) =>
      call.method === 'POST'
        ? json({ ...MOVE_STARTED, operation_id: 'op_dddddddddddddddddddddddd' }, { status: 202 })
        : call.path === '/moves'
          ? json({ moves: [MOVE_STARTED] })
          : json(COMPUTER),
    );
    const vm = await client.computers.get('vm-1');
    const move = await vm.relocate({ ramMb: 26000 });
    expect(move.operationId).toBe('op_dddddddddddddddddddddddd');
    const [listed] = await client.moves.list();
    expect(listed).not.toHaveProperty('operationId');
  });
});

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
  };
  return {
    rec,
    async run(args: string[]) {
      stdout.length = 0;
      stderr.length = 0;
      const code = await main(args, io);
      const out = Buffer.concat(stdout).toString();
      const err = Buffer.concat(stderr).toString();
      return { code, out, err, json: out.trim() ? JSON.parse(out) : undefined };
    },
  };
}

describe('mandala operations', () => {
  it('lists a page with its parameters, in the wire shape', async () => {
    const { rec, run } = cli((call) =>
      call.path === '/operations'
        ? json({ operations: [OPERATION], next_cursor: 'op_00000000000000000000000a' })
        : call.path === '/computers'
          ? json([{ ...COMPUTER, id: 'vm-2' }])
          : anyRoute(call),
    );
    const r = await run(['operations', 'list', '--computer', 'vm-2', '--limit', '1', '--json']);
    expect(r.code).toBe(0);
    expect(rec.last().query).toEqual({ computer_id: 'vm-2', limit: '1' });
    expect(r.json.data).toEqual({
      operations: [OPERATION],
      next_cursor: 'op_00000000000000000000000a',
    });
  });

  it('finds --computer by name, as every other computer argument is', async () => {
    const { rec, run } = cli((call) =>
      call.path === '/computers'
        ? json([{ ...COMPUTER, id: 'vm-2' }])
        : call.path === `/computers/${COMPUTER.name}`
          ? json({ error: 'computer not found' }, { status: 404 })
          : anyRoute(call),
    );
    const r = await run(['operations', 'list', '--computer', COMPUTER.name, '--json']);
    expect(r.code).toBe(0);
    expect(rec.last().path).toBe('/operations');
    expect(rec.last().query).toEqual({ computer_id: 'vm-2' });
    expect(r.err).toBe('');
  });

  it('sends a --computer that is no live computer as typed, and says so', async () => {
    const { rec, run } = cli((call) =>
      call.path === '/computers'
        ? json([COMPUTER])
        : call.path === '/computers/vm-gone'
          ? json({ error: 'computer not found' }, { status: 404 })
          : anyRoute(call),
    );
    const r = await run(['operations', 'list', '--computer', 'vm-gone', '--json']);
    expect(r.code).toBe(0);
    expect(rec.last().query).toEqual({ computer_id: 'vm-gone' });
    expect(r.err).toContain('no computer is named vm-gone');
  });

  it('refuses a --computer name two computers share', async () => {
    const { rec, run } = cli((call) =>
      call.path === '/computers'
        ? json([COMPUTER, { ...COMPUTER, id: 'vm-2' }])
        : call.path === `/computers/${COMPUTER.name}`
          ? json({ error: 'computer not found' }, { status: 404 })
          : anyRoute(call),
    );
    const r = await run(['operations', 'list', '--computer', COMPUTER.name, '--json']);
    expect(r.code).not.toBe(0);
    expect(r.json.error.code).toBe('ambiguous_computer');
    expect(rec.calls.some((c) => c.path === '/operations')).toBe(false);
  });

  it('finds the operation a keyed call started with --idempotency-key', async () => {
    const { rec, run } = cli(() => json({ operations: [OPERATION], next_cursor: null }));
    const r = await run(['operations', 'list', '--idempotency-key', 'k-lost', '--json']);
    expect(r.code).toBe(0);
    expect(rec.last().path).toBe('/operations');
    expect(rec.last().query).toEqual({ idempotency_key: 'k-lost' });
    const bad = await run(['operations', 'list', '--idempotency-key', 'has space', '--json']);
    expect(bad.json.error.code).toBe('invalid_arguments');
    expect(rec.calls).toHaveLength(1);
  });

  it('refuses a bad page size before any request', async () => {
    const { rec, run } = cli();
    const r = await run(['operations', 'list', '--limit', '500', '--json']);
    expect(r.code).not.toBe(0);
    expect(r.json.error.code).toBe('invalid_arguments');
    expect(rec.calls).toEqual([]);
  });

  it('gets one, and waits for one', async () => {
    const { rec, run } = cli(sequence(OPERATION, RUNNING, OPERATION));
    expect((await run(['operations', 'get', OP_ID, '--json'])).json.data).toEqual(OPERATION);
    const r = await run(['operations', 'wait', OP_ID, '--poll-ms', '1', '--json']);
    expect(r.code).toBe(0);
    expect(r.json.data.state).toBe('succeeded');
    expect(rec.calls).toHaveLength(3);
  });

  it('reports a failed operation as operation_failed, keeping the platform code as a detail', async () => {
    const { run } = cli(() => json(FAILED));
    const r = await run(['operations', 'wait', OP_ID, '--json']);
    expect(r.code).toBe(1);
    expect(r.json.error.code).toBe('operation_failed');
    expect(r.json.error.message).toContain('start_failed');
    expect(r.json.error.details.operation).toEqual(FAILED);
  });
});

describe('snapshots.restore, answered early (OPL-6761)', () => {
  const RESTORE_OP = 'op_eeeeeeeeeeeeeeeeeeeeeeee';
  const ACCEPTED = { ok: true, operation_id: RESTORE_OP };
  const accepted = (body: unknown = ACCEPTED) =>
    json(body, { status: 202, headers: { 'Preference-Applied': 'respond-async' } } as ResponseInit);
  const restoreOp = { ...OPERATION, id: RESTORE_OP, kind: 'restore', computer_id: 'vm-1' };
  /** POST answers `post`; each operation read answers the next of `reads`. */
  const restoring = (post: () => Response, ...reads: unknown[]) => {
    const next = sequence(...reads);
    return sdk((call) => (call.method === 'POST' ? post() : next(call)));
  };

  it('asks for an early answer, beside the idempotency key', async () => {
    const { rec, client } = sdk(() => json(ACCEPTED));
    await client.snapshots.restore('snap-1', { idempotencyKey: 'k-1' });
    expect(rec.last().headers.Prefer).toBe('respond-async');
    expect(rec.last().headers['Idempotency-Key']).toBe('k-1');
  });

  it('waits on the operation of a restore the platform accepted, and returns once it succeeded', async () => {
    const { rec, client } = restoring(
      () => accepted(),
      { ...restoreOp, state: 'running', finished_at: null },
      restoreOp,
    );
    const ack = await client.snapshots.restore('snap-1', { pollMs: 1 });
    expect(rec.routes()).toEqual([
      ['POST', 'snapshots/snap-1/restore'],
      ['GET', `operations/${RESTORE_OP}`],
      ['GET', `operations/${RESTORE_OP}`],
    ]);
    expect(ack).toEqual({ operationId: RESTORE_OP, raw: ACCEPTED, running: false });
  });

  it('throws OperationFailedError when the accepted restore fails', async () => {
    const failed = {
      ...restoreOp,
      state: 'failed',
      error: { code: 'restore_failed', message: 'The restore did not finish.' },
    };
    const { client } = restoring(() => accepted(), failed);
    const err = await client.snapshots.restore('snap-1', { pollMs: 1 }).catch((e) => e);
    expect(err).toBeInstanceOf(OperationFailedError);
    expect(err.code).toBe('restore_failed');
  });

  it('returns at once on a 200, which is a restore already finished, without polling', async () => {
    const { rec, client } = sdk(() => json(ACCEPTED));
    const ack = await client.snapshots.restore('snap-1');
    expect(rec.routes()).toEqual([['POST', 'snapshots/snap-1/restore']]);
    expect(ack).toEqual({ operationId: RESTORE_OP, raw: ACCEPTED, running: false });
  });

  it('with wait: false returns the acceptance without polling, and says it is still running', async () => {
    const { rec, client } = sdk(() => accepted());
    const ack = await client.snapshots.restore('snap-1', { wait: false });
    expect(rec.routes()).toEqual([['POST', 'snapshots/snap-1/restore']]);
    expect(ack).toEqual({ operationId: RESTORE_OP, raw: ACCEPTED, running: true });
    const { client: done } = sdk(() => json(ACCEPTED));
    expect((await done.snapshots.restore('snap-1', { wait: false })).running).toBe(false);
  });

  it.each([undefined, null, '', 7, '..'])(
    'refuses to call an acceptance with operation_id %j done when asked to wait',
    async (operation_id) => {
      const body = operation_id === undefined ? { ok: true } : { ok: true, operation_id };
      const { rec, client } = sdk(() => accepted(body));
      const err = await client.snapshots
        .restore('snap-1', { idempotencyKey: 'k-unconfirmed' })
        .catch((e) => e);
      expect(err).toBeInstanceOf(AcceptedUnconfirmedError);
      expect(err).toBeInstanceOf(MandalaError);
      expect(err.code).toBe('accepted_unconfirmed');
      expect(err.idempotencyKey).toBe('k-unconfirmed');
      expect(err.raw).toEqual(body);
      expect(isTransient(err)).toBe(false);
      expect(rec.routes()).toEqual([['POST', 'snapshots/snap-1/restore']]);
      // Only wait: false hands back the unfinished acceptance.
      const { client: noWait } = sdk(() => accepted({ ok: true }));
      expect(await noWait.snapshots.restore('snap-1', { wait: false })).toEqual({
        raw: { ok: true },
        running: true,
      });
    },
  );

  it('carries the key it generated on an unconfirmed acceptance', async () => {
    const { rec, client } = sdk(() => accepted({ ok: true }));
    const err = await client.snapshots.restore('snap-1').catch((e) => e);
    expect(err).toBeInstanceOf(AcceptedUnconfirmedError);
    expect(err.idempotencyKey).toBe(rec.last().headers['Idempotency-Key']);
    expect(err.idempotencyKey).toBeTruthy();
  });

  it('puts the key and the operation on a wait that timed out, and a resend under it sends the same key', async () => {
    const { rec, client } = restoring(() => accepted(), {
      ...restoreOp,
      state: 'running',
      finished_at: null,
    });
    const err = await client.snapshots
      .restore('snap-1', { timeoutMs: 20, pollMs: 1 })
      .catch((e) => e);
    expect(err).toBeInstanceOf(TimeoutError);
    expect(err.operationId).toBe(RESTORE_OP);
    const sent = rec.calls.find((c) => c.method === 'POST')!.headers['Idempotency-Key'];
    expect(err.idempotencyKey).toBe(sent);
    await client.snapshots
      .restore('snap-1', { idempotencyKey: err.idempotencyKey, wait: false })
      .catch(() => undefined);
    expect(rec.last().method).toBe('POST');
    expect(rec.last().headers['Idempotency-Key']).toBe(sent);
  });

  it('puts the key and the operation on a failed restore, and on a poll that failed outright', async () => {
    const failed = { ...restoreOp, state: 'failed', error: { code: 'lost', message: 'Unknown.' } };
    const { client } = restoring(() => accepted(), failed);
    const err = await client.snapshots
      .restore('snap-1', { idempotencyKey: 'k-failed', pollMs: 1 })
      .catch((e) => e);
    expect(err).toBeInstanceOf(OperationFailedError);
    expect(err.code).toBe('lost');
    expect(err.idempotencyKey).toBe('k-failed');
    expect(err.operationId).toBe(RESTORE_OP);
    const { client: gone } = sdk((call) =>
      call.method === 'POST' ? accepted() : json({ error: 'no such operation' }, { status: 404 }),
    );
    const pollRefused = await gone.snapshots
      .restore('snap-1', { idempotencyKey: 'k-404', pollMs: 1 })
      .catch((e) => e);
    expect(pollRefused).toBeInstanceOf(NotFoundError);
    expect(pollRefused.idempotencyKey).toBe('k-404');
    expect(pollRefused.operationId).toBe(RESTORE_OP);
  });

  // Restoring a disk snapshot onto a Linux computer that holds secrets is
  // answered only once the restore has finished, however long that takes.
  describe('answered only once it has finished', () => {
    /** A client whose own timeout is 20 ms, and a 200 that takes `ms`. */
    const slow = (ms: number) => {
      const rec = recorder(
        () => new Promise<Response>((done) => setTimeout(() => done(json(ACCEPTED)), ms)),
      );
      const client = new Client({
        apiKey: 'com_test',
        baseUrl: BASE,
        fetch: rec.fetch,
        timeoutMs: 20,
      });
      return { rec, client };
    };
    const expectInterrupted = (err: unknown, rec: ReturnType<typeof recorder>) => {
      expect(err).toBeInstanceOf(ConnectionInterruptedError);
      expect(rec.routes()).toEqual([['POST', 'snapshots/snap-1/restore']]);
      const key = rec.last().headers['Idempotency-Key'];
      expect(key).toBeTruthy();
      expect((err as ConnectionInterruptedError).idempotencyKey).toBe(key);
    };

    it('holds the request open past the client timeout, within timeoutMs', async () => {
      const { rec, client } = slow(80);
      const ack = await client.snapshots.restore('snap-1');
      expect(ack.running).toBe(false);
      expect(rec.routes()).toEqual([['POST', 'snapshots/snap-1/restore']]);
    });

    it('leaves the client timeout in force with wait: false, and names the key to resend under', async () => {
      const { rec, client } = slow(200);
      const err = await client.snapshots.restore('snap-1', { wait: false }).catch((e) => e);
      expectInterrupted(err, rec);
    });

    it('gives up at timeoutMs, and names the key to resend under', async () => {
      const { rec, client } = slow(400);
      const started = Date.now();
      const err = await client.snapshots.restore('snap-1', { timeoutMs: 60 }).catch((e) => e);
      expectInterrupted(err, rec);
      // At timeoutMs, not at the client's shorter timeout.
      expect(Date.now() - started).toBeGreaterThanOrEqual(50);
    });

    it('takes a fractional timeoutMs longer than the client timeout', async () => {
      const { rec, client } = slow(40);
      const ack = await client.snapshots.restore('snap-1', { timeoutMs: 5_000.5 });
      expect(ack.running).toBe(false);
      expect(rec.routes()).toEqual([['POST', 'snapshots/snap-1/restore']]);
    });

    /** Cancelled with no answer: the key it was sent with, and no operation. */
    const expectCancelledUnanswered = (err: unknown, reason: unknown, key: string | undefined) => {
      expect(err).toBeInstanceOf(WaitCancelledError);
      const e = err as WaitCancelledError;
      expect(e.name).toBe('AbortError');
      expect(e.cause).toBe(reason);
      expect(key).toBeTruthy();
      expect(e.idempotencyKey).toBe(key);
      expect(e.message).toContain(key);
      expect(e.operationId).toBeUndefined();
    };

    it('names the key when cancelled past the client timeout, before an answer', async () => {
      const { rec, client } = slow(2_000);
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 60);
      const err = await client.snapshots
        .restore('snap-1', { signal: controller.signal })
        .catch((e) => e);
      expect(rec.routes()).toEqual([['POST', 'snapshots/snap-1/restore']]);
      expectCancelledUnanswered(
        err,
        controller.signal.reason,
        rec.last().headers['Idempotency-Key'],
      );
      // The caller's reason is not written to.
      expect(controller.signal.reason.idempotencyKey).toBeUndefined();
    });

    it('names the key when cancelled before an answer with wait: false', async () => {
      const reason = Object.freeze({ why: 'shutting down' });
      const controller = new AbortController();
      const { rec, client } = sdk(() => {
        queueMicrotask(() => controller.abort(reason));
        return new Promise<Response>(() => {});
      });
      const err = await client.snapshots
        .restore('snap-1', { wait: false, signal: controller.signal })
        .catch((e) => e);
      expectCancelledUnanswered(err, reason, rec.last().headers['Idempotency-Key']);
    });

    it('gives two restores cancelled through one signal each their own key', async () => {
      const { rec, client } = slow(2_000);
      const controller = new AbortController();
      const both = ['snap-a', 'snap-b'].map((id) =>
        client.snapshots.restore(id, { signal: controller.signal }).catch((e) => e),
      );
      setTimeout(() => controller.abort(), 40);
      const [a, b] = await Promise.all(both);
      const keyOf = (id: string) =>
        rec.calls.find((c) => c.path.includes(id))!.headers['Idempotency-Key'];
      expect(keyOf('snap-a')).not.toBe(keyOf('snap-b'));
      expectCancelledUnanswered(a, controller.signal.reason, keyOf('snap-a'));
      expectCancelledUnanswered(b, controller.signal.reason, keyOf('snap-b'));
    });

    // The usual "abort the rest on the first failure": the reason is then an
    // error of this SDK that already names another restore's key.
    it.each([
      ['as it was thrown', false],
      ['frozen', true],
    ])(
      "leaves a failed restore's own error alone when it is the reason (%s)",
      async (_, frozen) => {
        const { rec, client } = sdk((call) =>
          call.path.includes('snap-a')
            ? Promise.reject(new TypeError('fetch failed'))
            : new Promise<Response>(() => {}),
        );
        const controller = new AbortController();
        const b = client.snapshots.restore('snap-b', { signal: controller.signal }).catch((e) => e);
        const errA = await client.snapshots.restore('snap-a').catch((e) => e);
        const keyOf = (id: string) =>
          rec.calls.find((c) => c.path.includes(id))!.headers['Idempotency-Key'];
        expect(errA).toBeInstanceOf(ConnectionInterruptedError);
        expect(errA.idempotencyKey).toBe(keyOf('snap-a'));
        if (frozen) Object.freeze(errA);
        controller.abort(errA);
        expectCancelledUnanswered(await b, errA, keyOf('snap-b'));
        expect(keyOf('snap-a')).not.toBe(keyOf('snap-b'));
        expect(errA.idempotencyKey).toBe(keyOf('snap-a'));
      },
    );

    it('names the key when the reason is not equal to itself', async () => {
      const controller = new AbortController();
      const { rec, client } = sdk(() => {
        queueMicrotask(() => controller.abort(Number.NaN));
        return new Promise<Response>(() => {});
      });
      const err = await client.snapshots
        .restore('snap-1', { signal: controller.signal })
        .catch((e) => e);
      expectCancelledUnanswered(err, Number.NaN, rec.last().headers['Idempotency-Key']);
    });

    it('throws the bare reason, and sends nothing, for a signal already aborted', async () => {
      const { rec, client } = sdk();
      const signal = AbortSignal.abort();
      const err = await client.snapshots.restore('snap-1', { signal }).catch((e) => e);
      expect(err).toBe(signal.reason);
      expect(rec.routes()).toEqual([]);
    });
  });

  describe('cancelled after the platform accepted it', () => {
    const stillRunning = { ...restoreOp, state: 'running', finished_at: null };
    /** A cancellation of this restore, recognisable as one, with its own fields. */
    const expectCancelled = (err: unknown, reason: unknown, key: string, op = RESTORE_OP) => {
      expect(err).toBeInstanceOf(WaitCancelledError);
      expect(err).toBeInstanceOf(MandalaError);
      const e = err as WaitCancelledError;
      expect(e.name).toBe('AbortError');
      expect(e.cause).toBe(reason);
      expect(e.idempotencyKey).toBe(key);
      expect(e.operationId).toBe(op);
    };

    it('wraps an abort during a poll, carrying the key and the operation', async () => {
      const controller = new AbortController();
      const { client } = sdk((call) => {
        if (call.method === 'POST') return accepted();
        queueMicrotask(() => controller.abort());
        return new Promise<Response>(() => {});
      });
      const err = await client.snapshots
        .restore('snap-1', { idempotencyKey: 'k-abort', signal: controller.signal, pollMs: 1 })
        .catch((e) => e);
      expectCancelled(err, controller.signal.reason, 'k-abort');
      // The caller's reason is not written to.
      expect(controller.signal.reason.idempotencyKey).toBeUndefined();
    });

    it('wraps an abort during the sleep between polls', async () => {
      const controller = new AbortController();
      const { rec, client } = sdk((call) => {
        if (call.method === 'POST') return accepted();
        setTimeout(() => controller.abort(), 5);
        return json(stillRunning);
      });
      const err = await client.snapshots
        .restore('snap-1', { signal: controller.signal, pollMs: 60_000 })
        .catch((e) => e);
      expect(rec.routes().filter(([m]) => m === 'GET')).toHaveLength(1);
      expectCancelled(err, controller.signal.reason, rec.calls[0]!.headers['Idempotency-Key']!);
    });

    it('wraps a caller-provided AbortSignal.timeout', async () => {
      const signal = AbortSignal.timeout(30);
      const { client } = sdk((call) => (call.method === 'POST' ? accepted() : json(stillRunning)));
      const err = await client.snapshots
        .restore('snap-1', { idempotencyKey: 'k-timeout', signal, pollMs: 5 })
        .catch((e) => e);
      expectCancelled(err, signal.reason, 'k-timeout');
      expect(err.cause.name).toBe('TimeoutError');
    });

    it('wraps object, primitive and frozen reasons alike, writing to none', async () => {
      for (const reason of [{ why: 'shutting down' }, 'stop', 42, Object.freeze({ why: 'x' })]) {
        const controller = new AbortController();
        const { client } = sdk((call) => {
          if (call.method === 'POST') return accepted();
          setTimeout(() => controller.abort(reason), 5);
          return json(stillRunning);
        });
        const err = await client.snapshots
          .restore('snap-1', {
            idempotencyKey: 'k-custom',
            signal: controller.signal,
            pollMs: 60_000,
          })
          .catch((e) => e);
        expectCancelled(err, reason, 'k-custom');
        if (typeof reason === 'object') expect(Object.keys(reason)).toEqual(['why']);
      }
    });

    it('gives two restores cancelled through one signal each their own key and operation', async () => {
      const OP_A = 'op_aaaaaaaaaaaaaaaaaaaaaaa1';
      const OP_B = 'op_bbbbbbbbbbbbbbbbbbbbbbb2';
      const controller = new AbortController();
      let polls = 0;
      const { client } = sdk((call) => {
        if (call.method === 'POST')
          return accepted({
            ok: true,
            operation_id: call.path.includes('snap-a') ? OP_A : OP_B,
          });
        if (++polls === 2) setTimeout(() => controller.abort(), 5);
        const id = call.path.endsWith(OP_A) ? OP_A : OP_B;
        return json({ ...stillRunning, id });
      });
      const [a, b] = await Promise.all([
        client.snapshots
          .restore('snap-a', { idempotencyKey: 'k-a', signal: controller.signal, pollMs: 60_000 })
          .catch((e) => e),
        client.snapshots
          .restore('snap-b', { idempotencyKey: 'k-b', signal: controller.signal, pollMs: 60_000 })
          .catch((e) => e),
      ]);
      expectCancelled(a, controller.signal.reason, 'k-a', OP_A);
      expectCancelled(b, controller.signal.reason, 'k-b', OP_B);
      expect(a).not.toBe(b);
    });
  });

  describe('a poll that fails from outside the SDK, the caller still waiting', () => {
    it("wraps an abort that was not the caller's in WaitFailedError with the key and operation", async () => {
      const caller = new AbortController();
      const foreign = new DOMException('aborted elsewhere', 'AbortError');
      const { client } = sdk((call) => {
        if (call.method === 'POST') return accepted();
        throw foreign;
      });
      const err = await client.snapshots
        .restore('snap-1', { idempotencyKey: 'k-foreign', signal: caller.signal, pollMs: 1 })
        .catch((e) => e);
      expect(caller.signal.aborted).toBe(false);
      expect(err).toBeInstanceOf(WaitFailedError);
      expect(err).not.toBeInstanceOf(WaitCancelledError);
      expect(err.name).toBe('WaitFailedError');
      expect(err.cause).toBe(foreign);
      expect(err.idempotencyKey).toBe('k-foreign');
      expect(err.operationId).toBe(RESTORE_OP);
      expect(isTransient(err)).toBe(false);
    });

    it('keeps the key and operation when fetch rejects a poll with a TypeError', async () => {
      const { client } = sdk((call) => {
        if (call.method === 'POST') return accepted();
        throw new TypeError('fetch failed');
      });
      const err = await client.snapshots
        .restore('snap-1', { idempotencyKey: 'k-type', timeoutMs: 50, pollMs: 1 })
        .catch((e) => e);
      expect(err).toBeInstanceOf(MandalaError);
      expect(err.idempotencyKey).toBe('k-type');
      expect(err.operationId).toBe(RESTORE_OP);
    });
  });

  it('times out on a restore still running, and checks its wait options before sending', async () => {
    const { client } = restoring(() => accepted(), {
      ...restoreOp,
      state: 'running',
      finished_at: null,
    });
    await expect(
      client.snapshots.restore('snap-1', { timeoutMs: 20, pollMs: 1 }),
    ).rejects.toBeInstanceOf(TimeoutError);
    const { rec, client: bad } = sdk();
    await expect(bad.snapshots.restore('snap-1', { pollMs: 0 })).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(rec.routes()).toEqual([]);
  });
});
