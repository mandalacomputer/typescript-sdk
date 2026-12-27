/**
 * The HTTP transport: auth, URLs, and which exception a status maps to.
 *
 * One transport per client. The key lives in a private field and is never put
 * on an error, a log line, or a returned object — an API key is every computer
 * on the account, forever.
 *
 * There is one transport here where the Python SDK has two, because there is
 * one kind of IO in this language. Everything the two Python transports shared
 * — key resolution, URL building, the status table — is the whole file here.
 */

import { resolveCredentials } from '#credentials';
import {
  APIError,
  ConnectionError,
  ConnectionInterruptedError,
  errorForStatus,
  MandalaError,
  markRedirected,
  type RateLimitInfo,
  type RetainedOutputReason,
  refusedWhileDraining,
  ValidationError,
} from './errors.js';
import { isIdempotencyKey, isRecord } from './paths.js';

export const DEFAULT_BASE_URL = 'https://app.mandala.computer/api/v1';

/**
 * The header every lifecycle call carries so that sending it again cannot do
 * it twice (platform OPL-5127).
 *
 * The platform records a call that carries one BEFORE carrying it out, and for
 * 24 hours answers the same key with the same request from that record instead
 * of doing the call again: `409` with `code: "idempotency_in_progress"` while
 * it runs, the original answer once it has finished (without the desktop
 * credentials it carried). A `5xx` that names an `operation_id` is an unknown
 * outcome: the key is spent, and for 24 hours every resend answers `409` with
 * `code: "idempotency_outcome_unknown"`; read the computer or its operation
 * instead. A `5xx` that names none may have been refused before dispatch,
 * which releases the key, and a resend is carried out. One made in front of
 * the platform (such as a `504` from a proxy) can arrive while the first call
 * is still running: a resend then answers `409` with `code:
 * "idempotency_in_progress"`, and that call's own answer once it has ended.
 * Resending the same call under the same key is safe after any `5xx`. Keys are kept per
 * credential scope. A different request under the same key is a `422`.
 */
export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';

/**
 * The `Idempotency-Key` header for ONE logical lifecycle call: the caller's
 * key, checked here rather than refused by the platform, or a fresh random one.
 *
 * Called once per call, before its first attempt, and passed in the call's
 * headers — so whatever re-sends that call re-sends the same key, and a
 * different call (the start a launch makes after its create) gets its own.
 */
export function idempotencyHeaders(key?: string): Record<string, string> {
  if (key === undefined) return { [IDEMPOTENCY_KEY_HEADER]: globalThis.crypto.randomUUID() };
  if (!isIdempotencyKey(key)) {
    throw new ValidationError(
      'idempotencyKey must be 1 to 255 characters, each printable ASCII other than a space',
    );
  }
  return { [IDEMPOTENCY_KEY_HEADER]: key };
}

/** The two refusals of a keyed call that say its outcome is not known yet. */
const KEY_UNSETTLED: ReadonlySet<unknown> = new Set([
  'idempotency_in_progress',
  'idempotency_outcome_unknown',
]);

/**
 * The error a keyed call failed with, carrying its key where the outcome is
 * unknown — a request that may have been received, a `5xx`, or the platform
 * saying the keyed call is still running or was never heard to end. After a
 * dropped connection or `idempotency_in_progress` the caller can send the same
 * call again with it and not do it twice. After a `5xx` that names an
 * `operation_id`, or `idempotency_outcome_unknown`, a resend only answers
 * `idempotency_outcome_unknown`, and the key finds the operation to read; after
 * a `5xx` that names none the key may have been released, and a resend is then
 * carried out — or, for one made in front of the platform (such as a proxy's
 * `504`) while the first call still runs, answered `idempotency_in_progress`
 * and then that call's own answer. A resend under the key is safe after any
 * `5xx`.
 */
function withIdempotencyKey(error: unknown, opts: RequestOptions): unknown {
  const key = opts.headers?.[IDEMPOTENCY_KEY_HEADER];
  if (key === undefined || !(error instanceof MandalaError)) return error;
  const unknownOutcome =
    error instanceof ConnectionInterruptedError ||
    (error instanceof APIError &&
      (error.status >= 500 || (isRecord(error.body) && KEY_UNSETTLED.has(error.body.code))));
  if (unknownOutcome) error.idempotencyKey = key;
  return error;
}

/** Largest delay Node timers can represent without wrapping to one millisecond. */
export const MAX_TIMER_MS = 2_147_483_647;

/**
 * Anthropic's own key, forwarded for the one route that runs a model.
 *
 * The platform never stores it: {@link Computers.agent} runs on the caller's
 * key and bills it, and the header exists so that can be true.
 */
export const MODEL_KEY_HEADER = 'X-Model-Key';

/** The header the platform sets when a fan-out listing came back short. */
const INCOMPLETE_HEADER = 'X-GC-Incomplete';

/** Largest single event retained while waiting for its blank-line delimiter. */
const MAX_SSE_EVENT_CHARS = 1 << 20;

/**
 * Longest an event stream may send nothing at all, keepalives included.
 *
 * The platform writes a `: keepalive` comment every 10 seconds so a quiet run
 * still ticks, and six missed heartbeats is a connection that is gone rather
 * than one that is busy. Without a bound, a connection dropped without a FIN (a
 * NAT rebind, a load balancer reaping an idle socket, a laptop suspended
 * mid-run) left the caller waiting for ever. The same figure as the Python
 * client's `STREAM_IDLE_TIMEOUT`. It is idle time, not a deadline: it restarts
 * on every chunk, and it does not run while the caller is handling an event.
 */
const SSE_IDLE_MS = 60_000;

/**
 * Most of a failure's body worth holding, in bytes.
 *
 * Every other body here is bounded by what the platform will send — a file
 * request moves at most 64 MiB, an exec result at most the guest agent's 16 MiB
 * per stream — and is a body the caller asked for. A failure's is neither. The
 * platform's own is a JSON message of a few hundred bytes; everything larger
 * comes from something that is not the platform, and the one part of it worth
 * keeping is the edge's error page, which carries a Cloudflare Ray ID in a
 * footer a few kilobytes in. So the ceiling only has to clear an HTML error
 * page, and the same 1 MiB the event stream already refuses to exceed does.
 *
 * Applied to both bodies read only to be reported: a failing response's, and
 * the one {@link Transport.sse} reads when a route answered with something
 * that is not an event stream. That second one is the more exposed of the two
 * — a stream request passes `noTimeout`, so nothing but the caller's own
 * signal bounds it — and only its first 200 characters ever reach the message,
 * so a multi-megabyte error page was being buffered whole to quote a sentence
 * of it.
 *
 * Deliberately not applied to {@link Transport.bytes} or the JSON decode:
 * both have legitimate bodies whose size is the platform's to choose, and a
 * ceiling below one of those would refuse a download the API is willing to
 * serve.
 */
const MAX_ERROR_BODY_BYTES = 1 << 20;

/**
 * A response body as text, reading no more than `max` bytes of it.
 *
 * Read through rather than `.text()`'d and sliced: slicing happens after every
 * byte is already resident, which is the cost worth avoiding. What is past the
 * ceiling is dropped and the rest of the response cancelled — there is no
 * caller for it, and holding the socket open to finish reading a body we have
 * decided not to keep would be worse than either.
 */
const textUpTo = async (resp: Response, max: number, signal?: AbortSignal): Promise<string> => {
  // A null-body status has nothing to read and no reader to take; `.text()`
  // answers '' without touching the network.
  if (!resp.body) return resp.text();
  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let seen = 0;
  try {
    for (;;) {
      const { done, value } = await abortedRead(reader.read(), signal);
      // The flush: a multi-byte character split across the last two chunks is
      // only completed by a final decode with no input.
      if (done) return text + decoder.decode();
      const room = max - seen;
      if (value.length >= room) return text + decoder.decode(value.subarray(0, room));
      seen += value.length;
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    // Never awaited. Cancelling a body the peer is still writing can wait on
    // the socket, and this runs on the path that is already reporting a
    // failure — the error is the news, not the teardown.
    void reader.cancel().catch(() => {});
  }
};

/** Race only the new bounded reads; injected fetch bodies need not implement abort themselves. */
const abortedRead = <T>(read: Promise<T>, signal?: AbortSignal): Promise<T> => {
  if (!signal) return read;
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };
    if (signal.aborted) {
      reject(signal.reason);
      void read.catch(() => {});
      return;
    }
    signal.addEventListener('abort', abort, { once: true });
    read
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', abort))
      .catch(() => {});
  });
};

export type BoundedOptions = RequestOptions & { maxBytes: number; expectedStatus?: number };
export type BoundedBytes = {
  bytes: Uint8Array;
  offset: string | null;
  nextOffset: string | null;
  eof: string | null;
};
const contentLength = (resp: Response): number | undefined => {
  const text = resp.headers.get('content-length');
  if (text === null) return undefined;
  if (!/^(0|[1-9][0-9]*)$/.test(text) || !Number.isSafeInteger(Number(text)))
    throw new MandalaError('invalid retained Content-Length');
  return Number(text);
};
/** Complete-or-error, including an EOF read at the exact cap. No successful prefix. */
const completeBytes = async (
  resp: Response,
  max: number,
  signal?: AbortSignal,
): Promise<Uint8Array> => {
  if (!resp.body) {
    signal?.throwIfAborted();
    return new Uint8Array();
  }
  const reader = resp.body.getReader();
  let buffer: Uint8Array | undefined;
  let length = 0;
  let complete = false;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { done, value } = await abortedRead(reader.read(), signal);
      signal?.throwIfAborted();
      if (done) {
        complete = true;
        break;
      }
      if (value.byteLength > max - length)
        throw new MandalaError(
          'retained response exceeds its byte limit; publication, if requested, is unconfirmed',
        );
      // Own the allowed bytes: a tiny view can otherwise retain an enormous backing buffer.
      if (value.byteLength) {
        buffer ??= new Uint8Array(max);
        buffer.set(value, length);
      }
      length += value.byteLength;
    }
    return buffer === undefined
      ? new Uint8Array()
      : length === max
        ? buffer
        : buffer.slice(0, length);
  } finally {
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
};

/**
 * How big a request body is, when that can be known without consuming it.
 *
 * One definition because two decisions turn on it and they are the same
 * question: whether a caller's `contentLength` can be checked against what is
 * actually being sent, and whether undici needs `duplex: 'half'` to accept the
 * body at all. Split, they drift — and they drift in opposite directions, each
 * silent. A body wrongly called measurable has its length compared against
 * `undefined` and is refused; a body wrongly called unmeasurable has a caller's
 * number framed against bytes nobody counted.
 *
 * Measured off what the value has rather than what it is an instance of:
 * `byteLength` covers a `Uint8Array`, a `DataView` and a bare `ArrayBuffer`,
 * `size` covers a `Blob` or `File`, and all of those are bodies undici sends
 * with a length it works out itself. An `instanceof` in either position asks
 * where the constructor came from instead — which is how a cross-realm or
 * polyfilled value gets the wrong answer.
 *
 * Everything left has no size until it is read: a native `ReadableStream`, a
 * polyfilled or cross-realm one, the Node `Readable` an untyped caller can pass
 * because undici accepts one. That is exactly the body whose declared length
 * must be taken on trust, and exactly the body undici will not send without
 * half-duplex.
 */
export function bodyByteLength(body: unknown): number | undefined {
  const sized = body as { byteLength?: unknown; size?: unknown } | null | undefined;
  const measured = sized?.byteLength ?? sized?.size;
  return typeof measured === 'number' ? measured : undefined;
}

export type Query = Record<string, string | number | boolean | undefined>;

export type RequestOptions = {
  query?: Query;
  body?: unknown;
  /** Raw bytes (or a stream of them) as the request body, for the file upload. Exclusive with `body`. */
  raw?: Uint8Array | ReadableStream<Uint8Array>;
  /** Extra headers for this call only. */
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /**
   * Exempt this request from the client's per-request deadline.
   *
   * For streaming routes and explicitly unbounded file transfers. A stream is
   * meant to stay open — an agent run is minutes of clicking — and a copy's
   * duration depends on its size and link, not a fixed SDK default.
   *
   * A flag rather than "pass a signal and skip the timeout", which is what this
   * was at first and did not work: the composition below folds the timeout in
   * whenever there is one, so handing it a dummy signal changed nothing and the
   * stream was still killed at 60 seconds.
   */
  noTimeout?: boolean;
  /**
   * Raise this request's deadline to at least this many milliseconds.
   *
   * For the calls whose legitimate duration the caller knows better than the
   * client-wide default — an exec that granted the guest a long timeout, a
   * large file transfer. It only ever extends: the client's own setting still
   * applies when larger, and a client that disabled the deadline stays exempt.
   */
  minTimeoutMs?: number;
  /**
   * Send this request again, under the client's `retries` budget, when it is
   * refused with a `503` and `reason: "draining"`, whatever its method.
   *
   * For the calls that start an agent run (OPL-6094). The platform answers them
   * that way for a few minutes while it updates, before anything starts, so the
   * same request is safe to resend. Only the refusal's own shape counts: an
   * `error` that is a plain string, no record of a run beside it, and not an
   * answer reached through a redirect. No other failure of the request changes
   * its method's rule, and a client without `retries` still makes one attempt.
   */
  resendDraining?: boolean;
};

/**
 * One `Content-Range` window, as the response stated it.
 *
 * `total` is the whole file's length and not the window's — which is what makes
 * a paging loop possible at all: it is how a caller reads off how much is left
 * after being handed less than they asked for. Absent only where the response
 * answered `*`, which this platform does not do on a 206 but which the grammar
 * allows and a proxy in front of it could.
 */
export type ContentRange = {
  /** First byte of the window, inclusive. */
  start: number;
  /** Last byte of the window, inclusive. */
  end: number;
  /** The whole representation's length, when the response named one. */
  total?: number;
};

/** A non-JSON response body, with what the platform said it was. */
export type Bytes = {
  bytes: Uint8Array;
  contentType: string;
  /** From Content-Disposition, when the platform named the file. */
  filename?: string;
  /**
   * The response's status.
   *
   * Carried because a `206` and a `200` are the same bytes and opposite
   * answers: one is the window that was asked for, the other is the whole file
   * with the range ignored. Without the status a caller cannot tell which they
   * got, and a `Range` becomes write-only — you could ask for a window and not
   * learn what came back.
   */
  status: number;
  /** Which bytes these are, and how many the file has. Present on a `206`. */
  contentRange?: ContentRange;
  /**
   * `Accept-Ranges`, lowercased. `none` is a file whose length the guest could
   * not report — a `/proc` entry — which cannot be windowed at all.
   */
  acceptRanges?: string;
  /**
   * `X-GC-Frame`, lowercased, when the response carried one. `suspended` on a
   * screenshot is the saved frame of a suspended computer rather than a live
   * capture.
   */
  frame?: string;
  /**
   * `X-GC-Capture` and `X-GC-Capture-Size`, as sent, when the response carried
   * them: on a live screenshot, the name of the capture it was cut from and
   * that capture's own size (platform OPL-5852). Read for their shape by the
   * screenshot, not here.
   */
  capture?: string;
  captureSize?: string;
};

/**
 * A collection read the platform may have had to answer short.
 *
 * `incomplete` present means the list is short. The number is one of three
 * quantities and does not say which: the platform's own shortfall, counted out
 * of what the placement cache could account for and legitimately `0` because a
 * computer created during an outage was never cached against the host now
 * holding it; or, when the platform called the answer whole, how many rows this
 * client could not decode and dropped; or `0` for a response that carried no
 * body at all, which is a list this client cannot size. All three leave the
 * same array — one shorter than the estate — which is what a caller acts on, so
 * they share the channel. Presence is the signal and the number is detail —
 * hence `null` versus a number, rather than a count that means nothing at zero.
 */
export type Listing<T> = {
  items: T[];
  /**
   * `null` when the answer was complete. A number — possibly 0 — when it was
   * not, being the platform's shortfall, this client's dropped rows, or a body
   * that never arrived, with no way to tell them apart. Branch on presence, not
   * on the number.
   */
  incomplete: number | null;
};

/**
 * The array check {@link Transport.jsonArray} and {@link Transport.listing} share.
 *
 * The array-ness is checked rather than cast. A caller that casts and then
 * calls `.map` on an object gets `data.map is not a function` — an anonymous
 * TypeError naming neither the request nor the platform, which is the failure
 * #decode exists to prevent one layer up. A missing body is an empty list,
 * because there is nothing else it could be handed back as and a caller of
 * {@link jsonArray} has nowhere to put a caveat — {@link Transport.listing},
 * which does, marks that same answer incomplete rather than reading it as an
 * account with nothing in it.
 */
function expectArray(data: unknown, method: string, path: string): unknown[] {
  if (data == null) return [];
  if (!Array.isArray(data)) {
    throw new MandalaError(
      `expected a JSON array from ${method} ${path}, got: ${JSON.stringify(data).slice(0, 200)}`,
    );
  }
  return data;
}

/** One server-sent event off a streaming route. */
export type SSEEvent = { event: string; data: unknown };

export type TransportOptions = {
  /** Explicit key; otherwise MANDALA_API_KEY, then the local credentials file. */
  apiKey?: string;
  /** Local credential profile; defaults to MANDALA_PROFILE, then the saved default. */
  profile?: string;
  /** Defaults to `MANDALA_BASE_URL`, then the public API. */
  baseUrl?: string;
  /**
   * Per-request timeout in milliseconds. `0` disables it.
   *
   * Applied by composing an {@link AbortSignal}, so a caller's own `signal`
   * still cancels — whichever fires first wins.
   */
  timeoutMs?: number;
  /** Additional safe GET/HEAD attempts on connection failures or 502/503/504. Default: 0.
   * Backoff starts at 250ms and doubles to 30s; Retry-After is a lower bound.
   * One deadline covers all attempts, and a wait that cannot end before it is
   * not started: the last answer is thrown. Legacy consuming execution polls are excluded.
   * The same budget also resends the calls that start an agent run when the
   * platform refuses them with a 503 `reason: "draining"` during an update,
   * which it answers before anything starts; nothing else they meet is resent.
   */
  retries?: { idempotent: number };
  /** Swap in a fetch implementation. Defaults to the global one. */
  fetch?: typeof globalThis.fetch;
  /**
   * Your own product token, such as `my-app/1.2`, appended to the
   * `User-Agent` this SDK sends: `mandala-computer-ts/<VERSION> node/<version>
   * my-app/1.2`. Printable ASCII only. Browsers do not let a page set a
   * `User-Agent`, so outside Node (and the runtimes that report a Node
   * version) none is sent and this is only checked.
   */
  userAgent?: string;
};

/**
 * `node/<version>` in a runtime that reports a Node version — Node itself, and
 * Bun and Deno, which do — or `undefined` in a browser, which forbids a page
 * to set `User-Agent` and gets none from this SDK.
 */
export function runtimeToken(proc: unknown): string | undefined {
  const node = isRecord(proc) && isRecord(proc.versions) ? proc.versions.node : undefined;
  return typeof node === 'string' && node ? `node/${node}` : undefined;
}

/**
 * The `User-Agent` a client sends: this SDK and its version, the runtime, then
 * the caller's own token. `undefined` where there is no runtime token, which is
 * a browser.
 */
export function userAgentHeader(
  product: string | undefined,
  suffix: string | undefined,
  runtime: string | undefined,
): string | undefined {
  if (runtime === undefined) return undefined;
  return [product, runtime, suffix].filter((part) => part).join(' ');
}

/**
 * A response, carried with the deadline the request was made under.
 *
 * Kept together because consuming the body is the second half of the request
 * and runs under the same signal — see {@link Transport.#readBody}, which needs
 * the number to say what a mid-read abort actually was.
 */
type Sent = { resp: Response; timeoutMs: number; signal?: AbortSignal };

/**
 * A message out of a parsed error body, from whichever hop wrote it.
 *
 * `error` is this platform's shape. `detail` and `title` are RFC 9457, which is
 * what Cloudflare answers a request carrying `Accept: application/json` — every
 * request from this client — for the 5xx statuses it generates itself: 500, 502,
 * 504 and the whole 520-526 range. Unrecognised, that body reached `err.message`
 * as 500 characters of raw JSON with the one readable sentence buried in it.
 *
 * Reading it is not the same as deferring to it — see `namedTheFailure`, which
 * still counts only `error`. On a status this SDK has wording for, its own
 * sentence says what a caller can do about it and Cloudflare's does not; this
 * matters for the statuses left over, where the alternative is the raw body.
 */
const messageFromBody = (body: unknown): string | undefined => {
  if (!body || typeof body !== 'object') return undefined;
  const said = (v: unknown) => (typeof v === 'string' && v.trim() ? v : undefined);
  const b = body as { error?: unknown; detail?: unknown; title?: unknown };
  const nested =
    b.error && typeof b.error === 'object' && !Array.isArray(b.error)
      ? (b.error as { message?: unknown }).message
      : undefined;
  return said(b.error) ?? said(nested) ?? said(b.detail) ?? said(b.title);
};

/** The incomplete-header count, or 0 for anything that is not a number. */
const incompleteCount = (header: string): number => {
  const n = Number(header);
  return Number.isFinite(n) ? n : 0;
};

/**
 * How short an answer is, in {@link Listing.incomplete}'s spelling: `null` for
 * not short at all, and the count otherwise.
 *
 * Zero is the one number this cannot report, and deliberately — the platform
 * sends `0` for a shortfall it cannot size, so a `0` derived from counting
 * would claim a fan-out failure that never happened.
 *
 * Shared with the event stream's opening frame, which drops undecodable
 * entries out of its own two collections and has the same thing to say about
 * it. One rule for what "short" means, so a caller who has learned to read it
 * on a listing reads it there too.
 */
export const shortfall = (missing: number): number | null => (missing > 0 ? missing : null);

/**
 * A `Content-Range` on a response that carried bytes: `bytes 0-1048575/2147483648`.
 *
 * Refused rather than half-read when the positions do not describe a window —
 * this number is what a paging loop asks the next request from, so a start it
 * cannot trust is worse than no start at all. The total is treated more gently:
 * it is dropped when it contradicts the window, because losing "how much is
 * left" still leaves the caller with bytes they know the position of.
 */
export function parseContentRange(header: string | null): ContentRange | undefined {
  if (!header) return undefined;
  const m = /^\s*bytes\s+(\d+)\s*-\s*(\d+)\s*\/\s*(\d+|\*)\s*$/i.exec(header);
  if (!m) return undefined;
  const start = Number(m[1]);
  const end = Number(m[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return undefined;
  const total = m[3] === '*' ? Number.NaN : Number(m[3]);
  // `end` is inclusive, so a file of `total` bytes has no byte at `total`.
  return Number.isSafeInteger(total) && total > end ? { start, end, total } : { start, end };
}

/**
 * The file's length off an unsatisfied range's `Content-Range`, whose window is
 * a bare `*` and whose total is the number wanted.
 *
 * The whole point of a 416 — the caller asked a question about a file whose
 * size they did not know, and this is the one answer that lets them ask again
 * correctly instead of guessing. Read here rather than left for a caller to
 * regex out of a header they never see.
 */
export function unsatisfiedTotal(header: string | null): number | undefined {
  if (!header) return undefined;
  const m = /^\s*bytes\s*\*\s*\/\s*(\d+)\s*$/i.exec(header);
  if (!m) return undefined;
  const total = Number(m[1]);
  return Number.isSafeInteger(total) ? total : undefined;
}

/** One `RateLimit-*` header, as a non-negative integer, or `undefined`. */
const rateHeader = (header: string | null): number | undefined => {
  const value = header?.trim();
  if (!value || !/^\d+$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : undefined;
};

/** The `RateLimit-*` headers a response carried, or `undefined` for none. */
export function rateLimitInfo(headers: Headers): RateLimitInfo | undefined {
  const info: RateLimitInfo = {};
  const limit = rateHeader(headers.get('ratelimit-limit'));
  const remaining = rateHeader(headers.get('ratelimit-remaining'));
  const resetSeconds = rateHeader(headers.get('ratelimit-reset'));
  if (limit !== undefined) info.limit = limit;
  if (remaining !== undefined) info.remaining = remaining;
  if (resetSeconds !== undefined) info.resetSeconds = resetSeconds;
  return Object.keys(info).length ? info : undefined;
}

/** Whether an exec's answer says no retained result was published. */
export const retainedOutputUnavailable = (headers: Headers): boolean =>
  headers.get('x-gc-retained-output')?.trim().toLowerCase() === 'unavailable';

/**
 * Why no retained result was published, when a limit is why: `computer_quota`
 * or `account_quota` (full until objects expire or are deleted or, just after a
 * failed capture or publish, for a few seconds) or `capacity` (shared capacity,
 * which usually clears by itself; see `RetainedOutputReason`). Read only beside
 * {@link retainedOutputUnavailable}; `undefined` for any other reason.
 */
export const retainedOutputReason = (headers: Headers): RetainedOutputReason | undefined => {
  if (!retainedOutputUnavailable(headers)) return undefined;
  const reason = headers.get('x-gc-retained-output-reason')?.trim().toLowerCase();
  return reason ? reason : undefined;
};

/** A Retry-After header, in milliseconds from now. */
const retryAfterMs = (header: string | null, cap = true): number | undefined => {
  if (!header) return undefined;
  const value = header.trim();
  const seconds = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  const delay =
    // Keep digit-only overflow for the guarded, chunked retry wait. Public
    // error metadata keeps its existing finite-value behavior.
    (Number.isFinite(seconds) && seconds >= 0) || (!cap && seconds === Number.POSITIVE_INFINITY)
      ? seconds * 1_000
      : (() => {
          // HTTP dates have three supported formats. Date.parse alone also
          // accepts unrelated strings, including negative numbers and ISO dates.
          const httpDate =
            /^(?:[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT|[A-Za-z]+, \d{2}-[A-Za-z]{3}-\d{2} \d{2}:\d{2}:\d{2} GMT|[A-Za-z]{3} [A-Za-z]{3} {1,2}\d{1,2} \d{2}:\d{2}:\d{2} \d{4})$/;
          if (!httpDate.test(value)) return undefined;
          // The asctime form omits the zone, but HTTP dates always mean GMT.
          const at = Date.parse(value.endsWith(' GMT') ? value : `${value} GMT`);
          if (!Number.isFinite(at)) return undefined;
          return Math.max(at - Date.now(), 0);
        })();
  // Node timers wrap a delay above MAX_TIMER_MS to 1ms. An unbounded
  // Retry-After would then become an immediate retry of a 429, which is the
  // opposite of what the header asked for.
  if (delay === undefined) return undefined;
  return cap ? Math.min(delay, MAX_TIMER_MS) : delay;
};

/** Chunk long waits so valid Retry-After values cannot overflow a native timer. */
async function retrySleep(delay: number, signal?: AbortSignal): Promise<void> {
  while (delay > 0) {
    const chunk = Math.min(delay, MAX_TIMER_MS);
    await new Promise<void>((resolve, reject) => {
      signal?.throwIfAborted();
      const abort = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        reject(signal?.reason);
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', abort);
        resolve();
      }, chunk);
      signal?.addEventListener('abort', abort, { once: true });
    });
    delay -= chunk;
  }
  signal?.throwIfAborted();
}

/** Buffer one complete finite answer; cancellation releases its reader before any retry. */
async function finiteBytes(resp: Response, signal?: AbortSignal): Promise<Uint8Array> {
  if (!resp.body) {
    signal?.throwIfAborted();
    return new Uint8Array();
  }
  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await abortedRead(reader.read(), signal);
      signal?.throwIfAborted();
      if (done) break;
      chunks.push(value.slice());
      size += value.length;
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export class Transport {
  readonly baseUrl: string;
  readonly #headers: Record<string, string>;
  readonly #timeoutMs: number;
  readonly #fetch: typeof globalThis.fetch;
  readonly #retries: number;
  readonly #retryDelays = new WeakMap<APIError, number>();
  readonly #terminalBodies = new WeakSet<APIError>();

  /**
   * @param product this SDK's own `User-Agent` token,
   * `mandala-computer-ts/<VERSION>`. Passed by {@link Client}, which is where
   * `VERSION` lives; the release check reads it there.
   */
  constructor(opts: TransportOptions = {}, product?: string) {
    // Refused here rather than left to fetch: a CR or LF would be a header
    // injection, which fetch refuses only when the first request is made, with
    // a TypeError that names neither this option nor this SDK.
    if (
      opts.userAgent !== undefined &&
      (typeof opts.userAgent !== 'string' ||
        !/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(opts.userAgent))
    ) {
      throw new ValidationError(
        `userAgent must be printable ASCII with no leading or trailing space, such as 'my-app/1.2' (got ${JSON.stringify(opts.userAgent)})`,
      );
    }
    const retries = opts.retries;
    if (
      retries !== undefined &&
      (!isRecord(retries) ||
        Object.keys(retries).length !== 1 ||
        !Object.hasOwn(retries, 'idempotent') ||
        !Number.isInteger(retries.idempotent) ||
        retries.idempotent < 0)
    )
      throw new ValidationError('retries must be { idempotent: a non-negative finite integer }');
    this.#retries = retries?.idempotent ?? 0;
    const credentials = resolveCredentials(opts);
    const key = credentials.apiKey;
    const baseUrl = credentials.baseUrl;
    this.baseUrl = baseUrl;
    try {
      // Named here rather than left for `new URL` on the first request: that
      // throw is a raw TypeError ("Invalid URL") that says nothing about
      // baseUrl, and the empty-string case above is the one we already recover.
      void new URL(this.baseUrl);
    } catch {
      throw new ValidationError(`baseUrl must be an absolute URL (got ${JSON.stringify(baseUrl)})`);
    }
    // Every request is `${baseUrl}/${path}`, so a query or a fragment on the
    // base would swallow the path: `https://h/api/v1?t=x` asked for
    // `?t=x/computers`. Refused rather than rearranged, as a saved profile's
    // base URL already is.
    if (/[?#]/.test(baseUrl)) {
      throw new ValidationError(
        `baseUrl must not carry a query or a fragment (got ${JSON.stringify(baseUrl)}); ` +
          'pass the API root alone, such as https://app.mandala.computer/api/v1',
      );
    }
    this.#headers = { Authorization: `Bearer ${key}`, Accept: 'application/json' };
    const userAgent = userAgentHeader(
      product,
      opts.userAgent,
      runtimeToken((globalThis as { process?: unknown }).process),
    );
    if (userAgent !== undefined) this.#headers['User-Agent'] = userAgent;
    // Checked here for the reason #deadlineMs checks minTimeoutMs below — one
    // hazard with two doors into it, and only one of them was guarded. A NaN
    // (`timeoutMs: Number(unsetEnvVar)` is the usual spelling) reads as "no
    // timeout" there and silently removes the one guard against a request
    // hanging forever; a negative reaches the same place through Math.max; an
    // Infinity surfaces later as a baffling "could not reach <baseUrl>" out of
    // AbortSignal.timeout. 0 is the documented way to disable the deadline and
    // stays legal.
    const timeoutMs = opts.timeoutMs ?? 60_000;
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || timeoutMs > MAX_TIMER_MS) {
      throw new ValidationError(
        `timeoutMs must be a non-negative finite number no greater than ${MAX_TIMER_MS} (got ${timeoutMs})`,
      );
    }
    this.#timeoutMs = timeoutMs;
    // Named, like every other misconfiguration this constructor refuses. The
    // line below is `globalThis.fetch.bind(...)`, so a runtime without one
    // failed with `TypeError: Cannot read properties of undefined (reading
    // 'bind')` — a message that names neither fetch, nor this SDK, nor the fix
    // — on the first `new Client()`. cli.ts and events.ts both make exactly
    // this check for `WebSocket` and say what is missing.
    if (!opts.fetch && typeof globalThis.fetch !== 'function') {
      throw new ValidationError(
        'this runtime has no global fetch — pass one as `fetch`, or use Node 22 or newer',
      );
    }
    // Bound to globalThis rather than passed bare: an unbound `fetch` throws
    // "Illegal invocation" in some runtimes.
    this.#fetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  }

  #url(path: string, query?: Query): string {
    const url = new URL(`${this.baseUrl}/${path.replace(/^\/+/, '')}`);
    for (const [k, v] of Object.entries(query ?? {})) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    return url.toString();
  }

  /** This request's deadline in milliseconds, or 0 for none. */
  #deadlineMs(opts: RequestOptions): number {
    const min = opts.minTimeoutMs ?? 0;
    // Refused rather than absorbed: a NaN — timeoutS: Number(unsetEnvVar) is
    // the usual spelling — poisons Math.max, reads as "no timeout" below, and
    // silently removes the one guard against a request hanging forever; an
    // Infinity surfaces later as a baffling "could not reach <baseUrl>" out
    // of AbortSignal.timeout. Both are caller mistakes, named as such here.
    //
    // Judged BEFORE the early return, though the branches below it never read
    // the number. Behind it, the identical `timeoutMs: NaN` was named on a
    // default client and accepted in silence on one built with `timeoutMs: 0`
    // — so whether a caller learns their argument is nonsense depended on a
    // setting made somewhere else entirely, which is the constructor's own
    // "one hazard with two doors into it" the other way round.
    if (!Number.isFinite(min) || min < 0 || min > MAX_TIMER_MS) {
      throw new ValidationError(
        `the timeout for this request must be between 0 and ${MAX_TIMER_MS}ms (got ${min})`,
      );
    }
    if (opts.noTimeout || !this.#timeoutMs) return 0;
    // Whole milliseconds: AbortSignal.timeout refuses a fraction with a raw
    // RangeError, before anything is sent. Both are capped at an integer, so
    // rounding up cannot pass it.
    return Math.ceil(Math.max(this.#timeoutMs, min));
  }

  /**
   * The caller's signal and this request's timeout, as one.
   *
   * `AbortSignal.any` rather than replacing the caller's: a request that both
   * has a deadline and belongs to a cancellable operation must honour both, and
   * whichever fires first is the one that matters.
   */
  #signal(caller: AbortSignal | undefined, timeoutMs: number): AbortSignal | undefined {
    if (!timeoutMs) return caller;
    const timeout = AbortSignal.timeout(timeoutMs);
    return caller ? AbortSignal.any([caller, timeout]) : timeout;
  }

  #retryDelay(
    method: string,
    path: string,
    error: unknown,
    attempt: number,
    opts: RequestOptions,
  ): number | undefined {
    if (attempt >= this.#retries) return undefined;
    // A call that starts an agent run, refused during a platform update before
    // anything started (OPL-6094): safe to resend whatever its method, where it
    // asked to be. Every other failure of it keeps its method's rule below.
    const draining = opts.resendDraining === true && refusedWhileDraining(error);
    // The PID endpoint advances a shared output cursor, despite its GET method.
    const pathname = new URL(this.#url(path)).pathname;
    if (
      (!draining &&
        (!['GET', 'HEAD'].includes(method.toUpperCase()) ||
          /\/computers\/[^/]+\/exec\/[^/]+\/?$/.test(pathname))) ||
      isTimeoutFailure(error) ||
      (error instanceof APIError && this.#terminalBodies.has(error))
    )
      return undefined;
    if (
      !(error instanceof ConnectionError) &&
      !(error instanceof APIError && [502, 503, 504].includes(error.status))
    )
      return undefined;
    return Math.max(
      Math.min(250 * 2 ** Math.min(attempt, 7), 30_000),
      error instanceof APIError ? (this.#retryDelays.get(error) ?? error.retryAfterMs ?? 0) : 0,
    );
  }

  async #exchange<T>(
    method: string,
    path: string,
    opts: RequestOptions,
    read: (sent: Sent) => Promise<T>,
  ): Promise<T> {
    const timeoutMs = this.#deadlineMs(opts);
    const operation = { timeoutMs, signal: this.#signal(opts.signal, timeoutMs) };
    const started = Date.now();
    for (let attempt = 0; ; attempt++) {
      try {
        const sent = await this.#fetchRaw(method, path, opts, operation);
        return await read(sent);
      } catch (error) {
        // The caller's own reason goes back as it is, never written to: it can be
        // an error of this SDK that already names another call's key.
        if (opts.signal?.aborted && Object.is(error, opts.signal.reason)) throw error;
        if (operation.signal?.aborted) throw withIdempotencyKey(error, opts);
        const delay = this.#retryDelay(method, path, error, attempt, opts);
        if (delay === undefined) throw withIdempotencyKey(error, opts);
        // A wait that cannot end before the deadline would spend the rest of
        // it and then report a timeout in place of the answer the platform
        // gave — a 503 and its Retry-After, which say more and which a caller
        // may still act on (OPL-5973). So the answer is thrown now.
        if (timeoutMs && Date.now() - started + delay >= timeoutMs)
          throw withIdempotencyKey(error, opts);
        try {
          await retrySleep(delay, operation.signal);
        } catch {
          if (opts.signal?.aborted) throw opts.signal.reason;
          // The deadline, firing inside a wait the check above expected to
          // fit: still the platform's answer, for the same reason.
          throw withIdempotencyKey(error, opts);
        }
      }
    }
  }

  async #fetchRaw(
    method: string,
    path: string,
    opts: RequestOptions = {},
    operation?: { timeoutMs: number; signal?: AbortSignal },
  ): Promise<Sent> {
    const timeoutMs = operation?.timeoutMs ?? this.#deadlineMs(opts);
    const signal = operation ? operation.signal : this.#signal(opts.signal, timeoutMs);
    const headers: Record<string, string> = { ...this.#headers, ...opts.headers };
    let body: string | Uint8Array | ReadableStream<Uint8Array> | undefined;
    // The two are documented as exclusive and the branch below picks `raw`, so
    // a caller who set both got a request that silently dropped the half they
    // could see. Only reachable from inside this package — neither Transport
    // nor RequestOptions is exported — which is why it is a refusal here rather
    // than a type: an invariant no compiler is checking is one that has to be
    // checked at the point it is relied on.
    if (opts.raw !== undefined && opts.body !== undefined) {
      throw new ValidationError('pass raw or body, not both');
    }
    if (opts.raw !== undefined) {
      // The file upload's body IS the file. Content-Type is deliberately
      // octet-stream rather than guessed from the path: the platform writes the
      // bytes it is given and never looks, and a guess here would be a claim
      // about a file we did not read.
      headers['Content-Type'] = 'application/octet-stream';
      body = opts.raw;
    } else if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.body);
    }

    let resp: Response;
    try {
      // Node's fetch (undici) refuses a ReadableStream body unless the request
      // is marked half-duplex: the stream is sent, then the response is read.
      // Without it every streamed upload — including `mandala scp file vm:/path`
      // — dies with "duplex option is required when sending a body" before a
      // byte leaves the machine. The test recorder consumes the stream itself
      // and never hits this check, so nothing below it is covered by a test and
      // it has to be right by construction.
      //
      // Set for every body whose size cannot be read off it, not for every body
      // that is a `ReadableStream` of this realm: those are different sets, and
      // the difference is the bodies this SDK deliberately accepts from another
      // realm. Asked as an instance test, a polyfilled or cross-realm stream —
      // or the Node `Readable` undici takes from an untyped caller — goes out
      // without the flag, and undici then either refuses it outright or, for a
      // shape it recognises as neither stream nor bytes, stringifies it to
      // `[object Object]` and frames THAT against the caller's Content-Length.
      // A measurable body must not have the flag: undici works its length out
      // itself, and a custom fetch that forwarded a duplex it never needed
      // would be a change in the request that is not the request.
      const init: RequestInit & { duplex?: 'half' } = {
        method,
        headers,
        // Cast because @types/node does not put Uint8Array in BodyInit even
        // though undici accepts it.
        body: body as RequestInit['body'],
        signal,
        // Fetch follows redirects by default. A 301/302 on POST is converted
        // to GET with the body dropped, and Authorization is stripped on a
        // cross-origin hop — including `http://` → `https://`. The SDK then
        // sees only the final response, so a baseUrl missing its trailing path
        // — the case the poll predicate already treats as fatal — is followed
        // instead of reported. Manual so the 3xx reaches `!resp.ok`.
        // `redirect: 'error'` throws a TypeError and would hide the 301 as a
        // connection failure.
        redirect: 'manual',
      };
      if (opts.raw !== undefined && bodyByteLength(opts.raw) === undefined) init.duplex = 'half';
      signal?.throwIfAborted();
      const pending = this.#fetch(this.#url(path, opts.query), init);
      void pending.then(
        (response) => {
          if (signal?.aborted) void response.body?.cancel().catch(() => {});
        },
        () => {},
      );
      resp = await abortedRead(pending, signal);
    } catch (cause) {
      // A caller's own signal firing is a cancellation whatever its reason is
      // named. Judged first, so a custom reason — `ac.abort(new Error(...))` —
      // is not rewritten below into a claim that the platform was unreachable.
      if (opts.signal?.aborted) throw opts.signal.reason;
      // A timeout is reported as what it is. Left as the raw TimeoutError from
      // AbortSignal.timeout it says only "the operation was aborted", which is
      // indistinguishable from a caller cancelling on purpose.
      // The INTERRUPTED class, because a deadline that fires says nothing about
      // whether the request went out — and a timeout is the shape where it most
      // likely did and the platform is most likely still working on it. This
      // used to be a plain ConnectionError, so `isTransient` told an embedder a
      // timed-out create was safe to replay (OPL-3855).
      if (cause instanceof Error && cause.name === 'TimeoutError') {
        throw new ConnectionInterruptedError(
          `${method} ${path} timed out after ${timeoutMs}ms. It may have been received, so ` +
            'treat anything it would have changed as unknown rather than undone.',
          { cause },
        );
      }
      if (cause instanceof Error && cause.name === 'AbortError') throw cause;
      // Rewritten, because the raw message names a DNS or TLS failure and the
      // thing a caller can act on is "the platform is not reachable".
      //
      // Two classes, because a rejected fetch is two different outcomes wearing
      // one shape. A refused socket means nothing was dispatched and a create
      // may be replayed; a socket that died with the request already on the wire
      // means the platform may have acted and the answer was lost.
      const detail = cause instanceof Error ? cause.message : String(cause);
      if (neverDispatched(cause)) {
        throw new ConnectionError(`could not reach ${this.baseUrl}: ${detail}`, { cause });
      }
      throw new ConnectionInterruptedError(
        `${method} ${path} to ${this.baseUrl} failed after the request was sent: ${detail}. ` +
          'It may have been received, so treat anything it would have changed as unknown ' +
          'rather than undone.',
        { cause },
      );
    }
    if (!resp.ok) {
      const failure = this.#error(resp, method, path, timeoutMs, opts.signal, signal);
      const error = await failure;
      const delay = retryAfterMs(resp.headers.get('retry-after'), false);
      if (delay !== undefined) this.#retryDelays.set(error, delay);
      throw error;
    }
    return { resp, timeoutMs, signal };
  }

  /**
   * Read a response body, reporting a deadline that fired mid-read as one.
   *
   * The composed signal governs the body as well as the headers, so a download
   * whose bytes stop arriving is aborted here rather than at the fetch — long
   * after #fetchRaw's own translation has gone out of scope. Left raw, the
   * TimeoutError says only "the operation was aborted", which is exactly what a
   * caller cancelling on purpose says, and the two are worth telling apart on
   * the transfer routes most likely to hit a deadline in the first place.
   */
  async #readBody<T>(
    read: () => Promise<T>,
    method: string,
    path: string,
    sent: Sent,
    caller?: AbortSignal,
    /**
     * Whether a dead socket becomes a {@link ConnectionInterruptedError} here.
     *
     * True everywhere but `#error`, where the body being read is the body of a
     * response that ALREADY CARRIES A STATUS. A reset partway through that one
     * loses nothing worth reporting — the platform answered, and the answer is
     * the status — so wrapping it would throw away a `ConflictError` the caller
     * can act on and hand back a connection failure instead, which is both less
     * information and a different retry answer.
     *
     * The timeout below is not covered by this, deliberately. A deadline firing
     * is the caller's own budget running out rather than the platform's answer
     * being incomplete, and reporting that as an ordinary HTTP failure is what
     * the branch was added to stop.
     */
    wrapTransportFailure = true,
  ): Promise<T> {
    try {
      return await abortedRead(read(), sent.signal);
    } catch (cause) {
      // A caller's own signal firing is a cancellation whatever its reason is
      // named, and is never rewritten — #fetchRaw's rule, for its reason.
      if (caller?.aborted) throw caller.reason;
      // Always the post-dispatch class from here down. Getting into this method
      // means the response headers arrived, so the platform received the request
      // and acted on it; what was lost is the answer (OPL-3855).
      if (cause instanceof Error && cause.name === 'TimeoutError') {
        throw new ConnectionInterruptedError(
          `${method} ${path} timed out after ${sent.timeoutMs}ms while reading the response. ` +
            'The request was received, so treat anything it would have changed as unknown ' +
            'rather than undone.',
          { cause },
        );
      }
      // The case that used to fall straight through. A socket that dies
      // mid-body surfaces from fetch as `TypeError: terminated` — a name no
      // list of abort names will ever have — carrying a SocketError as its
      // cause, so it left this method as a bare TypeError: neither transient
      // nor pollable, and a wait loop died on a blip it existed to outlast.
      if (wrapTransportFailure && isTransportFailure(cause)) {
        throw new ConnectionInterruptedError(
          `could not finish reading ${method} ${path}: ${
            cause instanceof Error ? cause.message : String(cause)
          }. The request was received, so treat anything it would have changed as unknown ` +
            'rather than undone.',
          { cause },
        );
      }
      throw cause;
    }
  }

  /**
   * The platform's own message, when it sent one.
   *
   * Worth the trouble: these are written to be acted on — "send a new name or a
   * new size, not both", "this computer was built from a golden image that
   * predates window actions" — and replacing them with a status line throws
   * away the only part of the response anybody can do anything with.
   */
  async #error(
    resp: Response,
    method: string,
    path: string,
    timeoutMs: number,
    caller?: AbortSignal,
    boundedSignal?: AbortSignal,
  ): Promise<APIError> {
    let body: unknown;
    let terminalBody = false;
    let message = `HTTP ${resp.status}`;
    // Read through #readBody, not `.catch(() => '')`. The composed signal
    // governs this body like any other, so a caller cancelling here, or a
    // deadline firing here, used to be swallowed and answered with the status
    // instead — a caller that abandoned a request on purpose was told
    // `ConflictError`, which this SDK documents as the one worth retrying.
    // #fetchRaw's rule, applied to the one body that was outside it.
    const text = await this.#readBody(
      () => textUpTo(resp, MAX_ERROR_BODY_BYTES, boundedSignal),
      method,
      path,
      { resp, timeoutMs },
      caller,
      // A body that would not come says nothing the status does not. See the
      // parameter's own note: wrapping a reset here would replace a status the
      // platform actually sent with a connection failure (OPL-3855).
      false,
    ).catch((cause) => {
      if (caller?.aborted || cause instanceof ConnectionError) throw cause;
      // Keep the typed status and its metadata, including for default-off
      // callers, but retain the retry distinction privately. Only a known
      // non-timeout transport interruption permits another attempt; decoding
      // and unclassified body failures cannot become permission through 503.
      terminalBody = isTimeoutFailure(cause) || !isTransportFailure(cause);
      return '';
    });
    if (text) {
      try {
        body = JSON.parse(text);
        message = messageFromBody(body) ?? text.slice(0, 500);
      } catch {
        message = text.slice(0, 500);
        // Kept whole, not just read. errorForStatus replaces the message on
        // every edge status with wording of its own, and this is the only copy
        // of what the edge actually said — a Cloudflare Ray ID lives in that
        // HTML and nowhere else, and it is the first thing support asks for.
        // Untruncated because the Ray ID sits in the page's footer, well past
        // the 500 characters the message is cut to. Shown to nobody; available
        // to whoever needs it.
        body = text;
      }
    }
    const error = errorForStatus(resp.status, message, body, {
      method,
      requestId: resp.headers.get('x-request-id') ?? undefined,
      allow: resp.headers.get('allow') ?? undefined,
      wwwAuthenticate: resp.headers.get('www-authenticate') ?? undefined,
      retryAfterMs: retryAfterMs(resp.headers.get('retry-after')),
      rateLimit: rateLimitInfo(resp.headers),
      ...(retainedOutputUnavailable(resp.headers)
        ? { retainedOutput: 'unavailable' as const }
        : {}),
      ...(retainedOutputReason(resp.headers) === undefined
        ? {}
        : { retainedOutputReason: retainedOutputReason(resp.headers) }),
      // Only ever set on a 416, which is the one status that answers with a
      // Content-Range naming the file rather than a window of it.
      rangeTotal: unsatisfiedTotal(resp.headers.get('content-range')),
    });
    if (terminalBody) this.#terminalBodies.add(error);
    // A `fetch` passed to the client can follow a redirect that `redirect:
    // 'manual'` asked it not to, and then this answer is not the platform's to
    // the request sent. Kept as it came, but its retry advice is not taken
    // (OPL-6094).
    if (resp.redirected === true) markRedirected(error);
    return error;
  }

  /**
   * A JSON body, or nothing, or a named failure.
   *
   * A captive portal or a misconfigured proxy answers 200 with an HTML page,
   * and the difference between `expected JSON from GET /computers, got:
   * <!DOCTYPE html…` and a bare `SyntaxError: Unexpected token '<'` is whether
   * the reader learns which request went wrong.
   */
  async #decode<T>(
    sent: Sent,
    method: string,
    path: string,
    caller?: AbortSignal,
  ): Promise<T | undefined> {
    if (sent.resp.status === 204) return undefined;
    const text = await this.#readBody(
      async () => new TextDecoder().decode(await finiteBytes(sent.resp, sent.signal)),
      method,
      path,
      sent,
      caller,
    );
    if (!text) return undefined;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new MandalaError(`expected JSON from ${method} ${path}, got: ${text.slice(0, 200)}`);
    }
  }

  async json<T = unknown>(
    method: string,
    path: string,
    opts: RequestOptions = {},
    responseStatus?: (status: number, headers: Headers) => void,
  ): Promise<T> {
    return this.#exchange(method, path, opts, async (sent) => {
      const value = (await this.#decode<T>(sent, method, path, opts.signal)) as T;
      responseStatus?.(sent.resp.status, sent.resp.headers);
      return value;
    });
  }

  async #bounded(
    method: string,
    path: string,
    opts: BoundedOptions,
    binary: boolean,
  ): Promise<BoundedBytes> {
    if (
      !Number.isSafeInteger(opts.maxBytes) ||
      opts.maxBytes < 0 ||
      opts.maxBytes > 64 * 1024 * 1024
    )
      throw new ValidationError('invalid retained response byte limit');
    opts.signal?.throwIfAborted();
    return this.#exchange(
      method,
      path,
      { ...opts, headers: { ...opts.headers, 'Accept-Encoding': 'identity' } },
      async (sent) => {
        const { resp } = sent;
        return this.#readBody(
          async () => {
            try {
              sent.signal?.throwIfAborted();
              if (resp.status !== (opts.expectedStatus ?? 200))
                throw new MandalaError(
                  'unexpected retained response status; publication, if requested, is unconfirmed',
                );
              const type = resp.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
              const encoding = resp.headers.get('content-encoding');
              if (
                resp.headers.has('content-range') ||
                (encoding !== null && encoding.toLowerCase() !== 'identity')
              )
                throw new MandalaError('partial or encoded retained response is unsupported');
              if (
                resp.status !== 204 &&
                type !== (binary ? 'application/octet-stream' : 'application/json')
              )
                throw new MandalaError('unexpected retained response Content-Type');
              const declared = contentLength(resp);
              if (
                (binary && declared === undefined) ||
                (declared !== undefined && declared > opts.maxBytes)
              )
                throw new MandalaError(
                  'retained response Content-Length exceeds or omits the allowed length',
                );
              const bytes = await completeBytes(resp, opts.maxBytes, sent.signal);
              sent.signal?.throwIfAborted();
              if (declared !== undefined && declared !== bytes.length)
                throw new MandalaError('retained response Content-Length mismatch');
              return {
                bytes,
                offset: resp.headers.get('x-result-offset'),
                nextOffset: resp.headers.get('x-result-next-offset'),
                eof: resp.headers.get('x-result-eof'),
              };
            } finally {
              if (!resp.bodyUsed) void resp.body?.cancel().catch(() => {});
            }
          },
          method,
          path,
          sent,
          opts.signal,
        );
      },
    );
  }

  /** Narrow success cap for immutable manifests and exact 204 deletions. */
  async boundedJson(method: string, path: string, opts: BoundedOptions): Promise<unknown> {
    const { bytes } = await this.#bounded(method, path, opts, false);
    if (opts.expectedStatus === 204) return undefined;
    try {
      const value: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (!isRecord(value)) throw new Error('not an object');
      opts.signal?.throwIfAborted();
      return value;
    } catch (cause) {
      if (opts.signal?.aborted) throw opts.signal.reason;
      throw new MandalaError(
        'invalid retained JSON response; publication, if requested, is unconfirmed',
        { cause },
      );
    }
  }

  /** Full 200 raw bytes only, bounded during consumption, with finite page headers. */
  async boundedBytes(method: string, path: string, opts: BoundedOptions): Promise<BoundedBytes> {
    return this.#bounded(method, path, opts, true);
  }

  /** {@link json}, for the routes whose answer is a list. See {@link expectArray}. */
  async jsonArray(method: string, path: string, opts: RequestOptions = {}): Promise<unknown[]> {
    return expectArray(await this.json<unknown>(method, path, opts), method, path);
  }

  /**
   * A fan-out read, with whether the platform could answer it in full.
   *
   * `X-GC-Incomplete` is only a warning if something reads it, and every route
   * that can set it is one whose short answer is indistinguishable from an
   * empty account. Three of them — computers, snapshots and, since OPL-3840,
   * builds — and on the build listing the header is the whole of the evidence,
   * because nothing in its rows marks what is gone. It is the whole of the
   * evidence on a SNAPSHOT listing too for a workspace-scoped key, which the
   * platform deliberately hands no stub rows: naming the missing ids means
   * reading them out of a placement cache with no workspace column. The
   * computer listing is the exception since OPL-4554 — its unreachable rows
   * come from the control plane's record, which has that column — but the
   * header is still what a caller branches on, since a row is only ever
   * evidence of the gaps somebody could name.
   */
  async listing(
    path: string,
    opts: RequestOptions = {},
  ): Promise<Listing<Record<string, unknown>>> {
    return this.#exchange('GET', path, opts, async (sent) => {
      const short = sent.resp.headers.get(INCOMPLETE_HEADER);
      const data = await this.#decode<unknown>(sent, 'GET', path, opts.signal);
      // The same check and the same element filter {@link jsonArray}'s callers
      // get, because these are the list routes a user actually calls. Cast to
      // `T[]`, an object answer reached `items.map` as an anonymous TypeError,
      // and a single null element reached toSnapshot as `d.id` of null — both of
      // them naming neither the request nor the platform.
      const rows = expectArray(data, 'GET', path);
      const items = rows.filter(isRecord);
      return {
        items,
        // A header that is not a number came from something other than the
        // platform, and Number() turns it into a NaN that poisons the first sum a
        // caller does with it. Presence is the signal — see {@link Listing} — so
        // the warning survives as a count of 0 rather than as arithmetic nobody
        // can trace back to a header.
        //
        // And a row the filter above threw away leaves the answer exactly as
        // short as a row the platform could not fan out to, in the one shape the
        // caller acts on: an array diffed against their own idea of the estate,
        // with a delete on the difference. `X-GC-Incomplete` is a "this list is
        // short" channel rather than a "a host was unreachable" one — it replaced
        // a header that named hosts precisely so the count could stand for the
        // shortfall by itself — so a client-side drop belongs in it rather than
        // in a second signal nobody would read. Only when the platform has not
        // already flagged the answer: presence is what a caller tests, and adding
        // to a count the platform documents as best effort would make it no
        // truer.
        //
        // A body that never arrived counts too. `expectArray` answers an absent
        // one with `[]` and that stays the answer — a route legitimately saying
        // "nothing" with a 204 exists on this platform, and refusing the response
        // would break it — but an empty ARRAY and an empty RESPONSE are not the
        // same claim, and only the first is the platform stating the account is
        // empty. The hazard in reading the second as the first is that a caller
        // diffs the array it was given against its own idea of the world, and the
        // obvious next thing it does with a computer that has "disappeared" is
        // tidy it up. That hazard does not care
        // whether the rows went missing in a fan-out, in this decoder, or in a
        // proxy that answered 204 for a route that has no empty answer — no list
        // route here produces one — so it is reported through the one channel
        // that already carries it.
        incomplete:
          short !== null
            ? incompleteCount(short)
            : data == null
              ? 0
              : shortfall(rows.length - items.length),
      };
    });
  }

  /** For the routes whose body is not JSON: the screenshot and the file download. */
  async bytes(
    method: string,
    path: string,
    opts: RequestOptions = {},
    responseHeaders?: (headers: Headers) => void,
  ): Promise<Bytes> {
    return this.#exchange(method, path, opts, async (sent) => {
      const buffer = await this.#readBody(
        () => finiteBytes(sent.resp, sent.signal),
        method,
        path,
        sent,
        opts.signal,
      );
      responseHeaders?.(sent.resp.headers);
      const acceptRanges = sent.resp.headers.get('accept-ranges');
      return {
        bytes: new Uint8Array(buffer),
        contentType: sent.resp.headers.get('content-type') ?? 'application/octet-stream',
        filename: filenameFrom(sent.resp.headers.get('content-disposition')),
        status: sent.resp.status,
        contentRange: parseContentRange(sent.resp.headers.get('content-range')),
        acceptRanges: acceptRanges?.trim().toLowerCase() || undefined,
        frame: sent.resp.headers.get('x-gc-frame')?.trim().toLowerCase() || undefined,
        capture: sent.resp.headers.get('x-gc-capture') ?? undefined,
        captureSize: sent.resp.headers.get('x-gc-capture-size') ?? undefined,
      };
    });
  }

  /**
   * A route that answers with a stream of events rather than a result.
   *
   * Yielded rather than collected so a caller can report progress while the run
   * is going. An agent run is minutes of clicking; something that says nothing
   * until it is over cannot be told from a hang.
   *
   * The per-request deadline is deliberately not applied — a stream is meant to
   * stay open, and a 60-second deadline would cut every run short at the same
   * place. What bounds it instead is silence: a stream that sends nothing, not
   * even a keepalive, for {@link SSE_IDLE_MS} fails with a
   * {@link ConnectionInterruptedError}. A caller's own `signal` stops one early.
   */
  async *sse(method: string, path: string, opts: RequestOptions = {}): AsyncGenerator<SSEEvent> {
    let exposed = false;
    for (let attempt = 0; ; attempt++) {
      try {
        for await (const event of this.#sseAttempt(method, path, opts)) {
          exposed = true;
          yield event;
        }
        return;
      } catch (error) {
        if (exposed || opts.signal?.aborted) throw error;
        const delay = this.#retryDelay(method, path, error, attempt, opts);
        if (delay === undefined) throw error;
        await retrySleep(delay, opts.signal);
      }
    }
  }

  async *#sseAttempt(method: string, path: string, opts: RequestOptions): AsyncGenerator<SSEEvent> {
    // The idle bound (SSE_IDLE_MS). Armed only while this waits on the network,
    // for the answer's headers, for the body of an answer that is not an event
    // stream, and then for each chunk, and always disarmed when that wait ends,
    // however it ends, so no timer outlives the stream.
    const idle = new AbortController();
    const signal = opts.signal ? AbortSignal.any([opts.signal, idle.signal]) : idle.signal;
    const watched = async <T>(step: () => Promise<T>): Promise<T> => {
      const timer = setTimeout(
        () => idle.abort(new DOMException(`no data for ${SSE_IDLE_MS}ms`, 'TimeoutError')),
        SSE_IDLE_MS,
      );
      try {
        return await step();
      } catch (cause) {
        // The caller's own cancellation is theirs, whatever else fired.
        if (opts.signal?.aborted || !idle.signal.aborted) throw cause;
        throw new ConnectionInterruptedError(
          `${method} ${path}: the event stream sent nothing, not even a keepalive, for ` +
            `${SSE_IDLE_MS / 1000}s, so the connection is treated as lost. It may have been ` +
            'received, so treat anything it would have changed as unknown rather than undone.',
          { cause },
        );
      } finally {
        clearTimeout(timer);
      }
    };
    const sent = await watched(() =>
      this.#fetchRaw(
        method,
        path,
        {
          ...opts,
          headers: { ...opts.headers, Accept: 'text/event-stream' },
          noTimeout: true,
        },
        { timeoutMs: 0, signal },
      ),
    );
    const { resp } = sent;
    if (!resp.body) throw new MandalaError(`${method} ${path} answered with no body`);
    // The captive-portal case #decode names, on the one route that had no such
    // check. An HTML page contains no `data:` lines, so it parses to a stream of
    // no events and surfaces as "the agent stream ended without a result" — a
    // sentence about the platform, describing a proxy that answered instead of
    // it.
    const contentType = resp.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('text/event-stream')) {
      // Read under the idle bound and the composed signal: a proxy page that
      // sends a first chunk and then stalls without a close would otherwise
      // hold this read, and the caller, for ever. A body that goes silent is
      // quoted as empty; the wrong content type is still the news.
      const text = await watched(() => textUpTo(resp, MAX_ERROR_BODY_BYTES, signal)).catch(
        () => '',
      );
      // Cancellation wins even when the diagnostic read completed in the same
      // turn. An unreadable body still falls back to the content-type message.
      opts.signal?.throwIfAborted();
      throw new MandalaError(
        `expected an event stream from ${method} ${path}, got ` +
          `${contentType || 'no content type'}: ${text.slice(0, 200)}`,
      );
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    // A CRLF can arrive split across two network chunks. Whether the '\r' at a
    // chunk's end is a lone terminator or the front half of a CRLF, it
    // contributes exactly one '\n' — so it is normalised and framed NOW, which
    // keeps an event whose stream is CR-framed from arriving one chunk late.
    // What must not happen is the next chunk's leading '\n' then counting as a
    // second terminator: that would fabricate a frame boundary, splitting one
    // event in two and losing its type. So that one byte is swallowed instead.
    let swallowLf = false;
    try {
      for (;;) {
        opts.signal?.throwIfAborted();
        const { done, value } = await watched(() =>
          this.#readBody(() => reader.read(), method, path, sent, opts.signal),
        );
        // A read may already have settled when the caller cancels. Check its
        // result before decoding it, including an EOF that would emit a tail.
        opts.signal?.throwIfAborted();
        if (done) break;
        // Normalised to LF before framing. The spec allows CRLF and lone CR as
        // line terminators, and a proxy that reframes the stream is entitled to
        // use them; splitting on "\n\n" alone would then never find a boundary,
        // collapse the whole run into one unparseable event, and lose the
        // result of a run that had in fact succeeded.
        let text = decoder.decode(value, { stream: true });
        // A partial multibyte character decodes to '' and must not clear the
        // pending swallow — the '\n' it protects against is still to come.
        if (!text) continue;
        if (swallowLf) {
          if (text.startsWith('\n')) text = text.slice(1);
          swallowLf = false;
        }
        if (text.endsWith('\r')) swallowLf = true;
        const add = text.replace(/\r\n?/g, '\n');
        // Refused BEFORE the concatenation, not after it — the cap exists to
        // stop this client holding an unbounded event, and checking it once the
        // string is built is the one moment it has already been held.
        //
        // Only when no boundary can come of the join, because the check below
        // must still be able to drain. `buffer` carries no `\n\n` at this point
        // — the loop under this one runs until `indexOf` fails — so when `add`
        // brings none either, and none straddles the seam, the combined length
        // is already final and nothing here is going to shorten it. A chunk
        // that DOES carry a boundary falls through and is framed as before,
        // however large it is.
        const boundary = add.includes('\n\n') || (buffer.endsWith('\n') && add.startsWith('\n'));
        if (!boundary && buffer.length + add.length > MAX_SSE_EVENT_CHARS) {
          throw new MandalaError(
            `event stream from ${method} ${path} exceeded ${MAX_SSE_EVENT_CHARS} characters without a boundary`,
          );
        }
        buffer += add;
        for (;;) {
          // One chunk can contain several events. Resuming after a yield must
          // honor cancellation even when no further body read is needed.
          opts.signal?.throwIfAborted();
          const sep = buffer.indexOf('\n\n');
          if (sep === -1) break;
          if (sep > MAX_SSE_EVENT_CHARS) {
            throw new MandalaError(
              `event stream from ${method} ${path} exceeded ${MAX_SSE_EVENT_CHARS} characters without a boundary`,
            );
          }
          const parsed = parseEvent(buffer.slice(0, sep));
          buffer = buffer.slice(sep + 2);
          if (parsed) yield parsed;
        }
        if (buffer.length > MAX_SSE_EVENT_CHARS) {
          throw new MandalaError(
            `event stream from ${method} ${path} exceeded ${MAX_SSE_EVENT_CHARS} characters without a boundary`,
          );
        }
      }
      // Flushed, not dropped. A stream that ends mid-character leaves the front
      // half of it inside the decoder, and every `{ stream: true }` decode above
      // holds those bytes back waiting for the rest. Without this the tail event
      // silently loses them and looks complete; with it they decode to U+FFFD,
      // which is a visible mark that something was cut off.
      buffer += decoder.decode();
      if (buffer.length > MAX_SSE_EVENT_CHARS) {
        throw new MandalaError(
          `event stream from ${method} ${path} exceeded ${MAX_SSE_EVENT_CHARS} characters without a boundary`,
        );
      }
      const tail = parseEvent(buffer);
      if (tail) yield tail;
    } finally {
      // A cloned response tees its body. Cancellation starts immediately, but
      // its promise can wait for the other branch indefinitely; finishing this
      // iterator must not depend on a peer reader finishing too.
      void reader.cancel().catch(() => {});
    }
  }
}

/**
 * Every error under one, including the ones a fetch hides two levels down.
 *
 * A rejected fetch is a `TypeError: fetch failed` whose `cause` is what
 * actually went wrong, and on a dual-stack host that cause is an
 * `AggregateError` holding one attempt per address. Neither the top error nor
 * its immediate cause carries the code the classifiers below read, so both
 * links have to be followed. Bounded, because a cause chain is reachable from
 * a caller-supplied `fetch` and nothing here needs to survive a cycle.
 */
function* causes(err: unknown, depth = 0): Generator<Record<string, unknown>> {
  if (!err || typeof err !== 'object' || depth > 5) return;
  const e = err as Record<string, unknown>;
  yield e;
  yield* causes(e.cause, depth + 1);
  if (Array.isArray(e.errors)) {
    for (const inner of e.errors) yield* causes(inner, depth + 1);
  }
}

/** Native phase timeouts and cancellation remain terminal through nested causes. */
function isTimeoutFailure(error: unknown): boolean {
  return [...causes(error)].some(
    (cause) =>
      [
        'TimeoutError',
        'AbortError',
        'ConnectTimeoutError',
        'HeadersTimeoutError',
        'BodyTimeoutError',
      ].includes(String(cause.name)) ||
      [
        'UND_ERR_CONNECT_TIMEOUT',
        'UND_ERR_HEADERS_TIMEOUT',
        'UND_ERR_BODY_TIMEOUT',
        'ERR_TLS_HANDSHAKE_TIMEOUT',
        'ETIMEDOUT',
        'ESOCKETTIMEDOUT',
      ].includes(String(cause.code)),
  );
}

/**
 * TLS failures that can only happen before the handshake finishes.
 *
 * NAMED IN FULL, with no prefix test, and that is the correction worth
 * recording. This started as `ERR_SSL_` and `ERR_TLS_` prefixes, and NEITHER
 * prefix means "handshake". Node spells every OpenSSL reason `ERR_SSL_`,
 * including the fatal alerts a peer can send on any record — a TLS-terminating
 * proxy that dies mid-response answers `ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR`,
 * and a corrupted record answers `ERR_SSL_SSLV3_ALERT_BAD_RECORD_MAC`. Both
 * arrive with the request long since on the wire. `ERR_TLS_` is narrower and
 * still not safe: `ERR_TLS_RENEGOTIATION_DISABLED` is by definition
 * mid-connection. A prefix that admits those puts a possibly-dispatched failure
 * into the class that says nothing was sent, which is the one mistake this
 * whole function exists to avoid.
 *
 * So: an explicit set, holding certificate verification results (OpenSSL's,
 * which carry no prefix), the protocol mismatches that can only be diagnosed
 * from the first record, and the two Node codes that are genuinely handshake
 * events. Add to it when a new one turns up. A missing entry costs an embedder
 * one blind retry it could have made; a wrong entry costs a second extra
 * computer, so the set stays short on purpose.
 */
const TLS_CODES = new Set([
  // Certificate verification, from OpenSSL. All of these end the handshake.
  'CERT_HAS_EXPIRED',
  'CERT_NOT_YET_VALID',
  'CERT_REVOKED',
  'CERT_SIGNATURE_FAILURE',
  'DEPTH_ZERO_SELF_SIGNED_CERT',
  'HOSTNAME_MISMATCH',
  'SELF_SIGNED_CERT_IN_CHAIN',
  'UNABLE_TO_GET_ISSUER_CERT',
  'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  // Node's own TLS layer, for the two events that are the handshake itself.
  'ERR_TLS_CERT_ALTNAME_INVALID',
  'ERR_TLS_HANDSHAKE_TIMEOUT',
  // Protocol mismatches, diagnosable only from the first record on the wire.
  // `ERR_SSL_WRONG_VERSION_NUMBER` is what https onto a plaintext port gives.
  'ERR_SSL_NO_CIPHERS_AVAILABLE',
  'ERR_SSL_NO_PROTOCOLS_AVAILABLE',
  'ERR_SSL_NO_SHARED_CIPHER',
  'ERR_SSL_PACKET_LENGTH_TOO_LONG',
  'ERR_SSL_UNKNOWN_PROTOCOL',
  'ERR_SSL_UNSUPPORTED_PROTOCOL',
  'ERR_SSL_VERSION_TOO_LOW',
  'ERR_SSL_WRONG_VERSION_NUMBER',
]);

/** Errnos a live connection dies with, once the request is already on it. */
const SOCKET_ERRNOS = new Set(['ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ENOTCONN', 'ETIMEDOUT']);

/**
 * Can this rejection be shown to have happened BEFORE the request was written?
 *
 * The one question that decides whether {@link ConnectionError} or
 * {@link ConnectionInterruptedError} comes out of the transport, and therefore
 * whether `isTransient` tells an embedder a create is safe to replay.
 *
 * FAIL CLOSED, which is the whole design. The two wrong answers do not cost the
 * same: calling a connect failure a possible dispatch costs one retry a caller
 * could have made blind, and calling a lost response a connect failure costs a
 * second computer. So this is an ALLOW-LIST of causes that can only
 * arise from the connector, and everything else — anything unrecognised, and
 * anything at all out of a caller-supplied `fetch` — is possibly dispatched.
 *
 * The discriminator is the syscall, not the errno, and that distinction earns
 * its place. `ECONNRESET` alone is ambiguous: it is what a TLS handshake
 * against a non-TLS port produces (`syscall: 'read'`, connect phase) and also
 * what a peer resetting a live connection produces (post-dispatch). `connect`
 * and `getaddrinfo`, by contrast, happen once and only before the request
 * exists. undici's own post-dispatch failures are unmistakable in the other
 * direction — `SocketError`/`UND_ERR_SOCKET`, `HTTPParserError`, the timeout
 * classes — and none of them match anything here.
 *
 * The allow-list is matched in full rather than by prefix, for the reason
 * {@link TLS_CODES} sets out: the obvious prefixes admit failures that happen
 * after the handshake, and one of those in this branch is exactly the bug this
 * function was written to prevent.
 *
 * Measured against undici on Node 26, 2026-08-27: refused → `ECONNREFUSED` with
 * `syscall: 'connect'`; DNS → `ENOTFOUND` with `syscall: 'getaddrinfo'`;
 * dual-stack refusal → the same, inside an `AggregateError`; unroutable →
 * `UND_ERR_CONNECT_TIMEOUT`; TLS against a plaintext port →
 * `ERR_SSL_WRONG_VERSION_NUMBER`. Post-dispatch: a socket closed after the
 * request → `UND_ERR_SOCKET`, a garbage response → `HPE_INVALID_CONSTANT`, no
 * response → `UND_ERR_HEADERS_TIMEOUT`.
 */
function neverDispatched(err: unknown): boolean {
  for (const cause of causes(err)) {
    const code = typeof cause.code === 'string' ? cause.code : '';
    const syscall = cause.syscall;
    if (syscall === 'connect' || syscall === 'getaddrinfo' || syscall === 'lookup') return true;
    if (code === 'UND_ERR_CONNECT_TIMEOUT') return true;
    if (TLS_CODES.has(code)) return true;
  }
  return false;
}

/**
 * A transport failure while reading a body, as opposed to a bug in this file.
 *
 * Only asked from `#readBody`, so the phase is not in question — the response
 * headers already arrived. What is in question is whether the throw came from
 * the connection or from us: this SDK raises {@link MandalaError} for a body
 * that arrived and made no sense, and wrapping one of those as a connection
 * failure would send a poll loop round again on a defect.
 */
function isTransportFailure(cause: unknown): boolean {
  for (const inner of causes(cause)) {
    const code = typeof inner.code === 'string' ? inner.code : '';
    if (code.startsWith('UND_ERR_')) return true;
    if (SOCKET_ERRNOS.has(code)) return true;
  }
  return false;
}

function parseEvent(chunk: string): SSEEvent | undefined {
  let event = 'message';
  const data: string[] = [];
  for (const line of chunk.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
  }
  if (!data.length) return undefined;
  const joined = data.join('\n');
  try {
    return { event, data: JSON.parse(joined) };
  } catch {
    return { event, data: joined };
  }
}

/** The filename the platform put on a download, if it put one there. */
export function filenameFrom(disposition: string | null): string | undefined {
  if (!disposition) return undefined;
  const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (star?.[1]) {
    // A stray `%` in a guest filename is legal on disk and makes this throw.
    // Letting it out would turn a download whose bytes already arrived intact
    // into a failure, over the label on it.
    try {
      return decodeURIComponent(star[1]);
    } catch {
      return star[1];
    }
  }
  // The quoted form first, matched to its closing quote: a semicolon is legal
  // inside a quoted filename, and a character class that stopped at one would
  // hand back half the name. A well-formed empty name is no name — reported as
  // undefined rather than falling through to re-read its own quote marks.
  const quoted = /filename="([^"]*)"/i.exec(disposition);
  if (quoted) return quoted[1] || undefined;
  // Unquoted, or a quoted form left unterminated. The optional leading quote
  // is consumed and quotes are excluded from the name, so a malformed
  // 'filename="abc' comes back as the bare name rather than '"abc'.
  const plain = /filename="?([^";\s]+)/i.exec(disposition);
  return plain?.[1];
}
