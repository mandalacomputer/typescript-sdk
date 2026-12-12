import { CliError } from './cli-options.js';
import type { CliIO } from './cli-runtime.js';
import {
  APIError,
  AuthenticationError,
  ComputerNotRunningError,
  ConflictError,
  ConnectionError,
  ConnectionInterruptedError,
  CreateOnlyConflictError,
  FileExistsError,
  GatewayTimeoutError,
  InsufficientBalanceError,
  InsufficientCreditsError,
  MandalaError,
  MethodNotAllowedError,
  MoveRequiredError,
  NotFoundError,
  OperationFailedError,
  OriginResponseError,
  OriginTLSError,
  OriginUnreachableError,
  PermissionDeniedError,
  PlanLimitError,
  RangeNotSatisfiableError,
  RateLimitError,
  TimeoutError,
  TooLargeError,
  UnavailableError,
  ValidationError,
} from './errors.js';
import { isRecord } from './paths.js';

/**
 * 2 since every key the CLI writes became snake_case, the envelope's own
 * included: `schemaVersion` and `exitCode` read `schema_version` and `exit_code`.
 */
export const SCHEMA_VERSION = 2;

/**
 * `camelCase` keys to `snake_case`, all the way down: the casing the API
 * itself answers in, so one `--json` output never mixes the two.
 *
 * For what this SDK DECODED — an exec result, a build's progress, an agent
 * step — and never for an API payload passed through, whose maps may be keyed
 * by names a person chose. Only a key spelled like a camelCase identifier is
 * touched: `MY_TOKEN` and `vm-1` come through as they are.
 */
export function snakeKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(snakeKeys);
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype)
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        /^[a-z][a-zA-Z0-9]*$/.test(k) ? k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase() : k,
        snakeKeys(v),
      ]),
    );
  return value;
}

/**
 * The `error.code` a failure is reported under: one snake_case word naming
 * the KIND of failure, the same word in this CLI and in `mandala-py`. Never
 * a class name — those differ between the two SDKs. `error.status` carries the
 * HTTP status and `error.reason` the platform's own word, when either exists.
 * Most specific first: every conflict is a `ConflictError`.
 */
const API_CODES: readonly [new (...args: never[]) => APIError, string][] = [
  [FileExistsError, 'exists'],
  [CreateOnlyConflictError, 'conflict'],
  [MoveRequiredError, 'move_required'],
  [ComputerNotRunningError, 'not_running'],
  [ConflictError, 'conflict'],
  [AuthenticationError, 'unauthenticated'],
  [InsufficientCreditsError, 'insufficient_credits'],
  [InsufficientBalanceError, 'insufficient_balance'],
  [PlanLimitError, 'plan_limit'],
  [PermissionDeniedError, 'permission_denied'],
  [NotFoundError, 'not_found'],
  [MethodNotAllowedError, 'method_not_allowed'],
  [TooLargeError, 'too_large'],
  [RangeNotSatisfiableError, 'range_not_satisfiable'],
  [RateLimitError, 'rate_limited'],
  [UnavailableError, 'unavailable'],
  [GatewayTimeoutError, 'gateway_timeout'],
  [OriginUnreachableError, 'origin_unreachable'],
  [OriginTLSError, 'origin_tls'],
  [OriginResponseError, 'origin_error'],
];

export function errorCode(error: MandalaError): string {
  if (error instanceof APIError)
    return API_CODES.find(([cls]) => error instanceof cls)?.[1] ?? 'api_error';
  if (error instanceof ConnectionInterruptedError) return 'connection_interrupted';
  if (error instanceof ConnectionError) return 'connection_failed';
  if (error instanceof TimeoutError) return 'timeout';
  return 'failed';
}

/**
 * Every character a terminal acts on rather than shows: C0 controls, DEL, C1
 * controls, and the bidirectional marks, embeddings, overrides and isolates
 * (U+061C, U+200E, U+200F, U+202A-U+202E, U+2066-U+2069).
 */
const TERMINAL_UNSAFE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching them is the point.
  /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * `text` with every control and bidi character replaced by a visible escape,
 * `\uXXXX` (lowercase hex, as JSON spells one): ESC becomes `\u001b`, U+202E
 * `\u202e`. For a string someone else chose (a team, key or computer name, a
 * guest's filename, a platform message) that is about to reach a terminal,
 * where a raw ESC, BEL or C1 control would be obeyed rather than shown (a
 * clipboard write, an erased line) and a bidi override would reorder the text
 * after it. Printable text, letters in any script and emoji included, passes
 * unchanged. A backslash is not escaped, so a name that spells `\u001b` out
 * reads the same as an escaped ESC; the exact string is in `--json`.
 *
 * `keepNewlines` leaves `\n` alone, for text that is several lines by design:
 * a diagnostic, an indented JSON document. JSON is escaped the same way
 * inside its strings, and `\uXXXX` there is the same value, so the document
 * still parses to the real string.
 */
export function terminalSafe(text: string, { keepNewlines = false } = {}): string {
  return text.replace(TERMINAL_UNSAFE, (c) =>
    keepNewlines && c === '\n' ? c : `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

/** Mask credentials even when a remote error or payload repeats their values. */
export function redact(
  value: unknown,
  env: NodeJS.ProcessEnv,
  secrets: Iterable<string> = [],
): unknown {
  if (typeof value === 'string') {
    for (const secret of [...secrets, env.MANDALA_API_KEY, env.MANDALA_MODEL_KEY].flatMap((key) =>
      key ? [key, key.trim()] : [],
    )) {
      if (secret) value = (value as string).split(secret).join('[REDACTED]');
    }
    return value;
  }
  if (Array.isArray(value)) return value.map((v) => redact(v, env, secrets));
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [redact(k, env, secrets), redact(v, env, secrets)]),
    );
  return value;
}

/**
 * Human list cells: redact and escape before measuring, with no guessed missing
 * values. On stdout, unless `to` says otherwise: `agent resume`'s picker draws
 * its list on stderr, beside the question it asks.
 */
export function listTable(
  io: CliIO,
  headers: readonly string[],
  rows: readonly (readonly unknown[])[],
  empty: string,
  to: Pick<NodeJS.WritableStream, 'write'> = io.stdout,
): void {
  if (!rows.length) {
    to.write(`${empty}\n`);
    return;
  }
  const all = [
    headers,
    ...rows.map((row) =>
      row.map((value) => {
        const cell =
          (typeof value === 'string' && value !== '') ||
          (typeof value === 'number' && Number.isFinite(value))
            ? String(value)
            : '-';
        return terminalSafe(redact(cell, io.env, io.secrets) as string);
      }),
    ),
  ];
  const widths = headers.map((_, i) =>
    all.reduce((width, row) => Math.max(width, row[i]!.length), 0),
  );
  to.write(
    `${all
      .map((row) =>
        row
          .map((cell, i) => (i < headers.length - 1 ? cell.padEnd(widths[i]!) : cell))
          .join('  ')
          .trimEnd(),
      )
      .join('\n')}\n`,
  );
}

/**
 * What a caller needs to find out how a call whose answer was lost ended: the
 * `Idempotency-Key` it was sent with (on an error that leaves the outcome
 * unknown), the operation the platform named, and the request id to quote.
 * Each only when present.
 */
function recoveryInfo(error: MandalaError): {
  idempotency_key?: string;
  request_id?: string;
  operation_id?: string;
  upload_id?: string;
} {
  const api = error instanceof APIError ? error : undefined;
  return {
    ...(error.uploadId === undefined ? {} : { upload_id: error.uploadId }),
    ...(error.idempotencyKey === undefined ? {} : { idempotency_key: error.idempotencyKey }),
    ...(api?.requestId === undefined ? {} : { request_id: api.requestId }),
    ...(error.operationId === undefined ? {} : { operation_id: error.operationId }),
  };
}

/** A Retry-After delay as a person reads it: `30s`, `2m 5s`, `1h 2m`. */
function retryAfterText(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
}

export function errorInfo(error: unknown): {
  code: string;
  message: string;
  status?: number;
  reason?: string;
  api_code?: string;
  retry_after_ms?: number;
  details?: unknown;
  usage?: string;
  idempotency_key?: string;
  request_id?: string;
  operation_id?: string;
  upload_id?: string;
} {
  if (error instanceof CliError) {
    // A cancelled wait for a call already accepted names its key and operation
    // in its details; they go where every other error puts them too.
    const held = isRecord(error.details) ? error.details : {};
    return {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: snakeKeys(error.details) }),
      ...(error.usage === undefined ? {} : { usage: error.usage }),
      ...(typeof held.idempotencyKey === 'string' ? { idempotency_key: held.idempotencyKey } : {}),
      ...(typeof held.operationId === 'string' ? { operation_id: held.operationId } : {}),
    };
  }
  if (error instanceof ValidationError)
    return {
      code: 'invalid_arguments',
      message: error.message,
      ...(error.uploadId ? { upload_id: error.uploadId } : {}),
    };
  if (error instanceof APIError)
    return {
      code: errorCode(error),
      message: error.message,
      status: error.status,
      ...(error.reason === undefined ? {} : { reason: error.reason }),
      // The API's own code, beside this CLI's word for the kind of failure:
      // two 409s can want different fixes (another label, or room under the
      // plan's limit), and automation should not have to read the prose to
      // tell them apart (Codex, round 7 on #256).
      ...(error.code === undefined ? {} : { api_code: error.code }),
      // How long the platform asked for before another attempt, from its
      // Retry-After (OPL-5973): the one number a script retrying a 429 or a
      // 503 needs, which the error object had and this envelope dropped.
      ...(error.retryAfterMs === undefined ? {} : { retry_after_ms: error.retryAfterMs }),
      // An exec that asked for retention and whose answer says none was kept.
      ...(error.retainedOutput === undefined ? {} : { retained_output: error.retainedOutput }),
      ...(error.retainedOutputReason === undefined
        ? {}
        : { retained_output_reason: error.retainedOutputReason }),
      // The billing link, where the agent's own error frame puts it, so a
      // refusal reads the same whether it was the response or a frame.
      ...(error instanceof InsufficientCreditsError && error.topUpUrl !== undefined
        ? { details: { top_up_url: error.topUpUrl } }
        : {}),
      ...recoveryInfo(error),
    };
  if (error instanceof Error && error.name === 'AbortError')
    return { code: 'cancelled', message: 'Cancelled' };
  // Before the branch below, which would read the platform's own `code` —
  // `start_failed`, or nothing at all — as this CLI's error vocabulary. The
  // operation's code is kept, as a detail.
  if (error instanceof OperationFailedError)
    return {
      code: 'operation_failed',
      message: error.message,
      details: { operation: error.operation.raw },
      // A keyed call that was accepted and then failed carries its key, so a
      // resend under it is not taken for a new call.
      ...recoveryInfo(error),
    };
  if (error instanceof MandalaError) {
    // The local stages (credentials, device login) name their own failure, in
    // the same snake_case.
    const own = (error as { code?: unknown }).code;
    return {
      code: typeof own === 'string' ? own : errorCode(error),
      message: error.message,
      // A dropped connection after a keyed call went out carries its key.
      ...recoveryInfo(error),
    };
  }
  // A system error from the local machine (a file that is not there, a pipe
  // closed): its errno is kept, but as a detail, so `code` stays a word.
  if (error instanceof Error && typeof (error as { code?: unknown }).code === 'string')
    return {
      code: 'io_error',
      message: error.message,
      details: { errno: (error as Error & { code: string }).code },
    };
  return {
    code: 'internal_error',
    message: error instanceof Error ? error.message : String(error),
  };
}

export class Output {
  constructor(
    private readonly io: CliIO,
    readonly command: string,
    readonly json: boolean,
  ) {}

  emitJson(value: unknown): void {
    this.io.stdout.write(`${JSON.stringify(redact(value, this.io.env, this.io.secrets))}\n`);
  }

  result(data: unknown, exitCode = 0): number {
    if (this.json)
      this.emitJson({
        schema_version: SCHEMA_VERSION,
        command: this.command,
        ok: exitCode === 0,
        data,
        exit_code: exitCode,
      });
    // For a person: JSON.stringify leaves DEL, C1 and bidi characters raw.
    else
      this.io.stdout.write(
        `${terminalSafe(JSON.stringify(redact(data, this.io.env, this.io.secrets), null, 2), { keepNewlines: true })}\n`,
      );
    return exitCode;
  }

  error(error: unknown, exitCode = 1, stream = false): number {
    const info = errorInfo(error);
    if (this.json) {
      if (stream) this.frame('error', { error: info, exit_code: exitCode });
      else
        this.emitJson({
          schema_version: SCHEMA_VERSION,
          command: this.command,
          ok: false,
          error: info,
          exit_code: exitCode,
        });
    } else {
      // The message is escaped whole, line feed included: it often quotes a
      // platform error or a name another party chose, and a line break in it
      // would let one start a forged `mandala:` line. diagnostic() escapes it,
      // after redacting: a secret escaped first no longer matches itself.
      // The status and the API's own code beside the sentence, as `(HTTP 409,
      // LABEL_TAKEN)`: two refusals with one status can want different fixes,
      // and a person reading this should not need --json to tell them apart
      // (OPL-5973). The platform's word for the kind of refusal too, as
      // `(HTTP 503, reason: draining)`: a 503 that is safe to send again reads
      // like any other without it (OPL-6094).
      const said =
        info.status === undefined
          ? ''
          : ` (HTTP ${info.status}${info.api_code === undefined ? '' : `, ${info.api_code}`}${
              info.reason === undefined ? '' : `, reason: ${info.reason}`
            })`;
      this.diagnostic(`mandala: ${info.message}${said}`, { keepNewlines: false });
      if (info.retry_after_ms !== undefined)
        this.diagnostic(
          `mandala: the platform asked to wait ${retryAfterText(info.retry_after_ms)} before trying again`,
          { keepNewlines: false },
        );
      // How to learn how a call whose answer was lost ended.
      const recovery = [
        ...(info.upload_id === undefined
          ? []
          : [
              `upload ID ${info.upload_id}; inspect fileUpload before resuming with files upload --upload-id`,
            ]),
        ...(info.operation_id === undefined ? [] : [`operation ${info.operation_id}`]),
        ...(info.idempotency_key === undefined ? [] : [`idempotency key ${info.idempotency_key}`]),
        ...(info.request_id === undefined ? [] : [`request id ${info.request_id}`]),
      ];
      if (recovery.length)
        this.diagnostic(
          `mandala: ${recovery.join('; ')}` +
            (info.operation_id !== undefined
              ? ` (read it with: mandala operations get ${info.operation_id})`
              : info.idempotency_key !== undefined
                ? // Every command that sends a key takes --idempotency-key, so
                  // the one that failed can be sent again under it.
                  ` (find its operation with: mandala operations list --idempotency-key ${info.idempotency_key}; or send the same command again with --idempotency-key ${info.idempotency_key}, which the platform does not carry out twice)`
                : ''),
          { keepNewlines: false },
        );
      if (info.usage) this.diagnostic(`\n${info.usage.trimEnd()}`);
    }
    return exitCode;
  }

  frame(type: string, data: unknown): void {
    if (this.json)
      this.emitJson({
        schema_version: SCHEMA_VERSION,
        command: this.command,
        type,
        timestamp: this.io.now().toISOString(),
        data,
      });
    else {
      const text = typeof data === 'string' ? data : JSON.stringify(data);
      this.io.stdout.write(
        `${this.io.now().toISOString()} ${terminalSafe(type)}: ${terminalSafe(redact(text, this.io.env, this.io.secrets) as string, { keepNewlines: true })}\n`,
      );
    }
  }

  /**
   * A line for a person on stderr. Escaped here, once, because nearly every
   * one quotes something another party chose: a platform error, a key or
   * computer name, a device-login code.
   *
   * Redacted BEFORE it is escaped: a registered secret can hold a line feed
   * (a PEM key), and once that is `\u000a` the secret no longer matches. So a
   * caller passes raw text, never text it escaped itself, and sets
   * `keepNewlines: false` when a line feed in it must not start a line.
   */
  diagnostic(text: string, { keepNewlines = true } = {}): void {
    this.io.stderr.write(
      `${terminalSafe(redact(text, this.io.env, this.io.secrets) as string, { keepNewlines })}\n`,
    );
  }
}
