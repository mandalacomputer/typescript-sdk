/**
 * What the platform's status codes mean, as types.
 *
 * The distinctions here are the ones a caller has to act on and cannot infer
 * from prose. A 400 never clears and retrying it burns a request. A 409 is the
 * one that is not uniform: most of them are a passing moment and worth
 * retrying, and two are decisions — the size that was asked for, and a
 * create-only upload onto a path that is taken — see {@link ConflictError},
 * {@link MoveRequiredError}, {@link FileExistsError} and
 * {@link CreateOnlyConflictError}.
 * A 402 is a plan limit, which no amount of waiting fixes and which the account
 * holder — not the code — has to resolve.
 *
 * Mirrors `_exceptions.py` in mandala-computer-python and `errors.ts` in
 * mandala-computer-mcp, deliberately: three clients disagreeing about what a
 * 402 is means the same failure reads differently depending which one you
 * reached for.
 */

import type { InputBatchResult, Operation } from './models.js';

/**
 * A caller mistake, refused before the request went out.
 *
 * A `TypeError` subclass rather than a new hierarchy, because that is what
 * every one of these already was and what callers already catch: passing a NaN
 * coordinate or an empty id is a type mistake in the ordinary JS sense, and the
 * platform is not the right place to learn about it.
 *
 * The subclass exists so the CLI can tell an SDK refusal — which is a sentence
 * to print for the user — from a `TypeError` out of a bug in the CLI itself,
 * which is a stack trace for whoever has to fix it.
 *
 * EXPORTED, since OPL-4176. It was held back on the argument that to a caller
 * these are still exactly `TypeError`s — which is true, and stays true, and was
 * not the whole of it: every local refusal in this SDK is one of these, and
 * `src/computer.ts` wrote `catch (e) { if (e instanceof ValidationError) }` as
 * the way to catch them, which nobody outside this package could write. A
 * documented idiom that does not compile for the reader is worse than either
 * choice made on purpose. `instanceof TypeError` still catches every one of
 * them, so nothing that was true before is less true now.
 */
export class ValidationError extends TypeError {
  override name = 'ValidationError';
  /** Existing upload to inspect or clean up after source validation fails. */
  uploadId?: string;
  /** All recovery IDs if multiple uploads shared this error. */
  uploadIds?: string[];
}

/** Base class for every error this SDK raises. */
export class MandalaError extends Error {
  override name = 'MandalaError';
  /** Resumable upload ID, when an upload failed. Read status before resending. */
  uploadId?: string;
  /** All recovery IDs if multiple uploads shared this error. */
  uploadIds?: string[];
  /**
   * The `Idempotency-Key` a lifecycle call was sent with, on an error that
   * leaves its outcome unknown: a request that may have been received before
   * the connection died or the deadline fired, a `5xx`, or the platform's
   * `409`s saying the keyed call is still running or was never heard to end
   * (platform OPL-5127). Also set on the `WaitCancelledError` of a
   * `snapshots.restore()` cancelled after it was sent, on the
   * `AcceptedUnconfirmedError` of one accepted without an operation to wait on,
   * and on every error from the wait of an accepted restore. `undefined` on
   * every other error.
   *
   * What a resend with it answers depends on which of those it was. After a
   * dropped connection or timeout, or `idempotency_in_progress`, sending the
   * same call again with this key — `computer.start({ idempotencyKey })` —
   * gets the first call's answer without doing it twice. After a `5xx` that
   * names an `operation_id` the outcome is unknown and the key is spent: for 24
   * hours every resend answers `409 idempotency_outcome_unknown`, as does one
   * after that answer itself, so read the computer instead, or its operation
   * with `operations.get(err.operationId)` or
   * `operations.list({ idempotencyKey })`. A `5xx` that names none may have
   * been refused before it was sent anywhere, which releases the key, and a
   * resend is then carried out. A `5xx` made in front of the platform (such as
   * a `504` from a proxy) names none either, and can arrive while the first
   * call is still running: a resend then answers `409
   * idempotency_in_progress`, and once that call ends, gets its own answer.
   * Sending the same call again under the same key is safe after ANY `5xx`:
   * it is carried out if the key was released, answered
   * `idempotency_in_progress` or the first call's answer if that call is still
   * running or has since ended, and answered `idempotency_outcome_unknown` if
   * the outcome is unknown.
   *
   * An error from `computers.launch()` thrown AFTER launch's create returned —
   * one whose message starts `launch of <id> failed:` — that carries this key
   * (a dropped connection, a `5xx` or an unsettled `409`) is the exception:
   * this is the key of launch's CREATE, which succeeded, even when the stage
   * that failed was the start launch made afterwards. Such an error without
   * one (a start refused with a `4xx`, or a wait that timed out) still means
   * the computer exists: use it, or resend with the key you passed yourself,
   * never with the absent key, which would make a second. It is for resending
   * `launch()`, which replays the create (the same computer) and runs the rest
   * again — reading the computer afresh first, so a start the first attempt
   * reported failed is sent again and a computer stopped or suspended since is
   * started — not for finding the failed stage: `operations.list({
   * idempotencyKey })` with it finds the create's operation, which says
   * nothing about how the start ended. When such an error names an
   * `operationId`, that is the failed stage's own operation, so read it with
   * `operations.get(err.operationId)`. An error from launch's create itself
   * (no `launch of` prefix) follows the ordinary rules above: after a dropped
   * connection a resend replays, and after a `5xx` naming an `operation_id` the
   * key is spent, so read `operations.list({ idempotencyKey })` or
   * `operations.get(err.operationId)`.
   */
  idempotencyKey?: string;
  /**
   * The agent thread a failed agent run was kept in (OPL-6083), from the
   * failure's `thread_id`: set when the run acted on the desktop before it
   * failed, or continued a thread you named. Pass it as `threadId` to the
   * next run to carry on from where this one stopped — after looking at the
   * desktop, since the steps already taken stand. `undefined` on every other
   * error, and on a run that kept nothing.
   */
  threadId?: string;
  /**
   * The lifecycle operation this error is about, when one is known. On an
   * {@link APIError} it is the body's `operation_id`. On an error from a wait
   * that a keyed call started after the platform accepted it — a
   * {@link TimeoutError}, an {@link OperationFailedError}, or a failed poll
   * from `snapshots.restore()` — it is the operation that was being waited on,
   * and {@link idempotencyKey} is then the key the call was sent with: read
   * the operation with `operations.get(err.operationId)` rather than sending
   * the call again under a new key, which would start it a second time.
   */
  operationId?: string;
}

/**
 * The request never left. Nothing was dispatched, so anything may be replayed.
 *
 * NARROWER than it used to be, and the narrowing is the point. This class once
 * wrapped every rejection the transport produced, which meant it also carried
 * the failures that happen AFTER the request reached the platform — a socket
 * reset while the response body was being read, a per-request deadline that
 * fired with the request already on the wire. Those wear the opposite outcome:
 * the platform may well have acted, and the answer is what was lost. They now
 * get {@link ConnectionInterruptedError}, which is a subclass, so
 * `catch (e) { if (e instanceof ConnectionError) }` still sees both.
 *
 * What is left here is what the name always claimed: DNS that did not resolve,
 * a socket that was refused, a connect that timed out, a TLS handshake that
 * failed. Not one byte of the request was written, so {@link isTransient} can
 * say yes to it even for a caller replaying a `create`.
 *
 * The transport raises this one only for a cause it can positively identify as
 * connect-phase; see `neverDispatched` in `src/transport.ts`. Everything it
 * cannot identify is the subclass, because the cost of the two wrong answers is
 * not symmetric — see there.
 */
export class ConnectionError extends MandalaError {
  override name = 'ConnectionError';
}

/**
 * The request was dispatched and the answer was lost. Outcome unknown.
 *
 * A socket that resets while the response body is being read, an HTTP parser
 * error on the way back, a per-request deadline that fired after the request
 * went out, a connection failure this SDK cannot place in either phase. The
 * shared property is the one that matters: the platform may have received the
 * request and acted on it, and nothing in the error says whether it did.
 *
 * So this is FATAL to {@link isTransient} and transparent to
 * `isTransientForPoll`, and the split is the same one OPL-3724 made for 502 and
 * 504. Its reasoning applies here unchanged, and this case had escaped it only
 * because it wears a class whose name says the request never left.
 * `computers.create()` reaches the platform, the platform builds the computer,
 * the socket dies mid-response: an embedder asking {@link isTransient} used to
 * be told yes, replayed the create, and paid for two computers.
 *
 * The per-request TIMEOUT is the case worth naming separately, because it was
 * not obviously this bug and is. `timeout_ms` firing produced a
 * `ConnectionError` reading "timed out after 30000ms", and a timeout is the
 * shape where the request has most likely gone out and the platform is most
 * likely still working on it. It said "safe to replay blind" about the one
 * failure where that is least true.
 *
 * A SUBCLASS rather than a sibling, which is what keeps this from breaking
 * anyone. `instanceof ConnectionError` still matches, so existing catch blocks
 * and `isTransientForPoll`'s floor need no change; only the one predicate that
 * promises blind replay had to learn the difference. It is the same shape
 * {@link MoveRequiredError} has under {@link ConflictError}, for the same
 * reason: a case that is genuinely a kind of its parent and genuinely answers
 * one question the other way.
 *
 * The poll predicate still rides it out, and that is not an oversight. The wait
 * helpers replay reads — a `GET computers/:id`, an `exec 'exit 0'` probe — and a
 * read whose outcome was lost can simply be read again. Only a caller who might
 * be replaying a WRITE needs the distinction, which is exactly the caller
 * {@link isTransient} is exported for.
 */
export class ConnectionInterruptedError extends ConnectionError {
  override name = 'ConnectionInterruptedError';
}

/** Optional diagnostics from the response headers. */
export type ErrorMetadata = {
  requestId?: string;
  allow?: string;
  wwwAuthenticate?: string;
  /**
   * The HTTP method of the request this answers, upper-case. Set on every error
   * this SDK builds from a response; what lets {@link isTransient} tell a read
   * answered 503 (worth asking again) from a change answered 503 (which may or
   * may not have happened).
   */
  method?: string;
  /** The `RateLimit-*` headers, where the response carried readable ones. */
  rateLimit?: RateLimitInfo;
  /** `unavailable` when an exec that asked for retention published no result. */
  retainedOutput?: 'unavailable';
  /** Why, beside {@link retainedOutput}, when a limit is why. See {@link RetainedOutputReason}. */
  retainedOutputReason?: RetainedOutputReason;
};

/**
 * Why an exec that asked for `retainOutput` published no retained result,
 * when a limit is why. `computer_quota` or `account_quota`: that retained quota
 * is full, which clears when objects expire or are deleted (list them with
 * `results()` and `artifacts()` on the computer) or, just after a failed
 * capture or publish, by itself within a few seconds: a failed one stays
 * charged until it is cleaned up, and no listing shows it. Never send the
 * command again only to repair its retention. Each object counts as at least 4
 * KiB against a quota, so a quota can fill while the listed sizes add up to
 * less. `capacity`: shared store capacity was full, which usually clears by
 * itself as objects expire; once the platform's store is full, an account
 * holding more than an equal share of it is refused first, and for that account
 * deleting its own objects is what helps soonest. Open: the platform may add a
 * reason.
 */
export type RetainedOutputReason = 'computer_quota' | 'account_quota' | 'capacity' | (string & {});

/**
 * The budget a metered response reported in its `RateLimit-Limit`,
 * `RateLimit-Remaining` and `RateLimit-Reset` headers. Each is absent when the
 * header was missing or not a non-negative integer. All three describe the same
 * budget — the per-key half of the account's, or the account-wide figure when
 * that is the one binding — so `limit - remaining` is what has been spent of it.
 */
export type RateLimitInfo = {
  /** The budget binding on the request. */
  limit?: number;
  /** What is left of it after the request. */
  remaining?: number;
  /** Seconds until it has refilled. */
  resetSeconds?: number;
};

const nonblank = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value : undefined;

const errorRecord = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** The API returned an unsuccessful response. */
export class APIError extends MandalaError {
  override name = 'APIError';
  /** Server's valid `Retry-After` delay in milliseconds, when supplied. */
  readonly retryAfterMs?: number;
  /**
   * The platform's own word for what KIND of refusal this is, where it sent one
   * (platform OPL-3898): `contention`, `starting`, `draining`, `unavailable`,
   * `unsupported`, `revoked`, `exists` or `running`. `undefined` for most
   * errors, and always will be — the platform is explicit that an absent value
   * means unclassified rather than "none of these", which is what makes it safe
   * to classify more later.
   *
   * `message` is unchanged and is still the sentence for a person. This is the
   * part a program is allowed to depend on, and {@link isTransient} is the first
   * thing that does.
   *
   * On this class rather than on {@link ConflictError}, which is the one it was
   * filed for, because the platform keys it on the ERROR rather than on the
   * route: the same sentinel is reached from several endpoints, and
   * `unavailable` arrives as a 400 as well as a 409 — whoever loses the race to
   * the running check hears the same fact the caller a moment earlier heard.
   */
  readonly reason?: string;
  /**
   * The platform's machine-readable code for this error, from the body's
   * `code`, when it sent one: `idempotency_in_progress`,
   * `idempotency_outcome_unknown`, `template_image_preparing` and others.
   * Branch on this rather than on the message. (Not
   * {@link OperationFailedError.code}, which is an operation's.)
   */
  readonly code?: string;
  /**
   * The lifecycle operation this error is about, from the body's
   * `operation_id`, when it named one: the `409` answers to a keyed call, and
   * a `5xx` answer to one, carry it. Read it with `operations.get()` to learn
   * how the call ended.
   */
  override readonly operationId?: string;
  /**
   * The computer a keyed create or clone made, from the body's `computer_id`,
   * when it named one: a `409` `idempotency_in_progress` carries it once the
   * computer's host has listed the computer the call made. Read that computer
   * rather than creating another.
   */
  readonly computerId?: string;
  /** Correlation for this response, when supplied; not an idempotency key. */
  readonly requestId?: string;
  /** The received Allow and WWW-Authenticate headers, when supplied. */
  readonly allow?: string;
  readonly wwwAuthenticate?: string;
  /**
   * The method of the request this refused, when this SDK built the error from
   * a response. `undefined` on one constructed by hand.
   */
  readonly method?: string;
  /**
   * `'unavailable'` on the answer to an `exec` that asked for `retainOutput`:
   * no retained result was published. As {@link ExecResult.retainedOutput}, and
   * no evidence the command did not run.
   */
  readonly retainedOutput?: 'unavailable';
  /**
   * Why no retained result was published, beside {@link retainedOutput}, when
   * a limit is why: see {@link RetainedOutputReason}.
   */
  readonly retainedOutputReason?: RetainedOutputReason;
  constructor(
    message: string,
    readonly status: number,
    readonly body?: unknown,
    retryAfterMs?: number,
    metadata: ErrorMetadata = {},
  ) {
    super(message);
    this.reason = refusalReason(body);
    this.code = nonblank(errorRecord(body)?.code);
    this.operationId = nonblank(errorRecord(body)?.operation_id);
    this.computerId = nonblank(errorRecord(body)?.computer_id);
    // Only an id the next run could be sent with: non-empty, and with no space
    // around it, which the agent methods refuse as a `threadId`.
    const thread = errorRecord(body)?.thread_id;
    this.threadId =
      typeof thread === 'string' && thread && thread === thread.trim() ? thread : undefined;
    this.retryAfterMs = retryAfterMs;
    this.requestId = nonblank(metadata.requestId) ?? nonblank(errorRecord(body)?.request_id);
    this.allow = metadata.allow;
    this.wwwAuthenticate = metadata.wwwAuthenticate;
    this.method =
      typeof metadata.method === 'string' && metadata.method
        ? metadata.method.toUpperCase()
        : undefined;
    this.retainedOutput = metadata.retainedOutput;
    this.retainedOutputReason = metadata.retainedOutputReason;
  }
}

/**
 * The two answers {@link APIError.reason} can carry, as sets rather than types.
 *
 * Kept as data deliberately. The platform states that a fifth word may be added
 * and that a client must read one it does not recognise as "no answer given" —
 * an allow-list of classes would make the next word a breaking change, and the
 * same word arrives on more than one status, so a subclass of any one of them
 * could not carry it. Both memberships are tested rather than one being
 * inferred from the other, which is what makes an unknown word fall through to
 * the type answer instead of reading as permanent. Identical in all three
 * clients: `_REASON_CLEARS` and `_REASON_PERMANENT` in mandala-computer-python,
 * and the same pair in mandala-computer-mcp.
 */
const REASON_CLEARS: ReadonlySet<string> = new Set(['contention', 'starting']);
/**
 * `revoked` is the first word here that is about the CALLER rather than about a
 * computer: the authority the request arrived with no longer holds — suspended,
 * demoted, removed, or a session the platform has retired. Permanent, and
 * explicitly so rather than incidentally: an unrecognised word already answered
 * false through the type branches below, because a 401 or 403 is none of the four
 * transient classes, so nothing changes today. What changes is that a future
 * status for this refusal cannot quietly make it transient.
 *
 * The status still carries what to DO about it, and a client surfacing this should
 * keep the two apart: 401 means present a credential again, 403 means the
 * authority itself is gone (suspended, demoted or removed), or with
 * `code: 'MFA_REQUIRED'` that a second factor must be set up; signing in again
 * will not help.
 */
/**
 * `exists` is a create-only upload (`writeFile(..., { overwrite: false })`)
 * refused because something is already at the path (platform OPL-4994). Nothing
 * was written, and the same request answers the same way until whatever is there
 * is moved or the caller agrees to replace it — so it is permanent, and has to be
 * said: without it this would be an ordinary {@link ConflictError}, which
 * {@link isTransient} used to call worth sending again. {@link FileExistsError} is the
 * class it arrives as.
 */
/**
 * `running` is a computer that IS running, asked for something only a stopped one
 * can have: a resize, today (platform OPL-5050). The mirror of `unavailable`, and
 * kept apart from it for that reason: nothing clears either by waiting and both
 * are fixed by an action on the computer, but the action is the opposite one.
 * Stopping the computer is the fix. Without it here this would be an ordinary
 * {@link ConflictError}, which {@link isTransient} used to call worth sending
 * again, and a caller looping on that would resend the same resize until it
 * gave up.
 */
/**
 * `name_taken` and `stale_revision` are the secret store's 409s: a secret
 * created or renamed to a name another secret already has, and a binding or a
 * change that names a revision that is no longer the one it would replace.
 * Neither clears by waiting: choose another name, or read the secret again and
 * send its current revision. A platform that does not send either word yet
 * leaves the status rule standing, which is what an unknown word does.
 */
/**
 * `stale_capture` is a screenshot asked to be cut from a capture the platform
 * no longer holds (platform OPL-5852): only the newest capture of a computer is
 * kept, and the next one replaced it. The same request never works again, so it
 * is permanent; take a new screenshot and name its capture.
 */
/**
 * `unsupported_on_macos` is something a macOS computer does not support, such
 * as SSH. It never clears by waiting: the computer would have to be a
 * different one.
 */
const REASON_PERMANENT: ReadonlySet<string> = new Set([
  'unavailable',
  'unsupported',
  'revoked',
  'exists',
  'running',
  'name_taken',
  'stale_revision',
  'stale_capture',
  'unsupported_on_macos',
]);

/**
 * The 409 `code`s that clear on their own when the refusal carries no `reason`
 * (OPL-5973). Every other 409 without a transient `reason` is final to
 * {@link isTransient}: the platform says an absent `reason` is no
 * classification, and that a client treating 409 as uniformly transient loops
 * forever on the ones that are decisions — a label that is taken, a plan's
 * limit reached, a duplicate key.
 *
 * - `idempotency_in_progress`: the first call under this key is still being
 *   carried out; sending it again is how its answer is collected. The platform
 *   sends it with `reason: "contention"` as well.
 * - `WORKSPACE_MOVING`: a change of the computer's workspace that has not
 *   settled; the same call works once the move has finished. The platform
 *   sends `reason: "contention"` while it is settling and
 *   `reason: "unsupported"` when it needs a person, and the word wins.
 *
 * The same list in mandala-computer-python and mandala-computer-mcp.
 */
const CONFLICT_CODES_CLEAR: ReadonlySet<string> = new Set([
  'idempotency_in_progress',
  'WORKSPACE_MOVING',
]);

/**
 * Whether `err` is a call that starts an agent run, refused while the platform
 * is about to restart for an update (OPL-6094): a `503` whose top-level
 * `reason` is `draining`, sent with a `Retry-After`. The refusal comes before
 * anything starts, so nothing ran, nothing was held and nothing was charged,
 * and the same request is safe to send again once the wait is over.
 *
 * Its own rule rather than a third word beside `contention` and `starting`:
 * those clear on a 400 or a 409, and this one on a 503, where a change is
 * otherwise an unknown outcome (a clipboard write's busy 503 is the one other
 * exception, and only on that route). Only the
 * top-level word counts, as in {@link isTransient}'s other reason rules: a
 * nested one belongs to a run's own error.
 *
 * Only the refusal's own shape counts, because the answer is "resend a POST
 * that starts a run" and a wrong yes runs it twice. Its `error` is a plain
 * string, and it carries none of {@link RUN_RECORD_KEYS}: a body that reports
 * a run is a run that may have happened, whatever word is on it. And it came
 * from the platform's own answer, not through a redirect (see
 * {@link markRedirected}).
 *
 * Read from the answer alone, not from the route: an error does not carry the
 * path it answered, so {@link isTransient} grants this on any call. That is
 * safe because the platform sends `draining` only on the calls that start an
 * agent run, and this relies on it — the same trust `contention` and
 * `starting` already get. The transport's own resend is narrower still: only
 * the calls that ask for it with `resendDraining`.
 *
 * @internal
 */
export function refusedWhileDraining(err: unknown): err is APIError {
  if (!(err instanceof APIError) || err.status !== 503 || viaRedirect.has(err)) return false;
  const body = errorRecord(err.body);
  return (
    body?.reason === 'draining' &&
    typeof body.error === 'string' &&
    !RUN_RECORD_KEYS.some((key) => Object.hasOwn(body, key))
  );
}

/**
 * Whether this is a free trial's create, start or restart refused before it was
 * sent anywhere: a `503` whose `code` is `TRIAL_FULL` (every trial slot is in
 * use; `retryAfterMs` says when to ask again) or `TRIAL_UNAVAILABLE` (trials are
 * paused). Nothing happened and nothing was used up, so there is nothing to
 * look for or clean up. Most other `503`s answered to a change leave its
 * outcome unknown; see {@link UnavailableError} for `host_full`, which does
 * not.
 *
 * {@link isTransient} still answers false: only one of the two clears in
 * seconds, and sending a create again is the caller's decision. A body that
 * names an `operation_id` is evidence something was sent, and is not this.
 */
export function trialUnavailable(err: unknown): err is UnavailableError {
  if (!(err instanceof UnavailableError) || err.status !== 503 || viaRedirect.has(err)) {
    return false;
  }
  const body = errorRecord(err.body);
  return (
    (body?.code === 'TRIAL_FULL' || body?.code === 'TRIAL_UNAVAILABLE') &&
    typeof body.error === 'string' &&
    (body.operation_id === undefined || body.operation_id === null)
  );
}

/**
 * Whether this is a refusal of `suspend()` that the platform says was made
 * before saving began: a `400`, `409`, `503` or `507` whose body carries
 * `suspend_outcome: "not_started"`. Nothing was paused or saved by this call,
 * and the suspend may be sent again later. (The `507`, with
 * `code: "insufficient_storage"`, is a macOS computer whose Mac is short of
 * disk.)
 *
 * This does not say that the same idempotency key can be used again. After a
 * `503` or `507` from a macOS computer the key is spent and answers
 * `409 idempotency_outcome_unknown`: send the later attempt under a new key (a
 * call without `idempotencyKey` sends one). After any other refusal carrying
 * the field, the same key may be sent again.
 *
 * Without the field, a refused suspend may already have saved the computer's
 * session, and the status alone does not say whether saving began: read the
 * computer (`refresh()`) before any other lifecycle call, because `stop()`
 * discards a saved session.
 *
 * {@link isTransient} still answers false for a `503` here: whether to suspend
 * again is the caller's decision, as with {@link trialUnavailable}.
 */
export function suspendNotStarted(err: unknown): err is APIError {
  if (!(err instanceof APIError) || viaRedirect.has(err)) return false;
  if (err.status !== 400 && err.status !== 409 && err.status !== 503 && err.status !== 507) {
    return false;
  }
  return errorRecord(err.body)?.suspend_outcome === 'not_started';
}

/**
 * Errors from `setClipboard()`, `windowAction()` and `createBrowserConnection()`
 * answered `503` with the top-level `reason: "contention"`: the host was holding
 * as much guest-agent output as it has room for. The platform says it clears in
 * about a second and that sending the same request again is safe: a clipboard
 * write may have landed but writing the same text twice changes nothing, and a
 * window action or a browser connection refused this way was not sent to the
 * guest at all (no action carried out, no connection opened, no token issued).
 *
 * Kept by route rather than read from the body alone, because the same refusal
 * on other routes (a synchronous command, for one) is not safe to send again:
 * an error does not carry the path it answered, so only the call that made it
 * can say which route it was.
 */
const busyResendable = new WeakSet<APIError>();

/**
 * @internal Mark `err` as a busy `503` from a call that is safe to send again
 * (see {@link busyResendable}) when it is one, so {@link isTransient} answers
 * true for it. Anything else is left unmarked. Only the calls named there may
 * mark an error.
 */
export function markBusyResendable(err: unknown): void {
  if (!(err instanceof UnavailableError) || err.status !== 503 || viaRedirect.has(err)) return;
  const body = errorRecord(err.body);
  if (body?.reason === 'contention' && typeof body.error === 'string') {
    busyResendable.add(err);
  }
}

/**
 * @internal Whether a resumable upload's chunk write or status read was refused
 * with a `503` that staged nothing and that the platform says to wait out: the
 * host's upload buffers were all in use by other uploads (no `reason`), or its
 * guest-agent reply pool refused the command before sending it
 * (`reason: "contention"`, with a Retry-After). Read status and resend from its
 * offset after a short pause. A platform update's `draining`, any other reason,
 * and a body that reports a suspend are not this.
 */
export function uploadBusy(err: unknown): err is UnavailableError {
  if (!(err instanceof UnavailableError) || err.status !== 503 || viaRedirect.has(err)) {
    return false;
  }
  const body = errorRecord(err.body);
  if (!body || typeof body.error !== 'string') return false;
  if (Object.hasOwn(body, 'suspend_outcome')) return false;
  return body.reason === undefined || body.reason === null || body.reason === 'contention';
}

/**
 * The fields a body reports a run with — what it spent, what it did, the
 * thread it was kept in, the chat route's `agent` record. The draining refusal
 * is answered before any run and carries none of them, so a body with one is
 * not that refusal (OPL-6094).
 */
const RUN_RECORD_KEYS = ['usage', 'steps', 'steps_taken', 'cost_usd', 'thread_id', 'agent'];

/**
 * Errors built from a response that arrived through a redirect. This SDK asks
 * fetch not to follow one, but a `fetch` passed to the client may follow it
 * anyway, and then the answer is from wherever the redirect led — a proxy or
 * another service — rather than the platform's to the request this SDK sent.
 * Its retry advice is not the platform's, so {@link refusedWhileDraining}
 * declines it (OPL-6094).
 */
const viaRedirect = new WeakSet<APIError>();

/** @internal Mark `err` as built from a response that arrived through a redirect. */
export function markRedirected<T extends APIError>(err: T): T {
  viaRedirect.add(err);
  return err;
}

/**
 * The platform's one-word classification off a refusal body, or `undefined`.
 *
 * Shape-checked in the manner of {@link moveOffer} and for its reason: this
 * decides a retry policy, so a body whose `reason` is not a string has to read
 * as "no answer given" and fall back to what this SDK did before the key
 * existed. Any string is kept, unknown words included — the sets above are the
 * contract, and the raw word belongs to whoever is embedding this.
 */
function refusalReason(body: unknown): string | undefined {
  const record = errorRecord(body);
  const reason = record?.reason;
  if (typeof reason === 'string') return reason;
  const nested = errorRecord(record?.error)?.reason;
  return typeof nested === 'string' ? nested : undefined;
}

/** 401 — a credential was refused; reason/challenge may identify the classification. */
export class AuthenticationError extends APIError {
  override name = 'AuthenticationError';
}

/**
 * 402 — the account's plan does not cover this request.
 *
 * Raised for computer-count caps, per-computer size ceilings, account-wide RAM
 * and storage pools, and OS entitlements. Not a retry: `message` carries the
 * platform's explanation of which limit was hit, and a person has to act on
 * it. The API rate budget is not one of these: running out of it is a `429`,
 * {@link RateLimitError}.
 *
 * {@link APIError.code} says which refusal this is where the platform named
 * one: `PLAN_REQUIRED` (no plan, or a trial that has ended), `TRIAL_LIMIT` (the
 * trial does not allow this), `TRIAL_CREATES_USED` (its launches are spent) and
 * `STORAGE_OVER_PLAN` (the account stores more than its plan includes, past the
 * notice period).
 * None clears by sending it again.
 *
 * On the agent routes this is your plan refusing to resume a computer that was
 * suspended during an OpenAI run on your own model key. Their other 402s are
 * {@link ModelProviderError} (the model provider's) and
 * {@link InsufficientCreditsError} (AI credits).
 */
export class PlanLimitError extends APIError {
  override name = 'PlanLimitError';
}

/**
 * 402 — the account pays as it goes from prepaid credits, and its balance is
 * too low to start this: a create, start, restart, restore, resume, clone or
 * build.
 *
 * A {@link PlanLimitError}, so code that catches that keeps catching this. Told
 * apart by the body's `code`, `INSUFFICIENT_BALANCE`. Not a retry: the same
 * request succeeds once credits are added in Billing. Starting anything needs a
 * quarter of an hour of what it costs, and never less than $0.25.
 */
export class InsufficientBalanceError extends PlanLimitError {
  override name = 'InsufficientBalanceError';
  /** The spendable balance the platform saw, in USD micros, when it said. */
  readonly projectedMicros?: number;
  /** What starting this needed, in USD micros, when it said. */
  readonly requiredMicros?: number;
  constructor(
    message: string,
    status: number,
    body?: unknown,
    retryAfterMs?: number,
    metadata: ErrorMetadata = {},
  ) {
    super(message, status, body, retryAfterMs, metadata);
    const safe = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) ? v : undefined);
    this.projectedMicros = safe(errorRecord(body)?.projected_micros);
    this.requiredMicros = safe(errorRecord(body)?.required_micros);
  }
}

/** The body's `code` on a pay-as-you-go balance refusal. */
const INSUFFICIENT_BALANCE = 'INSUFFICIENT_BALANCE';

/**
 * A failure on the agent routes that the MODEL PROVIDER answered, not Mandala:
 * a 402, 404 or 413 the model API answered.
 *
 * The platform prefixes everything it relays from the model API with
 * `model API: `, and that is what `agent()` and `agentOnce()` tell it by. A
 * prefixed 402 is the model API's `billing_error` for the key you passed, so
 * the fix is on that account and not on your plan; a 404 is usually a model
 * name the provider does not know, and a 413 a request it found too large.
 *
 * The platform's own refusals on these routes carry no prefix and keep their
 * classes: {@link NotFoundError}, {@link TooLargeError}, and for a 402
 * {@link PlanLimitError}, your plan refusing to resume a computer that was
 * suspended during an OpenAI run. A funded run the account's AI credits cannot
 * start is a 402 carrying `top_up_url`, an {@link InsufficientCreditsError}.
 *
 * Not transient: {@link isTransient} answers false, as it does for every 402,
 * 404 and 413. {@link APIError.body} carries what the run had already spent
 * and done.
 */
export class ModelProviderError extends APIError {
  override name = 'ModelProviderError';
}

/**
 * 402 on the agent routes — a FUNDED run (one sent without `modelKey`) could
 * not start, because the account's available Mandala AI credits do not cover
 * its first model call.
 *
 * The platform's own refusal, told apart from the model provider's
 * ({@link ModelProviderError}) by the `top_up_url` it carries: the billing page
 * where credits are added, which {@link InsufficientCreditsError.topUpUrl}
 * holds as a link. Raised by `agent()`, `agentStream()` and `agentOnce()`
 * whether it arrived as the response or as the run's `error` frame.
 *
 * A run that runs out of credits AFTER it started is not this: it ends normally
 * with `stop: 'credits_exhausted'`, and its steps stand.
 *
 * Not transient: {@link isTransient} answers false, as it does for every 402.
 * Add credits, or run on your own key. Just after a plan renews, the new
 * period's grant may only be waiting for its invoice to be paid:
 * `client.credits.read()` then shows `grant.grantedMicros` 0.
 */
export class InsufficientCreditsError extends APIError {
  override name = 'InsufficientCreditsError';
  /**
   * Where to add credits: the platform's `top_up_url`, as an absolute link —
   * resolved against the client's base URL when the platform sent a path.
   * `undefined` only if what it sent cannot be made into an `http(s)` link;
   * the value as sent is still on {@link APIError.body}.
   */
  readonly topUpUrl?: string;
  constructor(
    message: string,
    status: number,
    body?: unknown,
    retryAfterMs?: number,
    metadata: ErrorMetadata = {},
    topUpUrl?: string,
  ) {
    super(message, status, body, retryAfterMs, metadata);
    this.topUpUrl = topUpUrl;
  }
}

/**
 * The page to add credits on, as a link a person can open.
 *
 * The platform sends the billing page's path (`/billing`), which lives on the
 * same origin as the API, so it is resolved against the client's base URL.
 * Only an `http(s)` result is kept; anything else, or a relative path with no
 * base to resolve it against, is `undefined` rather than a link nobody can
 * follow.
 */
export function topUpLink(v: unknown, baseUrl?: string): string | undefined {
  if (typeof v !== 'string' || !v.trim()) return undefined;
  try {
    const url = new URL(v.trim(), baseUrl);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** The sentence a relayed model-provider 402 is raised with. */
export const MODEL_BILLING_MESSAGE =
  'the model provider refused billing on the account behind X-Model-Key ' +
  '(not a Mandala plan limit)';

/**
 * The prefix the platform puts on a failure it relays from the model API on the
 * agent routes. Its own refusals there (no such computer, not running, already
 * driven, revoked, a request body too large, its own rate limit) carry none, so
 * this is what tells a status the model API answered from the same status
 * answered by the platform. Identical to `_MODEL_API_PREFIX` in
 * mandala-computer-python.
 */
const MODEL_API_PREFIX = 'model API: ';

/**
 * Whether an agent route's failure is the model API's own, relayed.
 *
 * Read off the body: a non-streaming answer's JSON body, or the `error` frame a
 * stream reported, which `agent()` hands over as the body. Either way it is the
 * platform's `error` text, and the platform prefixes only what the model API
 * said.
 */
function relayedFromModel(err: APIError): boolean {
  const message = errorRecord(err.body)?.error;
  return typeof message === 'string' && message.startsWith(MODEL_API_PREFIX);
}

/**
 * Whether a failed run's body lists steps it had already completed: a stream's
 * error frame calls them `steps`, a non-streaming refusal `steps_taken`, and
 * only a non-empty list counts — a count under `steps` is not a record of
 * actions. Identical to `_reports_steps` in mandala-computer-python.
 */
export function reportsSteps(body: unknown): boolean {
  const record = errorRecord(body);
  return ['steps', 'steps_taken'].some((name) => {
    const value = record?.[name];
    return Array.isArray(value) && value.length > 0;
  });
}

/**
 * The relayed model 429s {@link agentRouteError} rebuilt after the run had
 * already taken steps on the desktop. {@link isTransient} reads it and answers
 * false: sending the prompt again would repeat those steps. A mark rather than
 * a second copy of the rule, so the route that knows the run and the predicate
 * that answers for it cannot come to disagree; the counterpart of
 * `_after_agent_steps` in mandala-computer-python (OPL-5446).
 */
const afterAgentSteps = new WeakSet<APIError>();

/**
 * Refusals of a request that may have partly run, so {@link isTransient}
 * answers false whatever their class: an OpenAI input batch whose answer could
 * not be read as a refusal before dispatch (see
 * {@link Computer.inputBatch}). A mark rather than a class, so the error keeps
 * the status table's class and everything a caller already branches on.
 */
const replayUnsafe = new WeakSet<APIError>();

/** @internal Mark `err` as a request that may have partly run. */
export function markReplayUnsafe<T extends APIError>(err: T): T {
  replayUnsafe.add(err);
  return err;
}

/**
 * The sentence the platform reports a funded run's provider failure with: its
 * own fixed words in place of the provider's, which never leave the platform,
 * over the provider's status. The funded counterpart of `model API: `, and
 * read the same way — a match is a failure of the platform's AI service
 * rather than of the computer, the request or the caller's credential, and no
 * match leaves the status table's answer standing.
 */
const FUNDED_UNAVAILABLE = 'Mandala AI is unavailable';

/** Statuses whose table class would blame the caller, the computer or the plan. */
const FUNDED_MISLEADING: ReadonlySet<number> = new Set([401, 402, 403, 404, 413]);

/**
 * What {@link agentRouteError} needs to know about the run, beyond its error.
 */
export type AgentRunContext = {
  /** The run was sent without `X-Model-Key`, so it ran on AI credits. */
  funded?: boolean;
  /** The client's base URL, which a `top_up_url` path is resolved against. */
  baseUrl?: string;
};

/**
 * The class an agent route's status deserves, where it is not the table's.
 * The same mapping as `_agent_route_error` in mandala-computer-python.
 *
 * - A 402 carrying `top_up_url` becomes an {@link InsufficientCreditsError}:
 *   the platform refusing a funded run the account's credits cannot start.
 * - A 402 the model API answered (see {@link relayedFromModel}) becomes a
 *   {@link ModelProviderError}: it is the `billing_error` for the account behind
 *   `X-Model-Key`. An unprefixed one is the platform's own, the plan refusing to
 *   resume a computer suspended during an OpenAI run, and is returned unchanged
 *   as {@link PlanLimitError}. On a FUNDED run a 402 without `top_up_url` is a
 *   plain {@link APIError} with the platform's own sentence.
 * - On a funded run, a 401, 403, 404 or 413 reported as
 *   `Mandala AI is unavailable` — the platform's AI service failing over its
 *   provider's status — is a plain {@link APIError} too, not the class that
 *   would blame the caller's credential, the computer or the request.
 * - A 404 or 413 the model API answered (see {@link relayedFromModel}) becomes
 *   a {@link ModelProviderError} rather than a {@link NotFoundError} or
 *   {@link TooLargeError}. An unprefixed one is the platform's own and is
 *   returned unchanged.
 * - A 429 the model API answered stays a {@link RateLimitError}, but without
 *   `limit`, `remaining` and `resetSeconds`: those come from the platform's
 *   `RateLimit-*` headers and describe the caller's Mandala budget, which is
 *   not what refused the call. `retryAfterMs` is kept: the platform forwards
 *   the model API's own wait, when it named one, as `Retry-After`. The
 *   platform's own 429 keeps its budget fields. When the run had already taken
 *   steps — listed in the body, or `stepsSeen` step events the stream delivered
 *   before the failure — the rebuilt error is also marked so that
 *   {@link isTransient} answers false for it: the steps are on the desktop and
 *   sending the same prompt again would repeat them. Before any step it stays
 *   transient. This is the one place the mark is set (OPL-5446). On a FUNDED
 *   run, whose provider failures are reported in the platform's own words
 *   without the prefix, an unprefixed 429 after steps is returned unchanged
 *   but marked the same way, for the same reason.
 * - A 504 {@link GatewayTimeoutError} whose JSON body carries `steps_taken` or
 *   `usage` becomes a plain {@link APIError}. That is the platform relaying the
 *   model API's `timeout_error` on a failed `agentOnce()` run, not a hop that
 *   stopped waiting — the class {@link errorForEventStatus} already gives the
 *   same 504 reported mid-stream. A body-less 504 (or one without either
 *   field), and a 524, stay {@link GatewayTimeoutError}: that is a proxy giving
 *   up, and the run went with the connection.
 *
 * Every other error is returned unchanged. A rebuilt one keeps the original's
 * body (and so its `reason`, `code` and `operationId`), `retryAfterMs`,
 * `requestId`, `allow`, `wwwAuthenticate`, `method` and `idempotencyKey`.
 */
export function agentRouteError(err: APIError, stepsSeen = 0, run: AgentRunContext = {}): APIError {
  if (err instanceof ModelProviderError || err instanceof InsufficientCreditsError) return err;
  const metadata: ErrorMetadata = {
    requestId: err.requestId,
    allow: err.allow,
    wwwAuthenticate: err.wwwAuthenticate,
    method: err.method,
  };
  let rebuilt: APIError;
  const topUp = errorRecord(err.body)?.top_up_url;
  if (err.status === 402 && typeof topUp === 'string' && topUp.trim()) {
    const link = topUpLink(topUp, run.baseUrl);
    rebuilt = new InsufficientCreditsError(
      link ? `${err.message} (add credits at ${link})` : err.message,
      err.status,
      err.body,
      err.retryAfterMs,
      metadata,
      link,
    );
  } else if (
    run.funded &&
    (err.status === 402 ||
      (FUNDED_MISLEADING.has(err.status) && errorRecord(err.body)?.error === FUNDED_UNAVAILABLE))
  ) {
    // The platform's AI service failing a funded run, over its provider's
    // status. Not the table's class: an AuthenticationError would blame the
    // caller's API key, a NotFoundError the computer, a TooLargeError the
    // request and a PlanLimitError the plan, and none of them is the cause.
    // A funded 402 without `top_up_url` is this whatever it says: no plan
    // limit refuses inside a run, and there is no key of the caller's to bill.
    rebuilt = new APIError(err.message, err.status, err.body, err.retryAfterMs, metadata);
  } else if (err.status === 402 && relayedFromModel(err)) {
    rebuilt = new ModelProviderError(
      `${MODEL_BILLING_MESSAGE}: ${err.message}`,
      err.status,
      err.body,
      err.retryAfterMs,
      metadata,
    );
  } else if ((err.status === 404 || err.status === 413) && relayedFromModel(err)) {
    rebuilt = new ModelProviderError(err.message, err.status, err.body, err.retryAfterMs, metadata);
  } else if (err.status === 429 && relayedFromModel(err)) {
    // No `rateLimit` in the metadata, so limit, remaining and resetSeconds are
    // left undefined.
    rebuilt = new RateLimitError(err.message, err.status, err.body, err.retryAfterMs, metadata);
    if (stepsSeen > 0 || reportsSteps(err.body)) afterAgentSteps.add(rebuilt);
  } else if (err.status === 429 && run.funded && (stepsSeen > 0 || reportsSteps(err.body))) {
    // A funded run reports its provider's failures in the platform's own
    // words, without the prefix, so the branch above cannot see this one. It
    // is the same 429 all the same — the platform's own budget ends a run that
    // has started with `stop: 'rate_limited'`, not with an error — and a run
    // that has acted repeats those actions if it is replayed. The class and
    // its fields are left as they came.
    afterAgentSteps.add(err);
    return err;
  } else if (
    err.status === 504 &&
    err instanceof GatewayTimeoutError &&
    errorRecord(err.body) !== undefined &&
    ('steps_taken' in (err.body as object) || 'usage' in (err.body as object))
  ) {
    rebuilt = new APIError(err.message, err.status, err.body, err.retryAfterMs, metadata);
  } else {
    return err;
  }
  rebuilt.idempotencyKey = err.idempotencyKey;
  return rebuilt;
}

/**
 * An OpenAI input batch that STOPPED PART-WAY: some of its actions ran.
 *
 * Raised by {@link Computer.inputBatch} when the platform answers with the
 * batch's own result rather than an ordinary refusal — execution began and
 * stopped at {@link InputBatchError.result}`.failedIndex`, after `completed`
 * actions that are on the desktop. The failing action may have partly applied.
 * `status` is the HTTP status the platform answered with (409 for a computer
 * that stopped running, 502 or 503 for a guest or monitor that failed, and so
 * on).
 *
 * A refusal before any action was sent — a malformed batch, a computer that is
 * not running, the input lane busy — is NOT this: it is the ordinary error for
 * its status, and nothing was done.
 *
 * NEVER SEND THE SAME BATCH AGAIN AUTOMATICALLY. Replaying it repeats every
 * completed action. Take a fresh screenshot and decide what is left to do.
 * {@link isTransient} answers false for this class, whatever its status.
 */
export class InputBatchError extends APIError {
  override name = 'InputBatchError';
  constructor(
    message: string,
    status: number,
    body: unknown,
    /** The batch as far as it went: `ok: false`, `completed`, `failedIndex`, `error`, `results`. */
    readonly result: InputBatchResult,
    metadata: ErrorMetadata = {},
  ) {
    super(message, status, body, undefined, metadata);
  }
}

/**
 * 403 — the credential was recognised but the call is not allowed.
 *
 * Causes: a role too low; a suspended account or person, or a lost membership
 * (`reason: 'revoked'`); an unverified email address; the key's own
 * restrictions (workspace-confined, limited to specific computers, expiring,
 * or a guest token); an unaccepted macOS licence
 * (`code: 'MACOS_LICENCE_REQUIRED'`) or a plan that cannot run macOS
 * (`code: 'MACOS_PLAN_REQUIRED'`); two-factor authentication required but not
 * set up (`code: 'MFA_REQUIRED'`, `reason: 'revoked'`), which clears once the
 * person sets up a factor; or an account policy that turns the feature off.
 * Read `err.code`, `err.reason` and the message to tell them apart. Sending
 * the same call again does not help.
 */
export class PermissionDeniedError extends APIError {
  override name = 'PermissionDeniedError';
}

/**
 * 404 — no such computer, snapshot, guest file, or route.
 *
 * Tenant scoping is enforced server-side, so another account's resource is
 * reported as missing rather than forbidden — existence is not leaked.
 */
export class NotFoundError extends APIError {
  override name = 'NotFoundError';
}

/** 405 — the path does not accept this method. See the received Allow header. */
export class MethodNotAllowedError extends APIError {
  override name = 'MethodNotAllowedError';
}

/**
 * 409 — refused for the state something is in.
 *
 * Many of these clear without anybody doing anything, and then the answer is to
 * wait and try again rather than to change the request: something is in flight
 * that this operation cannot run alongside:
 *
 * - the computer's disk is still being copied from a snapshot or another
 *   computer (see {@link Computer.waitUntilBuilt})
 * - a snapshot of it is being taken, or one is already being taken
 * - it is already being deleted
 * - a purge was confirmed against a set of snapshots that has since changed
 * - the guest agent has not answered yet, in the first seconds of a start — so
 *   retrying is the remedy, and giving up here abandons a machine that was
 *   about to answer
 * - another operation is holding that computer's guest agent
 * - a restart was asked of a computer with a suspended session, or a suspend of
 *   one that is not running
 *
 * A guest agent that stays silent past its boot window stops being a conflict
 * and becomes a 502. That used to be load-bearing here — the note said a retry
 * loop on this "terminates rather than being told still booting forever", and
 * it was the strongest argument for treating 502 as fatal.
 *
 * It does not survive reading the loop it describes.
 * {@link Computer.waitForGuest} is the only wait that ever sees a guest 502,
 * and it retried one all along, because an agent that is merely slow answers
 * 502 for its first seconds too. The two claims were never about the same
 * request. What actually terminates a guest wait is its DEADLINE, which every
 * wait here has and which no status can extend (OPL-3724).
 *
 * NEARLY, and the exception is {@link MoveRequiredError}. Whether a 409 clears
 * is a property of the body rather than of the status: a refusal that clears
 * describes a passing state, and one that does not describes a decision about
 * the request. This class said "every one" and {@link isTransient} agreed with
 * it, which made a resize past what a host can run retry forever.
 *
 * The other exception could not be given a class, because it is the same
 * refusal on several routes: a guest call against a computer that is not
 * running. {@link APIError.reason} is how those are told apart now — the word
 * the platform added for the purpose, and the one its reference says to switch
 * on rather than the sentence, which is prose and is rewritten.
 *
 * And most of the rest are decisions: a public URL label that is taken, a
 * plan's limit reached, a webhook that is disabled, an SSH key already
 * registered. None of those carries a word, and the platform says an absent
 * word is no classification rather than "passing", so {@link isTransient} calls
 * a 409 without a transient `reason` final unless its {@link APIError.code} is
 * one that clears by itself (`idempotency_in_progress`, `WORKSPACE_MOVING`) —
 * OPL-5973. Read {@link APIError.code} to tell the decisions apart.
 *
 * A few reasonless 409s can still end without a change from you.
 * {@link isTransient} answers false for them on purpose, because sending the
 * same request in a loop is not the remedy:
 *
 * - `code: "TRIAL_CREATE_PENDING"` — a trial's computer is still being created.
 *   Wait for that computer and do not create again: a resend after it finishes
 *   makes a second one.
 * - `code: "store_not_encrypted"` on a create or a clone — a host could not
 *   verify that its storage is encrypted, and nothing was made. A create sent
 *   again may be placed on another host and work, so try once or twice, not in a
 *   loop. A clone works only once the host holding its source is verified again,
 *   so try that later.
 * - A macOS create with no `code`, whose message begins `The Mac assigned to
 *   this account` — nothing was created. When that Mac is taking no new
 *   computers or is not answering, a create sent later can succeed once it is
 *   back in service; sending it again at once answers the same. When the message
 *   says it is no longer registered, or is not registered as a Mac, contact
 *   support.
 */
export class ConflictError extends APIError {
  override name = 'ConflictError';
}

/**
 * The 409 that is an OFFER: this resize needs the computer moved first.
 *
 * `PATCH computers/:id` growing `ramMb` past what the computer's current host
 * can run answers 409 with a `move` object on the body rather than only a
 * sentence. It is not a dead end — another host in the same region may be able
 * to run that size, and {@link Computer.relocate} is how a caller agrees to go
 * there.
 *
 * {@link movePossible} is the whole branch, and it is read off the body here so
 * that no caller has to: `move.required` is true either way, and it is the
 * second field that decides whether there is anything to do.
 *
 * - `true` — somewhere in the region can run it. {@link Computer.relocate} with the
 *   same sizing arguments moves the computer and applies the size on arrival.
 *   It copies the disk to different hardware, so it is a separate call rather
 *   than something a resize does to you quietly, and the computer has to be
 *   stopped.
 * - `false` — nothing in the region can run that size at all. There is nowhere
 *   to move to; ask for less.
 *
 * NOT transient either way. The host cannot run that size and will not grow, so
 * the same request answers the same way for as long as the computer is where it
 * is. That is why this has a class at all: it is a {@link ConflictError} by
 * status and the opposite of one by nature.
 */
export class MoveRequiredError extends ConflictError {
  override name = 'MoveRequiredError';
  constructor(
    message: string,
    status: number,
    body: unknown,
    /** Whether a host in this region could run the size that was asked for. */
    readonly movePossible: boolean,
    retryAfterMs?: number,
    metadata: ErrorMetadata = {},
  ) {
    super(message, status, body, retryAfterMs, metadata);
  }
}

/**
 * The 409 a create-only upload gets when the path is already taken.
 *
 * `writeFile(path, data, { overwrite: false })` asks the platform to create the
 * file only if nothing is at `path`. When something is, the answer is 409 with
 * `reason: "exists"` and this request wrote NOTHING — the file that was there is
 * untouched. Its own class for the reason {@link MoveRequiredError} has one: it
 * is a {@link ConflictError} by status and the opposite of one by nature. A
 * conflict clears by waiting; this clears only when the caller decides — pick
 * another path, or send the write again without `overwrite: false` to replace
 * the file on purpose. {@link isTransient} says no to it.
 *
 * A subclass, so `catch (e) { if (e instanceof ConflictError) }` written before
 * this existed still catches it.
 *
 * "Nothing written" is about THIS request. A create-only upload whose earlier
 * attempt lost its response may well have written the file itself, and the
 * retry then meets its own file here. If an earlier attempt's outcome was
 * unknown, read the file and compare before choosing another path or
 * overwriting.
 *
 * Raised only for the platform's explicit `reason: "exists"`, so the class is
 * the claim: something is at the path. `POST /templates` sends the same word for
 * a ref already spoken for, which is this class too: there the path is the ref,
 * and the fix is a new `metadata.version`. A create-only 409 whose reason could
 * not be read is {@link CreateOnlyConflictError} instead, which claims nothing
 * about the path.
 */
export class FileExistsError extends ConflictError {
  override name = 'FileExistsError';
}

/**
 * A create-only upload refused with 409 whose reason could not be read.
 *
 * `writeFile(path, data, { overwrite: false })` is answered 409 `exists`
 * ({@link FileExistsError}) or 409 `unsupported` when it is refused. A 409 can
 * also arrive with no usable reason: the body interrupted in flight, empty, a
 * proxy's page instead of the platform's JSON, or JSON whose `reason` is
 * missing, not a string, or blank. That refusal is raised as this class, with
 * {@link APIError.reason} `undefined` and a message saying the reason is
 * unknown. It does NOT say the path is taken, and it does not say whether the
 * write landed: the answer did not come from a refusal this SDK can read.
 *
 * Final, not transient: {@link isTransient} says no to it. Sending the same
 * create-only write again repeats a refusal that was not said to clear, and a
 * delayed retry after the path is cleared could create the file when no one
 * expected it. Read the path to find out what is there before deciding. The
 * raw body is kept on {@link APIError.body} for diagnostics.
 *
 * A subclass of {@link ConflictError}, so `instanceof ConflictError` still
 * catches it.
 */
export class CreateOnlyConflictError extends ConflictError {
  override name = 'CreateOnlyConflictError';
}

/**
 * A `noWake` file transfer refused because the computer is not running.
 *
 * `readFile(path, { noWake: true })` and `writeFile(..., { noWake: true })`
 * ask the platform NOT to resume a suspended computer for the transfer. One
 * that is not running is refused with 409, with `reason: "unavailable"` or
 * with no `reason` at all (a body cut short, or a platform that sends none).
 * Either way it never clears by waiting: start the computer, or drop
 * `noWake`. So the request's own context decides what the status alone
 * cannot, the way {@link CreateOnlyConflictError} is decided, and `reason` is
 * kept as it came (`"unavailable"`, or `undefined`). A 409 carrying any other
 * word keeps the platform's classification instead. A create-only `noWake`
 * upload refused with no word at all is a {@link CreateOnlyConflictError}, the
 * class that claims less.
 *
 * A subclass of {@link ConflictError}, so `instanceof ConflictError` still
 * catches it.
 */
export class ComputerNotRunningError extends ConflictError {
  override name = 'ComputerNotRunningError';
}

/**
 * The `move` object the platform puts on that refusal, if this body has one.
 *
 * Shape-checked rather than trusted, because it decides both a retry policy and
 * what a caller is told to do next: a body whose `move` is a string, or an
 * object with no boolean `possible`, must read as "not that refusal" rather
 * than as a move that is impossible. Absent and malformed get the same answer,
 * and it is the conservative one — an ordinary {@link ConflictError}, which is
 * what this was before.
 */
function moveOffer(body: unknown): { possible: boolean } | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const move = (body as { move?: unknown }).move;
  if (!move || typeof move !== 'object') return undefined;
  const { required, possible } = move as { required?: unknown; possible?: unknown };
  if (required !== true || typeof possible !== 'boolean') return undefined;
  return { possible };
}

/**
 * 413 — what was sent (or asked for) is past a size limit.
 *
 * Request bodies have a general cap. Command execution takes a larger body,
 * and some routes take less. The clipboard, template documents and single file
 * transfers have limits of their own. The message names the limit that
 * applied. On any route other than a file transfer, send a smaller body.
 *
 * For a file download the ceiling is on one transfer, not on the file: the bytes cross the
 * guest agent in chunks and one request holds that channel for as long as it
 * takes. On a download it is therefore not a dead end — {@link
 * Computer.readFileChunks} pages a file of any size through it, and
 * {@link Computer.readFilePart} reads one window — which is why this is its own
 * class rather than a bare {@link APIError}: a caller who cannot tell a 413
 * from a 400 has no reason to look for the way past it.
 *
 * For an upload the ceiling is on one {@link Computer.writeFile} request. To a
 * Linux computer whose image has `/usr/bin/python3`,
 * {@link Computer.uploadFile} sends a file of up to 2 GiB in chunks and
 * publishes it as one file ({@link Computer.writeFileChunk} is the same upload
 * one chunk at a time). Where that is not available (a computer that is not
 * Linux, or a file over 2 GiB), the sender has to split the file.
 */
export class TooLargeError extends APIError {
  override name = 'TooLargeError';
}

/**
 * 416 — the range named no byte the file has.
 *
 * `total` is the file's real length, off the refusal's own `Content-Range`.
 * That number is the entire value of this status: the caller asked a question
 * about a file whose size they did not know, and it is the one answer that lets
 * them ask again correctly rather than guess. Reaching it used to mean parsing
 * a header off an error nobody had a class for.
 *
 * Absent only where the response did not carry a readable one — which this
 * platform always does, and something in front of it might not.
 */
export class RangeNotSatisfiableError extends APIError {
  override name = 'RangeNotSatisfiableError';
  constructor(
    message: string,
    status: number,
    body?: unknown,
    readonly total?: number,
    retryAfterMs?: number,
    metadata: ErrorMetadata = {},
  ) {
    super(message, status, body, retryAfterMs, metadata);
  }
}

/**
 * 429 — the request is valid, but the caller has exhausted a temporary rate budget.
 *
 * `retryAfterMs` is present when the platform supplied a valid `Retry-After`
 * header. Wait helpers honour it rather than immediately adding more load.
 *
 * `limit`, `remaining` and `resetSeconds` are the refusal's `RateLimit-*`
 * headers — see {@link RateLimitInfo}. The platform sends them on successful
 * metered responses too; this SDK does not surface those, and a caller who
 * wants them reads them in a `fetch` passed to the client (see the README).
 *
 * On `agent()` and `agentOnce()`, a 429 whose `error` starts `model API: ` is
 * the model provider's rate limit, relayed, and all three are `undefined`: the
 * headers describe the caller's Mandala budget, which did not refuse it.
 * `retryAfterMs` is the model API's own wait, forwarded, when it named one.
 * The platform's own 429 on those routes keeps all three. Such a relayed 429
 * after the run had already taken steps is not {@link isTransient}: waiting is
 * the remedy for the limit, but sending the same prompt again repeats the steps.
 */
export class RateLimitError extends APIError {
  override name = 'RateLimitError';
  /** `RateLimit-Limit`: the budget binding on the request, when sent. */
  readonly limit?: number;
  /** `RateLimit-Remaining`: what was left of it, when sent. */
  readonly remaining?: number;
  /** `RateLimit-Reset`: seconds until it has refilled, when sent. */
  readonly resetSeconds?: number;
  constructor(
    message: string,
    status: number,
    body?: unknown,
    retryAfterMs?: number,
    metadata: ErrorMetadata = {},
  ) {
    super(message, status, body, retryAfterMs, metadata);
    this.limit = metadata.rateLimit?.limit;
    this.remaining = metadata.rateLimit?.remaining;
    this.resetSeconds = metadata.rateLimit?.resetSeconds;
  }
}

/**
 * 503 — a hypervisor could not be reached, so an inventory would be short.
 *
 * The platform fails closed about this by design: `GET /computers`,
 * `GET /snapshots` and `GET /builds` are fan-outs across the fleet, and a short
 * list reads exactly like the missing rows were deleted. Pass `allowPartial` to
 * opt into a short answer that says it is short — see {@link Listing}.
 *
 * Three listings, not two, since OPL-3840. The builds one always answered this
 * way and until then documented no way out, which made a build listing strictly
 * less available than a computer listing.
 *
 * On the calls that start an agent run — {@link Computer.agent},
 * {@link Computer.agentStream}, {@link Computer.agentOnce} and
 * `agentRuns.start()` — a 503 with `reason: "draining"` and a `retryAfterMs` is
 * the platform refusing new runs for a few minutes while it updates
 * (OPL-6094). It comes before anything starts, so nothing ran or was charged,
 * and {@link isTransient} answers true for it: send the same request again
 * after `retryAfterMs`. A client constructed with `retries` does that itself,
 * within the same budget.
 *
 * A 503 with a `code` of `TRIAL_FULL` or `TRIAL_UNAVAILABLE` is a trial's create,
 * start or restart refused before it was sent anywhere: see
 * {@link trialUnavailable}.
 *
 * A 503 with a `code` of `host_full` is a macOS create or clone refused because
 * the account's Mac is full (at most two computers, each one's memory kept aside
 * until it is deleted, running or not). Nothing was created. Sending it again
 * answers the same until one of the account's macOS computers is deleted or, for
 * a create short of memory, less `ramMb` is asked for; stopping or suspending
 * one does not help.
 */
export class UnavailableError extends APIError {
  override name = 'UnavailableError';
}

/**
 * 504, 524 — a deadline passed before an answer came. Two sources share it.
 *
 * A 504 that carries a structured `error` (and possibly a `code`) is the
 * platform's own deadline: a window action the guest accepted but did not
 * report on, or an artifact read, capture or delete, or a result capture, that
 * ran past its time limit. `err.message` is the platform's text. The action may
 * already have happened, so check the current state before sending it again.
 *
 * A 524, or a 504 with no structured body, is a proxy in front of the platform
 * giving up before it answered. Not a refusal, and not the platform's answer at
 * all. Nothing was cancelled, except an `agentOnce()` run, which stops when its
 * connection drops; what ended was one hop's willingness to hold a
 * connection open with no response crossing it. Usually the platform has the
 * request and is still working on it — but only usually, because a 504 can
 * also come from a hop that never reached it, and the status alone does not
 * say which hop wrote it.
 *
 * Deliberately absent from {@link isTransient} in both cases, which is a change
 * from nothing: neither status was transient before this class existed either.
 * In the proxy case, retrying the same call unchanged reproduces it exactly, at
 * the same place, because the hop that gave up never saw how long the caller
 * asked to wait. The rest of this note is about that proxy case.
 *
 * Most often the call is a foreground {@link Computer.exec}, which sends nothing
 * until the command ends. On a Linux computer use
 * {@link Computer.execBackground} for longer commands: it answers as soon as the
 * command has started.
 *
 * The abandoned command keeps running, which is why the next call on the same
 * computer often raises {@link ConflictError} — the guest agent is still busy
 * with it. That is this failure continuing, not a second one.
 *
 * Not raised for the 504 `agentOnce()` gets when the model API timed out: the
 * platform relays that with the run's `usage` and `steps_taken` in the body,
 * so it answered and nothing was cut, and it is a plain {@link APIError}, as
 * the same 504 reported mid-stream on `agent()` is. A body-less 504 or a 524
 * on `agentOnce()` is still this: a proxy cut the request, and the run went
 * with the connection.
 */
export class GatewayTimeoutError extends APIError {
  override name = 'GatewayTimeoutError';
}

/**
 * 521-523 — a proxy in front of the platform could not reach it.
 *
 * The rest of what an edge generates on its own, and the same defect as
 * {@link GatewayTimeoutError} a few statuses along: with no class and no written
 * message these fell through to the bare `HTTP 522`, which names no cause, no
 * culprit and no way out.
 *
 * A different event from a gateway timeout, which is why it is a different type
 * rather than more entries on that one. These usually mean the request never
 * arrived, but do not guarantee that nothing started: a 522 can also be a
 * connection that timed out after it was established. Bytes already on the
 * wire are not unsent because the answer never came back. Check whether the
 * first attempt took effect before repeating anything that creates.
 *
 * mandala-computer-mcp reached this first and argued the divergence the other
 * way: that a developer-facing client did not need it, because its messages are
 * read by a person who can go and look up what a 523 is, while a model cannot.
 * The counter is what this SDK is for. It is an agent SDK — its errors are fed
 * to models routinely, by the frameworks it exists to be used from — so the
 * audience that cannot look up a 523 is on this side of the line too. And a
 * person seeing `HTTP 522` is not much better served: the 52x range is Cloudflare's
 * own numbering, and nothing about it is guessable from the number.
 */
export class OriginUnreachableError extends APIError {
  override name = 'OriginUnreachableError';
}

/**
 * 520 — the platform answered a proxy with something it could not read.
 *
 * Sits between the other two and must not be filed with either, because the
 * question a caller is really asking is whether their work happened. As with
 * other proxy failures, the outcome is unknown.
 *
 * A 524 can leave work running after the proxy gives up. 521-523 usually mean
 * the request never arrived, but cannot prove that nothing started. A 520 means
 * the platform answered with an empty, unknown or oversized response, so the
 * request may have been carried out in full, in part, or not at all.
 *
 * Which makes a blind retry the thing to be careful about. Re-sending a read
 * costs nothing; re-sending a create can leave two computers where one was
 * meant, both consuming resources, on the strength of a failure that said the first never
 * happened.
 *
 * It was filed with {@link OriginUnreachableError} at first, on the reading that
 * the whole 52x range is the edge failing to reach the platform. It is not, and
 * the message that came with it — "the request never arrived, so nothing was
 * started" — was exactly the confident falsehood this work exists to remove,
 * pointed the other way.
 */
export class OriginResponseError extends APIError {
  override name = 'OriginResponseError';
}

/**
 * 525, 526 — a proxy and the platform could not agree on TLS.
 *
 * Split from {@link OriginUnreachableError}, which it used to share, because the
 * two need opposite answers to "should I try again". An unreachable origin is a
 * passing outage; an expired or mismatched certificate fails identically on
 * every retry, and is a deployment somebody has to go and fix.
 *
 * Neither is in {@link isTransient}, so nothing about retrying changes here —
 * this SDK gives up on both. What changes is that a caller can now tell them
 * apart, which matters because only one of them is worth waiting on at all.
 */
export class OriginTLSError extends APIError {
  override name = 'OriginTLSError';
}

/**
 * The platform accepted a call to finish in the background (202) and named no
 * operation to wait on, so this client cannot tell when, or whether, it ended.
 *
 * Raised by `snapshots.restore()` when it was asked to wait (the default): the
 * restore may still be running, or may have failed, and nothing in the answer
 * says which. Read the computer for how it ended. {@link idempotencyKey} is
 * the key the call was sent with: sending the same call again under it gets
 * the platform's first answer rather than starting a second restore. {@link
 * raw} is that answer. Not transient: waiting again cannot learn more.
 */
export class AcceptedUnconfirmedError extends MandalaError {
  override name = 'AcceptedUnconfirmedError';
  /** This error's code, the same in the CLI's error output. */
  readonly code = 'accepted_unconfirmed';
  constructor(
    message: string,
    /** The platform's answer, as it came. */
    readonly raw: Record<string, unknown>,
    idempotencyKey: string,
  ) {
    super(message);
    this.idempotencyKey = idempotencyKey;
  }
}

/**
 * A wait was cancelled after the call it was waiting on had been sent.
 *
 * What `snapshots.restore()` rejects with when its `signal` aborts once the
 * restore has been sent. Cancelling stopped the wait, not the call:
 * {@link idempotencyKey} and {@link operationId} are that call's own, so read
 * the operation for how it ended, and send the call again only under that key.
 * Cancelled before the platform answered, it has no {@link operationId}: the
 * call may have been received and may still be running, so look for its
 * operation with `operations.list({ idempotencyKey })`.
 * `cause` is the signal's reason (an `AbortError`, the `TimeoutError` of an
 * `AbortSignal.timeout()`, or whatever it was aborted with), never written to,
 * since one signal can cancel several calls. Its `name` is `AbortError`, so
 * code that recognises a cancellation by name still does.
 */
export class WaitCancelledError extends MandalaError {
  override name = 'AbortError';
}

/**
 * A wait for a call the platform had accepted failed with something this SDK
 * did not raise: what a custom `fetch` rejected a poll with, a `TypeError`, or
 * an abort that was not the caller's own `signal`.
 *
 * What `snapshots.restore()` rejects with in that case, with the failure as
 * `cause`. The call was accepted and may still be running:
 * {@link idempotencyKey} and {@link operationId} are its own, so read the
 * operation for how it ended, and send the call again only under that key.
 * Not a cancellation, and not transient.
 */
export class WaitFailedError extends MandalaError {
  override name = 'WaitFailedError';
}

/** A wait helper gave up before the computer reached the expected state. */
export class TimeoutError extends MandalaError {
  override name = 'TimeoutError';
}

/**
 * A lifecycle operation {@link Operations.wait} was watching ended `failed`.
 *
 * Not an {@link APIError}: every request succeeded, and what failed is the step
 * the platform was taking — a create that built a computer which would not
 * boot, a clone whose disk copy did not finish, a move that went nowhere. So
 * {@link isTransient} says no to it, and waiting again answers the same, except
 * for a create or clone whose code is `lost`: it can later move to `running` or
 * `succeeded` if the computer it made is found, so read the operation again or
 * list computers before creating another.
 *
 * {@link code} is the part to act on, and one of them is not a failure of
 * everything: `resize_not_applied` is a move that LANDED at the old size, so
 * the computer is on another host and an ordinary resize finishes the job.
 */
export class OperationFailedError extends MandalaError {
  override name = 'OperationFailedError';
  /** The platform's code, e.g. `start_failed`; `''` if the operation named none. */
  readonly code: string;
  /** The platform's sentence about it, for a person; `''` if it gave none. */
  readonly detail: string;
  constructor(readonly operation: Operation) {
    const code = operation.error?.code ?? '';
    const detail = operation.error?.message ?? '';
    const about = operation.computerId ? ` of ${operation.computerId}` : '';
    super(
      `operation ${operation.id} (${operation.kind}${about}) failed` +
        (code ? `: ${code}` : '') +
        (detail ? ` — ${detail}` : ''),
    );
    this.code = code;
    this.detail = detail;
  }
}

/**
 * Null-prototype, because this is a lookup by a value that came off a response.
 *
 * A plain object literal inherits `constructor`, `toString` and the rest, and
 * both readers below take `BY_STATUS[status] ?? APIError` — a `??` that cannot
 * fire for an inherited key, so `new Cls(...)` would be `new Object.toString()`
 * and throw a TypeError from inside the error path, destroying the failure it
 * was called to describe. The supported statuses are all numbers and never
 * reach that; a caller-supplied `fetch` is what makes it worth ruling out,
 * since this file already accepts that it must survive anything at all out of
 * one, and a hand-rolled Response with a string status is the whole hazard.
 *
 * The cast and the `satisfies` are what keep that from being bought at the
 * price of the thing it protects. `Object.create(null)` is typed `any`, so
 * `Object.assign` answers `any` and the annotation on the left checks nothing
 * at all — a table with `402: 'not a class'` in it compiles clean, and the
 * `new Cls(...)` below is then the same TypeError from inside the error path,
 * arrived at through the other door. The cast gives `Object.assign` a target
 * to check the literal against, and `satisfies` checks the literal where it is
 * written so a wrong entry is named at the entry rather than at the call.
 */
type StatusError = typeof APIError | typeof RangeNotSatisfiableError;

const BY_STATUS: Record<number, StatusError> = Object.assign(
  Object.create(null) as Record<number, StatusError>,
  {
    401: AuthenticationError,
    402: PlanLimitError,
    403: PermissionDeniedError,
    404: NotFoundError,
    405: MethodNotAllowedError,
    409: ConflictError,
    413: TooLargeError,
    416: RangeNotSatisfiableError,
    503: UnavailableError,
    504: GatewayTimeoutError,
    // NOT OriginUnreachableError, which is the trap in this range: 520 means the
    // platform WAS reached and answered unreadably. See OriginResponseError.
    520: OriginResponseError,
    521: OriginUnreachableError,
    522: OriginUnreachableError,
    523: OriginUnreachableError,
    524: GatewayTimeoutError,
    // Their own class, not more entries on the one above: an unreachable origin is
    // a passing outage and these are a deployment somebody has to fix.
    525: OriginTLSError,
    526: OriginTLSError,
  } satisfies Record<number, StatusError>,
);

/**
 * The statuses the table above maps, for the test that proves each one builds.
 *
 * The table stays private — a caller has `instanceof` and `err.status` and
 * needs no list of what this file knows — but a test that enumerates the
 * entries by hand covers only the ones that existed when it was written, and a
 * status added above and not added there is precisely the entry nobody proved
 * constructs. Derived, so the two cannot drift.
 *
 * Not re-exported from `index.ts`, whose explicit export list is the published
 * surface, so nothing a consumer can reach widens by this being here.
 */
export const MAPPED_STATUSES: readonly number[] = Object.freeze(Object.keys(BY_STATUS).map(Number));

/**
 * What a caller is told when a proxy abandoned the request and named nothing.
 *
 * Used only where the response carried no structured message of its own — see
 * {@link namedTheFailure}. These are generated by a proxy, so that is the usual
 * case: one carries a proxy's HTML error page or — when the request asked for
 * JSON, as every request from this client does — nothing at all, which left
 * `err.message` as the bare string `HTTP 524`, naming no cause, no culprit and
 * no way out.
 *
 * Worded for any route, because any of them can meet it, and the exec
 * sentence is hedged rather than asserted. A read that met it started no command
 * and cannot make a guest agent busy; telling its caller that their work is
 * still running would be a confident falsehood about something that never began.
 */
const GATEWAY_TIMEOUT_MESSAGE =
  'a proxy in front of the platform gave up waiting for it to answer. Nothing was ' +
  'cancelled: the platform never saw this deadline, so anything the request had already ' +
  'set going carries on without it — usually it has the request and is still working, ' +
  'though a 504 can come from a hop that never reached it. The exception is agentOnce(): ' +
  'its run stops when the connection drops, so check the desktop before sending it again. ' +
  'Most often the call is a foreground exec(), which sends nothing until the command ends. ' +
  'Use execBackground() for longer commands on a Linux computer. ' +
  'After one of those, the next call on that computer may report the guest agent as ' +
  'busy with the command that outlived the request';

/** What a caller is told when the platform's own answer arrived unreadable. */
const ORIGIN_RESPONSE_MESSAGE =
  'the platform received the request and the exchange then broke on the way back — an ' +
  'empty or unreadable response, a connection dropped before the headers, an origin that ' +
  'stopped part-way. Unlike an unreachable origin, the request did arrive, so it may have ' +
  'been carried out in full, in part, or not at all. Retrying a read costs nothing; before ' +
  'retrying anything that creates something — a computer, a snapshot — check whether the ' +
  'first attempt took effect, or you may end up with two of it';

/** What a caller is told when a proxy could not reach the platform at all. */
const ORIGIN_UNREACHABLE_MESSAGE =
  'a proxy in front of the platform could not reach it. Almost always that means the ' +
  'request was never sent, so nothing was started and there is no work on the other side ' +
  'of this to account for — unlike a gateway timeout. Almost, rather than never, because ' +
  'a connection can also time out after it was established, and bytes already on the wire ' +
  'are not unsent because the answer never came back: retry a read freely, and look before ' +
  'retrying something that creates. Usually this is the platform restarting or a short ' +
  'outage, which clears on its own; if it persists the platform is down, and waiting is ' +
  'the only thing that helps';

/** The same, for the two of those that waiting will not fix. */
const ORIGIN_TLS_MESSAGE =
  'a proxy in front of the platform could not complete a TLS handshake with it, so the ' +
  'request was never sent. This is a misconfigured deployment rather than a passing ' +
  'outage — an expired or mismatched certificate fails the same way on every retry, so ' +
  'report it rather than waiting it out';

/**
 * Whether the response named this failure in the shape this surface uses.
 *
 * Only a JSON body with a non-empty `error` string counts. An HTML page and an
 * empty body are an intermediary's, and both are worth discarding for the
 * wording above; a structured message is not. "upstream unavailable before
 * dispatch" is a more specific true thing than anything written here, and
 * replacing it would be this client overwriting a hop that knew more than it
 * does with a guess.
 *
 * `error` and not RFC 9457's `detail`, though Cloudflare answers these statuses
 * with one and `messageFromBody` in transport.ts reads it. Deliberate, and the
 * distinction is what each hop can know. Cloudflare's `detail` describes the
 * edge accurately and stops there, because a proxy cannot know that the request
 * under it was a foreground exec with a two-minute ceiling over it and an
 * execBackground alternative. Counting it here would hand that sentence the
 * substitution and lose the only part a caller can act on — on 504 and 524,
 * which is to say on almost every real one of these.
 *
 * Which hop wrote it is not knowable from here and does not need to be. The test
 * is whether SOMETHING said something specific — a 504 can be raised by any
 * proxy in the chain, including one in front of a `baseUrl` this client has
 * never seen.
 */
function namedTheFailure(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const err = (body as { error?: unknown }).error;
  return (
    (typeof err === 'string' && err.length > 0) || nonblank(errorRecord(err)?.message) !== undefined
  );
}

/**
 * Our wording for a failure, carrying the status it stands in for.
 *
 * The number matters on a message this file wrote in a way it does not on one
 * the platform wrote. Four classes cover eight statuses between them and three
 * of those share a sentence, so a log line holding only `err.message` could no
 * longer tell 521 from 523 — which it could when the message was `HTTP 522`.
 * Applied only where the wording is ours: a message the platform sent is its own
 * sentence, `err.status` already carries the number, and appending one would be
 * this client editing the platform's words.
 */
const said = (message: string, status: number) => `${message} (HTTP ${status})`;

/**
 * What the response's own headers added to a failure.
 *
 * An options object rather than two more positional numbers: they are both
 * optional, both a bare `number`, and adjacent, so the one call site that
 * passes them would be free to swap them and nothing would say so.
 */
export type ErrorHeaders = ErrorMetadata & {
  /** From `Retry-After`, in milliseconds from now. */
  retryAfterMs?: number;
  /** The file's real length, from a 416's `Content-Range`. */
  rangeTotal?: number;
};

/** Build the error for a status, with the platform's own message when it sent one. */
export function errorForStatus(
  status: number,
  message: string,
  body?: unknown,
  headers: ErrorHeaders = {},
): APIError {
  if (status === 429)
    return new RateLimitError(message, status, body, headers.retryAfterMs, headers);
  const Cls = BY_STATUS[status] ?? APIError;
  // The 402 that is a balance rather than the plan, told apart by its code.
  if (Cls === PlanLimitError && nonblank(errorRecord(body)?.code) === INSUFFICIENT_BALANCE)
    return new InsufficientBalanceError(message, status, body, headers.retryAfterMs, headers);
  // The 409 that is an offer, told apart by its body. Never given a substitute
  // message: the platform's sentence here is the whole account of what will not
  // fit and what moving costs, written for whoever has to agree to it.
  if (Cls === ConflictError) {
    const offer = moveOffer(body);
    if (offer)
      return new MoveRequiredError(
        message,
        status,
        body,
        offer.possible,
        headers.retryAfterMs,
        headers,
      );
    // The create-only upload whose path was taken. Told apart by the word the
    // platform put on the body rather than by the sentence, which is prose.
    if (refusalReason(body) === 'exists')
      return new FileExistsError(message, status, body, headers.retryAfterMs, headers);
  }
  if (Cls === RangeNotSatisfiableError) {
    return new RangeNotSatisfiableError(
      message,
      status,
      body,
      headers.rangeTotal,
      headers.retryAfterMs,
      headers,
    );
  }
  // Substituted for an empty body, which says nothing, and for a proxy's HTML
  // page, which says 500 characters of nothing. NOT for a structured message:
  // that is the one case where the response knows more than this file does.
  if (Cls === GatewayTimeoutError && !namedTheFailure(body)) {
    return new GatewayTimeoutError(
      said(GATEWAY_TIMEOUT_MESSAGE, status),
      status,
      body,
      headers.retryAfterMs,
      headers,
    );
  }
  // Guarded, where the unreachable statuses below are not, and the difference is
  // which of them the platform could have spoken through. A 520 is its own
  // answer arriving mangled, so a body that parsed as this surface's JSON
  // plausibly IS its account. On 521-526 it provably cannot be.
  if (Cls === OriginResponseError && !namedTheFailure(body)) {
    return new OriginResponseError(
      said(ORIGIN_RESPONSE_MESSAGE, status),
      status,
      body,
      headers.retryAfterMs,
      headers,
    );
  }
  if (Cls === OriginTLSError) {
    return new OriginTLSError(
      said(ORIGIN_TLS_MESSAGE, status),
      status,
      body,
      headers.retryAfterMs,
      headers,
    );
  }
  if (Cls === OriginUnreachableError) {
    return new OriginUnreachableError(
      said(ORIGIN_UNREACHABLE_MESSAGE, status),
      status,
      body,
      headers.retryAfterMs,
      headers,
    );
  }
  // The range constructor, whose positional arguments differ, returned above.
  const Ordinary = Cls as typeof APIError;
  return new Ordinary(message, status, body, headers.retryAfterMs, headers);
}

/**
 * The error a status deserves when it arrived ON a stream rather than as one.
 *
 * The agent loop reports its own failures as events inside a response that was a
 * 200 and stayed open, so the status in the event is the platform relaying what
 * happened downstream — not a description of this connection.
 *
 * Which is why an edge status cannot mean here what it means there. The event
 * reached the caller, so no proxy abandoned anything and none of them failed to
 * reach the platform — and every class in that range asserts exactly that one of
 * those happened. A downstream provider timing out and an edge that stopped
 * waiting are different events with opposite implications for whether the work
 * survived, and a caller branching on the class would be answered wrongly. All
 * of them fall back to a plain {@link APIError}, which still carries the status.
 *
 * Every other status means the same thing in both places and is mapped the same
 * way, 429 included: the platform relays a model provider's rate limit as one of
 * these events, and it is as much a {@link RateLimitError} there as on a
 * response. Without the header there is no `retryAfterMs` to pass on.
 *
 * `body` is the event's own payload, and carrying it matters on the case that
 * motivated it: a run refused between two of its steps reports what it had
 * already spent and done alongside the sentence, and a throw that dropped that
 * read as a run which did nothing. It lands on {@link APIError.body}, the way a
 * refusal on a response does, so the two forms of the same stop read alike —
 * with one field withheld, for the reason on {@link withoutRefusalReason}.
 */
const DESCRIBES_THIS_CONNECTION: ReadonlySet<StatusError> = new Set([
  GatewayTimeoutError,
  OriginResponseError,
  OriginTLSError,
  OriginUnreachableError,
]);

export function errorForEventStatus(
  status: number,
  message: string,
  body?: unknown,
  metadata: ErrorMetadata = {},
  /**
   * Keep the frame's `reason`. For a stream that only WATCHES — a build's
   * events — where nothing the caller asked for has half-happened, so the word
   * is the same advice it would be on a response: `revoked` there says the
   * caller's authority ended, exactly as it would have refusing the request.
   * Also for `agent()`'s error frame before the run took any step: nothing
   * has half-happened there either.
   */
  { keepReason = false }: { keepReason?: boolean } = {},
): APIError {
  const carried = keepReason ? body : withoutRefusalReason(body);
  if (status === 429) return new RateLimitError(message, status, carried, undefined, metadata);
  const Cls = BY_STATUS[status] ?? APIError;
  if (DESCRIBES_THIS_CONNECTION.has(Cls))
    return new APIError(message, status, carried, undefined, metadata);
  if (Cls === RangeNotSatisfiableError)
    return new RangeNotSatisfiableError(message, status, carried, undefined, undefined, metadata);
  return new (Cls as typeof APIError)(message, status, carried, undefined, metadata);
}

/**
 * The body, minus anything {@link APIError.reason} would read as retry advice.
 *
 * `reason` is a word about ONE refused request — whether it clears on its own and
 * whether the request is safe to send again — and {@link isTransient} consults it
 * ahead of the classes. Neither half of that survives the move onto a stream.
 *
 * The same argument as the edge statuses above, one step further. What the event
 * describes is a run that has already done things: clicks that landed, files that
 * changed, tokens billed to somebody's key. A word meaning "this clears, send it
 * again" cannot be true of replaying that, however true it is of a lone request —
 * and a stream frame carrying one would flip a mid-run refusal from "stop and
 * re-authorize" to "retry", which is the one answer that duplicates work already
 * performed on a real desktop.
 *
 * So the word is dropped here rather than trusted, and the frame reaches a
 * streaming caller whole as the `error` event's `raw` if they want to read it.
 * Refusals delivered as a RESPONSE are untouched — that is the surface the
 * vocabulary was defined for, and the request there did not half-happen.
 */
function withoutRefusalReason(body: unknown): unknown {
  const record = errorRecord(body);
  if (!record) return body;
  const { reason: _dropped, ...rest } = record;
  const nested = errorRecord(rest.error);
  if (nested) {
    const { reason: _nestedDropped, ...error } = nested;
    rest.error = error;
  }
  return rest;
}

/**
 * Whether an error is worth trying again without changing the request.
 *
 * The PUBLIC answer, exported from the package, and therefore a contract with
 * whoever embeds this SDK rather than a private note to this file. Its caller
 * is a host application wrapping an arbitrary call in
 * `if (isTransient(err)) retry()` — possibly a `create` — so it names only
 * failures that both clear on their own AND are safe to replay blind.
 *
 * NOT what the wait helpers ask, which is the OPL-3724 change: they ask
 * {@link isTransientForPoll}, because they replay idempotent reads under a
 * deadline and can afford to be generous where an embedder cannot. This
 * docstring used to say "what the wait helpers retry on" and that was the whole
 * defect — one predicate answering to two audiences, so every argument about
 * widening it had a right answer for one of them and a wrong answer for the
 * other.
 *
 * A status alone is not enough to answer this. Some 409s are a passing moment,
 * but a move offer needs a decision, `template_image_preparing` requires the
 * caller to continue explicitly with the returned token and original body, and
 * a taken label or a reached limit answers the same forever. So a 409 is
 * transient only on a `reason` that says it clears, or a `code` known to
 * (OPL-5973); one with neither is final.
 *
 * One 409 could be given no class and could not be seen from here at all: a
 * clipboard read or write against a computer that is STOPPED does not clear on
 * its own — `start()` is the fix, not another attempt — and nothing in the body
 * told it apart from a conflict that is merely passing. The advice was to read
 * the message, which is prose the platform is free to reword and exactly the
 * matching OPL-3724 got three clients out of. The platform now says which kind
 * it is, so {@link APIError.reason} is consulted BEFORE the types below, and an
 * absent word — or one this version does not know — leaves the type answer
 * standing (platform OPL-3898), which for a 409 is "final" unless its code is
 * one that clears by itself.
 *
 * **AUTHORIZATION IS NOT SETTLED AT THE START OF A LONG CALL.** An
 * {@link AuthenticationError} or a {@link PermissionDeniedError} can arrive
 * from a request that authenticated perfectly well when it was sent: the API
 * rechecks the credential, the role and the account's standing before each step
 * of work it is about to do, so a key revoked, a member demoted or an account
 * suspended during the wait refuses the request part of the way through, with a
 * 401 or 403 carrying `reason: "revoked"`. `agent` and `agentStream` are where
 * this is most visible — they can stop after billed steps, see
 * {@link APIError.body} — and the long writes are where it matters most:
 * `create`, `move`, a template publish and the webhook create and update can all
 * be refused after the body has been read and the work prepared. The durable
 * write has not happened in those cases; an agent run's completed steps HAVE.
 *
 * On the agent routes a 504 or 529 is the MODEL API's status (timeout,
 * overloaded), relayed, and a 504 with the run's `usage` or steps is a plain
 * {@link APIError} rather than a {@link GatewayTimeoutError}. No 402 there is
 * transient, whoever answered it: the model provider's
 * ({@link ModelProviderError}), your plan's ({@link PlanLimitError}) or the AI
 * credits' ({@link InsufficientCreditsError}). A 404, 413 or 429 whose `error`
 * starts `model API: ` is the model API's too: the 404 and 413 are
 * {@link ModelProviderError}s (not transient), and the 429 a {@link RateLimitError} with no budget fields. That
 * 429 — and on a funded run, whose provider failures carry no prefix, any 429 —
 * is transient only while the run has taken no step: once it has, the steps
 * are on the desktop and replaying the prompt would repeat them, so this
 * answers false (OPL-5446). Read the error's body before running again. The platform's
 * own unprefixed 429 there is unchanged. A 503 with `reason: "draining"` on a
 * call that starts a run is the other way round: the platform refusing new runs
 * during an update before anything started, so this answers true for it,
 * whatever the method (OPL-6094). So is a `setClipboard()`, `windowAction()` or
 * `createBrowserConnection()` answered 503 with `reason: "contention"`: the
 * host's guest-agent output budget was full, it clears in about a second, and
 * the platform says sending the same request again is safe (the window action
 * and the browser connection were not sent to the guest at all). The same 503
 * on any other change keeps the 503 rule below.
 * A 403 there without `reason: "revoked"` may likewise be the model key's own
 * `permission_error`. A 403 that arrives as the run's `error` event after
 * the run has acted (a step event arrived, or the frame lists steps) reaches
 * `agent()`'s thrown error without that word (see
 * {@link withoutRefusalReason}); `agentStream()`'s `error` event keeps it as
 * `raw.reason`. A refusal on that event before the first step keeps its
 * `reason`: the run never started. There `contention` means another run is
 * driving the computer or its disk is still being made, and this function
 * answers true: the same call is safe once that ends. A 403 answered before
 * the stream opens is the HTTP response itself and keeps {@link APIError.reason} on both `agent()` and
 * `agentStream()` (which throws it rather than yielding an `error` event), as
 * `agentOnce()`'s HTTP error always does.
 *
 * None of these is transient, and this function says so. That is not a
 * change — it never called them transient — but the reason is now a real one
 * rather than an accident of where authorization happened: the credential is no
 * longer valid for that account, so replaying the same request with the same key
 * cannot do anything but fail again.
 */
export function isTransient(err: unknown): boolean {
  // Preparation must be continued explicitly with the returned token and the
  // original create body. Replaying an unchanged create is not that protocol.
  if (
    err instanceof APIError &&
    err.status === 409 &&
    err.body !== null &&
    typeof err.body === 'object' &&
    (err.body as { code?: unknown }).code === 'template_image_preparing'
  )
    return false;
  // A keyed call the platform never heard end (platform OPL-5127). A 409 with
  // no `reason`, which the ConflictError branch below once called worth sending
  // again — and the same key answers the same thing forever: the computer is
  // what says whether it happened. Its sibling `idempotency_in_progress`
  // carries `reason: "contention"` and IS worth sending again, which is the
  // wait for the first call's answer.
  if (
    err instanceof APIError &&
    err.status === 409 &&
    err.body !== null &&
    typeof err.body === 'object' &&
    (err.body as { code?: unknown }).code === 'idempotency_outcome_unknown'
  )
    return false;
  // A move offer is a 409 and is NOT worth retrying: it is a decision about the
  // size that was asked for, and the same request answers the same way for as
  // long as the computer is on that host. Checked before the type branch below
  // that would otherwise say yes.
  if (err instanceof MoveRequiredError) return false;
  // By class as well as by word: a create-only upload whose 409 carried no
  // usable reason has no `reason` at all, and once fell through to the
  // ConflictError branch below and was called worth sending again.
  if (
    err instanceof FileExistsError ||
    err instanceof CreateOnlyConflictError ||
    err instanceof ComputerNotRunningError
  )
    return false;
  // A lost RESPONSE is not a request that never left, and only one of the two
  // is safe to replay blind. Same shape as the line above and the same reason:
  // a subclass of a branch below that would otherwise say yes (OPL-3855). It
  // also carries the per-request timeout, which used to be a plain
  // ConnectionError and so used to be told it was safe to replay a create.
  if (err instanceof ConnectionInterruptedError) return false;
  // A batch that stopped part-way has actions on the desktop already; sending
  // it again repeats them, whatever its status would otherwise say.
  if (err instanceof InputBatchError) return false;
  // A relayed model 429 on an agent run that had already acted: the wait is the
  // model provider's, but replaying the prompt repeats the steps it took.
  if (err instanceof APIError && (afterAgentSteps.has(err) || replayUnsafe.has(err))) return false;
  // The platform's own word, ahead of the types below, because it is the more
  // specific answer and it is the one that tells the 409 that never clears from
  // the two that do (platform OPL-3898). Only an APIError carries a
  // shape-checked one: an arbitrary exception may happen to have a `reason`
  // property, and that is neither this protocol nor retry advice.
  if (err instanceof APIError && [401, 402, 403, 404, 405].includes(err.status)) return false;
  if (err instanceof APIError && err.reason !== undefined) {
    // A nested run error can describe completed work. Its reason is diagnostic,
    // and cannot grant replay permission, even if its status is 400 or 409.
    if (REASON_CLEARS.has(err.reason)) {
      if (typeof errorRecord(err.body)?.reason !== 'string') return false;
      if (err.status === 400 || err.status === 409) return true;
    }
    if (REASON_PERMANENT.has(err.reason)) return false;
  }
  // A call that starts an agent run, refused during a platform update before
  // anything started (OPL-6094): a 503 that is safe to send again whatever the
  // method. Ahead of the 503 rule below, which would call a POST's refusal an
  // unknown outcome.
  if (refusedWhileDraining(err)) return true;
  // A clipboard write, window action or browser connection refused because
  // the host's guest-agent output budget was full: the platform says to send
  // the same request again after the Retry-After, and that doing so is safe.
  // Only those three calls mark it; the same 503 on any other route keeps the
  // rule below.
  if (err instanceof APIError && busyResendable.has(err)) return true;
  // {@link OriginUnreachableError} is deliberately not here, and 502 and 504
  // are not either. All of them mean the outcome is unknown, which is exactly
  // what an embedder replaying a create cannot afford — one computer becomes
  // two behind a failure that read as nothing having happened.
  //
  // They ARE polled through, by {@link isTransientForPoll}. That is the answer
  // this comment used to defer: it said adding a retrying status here would be
  // retry policy smuggled into a change about what errors are called, and the
  // two deserved to be argued separately. Argued, in OPL-3724 — and the
  // conclusion was that neither client had to give anything up, because the
  // disagreement was never about a status. It was two questions wearing one
  // name.
  //
  // A 503 is the platform's "ask again shortly" for a READ, and for a change it
  // is an unknown outcome: the platform answers a failure after the request was
  // sent with the same status, so a create, a command or a delete answered 503
  // may already have happened. Only a read is safe to replay blind, and the
  // method is what says which this was. An error with no recorded method —
  // one built by hand — cannot say it was a read, so it is final, as in the
  // other two clients (OPL-6079).
  if (err instanceof UnavailableError) {
    return err.method === 'GET' || err.method === 'HEAD';
  }
  // A 409 that reached here carried no word this version recognises, which the
  // platform calls no classification: final, unless its `code` is one that
  // clears by itself (OPL-5973). A transient word returned true above.
  if (err instanceof ConflictError)
    return err.code !== undefined && CONFLICT_CODES_CLEAR.has(err.code);
  return err instanceof RateLimitError || err instanceof ConnectionError;
}

/**
 * The 409 `code`s that end a wait whatever else the refusal says: neither is
 * answered differently by asking again. `template_image_preparing` is continued
 * only with its own token, and `idempotency_outcome_unknown` answers the same
 * thing for as long as the key is kept.
 */
const CONFLICT_CODES_FINAL: ReadonlySet<string> = new Set([
  'template_image_preparing',
  'idempotency_outcome_unknown',
]);

/**
 * Whether a wait should poll again after a 409 (OPL-6079).
 *
 * The poll-side half of {@link isTransient}'s 409 rule, and the same rule in all
 * three clients. A 409 used to be polled through whatever it said, so a refusal
 * this SDK itself calls permanent (`unsupported`, `exists`, `running`, a
 * `stale_*`, a `WORKSPACE_MOVING` that needs a person) ran the wait to its
 * deadline and came back as a timeout naming none of it.
 *
 * - A code on the always-final list, or one of the conflict classes that are
 *   decisions (a move offer, a file in the way, a create-only conflict, a
 *   computer that is not running), ends the wait.
 * - A transient word (`contention`, `starting`) polls again; a permanent one
 *   ends the wait.
 * - With no word this version recognises, `idempotency_in_progress` and
 *   `WORKSPACE_MOVING` poll again: they clear on their own.
 * - Any other reasonless 409 polls again only when `settling` says the polled
 *   route documents one as a state that passes — the desktop probe's "no
 *   desktop session yet". Everywhere else it is a decision, and ends the wait.
 *
 * @internal
 */
export function conflictKeepsPolling(err: APIError, settling: boolean): boolean {
  if (
    err instanceof MoveRequiredError ||
    err instanceof FileExistsError ||
    err instanceof CreateOnlyConflictError ||
    err instanceof ComputerNotRunningError
  )
    return false;
  if (err.code !== undefined && CONFLICT_CODES_FINAL.has(err.code)) return false;
  if (err.reason !== undefined) {
    // Only a top-level word grants another poll, as in isTransient: a nested
    // run error's word is diagnostic.
    if (REASON_CLEARS.has(err.reason) && typeof errorRecord(err.body)?.reason === 'string')
      return true;
    if (REASON_PERMANENT.has(err.reason)) return false;
  }
  if (err.code !== undefined && CONFLICT_CODES_CLEAR.has(err.code)) return true;
  return settling;
}

/**
 * Both errors as one object, on an engine that has `SuppressedError` and on one
 * that does not.
 *
 * `SuppressedError` is a global in V8 13.4 and after, which is Node 24 — and
 * this package declares Node 22 as its floor, where it is simply not defined.
 * Constructing it unguarded there throws `ReferenceError` from inside the
 * handler that exists to stop two failures becoming one, and destroys BOTH of
 * them: the caller is told about a missing global instead of about the block
 * that failed and the cloud machine that still consumes resources. The engine
 * that cannot report two errors is exactly the engine that must not lose them.
 *
 * The fallback is the object TypeScript's own `__disposeResources` downlevel
 * helper synthesises for the same gap, field for field, so `name`, `error` and
 * `suppressed` read identically either way and nothing downstream has to ask
 * which engine it is on. `instanceof SuppressedError` cannot be asked on Node
 * 22 in any case — there is no constructor to ask about — so `name` is the
 * portable test.
 */
export const suppressing = (error: unknown, suppressed: unknown, message: string): Error =>
  typeof SuppressedError === 'function'
    ? new SuppressedError(error, suppressed, message)
    : Object.assign(new Error(message), { name: 'SuppressedError', error, suppressed });
