/**
 * A fetch stand-in that records what the SDK asked for.
 *
 * Injected through `new Client({ fetch })` rather than by patching the global,
 * so tests cannot leak into each other and a suite run in parallel stays
 * honest.
 */

import type { Client } from '../src/index.js';

export const BASE = 'https://api.test/api/v1';

export type Call = {
  method: string;
  /** Path below the base URL, without the query. */
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: unknown;
  /** The raw request body, for the routes that send bytes. */
  raw?: Uint8Array;
  /**
   * `init.duplex`, which undici requires for any body it cannot measure and
   * rejects nothing for. This stand-in never enforces that rule — it consumes
   * the body itself — so recording what was asked for is the only part of it a
   * test can hold to.
   */
  duplex?: string;
};

export type Responder = (call: Call) => Response | Promise<Response>;

export type Recorder = {
  fetch: typeof globalThis.fetch;
  calls: Call[];
  /** Method + path pairs, for asserting on the shape of a sequence. */
  routes: () => [string, string][];
  last: () => Call;
};

export function recorder(respond: Responder): Recorder {
  const calls: Call[] = [];
  const fetchImpl = async (
    input: Parameters<typeof globalThis.fetch>[0],
    init?: RequestInit,
  ): Promise<Response> => {
    const url = new URL(String(input));
    const rawBody = init?.body;
    let body: unknown;
    let raw: Uint8Array | undefined;
    if (typeof rawBody === 'string') {
      try {
        body = JSON.parse(rawBody);
      } catch {
        body = rawBody;
      }
    } else if (rawBody instanceof Uint8Array) {
      raw = rawBody;
    } else if (typeof ReadableStream !== 'undefined' && rawBody instanceof ReadableStream) {
      raw = new Uint8Array(await new Response(rawBody).arrayBuffer());
    }
    const call: Call = {
      method: init?.method ?? 'GET',
      path: url.pathname.replace('/api/v1', '') || '/',
      query: Object.fromEntries(url.searchParams),
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
      body,
      raw,
      duplex: (init as { duplex?: string } | undefined)?.duplex,
    };
    calls.push(call);
    // The signal is honoured, because a mock that ignores it cannot model the
    // two things most worth testing about one: a timeout, and a caller
    // cancelling mid-flight. Raced rather than checked up front, so a responder
    // that takes its time is interruptible.
    const signal = init?.signal;
    if (signal?.aborted) throw signal.reason;
    const answer = respond(call);
    if (!signal) return answer;
    return Promise.race([
      answer,
      new Promise<Response>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
      ),
    ]);
  };
  return {
    fetch: fetchImpl as typeof globalThis.fetch,
    calls,
    routes: () => calls.map((c) => [c.method, c.path.replace(/^\//, '')] as [string, string]),
    last: () => calls[calls.length - 1]!,
  };
}

export const json = (body: unknown, init: ResponseInit = {}): Response =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  });

export const bytes = (data: string, contentType = 'image/png'): Response =>
  new Response(new TextEncoder().encode(data), {
    status: 200,
    headers: { 'content-type': contentType },
  });

/**
 * The download route, with the platform's own range rules.
 *
 * Modelled rather than stubbed because the rules are the thing under test: a
 * window past the ceiling is trimmed rather than refused, which end gets
 * trimmed follows the end the caller anchored, an empty file refuses every
 * range, and a file whose length the guest cannot report ignores them. A
 * responder that simply handed back slices would agree with a paging loop that
 * had all four of those wrong.
 *
 * Mirrors how the platform resolves a guest path and opens it for reading.
 */
export function guestFile(
  contents: Uint8Array,
  opts: { max?: number; measurable?: boolean } = {},
): Responder {
  const max = opts.max ?? 64 << 20;
  const measurable = opts.measurable ?? true;
  const size = contents.length;
  const whole = (acceptRanges: string): Response =>
    new Response(contents, {
      status: 200,
      headers: {
        'content-type': 'application/octet-stream',
        'accept-ranges': acceptRanges,
      },
    });
  const unsatisfiable = (): Response =>
    new Response(
      JSON.stringify({ error: `that range is outside the file, which is ${size} bytes` }),
      {
        status: 416,
        headers: {
          'content-type': 'application/json',
          'accept-ranges': 'bytes',
          'content-range': `bytes */${size}`,
        },
      },
    );

  return (call) => {
    if (!call.path.endsWith('/files')) return anyRoute(call);
    if (call.method !== 'GET') return json({ bytes: 0 });
    const header = call.headers.Range;
    // A file the seek could not measure has no positions to name, so the range
    // is ignored and the whole thing goes with a 200 — the status is how a
    // caller tells. Same for an empty file, which is the same case: its length
    // was never established up front.
    if (!measurable) return whole('none');
    if (!header) {
      return size > max
        ? errorJson(413, `that file is ${size} bytes; this endpoint moves at most ${max}`, {
            'accept-ranges': 'bytes',
          })
        : whole('bytes');
    }
    if (size === 0) return unsatisfiable();
    const m = /^bytes=(\d*)-(\d*)$/.exec(header);
    if (!m) return errorJson(400, `Range: ${header} is not a byte range this endpoint can read`);
    let off: number;
    let n: number;
    if (m[1] === '') {
      // A suffix is anchored at its END, so an over-long one is trimmed at the
      // near end — a tail longer than one request moves is still the tail.
      const want = Number(m[2]);
      if (want === 0) return unsatisfiable();
      off = Math.max(0, size - want);
      if (size - off > max) off = size - max;
      n = size - off;
    } else {
      off = Number(m[1]);
      if (off >= size) return unsatisfiable();
      const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
      n = Math.min(end - off + 1, max);
    }
    return new Response(contents.slice(off, off + n), {
      status: 206,
      headers: {
        'content-type': 'application/octet-stream',
        'accept-ranges': 'bytes',
        'content-range': `bytes ${off}-${off + n - 1}/${size}`,
      },
    });
  };
}

export const errorJson = (
  status: number,
  error: string,
  headers: ResponseInit['headers'] = {},
): Response =>
  new Response(JSON.stringify({ error }), {
    status,
    headers: { 'content-type': 'application/json', ...Object.fromEntries(new Headers(headers)) },
  });

/**
 * What Cloudflare answers `Accept: application/json` with, in its own shape.
 *
 * RFC 9457, which it sends for the 5xx it generates itself — 500, 502, 504 and
 * 520-526. Note there is no `error` field: this is the body the platform's own
 * shape does not describe.
 */
export const cloudflareJson = (status: number): Response =>
  new Response(
    JSON.stringify({
      type: 'https://developers.cloudflare.com/support/troubleshooting/http-status-codes/',
      title: 'Bad gateway',
      status,
      detail: 'The origin server returned an invalid response.',
      error_code: status,
      error_name: 'bad_gateway',
      ray_id: '8f2a1c0d9e4b7a31',
      retryable: true,
      what_you_should_do: 'Wait a few minutes and try again.',
    }),
    { status, headers: { 'content-type': 'application/json' } },
  );

/**
 * One window, in the shape the platform sends.
 *
 * In full, and `visible` is the daemon's own name for the property as well as
 * the one it sends. There is no `minimized` on this wire and there never was
 * (OPL-3583), so a fixture carrying one would let a decoder
 * that reads it pass.
 *
 * `pid` is here for the same reason it is on the wire: it is sent on real
 * windows, and a fixture that omitted it would let a decoder reading nothing
 * at all pass the field's own test.
 */
export const WINDOW = {
  id: '0x2a0002c',
  title: 'Example Domain — Mozilla Firefox',
  class: 'firefox-esr',
  type: 'normal',
  pid: 1090,
  x: 0,
  y: 51,
  width: 1280,
  height: 749,
  focused: true,
  visible: true,
};

export const COMPUTER = {
  id: 'vm-1',
  name: 'demo',
  status: 'running',
  os: 'linux',
  template: 'base',
  cpu: 2,
  ram_mb: 4096,
  disk_gb: 40,
  resolution: '1280x800x24',
  created_at: '2026-08-19T00:00:00Z',
  vnc: {
    url: 'wss://host/vnc?token=t',
    view_url: 'wss://host/vnc?token=v',
    token: 't',
    view_token: 'v',
    embed_url: 'https://host/embed#v',
    terminal_url: 'wss://host/terminal?token=t',
    events_url: 'wss://host/events?token=t',
  },
};

/**
 * A computer whose desktop speaks Wayland (platform OPL-4223).
 *
 * A SECOND fixture rather than a `desktop` on {@link COMPUTER}, because the two
 * branches are both worth holding and only one of them can be the default. The
 * absent case is what every host deployed before that ticket sends and is what
 * the main fixture goes on exercising; this is the case a caller has to act on
 * differently, and `os` stays `linux` on both because that is the whole reason
 * the field exists — nothing else on the payload tells them apart.
 */
export const WAYLAND_COMPUTER = { ...COMPUTER, desktop: 'wayland' };

/**
 * The opening frame of an event stream, as the platform writes it.
 *
 * `ready: true` and a `windows` array, because those are the two answers a
 * connection with no continuity carries and the two a stub that omitted them
 * would let a decoder pass without ever reading.
 */
export const EVENTS_HELLO = {
  type: 'hello',
  computer: 'vm-1',
  cursor: 'ep-1:0',
  ready: true,
  events: [
    'window.opened',
    'window.closed',
    'window.focused',
    'window.blurred',
    'clipboard.changed',
    'process.exited',
    'computer.ready',
    'computer.idle',
    'computer.started',
    'computer.stopped',
    'computer.suspended',
  ],
  windows: [],
};

/**
 * A websocket stand-in the test drives by hand.
 *
 * Structural, like {@link EventSocket} itself, so nothing here imports a
 * websocket implementation and a test can produce a socket that behaves in ways
 * a real one would not — a handshake that never completes, a close before the
 * opening frame, a frame that is not JSON.
 *
 * Nothing is ever sent TO an event stream, so there is no send half. What is
 * recorded instead is the URL, which is where the cursor rides.
 */
export class FakeSocket {
  closed = false;
  readonly #open: (() => void)[] = [];
  readonly #message: ((ev: { data: unknown }) => void)[] = [];
  readonly #error: (() => void)[] = [];
  readonly #close: (() => void)[] = [];

  constructor(readonly url: string) {}

  addEventListener(type: 'open', fn: () => void): void;
  addEventListener(type: 'message', fn: (ev: { data: unknown }) => void): void;
  addEventListener(type: 'error', fn: () => void): void;
  addEventListener(type: 'close', fn: () => void): void;
  addEventListener(type: string, fn: (ev: { data: unknown }) => void): void {
    if (type === 'message') this.#message.push(fn);
    else if (type === 'open') this.#open.push(fn as unknown as () => void);
    else if (type === 'error') this.#error.push(fn as unknown as () => void);
    else if (type === 'close') this.#close.push(fn as unknown as () => void);
  }

  removeEventListener(type: 'message', fn: (ev: { data: unknown }) => void): void {
    if (type !== 'message') return;
    const at = this.#message.indexOf(fn);
    if (at !== -1) this.#message.splice(at, 1);
  }

  close(): void {
    if (this.linger) {
      this.closing = true;
      return;
    }
    this.emitClose();
  }

  emitOpen(): void {
    for (const fn of [...this.#open]) fn();
  }

  /** One text frame. An object is serialised; a string goes as it is. */
  send(frame: unknown): void {
    const data = typeof frame === 'string' ? frame : JSON.stringify(frame);
    this.sendRaw(data);
  }

  /**
   * Model the CLOSING window a real socket has, instead of shutting instantly.
   *
   * `WebSocket.close()` only STARTS the closing handshake. The socket sits in
   * CLOSING, everything already buffered still dispatches, and `close` fires
   * afterwards. This stub collapsed all of that into one synchronous step, so
   * the queue bound it appeared to prove was a property of the stub: frames
   * stopped because `sendRaw` returned early, and the `end` pushed by the close
   * listener reached the queue AHEAD of any late frame, where it stopped the
   * reader before one could be read.
   *
   * With this set, `close()` enters CLOSING and returns. Frames sent after it
   * are still delivered — the case a real socket presents and the stream has to
   * bound itself — and the test says when the handshake completes by calling
   * {@link emitClose}.
   */
  linger = false;
  /** True between a `close()` that lingered and the {@link emitClose} that ends it. */
  closing = false;

  /** One frame verbatim, including the binary shapes this stream drops. */
  sendRaw(data: unknown): void {
    // A closed socket delivers nothing. A CLOSING one still does, which is the
    // whole point of `linger`.
    if (this.closed) return;
    for (const fn of [...this.#message]) fn({ data });
  }

  emitError(): void {
    for (const fn of [...this.#error]) fn();
  }

  emitClose(): void {
    if (this.closed) return;
    this.closed = true;
    this.closing = false;
    for (const fn of [...this.#close]) fn();
  }
}

/**
 * A socket factory that hands each connection to `drive`, numbered from zero.
 *
 * Driven on a microtask rather than during construction, because the stream
 * registers its listeners after the factory returns — a socket that opened
 * synchronously would fire into nothing, which is a property of this stub
 * rather than of anything a real websocket does.
 */
export function socketFactory(
  drive: (socket: FakeSocket, connection: number) => void,
): (url: string) => FakeSocket {
  let n = 0;
  return (url: string) => {
    const socket = new FakeSocket(url);
    const which = n++;
    queueMicrotask(() => drive(socket, which));
    return socket;
  };
}

/**
 * One snapshot as the platform sends it, in full.
 *
 * In full deliberately: the shape a snapshot comes back as is what a clone of
 * it will be, and a fixture carrying only the fields the SDK happened to decode
 * first is a fixture that cannot fail when a field stops being decoded.
 */
export const SNAPSHOT = {
  id: 'snap-1',
  computer_id: 'vm-1',
  computer_name: 'scratch',
  name: 'nightly',
  kind: 'disk',
  state: 'durable',
  size_bytes: 1_000_000,
  created_at: '2026-08-19T00:00:00Z',
  incremental: true,
  auto: true,
  os: 'linux',
  template: 'base',
  cpu: 2,
  ram_mb: 4096,
  disk_gb: 40,
  resolution: '1920x1080x24',
};

/**
 * The same snapshot as the platform hands it over at the 202: accepted, and not
 * taken yet.
 *
 * `state` and `size_bytes` are the whole difference. The id is deliberately
 * {@link SNAPSHOT}'s, because that is the platform's guarantee — the id is
 * allocated before the copy starts and does not change when it lands, which is
 * the entire reason a poll has something to match on.
 */
export const CAPTURE_ACCEPTED = { ...SNAPSHOT, state: 'capturing', size_bytes: 0 };

/**
 * The same snapshot as `DELETE /snapshots/:id` hands it back at the 202:
 * accepted for deletion, and still exactly as it was.
 *
 * The row rather than an ack — the platform stopped answering `{"ok":true}` here
 * when the deletion moved out of the request (platform OPL-4572), and a mock
 * that answered the ack would let a client reading the 202 as a finished
 * deletion pass.
 *
 * ITS `state` IS UNCHANGED, and that is the part worth pinning rather than the
 * body. The 202 does NOT say `deleting`: the intent is committed only after the
 * dependents are flattened, deliberately, because the sweep destroys what it
 * finds in that state without flattening. Verified on the deployed platform,
 * which answered this row at `durable`. So a client that waited for the ANSWER
 * to say `deleting` would wait for something that never comes, and one that read
 * the unchanged state as "nothing was accepted" would not wait at all — which is
 * why `delete()` reads nothing off this body and polls the listing instead.
 */
export const DELETE_ACCEPTED = { ...SNAPSHOT };

/**
 * A deletion of ANOTHER snapshot that began and did not finish.
 *
 * What `include=unfinished` adds, and the id is deliberately not
 * {@link SNAPSHOT}'s: the flag is ADDITIVE on the platform — a bare listing plus
 * the rows a half-deleted snapshot leaves out — so a fixture where asking for
 * more answered less would be modelling a platform that cannot exist, and would
 * agree with a `list()` that dropped rows under the flag (/code-review).
 */
export const DELETING_OTHER = { ...SNAPSHOT, id: 'snap-2', state: 'deleting' };

export const EXEC_OK = { exit_code: 0, stdout_b64: '', stderr_b64: '', timed_out: false };

/** What a background start answers with: a pid, and nothing having exited. */
export const EXEC_STARTED = { pid: 4242, running: true, stdout_b64: '', stderr_b64: '' };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * A responder that answers every route with something of the right shape.
 *
 * Shared by the surface tests, which care where a request went rather than what
 * came back. Collections list on GET and return a single object on POST —
 * getting that backwards is what made the first version of this fail.
 */
export const MOVE_STARTED = {
  computer_id: 'vm-1',
  state: 'moving',
  detail: '',
  live: true,
  cpu: 2,
  ram_mb: 26000,
  started_at: '2026-08-23T02:00:12.699Z',
};
export const MOVE_DONE = {
  ...MOVE_STARTED,
  state: 'done',
  live: false,
  finished_at: '2026-08-23T02:00:17.336Z',
};

/**
 * One usage report, in the platform's own spelling.
 *
 * With `computers` present and both shortfall flags false — the shape of a
 * complete answer, which is what the routes test needs. The withheld breakdown
 * and the two caveats are usage.test.ts's subject and are built there.
 */
export const USAGE = {
  period: {
    start: '2026-08-04T00:00:00.000Z',
    end: '2026-09-04T00:00:00.000Z',
    source: 'subscription',
  },
  from: '2026-08-04T00:00:00.000Z',
  to: '2026-08-22T12:00:00.000Z',
  usage: {
    run_hours: 12.5,
    vcpu_hours: 25,
    ram_gb_hours: 50,
    snapshot_gb_hours: 96,
    snapshot_gb_months: 0.13,
    disk_gb_hours: 480,
    disk_gb_months: 0.66,
    computers: [{ id: 'vm-1', name: 'scratch', run_hours: 12.5, vcpu_hours: 25, ram_gb_hours: 50 }],
  },
  degraded: false,
  unmetered: false,
  reported_through: '2026-08-20',
};

/**
 * One credit report, in the platform's own spelling: a grant lot and a top-up,
 * a debit and the grant's credit on the page, and an older page to follow.
 */
export const CREDITS = {
  balance_micros: 12_345_678,
  available_micros: 11_845_678,
  held_micros: 250_000,
  debt_micros: 250_000,
  frozen: false,
  grant: {
    period_start: '2026-10-01T00:00:00.000Z',
    period_end: '2026-11-01T00:00:00.000Z',
    granted_micros: 10_000_000,
    used_micros: 2_654_322,
  },
  lots: [
    {
      id: 'lot_grant',
      kind: 'plan_grant',
      amount_micros: 10_000_000,
      remaining_micros: 7_345_678,
      expires_at: '2026-11-01T00:00:00.000Z',
      created_at: '2026-10-01T00:00:05.000Z',
    },
    {
      id: 'lot_topup',
      kind: 'topup',
      amount_micros: 5_000_000,
      remaining_micros: 5_000_000,
      expires_at: '2027-10-02T09:30:00.000Z',
      created_at: '2026-10-02T09:30:00.000Z',
    },
  ],
  entries: [
    {
      id: 42,
      lot_id: null,
      kind: 'debit',
      amount_micros: 1_234_567,
      debt_micros: 0,
      model: 'claude-sonnet-5-5',
      run_id: 'run-1',
      step: 3,
      created_at: '2026-10-09T12:00:00.000Z',
    },
    {
      id: 41,
      lot_id: 'lot_grant',
      kind: 'credit',
      amount_micros: 10_000_000,
      debt_micros: 0,
      model: null,
      run_id: null,
      step: null,
      created_at: '2026-10-01T00:00:05.000Z',
    },
  ],
  next_before: 41,
};

/**
 * One published template, in the platform's own spelling (platform OPL-3789).
 *
 * `document` as an OBJECT, not the canonical string the store keeps: the
 * platform parses it back on the way out so a caller reading a template gets
 * JSON it can address. A fixture holding the string would let a decoder that
 * forgot to expect an object pass.
 */
/** `GET account/closure` for an account an owner has asked to close. */
export const ACCOUNT_CLOSURE_SCHEDULED = {
  status: 'scheduled',
  requested_at: '2026-12-10T14:05:00.000Z',
  requested_by: 'owner@example.com',
  purge_at: '2026-12-17T14:05:00.000Z',
  cancellable: true,
};

/** `GET account/closure` for an account that is not being closed. */
export const ACCOUNT_CLOSURE_NONE = {
  status: 'none',
  requested_at: null,
  requested_by: null,
  purge_at: null,
  cancellable: false,
};

/** What `POST account/closure/cancel` answers. */
export const ACCOUNT_CLOSURE_CANCELLED = { ...ACCOUNT_CLOSURE_NONE, renewal: 'restored' };

/** `GET account/policy` with one switch Mandala set and one still reaching the hosts. */
export const ACCOUNT_POLICY = {
  disable_agent: true,
  disable_snapshot_schedules: true,
  require_mfa: false,
  locked_by_operator: ['disable_agent'],
  pending: { disable_snapshot_schedules: 2 },
};

/** A refusal that carries the platform's machine-readable `code`. */
export const codedError = (status: number, code: string, error: string): Response =>
  new Response(JSON.stringify({ error, code }), {
    status,
    headers: { 'content-type': 'application/json' },
  });

/** One audit log entry, as a page and a JSON Lines export carry it. */
export const AUDIT_ENTRY = {
  id: 'aud_1042',
  time: '2026-12-08T14:03:11.204Z',
  action: 'computer.start',
  target: 'vm-3f9a1c2e',
  result: 'ok',
  actor: {
    type: 'user',
    id: 'usr-6b1e0c4d8a2f9e73',
    email: 'dev@example.com',
    role: 'member',
    via: 'api-key',
    key_id: 'key-8c2d4e6f0a1b',
    operator: null,
    ip: '203.0.113.24',
  },
  detail: null,
};

/** One page of `GET account/audit`. */
export const AUDIT_LOG_PAGE = {
  entries: [AUDIT_ENTRY],
  next_cursor: null,
  complete: true,
  gaps: [],
  retention_days: 90,
};

/** The CSV export of {@link AUDIT_ENTRY}, as the platform writes it. */
export const AUDIT_LOG_CSV =
  'id,time,action,target,result,actor_type,actor_id,actor_email,actor_role,via,key_id,operator,ip,detail\r\n' +
  '"aud_1042","2026-12-08T14:03:11.204Z","computer.start","vm-3f9a1c2e","ok","user","usr-6b1e0c4d8a2f9e73","dev@example.com","member","api-key","key-8c2d4e6f0a1b",,"203.0.113.24",\r\n';

/** `GET account/audit/export` in either format, with the headers the platform sends. */
export const auditLogExport = (
  format: string | undefined,
  headers: Record<string, string> = {},
): Response => {
  const jsonl = format === 'jsonl';
  return new Response(jsonl ? `${JSON.stringify(AUDIT_ENTRY)}\n` : AUDIT_LOG_CSV, {
    status: 200,
    headers: {
      'content-type': jsonl ? 'application/x-ndjson; charset=utf-8' : 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="audit-log.${jsonl ? 'jsonl' : 'csv'}"`,
      'x-audit-complete': 'true',
      ...headers,
    },
  });
};

export const PUBLISHED_TEMPLATE = {
  ref: 'acc-1/devbox@1.0.0',
  doc_digest: 'sha256:aaaa',
  document: { apiVersion: 'mandala/v1', kind: 'Template' },
  template: {
    name: 'devbox',
    ref: 'acc-1/devbox@1.0.0',
    label: 'My desktop',
    os: 'linux',
    cpu: 2,
    ram_mb: 4096,
    disk_gb: 30,
  },
  versions: ['1.0.0'],
  published_at: '2026-08-26T12:00:00.000Z',
};

/**
 * One webhook subscription, in the platform's own spelling (platform OPL-4300).
 *
 * The nullable health fields as `null`, which is what the platform sends
 * before there is anything to say, so a decoder that turned `null` into `''`
 * or `0` would be caught here rather than by a caller reading a timestamp of
 * the empty string.
 */
export const WEBHOOK = {
  id: 'whk-2b7d4c809f3c1a7e',
  url: 'https://ci.example.com/mandala',
  description: '',
  events: ['process.exited', 'computer.ready'],
  computers: [],
  enabled: true,
  disabled_reason: null,
  disabled_at: null,
  last_success_at: null,
  last_failure_at: null,
  last_status: null,
  created_at: '2026-09-01T12:00:00.000Z',
  updated_at: '2026-09-01T12:00:00.000Z',
};

/** The same subscription as a create or a rotate answers it: with the secret, once. */
export const WEBHOOK_CREATED = {
  ...WEBHOOK,
  secret: 'whsec_bWFuZGFsYS13ZWJob29rLXRlc3QtdmVjdG9yLWtleSE=',
};

/** One delivery, as a test queues it: accepted, not yet attempted. */
export const WEBHOOK_DELIVERY = {
  id: 'whd-9f3c1a7e5b2d4c80',
  event_type: 'webhook.test',
  computer: '',
  cursor: '',
  state: 'pending',
  attempts: 0,
  next_at: '2026-09-01T12:00:00.000Z',
  attempted_at: null,
  last_status: null,
  last_error: null,
  delivered_at: null,
  created_at: '2026-09-01T12:00:00.000Z',
};

/** What a retire took away (platform OPL-3830). */
export const RETIRED_TEMPLATES = {
  retired: ['acc-1/devbox@1.0.0'],
  retired_at: '2026-08-26T13:00:00.000Z',
  versions: [],
  templates: 0,
  // Deliberately not 0 while `templates` is: a retired ref still counts, and a
  // fixture where the two agreed would let a decoder that read one field for
  // both pass.
  refs_claimed: 1,
};

/**
 * A valid document, as the validator reports one.
 *
 * All six keys a valid answer carries, and the SDK read four of them until
 * OPL-4195. `template` and `canonical` are sent on every valid document, so a
 * fixture that omitted them was the same
 * trap the window fixture was: it asserted the reading that produced the gap.
 *
 * `template` is the public projection of the document, the shape `GET /templates` lists and
 * `GET /templates/{ns}/{name}` answers, since OPL-4190 gave this route the
 * projector it had been forwarded without. It carried `{namespace, name,
 * version, family}` here until OPL-4256, which no deployment has ever sent:
 * the daemon's own row is `name, ref, label, os, desktop, cpu, ram_mb, disk_gb`
 * and `family`, and the projection drops the last of those. A fixture nobody
 * checked against either shape is how the model's "not a Template" comment
 * stayed plausible for two platform releases after it stopped being true.
 *
 * `desktop` is here because it is PUBLIC where `family` is not (OPL-4223): it
 * changes what a window id means — a compositor address rather than an X window
 * id — so a fixture leaving it out would describe a narrower row than the one
 * tenants get. `wayland` rather than the absence that means X11, because the
 * absent case is the one a fixture cannot tell apart from a field nobody sends.
 *
 * This document names no parent, so it gets `build_digest`. The `build_digest_needs`
 * half of the daemon's if/else is exercised by {@link TEMPLATE_CHECK_LAYERED}
 * rather than here, because the two are never both present.
 */
export const TEMPLATE_CHECK = {
  valid: true,
  ref: 'acc-1/devbox@1.0.0',
  doc_digest: 'sha256:aaaa',
  build_digest: 'sha256:bbbb',
  template: {
    name: 'devbox',
    ref: 'acc-1/devbox@1.0.0',
    label: 'My desktop',
    os: 'linux',
    desktop: 'wayland',
    cpu: 2,
    ram_mb: 4096,
    disk_gb: 30,
  },
  canonical: '{"apiVersion":"mandala/v1","kind":"Template"}',
};

/**
 * The same answer for a document that names a parent in `spec.from`.
 *
 * `build_digest_needs` REPLACES `build_digest` here — the daemon is an if/else,
 * not two fields — and the text is the platform's own, which is the whole reason
 * the field is worth decoding: it names what could not be computed and when it
 * will be.
 */
export const TEMPLATE_CHECK_LAYERED = {
  valid: true,
  ref: 'acc-1/layered@1.0.0',
  doc_digest: 'sha256:cccc',
  build_digest_needs:
    "the contents of acme/base's image, which only a host holding that image can compute; " +
    'the digest is computed when the build runs',
  template: {
    name: 'layered',
    ref: 'acc-1/layered@1.0.0',
    label: 'Layered on a parent',
    os: 'linux',
    cpu: 2,
    ram_mb: 4096,
    disk_gb: 30,
  },
  canonical: '{"apiVersion":"mandala/v1","kind":"Template"}',
};

/** One build job (platform OPL-3791). */
export const TEMPLATE_BUILD = {
  id: 'bld-1',
  ref: 'acc-1/devbox@1.0.0',
  status: 'running',
  started_at: '2026-08-26T12:00:00.000Z',
};

/** Where a build has got to (platform OPL-3794). */
export const BUILD_PROGRESS = {
  id: 'bld-1',
  status: 'succeeded',
  done: true,
  phase: 'published',
  step: 2,
  of: 2,
  steps: [
    { n: 1, kind: 'apt', label: 'ripgrep', status: 'done' },
    { n: 2, kind: 'finish', label: 'cleanup', status: 'done' },
  ],
  note: '',
  error: '',
  updated_at: '2026-08-26T12:15:00.000Z',
};

/** The build event stream, as `text/event-stream`. */
export const buildEvents = (): Response =>
  new Response(
    `event: progress\ndata: ${JSON.stringify({ ...BUILD_PROGRESS, done: false, status: 'running' })}\n\n` +
      `event: done\ndata: ${JSON.stringify(BUILD_PROGRESS)}\n\n`,
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );

/** What an agent run answers with, streamed or not. */
export const AGENT_RESULT = { steps: 1, stop: 'end_turn', text: 'done' };

/**
 * The agent run as a stream of frames, in the platform's own event spelling.
 *
 * A `done` frame carrying a result, because that is what ends a run: without
 * one `agent()` consumes the whole stream and throws "the agent stream ended
 * without a result", which is a fixture failure wearing the costume of a
 * platform one.
 */
export const agentEvents = (): Response =>
  new Response(
    `event: step\ndata: ${JSON.stringify({ n: 1, detail: 'clicked' })}\n\n` +
      `event: done\ndata: ${JSON.stringify(AGENT_RESULT)}\n\n`,
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );

/** An agent thread as `GET agent/threads` lists it (OPL-6083). */
export const AGENT_THREAD_SUMMARY = {
  id: 'thr_0123456789abcdef01234567',
  computer_id: 'vm-1',
  title: 'Open the settings and turn on dark mode.',
  turns: 2,
  created_at: '2026-10-18T12:00:00.000Z',
  updated_at: '2026-10-18T12:01:00.000Z',
};

/** The same thread read by id: its turns, oldest first. */
export const AGENT_THREAD = {
  ...AGENT_THREAD_SUMMARY,
  messages: [
    {
      role: 'user',
      text: 'Open the settings and turn on dark mode.',
      created_at: '2026-10-18T12:00:00.000Z',
    },
    {
      role: 'assistant',
      text: 'Dark mode is on.',
      stop: 'end_turn',
      steps: 3,
      created_at: '2026-10-18T12:01:00.000Z',
    },
  ],
};

/** An agent schedule, as `GET agent/schedules/:schedule` answers it. */
export const AGENT_SCHEDULE = {
  id: 'sch_fedcba9876543210fedcba98',
  computer_id: 'vm-1',
  thread_id: null,
  name: null,
  cron: '0 9 * * *',
  timezone: 'UTC',
  prompt: 'do a thing',
  model: 'claude-sonnet-5-5',
  max_steps: 20,
  max_cost_usd: 2,
  paused: false,
  paused_reason: null,
  next_fire_at: '2026-11-24T09:00:00.000Z',
  last_fire_at: null,
  last_run_id: null,
  created_at: '2026-11-22T09:00:00.000Z',
  updated_at: '2026-11-22T09:00:00.000Z',
  recent_fires: [],
};

/** A background run that has ended, as `GET agent/runs/:run` answers it (OPL-6083). */
export const AGENT_RUN = {
  id: 'run_0123456789abcdef01234567',
  computer_id: 'vm-1',
  thread_id: AGENT_THREAD_SUMMARY.id,
  status: 'completed',
  prompt: 'Open the settings and turn on dark mode.',
  model: 'claude-sonnet-5-5',
  max_steps: 20,
  steps: 1,
  result: {
    steps: 1,
    stop: 'end_turn',
    text: 'Dark mode is on.',
    usage: { input_tokens: 10, output_tokens: 5, cache_read_tokens: 0, cache_write_tokens: 0 },
  },
  steps_taken: [{ n: 1, tool: 'computer', action: 'left_click', detail: 'clicked (10, 20)' }],
  created_at: '2026-10-18T12:00:00.000Z',
  updated_at: '2026-10-18T12:01:00.000Z',
  ended_at: '2026-10-18T12:01:00.000Z',
};

/** The same run as its start answers it: `running`, with nothing done and no thread yet. */
export const AGENT_RUN_STARTED = {
  ...AGENT_RUN,
  thread_id: null,
  status: 'running',
  steps: 0,
  result: undefined,
  steps_taken: [],
  updated_at: AGENT_RUN.created_at,
  ended_at: null,
};

/** A registered SSH key, as the platform's reference illustrates one. */
export const SSH_KEY = {
  id: 'sshk-a1b2c3d4e5f60718',
  name: 'laptop',
  public_key: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJlZegWyY5KLksV9y22mZHnDI4qm++st9qZnbpSId1DR',
  fingerprint: 'SHA256:09QlEDFrF+XXV/2u4X/pBAufS+8iaKwRzW6+EvIPVkg',
  key_type: 'ssh-ed25519',
  created_at: '2026-09-16T12:00:00.000Z',
  last_used_at: null,
  reach: 'everywhere',
  possession: 'proven',
};

/** A challenge to sign before adding a key, as the platform issues one. */
export const SSH_KEY_CHALLENGE = {
  challenge: `sshkc-${'c'.repeat(64)}`,
  namespace: 'ssh-key-registration@mandala.computer',
  expires_at: '2026-09-16T12:10:00.000Z',
  sign_command:
    "printf '%s' 'sshkc-…' | ssh-keygen -Y sign -n ssh-key-registration@mandala.computer -f ~/.ssh/id_ed25519",
};

/** One API key, as `GET api-keys` lists it (OPL-5053): never the raw key. */
export const API_KEY = {
  id: 'key-a1b2c3d4e5f6',
  name: 'ci',
  prefix: 'com_1a2b3c4d…',
  created_at: '2026-09-20T08:00:00.000Z',
  last_used_at: '2026-09-25T14:05:00.000Z',
  workspace_id: null,
  workspace_name: null,
  manage_keys: false,
  minted_by_key_id: null,
};

/** The mint's 201: the key, and the raw secret once. */
export const API_KEY_CREATED = {
  ...API_KEY,
  id: 'key-0f1e2d3c4b5a',
  last_used_at: null,
  minted_by_key_id: 'key-000000000001',
  raw: `com_${'ab'.repeat(24)}`,
};

/** `GET whoami` for an account-wide key that manages keys. */
export const WHOAMI = {
  user: { id: 'usr-1', email: 'dana@example.com', name: 'Dana' },
  account: { id: 'acc-1', name: 'Acme', plan: 'team', status: 'active' },
  role: 'owner',
  workspace: null,
  key: { ...API_KEY, id: 'key-000000000001', name: 'laptop', manage_keys: true },
};

/** One workspace, as `GET workspaces/:id` answers it (OPL-5057). */
export const WORKSPACE = {
  id: 'wsp-0123456789ab',
  name: 'customers',
  created_at: '2026-09-01T00:00:00.000Z',
};

/** What `DELETE workspaces/:id` answers (OPL-5473): the ack, and the keys it revoked. */
export const WORKSPACE_DELETED = { ok: true, revoked_keys: 2 };

/** One member, as `GET workspaces/:id/members` lists them (OPL-5057). */
export const WORKSPACE_MEMBER = {
  user_id: 'usr-0123456789abcdef',
  email: 'dana@example.com',
  name: 'Dana',
  role: 'owner',
  accepted_at: '2026-08-01T00:00:00.000Z',
  suspended: false,
  seat_suspended: false,
};

/** A finished lifecycle operation, as `GET operations/:id` answers it (OPL-5055). */
export const OPERATION = {
  id: 'op_0123456789abcdef01234567',
  kind: 'clone',
  computer_id: 'vm-2',
  state: 'succeeded',
  error: null,
  created_at: '2026-09-26T08:00:00.000Z',
  updated_at: '2026-09-26T08:01:10.000Z',
  finished_at: '2026-09-26T08:01:10.000Z',
};

/** A computer with SSH on, one key, everything delivered. */
/** A computer's secret bindings, as `GET computers/:id/secrets` answers (OPL-4963, OPL-4944). */
export const SECRET_BINDINGS = {
  secrets: [
    {
      secret_id: 'csec-0123456789abcdef',
      revision_id: 'csr-0123456789abcdef01234567',
      env: 'API_TOKEN',
    },
    {
      secret_id: 'csec-0123456789abcde0',
      revision_id: 'csr-0123456789abcdef01234568',
      file: 'kubeconfig',
    },
  ],
  version: 3,
};

export const SSH_ACCESS = {
  computer: 'vm-1',
  enabled: true,
  available: true,
  pending: false,
  key_count: 1,
  keys_pushed: 1,
  error: null,
};

/** A computer's guest token setting, as a read answers it. */
export const GUEST_TOKEN_SETTING = {
  enabled: true,
  active_tokens: 2,
  token_url: 'http://10.100.0.1:17842/identity/token',
};

/** One public URL, as a create, an update and each row of a listing answer it (platform OPL-3753). */
export const PUBLIC_URL = {
  id: 'pu-0123456789abcdef',
  url: 'https://cool-thing.mandala.dev',
  hostname: 'cool-thing.mandala.dev',
  label: 'cool-thing',
  port: 3000,
  access: 'public',
  disabled: false,
  created_at: '2026-10-12T00:00:00.000Z',
  updated_at: '2026-10-12T00:00:00.000Z',
};

/** `GET computers/:id/public-urls`: an envelope, not a bare list. */
export const PUBLIC_URL_LIST = {
  enabled: true,
  base_domain: 'mandala.dev',
  limit: 2,
  public_urls: [PUBLIC_URL],
};

/**
 * One credential gateway binding, as a create and each row of a listing answer
 * it. The address is a placeholder: the real one is the platform's to give.
 */
export const GATEWAY_BINDING = {
  id: 'cgw-0123456789abcdef01234567',
  computer_id: 'vm-1',
  secret_id: 'csec-0123456789abcdef',
  origin: 'https://api.github.com',
  path_prefix: '/repos/acme/app',
  methods: ['GET'],
  auth_header: 'authorization',
  created_at: '2026-10-29T00:00:00.000Z',
  base_url: 'http://gateway.invalid/cgw-0123456789abcdef01234567',
  placeholder: 'mandala-placeholder',
};

/** One secret in the account's store, as `GET secrets/:id` answers it: never a value (OPL-4984). */
export const SECRET = {
  id: 'csec-0123456789abcdef',
  name: 'OPENAI_API_KEY',
  workspace_id: null,
  revision_id: 'csr-0123456789abcdef01234567',
  created_at: '2026-09-16T12:00:00.000Z',
  updated_at: '2026-09-16T12:00:00.000Z',
  last_used_at: null,
};

/** One scope's secrets, as `GET secrets` answers. */
export const SECRET_LIST = {
  secrets: [SECRET],
  delivery: true,
  limits: {
    name_max_chars: 60,
    value_max_bytes: 4096,
    active_per_account: 100,
    created_per_account: 1000,
  },
};

/** A guest directory listing, as `GET computers/:id/files/list` answers. */
export const DIRECTORY = {
  path: '/home/user/Desktop',
  entries: [
    { name: 'notes.txt', type: 'file', size_bytes: 12 },
    { name: 'photos', type: 'directory' },
  ],
  truncated: false,
  skipped: 0,
};

/** One retained activity. */
export const ACTIVITY = {
  activity_id: 'act_0123456789abcdef0123456789abcdef',
  account_id: 'acc-1',
  computer_id: 'vm-1',
  workspace_id: null,
  channel: 'api',
  route: 'exec',
  action: 'exec',
  state: 'exited',
  received_at: '2026-09-16T12:00:00.000Z',
  observed_at: '2026-09-16T12:00:01.000Z',
  revision: 1,
  has_results: true,
  exit_code: 0,
};

/** One page of activity history. */
export const ACTIVITY_PAGE = {
  items: [ACTIVITY],
  next_cursor: null,
  changes_cursor: 'chg-1',
  gap: false,
  health: {
    recording_started_at: '2026-09-01T00:00:00.000Z',
    earliest_retained_at: '2026-09-16T12:00:00.000Z',
    count_truncated: false,
    age_truncated: false,
    capture: 'available',
    completeness: 'best-effort',
    gap_at: null,
    recovered_at: null,
  },
};

/** An activity's result versions. */
export const ACTIVITY_RESULTS = {
  activity_id: ACTIVITY.activity_id,
  revision: 1,
  more: false,
  items: [
    {
      id: 'res_0123456789abcdef0123456789abcdef',
      kind: 'synchronous-output',
      association: 'synchronous_exec_response',
      availability: 'unavailable',
    },
  ],
};

/** A baseline page of platform signals. */
export const SIGNAL_PAGE = {
  computer: 'vm-1',
  from: 'sig-0',
  cursor: 'sig-1',
  events: [
    {
      seq: 1,
      cursor: 'sig-1',
      at: '2026-09-16T12:00:00.000Z',
      computer: 'vm-1',
      source: 'daemon',
      type: 'process.exited',
      data: { pid: 42, exit_code: 0 },
    },
  ],
  more: false,
  baseline: false,
  supported: ['process.exited', 'computer.started'],
  retention: 'ephemeral',
};

/**
 * The end time a platform that keeps them answers for a create or an update:
 * the time asked for, or one worked out from the hours. Nothing when none was
 * asked for, or it was cleared.
 */
export function appliedEndTime(body: unknown): { ends_at?: string } {
  if (!isRecord(body)) return {};
  if (typeof body.ends_at === 'string') return { ends_at: body.ends_at };
  if (typeof body.ends_in_hours === 'number')
    return { ends_at: new Date(Date.now() + body.ends_in_hours * 3_600_000).toISOString() };
  return {};
}

/** The limits a platform that keeps them answers for a mint, as asked. */
export function appliedKeyLimits(body: unknown): Record<string, unknown> {
  if (!isRecord(body)) return {};
  const expires_at =
    typeof body.expires_at === 'string'
      ? body.expires_at
      : typeof body.expires_in_hours === 'number'
        ? new Date(Date.now() + body.expires_in_hours * 3_600_000).toISOString()
        : undefined;
  return {
    ...(expires_at === undefined ? {} : { expires_at }),
    ...(Array.isArray(body.computer_ids) ? { computer_ids: body.computer_ids } : {}),
  };
}

export const anyRoute: Responder = (call) => {
  const { path, method } = call;
  const get = method === 'GET';
  if (path.endsWith('/screenshot')) return bytes('png');
  if (path.endsWith('/files')) return get ? bytes('file', 'text/plain') : json({ bytes: 5 });
  // A background exec answers with a handle, not a result. Told apart by the
  // request rather than answered with one shape for both, because a mock that
  // hands a background start an EXEC_OK is a mock claiming a platform that
  // never sends a pid — which is exactly the payload the decoder now refuses.
  if (path.endsWith('/exec')) {
    return json(isRecord(call.body) && call.body.background ? EXEC_STARTED : EXEC_OK);
  }
  if (/\/exec\/\d+$/.test(path))
    return json({ pid: 42, running: false, exit_code: 0, stdout_b64: '', stderr_b64: '' });
  // Both verbs on one path, told apart by the method: the read answers text and
  // the write answers an ack, and a mock that gave both the same shape would let
  // a decoder that reads the wrong field pass.
  if (path.endsWith('/clipboard')) return json(get ? { text: 'on the clipboard' } : { ok: true });
  // Both window routes answer a NAMED OBJECT, verified against
  // app.mandala.computer rather than read off the reference: the listing is
  // `{"windows":[...]}` and answers `{"windows":[]}` for an empty desktop, and
  // an action is `{"ok":true,"gone":false,"window":{...}}` — with `window`
  // NULL and `gone` true after a close. Both were a bare array and a bare
  // window here, which is what the code expected, so the fixture asserted the
  // bug instead of catching it and neither method had ever worked (OPL-4176).
  if (path.endsWith('/windows')) return json({ windows: [WINDOW] });
  if (/\/windows\/[^/]+$/.test(path)) return json({ ok: true, gone: false, window: WINDOW });
  // An OpenAI batch answers the batch: every action completed, in order, and
  // the desktop after it when asked.
  if (path.endsWith('/input') && Array.isArray(call.body)) {
    return json({
      ok: true,
      completed: call.body.length,
      results: call.body.map((a) =>
        isRecord(a) && a.type === 'type' ? { ok: true, mechanism: 'physical' } : { ok: true },
      ),
      ...(call.query.context === '1' ? { context: { windows: [WINDOW], focused: WINDOW } } : {}),
    });
  }
  // An input call that asked for the desktop afterwards (OPL-5472) gets it, in
  // the platform's shape; one that did not gets the plain ack below.
  if (path.endsWith('/input') && call.query.context === '1') {
    return json({ ok: true, context: { windows: [WINDOW], focused: WINDOW } });
  }
  if (path.endsWith('/schedule')) return json({ enabled: true, hour: 4, minute: 0, tz: 'UTC' });
  // Told apart by the request, like the exec above: `stream: true` is a
  // different response MEDIUM, not a different payload, and a mock that
  // answered JSON to both would fail every streaming call on its content type
  // rather than exercising it.
  if (path.endsWith('/agent')) {
    return isRecord(call.body) && call.body.stream === true ? agentEvents() : json(AGENT_RESULT);
  }
  if (path === '/templates' || path === '/sizes') return json(get ? [] : PUBLISHED_TEMPLATE);
  if (path === '/templates/schema') return json({ $id: 'https://x/templates/schema' });
  if (path === '/templates/validate') return json(TEMPLATE_CHECK);
  // The store's ref route, which is three segments and is therefore NOT
  // '/templates'. DELETE and GET answer different shapes, which is the point:
  // a retire has no document left to hand back.
  if (/^\/templates\/[^/]+\/[^/]+$/.test(path)) {
    return json(method === 'DELETE' ? RETIRED_TEMPLATES : PUBLISHED_TEMPLATE);
  }
  if (path.endsWith('/builds/bld-1/events')) return buildEvents();
  if (path.endsWith('/progress')) return json(BUILD_PROGRESS);
  if (path === '/builds')
    return json(get ? [TEMPLATE_BUILD] : TEMPLATE_BUILD, get ? {} : { status: 202 });
  if (/^\/builds\/[^/]+$/.test(path)) return json(TEMPLATE_BUILD);
  // A cancel is a 202 of the build as it stands: still running.
  if (/^\/builds\/[^/]+\/cancel$/.test(path)) return json(TEMPLATE_BUILD, { status: 202 });
  if (path.endsWith('/snapshots')) {
    // GET computers/:id/snapshots is the holdings triple, not a listing.
    if (get && path !== '/snapshots') return json({ count: 0, size_bytes: 0, fingerprint: 'f' });
    // The POST is a 202 and a PLACEHOLDER, which is what the platform answers
    // since OPL-4562: the capture is accepted here and runs afterwards, so what
    // comes back reads `capturing` and carries no bytes yet. Its id is the one
    // the finished snapshot keeps, which is why it is `SNAPSHOT`'s — the
    // listing above is where the same row is read once it has landed, and a
    // mock that answered a finished snapshot to the POST would let a client
    // that never polls pass.
    // `include=unfinished` is ADDITIVE: the same listing, plus the deletions that
    // began and did not finish. A default that answered fewer rows for the
    // larger question would model a platform that cannot exist — and this is the
    // listing `snapshots.delete()`'s wait polls, so getting the direction wrong
    // here would agree with a poll that read a stalled deletion as a finished
    // one. A delete that has to RETURN against this default sets up its own
    // listing, or passes `wait: false`.
    if (get && path === '/snapshots' && call.query.include === 'unfinished') {
      return json([SNAPSHOT, DELETING_OTHER]);
    }
    return get ? json([SNAPSHOT]) : json(CAPTURE_ACCEPTED, { status: 202 });
  }
  // DELETE /snapshots/:id is a 202 and the row, like the capture's POST: the
  // deletion is accepted here and runs afterwards. Three-segment paths — the
  // `restore` and `clone` actions — are POSTs and do not reach this.
  if (method === 'DELETE' && /^\/snapshots\/[^/]+$/.test(path)) {
    return json(DELETE_ACCEPTED, { status: 202 });
  }
  // The two halves of a move answer different moments of the same operation:
  // the POST is the 202 with `live` true, and the listing is where it ended up.
  // A stub that answered one shape for both would let a caller reading `live`
  // off the wrong response pass.
  if (path === '/usage') return json(USAGE);
  if (path === '/credits') return json(CREDITS);
  if (path === '/account/audit') return json(AUDIT_LOG_PAGE);
  // The read and the cancel answer different shapes: only the cancel says
  // what became of renewal.
  if (path === '/account/closure') return json(ACCOUNT_CLOSURE_SCHEDULED);
  if (path === '/account/closure/cancel') return json(ACCOUNT_CLOSURE_CANCELLED);
  if (path === '/account/policy') return json(ACCOUNT_POLICY);
  if (path === '/account/audit/export') return auditLogExport(call.query.format);
  // The secret is on exactly two answers, and a mock that put it on every one
  // would let a decoder that read it off a GET pass. The delete is an ack, and
  // the two POST actions answer different shapes: a rotate is the subscription
  // again with a new secret, a test is a delivery.
  if (path === '/webhooks')
    return json(get ? [WEBHOOK] : WEBHOOK_CREATED, get ? {} : { status: 201 });
  if (path.endsWith('/webhooks/whk-1/rotate')) return json(WEBHOOK_CREATED);
  if (path.endsWith('/webhooks/whk-1/test')) return json(WEBHOOK_DELIVERY, { status: 202 });
  if (path.endsWith('/webhooks/whk-1/deliveries')) return json([WEBHOOK_DELIVERY]);
  if (/^\/webhooks\/[^/]+$/.test(path)) return json(method === 'DELETE' ? { ok: true } : WEBHOOK);
  if (path === '/whoami') return json(WHOAMI);
  if (path === '/api-keys')
    return json(
      get ? [API_KEY] : { ...API_KEY_CREATED, ...appliedKeyLimits(call.body) },
      get ? {} : { status: 201 },
    );
  if (/^\/api-keys\/[^/]+$/.test(path)) return json({ ok: true });
  if (path === '/ssh-keys') return json(get ? [SSH_KEY] : SSH_KEY, get ? {} : { status: 201 });
  if (path === '/ssh-keys/challenge') return json(SSH_KEY_CHALLENGE, { status: 201 });
  if (/^\/ssh-keys\/[^/]+$/.test(path)) return new Response(null, { status: 204 });
  if (path.endsWith('/ssh')) return json(SSH_ACCESS);
  if (path.endsWith('/guest-token'))
    return json(get ? GUEST_TOKEN_SETTING : { ...GUEST_TOKEN_SETTING, enabled: false, revoked: 2 });
  // The listing is an envelope and the create a 201 of one URL; the delete an ack.
  if (path.endsWith('/credential-gateway'))
    return json(
      get ? { bindings: [GATEWAY_BINDING] } : GATEWAY_BINDING,
      get ? {} : { status: 201 },
    );
  if (/\/credential-gateway\/[^/]+$/.test(path)) return json({ ok: true });
  if (path.endsWith('/public-urls'))
    return json(get ? PUBLIC_URL_LIST : PUBLIC_URL, get ? {} : { status: 201 });
  if (/\/public-urls\/[^/]+$/.test(path))
    return json(method === 'DELETE' ? { ok: true } : PUBLIC_URL);
  // The account's store and a computer's bindings share a last segment, and
  // answer different shapes: a store listing is an envelope, a create a 201.
  if (path === '/secrets') return json(get ? SECRET_LIST : SECRET, get ? {} : { status: 201 });
  if (/^\/secrets\/[^/]+$/.test(path)) return json(method === 'DELETE' ? { ok: true } : SECRET);
  if (path.endsWith('/secrets')) return json(SECRET_BINDINGS);
  if (path.endsWith('/files/uploads'))
    return json(
      method === 'DELETE'
        ? { ok: true }
        : {
            path: call.query.path,
            upload_id: call.query.upload_id,
            offset: Number(call.query.size ?? 3),
            size: Number(call.query.size ?? 3),
            complete: true,
          },
    );
  if (path.endsWith('/files/list')) return json(DIRECTORY);
  if (path.endsWith('/activities')) return json(ACTIVITY_PAGE);
  if (/\/activities\/[^/]+\/results$/.test(path)) return json(ACTIVITY_RESULTS);
  if (/\/activities\/[^/]+$/.test(path)) return json(ACTIVITY);
  if (path.endsWith('/signals')) return json(SIGNAL_PAGE);
  // A create is a 201 and the workspace; a delete is the ack with the count
  // of keys it revoked, a shape no other route answers.
  if (path === '/workspaces')
    return json(get ? [WORKSPACE] : WORKSPACE, get ? {} : { status: 201 });
  if (/^\/workspaces\/[^/]+\/members$/.test(path)) return json([WORKSPACE_MEMBER]);
  if (/^\/workspaces\/[^/]+$/.test(path))
    return json(method === 'DELETE' ? WORKSPACE_DELETED : WORKSPACE);
  // Agent threads and background runs (OPL-6083). A listing is a page; a
  // thread's delete is an ack; a run's start is a 202 of a run still going,
  // and a cancel answers the run as it ended.
  if (path === '/agent/threads') return json({ threads: [AGENT_THREAD_SUMMARY], has_more: false });
  if (/^\/agent\/threads\/[^/]+$/.test(path))
    return json(method === 'DELETE' ? { ok: true } : AGENT_THREAD);
  if (path === '/agent/runs')
    return json({ runs: [{ ...AGENT_RUN, steps_taken: [] }], has_more: false });
  if (/^\/agent\/runs\/[^/]+\/cancel$/.test(path))
    return json({ ...AGENT_RUN, status: 'cancelled', result: undefined });
  if (/^\/agent\/runs\/[^/]+$/.test(path)) return json(AGENT_RUN);
  if (path.endsWith('/agent/runs')) return json(AGENT_RUN_STARTED, { status: 202 });
  // Agent schedules: a listing is a page, a delete an ack, anything else the schedule.
  if (path === '/agent/schedules')
    return json({ schedules: [{ ...AGENT_SCHEDULE, recent_fires: [] }], has_more: false });
  if (/^\/agent\/schedules\/[^/]+$/.test(path))
    return json(method === 'DELETE' ? { ok: true } : AGENT_SCHEDULE);
  if (path.endsWith('/agent/schedules')) return json(AGENT_SCHEDULE, { status: 201 });
  if (path === '/operations') return json({ operations: [OPERATION], next_cursor: null });
  if (/^\/operations\/[^/]+$/.test(path)) return json(OPERATION);
  if (path === '/moves') return json({ moves: [MOVE_DONE] });
  if (path.endsWith('/move')) return json(MOVE_STARTED, { status: 202 });
  if (path === '/computers')
    return json(get ? [COMPUTER] : { ...COMPUTER, ...appliedEndTime(call.body) });
  // endsWith, because the recorder's paths keep the computer id: the real
  // route is /computers/:id/input, and an exact '/input' match never fired.
  if (path.endsWith('/input'))
    return json(
      isRecord(call.body) && call.body.action === 'type' ? { ok: true, mechanism: 'physical' } : {},
    );
  return json(method === 'PATCH' ? { ...COMPUTER, ...appliedEndTime(call.body) } : COMPUTER);
};

export const testClient = (fetchImpl: typeof globalThis.fetch, Ctor: typeof Client): Client =>
  new Ctor({ apiKey: 'com_test', baseUrl: BASE, fetch: fetchImpl });
