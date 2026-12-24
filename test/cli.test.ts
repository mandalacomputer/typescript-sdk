/**
 * The `mandala` command.
 *
 * Pure helpers and the socket/stream boundaries of the interactive terminal loop.
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, type MockInstance, vi } from 'vitest';
import {
  download,
  finishInteraction,
  flushOutput,
  guestBasename,
  guestDestination,
  interact,
  queueTerminalWrite,
  ReplayQueryFilter,
  remoteSide,
  STDIN_HIGH_WATER,
  stdinBackpressure,
  TerminalOutputQueue,
  terminalFd,
  terminalFrameByteLength,
  terminalSessionUrl,
  terminalSize,
  unexpectedErrorText,
  uploadSize,
  waitForWebSocketOpen,
  writeFully,
} from '../src/cli.js';
import type { FileChunk } from '../src/index.js';
import { BASE, COMPUTER, FakeSocket, json, recorder, USAGE } from './harness.js';

it('runs built account and usage commands with finite output and process exits', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mandala-cli-reads-'));
  try {
    execFileSync(
      process.execPath,
      [
        fileURLToPath(new URL('../node_modules/typescript/bin/tsc', import.meta.url)),
        '-p',
        'tsconfig.build.json',
        '--outDir',
        directory,
      ],
      { cwd: fileURLToPath(new URL('..', import.meta.url)), timeout: 30_000 },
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
      `
const report = ${JSON.stringify(USAGE)};
globalThis.fetch = async (input, init) => {
  const url = new URL(String(input));
  if (init.method !== 'GET' || init.body || !['/api/v1/account', '/api/v1/usage'].includes(url.pathname))
    throw new Error('unexpected request');
  if (url.pathname.endsWith('/account')) return Response.json({});
  if (url.searchParams.get('from') !== '2026-08-01T00:00:00+01:00') throw new Error('changed bound');
  return Response.json(report);
};`,
    );
    const run = (args: string[]) =>
      spawnSync(process.execPath, ['--import', preload, join(directory, 'cli.js'), ...args], {
        cwd: directory,
        env: {
          ...process.env,
          MANDALA_API_KEY: 'com_executable_test',
          MANDALA_MODEL_KEY: '',
          MANDALA_BASE_URL: BASE,
        },
        encoding: 'utf8',
        timeout: 10_000,
      });
    const historical = run(['usage', '--from', '2026-08-01T00:00:00+01:00', '--json']);
    expect(historical.error).toBeUndefined();
    expect(historical.status).toBe(0);
    expect(historical.stderr).toBe('');
    expect(historical.stdout.trim().split('\n')).toHaveLength(1);
    expect(JSON.parse(historical.stdout)).toMatchObject({
      schema_version: 2,
      command: 'usage',
      ok: true,
      exit_code: 0,
      data: { usage: { vcpu_hours: 25 } },
    });
    const malformed = run(['account', '--json']);
    expect(malformed.status).toBe(1);
    expect(malformed.stderr).toBe('');
    expect(JSON.parse(malformed.stdout)).toMatchObject({
      schema_version: 2,
      command: 'account',
      ok: false,
      exit_code: 1,
      error: { code: 'failed' },
    });
    const invalid = run(['usage', '--to', '2026-08-01', '--json']);
    expect(invalid.status).toBe(1);
    expect(JSON.parse(invalid.stdout).error.code).toBe('invalid_arguments');
    for (const command of ['account', 'usage']) {
      const help = run([command, '--help']);
      expect(help.status).toBe(0);
      expect(help.stdout).toContain(`mandala ${command}`);
      expect(help.stderr).toBe('');
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 40_000);

describe('terminal lifecycle', () => {
  it('rejects a websocket that closes before its handshake opens', async () => {
    const socket = new EventTarget() as WebSocket;
    const opening = waitForWebSocketOpen(socket, 100);
    socket.dispatchEvent(new Event('close'));
    await expect(opening).rejects.toThrow(/could not reach the terminal/);
  });

  it('times out a websocket handshake that never answers', async () => {
    vi.useFakeTimers();
    try {
      const socket = new EventTarget() as WebSocket;
      const opening = expect(waitForWebSocketOpen(socket, 10)).rejects.toThrow(
        /timed out after 10ms/,
      );
      await vi.advanceTimersByTimeAsync(10);
      await opening;
    } finally {
      vi.useRealTimers();
    }
  });

  it('restores the terminal and closes the socket when an output write rejects', async () => {
    const calls: string[] = [];
    await expect(
      finishInteraction(
        () => Promise.reject(new Error('stdout failed')),
        () => calls.push('cleanup'),
        () => calls.push('close'),
      ),
    ).rejects.toThrow(/stdout failed/);
    expect(calls).toEqual(['cleanup', 'close']);
  });

  it('restores the terminal when stdout never drains', async () => {
    vi.useFakeTimers();
    try {
      const calls: string[] = [];
      const finishing = finishInteraction(
        () => new Promise<void>(() => {}),
        () => calls.push('cleanup'),
        () => calls.push('close'),
        10,
      );
      await vi.advanceTimersByTimeAsync(10);
      await finishing;
      expect(calls).toEqual(['cleanup', 'close']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a queued write rejection for cleanup without leaving it unobserved', async () => {
    const queued = queueTerminalWrite(Promise.resolve(), () => {
      throw new Error('EPIPE');
    });
    await expect(queued).rejects.toThrow(/EPIPE/);
  });

  it('waits for both stdout and stderr before exiting', () => {
    const callbacks: (() => void)[] = [];
    const stream = {
      write(_chunk: string, callback: () => void) {
        callbacks.push(callback);
        return false;
      },
    } as unknown as NodeJS.WritableStream;
    let exits = 0;
    flushOutput(stream, stream, () => {
      exits += 1;
    });
    expect(callbacks).toHaveLength(2);
    callbacks[0]!();
    expect(exits).toBe(0);
    callbacks[1]!();
    expect(exits).toBe(1);
  });

  it('still finishes flushing when a broken stream throws from write', () => {
    const broken = {
      write() {
        throw new Error('EPIPE');
      },
    } as unknown as NodeJS.WritableStream;
    let exits = 0;
    flushOutput(broken, broken, () => {
      exits += 1;
    });
    expect(exits).toBe(1);
  });

  it('gives up flushing when a write callback never fires', async () => {
    vi.useFakeTimers();
    try {
      const hung = {
        write() {
          return false;
        },
        once() {},
      } as unknown as NodeJS.WritableStream;
      let exits = 0;
      flushOutput(
        hung,
        hung,
        () => {
          exits += 1;
        },
        10,
      );
      expect(exits).toBe(0);
      await vi.advanceTimersByTimeAsync(10);
      expect(exits).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('pauses stdin once the websocket buffer is over the water mark', () => {
    expect(stdinBackpressure(STDIN_HIGH_WATER)).toBe('resume');
    expect(stdinBackpressure(STDIN_HIGH_WATER + 1)).toBe('pause');
  });

  it('keeps the stack for an unexpected top-level failure', () => {
    const err = new Error('unexpected');
    expect(unexpectedErrorText(err)).toBe(err.stack);
    expect(unexpectedErrorText('unexpected')).toBe('unexpected');
  });
  it('waits for a write queued after the drain began, not just the chain it was handed', async () => {
    // The value of `queued` was snapshotted at the call, and the socket is not
    // closed until close() runs AFTER the await — so a frame landing in between
    // chained onto a NEW promise nobody was holding, and its bytes were written
    // once cleanup() had already taken the terminal out of raw mode.
    const order: string[] = [];
    const pending: (() => void)[] = [];
    let queued: Promise<void> = Promise.resolve();
    const write = (label: string) => {
      queued = queueTerminalWrite(queued, (done) => {
        pending.push(() => {
          order.push(label);
          done();
        });
      });
    };

    write('first');
    const finishing = finishInteraction(
      () => queued,
      () => order.push('cleanup'),
      () => order.push('close'),
      1_000,
    );
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    // The late frame, queued behind a write that has not drained yet.
    write('late');
    pending.shift()!();
    await vi.waitFor(() => expect(pending).toHaveLength(1));
    pending.shift()!();
    await finishing;
    expect(order).toEqual(['first', 'late', 'cleanup', 'close']);
  });
});

describe('terminal frames', () => {
  it('measures text and binary frames by their wire bytes', () => {
    expect(terminalFrameByteLength('abc')).toBe(3);
    expect(terminalFrameByteLength('🚀')).toBe(4);
    expect(terminalFrameByteLength(new ArrayBuffer(7))).toBe(7);
  });
});

describe('ReplayQueryFilter', () => {
  const latin1 = (bytes: Uint8Array) => Buffer.from(bytes).toString('latin1');
  /** The text through one filter, whole and then a byte at a time. */
  const through = (text: string): string => {
    const bytes = Buffer.from(text, 'latin1');
    const whole = new ReplayQueryFilter();
    const all = latin1(whole.push(bytes)) + latin1(whole.flush());
    const split = new ReplayQueryFilter();
    let parts = '';
    for (const byte of bytes) parts += latin1(split.push(Uint8Array.of(byte)));
    expect(parts + latin1(split.flush())).toBe(all);
    return all;
  };

  it.each([
    ['primary device attributes', '\x1b[c'],
    ['primary device attributes, spelled 0', '\x1b[0c'],
    ['secondary device attributes', '\x1b[>c'],
    ['tertiary device attributes', '\x1b[=0c'],
    ['status', '\x1b[5n'],
    ['cursor position', '\x1b[6n'],
    ['extended cursor position', '\x1b[?6n'],
    ['ANSI mode request', '\x1b[4$p'],
    ['private mode request', '\x1b[?2026$p'],
    ['terminal version', '\x1b[>0q'],
    ['keyboard mode', '\x1b[?u'],
    ['terminal parameters', '\x1b[0x'],
    ['window size', '\x1b[18t'],
    ['window title', '\x1b[21t'],
    ['identify', '\x1bZ'],
    ['enquiry', '\x05'],
    ['a setting request', '\x1bP$qm\x1b\\'],
    ['a termcap request', '\x1bP+q544e\x1b\\'],
    ['a palette colour', '\x1b]4;1;?\x07'],
    ['the background colour', '\x1b]11;?\x1b\\'],
    ['the clipboard', '\x1b]52;c;?\x07'],
  ])('leaves out %s', (_, query) => {
    expect(through(`a${query}b${query}`)).toBe('ab');
  });

  it.each([
    ['colours and movement', '\x1b[1;31mx\x1b[0m\x1b[2J\x1b[10;5H'],
    ['mode changes', '\x1b[?1049h\x1b[?25l\x1b[?1c'],
    ['a key-modifier setting', '\x1b[>4n\x1b[>4;1m'],
    ['the cursor style', '\x1b[2 q'],
    ['keyboard-mode push, pop and set', '\x1b[>1u\x1b[<u\x1b[=1u'],
    ['title push and pop, and a resize', '\x1b[22;0t\x1b[23;0t\x1b[8;24;80t'],
    ['a title with a question mark', '\x1b]0;what?\x07\x1b]0;?\x07'],
    ['setting a colour or the clipboard', '\x1b]11;#000000\x07\x1b]52;c;aGk=\x1b\\'],
    ['character sets', '\x1b(Z\x1b(B\x1b7\x1b8'],
    ['a graphic', '\x1bPq#0;2;0;0;0~-\x1b\\'],
    ['UTF-8', Buffer.from('é🚀').toString('latin1')],
    ['an unfinished sequence', 'x\x1b[6'],
    ['a sequence cut off by another', '\x1b]0;t\x1b[1m'],
  ])('keeps %s', (_, text) => {
    expect(through(text)).toBe(text);
  });

  it('finds a query straight after a sequence that was cut off', () => {
    expect(through('\x1b[3\x1b[6nx')).toBe('\x1b[3x');
    expect(through('\x1b]0;t\x1b[6nx')).toBe('\x1b]0;tx');
  });

  it('gives up holding a sequence that never ends, losing nothing', () => {
    const long = `\x1b]52;c;${'A'.repeat(10_000)}`;
    const filter = new ReplayQueryFilter();
    const out = latin1(filter.push(Buffer.from(long, 'latin1')));
    expect(out.length).toBeGreaterThan(4_000);
    expect(out + latin1(filter.flush())).toBe(long);
    expect(through(`${long}\x07\x1b[6nx`)).toBe(`${long}\x07x`);
  });
});

describe('terminal receive/output pipeline', () => {
  const session = async (
    drive: (io: {
      socket: FakeSocket;
      stdout: EventEmitter & { write: ReturnType<typeof vi.fn> };
      stdin: EventEmitter & {
        setRawMode: ReturnType<typeof vi.fn>;
        pause: ReturnType<typeof vi.fn>;
      };
      diagnostic: string[];
      result: Promise<number>;
      removed: MockInstance<(type: string, ...rest: unknown[]) => void>;
    }) => Promise<void>,
    stream?: Writable,
    options: { maxQueuedBytes?: number; replayWaitMs?: number; isTTY?: boolean } = {},
  ) => {
    const { isTTY, ...bounds } = options;
    const savedWS = globalThis.WebSocket;
    let socket!: FakeSocket;
    globalThis.WebSocket = class extends FakeSocket {
      static OPEN = 1;
      constructor(url: string) {
        super(url);
        socket = this;
        this.linger = true;
        queueMicrotask(() => this.emitOpen());
      }

      override sendRaw(data: unknown): void {
        // Native WebSocket stops dispatching messages as soon as close() puts
        // it in CLOSING, even before the close handshake finishes.
        if (!this.closing) super.sendRaw(data);
      }
    } as unknown as typeof WebSocket;
    const stdin = Object.assign(new EventEmitter(), {
      isTTY: true,
      setRawMode: vi.fn(),
      pause: vi.fn(),
      resume: vi.fn(),
    });
    const streamWrite = stream?.write.bind(stream);
    const stdout = Object.assign(stream ?? new EventEmitter(), {
      isTTY,
      write: vi.fn((chunk: Uint8Array, complete: () => void) => {
        if (streamWrite) return streamWrite(chunk, complete);
        stdout.once('drain', complete);
        return false;
      }),
    });
    const diagnostic: string[] = [];
    const result = interact('ws://terminal', {
      stdin: stdin as unknown as typeof process.stdin,
      stdout: stdout as unknown as NodeJS.WritableStream,
      stderr: {
        write: (text: string) => diagnostic.push(text),
      } as unknown as NodeJS.WritableStream,
      maxQueuedBytes: 8,
      drainTimeoutMs: 10,
      measureTerminal: () => undefined,
      ...bounds,
    });
    const removed = vi.spyOn(socket, 'removeEventListener');
    try {
      await Promise.resolve();
      await Promise.resolve();
      expect(stdin.setRawMode).toHaveBeenCalledWith(true);
      await drive({ socket, stdout, stdin, diagnostic, result, removed });
    } finally {
      socket.emitClose();
      stdout.emit('drain');
      await result;
      globalThis.WebSocket = savedWS;
    }
  };

  const frame = (...bytes: number[]) => Uint8Array.from(bytes).buffer;

  it('writes ordinary unblocked output in order without accumulating a backlog', async () => {
    await session(async ({ socket, stdout, diagnostic, result }) => {
      stdout.write.mockImplementation((_chunk: Uint8Array, complete: () => void) => {
        complete();
        return true;
      });
      for (let i = 0; i < 20; i += 1) socket.sendRaw(frame(i));
      socket.send({ type: 'exit', code: 0 });
      socket.emitClose();
      expect(await result).toBe(0);
      expect(stdout.write.mock.calls.map(([chunk]) => chunk[0])).toEqual(
        Array.from({ length: 20 }, (_, i) => i),
      );
      expect(diagnostic).toEqual([]);
    });
  });

  it.each([0, 7])('receives the output after exit %i before closing the socket', async (code) => {
    await session(async ({ socket, stdout, diagnostic, result }) => {
      stdout.write.mockImplementation((_chunk: Uint8Array, complete: () => void) => {
        complete();
        return true;
      });
      socket.sendRaw(frame(1));
      socket.send({ type: 'exit', code });
      socket.sendRaw(frame(2));
      socket.emitClose();

      expect(await result).toBe(code);
      expect(stdout.write.mock.calls.map(([chunk]) => [...chunk])).toEqual([[1], [2]]);
      expect(diagnostic).toEqual([]);
    });
  });

  it('bounds the receptive exit wait when the peer never closes', async () => {
    vi.useFakeTimers();
    try {
      await session(async ({ socket, stdout, stdin, diagnostic, result }) => {
        socket.send({ type: 'exit', code: 0 });
        await vi.advanceTimersByTimeAsync(9);
        expect(socket.closing).toBe(false);
        expect(stdin.setRawMode).not.toHaveBeenCalledWith(false);

        await vi.advanceTimersByTimeAsync(1);
        expect(await result).toBe(0);
        expect(socket.closing).toBe(true);
        expect(stdin.setRawMode).toHaveBeenLastCalledWith(false);
        socket.sendRaw(frame(1));
        expect(stdout.write).not.toHaveBeenCalled();
        expect(diagnostic).toEqual([]);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('accepts the exact aggregate boundary and drains frames in order', async () => {
    await session(async ({ socket, stdout, stdin, diagnostic, result }) => {
      socket.sendRaw(frame(1, 2, 3, 4));
      socket.sendRaw(frame(5, 6, 7, 8));
      socket.send({ type: 'exit', code: 7 });
      socket.emitClose();
      expect(stdout.write).toHaveBeenCalledTimes(1);
      expect(stdin.setRawMode).not.toHaveBeenCalledWith(false);
      stdout.emit('drain');
      expect(stdout.write).toHaveBeenCalledTimes(2);
      expect(stdout.write.mock.calls.map(([chunk]) => [...chunk])).toEqual([
        [1, 2, 3, 4],
        [5, 6, 7, 8],
      ]);
      stdout.emit('drain');
      expect(await result).toBe(7);
      expect(diagnostic).toEqual([]);
      expect(stdin.setRawMode).toHaveBeenLastCalledWith(false);
      expect(stdin.pause).toHaveBeenCalled();
      expect(stdout.listenerCount('drain')).toBe(0);
      expect(stdout.listenerCount('error')).toBe(0);
    });
  });

  it('detaches on overload without waiting for close or drain and ignores sustained late frames', async () => {
    await session(async ({ socket, stdout, stdin, diagnostic, result, removed }) => {
      socket.sendRaw(frame(1, 2, 3, 4));
      socket.sendRaw(frame(5, 6, 7, 8));
      socket.sendRaw(frame(9));
      expect(socket.closing).toBe(true);
      expect(removed.mock.calls.some(([type]) => type === 'message')).toBe(true);
      for (let i = 0; i < 1_000; i += 1) socket.sendRaw(frame(10, 11, 12, 13));
      socket.send({ type: 'exit', code: 0 });
      expect(await result).toBe(1);
      expect(diagnostic.join('')).toMatch(/exceeded 8 buffered bytes.*detached/);
      expect(stdin.setRawMode).toHaveBeenLastCalledWith(false);
      stdout.emit('drain');
      expect(stdout.write).toHaveBeenCalledTimes(1);
      expect(stdout.listenerCount('drain')).toBe(0);
    });
  });

  it('lets output arriving during shutdown drain before restoring the terminal', async () => {
    await session(async ({ socket, stdout, stdin, result }) => {
      socket.sendRaw(frame(1));
      socket.emitError();
      await Promise.resolve();
      socket.sendRaw(frame(2));
      stdout.emit('drain');
      expect(stdin.setRawMode).not.toHaveBeenCalledWith(false);
      stdout.emit('drain');
      // No exit frame came, so the status is unknown: 255, never 0 (OPL-5637).
      expect(await result).toBe(255);
      expect(stdout.write).toHaveBeenCalledTimes(2);
    });
  });

  // OPL-5637: each of these ends the session without the shell's status, and
  // used to exit 0 — so `mandala terminal vm < build.sh && ./deploy.sh` deployed
  // after a build nobody saw finish.
  describe('a session that ends without the shell status', () => {
    const ends = async (frames: unknown[]) => {
      let code = -1;
      let said = '';
      let saidBeforeRestore = -1;
      await session(async ({ socket, stdin, diagnostic, result }) => {
        stdin.setRawMode.mockImplementation((on: boolean) => {
          if (!on) saidBeforeRestore = diagnostic.length;
        });
        for (const f of frames) socket.send(f);
        socket.emitClose();
        code = await result;
        said = diagnostic.join('');
      });
      // Said once the terminal is out of raw mode, where a newline still
      // returns the carriage.
      expect(saidBeforeRestore).toBe(0);
      return { code, said };
    };

    it('reports 255 for a link that closed with no exit frame', async () => {
      const { code, said } = await ends([]);
      expect(code).toBe(255);
      expect(said).toBe('mandala: detached — run the same command to reattach; reporting 255\n');
    });

    it('reports 255, with the reason, for a session another connection took', async () => {
      const { code, said } = await ends([{ type: 'detached', reason: 'attached elsewhere' }]);
      expect(code).toBe(255);
      expect(said).toBe(
        'mandala: detached (attached elsewhere) — run the same command to reattach; reporting 255\n',
      );
      expect((await ends([{ type: 'detached' }])).code).toBe(255);
    });

    it('reports 255 and prints the refusal the server sent after the upgrade', async () => {
      const { code, said } = await ends([
        { type: 'error', message: 'too many terminal sessions on this computer' },
      ]);
      expect(code).toBe(255);
      expect(said).toBe('mandala: too many terminal sessions on this computer; reporting 255\n');
    });

    it('shows an escape in the server text rather than obeying it', async () => {
      const { said } = await ends([{ type: 'error', message: 'no\u001b]52;c;eA==\u0007' }]);
      expect(said).toBe('mandala: no\\u001b]52;c;eA==\\u0007; reporting 255\n');
    });

    it('reports 255 for an exit frame with no readable code', async () => {
      const unreadable = await ends([{ type: 'exit', code: 'x' }]);
      expect(unreadable.code).toBe(255);
      expect(unreadable.said).toBe(
        'mandala: the shell reported an unreadable status "x"; reporting 255\n',
      );
      const missing = await ends([{ type: 'exit' }]);
      expect(missing.code).toBe(255);
      expect(missing.said).toBe(
        'mandala: the shell ended without reporting a status; reporting 255\n',
      );
    });

    it('still passes on a status it did read, and says nothing extra', async () => {
      expect(await ends([{ type: 'exit', code: 3 }])).toEqual({ code: 3, said: '' });
      expect(await ends([{ type: 'exit', code: 0 }])).toEqual({ code: 0, said: '' });
      expect(await ends([{ type: 'exit', code: 0, input_lost: false }])).toEqual({
        code: 0,
        said: '',
      });
    });

    it.each([0, 7])('says so when input was lost, and still passes on exit %i', async (code) => {
      expect(await ends([{ type: 'exit', code, input_lost: true }])).toEqual({
        code,
        said: 'mandala: the shell ended before all the input sent to it was delivered; the rest was discarded\n',
      });
    });
  });

  describe('replayed output', () => {
    const CURSOR = '\x1b[6n';
    const raw = (text: string) => Uint8Array.from(Buffer.from(text, 'latin1')).buffer;
    const replay = async (
      drive: (io: {
        socket: FakeSocket;
        stdin: EventEmitter;
        written: () => string;
        sent: string[];
      }) => Promise<void> | void,
      { isTTY = true, replayWaitMs = 60_000 } = {},
    ) => {
      let shown = '';
      await session(
        async ({ socket, stdin, stdout, result }) => {
          const sent: string[] = [];
          Object.assign(socket, {
            readyState: 1,
            bufferedAmount: 0,
            send: (chunk: Uint8Array) => sent.push(Buffer.from(chunk).toString('latin1')),
          });
          const written = () =>
            stdout.write.mock.calls
              .map(([chunk]) => Buffer.from(chunk).toString('latin1'))
              .join('');
          stdout.write.mockImplementation((_chunk: Uint8Array, complete: () => void) => {
            complete();
            return true;
          });
          await drive({ socket, stdin, written, sent });
          socket.sendRaw(JSON.stringify({ type: 'exit', code: 0 }));
          socket.emitClose();
          expect(await result).toBe(0);
          shown = written();
        },
        undefined,
        { maxQueuedBytes: 1 << 20, replayWaitMs, isTTY },
      );
      return shown;
    };
    const mark = (socket: FakeSocket, type: string) => socket.sendRaw(JSON.stringify({ type }));

    it('leaves out the queries, and passes the same ones once the replay has ended', async () => {
      const shown = await replay(({ socket }) => {
        mark(socket, 'replaying');
        socket.sendRaw(raw(`\x1b[31mred${CURSOR}\x1b[0m`));
        // Split across two frames.
        socket.sendRaw(raw('a\x1b['));
        socket.sendRaw(raw('6nb'));
        mark(socket, 'replayed');
        socket.sendRaw(raw(`live${CURSOR}`));
      });
      expect(shown).toBe(`\x1b[31mred\x1b[0mablive${CURSOR}`);
    });

    it('stops filtering after replayWaitMs when nothing marks the replay', async () => {
      const shown = await replay(
        async ({ socket, written }) => {
          socket.sendRaw(raw(`old${CURSOR}\x1b[`));
          expect(written()).toBe('old');
          // The unfinished sequence held is let go when the wait ends.
          await vi.waitFor(() => expect(written()).toBe('old\x1b['));
          socket.sendRaw(raw(`Hnew${CURSOR}`));
          // A marker after the wait still starts the filter again.
          mark(socket, 'replaying');
          socket.sendRaw(raw(`again${CURSOR}`));
          mark(socket, 'replayed');
        },
        { replayWaitMs: 5 },
      );
      expect(shown).toBe(`old\x1b[Hnew${CURSOR}again`);
    });

    it('has no time limit once the replay is announced', async () => {
      const shown = await replay(
        async ({ socket }) => {
          mark(socket, 'replaying');
          await new Promise((resolve) => setTimeout(resolve, 30));
          socket.sendRaw(raw(`old${CURSOR}`));
          mark(socket, 'replayed');
        },
        { replayWaitMs: 5 },
      );
      expect(shown).toBe('old');
    });

    it('sends keystrokes during the replay, and drops only a focus report', async () => {
      await replay(async ({ socket, stdin, sent }) => {
        mark(socket, 'replaying');
        stdin.emit('data', Buffer.from('ls\r'));
        stdin.emit('data', Buffer.from('\x1b[I'));
        stdin.emit('data', Buffer.from('\x1b[A'));
        expect(sent).toEqual(['ls\r', '\x1b[A']);
        mark(socket, 'replayed');
        await new Promise((resolve) => setImmediate(resolve));
        stdin.emit('data', Buffer.from('\x1b[I'));
        expect(sent).toEqual(['ls\r', '\x1b[A', '\x1b[I']);
      });
    });

    it('writes what it held when the session ends inside the replay', async () => {
      expect(await replay(({ socket }) => socket.sendRaw(raw('end\x1b[')))).toBe('end\x1b[');
    });

    it('leaves output that is not going to a terminal as it came', async () => {
      const shown = await replay(
        ({ socket }) => {
          mark(socket, 'replaying');
          socket.sendRaw(raw(`old${CURSOR}\x05`));
          mark(socket, 'replayed');
        },
        { isTTY: false },
      );
      expect(shown).toBe(`old${CURSOR}\x05`);
    });
  });

  it('keeps an overload during exit shutdown from becoming exit zero', async () => {
    await session(async ({ socket, stdout, result }) => {
      socket.send({ type: 'exit', code: 0 });
      socket.sendRaw(frame(1, 2, 3, 4));
      socket.sendRaw(frame(5, 6, 7, 8));
      socket.sendRaw(frame(9));
      expect(await result).toBe(1);
      stdout.emit('drain');
      expect(stdout.write).toHaveBeenCalledTimes(1);
    });
  });

  for (const failure of ['throw', 'error event']) {
    it(`detaches and restores the terminal on a stdout ${failure}`, async () => {
      await session(async ({ socket, stdout, stdin, diagnostic, result }) => {
        if (failure === 'throw') {
          stdout.write.mockImplementation(() => {
            throw new Error('EPIPE');
          });
        }
        socket.sendRaw(frame(1));
        if (failure === 'error event') stdout.emit('error', new Error('EPIPE'));
        expect(await result).toBe(1);
        expect(socket.closing).toBe(true);
        expect(diagnostic.join('')).toMatch(/EPIPE.*detached/);
        expect(stdin.setRawMode).toHaveBeenLastCalledWith(false);
        stdout.emit('drain');
        expect(stdout.write).toHaveBeenCalledTimes(1);
      });
    });
  }

  it('bounds shutdown when stdout never drains and prevents late-drain writes', async () => {
    vi.useFakeTimers();
    try {
      await session(async ({ socket, stdout, stdin, diagnostic, result }) => {
        socket.sendRaw(frame(1));
        socket.sendRaw(frame(2));
        socket.send({ type: 'exit', code: 0 });
        // Neither the close handshake nor stdout will finish by itself.
        await vi.advanceTimersByTimeAsync(20);
        expect(await result).toBe(1);
        expect(diagnostic.join('')).toMatch(/timed out.*detached/);
        expect(stdin.setRawMode).toHaveBeenLastCalledWith(false);
        stdout.emit('drain');
        socket.sendRaw(frame(3));
        expect(stdout.write).toHaveBeenCalledTimes(1);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('says that input was lost even when stdout never drains', async () => {
    vi.useFakeTimers();
    try {
      await session(async ({ socket, diagnostic, result }) => {
        socket.sendRaw(frame(1));
        socket.send({ type: 'exit', code: 7, input_lost: true });
        await vi.advanceTimersByTimeAsync(20);
        expect(await result).toBe(1);
        const said = diagnostic.join('');
        expect(said).toContain('the shell ended before all the input sent to it was delivered');
        expect(said).toMatch(/timed out.*detached/);
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases queued buffers on failure and makes a captured drain callback inert', async () => {
    let complete!: () => void;
    const stdout = Object.assign(new EventEmitter(), {
      write: vi.fn((_chunk: Uint8Array, callback: () => void) => {
        complete = callback;
        return false;
      }),
    });
    const failed = vi.fn();
    const output = new TerminalOutputQueue(stdout as unknown as NodeJS.WritableStream, failed, 8);
    output.write(new Uint8Array(4));
    const lateDrain = stdout.listeners('drain')[0]!;
    for (let i = 0; i < 1_000; i += 1) output.write(new Uint8Array(0));
    expect(output.pendingBytes).toBe(4);
    output.write(new Uint8Array(4));
    expect(output.pendingBytes).toBe(8);
    output.write(new Uint8Array(1));
    expect(output.pendingBytes).toBe(0);
    expect(failed).toHaveBeenCalledTimes(1);
    await output.drained;
    lateDrain();
    complete();
    output.write(new Uint8Array(1));
    expect(stdout.write).toHaveBeenCalledTimes(1);
    expect(stdout.listenerCount('drain')).toBe(0);
    expect(stdout.listenerCount('error')).toBe(0);
  });

  const heldOutput = (highWaterMark = 65_536) => {
    const completions: ((error?: Error | null) => void)[] = [];
    const written: number[][] = [];
    const stream = new Writable({
      highWaterMark,
      write(chunk: Buffer, _encoding, complete) {
        written.push([...chunk]);
        completions.push(complete);
      },
    });
    return { stream, completions, written };
  };

  it('fails shutdown for an accepted real write that never completes, and ignores its late completion', async () => {
    const { stream, completions, written } = heldOutput();
    await session(async ({ socket, stdin, diagnostic, result }) => {
      socket.sendRaw(frame(1, 2, 3, 4));
      expect(stream.writableNeedDrain).toBe(false);
      expect(stream.writableLength).toBe(4);
      socket.sendRaw(frame(5, 6, 7, 8));
      socket.send({ type: 'exit', code: 0 });
      socket.emitClose();
      await Promise.resolve();
      expect(stdin.setRawMode).not.toHaveBeenCalledWith(false);
      expect(await result).toBe(1);
      expect(diagnostic.join('')).toMatch(/timed out.*detached/);
      expect(stdin.setRawMode).toHaveBeenLastCalledWith(false);
      expect(stream.listenerCount('error')).toBe(1);
      completions.shift()!();
      socket.sendRaw(frame(9));
      expect(written).toEqual([[1, 2, 3, 4]]);
      expect(stream.listenerCount('error')).toBe(0);
    }, stream);
  });

  for (const highWaterMark of [1, 65_536]) {
    it(`waits for real write completion and preserves FIFO with highWaterMark ${highWaterMark}`, async () => {
      const { stream, completions, written } = heldOutput(highWaterMark);
      await session(async ({ socket, stdin, diagnostic, result }) => {
        socket.sendRaw(frame(1, 2, 3, 4));
        socket.sendRaw(frame(5, 6, 7, 8));
        socket.send({ type: 'exit', code: 0 });
        socket.emitClose();
        await Promise.resolve();
        expect(stdin.setRawMode).not.toHaveBeenCalledWith(false);
        expect(written).toEqual([[1, 2, 3, 4]]);
        completions.shift()!();
        expect(written).toEqual([
          [1, 2, 3, 4],
          [5, 6, 7, 8],
        ]);
        expect(stdin.setRawMode).not.toHaveBeenCalledWith(false);
        completions.shift()!();
        expect(await result).toBe(0);
        expect(stream.writableLength).toBe(0);
        expect(diagnostic).toEqual([]);
        expect(stdin.setRawMode).toHaveBeenLastCalledWith(false);
        expect(stream.listenerCount('error')).toBe(0);
      }, stream);
    });
  }

  it('counts accepted unfinished real writes against the aggregate limit', async () => {
    const { stream, completions, written } = heldOutput();
    await session(async ({ socket, diagnostic, result }) => {
      socket.sendRaw(frame(1, 2, 3, 4));
      socket.sendRaw(frame(5, 6, 7, 8));
      socket.sendRaw(frame(9));
      expect(await result).toBe(1);
      expect(diagnostic.join('')).toMatch(/exceeded 8 buffered bytes.*detached/);
      completions.shift()!();
      expect(written).toEqual([[1, 2, 3, 4]]);
    }, stream);
  });

  for (const afterDisposal of [false, true]) {
    it(`handles a real asynchronous write error ${afterDisposal ? 'after disposal' : 'during shutdown'}`, async () => {
      const { stream, completions, written } = heldOutput();
      await session(async ({ socket, stdin, diagnostic, result }) => {
        socket.sendRaw(frame(1, 2, 3, 4));
        socket.sendRaw(frame(5, 6, 7, 8));
        socket.send({ type: 'exit', code: 0 });
        socket.emitClose();
        if (afterDisposal) expect(await result).toBe(1);
        // A real Writable invokes our callback before emitting 'error'. The
        // listener must survive both ordinary and already-abandoned writes.
        completions.shift()!(new Error('async EPIPE'));
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(await result).toBe(1);
        expect(diagnostic.join('')).toMatch(afterDisposal ? /timed out/ : /async EPIPE/);
        expect(stdin.setRawMode).toHaveBeenLastCalledWith(false);
        expect(written).toEqual([[1, 2, 3, 4]]);
        expect(stream.listenerCount('error')).toBe(0);
      }, stream);
    });
  }

  for (const first of ['callback', 'drain']) {
    it(`requires completion and drain before the next write when ${first} happens first`, async () => {
      const completions: (() => void)[] = [];
      const stdout = Object.assign(new EventEmitter(), {
        write: vi.fn((_chunk: Uint8Array, complete: () => void) => {
          completions.push(complete);
          return false;
        }),
      });
      const failed = vi.fn();
      const output = new TerminalOutputQueue(stdout as unknown as NodeJS.WritableStream, failed, 8);
      output.write(new Uint8Array(4));
      output.write(new Uint8Array(4));
      if (first === 'callback') completions.shift()!();
      else stdout.emit('drain');
      expect(stdout.write).toHaveBeenCalledTimes(1);
      expect(output.pendingBytes).toBe(first === 'callback' ? 4 : 8);
      if (first === 'callback') stdout.emit('drain');
      else completions.shift()!();
      expect(stdout.write).toHaveBeenCalledTimes(2);
      completions.shift()!();
      stdout.emit('drain');
      await output.drained;
      expect(output.pendingBytes).toBe(0);
      expect(failed).not.toHaveBeenCalled();
      output.dispose();
    });
  }
});

describe('terminal geometry', () => {
  const ttys = (fds: number[]) => (fd: number) => fds.includes(fd);

  it('measures the terminal on stdin, not on a piped stdout', () => {
    // `mandala terminal dev | tee session.log` — stdin is the window, stdout a pipe.
    expect(terminalFd(ttys([0, 2]))).toBe(0);
  });

  it('falls back past a redirected stdin to the window the output is drawn in', () => {
    expect(terminalFd(ttys([1, 2]))).toBe(1);
    expect(terminalFd(ttys([2]))).toBe(2);
  });

  it('finds no terminal when none of the three is one', () => {
    expect(terminalFd(ttys([]))).toBeUndefined();
  });

  it('keeps looking past a descriptor isatty refuses to answer for', () => {
    const refuses = (fd: number) => {
      if (fd < 2) throw new Error('bad file descriptor');
      return true;
    };
    expect(terminalFd(refuses)).toBe(2);
  });

  it('reads the geometry off the descriptor it was given', () => {
    const sizes: Record<number, { columns: number; rows: number }> = {
      0: { columns: 203, rows: 51 },
      1: { columns: 80, rows: 24 },
    };
    expect(terminalSize(0, (fd) => sizes[fd])).toEqual({ cols: 203, rows: 51 });
  });

  it('falls back to the broker default when there is no terminal to measure', () => {
    expect(terminalSize(undefined, () => ({ columns: 203, rows: 51 }))).toEqual({
      cols: 80,
      rows: 24,
    });
  });

  it('falls back per half, so a partial answer is still half an answer', () => {
    expect(terminalSize(0, () => undefined)).toEqual({ cols: 80, rows: 24 });
    expect(terminalSize(0, () => ({ columns: 203 }))).toEqual({ cols: 203, rows: 24 });
    // Nothing the guest could use as a width: zero, a fraction, a missing ioctl
    // reported as NaN. The default is a size; these are not.
    expect(terminalSize(0, () => ({ columns: 0, rows: 51 }))).toEqual({ cols: 80, rows: 51 });
    expect(terminalSize(0, () => ({ columns: 100.5, rows: Number.NaN }))).toEqual({
      cols: 80,
      rows: 24,
    });
  });
});

describe('terminalSessionUrl', () => {
  const base = 'wss://host/api/v1/computers/c1/terminal';

  it('names nothing when the session is the default and there is no terminal', () => {
    expect(terminalSessionUrl(base, 'main')).toBe(base);
  });

  it('carries the initial geometry, which the broker cannot learn any later way', () => {
    expect(terminalSessionUrl(base, 'main', { cols: 203, rows: 51 })).toBe(
      `${base}?cols=203&rows=51`,
    );
  });

  it('joins onto an endpoint that already carries a query', () => {
    expect(terminalSessionUrl(`${base}?token=abc`, 'build', { cols: 203, rows: 51 })).toBe(
      `${base}?token=abc&session=build&cols=203&rows=51`,
    );
  });

  it('escapes a session name that would otherwise be two parameters', () => {
    expect(terminalSessionUrl(base, 'a&b=c')).toBe(`${base}?session=a%26b%3Dc`);
  });
});

describe('remoteSide', () => {
  it('reads <computer>:/path as the guest side', () => {
    expect(remoteSide('demo:/home/user/out.txt')).toEqual({
      target: 'demo',
      path: '/home/user/out.txt',
    });
  });

  it('leaves a local path with a colon in it alone', () => {
    // scp's own rule: a colon marks the remote side unless a `/` comes before
    // it, so ./odd:name stays a local file.
    expect(remoteSide('./odd:name')).toBeUndefined();
    expect(remoteSide('/abs/odd:name')).toBeUndefined();
    expect(remoteSide('plain.txt')).toBeUndefined();
  });

  it('does not read a leading colon as a computer with no name', () => {
    expect(remoteSide(':/path')).toBeUndefined();
  });

  it('keeps a colon inside the guest path', () => {
    expect(remoteSide('demo:/var/log/a:b')).toEqual({ target: 'demo', path: '/var/log/a:b' });
  });

  it('reads a computer with no path, so the caller can be told to give one', () => {
    expect(remoteSide('demo:')).toEqual({ target: 'demo', path: '' });
  });

  it('reads a Windows drive letter as the local side, not a computer named C', () => {
    // Without this, an absolute local path could not be spelled on either side
    // of a copy from a Windows host: C:\out.txt has no '/' before its colon.
    expect(remoteSide('C:\\out.txt')).toBeUndefined();
    expect(remoteSide('c:/temp/out.txt')).toBeUndefined();
  });

  it('reads a backslash before the colon as the path separator it is', () => {
    // The Windows spelling of ./odd:name must stay a local file too.
    expect(remoteSide('.\\odd:name')).toBeUndefined();
    expect(remoteSide('C:\\dir\\odd:name')).toBeUndefined();
  });

  it('still reads a Windows guest path on a named computer as remote', () => {
    // The exemption is for the local side only; vm-1:C:\out.txt names a file
    // on a Windows guest and must keep working.
    expect(remoteSide('vm-1:C:\\out.txt')).toEqual({ target: 'vm-1', path: 'C:\\out.txt' });
  });
});

describe('guestDestination', () => {
  it('takes a guest basename using either path separator', () => {
    expect(guestBasename('/home/dev/notes.txt')).toBe('notes.txt');
    expect(guestBasename('C:\\Users\\dev\\notes.txt')).toBe('notes.txt');
  });

  it('does not treat a trailing separator as an empty name', () => {
    expect(guestBasename('/tmp/')).toBe('tmp');
    expect(guestBasename('C:\\Users\\dev\\')).toBe('dev');
  });

  it('refuses a dot segment, which is not a name (OPL-4215)', () => {
    // The caller builds a LOCAL destination out of this — `join(destDir, name)`
    // when the destination is a directory, the way scp does — and
    // `join('./out', '..')` is the parent. `mandala scp vm:/tmp/.. ./out/`
    // therefore wrote outside the directory that was named. `pathId` already
    // refuses both spellings for URL segments, for the same reason.
    expect(guestBasename('/tmp/..')).toBe('');
    expect(guestBasename('/tmp/.')).toBe('');
    expect(guestBasename('..')).toBe('');
    expect(guestBasename('C:\\Users\\dev\\..')).toBe('');
    // A name that merely CONTAINS dots is a name.
    expect(guestBasename('/tmp/..notes')).toBe('..notes');
    expect(guestBasename('/tmp/a.b')).toBe('a.b');
  });

  it('appends the source basename to a directory, on either separator', () => {
    // A Windows guest is spelled with backslashes, and read as a filename that
    // destination is a path the platform cannot write.
    expect(guestDestination('/tmp/', 'local/notes.txt')).toBe('/tmp/notes.txt');
    expect(guestDestination('C:\\Users\\dev\\', 'local/notes.txt')).toBe(
      'C:\\Users\\dev\\notes.txt',
    );
  });

  it('leaves a destination that names a file alone', () => {
    expect(guestDestination('/tmp/other.txt', 'notes.txt')).toBe('/tmp/other.txt');
    expect(guestDestination('C:\\Users\\dev\\other.txt', 'notes.txt')).toBe(
      'C:\\Users\\dev\\other.txt',
    );
  });
});

describe('uploadSize', () => {
  it('refuses a short write reported as success', () => {
    expect(() => uploadSize(10, 9)).toThrow(/incomplete/);
    expect(uploadSize(10, 10)).toBe('10 bytes');
    expect(uploadSize(10)).toBe('10 bytes sent');
  });
});

describe('argument handling', () => {
  const run = async (argv: string[]) => {
    const { main } = await import('../src/cli.js');
    const written: string[] = [];
    const realOut = process.stdout.write.bind(process.stdout);
    const realErr = process.stderr.write.bind(process.stderr);
    process.stdout.write = ((s: string) => {
      written.push(String(s));
      return true;
    }) as never;
    process.stderr.write = ((s: string) => {
      written.push(String(s));
      return true;
    }) as never;
    try {
      return { code: await main(argv), out: written.join('') };
    } finally {
      process.stdout.write = realOut;
      process.stderr.write = realErr;
    }
  };

  it('prints usage and fails when given nothing', async () => {
    const { code, out } = await run([]);
    expect(code).toBe(2);
    expect(out).toContain('mandala terminal');
    expect(out).toContain('mandala scp');
  });

  it('prints usage and succeeds when asked for help', async () => {
    expect((await run(['--help'])).code).toBe(0);
    expect((await run(['terminal', '--help'])).code).toBe(0);
    expect((await run(['terminal', '-h'])).code).toBe(0);
    expect((await run(['scp', '--help'])).code).toBe(0);
    expect((await run(['scp', '-h'])).code).toBe(0);
  });

  it('names an unknown command rather than guessing', async () => {
    const { code, out } = await run(['sync', 'a', 'b']);
    expect(code).toBe(2);
    expect(out).toContain('unknown command sync');
  });

  it('refuses an scp with no guest side, and one with two', async () => {
    for (const args of [
      ['scp', 'a.txt', 'b.txt'],
      ['scp', 'demo:/a', 'other:/b'],
    ]) {
      const { code, out } = await run(args);
      expect(code).toBe(1);
      expect(out).toContain('exactly one side must be a computer');
    }
  });

  it('refuses an scp missing an operand', async () => {
    const { code, out } = await run(['scp', 'demo:/a']);
    expect(code).toBe(2);
    expect(out).toContain('mandala scp <src> <dst>');
  });

  it('refuses extra scp operands instead of dropping them', async () => {
    const { code, out } = await run(['scp', 'a.txt', 'demo:/a', 'ignored.txt']);
    expect(code).toBe(2);
    expect(out).toContain('mandala scp <src> <dst>');
  });

  it('refuses a terminal with no computer', async () => {
    const { code, out } = await run(['terminal']);
    expect(code).toBe(2);
    expect(out).toContain('mandala terminal <computer>');
  });

  it('refuses --session with nothing after it', async () => {
    const { code, out } = await run(['terminal', 'demo', '--session']);
    expect(code).toBe(2);
    expect(out).toContain('--session needs a name');
  });

  it('refuses an empty equals-form session name', async () => {
    const { code, out } = await run(['terminal', 'demo', '--session=']);
    expect(code).toBe(2);
    expect(out).toContain('--session needs a name');
  });

  it('keeps the stack of an internal fault, which every DOMException carries a code for', async () => {
    // The catch tested `'code' in err`, written for a Node SystemError. Every
    // DOMException carries a NUMERIC legacy `code` on its prototype, so it took
    // that branch too and printed as a bare one-liner under a comment saying a
    // non-SDK fault deserves its stack. This is the concrete instance: a
    // malformed terminal URL makes `new WebSocket(url)` throw code 12, and the
    // user saw `mandala: hash` with nothing to locate it.
    const computer = { ...COMPUTER, vnc: { ...COMPUTER.vnc, terminal_url: 'ws://host/t#frag' } };
    const savedKey = process.env.MANDALA_API_KEY;
    const savedBase = process.env.MANDALA_BASE_URL;
    const savedFetch = globalThis.fetch;
    process.env.MANDALA_API_KEY = 'com_test';
    process.env.MANDALA_BASE_URL = BASE;
    globalThis.fetch = recorder((call) =>
      call.path === `/computers/${COMPUTER.name}`
        ? json({ error: 'no such computer ID' }, { status: 404 })
        : json(call.path === '/computers' ? [computer] : computer),
    ).fetch;
    try {
      const thrown = await run(['terminal', 'demo']).catch((e) => e);
      expect(thrown).toBeInstanceOf(DOMException);
      expect(typeof (thrown as DOMException).code).toBe('number');
    } finally {
      globalThis.fetch = savedFetch;
      if (savedKey === undefined) delete process.env.MANDALA_API_KEY;
      else process.env.MANDALA_API_KEY = savedKey;
      if (savedBase === undefined) delete process.env.MANDALA_BASE_URL;
      else process.env.MANDALA_BASE_URL = savedBase;
    }
  });

  it('refuses a terminal carrying a command rather than silently dropping it', async () => {
    // `mandala terminal vm ls -la` reads like the ssh idiom and this command
    // does not have it. Ignoring the tail opened an interactive shell instead, which
    // looks like it worked.
    const { code, out } = await run(['terminal', 'demo', 'ls']);
    expect(code).toBe(2);
    expect(out).toContain('runs no command');
  });

  it('answers ssh --help offline, and never opens the websocket terminal for ssh', async () => {
    const { main } = await import('../src/cli.js');
    for (const [args, code, wanted] of [
      [['ssh', '--help'], 0, 'OpenSSH session through the Mandala gateway'],
      [['ssh'], 2, 'mandala ssh <computer> [ssh-args...]'],
      [['ssh', '--session', 'x', 'demo'], 2, 'unknown option --session'],
    ] as const) {
      let out = '';
      let err = '';
      const result = await main([...args], {
        env: {},
        stdout: {
          write: ((s: unknown) => {
            out += s;
            return true;
          }) as NodeJS.WritableStream['write'],
        },
        stderr: {
          write: ((s: unknown) => {
            err += s;
            return true;
          }) as NodeJS.WritableStream['write'],
        },
        createClient: () => {
          throw new Error('ssh must not create a client here');
        },
      });
      expect(result).toBe(code);
      expect(out + err).toContain(wanted);
      expect(out + err).not.toContain('terminal session');
    }
  });
});

/**
 * The terminal loop, driven end to end against a fake socket and a fake platform.
 *
 * Worth the setup for one thing the pure parts cannot show: what `mandala terminal`
 * RETURNS, which is the number a shell reads as success or failure.
 */
describe('the exit code a session reports', () => {
  const terminalWith = async (frame: unknown): Promise<number> => {
    const savedKey = process.env.MANDALA_API_KEY;
    const savedBase = process.env.MANDALA_BASE_URL;
    const savedFetch = globalThis.fetch;
    const savedWS = globalThis.WebSocket;
    process.env.MANDALA_API_KEY = 'com_test';
    process.env.MANDALA_BASE_URL = BASE;
    globalThis.fetch = recorder((call) =>
      call.path === `/computers/${COMPUTER.name}`
        ? json({ error: 'no such computer ID' }, { status: 404 })
        : json(call.path === '/computers' ? [COMPUTER] : COMPUTER),
    ).fetch;
    globalThis.WebSocket = class extends FakeSocket {
      binaryType = 'blob';
      constructor(url: string) {
        super(url);
        // On a microtask, not in the constructor: the loop registers its
        // listeners after `new WebSocket(...)` returns, and a socket that
        // opened synchronously would fire into nothing.
        queueMicrotask(() => {
          this.emitOpen();
          // A tick later than the open: the message listener is registered
          // only once waitForWebSocketOpen has resolved, so a frame sent in the
          // same turn would be delivered to nobody.
          setTimeout(() => {
            this.sendRaw(JSON.stringify(frame));
            this.emitClose();
          }, 0);
        });
      }
    } as unknown as typeof WebSocket;
    try {
      const { main } = await import('../src/cli.js');
      return await main(['terminal', 'demo']);
    } finally {
      globalThis.WebSocket = savedWS;
      globalThis.fetch = savedFetch;
      if (savedKey === undefined) delete process.env.MANDALA_API_KEY;
      else process.env.MANDALA_API_KEY = savedKey;
      if (savedBase === undefined) delete process.env.MANDALA_BASE_URL;
      else process.env.MANDALA_BASE_URL = savedBase;
    }
  };

  it('passes an ordinary code through', async () => {
    expect(await terminalWith({ type: 'exit', code: 0 })).toBe(0);
    expect(await terminalWith({ type: 'exit', code: 3 })).toBe(3);
    expect(await terminalWith({ type: 'exit', code: '7' })).toBe(7);
  });

  it('refuses a code process.exit cannot carry, rather than letting it wrap', async () => {
    // process.exit takes the low byte, so 256 arrived at the shell as 0 — a
    // guest failure reported as the success `mandala terminal vm cmd && next` acts
    // on. -1 wrapping to 255 is at least still a failure; this one inverts.
    // Refused as 255, the unknown-status exit, not 1 (OPL-5637).
    expect(await terminalWith({ type: 'exit', code: 256 })).toBe(255);
    expect(await terminalWith({ type: 'exit', code: -1 })).toBe(255);
    expect(await terminalWith({ type: 'exit', code: 'x' })).toBe(255);
    expect(await terminalWith({ type: 'exit', code: 1.5 })).toBe(255);
    expect(await terminalWith({ type: 'exit', code: true })).toBe(255);
  });

  it('never reports 0 for a session that ended without the shell status (OPL-5637)', async () => {
    expect(await terminalWith({ type: 'detached', reason: 'attached elsewhere' })).toBe(255);
    expect(
      await terminalWith({ type: 'error', message: 'too many terminal sessions on this computer' }),
    ).toBe(255);
    expect(await terminalWith({ type: 'resize', cols: 80, rows: 24 })).toBe(255);
  });
});

describe('scp upload', () => {
  const uploadWith = async (
    local: string,
    respond: Parameters<typeof recorder>[0],
  ): Promise<ReturnType<typeof recorder>> => {
    const rec = recorder((call) =>
      call.path === `/computers/${COMPUTER.name}`
        ? json({ error: 'no such computer ID' }, { status: 404 })
        : respond(call),
    );
    const savedKey = process.env.MANDALA_API_KEY;
    const savedBase = process.env.MANDALA_BASE_URL;
    const savedFetch = globalThis.fetch;
    process.env.MANDALA_API_KEY = 'com_test';
    process.env.MANDALA_BASE_URL = BASE;
    globalThis.fetch = rec.fetch;
    const realErr = process.stderr.write.bind(process.stderr);
    process.stderr.write = (() => true) as never;
    try {
      const { main } = await import('../src/cli.js');
      expect(await main(['scp', local, 'demo:/tmp/out.bin'])).toBe(0);
      return rec;
    } finally {
      process.stderr.write = realErr;
      globalThis.fetch = savedFetch;
      if (savedKey === undefined) delete process.env.MANDALA_API_KEY;
      else process.env.MANDALA_API_KEY = savedKey;
      if (savedBase === undefined) delete process.env.MANDALA_BASE_URL;
      else process.env.MANDALA_BASE_URL = savedBase;
    }
  };

  it('declares the length of the file it opened, not one measured before the resolve', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mandala-scp-'));
    try {
      const local = join(dir, 'build.log');
      await writeFile(local, 'x'.repeat(10));
      // The file grows while the computer is being resolved — a log still being
      // written, a build output not finished. Measured before that round trip
      // and streamed after it, the declared count described a file that had
      // already moved on, and undici refuses a body that disagrees with its own
      // Content-Length with a bare `fetch failed`. The platform is no more
      // forgiving: it treats the declared number as a promise.
      const rec = await uploadWith(local, async (call) => {
        if (call.path === '/computers') {
          await writeFile(local, 'x'.repeat(25));
          return json([COMPUTER]);
        }
        return json({ bytes: 25 });
      });
      const put = rec.calls.find((c) => c.method === 'PUT')!;
      expect(put.raw).toHaveLength(25);
      expect(put.headers['Content-Length']).toBe('25');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('scp download', () => {
  /** A computer whose file arrives in as many windows as the platform sends. */
  const paging = (windows: Uint8Array[]) => {
    let offset = 0;
    return {
      async *readFileChunks(): AsyncGenerator<FileChunk> {
        for (const bytes of windows) {
          yield { bytes, offset, total: 99, partial: true, seekable: true };
          offset += bytes.length;
        }
      },
    };
  };

  const inTempDir = async (body: (dir: string) => Promise<void>): Promise<void> => {
    const dir = await mkdtemp(join(tmpdir(), 'mandala-scp-'));
    try {
      await body(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  it('writes every window end to end, so a paged file lands whole', async () => {
    // The copy a single read could not make: over the ceiling, so it arrives in
    // windows, and nothing but the window in hand is ever held.
    await inTempDir(async (dir) => {
      const local = join(dir, 'big.bin');
      const windows = [Uint8Array.from([1, 2, 3]), Uint8Array.from([4, 5]), Uint8Array.from([6])];
      const written = await download(paging(windows), '/tmp/big.bin', local);
      expect(written).toBe(6);
      expect(new Uint8Array(await readFile(local))).toEqual(Uint8Array.from([1, 2, 3, 4, 5, 6]));
    });
  });

  it('leaves what arrived on disk when the transfer stops part-way', async () => {
    // scp's and curl's own behaviour: the bytes that landed are the file's own
    // first bytes, and the message says what stopped. Deleting them would throw
    // away the only evidence of how far it got.
    await inTempDir(async (dir) => {
      const local = join(dir, 'part.bin');
      const computer = {
        async *readFileChunks(): AsyncGenerator<FileChunk> {
          yield {
            bytes: Uint8Array.from([1, 2, 3]),
            offset: 0,
            total: 99,
            partial: true,
            seekable: true,
          };
          throw new Error('the guest stopped answering');
        },
      };
      await expect(download(computer, '/tmp/part.bin', local)).rejects.toThrow(/stopped answering/);
      expect(new Uint8Array(await readFile(local))).toEqual(Uint8Array.from([1, 2, 3]));
    });
  });

  it('preserves an existing destination when the remote read fails before its first chunk', async () => {
    await inTempDir(async (dir) => {
      const local = join(dir, 'existing.bin');
      const original = Uint8Array.from([9, 8, 7]);
      await writeFile(local, original);
      const computer = {
        async *readFileChunks(): AsyncGenerator<FileChunk> {
          yield* [];
          throw new Error('the guest file does not exist');
        },
      };

      await expect(download(computer, '/tmp/missing.bin', local)).rejects.toThrow(/does not exist/);
      expect(new Uint8Array(await readFile(local))).toEqual(original);
    });
  });

  it('retries an unwritten suffix when a local write is short', async () => {
    const persisted: number[] = [];
    const calls: Array<{ offset: number; length: number }> = [];
    const out = {
      async write(buffer: Uint8Array, offset = 0, length = buffer.length - offset) {
        calls.push({ offset, length });
        const bytesWritten = Math.min(2, length);
        persisted.push(...buffer.subarray(offset, offset + bytesWritten));
        return { bytesWritten };
      },
    };

    await writeFully(out, Uint8Array.from([1, 2, 3, 4, 5]));

    expect(persisted).toEqual([1, 2, 3, 4, 5]);
    expect(calls).toEqual([
      { offset: 0, length: 5 },
      { offset: 2, length: 3 },
      { offset: 4, length: 1 },
    ]);
  });

  it('writes an empty file for a file with nothing in it', async () => {
    // An empty file pages to no windows at all, and the copy still has to
    // produce something: `scp vm:/empty .` that leaves no file is a copy that
    // silently did not happen.
    await inTempDir(async (dir) => {
      const local = join(dir, 'empty.bin');
      await writeFile(local, 'not empty');
      expect(await download(paging([]), '/tmp/empty.bin', local)).toBe(0);
      expect(await readFile(local)).toHaveLength(0);
    });
  });
});

describe('mandala terminal --session', () => {
  // A session name the server would refuse is refused here, before anything is
  // sent: the server's refusal comes on the upgrade, where Node's WebSocket
  // cannot show its status, and retrying never helps.
  async function terminal(session: string) {
    const { main } = await import('../src/cli.js');
    const { Client } = await import('../src/index.js');
    const rec = recorder(() => json(COMPUTER));
    const stderr: string[] = [];
    // Throws on construction: a test that reaches the connect stops there.
    const sockets = vi.fn(function noSocket(_url: string) {
      throw new Error('no sockets in this test');
    });
    const original = globalThis.WebSocket;
    globalThis.WebSocket = sockets as unknown as typeof WebSocket;
    try {
      const code = await main(['terminal', 'vm-1', '-s', session], {
        env: { MANDALA_API_KEY: 'k' },
        stdout: { write: (() => true) as NodeJS.WritableStream['write'] },
        stderr: {
          write: ((s: string | Uint8Array) => {
            stderr.push(String(s));
            return true;
          }) as NodeJS.WritableStream['write'],
        },
        createClient: () => new Client({ apiKey: 'k', baseUrl: BASE, fetch: rec.fetch }),
      });
      return { code, err: stderr.join(''), calls: rec.calls.length, sockets: sockets.mock.calls };
    } catch (error) {
      // An unexpected error escapes main; the socket stub's is one.
      return {
        code: undefined,
        err: String(error),
        calls: rec.calls.length,
        sockets: sockets.mock.calls,
      };
    } finally {
      globalThis.WebSocket = original;
    }
  }

  it.each([
    ['a space', 'my session'],
    ['33 characters', 'a'.repeat(33)],
    ['a slash', 'a/b'],
  ])('refuses a name with %s before any network call', async (_, session) => {
    const r = await terminal(session);
    expect(r.code).toBe(2);
    expect(r.err).toContain("1-32 characters of letters, digits, '.', '_' or '-'");
    expect(r.calls).toBe(0);
    expect(r.sockets).toEqual([]);
  });

  it('lets a name of the allowed characters through to the connect', async () => {
    const r = await terminal('build_2.log-a');
    expect(r.err).not.toContain('1-32 characters');
    expect(r.calls).toBeGreaterThan(0);
    expect(r.sockets).toHaveLength(1);
    expect(String(r.sockets[0]?.[0])).toContain('session=build_2.log-a');
  });
});
