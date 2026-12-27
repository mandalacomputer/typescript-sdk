/**
 * Every path this SDK can reach, and every body it can send.
 *
 * Built in one place, for the reason mandala-computer-python builds them in one
 * place: the surface test pins what this SDK calls against the platform's
 * `V1_ROUTES` allowlist, and a URL assembled at a call site is a URL that test
 * cannot see. Anything absent from the allowlist is a 404 in a user's hands
 * rather than a failure here.
 *
 * The validation in this file is all of the same kind: mistakes that are
 * knowable without a round trip. The platform refuses every one of them too —
 * its refusals exist for callers who are not this SDK — but being told by the
 * server what could have been said locally is a round trip that never had to
 * happen.
 */

import type { AgentHistoryMessage, AgentRunStatus } from './agent.js';
import { ValidationError } from './errors.js';
import { LIMITS } from './limits.js';
import type { Query } from './transport.js';

// --- paths ----------------------------------------------------------------

export const TEMPLATES = 'templates';
/** The JSON Schema for a `mandala/v1` document (platform OPL-3568). */
export const TEMPLATE_SCHEMA = 'templates/schema';
/** Check a document without publishing it. Side-effect free, and claims no ref. */
export const TEMPLATE_VALIDATE = 'templates/validate';
/**
 * Every build this account has started (platform OPL-3791).
 *
 * A collection, like {@link MOVES} and for the same reason: a build is a job
 * rather than a property of a computer, and it outlives the request that
 * started it.
 */
export const BUILDS = 'builds';
export const SIZES = 'sizes';
export const COMPUTERS = 'computers';
export const SNAPSHOTS = 'snapshots';
/**
 * Every move on the account, live and recently finished.
 *
 * A collection, and not `computers/:id/move` — which is the platform's own
 * decision and worth knowing when binding to it: a per-computer read could not
 * tell a computer with no move from an id that does not exist, so there is no
 * such route. {@link Computer.waitForMove} filters this by `computer_id`.
 */
export const MOVES = 'moves';
/** What the account has used, over a window. Account-scoped, like {@link MOVES}. */
export const USAGE = 'usage';
/** The account's AI credits and their ledger. Account-wide: a workspace key is refused. */
export const CREDITS = 'credits';
/** Instantaneous account-wide quota, including for workspace-scoped keys. */
export const ACCOUNT = 'account';
/** The account's audit log, one page at a time. Owners only, with an account-wide credential. */
export const ACCOUNT_AUDIT = 'account/audit';
/** The same entries as {@link ACCOUNT_AUDIT}, as CSV or JSON Lines. */
export const ACCOUNT_AUDIT_EXPORT = 'account/audit/export';
/** Whether the account is scheduled to be closed, and when. Owners only, with an account-wide credential. */
export const ACCOUNT_CLOSURE = 'account/closure';
/** Cancels a scheduled closure. Takes no body. Owners only, with an account-wide credential. */
export const ACCOUNT_CLOSURE_CANCEL = 'account/closure/cancel';
/** The account's policy switches: any role reads them, an owner changes them. */
export const ACCOUNT_POLICY = 'account/policy';

/**
 * What {@link accountPolicyBody} sends: the switches to change, each `true`
 * (on) or `false` (off). A switch left out is left as it is.
 */
export type AccountPolicyUpdateArgs = {
  /** Turn the built-in agent off (`true`) or back on (`false`) for the whole account. */
  disableAgent?: boolean;
  /** Turn snapshot schedules off (`true`) or back on (`false`) for the whole account. */
  disableSnapshotSchedules?: boolean;
  /**
   * Require two-factor authentication of everyone on the account (`true`), or
   * stop requiring it (`false`). Turning it on needs it set up for yourself
   * first, and reissues every computer's desktop credentials if anyone on the
   * account has none (see `account.updatePolicy`).
   */
  requireMfa?: boolean;
};

const ACCOUNT_POLICY_FIELDS: Readonly<Record<string, string>> = {
  disableAgent: 'disable_agent',
  disableSnapshotSchedules: 'disable_snapshot_schedules',
  requireMfa: 'require_mfa',
};

/**
 * The body of `PATCH account/policy`. Strict: an argument that is not one of
 * the three switches, or a value that is not `true` or `false`, is refused
 * before anything is sent, as the platform would refuse it. A misspelt switch
 * dropped quietly would leave an owner believing a restriction is on. An
 * `undefined` value is left out, like an absent one; an update that sets
 * nothing is refused.
 */
export function accountPolicyBody(args: AccountPolicyUpdateArgs): Record<string, boolean> {
  if (!isRecord(args)) {
    throw new ValidationError(`policy arguments must be an object (got ${typeof args})`);
  }
  const body: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(args)) {
    const wire = Object.hasOwn(ACCOUNT_POLICY_FIELDS, key) ? ACCOUNT_POLICY_FIELDS[key] : undefined;
    if (wire === undefined) {
      throw new ValidationError(
        `unknown policy ${JSON.stringify(key)}: give disableAgent, disableSnapshotSchedules or requireMfa`,
      );
    }
    if (value === undefined) continue;
    if (typeof value !== 'boolean') {
      throw new ValidationError(`${key} must be true or false (got ${typeof value})`);
    }
    body[wire] = value;
  }
  if (!Object.keys(body).length) {
    throw new ValidationError(
      'nothing to update: give at least one of disableAgent, disableSnapshotSchedules, requireMfa',
    );
  }
  return body;
}
/**
 * How long automatic snapshots are kept — the plan's retention window.
 *
 * Account-scoped like {@link USAGE} and {@link MOVES}, and answered by the
 * control plane rather than by a hypervisor, so it cannot come back short the
 * way a fleet listing can. Read-only: the plan owns retention, and there is no
 * write on any surface.
 */
export const RETENTION = 'retention';
/**
 * The account's webhook subscriptions (platform OPL-4300).
 *
 * Account-scoped like {@link MOVES} and {@link USAGE}, and for the reason the
 * design gives: a subscription receives events from MANY computers, some of
 * which do not exist yet, so there is no computer for it to hang off. Answered
 * by the control plane from its own tables, never by a hypervisor.
 */
export const WEBHOOKS = 'webhooks';
/**
 * The caller's own SSH public keys. Listed per person rather than per computer
 * or account. A key added from the dashboard opens every computer that person
 * can reach once SSH is switched on there; a key added through an API key or a
 * connected app reaches only the account that credential acts on, and is
 * removed when the credential is revoked.
 */
export const SSH_KEYS = 'ssh-keys';
/** Where a challenge to prove an SSH key's possession is issued. */
export const SSH_KEY_CHALLENGE = `${SSH_KEYS}/challenge`;
/**
 * The account's secret store (platform OPL-4984): named values a computer can
 * be bound to with `PUT computers/:id/secrets`. Account-scoped, or confined to
 * one workspace with `workspace_id`. Values go in and never come back out: no
 * route answers one.
 */
export const SECRETS = 'secrets';
/**
 * Who the credential is (platform OPL-5053): the person, the account and role
 * it acts with, the workspace it is confined to, and the key itself. Needs no
 * permission, and answers a suspended account too.
 */
export const WHOAMI = 'whoami';
/**
 * The holder's own API keys (platform OPL-5053). Every verb needs the key to be
 * allowed to manage keys, an opt-in only a dashboard session can turn on;
 * without it the platform answers 403 with a sentence that says so.
 */
export const API_KEYS = 'api-keys';
/**
 * Lifecycle operations (platform OPL-5055): what each accepted create, clone,
 * start, stop, suspend, restart, restore, resize, move and delete started, and
 * how it ended. Read only, and answered by the control plane from its own table.
 */
export const OPERATIONS = 'operations';
/**
 * The account's workspaces (platform OPL-5057), and their create, rename and
 * delete (platform OPL-5473), which need an owner's account-wide key.
 */
export const WORKSPACES = 'workspaces';
/**
 * The conversations agent runs keep (OPL-6083): one per thread, continued by
 * passing its id as `threadId` on the next run. Read and deleted only; a run
 * is what makes one.
 */
export const AGENT_THREADS = 'agent/threads';
/**
 * Background agent runs (OPL-6083), read back and cancelled by id. Started on
 * a computer, at `computers/:id/agent/runs`.
 */
export const AGENT_RUNS = 'agent/runs';
/**
 * Agent schedules: a cron expression that starts a background run on one
 * computer at each time it names. Made on a computer, at
 * `computers/:id/agent/schedules`; read, changed and deleted by id here.
 */
export const AGENT_SCHEDULES = 'agent/schedules';

/**
 * One id, in a path, refused when it is empty.
 *
 * The one empty string this file has to catch, because it is the one that does
 * not merely fail: `encodeURIComponent('')` is `''`, so an empty id does not
 * produce a path that 404s, it produces `computers/` — the *collection* route.
 * A get then decodes a list of computers as one computer and finds nothing in
 * it, and every other verb is aimed at a route that was never asked to answer
 * it. Nothing in either case says the id was missing.
 */
function pathId(id: string, what: string): string {
  // A PRIMITIVE string, checked before anything else. Every guard below compares
  // or encodes, and both let a boxed String through: `new String('..') === '..'`
  // is false, so the dot check misses, and `encodeURIComponent` then emits `..`
  // — the exact traversal this function exists to stop. These types are erased
  // at runtime and this package is called from JavaScript, so the annotation is
  // not the check (adversarial review, OPL-3835).
  if (typeof id !== 'string') {
    throw new ValidationError(`${what} must be a string (got ${typeof id})`);
  }
  if (!id) throw new ValidationError(`${what} must not be empty`);
  // URL parsers normalise both raw and percent-encoded dot segments before a
  // request is sent. Letting either through can therefore turn, for example,
  // `computers/..` into the API root instead of a computer route.
  if (id === '.' || id === '..') {
    throw new ValidationError(`${what} must not be ${JSON.stringify(id)}`);
  }
  // A lone surrogate is not UTF-8 and has no percent-encoding, so
  // `encodeURIComponent` throws a bare URIError reading `URI malformed` —
  // which names neither the argument nor the call it came from, and is not the
  // error type every other refusal on this surface is caught as. Named here so
  // it arrives as the same ValidationError a `..` does. A well-formed pair is
  // a single code point under the `u` flag and does not match.
  if (/\p{Surrogate}/u.test(id)) {
    throw new ValidationError(`${what} must be valid UTF-8 (got ${JSON.stringify(id)})`);
  }
  return encodeURIComponent(id);
}

/**
 * One number, refused when it is not finite.
 *
 * A NaN passes every range check written as a comparison — `NaN <= 0` and
 * `NaN > 30` are both false — and then `JSON.stringify` writes it as `null`,
 * which the platform reads as the field's zero value. The call succeeds, at the
 * wrong coordinate or for the wrong duration, and nothing says so: the failure
 * {@link wholePoint} exists to prevent, arriving through a different door.
 */
function finite(v: number, what: string): number {
  if (!Number.isFinite(v)) {
    throw new ValidationError(`${what} must be a finite number (got ${v})`);
  }
  return v;
}

/**
 * A screen coordinate, refused when it is not a whole number of pixels.
 *
 * The platform reads `x` and `y` as integers and answers a fraction with a 400
 * (OPL-5973), so `click(100.5, 200)` used to be a round trip that could only
 * fail. A position worked out from a box or a scaled picture is the usual way
 * to get one: round it first. The Python SDK and the MCP server refuse the same
 * values.
 */
function coordinate(v: number, what: string): number {
  finite(v, what);
  if (!Number.isInteger(v)) {
    throw new ValidationError(
      `${what} must be a whole number of pixels (got ${v}); round a computed position, e.g. Math.round(${what})`,
    );
  }
  return v;
}

/** {@link coordinate}, for a point a caller may legitimately omit. */
function coordinateIf(v: number | undefined, what: string): void {
  if (v !== undefined) coordinate(v, what);
}

/**
 * A shape field, refused when it is not a positive integer.
 *
 * {@link finite} only stops a NaN becoming JSON `null`. A negative or a
 * fraction is equally knowable without a round trip, and the same class of
 * mistake this file exists to name: `cpu: -1` is not a computer the platform
 * can build, and learning that from a 400 is a trip that never had to happen.
 */
function positiveIntIf(v: number | undefined, what: string): void {
  if (v === undefined) return;
  finite(v, what);
  if (!Number.isInteger(v) || v <= 0) {
    throw new ValidationError(`${what} must be a positive integer (got ${v})`);
  }
}

export const computer = (id: string): string => `computers/${pathId(id, 'computer id')}`;

/**
 * The sub-routes one computer answers on.
 *
 * A union rather than a `string`, and the same for the three action helpers
 * below. An id is interpolated through {@link pathId}; an action is
 * interpolated raw, because the set is closed and every one of them is a
 * literal written in this package. Naming that set is what makes it so — the
 * enumeration used to live in this comment, where nothing checked it, and it
 * had already fallen two behind the call sites.
 */
type ComputerAction =
  | 'browser-connections'
  | 'start'
  | 'stop'
  | 'suspend'
  | 'restart'
  | 'clone'
  | 'move'
  | 'workspace'
  | 'screenshot'
  | 'input'
  | 'clipboard'
  | 'exec'
  | 'windows'
  | 'files'
  | 'files/uploads'
  | 'snapshots'
  | 'schedule'
  | 'ssh'
  | 'public-urls'
  | 'credential-gateway'
  | 'guest-token'
  | 'secrets'
  | 'activities'
  | 'signals'
  | 'agent'
  | 'agent/runs'
  | 'agent/schedules';

export const computerAction = (id: string, action: ComputerAction): string =>
  `${computer(id)}/${action}`;

/**
 * A background command's guest pid (OPL-3584).
 *
 * Checked for the reason {@link pathId} checks an id: interpolated raw, a NaN
 * or a float builds `computers/vm-1/exec/NaN`, which is a 404 about a route
 * rather than a sentence about the pid that was wrong.
 */
export const execHandle = (id: string, pid: number): string => {
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new ValidationError(`pid must be a positive integer (got ${pid})`);
  }
  return `${computer(id)}/exec/${pid}`;
};

/** Stable execution IDs are independent of reusable guest PIDs. */
export const isExecutionId = (id: unknown): id is string =>
  typeof id === 'string' && id.length === 37 && /^exec_[0-9a-f]{32}$/.test(id);

export const execution = (id: string, executionId: string): string => {
  if (!isExecutionId(executionId)) {
    throw new ValidationError(
      'executionId must be exec_ followed by 32 lowercase hexadecimal digits',
    );
  }
  return `${computer(id)}/executions/${executionId}`;
};

export const isResultId = (v: unknown): v is string =>
  typeof v === 'string' && v.length === 36 && /^res_[a-f0-9]{32}$/.test(v);
export const isArtifactId = (v: unknown): v is string =>
  typeof v === 'string' && v.length === 36 && /^art_[a-f0-9]{32}$/.test(v);
export const retainedOutput = (id: string, executionId: string): string =>
  `${execution(id, executionId)}/retained-output`;
export function result(id: string, resultId: string): string {
  if (!isResultId(resultId))
    throw new ValidationError('resultId must be res_ followed by 32 lowercase hexadecimal digits');
  return `${computer(id)}/results/${resultId}`;
}
export const resultOutput = (id: string, resultId: string): string =>
  `${result(id, resultId)}/output`;
export const artifacts = (id: string): string => `${computer(id)}/artifacts`;
export const results = (id: string): string => `${computer(id)}/results`;
export function artifact(id: string, artifactId: string): string {
  if (!isArtifactId(artifactId))
    throw new ValidationError(
      'artifactId must be art_ followed by 32 lowercase hexadecimal digits',
    );
  return `${artifacts(id)}/${artifactId}`;
}
export const artifactDownload = (id: string, artifactId: string): string =>
  `${artifact(id, artifactId)}/download`;

export const executionOutput = (id: string, executionId: string): string =>
  `${execution(id, executionId)}/output`;

/** Each independent reader must supply both byte positions, even on its first read. */
export function executionOutputQuery(opts: {
  stdoutOffset: number;
  stderrOffset: number;
  limit?: number;
}): { stdout_offset: number; stderr_offset: number; limit?: number } {
  if (!isRecord(opts)) throw new ValidationError('execution output requires explicit offsets');
  const { stdoutOffset, stderrOffset, limit } = opts;
  const effectiveLimit = limit === undefined ? 65536 : limit;
  if (!Number.isSafeInteger(effectiveLimit) || effectiveLimit < 1 || effectiveLimit > 1048576) {
    throw new ValidationError('limit must be an integer from 1 to 1048576');
  }
  for (const [field, value] of [
    ['stdoutOffset', stdoutOffset],
    ['stderrOffset', stderrOffset],
  ] as const) {
    if (
      !Number.isSafeInteger(value) ||
      value < 0 ||
      value > Number.MAX_SAFE_INTEGER - effectiveLimit
    ) {
      throw new ValidationError(`${field} must be a safe nonnegative integer with room for limit`);
    }
  }
  return {
    stdout_offset: stdoutOffset,
    stderr_offset: stderrOffset,
    ...(limit === undefined ? {} : { limit }),
  };
}

/** One window on the desktop (OPL-3583). The id is `0x2600003`-shaped. */
export const windowPath = (id: string, windowId: string): string =>
  `${computer(id)}/windows/${pathId(windowId, 'window id')}`;

/**
 * One published template, by the two halves of its ref.
 *
 * Two segments and not one, because that is the shape of the route: the
 * platform reduces `templates/<a>/<b>` to `templates/:namespace/:name`, so a
 * ref handed over whole — `acc-1/devbox@1.0.0` — would be percent-encoded into
 * a single segment and reach a route that does not exist. The version is a
 * QUERY parameter on this path, not part of it; see {@link templateVersion}.
 */
export const templateRef = (namespace: string, name: string): string =>
  `${TEMPLATES}/${pathId(namespace, 'namespace')}/${pathId(name, 'template name')}`;

/**
 * The `version` query parameter, refused when it is not a version.
 *
 * The platform answers 400 for one that is empty or malformed rather than
 * defaulting, and that refusal exists because of a real defect: `?version=` —
 * which is what most clients serialise for an unset optional string — read as
 * "no version was named" and retired an entire template. This SDK cannot send
 * that: `undefined` omits the parameter, and anything else has to be a version.
 *
 * Checked here rather than left to the platform because the two answers are not
 * interchangeable on a retire. Omitting the parameter means EVERY version; a
 * caller who meant one version and passed an empty string would, without the
 * platform's refusal, have retired the lot.
 */
export function templateVersion(version: string | undefined): Query {
  if (version === undefined) return {};
  // A PRIMITIVE string, and the validated value is what goes on. Validating a
  // value and then returning the ORIGINAL is a hole wherever coercion happens
  // twice: `RegExp.test` coerces, and so does the transport's
  // `searchParams.set(k, String(v))`. An object whose `toString()` answers
  // `1.2.3` and then `''` therefore passes this check and sends `?version=` —
  // which on a retire is the whole-name, irreversible branch this function
  // exists to make unreachable (adversarial review, OPL-3835).
  if (typeof version !== 'string') {
    throw new ValidationError(
      `version must be a string (got ${typeof version}). Omit it entirely to name the whole template.`,
    );
  }
  if (!/^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/.test(version)) {
    throw new ValidationError(
      `version must be MAJOR.MINOR.PATCH with no leading zeros (got ${JSON.stringify(version)}). ` +
        `Omit it entirely to name the whole template.`,
    );
  }
  // The checked primitive, not the argument. `${version}` is what makes that
  // true even if the argument was a boxed String that passed `typeof` — it
  // cannot, but the value that leaves here should not depend on that.
  return { version: `${version}` };
}

/**
 * The document a publish, a validate or a build sends.
 *
 * Raw bytes, not a JSON envelope: the platform reads JSON or YAML off the body
 * itself, so a wrapper would be a document the validator never sees. Refused
 * when empty for the reason {@link pathId} refuses an empty id — the platform
 * answers 400 for it, and that is a round trip that never had to happen.
 */
export function templateDocument(document: string): string {
  if (typeof document !== 'string' || !document.trim()) {
    throw new ValidationError('document must be a non-empty template document, as JSON or YAML');
  }
  return document;
}

/**
 * A real `string`, refused rather than coerced.
 *
 * The companion to {@link flag}, for the same class of reason. Every builder
 * below reads a string and then trims, concatenates or encodes it: a non-string
 * reaching one of those is a `TypeError` thrown from inside this SDK that names
 * neither the argument nor the call, or — worse — a `String()` coercion that
 * sends `"[object Object]"` to the platform as if somebody had typed it.
 */
function requireString(v: unknown, what: string): string {
  if (typeof v !== 'string') {
    throw new ValidationError(`${what} must be a string, not ${v === null ? 'null' : typeof v}`);
  }
  return v;
}

/**
 * One optional boolean option, refused when it is not a boolean.
 *
 * Truthiness is the wrong test for every flag on this surface, and the reason
 * is that the annotation is erased: this package is called from JavaScript and
 * through `any`, so `"false"`, `0`, `1` and `new Boolean(false)` all arrive.
 * Three of those four are TRUTHY. `new Boolean(false)` is an object; the string
 * `"false"` is non-empty; `1` is 1. So `opts.flag ? on : off` reads three
 * different ways of writing "no" as "yes", and does it silently.
 *
 * Named `what` after the CALLER'S spelling — `allowPartial`, not
 * `allow_partial` — because the message is read by whoever typed it.
 *
 * Undefined stays undefined: every one of these is genuinely optional, and
 * "omitted" is a third state that the parameters below map to their own
 * defaults (adversarial review and the sweep it prompted, OPL-3835).
 */
export function flag(v: boolean | undefined, what: string): boolean | undefined {
  if (v === undefined) return undefined;
  // A PRIMITIVE boolean. `typeof new Boolean(false)` is `'object'`.
  if (typeof v !== 'boolean') {
    throw new ValidationError(`${what} must be a boolean (got ${typeof v})`);
  }
  return v;
}

/**
 * The `no_reuse` query parameter, refused when it is not a boolean.
 *
 * The platform documents this parameter as `enum: ['true']` and compares it to
 * the literal string, so `true` is the only value that means anything and
 * `false` is omitted rather than sent.
 *
 * Getting it wrong is expensive rather than merely wrong: `no_reuse=true` skips
 * the image an identical document already built, so it spends minutes copying a
 * multi-gigabyte base image again and takes another build out of the account's
 * daily allowance — to reach the same image reuse would have handed back for
 * free. Measured on the live platform at 14.2s against 0.3s. That is the
 * opposite of what a caller passing `"false"` was asking for (adversarial
 * review, OPL-3835).
 */
export function noReuse(v: boolean | undefined): Query {
  return flag(v, 'noReuse') ? { no_reuse: 'true' } : {};
}

/**
 * Where the platform's own record says a computer has got to.
 *
 * A different question from a {@link Computer.status}, which is what the host
 * says the machine is DOING. This says whether it exists at all:
 *
 * - `live` — a host listed it.
 * - `unreachable` — no host answered for it, and the row was served from the
 *   record instead. It is per-request and says nothing has happened to the
 *   computer; most such rows are a host that was busy for a moment.
 * - `deleting` — a delete was sent and has not been answered.
 * - `deleted` — a delete that was answered.
 * - `lost` — an operator wrote off the host while the computer was on it.
 *
 * The last two are terminal, and a listing never shows them unless asked for by
 * state: no host has them to list, so they come from the record alone.
 *
 * Closed, where the strings this SDK READS off the wire are open. This one is
 * only ever SENT, and the platform answers 400 for a word outside the set — so
 * a closed union is the compile error that saves the round trip, and
 * {@link computerState} is the same refusal for the callers the annotation is
 * erased for.
 */
export const COMPUTER_STATES = ['live', 'unreachable', 'deleting', 'deleted', 'lost'] as const;
export type ComputerState = (typeof COMPUTER_STATES)[number];

/**
 * The `state` query parameter, refused when it is not one of the five.
 *
 * Checked here rather than left to the platform for the reason every other
 * validator in this file exists: from JavaScript, and through `any`, the union
 * above is not there. What arrives instead is `state: 'deleted '` or
 * `state: 'DELETED'`, and what comes back is a 400 naming the parameter but not
 * the call — a round trip spent to learn something this line already knows.
 *
 * `undefined` stays undefined: no state asked for is the ordinary listing, and
 * that is a third state rather than a default to fill in.
 */
export function computerState(v: ComputerState | undefined): ComputerState | undefined {
  if (v === undefined) return undefined;
  // The two refusals are separate for the reason {@link templateVersion} keeps
  // them separate: `JSON.stringify` THROWS on a BigInt and on a cyclic object,
  // so quoting the argument before knowing it is a string turns the local
  // refusal this function exists to be into a TypeError out of the message
  // that was meant to explain it (grok review, OPL-4556).
  if (typeof v !== 'string') {
    throw new ValidationError(
      `state must be one of ${COMPUTER_STATES.join(', ')} (got ${v === null ? 'null' : typeof v})`,
    );
  }
  if (!(COMPUTER_STATES as readonly string[]).includes(v)) {
    throw new ValidationError(
      `state must be one of ${COMPUTER_STATES.join(', ')} (got ${JSON.stringify(v)})`,
    );
  }
  // The checked primitive, as {@link templateVersion} returns its own: a boxed
  // String cannot reach here, and what leaves should not depend on that.
  return `${v}` as ComputerState;
}

export const build = (id: string): string => `${BUILDS}/${pathId(id, 'build id')}`;
export const sshKey = (id: string): string => `${SSH_KEYS}/${pathId(id, 'ssh key id')}`;
export const webhook = (id: string): string => `${WEBHOOKS}/${pathId(id, 'webhook id')}`;
export const secret = (id: string): string => `${SECRETS}/${pathId(id, 'secret id')}`;
/**
 * An API key's id, refused when it is the key itself.
 *
 * A key id is `key-` and hex; an API key is `com_` and hex, and nothing that
 * starts `com_` can be an id. Revoking the key you hold by pasting it would
 * otherwise put the live credential into the request path, where every access
 * log on the way records it in plain text, and the platform would answer 404
 * and leave the key valid. Refused before any request, with a message that
 * does not repeat the value. Surrounding whitespace and letter case are
 * ignored for the check alone, so a pasted key with a stray space or in
 * capitals is caught too. A full key anywhere in the value is refused as well:
 * one behind a zero-width space or byte-order mark, in quotes, or after a
 * label (`Bearer com_...`) is still the key, and a key id can never hold one.
 */
export const apiKey = (id: string): string => {
  if (
    typeof id === 'string' &&
    (id.trim().toLowerCase().startsWith('com_') || /com_[0-9a-f]{48}/i.test(id))
  ) {
    throw new ValidationError(
      'that is an API key, not a key id; run api-keys list to find its id (key-...)',
    );
  }
  return `${API_KEYS}/${pathId(id, 'API key id')}`;
};
export const operation = (id: string): string => `${OPERATIONS}/${pathId(id, 'operation id')}`;
/** One agent thread, by its id (`thr_` and twenty-four hex characters). */
export const agentThread = (id: string): string => `${AGENT_THREADS}/${pathId(id, 'thread id')}`;
/** One background agent run, by its id (`run_` and twenty-four hex characters). */
export const agentRun = (id: string): string => `${AGENT_RUNS}/${pathId(id, 'run id')}`;
export const agentRunCancel = (id: string): string => `${agentRun(id)}/cancel`;
/** One agent schedule, by its id (`sch_` and twenty-four hex characters). */
export const agentSchedule = (id: string): string =>
  `${AGENT_SCHEDULES}/${pathId(id, 'schedule id')}`;
export const workspace = (id: string): string => `${WORKSPACES}/${pathId(id, 'workspace id')}`;
export const workspaceMembers = (id: string): string => `${workspace(id)}/members`;
export const webhookAction = (id: string, action: 'rotate' | 'test' | 'deliveries'): string =>
  `${webhook(id)}/${action}`;

export const buildAction = (id: string, action: 'progress' | 'events' | 'cancel'): string =>
  `${build(id)}/${action}`;

export const snapshot = (id: string): string => `snapshots/${pathId(id, 'snapshot id')}`;

export const snapshotAction = (id: string, action: 'restore' | 'clone'): string =>
  `${snapshot(id)}/${action}`;

export const CHAT_COMPLETIONS = 'chat/completions';

// --- responses ------------------------------------------------------------

/**
 * Flatten a response that is one computer, in either shape it can arrive in.
 *
 * A create whose guest was made and then would not boot answers 201 with
 * `{ computer: {...}, start_error: "..." }` rather than an error alone —
 * deliberately, so the caller learns the id of the machine it is now paying for
 * instead of having to list to find it.
 *
 * Read as an ordinary computer, that envelope is a computer with no id: every
 * field reads off the wrapper, finds nothing, and the id the platform went out
 * of its way to return is the one thing dropped. So it is unwrapped here, and
 * the failure travels on the record beside the fields it belongs to.
 *
 * Every response that is one computer goes through this, not just the create.
 * The envelope is the platform's shape for "here is your machine, and here is
 * what went wrong with it", and a second route answering that way should not
 * need a second discovery of this function.
 */
export function computerPayload(data: unknown): Record<string, unknown> {
  if (!isRecord(data)) return {};
  const inner = data.computer;
  if (!isRecord(inner)) return { ...data };
  // start_error kept alongside the fields rather than in a parallel return, so
  // it survives into `raw` and cannot be dropped by a caller that only wanted
  // the computer. A refresh replaces the record and clears it, which is right:
  // it describes one start attempt, not the machine. Only carried over when the
  // envelope actually had one — `raw` claims to be the response verbatim, and a
  // `start_error: undefined` key the platform never sent would not be.
  //
  // `operation_id` the same way (platform OPL-5055): on a create that would not
  // boot it is on the envelope, beside `start_error`, not on the computer.
  const out: Record<string, unknown> = { ...inner };
  if ('start_error' in data) out.start_error = data.start_error;
  if ('operation_id' in data && !('operation_id' in inner)) out.operation_id = data.operation_id;
  return out;
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

// --- bodies ---------------------------------------------------------------

type Json = Record<string, unknown>;

/**
 * Drop the keys a caller did not set, rather than sending them as null.
 *
 * Omission is meaningful on create: the platform applies the template's
 * defaults only where a key is absent, so an explicit null would override a
 * good default with nothing.
 */
export function omitUndefined(body: Json): Json {
  return Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
}

export type CreateArgs = {
  name?: string;
  /**
   * A named size from `client.sizes.list()` — a template and a CPU/RAM/disk
   * shape together. Cannot be combined with the four it stands in for or
   * `templateTransfer`.
   */
  size?: string;
  template?: string;
  /**
   * Opaque token from a `template_image_preparing` refusal. After the server's
   * retry delay, repeat the original create body, including the same nonempty
   * `template`, with this token added. Cannot be combined with `size`.
   * This is not an idempotency key: stop after success and do not automatically
   * replay a create after an ambiguous response. The SDK does not retry creates.
   */
  templateTransfer?: string;
  cpu?: number;
  ramMb?: number;
  diskGb?: number;
  /**
   * `WIDTHxHEIGHT` or `WIDTHxHEIGHTxDEPTH`. Create-time only. Leave it out for a
   * macOS template, whose screen size is fixed: a plain `WIDTHxHEIGHT` is
   * ignored and one with a depth is refused with a 400.
   */
  resolution?: string;
  /** Boot it immediately. True by default. */
  start?: boolean;
  /**
   * Secrets from the account (`client.secrets`) to deliver into the desktop
   * session each time the computer starts: each as an environment variable
   * (`env`) or as a file (`file`). On Linux files go under
   * `/run/mandala-secrets/user/files`. On macOS the values arrive once the
   * desktop is up, as environment variables in every new zsh shell (Terminal
   * and `exec`) and as files under `/var/run/mandala-secrets/files/`; a
   * binding removed while the Mac runs is removed from it at once. Linux and
   * macOS only (a Windows computer is refused with a 400 before anything is
   * created), and only on a template whose image can receive them. A create
   * always binds each secret's latest revision, so a binding naming a
   * `revisionId` is refused here, as the platform refuses it; that field is
   * for a rebind with {@link Computer.setSecrets}.
   */
  secrets?: SecretBindingArgs[];
  /**
   * Send this computer's browsers through a proxy (Chromium, Chrome and
   * Firefox; nothing else on the computer). Linux only. A create carrying one
   * is always a cold boot; wait for {@link Computer.waitForBrowserProxy} before
   * starting a browser that must use it. {@link Computers.launch} waits for you.
   * A `credentialsSecretId` names a secret bound in {@link secrets} as a file.
   *
   * A template you published may carry a default proxy (`spec.browser_proxy`),
   * which the computer inherits when this is left out: a cold boot like any
   * other proxy, and a host that cannot launch one answers `409` with reason
   * `unsupported`. `null` creates the computer with no proxy at all.
   */
  browserProxy?: BrowserProxyArgs | null;
  /**
   * Send ALL of this computer's outbound TCP through a proxy — `exec`,
   * terminals, package managers and browsers alike — taken on the computer's
   * host, so nothing inside the computer is configured and nothing there can
   * opt out. It fails closed, drops UDP to the internet and ICMP, and leaves
   * DNS lookups to the platform's resolver; see {@link EgressProxyArgs}. A
   * create carrying one is never answered from the warm pool, and a clone does
   * not inherit it.
   * A host that cannot take it yet — or an `https://` one, or one naming
   * credentials — answers `409` with reason `unsupported`.
   */
  egressProxy?: EgressProxyArgs;
  /**
   * The workspace to create the computer in — an id from
   * `client.workspaces.list()`. Its {@link secrets} and an egress proxy's
   * `credentialsSecretId` are then named from that workspace's scope: its own
   * secrets and the account-wide ones. Omitted, the computer goes in the
   * key's workspace, or in none for an account-wide key. A workspace the key
   * cannot reach — another account's, one that does not exist, or any but its
   * own for a key confined to a workspace — is a `NotFoundError`, and nothing
   * is created.
   */
  workspaceId?: string;
  /**
   * When the host stops this computer, as though Stop were pressed: the disk
   * is kept, and it can be started again. An RFC 3339 time or a `Date`, at
   * least 10 minutes and at most 366 days ahead; outside that window is a
   * `400`. It happens once and is then cleared. Give this or
   * {@link endsInHours}, not both. A host that cannot keep end times answers
   * `409` with reason `unsupported`.
   */
  endsAt?: string | Date;
  /**
   * {@link endsAt} as a number of hours from now (fractions allowed), turned
   * into a time by the platform. Give this or `endsAt`, not both. On an
   * answer replayed under an idempotency key, the time is only checked to be
   * no later than asked; its lower bound is unconfirmed.
   */
  endsInHours?: number;
};

/**
 * What a create or an update asked of the end time, for
 * {@link confirmEndTime} to hold the answer to: a time (`at`, in ms), a number
 * of hours from the request, a clear, or nothing (`undefined`). Read off
 * arguments the body builder has already accepted.
 */
/**
 * When one request was sent and answered, for holding a time the platform
 * worked out as "now plus N hours" without trusting this machine's clock.
 * `serverDate` is the answer's `Date` header (whole seconds), when it had one.
 */
export type ExchangeClock = {
  clientStart: number;
  clientEnd: number;
  durationMs: number;
  serverDate?: number;
};

/**
 * Slack around the platform's "now" when its `Date` header is known: it works
 * the time out between the request's arrival and that stamp, both in whole
 * seconds.
 */
export const DATED_SLACK_MS = 2_000;
/** Slack around this machine's clock, before the skew allowance below. */
export const RELATIVE_SLACK_MS = 60_000;
/** Slack around this machine's clock when the answer had no `Date` header. */
export const RELATIVE_NO_DATE_SLACK_MS = 10 * 60_000;

/** Start timing one request; feed it the answer's headers, then finish it. */
export function exchangeClock(): { headers(h: Headers): void; finish(): ExchangeClock } {
  const clientStart = Date.now();
  const t0 = performance.now();
  let serverDate: number | undefined;
  return {
    headers(h) {
      const d = Date.parse(h.get('date') ?? '');
      serverDate = Number.isNaN(d) ? undefined : d;
    },
    finish: () => ({
      clientStart,
      clientEnd: Date.now(),
      durationMs: performance.now() - t0,
      serverDate,
    }),
  };
}

/**
 * The window a time of "now plus `spanMs`" worked out by the platform during
 * one request falls in. With the answer's `Date` as the platform's now:
 * from it, less the request's duration and two seconds, to it plus two
 * seconds.
 * Without one, this machine's clock either side of the request, widened by
 * ten minutes (and a little) for the skew between the two.
 */
export function relativeBounds(spanMs: number, clock: ExchangeClock): [number, number] {
  if (clock.serverDate !== undefined) {
    return [
      clock.serverDate + spanMs - clock.durationMs - DATED_SLACK_MS,
      clock.serverDate + spanMs + DATED_SLACK_MS,
    ];
  }
  return [
    clock.clientStart + spanMs - RELATIVE_SLACK_MS - RELATIVE_NO_DATE_SLACK_MS,
    clock.clientEnd + spanMs + RELATIVE_SLACK_MS + 10_000 + RELATIVE_NO_DATE_SLACK_MS,
  ];
}

export type EndTimeRequest = { kind: 'clear' } | { kind: 'set'; at?: number; hours?: number };

export function endTimeRequest(args: {
  endsAt?: string | Date | null;
  endsInHours?: number | null;
}): EndTimeRequest | undefined {
  if (args.endsAt === undefined && args.endsInHours === undefined) return undefined;
  if (args.endsAt === null || args.endsInHours === null) return { kind: 'clear' };
  if (args.endsAt !== undefined) {
    return { kind: 'set', at: Date.parse(endTimeArg(args.endsAt, 'endsAt')) };
  }
  return { kind: 'set', hours: args.endsInHours as number };
}

/**
 * An end time as the wire takes it: a `Date` becomes its RFC 3339 form, and a
 * string must be RFC 3339 with a zone, and a date and time that exist. Which
 * times are allowed (how soon, how far ahead) is the platform's rule, answered
 * with a `400` that says why: its clock decides, and this one may be wrong.
 */
export function endTimeArg(v: unknown, what: string): string {
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) throw new ValidationError(`${what} is an invalid Date`);
    return v.toISOString();
  }
  const t = requireString(v, what);
  if (!isRealStamp(t)) {
    throw new ValidationError(
      `${what} must be an RFC 3339 time such as 2026-01-31T18:00:00Z (got ${JSON.stringify(t)})`,
    );
  }
  return t;
}

/**
 * RFC 3339 with a zone, naming a moment that exists.
 *
 * `Date.parse` alone will not do: it reads a bare date or a zoneless time as
 * well, which the platform refuses, and it rolls `2026-11-31` over to December
 * rather than refusing a day that month does not have.
 */
function isRealStamp(t: string): boolean {
  if (!RFC3339.test(t)) return false;
  const [year, month, day, hour, minute, second] = t.split(/[-T:tZz+.]/).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const offset = /([+-])(\d{2}):(\d{2})$/.exec(t.slice(19));
  if (offset && (Number(offset[2]) > 23 || Number(offset[3]) > 59)) return false;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return (
    month >= 1 &&
    month <= 12 &&
    day >= 1 &&
    day <= lastDay &&
    hour <= 23 &&
    minute <= 59 &&
    second <= 59 &&
    !Number.isNaN(Date.parse(t))
  );
}

/** The most hours ahead an end time or a key's expiry may be: 366 days. */
export const MAX_HOURS_AHEAD = 366 * 24;

/**
 * A number of hours from now: finite, above zero and at most `max`, fractions
 * allowed. The ceiling is here as well as on the platform so that a number too
 * large to be a time never reaches a request, or the checks on its answer.
 */
export function hoursArg(v: unknown, what: string, max: number = MAX_HOURS_AHEAD): number {
  if (typeof v !== 'number') {
    throw new ValidationError(`${what} must be a number of hours (got ${typeof v})`);
  }
  const h = finite(v, what);
  if (!(h > 0)) throw new ValidationError(`${what} must be more than 0 hours (got ${h})`);
  if (h > max) {
    throw new ValidationError(`${what} must be at most ${max} hours (got ${h})`);
  }
  return h;
}

/**
 * A proxy for ALL of a computer's outbound TCP.
 *
 * `server` is the proxy's URL with an explicit port: `http://host:port` (one
 * that takes `CONNECT`), `https://host:port` (the same, spoken to over TLS) or
 * `socks5://host:port`. Never a username or password in it: the setting is
 * returned by every read of the computer. Which schemes and hosts are accepted
 * is the platform's rule, not this client's: a value it refuses comes back as
 * a `400` whose message says why. There is no bypass list — every connection
 * goes through the proxy.
 */
export type EgressProxyArgs = {
  server: string;
  /**
   * For an upstream that asks for a username and password: the id of a secret
   * (`csec-` and sixteen hex characters) whose value is `user:password`. The
   * secret is NOT bound to the computer and the computer never receives it:
   * the computer's host holds the value and signs in to the proxy for it.
   * With `http://` and `socks5://` the credentials cross the network to the
   * proxy in clear text, so prefer `https://` when naming them. Until the host
   * has the value a running computer reports
   * {@link Computer.egressProxyPending} and its connections are closed.
   *
   * The setting is replaced whole, so leaving this out of an update REMOVES
   * the credentials. Spread the {@link EgressProxy} read off the computer to
   * keep them, but only with the same `server`: the credentials are sent to
   * whatever server the setting names, so when the server changes, drop this
   * or name the new server's credentials. `null` is the same as leaving it out.
   */
  credentialsSecretId?: string | null;
};

/**
 * A proxy for a computer's browsers.
 *
 * `server` is the proxy's URL, such as `http://proxy.example.com:3128` or
 * `socks5://127.0.0.1:1080`. Which schemes and hosts are accepted is the
 * platform's rule, not this client's: a value it refuses comes back as a
 * `400` whose message says why. `bypass` names the hosts the browsers reach
 * directly — `example.com`, `*.example.com`, an address or a range, or
 * `<local>`.
 */
export type BrowserProxyArgs = {
  server: string;
  bypass?: string[];
  /**
   * For an upstream that asks for a username and password: the id of a secret
   * (`csec-` and sixteen hex characters) whose value is `user:password`. The
   * secret must be bound to the computer as a FILE (`{secretId, file}`, at
   * create or with {@link Computer.setSecrets}) or the platform refuses the
   * setting with a `400`; a computer's first secrets are bound while it is
   * stopped, and a rebind that drops that binding is refused with a `409` while
   * the proxy names it. Only with an `http://` proxy for now.
   *
   * The setting is replaced whole, so leaving this out of an update REMOVES
   * the credentials. Spread the {@link BrowserProxy} read off the computer to
   * keep them, but only with the same `server`: the credentials are sent to
   * whatever server the setting names, so when the server changes, drop this
   * or name the new server's credentials. `null` is the same as leaving it out.
   */
  credentialsSecretId?: string | null;
};

/**
 * One secret to bind, by id, published under exactly one of `env` and `file`.
 * `revisionId` is for a rebind only: naming the revision the computer holds
 * now keeps it; leaving it out records the latest. Every start and restart
 * delivers each secret's latest value regardless (on macOS only a start from
 * stopped does; a restart is refused while secrets are bound).
 */
export type SecretBindingArgs = {
  secretId: string;
  /**
   * The environment variable the value is published under in the desktop session.
   * Names the shell itself uses are refused with a 400: bash special and startup
   * variables such as `OPTIND`, `IFS`, `PS4` and `ENV`, and anything beginning
   * `BASH_` or `__mandala_`; on macOS also the names zsh and the login session
   * use, such as `PATH`, `HOME`, `USER`, `SHELL`, `TERM`, `LANG`, `PROMPT`,
   * `ZDOTDIR`, `path`, `status` and `options`, and anything beginning `ZSH_`.
   */
  env?: string;
  /**
   * The file the value is published as,
   * `/run/mandala-secrets/user/files/<file>`, or on macOS
   * `/var/run/mandala-secrets/files/<file>`: lowercase letters, digits, `-` and
   * `_`, starting with a letter, at most 48 characters. For what a program
   * reads from a path. A file may hold any bytes. A replaced value is also sent
   * to a running Linux computer's file, asynchronously and best effort, so it
   * may hold the old value until its next start or restart; a running macOS
   * computer is never sent one and must be stopped and started.
   */
  file?: string;
  revisionId?: string;
};

/** At most this many secrets per computer, and this many of them as files. */
export const SECRET_BINDINGS_MAX = 32;
export const SECRET_FILES_MAX = 8;
export const SECRET_ENV = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
export const SECRET_FILE = /^[a-z][a-z0-9_-]{0,47}$/;
const SECRET_BINDING_KEYS = ['secretId', 'env', 'file', 'revisionId'];

/**
 * A binding list as the wire takes it, checked for what the platform would
 * refuse anyway, so the mistake is named here rather than as a 400 later.
 */
export function secretBindingsBody(
  list: SecretBindingArgs[],
  what = 'secrets',
  /**
   * `false` for a create, which has no current binding for a revision to keep:
   * the platform refuses every `revision_id` there (OPL-5973).
   */
  revisions = true,
): Json[] {
  if (!Array.isArray(list)) {
    throw new ValidationError(`${what} must be a list of {secretId, env} or {secretId, file}`);
  }
  if (list.length > SECRET_BINDINGS_MAX) {
    throw new ValidationError(`${what}: at most ${SECRET_BINDINGS_MAX} secrets per computer`);
  }
  const ids = new Set<string>();
  const envs = new Set<string>();
  const files = new Set<string>();
  const out = list.map((b, i) => {
    if (!b || typeof b !== 'object' || Array.isArray(b)) {
      throw new ValidationError(`${what}[${i}] must be an object`);
    }
    // A key this builder does not send was dropped in silence, so a
    // `revision_id` spelled the wire's way pinned nothing and the binding
    // recorded the latest revision instead. Refused, as the other clients do.
    for (const key of Object.keys(b)) {
      if (!SECRET_BINDING_KEYS.includes(key)) {
        throw new ValidationError(
          `${what}[${i}] has an unknown key ${JSON.stringify(key)}; a binding takes ` +
            `${SECRET_BINDING_KEYS.join(', ')}`,
        );
      }
    }
    const id = requireString(b.secretId, `${what}[${i}].secretId`);
    if (!id.trim() || id !== id.trim()) {
      throw new ValidationError(`${what}[${i}].secretId must be an id, with no spaces around it`);
    }
    if (ids.has(id)) throw new ValidationError(`${what}[${i}]: ${id} is bound twice`);
    ids.add(id);
    if ((b.env === undefined) === (b.file === undefined)) {
      throw new ValidationError(`${what}[${i}] must name exactly one of env and file`);
    }
    if (b.env !== undefined) {
      if (!SECRET_ENV.test(requireString(b.env, `${what}[${i}].env`))) {
        throw new ValidationError(
          `${what}[${i}].env must be letters, digits and underscores, not starting with a digit, at most 64 characters`,
        );
      }
      if (envs.has(b.env)) throw new ValidationError(`${what}[${i}].env ${b.env} is bound twice`);
      envs.add(b.env);
    } else {
      if (!SECRET_FILE.test(requireString(b.file, `${what}[${i}].file`))) {
        throw new ValidationError(
          `${what}[${i}].file must be lowercase letters, digits, - and _, starting with a letter, at most 48 characters`,
        );
      }
      if (files.has(b.file as string)) {
        throw new ValidationError(`${what}[${i}].file ${b.file} is bound twice`);
      }
      files.add(b.file as string);
    }
    if (b.revisionId !== undefined && !revisions) {
      throw new ValidationError(
        `${what}[${i}].revisionId is for a rebind (setSecrets); a create binds each secret's ` +
          'latest revision, so omit it',
      );
    }
    if (b.revisionId !== undefined) {
      const rev = requireString(b.revisionId, `${what}[${i}].revisionId`);
      if (!rev.trim() || rev !== rev.trim()) {
        throw new ValidationError(
          `${what}[${i}].revisionId must be a revision id, with no spaces around it; omit it to record the latest`,
        );
      }
    }
    return omitUndefined({ secret_id: id, env: b.env, file: b.file, revision_id: b.revisionId });
  });
  if (files.size > SECRET_FILES_MAX) {
    throw new ValidationError(`${what}: at most ${SECRET_FILES_MAX} secrets as files`);
  }
  return out;
}

/** The body for `PUT computers/:id/secrets`. */
export function secretsBody(list: SecretBindingArgs[], version?: number): Json {
  if (version !== undefined && (!Number.isInteger(version) || version < 0)) {
    throw new ValidationError(`version must be the whole number a read answered (got ${version})`);
  }
  return omitUndefined({ secrets: secretBindingsBody(list), version });
}

/**
 * Build a create payload, omitting anything unset.
 *
 * A `size` names a template and a shape together, so combining it with any of
 * the four it stands in for or a preparation token is refused here.
 */
export function createBody(args: CreateArgs): Json {
  const {
    size,
    template,
    cpu,
    ramMb,
    diskGb,
    name,
    resolution,
    templateTransfer,
    secrets,
    browserProxy,
    egressProxy,
    workspaceId,
    endsAt,
    endsInHours,
  } = args;
  // Defaulted after validation, not by destructuring: `start = true` fills in
  // only for `undefined`, so a `"false"` kept its own shape and went onto the
  // wire as a string where the platform expects a boolean.
  const start = flag(args.start, 'start') ?? true;
  if (
    size !== undefined &&
    [template, cpu, ramMb, diskGb, templateTransfer].some((v) => v !== undefined)
  ) {
    throw new ValidationError(
      'size already names a template and a shape; send size alone, ' +
        'or template/cpu/ramMb/diskGb/templateTransfer without it',
    );
  }
  // A NaN here goes out as JSON `null`, which the platform reads as the field's
  // zero value: a computer built with no CPU, or — worse, on update — an idle
  // window of "follow the host" that nobody asked for. The same failure
  // {@link finite} catches on a coordinate, arriving through the create.
  positiveIntIf(cpu, 'cpu');
  positiveIntIf(ramMb, 'ramMb');
  positiveIntIf(diskGb, 'diskGb');
  if (name !== undefined && !requireString(name, 'name').trim()) {
    throw new ValidationError('name must not be empty');
  }
  // Validate strings before JSON serialization can send an object in their
  // place. Whitespace checks below do not alter the values sent on the wire.
  if (size !== undefined) requireString(size, 'size');
  if (templateTransfer !== undefined) {
    if (!requireString(templateTransfer, 'templateTransfer').trim()) {
      throw new ValidationError('templateTransfer must not be empty');
    }
    if (template === undefined || !requireString(template, 'template').trim()) {
      throw new ValidationError('templateTransfer requires the original nonempty template');
    }
  }
  if (template !== undefined) requireString(template, 'template');
  if (resolution !== undefined) requireString(resolution, 'resolution');
  if (endsAt !== undefined && endsInHours !== undefined) {
    throw new ValidationError('give endsAt or endsInHours, not both');
  }
  return {
    ...omitUndefined({
      name,
      size,
      template,
      template_transfer: templateTransfer,
      cpu,
      ram_mb: ramMb,
      disk_gb: diskGb,
      resolution,
      secrets: secrets === undefined ? undefined : secretBindingsBody(secrets, 'secrets', false),
      // `null` is sent: it is how a create from a template with a default
      // proxy asks for none, where leaving the field out inherits it.
      browser_proxy:
        browserProxy === undefined || browserProxy === null
          ? browserProxy
          : browserProxyBody(browserProxy),
      egress_proxy: egressProxy === undefined ? undefined : egressProxyBody(egressProxy),
      workspace_id: workspaceIdArg(workspaceId, 'workspaceId'),
      ends_at: endsAt === undefined ? undefined : endTimeArg(endsAt, 'endsAt'),
      ends_in_hours: endsInHours === undefined ? undefined : hoursArg(endsInHours, 'endsInHours'),
    }),
    start,
  };
}

/**
 * A workspace id a create or a listing names, refused here when the platform
 * would refuse it: not a string, empty, or with spaces around it. `undefined`
 * stays undefined — the key's own scope.
 */
function workspaceIdArg(v: unknown, what: string): string | undefined {
  if (v === undefined) return undefined;
  const ws = requireString(v, what);
  if (!ws.trim() || ws !== ws.trim()) {
    throw new ValidationError(`${what} must be a workspace id, with no spaces around it`);
  }
  return ws;
}

/**
 * The computer listing's workspace filter: a workspace id, or `'unassigned'`
 * for the computers in no workspace.
 */
export function computerWorkspace(v: unknown): string | undefined {
  return workspaceIdArg(v, 'workspaceId');
}

/** An explicit destination: null removes the computer from its workspace. */
export function workspaceMoveBody(workspaceId: unknown): { workspace_id: string | null } {
  if (
    workspaceId !== null &&
    (typeof workspaceId !== 'string' ||
      workspaceId.length !== 16 ||
      !/^wsp-[0-9a-f]{12}$/.test(workspaceId))
  ) {
    throw new ValidationError(
      'workspaceId must be wsp- followed by 12 lowercase hexadecimal digits, or null for unassigned',
    );
  }
  return { workspace_id: workspaceId };
}

export type UpdateArgs = {
  /** On its own: refused here, before any request, beside any other field. */
  name?: string;
  /** Needs the computer stopped. */
  cpu?: number;
  /** Needs the computer stopped. */
  ramMb?: number;
  /** Needs the computer stopped. Disks grow only. */
  diskGb?: number;
  /**
   * Minutes untouched before the host suspends this computer, at most 10080
   * (a week); more is a `400`, and a negative number is refused here.
   *
   * `0` means never suspend: no idle suspend and no eviction under memory
   * pressure. How many computers may be pinned that way is capped by the plan
   * (Studio 1, Swarm 4, none on any other plan), and pinning one past the cap
   * is a `PlanLimitError` (402). A computer kept awake only by background
   * commands for more than an hour uses one of the same slots, after the
   * pinned ones.
   *
   * `null` follows the host's own window. Meaningful, so it survives the
   * undefined filter — which is why this is `number | null` and absent means
   * "leave it alone", rather than null doing both jobs.
   *
   * On its own: refused here, before any request, beside any other field,
   * `null` included.
   */
  idleSuspendMin?: number | null;
  /**
   * The proxy this computer's browsers are sent through, replaced whole; `null`
   * removes it. Whole means a `credentialsSecretId` left out is removed: spread
   * {@link Computer.browserProxy} to keep it, and drop it or name new
   * credentials when the `server` changes, since they are sent to that server.
   * On its own: refused here, before any request, beside any other field. A
   * running computer has it within seconds ({@link Computer.waitForBrowserProxy}); a
   * stopped or suspended one is given it as it starts.
   */
  browserProxy?: BrowserProxyArgs | null;
  /**
   * The proxy ALL of this computer's outbound TCP is sent through, replaced
   * whole; `null` removes it and the computer's traffic goes directly again.
   * Whole means a `credentialsSecretId` left out is removed: spread
   * {@link Computer.egressProxy} to keep it, and drop it or name new
   * credentials when the `server` changes, since they are sent to that server.
   * On its own: refused here, before any request, beside any other field. Connections open through the proxy
   * are closed when the setting changes.
   */
  egressProxy?: EgressProxyArgs | null;
  /**
   * Set when the host stops this computer (the disk is kept), replacing any
   * end time it had; `null` clears it. An RFC 3339 time or a `Date` in the
   * future. On its own: refused here, before any request, beside any other
   * field. Give this or {@link endsInHours}, not both. A host that cannot keep
   * end times answers `409` with reason `unsupported`.
   */
  endsAt?: string | Date | null;
  /**
   * {@link endsAt} as a number of hours from now (fractions allowed); `null`
   * clears the end time. On its own, as `endsAt` is. On a replayed answer
   * the time is only checked to be no later than asked.
   */
  endsInHours?: number | null;
};

/**
 * A browser proxy as the wire takes it, checked for shape only.
 *
 * The shape is this client's to know; the rules on the values are not. Which
 * schemes a proxy may use, which hosts it may name and how many bypass entries
 * there may be are the platform's, and they are growing, so they are left to
 * its `400`, which names the rule that was broken. A copy here would refuse a
 * value the platform has since learned to accept. The credentials id is
 * checked here because its form is an id's, not a rule that grows.
 */
export function browserProxyBody(p: BrowserProxyArgs, what = 'browserProxy'): Json {
  if (!p || typeof p !== 'object' || Array.isArray(p)) {
    throw new ValidationError(`${what} must be an object: {server, bypass?, credentialsSecretId?}`);
  }
  const server = requireString(p.server, `${what}.server`);
  if (!server.trim()) throw new ValidationError(`${what}.server must not be empty`);
  const out: Json = { server };
  if (p.bypass !== undefined) {
    if (!Array.isArray(p.bypass)) {
      throw new ValidationError(`${what}.bypass must be a list of hosts`);
    }
    out.bypass = p.bypass.map((entry, i) => {
      if (!requireString(entry, `${what}.bypass[${i}]`).trim()) {
        throw new ValidationError(`${what}.bypass[${i}] must not be empty`);
      }
      return entry;
    });
  }
  if (p.credentialsSecretId !== undefined && p.credentialsSecretId !== null) {
    const id = requireString(p.credentialsSecretId, `${what}.credentialsSecretId`);
    if (!SECRET_ID.test(id)) {
      throw new ValidationError(
        `${what}.credentialsSecretId must be a secret's id: csec- and sixteen hex characters`,
      );
    }
    out.credentials_secret_id = id;
  }
  return out;
}

/** A secret's id: `csec-` and sixteen lowercase hex characters. */
const SECRET_ID = /^csec-[0-9a-f]{16}$/;

const EGRESS_PROXY_KEYS = new Set(['server', 'credentialsSecretId']);

/**
 * An egress proxy as the wire takes it, checked for shape only, as
 * {@link browserProxyBody} is — the rules on the server are the platform's.
 * Unlike that one, a key this client does not know is refused rather than
 * dropped: `bypass` copied over from a browser proxy has no meaning here, and
 * a dropped `credentials_secret_id` spelled the wire's way would send the
 * setting without the credentials its caller named.
 */
export function egressProxyBody(p: EgressProxyArgs, what = 'egressProxy'): Json {
  if (!p || typeof p !== 'object' || Array.isArray(p)) {
    throw new ValidationError(`${what} must be an object: {server, credentialsSecretId?}`);
  }
  for (const key of Object.keys(p)) {
    if (EGRESS_PROXY_KEYS.has(key)) continue;
    throw new ValidationError(
      key === 'bypass'
        ? `${what} has no bypass list: every connection the computer opens goes through the proxy`
        : `${what}.${key} is not a field of an egress proxy; give {server, credentialsSecretId?}`,
    );
  }
  const server = requireString(p.server, `${what}.server`);
  if (!server.trim()) throw new ValidationError(`${what}.server must not be empty`);
  const out: Json = { server };
  if (p.credentialsSecretId !== undefined && p.credentialsSecretId !== null) {
    const id = requireString(p.credentialsSecretId, `${what}.credentialsSecretId`);
    if (!SECRET_ID.test(id)) {
      throw new ValidationError(
        `${what}.credentialsSecretId must be a secret's id: csec- and sixteen hex characters`,
      );
    }
    out.credentials_secret_id = id;
  }
  return out;
}

/**
 * What a move is asked for: the same sizing group a resize takes, minus the two
 * fields a move cannot deliver.
 *
 * `ramMb` is REQUIRED here and optional on {@link UpdateArgs}, and that is the
 * one difference worth explaining. A move exists to escape a RAM ceiling: the
 * platform fills an omitted `ram_mb` from the computer's current size and then
 * refuses the move for not needing one, so a call without it can only ever be
 * refused. Requiring it turns a guaranteed 409 into a type error.
 *
 * There is no `name` and no `idleSuspendMin`. The platform reads only these
 * three off a move body and silently ignores the rest, so accepting either here
 * would be a rename that copies a multi-gigabyte disk between hosts and then
 * does not happen.
 */
export type MoveArgs = {
  /** The size that did not fit. Must be MORE than the computer has now. */
  ramMb: number;
  /** Applied with the move. Omit to leave the count alone. */
  cpu?: number;
  /** Applied with the move, on the far side. Disks grow only. */
  diskGb?: number;
};

/** The body for `POST computers/:id/move`, validated like a resize. */
export function moveBody(args: MoveArgs): Json {
  positiveIntIf(args.cpu, 'cpu');
  positiveIntIf(args.ramMb, 'ramMb');
  positiveIntIf(args.diskGb, 'diskGb');
  // Not optional, so an omission is caught here rather than as a refusal from
  // the platform three tiers away. positiveIntIf passes on undefined by design —
  // it is the check for a field that MAY be absent — so absence needs its own
  // line, and this is the one body on this surface with a required number in it.
  if (args.ramMb === undefined) {
    throw new ValidationError(
      'ramMb is required: a move exists to reach a size this host cannot run',
    );
  }
  return omitUndefined({ cpu: args.cpu, ram_mb: args.ramMb, disk_gb: args.diskGb });
}

/**
 * Build a PATCH payload.
 *
 * An update carries one setting: a name, a size (cpu, ramMb and diskGb
 * together), an idle window, an end time, a browser proxy or an egress proxy.
 * The platform refuses any two together with a 400 whatever state the computer
 * is in, so the combination is refused here, before any request.
 *
 * An empty patch is refused here. It can only mean a caller built the arguments
 * from something that turned out to be empty, and the platform's answer to it
 * is a 400 that reads as though the request was malformed.
 */
export function updateBody(args: UpdateArgs): Json {
  positiveIntIf(args.cpu, 'cpu');
  positiveIntIf(args.ramMb, 'ramMb');
  positiveIntIf(args.diskGb, 'diskGb');
  // Null is the documented "follow the host's own window". A NaN is serialized
  // as the same null and would mean it by accident, on the one field here where
  // the wrong value is silently a legitimate request. A fraction or a negative
  // is the same class of mistake as a bad cpu: knowable here, and not a window.
  if (args.idleSuspendMin != null) {
    const idle = finite(args.idleSuspendMin, 'idleSuspendMin');
    if (!Number.isInteger(idle) || idle < 0) {
      throw new ValidationError(`idleSuspendMin must be a non-negative integer (got ${idle})`);
    }
  }
  const body = omitUndefined({
    name: args.name,
    cpu: args.cpu,
    ram_mb: args.ramMb,
    disk_gb: args.diskGb,
    // Read off the object rather than destructured with a default, because
    // `null` is a value here and `undefined` is the absence.
    idle_suspend_min: args.idleSuspendMin,
    // `null` is the clear, as on idle_suspend_min, and survives the filter.
    browser_proxy:
      args.browserProxy === undefined || args.browserProxy === null
        ? args.browserProxy
        : browserProxyBody(args.browserProxy),
    egress_proxy:
      args.egressProxy === undefined || args.egressProxy === null
        ? args.egressProxy
        : egressProxyBody(args.egressProxy),
    // `null` is the clear on both, and survives the filter.
    ends_at:
      args.endsAt === undefined || args.endsAt === null
        ? args.endsAt
        : endTimeArg(args.endsAt, 'endsAt'),
    ends_in_hours:
      args.endsInHours === undefined || args.endsInHours === null
        ? args.endsInHours
        : hoursArg(args.endsInHours, 'endsInHours'),
  });
  if (args.name !== undefined && !requireString(args.name, 'name').trim()) {
    // On create an omitted name means "you pick one"; in an update an empty one
    // can only mean a caller cleared the field.
    throw new ValidationError('name must not be empty');
  }
  if (!Object.keys(body).length) {
    throw new ValidationError(
      'nothing to update: give at least one of name, cpu, ramMb, diskGb, idleSuspendMin, browserProxy, egressProxy, endsAt, endsInHours',
    );
  }
  if (args.endsAt !== undefined && args.endsInHours !== undefined) {
    throw new ValidationError('give endsAt or endsInHours, not both');
  }
  // The platform refuses each of these beside anything else with a 400; said
  // here, before a request, since nothing about it depends on the computer's
  // state.
  const others = [
    'name',
    'cpu',
    'ramMb',
    'diskGb',
    'idleSuspendMin',
    'browserProxy',
    'egressProxy',
    'endsAt',
    'endsInHours',
  ] as const;
  for (const alone of [
    'egressProxy',
    'endsAt',
    'endsInHours',
    'browserProxy',
    'idleSuspendMin',
    'name',
  ] as const) {
    if (args[alone] === undefined) continue;
    // The two end-time fields are one setting, refused above as a pair.
    const pair = alone === 'endsAt' || alone === 'endsInHours';
    const beside = others.filter(
      (k) =>
        k !== alone && !(pair && (k === 'endsAt' || k === 'endsInHours')) && args[k] !== undefined,
    );
    if (beside.length) {
      throw new ValidationError(
        `${alone} travels alone: send it in an update of its own, not beside ${beside.join(', ')}`,
      );
    }
  }
  return body;
}

/**
 * A snapshot clone's body: the optional name, and the two memory options only
 * when set, so an ordinary clone sends exactly what it always did.
 */
export const snapshotCloneBody = (
  name?: string,
  opts: { memory?: boolean; inheritSecrets?: boolean } = {},
): Json => {
  const body = nameBody(name);
  // Through {@link flag}, the file's one boolean check, so the refusal reads
  // like every other one and a fix to it reaches these too.
  const memory = flag(opts.memory, 'memory');
  if (memory !== undefined) body.memory = memory;
  if (flag(opts.inheritSecrets, 'inheritSecrets')) body.inherit_secrets = true;
  return body;
};

/**
 * The optional name on a clone or a capture.
 *
 * Omitted means "you pick one", which is a real request. An all-whitespace name
 * is not: it can only come from a caller building the name out of something
 * that turned out to be empty — {@link updateBody} and {@link snapshotBody}
 * both refuse one, and a route reached through here should not be the way to
 * get a computer called `"  "`.
 */
export const nameBody = (name?: string): Json => {
  if (name === undefined) return {};
  // Through {@link requireString}, the way {@link snapshotBody} reads the same
  // optional name. Trimming an unchecked value is a `TypeError` from inside
  // this SDK naming neither the argument nor the call, and a JavaScript
  // `clone({ signal })` is how one arrives (OPL-4215).
  if (!requireString(name, 'name').trim()) throw new ValidationError('name must not be empty');
  return { name };
};

export type ExecArgs = {
  command: string;
  /**
   * Positive integer seconds; at most {@link MAX_EXEC_TIMEOUT_S} (600) in the
   * foreground, ignored after decoding in the background.
   */
  timeoutS?: number;
  /** Run in the logged-in desktop session — with DISPLAY, HOME, XAUTHORITY. */
  desktop?: boolean;
  /** Return a handle immediately instead of waiting. */
  background?: boolean;
  /** Absolute path to run in. */
  cwd?: string;
  /**
   * Environment variables for the command.
   *
   * On Linux, added on top of the guest's profile rather than replacing it. The
   * guest agent does replace the environment of the process it spawns, but a
   * Linux exec runs through `/bin/bash -lc`, which sources the profile and puts
   * `PATH` and the rest back before the command sees it.
   *
   * On Windows they are added to the guest agent's own environment, so `PATH`,
   * `SystemRoot` and the rest are still there. A name that matches an existing
   * variable replaces it whatever its case (`Path` replaces `PATH`). Passing
   * any `env` sends a Windows command through Windows PowerShell, which adds
   * several seconds, typically 4 to 10, compared with a command that has no
   * `env`. The values never travel on a command line, but a command that
   * expands one into another program's arguments (`%TOKEN%`) puts it on that
   * program's command line, so prefer a program that reads a secret from its
   * environment.
   */
  env?: Readonly<Record<string, string>>;
};

/**
 * The platform's bounds on an exec environment, mirrored.
 *
 * Mirrored rather than left to the server for this file's usual reason: they
 * are refusals knowable without a round trip. Neither is a limit anybody
 * legitimately meets, so a request that meets one is a caller passing something
 * other than what they think — `process.env` in full, most likely — and the
 * sooner it says so the better.
 */
export const MAX_ENV_ENTRIES = LIMITS['exec.maxEnvEntries'];
/** The longest a foreground command may run, in seconds; a background one is not bound by it. */
export const MAX_EXEC_TIMEOUT_S = LIMITS['exec.maxTimeoutSeconds'];
export const MAX_ENV_ENTRY_BYTES = LIMITS['exec.maxEnvEntryBytes'];

/** Bytes, not characters: the platform's limit is on the encoded entry. */
const utf8Length = (s: string): number => new TextEncoder().encode(s).length;

/**
 * What arrived instead of an env, for the message that refuses it.
 *
 * `typeof` on its own answers `'object'` for a Map, a Date and a class instance
 * alike, and "must be an object, not object" is a refusal that reads as a bug
 * in the SDK rather than as an answer. The constructor's name is the word the
 * caller will recognise as the thing they passed.
 *
 * `null` is named before the `typeof` line rather than left to it, because it
 * is the one value that would reach the constructor lookup and dereference
 * nothing: `Array.isArray(null)` is false and `typeof null` is `'object'`, so
 * the refusal would leave as a TypeError from inside the SDK instead of as the
 * ValidationError every other shape gets. {@link execBody} does read `null` and
 * `undefined` alike as "no env" and never calls {@link envObject} with either —
 * but that makes this function's safety a property of a different function, and
 * a helper that only holds because of where it happens to be called from is one
 * caller away from not holding. Exported for the same reason: that branch is
 * unreachable through {@link execBody}, so the only test that can hold this
 * function to its own contract is one that calls it. Module-internal — nothing
 * here is re-exported from `index.ts`, which is the published surface.
 */
export function envShape(env: unknown): string {
  if (env === null) return 'null';
  if (Array.isArray(env)) return 'an array';
  if (typeof env !== 'object') return typeof env;
  const name = (env as { constructor?: { name?: string } }).constructor?.name;
  if (!name) return 'an object with an unrecognised prototype';
  return `${/^[AEIOU]/.test(name) ? 'an' : 'a'} ${name}`;
}

/**
 * Check an exec environment, and hand back a copy.
 *
 * The two character refusals are the ones that would otherwise not fail. The
 * guest agent takes the environment as a `KEY=value` list, so a `=` inside a
 * name makes the entry split at the wrong place and mean something other than
 * what it says; a NUL ends a C string, so anything after one in either half is
 * dropped by the agent rather than refused. Both produce a command that runs
 * with an environment nobody asked for and reports success.
 *
 * A copy because the body is built once and sent later: a caller that mutates
 * the object it passed would otherwise change what goes on the wire after the
 * checks below have already passed over it.
 */
function envObject(env: Readonly<Record<string, string>>): Json {
  // The shape is checked before the entries because a string passes every
  // entry check that follows: `Object.keys('FOO=bar')` is `'0'..'6'`, each
  // value is a one-character string, and the `=` lands in a value where the
  // name check cannot see it — so `env: 'FOO=bar'` reaches the guest as seven
  // variables named after array indices, which is the one failure this
  // function's whole purpose is to make impossible.
  //
  // A PLAIN object, not merely something `typeof` calls one. `Object.keys`
  // answers `[]` for a Map, a Date and a class instance alike, and a check that
  // only asked for an object would let all three past into an empty `{ ...env }`
  // — so `env: new Map([['FOO', 'bar']])`, which is an ordinary mistake to make
  // about a key/value bag, would run the command in the guest with none of the
  // variables it asked for and report success. That is the same silent drop as
  // the string above, arrived at from the other side.
  //
  // A null prototype is accepted beside `Object.prototype` because
  // `Object.create(null)` is a deliberate way of building exactly this bag. A
  // literal from another realm is refused with the rest: that is this rule's
  // one cost, and holding an env built inside a `vm` context is a far stranger
  // thing to be doing than holding a Map.
  const proto: unknown = isRecord(env) ? Object.getPrototypeOf(env) : undefined;
  if (!isRecord(env) || (proto !== null && proto !== Object.prototype)) {
    throw new ValidationError(`env must be an object of NAME to value, not ${envShape(env)}`);
  }
  const names = Object.keys(env);
  if (names.length > MAX_ENV_ENTRIES) {
    throw new ValidationError(
      `env has ${names.length} entries; the platform accepts at most ${MAX_ENV_ENTRIES}`,
    );
  }
  for (const name of names) {
    if (!name) throw new ValidationError('env has an entry with an empty name');
    if (name.includes('=') || name.includes('\0')) {
      throw new ValidationError(`env name ${JSON.stringify(name)} must not contain '=' or a NUL`);
    }
    // Checked rather than cast, because the cast is a lie on the one input the
    // comment above anticipates: `{ TOKEN: process.env.TOKEN }` with the
    // variable unset hands this an `undefined`, and every JS caller can hand it
    // anything at all. Without this the next line throws a bare "Cannot read
    // properties of undefined", which names neither the parameter nor the key —
    // the only refusal on this surface that would not say what was wrong.
    const value: unknown = env[name];
    if (typeof value !== 'string') {
      throw new ValidationError(
        `env value for ${JSON.stringify(name)} must be a string, not ${value === null ? 'null' : typeof value}`,
      );
    }
    if (value.includes('\0')) {
      throw new ValidationError(`env value for ${JSON.stringify(name)} must not contain a NUL`);
    }
    const bytes = utf8Length(name) + utf8Length(value) + 1;
    if (bytes > MAX_ENV_ENTRY_BYTES) {
      throw new ValidationError(
        `env entry ${JSON.stringify(name)} is ${bytes} bytes; the platform accepts ` +
          `at most ${MAX_ENV_ENTRY_BYTES}`,
      );
    }
  }
  return { ...env };
}

/**
 * Build an exec payload.
 *
 * `session` is omitted rather than sent empty when `desktop` is false: the
 * platform's default is the system context, and `"desktop"` is the only other
 * value it accepts.
 */
export function execBody(args: ExecArgs): Json {
  if (typeof args.command !== 'string' || !args.command.trim()) {
    throw new ValidationError('command must not be empty');
  }
  const body: Json = { command: args.command };
  // Checked here rather than left to the transport's own finiteness guard: that
  // one is on the request deadline, and a client whose deadline is disabled
  // never reaches it — so on exactly that client a NaN timeout would sail
  // through as a `null` the guest reads as no timeout at all.
  if (args.timeoutS !== undefined) {
    // Negative refused as well as non-finite, the way every other duration on
    // this surface is: a -1 is a caller's "no timeout" idiom from some other
    // API, and the guest agent reads it as a deadline already past.
    if (finite(args.timeoutS, 'timeoutS') <= 0) {
      throw new ValidationError(`timeoutS must be positive (got ${args.timeoutS})`);
    }
    // The platform decodes timeout_s into an integer before it checks the
    // background flag, so a fractional value is refused there whatever the
    // flag says.
    if (!Number.isInteger(args.timeoutS)) {
      throw new ValidationError(`timeoutS must be a positive integer (got ${args.timeoutS})`);
    }
    // Mirrors the platform's own foreground timeout ceiling and the fact that
    // it refuses only in the foreground.
    if (!flag(args.background, 'background')) {
      if (args.timeoutS > MAX_EXEC_TIMEOUT_S) {
        throw new ValidationError(
          `timeoutS must be no greater than ${MAX_EXEC_TIMEOUT_S} (got ${args.timeoutS}); use execBackground for longer commands`,
        );
      }
    }
    body.timeout_s = args.timeoutS;
  }
  // `background` decides whether this call ANSWERS with the command's output or
  // with a pid, and `desktop` decides which session it runs in. Both change what
  // the caller gets back, so neither is read by truthiness.
  if (flag(args.desktop, 'desktop')) body.session = 'desktop';
  if (flag(args.background, 'background')) body.background = true;
  if (args.cwd !== undefined) body.cwd = absoluteGuestPath(args.cwd, 'cwd');
  // An empty object is omitted rather than sent: the platform reads no `env`
  // and an empty one the same way, and sending it puts a key on the wire that
  // says a caller asked for something they did not. Emptiness is judged AFTER
  // envObject rather than by a key count here, because `Object.keys` answers
  // an empty list for a number as readily as for `{}` — so a gate written this
  // way round drops `env: 5` on the floor instead of naming it.
  if (args.env !== undefined && args.env !== null) {
    const env = envObject(args.env);
    if (Object.keys(env).length) body.env = env;
  }
  return body;
}

/**
 * The shell command that puts a URL on the guest's screen.
 *
 * The browser is chosen from what the image has installed, in the foreground,
 * before anything is detached: `firefox-esr`, then `firefox`, then `chromium`.
 * The images do not agree on one name. The Debian-based ones carry
 * `firefox-esr` (and `chromium`), and the Omarchy one carries only `chromium`,
 * so a command naming `firefox` alone launched nothing there (OPL-3705).
 *
 * The choice is made before the launch is detached because a detached launch
 * cannot fail: with its output discarded and `&` on the end, the shell exits 0
 * whether or not the program it named exists. An image with none of the three
 * therefore exits 127 with a sentence on stderr instead, and {@link
 * Computer.open} turns that into an error.
 *
 * Detached, because a browser does not exit on its own: in the foreground the
 * call would block until the timeout killed it and come back as a failure,
 * having opened the window anyway.
 *
 * The same command, byte for byte, as the Python SDK's and the MCP server's.
 */
export function openUrlCommand(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) throw new ValidationError('url must not be empty');
  // Quoting stops the URL reaching the shell as anything but one argument. It
  // cannot stop the browser reading a leading dash as a flag, and no URL starts
  // with one, so that is refused outright rather than quoted.
  if (trimmed.startsWith('-')) throw new ValidationError(`url must not start with '-': ${trimmed}`);
  return (
    'b=$(command -v firefox-esr || command -v firefox || command -v chromium) || ' +
    "{ echo 'no browser (firefox-esr, firefox or chromium) on this image' >&2; exit 127; }; " +
    `nohup "$b" ${shellQuote(trimmed)} >/dev/null 2>&1 &`
  );
}

/** POSIX single-quoting: the only characters that survive are the ones inside. */
export function shellQuote(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`;
}

/**
 * The most a guest path may be, in BYTES of UTF-8 rather than characters.
 *
 * The platform's own bound: a path longer than this is refused before it ever
 * reaches the guest agent, and the server counts the bytes of the string rather
 * than its characters. Mirrored here for the reason every
 * other cap in this file is — it is a refusal knowable without a round trip —
 * and deliberately NOT the tighter 256 the event stream applies to a watch,
 * which is that route's own limit and would turn away paths the file routes
 * accept.
 */
const MAX_GUEST_PATH_BYTES = 4096;

/**
 * The three things a path must not be, whatever it is a path FOR.
 *
 * Shared by the file and exec routes here and by the event stream's watch
 * nominations, which is the same class of value going to the same guest through
 * two doors — one implementation, so the two doors cannot drift. The caps
 * differ and are the caller's to pass; the rules do not.
 *
 * A length in BYTES, because that is what the platform counts.
 *
 * Control characters are refused rather than escaped, which is the platform's
 * own reading: a path may hold them on Linux, but such a path is echoed into an
 * opening frame, an audit log, and whatever a person is shown, so a newline in
 * one is a caller choosing what somebody else's terminal renders. Nobody types
 * one by accident. By code point rather than by a character class, which the
 * linter refuses for the sound reason that a control character written into a
 * regex is usually a typo. This is the case it is not.
 *
 * A lone surrogate is not UTF-8, and it is the one bad path the two routes
 * carrying it fail on DIFFERENTLY — which is the argument for one guard in
 * front of both rather than a rule per route. A path bound for `files` or an
 * exec `cwd` goes on the query through `URLSearchParams` (`transport.ts`
 * `#url`), which substitutes it: `?path=/home/user/\ud800.txt` is sent as
 * `%2Fhome%2Fuser%2F%EF%BF%BD.txt`, so the platform is handed a VALID path that
 * is not the one the caller named and reads or writes whatever is at it, with
 * nothing anywhere saying so. A watch nomination goes on the URL through
 * `encodeURIComponent` (`events.ts` `withWatches`), which throws `URIError: URI
 * malformed` — a real refusal, but a bare one naming neither the argument nor
 * the call, out of a class nothing on this surface catches. Neither route is
 * left to its own answer, so neither can be dropped on the reasoning that the
 * encoder already handles it: on one it silently retargets, and on the other it
 * is the wrong error.
 */
export function checkPathText(path: string, what: string, maxBytes: number): void {
  if (utf8Length(path) > maxBytes) {
    throw new ValidationError(`${what} may be at most ${maxBytes} bytes: ${JSON.stringify(path)}`);
  }
  if ([...path].some((ch) => ch < ' ' || ch === '\u007f')) {
    throw new ValidationError(`${what} cannot contain control characters: ${JSON.stringify(path)}`);
  }
  if (/\p{Surrogate}/u.test(path)) {
    throw new ValidationError(`${what} must be valid UTF-8: ${JSON.stringify(path)}`);
  }
}

/** Validate any path that the platform interprets inside a Linux or Windows guest. */
function absoluteGuestPath(path: string, what: string): string {
  requireString(path, what);
  if (!path.startsWith('/') && !path.startsWith('\\\\') && !/^[A-Za-z]:[\\/]/.test(path)) {
    throw new ValidationError(`${what} must be absolute: ${JSON.stringify(path)}`);
  }
  // The same three refusals a watch nomination gets, because a path this SDK
  // sends to `files` or as an exec `cwd` is the same value going to the same
  // guest. The stream refused them and these routes did not, which made the
  // safest thing a caller could do with a path depend on which call they had
  // reached for.
  checkPathText(path, what, MAX_GUEST_PATH_BYTES);
  return path;
}

/**
 * The query naming which guest file, checked before the round trip.
 *
 * The path must be absolute: nothing about a transfer runs in a shell, so a
 * relative path has no working directory to be relative to. Absolute has three
 * spellings because there are two guest OSes — a `/`-rooted POSIX path, or on
 * a Windows guest a drive-letter path (`C:\...`, `C:/...`) or a `\\`-prefixed
 * one (a UNC share like `\\server\share\f.txt`, or the `\\?\` form). What
 * stays refused is the drive-relative `C:notes.txt` and anything rootless.
 */
export function filesQuery(path: string, noWake?: boolean): Query {
  absoluteGuestPath(path, 'guest path');
  if (noWake !== undefined && typeof noWake !== 'boolean') {
    throw new ValidationError(`noWake must be true or false (got ${String(noWake)})`);
  }
  // `1` is the one value the platform accepts; anything else is a 400. Absent
  // is the default, which resumes a suspended computer for the transfer.
  return noWake ? { path, no_wake: '1' } : { path };
}

/** A computer's guest directory listing. */
export const filesList = (id: string): string => `${computer(id)}/files/list`;

/** The query for `GET computers/:id/files/list`. */
export function directoryQuery(path: string): Query {
  absoluteGuestPath(path, 'guest directory');
  return { path };
}

/** One retained activity, or its result versions. */
export const activity = (id: string, activityId: string): string =>
  `${computer(id)}/activities/${pathId(activityId, 'activity id')}`;
export const activityResults = (id: string, activityId: string): string =>
  `${activity(id, activityId)}/results`;

/** What one page of activity history asks for. */
export type ActivitiesArgs = {
  /** `nextCursor` from the previous page for older rows, or `changesCursor` with `changes`. */
  cursor?: string;
  /** Read the change journal instead of history. Requires a changes `cursor`. */
  changes?: boolean;
};

export function activitiesQuery(args: ActivitiesArgs = {}): Query {
  if (!isRecord(args)) throw new ValidationError(`options must be an object (got ${typeof args})`);
  const q: Query = {};
  if (args.cursor !== undefined) {
    const c = requireString(args.cursor, 'cursor');
    if (!c || c.length > 2048) throw new ValidationError('cursor must be 1 to 2048 characters');
    q.cursor = c;
  }
  if (flag(args.changes, 'changes')) {
    if (q.cursor === undefined) {
      throw new ValidationError(
        'changes needs a cursor: the changesCursor a history page answered',
      );
    }
    q.changes = '1';
  }
  return q;
}

/** What one page of platform signals asks for. */
export type SignalsArgs = {
  /** The `cursor` of the previous page. Omitted, the read is a baseline at the current head. */
  since?: string;
  /** At most this many events, 1 to 100. The platform's default is 50. */
  limit?: number;
};

export function signalsQuery(args: SignalsArgs = {}): Query {
  if (!isRecord(args)) throw new ValidationError(`options must be an object (got ${typeof args})`);
  const q: Query = {};
  if (args.since !== undefined) {
    const c = requireString(args.since, 'since');
    // An empty one is the platform's baseline too; sent as absent so the two
    // spellings of "from now" are one request.
    if (c.length > 2048) throw new ValidationError('since must be at most 2048 characters');
    if (c) q.since = c;
  }
  if (args.limit !== undefined) {
    if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > 100) {
      throw new ValidationError(`limit must be a whole number from 1 to 100 (got ${args.limit})`);
    }
    q.limit = args.limit;
  }
  return q;
}

/** One byte position or count, refused when it is not a whole number of bytes. */
function wholeBytes(v: number, what: string): number {
  if (!Number.isSafeInteger(v)) {
    throw new ValidationError(
      `${what} must be a whole number of bytes no larger than ${Number.MAX_SAFE_INTEGER} (got ${v})`,
    );
  }
  return v;
}

/**
 * A `Range` header for a window of a guest file, or nothing for the whole file.
 *
 * An `offset`/`length` pair rather than a header string, so the `bytes=`
 * spelling — and the fact that its `last-byte-pos` is inclusive, which is the
 * off-by-one everybody writes at least once — stays this file's problem.
 *
 * A **negative** offset is the tail: the last `-offset` bytes, and it takes no
 * length. That is not a shorthand for `total - N`, and the difference is the
 * one thing about ranges worth being careful with here. A window past what one
 * request moves is trimmed rather than refused, and which end gets trimmed
 * follows the end that was anchored — `bytes=N-` keeps its start, `bytes=-N`
 * keeps its **end**. So a tail longer than the ceiling comes back as the tail
 * of the file; the same request re-derived as an offset would come back as the
 * middle of it, with nothing to say so.
 */
export function rangeHeader(offset?: number, length?: number): string | undefined {
  if (offset === undefined && length === undefined) return undefined;
  if (offset !== undefined) wholeBytes(offset, 'offset');
  if (length !== undefined) wholeBytes(length, 'length');
  if (offset !== undefined && offset < 0) {
    if (length !== undefined) {
      throw new ValidationError(
        'a negative offset asks for the last bytes of the file and cannot also take a ' +
          `length (got offset ${offset}, length ${length})`,
      );
    }
    // `offset` carries its own minus, which is the whole of the suffix form.
    return `bytes=${offset}`;
  }
  const start = offset ?? 0;
  if (length === undefined) return `bytes=${start}-`;
  // A zero-length window names no byte, which is a 416 rather than an empty
  // answer — refused here so it is a stack trace at the call site instead.
  if (length < 1) {
    throw new ValidationError(`length must be at least one byte (got ${length})`);
  }
  // The sum rather than the last position, because the two differ by one and
  // only the sum overflows where it should: `MAX_SAFE_INTEGER + 2 - 1` is
  // evaluated left to right and lands back on a safe integer, so a window that
  // ran past the end of the number line would have been let through.
  wholeBytes(start + length, 'offset + length');
  return `bytes=${start}-${start + length - 1}`;
}

/** The `Range` header, or no headers at all — never a header set to nothing. */
export function rangeHeaders(offset?: number, length?: number): Record<string, string> | undefined {
  const range = rangeHeader(offset, length);
  return range === undefined ? undefined : { Range: range };
}

// --- the clipboard --------------------------------------------------------

/**
 * The most text `PUT /computers/{id}/clipboard` carries INTO a guest, in bytes.
 *
 * Mirrored rather than left to the server, like the env caps above and for the
 * same reason: it is a refusal knowable without a round trip. Unlike the routes
 * and parameters, it is NOT machine-checked — `scripts/check-surface.mjs` reads
 * the platform's route and parameter tables, and this number is not among them.
 * The number is not arbitrary and is not ours — the
 * platform puts the text inside one argument of
 * one command, Linux caps a single argv string at 128 KiB, and two layers of
 * base64 stand between the text and that ceiling, so each byte costs about 1.8
 * of it. Past the cap `execve` fails with E2BIG, which is why the platform
 * refuses at 64 KiB rather than finding out.
 *
 * The READ cap is 128 KiB — a different bound, on a different channel — and it
 * is deliberately not mirrored: nothing here can meet it, since the text comes
 * from the guest.
 */
export const MAX_CLIPBOARD_BYTES = LIMITS['clipboard.writeMaxBytes'];

/**
 * Build a clipboard payload.
 *
 * Refusals the platform also makes are mirrored here because a
 * round trip that can only fail is worth not making, and because the NUL one is
 * otherwise mystifying: the platform confirms a write by reading the
 * selection back through a command substitution, a shell truncates that at the
 * first NUL, and the write would therefore land and be reported as "the desktop
 * did not take the text" — a 409 inviting a retry at something that had already
 * worked, forever.
 */
export function clipboardBody(text: string): Json {
  if (typeof text !== 'string') {
    throw new ValidationError(
      `clipboard text must be a string, not ${text === null ? 'null' : typeof text}`,
    );
  }
  // Empty is sent: it is how the platform is told to CLEAR the clipboard, and
  // the only way to say it (a password left there otherwise stays until
  // something else replaces it).
  if (text.includes('\0')) {
    throw new ValidationError('clipboard text must not contain a NUL');
  }
  for (let i = 0; i < text.length; i++) {
    const codeUnit = text.charCodeAt(i);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
        continue;
      }
      throw new ValidationError('clipboard text must not contain an unpaired surrogate');
    }
    if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      throw new ValidationError('clipboard text must not contain an unpaired surrogate');
    }
  }
  const bytes = utf8Length(text);
  if (bytes > MAX_CLIPBOARD_BYTES) {
    throw new ValidationError(
      `clipboard text is ${bytes} bytes; the platform accepts at most ${MAX_CLIPBOARD_BYTES}`,
    );
  }
  return { text };
}

// --- input ----------------------------------------------------------------
//
// The verb set is Anthropic's computer tool, in full. The platform accepts both
// that vocabulary and this SDK's flatter one, so these bodies use whichever is
// unambiguous for each action — see the note on scroll, where the two genuinely
// differ in meaning. What matters is that every verb a computer-use model can
// emit has a method, because the alternative is every user of this SDK writing
// the same seven stubs.

export const MODIFIER_JOIN = '+';

/** The most OpenAI actions one batch carries; the platform refuses more. */
export const INPUT_BATCH_MAX = 32;

/** Keys held around an OpenAI pointer gesture: OpenAI sends them, or `null`. */
type HeldKeys = { keys?: readonly string[] | null };

/**
 * One OpenAI computer action, in OpenAI's own spelling — `type`, `x`, `y`,
 * `button`, `keys`, `path`, `text`, `scroll_x` and `scroll_y` — so the
 * `actions` of a Responses API `computer_call` can be passed as they came.
 * Structurally the same as the `openai` package's `ComputerAction`.
 */
export type OpenAIComputerAction =
  | ({
      type: 'click';
      x: number;
      y: number;
      button: 'left' | 'right' | 'wheel' | 'back' | 'forward';
    } & HeldKeys)
  | ({ type: 'double_click'; x: number; y: number } & HeldKeys)
  | ({ type: 'move'; x: number; y: number } & HeldKeys)
  | ({ type: 'drag'; path: readonly { x: number; y: number }[] } & HeldKeys)
  | ({ type: 'scroll'; x: number; y: number; scroll_x: number; scroll_y: number } & HeldKeys)
  | { type: 'keypress'; keys: readonly string[] }
  | { type: 'type'; text: string }
  | { type: 'wait' }
  | { type: 'screenshot' };

/** What a batch's `wait_for` check can wait on. */
export const WAIT_FOR_CONDITIONS = ['screen_changed', 'screen_stable', 'window_title'] as const;
export type WaitForCondition = (typeof WAIT_FOR_CONDITIONS)[number];
/** The longest one check waits, in milliseconds. */
export const WAIT_FOR_TIMEOUT_MAX_MS = 30_000;
/** How long `screen_stable` may ask the screen to stay unchanged, in milliseconds. */
export const WAIT_FOR_STABLE_MIN_MS = 100;
export const WAIT_FOR_STABLE_MAX_MS = 10_000;
/** The most text a `window_title` check matches, in UTF-8 bytes. */
export const WAIT_FOR_CONTAINS_MAX_BYTES = 256;
/** The largest coordinate an input action takes. */
const INPUT_MAX_COORDINATE = 10_000_000;

/**
 * A check inside a batch: wait until a condition holds, and stop the batch
 * there as a failure if it does not within `timeout_ms` (default 10000; `0`
 * checks once). Batches only: a single action cannot be one.
 *
 * - `screen_changed`: the screen, or `region`, differs from just before the
 *   previous action, so a change that action caused is seen however fast.
 * - `screen_stable`: unchanged for `stable_ms` (default 500).
 * - `window_title`: the focused window's title contains `contains`, ignoring
 *   case. Linux computers.
 */
export type InputWaitForAction = { type: 'wait_for'; timeout_ms?: number } & (
  | { until: 'screen_changed'; region?: ScreenshotRegion }
  | { until: 'screen_stable'; region?: ScreenshotRegion; stable_ms?: number }
  | { until: 'window_title'; contains: string }
);

/** One step of {@link Computer.inputBatch}: an OpenAI action or a check. */
export type InputBatchAction = OpenAIComputerAction | InputWaitForAction;

/** The fields each `wait_for` condition reads, beside `type`, `until` and `timeout_ms`. */
const WAIT_FOR_FIELDS: Readonly<Record<WaitForCondition, readonly string[]>> = {
  screen_changed: ['region'],
  screen_stable: ['region', 'stable_ms'],
  window_title: ['contains'],
};

/** A whole number from `min` to `max`, or a refusal naming the field. */
function wholeWithin(v: unknown, min: number, max: number, what: string): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw new ValidationError(`${what} must be a whole number from ${min} to ${max}`);
  }
  return v;
}

/** A `wait_for` step, checked as the platform checks one before anything runs. */
function waitForStep(action: Record<string, unknown>, at: string): Json {
  const until = action.until;
  if (!WAIT_FOR_CONDITIONS.includes(until as WaitForCondition)) {
    throw new ValidationError(`${at}.until must be one of ${WAIT_FOR_CONDITIONS.join(', ')}`);
  }
  const reads = WAIT_FOR_FIELDS[until as WaitForCondition];
  for (const key of Object.keys(action)) {
    if (
      !['type', 'until', 'timeout_ms'].includes(key) &&
      action[key] !== undefined &&
      !reads.includes(key)
    ) {
      throw new ValidationError(`${at}: wait_for ${String(until)} does not take ${key}`);
    }
  }
  const body: Json = { type: 'wait_for', until };
  if (action.timeout_ms !== undefined) {
    body.timeout_ms = wholeWithin(
      action.timeout_ms,
      0,
      WAIT_FOR_TIMEOUT_MAX_MS,
      `${at}.timeout_ms`,
    );
  }
  if (action.region !== undefined) {
    const region = action.region;
    if (!isRecord(region)) throw new ValidationError(`${at}.region must be {x, y, width, height}`);
    for (const key of Object.keys(region)) {
      if (!['x', 'y', 'width', 'height'].includes(key) && region[key] !== undefined) {
        throw new ValidationError(`${at}.region takes only x, y, width and height, not ${key}`);
      }
    }
    body.region = {
      x: wholeWithin(region.x, 0, INPUT_MAX_COORDINATE, `${at}.region.x`),
      y: wholeWithin(region.y, 0, INPUT_MAX_COORDINATE, `${at}.region.y`),
      width: wholeWithin(region.width, 1, INPUT_MAX_COORDINATE, `${at}.region.width`),
      height: wholeWithin(region.height, 1, INPUT_MAX_COORDINATE, `${at}.region.height`),
    };
  }
  if (action.stable_ms !== undefined) {
    body.stable_ms = wholeWithin(
      action.stable_ms,
      WAIT_FOR_STABLE_MIN_MS,
      WAIT_FOR_STABLE_MAX_MS,
      `${at}.stable_ms`,
    );
  }
  if (until === 'window_title') {
    const contains = action.contains;
    if (
      typeof contains !== 'string' ||
      !contains ||
      utf8Length(contains) > WAIT_FOR_CONTAINS_MAX_BYTES ||
      /\p{Surrogate}/u.test(contains)
    ) {
      throw new ValidationError(
        `${at}.contains must be text of 1 to ${WAIT_FOR_CONTAINS_MAX_BYTES} bytes of UTF-8`,
      );
    }
    body.contains = contains;
  }
  return body;
}

/** The fields each OpenAI action reads, beside `type`: the platform's own table. */
const OPENAI_FIELDS: Readonly<Record<string, readonly string[]>> = {
  click: ['x', 'y', 'button', 'keys'],
  double_click: ['x', 'y', 'keys'],
  move: ['x', 'y', 'keys'],
  drag: ['path', 'keys'],
  scroll: ['x', 'y', 'scroll_x', 'scroll_y', 'keys'],
  keypress: ['keys'],
  type: ['text'],
  wait: [],
  screenshot: [],
};
const OPENAI_BUTTONS: readonly string[] = ['left', 'right', 'wheel', 'back', 'forward'];

/**
 * The body of a batch: the actions as a JSON array, each checked before
 * anything is sent.
 *
 * Checked for SHAPE — a known `type`, the fields that type needs with the
 * right types, and no field it does not read — rather than for the platform's
 * budgets (typed characters, wheel notches, drag points and waits summed over
 * the batch), which it refuses itself before anything runs. A field the type
 * does not read is refused rather than dropped, as the platform refuses it, so
 * no part of a model's action silently disappears on the way. `keys: null` is
 * OpenAI's "no keys" and is left off the wire.
 */
export function inputBatchBody(actions: readonly InputBatchAction[]): Json[] {
  if (!Array.isArray(actions)) throw new ValidationError('actions must be an array');
  if (actions.length < 1 || actions.length > INPUT_BATCH_MAX) {
    throw new ValidationError(
      `a batch holds 1 to ${INPUT_BATCH_MAX} actions (got ${actions.length})`,
    );
  }
  return actions.map((action: unknown, i) => {
    const at = `actions[${i}]`;
    if (!isRecord(action)) throw new ValidationError(`${at} must be an object`);
    const type = action.type;
    if (type === 'wait_for') return waitForStep(action, at);
    const reads = typeof type === 'string' ? OPENAI_FIELDS[type] : undefined;
    if (typeof type !== 'string' || !Object.hasOwn(OPENAI_FIELDS, type) || !reads) {
      throw new ValidationError(
        `${at}.type must be one of ${[...Object.keys(OPENAI_FIELDS), 'wait_for'].join(', ')} (got ${JSON.stringify(type)})`,
      );
    }
    for (const key of Object.keys(action)) {
      if (key !== 'type' && action[key] !== undefined && !reads.includes(key)) {
        throw new ValidationError(`${at}: OpenAI ${type} does not take ${key}`);
      }
    }
    const body: Json = { type };
    if (reads.includes('x')) {
      body.x = finite(action.x as number, `${at}.x`);
      body.y = finite(action.y as number, `${at}.y`);
    }
    if (type === 'click') {
      if (typeof action.button !== 'string' || !OPENAI_BUTTONS.includes(action.button)) {
        throw new ValidationError(`${at}.button must be one of ${OPENAI_BUTTONS.join(', ')}`);
      }
      body.button = action.button;
    }
    if (type === 'drag') {
      const path = action.path;
      if (!Array.isArray(path) || path.length < 2) {
        throw new ValidationError(`${at}.path must be at least two {x, y} points`);
      }
      body.path = path.map((p: unknown, j) => {
        if (!isRecord(p)) throw new ValidationError(`${at}.path[${j}] must be an {x, y} point`);
        // Refused, not dropped, as the platform refuses it: a point's other
        // field would otherwise vanish from what the model asked for.
        for (const key of Object.keys(p)) {
          if (key !== 'x' && key !== 'y' && p[key] !== undefined) {
            throw new ValidationError(`${at}.path[${j}] takes only x and y, not ${key}`);
          }
        }
        return {
          x: finite(p.x as number, `${at}.path[${j}].x`),
          y: finite(p.y as number, `${at}.path[${j}].y`),
        };
      });
    }
    if (type === 'scroll') {
      body.scroll_x = finite(action.scroll_x as number, `${at}.scroll_x`);
      body.scroll_y = finite(action.scroll_y as number, `${at}.scroll_y`);
    }
    if (type === 'type') {
      if (typeof action.text !== 'string' || !action.text) {
        throw new ValidationError(`${at}.text must be a nonempty string`);
      }
      body.text = action.text;
    }
    if (reads.includes('keys')) {
      const keys = action.keys;
      if (type === 'keypress' || (keys !== undefined && keys !== null)) {
        if (!Array.isArray(keys) || keys.some((k) => typeof k !== 'string')) {
          throw new ValidationError(`${at}.keys must be an array of key names`);
        }
        if (type === 'keypress' && keys.length === 0) {
          throw new ValidationError(`${at}.keys must name at least one key`);
        }
        body.keys = [...keys];
      }
    }
    return body;
  });
}

export const pointerBody = (action: string, x: number, y: number): Json => ({
  action,
  x: coordinate(x, 'x'),
  y: coordinate(y, 'y'),
});

/**
 * Half a coordinate, refused rather than completed with a zero.
 *
 * A caller naming only `y` meant to name a point, and quietly filling `x` with
 * 0 sends the pointer to the edge of the screen while the call reports acting
 * where the pointer was. It succeeds, at the wrong place, and nothing says so.
 */
function wholePoint(x?: number, y?: number): void {
  if ((x === undefined) !== (y === undefined)) {
    throw new ValidationError('give both x and y, or neither — half a coordinate is not a point');
  }
  // For the same reason, one line down: a NaN coordinate is serialized as
  // `null` and read as 0, which is the same click at the corner of the screen
  // that half a point would have produced. And a fraction is a 400 from the
  // platform, which reads whole pixels only.
  coordinateIf(x, 'x');
  coordinateIf(y, 'y');
}

/**
 * A list of modifier names, refused when it is not a list.
 *
 * The guard on an options object reaching the `modifiers` slot. `click` takes
 * `(x, y, modifiers, opts)`, so a JavaScript caller writing the natural
 * `click(100, 200, { signal })` — every other input method on this surface
 * takes `CallOptions` last — bound the options object to `modifiers` instead.
 * Nothing then failed: `{ signal }.length` is `undefined`, so no `text` went on
 * the wire, the click was sent, and the only thing lost was the ability to
 * cancel it. A gesture that happens anyway is the shape of mistake nothing
 * reports (OPL-4215).
 *
 * Refused rather than peeled, for the reason `key()` gives about its own
 * trailing object: quietly accepting a second spelling is how two spellings
 * drift apart, and the message can name the one that works.
 */
function requireModifiers(v: unknown, what: string, spelling: string): void {
  if (!Array.isArray(v)) {
    throw new ValidationError(`${what} must be an array of key names — ${spelling}`);
  }
  for (const m of v) requireString(m, `${what} entry`);
}

/**
 * A click, optionally at a point and optionally with keys held down.
 *
 * No coordinate means "where the pointer already is", which is a real and
 * different request from clicking (0, 0) — the corner of the screen. So the
 * keys are omitted rather than sent as zeros; the platform carries that
 * distinction all the way down.
 */
export function clickBody(
  action: string,
  x?: number,
  y?: number,
  modifiers: readonly string[] = [],
  count?: number,
): Json {
  // The spelling is the CALLER'S, not this builder's. Five click methods reach
  // here and `scroll` reaches it too, where the advice a click needs is not
  // merely unhelpful but impossible: `scroll` takes its modifiers as a named
  // option, so the positional slot the click message describes does not exist.
  requireModifiers(
    modifiers,
    `${action}() modifiers`,
    `to pass CallOptions give the modifiers first — ${action}(x, y, [], { signal })`,
  );
  wholePoint(x, y);
  const body: Json = { action };
  if (x !== undefined && y !== undefined) {
    body.x = x;
    body.y = y;
  }
  if (modifiers.length) body.text = modifiers.join(MODIFIER_JOIN);
  if (count !== undefined) body.count = clickCount(action, count);
  return body;
}

/** The most presses one click action makes (`count`), as the platform bounds it. */
export const MAX_CLICK_COUNT = 10;

/**
 * A click's repeat count, refused client-side where the platform would refuse
 * it: only `left_click`, `right_click` and `middle_click` take one, and it is a
 * whole number from 1 to {@link MAX_CLICK_COUNT}.
 */
function clickCount(action: string, count: unknown): number {
  if (!['left_click', 'right_click', 'middle_click'].includes(action)) {
    throw new ValidationError(`${action} takes no count; it is a fixed number of clicks by name`);
  }
  if (
    typeof count !== 'number' ||
    !Number.isInteger(count) ||
    count < 1 ||
    count > MAX_CLICK_COUNT
  ) {
    throw new ValidationError(
      `count must be a whole number from 1 to ${MAX_CLICK_COUNT} (got ${String(count)})`,
    );
  }
  return count;
}

/**
 * A press, a move and a release — one gesture, not two clicks.
 *
 * The pointer passes through intermediate positions, which is what makes this a
 * drag: text selection, canvas tools and drag-and-drop all watch for the motion
 * between the ends.
 *
 * `start_coordinate` is omitted when the caller did not give one, which asks the
 * platform to drag from wherever the pointer is. It refuses that if nothing has
 * moved the pointer yet, rather than guessing at an origin.
 *
 * Half an origin is refused here rather than dropped: a drag naming only
 * `fromX` reads as a caller who meant to give a starting point, and silently
 * ignoring the half they gave produces a drag that succeeds while selecting a
 * different region — the worst shape a mistake can take, because nothing
 * reports it.
 */
export function dragBody(
  toX: number,
  toY: number,
  fromX?: number,
  fromY?: number,
  modifiers: readonly string[] = [],
): Json {
  requireModifiers(
    modifiers,
    'drag() modifiers',
    "they are an option — drag(toX, toY, from, { modifiers: ['shift'], signal })",
  );
  if ((fromX === undefined) !== (fromY === undefined)) {
    throw new ValidationError('give both fromX and fromY, or neither');
  }
  coordinateIf(fromX, 'fromX');
  coordinateIf(fromY, 'fromY');
  const body: Json = {
    action: 'left_click_drag',
    coordinate: [coordinate(toX, 'toX'), coordinate(toY, 'toY')],
  };
  if (fromX !== undefined && fromY !== undefined) body.start_coordinate = [fromX, fromY];
  // Held for the drag the way clickBody and scrollBody send them (OPL-5051).
  if (modifiers.length) body.text = modifiers.join(MODIFIER_JOIN);
  return body;
}

/** left_mouse_down / left_mouse_up, optionally moving first. */
export function buttonBody(action: string, x?: number, y?: number): Json {
  wholePoint(x, y);
  const body: Json = { action };
  if (x !== undefined && y !== undefined) {
    body.x = x;
    body.y = y;
  }
  return body;
}

export const SCROLL_DIRECTIONS = ['up', 'down', 'left', 'right'] as const;
export type ScrollDirection = (typeof SCROLL_DIRECTIONS)[number];

/** The most notches one `scroll` may carry. */
export const SCROLL_MAX_AMOUNT = 50;

/**
 * A wheel scroll, optionally at a point and optionally with keys held.
 *
 * `coordinate` and not the flat pair, and that is not a style choice. The
 * platform reads a flat `x: 0, y: 0` on a scroll as "no position" — it has to,
 * because that is what the Python SDK sent for every defaulted scroll before
 * the coordinate keys became optional — so a caller who genuinely means the
 * top-left corner cannot say so that way. `coordinate` has no such history,
 * which makes `scroll(0, 0)` mean the corner again.
 */
export function scrollBody(args: {
  direction: ScrollDirection;
  amount: number;
  x?: number;
  y?: number;
  modifiers?: readonly string[];
}): Json {
  if (!SCROLL_DIRECTIONS.includes(args.direction)) {
    throw new ValidationError(`direction must be one of ${SCROLL_DIRECTIONS.join(', ')}`);
  }
  requireModifiers(
    args.modifiers ?? [],
    'scroll() modifiers',
    "they are already an option here — scroll(x, y, { modifiers: ['shift'], signal })",
  );
  wholePoint(args.x, args.y);
  // A whole number of notches, 1 to 50. The platform reads 0 as "left out" and
  // scrolls its default of 3 instead, and more than 50 is a 400; a fraction is
  // not a notch count at all. Refused here rather than sent to mean something
  // else.
  const amount = finite(args.amount, 'amount');
  if (!Number.isInteger(amount) || amount < 1 || amount > SCROLL_MAX_AMOUNT) {
    throw new ValidationError(
      `amount must be a whole number of notches from 1 to ${SCROLL_MAX_AMOUNT} (got ${amount})`,
    );
  }
  const body: Json = { action: 'scroll', scroll_direction: args.direction, amount };
  if (args.x !== undefined && args.y !== undefined) body.coordinate = [args.x, args.y];
  if (args.modifiers?.length) body.text = args.modifiers.join(MODIFIER_JOIN);
  return body;
}

/** The most a single `type` may carry, in Unicode characters (code points). */
export const TYPE_MAX_CHARS = 400;
/** The most a single `paste` may carry, in UTF-8 bytes. */
export const PASTE_MAX_BYTES = 8192;

export const typeBody = (text: string): Json => {
  // Checked the way {@link clipboardBody} checks its own text, which is the
  // builder immediately beside this one: the two send a string to the same
  // guest and only one of them refused a non-string locally.
  const t = requireString(text, 'type() text');
  const chars = [...t].length;
  if (chars < 1 || chars > TYPE_MAX_CHARS) {
    throw new ValidationError(
      `type() text must be 1 to ${TYPE_MAX_CHARS} characters (got ${chars}); ` +
        'split longer text, or use paste() for fast insertion',
    );
  }
  return { action: 'type', text: t };
};

/** The two shortcuts a paste may send. `ctrl+shift+v` is for terminals that need it. */
export type PasteShortcut = 'ctrl+v' | 'ctrl+shift+v';

/**
 * The body for a `paste`: the text goes onto the desktop clipboard and the
 * shortcut is pressed. The shortcut is sent as `keys` — this SDK's one spelling
 * of a chord — and only when it is not the default.
 */
export function pasteBody(text: string, shortcut?: PasteShortcut): Json {
  const t = requireString(text, 'paste() text');
  const bytes = new TextEncoder().encode(t).length;
  if (bytes < 1 || bytes > PASTE_MAX_BYTES) {
    throw new ValidationError(
      `paste() text must be 1 to ${PASTE_MAX_BYTES} bytes of UTF-8 (got ${bytes})`,
    );
  }
  if (t.includes('\0')) throw new ValidationError('paste() text must not contain NUL');
  if (/\p{Surrogate}/u.test(t)) throw new ValidationError('paste() text must be valid UTF-8');
  const body: Json = { action: 'paste', text: t };
  if (shortcut === undefined || shortcut === 'ctrl+v') return body;
  if (shortcut !== 'ctrl+shift+v') {
    throw new ValidationError(
      `paste() shortcut must be 'ctrl+v' or 'ctrl+shift+v' (got ${String(shortcut)})`,
    );
  }
  body.keys = ['ctrl', 'shift', 'v'];
  return body;
}

/**
 * The chord itself, refused when it is not a list of key names.
 *
 * Two holes, both reached from JavaScript. A bare string is iterable, so
 * `holdKey('shift', 1)` spread into `['s','h','i','f','t']` — five keys held
 * down, none of them the one that was asked for, and no error anywhere. And an
 * empty entry copied straight through: `key(['ctrl', ''])` named a keystroke
 * that is not a key. Length was the only thing either builder checked
 * (OPL-4215).
 */
function requireKeys(keys: readonly string[], what: string): readonly string[] {
  if (!Array.isArray(keys)) {
    const bare = typeof (keys as unknown) === 'string';
    throw new ValidationError(
      `${what} takes an array of key names` +
        (bare ? ', not a bare string, which spreads into one key per character' : ''),
    );
  }
  if (!keys.length) throw new ValidationError(`${what} needs at least one key`);
  for (const k of keys) {
    if (!requireString(k, `${what} entry`).length) {
      throw new ValidationError(`${what} takes a key name in every position; one was empty`);
    }
  }
  return keys;
}

export function keyBody(keys: readonly string[]): Json {
  requireKeys(keys, 'key()');
  return { action: 'key', keys: [...keys] };
}

export function holdKeyBody(keys: readonly string[], seconds: number): Json {
  requireKeys(keys, 'holdKey()');
  finite(seconds, 'seconds');
  if (seconds <= 0) throw new ValidationError('seconds must be positive');
  // Same cap, and the same reason, as {@link waitBody}: a hold is a held HTTP
  // request crossing a reverse proxy. 100 seconds would not return, it would
  // fail — and the deadline computed from it would overflow Node's timer max
  // long before that and be refused as a timeout, which is the wrong name.
  if (seconds > 30) {
    throw new ValidationError(
      'the platform caps a held key at 30 seconds (10 on a macOS computer); call holdKey() again for longer',
    );
  }
  return { action: 'hold_key', keys: [...keys], duration: seconds };
}

/**
 * A pause inside the platform.
 *
 * Capped at 30 seconds by the platform, and asking for longer is refused rather
 * than truncated — a wait here is a held HTTP request crossing a reverse proxy,
 * and 100 seconds would not return, it would fail.
 */
export function waitBody(seconds: number): Json {
  // Before the range checks, which a NaN passes: both `<= 0` and `> 30` are
  // false for it, and the wait would go out as `duration: null` and be taken
  // for the platform's default.
  finite(seconds, 'seconds');
  if (seconds <= 0) throw new ValidationError('seconds must be positive');
  if (seconds > 30) {
    throw new ValidationError(
      'the platform caps a wait at 30 seconds; call wait() again for longer',
    );
  }
  return { action: 'wait', duration: seconds };
}

export const cursorBody = (): Json => ({ action: 'cursor_position' });

/**
 * `w` downscales, `fresh` skips the cache, and the two compose.
 *
 * A bare screenshot may be served from a cache up to 1.5 seconds old, which is
 * what makes N dashboard watchers cost one screendump — and what makes a drive
 * loop act on the screen as it was before its own last click. The model reads a
 * frame that predates the action, concludes the click missed, and clicks again;
 * that is how a dialog gets dismissed twice. So `fresh` is the flag to pass
 * whenever the image is feeding a decision rather than filling a thumbnail.
 *
 * A width alongside `fresh` asks for a downscaled image built from a capture
 * taken after the request arrived — a cheap thumbnail that is nonetheless
 * current, which is what a caller passing both means. The API honours the pair,
 * so this builder sends both: it used to refuse the combination, and refusing it
 * left the only way to get a live thumbnail unreachable through this SDK.
 * `fresh: false`, or omitting it, is how to ask for the last frame the API
 * already holds — and it is the only form a suspended computer answers, since a
 * fresh capture there is refused with a 409 whether or not a width came with it.
 *
 * `1` rather than `true` because the API accepts both spellings for this flag
 * and its own documentation names this one; every other flag on this surface is
 * a literal wire value too.
 *
 * `shape` carries the rest — `format`, `quality`, `region` and `scale` — and
 * is omitted from the query entirely when empty, so every call that predates
 * them builds the URL it always did. See {@link ScreenshotShape}.
 */
export function screenshotQuery(
  width?: number,
  fresh?: boolean,
  shape: ScreenshotShape = {},
  capture?: string,
): Query | undefined {
  const query: Query = {};
  if (width !== undefined) {
    // 0 is refused rather than read as "no width": truthiness would silently
    // convert screenshot(0) — the natural result of a miscomputed thumbnail
    // scale — into a request for the full-resolution PNG, a different and more
    // expensive call, with nothing saying so.
    //
    // A whole number, and a safe one, because the API parses `w` as an integer
    // and answers 400 for anything else. `320.5` is what a miscomputed scale
    // actually produces, and `1e21` serialises as `1e+21`, which is not a
    // number to the parser at all; both used to be refused here only when
    // `fresh` came with them, which is an accident of where the old
    // mutual-exclusion throw sat rather than a rule anybody chose.
    if (!Number.isSafeInteger(width) || width <= 0) {
      throw new ValidationError(`width must be a positive whole number: ${width}`);
    }
    query.w = width;
  }
  // Sent alongside a width rather than refused: the API builds the downscaled
  // image from a post-arrival capture when both are present, so `{ w: 320,
  // fresh: 1 }` is honoured and not a flag taken and ignored. The width is still
  // validated above, so `screenshotQuery(0, true)` is a width error either way.
  if (flag(fresh, 'fresh')) query.fresh = 1;
  if (capture !== undefined) query.capture = screenshotCapture(capture, query.fresh === 1);
  Object.assign(query, screenshotShape(width, shape));
  // Undefined rather than an empty object for the bare call, so the URL this
  // builds is byte-for-byte the one it built before `fresh` existed.
  return Object.keys(query).length ? query : undefined;
}

/**
 * A capture's name as the platform spells it in `X-GC-Capture`: sixteen
 * lowercase hex characters (platform OPL-5852).
 */
const CAPTURE_NAME = /^[0-9a-f]{16}$/;

/** Whether `v` is a capture name the platform could have sent. */
export const isCaptureName = (v: unknown): v is string =>
  typeof v === 'string' && CAPTURE_NAME.test(v);

/**
 * `capture`, checked as the platform checks it, so the mistake is named here
 * rather than a round trip later.
 *
 * Refused beside `fresh`, as the platform refuses the pair: a named capture is
 * one already taken, and `fresh` asks for one taken after the request arrived,
 * so the two cannot both be honoured.
 */
function screenshotCapture(capture: unknown, fresh: boolean): string {
  if (fresh) {
    throw new ValidationError(
      'give fresh or capture, not both: capture answers from a screenshot already taken, ' +
        'and fresh asks for a new one',
    );
  }
  if (!isCaptureName(capture)) {
    throw new ValidationError(
      `capture must be the name a screenshot reported (ScreenshotInfo.capture), not ${JSON.stringify(capture)}`,
    );
  }
  return capture;
}

/** The encodings a screenshot can be asked for. `jpg` is the API's other spelling of `jpeg`. */
export const SCREENSHOT_FORMATS = ['png', 'jpeg', 'jpg'] as const;
export type ScreenshotFormat = (typeof SCREENSHOT_FORMATS)[number];

/**
 * A rectangle of the screen, in the screen pixels `resolution` reports.
 *
 * Origin and size rather than two corners, because that is what a caller
 * cropping round something it found already holds — a window's geometry is
 * this shape.
 */
export type ScreenshotRegion = { x: number; y: number; width: number; height: number };

/**
 * What a screenshot can be shaped into besides a width: a crop, a scale and an
 * encoding, applied by the platform in that order to the same capture a bare
 * call would return (platform OPL-5051).
 */
export type ScreenshotShape = {
  /**
   * `png` or `jpeg` (`jpg` is the same). PNG by default, and JPEG by default
   * when a width is given.
   */
  format?: ScreenshotFormat;
  /** JPEG quality, 1 to 100; the platform uses 72 when it is not given. JPEG only. */
  quality?: number;
  /**
   * Crop to this rectangle of the screen, before any scaling. It has to lie
   * inside the screen: one that reaches past an edge is refused naming the
   * screen size, not clipped to a smaller picture than was asked for.
   */
  region?: ScreenshotRegion;
  /** Shrink by this factor, greater than 0 and at most 1. Not with a width. */
  scale?: number;
};

/**
 * The four shaping parameters, checked where the answer is knowable here.
 *
 * Only what is cheap and cannot be wrong: the shape of each value, `scale`
 * beside a width, and `quality` on a picture that will be a PNG. Whether a
 * region fits the screen is the platform's to say, since it is the one that
 * knows the screen — and it says so with the size in the message.
 *
 * `quality` with a PNG is refused because the platform refuses it (a 400),
 * and it is decidable from the arguments alone: the answer is a PNG when
 * `format` says `png`, or when it says nothing and no width was given.
 */
function screenshotShape(width: number | undefined, shape: ScreenshotShape): Query {
  if (!isRecord(shape)) {
    throw new ValidationError('screenshot options must be an object');
  }
  const { format, quality, region, scale } = shape;
  const query: Query = {};
  if (format !== undefined) {
    if (!(SCREENSHOT_FORMATS as readonly unknown[]).includes(format)) {
      throw new ValidationError(
        `format must be one of ${SCREENSHOT_FORMATS.join(', ')} (got ${String(format)})`,
      );
    }
    query.format = format;
  }
  if (scale !== undefined) {
    // The same question as a width, answered twice. The platform refuses the
    // pair rather than picking one, and so does this.
    if (width !== undefined) {
      throw new ValidationError(
        'give a width or a scale, not both: each sets the size of the picture',
      );
    }
    if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0 || scale > 1) {
      throw new ValidationError(
        `scale must be a number greater than 0 and at most 1 (got ${String(scale)}); ` +
          'a screenshot is only ever made smaller',
      );
    }
    query.scale = scale;
  }
  if (region !== undefined) query.region = screenshotRegion(region);
  if (quality !== undefined) {
    if (!Number.isInteger(quality) || quality < 1 || quality > 100) {
      throw new ValidationError(`quality must be a whole number from 1 to 100 (got ${quality})`);
    }
    const png = format === 'png' || (format === undefined && width === undefined);
    if (png) {
      throw new ValidationError(
        "quality applies to a JPEG only; pass format: 'jpeg' with it" +
          (format === 'png' ? ' in place of png' : ''),
      );
    }
    query.quality = quality;
  }
  return query;
}

/** A region as the wire spells it, `x,y,width,height`, each a whole number. */
function screenshotRegion(region: ScreenshotRegion): string {
  if (!isRecord(region)) {
    throw new ValidationError('region must be an object with x, y, width and height');
  }
  const parts = (['x', 'y', 'width', 'height'] as const).map((k) => {
    const v = region[k];
    // Whole, and the size at least 1: the platform reads `region` with an
    // integer parser, and a fraction — the natural result of dividing a
    // coordinate by a scale — would be a 400 that could have been named here.
    const min = k === 'width' || k === 'height' ? 1 : 0;
    if (!Number.isSafeInteger(v) || v < min) {
      throw new ValidationError(
        `region.${k} must be a whole number of at least ${min} (got ${String(v)})`,
      );
    }
    return v;
  });
  return parts.join(',');
}

/**
 * The query that pulls the power instead of asking the guest to shut down.
 *
 * `'true'` and not the boolean, which is not a style choice: the daemon reads
 * this with `Query().Get("force") == "true"`, so anything else — `1`, `yes`,
 * `TRUE` — is a graceful stop that reports success while the guest is still
 * being asked politely, which is the failure a caller reaching for `force`
 * already tried once.
 *
 * And validated rather than read for truthiness, like every flag here, for the
 * other half of the same reason: `force` pulls the power rather than asking the
 * guest to come down, so a `"false"` taken as true is an ungraceful stop of a
 * machine whose caller explicitly asked for the graceful one.
 */
export const stopQuery = (force?: boolean): Query =>
  flag(force, 'force') ? { force: 'true' } : {};

/** Only literal `true` is documented; false and omission use normal start behavior. */
export const startQuery = (resumeOnly?: boolean): Query =>
  flag(resumeOnly, 'resumeOnly') ? { resume_only: 'true' } : {};

// --- usage ----------------------------------------------------------------

/**
 * An RFC 3339 timestamp WITH a time zone, which is the only kind the platform
 * takes.
 *
 * A `Date` is the shape to prefer and the reason this accepts one at all:
 * `toISOString()` is UTC by construction, so the whole class of mistake below
 * cannot be made. A string is accepted for the caller who already has one —
 * out of a config file, or off a previous response — and is checked here
 * because the mistake is knowable without a round trip.
 *
 * The mistake being: `2026-08-01T00:00:00` has no zone. The platform refuses it
 * rather than guessing, because the zone it would have to assume is the
 * server's and not yours — and a window silently shifted by a few hours is the
 * worst possible failure on the one call whose output somebody reconciles
 * across periods. A local-looking string is refused here so that the reason
 * arrives with the argument that caused it rather than as a 400 from a route.
 */
const RFC3339 = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/;

function usageStamp(v: Date | string, what: string): string {
  if (v instanceof Date) {
    if (!Number.isFinite(v.getTime())) throw new ValidationError(`${what} is an Invalid Date`);
    return v.toISOString();
  }
  if (!RFC3339.test(v)) {
    throw new ValidationError(
      `${what} must be an RFC 3339 timestamp with a time zone, e.g. 2026-08-01T00:00:00Z ` +
        `(or pass a Date): ${JSON.stringify(v)}`,
    );
  }
  return v;
}

/**
 * The window to ask about, or nothing for the account's current billing period.
 *
 * Undefined rather than an empty object when neither bound is given, so the
 * default call builds a bare URL — and, more to the point, so that "I did not
 * name a window" and "I named an empty one" cannot look the same on the wire.
 */
export function usageQuery(from?: Date | string, to?: Date | string): Query | undefined {
  const query: Query = {};
  if (from !== undefined) query.from = usageStamp(from, 'from');
  if (to !== undefined) query.to = usageStamp(to, 'to');
  return Object.keys(query).length ? query : undefined;
}

// --- credits --------------------------------------------------------------

/** The most ledger entries one credits page holds; the platform's default is 50. */
export const CREDITS_PAGE_MAX = 100;

/** Which page of the credit ledger to read. */
export type CreditsArgs = {
  /** Entries older than this id: the `nextBefore` of the page before. Omit for the newest. */
  before?: number;
  /** Entries per page, 1 to 100. The platform's default is 50. */
  limit?: number;
};

/**
 * The page to ask for, refused here rather than by a 400: the platform refuses
 * anything but one positive integer `before` and one `limit` up to 100, and the
 * mistake is knowable without the round trip. Undefined when neither is given,
 * as {@link usageQuery} is, so the default read builds a bare URL.
 */
export function creditsQuery(args: CreditsArgs = {}): Query | undefined {
  if (!isRecord(args)) throw new ValidationError(`options must be an object (got ${typeof args})`);
  const q: Query = {};
  if (args.before !== undefined) {
    if (!Number.isSafeInteger(args.before) || args.before < 1) {
      throw new ValidationError(
        `before must be a positive whole number, the nextBefore of the page before (got ${String(args.before)})`,
      );
    }
    q.before = args.before;
  }
  if (args.limit !== undefined) {
    if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > CREDITS_PAGE_MAX) {
      throw new ValidationError(
        `limit must be a whole number from 1 to ${CREDITS_PAGE_MAX} (got ${String(args.limit)})`,
      );
    }
    q.limit = args.limit;
  }
  return Object.keys(q).length ? q : undefined;
}

// --- audit log ------------------------------------------------------------

/** The most entries one audit log page holds; the platform's default is 50. */
export const AUDIT_LOG_PAGE_MAX = 200;

/** The export formats the platform writes: CSV (its default) or JSON Lines. */
export const AUDIT_LOG_EXPORT_FORMATS = ['csv', 'jsonl'] as const;
export type AuditLogExportFormat = (typeof AUDIT_LOG_EXPORT_FORMATS)[number];

/** Which audit log entries to read. Every filter is optional and they combine. */
export type AuditLogFilters = {
  /** Only entries at or after this time: a `Date`, an RFC 3339 timestamp with a zone, or a `YYYY-MM-DD` date. */
  from?: Date | string;
  /** Only entries before this time, in the same forms as `from`. */
  to?: Date | string;
  /** Who acted: a user id, an email address, an API key id, or a staff member's `op_…` label. */
  actor?: string;
  /** An exact action such as `computer.start`, or a prefix ending in `.*` such as `computer.*`. */
  action?: string;
  /** An exact target, for example a computer id. */
  target?: string;
  /**
   * Where to carry on from: the `nextCursor` of the previous page (or export).
   * A cursor belongs to the filters it was returned with; send the same ones.
   */
  cursor?: string;
};

/** One page of the audit log. */
export type AuditLogListArgs = AuditLogFilters & {
  /** Entries per page, 1 to {@link AUDIT_LOG_PAGE_MAX}. The platform's default is 50. */
  limit?: number;
};

/** One export of the audit log. */
export type AuditLogExportArgs = AuditLogFilters & {
  /** `csv` (the platform's default) or `jsonl`, one entry as JSON per line. */
  format?: AuditLogExportFormat;
};

const AUDIT_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** A bound of the audit window: what {@link usageStamp} takes, or a calendar date. */
function auditStamp(v: unknown, what: string): string {
  if (typeof v === 'string' && AUDIT_DATE.test(v) && Number.isFinite(Date.parse(v))) return v;
  if (!(v instanceof Date) && typeof v !== 'string') {
    throw new ValidationError(`${what} must be a Date or a string (got ${typeof v})`);
  }
  return usageStamp(v, what);
}

/** `actor`, `action` and `target`: 1 to 254 printable characters, as the platform takes them. */
function auditFilter(v: unknown, what: string): string {
  const s = requireString(v, what);
  // Counted in UTF-16 code units, which is how the platform counts them too.
  const control = [...s].some((ch) => {
    const code = ch.charCodeAt(0);
    return code < 0x20 || code === 0x7f;
  });
  if (!s || s.length > 254 || control) {
    throw new ValidationError(`${what} must be 1 to 254 printable characters`);
  }
  return s;
}

/**
 * The query for `GET account/audit` or its export, refused here rather than by
 * a 400 where the mistake is knowable without the round trip. Undefined when
 * nothing is given, so the default read builds a bare URL.
 */
export function auditLogQuery(
  args: AuditLogListArgs | AuditLogExportArgs = {},
  exporting = false,
): Query | undefined {
  if (!isRecord(args)) throw new ValidationError(`options must be an object (got ${typeof args})`);
  const a = args as Record<string, unknown>;
  const q: Query = {};
  if (a.from !== undefined) q.from = auditStamp(a.from, 'from');
  if (a.to !== undefined) q.to = auditStamp(a.to, 'to');
  for (const key of ['actor', 'action', 'target'] as const) {
    if (a[key] !== undefined) q[key] = auditFilter(a[key], key);
  }
  if (a.cursor !== undefined) {
    const c = requireString(a.cursor, 'cursor');
    if (!c)
      throw new ValidationError('cursor must be the nextCursor of the page before, not empty');
    q.cursor = c;
  }
  if (exporting) {
    if (a.limit !== undefined) {
      throw new ValidationError(
        'an export takes no limit: it answers up to 10,000 entries and a nextCursor for the rest',
      );
    }
    if (a.format !== undefined) {
      if (!(AUDIT_LOG_EXPORT_FORMATS as readonly unknown[]).includes(a.format)) {
        throw new ValidationError(`format must be csv or jsonl (got ${JSON.stringify(a.format)})`);
      }
      q.format = a.format as string;
    }
  } else {
    if (a.format !== undefined) {
      throw new ValidationError('format is for an export; a page is always JSON');
    }
    if (a.limit !== undefined) {
      if (
        !Number.isInteger(a.limit) ||
        (a.limit as number) < 1 ||
        (a.limit as number) > AUDIT_LOG_PAGE_MAX
      ) {
        throw new ValidationError(
          `limit must be a whole number from 1 to ${AUDIT_LOG_PAGE_MAX} (got ${String(a.limit)})`,
        );
      }
      q.limit = a.limit as number;
    }
  }
  return Object.keys(q).length ? q : undefined;
}

// --- windows --------------------------------------------------------------

export const WINDOW_ACTIONS = [
  'focus',
  'raise',
  'minimize',
  'maximize',
  'unmaximize',
  'close',
  'move',
  'resize',
] as const;
export type WindowAction = (typeof WINDOW_ACTIONS)[number];

/**
 * Every key {@link windowBody} will put on the wire.
 *
 * Named as a list rather than picked field by field because the builder spreads
 * its argument, so an unnamed key is a key the platform is asked to read. The
 * refusal that uses this also catches the one way an unnamed key arrives in
 * practice — a `CallOptions` bound to the `geometry` parameter — and can name
 * the spelling that works.
 */
const WINDOW_BODY_KEYS: readonly string[] = ['action', 'x', 'y', 'width', 'height'];

/**
 * The range a window's position and size take: X11's signed 16-bit
 * coordinates, as the platform bounds a move and a resize. A position runs
 * down to -32768; a size starts at 1.
 */
export const WINDOW_GEOMETRY_MAX = 32767;
export const WINDOW_POSITION_MIN = -32768;

export function windowBody(args: {
  action: WindowAction;
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}): Json {
  if (!WINDOW_ACTIONS.includes(args.action)) {
    throw new ValidationError(`action must be one of ${WINDOW_ACTIONS.join(', ')}`);
  }
  // Every key named, because the return spreads `args` onto the body. A
  // JavaScript `windowAction(id, 'close', { signal })` binds the options object
  // to the `geometry` parameter, and an unnamed key went to the platform as
  // part of the request while the signal it carried was dropped — a close that
  // could not be cancelled and said nothing about it (OPL-4215).
  for (const [key, value] of Object.entries(args)) {
    // An `undefined` value is not a key on the wire — the return below drops it
    // — so refusing one would refuse a correct request. A JavaScript caller
    // spreading a partially-filled geometry object is the same population this
    // guard is for, and it must not be the one it turns away.
    if (value !== undefined && !WINDOW_BODY_KEYS.includes(key)) {
      throw new ValidationError(
        `windowAction() geometry takes only ${WINDOW_BODY_KEYS.slice(1).join(', ')} (got ` +
          `${JSON.stringify(key)}); to pass CallOptions give the geometry first — ` +
          'windowAction(id, action, {}, { signal })',
      );
    }
  }
  // x and y may be negative, because that is ordinary: a second monitor left
  // of the primary puts its windows at a negative origin, and refusing that
  // would refuse a correct move. They are whole pixels, as the platform reads
  // them, inside the signed 16-bit range a window position has. A size cannot
  // be negative, or zero, or a fraction — a window 0 pixels wide is not a
  // window — and is bounded by the same range (OPL-5973).
  coordinateIf(args.x, 'x');
  coordinateIf(args.y, 'y');
  positiveIntIf(args.width, 'width');
  positiveIntIf(args.height, 'height');
  for (const key of ['x', 'y'] as const) {
    const v = args[key];
    if (v !== undefined && (v < WINDOW_POSITION_MIN || v > WINDOW_GEOMETRY_MAX)) {
      throw new ValidationError(
        `${key} must be from ${WINDOW_POSITION_MIN} to ${WINDOW_GEOMETRY_MAX} (got ${v})`,
      );
    }
  }
  for (const key of ['width', 'height'] as const) {
    const v = args[key];
    if (v !== undefined && v > WINDOW_GEOMETRY_MAX) {
      throw new ValidationError(`${key} must be from 1 to ${WINDOW_GEOMETRY_MAX} (got ${v})`);
    }
  }
  return omitUndefined({ ...args });
}

// --- snapshots ------------------------------------------------------------

/**
 * Build a capture payload.
 *
 * `memory` is always sent, because false is a real request — a disk-only
 * capture — and not the absence of one. `name` is omitted when unset, which is
 * what asks the platform to generate one; sent empty it would be a name, and
 * the platform would take the caller at their word.
 *
 * An all-whitespace name is refused for the reason {@link updateBody} refuses
 * one: it can only come from a caller building the name out of something that
 * turned out to be empty, and a snapshot called `"  "` is not what they meant.
 *
 * `memory` captures live RAM as well as disk, which is a slower snapshot and a
 * much larger one. Taken raw and validated here rather than `Boolean(...)`d at
 * the call site: that coercion was the flag's whole check, and it read
 * `"false"` as yes.
 */
export function snapshotBody(memory: boolean | undefined, name?: string): Json {
  if (name !== undefined && !requireString(name, 'name').trim())
    throw new ValidationError('name must not be empty');
  return omitUndefined({ memory: flag(memory, 'memory') ?? false, name });
}

export function scheduleBody(args: {
  enabled: boolean;
  hour?: number;
  minute?: number;
  tz?: string;
}): Json {
  const { enabled, hour = 4, minute = 0, tz = 'UTC' } = args;
  // Through {@link requireString} like every other string this file sends. It
  // was the one field in this builder taken as given — `hour` and `minute` are
  // range-checked either side of it — so a JavaScript caller's object or number
  // was JSON-encoded onto the schedule rather than refused here, which is what
  // this file is for.
  requireString(tz, 'tz');
  // Through {@link flag} like every other boolean this file sends. Without it a
  // JavaScript caller's `"false"` — or a `new Boolean(false)`, which is an
  // object and therefore truthy — went on the wire verbatim and switched the
  // schedule ON while reading as though it had been turned off.
  const on = flag(enabled, 'enabled');
  if (on === undefined) {
    throw new ValidationError('enabled must be a boolean (got undefined)');
  }
  if (!Number.isInteger(hour) || hour < 0 || hour > 23)
    throw new ValidationError('hour must be 0-23');
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new ValidationError('minute must be 0-59');
  }
  return { enabled: on, hour, minute, tz };
}

/**
 * The query that destroys a computer's snapshots along with it.
 *
 * `expect` is the fingerprint from `computer.holdings()`, and the purge is
 * refused unless it still names the same set — so a capture that finished after
 * the caller looked cannot be swept up in a decision that was never about it.
 * The platform makes it optional, for callers that could not read the holdings.
 * This SDK can read them, so here it is required, and the refusal names the
 * method that produces one.
 *
 * Deliberately NOT fetched on the caller's behalf, which is the tempting
 * shortcut and the wrong one: a fingerprint read a millisecond before the
 * delete binds the purge to whatever the set is now, not to what anybody agreed
 * to — which is precisely the race the interlock exists for.
 */
export function deleteQuery(opts: { deleteSnapshots?: boolean; expect?: string }): Query {
  // The worst instance of the coercion class on this surface, and the reason
  // the sweep that missed it was not thorough enough: `deleteSnapshots:
  // "false"` is falsy to nobody and truthy to `!`, so a caller who wrote the
  // word FALSE — and who has a fingerprint to hand, because they pass one
  // every time — destroyed every snapshot the computer had. There is no
  // undoing that (adversarial review, second pass, OPL-3835).
  if (!flag(opts.deleteSnapshots, 'deleteSnapshots')) return {};
  if (!opts.expect) {
    throw new ValidationError(
      'refusing to purge snapshots without a fingerprint: call holdings() on this computer, ' +
        'check the count and size are what you meant to destroy, and pass its fingerprint as ' +
        '`expect`. Nothing has been deleted.',
    );
  }
  return { snapshots: 'delete', expect: opts.expect };
}

// --- agent ----------------------------------------------------------------

/**
 * The platform's ceiling on an agent run's step count, mirrored.
 *
 * Not the usual reason for a mirror: `max_steps` is one small integer in a
 * body that is going anyway, so refusing it here saves no bytes. It is here
 * because the Python SDK and the MCP server both refuse it before the call,
 * and a caller who learns the rule from one client should find the others
 * keep it (OPL-4862).
 */
export const MAX_AGENT_STEPS = LIMITS['agent.maxSteps'];
/** Background runs have a larger action cap than foreground runs. */
export const MAX_BACKGROUND_AGENT_STEPS = LIMITS['agent.maxBackgroundSteps'];

/**
 * The range a funded run's `max_cost_usd` may take, in USD, as the platform's
 * reference states it. Refused here for the reason `maxSteps` is: the other
 * clients refuse it before the call too.
 */
export const MIN_AGENT_COST_USD = 0.25;
export const MAX_AGENT_COST_USD = 20;

/**
 * The conversation so far, as the platform takes it: each turn a `user` or
 * `assistant` role and its text, and nothing else. Copied field by field, so a
 * turn carrying anything more (an id, a timestamp, a tool call) sends only
 * what the platform reads.
 */
function agentMessages(v: unknown): AgentHistoryMessage[] {
  const shape = 'a list of { role: "user" | "assistant", content: string }';
  if (!Array.isArray(v)) {
    throw new ValidationError(`messages must be ${shape} (got ${v === null ? 'null' : typeof v})`);
  }
  return v.map((m, i) => {
    if (!isRecord(m)) {
      throw new ValidationError(`messages[${i}] must be an object with a role and content`);
    }
    // Each read once, for the reason agentBody reads its own fields once.
    const { role, content } = m;
    // Compared, never quoted: a role that is not a string is named by its type,
    // and quoting one with `JSON.stringify` throws on a BigInt.
    if (role !== 'user' && role !== 'assistant') {
      throw new ValidationError(
        `messages[${i}].role must be "user" or "assistant"` +
          (typeof role === 'string' ? '' : ` (got ${role === null ? 'null' : typeof role})`),
      );
    }
    if (typeof content !== 'string') {
      throw new ValidationError(
        `messages[${i}].content must be a string (got ${content === null ? 'null' : typeof content})`,
      );
    }
    return { role, content };
  });
}

/** What the agent body is built from: the run's own arguments, without the key and the signal. */
export type AgentBodyArgs = {
  prompt: string;
  maxSteps?: number;
  maxCostUsd?: number;
  system?: string;
  model?: string;
  provider?: 'anthropic' | 'openai';
  threadId?: string;
  store?: boolean;
  messages?: readonly AgentHistoryMessage[];
  stream?: boolean;
};

/**
 * The body of `POST computers/:id/agent`, and with `background` of
 * `POST computers/:id/agent/runs`.
 *
 * EVERY FIELD IS READ BY NAME, ONCE, off the caller's own object — never
 * copied with a spread first. A spread copies only own enumerable properties,
 * so an options object whose fields are getters on its class (a config object,
 * a settings model) lost them on the way here: `store: false` and `maxSteps`
 * went unsent, and the platform kept the conversation and ran to its default
 * step cap. Reading each once also means a getter cannot answer one value to
 * the check and another to the body.
 *
 * `opts.stream` is what the caller's method decides, and wins over a `stream`
 * on `args`. A background run sends none, whatever `args` says, since the
 * platform refuses it there, and refuses `store: false` the way the platform
 * does: a background run is kept so it can be read back.
 *
 * The thread fields (OPL-6083) are refused here on the platform's own rules,
 * each of which it answers with a 400: `threadId` must be a string, `store` a
 * boolean, `messages` a list of user and assistant turns; `store: false`
 * cannot continue a thread, since it keeps nothing; and `messages` cannot be
 * sent with `threadId`, since a thread already holds its conversation. An
 * empty `messages` list says nothing, and goes with a `threadId` as the
 * platform lets it. A thread id is otherwise left to the platform, which
 * answers one it cannot find with a 404, except an empty one or one with space
 * around it: no thread is called that, and a variable that was set but empty
 * is a mistake to name rather than a thread to look up.
 */
export function agentBody(
  args: AgentBodyArgs,
  opts: { stream?: boolean; background?: boolean } = {},
): Json {
  if (!isRecord(args)) throw new ValidationError(`options must be an object (got ${typeof args})`);
  const {
    prompt,
    maxSteps,
    maxCostUsd,
    system,
    model,
    provider,
    threadId,
    store: storeArg,
    messages: sentMessages,
    stream: streamArg,
  } = args;
  if (!requireString(prompt, 'prompt').trim()) {
    throw new ValidationError('prompt must not be empty');
  }
  // The other two strings on this body, checked for the reason `prompt` is.
  // They are not trimmed, so a non-string does not throw here — it passes
  // through `omitUndefined` into `JSON.stringify` and reaches the platform as
  // a JSON object where a prompt was meant. A 400 naming a field the caller
  // did not knowingly send is a worse answer than a refusal naming the
  // argument they did (OPL-4215, leftover on this builder).
  if (provider !== undefined && provider !== 'anthropic' && provider !== 'openai')
    throw new ValidationError('provider must be anthropic or openai');
  if (system !== undefined) requireString(system, 'system');
  if (model !== undefined) requireString(model, 'model');
  if (maxSteps !== undefined && (!Number.isInteger(maxSteps) || maxSteps < 1)) {
    throw new ValidationError(`maxSteps must be a positive integer (got ${maxSteps})`);
  }
  const stepLimit = opts.background ? MAX_BACKGROUND_AGENT_STEPS : MAX_AGENT_STEPS;
  if (maxSteps !== undefined && maxSteps > stepLimit) {
    throw new ValidationError(`maxSteps is ${maxSteps}; the platform accepts at most ${stepLimit}`);
  }
  if (
    maxCostUsd !== undefined &&
    (typeof maxCostUsd !== 'number' ||
      !Number.isFinite(maxCostUsd) ||
      maxCostUsd < MIN_AGENT_COST_USD ||
      maxCostUsd > MAX_AGENT_COST_USD)
  ) {
    throw new ValidationError(
      `maxCostUsd must be a number from ${MIN_AGENT_COST_USD} to ${MAX_AGENT_COST_USD} (got ${String(maxCostUsd)})`,
    );
  }
  if (threadId !== undefined) {
    const id = requireString(threadId, 'threadId');
    if (!id || id !== id.trim()) {
      throw new ValidationError(
        'threadId must be a thread id (thr_ and 24 hex characters), not empty and with no spaces around it',
      );
    }
  }
  const store = flag(storeArg, 'store');
  if (opts.background && store === false) {
    throw new ValidationError(
      'a background run is always kept, so it can be read back: store: false is refused; ' +
        'use agent() for a run that keeps nothing',
    );
  }
  const messages = sentMessages === undefined ? undefined : agentMessages(sentMessages);
  if (store === false && threadId !== undefined) {
    throw new ValidationError(
      'store: false keeps nothing, so it cannot continue a thread: leave out threadId or store',
    );
  }
  if (messages?.length && threadId !== undefined) {
    throw new ValidationError(
      'send messages or threadId, not both: a thread already holds its conversation',
    );
  }
  return omitUndefined({
    prompt,
    max_steps: maxSteps,
    max_cost_usd: maxCostUsd,
    system,
    model,
    provider,
    thread_id: threadId,
    store,
    messages,
    stream: opts.background ? undefined : (opts.stream ?? streamArg),
  });
}

// --- webhooks -------------------------------------------------------------

/**
 * What a subscription is created with.
 *
 * The filters are the platform's, in the platform's spelling: `events` is a
 * list of event types and `computers` a list of computer ids, and EMPTY OR
 * OMITTED MEANS EVERY ONE. The vocabulary is the socket's less `file.changed`
 * — a subscription has no tree to nominate — and an unknown type is a 400
 * that lists the ones there are, so it is left to the platform rather than
 * pinned here, where the list would go stale the first time it grew.
 */
export type WebhookCreateArgs = {
  /**
   * Where deliveries are POSTed. `https://` only, with no username or password
   * in it, resolving to a public address — a private, loopback or link-local
   * answer is refused, and so is a literal one. Any port.
   */
  url: string;
  /** Free text for your listing, up to 200 characters. */
  description?: string;
  /** Event types to deliver. Omit for every type. */
  events?: readonly string[];
  /** Computer ids to deliver for, up to 64. Omit for every computer in scope. */
  computers?: readonly string[];
  /** Start it disabled with `false`, to enable later. The platform defaults to `true`. */
  enabled?: boolean;
};

/**
 * What a PATCH may change. Every field optional and an omitted one left alone,
 * so a `url` alone is a redirect and an `enabled` alone is a switch.
 */
export type WebhookUpdateArgs = Partial<WebhookCreateArgs>;

/**
 * A delivery URL, refused for what the platform would refuse it for and this
 * SDK can see without a round trip: not a URL, not `https:`, or carrying a
 * username or password.
 *
 * The address check — that the hostname resolves somewhere public — is the
 * platform's, because the platform is what resolves it: an answer this SDK
 * got from the caller's resolver says nothing about the one the sender uses.
 *
 * Userinfo is refused rather than stripped for the reason the design gives:
 * the signature is the authentication, and a URL that carries a credential is
 * a caller expecting one to be sent, which it never will be.
 */
function webhookUrl(url: unknown): string {
  const text = requireString(url, 'url');
  // Counted as the platform counts it: the string as sent, before parsing.
  if (text.length > WEBHOOK_URL_MAX) {
    throw new ValidationError(
      `url is ${text.length} characters; the platform accepts at most ${WEBHOOK_URL_MAX}`,
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw new ValidationError(`url must be an absolute https:// URL (got ${JSON.stringify(text)})`);
  }
  if (parsed.protocol !== 'https:') {
    throw new ValidationError(`url must be https://, not ${parsed.protocol}//`);
  }
  if (parsed.username || parsed.password) {
    throw new ValidationError(
      'url must not carry a username or password: deliveries are authenticated by their signature',
    );
  }
  return text;
}

/**
 * One of the two id lists, refused when it is not a list of non-empty strings.
 *
 * The PLATFORM's spelling of "every one" is an empty list, and the platform
 * treats an omitted key the same way, so `[]` is passed through as itself
 * rather than dropped: on a PATCH the two differ — omitted leaves the filter
 * alone and `[]` clears it — and a builder that turned one into the other
 * would make a filter impossible to clear.
 */
function idList(v: unknown, what: string): string[] {
  if (!Array.isArray(v)) {
    throw new ValidationError(
      `${what} must be an array of strings, not ${v === null ? 'null' : typeof v}`,
    );
  }
  return v.map((item, i) => {
    if (typeof item !== 'string' || !item.trim()) {
      throw new ValidationError(`${what}[${i}] must be a non-empty string`);
    }
    return item;
  });
}

/** The most characters a subscription's description may hold — the platform's DESCRIPTION_MAX. */
export const WEBHOOK_DESCRIPTION_MAX = LIMITS['webhook.descriptionMaxChars'];
/** The longest delivery URL the platform takes, in characters as sent. */
export const WEBHOOK_URL_MAX = LIMITS['webhook.urlMaxChars'];
/**
 * The most computer ids one subscription may name — the platform's
 * COMPUTERS_MAX. A bound, not a design number: past it, filter at the receiver.
 */
export const WEBHOOK_COMPUTERS_MAX = LIMITS['webhook.computersMax'];

/**
 * The optional fields the create and the update share, validated once.
 *
 * The two caps are the platform's own, measured the way it measures them —
 * `.length` on the string and on the list as given, before it de-duplicates —
 * so a body refused here is one it would have refused, and one it would accept
 * is never refused here. Knowable without the round trip, and named for the
 * argument rather than as a 400 three tiers away.
 */
function webhookFields(args: WebhookUpdateArgs): Json {
  if (args.description !== undefined) {
    if (requireString(args.description, 'description').length > WEBHOOK_DESCRIPTION_MAX) {
      throw new ValidationError(
        `description is at most ${WEBHOOK_DESCRIPTION_MAX} characters (got ${args.description.length})`,
      );
    }
  }
  const computers = args.computers === undefined ? undefined : idList(args.computers, 'computers');
  if (computers !== undefined && computers.length > WEBHOOK_COMPUTERS_MAX) {
    throw new ValidationError(
      `computers names at most ${WEBHOOK_COMPUTERS_MAX} computers (got ${computers.length}); filter at the receiver instead`,
    );
  }
  return omitUndefined({
    url: args.url === undefined ? undefined : webhookUrl(args.url),
    description: args.description,
    events: args.events === undefined ? undefined : idList(args.events, 'events'),
    computers,
    enabled: flag(args.enabled, 'enabled'),
  });
}

/** The body for `POST webhooks`. `url` is the one field it cannot do without. */
export function webhookCreateBody(args: WebhookCreateArgs): Json {
  if (!isRecord(args)) {
    throw new ValidationError(
      `webhook arguments must be an object with a url (got ${typeof args})`,
    );
  }
  if (args.url === undefined) throw new ValidationError('url is required');
  return webhookFields(args);
}

/**
 * The body for `PATCH webhooks/:id`.
 *
 * An empty patch is refused here, the way {@link updateBody} refuses one: it
 * can only mean the caller built the arguments from something that turned out
 * to be empty, and the platform's answer is a 400 that reads as malformed.
 */
export function webhookUpdateBody(args: WebhookUpdateArgs): Json {
  if (!isRecord(args)) {
    throw new ValidationError(`webhook arguments must be an object (got ${typeof args})`);
  }
  const body = webhookFields(args);
  if (!Object.keys(body).length) {
    throw new ValidationError(
      'nothing to update: give at least one of url, description, events, computers, enabled',
    );
  }
  return body;
}

/** The most one page of `GET webhooks/:id/deliveries` holds, and its default. */
export const WEBHOOK_DELIVERIES_PAGE_MAX = 100;

/** A delivery's state, as the deliveries listing can be filtered by it. Open, as the platform may add one. */
export type WebhookDeliveryState =
  | 'pending'
  | 'in_flight'
  | 'delivered'
  | 'exhausted'
  | 'dropped'
  | (string & {});

/** What one page of `GET webhooks/:id/deliveries` asks for. */
export type WebhookDeliveriesArgs = {
  /**
   * The `id` of the last delivery of the previous page: this page is the
   * deliveries queued before it. An id that is not a delivery to this
   * subscription, or one pruned since, is a 400.
   */
  before?: string;
  /** At most this many, 1 to {@link WEBHOOK_DELIVERIES_PAGE_MAX}. The platform's default is 100. */
  limit?: number;
  /** Only deliveries in this state. */
  state?: WebhookDeliveryState;
};

/**
 * The query for `GET webhooks/:id/deliveries`.
 *
 * An empty `before` or `state` is refused rather than sent or dropped: dropped,
 * it would answer the newest page to a caller who asked for an older one, or
 * every state to one who asked for one.
 */
export function webhookDeliveriesQuery(args: WebhookDeliveriesArgs = {}): Query {
  if (!isRecord(args)) throw new ValidationError(`options must be an object (got ${typeof args})`);
  const q: Query = {};
  if (args.before !== undefined) {
    const before = requireString(args.before, 'before');
    if (!before || before !== before.trim()) {
      throw new ValidationError('before must be a delivery id, with no spaces around it');
    }
    q.before = before;
  }
  if (args.limit !== undefined) {
    if (
      !Number.isInteger(args.limit) ||
      args.limit < 1 ||
      args.limit > WEBHOOK_DELIVERIES_PAGE_MAX
    ) {
      throw new ValidationError(
        `limit must be a whole number from 1 to ${WEBHOOK_DELIVERIES_PAGE_MAX} (got ${args.limit})`,
      );
    }
    q.limit = args.limit;
  }
  if (args.state !== undefined) {
    const state = requireString(args.state, 'state');
    if (!state || state !== state.trim()) {
      throw new ValidationError('state must be a delivery state, with no spaces around it');
    }
    q.state = state;
  }
  return q;
}

// --- SSH ------------------------------------------------------------------

/** What a key is registered with. */
export type SshKeyAddArgs = {
  /** One OpenSSH public key line, as in `~/.ssh/id_ed25519.pub`. A comment is allowed. */
  publicKey: string;
  /** A label. The platform defaults it to the key line's comment. */
  name?: string;
  /**
   * A challenge from `sshKeys.challenge()`, exactly as it was issued. Send it
   * with {@link signature} to prove you hold the key's private half, or leave
   * both out.
   */
  challenge?: string;
  /**
   * The armored signature `ssh-keygen -Y sign` printed for {@link challenge},
   * from `-----BEGIN SSH SIGNATURE-----` to `-----END SSH SIGNATURE-----`, made
   * with this key in the challenge's `namespace`.
   */
  signature?: string;
  /**
   * Makes the add conditional on the registration you last saw: the
   * {@link SshKey.id} of your registration of this key that the add may
   * replace, or `null` when you hold none. If yours is anything else by the
   * time the add runs (registered meanwhile, say through another of your
   * accounts, or removed), the add is a `ConflictError` whose `code` is
   * `registration_changed` and nothing changes; the challenge stays usable.
   * Left out, the add does not check. Mainly for a signed add, which replaces
   * an unproven registration.
   */
  replaces?: string | null;
};

/**
 * The body for `POST ssh-keys`.
 *
 * Only what is knowable here is checked: one non-empty line, and never a
 * PRIVATE key — a file picked by mistake is the one error worth catching
 * before it leaves the machine. Whether the line parses as a key is the
 * platform's answer.
 */
export function sshKeyBody(args: SshKeyAddArgs): Json {
  if (!isRecord(args)) {
    throw new ValidationError(
      `ssh key arguments must be an object with a publicKey (got ${typeof args})`,
    );
  }
  const key = requireString(args.publicKey, 'publicKey').trim();
  if (!key) throw new ValidationError('publicKey must not be empty');
  if (key.includes('PRIVATE KEY')) {
    throw new ValidationError('publicKey is a private key; pass the public key (the .pub file)');
  }
  if (/[\r\n]/.test(key)) throw new ValidationError('publicKey must be a single line');
  if (args.name !== undefined && !requireString(args.name, 'name').trim()) {
    throw new ValidationError('name must not be empty');
  }
  // Both or neither: the platform refuses one without the other, and a
  // signature sent without its challenge proves nothing.
  if ((args.challenge === undefined) !== (args.signature === undefined)) {
    throw new ValidationError('challenge and signature go together: give both, or neither');
  }
  if (args.challenge !== undefined && !requireString(args.challenge, 'challenge').trim()) {
    throw new ValidationError('challenge must not be empty');
  }
  if (args.signature !== undefined && !requireString(args.signature, 'signature').trim()) {
    throw new ValidationError('signature must not be empty');
  }
  if (
    args.replaces !== undefined &&
    args.replaces !== null &&
    !requireString(args.replaces, 'replaces').trim()
  ) {
    throw new ValidationError('replaces must be an SSH key id, or null');
  }
  return omitUndefined({
    public_key: key,
    name: args.name,
    challenge: args.challenge,
    signature: args.signature,
    // null is sent: it means "I hold no registration of this key".
    replaces: args.replaces,
  });
}

/** The body for `PUT computers/:id/ssh`. */
export function sshAccessBody(enabled: boolean): Json {
  if (typeof enabled !== 'boolean') {
    throw new ValidationError(`enabled must be a boolean (got ${typeof enabled})`);
  }
  return { enabled };
}

/** The body for `PUT computers/:id/guest-token`. */
export function guestTokenBody(enabled: boolean): Json {
  if (typeof enabled !== 'boolean') {
    throw new ValidationError(`enabled must be a boolean (got ${typeof enabled})`);
  }
  return { enabled };
}

// --- public URLs ----------------------------------------------------------

/**
 * Who may open a public URL: `public`, anyone with the link, or `private`,
 * an appropriately scoped account API key as `Authorization: Bearer`, or
 * browser sign-in through the dashboard's Open button. A workspace-scoped key
 * must match the computer's workspace; the key never reaches the app.
 */
export type PublicUrlAccess = 'public' | 'private';
export const PUBLIC_URL_ACCESS: readonly PublicUrlAccess[] = ['public', 'private'];
/** A label's length, in characters: the platform's own bounds. */
export const PUBLIC_URL_LABEL_MIN = 3;
export const PUBLIC_URL_LABEL_MAX = 40;
/** The one port a public URL may not serve: the computer's own SSH. */
export const PUBLIC_URL_RESERVED_PORT = 22;

/** What a public URL is made with (`POST computers/:id/public-urls`). */
export type PublicUrlCreateArgs = {
  /**
   * The port inside the computer to serve, 1 to 65535 except 22. The app must
   * listen on `0.0.0.0`, not `127.0.0.1`.
   */
  port: number;
  /**
   * The name before the domain: 3 to 40 letters, digits and hyphens, a letter
   * or digit at each end; the platform lowercases it. Omit to have one picked
   * (`brave-otter-3f2a`). Names that read as the platform's or another
   * company's own address are refused by the platform.
   */
  label?: string;
  /** Defaults to public on paid plans, private on trials. Trials cannot request public access. */
  access?: PublicUrlAccess;
};

/**
 * What a PATCH may change: the port, who may open it, or both. The label is
 * the URL and does not change; make a new URL for a new name.
 */
export type PublicUrlUpdateArgs = {
  port?: number;
  access?: PublicUrlAccess;
};

/** A computer's public URLs: `computers/:id/public-urls`. */
export const publicUrls = (id: string): string => computerAction(id, 'public-urls');
/** One of them, by its id (`pu-` and sixteen hex characters). */
export const publicUrl = (id: string, urlId: string): string =>
  `${publicUrls(id)}/${pathId(urlId, 'public URL id')}`;

/** A port the platform would take: an integer from 1 to 65535, and not the computer's SSH. */
function publicUrlPort(v: unknown): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 65535) {
    throw new ValidationError(
      `port must be an integer from 1 to 65535 (got ${typeof v === 'number' ? v : typeof v})`,
    );
  }
  if (v === PUBLIC_URL_RESERVED_PORT) {
    throw new ValidationError(
      'port 22 belongs to the computer (SSH); serve your app on another port',
    );
  }
  return v;
}

function publicUrlAccess(v: unknown): PublicUrlAccess {
  if (v !== 'public' && v !== 'private') {
    throw new ValidationError(
      `access must be "public" or "private" (got ${typeof v === 'string' ? JSON.stringify(v) : typeof v})`,
    );
  }
  return v;
}

/**
 * A label's shape, as far as it is knowable here: its length and its
 * characters, after the trim the platform makes. Sent as given, since the
 * platform's lowercasing is what a label becomes. Which names are reserved is
 * the platform's to answer, and it does (`INVALID_LABEL`).
 */
function publicUrlLabel(v: unknown): string {
  const text = requireString(v, 'label');
  const trimmed = text.trim();
  if (trimmed.length < PUBLIC_URL_LABEL_MIN || trimmed.length > PUBLIC_URL_LABEL_MAX) {
    throw new ValidationError(
      `label must be ${PUBLIC_URL_LABEL_MIN} to ${PUBLIC_URL_LABEL_MAX} characters (got ${trimmed.length})`,
    );
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9-]*[A-Za-z0-9]$/.test(trimmed)) {
    throw new ValidationError(
      'label may use letters, digits and hyphens, and must start and end with a letter or digit',
    );
  }
  return text;
}

/** The body for `POST computers/:id/public-urls`. */
export function publicUrlCreateBody(args: PublicUrlCreateArgs): Json {
  if (!isRecord(args)) {
    throw new ValidationError(
      `public URL arguments must be an object with a port (got ${typeof args})`,
    );
  }
  if (args.port === undefined) throw new ValidationError('port is required');
  return omitUndefined({
    port: publicUrlPort(args.port),
    label: args.label === undefined ? undefined : publicUrlLabel(args.label),
    access: args.access === undefined ? undefined : publicUrlAccess(args.access),
  });
}

/**
 * The body for `PATCH computers/:id/public-urls/:urlId`. An empty patch is
 * refused here, as the platform refuses it: one naming neither field can only
 * be arguments built from something that turned out empty.
 */
export function publicUrlUpdateBody(args: PublicUrlUpdateArgs): Json {
  if (!isRecord(args)) {
    throw new ValidationError(`public URL arguments must be an object (got ${typeof args})`);
  }
  const body = omitUndefined({
    port: args.port === undefined ? undefined : publicUrlPort(args.port),
    access: args.access === undefined ? undefined : publicUrlAccess(args.access),
  });
  if (!Object.keys(body).length) {
    throw new ValidationError('nothing to update: give a port, an access, or both');
  }
  return body;
}

// --- the credential gateway -----------------------------------------------

/** The HTTP methods a credential gateway binding may allow. */
export type CredentialGatewayMethod = 'GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export const CREDENTIAL_GATEWAY_METHODS: readonly CredentialGatewayMethod[] = [
  'GET',
  'HEAD',
  'POST',
  'PUT',
  'PATCH',
  'DELETE',
];
/** How many bindings one computer may have. */
export const CREDENTIAL_GATEWAY_BINDINGS_MAX = 8;
/**
 * Where the gateway puts the secret upstream: `authorization` sends
 * `Authorization: Bearer <secret>` (most APIs); `x-api-key` sends
 * `x-api-key: <secret>` (Anthropic's API).
 */
export type CredentialGatewayAuthHeader = 'authorization' | 'x-api-key';
export const CREDENTIAL_GATEWAY_AUTH_HEADERS: readonly CredentialGatewayAuthHeader[] = [
  'authorization',
  'x-api-key',
];

/**
 * What a credential gateway binding is made with
 * (`POST computers/:id/credential-gateway`). A binding never changes: delete
 * it and make another to change any of these.
 */
export type CredentialGatewayBindingArgs = {
  /**
   * The secret in the account's store (`csec-` and sixteen hex characters)
   * whose value is sent upstream, in the header {@link authHeader} names. It must
   * be in the computer's workspace or the account's own scope; the latest
   * revision is used on every request. Its value must be printable ASCII with
   * no spaces or line breaks, except one line break at the very end (`\n` or
   * `\r\n`), which is allowed and not sent. Any other value is refused with a
   * 400 here, and one set later makes every call answer 503 until the secret
   * is replaced with a valid value.
   */
  secretId: string;
  /**
   * The exact upstream origin, e.g. `https://api.github.com`: `https`, a public
   * host name, port 443, and no path, query, fragment or user name.
   */
  origin: string;
  /**
   * The absolute path requests must be under, matched at segment boundaries:
   * `/repos/acme/app` allows `/repos/acme/app` and `/repos/acme/app/issues`,
   * not `/repos/acme/app2`. `/` allows every path.
   */
  pathPrefix: string;
  /** The methods allowed: one to six of GET, HEAD, POST, PUT, PATCH and DELETE, no repeats. */
  methods: CredentialGatewayMethod[];
  /**
   * Where the secret goes upstream: `'authorization'` (the default) as
   * `Authorization: Bearer <secret>`, or `'x-api-key'` as
   * `x-api-key: <secret>`, which Anthropic's API takes. Omitted or `null`,
   * nothing is sent and the platform uses `'authorization'`. A host that
   * cannot send `x-api-key` yet refuses it with a `409`.
   */
  authHeader?: CredentialGatewayAuthHeader | null;
};

/** A computer's credential gateway bindings: `computers/:id/credential-gateway`. */
export const credentialGateway = (id: string): string => computerAction(id, 'credential-gateway');
/** One of them, by its id (`cgw-` and twenty-four hex characters). */
export const credentialGatewayBinding = (id: string, bindingId: string): string =>
  `${credentialGateway(id)}/${pathId(bindingId, 'credential gateway binding id')}`;

/**
 * An origin the platform could take, as far as is knowable here: an `https`
 * URL with a dotted host name, no IP address, no port, user name, path, query
 * or fragment. Sent as given; the platform decides whether the host is public.
 */
function gatewayOrigin(v: unknown): string {
  const text = requireString(v, 'origin');
  if (text.length > 256)
    throw new ValidationError(`origin must be at most 256 characters (got ${text.length})`);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ValidationError(
      `origin must be an https URL like https://api.example.com (got ${JSON.stringify(text)})`,
    );
  }
  const host = url.hostname;
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.port ||
    url.pathname !== '/' ||
    url.search ||
    url.hash ||
    text.includes('?') ||
    text.includes('#') ||
    host.startsWith('[') ||
    /^[0-9.]+$/.test(host) ||
    !host.includes('.')
  ) {
    throw new ValidationError(
      'origin must be an https origin on the default port with a host name and nothing after it, like https://api.example.com',
    );
  }
  return text;
}

/**
 * A path prefix's shape: absolute, one leading slash, no query, fragment,
 * backslash, whitespace, empty or dot segment, or encoded separator or dot.
 * The platform compares paths before any normalization and refuses the same.
 */
function gatewayPathPrefix(v: unknown): string {
  const text = requireString(v, 'pathPrefix');
  const bad =
    !text.startsWith('/') ||
    text.startsWith('//') ||
    text.includes('//') ||
    text.length > 4096 ||
    [...text].some((ch) => ch <= ' ' || ch >= '\x7f' || '\\#?'.includes(ch)) ||
    /%(?![0-9a-f]{2})/i.test(text) ||
    /%(?:2e|2f|5c|25|0[0-9a-f]|1[0-9a-f]|7f)/i.test(text) ||
    text.split('/').some((p) => p === '.' || p === '..');
  if (bad) {
    throw new ValidationError(
      `pathPrefix must be an absolute path like /repos/acme/app, without a query, fragment, empty or dot segments, or encoded slashes or dots (got ${JSON.stringify(text)})`,
    );
  }
  return text;
}

function gatewayMethods(v: unknown): CredentialGatewayMethod[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > CREDENTIAL_GATEWAY_METHODS.length) {
    throw new ValidationError('methods must be a list of one to six HTTP methods');
  }
  for (const m of v) {
    if (!CREDENTIAL_GATEWAY_METHODS.includes(m as CredentialGatewayMethod)) {
      throw new ValidationError(
        `methods may be ${CREDENTIAL_GATEWAY_METHODS.join(', ')} (got ${typeof m === 'string' ? JSON.stringify(m) : typeof m})`,
      );
    }
  }
  if (new Set(v).size !== v.length) throw new ValidationError('methods must not repeat');
  return [...v] as CredentialGatewayMethod[];
}

/** The body for `POST computers/:id/credential-gateway`. */
export function credentialGatewayBody(args: CredentialGatewayBindingArgs): Json {
  if (!isRecord(args)) {
    throw new ValidationError(
      `credential gateway arguments must be an object with secretId, origin, pathPrefix and methods (got ${typeof args})`,
    );
  }
  const secretId = requireString(args.secretId, 'secretId');
  if (!SECRET_ID.test(secretId)) {
    throw new ValidationError("secretId must be a secret's id: csec- and sixteen hex characters");
  }
  const body: Json = {
    secret_id: secretId,
    origin: gatewayOrigin(args.origin),
    path_prefix: gatewayPathPrefix(args.pathPrefix),
    methods: gatewayMethods(args.methods),
  };
  // Sent only when given, so a platform that predates the field still takes
  // a binding that does not ask for it.
  if (args.authHeader !== undefined && args.authHeader !== null) {
    body.auth_header = gatewayAuthHeader(args.authHeader);
  }
  return body;
}

function gatewayAuthHeader(v: unknown): CredentialGatewayAuthHeader {
  if (!CREDENTIAL_GATEWAY_AUTH_HEADERS.includes(v as CredentialGatewayAuthHeader)) {
    throw new ValidationError(
      `authHeader must be "authorization" or "x-api-key" (got ${typeof v === 'string' ? JSON.stringify(v) : typeof v})`,
    );
  }
  return v as CredentialGatewayAuthHeader;
}

// --- the secret store -----------------------------------------------------

/** The longest secret name, in characters (code points), and the largest value, in UTF-8 bytes. */
export const SECRET_NAME_MAX_CHARS = 60;
export const SECRET_VALUE_MAX_BYTES = 4096;
/** `csr-` and twenty-four hex characters: what a replace or a delete sends back. */
export const SECRET_REVISION = /^csr-[0-9a-f]{24}$/;

/** Which scope a secret-store call means. Omit it for the account-wide secrets. */
export type SecretScopeArgs = {
  /**
   * The workspace the secret belongs to. Omitted, the scope is the account-wide
   * one — except under an API key confined to a workspace, where it is that
   * workspace and naming any other is a `PermissionDeniedError`.
   */
  workspaceId?: string;
};

/** What `POST secrets` takes. */
export type SecretCreateArgs = SecretScopeArgs & {
  /** Up to 60 characters, no control characters. Unique within its scope, ignoring ASCII case. */
  name: string;
  /** The value, as text: 1 to 4096 bytes of UTF-8. Write-only — no route ever returns it. */
  value: string;
};

/** What `PUT secrets/:id` takes. */
export type SecretReplaceArgs = SecretScopeArgs & {
  /** The new value: 1 to 4096 bytes of UTF-8. */
  value: string;
  /** The `revisionId` a read of this secret answered. A stale one is a `ConflictError`. */
  revisionId: string;
};

/** What `DELETE secrets/:id` takes. `revisionId` is required. */
export type SecretDeleteArgs = SecretScopeArgs & {
  /** The `revisionId` a read of this secret answered. A stale one is a `ConflictError`. */
  revisionId: string;
};

/**
 * The scope, refused when it is a string the platform would refuse.
 *
 * `''` in particular: the platform keeps "absent" (the account-wide scope) and
 * a workspace id apart, and refuses an empty one rather than reading it as
 * absent, so a caller who meant the account scope is told here instead.
 */
function secretScope(workspaceId: unknown): string | undefined {
  if (workspaceId === undefined) return undefined;
  const ws = requireString(workspaceId, 'workspaceId');
  if (!ws.trim() || ws !== ws.trim()) {
    throw new ValidationError(
      'workspaceId must be a workspace id, with no spaces around it; omit it for the account-wide secrets',
    );
  }
  return ws;
}

/**
 * A value, checked without ever being quoted.
 *
 * Every message here names the rule and never the value: an error is logged,
 * shown to a model and pasted into issues, and a secret that leaked through the
 * refusal of its own write would be the worst place for one to leak.
 */
function secretValue(value: unknown): string {
  if (typeof value !== 'string') {
    throw new ValidationError(
      `value must be a string, not ${value === null ? 'null' : typeof value}`,
    );
  }
  // A lone surrogate has no UTF-8 spelling; the platform refuses it rather than
  // store U+FFFD in its place, and so does this.
  // A well-formed pair is one code point under the `u` flag and does not match.
  if (/\p{Surrogate}/u.test(value)) {
    throw new ValidationError('value must be valid UTF-8 text (it contains a lone surrogate)');
  }
  const bytes = new TextEncoder().encode(value).length;
  if (bytes < 1 || bytes > SECRET_VALUE_MAX_BYTES) {
    throw new ValidationError(
      `value must be 1 to ${SECRET_VALUE_MAX_BYTES} bytes of UTF-8 (got ${bytes} bytes)`,
    );
  }
  return value;
}

/** A secret's name as the platform stores it: trimmed, 1–60 code points, no control characters. */
export function secretName(name: unknown): string {
  const trimmed = requireString(name, 'name').trim();
  const length = [...trimmed].length;
  if (length < 1 || length > SECRET_NAME_MAX_CHARS || /\p{Cc}/u.test(trimmed)) {
    throw new ValidationError(
      `name must be 1 to ${SECRET_NAME_MAX_CHARS} characters with no control characters`,
    );
  }
  return trimmed;
}

function secretRevision(revisionId: unknown): string {
  const rev = requireString(revisionId, 'revisionId');
  if (!SECRET_REVISION.test(rev)) {
    throw new ValidationError(
      `revisionId must be the revision id a read of this secret answered (csr- and 24 hex characters), got ${JSON.stringify(rev.slice(0, 40))}`,
    );
  }
  return rev;
}

/** The query for `GET secrets` and `GET secrets/:id`. */
export function secretScopeQuery(args: SecretScopeArgs = {}): Record<string, string> {
  if (!isRecord(args)) throw new ValidationError(`options must be an object (got ${typeof args})`);
  const ws = secretScope(args.workspaceId);
  return ws === undefined ? {} : { workspace_id: ws };
}

/** The body for `POST secrets`. */
export function secretCreateBody(args: SecretCreateArgs): Json {
  if (!isRecord(args)) {
    throw new ValidationError(
      `secret arguments must be an object with a name and a value (got ${typeof args})`,
    );
  }
  return omitUndefined({
    name: secretName(args.name),
    value: secretValue(args.value),
    workspace_id: secretScope(args.workspaceId),
  });
}

/** The body for `PUT secrets/:id`. */
export function secretReplaceBody(args: SecretReplaceArgs): Json {
  if (!isRecord(args)) {
    throw new ValidationError(
      `secret arguments must be an object with a value and a revisionId (got ${typeof args})`,
    );
  }
  return omitUndefined({
    value: secretValue(args.value),
    revision_id: secretRevision(args.revisionId),
    workspace_id: secretScope(args.workspaceId),
  });
}

/** The query for `DELETE secrets/:id`: the revision is required, and a stale one deletes nothing. */
export function secretDeleteQuery(args: SecretDeleteArgs): Record<string, string> {
  if (!isRecord(args)) {
    throw new ValidationError(
      `delete needs { revisionId }: the revision id a read of this secret answered (got ${typeof args})`,
    );
  }
  const ws = secretScope(args.workspaceId);
  return {
    revision_id: secretRevision(args.revisionId),
    ...(ws === undefined ? {} : { workspace_id: ws }),
  };
}

// --- API keys ---------------------------------------------------------------

/**
 * What `POST api-keys` takes.
 *
 * There is no way to ask for a key that can itself manage keys: the platform
 * refuses that from every API key (403), and grants it only from a dashboard
 * session. So the body never carries `manage_keys`, and every key minted here
 * comes back with `manageKeys: false`.
 */
export type ApiKeyCreateArgs = {
  /**
   * A label for the Credentials page; trimmed, and cut to 60 characters by the
   * platform. A name containing control, bidirectional or invisible formatting
   * characters (U+200B, U+2060, U+202E, …) is refused with a `400`; the joiners
   * U+200C and U+200D and the emoji variation selectors are allowed.
   */
  name?: string;
  /**
   * Confine the new key to one workspace of this account. Omitted, an
   * account-wide caller mints an account-wide key, and a caller confined to a
   * workspace mints into that same workspace — naming any other is a
   * `PermissionDeniedError`, since a key may not mint anything wider than
   * itself.
   */
  workspaceId?: string;
  /**
   * When the new key stops working: an RFC 3339 time or a `Date` in the
   * future, at most 366 days ahead. After it, every request with the key is
   * a `401` (`API key expired`). Omitted, the key does not expire, unless the
   * calling key itself expires: then the new key expires when the calling key
   * does (read `expiresAt` on the answer). A key that expires may not mint one
   * that expires later than it does; asking for that is a
   * `PermissionDeniedError` (403) and nothing is minted. Give this or
   * {@link expiresInHours}, not both.
   */
  expiresAt?: string | Date;
  /**
   * {@link expiresAt} as a number of hours from now: above 0 and at most
   * 8784 (366 days), fractions allowed. The same limit applies: no later than
   * the calling key's own expiry, when it has one.
   */
  expiresInHours?: number;
  /**
   * Limit the new key to these computers (1 to 50 ids): it can act on them
   * and on nothing else. Omitted, it reaches every computer in its scope.
   */
  computerIds?: string[];
};

/** The most hours ahead an API key's expiry may be: 366 days. */
export const API_KEY_EXPIRY_MAX_HOURS = MAX_HOURS_AHEAD;
/** The most computers one API key may be limited to. */
export const API_KEY_COMPUTERS_MAX = 50;

/** The body for `POST api-keys`. */
export function apiKeyCreateBody(args: ApiKeyCreateArgs = {}): Json {
  if (!isRecord(args)) throw new ValidationError(`options must be an object (got ${typeof args})`);
  let workspaceId: string | undefined;
  if (args.workspaceId !== undefined) {
    workspaceId = requireString(args.workspaceId, 'workspaceId');
    // As for the secret store: the platform keeps "absent" and a workspace id
    // apart, and `''` is neither — it would be refused as no such workspace.
    if (!workspaceId.trim() || workspaceId !== workspaceId.trim()) {
      throw new ValidationError(
        'workspaceId must be a workspace id, with no spaces around it; omit it for an account-wide key',
      );
    }
  }
  if (args.name !== undefined) requireString(args.name, 'name');
  if (args.expiresAt !== undefined && args.expiresInHours !== undefined) {
    throw new ValidationError('give expiresAt or expiresInHours, not both');
  }
  let computerIds: string[] | undefined;
  if (args.computerIds !== undefined) {
    if (!Array.isArray(args.computerIds)) {
      throw new ValidationError(
        `computerIds must be an array of computer ids (got ${typeof args.computerIds})`,
      );
    }
    if (!args.computerIds.length || args.computerIds.length > API_KEY_COMPUTERS_MAX) {
      throw new ValidationError(
        `computerIds must name 1 to ${API_KEY_COMPUTERS_MAX} computers (got ${args.computerIds.length})`,
      );
    }
    computerIds = args.computerIds.map((id, i) => {
      const v = requireString(id, `computerIds[${i}]`);
      if (!v.trim() || v !== v.trim()) {
        throw new ValidationError(
          `computerIds[${i}] must be a computer id, with no spaces around it`,
        );
      }
      return v;
    });
  }
  return omitUndefined({
    name: args.name,
    workspace_id: workspaceId,
    expires_at: args.expiresAt === undefined ? undefined : endTimeArg(args.expiresAt, 'expiresAt'),
    expires_in_hours:
      args.expiresInHours === undefined
        ? undefined
        : hoursArg(args.expiresInHours, 'expiresInHours'),
    computer_ids: computerIds,
  });
}

// --- workspaces -------------------------------------------------------------

/**
 * The body for `POST workspaces` and `PATCH workspaces/:id`: `{ name }` and
 * nothing else. The platform trims the name and judges it (1 to 40 characters,
 * no control characters, unique within the account); a name that is empty
 * once trimmed is refused here, before a request is spent on a certain `400`.
 */
export function workspaceNameBody(name: unknown): Json {
  const n = requireString(name, 'name');
  if (!n.trim()) throw new ValidationError('name must not be empty');
  return { name: n };
}

// --- operations -------------------------------------------------------------

/** The most one page of `GET operations` holds; the platform refuses more. */
export const OPERATIONS_PAGE_MAX = 100;

/** What one page of `GET operations` asks for. */
/**
 * Whether a string is an `Idempotency-Key` the platform accepts: 1 to 255
 * characters, each printable ASCII other than the space (platform OPL-5127).
 */
export const isIdempotencyKey = (key: unknown): key is string =>
  typeof key === 'string' && /^[\x21-\x7e]{1,255}$/.test(key);

export type OperationListArgs = {
  /** Only this computer's operations. For a clone, that is the NEW computer. */
  computerId?: string;
  /**
   * Only the operation the lifecycle call sent with this `Idempotency-Key`
   * recorded — found even when that call's answer was lost — within the key's
   * 24 hours. See {@link MandalaError.idempotencyKey}.
   *
   * Keys are kept per credential scope, so this finds only operations reserved
   * by a credential of the same scope as the one listing: the same key sent by
   * another workspace's credential, or by an account-wide one, is a different
   * key and is not found.
   */
  idempotencyKey?: string;
  /** At most this many, 1 to {@link OPERATIONS_PAGE_MAX}. The platform's default is 20. */
  limit?: number;
  /** The `nextCursor` of the page before. */
  cursor?: string;
};

/**
 * The query for `GET operations`.
 *
 * An empty `computerId` or `cursor` is refused rather than sent: the platform
 * answers a 400 for either, and an empty `computerId` dropped instead would
 * list the whole account's operations to a caller who believes they asked
 * about one computer.
 */
export function operationsQuery(args: OperationListArgs = {}): Query {
  if (!isRecord(args)) throw new ValidationError(`options must be an object (got ${typeof args})`);
  const q: Query = {};
  if (args.computerId !== undefined) {
    const id = requireString(args.computerId, 'computerId');
    if (!id || id !== id.trim()) {
      throw new ValidationError('computerId must be a computer id, with no spaces around it');
    }
    q.computer_id = id;
  }
  if (args.idempotencyKey !== undefined) {
    if (!isIdempotencyKey(args.idempotencyKey)) {
      throw new ValidationError(
        'idempotencyKey must be 1 to 255 characters, each printable ASCII other than a space',
      );
    }
    q.idempotency_key = args.idempotencyKey;
  }
  if (args.limit !== undefined) {
    if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > OPERATIONS_PAGE_MAX) {
      throw new ValidationError(
        `limit must be a whole number from 1 to ${OPERATIONS_PAGE_MAX} (got ${args.limit})`,
      );
    }
    q.limit = args.limit;
  }
  if (args.cursor !== undefined) {
    const c = requireString(args.cursor, 'cursor');
    if (!c)
      throw new ValidationError('cursor must be the nextCursor of the page before, not empty');
    q.cursor = c;
  }
  return q;
}

// --- agent threads and background runs ---------------------------------------

/** The most one page of `GET agent/threads` or `GET agent/runs` holds; the platform refuses more. */
export const AGENT_PAGE_MAX = 100;

/** What one page of `GET agent/threads` asks for (OPL-6083). */
export type AgentThreadListArgs = {
  /** Only this computer's threads. */
  computerId?: string;
  /** At most this many, 1 to {@link AGENT_PAGE_MAX}. The platform's default is 20. */
  limit?: number;
  /**
   * The id of the last thread of the page before, for the page after it: the
   * page's `nextBefore`. One this key cannot see is a 400.
   */
  before?: string;
};

/**
 * Where a background run has got to. `running` is live; the other four are
 * where it ended. Closed, because it is only ever SENT here, as a filter the
 * platform answers 400 for outside the set; what a run READS back is
 * {@link AgentRunStatus}, which stays open.
 */
export const AGENT_RUN_STATUSES = [
  'running',
  'completed',
  'failed',
  'cancelled',
  'interrupted',
] as const;

/** What one page of `GET agent/runs` asks for (OPL-6083). */
export type AgentRunListArgs = AgentThreadListArgs & {
  /** Only runs in this status. */
  status?: (typeof AGENT_RUN_STATUSES)[number];
};

/**
 * The three parameters both agent listings take, refused locally on the
 * platform's own rules: a `computerId` or `before` that is empty or padded
 * (an empty `computerId` dropped instead would list every computer's to a
 * caller who asked about one), and a `limit` outside 1 to
 * {@link AGENT_PAGE_MAX}.
 */
function agentPageQuery(args: AgentThreadListArgs): Query {
  if (!isRecord(args)) throw new ValidationError(`options must be an object (got ${typeof args})`);
  const q: Query = {};
  if (args.computerId !== undefined) {
    const id = requireString(args.computerId, 'computerId');
    if (!id || id !== id.trim()) {
      throw new ValidationError('computerId must be a computer id, with no spaces around it');
    }
    q.computer_id = id;
  }
  if (args.limit !== undefined) {
    if (!Number.isInteger(args.limit) || args.limit < 1 || args.limit > AGENT_PAGE_MAX) {
      throw new ValidationError(
        `limit must be a whole number from 1 to ${AGENT_PAGE_MAX} (got ${args.limit})`,
      );
    }
    q.limit = args.limit;
  }
  if (args.before !== undefined) {
    const b = requireString(args.before, 'before');
    if (!b || b !== b.trim()) {
      throw new ValidationError(
        'before must be the id of the last row of the page before (its nextBefore), not empty',
      );
    }
    q.before = b;
  }
  return q;
}

/** What one page of `GET agent/schedules` asks for. */
export type AgentScheduleListArgs = AgentThreadListArgs;

/** The query for `GET agent/schedules`. */
export function agentSchedulesQuery(args: AgentScheduleListArgs = {}): Query {
  return agentPageQuery(args);
}

/** The query for `GET agent/threads`. */
export function agentThreadsQuery(args: AgentThreadListArgs = {}): Query {
  return agentPageQuery(args);
}

/** The query for `GET agent/runs`, with its `status` held to the five there are. */
export function agentRunsQuery(args: AgentRunListArgs = {}): Query {
  const q = agentPageQuery(args);
  if (args.status !== undefined) {
    if (typeof args.status !== 'string') {
      throw new ValidationError(
        `status must be one of ${AGENT_RUN_STATUSES.join(', ')} (got ${args.status === null ? 'null' : typeof args.status})`,
      );
    }
    if (!(AGENT_RUN_STATUSES as readonly string[]).includes(args.status)) {
      throw new ValidationError(
        `status must be one of ${AGENT_RUN_STATUSES.join(', ')} (got ${JSON.stringify(args.status)})`,
      );
    }
    q.status = args.status;
  }
  return q;
}

/** Dedicated route: an older host must refuse, never truncate the destination. */
export function uploadQuery(path: string, uploadId: string, noWake?: boolean): Query {
  const query = filesQuery(path, noWake);
  if (
    !path.startsWith('/') ||
    path === '/' ||
    path.endsWith('/') ||
    path
      .split('/')
      .slice(1)
      .some((part) => part === '' || part === '.' || part === '..')
  )
    throw new ValidationError('Upload path must be a normalized absolute Linux file path.');
  if (!/^[a-f0-9]{32}$/.test(uploadId))
    throw new ValidationError('uploadId must be 32 lowercase hexadecimal characters.');
  return { ...query, upload_id: uploadId };
}
