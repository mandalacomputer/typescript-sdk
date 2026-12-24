/**
 * The socket credential in `Sec-WebSocket-Protocol` (OPL-7236).
 *
 * Where a computer's `vnc` object says `subprotocol_auth: true`, the terminal
 * and the event stream open their URL without `token` and offer
 * `[<own protocol>, mandala.auth.<base64url credential>]`; where it does not,
 * they open the URL exactly as given and offer nothing. The credential comes
 * from its field (`vnc.token`), not from the URL (OPL-7286), so a URL with no
 * `token` opens the same way. A caller's own socket factory keeps the URL form
 * unless it says it takes `protocols`, or the URL has no `token` to keep.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { Client, type ComputerEvent, globalEventSocket } from '../src/index.js';
import { toVncConnect, vncSubprotocolAuth } from '../src/models.js';
import { authProtocol, socketTarget } from '../src/socket-auth.js';
import { BASE, COMPUTER, EVENTS_HELLO, FakeSocket, json, recorder } from './harness.js';

/** Distinctive enough that finding it in output means it leaked. */
const CREDENTIAL = 'tok-SECRET+/=9';
const ENCODED = encodeURIComponent(CREDENTIAL);

/**
 * A computer whose `vnc` says `subprotocol_auth: flag`. `inUrl` is what the
 * returned URLs carry in `token`: the credential (today's platform), nothing
 * (a platform that has taken it out), or a different value.
 */
const withFlag = (flag: boolean | undefined, inUrl: string | null = ENCODED) => {
  const q = inUrl === null ? '' : `?token=${inUrl}`;
  return {
    ...COMPUTER,
    vnc: {
      ...COMPUTER.vnc,
      token: CREDENTIAL,
      url: `wss://host/vnc${q}`,
      terminal_url: `wss://host/terminal${q}`,
      events_url: `wss://host/events${q}`,
      ...(flag === undefined ? {} : { subprotocol_auth: flag }),
    },
  };
};

const fromB64url = (s: string): string =>
  new TextDecoder().decode(
    Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
  );

describe('the credential entry', () => {
  it('is base64url without padding', () => {
    expect(authProtocol('a')).toBe('mandala.auth.YQ');
    expect(authProtocol('ab')).toBe('mandala.auth.YWI');
    // `+` and `/` in standard base64 become `-` and `_`.
    expect(authProtocol('ûÿ')).not.toMatch(/[+/=]/);
  });

  it('round-trips a view token and a credential with URL-special bytes', () => {
    for (const cred of ['view-0123456789abcdef', CREDENTIAL, 'ünïcode']) {
      const entry = authProtocol(cred);
      expect(entry.startsWith('mandala.auth.')).toBe(true);
      expect(entry).not.toContain('=');
      expect(fromB64url(entry.slice('mandala.auth.'.length))).toBe(cred);
    }
  });
});

describe('socketTarget', () => {
  it('leaves the URL alone and offers nothing without the flag', () => {
    const url = 'wss://h/terminal?token=t&session=x';
    expect(socketTarget(url, 'mandala.v1', false)).toEqual({ url });
  });

  it('takes out only token, keeps every other parameter byte for byte', () => {
    expect(
      socketTarget('wss://h/terminal?session=a%2Fb&token=t%2B1&cols=80', 'mandala.v1', true),
    ).toEqual({
      url: 'wss://h/terminal?session=a%2Fb&cols=80',
      protocols: ['mandala.v1', authProtocol('t+1')],
    });
    expect(socketTarget('wss://h/events?token=a', 'mandala.v1', true)).toEqual({
      url: 'wss://h/events',
      protocols: ['mandala.v1', 'mandala.auth.YQ'],
    });
    expect(socketTarget('wss://h/vnc?token=a', 'binary', true).protocols).toEqual([
      'binary',
      'mandala.auth.YQ',
    ]);
  });

  it('falls back to the URL form when there is nothing unambiguous to move', () => {
    for (const url of [
      'wss://h/events',
      'wss://h/events?since=1',
      'wss://h/events?token=a&token=b',
      'wss://h/events?token=%E0%A4%A',
      'wss://h/events?token=',
    ]) {
      expect(socketTarget(url, 'mandala.v1', true)).toEqual({ url });
    }
  });
});

describe('socketTarget with the credential from its field', () => {
  const want = (url: string) => ({ url, protocols: ['mandala.v1', authProtocol(CREDENTIAL)] });

  it('opens a URL with no token, which is the normal case', () => {
    expect(socketTarget('wss://h/events', 'mandala.v1', true, CREDENTIAL)).toEqual(
      want('wss://h/events'),
    );
    expect(
      socketTarget('wss://h/terminal?session=a%2Fb&cols=80', 'mandala.v1', true, CREDENTIAL),
    ).toEqual(want('wss://h/terminal?session=a%2Fb&cols=80'));
  });

  it('gives the same wire result whether or not the URL carries the token', () => {
    expect(
      socketTarget(`wss://h/terminal?token=${ENCODED}&session=x`, 'mandala.v1', true, CREDENTIAL),
    ).toEqual(socketTarget('wss://h/terminal?session=x', 'mandala.v1', true, CREDENTIAL));
  });

  it('sends the field when the URL says something else, and takes every token out', () => {
    // The platform reads a URL's `token` before the header, so leaving any in
    // would send the URL's credential rather than the field's.
    for (const url of [
      'wss://h/events?token=other&since=1',
      'wss://h/events?token=a&since=1&token=b',
      'wss://h/events?token=%E0%A4%A&since=1',
      'wss://h/events?token=&since=1',
    ]) {
      expect(socketTarget(url, 'mandala.v1', true, CREDENTIAL)).toEqual(
        want('wss://h/events?since=1'),
      );
    }
  });

  it('leaves the URL alone without the flag, whatever the field says', () => {
    for (const url of ['wss://h/events', `wss://h/events?token=${ENCODED}`]) {
      expect(socketTarget(url, 'mandala.v1', false, CREDENTIAL)).toEqual({ url });
    }
  });

  it('reads the URL only when there is no field', () => {
    expect(socketTarget('wss://h/events?token=a', 'mandala.v1', true, '')).toEqual({
      url: 'wss://h/events',
      protocols: ['mandala.v1', 'mandala.auth.YQ'],
    });
    expect(socketTarget('wss://h/events', 'mandala.v1', true, undefined)).toEqual({
      url: 'wss://h/events',
    });
  });
});

describe('the model', () => {
  it('reads subprotocol_auth, false when absent', () => {
    expect(toVncConnect(withFlag(true).vnc)?.subprotocolAuth).toBe(true);
    expect(toVncConnect(withFlag(false).vnc)?.subprotocolAuth).toBe(false);
    expect(toVncConnect(withFlag(undefined).vnc)?.subprotocolAuth).toBe(false);
    expect(
      toVncConnect({ ...withFlag(undefined).vnc, subprotocol_auth: 'yes' })?.subprotocolAuth,
    ).toBe(false);
    expect(vncSubprotocolAuth(withFlag(true).vnc)).toBe(true);
    expect(vncSubprotocolAuth(undefined)).toBe(false);
  });
});

/** A global `WebSocket` stand-in that records what it was opened with. */
type Opened = { url: string; protocols: unknown; args: number };
const savedWS = globalThis.WebSocket;
afterEach(() => {
  globalThis.WebSocket = savedWS;
});

function stubGlobalSocket(drive: (s: FakeSocket) => void): Opened[] {
  const opened: Opened[] = [];
  globalThis.WebSocket = class extends FakeSocket {
    static OPEN = 1;
    binaryType = 'blob';
    constructor(...args: unknown[]) {
      super(args[0] as string);
      opened.push({ url: args[0] as string, protocols: args[1], args: args.length });
      queueMicrotask(() => drive(this));
    }
  } as unknown as typeof WebSocket;
  return opened;
}

const computerWith = async (flag: boolean | undefined, inUrl: string | null = ENCODED) => {
  const payload = withFlag(flag, inUrl);
  const rec = recorder(() => json(payload));
  const c = new Client({ apiKey: 'com_test', baseUrl: BASE, fetch: rec.fetch });
  return c.computers.get('vm-1');
};

const oneEvent = (s: FakeSocket) => {
  s.emitOpen();
  s.send({ ...EVENTS_HELLO, watching: [{ path: '/home/user/p', armed: true }] });
  s.send({
    seq: 1,
    cursor: 'ep-1:2',
    at: '2026-08-31T12:00:00Z',
    type: 'computer.idle',
    computer: 'vm-1',
    source: 'daemon',
    data: { idle_seconds: 5 },
  });
  s.close();
};

async function collect(stream: AsyncIterable<ComputerEvent>): Promise<ComputerEvent[]> {
  const got: ComputerEvent[] = [];
  for await (const ev of stream) got.push(ev);
  return got;
}

describe('the event stream', () => {
  it('moves the credential into the handshake when the computer says it may', async () => {
    const opened = stubGlobalSocket(oneEvent);
    const c = await computerWith(true);
    const got = await collect(
      c.events({ reconnect: false, since: 'ep-1:1', watch: '/home/user/p' }),
    );
    expect(got.map((e) => e.type)).toContain('computer.idle');
    expect(opened).toHaveLength(1);
    const [{ url, protocols }] = opened as [Opened];
    expect(url).toBe('wss://host/events?watch=%2Fhome%2Fuser%2Fp&since=ep-1%3A1');
    expect(url).not.toContain('token');
    expect(protocols).toEqual(['mandala.v1', authProtocol(CREDENTIAL)]);
  });

  it('opens a URL with no token, taking the credential from vnc.token', async () => {
    const opened = stubGlobalSocket(oneEvent);
    const c = await computerWith(true, null);
    const got = await collect(c.events({ reconnect: false, since: 'ep-1:1' }));
    expect(got.map((e) => e.type)).toContain('computer.idle');
    expect(opened).toEqual([
      {
        url: 'wss://host/events?since=ep-1%3A1',
        protocols: ['mandala.v1', authProtocol(CREDENTIAL)],
        args: 2,
      },
    ]);
  });

  it('puts the same thing on the wire whether or not the URL carries the token', async () => {
    const wire: Opened[][] = [];
    for (const inUrl of [ENCODED, null]) {
      const opened = stubGlobalSocket(oneEvent);
      const c = await computerWith(true, inUrl);
      await collect(c.events({ reconnect: false, since: 'ep-1:1' }));
      wire.push(opened);
    }
    expect(wire[0]).toEqual(wire[1]);
  });

  it('sends vnc.token when the URL carries a different token', async () => {
    const opened = stubGlobalSocket(oneEvent);
    const c = await computerWith(true, 'stale-credential');
    await collect(c.events({ reconnect: false }));
    expect(opened).toEqual([
      { url: 'wss://host/events', protocols: ['mandala.v1', authProtocol(CREDENTIAL)], args: 2 },
    ]);
  });

  it('opens a URL with no token as given when the flag is absent', async () => {
    const opened = stubGlobalSocket(oneEvent);
    const c = await computerWith(undefined, null);
    await collect(c.events({ reconnect: false }));
    expect(opened).toEqual([{ url: 'wss://host/events', protocols: undefined, args: 1 }]);
  });

  it('keeps the URL form, and offers nothing, when the flag is absent or false', async () => {
    for (const flag of [undefined, false]) {
      const opened = stubGlobalSocket(oneEvent);
      const c = await computerWith(flag);
      await collect(c.events({ reconnect: false, since: 'ep-1:1' }));
      expect(opened).toEqual([
        { url: `wss://host/events?token=${ENCODED}&since=ep-1%3A1`, protocols: undefined, args: 1 },
      ]);
    }
  });

  it('keeps the URL form for a caller-supplied factory, which receives only a URL', async () => {
    const opened = stubGlobalSocket(oneEvent);
    const urls: string[] = [];
    const c = await computerWith(true);
    await collect(
      c.events({
        reconnect: false,
        webSocket: (url) => {
          urls.push(url);
          const s = new FakeSocket(url);
          queueMicrotask(() => oneEvent(s));
          return s;
        },
      }),
    );
    expect(urls).toEqual([`wss://host/events?token=${ENCODED}`]);
    expect(opened).toEqual([]);
  });

  /** A factory that records each call's arguments, and serves one event. */
  const recordingFactory = () => {
    const calls: unknown[][] = [];
    const webSocket = (...args: [string, string[]?]) => {
      calls.push(args);
      const s = new FakeSocket(args[0]);
      queueMicrotask(() => oneEvent(s));
      return s;
    };
    return { calls, webSocket };
  };

  it('hands a factory that takes protocols the URL without token and the credential', async () => {
    for (const inUrl of [ENCODED, null, 'stale-credential']) {
      const { calls, webSocket } = recordingFactory();
      const c = await computerWith(true, inUrl);
      await collect(c.events({ reconnect: false, webSocket, webSocketProtocols: true }));
      expect(calls).toEqual([['wss://host/events', ['mandala.v1', authProtocol(CREDENTIAL)]]]);
    }
  });

  it('passes the protocols through globalEventSocket when a wrapper forwards them', async () => {
    for (const inUrl of [ENCODED, null]) {
      const opened = stubGlobalSocket(oneEvent);
      const c = await computerWith(true, inUrl);
      await collect(
        c.events({
          reconnect: false,
          webSocket: (url, protocols) => globalEventSocket(url, protocols),
          webSocketProtocols: true,
        }),
      );
      expect(opened).toEqual([
        { url: 'wss://host/events', protocols: ['mandala.v1', authProtocol(CREDENTIAL)], args: 2 },
      ]);
    }
  });

  it('hands any factory the protocols when the URL has no token to keep', async () => {
    const { calls, webSocket } = recordingFactory();
    const c = await computerWith(true, null);
    await collect(c.events({ reconnect: false, webSocket }));
    expect(calls).toEqual([['wss://host/events', ['mandala.v1', authProtocol(CREDENTIAL)]]]);
  });

  it('hands a factory the URL alone where the computer takes only the URL form', async () => {
    for (const inUrl of [ENCODED, null]) {
      const { calls, webSocket } = recordingFactory();
      const c = await computerWith(false, inUrl);
      await collect(c.events({ reconnect: false, webSocket, webSocketProtocols: true }));
      expect(calls).toEqual([[`wss://host/events${inUrl === null ? '' : `?token=${inUrl}`}`]]);
    }
  });

  it('says nothing about the credential entry when the handshake fails', async () => {
    for (const inUrl of [ENCODED, null]) {
      stubGlobalSocket((s) => {
        s.emitError();
        s.emitClose();
      });
      const c = await computerWith(true, inUrl);
      const err = await collect(c.events({ reconnect: false })).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(Error);
      const text = `${String(err)} ${(err as Error).stack ?? ''}`;
      expect(text).not.toContain('mandala.auth.');
      expect(text).not.toContain(authProtocol(CREDENTIAL).slice('mandala.auth.'.length));
      expect(text).not.toContain(CREDENTIAL);
      expect(text).not.toContain(ENCODED);
    }
  });
});

describe('mandala terminal', () => {
  const terminal = async (
    flag: boolean | undefined,
    drive: (s: FakeSocket) => void,
    inUrl: string | null = ENCODED,
    extra: Record<string, unknown> = {},
  ) => {
    const opened = stubGlobalSocket(drive);
    const payload = { ...withFlag(flag, inUrl), ...extra };
    const rec = recorder((call) =>
      call.path === `/computers/${COMPUTER.name}`
        ? json({ error: 'no such computer ID' }, { status: 404 })
        : json(call.path === '/computers' ? [payload] : payload),
    );
    let out = '';
    const sink = {
      write: ((s: unknown) => {
        out += String(s);
        return true;
      }) as NodeJS.WritableStream['write'],
    };
    const { main } = await import('../src/cli.js');
    const code = await main(['terminal', 'demo', '--session', 'work'], {
      env: {},
      stdout: sink,
      stderr: sink,
      createClient: () => new Client({ apiKey: 'com_test', baseUrl: BASE, fetch: rec.fetch }),
    }).catch((e: unknown) => e);
    return { opened, out, code };
  };

  const exitAtOnce = (s: FakeSocket) => {
    s.emitOpen();
    setTimeout(() => {
      s.sendRaw(JSON.stringify({ type: 'exit', code: 0 }));
      s.emitClose();
    }, 0);
  };

  it('opens the terminal without token and with both subprotocols when the flag is set', async () => {
    const { opened, code } = await terminal(true, exitAtOnce);
    expect(code).toBe(0);
    expect(opened).toHaveLength(1);
    const [{ url, protocols }] = opened as [Opened];
    expect(url).toBe('wss://host/terminal?session=work');
    expect(protocols).toEqual(['mandala.v1', authProtocol(CREDENTIAL)]);
  });

  it('opens a terminal URL with no token, with the credential from vnc.token', async () => {
    for (const inUrl of [null, 'stale-credential']) {
      const { opened, code } = await terminal(true, exitAtOnce, inUrl);
      expect(code).toBe(0);
      expect(opened).toEqual([
        {
          url: 'wss://host/terminal?session=work',
          protocols: ['mandala.v1', authProtocol(CREDENTIAL)],
          args: 2,
        },
      ]);
    }
  });

  it('opens the URL with its token and no subprotocols when the flag is absent', async () => {
    const { opened, code } = await terminal(undefined, exitAtOnce);
    expect(code).toBe(0);
    expect(opened).toEqual([
      { url: `wss://host/terminal?token=${ENCODED}&session=work`, protocols: undefined, args: 1 },
    ]);
  });

  it('says to start a suspended computer, never to stop it, and opens nothing', async () => {
    const { opened, out, code } = await terminal(true, exitAtOnce, ENCODED, {
      status: 'suspended',
    });
    expect(code).toBe(1);
    expect(opened).toEqual([]);
    expect(out).toContain('is suspended');
    expect(out).toContain('start it (mandala computers start vm-1)');
    expect(out).not.toContain('stop it');
  });

  it('says a Windows computer has no terminal, without saying only Linux has', async () => {
    const { out, code } = await terminal(true, exitAtOnce, ENCODED, { os: 'windows', vnc: null });
    expect(code).toBe(1);
    expect(out).toContain('is a Windows computer, which has no terminal');
    expect(out).not.toContain('Linux');
  });

  it('prints neither the credential nor its entry when the handshake fails', async () => {
    for (const inUrl of [ENCODED, null]) {
      const { out, code } = await terminal(
        true,
        (s) => {
          s.emitError();
          s.emitClose();
        },
        inUrl,
      );
      expect(code).not.toBe(0);
      expect(out).toContain('could not reach the terminal');
      expect(out).toContain('if it is suspended or stopped, start it');
      expect(out).not.toContain('mandala.auth.');
      expect(out).not.toContain(CREDENTIAL);
      expect(out).not.toContain(ENCODED);
      expect(out).not.toContain(authProtocol(CREDENTIAL).slice('mandala.auth.'.length));
    }
  });
});
