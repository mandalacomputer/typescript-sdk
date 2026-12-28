import {
  type FileUpload,
  parseFileUpload,
  UploadInterruptedError,
  UploadProgressError,
  type UploadSource,
} from './uploads.js';
/** The Computer handle — a cloud desktop and everything you can do to it. */

import {
  type AgentArgs,
  type AgentEvent,
  type AgentResult,
  type AgentRun,
  type AgentRunArgs,
  type AgentStop,
  toAgentEvent,
  toAgentResult,
  toAgentRun,
} from './agent.js';
import {
  ARTIFACT_MANIFEST_BYTES,
  type Artifact,
  type ArtifactListing,
  artifactBody,
  artifactCrypto,
  artifactDownloadCap,
  type DownloadArtifactOptions,
  type PublishArtifactOptions,
  toArtifact,
  toArtifactListing,
  verifyArtifact,
} from './artifacts.js';
import {
  BrowserConnection,
  BrowserSessionLease,
  type BrowserSessionPolicy,
  browserSessionOptions,
  connectionId,
} from './browser-connection.js';
import {
  // `GatewayTimeoutError`, `InsufficientCreditsError`, `isTransient`,
  // `ModelProviderError`, `PlanLimitError`, `suspendNotStarted` and
  // `UnavailableError` are TYPE-ONLY,
  // and kept rather than dropped: every reference to them in this file is a
  // `{@link}` in a doc comment, so as values they are dead, and
  // `verbatimModuleSyntax` would emit a runtime import for bindings nothing
  // calls. Deleting them instead would cost the links: `{@link}` resolves
  // through a type import and not through nothing. `APIError` is a value: the
  // agent loop tests an error against it. So is `RateLimitError`: uploadFile
  // waits out a chunk refused with one. The inline modifier rather than a
  // second import statement, matching the `./agent.js` line above.
  APIError,
  agentRouteError,
  ComputerNotRunningError,
  ConflictError,
  ConnectionError,
  CreateOnlyConflictError,
  errorForEventStatus,
  FileExistsError,
  type GatewayTimeoutError,
  InputBatchError,
  type InsufficientCreditsError,
  type isTransient,
  MandalaError,
  type ModelProviderError,
  markBusyResendable,
  markReplayUnsafe,
  NotFoundError,
  type PlanLimitError,
  RangeNotSatisfiableError,
  RateLimitError,
  reportsSteps,
  type suspendNotStarted,
  TimeoutError,
  TooLargeError,
  type UnavailableError,
  uploadBusy,
  ValidationError,
} from './errors.js';
import {
  answersWait,
  type ComputerEvent,
  ComputerEvents,
  type EventStreamOptions,
  type EventUrl,
  RUNNING_REFUSALS_TO_SETTLE,
  refusedWhileRunning,
  STREAM_FRAME_TYPES,
  settled,
  unarmedTrees,
  watchList,
} from './events.js';
import {
  type ExecutionMetadata,
  type ExecutionOutput,
  type ExecutionOutputOptions,
  toExecutionMetadata,
  toExecutionOutput,
} from './executions.js';
import type {
  Activity,
  ActivityPage,
  ActivityResults,
  BackgroundExec,
  BrowserProxy,
  CredentialGatewayBinding,
  DeleteResult,
  EgressProxy,
  EgressProxyLastError,
  ExecResult,
  GuestDirectory,
  GuestTokenSetting,
  GuestTokenSettingChange,
  GuestWindow,
  Holdings,
  HostPaused,
  InputBatchResult,
  InputContext,
  Move,
  OutOfMemory,
  Point,
  PublicUrl,
  PublicUrlList,
  Schedule,
  ScreenshotInfo,
  SecretBinding,
  SecretBindings,
  SecretsApplied,
  SignalPage,
  Snapshot,
  SshAccess,
  TypeResult,
  VncConnect,
  WindowResult,
} from './models.js';
import {
  acceptedCapture,
  belongsToComputer,
  count,
  isWindowResult,
  moveAnchor,
  moveRows,
  num,
  operationIdOf,
  said,
  str,
  toActivity,
  toActivityPage,
  toActivityResults,
  toBackgroundExec,
  toBrowserProxy,
  toCredentialGatewayBinding,
  toCredentialGatewayBindings,
  toDeleteResult,
  toEgressProxy,
  toEgressProxyLastError,
  toExecResult,
  toGuestDirectory,
  toGuestTokenSetting,
  toGuestTokenSettingChange,
  toHoldings,
  toHostPaused,
  toInputBatchResult,
  toInputContext,
  toMove,
  toOutOfMemory,
  toPublicUrl,
  toPublicUrlList,
  toSchedule,
  toSecretBinding,
  toSecretBindings,
  toSecretsApplied,
  toSignalPage,
  toSnapshot,
  toSshAccess,
  toTypeResult,
  toVncConnect,
  toWhoami,
  toWindowListing,
  toWindowResult,
  unmatchableRows,
  vncEventsUrl,
  vncSubprotocolAuth,
  vncToken,
  WIRE,
  windowContradiction,
  wire,
} from './models.js';
import * as P from './paths.js';
import { replayedComputer } from './replay.js';
import type { CallOptions, IdempotencyOptions } from './resources.js';
import {
  type BackgroundResult,
  captureBody,
  RESULT_MANIFEST_BYTES,
  type ResultOutput,
  type ResultOutputOptions,
  type RetainedResult,
  type RetainedResultListing,
  type RetainOutputOptions,
  resultOutputQuery,
  synchronousResultId,
  syncRetentionBody,
  toResultOutput,
  toRetainedResult,
  toRetainedResultListing,
} from './results.js';
import {
  type Bytes,
  bodyByteLength,
  idempotencyHeaders,
  MODEL_KEY_HEADER,
  type Query,
  retainedOutputReason,
  retainedOutputUnavailable,
  type Transport,
} from './transport.js';

import {
  checkWait,
  deadlineSignal,
  desktopDelay,
  isDeadlineAbort,
  isTransientForPoll,
  rampDelay,
  retryDelay,
  sleep,
  sleepUntilNextPoll,
  type WaitOptions,
} from './wait.js';

/**
 * What a computer renders at when its create did not ask for anything else.
 *
 * These were the guest's screen, full stop, until resolution became a
 * create-time choice. They are the default now — still what every existing
 * computer is, and still the right thing to assume about a platform too old to
 * report one. For a computer in hand read {@link Computer.screen} instead; it is
 * what coordinates are in.
 */
export const SCREEN_WIDTH = 1280;
export const SCREEN_HEIGHT = 800;
export const DEFAULT_RESOLUTION = `${SCREEN_WIDTH}x${SCREEN_HEIGHT}x24`;

/**
 * What {@link Computer.waitForGuest} runs to decide the guest is answering.
 *
 * A builtin of both bash and cmd.exe, so it works on either OS without asking
 * which one this is — and keeps working on an image with nothing installed.
 * `true` used to be the probe and silently made the wait Linux-only: cmd.exe
 * has no such command, so on Windows it could only spin until it timed out.
 */
export const GUEST_PROBE = 'exit 0';

/**
 * What {@link Computer.waitForDesktop} runs in the desktop session to decide it
 * exists. Linux only — that wait never asks a Windows guest — so the shell
 * builtin needs no cmd.exe spelling.
 */
const DESKTOP_PROBE = 'true';

/**
 * The default budget of the readiness waits on a macOS computer. A Mac can take
 * about five minutes to boot, longer than the other systems' defaults allow.
 *
 * @internal
 */
export const MACOS_READY_MS = 300_000;

/**
 * The `X-Model-Key` header a run is sent with, or none for a funded run.
 *
 * `undefined` is the one spelling of "run on the account's AI credits". A key
 * that IS given must be a nonblank string, and is refused here otherwise rather
 * than sent: the platform refuses a blank header anyway, and a key read from an
 * environment variable that is set but empty is a mistake to name, not a reason
 * to spend credits. A {@link ValidationError} rather than a bare
 * {@link MandalaError}: nothing has been sent, and this is the caller's argument
 * being wrong — the same class every other local refusal in this SDK throws.
 */
const modelKeyHeaders = (key: unknown, what: string): Record<string, string> => {
  if (key === undefined) return {};
  const trimmed = typeof key === 'string' ? key.trim() : '';
  if (!trimmed) {
    throw new ValidationError(
      `${what}: modelKey must be your own Anthropic or OpenAI API key, or left out to run on the ` +
        "account's AI credits — it was given, but empty.",
    );
  }
  return { [MODEL_KEY_HEADER]: trimmed };
};

export type { WaitOptions } from './wait.js';

/** What {@link Computer.waitFor} accepts: a stream's options, plus a deadline. */
export type WaitForOptions = EventStreamOptions & {
  /** Milliseconds before giving up. Defaults to three minutes. */
  timeoutMs?: number;
};

/** Named once: the reachability rule below reads it three times. */
const FILE_CHANGED = 'file.changed';

/**
 * The refusal for a wait whose event cannot arrive, or `undefined`.
 *
 * Only when NONE of the wanted types is possible. A caller waiting for
 * `process.exited` or `computer.ready` on a guest with no watcher is still
 * waiting for something reachable, and refusing that would be this SDK
 * deciding the half it can have is not the half it meant.
 *
 * The three stream-control frames are always reachable and are never in the
 * advertised list, which is about the COMPUTER. Counting them as impossible
 * would refuse `waitFor('gap')` — a reasonable thing to wait for, and the one
 * this list has no opinion about.
 *
 * `file.changed` is the one type the advertised list gets wrong on its own. A
 * computer that CAN emit it says so, and still emits none unless this stream
 * nominated a tree — it is the only type that never arrives unasked. So a
 * `waitFor('file.changed')` with no `watch` is a wait for something the
 * platform has already been told not to send, and reads from inside a
 * `for await` exactly like a directory nobody has touched.
 */
function unreachableTypes(
  id: string,
  wanted: Set<string>,
  advertised: string[],
  nominated: number,
): Error | undefined {
  const reachable = new Set([...advertised, ...STREAM_FRAME_TYPES]);
  // Advertised but not asked for. Kept as its own answer so the sentence below
  // can be the true one: a computer that never advertised `file.changed` also
  // cannot emit it, and telling that caller to nominate a tree would send them
  // after a fix that changes nothing.
  const unasked = nominated === 0 && reachable.has(FILE_CHANGED) && wanted.has(FILE_CHANGED);
  if (nominated === 0) reachable.delete(FILE_CHANGED);
  const impossible = [...wanted].filter((t) => !reachable.has(t));
  if (impossible.length < wanted.size) return undefined;
  return settled(
    new MandalaError(
      `${id} cannot emit ${impossible.join(' or ')} on this stream, so waiting for it would ` +
        `never end. It advertises: ${advertised.join(', ') || 'nothing'}.` +
        (unasked
          ? ` ${FILE_CHANGED} is the one type that never arrives unasked — nominate a tree ` +
            `with watch: '/absolute/path' and it can.`
          : ''),
    ),
  );
}

/**
 * What every input action takes beside its own arguments: the call options,
 * and whether to answer the desktop as it stands just after the action.
 */
export type InputOptions = CallOptions & {
  /**
   * Answer the desktop's windows as they stand just after the action, and the
   * page on screen when the focused window is Chromium — see
   * {@link InputContext}. Costs one windows read and at most one page read,
   * bounded at 3 seconds together. An
   * action that answers nothing resolves to the context instead of
   * `undefined`; `type` carries it as {@link TypeResult.context}. A macOS
   * computer never reports a context: the action is carried out and the context
   * has `windows: null` and an `error` saying so.
   */
  context?: boolean;
};

/**
 * The picture {@link Computer.inputBatch} answers with, when asked (OPL-7059).
 * `true` takes the defaults: a full-size PNG, 700 ms after the last action.
 */
export type InputBatchScreenshot = Omit<P.ScreenshotShape, 'region'> & {
  /**
   * Milliseconds to wait after the last action before the capture, a whole
   * number from 0 to 5000; 700 when left out. To wait for something specific,
   * put a `wait_for` check in the batch instead.
   */
  settleMs?: number;
  /** Shrink to this width in pixels, as {@link Computer.screenshot}'s `width`. Not with `scale`. */
  width?: number;
};

/** What {@link Computer.inputBatch} takes beside the actions. */
export type InputBatchOptions = InputOptions & {
  /**
   * Answer with the screen after the batch as {@link InputBatchResult.screenshot},
   * saving the separate {@link Computer.screenshot} call (OPL-7059).
   */
  screenshot?: boolean | InputBatchScreenshot;
};

/** The longest settle a batch screenshot may ask for, in milliseconds. */
const INPUT_BATCH_SETTLE_MAX_MS = 5000;

/** The query a batch screenshot sends, checked here before anything is sent. */
function batchScreenshotQuery(opt: boolean | InputBatchScreenshot | undefined): Query | undefined {
  if (opt === undefined || opt === false) return undefined;
  if (opt === true) return { screenshot: '1' };
  if (!P.isRecord(opt)) {
    throw new ValidationError('screenshot must be true, false or an object of screenshot options');
  }
  const { settleMs, width, format, quality, scale, ...rest } = opt as InputBatchScreenshot & {
    region?: unknown;
  };
  const extra = Object.keys(rest);
  if (extra.length) {
    throw new ValidationError(
      `screenshot does not take ${extra.join(', ')}: a batch screenshot is the whole screen, ` +
        'shaped by width, scale, format and quality',
    );
  }
  const query: Query = { screenshot: '1' };
  if (settleMs !== undefined) {
    if (!Number.isSafeInteger(settleMs) || settleMs < 0 || settleMs > INPUT_BATCH_SETTLE_MAX_MS) {
      throw new ValidationError(
        `settleMs must be a whole number of milliseconds from 0 to ${INPUT_BATCH_SETTLE_MAX_MS}: ${settleMs}`,
      );
    }
    query.settle_ms = settleMs;
  }
  Object.assign(query, P.screenshotQuery(width, undefined, { format, quality, scale }) ?? {});
  return query;
}

export type ScrollOptions = InputOptions & {
  direction?: P.ScrollDirection;
  /** Notches to scroll, a whole number from 1 to 50; 3 when left out. */
  amount?: number;
  modifiers?: readonly string[];
};

/**
 * Options for a click. Both are optional and change nothing when left out.
 */
export type ClickOptions = InputOptions & {
  /**
   * How many times to press the button, 1 to 10 — for `click`, `rightClick`
   * and `middleClick` only (`doubleClick` and `tripleClick` are two and three
   * by name, and refuse one). The presses are paced as a double-click's are, so
   * the guest sees one multi-click; what an application does past three is up
   * to it. A macOS computer ignores it and clicks once, without an error: use
   * `doubleClick` or `tripleClick` there.
   */
  count?: number;
};

/** What {@link Computer.drag} accepts beside the two ends. */
export type DragOptions = InputOptions & {
  /** Keys held down for the whole drag, e.g. `['shift']` to extend a selection. */
  modifiers?: readonly string[];
};

/** What {@link Computer.paste} accepts beside the text. */
export type PasteOptions = InputOptions & {
  /** `ctrl+v` when left out; `ctrl+shift+v` is what a terminal needs. */
  shortcut?: P.PasteShortcut;
};

export type DeleteOptions = {
  /**
   * Also destroy every snapshot of this computer. Requires `expect`.
   *
   * Opt-in because the wrong answer is unrecoverable: a snapshot kept by
   * mistake costs storage, one destroyed by mistake costs the disk it was the
   * last copy of.
   */
  deleteSnapshots?: boolean;
  /** The fingerprint from {@link Computer.holdings}. */
  expect?: string;
} & CallOptions &
  IdempotencyOptions;

/**
 * A window of a guest file, and where it sits in the whole one.
 *
 * The metadata is half the point of asking for a window: a request can come
 * back with fewer bytes than it asked for — a window past what one request
 * moves is trimmed rather than refused — so `offset` and `total` are the only
 * authority on where the answer starts and how much is left. Without them a
 * `Range` would be write-only.
 */
export type FileChunk = {
  bytes: Uint8Array;
  /** Where in the file these bytes start. */
  offset: number;
  /**
   * The file's whole length.
   *
   * `undefined` only for a file the guest cannot measure — see `seekable` —
   * where there is no total to promise rather than a total of zero.
   */
  total?: number;
  /**
   * Whether this is the window that was asked for rather than the whole file.
   *
   * `false` means the range was ignored and everything came, which is the
   * answer for a file no range can be served out of. The status is how a caller
   * tells; the byte count is not, since a window can legitimately be the whole
   * file.
   */
  partial: boolean;
  /**
   * Whether this file can be windowed at all.
   *
   * `false` for a file whose length the guest could not report — a `/proc`
   * entry, say. Those have no byte positions to name, so a range against one is
   * ignored and there is no total to page towards.
   */
  seekable: boolean;
};

/** What a caller is told about a 206 that cannot be placed in its file. */
const unplaceable = (path: string, why: string): MandalaError =>
  new MandalaError(
    `the platform answered 206 for ${path} ${why}, so where these bytes belong in the ` +
      'file is unknown',
  );

/**
 * A 206 that named no length to page towards.
 *
 * Its own sentence because both ends of a paged read can meet it, and both have
 * the same two bad answers available: stop, and hand back a truncated file
 * saying nothing, or ask on, and walk off the end into a 416.
 */
const noTotal = (path: string): MandalaError =>
  new MandalaError(
    `the platform answered 206 for ${path} without a total, so there is no length to page ` +
      'towards and no way to tell a short answer from the end of the file',
  );

/** A paging read whose file got shorter part-way, which cannot be finished as one file. */
const shrank = (path: string, was: number, now: number): MandalaError =>
  new MandalaError(
    `${path} was ${was} bytes and is ${now} part-way through a paging read; the chunks ` +
      'already read came from a file that no longer exists, so going on would splice two ' +
      'versions of it together',
  );

/** {@link Bytes} off the files route, read as a window of a file. */
/**
 * `X-GC-Capture-Size` as a size, or undefined for anything but the platform's
 * `<width>x<height>` with both whole and at least 1.
 */
function captureSizeOf(v: string | undefined): { width: number; height: number } | undefined {
  const m = v === undefined ? null : /^([1-9]\d{0,8})x([1-9]\d{0,8})$/.exec(v);
  return m ? { width: Number(m[1]), height: Number(m[2]) } : undefined;
}

function toFileChunk(res: Bytes, path: string): FileChunk {
  const partial = res.status === 206;
  const seekable = res.acceptRanges !== 'none';
  if (!partial) {
    // No range was honoured, so the whole file arrived. Where there is a length
    // to state, that is it — a caller deciding whether to page has the answer
    // already and it is not a guess.
    //
    // A file the guest could not measure has no such number. The platform
    // declines to promise one precisely because the next read of a /proc entry
    // is a different length, and manufacturing one here out of the bytes that
    // happened to arrive would be this SDK asserting what the platform refused
    // to. `seekable` is the signal there, as the type says.
    return {
      bytes: res.bytes,
      offset: 0,
      total: seekable ? res.bytes.length : undefined,
      partial,
      seekable,
    };
  }
  if (!res.contentRange) {
    // A 206 whose Content-Range did not survive the trip — stripped by a proxy,
    // or unreadable. Refused rather than assumed to start at zero: these bytes
    // are somewhere in the file and nothing left says where, and a caller
    // writing them at a guessed offset corrupts the copy silently. This is the
    // one failure the status was added to prevent, so it is not papered over.
    throw unplaceable(path, 'without a readable Content-Range');
  }
  // The header and the body have to agree about how many bytes this is. They
  // are two statements of one fact and only the header is checked anywhere
  // else, so a disagreement leaves the same question open as a missing header:
  // an empty body reads to the paging loop as the end of the file — `scp` then
  // reports 0 bytes and exits 0 — and a body longer than its window carries the
  // offset past the total, which ends the loop as a complete file with extra
  // bytes in it. Both are silent, and both are answered here.
  const window = res.contentRange.end - res.contentRange.start + 1;
  if (res.bytes.length !== window) {
    throw unplaceable(path, `with ${res.bytes.length} bytes for a Content-Range naming ${window}`);
  }
  return {
    bytes: res.bytes,
    offset: res.contentRange.start,
    total: res.contentRange.total,
    partial,
    seekable,
  };
}

/**
 * A refusal for size, told what to do about it in this SDK's own words.
 *
 * The platform's message names the `Range` header, which is the right sentence
 * for the curl in its docs and the wrong one here — a caller of this SDK never
 * writes that header and has no way to guess which method does. Appended rather
 * than substituted: the platform's half carries the file's actual size and the
 * ceiling it met, and neither is knowable from this side.
 */
function pointPastTheCeiling(err: unknown): unknown {
  if (!(err instanceof TooLargeError)) return err;
  return new TooLargeError(
    `${err.message} — from this SDK that is readFileChunks(path), which pages a file of any ` +
      'size, or readFilePart(path, { offset, length }) for one window of it',
    err.status,
    err.body,
    err.retryAfterMs,
    err,
  );
}

/**
 * What a poll of `GET /moves` could not make out, where there was anything.
 *
 * A row that is not a JSON object cannot be attributed to any computer, so it
 * might have been this one's move — and a drop nobody counts is a listing
 * reported as complete when it was not. Empty string where there were none, so
 * a caller can test it.
 *
 * "THE LAST LISTING READ", said in the sentence rather than left to be assumed.
 * The count is the most recent successful poll's, and the wait clears it on any
 * later poll that read no listing — one that failed and one its own deadline cut
 * short — so the span it describes is never longer than one listing and the
 * reader is told which one.
 */
const blindness = (w: { unreadable: number; unmatchable: number }): string => {
  // TWO KINDS OF SHORT, said apart because they are not the same fact about the
  // answer and a caller chasing one would look in the wrong place for the other.
  // A row that is not a JSON object could not be read at all; a row that is one
  // and carries no string `computer_id` was read perfectly well and cannot be
  // attributed to any computer, this one included (OPL-4587). Both mean the same
  // thing for the verdict — the row might have been this move — and neither may
  // borrow the other's wording.
  const parts: string[] = [];
  if (w.unreadable > 0) {
    parts.push(`${w.unreadable} row(s) of the last listing read could not be read at all`);
  }
  if (w.unmatchable > 0) {
    parts.push(`${w.unmatchable} row(s) of it named no computer this client could match on`);
  }
  return parts.join(', and ');
};

/**
 * What a move wait ran out of time doing, in the sentence that is true of it.
 *
 * Seven different silences, and the wrong one sends somebody to the wrong
 * place: a copy still running is not a platform that stopped answering, that is
 * not a listing which answered every time and never carried this move, none of
 * them is a wait whose every poll was cut short by its own clock, and a wait
 * that did some of each may claim neither whole.
 *
 * WHICH VALUES SPEAK FOR WHICH SPAN. `reads`, `failures` and `aborts` are
 * cumulative and answer "was anything ever there to see", which is a question
 * about the whole wait. Everything else — `last`, `observed`, `absent`,
 * `unreadable` — is the MOST RECENT poll's and no earlier one's, for the reason
 * `observed` exists: those describe a listing in the present tense, and a wait
 * whose later polls all failed must not quote its first one to do it. Which is
 * why the loop clears the blindness count on EVERY poll that read no listing —
 * one that failed and one its own deadline cut short alike, since what makes
 * that count stale is having read nothing since, and neither of the two read
 * anything.
 */
const moveTimeoutText = (w: {
  id: string;
  timeoutMs: number;
  anchor: string;
  last: Move | undefined;
  observed: boolean;
  absent: boolean;
  unreadable: number;
  unmatchable: number;
  reads: number;
  failures: number;
  aborts: number;
}): string => {
  if (w.last && w.observed) {
    return (
      `${w.id} was still moving after ${w.timeoutMs}ms (state ${w.last.state}; ` +
      `the move has not stopped, only this wait has)`
    );
  }
  // Its row was there and then was not, without that ever adding up to the
  // refusal in the loop — which has exactly one way of happening, since a whole
  // listing missing this row ends the wait at once: rows this client could not
  // place were on it too, so any one of THOSE might be it. `absent` is only ever
  // set on such a poll, which is why the blindness is stated and not tested for.
  if (w.last && w.absent) {
    return (
      `${w.id}'s move stopped being listed by GET ${P.MOVES} within ${w.timeoutMs}ms, and ` +
      `${blindness(w)} — so whether it is gone cannot be told from that listing. When it last ` +
      `answered it was in state ${w.last.state}.`
    );
  }
  if (w.last) {
    return (
      `${w.id}'s move could not be reached for the last part of ${w.timeoutMs}ms; when it ` +
      `last answered it was in state ${w.last.state}. The move has not stopped, only this wait ` +
      `has — read moves.list for where it got to.`
    );
  }
  // Never seen at all, on listings that were READ — which, since a listing read
  // whole and missing this row ends the wait at once, means every one of those
  // reads was partial. Rows this client could not decode were on them, any of
  // which might have been this very move, and a poll that can only say "nobody
  // could tell" is evidence neither way. So nothing is asserted about where the
  // move got to; what is said is that no poll ever put the question.
  //
  // Two spans in one sentence, and they are marked as such. Whether anything was
  // EVER seen is the cumulative part — `reads`, `failures`, `aborts`, counted
  // over the whole wait. What could not be made out is the last poll's alone and
  // is worded "of the last listing read", because a poll that read two
  // undecodable rows and was then followed by a quarter-hour of failures says
  // nothing about the listing as it stands now.
  if (w.reads > 0) {
    const blind = blindness(w);
    return (
      `no move for ${w.id} that started at ${w.anchor} appeared on GET ${P.MOVES} within ` +
      `${w.timeoutMs}ms` +
      (blind ? `, and ${blind}` : '') +
      (w.failures > 0 ? `, and ${w.failures} poll(s) failed outright` : '') +
      `. No poll of it both accounted for every row and was missing this move, which is what it ` +
      `takes to call the row gone, so what became of the move is not something this wait read.`
    );
  }
  // No poll ever finished, and the THREE ways that happens are not one
  // sentence. Every attempt failing is the platform or the network; every
  // attempt being cut short by this wait's own deadline blames neither; and a
  // wait that did some of each blames only what it counted. "Every poll failed"
  // over a wait with one 503 and three deadline aborts is a bill sent to the
  // platform for three silences that were this deadline's own, so it is said
  // only where `aborts` is zero and every attempt really is accounted for by
  // `failures`.
  const gaveUp = `${w.id}'s move could not be observed within ${w.timeoutMs}ms: `;
  if (w.failures > 0 && w.aborts > 0) {
    return (
      `${gaveUp}no poll finished — ${w.failures} failed outright and ${w.aborts} were cut short ` +
      `by this wait's own deadline`
    );
  }
  return w.failures > 0
    ? `${gaveUp}every poll failed`
    : `${gaveUp}no poll finished before the deadline did, so nothing about the move was ever read`;
};

/**
 * What a capture's row disappearing means, which is the only thing it can mean.
 *
 * A failure after the 202 has no response left to fail in: the platform logs it
 * on the host, drops the `capturing` row and puts nothing in its place, and that
 * absence is the whole signal (platform OPL-4562). Said as a capture that FAILED
 * rather than as a snapshot that is missing, because a caller who reads the
 * latter goes looking for a row that was never stored.
 *
 * Only ever said of a listing this client read WHOLE — see
 * {@link Computer.snapshot}'s wait, which asks without `allow_partial` so that a
 * host which did not answer is a 503 the loop rides out rather than a short
 * listing read as a capture that died.
 */
const captureFailed = (computerId: string, snapshotId: string): string =>
  `the capture of ${computerId} failed: ${snapshotId} stopped being listed by GET ${P.SNAPSHOTS} ` +
  `before it landed, and a capture that fails leaves no snapshot and no row`;

/**
 * What a capture wait ran out of time doing, in the sentence that is true of it.
 *
 * {@link moveTimeoutText}'s shape and its reasons, over the silences this wait
 * has: a copy still running is not a platform that stopped answering, and
 * neither of those is a listing that could not be read as a whole one — where
 * the row being absent says nothing at all, since the rows this client never
 * saw, or saw under an id it could not match, might have held it.
 *
 * "COULD NOT BE READ AS A WHOLE ONE" rather than "was short", and "accounted for
 * every row" rather than "readable in full", because `shortLast` covers two
 * things now (OPL-4587). One is a listing that dropped rows. The other is a
 * listing that carried every one of them and held a row this client could not
 * match on, which is not short at all — and telling a caller rows went missing
 * sends them after a transport fault that did not happen (/code-review).
 *
 * `stillCapturing` and `shortLast` are the LAST poll's; `everSeen`, `reads`,
 * `failures` and `aborts` are the whole wait's. Kept apart for the reason the
 * move wait keeps them apart: the present tense belongs only to what the last
 * poll actually read, and everything else has to be said in the past.
 *
 * The id is in every one of them, because it is what a caller picks the wait
 * back up with — the id the 202 handed over, and the id the snapshot keeps.
 */
const captureTimeoutText = (w: {
  id: string;
  snapshotId: string;
  timeoutMs: number;
  stillCapturing: boolean;
  shortLast: boolean;
  everSeen: boolean;
  reads: number;
  failures: number;
  aborts: number;
}): string => {
  if (w.stillCapturing) {
    return (
      `${w.snapshotId} was still capturing after ${w.timeoutMs}ms (the capture of ${w.id} has ` +
      `not stopped, only this wait has; it is on snapshots.list() under that id)`
    );
  }
  if (w.shortLast) {
    return (
      `${w.snapshotId} was not on the last listing GET ${P.SNAPSHOTS} answered within ` +
      `${w.timeoutMs}ms, and that listing could not be read as a whole one — so whether the ` +
      `capture failed cannot be told from it, since the rows it did not carry, or carried under ` +
      `an id this client could not match, might have held this one`
    );
  }
  // Seen capturing, and then not reachable — which is a statement about the
  // polls rather than about the capture, and is worded as one. The row was
  // there, so "it stopped being listed" is exactly what this wait may not say.
  if (w.everSeen) {
    return (
      `the capture ${w.snapshotId} of ${w.id} could not be reached for the last part of ` +
      `${w.timeoutMs}ms; when the listing last carried it, it was still capturing. The capture ` +
      `has not stopped, only this wait has — read snapshots.list() for where it got to.`
    );
  }
  if (w.reads > 0) {
    return (
      `${w.snapshotId} never appeared on GET ${P.SNAPSHOTS} within ${w.timeoutMs}ms, on ` +
      `${w.reads} listing(s) that were read` +
      (w.failures > 0 ? ` and ${w.failures} poll(s) that failed outright` : '') +
      `. None of those listings both accounted for every row and was missing this one, which is ` +
      `what it takes to call the capture failed, so what became of it is not something this wait ` +
      `read.`
    );
  }
  // No poll ever finished, and the three ways that happens are three sentences
  // — Builds.wait's, for its reason: charging the platform for silences this
  // wait's own deadline caused is a bill sent to the wrong place.
  const gaveUp = `the capture ${w.snapshotId} of ${w.id} could not be observed within ${w.timeoutMs}ms: `;
  if (w.failures > 0 && w.aborts > 0) {
    return (
      `${gaveUp}no poll finished — ${w.failures} failed outright and ${w.aborts} were cut short ` +
      `by this wait's own deadline`
    );
  }
  return w.failures > 0
    ? `${gaveUp}every poll failed`
    : `${gaveUp}no poll finished before the deadline did, so nothing about the capture was ever read`;
};

/**
 * How long {@link Computer.snapshot} waits for a capture to land, and how often
 * it asks.
 *
 * A POLL DEADLINE, not a request budget, and it was the second of those in the
 * Python SDK until OPL-4568. `POST computers/:id/snapshots` no longer holds the
 * request open for the `qemu-img convert`: it settles every refusal, registers
 * the capture and answers 202 with a placeholder row (platform OPL-4562), so
 * the copying happens after the request and the number belongs on the loop that
 * watches it.
 *
 * 1800000 because that is what the PLATFORM allows a capture — it works to a
 * 30-minute budget, so this is that number rather than an estimate of it —
 * and because it is already {@link Builds.wait}'s default, this SDK's existing
 * figure for how long a platform-side image operation takes. The full half hour
 * is reachable now on every deployment, which it was not as a request budget: a
 * proxy on the way that gives up on one long request has nothing to abandon in
 * a wait made of many short listings (OPL-4563).
 *
 * Five seconds between polls is {@link Builds.wait}'s interval too, for its
 * reason: a capture is minutes, so this is a poll every few percent of the wait,
 * and the answer is a listing the dashboard reads on a timer anyway.
 */
const SNAPSHOT_WAIT_MS = 1_800_000;
const SNAPSHOT_POLL_MS = 5_000;

/**
 * How {@link Computer.uploadFile} waits out a chunk refused with a 429. The
 * platform admits one chunk per computer and two per account per host in
 * flight, refuses the rest before staging anything, and names a Retry-After
 * (5 seconds). Each wait is that, or the default when none is sent, capped; a
 * run of refusals with no chunk accepted in between ends after the count, so a
 * held slot that never frees is an error rather than a hang.
 */
const UPLOAD_BUSY_WAITS = 12;
const UPLOAD_BUSY_DEFAULT_MS = 5_000;
const UPLOAD_BUSY_MAX_MS = 30_000;

/**
 * How long a `type()` of text that is not all ASCII may take: the platform
 * gives the guest helper 75 seconds for the whole request and its proxy 95,
 * plus 15 seconds of slack. The Python client's `UNICODE_TYPE_TIMEOUT` is the
 * same figure (95 plus its 15-second deadline slack). Plain ASCII keeps the
 * client's default timeout.
 */
const UNICODE_TYPE_TIMEOUT_MS = 95_000 + 15_000;

/** The query that asks an input action for the desktop after it. */
const CONTEXT_QUERY: Query = { context: '1' };
/**
 * What a batch screenshot adds to the batch's deadline: the longest settle
 * (5 s) and a screenshot's own 15 s (OPL-7059).
 */
const INPUT_BATCH_SCREENSHOT_EXTRA_MS = 20_000;

/**
 * How long an OpenAI input batch may take: the platform's proxy allows 93
 * seconds for the batch, its context read and transport together, plus the
 * same 15 seconds of slack {@link UNICODE_TYPE_TIMEOUT_MS} has.
 */
const INPUT_BATCH_TIMEOUT_MS = 93_000 + 15_000;

/**
 * The shortest deadline a power call may have, for the two that are held open
 * past the client's default. A stop waits for the guest to shut down. A suspend
 * answers only once the computer's memory is on disk, for which the platform
 * allows about 31 minutes; the rest is slack for its answer. The Python
 * client's `STOP_TIMEOUT` and `SUSPEND_TIMEOUT` are the same numbers.
 */
const POWER_TIMEOUT_MS: Readonly<
  Partial<Record<'start' | 'stop' | 'suspend' | 'restart', number>>
> = { stop: 95_000, suspend: 1_880_000 };

/**
 * Whether a refusal's body is a batch's own result rather than an ordinary
 * error: the platform's reference tells the two apart by `completed`, which an
 * ordinary error never carries.
 */
const batchAnswer = (body: unknown): boolean =>
  P.isRecord(body) && Object.hasOwn(body, 'completed');

/**
 * Whether a refusal's body is the ordinary error envelope — `{error: "..."}`
 * and no `completed` — which is the platform's answer for a batch refused
 * before any action reached the computer. Anything else (an empty body, one
 * cut off, a proxy's page) cannot show that nothing ran.
 */
const refusedBeforeDispatch = (body: unknown): boolean =>
  P.isRecord(body) && typeof body.error === 'string' && !batchAnswer(body);

/**
 * A create-only upload's 409, never left looking like a passing conflict.
 *
 * The platform answers a create-only upload's taken path with 409 `exists`,
 * and the transport maps that body to {@link FileExistsError}. But a 409 can
 * arrive without a word this SDK can read: the body interrupted in flight,
 * empty, a proxy's page instead of the platform's JSON, or JSON with no
 * `reason`, a `reason` that is not a string, or a blank one. A bare
 * {@link ConflictError} is what {@link isTransient} calls worth sending again —
 * a retry of a refusal that was not said to clear, and one that could create
 * the file later if the path were cleared in between. So the request's own
 * context, create-only, decides here what the status alone cannot: the refusal
 * is a {@link CreateOnlyConflictError}, final, with a message that says only
 * that it was a conflict whose reason is unknown. A 409 that DID carry a
 * string reason keeps the platform's classification, whatever the word.
 */
function createOnlyRefusal(err: unknown): unknown {
  if (!(err instanceof ConflictError) || err instanceof FileExistsError) return err;
  if (err instanceof CreateOnlyConflictError) return err;
  if (typeof err.reason === 'string' && err.reason.trim() !== '') return err;
  const refusal = new CreateOnlyConflictError(
    // Neutral on purpose, and not the body's own text: a reasonless body whose
    // `error` says "already exists" would carry the very claim this avoids. The
    // body is kept on the error for diagnostics.
    'a create-only upload was refused as a conflict, reason unknown: the 409 ' +
      'carried no reason that could be read, so whether the path is taken was not said; ' +
      'treat it as final rather than sending the same write again',
    err.status,
    err.body,
    err.retryAfterMs,
    {
      requestId: err.requestId,
      allow: err.allow,
      wwwAuthenticate: err.wwwAuthenticate,
      method: err.method,
    },
  );
  // The constructor reads the body again, and would keep a blank word. Unknown
  // is `undefined`, as documented on CreateOnlyConflictError.
  (refusal as { reason?: string }).reason = undefined;
  return refusal;
}

/**
 * A `noWake` transfer's 409 with no reason or with `unavailable`, as what it
 * says: the computer is not running. See {@link ComputerNotRunningError}. A 409
 * carrying any other word, or already classified, is returned as it is.
 */
function notRunningRefusal(err: unknown): unknown {
  if (!(err instanceof ConflictError) || err instanceof ComputerNotRunningError) return err;
  if (err instanceof FileExistsError || err instanceof CreateOnlyConflictError) return err;
  const reason = typeof err.reason === 'string' ? err.reason.trim() : '';
  if (reason !== '' && reason !== 'unavailable') return err;
  const refusal = new ComputerNotRunningError(
    `${err.message} — noWake was set and the computer is not running (or the refusal ` +
      'carried no reason to say otherwise): start it, or send the transfer without noWake',
    err.status,
    err.body,
    err.retryAfterMs,
    {
      requestId: err.requestId,
      allow: err.allow,
      wwwAuthenticate: err.wwwAuthenticate,
      method: err.method,
    },
  );
  // `unavailable` is kept; a blank or absent word is `undefined`, as it is on
  // CreateOnlyConflictError.
  (refusal as { reason?: string }).reason = reason === '' ? undefined : reason;
  return refusal;
}

export class Computer {
  #t: Transport;
  #data: Record<string, unknown>;
  // What the snapshot clone that made this handle said about the session
  // (platform OPL-4964). Kept APART from #data, because a refresh replaces
  // #data with the computer's own record, which never repeats the clone's
  // answer — and the refresh a caller is most sure to make is the
  // waitUntilBuilt() that follows every clone.
  #memoryDropped: boolean;
  #memoryDroppedReason: string | undefined;
  // The operation the last lifecycle call through this handle started
  // (platform OPL-5055). Apart from #data for the same reason: a lifecycle
  // answer is the only place it appears, and a start or stop that answers an
  // acknowledgement is followed by a refresh that replaces #data.
  #operationId: string | undefined;
  /** Whether this handle's key expires, once `whoami` has said. */
  #keyExpires: boolean | undefined;

  /**
   * Obtain one from a {@link Client} — `client.computers.create()`, `.get()`, or
   * `.list()` — rather than constructing it directly.
   *
   * @internal
   */
  constructor(transport: Transport, data: Record<string, unknown>) {
    this.#t = transport;
    this.#data = { ...data };
    this.#memoryDropped = data.memory_dropped === true;
    this.#memoryDroppedReason =
      this.#memoryDropped && typeof data.memory_dropped_reason === 'string'
        ? data.memory_dropped_reason
        : undefined;
    this.#operationId = operationIdOf(data);
  }

  // --- fields ---------------------------------------------------------
  //
  // Every string here is read through `str()` rather than `String()`, which is
  // OPL-3850's fix applied to the whole set. `String()` THROWS rather than
  // coercing on a value with no primitive conversion — an object off the wire
  // whose `toString` is not callable, or one made with `Object.create(null)` —
  // and `computerRecord` requires only a truthy `id`, so such a record survives
  // construction and takes down the listing it was read from at the first
  // getter access. The fix reached `status` and stopped; `raw` still carries
  // whatever could not be read (OPL-4215).

  get id(): string {
    return str(this.#data.id);
  }

  get name(): string {
    return str(this.#data.name);
  }

  /**
   * State as of the last refresh.
   *
   * `"running"` or `"stopped"` for an ordinary computer, and `"suspended"` for
   * one whose session has been written to disk — see {@link isSuspended}.
   *
   * `"building"` means one of two things. A computer made by cloning reads it
   * while its disk is copied, and becomes `"build-failed"` if that copy never
   * finished. A macOS computer reads it while it boots, after a create, a
   * start, a restart or a snapshot restore; it then becomes `"running"`, or
   * `"stopped"` (`"suspended"` if it was resuming a session) when the boot
   * failed.
   *
   * `"half-removed"` is a computer whose deletion stopped part-way and took its
   * disk with it: its files were partly removed, every call that needs a disk
   * is refused, it will never start again, and deleting it again is what
   * clears it — see {@link halfRemoved}. Read these as a closed set and
   * anything outside it as not startable.
   */
  get status(): string {
    return str(this.#data.status);
  }

  /**
   * Whether the platform SAID this computer is in the state named.
   *
   * Every decision below reads this rather than {@link status}, which is
   * coerced and therefore cannot classify: `String(['running'])` is `'running'`,
   * because an array of one joins to its element, so a malformed payload ended
   * `waitUntilRunning` on a machine nobody said was up. The same distinction
   * `terminalStatus` draws for a build and `liveMove` for a move — the coerced
   * value is what gets reported, not what gets decided on (OPL-3850, found
   * while fixing the same shape on a snapshot's `durable`).
   */
  #statusIs(name: string): boolean {
    return this.#data.status === name;
  }

  /**
   * Whether the platform sent a status this handle can classify at all.
   *
   * The other half of {@link #statusIs}, and it exists because a strict
   * comparison answers `false` for two different reasons: the status is some
   * other state, or there is no status here to compare. Every wait that acts on
   * the NEGATION of a state needs to tell those apart — `!isBuilding` is true
   * for a computer that has finished copying and equally true for a payload
   * that carried no status at all.
   */
  #statusKnown(): boolean {
    return typeof this.#data.status === 'string' && this.#data.status !== '';
  }

  /**
   * True while this computer's RAM is on disk rather than in the host.
   *
   * A suspend is a pause, not a stop: the session is written down, the host
   * gets its memory back, and the next {@link start} resumes the same processes
   * and the same open windows in about a second rather than booting.
   *
   * A computer can arrive here without anyone asking. Its host may suspend one
   * nobody has used for the host's idle window (30 minutes by default, but set
   * per host and possibly off), and input, exec and file transfers resume it
   * automatically. **Screenshots
   * deliberately do not count as use and do not resume it**, so a loop that only
   * polls the screen can be suspended out from under itself.
   */
  get isSuspended(): boolean {
    return this.#statusIs('suspended');
  }

  /** When this computer's session was saved, or `''` if it is not saved. */
  get suspendedAt(): string {
    const s = this.#data.suspended;
    return P.isRecord(s) ? str(s.at) : '';
  }

  /**
   * Why this computer was made but would not boot, or `''`.
   *
   * Only ever set on the response to a create that asked for a running machine
   * and got as far as building one. The computer exists and consumes resources, which
   * is why the platform answers with it rather than with an error alone; it is
   * simply stopped, and {@link start} may well work on a second attempt.
   *
   * Cleared by {@link refresh}, because it describes one start attempt rather
   * than the machine.
   *
   * A macOS create without secrets never sets it, and a Mac boot that fails
   * after the create answered is never reported here: read {@link status}.
   */
  get startError(): string {
    return str(this.#data.start_error);
  }

  /**
   * True while this computer's disk is still being copied, or, on a macOS
   * computer, while it is booting.
   *
   * A clone returns before its disk exists, because copying one can run for
   * minutes. Until it lands there is nothing to boot, and starting, stopping,
   * snapshotting or cloning it raises `ConflictError`. A macOS computer that is
   * booting has its disk already: starting it again changes nothing, and
   * stopping it ends the boot. Wait for either with {@link waitUntilBuilt},
   * then read {@link status}: after a Mac's boot, `stopped` or `suspended`
   * means it failed.
   */
  get isBuilding(): boolean {
    return this.#statusIs('building');
  }

  /**
   * True if this computer's disk copy never finished.
   *
   * It exists, is listed, holds whatever the copy got through, and has no usable
   * disk. Nothing will fix it on its own: delete it and clone again.
   */
  get buildFailed(): boolean {
    return this.#statusIs('build-failed');
  }

  /**
   * True if this computer's files were partly removed: a deletion stopped
   * part-way. It cannot be started or used again, and nothing clears it but
   * {@link delete}. Every wait throws on it at once rather than polling to its
   * timeout.
   */
  get halfRemoved(): boolean {
    return this.#statusIs('half-removed');
  }

  /**
   * Why the disk copy failed, or `''` if it did not.
   *
   * `build.failed` and nothing else. The sibling `build.source` names what the
   * disk is being copied *from* and is present throughout a perfectly healthy
   * build, so reading it as a fallback reason answers "why did this fail" with
   * a snapshot id — `vm-1 could not be built: snap-42`, about a computer that
   * may still be building.
   */
  get buildError(): string {
    const b = this.#data.build;
    return P.isRecord(b) ? str(b.failed) : '';
  }

  /**
   * The guest operating system: `'linux'`, `'windows'` or `'macos'`, or `''`
   * where the platform did not say. An open set; compare rather than assume
   * these are the only values.
   */
  get os(): string {
    return str(this.#data.os);
  }

  /**
   * The display protocol this computer's desktop speaks: `'wayland'`, `'x11'`,
   * or `undefined` where the platform did not say.
   *
   * THREE READINGS AND NOT TWO. `if (c.desktop)` is the wrong test — an
   * explicit `'x11'` passes it — and so is treating the absence as X11. Branch
   * on `=== 'wayland'`.
   *
   * READ IT BEFORE DRIVING A WINDOW. {@link os} is `linux` for a Wayland guest
   * and an X11 one alike, so this is the only field that separates them, and
   * two things a caller acts on change with it:
   *
   * - a {@link GuestWindow.id} is a Hyprland client address rather than an X
   *   window id. Same `0x`-and-hex shape, so nothing this API takes changes —
   *   but the id means nothing to `xdotool` or `xprop`, so anything that leaves
   *   here for X tooling through {@link exec} stops finding windows;
   * - a move or a resize of a TILED window is REFUSED rather than quietly
   *   applied to nothing. See {@link windowAction}, which is where the refusal
   *   arrives and where the way past it is written down.
   *
   * On the COMPUTER rather than only on {@link Template.desktop}, and the
   * platform publishes it in both places for a reason worth keeping straight: a
   * computer keeps the image it was cut from while a template's version can
   * advance, so the template answers a question about the CATALOGUE and this
   * one answers a question about the MACHINE.
   *
   * WHY THE ABSENCE IS NOT `'x11'` — the one place this getter parts company
   * with every other on this handle. A host deployed before OPL-4223 does not
   * send the field, and the platform passes that silence through rather than
   * naming a value, because naming one would assert a property of an image
   * nobody claimed. `str()`'s own fallback would answer `''`, a display
   * protocol no host speaks, and a fallback of `'x11'` would put the platform's
   * refused assertion back on this side of the wire. Code that reads the
   * absence as X11 is right today and wrong the first time a host is rolled
   * back.
   */
  get desktop(): string | undefined {
    const d = this.#data.desktop;
    return d == null ? undefined : str(d);
  }

  get template(): string {
    return str(this.#data.template);
  }

  // num() and not Number(), on all three: a field that is not a number at all
  // becomes NaN through Number(), and NaN CPUs fail every comparison a caller
  // writes — including the `>= 2` that was meant to be false. models.ts decodes
  // the same platform fields the same way; two rules for one payload is worse
  // than either.
  get cpu(): number {
    return num(this.#data.cpu);
  }

  get ramMb(): number {
    return num(this.#data.ram_mb);
  }

  /**
   * Guest RAM the platform LAST REPORTED it was holding for this computer, or
   * `undefined` where the payload this handle holds does not say.
   *
   * `ramMb` is what this computer is configured with; this is what it was
   * costing the account's running pool as of the last read — `ramMb` whenever a
   * process is live OR a start has been admitted for it, and 0 otherwise. The
   * two waits read it to tell a machine on its way up from one nobody is
   * starting, because `status` cannot: it is read from the guest process, and
   * an admitted start holds its memory before that process exists. So
   * `status === 'stopped'` with a non-zero value here is a boot in progress,
   * and `'suspended'` with one is a resume.
   *
   * A SNAPSHOT, not a live reading, and the distinction is the caller's to
   * keep: this is whatever the last successful read put on the handle, and a
   * refresh that failed leaves the previous value in place rather than turning
   * it into `undefined`. {@link refresh} is what makes it current.
   *
   * `number | undefined` rather than `num()`'s zero, which is the whole point:
   * a host too old to report it, one that could not be reached, or a response
   * the platform wrote before reading the computer back has said NOTHING, and
   * that is not the same as saying zero.
   */
  get runningRamMb(): number | undefined {
    const held = this.#data.running_ram_mb;
    return typeof held === 'number' && Number.isFinite(held) ? held : undefined;
  }

  get diskGb(): number {
    return num(this.#data.disk_gb);
  }

  /**
   * The screen this computer renders at, as `"WIDTHxHEIGHTxDEPTH"`.
   *
   * This is the coordinate space every pointer method and every screenshot is
   * in. Read it rather than assuming 1280x800: since resolution became a
   * create-time choice, assuming makes every click land proportionally short on
   * any computer that asked for something else. A control-plane row with no
   * host status or reported geometry returns `''`; only legacy host responses
   * fall back to the default.
   *
   * On a macOS computer it is `"WIDTHxHEIGHT"`, with no depth, and the value in
   * the create answer is a placeholder: read it once the computer is running.
   */
  get resolution(): string {
    return str(this.#data.resolution) || ('status' in this.#data ? DEFAULT_RESOLUTION : '');
  }

  /**
   * {@link resolution} as `{ width, height }`, for arithmetic.
   *
   * What the computer-use tool definition wants — `display_width_px` and
   * `display_height_px` have to equal what screenshots actually are, or the
   * model's coordinates are wrong. Unreachable, deleted and lost control-plane
   * records can report no geometry. Guard with `if (c.resolution)` before
   * reading `c.screen`; an empty resolution throws {@link ValidationError}.
   */
  get screen(): { width: number; height: number } {
    const resolution = this.resolution;
    if (!resolution) {
      throw new ValidationError(
        `${this.id} reports no resolution: check unreachable/state before reading its screen`,
      );
    }
    const [w, h] = resolution.split('x').map(Number);
    // `> 0` rather than truthiness: `!(-100)` is false, so a resolution of
    // `-100x-100` walked past a guard whose whole job is to hand back something
    // a screenshot could actually be. These two numbers become
    // `display_width_px` and `display_height_px` in a tool definition, and a
    // negative there is a model computing coordinates against a screen that
    // cannot exist.
    // Integrality subsumes the finiteness tests that used to stand here, and
    // closes the case they were extended for once rather than again: a pixel
    // count is a whole number, and `"1280.5x800.2"` otherwise came back as a
    // display_width_px of 1280.5, which is a screen no screenshot can be.
    // The platform will not send one — it refuses anything that is not a whole
    // number, and refuses odd numbers on top of that — so this is the guard
    // holding the line the API already holds, not a live hazard.
    if (
      w === undefined ||
      h === undefined ||
      !(w > 0) ||
      !(h > 0) ||
      !Number.isInteger(w) ||
      !Number.isInteger(h)
    ) {
      return { width: SCREEN_WIDTH, height: SCREEN_HEIGHT };
    }
    return { width: w, height: h };
  }

  /** Minutes untouched before the host suspends it, or `undefined` for the host default. */
  get idleSuspendMin(): number | undefined {
    // A value that is not a number is the host's own window as far as this can
    // honestly say. Number() would answer NaN, which is a minute count that
    // silently fails every comparison rather than an absence a caller can see.
    return count(this.#data.idle_suspend_min);
  }

  /**
   * When the host will stop this computer (RFC 3339, UTC), or `undefined` when
   * it has no end time. Cleared once it has stopped it.
   */
  get endsAt(): string | undefined {
    const at = str(this.#data.ends_at);
    return at === '' ? undefined : at;
  }

  /** The workspace containing this computer, or `''` when none was reported. */
  get workspaceId(): string {
    return str(this.#data.workspace_id);
  }

  /** A deep copy of the reported snapshot schedule, or `undefined` when absent or empty. */
  get snapshotSchedule(): Record<string, unknown> | undefined {
    const schedule = this.#data.snapshot_schedule;
    return P.isRecord(schedule) && Object.keys(schedule).length > 0
      ? structuredClone(schedule)
      : undefined;
  }

  /** Whether this request missed the host's answer; not a claim about the machine's health. */
  get unreachable(): boolean {
    const flag = wire(this.#data.unreachable);
    if (flag === WIRE.TRUE || flag === WIRE.FALSE) return flag === WIRE.TRUE;
    // Terminal control-plane rows also lack status, but their host is no longer
    // expected to answer. Only older responses need the status-presence fallback.
    if (this.state) return this.state === 'unreachable';
    return !('status' in this.#data);
  }

  get createdAt(): string {
    return str(this.#data.created_at);
  }

  /**
   * Where the control plane's own record says this computer has got to.
   *
   * `"live"`, `"unreachable"`, `"deleting"`, `"deleted"` or `"lost"` — see
   * {@link P.ComputerState} for what each one means. NOT the same question as
   * {@link status}: that is what the host says the machine is doing, this is
   * whether it exists at all, and the two are answered by different tiers. A
   * computer can be `"live"` and `"stopped"` at once.
   *
   * `''` on a computer that came from a route serving ONE of them, and that is
   * the platform's answer rather than an omission: such a response is served by
   * the host, so a computer that answered it is live by construction. The
   * listing is where this is carried.
   *
   * Read like {@link status} is read — coerced, and open to a word this SDK
   * predates. {@link P.ComputerState} is closed because it is only ever sent.
   */
  get state(): string {
    return str(this.#data.state);
  }

  /** When the delete was answered, RFC 3339, or `''` on a computer still there. */
  get deletedAt(): string {
    return str(this.#data.deleted_at);
  }

  /** When an operator wrote off this computer's host, RFC 3339, or `''`. */
  get lostAt(): string {
    return str(this.#data.lost_at);
  }

  /**
   * Why this computer's host is holding it paused to recover disk space, and
   * since when, or `undefined` when it is not (and on a platform that predates
   * the field).
   *
   * ITS {@link status} STAYS `running` meanwhile, while screenshots, input and
   * commands stall or fail: this is what explains a running computer whose
   * calls time out. It resumes by itself once the host has space again, and the
   * field goes; nothing needs doing. Its run time is not counted while it is
   * held. A stop meanwhile discards the paused session, and starting it again is
   * refused with a `503` while the host is still low on disk space.
   */
  get hostPaused(): HostPaused | undefined {
    return toHostPaused(this.#data.host_paused, this.id);
  }

  /**
   * Why this computer's last run ended because it ran out of memory on its
   * host, and when, or `undefined` when it did not (and on a platform, or a
   * host, that does not report it).
   *
   * Present only while its {@link status} is `stopped`. Its disk is intact;
   * whatever was only in its memory, such as unsaved work, is lost. It can be
   * started again at once, and the field goes when it is.
   */
  get outOfMemoryStop(): OutOfMemory | undefined {
    return toOutOfMemory(this.#data.out_of_memory, this.id);
  }

  /**
   * Credentials and URLs for this computer's live desktop, or `undefined`.
   *
   * What makes it possible to show somebody their own screen — in your page, not
   * the platform's dashboard — without a second call. See {@link VncConnect} for
   * why there are two credentials.
   *
   * `undefined` on a computer that came from `computers.list()`, and that is the
   * platform's decision rather than an omission: a desktop credential in every
   * list response is a credential in every log line that ever captured one,
   * whereas a caller holding a single machine is the caller about to connect to
   * it. Every response that *is* one computer carries it, so `(await
   * c.refresh()).vnc` is how a listed computer gets one.
   *
   * Also `undefined` when the platform could not reach the host holding this
   * computer, since a URL built over a missing credential answers 401 forever
   * rather than failing where it was built.
   *
   * And `undefined` on a computer from a REPLAYED answer: a create, clone,
   * update or rename resent under the same `idempotencyKey` gets the first
   * call's answer back (`Idempotent-Replayed: true`), which the platform
   * stores without `vnc` or any of its tokens and URLs. {@link refresh}
   * fetches it.
   */
  get vnc(): VncConnect | undefined {
    return toVncConnect(this.#data.vnc);
  }

  /**
   * On a computer returned by {@link Snapshots.clone}: whether the memory
   * snapshot's session was asked for and the computer was built from the disk
   * instead (platform OPL-4964). It survives {@link refresh} and
   * {@link waitUntilBuilt} on this handle; a handle obtained any other way —
   * `computers.get()`, a listing — does not know, and reads `false`.
   */
  get memoryDropped(): boolean {
    return this.#memoryDropped;
  }

  /**
   * Why {@link memoryDropped}: `"secrets"` for a snapshot of a computer that
   * held secrets, cloned without `inheritSecrets`; `"bindings unrecorded"` for
   * one taken before its bindings were recorded, which cannot be resumed with
   * them; `"capture unrecorded"` for one taken before the platform recorded
   * which capture each snapshot is. An open set: show a word you do not
   * recognise rather than switching on it. Undefined when nothing was dropped.
   */
  get memoryDroppedReason(): string | undefined {
    return this.#memoryDroppedReason;
  }

  /**
   * The lifecycle operation the last lifecycle call made through this handle
   * started (platform OPL-5055): the create or clone that returned it, or the
   * latest {@link start}, {@link stop}, {@link suspend}, {@link restart} or
   * {@link update} since. `client.operations.wait(id)` polls it to its end.
   *
   * Each of those calls replaces it with what its answer carried, so an
   * {@link update} that only renamed — which starts no operation — leaves it
   * `undefined`. A {@link refresh} leaves it alone: reads never carry one.
   * `undefined` on a handle from `computers.get()` or a listing, and wherever
   * the platform could not record the operation, with the call done either way.
   *
   * Most are `succeeded` before the call returns. A clone's is `running` until
   * its disk is copied, which is what {@link waitUntilBuilt} also waits for.
   */
  get operationId(): string | undefined {
    return this.#operationId;
  }

  // --- bound secrets --------------------------------------------------
  //
  // Read off the computer record itself, so a listing answers them without a
  // call per computer. {@link secrets} is the call that also answers the
  // `version` a change sends back.

  /**
   * The secrets this computer is bound to, as references — which secret, which
   * revision of it was last delivered, and the variable or file it lands under.
   * Never a value. `undefined` on a computer that holds none (the platform
   * omits the whole group), and on a row that could not say.
   *
   * Decoded as strictly as {@link secrets}: a row this client cannot read
   * throws rather than being dropped, because a list missing a binding is the
   * list a caller would edit and send back.
   */
  get secretBindings(): SecretBinding[] | undefined {
    const list = this.#data.secrets;
    if (list === undefined || list === null) return undefined;
    if (!Array.isArray(list)) throw new MandalaError(`expected ${this.id}'s secrets to be a list`);
    return list.map((row, i) => toSecretBinding(row, i));
  }

  /**
   * How many delivering starts this computer has had. Each cold start of a
   * computer that holds secrets is one; {@link secretsApplied} names the one
   * its receipt is for. `undefined` when not reported.
   */
  get secretsGeneration(): number | undefined {
    const g = this.#data.secrets_generation;
    return typeof g === 'number' && Number.isInteger(g) && g >= 0 ? g : undefined;
  }

  /**
   * The receipt that the bound values reached the desktop session: which start,
   * when, and which revision of each secret. A start whose delivery did not
   * land has no receipt for its generation, and {@link secretsError} says why.
   * `undefined` before the first delivery.
   */
  get secretsApplied(): SecretsApplied | undefined {
    return toSecretsApplied(this.#data.secrets_applied);
  }

  /**
   * Why the last delivering start was stopped, as one fixed sentence naming the
   * class of failure — never a value. The computer stays stopped until started
   * again. `undefined` when the last delivery landed or none was tried.
   */
  get secretsError(): string | undefined {
    const e = this.#data.secrets_error;
    return typeof e === 'string' && e ? e : undefined;
  }

  /**
   * Whether this computer's desktop is missing a change to its secrets that a
   * restart would deliver — a binding, a name, or a newer value it does not
   * hold; or, once every binding is removed, whether its session still holds
   * the old values.
   *
   * THREE ANSWERS AND AN ABSENCE, and none of them is to be read as another:
   *
   * - `true` — pending: restart to deliver (on a macOS computer with secrets
   *   bound, stop it and start it; `restart()` is refused there and nothing is
   *   replaced live). Only ever true of a running or suspended computer.
   * - `false` — the desktop holds what is bound.
   * - `null` — the platform COULD NOT CHECK (the current values could not be
   *   read, or the last delivery predates the record of the names it was made
   *   under). Unknown, not false; a restart (on macOS, a stop and a start)
   *   makes it known.
   * - `undefined` — not reported. On a computer with no secrets bound the
   *   platform sends it only while true, so there absence means not pending; on
   *   a row that could not reach the host it means nothing at all.
   *
   * A value of any other type reads as `null`: unknown, never a guess.
   */
  get secretsPending(): boolean | null | undefined {
    if (!('secrets_pending' in this.#data)) return undefined;
    const v = this.#data.secrets_pending;
    return typeof v === 'boolean' ? v : null;
  }

  /**
   * Whether values are on their way into this computer's desktop right now.
   *
   * A computer comes back `running` a few seconds before its secrets land, and
   * a command run in between sees them unset. True from a delivering start
   * until the values are applied; also while a reboot inside it, or a replaced
   * file, has them delivered again. {@link waitForSecrets} waits on it.
   *
   * `false` on a computer that is not running and after a delivery that failed
   * ({@link secretsError} says why). `undefined` when not reported: a computer
   * with no secrets bound, or a platform that predates the field.
   */
  get secretsDelivering(): boolean | undefined {
    const v = this.#data.secrets_delivering;
    return typeof v === 'boolean' ? v : undefined;
  }

  // --- browser proxy --------------------------------------------------

  /**
   * The proxy this computer's browsers are sent through — Chromium, Chrome and
   * Firefox, as a locked policy each reads when it starts. Nothing else on the
   * computer uses it: `exec`, a terminal and every other program reach the
   * network directly. `undefined` when none is set.
   *
   * Decoded strictly: a value this client cannot read throws rather than being
   * dropped, because {@link update} replaces the setting whole and this is what
   * a caller would edit and send back. It carries the proxy's
   * `credentialsSecretId`, so `update({ browserProxy: { ...c.browserProxy!,
   * bypass } })` keeps the credentials. Spread it only to keep the same
   * `server`: the credentials are sent to whatever server the setting names,
   * so a new `server` needs `credentialsSecretId` dropped or given again for
   * that server, or the old proxy's username and password go to the new one.
   */
  get browserProxy(): BrowserProxy | undefined {
    return toBrowserProxy(this.#data.browser_proxy, this.id);
  }

  /**
   * Whether this computer's disk is stored on encrypted storage: `true` when
   * the host holding it has verified that everything it stores computer disks
   * on is encrypted at rest, `false` when it is not or does not report it.
   *
   * `undefined` when the platform could not say: the computer's host could not
   * be asked, the response was written before the computer was read back, or
   * the platform predates the field. Never folded into `false`.
   *
   * Read-only. Encryption at rest protects a disk on powered-off or removed
   * drives, not from the running host.
   */
  get diskEncrypted(): boolean | undefined {
    const v = this.#data.disk_encrypted;
    if (v === undefined || v === null) return undefined;
    if (typeof v !== 'boolean') {
      throw new MandalaError(`expected ${this.id}'s disk_encrypted to be a boolean`);
    }
    return v;
  }

  /**
   * Whether this running computer's browsers are still waiting for its
   * {@link browserProxy} — just after a create, a start or a change — or its
   * guest still holds the files of one just removed.
   * {@link waitForBrowserProxy} waits on it.
   *
   * `false` on a computer that is not running, where the setting is applied as
   * it starts, and on a platform that predates the field. A browser already
   * running when the setting changes applies it at its next start.
   */
  get browserProxyPending(): boolean {
    const v = this.#data.browser_proxy_pending;
    if (v === undefined || v === null) return false;
    // Strict, since a wait decides on it: a value that is not a boolean is not
    // a "no" this client can honestly read into it.
    if (typeof v !== 'boolean') {
      throw new MandalaError(`expected ${this.id}'s browser_proxy_pending to be a boolean`);
    }
    return v;
  }

  // --- egress proxy ---------------------------------------------------

  /**
   * The proxy ALL of this computer's outbound TCP is sent through — `exec`,
   * terminals, package managers and browsers alike — taken on its host, so
   * nothing inside the computer can opt out. It fails closed: when the proxy is
   * down or refuses, the connection fails and nothing is sent directly. UDP to
   * the internet and ICMP are dropped, and DNS lookups still go to the
   * platform's resolver. `undefined` when none is set.
   *
   * Decoded strictly, as {@link browserProxy} is, and it carries the
   * `credentialsSecretId`. The credentials are for the server they were set
   * with, and are sent to whatever server the setting names: to change the
   * server, send `{ server }` alone (no credentials) or
   * `{ server, credentialsSecretId }` naming that server's secret. Spreading
   * this with a new `server` would send the old proxy's username and password
   * to the new one.
   */
  get egressProxy(): EgressProxy | undefined {
    return toEgressProxy(this.#data.egress_proxy, this.id);
  }

  /**
   * Whether this running computer's {@link egressProxy} names credentials its
   * host does not hold yet — just after a create or a change, after the host
   * restarts, or once the secret is deleted. Every connection the computer
   * opens meanwhile is closed, never sent directly; it usually clears within
   * seconds (after a delete, only once the proxy is saved naming a secret that
   * exists), and {@link waitForEgressProxy} waits on it. `false` on a computer
   * that is not running, and on a platform that predates the field.
   */
  get egressProxyPending(): boolean {
    const v = this.#data.egress_proxy_pending;
    if (v === undefined || v === null) return false;
    if (typeof v !== 'boolean') {
      throw new MandalaError(`expected ${this.id}'s egress_proxy_pending to be a boolean`);
    }
    return v;
  }

  /**
   * Why this running computer's proxied connections are failing: the reason the
   * last one was closed without a tunnel, when, and how many have failed since
   * one last opened. Inside the computer such a connection reads as the
   * destination closing it at once, so this is where to look. `undefined` while
   * connections are not failing, on a computer that is not running, and on a
   * platform that predates the field. It goes when a connection next opens
   * through the proxy, when {@link egressProxy} changes, and when the computer
   * stops.
   */
  get egressProxyLastError(): EgressProxyLastError | undefined {
    return toEgressProxyLastError(this.#data.egress_proxy_last_error, this.id);
  }

  /** The API response verbatim, including any fields this SDK predates. */
  get raw(): Record<string, unknown> {
    // A deep copy. A shallow one shares every nested object, and
    // `raw.vnc.token = ...` silently rewriting this handle's own state is not
    // a copy of anything.
    return structuredClone(this.#data);
  }

  /**
   * {@link raw}, minus the desktop credentials.
   *
   * `JSON.stringify(computer)` is what a casual log line does, and a
   * credential in a log line is exactly what the platform strips them from
   * listings to prevent — see {@link vnc}. Read them deliberately, off
   * {@link vnc} or {@link raw}, not as a side effect of serializing.
   */
  toJSON(): Record<string, unknown> {
    const { vnc: _vnc, ...rest } = this.raw;
    return rest;
  }

  // --- lifecycle ------------------------------------------------------

  /**
   * Re-read this computer's state from the API.
   *
   * Also how a computer from `computers.list()` acquires a {@link vnc} connect
   * surface, which the list deliberately omits.
   */
  async refresh(opts: CallOptions = {}): Promise<this> {
    const data = P.computerPayload(
      await this.#t.json('GET', P.computer(this.id), { signal: opts.signal }),
    );
    // Guarded for the reason #power is guarded, on the route that has less
    // excuse: assigned unguarded, a 204 or an empty body flattens to `{}` and
    // this handle loses its id along with everything else — every field then
    // reads as absent, and the next call is aimed at `computers/`. #power can
    // fall back to a refresh; a refresh has nowhere to fall back to, so the
    // answer that was not a computer is named as such.
    if (!data.id) {
      throw new MandalaError(`expected a computer from GET ${P.computer(this.id)}`);
    }
    this.#data = data;
    return this;
  }

  /**
   * Start this computer, or resume it if its session was suspended.
   *
   * A suspended computer does not boot: its saved RAM is read back and the same
   * processes and windows come up roughly a second later.
   *
   * `resumeOnly` resumes only if a saved session still exists. Without one, the
   * request succeeds without booting the stopped computer. Success does not
   * guarantee it is running; this handle reflects the state returned by the
   * API, refreshed when the action returns only an acknowledgement.
   *
   * Which wait comes next matters, and both read the same figure to decide.
   * {@link waitUntilRunning} and {@link waitForGuest} each refuse a stopped
   * computer the platform reports it is holding nothing for — the ordinary
   * outcome of a no-op — and say to call `start()`. Where the platform does not
   * report that figure, neither refuses: they wait, and spend the whole
   * timeout. Read `status`, or {@link runningRamMb}, rather than either. Call
   * plain `start()` when the intent was to boot the computer.
   *
   * On a macOS computer this returns once the boot has begun, not finished, and
   * the call's operation already reads `succeeded`, so neither proves the Mac is
   * ready. Poll with {@link refresh} (or {@link waitUntilBuilt}) while the
   * status is `building`, allowing about five minutes. `running` normally means
   * it booted; `stopped`, or `suspended` when it was resuming a session, means
   * the boot failed, and that read does not say why. A failed boot can also stay
   * `running`, so confirm with a short exec before relying on it. `resumeOnly`
   * on a suspended macOS computer is the exception: it waits for the desktop,
   * and is a {@link ConflictError} if it does not come up.
   */
  async start(
    opts: { resumeOnly?: boolean } & CallOptions & IdempotencyOptions = {},
  ): Promise<this> {
    return this.#power('start', opts, P.startQuery(opts.resumeOnly));
  }

  /**
   * Stop this computer, discarding a suspended session if it has one.
   * Finite request timeouts are widened to at least 95 seconds. Larger or disabled
   * client deadlines and explicit caller cancellation are preserved.
   *
   * Use {@link suspend} to keep it.
   *
   * The guest is asked to shut down and given time to do it. `force` skips the
   * asking and pulls the power — the equivalent of holding the button in. It is
   * what to reach for when a guest will not come down on its own, and it can
   * lose whatever had not been written to disk, so it is not the default and
   * should not be the first attempt.
   */
  async stop(opts: { force?: boolean } & CallOptions & IdempotencyOptions = {}): Promise<this> {
    return this.#power('stop', opts, P.stopQuery(opts.force));
  }

  /**
   * Write this computer's RAM to disk and give the host its memory back.
   *
   * A pause rather than a stop: {@link start} afterwards resumes the same
   * session — same processes, same open windows — in about a second instead of
   * booting. {@link stop} discards it and leaves an ordinary stopped computer.
   *
   * The computer must be running: a stopped one answers `ConflictError` with
   * {@link APIError.reason} `unavailable`, and `start()` is the fix.
   *
   * NOT EVERY `ConflictError` HERE CLEARS BY WAITING. Only `reason:
   * "contention"` does — a capture or a clone reading the disk, a migration in
   * flight, somebody driving the guest at that moment, secrets on their way to
   * the guest — and {@link isTransient} answers true for it. `reason:
   * "unsupported"` (a computer holding secrets whose session they never
   * reached, or a host that cannot read the computer's process) clears only
   * with a stop and a start, or a host repair by support. It is also the answer
   * for a macOS computer with secrets bound: {@link stop} it instead, which
   * ends its session, or remove every binding ({@link setSecrets} with `[]`)
   * and {@link restart} it before suspending. Removing the bindings is not
   * enough by itself: a Mac whose binding was removed or renamed while it ran
   * is refused the same way until it has been restarted, or stopped and
   * started. A 409 with no `reason` is unclassified: the guest did not say
   * whether its secrets reached the boot it is running, and waiting does not
   * settle it.
   *
   * An {@link UnavailableError} (503) can also mean the host does not have the
   * disk space to save this computer's memory while keeping its own reserve
   * free.
   *
   * On a macOS computer that refusal is a 507 instead, an {@link APIError} whose
   * `code` is `insufficient_storage`. Nothing was paused or saved and the
   * computer keeps running: try again later, or {@link stop} the computer,
   * which ends its session.
   *
   * {@link suspendNotStarted} tells a refusal made before saving began (a 400,
   * 409, 503 or 507 whose body carries `suspend_outcome: "not_started"`):
   * nothing was paused or saved by this call, and it may be sent again later.
   * Use a new idempotency key after a 503 or 507 from a macOS computer, whose
   * key is spent and answers `409 idempotency_outcome_unknown` (a call without
   * `idempotencyKey` sends a fresh one); after any other such refusal the same
   * key may be sent again. Any refusal WITHOUT the field may already have saved
   * the session, whatever its status: {@link refresh} before any other
   * lifecycle call, because {@link stop} discards a saved session.
   *
   * This call answers once the memory is on disk: usually seconds, but minutes
   * for a computer with a lot of memory, a busy disk or a macOS computer. It is
   * given at least 1,880 seconds, whatever a shorter client `timeoutMs` says;
   * your runtime can give up first (Node's built-in fetch waits 300 seconds for
   * response headers). Giving up does not cancel the suspend: after a
   * {@link ConnectionInterruptedError} it may still be saving or may have
   * finished, so {@link refresh} before {@link stop} or {@link restart}.
   */
  async suspend(opts: CallOptions & IdempotencyOptions = {}): Promise<this> {
    return this.#power('suspend', opts);
  }

  /**
   * Reset this computer.
   *
   * Raises `ConflictError` while a suspended session is saved, since a restart
   * would have to guess whether you meant to resume that session or throw it
   * away. Start it or stop it first.
   *
   * On a macOS computer this returns once the boot has begun, not finished:
   * wait for it as after {@link start}.
   *
   * Desktop credentials do not survive this — see {@link vnc}.
   *
   * A macOS computer with secrets bound cannot be restarted: running or
   * stopped, this is a `ConflictError` with reason `unsupported` that never
   * clears by waiting. Call {@link stop} and then {@link start}, which delivers
   * them.
   *
   * Any other computer with secrets bound has them delivered again as it comes
   * back, and reads `running` a few seconds before they land: a command run in
   * between sees them unset. {@link waitForSecrets} after this waits for them
   * on a platform that reports that redelivery, as {@link secretsDelivering}
   * true until they are applied. On one that does not, `secretsDelivering` may
   * read false before they land, and the wait returns as soon as it does. On a
   * platform that predates the field it is `undefined`, and the wait instead
   * compares the receipt's generation ({@link secretsApplied}) with
   * {@link secretsGeneration}, returning once the receipt has caught up. Either way
   * the wait can return before the values land, so a command that must not run
   * without its secrets checks for them itself.
   */
  async restart(opts: CallOptions & IdempotencyOptions = {}): Promise<this> {
    return this.#power('restart', opts);
  }

  async #refreshAfterMutation(mutation: string, opts: CallOptions): Promise<this> {
    try {
      return await this.refresh(opts);
    } catch (cause) {
      // The mutating request has already answered successfully. Keep that fact
      // out of the transient error taxonomy: retrying a start, stop, restart or
      // update because only this GET failed can repeat work that was applied.
      throw new MandalaError(
        `${mutation} succeeded, but refreshing ${this.id} failed; this handle still has its ` +
          'previous state. Do not retry the mutation solely because of this refresh failure.',
        { cause },
      );
    }
  }

  // The one action helper in this class whose argument is a variable rather
  // than a literal written at the call site, so it is the one place the route
  // builder's union has to be restated. Four values, all four of them power.
  async #power(
    action: 'start' | 'stop' | 'suspend' | 'restart',
    opts: CallOptions & IdempotencyOptions = {},
    query?: Query,
  ): Promise<this> {
    // Use a computer response directly, and refresh after an acknowledgement
    // or 204. In particular, a resume-only start can acknowledge success while
    // leaving the computer stopped; only the returned state tells us otherwise.
    const answer = await this.#t.json('POST', P.computerAction(this.id, action), {
      query,
      headers: idempotencyHeaders(opts.idempotencyKey),
      signal: opts.signal,
      minTimeoutMs: POWER_TIMEOUT_MS[action],
    });
    this.#operationId = operationIdOf(answer);
    const data = P.computerPayload(answer);
    if (data.id) {
      this.#data = data;
      return this;
    }
    return this.#refreshAfterMutation(`POST ${P.computerAction(this.id, action)}`, opts);
  }

  /**
   * Copy this computer into a new one. The source must be stopped or
   * suspended; a running one is refused with {@link ConflictError}.
   *
   * A macOS source must be stopped, with no saved session: a suspended one is
   * refused with a {@link ConflictError} whose reason is `unsupported`, and
   * retrying does not clear it. {@link stop} it first, which discards the saved
   * session; to keep what was open, {@link start} it, save your work, then stop
   * it.
   *
   * The clone keeps this computer's size, but not its other settings: the idle
   * window (a never-suspend `0` included), the snapshot schedule, the end time,
   * the browser proxy and the egress proxy are all unset on it, and it has no
   * secrets bound. Set again what it needs, before {@link start}: until then its
   * traffic is not proxied and no automatic snapshots are taken of it.
   *
   * Returns as soon as the new computer exists, which is before its disk does:
   * copying a disk runs for minutes, so the clone comes back `"building"` and
   * fills in behind you. Follow with {@link waitUntilBuilt} before starting it.
   */
  async clone(name?: string, opts: CallOptions & IdempotencyOptions = {}): Promise<Computer> {
    const path = P.computerAction(this.id, 'clone');
    const data = await this.#t.json('POST', path, {
      body: P.nameBody(name),
      headers: idempotencyHeaders(opts.idempotencyKey),
      signal: opts.signal,
    });
    const answer = await replayedComputer(this.#t, data, 'POST', path, opts.signal);
    const record = P.computerPayload(answer);
    if (!record.id) throw new MandalaError(`expected a computer from POST ${path}`);
    return new Computer(this.#t, record);
  }

  /**
   * Change this computer's name, size, idle window, browser proxy or egress
   * proxy, and return it changed.
   *
   * A name is a label — nothing is derived from it, so a rename moves no bytes
   * and breaks no reference. The platform trims whitespace and control
   * characters and caps the result at 64 characters, so {@link name} afterwards
   * may not be exactly what was passed in.
   *
   * Send one setting per update: a name, a size (`cpu`, `ramMb` and `diskGb`
   * may go together), `idleSuspendMin`, an end time, `browserProxy` or
   * `egressProxy`. Two of them together are refused here, before any request,
   * because one request could not honour both without applying half of it.
   *
   * A resize needs the computer stopped, and disks grow only.
   *
   * Snapshots already taken keep the name they were captured under.
   *
   * Refused on a macOS computer with a {@link ConflictError} whose reason is
   * `unsupported_on_macos`, whatever the setting.
   *
   * `browserProxy` travels alone and replaces the setting whole; `null`
   * removes it and takes its files out of the computer. Whole includes the
   * credentials: a `credentialsSecretId` left out is removed, and the browsers'
   * upstream then answers `407`, so start from {@link browserProxy} to change
   * one part. The id's secret must be bound to this computer as a file
   * (a computer's first secrets are bound while it is stopped), or the change
   * is refused with a `400`; http:// proxies only for now. A running computer has
   * the change within seconds — {@link waitForBrowserProxy} before starting a
   * browser that must use it — and a stopped or suspended one is given it as
   * it starts. Which proxies are accepted is the platform's rule, and a value
   * it refuses is a `400` naming why.
   *
   * `egressProxy` also travels alone — refused here, before any request,
   * beside any other field — and replaces the setting whole, credentials
   * included; `null` removes it. A running computer has the change when the
   * answer arrives, and the connections it had open through the proxy are
   * closed; a stopped or suspended one is given it before it starts. One
   * naming `credentialsSecretId` closes every connection until the host holds
   * the value ({@link egressProxyPending}). A host that cannot take the
   * setting — or an `https://` one, or credentials — answers `409` with reason
   * `unsupported`, and one that cannot put it into effect now a `503`. After
   * any other `5xx`, or no answer, it may or may not have taken effect: read
   * the computer, and send the setting again if it stays pending.
   */
  async update(args: P.UpdateArgs, opts: CallOptions & IdempotencyOptions = {}): Promise<this> {
    const body = P.updateBody(args);
    const endTime = P.endTimeRequest(args);
    const timing = P.exchangeClock();
    // An update resent under its key is answered with the first call's
    // answer, whose end time was worked out from that call's clock.
    let replayed = false;
    const answer = await this.#t.json(
      'PATCH',
      P.computer(this.id),
      { body, headers: idempotencyHeaders(opts.idempotencyKey), signal: opts.signal },
      (_, headers) => {
        replayed = headers.get('idempotent-replayed')?.trim().toLowerCase() === 'true';
        timing.headers(headers);
      },
    );
    const clock = timing.finish();
    this.#operationId = operationIdOf(answer);
    const data = P.computerPayload(answer);
    // #power's guard, for #power's reason: a platform that answered 204 would
    // otherwise leave this handle holding `{}` — no id, no name, no status —
    // and reporting the update as applied.
    if (data.id) {
      this.#data = data;
      confirmEndTime(this.#data, endTime, 'update', clock, replayed);
      return this;
    }
    await this.#refreshAfterMutation(`PATCH ${P.computer(this.id)}`, opts);
    confirmEndTime(this.#data, endTime, 'update', clock, replayed);
    return this;
  }

  /**
   * Move this computer to another host in its region, so a resize that its
   * current host cannot run becomes possible.
   *
   * THE SECOND HALF OF A REFUSED RESIZE, and only ever that. {@link update}
   * throws {@link MoveRequiredError} when the size asked for is more RAM than
   * the host this computer is on can run; `movePossible` on that error says
   * whether anywhere in the region can run it, and this is how a caller agrees
   * to go there. Calling it without having been refused first is an operation
   * nobody needed: a size that fits where the computer already is is answered
   * with a 409 rather than a pointless multi-gigabyte copy.
   *
   * A separate call rather than an option on {@link update}, deliberately, and
   * the platform draws the same line: this copies the computer's disk to
   * different hardware, and a resize that relocated a machine without being
   * asked is exactly what neither side will do.
   *
   * THE COMPUTER MUST BE STOPPED. Suspended is not stopped here, unlike a
   * resize — a saved desktop only loads on the host that wrote it, so it cannot
   * travel. Resume and stop it, or discard the session, first. Leave it stopped
   * until the move ends, not just until this returns: if it is started before
   * the disk copy begins, the move ends `failed` with nothing moved. Stop it and
   * call this again.
   *
   * ANSWERS BEFORE IT FINISHES. The returned {@link Move} is the operation as it
   * stood the moment it was accepted, with `live` true and the disk copy running
   * behind it; {@link waitForMove} is the other half, and it takes this value —
   * a `Move` carries no id, so the record returned here is what ties a wait to
   * this move rather than to one that finished earlier today. One move runs per
   * account at a time.
   *
   * Everything is decided again at the moment this runs — the plan, the state of
   * the computer, and which host it goes to — so it can still refuse even though
   * the resize offered it.
   *
   * NOT `move`, which on this class is the mouse pointer and has been since
   * before there was anything else to move. The platform calls the operation a
   * move and the record it returns is a {@link Move}; the verb here is
   * `relocate` because a `move(x, y)` that sometimes migrated a virtual machine
   * between hosts would be the worst overload in this file.
   */
  async relocate(args: P.MoveArgs, opts: CallOptions & IdempotencyOptions = {}): Promise<Move> {
    const data = await this.#t.json('POST', P.computerAction(this.id, 'move'), {
      body: P.moveBody(args),
      headers: idempotencyHeaders(opts.idempotencyKey),
      signal: opts.signal,
    });
    if (!P.isRecord(data)) {
      throw new MandalaError(`expected a move from POST ${P.computerAction(this.id, 'move')}`);
    }
    const move = toMove(data);
    // Refused here rather than left to the wait, the way `snapshotId` refuses a
    // row that names no snapshot. `toMove` coerces an absent `started_at` to
    // `''`, so a 202 that omitted or renamed it would return from here looking
    // perfectly well-formed and then make the very next documented line —
    // `waitForMove(move)` — throw a ValidationError blaming the CALLER for a
    // value this method handed them. A move with no start is also a move
    // nothing can be anchored to, which is the whole of what a wait does.
    if (Number.isNaN(Date.parse(move.startedAt))) {
      throw new MandalaError(
        `expected the move from POST ${P.computerAction(this.id, 'move')} to carry a readable ` +
          `started_at, which is what waitForMove anchors to; got: ` +
          `${`${JSON.stringify(data)}`.slice(0, 200)}`,
      );
    }
    return move;
  }

  /**
   * Wait for the move {@link relocate} accepted to stop running, and answer
   * what happened.
   *
   * ```ts
   * const move = await c.relocate({ ramMb: 32768 });
   * const outcome = await c.waitForMove(move);
   * ```
   *
   * THE MOVE IS REQUIRED, and it is the argument this method is about. A
   * {@link Move} carries no id, so the move's own `startedAt` is what says which
   * operation this wait is watching: a row of this computer's is this move iff
   * its `startedAt` EQUALS that string. See {@link moveAnchor} for why equality
   * is exact and safe — one row per computer, one stored string, one clock.
   *
   * `GET /moves` keeps a day of finished moves beside the ones running now, but
   * that is true ACROSS THE ACCOUNT and not for one computer: the platform keys
   * that table by computer id and writes a move with `INSERT OR REPLACE`, so at
   * most one row of it is ever this computer's. The anchor is not there to pick
   * between rows, then. It is there because `INSERT OR REPLACE` also means a
   * SECOND relocate on this same computer overwrites this move's row mid-wait,
   * and without an anchor the wait would report the new move's outcome as this
   * one's.
   *
   * An RFC3339 timestamp with a zone is accepted in its place, so a process that
   * restarted can still wait on a `startedAt` it persisted — but it must be the
   * value the platform stored, VERBATIM, since the match is string equality and
   * a re-formatted instant is a different string. Anything else — a stamp with
   * no zone, a `Move` with no readable start — is a {@link ValidationError}
   * before any request is made.
   *
   * Polls the account's moves and picks out this computer's. It does NOT throw
   * for a move that ended badly, and that is the decision worth knowing: the
   * three failures are three different situations with three different remedies
   * — see {@link Move.state} — and collapsing them into one thrown error is
   * exactly how `moved`, where the computer HAS changed hardware, gets read as
   * "nothing happened". Read `state`.
   *
   * A LISTING WITH NO ROW FOR THIS COMPUTER IS AN OUTCOME, and on the first
   * poll. The platform writes the row with `INSERT OR REPLACE` inside the
   * transaction that precedes the 202 and answers with a read-back of that row,
   * out of one database with no replica behind it — so by the time a caller
   * holds a move to wait on, the row exists. There is no "not visible yet" to
   * wait out, and absence on a listing this client read whole is a row that has
   * LEFT.
   *
   * Throws {@link MandalaError} at once if this computer's row carries a
   * DIFFERENT `startedAt`: on this platform that is another relocate having
   * taken the computer over and replaced the row, and the outcome of this move
   * is no longer recorded anywhere. Fast rather than polled, because that does
   * not un-happen.
   *
   * Throws {@link TimeoutError} if the move is still going, or still not
   * listed, when the timeout runs out. The move is not stopped by that; only
   * the waiting is, and there is no cancelling a disk crossing between two hosts
   * in any case.
   *
   * Throws {@link MandalaError} on the first poll of a listing this client could
   * read WHOLE that carries no row for this computer — the computer was deleted
   * and its move's row went with it, or a finished move was dismissed. Waiting
   * longer cannot bring back a row that has left, so spending the rest of the
   * deadline to say so would be its own defect. Rows that could not be decoded
   * are the exception: one of those might be this move, so a listing with any of
   * them says nothing either way and the wait goes on.
   *
   * The default timeout is generous because the work is: a small overlay crosses
   * in seconds and a full Windows disk takes minutes, plus minutes more when the
   * target has to be sent the image this computer was built from first.
   */
  async waitForMove(move: Move | string, opts: WaitOptions = {}): Promise<Move> {
    // Before the deadline is set, because a bad anchor is the caller's mistake
    // and nothing has been sent yet.
    const anchor = moveAnchor(move);
    const { timeoutMs = 900_000, pollMs = 3_000, signal } = opts;
    checkWait(timeoutMs, pollMs);
    const deadline = Date.now() + timeoutMs;
    let polled = false;
    let delayMs = pollMs;
    let last: Move | undefined;
    // Whether the MOST RECENT poll answered, as against whether any ever did —
    // Builds.wait's `observed`, for its reason. Without it a wait whose polls
    // all failed after the first quoted that first one and said the move "was
    // still moving": a claim about the present tense made from an observation
    // that may be the whole timeout old.
    let observed = false;
    // Whether the most recent poll read the listing, could not decode all of
    // it, and this move was not among what it could — the third thing a poll can
    // say, and one the other two flags cannot spell: `observed` false covers a
    // listing nobody could fetch as well, and those two end a wait with entirely
    // different sentences. A poll that read the listing WHOLE and did not find
    // the row never sets this, because it does not come back.
    let absent = false;
    // THE LAST SUCCESSFUL POLL'S, and cleared by every poll that read no
    // listing, which is what makes that true. Left standing across one they
    // would let a timeout describe the listing as it was a quarter of an hour
    // ago — two undecodable rows read once, then fifteen minutes of silence —
    // in a sentence written in the present tense about what can be made out
    // now. A poll the deadline cut short read no listing either, which is the
    // half of that this loop went on getting wrong after it stopped getting the
    // other half wrong.
    let unreadableLast = 0;
    // The other half of the last poll's shortfall, kept beside it rather than
    // added into it: a row that is not an object and a row that names no
    // computer are two different things to have found. See {@link blindness}.
    let unmatchableLast = 0;
    // Cumulative, and only for the sentence a timeout that never saw the move
    // ends with: "every poll failed" is a different statement from "they
    // answered and it was not there", and one wait can do both. `aborts` is the
    // third of those, kept apart from `failures` because a poll this wait's own
    // deadline cut short is not a poll the platform failed — counting the two
    // together is how a wait with one 503 and three expired polls reported that
    // every poll had failed.
    let reads = 0;
    let failures = 0;
    let aborts = 0;
    for (;;) {
      if (Date.now() >= deadline) {
        throw new TimeoutError(
          moveTimeoutText({
            id: this.id,
            timeoutMs,
            anchor,
            last,
            observed,
            absent,
            unreadable: unreadableLast,
            unmatchable: unmatchableLast,
            reads,
            failures,
            aborts,
          }),
        );
      }
      // The sleep comes before every poll but the first, as waitUntilBuilt's
      // does and for its reason: a move that finished while the caller was doing
      // something else is one round trip from being known to have finished.
      if (polled) await sleepUntilNextPoll(delayMs, deadline, signal);
      polled = true;
      delayMs = pollMs;
      if (Date.now() >= deadline) continue;
      try {
        const moves = await this.#t.json(`GET`, P.MOVES, {
          signal: deadlineSignal(deadline - Date.now(), signal),
        });
        // `moveRows` rather than `expectMoves`, because this listing is
        // account-WIDE: the filter below is here precisely because most of its
        // rows are other computers'. Refusing the whole listing over one of
        // those would abort a wait whose own move is present and readable.
        const { rows, unreadable } = moveRows(moves, 'GET', P.MOVES);
        // The rows that are objects and still cannot be attributed. The filter
        // below is `computer_id === this.id` on the RAW row — strict, so that a
        // coerced `String(['vm-1'])` cannot pick a malformed row out of this
        // account-wide listing and return it as this computer's move (OPL-3850)
        // — and the cost of that is a row carrying `['vm-1']` being dropped by
        // the filter while `unreadable` counts it as fine. Such a row might be
        // THIS computer's, so a listing holding one cannot support "your move is
        // not listed" (OPL-4587).
        const unmatchable = unmatchableRows(rows, 'computer_id');
        reads += 1;
        const ours = rows
          .map(toMove)
          // THE RAW row, for the reason the snapshot filter gives: `str()` is a
          // coercion and `String(['vm-1'])` is `'vm-1'`, so a malformed row was
          // picked out of this account-wide listing and returned as this
          // computer's move (Codex review, third pass, OPL-3850).
          .filter((m) => belongsToComputer(m.raw, this.id));
        // Exact equality on the stored string, which is all the selection this
        // needs: the platform keys its moves table by computer id, so `ours` has
        // at most one row, and that row's `started_at` and the anchor are the
        // same value out of the same database. The decoded `startedAt` on both
        // sides — the anchor came through `str()` in `toMove` too, so nothing is
        // being compared to something coerced differently.
        const mine = ours.find((m) => m.startedAt === anchor);
        // A row for this computer that is NOT this move. One row per computer
        // and `INSERT OR REPLACE` leave exactly one reading of that: another
        // relocate on this computer replaced our row, and the outcome of the
        // move this wait was started for is no longer recorded anywhere. Failing
        // fast is safe — the replacement cannot un-happen, and the row can only
        // have been written after ours — where polling on would spend the whole
        // deadline to reach the same sentence with less to say in it.
        if (!mine && ours.length > 0) {
          const other = ours.map((m) => m.startedAt || '(none)').join(', ');
          throw new MandalaError(
            `${this.id}'s move started at ${anchor}, but the row for it on GET ${P.MOVES} now ` +
              `starts at ${other} — a newer move replaced it, which is what a second relocate ` +
              `on this computer does. This move's outcome is no longer recorded; read the ` +
              `state of the move that took it over with moves.list`,
          );
        }
        if (!mine) {
          // Absence is conclusive AT ONCE, and the platform is what makes it so.
          // `insertMove` writes the row with `INSERT OR REPLACE` inside the
          // transaction that precedes the 202 and returns a read-back of it,
          // over one synchronous database keyed by computer id with no replica
          // behind it — so the row exists before the caller can hold anything to
          // wait on, and there is no "not visible yet" state to poll through.
          // What is left is a row that has LEFT, which this platform does do:
          // it drops the row when the computer is deleted, when a finished move
          // is dismissed, and when the sweep clears finished rows that have
          // aged out. Spending the rest of a quarter-hour deadline to reach that
          // same sentence with less in it would be its own defect.
          //
          // Rows this client could not decode are the one exception, and it is
          // not a hedge: any one of THOSE might be this very move, so an empty
          // result after dropping some says "nobody could tell" — a different
          // sentence, which must not borrow this one's certainty. Then the
          // deadline is left to be the answer.
          if (unreadable === 0 && unmatchable === 0) {
            throw new MandalaError(
              `${this.id}'s move is not listed by GET ${P.MOVES}, on a listing read in full; a ` +
                `move's row leaves that listing when its computer is deleted, and when a ` +
                `finished move is dismissed`,
            );
          }
          absent = true;
          observed = false;
          unreadableLast = unreadable;
          unmatchableLast = unmatchable;
          continue;
        }
        last = mine;
        observed = true;
        absent = false;
        unreadableLast = unreadable;
        unmatchableLast = unmatchable;
        if (!mine.live) return mine;
      } catch (err) {
        if (signal?.aborted) throw err;
        // Named rather than inferred from the clock. See the note in
        // waitUntilRunning: `AbortSignal.timeout` can fire a millisecond before
        // `Date.now()` reaches the deadline, and this loop then rethrew its own
        // deadline as if the platform had failed. `observed` is deliberately
        // left alone for it, as in Builds.wait: this wait's own timer firing
        // inside a poll is not the platform failing to answer.
        if (isDeadlineAbort(err)) {
          aborts += 1;
          // Both of the last poll's readings go, exactly as on the failure path
          // below and for the identical reason: each describes what the last
          // listing READ could or could not be made out to hold, and a poll cut
          // short read no listing. Left standing, one poll that saw two
          // undecodable rows and a quarter of an hour of aborts after it end in
          // a timeout describing that first listing in the present tense — the
          // sentence this wait was changed to stop writing, reached by the one
          // path that had not been closed. `absent` was half of that count and
          // was being kept while its own explanation was thrown away, which
          // leaves a timeout claiming the row stopped being listed and no
          // longer able to say why that is not decidable.
          absent = false;
          unreadableLast = 0;
          unmatchableLast = 0;
          continue;
        }
        if (!isTransientForPoll(err)) throw err;
        observed = false;
        // A poll that never got an answer says nothing about whether the move is
        // on the listing, so the flag that means "it answered, partly, and this
        // was not in the part" has to go with it. The blindness count goes too:
        // it is what the LAST listing could not make out, and this poll read no
        // listing, so keeping it would date the timeout's sentence to whenever
        // the last successful poll happened to be.
        absent = false;
        unreadableLast = 0;
        unmatchableLast = 0;
        failures += 1;
        delayMs = retryDelay(pollMs, err);
      }
    }
  }

  /**
   * Give this computer a new name. Sugar over {@link update}, and keyed the same
   * way: pass `idempotencyKey` to send the same rename again safely.
   */
  async rename(name: string, opts: CallOptions & IdempotencyOptions = {}): Promise<this> {
    return this.update({ name }, opts);
  }

  /**
   * Move this computer into an account workspace, or pass null to leave it unassigned.
   *
   * Requires an account-wide credential with member or owner access. Workspace-confined
   * credentials are refused even for their own workspace or an unchanged destination.
   * The computer must be stopped with no snapshots, secret bindings or credentialed
   * proxies. This call performs no automatic stop, session discard or cleanup.
   *
   * Returns this handle with the confirmed computer state. Refusals and uncertain
   * responses leave its cached state unchanged; read the computer before retrying.
   */
  async moveToWorkspace(workspaceId: string | null, opts: CallOptions = {}): Promise<this> {
    const body = P.workspaceMoveBody(workspaceId);
    const id = this.id;
    const path = P.computerAction(id, 'workspace');
    let status: number | undefined;
    const response = await this.#t.json('PUT', path, { body, signal: opts.signal }, (received) => {
      status = received;
    });
    const data = P.isRecord(response) ? response.computer : undefined;
    if (
      status !== 200 ||
      !P.isRecord(data) ||
      data.id !== id ||
      (workspaceId === null
        ? data.workspace_id !== undefined && data.workspace_id !== null && data.workspace_id !== ''
        : data.workspace_id !== workspaceId)
    ) {
      throw new MandalaError(`expected the updated computer and workspace from PUT ${path}`);
    }
    this.#data = { ...data };
    return this;
  }

  /**
   * Destroy this computer and its disk.
   *
   * Its snapshots survive by default and become orphans, which can still be
   * cloned into a new computer but not restored — a restore puts the disk back
   * on a source that no longer exists.
   *
   * To destroy those too, read {@link holdings} first and pass its fingerprint:
   *
   * ```ts
   * const held = await c.holdings();
   * if (held.count === expectedCount) {
   *   await c.delete({ deleteSnapshots: true, expect: held.fingerprint });
   * }
   * ```
   *
   * The fingerprint is refused unless it still names the same set, so a capture
   * that finished after you looked cannot be swept up in a decision that was
   * never about it.
   *
   * A purge can finish in part: the platform answers 202 with `ok: false`
   * while selected copies are still queued, and that does NOT throw. Pass
   * `detailed: true` to get the whole {@link DeleteResult} — whether the
   * cleanup completed, whether the computer's deletion was confirmed, and what
   * became of each selected copy — and read it whenever you purge. A 409 means
   * part of it was refused and a 503 that the outcome is unknown; neither is
   * replayed by this SDK. Read {@link holdings} again before retrying.
   *
   * @returns how many snapshots were destroyed, or `undefined` if the platform
   * did not say. Not defaulted to 0: that would turn "it did not say" into the
   * affirmative claim that nothing was destroyed, about an irreversible act.
   * With `detailed: true`, the whole {@link DeleteResult} instead.
   */
  async delete(opts: DeleteOptions & { detailed: true }): Promise<DeleteResult>;
  /** {@link delete}, answering the count of snapshots destroyed. */
  async delete(opts?: DeleteOptions & { detailed?: false }): Promise<number | undefined>;
  async delete(
    opts: DeleteOptions & { detailed?: boolean } = {},
  ): Promise<number | DeleteResult | undefined> {
    const res = await this.#t.json<unknown>('DELETE', P.computer(this.id), {
      query: P.deleteQuery(opts),
      headers: idempotencyHeaders(opts.idempotencyKey),
      signal: opts.signal,
    });
    if (opts.detailed === true) return toDeleteResult(res);
    // Normalized rather than handed back raw: a JSON null would otherwise
    // arrive against a type that says it cannot, and `=== undefined` — the
    // check a caller writes to find out whether the platform answered — is
    // false for it.
    return count(P.isRecord(res) ? res.snapshots_deleted : undefined);
  }

  // --- readiness ------------------------------------------------------

  /**
   * The one message for a disk copy that will not finish.
   *
   * Shared by the three waits that must not spin on one, so the sentence a
   * caller sees does not depend on which of them noticed.
   */
  #buildFailure(): MandalaError {
    return new MandalaError(
      `${this.id} could not be built: ${this.buildError || 'the disk copy failed'}`,
    );
  }

  /**
   * The failure for a state no wait can outlast — a disk copy that never
   * finished, or a computer whose files were partly removed — or `undefined`.
   * Nothing recovers either into a startable computer, so no later reading
   * could overturn it.
   */
  #terminalFailure(): MandalaError | undefined {
    if (this.buildFailed) return this.#buildFailure();
    if (this.halfRemoved) {
      return new MandalaError(
        `${this.id} is half-removed: its files were partly removed, it cannot be started ` +
          'or used again, and delete() is what clears it',
      );
    }
    return undefined;
  }

  /**
   * A lifecycle state a guest probe cannot recover from, or `undefined`.
   *
   * The states are the ones that do not become "the guest answers" by being
   * waited on: no disk, a boot that failed, and a machine that is not running.
   * A *suspended* computer is deliberately absent — `exec` is use, and use
   * resumes a suspended session, so the probe wakes it itself.
   *
   * OPL-4628 added the stopped case, which had been costing the full budget and
   * then reporting "guest did not respond" about a machine that was never
   * running. The Python SDK refuses the same state in the same place; these two
   * SDKs answered it as opposites until now.
   */
  #guestWaitFailure(): MandalaError | undefined {
    const terminal = this.#terminalFailure();
    if (terminal) return terminal;
    if (this.startError) {
      return new MandalaError(`${this.id} did not start: ${this.startError}`);
    }
    if (this.#statusIs('stopped') && this.#nothingAdmitted()) {
      return new MandalaError(
        `${this.id} is stopped and its guest cannot answer: call start() first`,
      );
    }
    return undefined;
  }

  /**
   * Whether the platform has said, in as many words, that nothing is on its way
   * up (OPL-4630).
   *
   * `status` cannot answer this. It is read from the guest process, and a start
   * that has been ADMITTED has no process yet: the platform has taken the
   * memory, decided the plan allows it, and is loading. Through the whole of
   * that window `status` reports what the computer was — `stopped` for a cold
   * boot, `suspended` for a resume, whose session record is only spent once the
   * load has worked. So the two waits below cannot read `stopped` as "nobody is
   * starting this", which is what they used to do in one direction each: this
   * SDK gave up on a boot in progress in waitUntilRunning, and Python's
   * wait_for_guest did the same.
   *
   * `running_ram_mb` is what the platform charges the account's running pool
   * for, and it is non-zero from admission rather than from boot — so a zero is
   * the platform saying it has admitted nothing.
   *
   * Three states, not two. UNDEFINED is a host that did not say: one too old to
   * report the field, one that could not be reached, or a response written
   * before the computer was read back. That is not a zero, and treating it as
   * one would refuse a wait on the strength of a sentence nobody uttered — so
   * "cannot tell" waits, which is the direction that costs a timeout rather
   * than a machine.
   */
  #nothingAdmitted(): boolean {
    const held = this.#data.running_ram_mb;
    return typeof held === 'number' && Number.isFinite(held) && held === 0;
  }

  /**
   * The refusal for a macOS computer that a FRESH read shows is not coming up,
   * or `undefined`.
   *
   * A macOS computer never reports `running_ram_mb`, so {@link #nothingAdmitted}
   * can never speak for one. It does not need to: once a macOS start has been
   * accepted the computer reads `building`, so there `stopped` and `suspended`
   * already mean that nothing is starting. Only a read made by the wait says
   * so; a handle from before the start may still hold the old status.
   *
   * The platform does not say whether a boot failed or none was made (a clone
   * and a `start: false` create also go from `building` to `stopped`), so the
   * messages name both.
   */
  #macosNotStarting(): MandalaError | undefined {
    if (this.os !== 'macos' || this.runningRamMb !== undefined) return undefined;
    if (this.#statusIs('stopped')) {
      return new MandalaError(
        `${this.id} is stopped: its boot failed, or nothing has started it. The platform does ` +
          'not say why a macOS boot failed. Call start() to try again',
      );
    }
    if (this.isSuspended) {
      return new MandalaError(
        `${this.id} is suspended: its resume failed, or nothing has resumed it. Call start() to ` +
          'resume it',
      );
    }
    return undefined;
  }

  /**
   * The other end of the same reading: the platform is holding memory for this
   * computer, so something IS on its way up.
   *
   * Not `!#nothingAdmitted()`, and the difference is the absent case. That one
   * is false here and false there, because a host that did not answer has
   * neither admitted a start nor said it will not — and the two questions want
   * that silence answered in opposite directions. "May I refuse?" must say no.
   * "Is a start under way?" must also say no.
   */
  #startAdmitted(): boolean {
    const held = this.#data.running_ram_mb;
    return typeof held === 'number' && Number.isFinite(held) && held > 0;
  }

  /**
   * Wait until a computer stops reading `building`: a clone's disk has been
   * copied, or a macOS computer's boot has ended. On a macOS computer returning
   * does not mean it booted: check that {@link status} is `running`.
   *
   * Returns immediately for anything not being built, so it is safe to call on
   * any computer — except a {@link halfRemoved} one, which it throws on at
   * once. Throws `MandalaError` if the copy failed, and `TimeoutError`
   * if it is still going when the timeout runs out — the computer keeps building
   * either way; only the waiting stops.
   *
   * The default timeout is generous because the work is: a compressed conversion
   * of a 40 GB Windows disk takes several minutes on a busy host.
   */
  async waitUntilBuilt(opts: WaitOptions = {}): Promise<this> {
    const { timeoutMs = 900_000, pollMs = 5_000, signal } = opts;
    checkWait(timeoutMs, pollMs);
    const deadline = Date.now() + timeoutMs;
    // waitUntilRunning's `observed`, for waitUntilRunning's reason: when every
    // refresh fails transiently this handle is still holding whatever it held
    // before the wait began, and "was still building" concluded from that is a
    // claim about a computer nobody has actually looked at.
    let observed = false;
    // Whether the MOST RECENT refresh answered, which is a different question
    // from whether any of them did, and the two were spelled with one flag.
    // `observed` has to mean "any", because that is what keeps a wait from
    // quoting data an old `list()` left on the handle; but the timeout sentence
    // needs "the latest", because "IS still building" is a claim about now. One
    // answer followed by 503s to the deadline satisfied "any", and the wait
    // reported a fifteen-minute-old reading in the present tense. Builds.wait
    // splits the same two meanings across its three messages (OPL-4201).
    let fresh = false;
    // Kept apart, as `waitForMove` keeps them apart and for its reason: a
    // refresh this wait's own deadline cut short is not a refresh the platform
    // failed, and both left `observed` false without counting anything. A wait
    // every attempt of which expired mid-request therefore told the caller that
    // every refresh had failed when none had.
    let failures = 0;
    let aborts = 0;
    let polled = false;
    let delayMs = pollMs;
    // A Mac reads `building` while it boots, and a Mac made by cloning also
    // while its disk is copied. The platform does not say which.
    const mac = this.os === 'macos';
    const work = mac ? 'boot (or, for a clone, its disk copy)' : 'disk copy';
    for (;;) {
      const terminal = this.#terminalFailure();
      if (terminal) throw terminal;
      // A READABLE status that is not `building`, not merely the absence of
      // one. `#statusIs` is a strict comparison precisely so a coerced value
      // cannot classify — `String(['building'])` is `'building'` — and this
      // wait inverted it: success was the negation, so `undefined`,
      // `['building']` and `['build-failed']` all read as a copy that had
      // finished. `buildFailed` is the same strict test, so the array form did
      // not throw either; the wait simply returned, and the caller started a
      // computer whose disk was still being written. `waitUntilRunning` gets
      // this right by requiring the state it wants rather than the absence of
      // the one it does not (OPL-3850's shape, on the method that kept it).
      if (this.#statusKnown() && !this.isBuilding) return this;
      if (Date.now() >= deadline) {
        throw new TimeoutError(
          // Present tense only from the latest refresh — or from no refresh at
          // all, where `timeoutMs: 0` returns the handle's own reading and the
          // wait has had no chance to age it.
          !polled || (fresh && this.#statusKnown())
            ? `${this.id} was still ${mac ? 'booting (or, for a clone, copying its disk)' : 'building'} ` +
                `after ${timeoutMs}ms (it has not stopped; only this wait has)`
            : observed && this.#statusKnown()
              ? `${this.id} could not be reached for the last part of ${timeoutMs}ms; when it ` +
                `last answered ${mac ? 'it was still booting (or, for a clone, copying its disk)' : 'its disk was still being copied'}. ` +
                `${mac ? 'That' : 'The copy'} has not stopped, only this wait has — call refresh() ` +
                'for where it got to.'
              : observed
                ? `${this.id} answered within ${timeoutMs}ms without a status this client could ` +
                  `read (${JSON.stringify(this.#data.status)}), so whether its ` +
                  `${work} finished is unknown`
                : // Nothing was ever read, and the three ways that happens are
                  // three sentences: the platform failing every time, this
                  // wait cutting every attempt short, and a wait that did some
                  // of each — which blames only what it counted.
                  failures > 0 && aborts > 0
                  ? `${this.id} could not be observed within ${timeoutMs}ms: no refresh ` +
                    `finished — ${failures} failed outright and ${aborts} were cut short by ` +
                    `this wait's own deadline`
                  : failures > 0
                    ? `${this.id} could not be observed within ${timeoutMs}ms: every refresh failed`
                    : `${this.id} could not be observed within ${timeoutMs}ms: no refresh ` +
                      `finished before the deadline did, so nothing about the ` +
                      `${work} was ever read`,
        );
      }
      // The sleep comes before every poll but the first. A clone that finished
      // while the caller was doing something else is one round trip from being
      // known to have finished, and sleeping first holds that back by a whole
      // poll interval to read nothing. A computer that is not being built still
      // returns above without a request at all.
      if (polled) await sleepUntilNextPoll(delayMs, deadline, signal);
      polled = true;
      delayMs = pollMs;
      // Guarded rather than unconditional: a sleep that ran the clock out
      // leaves nothing to read the answer with, and the check at the top of the
      // loop is what names that.
      if (Date.now() < deadline) {
        try {
          // The poll carries what is left of this wait, as waitForGuest's probe
          // does. Under the client's own per-request deadline alone a wait told
          // to give up after five seconds spends up to another sixty inside a
          // refresh whose answer it has already stopped waiting for.
          await this.refresh({ signal: deadlineSignal(deadline - Date.now(), signal) });
          observed = true;
          fresh = true;
        } catch (err) {
          // A caller who cancelled leaves now, whatever their reason is named.
          if (signal?.aborted) throw err;
          // This wait's own deadline firing inside a poll is this wait ending
          // rather than a failure of the poll, and `isDeadlineAbort` is what
          // names it — the clock is not, for the reason waitUntilRunning's note
          // gives. Short of that: a 503 from a host busy doing exactly the disk
          // copy being waited on is the ordinary weather of a build, not a
          // verdict on it — the same rule waitUntilRunning applies. Anything
          // else is not weather.
          if (!isDeadlineAbort(err) && !isTransientForPoll(err)) throw err;
          // Cleared for a host that did not answer, and NOT for this wait's own
          // deadline landing inside the request: the platform did not fail
          // there, and the reading from the poll before it is one interval old
          // rather than a whole budget old. Builds.wait leaves its flag alone
          // in the same place, for the same reason.
          if (isDeadlineAbort(err)) aborts += 1;
          else {
            fresh = false;
            failures += 1;
          }
          delayMs = retryDelay(pollMs, err);
        }
      }
    }
  }

  /**
   * Wait until the machine is running.
   *
   * This is the *machine*, not the desktop: it returns as soon as the VM is up,
   * while the guest OS is still booting. Use {@link waitForGuest} when you need
   * something inside the guest to be ready.
   *
   * Throws rather than waiting out the timeout for states that will not become
   * "running" on their own — a failed build, a half-removed computer, a stopped
   * machine, and a suspended session nobody has resumed. "Nobody has" is the
   * platform's word rather than an inference from `status`: a start that has been admitted holds its memory
   * before its process exists, and reads as stopped or suspended meanwhile, so
   * this waits for one of those and refuses only a computer the platform says
   * is holding nothing. A host that does not say is waited on.
   *
   * A macOS computer never reports that figure and does not need it: it reads
   * `building` while it boots, so once this wait has read `stopped` (or
   * `suspended`, for a resume) the boot failed or nothing started it, and that
   * is thrown at once.
   *
   * `timeoutMs` defaults to 120,000, or 300,000 on a macOS computer, which can
   * take about five minutes to boot.
   */
  async waitUntilRunning(opts: WaitOptions = {}): Promise<this> {
    const {
      timeoutMs = this.os === 'macos' ? MACOS_READY_MS : 120_000,
      pollMs = 2_000,
      signal,
    } = opts;
    checkWait(timeoutMs, pollMs);
    const deadline = Date.now() + timeoutMs;
    // A create may return a stopped computer and the reason its first start
    // failed. refresh() correctly clears that one-attempt field, so retain it
    // for the failure this wait is about before the first poll replaces it.
    // Retired the moment a reservation is seen: a create's failed attempt is
    // history once somebody has started the machine since, and holding it for
    // the life of the wait refused a computer that was coming up on the
    // strength of an error about a different attempt (Codex review).
    let initialStartError = this.startError;
    // Success is a verdict, and no verdict is reached on state observed before
    // this call: when every refresh fails transiently, the handle may be
    // holding data from an old list(), and "running" concluded from that —
    // while the host answers 503 — is a claim about a machine nobody has
    // actually looked at.
    //
    // A REFUSAL IS A VERDICT TOO, and this comment used to argue otherwise: the
    // fail-fast throws were ungated on the grounds that a stopped or suspended
    // reading cannot go stale in the caller's favour. It can. A start admitted
    // by anybody reads as stopped or suspended until its guest process exists
    // (OPL-4630), so the last data anyone has is exactly what may now be wrong,
    // and the wait spends its whole budget failing to find out. The power
    // refusals below are gated on `mayRefuse` for that reason. The failed build
    // is not: nothing recovers that computer into a startable one, so no later
    // reading could overturn it.
    let observed = false;
    // Whether the LATEST refresh answered — waitUntilBuilt's flag, for its
    // reason. `observed` cannot carry this second meaning as well: it is what
    // stops the wait quoting pre-call data, so it has to survive a failed poll,
    // and the timeout sentence below then read the first answer of the wait as
    // the state of the machine now (OPL-4201).
    let fresh = false;
    // Whether a poll was ever ATTEMPTED, which is not the same question as
    // whether one answered. A `timeoutMs: 0` budget never enters the block
    // below, so `observed` cannot become true however the machine actually is
    // — see the success test.
    let attempted = false;
    // Counted apart, as `waitForMove` counts them apart: an attempt this wait's
    // own deadline cut short is not an attempt the platform failed, and both
    // leave `observed` false. Together they said every refresh had failed over a
    // wait in which the host had refused nothing — the deadline had simply
    // landed inside each request before the answer did.
    let failures = 0;
    let aborts = 0;
    for (;;) {
      let delayMs = pollMs;
      // Guarded rather than unconditional, so the sleep at the bottom of the
      // loop cannot hand the clock to a poll with no time left to read it.
      if (Date.now() < deadline) {
        attempted = true;
        try {
          // What is left of this wait, and not the client's own per-request
          // deadline: a wait told to give up after five seconds must not spend
          // another sixty inside a refresh it has stopped waiting for.
          await this.refresh({ signal: deadlineSignal(deadline - Date.now(), signal) });
          observed = true;
          fresh = true;
          // A macOS computer's `building` is its reservation: see
          // #macosNotStarting.
          if (this.#startAdmitted() || (this.os === 'macos' && this.isBuilding)) {
            initialStartError = '';
          }
        } catch (err) {
          // A caller who cancelled leaves now, whatever their reason is named.
          if (signal?.aborted) throw err;
          // This wait's own deadline firing inside the poll is this wait
          // ending, and `isDeadlineAbort` names it FROM THE ERROR. It used to be
          // inferred from the clock — `Date.now() < deadline &&` — and that is a
          // race this suite caught in CI rather than a tidier spelling of the
          // same test: `AbortSignal.timeout(n)` fires up to a millisecond before
          // `Date.now()` has advanced `n`, measured here at 3.3% of short waits.
          // On those, the wait's own deadline read as a platform failure and the
          // raw `TimeoutError` DOMException reached the caller in place of this
          // SDK's `TimeoutError` — the documented type, and the one the caller
          // catches. `builds.wait` already judged it by name for this reason.
          //
          // Dropping the clock half also stops a real 401 arriving on the last
          // poll from being swallowed and reported as a timeout: past the
          // deadline every error used to be discarded, whatever it was.
          //
          // Short of that: a host that cannot be reached answers 503, which is
          // the ordinary weather of a machine still coming up, and letting it
          // out would abort the one method whose whole job is to keep asking.
          // Anything else — a revoked key, a computer that is gone — is not
          // weather.
          if (!isDeadlineAbort(err) && !isTransientForPoll(err)) throw err;
          // The host did not answer, so the timeout below drops to the past
          // tense. Not for this wait's own deadline arriving mid-request: that
          // is not the platform failing, and waitUntilBuilt and builds.wait
          // both hold their flag across it for the same reason.
          if (isDeadlineAbort(err)) aborts += 1;
          else {
            fresh = false;
            failures += 1;
          }
          delayMs = retryDelay(pollMs, err);
        }
      }
      // `observed` is what stops this wait quoting pre-call data as a reading of
      // its own — except where there was never going to be a poll. A
      // `timeoutMs: 0` budget skips the refresh above, so success could not be
      // reached however the machine actually was, and a handle already reading
      // `running` came back as a `TimeoutError` claiming every refresh had
      // failed when none was attempted. `waitUntilBuilt` special-cases the same
      // budget, and for the same reason (OPL-4215).
      if ((observed || !attempted) && this.#statusIs('running')) return this;
      // A computer with no disk will never start on its own, and waiting out
      // the full timeout to say so helps nobody. Unqualified, unlike the two
      // POWER states below: nothing can be admitted for a machine with no disk,
      // so no reading could change this answer.
      const terminal = this.#terminalFailure();
      if (terminal) throw terminal;
      // The power refusals need a reading OF THEIR OWN, on the same terms the
      // success above needs one (Codex review of #80; python-sdk #81 had the
      // same shape). They are claims about what the platform is doing NOW, and
      // a budget spent entirely on refreshes that failed has learned nothing: a
      // handle cached at `running_ram_mb: 0`, a host answering 503 for the
      // whole wait, and another caller starting the machine in between produced
      // "it is stopped, call start()" about a computer on its way up.
      //
      // `!attempted` keeps the zero-budget case this file already carves out
      // above: with no budget nothing COULD be read, so the handle the caller
      // passed in is all there is and naming the state beats a bare timeout.
      const mayRefuse = observed || !attempted;
      // Stopped is stable just like suspended: neither state progresses to
      // running without a start request. In particular, a create that returned
      // start_error used to lose that explanation on refresh and poll until the
      // full timeout while repeatedly observing the same stopped state.
      //
      // Unless a start has already been admitted, which is the whole of
      // OPL-4630: a boot that is loading reads `stopped` until its process
      // exists, and this throw abandoned it. Now it refuses only what the
      // platform has actually called idle. See #nothingAdmitted.
      //
      // A KNOWN FAILED BOOT is refused on weaker evidence than an ordinary
      // stopped machine, and has to be: `running_ram_mb` is absent from exactly
      // the response that carries `start_error` — a create that could not boot
      // its machine does not report the pool — so requiring an explicit zero
      // here polled out the whole timeout and lost the one sentence that said
      // why. Silence does not overturn a failure the platform has already
      // reported; only an actual reservation does, and that is a start somebody
      // made after it.
      const reason = this.startError || initialStartError;
      if (mayRefuse && this.#statusIs('stopped') && reason && !this.#startAdmitted()) {
        throw new MandalaError(
          `${this.id} is stopped after it failed to start: ${reason}. Call start() to try again`,
        );
      }
      if (mayRefuse && this.#statusIs('stopped') && this.#nothingAdmitted()) {
        throw new MandalaError(
          `${this.id} is stopped and will not start on its own: call start() to start it`,
        );
      }
      // Nor will a suspended one — with the same exception, and it bites harder
      // here. A RESUME holds its memory from admission too, and the suspend
      // record is spent only on the way out of a start that worked, so a resume
      // in flight reads `suspended` for its whole load. Refusing that told a
      // caller to call start() on a machine whose start was already running.
      if (mayRefuse && this.isSuspended && this.#nothingAdmitted()) {
        throw new MandalaError(
          `${this.id} is suspended and will not start on its own: call start() to resume it`,
        );
      }
      const macos = mayRefuse ? this.#macosNotStarting() : undefined;
      if (macos) throw macos;
      if (Date.now() >= deadline) {
        // "was still X" is only claimed about a status this wait actually saw
        // ON ITS LAST POLL; a handle nobody could refresh reports the
        // refreshes, and one whose refreshes stopped answering says when it
        // last looked rather than pretending the reading is current.
        throw new TimeoutError(
          !attempted
            ? `${this.id} was ${JSON.stringify(this.status)} and ${timeoutMs}ms left no time to ` +
                'look again'
            : !observed
              ? // No refresh ever answered, and the three ways that happens are
                // three sentences: the platform failing every time, this wait
                // cutting every attempt short, and a wait that did some of each
                // — which blames only what it counted.
                failures > 0 && aborts > 0
                ? `${this.id} could not be observed within ${timeoutMs}ms: no refresh ` +
                  `finished — ${failures} failed outright and ${aborts} were cut short by ` +
                  `this wait's own deadline`
                : failures > 0
                  ? `${this.id} could not be observed within ${timeoutMs}ms: every refresh failed`
                  : `${this.id} could not be observed within ${timeoutMs}ms: no refresh finished ` +
                    `before the deadline did, so nothing about the computer was ever read`
              : fresh
                ? `${this.id} was still ${JSON.stringify(this.status)} after ${timeoutMs}ms`
                : `${this.id} could not be reached for the last part of ${timeoutMs}ms; when it ` +
                  `last answered it was ${JSON.stringify(this.status)}`,
        );
      }
      await sleepUntilNextPoll(delayMs, deadline, signal);
    }
  }

  /**
   * Wait until the guest OS answers, by running a trivial command in it.
   *
   * Works on Linux and Windows: the probe is `exit 0`, a builtin of both bash
   * and cmd.exe, so it needs nothing on the guest's PATH and nothing about which
   * OS this is.
   *
   * What it establishes is that the *guest agent* answers, which is earlier than
   * the desktop being usable — on Windows especially, since the agent runs in
   * session 0 and replies well before anyone has logged in. When you need the
   * desktop rather than the machine, poll {@link screenshot}.
   *
   * Throws rather than waiting out the timeout on a failed build, a
   * half-removed computer, a boot that failed, or a machine that is stopped —
   * nothing inside any of those will ever answer, and `start()` is the fix for
   * the last two (`delete()` is the only one for a half-removed computer). A
   * *suspended* computer is not refused here, unlike in {@link waitUntilRunning}: running a
   * command resumes one, so the probe both wakes the machine and gets its
   * answer — which is a side effect worth knowing about on a wait that reads as
   * passive.
   *
   * Not entirely passive in one more way since OPL-4628: a probe failure this
   * wait is going to sit out is followed by a state re-read, so a computer that
   * stops mid-wait is reported as stopped rather than as a quiet guest.
   *
   * A macOS computer reads `building` while it boots. One this wait then reads
   * as `stopped` is thrown at once: its boot failed, or nothing started it. So
   * is one that goes from `building` to `suspended`, a resume that failed.
   *
   * `timeoutMs` defaults to 180,000, or 300,000 on a macOS computer, which can
   * take about five minutes to boot.
   */
  async waitForGuest(opts: WaitOptions = {}): Promise<this> {
    const {
      timeoutMs = this.os === 'macos' ? MACOS_READY_MS : 180_000,
      pollMs = 3_000,
      signal,
    } = opts;
    checkWait(timeoutMs, pollMs);
    const deadline = Date.now() + timeoutMs;
    // A clone may be handed straight to this wait. There is no guest to probe
    // until its disk copy finishes, and only a state refresh can discover that
    // the copy failed while we were waiting.
    // Captured before the wait below can change it: the timeout message turns
    // on whether a disk copy actually ran, and by the time it is written this
    // computer is no longer building either way.
    const copied = this.isBuilding;
    // Whether this wait has seen a boot or a copy under way. A macOS computer
    // that reads `suspended` after one is a resume that failed; one that reads
    // it before any is only asleep, and the probe wakes it.
    let sawBuilding = copied;
    const macosFailure = (): MandalaError | undefined =>
      this.isSuspended && !sawBuilding ? undefined : this.#macosNotStarting();
    if (copied) {
      await this.waitUntilBuilt({
        timeoutMs: Math.max(deadline - Date.now(), 0),
        pollMs,
        signal,
      });
      const failure = macosFailure();
      if (failure) throw failure;
    }
    // Whether the guest was ever actually asked. A clone handed straight to
    // this wait can spend the entire budget in the disk copy above, and the
    // timeout then reported "guest did not respond" about a guest no probe had
    // reached — naming the wrong phase, and pointing at the wrong fix.
    let probed = false;
    for (;;) {
      let delayMs = pollMs;
      // Nothing inside a computer with no disk is ever going to answer, and
      // spending three minutes to say so helps nobody — waitUntilRunning's
      // rule, for its reason. Same rule for a stopped machine, which is what a
      // resume-only start leaves behind when no saved session remained
      // (OPL-3619): its guest cannot answer either, and "call start() first" is
      // an answer the caller can act on where a three-minute silence is not.
      //
      // Read off the handle rather than through a fresh GET on the first pass.
      // A handle that says stopped came from a create, clone, get or start one
      // line before this call, and staleness is bounded by the refresh below:
      // every probe failure this loop waits out re-reads the state, so a
      // machine that stops mid-wait is noticed on the next pass rather than at
      // the deadline.
      const failure = this.#guestWaitFailure();
      if (failure) throw failure;
      if (Date.now() < deadline) {
        try {
          probed = true;
          // The probe carries what is left of this wait, as well as the caller's
          // signal. Under the client's own per-request deadline alone a wait told
          // to give up after 180 seconds spends up to another 60 inside a request
          // whose answer it has already stopped waiting for — and a caller's
          // abort could not interrupt a probe already in flight at all.
          const res = await this.exec(GUEST_PROBE, {
            timeoutS: 5,
            signal: deadlineSignal(deadline - Date.now(), signal),
          });
          if (res.ok) return this;
        } catch (err) {
          // A caller who cancelled is not a failed poll. The wait's own deadline
          // firing inside a probe is not caught here either — that is this loop
          // ending, and the check below is what names it.
          if (signal?.aborted) throw err;
          // Everything a booting guest legitimately answers is polled through: a
          // 409 `starting` means the agent is not up yet and `contention` that it
          // is busy, a 503 means its host could not be reached, and an agent that
          // is merely slow answers 502 for the first seconds of a boot. A revoked
          // key, a malformed request or a 409 whose word says waiting will not
          // help (`unavailable`, `unsupported`, or none at all) is not, and must
          // not be disguised as three minutes of guest unavailability.
          //
          // One predicate now, where this was `isPermanent` plus `isTransient`
          // plus an inline `|| status === 502` (OPL-3724). All three said the
          // same thing badly: this loop retries by exception rather than by
          // permission, which is what isTransientForPoll is.
          //
          // Judged with NO `Date.now() < deadline` clause, which the first cut
          // of this kept from the code it replaced and which was a regression
          // (Codex adversarial review). `isPermanent` ran unconditionally, so a
          // revoked key reached the caller whenever it arrived. Folded behind
          // the clock it stopped doing that: a probe that takes longer than
          // what is left of the wait — which is every probe on the last poll,
          // and any probe at all against a slow edge — has its 401 replaced by
          // "guest did not respond", the least useful thing this method can say
          // about a 401. Builds.wait had already made exactly this correction.
          //
          // Which leaves the deadline to be named rather than inferred, as the
          // other four loops here do. deadlineSignal composes
          // AbortSignal.timeout, whose DOMException can fire a millisecond
          // before Date.now() reaches the deadline, and it is this wait ending
          // rather than a failure of the platform — so a predicate that has
          // never heard of it must not be the thing asked. That race is
          // documented and deterministically tested for waitUntilRunning; this
          // loop was the one still exposed to it.
          // One `unavailable` is the moment rather than the answer: a start
          // the platform has admitted but whose process does not exist yet.
          // The computer reads `stopped` (or `suspended`) with its memory
          // held, and the probe is refused as not running until the process
          // is there. The handle may be stale — another client can have
          // stopped and started it — so the refresh below decides: a
          // computer reading stopped and holding nothing is refused as
          // stopped at once, and one with an admitted start, or one that
          // reads running because its boot finished meanwhile, is probed
          // again.
          const unavailable =
            err instanceof APIError && err.status === 409 && err.reason === 'unavailable';
          if (!unavailable && !isDeadlineAbort(err) && !isTransientForPoll(err)) throw err;
          delayMs = retryDelay(pollMs, err);
          // A failed probe may also mean the cached lifecycle state is stale,
          // and this is the read that turns "the guest is quiet" into "it is
          // stopped; call start()" — the check at the top of the next pass has
          // nothing else to work from. The Python SDK re-reads in the same
          // place for the same reason.
          //
          // Bounded by what is left of the wait, and its own transient failure
          // is no more final than the probe's: a host that cannot be reached
          // leaves the cached state alone and the loop waits the interval out.
          // A permanent one is the caller's to see, exactly as above.
          const left = deadline - Date.now();
          if (left > 0) {
            try {
              await this.refresh({ signal: deadlineSignal(left, signal) });
              // Acted on HERE rather than at the top of the next pass, which is
              // after the deadline check below: a refresh that read `stopped`
              // on the last poll of a wait would otherwise be thrown away and
              // the caller told the guest did not respond — about a machine
              // this loop had just learned was not running (Codex review).
              sawBuilding ||= this.isBuilding;
              const found = this.#guestWaitFailure() ?? macosFailure();
              if (found) throw found;
            } catch (inner) {
              // The caller's cancellation first, and before any predicate: the
              // outer catch has said so since OPL-3724 and this one did not, so
              // an abort landing inside the refresh came back as this wait's
              // own TimeoutError — the reason replaced by a symptom.
              if (signal?.aborted) throw inner;
              if (!isDeadlineAbort(inner) && !isTransientForPoll(inner)) throw inner;
              // A rate limit answered on the refresh is the platform's own
              // answer to "how long", and dropping it turned a 1s Retry-After
              // into the probe's 1ms interval. The longer of the two wins: the
              // probe's backoff is a floor this must not lower.
              delayMs = Math.max(delayMs, retryDelay(pollMs, inner));
            }
          }
        }
      }
      if (Date.now() >= deadline) {
        throw new TimeoutError(
          probed
            ? `${this.id} guest did not respond within ${timeoutMs}ms`
            : copied
              ? `${this.id}'s ${this.os === 'macos' ? 'boot' : 'disk copy'} used the whole ` +
                `${timeoutMs}ms, so its guest was never probed — the ` +
                `${this.os === 'macos' ? 'boot' : 'copy'} itself finished. Call waitForGuest again ` +
                `with a fresh timeout to ask the guest.`
              : // No copy ran, so blaming one names a phase this call never had.
                // `timeoutMs: 0` is a supported argument and reaches here on any
                // ordinary computer: the deadline is spent before the loop can
                // make its first request.
                `${this.id}'s ${timeoutMs}ms deadline had elapsed before its guest could be ` +
                `probed, so nothing was asked of it. Call waitForGuest with a longer timeout.`,
        );
      }
      await sleepUntilNextPoll(delayMs, deadline, signal);
    }
  }

  /**
   * Wait until this computer's desktop session exists, by running a trivial
   * command in it.
   *
   * {@link waitForGuest} establishes that the guest agent answers, which is
   * earlier than the desktop user being logged in: for a few seconds after it,
   * `exec(..., { desktop: true })` is refused with a {@link ConflictError} that
   * says no desktop session is active. That refusal carries no
   * {@link APIError.reason} on purpose — the same sentence also describes a
   * guest where nobody will ever log in — so only a caller that knows the
   * computer has just booted can wait it out. This is that wait.
   * {@link Computers.launch} calls it for you.
   *
   * The probe is `true`, run in the desktop session with no output. Refusals
   * that describe the moment are polled through as the other waits here poll
   * them; one that says the computer is not running (`reason: "unavailable"`)
   * and anything about the request itself are thrown at once.
   *
   * Linux only. Returns at once, asking nothing, for a Windows guest (whose
   * desktop session this API does not reach), for a computer whose {@link os}
   * was not reported, and for one whose {@link desktop} is an explicit `''`.
   * An ABSENT {@link desktop} is waited on: the platform leaves the field out
   * for an X11 desktop, which is what most Linux templates run, so reading the
   * absence as "no desktop" would skip the wait exactly where it is needed.
   *
   * Like {@link waitForGuest}, the probe resumes a suspended computer.
   *
   * Probes every 100ms for the first ten "not yet" answers (about two
   * seconds), then 250ms later, doubling up to `pollMs`, so a session that
   * appears a moment after a probe is not a whole interval late; the
   * no-desktop 409 without a reason counts as "not yet". Other retryable
   * failures wait `pollMs` (or their `Retry-After`).
   */
  async waitForDesktop(opts: WaitOptions = {}): Promise<this> {
    const { timeoutMs = 180_000, pollMs = 3_000, signal } = opts;
    checkWait(timeoutMs, pollMs);
    if (this.os !== 'linux' || this.desktop === '') return this;
    const deadline = Date.now() + timeoutMs;
    let probed = false;
    // Ordinary "not yet" answers so far, which is what paces the sleep: see
    // desktopDelay. Other retryable failures set their own delay and leave it.
    let notYet = 0;
    for (;;) {
      let delayMs: number | undefined;
      if (Date.now() < deadline) {
        try {
          probed = true;
          const res = await this.exec(DESKTOP_PROBE, {
            desktop: true,
            timeoutS: 5,
            signal: deadlineSignal(deadline - Date.now(), signal),
          });
          // Only a `true` that FINISHED with 0 is evidence of a session. The
          // platform answers a missing session as a refusal, but only once its
          // in-guest lookup completes: a lookup still running at the probe's
          // five seconds comes back as a result with `timedOut` set, which
          // says nothing either way, so it is polled through like a refusal.
          if (res.ok) return this;
        } catch (err) {
          if (signal?.aborted) throw err;
          // The no-desktop 409 (no reason) is what this wait is for, so this
          // probe is the one that names a reasonless 409 as settling; a 5xx,
          // a 429 or a `contention`/`starting` 409 is the moment too. A
          // computer that is not running (`unavailable`) will not grow a
          // desktop by being asked again, and like any other permanent word or
          // a 4xx about the request it ends the wait rather than becoming a
          // timeout.
          if (!isDeadlineAbort(err) && !isTransientForPoll(err, { settling409: true })) throw err;
          // A reasonless no-desktop response is an ordinary "not yet" for
          // this probe. Keep the conservative retry delay for other failures.
          if (!(err instanceof APIError && err.status === 409 && err.reason === undefined)) {
            delayMs = retryDelay(pollMs, err);
          }
        }
      }
      if (Date.now() >= deadline) {
        throw new TimeoutError(
          probed
            ? `${this.id}'s desktop session was not active within ${timeoutMs}ms (it may still ` +
                'be logging in, or nobody is logged in)'
            : `${this.id}'s ${timeoutMs}ms deadline had elapsed before its desktop session ` +
                'could be probed, so nothing was asked of it. Call waitForDesktop with a longer ' +
                'timeout.',
        );
      }
      await sleepUntilNextPoll(delayMs ?? desktopDelay(notYet++, pollMs), deadline, signal);
    }
  }

  /**
   * Wait until the secrets bound to this computer have reached its desktop.
   *
   * A computer comes back `running`, and its guest answers, a few seconds
   * before its secrets land; a command run in between sees them unset. This
   * polls until the platform says nothing is on its way
   * ({@link secretsDelivering}), and returns at once for a computer with no
   * secrets bound. {@link Computers.launch} calls it for you.
   *
   * Always reads the computer again before answering, so it is safe straight
   * after `start()` or `restart()`. On a platform that predates
   * `secrets_delivering` it waits for the receipt ({@link secretsApplied}) to
   * name the latest delivering start instead.
   *
   * Throws rather than waiting out the timeout when no delivery is coming: a
   * delivery that failed (the host stops the computer, and the error carries
   * {@link secretsError}), a computer that is stopped or suspended while the
   * platform says it has admitted no start — `start()` is what delivers its
   * secrets — and a create's computer that is stopped because its first start
   * failed ({@link startError}). A host that does not say whether a start is
   * under way is waited on, not refused.
   *
   * `expectSecrets` is for a caller that knows secrets are bound, such as one
   * that just created the computer with them. A read that leaves the list of
   * bindings out then counts as "cannot tell" and is waited past, rather than
   * as "nothing bound", which would return before anything was delivered.
   *
   * Reads again 250ms after the first read, then doubling up to `pollMs`
   * (default 2,000), as {@link waitForBrowserProxy} and
   * {@link waitForEgressProxy} do: a delivery usually finishes a second or two
   * in, and a flat interval made the caller wait out the rest of it.
   */
  async waitForSecrets(opts: WaitOptions & { expectSecrets?: boolean } = {}): Promise<this> {
    const { expectSecrets = false } = opts;
    return this.#waitForState(
      opts,
      'delivered',
      'delivering',
      (startFailed) => this.#secretsState(expectSecrets, startFailed),
      (timeoutMs, observed, fresh, state) =>
        !observed
          ? `${this.id} could not be observed within ${timeoutMs}ms, so whether its secrets ` +
            'arrived is unknown'
          : fresh
            ? state === 'unreported'
              ? `${this.id} was read for ${timeoutMs}ms without reporting its bindings, so ` +
                'whether its secrets arrived is unknown'
              : `${this.id}'s secrets were still being delivered after ${timeoutMs}ms`
            : `${this.id} could not be reached for the last part of ${timeoutMs}ms; when it ` +
              `last answered ${
                state === 'unreported'
                  ? 'it did not report its bindings'
                  : 'its secrets were still being delivered'
              }`,
    );
  }

  /**
   * The loop {@link waitForSecrets}, {@link waitForBrowserProxy} and
   * {@link waitForEgressProxy} share:
   * read the computer, ask `judge` where things are, and return on `done`,
   * throw the refusal `judge` hands back, or sleep and read again until the
   * deadline, when `timedOut` words the {@link TimeoutError}. The sleep after a
   * read that answered ramps ({@link rampDelay}); after one that failed it is
   * {@link retryDelay}'s.
   *
   * No verdict on state read before this call: the handle may be a create's
   * answer or an old listing, and "done" concluded from either is a claim
   * about something nobody has looked at. Tracked apart from whether the LAST
   * read answered, for the timeout sentence, as waitUntilRunning does.
   *
   * A create's failed first start is kept past the refresh that clears it, as
   * waitUntilRunning keeps it and for the same reason: the create's answer is
   * the one response that carries both `start_error` and no `running_ram_mb`,
   * and a stopped read with the pool left out is otherwise waited on to the end
   * of the budget. Retired the moment a reservation is seen, since that is a
   * start somebody made after the one that failed.
   */
  async #waitForState<S extends string>(
    opts: WaitOptions,
    done: S,
    initial: S,
    judge: (startFailed: string) => S | MandalaError,
    timedOut: (timeoutMs: number, observed: boolean, fresh: boolean, state: S) => string,
  ): Promise<this> {
    const { timeoutMs = 180_000, pollMs = 2_000, signal } = opts;
    checkWait(timeoutMs, pollMs);
    const deadline = Date.now() + timeoutMs;
    let observed = false;
    let fresh = false;
    let initialStartError = this.startError;
    let state = initial;
    // Reads that answered "not yet", which is what ramps the sleep: see
    // rampDelay. A read that failed sets its own delay and leaves this alone.
    let notYet = 0;
    for (;;) {
      let delayMs: number | undefined;
      if (Date.now() < deadline) {
        try {
          await this.refresh({ signal: deadlineSignal(deadline - Date.now(), signal) });
          observed = true;
          fresh = true;
          if (this.#startAdmitted()) initialStartError = '';
        } catch (err) {
          if (signal?.aborted) throw err;
          if (!isDeadlineAbort(err) && !isTransientForPoll(err)) throw err;
          if (!isDeadlineAbort(err)) fresh = false;
          delayMs = retryDelay(pollMs, err);
        }
      }
      if (observed) {
        const verdict = judge(this.startError || initialStartError);
        if (verdict instanceof MandalaError) throw verdict;
        state = verdict;
        if (state === done) return this;
      }
      if (Date.now() >= deadline) {
        throw new TimeoutError(timedOut(timeoutMs, observed, fresh, state));
      }
      await sleepUntilNextPoll(delayMs ?? rampDelay(notYet++, pollMs), deadline, signal);
    }
  }

  /**
   * Where this computer's secrets are, as {@link waitForSecrets} reads it.
   * `unreported` is a read that left the bindings out when the caller knows
   * some are bound: not an answer either way, so it is waited past.
   * `startFailed` is why a create's first start failed, if it did.
   */
  #secretsState(expectSecrets = false, startFailed = ''): SecretsState {
    if (this.secretsDelivering === true) return 'delivering';
    const failed = this.secretsError;
    if (failed) {
      return new MandalaError(
        `${this.id}'s secrets were not delivered: ${failed}. The platform stopped it; call ` +
          'start() to try again',
      );
    }
    const bound = this.#data.secrets;
    // The platform leaves the whole group out on a computer that holds none —
    // and also on a record served without its host's answer. A caller that
    // knows secrets are bound reads that second case as silence, not "none".
    const unreported = bound == null && expectSecrets;
    if (!unreported && (!Array.isArray(bound) || bound.length === 0)) return 'delivered';
    // Before the not-running refusals below, whose "call start()" cannot help
    // a computer that will never start again.
    const removed = this.halfRemoved ? this.#terminalFailure() : undefined;
    if (removed) return removed;
    if (this.isBuilding) return unreported ? 'unreported' : 'delivering';
    if (!this.#statusIs('running')) {
      // Both refusals come before the silence about bindings is waited past:
      // whatever is bound, a machine nobody is starting delivers nothing, and
      // a read that says so outright is an answer.
      //
      // A known failed boot first, on waitUntilRunning's weaker evidence: the
      // response that carries `start_error` does not report the pool, so
      // requiring an explicit zero would poll out the budget and lose the one
      // sentence that says why. Only a reservation overturns it.
      if (startFailed && this.#statusIs('stopped') && !this.#startAdmitted()) {
        return new MandalaError(
          `${this.id} is stopped after it failed to start, so its secrets were not delivered: ` +
            `${startFailed}. Call start() to try again`,
        );
      }
      // A start admitted but not yet booted reads stopped or suspended; its
      // delivery is ahead of it. Only the platform saying it has admitted
      // nothing is nothing coming: a host that did not say is waited on, as
      // every other wait here reads that silence (see #nothingAdmitted).
      if (this.#nothingAdmitted()) {
        return new MandalaError(
          `${this.id} is ${JSON.stringify(this.status)}, and secrets are delivered only as it ` +
            'starts: call start()',
        );
      }
      return unreported ? 'unreported' : 'delivering';
    }
    if (unreported) return 'unreported';
    if (this.secretsDelivering === undefined) {
      // A platform that predates the field: the receipt names the delivering
      // start it is for, so one behind the latest is a delivery still on its way.
      const generation = this.secretsGeneration;
      const applied = this.secretsApplied?.generation ?? -1;
      if (generation !== undefined && generation > 0 && applied < generation) return 'delivering';
    }
    return 'delivered';
  }

  /**
   * Wait until this computer's browsers have its browser proxy.
   *
   * The setting reaches a running computer a few seconds after a create, a
   * start or a change, and a browser started in between goes out directly. This
   * polls until the platform says the guest has it ({@link browserProxyPending}
   * is false on a running computer), and returns at once for a computer with no
   * proxy and nothing left to remove. A computer with none whose start has been
   * admitted but has not booted is waited on until it runs, since a proxy
   * removed while it was stopped is only reported pending once it does.
   * {@link Computers.launch} calls it for you when the create carried one.
   *
   * Always reads the computer again before answering, so it is safe straight
   * after `update({ browserProxy })`, `start()` or a create.
   *
   * Throws rather than waiting out the timeout when nothing will apply it: a
   * computer that is stopped or suspended while the platform says it has
   * admitted no start — the proxy is applied as it starts, so `start()` is the
   * fix — a create's computer whose first start failed, and a failed build. A
   * host that does not say whether a start is under way is waited on.
   *
   * `expectBrowserProxy` is for a caller that knows a proxy is set, such as one
   * that just created the computer with it. A read that leaves the setting out
   * then counts as "cannot tell" and is waited past, rather than as "none
   * set", which would return before the guest had anything.
   *
   * Reads again 250ms after the first read, then doubling up to `pollMs`
   * (default 2,000), as {@link waitForSecrets} does; a read that failed and is
   * polled through waits `pollMs` (or its `Retry-After`).
   */
  async waitForBrowserProxy(
    opts: WaitOptions & { expectBrowserProxy?: boolean } = {},
  ): Promise<this> {
    const { expectBrowserProxy = false } = opts;
    return this.#waitForState(
      opts,
      'applied',
      'applying',
      (startFailed) => this.#browserProxyState(expectBrowserProxy, startFailed),
      (timeoutMs, observed, fresh, state) =>
        !observed
          ? `${this.id} could not be observed within ${timeoutMs}ms, so whether its browsers ` +
            'have its proxy is unknown'
          : fresh
            ? state === 'unreported'
              ? `${this.id} was read for ${timeoutMs}ms without reporting its browser proxy, so ` +
                'whether its browsers have it is unknown'
              : `${this.id}'s browser proxy was still being applied after ${timeoutMs}ms`
            : `${this.id} could not be reached for the last part of ${timeoutMs}ms; when it ` +
              `last answered ${
                state === 'unreported'
                  ? 'it did not report its browser proxy'
                  : 'its browser proxy was still being applied'
              }`,
    );
  }

  /**
   * Where this computer's browser proxy is, as {@link waitForBrowserProxy}
   * reads it. `unreported` is a read that left the setting out when the caller
   * knows one is set: not an answer either way, so it is waited past.
   * `startFailed` is why a create's first start failed, if it did.
   */
  #browserProxyState(expectProxy = false, startFailed = ''): BrowserProxyState {
    if (this.browserProxyPending) return 'applying';
    const set = this.browserProxy !== undefined;
    if (!set && !expectProxy) {
      // Nothing set and nothing pending. On a running computer that is the
      // answer — a removal that has landed reads exactly like this — and a
      // computer nobody is starting runs no browser to read anything.
      //
      // A start admitted but not yet booted is the exception. The platform
      // reports a removal pending only once the machine is running, so a clear
      // sent while it was stopped leaves the old policy on its disk with
      // nothing here saying so, and a browser opened at login could still read
      // it. That start is waited through, and the running read decides.
      return !this.#statusIs('running') && this.#startAdmitted() ? 'applying' : 'applied';
    }
    // From here the caller has a proxy to wait for, whether the read carried
    // it or left it out ('unreported').
    const waiting = set ? 'applying' : 'unreported';
    const terminal = this.#terminalFailure();
    if (terminal) return terminal;
    // The platform never reports the setting pending on a computer that is not
    // running, so a false here means only "not running yet" until it is.
    if (this.isBuilding) return waiting;
    if (!this.#statusIs('running')) {
      // The refusals #secretsState makes, for its reasons: a known failed boot
      // on the weaker evidence, and a machine the platform says nobody is
      // starting. A start admitted but not yet booted reads stopped or
      // suspended, and its proxy is ahead of it.
      if (startFailed && this.#statusIs('stopped') && !this.#startAdmitted()) {
        return new MandalaError(
          `${this.id} is stopped after it failed to start, so its browser proxy was not ` +
            `applied: ${startFailed}. Call start() to try again`,
        );
      }
      if (this.#nothingAdmitted()) {
        return new MandalaError(
          `${this.id} is ${JSON.stringify(this.status)}, and its browser proxy is applied only ` +
            'as it starts: call start()',
        );
      }
      return waiting;
    }
    return set ? 'applied' : 'unreported';
  }

  /**
   * Wait until this computer's host holds the credentials its
   * {@link egressProxy} names, so its connections are no longer closed.
   *
   * Just after a create or a change, while the host does not hold the value
   * yet, {@link egressProxyPending} is true and every connection the computer
   * opens is closed, never sent directly. This polls until it is false on a
   * running computer, and returns at once for one whose egress proxy names no
   * credentials, or that has none. {@link Computers.launch} calls it for you
   * when the create or the computer names credentials.
   *
   * Always reads the computer again before answering. Throws rather than
   * waiting out the timeout when nothing will ask the host for the value: a
   * computer that is stopped or suspended while the platform says it has
   * admitted no start (`start()` is the fix), a create's computer whose first
   * start failed, and a failed build.
   *
   * `expectCredentials` is for a caller that knows the proxy names
   * credentials, such as one that just created the computer with them: a read
   * that leaves the setting out is then not taken for "none" while the
   * computer is not running yet. A running computer that reports nothing
   * pending still answers at once.
   *
   * Reads again 250ms after the first read, then doubling up to `pollMs`
   * (default 2,000), as {@link waitForSecrets} does; a read that failed and is
   * polled through waits `pollMs` (or its `Retry-After`).
   */
  async waitForEgressProxy(
    opts: WaitOptions & { expectCredentials?: boolean } = {},
  ): Promise<this> {
    const { expectCredentials = false } = opts;
    return this.#waitForState(
      opts,
      'applied',
      'applying',
      (startFailed) => this.#egressProxyState(expectCredentials, startFailed),
      (timeoutMs, observed, fresh) =>
        !observed
          ? `${this.id} could not be observed within ${timeoutMs}ms, so whether its host holds ` +
            "its egress proxy's credentials is unknown"
          : fresh
            ? `${this.id}'s egress proxy was still waiting for its credentials after ${timeoutMs}ms`
            : `${this.id} could not be reached for the last part of ${timeoutMs}ms; when it ` +
              'last answered its egress proxy was still waiting for its credentials',
    );
  }

  /**
   * Where this computer's egress proxy is, as {@link waitForEgressProxy} reads
   * it. Only credentials are waited on: a proxy without them is in effect from
   * the first packet. The platform reports the wait only on a running
   * computer, so a stopped one with credentials is waited on while a start is
   * admitted and refused while none is. `expectCredentials` treats a read
   * that leaves the setting out as one that names them, so a computer not
   * running yet is waited through rather than answered "none".
   */
  #egressProxyState(expectCredentials = false, startFailed = ''): EgressProxyState {
    if (this.egressProxyPending) return 'applying';
    if (!expectCredentials && !this.egressProxy?.credentialsSecretId) return 'applied';
    const terminal = this.#terminalFailure();
    if (terminal) return terminal;
    if (this.isBuilding) return 'applying';
    if (!this.#statusIs('running')) {
      if (startFailed && this.#statusIs('stopped') && !this.#startAdmitted()) {
        return new MandalaError(
          `${this.id} is stopped after it failed to start, so its egress proxy's credentials ` +
            `were not delivered to its host: ${startFailed}. Call start() to try again`,
        );
      }
      if (this.#nothingAdmitted()) {
        return new MandalaError(
          `${this.id} is ${JSON.stringify(this.status)}, and its egress proxy's credentials are ` +
            'taken by its host only as it runs: call start()',
        );
      }
      return 'applying';
    }
    return 'applied';
  }

  // --- events ---------------------------------------------------------

  /**
   * What this computer is doing, as an async iterator.
   *
   * The stream exists so that an agent stops paying for a screenshot to find
   * out that nothing has happened. Windows opening, closing and taking focus;
   * the clipboard changing hands; a background command exiting; the desktop
   * becoming ready; every power transition.
   *
   * ```ts
   * for await (const ev of c.events()) {
   *   if (ev.type === 'process.exited' && ev.pid === job.pid) break;
   * }
   * ```
   *
   * Breaking out of the loop closes the socket. So does the returned object's
   * `close()`, and so does an `AbortSignal` passed as `signal`.
   *
   * **It reconnects, and it keeps your place.** Every event carries an opaque
   * cursor; the position after the last event you actually CONSUMED is what a
   * reconnect resumes from, so a socket that drops mid-loop does not lose the
   * `process.exited` you were waiting for. Where this host can no longer replay
   * that far you are handed a `gap` event instead of silence — not an error and
   * not swallowed, because it is the signal to reconcile against
   * {@link windows} or {@link execPoll} rather than to assume nothing happened.
   *
   * Three frames are not events about the computer and arrive as events anyway,
   * because a client cannot ignore what it was never handed: `gap`, `closed`
   * (this host ending the stream deliberately, with a sentence saying whether
   * it is worth reopening) and `capabilities` (the vocabulary being revised
   * under an open socket). Ignore a `type` you do not recognise; the vocabulary
   * grows.
   *
   * `computer.ready` is the one with a trap in it, and this SDK takes it out.
   * It fires once per desktop SESSION, so a machine that has been up for an
   * hour will never send it again — a raw socket waiting for it waits forever.
   * The opening frame carries the state instead, and a stream that joins an
   * already-ready desktop yields a `computer.ready` marked
   * {@link ComputerEvent.synthesized} as its first event.
   *
   * Refused with a `409` on a suspended computer — this is the one part of the
   * API that does NOT resume one for you — and on a stopped one. Neither
   * reaches a websocket client as a status, so what you get is this SDK reading
   * the computer afterwards and saying which it was.
   *
   * Refused the same silent way past 8 streams open on one computer or 128 per
   * account on one server, and there the computer reads `running`. That is
   * retried, since one such refusal looks like any dropped connection, and
   * after five in a row the stream ends with an error that says so: close
   * another stream on the computer (each `waitFor`/`events` call holds one).
   *
   * Windows and macOS computers have no event stream, so this ends with an
   * error there.
   */
  events(opts: EventStreamOptions = {}): ComputerEvents {
    return new ComputerEvents(
      (signal) => this.#eventsUrl(signal),
      (signal) => this.#eventsRefusal(signal, watchList(opts.watch)),
      opts,
    );
  }

  /**
   * Wait for one event, then stop.
   *
   * ```ts
   * await c.waitFor('computer.ready');                       // after a create
   * const done = await c.waitFor('process.exited');          // after execBackground
   * ```
   *
   * The call that replaces a polling loop. Everything {@link events} does about
   * cursors and reconnects applies, so this survives a socket that drops while
   * it waits; the socket is closed on the way out however this returns.
   *
   * Three things it refuses rather than waiting out:
   *
   * - an event type THIS computer cannot emit. The opening frame lists what it
   *   can — an image built without the X bindings the watcher needs produces
   *   no `window.*` and no `computer.ready` — and waiting for one of those is
   *   waiting for something the platform has already said will not arrive.
   *   Checked again whenever a `capabilities` frame revises the list under an
   *   open socket. Windows and macOS computers have no event stream, so this
   *   ends with an error there whatever the type.
   * - `file.changed` with no tree nominated, which the advertised list alone
   *   would call reachable and nothing would ever satisfy: it is the one type
   *   that never arrives unasked, so pass `watch` here as you would to
   *   {@link events}.
   * - a computer that is suspended or stopped, which is the `409` on the
   *   upgrade rather than anything about the wait.
   *
   * `computer.ready` returns at once on a desktop that is already up; see
   * {@link events} and {@link ComputerEvent.synthesized}.
   *
   * `file.changed` ends this wait only where something actually CHANGED. Three
   * shapes share that type and the other two are about the tree — it went live,
   * or the picture of it is incomplete — so a wait matched on the name alone
   * would come back with the arming marker on a fresh nomination and with a
   * real change on a tree somebody else had already armed, which is the same
   * call meaning two different things depending on who got there first. The
   * markers still arrive on {@link events}, and {@link ComputerEvents.watching}
   * folds them into each tree's state; they simply do not answer this question.
   * A timeout says which nominated tree never armed, because a watch that did
   * not arm is silent in exactly the way a tree where nothing happened is.
   */
  async waitFor(types: string | string[], opts: WaitForOptions = {}): Promise<ComputerEvent> {
    const wanted = new Set(typeof types === 'string' ? [types] : types);
    if (wanted.size === 0) {
      throw new ValidationError('waitFor needs at least one event type to wait for');
    }
    const { timeoutMs = 180_000, signal: caller, ...streamOpts } = opts;
    // The same refusal every other wait in this SDK makes, in the same words:
    // `timeoutMs: Number(unsetEnvVar)` is a deadline that never arrives, and a
    // wait that never returns is the one failure shape worse than a wrong
    // answer. The poll interval is not this wait's — there is no poll — so it
    // is passed as the one number checkWait will accept unremarkably.
    checkWait(timeoutMs, 1);
    const deadline = deadlineSignal(timeoutMs, caller);
    // What the vocabulary said, when it said this wait cannot end. Kept rather
    // than thrown from the hook: it runs inside the stream's own machinery,
    // where a throw would be caught by the reconnect logic and read as a
    // connection that failed.
    let impossible: Error | undefined;
    // How many trees this wait's own stream nominates. Read from the options
    // rather than off the stream, because `file.changed` being reachable is a
    // fact about the subscription and not about the computer — and it is the
    // same for every connection the wait makes.
    const nominated = watchList(streamOpts.watch).length;
    const stream = this.events({
      ...streamOpts,
      signal: deadline,
      // COMPOSED, not replaced. `onConnect` is an option on `WaitForOptions`
      // like any other, and this used to overwrite it — so a caller's hook was
      // accepted by the type, documented on the option, and silently never
      // called. `signal` above IS replaced, and that is not the same thing:
      // it is composed first, through `deadlineSignal`, so the caller's still
      // fires.
      //
      // Theirs first, because the check below can close the stream, and a hook
      // that never sees the connection it was promised is the defect this is
      // fixing rather than a smaller version of it.
      onConnect: (hello) => {
        // Read BEFORE their hook runs, not after it. `hello` is the live
        // opening frame, so a hook that pushes onto `events` — the mutation
        // `eventTypes` and `hello` are both copied to prevent — would
        // otherwise fake this computer into naming the very type this wait is
        // about to decide it can never emit, and the wait would run to its
        // deadline instead of saying so.
        const events = [...hello.events];
        streamOpts.onConnect?.(hello);
        impossible = unreachableTypes(this.id, wanted, events, nominated);
        if (impossible) stream.close();
      },
    });
    try {
      for await (const ev of stream) {
        if (answersWait(ev, wanted)) return ev;
        if (ev.type === 'capabilities' && ev.events) {
          impossible = unreachableTypes(this.id, wanted, ev.events, nominated);
          if (impossible) break;
        }
      }
    } finally {
      stream.close();
    }
    if (impossible) throw impossible;
    // A caller who cancelled gets their own reason, not a deadline this wait
    // set. `deadlineSignal` composes both, so the caller's is checked first —
    // the rule `waitUntilRunning` follows in every catch it has.
    if (caller?.aborted) throw caller.reason;
    if (deadline.aborted) {
      // The trees that were not being watched when this ended, named. A watch
      // that is not armed is silent in exactly the way a tree where nothing
      // happened is, and without this the difference — which is the whole of
      // what `armed` is for — reaches a caller as an ordinary timeout with
      // nothing in it to explain the wait. A sentence rather than an early
      // refusal: `unwatchable` recovers on its own, and this SDK cannot tell a
      // typo from a directory a job is about to create.
      //
      // "was not armed" rather than "never armed", because both a tree that
      // stayed dark and one that went live and was then taken back out by an
      // `unwatchable` end up here, and only the first never armed. The state at
      // the deadline is the claim this can actually make.
      const dark = unarmedTrees(stream.watching);
      throw new TimeoutError(
        `${this.id} did not emit ${[...wanted].join(' or ')} within ${timeoutMs}ms` +
          (dark.length > 0
            ? `. Its watch on ${dark.join(', ')} was not armed when this ended, so changes ` +
              `under it were not being reported`
            : ''),
      );
    }
    // Reached only with `reconnect: false`, where the socket ending IS the
    // answer. Reported as what happened rather than as a timeout that has not
    // elapsed.
    throw new MandalaError(
      `${this.id}'s event stream ended before ${[...wanted].join(' or ')} arrived`,
    );
  }

  /**
   * A fresh `events_url`, on every connection and every reconnect.
   *
   * Re-read rather than cached, because the credential in it is rotated by a
   * restart — and a restart is one of the ordinary reasons the socket dropped.
   * A reconnect over the old URL is a 401 that looks like a bug in the stream.
   */
  async #eventsUrl(signal?: AbortSignal): Promise<EventUrl> {
    try {
      await this.refresh({ signal });
    } catch (err) {
      // A read that will answer the same way forever ends the stream rather
      // than being retried behind it. Without this a deleted computer or a
      // revoked key is a reconnect loop with no `maxRetries` to stop it — the
      // default is to never give up — asking a question already answered, and
      // never saying the answer out loud.
      if (err instanceof Error && !isTransientForPoll(err)) throw settled(err);
      throw err;
    }
    // Read off the RAW connect surface, not only the decoded one.
    // `toVncConnect` answers `undefined` for a payload missing either desktop
    // credential, which is the right rule for the two URLs it builds over them
    // and the wrong one for this one: the platform sends `events_url` whole,
    // with the controlling credential already in it. Taken together, a payload
    // short a `view_token` and carrying a working stream URL fell into the
    // unreachable-host branch below and reconnected against it forever, with
    // `maxRetries` defaulting to never give up (OPL-4215).
    const url = this.vnc?.eventsUrl || vncEventsUrl(this.#data.vnc);
    // From the same answer as the URL, so the form always matches the host
    // that URL points at.
    // The credential from its own field (`vnc.token`), from the same answer,
    // rather than out of the URL: the URL is not promised to carry it.
    if (url) {
      return {
        url,
        subprotocolAuth: vncSubprotocolAuth(this.#data.vnc),
        credential: vncToken(this.#data.vnc),
      };
    }
    if (!P.isRecord(this.#data.vnc)) {
      // A key that expires is answered every computer without the desktop
      // credentials this URL is made of, however the computer is doing, so no
      // number of reconnects can open the stream. The answer alone cannot say
      // that happened, so the key is asked.
      if (!this.unreachable && (await this.#keyExpiresNow(signal))) {
        throw settled(new MandalaError(EXPIRING_KEY_NO_STREAM(this.id)));
      }
      // The platform could not reach the host holding this computer, so it sent
      // no connect surface at all. Weather, and the stream's own backoff is the
      // right response to it — deliberately NOT settled.
      //
      // Tested on the RAW field for the same reason the read above is: a
      // decoded `undefined` also means "present and short a credential", and
      // that is a computer whose host answered, so retrying it says nothing new.
      // Such a surface falls through to the settled throws below instead.
      throw new ConnectionError(
        `the platform did not return a connect surface for ${this.id}; its host may be unreachable`,
      );
    }
    if (this.os === 'windows') {
      throw settled(
        new MandalaError(
          `${this.id} runs Windows, which has no event stream: there is nowhere in the guest ` +
            'to run the watcher the guest half needs.',
        ),
      );
    }
    if (this.os === 'macos') {
      throw settled(
        new MandalaError(
          `${this.id} runs macOS, which has no event stream. Poll its state instead ` +
            '(for example with signals() or a polled exec).',
        ),
      );
    }
    throw settled(
      new MandalaError(
        `${this.id} has no events_url. Its host may predate the event stream, or this ` +
          'credential may be a watch-only one, which is not given window titles.',
      ),
    );
  }

  /**
   * Whether the key this client holds expires, from `whoami`.
   *
   * A definite answer is kept, since a key's expiry does not change. One that
   * could not be read says false: the stream goes on retrying, which is what it
   * did before asking, and the next attempt asks again.
   */
  async #keyExpiresNow(signal?: AbortSignal): Promise<boolean> {
    if (this.#keyExpires !== undefined) return this.#keyExpires;
    try {
      const who = toWhoami(await this.#t.json('GET', P.WHOAMI, { signal }), 'GET', P.WHOAMI);
      this.#keyExpires = who.key?.expiresAt != null;
      return this.#keyExpires;
    } catch {
      return false;
    }
  }

  /**
   * Why the upgrade was refused, read off the computer after the fact.
   *
   * A refused websocket tells its client nothing: a 409, a 401 and a TCP reset
   * all arrive as an error with an empty message and a 1006 close, and the
   * `WebSocket` API exposes neither the status nor the body. So the state is
   * asked for directly, and two of the three refusals the reference names are
   * named back — with `settled` on them, because neither a suspended computer
   * nor a stopped one becomes reachable by being asked again.
   *
   * The third is the cap on open streams — 8 on one computer, 128 per account
   * on one server — and the computer reads `running` through it. That answer
   * is marked {@link refusedWhileRunning} rather than settled, and the stream
   * settles it after {@link RUNNING_REFUSALS_TO_SETTLE} in a row.
   */
  async #eventsRefusal(signal: AbortSignal | undefined, watch: readonly string[]): Promise<Error> {
    try {
      await this.refresh({ signal });
    } catch (err) {
      // The read IS the answer here. A 404 says the computer is gone and a 401
      // says the key is, which are better sentences than anything this method
      // could infer; a 503 says the host could not be reached, which is the
      // weather the stream's backoff exists for.
      if (err instanceof Error) return isTransientForPoll(err) ? err : settled(err);
      return new ConnectionError(`the event stream for ${this.id} was refused`);
    }
    if (this.isSuspended) {
      return settled(
        new MandalaError(
          `${this.id} is suspended, and the event stream is the one part of this API that does ` +
            'not resume a computer for you: call start() and open it again.',
        ),
      );
    }
    if (!this.#statusIs('running')) {
      return settled(
        new MandalaError(
          `${this.id} is ${JSON.stringify(this.status)}, and only a running computer has an ` +
            'event stream: call start() and open it again.',
        ),
      );
    }
    // It is running, so the refusal was about the connection rather than the
    // machine — a rotated credential, a host that moved, an edge in the way, or
    // the platform's cap on open streams. The first three clear on a retry and
    // the last does not, and one refusal cannot tell them apart, so this is
    // retryable and MARKED: the stream counts the marked ones in a row and
    // settles this same sentence after RUNNING_REFUSALS_TO_SETTLE of them.
    //
    // A stream that nominates trees has two more ways to be refused, and both
    // arrive here looking identical to the others: a path this host cannot
    // honour is a `400`, and a computer already watching its limit is a `409`.
    // Neither can be read off the socket, and neither can be told from a
    // rotated credential — so the sentence says what it cannot rule out,
    // rather than guessing at one of them.
    const capped =
      `${this.id}'s event stream would not open, and it reports itself as running. The ` +
      'platform refuses a stream past 8 open on one computer or 128 per account on one ' +
      'server, and that refusal looks the same as a failed connection from here: close ' +
      'another stream on this computer (each waitFor/events call holds one).';
    if (watch.length > 0) {
      return refusedWhileRunning(
        new ConnectionError(
          `${capped} This stream also nominates ${watch.join(', ')} to watch, and a nomination ` +
            `this host cannot honour is refused the same silent way: a path it will not accept, ` +
            `or a computer already watching its limit of trees across every stream open on it. ` +
            `Open the stream without watch to tell that apart from a connection that simply failed`,
        ),
      );
    }
    return refusedWhileRunning(new ConnectionError(capped));
  }

  // --- observing ------------------------------------------------------

  /**
   * Capture the screen.
   *
   * Full-resolution PNG by default. Passing `width` returns a downscaled JPEG
   * instead — much cheaper, and enough for a thumbnail or a "has anything
   * changed" check. On a macOS computer `width` is ignored: see "Shaping the
   * picture" below.
   *
   * **PASS `fresh` WHENEVER THE IMAGE IS FEEDING A DECISION.** Without it the
   * platform may serve a frame up to 1.5 seconds old, which is what makes N
   * watchers of one desktop cost a single screendump and what makes a drive
   * loop act on the screen as it was *before* its own last click. A model
   * handed that frame concludes the click missed and clicks again — which is
   * how a dialog gets dismissed twice, and how the second dismissal lands on
   * whatever the first one revealed. A thumbnail can have the cached frame; a
   * decision cannot.
   *
   * `fresh` composes with `width`: `screenshot(320, { fresh: true })` is a
   * downscaled JPEG made from a capture taken after the request arrived, which
   * is the cheap way to watch a desktop that is actually moving. It used to be
   * refused here on the grounds that a width made the flag a no-op; the API
   * honours both now, so it is sent. Leave `fresh` off — or pass `false` — to
   * ask for the last frame the platform already holds.
   *
   * A suspended computer answers only that cached form: its saved desktop, a
   * JPEG up to 640 pixels wide whatever `width` asked for, even without one.
   * It is a stored picture, not a screen to drive — its pixels are not screen
   * coordinates. Asking a suspended computer for a fresh capture is refused
   * with a 409 telling you to start it first, and a width does not change that.
   * A suspended macOS computer is the exception: it has no saved picture, so
   * every screenshot of it, a plain one included, is a {@link ConflictError}
   * whose `reason` is `unavailable`. The screenshot does not resume it; call
   * {@link start} first.
   *
   * A screenshot is not *use* as far as the platform's idle sweep is concerned,
   * and does not resume a suspended computer. A loop that only polls the screen
   * can therefore watch its own machine be suspended out from under it after the
   * host's idle window; anything that drives the desktop — {@link click},
   * {@link type}, {@link exec} — both counts as use and resumes it.
   *
   * **Shaping the picture.** On a macOS computer none of this shaping
   * applies. A running Mac answers every screenshot with a PNG of the whole
   * screen at its own size. `width`, `scale`, `region`, `format` and `quality`
   * are ignored rather than refused, and `capture` is not checked, so a Mac
   * never refuses with `stale_capture`. Because the picture is never cropped or
   * scaled, its pixels are screen coordinates. Do not divide by a requested
   * scale or add a requested region offset. Check `computer.os === 'macos'`, or
   * read {@link screenshotWithInfo}'s `contentType` and the image's real size,
   * before applying any crop or scale arithmetic.
   *
   * Everywhere else, `region`, `scale`, `format` and `quality` are a
   * crop, a smaller image and a cheaper encoding, applied in that order to the
   * same capture — the cheaper frame to hand a model:
   *
   * ```ts
   * // The top-left quarter of a 1280x800 screen, halved, as a JPEG.
   * await c.screenshot(undefined, {
   *   fresh: true,
   *   region: { x: 0, y: 0, width: 640, height: 400 },
   *   scale: 0.5,
   *   format: 'jpeg',
   *   quality: 60,
   * });
   * ```
   *
   * A cropped or scaled picture is in its OWN pixel space. To click on
   * something in it, divide its position by the scale, add the region's `x`
   * and `y`, and round to a whole pixel — {@link click} takes nothing else: in
   * the example above, (100, 50) in the picture is (200, 100) on the screen. `region` is in screen pixels, before any scaling, and has to lie
   * inside the screen; `scale` is greater than 0 and at most 1 and is not
   * given with `width`; `quality` is 1 to 100 and only for a JPEG. The value
   * checks are made here, before anything is sent, and throw a
   * {@link ValidationError}; a region past the screen's edge is the platform's
   * to refuse, with a 400 naming the screen size.
   *
   * A suspended computer other than a Mac has only its saved picture, a JPEG,
   * and cannot shape it: a crop, a scale, `format: 'png'` or a quality is
   * refused with a {@link ConflictError} whose `reason` is `unavailable` — not
   * transient; start the computer for a screen that can be shaped. `width` and
   * `format: 'jpeg'` alone are still answered with the saved picture. A
   * suspended Mac refuses those too.
   *
   * The bytes alone do not say which of the two they are. Call
   * {@link screenshotWithInfo} to learn whether a frame is a suspended
   * computer's saved one.
   *
   * **Cutting a second picture from the same capture.** `capture` names a
   * capture an earlier screenshot was cut from — {@link ScreenshotInfo.capture}
   * — and the answer comes from that capture, not from the screen now
   * (platform OPL-5852). It is how to measure one picture and crop the same
   * pixels: a crop worked out on one capture and cut from a later one of
   * another size is the wrong part of the screen. The platform holds only the
   * newest capture of a computer, so a name the next capture has replaced is
   * refused with a {@link ConflictError} whose `reason` is `stale_capture` —
   * not transient; take a new screenshot and use its name. Not with `fresh`,
   * which asks for a capture taken after the request.
   *
   * ```ts
   * const measured = await c.screenshotWithInfo(64, { fresh: true });
   * // Absent on a platform that does not name its captures. Without a name the
   * // crop below would be cut from whatever capture is held, so stop here.
   * if (!measured.capture || !measured.captureSize) throw new Error('captures are not named');
   * const crop = await c.screenshot(undefined, {
   *   capture: measured.capture,
   *   region: { x: 0, y: 0, width: 400, height: 300 },
   * });
   * ```
   */
  async screenshot(
    width?: number,
    opts: { fresh?: boolean; capture?: string } & P.ScreenshotShape & CallOptions = {},
  ): Promise<Uint8Array> {
    return (await this.screenshotWithInfo(width, opts)).bytes;
  }

  /**
   * {@link screenshot}, with what the response said about the picture: its
   * media type, whether it is a suspended computer's SAVED frame, and the
   * capture it was cut from with that capture's size.
   *
   * The platform marks the saved frame with `X-GC-Frame: suspended`, and
   * `suspended` is that marker. A saved frame is the desktop as it was
   * suspended — a stored picture, not the screen now, and not coordinates to
   * click on. Same arguments and same refusals as {@link screenshot}.
   *
   * On a macOS computer `capture` and `captureSize` are always absent and
   * `contentType` is always `image/png`: a Mac ignores every shaping argument
   * and answers with the whole screen. `suspended` is never true there: a
   * suspended Mac has no saved frame and refuses with a {@link ConflictError}
   * whose `reason` is `unavailable`, so start it first.
   *
   * ```ts
   * const shot = await c.screenshotWithInfo();
   * if (shot.suspended) console.warn('saved frame; start() the computer for a live one');
   * ```
   */
  async screenshotWithInfo(
    width?: number,
    opts: { fresh?: boolean; capture?: string } & P.ScreenshotShape & CallOptions = {},
  ): Promise<ScreenshotInfo> {
    const { fresh, capture, signal, format, quality, region, scale } = opts;
    const res = await this.#t.bytes('GET', P.computerAction(this.id, 'screenshot'), {
      query: P.screenshotQuery(width, fresh, { format, quality, region, scale }, capture),
      signal,
    });
    // A captive portal or a misconfigured proxy answers 200 with an HTML page,
    // and these bytes go straight into an image decoder or a model's context.
    // The JSON and SSE readers both name that failure; this route handed it
    // back as a PNG. readFile stays permissive on purpose — a guest file is
    // whatever the guest has — but a screenshot is an image or it is nothing.
    if (!res.contentType.toLowerCase().startsWith('image/')) {
      throw new MandalaError(
        `expected an image from GET ${P.computerAction(this.id, 'screenshot')}, ` +
          `got ${res.contentType}`,
      );
    }
    const info: ScreenshotInfo = {
      bytes: res.bytes,
      contentType: res.contentType,
      suspended: res.frame === 'suspended',
    };
    // Both or neither, and each only in the shape the platform sends. A name
    // without the size it is measured in is no use to the caller it is for,
    // and a malformed one is not a capture anything could be cut from.
    const size = captureSizeOf(res.captureSize);
    if (!info.suspended && P.isCaptureName(res.capture) && size) {
      info.capture = res.capture;
      info.captureSize = size;
    }
    return info;
  }

  /**
   * The windows the window manager knows about (OPL-3583). Linux only.
   *
   * A screenshot says what the desktop looks like; this says what any of it is,
   * which is how you tell a browser that failed to open from one that has not
   * painted yet.
   *
   * Panels, the wallpaper and other furniture are excluded by default — a stock
   * guest with one terminal open has five windows, four of which are not
   * applications. Pass `{ includeAll: true }` for all of them.
   *
   * The rows are the same {@link GuestWindow} on either desktop, read off the X
   * server on an X11 guest and off the compositor on a Wayland one (OPL-4223).
   * Two fields carry a difference worth knowing about rather than a different
   * spelling — see {@link GuestWindow.id} and {@link GuestWindow.windowClass} —
   * and {@link desktop} is what says which you are reading.
   */
  async windows(opts: { includeAll?: boolean } & CallOptions = {}): Promise<GuestWindow[]> {
    const path = P.computerAction(this.id, 'windows');
    const data = await this.#t.json<Record<string, unknown>>('GET', path, {
      query: { include: P.flag(opts.includeAll, 'includeAll') ? 'all' : undefined },
      signal: opts.signal,
    });
    // A NAMED object, not a bare array (OPL-4176). This read `jsonArray` until
    // then and threw on every call ever made against the platform, because the
    // route answers `{"windows":[...]}` — deliberately, and the reference says
    // why: the shape has somewhere to grow, and an empty desktop answers
    // `{"windows":[]}` rather than `null`.
    //
    // The absent key is refused rather than read as an empty desktop, which is
    // where this parts company with mandala-computer-python's
    // `_windows_from_response`. `{}` is not a WindowList: the platform sends
    // the key for an empty desktop — verified against app.mandala.computer,
    // not read off the reference — so a body without it is a proxy or a
    // half-written response, and calling that "nothing is open" is the same
    // coercion `clipboard()` refuses one method along.
    if (!P.isRecord(data) || !Array.isArray(data.windows)) {
      throw new MandalaError(`expected a windows array from GET ${path}`);
    }
    // And every row in it names a window. `toGuestWindow` coerces an absent id
    // to `''` — it has to, because the same decoder runs inside the event
    // stream's message listener, where a throw would end a connection over one
    // frame — so the refusal lives here, on the surface whose whole purpose is
    // handing back handles the eight window actions take (OPL-4200).
    return toWindowListing(data.windows, `GET ${path}`);
  }

  /**
   * Focus, raise, minimize, maximize, unmaximize, close, move or resize one
   * window (OPL-3583).
   *
   * The reply is the window *afterwards*, not an acknowledgement — the window
   * manager places the frame and applications snap to their own grid, so a move
   * to 300,200 routinely lands at 305,229. Believe the response, not the
   * request.
   *
   * Prefer `focus` over `raise`: raising without focusing gives a window that is
   * visibly in front and silently not receiving keystrokes.
   *
   * `close` ASKS the application to close the window, as its close button does,
   * so the application can ask whether to save first. Check
   * {@link WindowResult.gone}: `false` with a `window` means it was still open
   * when the computer answered, because it is showing such a prompt or is still
   * closing. A {@link NotFoundError} with the message
   * `no such window on this desktop` for a close sent again, including one sent
   * after a {@link GatewayTimeoutError}, means the window has gone, so treat the close
   * as done.
   *
   * A MOVE OR A RESIZE IS REFUSED ON A TILED WINDOW, on a computer whose
   * {@link desktop} is `wayland`. A tiled window's geometry belongs to the
   * compositor's layout rather than to the window, so Hyprland accepts the
   * dispatch and does nothing — and a caller reading that cannot tell "declined"
   * from "applied, and the numbers happen to match what they already were".
   * The daemon therefore asks whether the window floats BEFORE dispatching and
   * refuses when it does not, naming the way past it: float the window (Super+V
   * in a stock Omarchy) and the move or resize takes. Nothing like it happens
   * on X11, where a move on any window is simply accepted — which is why this
   * refusal reads as a fault to anyone who has only ever driven an X11 guest.
   *
   * It arrives as a 400, so as a plain {@link APIError}, and `errors.ts` opens
   * by saying a 400 never clears. That still holds for the REQUEST — repeating
   * it byte for byte will be refused again — but the state it complains about
   * is one the caller can change, and the message names the change. So this is
   * the 400 on this method to read rather than to give up on.
   *
   * A {@link WindowResult} rather than a window, because two outcomes have no
   * window to describe and only one of them is a window that closed. See
   * `gone`. This method decoded the body as a bare window until OPL-4176 and
   * threw on every
   * call; the platform has always answered
   * `{"ok":true,"gone":false,"window":{...}}`.
   *
   * An {@link UnavailableError} (503) with {@link APIError.reason}
   * `contention` and a `retryAfterMs` means the host was holding as much
   * guest-agent output as it has room for and refused the action before
   * sending it to the guest: nothing was done, so {@link isTransient} answers
   * true for it on this call. Wait the `retryAfterMs`, then send it again. The
   * SDK does not resend it for you.
   */
  async windowAction(
    windowId: string,
    action: P.WindowAction,
    geometry: { x?: number; y?: number; width?: number; height?: number } = {},
    opts: CallOptions = {},
  ): Promise<WindowResult> {
    const path = P.windowPath(this.id, windowId);
    const { signal } = opts;
    let data: Record<string, unknown>;
    try {
      data = await this.#t.json<Record<string, unknown>>('POST', path, {
        body: P.windowBody({ action, ...geometry }),
        signal,
      });
    } catch (err) {
      // A 503 `contention` here was refused before the action reached the
      // guest, so sending it again is safe; see setClipboard() for the guard.
      if (!(signal?.aborted && err === signal.reason)) markBusyResendable(err);
      throw err;
    }
    // `window` is legitimately `null` on a close and on an action the guest
    // could not describe, so the VALUE cannot be required. The KEY can, and has
    // to be: without it `{}` and `{"ok":true}` decode into the one outcome a
    // caller is told not to retry — see `isWindowResult`.
    if (!P.isRecord(data) || !isWindowResult(data)) {
      throw new MandalaError(`expected a window result from POST ${path}`);
    }
    const result = toWindowResult(data);
    // A body that says the window is gone AND describes it says two things a
    // caller acts on differently, and this is the layer that has to choose
    // between them rather than leave the choice to whichever field the caller
    // read. The same split `builds.wait` makes: the reading is in models.ts and
    // the throw is at the call site that acts on it (OPL-4200).
    const contradiction = windowContradiction(result);
    if (contradiction !== null) throw new MandalaError(`${contradiction} (POST ${path})`);
    return result;
  }

  /**
   * What is on the desktop's clipboard (platform OPL-3743, OPL-3768), on Linux
   * and Windows guests.
   *
   * The `CLIPBOARD` selection — what Ctrl-C writes and Ctrl-V pastes — not the
   * X `PRIMARY` selection that middle-click uses.
   *
   * This is the road that needs nothing of the HARDWARE — no cold boot, and no
   * permission from a browser. The other way text crosses is RFB extended cut
   * text over the desktop socket, which is live and needs a virtio-serial
   * channel a computer only acquires on a cold boot; see the note on
   * {@link VncConnect}.
   *
   * On a Linux guest it does want one thing of the IMAGE, and unlike the
   * socket's conditions it is stated in the answer rather than left to be
   * inferred: the desktop's clipboard tool in the guest — `xclip` on an X11
   * image, `wl-clipboard` (`wl-paste`/`wl-copy`) on a Wayland one such as
   * Omarchy; {@link desktop} says which. Every current image carries the
   * tool its desktop needs, so in practice a computer without it was created
   * from an older or custom image —
   * and a computer keeps the image it was created from. The refusal is a 400
   * that names the tool, and it is PERMANENT: install that tool in the guest,
   * which you can do since you have root there, or create a new computer from
   * an image that includes it. Do not retry it.
   *
   * A WINDOWS guest needs no such tool: the platform reads and writes the
   * clipboard of the signed-in user's desktop session through a short task it
   * runs in that session. When that session does not answer in time — too busy,
   * or signed in too recently, to start the task — the answer is a
   * {@link ConflictError} with NO {@link APIError.reason} ("the desktop session
   * did not answer in time"). Nothing in it says whether it clears, and
   * {@link isTransient} calls it final, as it does every 409 without a word it
   * knows. It may clear on a retry: retry it yourself if you choose, and bound
   * the loop.
   *
   * A READ, not a subscription. Nothing notices a Ctrl-C in the guest on its
   * own, and this call does NOT resume a suspended computer — what somebody
   * copied is not worth waking a machine for, so a stopped or suspended
   * computer answers 409 rather than starting. That one carries
   * {@link APIError.reason} `unavailable`: the 409 here that never clears by
   * waiting, because `start()` is something only the caller can do. See
   * {@link setClipboard} for the rest of them; it is the other way round on the
   * resume.
   *
   * An empty clipboard is `''`, and a failure is an exception rather than an
   * empty string: the two are told apart here, which is the thing the `exec`
   * recipe this replaces could not do.
   */
  async clipboard(opts: CallOptions = {}): Promise<string> {
    const path = P.computerAction(this.id, 'clipboard');
    const data = await this.#t.json<Record<string, unknown>>('GET', path, { signal: opts.signal });
    // Checked rather than coerced. `String(undefined)` is "undefined" — a
    // four-word clipboard nobody copied, indistinguishable from a real one, and
    // pasted somewhere by whoever asked.
    if (!P.isRecord(data) || typeof data.text !== 'string') {
      throw new MandalaError(`expected clipboard text from GET ${path}`);
    }
    return data.text;
  }

  /**
   * Put text on the desktop's clipboard, ready to paste (platform OPL-3768), on
   * Linux and Windows guests.
   *
   * This leaves the text on the clipboard and touches nothing on screen. Pair
   * it with `key(['ctrl', 'v'])` to get the text into whatever has focus.
   *
   * Unlike {@link clipboard}, this DRIVES the computer: a suspended one is
   * resumed to serve it, which is a start and consumes running capacity.
   *
   * At most 64 KiB of UTF-8 goes in — half what comes out, and the two are
   * different bounds on different channels rather than one number rounded
   * twice. A NUL is refused here rather than on the wire; see
   * `MAX_CLIPBOARD_BYTES` in paths.ts for why that is the number.
   *
   * `setClipboard('')` CLEARS the clipboard, and is the only way to: the
   * desktop is left holding nothing, where putting other text there only
   * replaces one value with another.
   *
   * The platform confirms the write by reading the selection back before it
   * answers, so this returning means the desktop is holding the text, not
   * merely that a command ran.
   *
   * NOT EVERY {@link ConflictError} HERE IS WORTH RETRYING, and
   * {@link APIError.reason} is how they are told apart (platform OPL-3898).
   * `contention` is the one that clears by itself — "the desktop did not take
   * the text" means something else claimed the selection in that instant, a
   * clipboard manager settling, usually — and `starting` clears too, more
   * slowly: the guest agent has not answered inside its boot window yet.
   * `unavailable` does not clear at all, because the computer is not running
   * and `start()` is the fix rather than another attempt. Desktop-session and
   * X-server failures carry NO word, deliberately: the platform cannot tell a
   * guest still coming up from a logged-out desktop or a crashed window
   * manager, so it gives no retry advice and neither does this. Switch on the
   * word and never on the sentence, which is prose and is rewritten.
   *
   * {@link isTransient} reads it, so it no longer says yes to the stopped
   * computer — which is what it used to do, and what a blanket retry loop spun
   * on until somebody's deadline. An unclassified refusal still falls back to
   * the type answer, so bound a loop that meets one.
   *
   * A Windows guest's desktop session that does not answer in time is the same
   * reasonless 409 described on {@link clipboard}.
   *
   * And one 400 here never clears at all, which matters more on this method
   * than on the read for exactly that reason: a Linux guest needs its desktop's
   * clipboard tool in its image (`xclip` on X11, `wl-clipboard` on Wayland;
   * see {@link clipboard}), and the refusal names it.
   *
   * An {@link UnavailableError} (503) with {@link APIError.reason}
   * `contention` and a `retryAfterMs` means the host was holding as much
   * guest-agent output as it has room for, so the guest's answer could not be
   * read. It clears in about a second. The text may already be on the
   * clipboard, and sending the same text again is safe, so
   * {@link isTransient} answers true for it on this call: wait the
   * `retryAfterMs`, then send it again. The SDK does not resend it for you.
   */
  async setClipboard(text: string, opts: CallOptions = {}): Promise<void> {
    // Read the signal once: the guard below must test the signal the request
    // actually used, even if the caller swaps it on a shared options object.
    const { signal } = opts;
    try {
      await this.#t.json('PUT', P.computerAction(this.id, 'clipboard'), {
        body: P.clipboardBody(text),
        signal,
      });
    } catch (err) {
      // A cancelled call rethrows the caller's own abort reason, which may be
      // another route's 503 (a synchronous command's): that one stays final.
      if (!(signal?.aborted && err === signal.reason)) markBusyResendable(err);
      throw err;
    }
  }

  // --- controlling ----------------------------------------------------

  async #input(
    body: Record<string, unknown>,
    opts: CallOptions = {},
    minTimeoutMs?: number,
    query?: Query,
  ): Promise<Record<string, unknown>> {
    return (
      (await this.#t.json<Record<string, unknown>>('POST', P.computerAction(this.id, 'input'), {
        body,
        minTimeoutMs,
        query,
        signal: opts.signal,
      })) ?? {}
    );
  }

  /**
   * An input action that answers nothing of its own, resolving to the context
   * the platform answers after it when asked and to `undefined` otherwise.
   *
   * `build` runs after `context` is read, so a malformed option is refused
   * before anything is sent — the same order the body's own checks run in.
   */
  async #acted(
    opts: InputOptions | undefined,
    build: () => Record<string, unknown>,
    minTimeoutMs?: number,
  ): Promise<InputContext | undefined> {
    const context = P.flag(opts?.context, 'context');
    const data = await this.#input(
      build(),
      opts,
      minTimeoutMs,
      context ? CONTEXT_QUERY : undefined,
    );
    return context ? this.#context(data) : undefined;
  }

  /**
   * One of the five clicks, with its count and, when asked, the context the
   * platform answers after it.
   */
  #click(
    action: string,
    x: number | undefined,
    y: number | undefined,
    modifiers: readonly string[],
    opts: ClickOptions,
  ): Promise<InputContext | undefined> {
    return this.#acted(opts, () => P.clickBody(action, x, y, modifiers, opts?.count));
  }

  /** The context an input answer carries, for a request that asked for it. */
  #context(data: Record<string, unknown>): InputContext {
    return toInputContext(data, `POST ${P.computerAction(this.id, 'input')}`);
  }

  /**
   * Move the pointer to `(x, y)` in this computer's screen space.
   *
   * Coordinates are in the computer's own {@link resolution}, which is a
   * create-time choice — not a fixed 1280x800. Takes `context` as
   * {@link click} does.
   */
  move(x: number, y: number, opts?: InputOptions & { context?: false }): Promise<void>;
  move(x: number, y: number, opts: InputOptions & { context: true }): Promise<InputContext>;
  move(x: number, y: number, opts?: InputOptions): Promise<InputContext | undefined>;
  async move(x: number, y: number, opts: InputOptions = {}): Promise<unknown> {
    return this.#acted(opts, () => P.pointerBody('move', x, y));
  }

  /**
   * Click. With no coordinate, clicks wherever the pointer already is.
   *
   * On a macOS computer that is where the API last put the pointer, not where a
   * person has since moved it on the desktop. While the cursor position is not
   * known, as on a new computer, any click without a coordinate is refused with
   * a `400` (`code` `'invalid_input'`): give one, or {@link move} first. The
   * refusal comes when the action runs, so a suspended computer has been resumed
   * first.
   *
   * `modifiers` are held down for the click, e.g.
   * `click(100, 200, ['shift'])` to extend a selection.
   *
   * `{ count: 4 }` presses the button four times (1 to 10); a macOS computer
   * ignores `count` and clicks once, so use {@link doubleClick} or
   * {@link tripleClick} there. `{ context: true }` resolves to the desktop's
   * windows as they stand just after the click — see {@link InputContext} —
   * which saves listing them separately; without it the click resolves to
   * `undefined`. The overloads keep the plain call typed `Promise<void>` as it
   * always was; only `{ context: true }` is typed `Promise<InputContext>`, and
   * a `context` known only at run time gets the union.
   */
  click(
    x?: number,
    y?: number,
    modifiers?: readonly string[],
    opts?: ClickOptions & { context?: false },
  ): Promise<void>;
  click(
    x: number | undefined,
    y: number | undefined,
    modifiers: readonly string[],
    opts: ClickOptions & { context: true },
  ): Promise<InputContext>;
  click(
    x?: number,
    y?: number,
    modifiers?: readonly string[],
    opts?: ClickOptions,
  ): Promise<InputContext | undefined>;
  async click(
    x?: number,
    y?: number,
    modifiers: readonly string[] = [],
    opts: ClickOptions = {},
  ): Promise<unknown> {
    // `unknown` only because an implementation must be compatible with a
    // `Promise<void>` overload; callers see the overloads, never this.
    return this.#click('left_click', x, y, modifiers, opts);
  }

  /** A right click. Takes `count` and `context` as {@link click} does. */
  rightClick(
    x?: number,
    y?: number,
    modifiers?: readonly string[],
    opts?: ClickOptions & { context?: false },
  ): Promise<void>;
  rightClick(
    x: number | undefined,
    y: number | undefined,
    modifiers: readonly string[],
    opts: ClickOptions & { context: true },
  ): Promise<InputContext>;
  rightClick(
    x?: number,
    y?: number,
    modifiers?: readonly string[],
    opts?: ClickOptions,
  ): Promise<InputContext | undefined>;
  async rightClick(
    x?: number,
    y?: number,
    modifiers: readonly string[] = [],
    opts: ClickOptions = {},
  ): Promise<unknown> {
    return this.#click('right_click', x, y, modifiers, opts);
  }

  /** A middle click. Takes `count` and `context` as {@link click} does. */
  middleClick(
    x?: number,
    y?: number,
    modifiers?: readonly string[],
    opts?: ClickOptions & { context?: false },
  ): Promise<void>;
  middleClick(
    x: number | undefined,
    y: number | undefined,
    modifiers: readonly string[],
    opts: ClickOptions & { context: true },
  ): Promise<InputContext>;
  middleClick(
    x?: number,
    y?: number,
    modifiers?: readonly string[],
    opts?: ClickOptions,
  ): Promise<InputContext | undefined>;
  async middleClick(
    x?: number,
    y?: number,
    modifiers: readonly string[] = [],
    opts: ClickOptions = {},
  ): Promise<unknown> {
    return this.#click('middle_click', x, y, modifiers, opts);
  }

  /** Two clicks. Takes `context` as {@link click} does; a `count` is refused. */
  doubleClick(
    x?: number,
    y?: number,
    modifiers?: readonly string[],
    opts?: Omit<ClickOptions, 'count'> & { context?: false },
  ): Promise<void>;
  doubleClick(
    x: number | undefined,
    y: number | undefined,
    modifiers: readonly string[],
    opts: Omit<ClickOptions, 'count'> & { context: true },
  ): Promise<InputContext>;
  doubleClick(
    x?: number,
    y?: number,
    modifiers?: readonly string[],
    opts?: Omit<ClickOptions, 'count'>,
  ): Promise<InputContext | undefined>;
  async doubleClick(
    x?: number,
    y?: number,
    modifiers: readonly string[] = [],
    opts: Omit<ClickOptions, 'count'> = {},
  ): Promise<unknown> {
    return this.#click('double_click', x, y, modifiers, opts);
  }

  /**
   * Three clicks, which is how most editors select a whole line. Takes
   * `context` as {@link click} does; a `count` is refused.
   */
  tripleClick(
    x?: number,
    y?: number,
    modifiers?: readonly string[],
    opts?: Omit<ClickOptions, 'count'> & { context?: false },
  ): Promise<void>;
  tripleClick(
    x: number | undefined,
    y: number | undefined,
    modifiers: readonly string[],
    opts: Omit<ClickOptions, 'count'> & { context: true },
  ): Promise<InputContext>;
  tripleClick(
    x?: number,
    y?: number,
    modifiers?: readonly string[],
    opts?: Omit<ClickOptions, 'count'>,
  ): Promise<InputContext | undefined>;
  async tripleClick(
    x?: number,
    y?: number,
    modifiers: readonly string[] = [],
    opts: Omit<ClickOptions, 'count'> = {},
  ): Promise<unknown> {
    return this.#click('triple_click', x, y, modifiers, opts);
  }

  /**
   * Press, move, release — one gesture.
   *
   * The pointer passes through intermediate positions, which is what makes this
   * a drag rather than two clicks: text selection, canvas tools and
   * drag-and-drop all watch for the motion between the ends.
   *
   * Without `from`, the drag starts wherever the pointer is. That is refused if
   * nothing has moved it yet, rather than guessing at an origin and selecting
   * the wrong thing.
   *
   * `modifiers` are held down for the whole drag, pressed before the pointer
   * moves and released after the button:
   * `drag(400, 300, { x: 100, y: 100 }, { modifiers: ['shift'] })`. Takes
   * `context` as {@link click} does.
   */
  drag(
    toX: number,
    toY: number,
    from?: Point,
    opts?: DragOptions & { context?: false },
  ): Promise<void>;
  drag(
    toX: number,
    toY: number,
    from: Point | undefined,
    opts: DragOptions & { context: true },
  ): Promise<InputContext>;
  drag(
    toX: number,
    toY: number,
    from?: Point,
    opts?: DragOptions,
  ): Promise<InputContext | undefined>;
  async drag(toX: number, toY: number, from?: Point, opts: DragOptions = {}): Promise<unknown> {
    // `from` is an optional positional in front of `CallOptions`, so a
    // JavaScript `drag(x, y, { signal })` binds the options object here — and
    // an options object is a `Point` at runtime as far as anything could tell:
    // it simply has no `x` and no `y`. `start_coordinate` was then omitted, the
    // drag ran from wherever the pointer happened to be, and it selected a
    // different region while succeeding and reporting nothing (OPL-4215).
    // `!= null`, so a JavaScript `drag(x, y, null)` keeps reaching `from?.x` and
    // meaning "no starting point". Tested with `!== undefined` this guard
    // dereferenced null and threw a TypeError naming neither the argument nor
    // the call — the failure `nameBody` is fixed for one file over.
    if (from != null && (typeof from.x !== 'number' || typeof from.y !== 'number')) {
      throw new ValidationError(
        'drag() takes a { x, y } starting point; to pass CallOptions leave the point out — ' +
          'drag(toX, toY, undefined, { signal })',
      );
    }
    // scroll()'s misbinding, here: `modifiers` is a named option, so an array
    // in the options slot would drag with nothing held.
    if (Array.isArray(opts)) {
      throw new ValidationError(
        'drag() takes its modifiers as an option, not a positional — ' +
          "drag(toX, toY, from, { modifiers: ['shift'] })",
      );
    }
    return this.#acted(opts, () => P.dragBody(toX, toY, from?.x, from?.y, opts.modifiers));
  }

  /**
   * Press the left button and leave it down.
   *
   * Pair with {@link mouseUp}. Between the two the desktop is mid-gesture, so a
   * call that throws in between leaves the button held — wrap them in
   * `try`/`finally` if that matters. Takes `context` as {@link click} does.
   */
  mouseDown(x?: number, y?: number, opts?: InputOptions & { context?: false }): Promise<void>;
  mouseDown(
    x: number | undefined,
    y: number | undefined,
    opts: InputOptions & { context: true },
  ): Promise<InputContext>;
  mouseDown(x?: number, y?: number, opts?: InputOptions): Promise<InputContext | undefined>;
  async mouseDown(x?: number, y?: number, opts: InputOptions = {}): Promise<unknown> {
    return this.#acted(opts, () => P.buttonBody('left_mouse_down', x, y));
  }

  /** Release the left button. Takes `context` as {@link click} does. */
  mouseUp(x?: number, y?: number, opts?: InputOptions & { context?: false }): Promise<void>;
  mouseUp(
    x: number | undefined,
    y: number | undefined,
    opts: InputOptions & { context: true },
  ): Promise<InputContext>;
  mouseUp(x?: number, y?: number, opts?: InputOptions): Promise<InputContext | undefined>;
  async mouseUp(x?: number, y?: number, opts: InputOptions = {}): Promise<unknown> {
    return this.#acted(opts, () => P.buttonBody('left_mouse_up', x, y));
  }

  /**
   * Scroll the wheel, first moving to `(x, y)` when a point is given.
   *
   * With no coordinate it scrolls whatever is under the pointer.
   *
   * On a macOS computer that is where the API last put the pointer, not where a
   * person has since moved it on the desktop. While the cursor position is not
   * known, as on a new computer, a scroll without a coordinate is refused with
   * a `400` (`code` `'invalid_input'`): give one, or {@link move} first. The
   * refusal comes when the action runs, so a suspended computer has been resumed
   * first.
   *
   * `direction` is up, down, left or right. Horizontal scrolling needs a
   * hypervisor running QEMU 7.1 or newer; an older one refuses it by name rather
   * than scrolling the wrong way. Takes `context` as {@link click} does.
   */
  scroll(x?: number, y?: number, opts?: ScrollOptions & { context?: false }): Promise<void>;
  scroll(
    x: number | undefined,
    y: number | undefined,
    opts: ScrollOptions & { context: true },
  ): Promise<InputContext>;
  scroll(x?: number, y?: number, opts?: ScrollOptions): Promise<InputContext | undefined>;
  async scroll(x?: number, y?: number, opts: ScrollOptions = {}): Promise<unknown> {
    // The mirror of the misbinding `requireModifiers` catches, and this method
    // is the one place it lands. `click(100, 200, ['shift'])` is correct, so
    // `scroll(100, 200, ['shift'])` is the natural thing to write next — and
    // here `modifiers` is a NAMED option inside the third parameter, so the
    // array binds to `opts`, `opts.modifiers` is undefined, and the scroll
    // happened with nothing held down (OPL-4215).
    if (Array.isArray(opts)) {
      throw new ValidationError(
        'scroll() takes its modifiers as an option, not a positional — ' +
          "scroll(x, y, { modifiers: ['shift'] })",
      );
    }
    const { direction = 'down', amount = 3, modifiers } = opts;
    return this.#acted(opts, () => P.scrollBody({ direction, amount, x, y, modifiers }));
  }

  /**
   * Type text as keystrokes: 1 to 400 characters per call.
   *
   * Plain ASCII is typed as US-layout key events, about 12 ms a character. Text
   * with anything else in it is typed whole, in order, by a guest helper — its
   * ASCII at the same key positions and every other character by GTK Unicode
   * composition — which works in supported Chromium GTK3 and Xfce Terminal
   * configurations on Linux X11 and is REFUSED elsewhere (Firefox, GTK4,
   * Windows, Wayland, macOS) rather than typed partially. Tab and LF are keys,
   * CRLF is
   * one Return; bare CR and other control characters are refused. Unsupported
   * text is refused before anything is typed.
   *
   * The answer says which {@link TypeResult.mechanism} was used. It confirms
   * DISPATCH, not that the application accepted the text: check the target.
   * A failure part-way can leave partial text, so inspect before retrying —
   * this SDK never replays it. For fast insertion of long text use
   * {@link paste}, except on a macOS computer, which refuses it: split ASCII
   * text over several calls there.
   *
   * Text that is not all ASCII is sent with a request deadline of at least 110
   * seconds, whatever the client's default: the platform gives the guest helper
   * 75 seconds and its proxy 95.
   *
   * `{ context: true }` adds the desktop just after the typing, as
   * {@link TypeResult.context} — see {@link click}.
   */
  type(
    text: string,
    opts: InputOptions & { context: true },
  ): Promise<TypeResult & { context: InputContext }>;
  type(text: string, opts?: InputOptions): Promise<TypeResult>;
  async type(text: string, opts: InputOptions = {}): Promise<TypeResult> {
    const context = P.flag(opts?.context, 'context');
    const body = P.typeBody(text);
    const ascii = ![...text].some((ch) => ch.charCodeAt(0) > 0x7f);
    const data = await this.#input(
      body,
      opts,
      ascii ? undefined : UNICODE_TYPE_TIMEOUT_MS,
      context ? CONTEXT_QUERY : undefined,
    );
    const result = toTypeResult(data);
    return context ? { ...result, context: this.#context(data) } : result;
  }

  /**
   * Put `text` on the desktop clipboard and press Ctrl+V (or, with
   * `shortcut: 'ctrl+shift+v'`, the shortcut a terminal needs). Up to 8192
   * bytes of UTF-8 at once — the fast way to insert text, any script included.
   *
   * It REPLACES the clipboard and leaves it replaced. A successful answer means
   * the clipboard write and the shortcut were delivered, not that the
   * application inserted the text: check the target, and wait for it to consume
   * the paste before changing the clipboard again. Needs what
   * {@link setClipboard} needs: on Linux, the desktop's clipboard tool in the
   * image; on Windows, a signed-in desktop session. A macOS computer always
   * refuses it, with a 422 whose {@link APIError.reason} is
   * `unsupported_on_macos`, and nothing is sent: use {@link type} there, which
   * takes ASCII only and at most 400 characters a call. An interrupted paste
   * can have side effects — inspect before retrying, and do not fall back to
   * typing automatically. Takes `context` as {@link click} does.
   */
  paste(text: string, opts?: PasteOptions & { context?: false }): Promise<void>;
  paste(text: string, opts: PasteOptions & { context: true }): Promise<InputContext>;
  paste(text: string, opts?: PasteOptions): Promise<InputContext | undefined>;
  async paste(text: string, opts: PasteOptions = {}): Promise<unknown> {
    return this.#acted(opts, () => P.pasteBody(text, opts.shortcut));
  }

  /**
   * Carry out 1 to 32 OpenAI computer actions as one request, in order.
   *
   * `actions` are OpenAI's own action objects — `click`, `double_click`,
   * `move`, `drag`, `scroll`, `keypress`, `type`, `wait` and `screenshot`, in
   * OpenAI's spelling — so a Responses API `computer_call`'s `actions` can be
   * passed as they came:
   *
   * ```ts
   * const done = await c.inputBatch(call.actions);
   * console.log(`${done.completed} actions`);
   * ```
   *
   * The whole batch is checked first, here and then by the platform, before a
   * suspended computer is woken or anything is sent, and runs on one input lane
   * so no other API input interleaves. `screenshot` is a marker answered with
   * `ok` (except on macOS, below): read the picture with {@link screenshot}
   * afterwards. `{ context: true }` adds the desktop after the batch, as
   * {@link type} does.
   *
   * **Acting and looking in one call.** `{ screenshot: true }` answers with the
   * screen after the batch as `result.screenshot` — a fresh capture taken
   * 700 ms after the last action, as {@link ScreenshotInfo} — so a loop that
   * acts and then looks makes one request instead of two:
   *
   * ```ts
   * const done = await c.inputBatch(call.actions, { screenshot: { settleMs: 500, scale: 0.5 } });
   * const png = done.screenshot?.bytes; // or done.screenshotError
   * ```
   *
   * Give an object to shape it as {@link screenshot} does — `width`, `scale`,
   * `format`, `quality` — and `settleMs` (0 to 5000) to change the wait. A
   * batch that stops part-way carries its picture too, on
   * {@link InputBatchError}`.result.screenshot`. When the picture cannot be
   * taken the batch is still answered, with `screenshotError` saying why. It
   * costs the account's rate limit what the batch and a screenshot cost apart.
   * On a macOS computer only the full-size PNG is available: a shape is
   * refused with a {@link ConflictError} before anything runs.
   *
   * Remove `screenshot` actions before sending to a macOS computer: one stops
   * the batch there with an {@link InputBatchError} after the actions before it
   * ran. A `wait_for` check, a `back` or `forward` button, or text that is not
   * ASCII refuses the whole batch there.
   *
   * Coordinates are numbers, as OpenAI sends them, and only checked to be
   * finite here. On a Linux or Windows computer the platform drops a fraction
   * toward zero — `x: 100.7` clicks at 100 — and moves a point outside the
   * screen to its edge, where the single-action methods ({@link click} and the
   * rest) refuse a non-integer with a {@link ValidationError}. Round them
   * yourself if you want nearest-pixel.
   *
   * On a macOS computer, round and bound them first. A fraction in `x`, `y`,
   * `scroll_x` or `scroll_y` refuses the whole batch there with a 400 before
   * anything runs (only the points of a `drag` path have it dropped). A point
   * outside the screen is not moved to the edge: it stops the batch with an
   * {@link InputBatchError} when that action runs, after the actions before it
   * ran.
   *
   * A batch may also hold checks, which are not OpenAI's:
   * `{ type: 'wait_for', until: 'screen_stable' }` waits up to `timeout_ms`
   * (default 10000, at most 30000, `0` checks once) for a condition, and stops
   * the batch there when it does not hold. `until` is `screen_changed` (the
   * screen, or `region`, differs from just before the previous action),
   * `screen_stable` (unchanged for `stable_ms`, 100 to 10000, default 500) or
   * `window_title` (the focused window's title contains `contains`, 1 to 256
   * bytes, ignoring case; Linux computers). A batch's check timeouts and
   * one-second waits together are at most 60 seconds. A passed check's result
   * carries `waitedMs`. A check that is not met is an {@link InputBatchError}
   * with status 400, whose `result.error` names the condition: unlike most
   * 400s it is not final, so take a fresh screenshot and decide.
   *
   * A batch REFUSED before any action ran — a malformed one, a computer that is
   * not running, the input lane busy — throws the ordinary error for its status,
   * and nothing happened. The exception is a 503 (`UnavailableError`): the
   * platform also answers 503, in that same ordinary shape, when the batch was
   * sent and its answer was lost, so a 503 may mean the batch ran, in whole or
   * in part. Never resend it blindly; look at a fresh screenshot first.
   * {@link isTransient} answers false for it. An error whose answer cannot be read as that refusal
   * (an empty or cut-off body, a proxy's page) cannot show that nothing ran,
   * and {@link isTransient} answers false for it whatever its class. A batch that STOPPED PART-WAY throws
   * {@link InputBatchError}: `result.completed` actions ran, and the one at
   * `result.failedIndex` may have partly applied. **Never send the same batch
   * again automatically** — that repeats what already ran. Look at a fresh
   * screenshot first; {@link isTransient} answers false for it.
   *
   * Sent with a request deadline of at least 108 seconds, whatever the client's
   * default: the platform's proxy allows the batch 93.
   */
  inputBatch(
    actions: readonly P.InputBatchAction[],
    opts: InputBatchOptions & { context: true },
  ): Promise<InputBatchResult & { context: InputContext }>;
  inputBatch(
    actions: readonly P.InputBatchAction[],
    opts?: InputBatchOptions,
  ): Promise<InputBatchResult>;
  async inputBatch(
    actions: readonly P.InputBatchAction[],
    opts: InputBatchOptions = {},
  ): Promise<InputBatchResult> {
    const context = P.flag(opts?.context, 'context');
    const shot = batchScreenshotQuery(opts?.screenshot);
    const query =
      context || shot ? { ...(context ? CONTEXT_QUERY : {}), ...(shot ?? {}) } : undefined;
    const body = P.inputBatchBody(actions);
    const path = P.computerAction(this.id, 'input');
    const where = `POST ${path}`;
    let data: unknown;
    try {
      data = await this.#t.json('POST', path, {
        body,
        // The settle and the capture come on top of the batch's own allowance.
        minTimeoutMs: INPUT_BATCH_TIMEOUT_MS + (shot ? INPUT_BATCH_SCREENSHOT_EXTRA_MS : 0),
        query,
        signal: opts.signal,
      });
    } catch (err) {
      if (!(err instanceof APIError)) throw err;
      if (!batchAnswer(err.body)) {
        // A refusal the platform answered in its ordinary shape ran nothing,
        // and keeps everything the status table gives it. One whose body is
        // missing, cut off or not the platform's cannot show that, and a
        // batch may have run part of the way behind it: never worth sending
        // again blind, whatever its class would otherwise say.
        throw refusedBeforeDispatch(err.body) ? err : markReplayUnsafe(err);
      }
      // Execution began: the answer is the batch as far as it went, under the
      // status of what stopped it. Not the status's own class, which for a 409
      // or a 503 would call sending it again worth trying.
      throw new InputBatchError(
        err.message,
        err.status,
        err.body,
        toInputBatchResult(err.body, where),
        {
          requestId: err.requestId,
          allow: err.allow,
          wwwAuthenticate: err.wwwAuthenticate,
          method: err.method,
        },
      );
    }
    const result = toInputBatchResult(data, where, context);
    // A success status with a stopped batch contradicts the platform's own
    // contract; reported the same way, so a returned result always ran in full.
    if (!result.ok || result.completed !== body.length) {
      throw new InputBatchError(
        result.error ?? `the batch stopped after ${result.completed} of ${body.length} actions`,
        200,
        data,
        { ...result, ok: false },
        { method: 'POST' },
      );
    }
    return result;
  }

  /**
   * Press a chord, e.g. `key('ctrl', 'c')` or `key('Return')`.
   *
   * Both this SDK's names and X11 keysyms are accepted, so the spellings a
   * computer-use model produces — `Page_Down`, `BackSpace`, `period` — work
   * without translation. An unknown key raises and names itself rather than
   * being silently dropped from the chord.
   *
   * The array form takes options, `context` among them as {@link click} takes
   * it: `key(['ctrl', 'l'], { context: true })`.
   */
  key(keys: readonly string[], opts?: InputOptions & { context?: false }): Promise<void>;
  key(keys: readonly string[], opts: InputOptions & { context: true }): Promise<InputContext>;
  key(keys: readonly string[], opts?: InputOptions): Promise<InputContext | undefined>;
  key(...keys: string[]): Promise<void>;
  async key(
    first: string | readonly string[] | undefined,
    ...rest: (string | InputOptions | undefined)[]
  ): Promise<unknown> {
    // An array first is the form that can carry options — every other input
    // method takes a CallOptions, and this one could not, so a chord was the
    // one keystroke in this SDK that no signal could cancel. The rest-args
    // spelling stays exactly as it was, because it is the one in every example.
    const spread = typeof first === 'string';
    // A trailing options object in the rest-args spelling. TypeScript's
    // overloads reject it, but JavaScript reaches here — and every other input
    // method takes CallOptions last, so it is the natural thing to write. It
    // used to be JSON-serialised INTO `keys` as a third keystroke while the
    // signal it carried was dropped: not the chord that was asked for, and not
    // cancellable either. Refused rather than peeled, because the array form is
    // the documented spelling that carries options and quietly accepting a
    // second one is how two spellings drift apart.
    if (spread && rest.some((r) => r !== undefined && typeof r !== 'string')) {
      throw new ValidationError(
        'key(...) takes key names as separate strings; to pass CallOptions use the array form — ' +
          "key(['ctrl', 'c'], { signal })",
      );
    }
    const keys = first == null ? [] : spread ? [first, ...(rest as string[])] : [...first];
    // A HOLE in the chord, which the check above deliberately let through and
    // should not have. `JSON.stringify` turns an `undefined` array entry into
    // `null`, so `key('ctrl', undefined, 'c')` reached the platform as
    // `keys: ['ctrl', null, 'c']` — a chord with a keystroke nobody named, sent
    // rather than refused. Exactly the "JavaScript reaches here" case the
    // comment above is about: `key('ctrl', map.get('copy'))` is how one
    // arrives, and a caller who wrote that meant a two-key chord.
    //
    // Checked on the RESOLVED chord rather than on `rest`, because the hole is
    // the same hole in either spelling and the guard was gated on `spread`:
    // `key(['ctrl', undefined, 'c'])` is the array form of the very call this
    // refuses, and it went on the wire (OPL-4215).
    if (keys.some((k) => k === undefined)) {
      throw new ValidationError(
        'key(...) takes a key name in every position; one of them was undefined, which reaches ' +
          'the platform as a null keystroke rather than as the chord you asked for',
      );
    }
    return this.#acted(spread ? {} : ((rest[0] as InputOptions) ?? {}), () => P.keyBody(keys));
  }

  /**
   * Hold a chord down for `seconds`, then release it.
   *
   * For the keys that mean something while held rather than when tapped — an
   * arrow key that repeats, a modifier that changes what a UI shows. Takes
   * `context` as {@link click} does, read after the chord is released.
   *
   * `seconds` must be above 0 and at most 30, or at most 10 on a macOS
   * computer. More than 30 throws a {@link ValidationError} before anything is
   * sent; between 10 and 30 on a macOS computer is refused by the platform with
   * a 400, and no key is pressed. Call it again for longer: the keys are
   * released between calls.
   */
  holdKey(
    keys: readonly string[],
    seconds: number,
    opts?: InputOptions & { context?: false },
  ): Promise<void>;
  holdKey(
    keys: readonly string[],
    seconds: number,
    opts: InputOptions & { context: true },
  ): Promise<InputContext>;
  holdKey(
    keys: readonly string[],
    seconds: number,
    opts?: InputOptions,
  ): Promise<InputContext | undefined>;
  async holdKey(
    keys: readonly string[],
    seconds: number,
    opts: InputOptions = {},
  ): Promise<unknown> {
    return this.#acted(opts, () => P.holdKeyBody(keys, seconds), (seconds + 30) * 1_000);
  }

  /**
   * Pause, inside the platform, without holding this computer's monitor.
   *
   * Sleeping locally does the same thing for a script. This exists because a
   * computer-use model emits `wait` as an action, and because it does not block
   * the screenshot polls of anything else watching the desktop. Capped at 30
   * seconds by the platform. Takes `context` as {@link click} does, read when
   * the pause ends — the way to see what a slow action has opened by then.
   */
  wait(seconds: number, opts?: InputOptions & { context?: false }): Promise<void>;
  wait(seconds: number, opts: InputOptions & { context: true }): Promise<InputContext>;
  wait(seconds: number, opts?: InputOptions): Promise<InputContext | undefined>;
  async wait(seconds: number, opts: InputOptions = {}): Promise<unknown> {
    return this.#acted(opts, () => P.waitBody(seconds), (seconds + 30) * 1_000);
  }

  /**
   * Where the pointer is, or `undefined` if nothing has placed it yet.
   *
   * This is where the *platform* last put the pointer. The virtual pointing
   * device accepts coordinates and reports none back, so there is nothing to
   * read from the guest: after a fresh boot, before anything has moved it, the
   * honest answer is that nobody knows — hence `undefined` rather than a
   * confident `(0, 0)`.
   */
  async cursorPosition(opts: CallOptions = {}): Promise<Point | undefined> {
    const res = await this.#input(P.cursorBody(), opts);
    // `known` is checked rather than assumed because the coordinates are still
    // present and still zero when it is false, which is indistinguishable from
    // the corner of the screen — the exact wrong answer to give a caller about
    // to move relative to it. TRUE only, for that same reason: a flag nobody
    // could read is not somebody saying where the pointer is (OPL-3850).
    if (!said(res.known)) return undefined;
    // And a `known` of true with a coordinate missing or unusable is the same
    // as unknown. `num`'s fallback answers 0 for a null, an empty string or an
    // object, which is that corner of the screen again — arrived at through the
    // other field, past the check written to prevent it (Codex review,
    // OPL-3850). Truncated the way the Python SDK's `int()` truncates, so one
    // payload cannot read two ways across the two clients.
    const x = count(res.x);
    const y = count(res.y);
    if (x === undefined || y === undefined) return undefined;
    return { x: Math.trunc(x), y: Math.trunc(y) };
  }

  // --- the guest ------------------------------------------------------

  /**
   * Run a shell command inside the guest.
   *
   * Uses the guest's native shell — bash on Linux, cmd.exe on Windows, zsh on
   * macOS. A non-zero exit is returned, not thrown; check {@link ExecResult.ok}.
   *
   * {@link ExecResult.stdout} and {@link ExecResult.stderr} are `Uint8Array` —
   * what the command actually wrote — with {@link ExecResult.stdoutText} and
   * {@link ExecResult.stderrText} beside them for the ordinary case of reading a
   * line of text back.
   *
   * By default the command runs in the system context: as `root` on Linux, with
   * no display attached. Pass `desktop: true` to run it in the logged-in desktop
   * session instead — as the desktop user, with `DISPLAY`, `HOME` and
   * `XAUTHORITY` set — which is what anything with a window needs. On macOS a
   * command always runs as the desktop user, `desktop: true` is refused, and
   * stdout and stderr are each cut at 4 MiB.
   *
   * A GUI program does not exit on its own, so launch it detached or the call
   * blocks until `timeoutS` kills it. Or call {@link open} and let the SDK write
   * that line.
   *
   * On Linux, for anything slower than a few seconds, use
   * {@link execBackground} rather than a longer timeout: a command that outlives
   * `timeoutS` keeps running inside the guest, and its output is then
   * unreachable. Windows and macOS computers have no background commands: give
   * the command a `timeoutS` that covers it there.
   *
   * Foreground `timeoutS` must be an integer from 1 through 600. A foreground
   * exec sends nothing until the command ends or `timeoutS` runs out, so a proxy
   * on your side, or your runtime (Node's built-in fetch waits 300 seconds for
   * response headers), may give up first. The command keeps running, and the
   * next call may raise {@link ConflictError} while it does.
   *
   * `env` adds variables for this command, and is the right way to hand a build
   * a token — the alternative is interpolating it into `command`, where the
   * guest's shell history and process list can both read it. On Linux it goes
   * on top of the guest's profile rather than replacing it: the command runs
   * through `bash -lc`, so `PATH` and the rest survive. On Windows the
   * variables are added to the guest agent's own environment, so `PATH`,
   * `SystemRoot` and the rest are still there. A name that matches an existing
   * variable replaces it whatever its case (`Path` replaces `PATH`). Passing
   * any `env` sends a Windows command through Windows PowerShell, which adds
   * several seconds, typically 4 to 10, compared with a command that has no
   * `env`. The values never travel on a command line, but a command that
   * expands one into another program's arguments (`%TOKEN%`) puts it on that
   * program's command line, so prefer a program that reads a secret from its
   * environment.
   *
   * On Linux and Windows computers `command` is at most 65536 bytes (64 KiB),
   * the same for {@link execBackground}; a longer one is a `ValidationError`
   * (400) naming the limit, answered before a suspended computer is resumed.
   * The guest's shell is handed the command together with the names of the
   * `env` entries, so a command near the limit with very long `env` names can
   * be refused the same way. On Windows the command runs through `cmd.exe`,
   * whose own limit of 8191 characters per command line (including any `cwd`
   * prefix) applies first: a longer Windows command passes the platform's
   * check and fails in the guest.
   *
   * A Windows command must also be a single line, since `cmd.exe` runs one
   * command line: a line break with more text after it is refused with a 400 (an
   * {@link APIError}) before a suspended computer is resumed, and nothing runs.
   * Join commands with `&` or `&&`, or upload a batch file and run it. Line
   * breaks at the end are ignored. A Linux command may span several lines.
   */
  async exec(
    command: string,
    opts: {
      timeoutS?: number;
      retainOutput?: boolean | RetainOutputOptions;
      desktop?: boolean;
      cwd?: string;
      env?: Readonly<Record<string, string>>;
    } & CallOptions = {},
  ): Promise<ExecResult> {
    const { timeoutS = 30, desktop, cwd, env } = opts;
    const path = P.computerAction(this.id, 'exec');
    // The guest was just granted timeoutS to finish, so the HTTP request has to
    // outlive that. Under the fixed client deadline alone, any timeoutS past it
    // was guaranteed to be aborted client-side while the command ran on in the
    // guest with its output unreachable.
    //
    // Validate the server's foreground limit before deriving the HTTP deadline.
    const retained = syncRetentionBody(opts.retainOutput);
    const body = {
      ...P.execBody({ command, timeoutS, desktop, cwd, env }),
      ...(retained === undefined ? {} : { retain_output: retained }),
    };
    let responseStatus = 0;
    let retainedUnavailable = false;
    let retainedReason: string | undefined;
    const minTimeoutMs = (timeoutS + 30) * 1_000;
    const data = await this.#t.json<Record<string, unknown>>(
      'POST',
      path,
      {
        body,
        minTimeoutMs,
        signal: opts.signal,
      },
      (status, headers) => {
        responseStatus = status;
        retainedUnavailable = retainedOutputUnavailable(headers);
        retainedReason = retainedOutputReason(headers);
      },
    );
    // Checked rather than defaulted to `{}`. A 204 or an empty body decodes to
    // `undefined` here, and the decoder refuses that too — but it can only name
    // the FIELD it could not read. This names the ROUTE, which is what says
    // where to look; `clipboard()` and `agentOnce()` refuse a non-record for
    // the same reason (OPL-4215).
    if (!P.isRecord(data)) {
      throw new MandalaError(`expected an exec result from POST ${path}`);
    }
    const result = toExecResult(data);
    const resultId = responseStatus === 200 ? synchronousResultId(data) : undefined;
    if (resultId !== undefined) result.resultId = resultId;
    if (retainedUnavailable) {
      result.retainedOutput = 'unavailable';
      if (retainedReason !== undefined) result.retainedOutputReason = retainedReason;
    }
    return result;
  }

  /**
   * Start a command and return a handle instead of waiting (OPL-3584).
   *
   * For builds, installs, test suites and servers. Strictly better than
   * backgrounding with `&`, which throws away the exit code and the output.
   * Read what it prints with {@link execPoll}, stop it with {@link execKill}.
   *
   * A running background command keeps the computer awake for its FIRST HOUR
   * only. After that, a computer kept awake only by background commands takes
   * one of the plan's never-suspend slots (explicitly pinned computers take
   * them first); with none free it is suspended once its idle window passes,
   * like any other. The command is not killed, but it makes no progress while
   * the computer is suspended. For a job longer than an hour, pin the computer
   * with `idleSuspendMin: 0`, within your plan.
   *
   * Linux only: a Windows computer refuses it with a 400 (reason `unsupported`)
   * and a macOS computer with a 409 (reason `unsupported_on_macos`), before a
   * suspended computer is resumed, and neither clears on retry. Use {@link exec}
   * with a longer `timeoutS` there.
   *
   * The command has the same 64 KiB limit as {@link exec}.
   */
  async execBackground(
    command: string,
    opts: {
      desktop?: boolean;
      cwd?: string;
      env?: Readonly<Record<string, string>>;
    } & CallOptions = {},
  ): Promise<BackgroundExec> {
    const path = P.computerAction(this.id, 'exec');
    const data = await this.#t.json<Record<string, unknown>>('POST', path, {
      body: P.execBody({
        command,
        background: true,
        desktop: opts.desktop,
        cwd: opts.cwd,
        env: opts.env,
      }),
      signal: opts.signal,
    });
    // Checked rather than defaulted to `{}`. A 204 or an empty body decodes to
    // `undefined` here, and `toBackgroundExec({})` throws "expected a
    // background command's pid, got null" — correct refusal of a fabricated
    // success, but it does not name the route the way `exec()` was fixed to
    // (OPL-4215).
    if (!P.isRecord(data)) {
      throw new MandalaError(`expected a background command from POST ${path}`);
    }
    return toBackgroundExec(data);
  }

  /**
   * What a backgrounded command has printed since the last poll, and whether it
   * has finished.
   *
   * The output is a **cursor, not a buffer**: each poll gives you only the new
   * bytes, so two readers on one pid split the output between them rather than
   * each seeing all of it. When {@link BackgroundExec.more} is set there is
   * further output waiting — poll again straight away.
   *
   * Those bytes are bytes: the platform cuts a poll at 1 MiB on a byte offset,
   * so a chunk can begin or end mid-rune. Write {@link BackgroundExec.stdout}
   * straight to a stream, or join the chunks and decode once —
   * {@link BackgroundExec.stdoutText} decodes each chunk on its own, which is
   * right for a line of output and lossy across a cut.
   */
  async execPoll(pid: number, opts: CallOptions = {}): Promise<BackgroundExec> {
    const path = P.execHandle(this.id, pid);
    const data = await this.#t.json<Record<string, unknown>>('GET', path, {
      signal: opts.signal,
    });
    if (!P.isRecord(data)) {
      throw new MandalaError(`expected a background command from GET ${path}`);
    }
    return toBackgroundExec(data);
  }

  /**
   * Kill a backgrounded command and everything it started.
   *
   * Answers with its final state, including whatever it printed that you had not
   * read.
   */
  async execKill(pid: number, opts: CallOptions = {}): Promise<BackgroundExec> {
    const path = P.execHandle(this.id, pid);
    const data = await this.#t.json<Record<string, unknown>>('DELETE', path, {
      signal: opts.signal,
    });
    if (!P.isRecord(data)) {
      throw new MandalaError(`expected a background command from DELETE ${path}`);
    }
    return toBackgroundExec(data);
  }

  /**
   * Last observed state by stable identity. Does not resume, wait, or read guest output.
   *
   * A command already running when the service on the computer's host
   * restarted answers with `outputUnavailable` set, and for a few seconds after
   * the restart a `ConflictError` with `reason: 'contention'`, which
   * {@link isTransient} calls worth retrying. A `ConflictError` with no
   * `reason` is final.
   */
  async execution(executionId: string, opts: CallOptions = {}): Promise<ExecutionMetadata> {
    const computerId = this.id;
    const path = P.execution(computerId, executionId);
    const signal = opts.signal;
    signal?.throwIfAborted();
    const data = await this.#t.json('GET', path, { signal });
    signal?.throwIfAborted();
    return toExecutionMetadata(data, computerId, executionId);
  }

  /**
   * One independent byte read from volatile guest files. Both positions are required.
   * A false more flag is current EOF, not completion. Diagnostics repeat separately.
   * One request by default; opt-in safe GET retries can repeat the same read.
   * No resume, PID fallback, or command replay occurs, including on unavailable output.
   * Output lost to a restart of the service on the computer's host throws a final
   * `ConflictError` with `code: 'output_unavailable'`; no retry changes it.
   * Guest I/O makes this unsuitable for passive history views; output is not retained.
   */
  async executionOutput(
    executionId: string,
    opts: ExecutionOutputOptions,
  ): Promise<ExecutionOutput> {
    const path = P.executionOutput(this.id, executionId);
    const query = P.executionOutputQuery(opts);
    const signal = opts.signal;
    signal?.throwIfAborted();
    const data = await this.#t.json('GET', path, { query, signal });
    signal?.throwIfAborted();
    return toExecutionOutput(data, executionId, query);
  }

  /** Explicit guest-output capture. A lost response leaves publication unconfirmed; never retries. */
  async retainExecutionOutput(
    executionId: string,
    opts: RetainOutputOptions & CallOptions = {},
  ): Promise<BackgroundResult> {
    const computerId = this.id;
    const path = P.retainedOutput(computerId, executionId);
    const body = captureBody(opts);
    const signal = opts.signal;
    signal?.throwIfAborted();
    const data = await this.#t.boundedJson('POST', path, {
      body,
      signal,
      minTimeoutMs: 90000,
      maxBytes: RESULT_MANIFEST_BYTES,
      expectedStatus: 201,
    });
    signal?.throwIfAborted();
    return toRetainedResult(data, computerId, undefined, executionId) as BackgroundResult;
  }

  /** Immutable retained metadata, including synchronous prefixes. Does not query the guest. */
  async result(resultId: string, opts: CallOptions = {}): Promise<RetainedResult> {
    const computerId = this.id;
    const path = P.result(computerId, resultId);
    opts.signal?.throwIfAborted();
    const data = await this.#t.boundedJson('GET', path, {
      signal: opts.signal,
      maxBytes: RESULT_MANIFEST_BYTES,
    });
    opts.signal?.throwIfAborted();
    return toRetainedResult(data, computerId, resultId);
  }

  /** One independent raw byte page. EOF is this retained prefix's end, not command completion. */
  async resultOutput(resultId: string, opts: ResultOutputOptions): Promise<ResultOutput> {
    const path = P.resultOutput(this.id, resultId);
    const query = resultOutputQuery(opts);
    opts.signal?.throwIfAborted();
    const data = await this.#t.boundedBytes('GET', path, {
      query,
      signal: opts.signal,
      maxBytes: query.limit ?? 65536,
    });
    opts.signal?.throwIfAborted();
    return toResultOutput(data, resultId, query);
  }

  /**
   * This computer's published, unexpired retained results, oldest first, with
   * how full the computer's and the account's retained quotas are. Complete in
   * one answer. Captures in progress, captures and publishes that failed, and
   * deleted objects awaiting cleanup are not listed, but are charged in
   * `usage`.
   *
   * What to read when an exec's `retainedOutputReason` says a quota is full:
   * that clears when objects expire or are deleted, with {@link deleteResult}
   * and {@link deleteArtifact}. Just after a delete, or after a failed capture
   * or publish, wait a few seconds for cleanup and send the capture or publish
   * again before deleting more. A workspace-scoped credential lists only what
   * was recorded in its workspace.
   */
  async results(opts: CallOptions = {}): Promise<RetainedResultListing> {
    const data = await this.#t.json('GET', P.results(this.id), { signal: opts.signal });
    return toRetainedResultListing(data);
  }

  /** Delete one retained result. A repeated 404 remains unavailable. */
  async deleteResult(resultId: string, opts: CallOptions = {}): Promise<void> {
    const path = P.result(this.id, resultId);
    await this.#t.boundedJson('DELETE', path, {
      signal: opts.signal,
      maxBytes: 0,
      expectedStatus: 204,
    });
    opts.signal?.throwIfAborted();
  }

  /** Publish exactly the caller's nominated path, size and hash. No automatic guest preflight. */
  async publishArtifact(path: string, opts: PublishArtifactOptions): Promise<Artifact> {
    const computerId = this.id;
    const endpoint = P.artifacts(computerId);
    const body = artifactBody(path, opts);
    opts.signal?.throwIfAborted();
    const data = await this.#t.boundedJson('POST', endpoint, {
      body,
      signal: opts.signal,
      minTimeoutMs: 90000,
      maxBytes: ARTIFACT_MANIFEST_BYTES,
      expectedStatus: 201,
    });
    opts.signal?.throwIfAborted();
    return toArtifact(data, computerId, undefined, body);
  }

  /** Read immutable artifact metadata. The execution association records caller selection only. */
  async artifact(artifactId: string, opts: CallOptions = {}): Promise<Artifact> {
    const computerId = this.id;
    const path = P.artifact(computerId, artifactId);
    const data = await this.#t.boundedJson('GET', path, {
      signal: opts.signal,
      maxBytes: ARTIFACT_MANIFEST_BYTES,
    });
    opts.signal?.throwIfAborted();
    return toArtifact(data, computerId, artifactId);
  }

  /** Full, SHA-256-verified bytes: metadata then one fixed download, default cap 8 MiB, maximum 64 MiB. */
  async downloadArtifact(
    artifactId: string,
    opts: DownloadArtifactOptions = {},
  ): Promise<Uint8Array> {
    const computerId = this.id;
    const path = P.artifact(computerId, artifactId);
    const downloadPath = P.artifactDownload(computerId, artifactId);
    const cap = artifactDownloadCap(opts);
    const subtle = artifactCrypto();
    const signal = opts.signal;
    signal?.throwIfAborted();
    const data = await this.#t.boundedJson('GET', path, {
      signal,
      maxBytes: ARTIFACT_MANIFEST_BYTES,
    });
    signal?.throwIfAborted();
    const manifest = toArtifact(data, computerId, artifactId);
    if (manifest.size > cap)
      throw new ValidationError('artifact size exceeds the download maxBytes cap');
    const content = await this.#t.boundedBytes('GET', downloadPath, {
      signal,
      minTimeoutMs: 90000,
      maxBytes: manifest.size,
    });
    return verifyArtifact(content.bytes, manifest, subtle, signal);
  }

  /**
   * This computer's published, unexpired artifacts, oldest first, with how full
   * the computer's and the account's retained quotas are: the same quotas
   * {@link results} reports. Complete in one answer.
   */
  async artifacts(opts: CallOptions = {}): Promise<ArtifactListing> {
    const data = await this.#t.json('GET', P.artifacts(this.id), { signal: opts.signal });
    return toArtifactListing(data);
  }

  /** Delete one artifact without a preflight. A repeated 404 remains unavailable. */
  async deleteArtifact(artifactId: string, opts: CallOptions = {}): Promise<void> {
    const path = P.artifact(this.id, artifactId);
    await this.#t.boundedJson('DELETE', path, {
      signal: opts.signal,
      maxBytes: 0,
      expectedStatus: 204,
    });
    opts.signal?.throwIfAborted();
  }

  /**
   * Open a URL in the guest's browser, on the screen.
   *
   * ```ts
   * await c.open('https://example.com');
   * ```
   *
   * Sugar over {@link exec} with `desktop: true`: it picks the browser from
   * what the image has installed — `firefox-esr`, then `firefox`, then
   * `chromium` — quotes the URL, and detaches the launch so the call returns in
   * well under a second instead of blocking until `timeoutS`.
   *
   * Throws {@link MandalaError} when the launch command does not exit zero,
   * which is what an image with none of those three browsers answers: nothing
   * was opened, and the error says so rather than a result that reads as
   * success.
   *
   * The result describes the *launch*, not the page — a zero exit means the shell
   * started the browser, not that the URL resolved. On a cold browser the window
   * has taken as long as ten seconds to draw, so screenshot until the screen
   * changes rather than concluding from one frame that nothing launched.
   *
   * Linux only, and the refusal is the platform's rather than this SDK's. A
   * desktop session on a Windows guest is refused before the computer is asked
   * whether it is running (platform OPL-4208), carrying `reason: "unsupported"`
   * — which {@link APIError.reason} reads as settled, so a retry loop stops on
   * it rather than starting the computer and asking again.
   *
   * There is deliberately no OS check here. This SDK held one until OPL-4202,
   * for the single reason that the platform used to answer `not running` first
   * and refuse Windows several steps later, which sent a caller with a stopped
   * Windows computer round a loop with no exit. Ordering that refusal correctly
   * upstream retired the guard: the platform knows what the guest runs, and this
   * object knows only what its last payload said, so a computer whose `os` never
   * arrived would have been refused here for a command it could have run.
   */
  async open(url: string, opts: { timeoutS?: number } & CallOptions = {}): Promise<ExecResult> {
    const res = await this.exec(P.openUrlCommand(url), {
      timeoutS: opts.timeoutS ?? 30,
      desktop: true,
      signal: opts.signal,
    });
    // The launch is detached only after the browser has been found, so a
    // non-zero exit here is a launch that did not happen — most often an image
    // with no browser the command knows. Returned, it read as an open that
    // worked.
    if (!res.ok) {
      const said = res.stderrText.trim();
      throw new MandalaError(
        `could not open a browser on ${this.id}: ` +
          (said || (res.timedOut ? 'the launch timed out' : `the launch exited ${res.exitCode}`)),
      );
    }
    return res;
  }

  // --- files ----------------------------------------------------------

  /**
   * Read one file out of the guest, as bytes.
   *
   * `path` is absolute, inside the guest — there is no shell and no working
   * directory behind this, so a relative path is refused before the request is
   * made. Works while the computer is running or suspended (a transfer resumes a
   * suspended computer, like any other use).
   *
   * `timeoutMs` extends the client's per-request deadline for this one
   * transfer — a large file can legitimately outlive the default 60 seconds,
   * and the exec docs send large output through this very path. Pass `0` to
   * disable the deadline for this transfer; a caller `signal` still cancels it.
   * The platform still cuts off a download at ten minutes, or after 60 seconds
   * of not being read; on a slow link use {@link readFileChunks} with a smaller
   * `chunkBytes`.
   */
  async readFile(
    path: string,
    opts: { timeoutMs?: number; noWake?: boolean } & CallOptions = {},
  ): Promise<Uint8Array> {
    return (await this.#readFileRequest(path, opts)).bytes;
  }

  /**
   * {@link readFile}, decoded as UTF-8.
   *
   * Strictly: bytes that are not valid UTF-8 throw a {@link MandalaError}
   * rather than being replaced, so a text read never hands back something
   * other than the file. Use {@link readFile} for the raw bytes of a file that
   * may not be text. The Python SDK's `read_text_file` replaces invalid bytes
   * with U+FFFD instead.
   */
  async readTextFile(
    path: string,
    opts: { timeoutMs?: number; noWake?: boolean } & CallOptions = {},
  ): Promise<string> {
    const bytes = await this.readFile(path, opts);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (cause) {
      throw new MandalaError(`${path} is not valid UTF-8`, { cause });
    }
  }

  /** The one request behind every read on this route. */
  async #readFileRequest(
    path: string,
    opts: { offset?: number; length?: number; timeoutMs?: number; noWake?: boolean } & CallOptions,
  ): Promise<Bytes> {
    const headers = P.rangeHeaders(opts.offset, opts.length);
    const query = P.filesQuery(path, opts.noWake);
    try {
      return await this.#t.bytes('GET', P.computerAction(this.id, 'files'), {
        query,
        headers,
        noTimeout: opts.timeoutMs === 0,
        minTimeoutMs: opts.timeoutMs,
        signal: opts.signal,
      });
    } catch (err) {
      // Here rather than on readFile, which was the only method that had it —
      // readFilePart with no window is the same whole-file read and earned the
      // same refusal with none of the help. And only where no window was asked
      // for: the platform applies the ceiling to the file when there is no
      // range and to the WINDOW when there is, so a ranged request cannot earn
      // a 413 at all. Which makes the rewrite unambiguous rather than a guess —
      // wherever it fires, paging really is the answer.
      const refusal = opts.noWake === true ? notRunningRefusal(err) : err;
      throw headers ? refusal : pointPastTheCeiling(refusal);
    }
  }

  /**
   * One window of a file, with where it starts and how much file there is.
   *
   * ```ts
   * const head = await c.readFilePart('/var/log/app.log', { length: 64 * 1024 });
   * const tail = await c.readFilePart('/var/log/app.log', { offset: -4096 });
   * console.log(`${head.bytes.length} of ${head.total} bytes`);
   * ```
   *
   * `offset` is where to start and `length` how much to ask for; a **negative**
   * offset is the tail — the last `-offset` bytes — and takes no length. With
   * neither, this is {@link readFile} with the answer's metadata attached.
   *
   * **You can get fewer bytes than you asked for.** A window larger than one
   * request moves is trimmed rather than refused, since the ceiling is not
   * knowable before you ask — so {@link FileChunk.offset} and the length of
   * what came back, not the numbers you passed, are where the next window
   * starts. {@link readFileChunks} is that loop, already written.
   *
   * A file whose length the guest cannot report — a `/proc` entry — has no byte
   * positions to name, so the range is ignored and the whole thing arrives with
   * `partial: false` and `seekable: false`.
   */
  async readFilePart(
    path: string,
    opts: {
      offset?: number;
      length?: number;
      timeoutMs?: number;
      noWake?: boolean;
    } & CallOptions = {},
  ): Promise<FileChunk> {
    return toFileChunk(await this.#readFileRequest(path, opts), path);
  }

  /**
   * A file of any size, in as many requests as it takes.
   *
   * ```ts
   * const out = await open('./build.tar', 'w');
   * for await (const chunk of c.readFileChunks('/home/user/build.tar')) {
   *   await out.write(chunk.bytes);
   * }
   * await out.close();
   * ```
   *
   * This is what `Range` exists for. One request moves a bounded number of
   * bytes across the guest agent — 64 MiB today, and not a number to hard-code
   * — so a 2 GB build output is something to page through rather than something
   * {@link readFile} refuses with a {@link TooLargeError}. Chunks arrive in
   * order and end to end, so writing each one where the last finished
   * reconstructs the file; nothing is buffered but the chunk in hand.
   *
   * `offset` and `length` narrow it to part of the file, spelled as on
   * {@link readFilePart} — a negative offset is the tail, which is paged from
   * its true start so the chunks still arrive in order. `chunkBytes` caps how
   * much any one request asks for, for a caller who wants to hold less than the
   * platform is willing to send; left out, each request asks for the rest and
   * takes whatever the ceiling allows.
   *
   * An empty file yields nothing. A file no range can be served out of yields
   * once, with `partial: false`.
   */
  async *readFileChunks(
    path: string,
    opts: {
      offset?: number;
      length?: number;
      chunkBytes?: number;
      timeoutMs?: number;
      noWake?: boolean;
    } & CallOptions = {},
  ): AsyncGenerator<FileChunk> {
    const { chunkBytes } = opts;
    if (chunkBytes !== undefined && (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1)) {
      throw new ValidationError(`chunkBytes must be at least one byte (got ${chunkBytes})`);
    }
    // Judged against the spelling the caller used, before the tail below turns
    // it into something else. A `{ offset: -100, length: 10 }` is a range no
    // header can express and has to be refused as one — resolved first it would
    // instead become a silently ignored length, and a fractional offset would
    // be reported against a number the caller never passed.
    P.rangeHeader(opts.offset, opts.length);
    const each = { timeoutMs: opts.timeoutMs, noWake: opts.noWake, signal: opts.signal };
    let offset = opts.offset ?? 0;
    let remaining = opts.length;
    let total: number | undefined;

    if (offset < 0) {
      // A tail, resolved to where it starts before anything is paged.
      //
      // The alternative — asking for `bytes=-N` and paging on from there —
      // cannot work: a tail longer than one request moves is trimmed at its
      // NEAR end, so the first answer would be the LAST chunk of the file and
      // everything after it would arrive backwards. One byte is enough to learn
      // the length, and from there this is an ordinary forward read whose start
      // is the tail's own start. That is not the mistake the trimming rule
      // warns about: the offset is derived from the file's real length rather
      // than assumed, so the window still ends where the file does.
      const wanted = -offset;
      const probe = await this.readFilePart(path, { offset: -1, ...each }).catch((err: unknown) => {
        // An empty file has no last byte, so the probe is refused with a
        // total of zero rather than answered with nothing.
        if (err instanceof RangeNotSatisfiableError && err.total === 0) return undefined;
        throw err;
      });
      if (!probe) return;
      if (!probe.partial) {
        // No range could be served out of this file, so the probe brought all
        // of it. There is nothing left to page towards.
        yield probe;
        return;
      }
      // A probe that WAS a window and named no total is the forward loop's
      // failure met one request earlier, and it has to be answered the same
      // way. Yielded and returned — which is what this did — it hands back the
      // file's last byte as though it were the tail that was asked for: a
      // one-byte `mandala scp` that reports success.
      if (probe.total === undefined) throw noTotal(path);
      total = probe.total;
      offset = Math.max(0, total - wanted);
      remaining = total - offset;
    }

    // `first` is "nothing is known about this file yet", not "this is request
    // number one" — and after a tail probe something is. The probe only falls
    // through to here having been served a 206 with a total, so ranges are
    // proven to work on this path and the loop opens at an offset derived from
    // that total. Entering with `first` set anyway hands both of the escapes
    // below to a file that has forfeited them: a whole-file answer is taken as
    // the honest unmeasurable-file case and yielded, which for a tail read is
    // the file's FIRST bytes returned as its last, and a 416 with a total of
    // zero ends the read as an empty file rather than as one truncated out from
    // under it. The platform can serve either — a guest file re-created between
    // two requests is measurable for one and not the next, and a Range on a file
    // whose length cannot be determined up front is ignored and answered 200 —
    // so this is not a shape only a broken origin can produce.
    for (let first = total === undefined; ; first = false) {
      const length =
        remaining === undefined
          ? chunkBytes
          : chunkBytes === undefined
            ? remaining
            : Math.min(remaining, chunkBytes);
      const chunk = await this.readFilePart(path, { offset, length, ...each }).catch(
        (err: unknown) => {
          // An empty file refuses every range, since there is no byte for one
          // to name. Nothing to yield, and not a failure to report — but only
          // on the first request: further along it would mean the file shrank
          // under the read, which is worth surfacing rather than reading as an
          // ordinary end.
          if (first && err instanceof RangeNotSatisfiableError && err.total === 0) return undefined;
          throw err;
        },
      );
      if (!chunk) return;
      if (!chunk.partial) {
        // The range was ignored and the whole file came instead. Honest as the
        // first answer — an unmeasurable file — and a contradiction as any
        // later one, where these would be the file's first bytes handed back in
        // the middle of a read that is already past them.
        //
        // Offset zero is neither, and it is why the forfeit is spelled as a
        // position rather than as `!first`: a tail wider than the file resolves
        // to a window that starts at byte zero and runs to the end, so the
        // whole file IS the answer that was asked for and yielding it hands
        // back nothing the caller did not want. Only once the loop has moved
        // past byte zero does a whole-file answer put the file's first bytes
        // somewhere they cannot belong.
        if (!first && offset > 0) {
          throw new MandalaError(
            `asked ${path} for bytes from ${offset} and was answered with the whole file; ` +
              'a paging read cannot go on from that',
          );
        }
        // Taking it as the answer is not taking it unmeasured. Where a total is
        // already known — the tail probe measured this file to work out where
        // byte zero of the window was — the whole file is only that window
        // while it is still the same file, and a guest file re-created larger
        // between the probe and this request comes back as a 200 carrying every
        // byte of the new one: more than the caller's `length`, and starting
        // before the tail that was resolved against the old size. Both bounds
        // every partial answer gets below are affordable here, and both are
        // conditioned on having measured something, because a plain read that
        // never did has neither number and keeps its documented behaviour of
        // yielding once with `partial: false`.
        if (total !== undefined) {
          if (length !== undefined && chunk.bytes.length > length) {
            throw new MandalaError(
              `asked ${path} for ${length} bytes from ${offset} and was answered with the whole ` +
                `file, ${chunk.bytes.length} bytes; a paging read cannot hand back more than it ` +
                'asked for',
            );
          }
          if (chunk.total !== undefined && chunk.total < total)
            throw shrank(path, total, chunk.total);
        }
        yield chunk;
        return;
      }
      if (chunk.offset !== offset) {
        throw new MandalaError(
          `asked ${path} for bytes from ${offset} and was answered from ${chunk.offset}; ` +
            'a paging read cannot go on from an answer that is not where it asked',
        );
      }
      // A window wider than the one asked for. Not something the platform can
      // do — it clamps to the request and then to its own ceiling — but a
      // caller who bounded the read with `length` bounded it, and quietly
      // handing back more than that is not a smaller wrong than handing back
      // less. toFileChunk has already made the body and the header agree, so
      // this is the request's own bound rather than a second check of theirs.
      if (length !== undefined && chunk.bytes.length > length) {
        throw new MandalaError(
          `asked ${path} for ${length} bytes from ${offset} and was answered with ` +
            `${chunk.bytes.length}; a paging read cannot hand back more than it asked for`,
        );
      }
      if (chunk.total === undefined) throw noTotal(path);
      // Growing is followed and shrinking is not, as in the Python client's
      // download. Bytes appended to a file leave the ones already read where
      // they were, so paging on to the new end is still one file. A file that
      // got shorter was rewritten or truncated, and finishing would splice two
      // files together at whatever offset the change landed on.
      if (total !== undefined && chunk.total < total) throw shrank(path, total, chunk.total);
      total = chunk.total;
      yield chunk;
      // Unreachable for a real answer: a Content-Range names at least one byte,
      // and toFileChunk refuses a 206 whose body does not fill the window it
      // names. Kept as the one thing standing between a future change there and
      // an unbounded request loop against the platform, which is the worst way
      // any of this could fail.
      if (chunk.bytes.length === 0) return;
      offset += chunk.bytes.length;
      if (remaining !== undefined) {
        remaining -= chunk.bytes.length;
        if (remaining <= 0) return;
      }
      if (offset >= total) return;
    }
  }

  /**
   * Write `data` to one file inside the guest, creating it if needed.
   *
   * A string is written as UTF-8. A `ReadableStream` is sent as the request
   * body so a large local file does not have to live as one Buffer first;
   * pass `contentLength` when you know it so the platform sees the size. It is
   * a stream's option: against a `Uint8Array` or a string the length is already
   * known here, and one that disagrees with it is refused rather than sent.
   * The path rules are {@link readFile}'s. The bytes land exactly as given —
   * this is how a credential reaches a guest `.env` without echoing it through
   * a shell command line.
   *
   * `timeoutMs` extends the client's per-request deadline for this one
   * transfer, as on {@link readFile}; `0` disables it. The platform still cuts
   * off an upload that takes over about five minutes or stalls for 60 seconds;
   * on a slow link to a Linux computer use {@link uploadFile}.
   *
   * `overwrite: false` makes the write create-only: the file is written only if
   * nothing is at `path` yet. When something is, the platform refuses with
   * {@link FileExistsError} (a 409 whose `reason` is `exists`) and this request
   * writes nothing — the file already there is untouched. If an earlier
   * attempt's outcome was unknown (its response was lost), that file may be the
   * one it wrote: read it and compare before choosing another path or
   * overwriting. A 409 that carries no usable reason (a body that could not be
   * read, or JSON without a string `reason`) is raised as
   * {@link CreateOnlyConflictError}, with `reason` undefined and a message
   * saying the reason is unknown: final, and not a claim that the path is
   * taken. The default, `true`, replaces
   * whatever is at `path` directly: an existing file is truncated as the body
   * starts, and a failed or cut-off write leaves only the bytes that arrived.
   * Use `overwrite: false` or {@link uploadFile} when a partial file must never
   * appear there. Linux computers only: a
   * Windows computer refuses `overwrite: false` with a 400. A host that cannot
   * do create-only yet refuses it with a 409 whose `reason` is `unsupported`,
   * and one whose support could not be confirmed with a 503; in both cases
   * nothing was sent to the guest.
   *
   * @returns how many bytes the platform says it wrote, or `undefined` if it
   * did not say. Not defaulted to what was sent: that would turn "it did not
   * say" into the affirmative claim that everything landed, which is the one
   * thing a caller checks this number to find out. Same reasoning as
   * {@link delete}'s undefined snapshot count.
   */
  async writeFile(
    path: string,
    data: Uint8Array | string | ReadableStream<Uint8Array>,
    opts: {
      timeoutMs?: number;
      contentLength?: number;
      overwrite?: boolean;
      noWake?: boolean;
    } & CallOptions = {},
  ): Promise<number | undefined> {
    // Checked, not coerced: a JavaScript caller passing the string "false"
    // would otherwise read as truthy and replace the very file they asked to
    // keep.
    if (opts.overwrite !== undefined && typeof opts.overwrite !== 'boolean') {
      throw new ValidationError(`overwrite must be true or false (got ${String(opts.overwrite)})`);
    }
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
    // Validated before the header is formed: String(NaN) is "NaN", and Node
    // fetch then rejects the request as a connection failure rather than a
    // caller mistake. A custom fetch would send the malformed header.
    let headers: Record<string, string> | undefined;
    if (opts.contentLength != null) {
      if (!Number.isSafeInteger(opts.contentLength) || opts.contentLength < 0) {
        throw new ValidationError(
          `contentLength must be a non-negative whole number of bytes no larger than ${Number.MAX_SAFE_INTEGER} (got ${opts.contentLength})`,
        );
      }
      // A body already in hand has a length, and it is not a second opinion —
      // it is the number. Sending a different one is not a header disagreeing
      // with a header: undici frames the request with the CALLER's value, so
      // under-declaring hands the platform a prefix of the body and leaves the
      // rest of it desynchronising the connection (measured: the origin reads 5
      // of 20 bytes and the request ends in a 408), while over-declaring is
      // refused locally as a bare `TypeError: fetch failed`. Neither reaches the
      // caller as the mistake they made. The under-declared half is the one
      // that costs data rather than clarity: the platform streams this route
      // and carries the declared length through to the guest write, so exactly
      // that many bytes are written and answered 200 with a matching count —
      // the declaration and the body agree, and a truncated guest file is
      // reported as a complete write.
      //
      // A body whose size cannot be read off it is the only one the option is
      // for, and it is the only one that keeps the header unchecked. That set
      // is `bodyByteLength`'s, shared with the transport so the body this
      // client declines to measure is exactly the body it marks half-duplex —
      // the two questions are one and answering them separately gets one of
      // them wrong. Not `.length`, which an `ArrayBuffer` and a `Blob` do not
      // have even though undici sends both with a size it counts itself: read
      // off `.length` they would be waved through, and a caller who passed
      // `contentLength: 5` for twenty bytes gets five of them written and a 200
      // saying five, which is the truncation this check exists to stop.
      const sending = bodyByteLength(bytes);
      if (sending !== undefined && opts.contentLength !== sending) {
        throw new ValidationError(
          `contentLength is ${opts.contentLength} but the data is ${sending} bytes: ` +
            'the length is only worth passing for a ReadableStream, whose size cannot be read ' +
            'off the body',
        );
      }
      headers = { 'Content-Length': String(opts.contentLength) };
    }
    const res = await this.#t
      .json<{ bytes?: number } | undefined>('PUT', P.computerAction(this.id, 'files'), {
        // Sent only to ask for create-only. Absent means replace, which is what
        // every platform version does, so the default request is byte for byte
        // the one this method always sent.
        query:
          opts.overwrite === false
            ? { ...P.filesQuery(path, opts.noWake), overwrite: 'false' }
            : P.filesQuery(path, opts.noWake),
        raw: bytes,
        headers,
        noTimeout: opts.timeoutMs === 0,
        minTimeoutMs: opts.timeoutMs,
        signal: opts.signal,
      })
      .catch((err: unknown) => {
        // `unavailable` under noWake is the computer not running, whatever else
        // was asked. Otherwise create-only first: for a 409 with no word at all
        // its class claims less (a reason unknown) than the not-running one,
        // which is the honest answer when both were asked.
        if (opts.noWake === true && err instanceof ConflictError && err.reason === 'unavailable') {
          throw notRunningRefusal(err);
        }
        if (opts.overwrite === false) throw createOnlyRefusal(err);
        throw opts.noWake === true ? notRunningRefusal(err) : err;
      });
    return count(res?.bytes);
  }

  /** Linux resumable upload, one raw chunk (at most 8 MiB) of a file up to 2 GiB.
   * Keep path, uploadId, size, overwrite and source contents unchanged. Read status
   * after an error; the server may have accepted part or all of the chunk.
   *
   * Send one chunk at a time per computer. While another chunk for the same
   * computer is in flight, or this account already has two in flight on the
   * computer's host (or one, while only the host's last upload buffer, kept for
   * other accounts, is free), the chunk is a {@link RateLimitError} (429,
   * `retryAfterMs` 5000) and nothing was staged: wait, read
   * {@link fileUpload} status and resend from its offset. This method does not
   * wait itself; {@link uploadFile} does.
   *
   * A 409 without a reason is an offset or metadata conflict with the staged
   * upload, whatever `overwrite` was sent: read {@link fileUpload} and resend
   * from its offset, or cancel and use a new uploadId. Only reason `exists`
   * ({@link FileExistsError}) says the path is taken.
   */
  async writeFileChunk(
    path: string,
    data: Uint8Array,
    opts: {
      uploadId: string;
      offset: number;
      size: number;
      overwrite?: boolean;
      noWake?: boolean;
    } & CallOptions,
  ): Promise<FileUpload> {
    const query = P.uploadQuery(path, opts.uploadId, opts.noWake);
    if (
      !(data instanceof Uint8Array) ||
      data.byteLength > 8 * 1024 * 1024 ||
      !Number.isSafeInteger(opts.size) ||
      opts.size < 0 ||
      opts.size > 2147483648 ||
      !Number.isSafeInteger(opts.offset) ||
      opts.offset < 0 ||
      opts.offset > opts.size ||
      data.byteLength > opts.size - opts.offset ||
      (data.byteLength === 0 && opts.offset !== opts.size)
    )
      throw new ValidationError(
        'Invalid upload chunk, offset or size (8 MiB per chunk, 2 GiB per file).',
      );
    if (opts.overwrite !== undefined && typeof opts.overwrite !== 'boolean')
      throw new ValidationError('overwrite must be boolean');
    const result = await this.#t
      .json<unknown>('PUT', P.computerAction(this.id, 'files/uploads'), {
        query: {
          ...query,
          offset: opts.offset,
          size: opts.size,
          overwrite: String(opts.overwrite ?? true),
        },
        raw: data,
        signal: opts.signal,
        minTimeoutMs: 300_000,
      })
      .catch((error: unknown) => {
        // Uploads also use reasonless 409 for an offset/metadata conflict,
        // create-only or not, and its message says how to go on: it is thrown
        // as it came, never as createOnlyRefusal's "final". Only an explicit
        // unavailable reason proves a no-wake refusal.
        if (error instanceof ConflictError) {
          if (opts.noWake && error.reason === 'unavailable') throw notRunningRefusal(error);
          const said = P.isRecord(error.body) ? error.body.error : undefined;
          if (!error.reason && !(typeof said === 'string' && said.trim())) {
            error.message =
              'the upload chunk was refused as a conflict: its offset or metadata may disagree ' +
              'with what is staged; read fileUpload() and resend from its offset, or cancel and ' +
              'use a new uploadId';
          }
        }
        throw error;
      });
    const progress = parseFileUpload(result, path, opts.uploadId);
    if (
      progress.size !== opts.size ||
      progress.offset !== opts.offset + data.byteLength ||
      progress.complete !== (progress.offset === opts.size)
    )
      throw new UploadProgressError(
        'Upload progress does not confirm this chunk; read upload status before retrying.',
      );
    return progress;
  }

  /** Read the actual staged offset, including completion after a lost response. */
  async fileUpload(
    path: string,
    uploadId: string,
    opts: { noWake?: boolean } & CallOptions = {},
  ): Promise<FileUpload> {
    const result = await this.#t
      .json<unknown>('GET', P.computerAction(this.id, 'files/uploads'), {
        query: P.uploadQuery(path, uploadId, opts.noWake),
        signal: opts.signal,
        minTimeoutMs: 300_000,
      })
      .catch((error: unknown) => {
        // Uploads also use reasonless 409 for an offset/metadata conflict.
        // Only an explicit unavailable reason proves a no-wake refusal.
        if (opts.noWake && error instanceof ConflictError && error.reason === 'unavailable')
          throw notRunningRefusal(error);
        throw error;
      });
    return parseFileUpload(result, path, uploadId);
  }

  /** Remove staging and its receipt; never deletes the published destination. */
  async cancelFileUpload(
    path: string,
    uploadId: string,
    opts: { noWake?: boolean } & CallOptions = {},
  ): Promise<void> {
    await this.#t
      .json('DELETE', P.computerAction(this.id, 'files/uploads'), {
        query: P.uploadQuery(path, uploadId, opts.noWake),
        signal: opts.signal,
        minTimeoutMs: 300_000,
      })
      .catch((error: unknown) => {
        // Uploads also use reasonless 409 for an offset/metadata conflict.
        // Only an explicit unavailable reason proves a no-wake refusal.
        if (opts.noWake && error instanceof ConflictError && error.reason === 'unavailable')
          throw notRunningRefusal(error);
        throw error;
      });
  }

  /** Upload a random-access source in bounded chunks. Supply a previous uploadId
   * to resume; keep the source unchanged. Successful uploads retain a receipt
   * until cancelFileUpload is called. No whole-file buffering or blind retries.
   *
   * The chunk size is fixed at 4 MiB and is not configurable. Each request body
   * must arrive within two minutes, with no 60-second idle gap, so on a link
   * slower than about 34 KiB/s call {@link writeFileChunk} yourself with smaller
   * chunks under the same uploadId.
   *
   * Uploads running side by side are throttled: at most one chunk per computer,
   * and two per account on one host (one while only the host's last upload
   * buffer is free, which is kept for other accounts), may be in flight. A
   * chunk past that is refused with a 429 (Retry-After 5 seconds) before
   * anything is staged, so two uploads to one computer, or several to
   * computers on one host, take turns. This method waits that out: it sleeps
   * as asked (at most 30 seconds a time), reads the upload's status and goes
   * on from the offset it reports. A chunk refused with a 503
   * ({@link UnavailableError}) with no reason or reason `contention` was also
   * refused before anything was staged — the host's upload buffers were all in
   * use by other uploads, or its guest agent could not take the write just
   * then — and is waited out the same way (the Retry-After when one is sent,
   * five seconds otherwise). The same reasonless 503 also answers a chunk
   * whose reply was lost, so the status read decides where to go on from; a
   * 404 there before any chunk was acknowledged means nothing was staged and
   * the upload starts at offset 0. A chunk refused with a 409
   * {@link ConflictError} whose reason is `contention` (the computer was
   * suspended as the chunk arrived) staged nothing either; it is waited out the
   * same way, and the status read that follows resumes the computer. A 409
   * with no reason or any other reason still ends the upload at once. A status
   * read refused the same way (a 429, that
   * 503, or a {@link ConflictError} with reason `contention` while the other
   * upload's chunk is being written) is waited out too. Twelve such refusals
   * in a row, chunk or status, with no chunk accepted between them end the
   * upload with that error, carrying the uploadId to resume with. `signal`
   * cancels a wait.
   */
  async uploadFile(
    path: string,
    source: UploadSource,
    opts: {
      uploadId?: string;
      overwrite?: boolean;
      noWake?: boolean;
    } & CallOptions = {},
  ): Promise<FileUpload> {
    const uploadId = opts.uploadId ?? crypto.randomUUID().replaceAll('-', '');
    P.uploadQuery(path, uploadId, opts.noWake);
    if (!Number.isSafeInteger(source.size) || source.size < 0 || source.size > 2147483648)
      throw new ValidationError('File size must be between 0 and 2 GiB.');
    try {
      let progress: FileUpload | undefined;
      if (opts.uploadId) {
        progress = await this.fileUpload(path, uploadId, opts);
      }
      if (progress && progress.size !== source.size)
        throw new ValidationError(
          'Source size differs from the staged upload. Use the unchanged source or a new upload ID.',
        );
      if (progress?.complete) return progress;
      let offset = progress?.offset ?? 0;
      // Refusals in a row with no chunk accepted between them; see
      // UPLOAD_BUSY_WAITS.
      let busy = 0;
      for (;;) {
        const length = Math.min(4 * 1024 * 1024, source.size - offset);
        const data = length === 0 ? new Uint8Array() : await source.read(offset, length);
        if (!(data instanceof Uint8Array) || data.byteLength !== length)
          throw new ValidationError(
            'Source returned a short or oversized chunk; keep the source unchanged.',
          );
        try {
          progress = await this.writeFileChunk(path, data, {
            ...opts,
            uploadId,
            offset,
            size: source.size,
          });
        } catch (error) {
          // A 429 on a chunk is refused before anything is staged: another
          // chunk for this computer, or this account's share of the host's
          // upload buffers, is still in flight. Wait as asked, then resume from
          // the offset the platform reports, which is what it says to do.
          // A 503 with no reason or `contention` is refused before anything is
          // staged as well: the host's upload buffers are all in use by other
          // uploads, or its guest-agent reply pool refused the write before
          // sending it. The platform says to do the same: pause, read status
          // and resend from its offset.
          // A 409 whose reason is `contention` means the computer was suspended
          // as the chunk arrived and nothing was staged. The status read below
          // resumes it, and the upload goes on from the offset it reports.
          const suspended = error instanceof ConflictError && error.reason === 'contention';
          if (
            !(error instanceof RateLimitError || uploadBusy(error) || suspended) ||
            busy >= UPLOAD_BUSY_WAITS
          )
            throw error;
          busy++;
          await sleep(
            Math.min(
              (error as RateLimitError | ConflictError | UnavailableError).retryAfterMs ??
                UPLOAD_BUSY_DEFAULT_MS,
              UPLOAD_BUSY_MAX_MS,
            ),
            opts.signal,
          );
          // Before any chunk of this upload has been acknowledged, a 429 is
          // the one refusal known to have staged nothing, so offset 0 is still
          // where it starts. A reasonless 503 is not: the same shape answers a
          // request whose reply was lost, and that first chunk may have been
          // staged or even completed the file, so read status as for any
          // later chunk. A 404 status then means nothing was staged under
          // this uploadId and the upload starts over at offset 0. The 409
          // `contention` also staged nothing, but still reads status, because
          // that read is what resumes the suspended computer.
          const unacknowledged = progress === undefined;
          if (unacknowledged && error instanceof RateLimitError) continue;
          // The status read can itself be refused while the other upload's
          // chunk is being written: a 429, a 409 whose reason is `contention`
          // (the computer's guest agent is busy), or the same busy 503 as a
          // chunk. Wait those out from the same budget; any other status error
          // ends the upload.
          for (;;) {
            try {
              progress = await this.fileUpload(path, uploadId, opts);
              break;
            } catch (statusError) {
              if (unacknowledged && statusError instanceof NotFoundError) {
                progress = undefined;
                break;
              }
              const transient =
                statusError instanceof RateLimitError ||
                (statusError instanceof ConflictError && statusError.reason === 'contention') ||
                uploadBusy(statusError);
              if (!transient || busy >= UPLOAD_BUSY_WAITS) throw statusError;
              busy++;
              await sleep(
                Math.min(
                  (statusError as RateLimitError | ConflictError | UnavailableError).retryAfterMs ??
                    UPLOAD_BUSY_DEFAULT_MS,
                  UPLOAD_BUSY_MAX_MS,
                ),
                opts.signal,
              );
            }
          }
          if (progress === undefined) {
            offset = 0;
            continue;
          }
          if (progress.size !== source.size)
            throw new ValidationError(
              'Source size differs from the staged upload. Use the unchanged source or a new upload ID.',
            );
          if (progress.complete) return progress;
          offset = progress.offset;
          continue;
        }
        busy = 0;
        offset = progress.offset;
        if (progress.complete) return progress;
      }
    } catch (error) {
      // Preserve cancellation identity, validation types and the SDK's typed
      // API/transport refusals. Retain the ID for cleanup/reconciliation.
      const failure = opts.signal?.aborted ? opts.signal.reason : error;
      if (failure instanceof Error && Object.isExtensible(failure)) {
        try {
          // One AbortController can cancel several uploads with the same Error.
          // Keep every recovery handle instead of overwriting the previous one.
          const prior = failure as Error & { uploadId?: string; uploadIds?: string[] };
          const ids = [
            ...new Set([
              ...(Array.isArray(prior.uploadIds)
                ? prior.uploadIds.filter((id) => typeof id === 'string')
                : []),
              ...(typeof prior.uploadId === 'string' ? [prior.uploadId] : []),
              uploadId,
            ]),
          ];
          Object.assign(failure, {
            uploadId: typeof prior.uploadId === 'string' ? prior.uploadId : uploadId,
            uploadIds: ids,
          });
        } catch {
          /* Preserve unusual immutable error properties. */
        }
      }
      if (opts.signal?.aborted) throw failure;
      if (
        (error instanceof MandalaError && !(error instanceof UploadProgressError)) ||
        error instanceof ValidationError
      )
        throw error;
      throw new UploadInterruptedError(uploadId, error);
    }
  }

  // --- snapshots ------------------------------------------------------

  /**
   * Capture a snapshot of this computer, and wait for it.
   *
   * On Linux and Windows, works while it is running. A macOS computer must be
   * stopped first, with no saved session, and only its disk is captured:
   * otherwise this throws {@link ConflictError} with code `not_stopped` and no
   * `reason` (the message says whether to stop it or try again in a moment),
   * `memory: true` is refused with a 422, and a `name` over 64 characters with a
   * 400. Stopping a suspended Mac discards its saved session; to keep what was
   * open, {@link start} it, save your work, then {@link stop} it.
   *
   * `memory: true` also captures live RAM and device state, so a restore or
   * fork resumes exactly where it was instead of booting
   * — the computer must be running for that, and the capture records the screen
   * resolution and the host's machine type, so it will only load onto a matching
   * one.
   *
   * `name` is worth giving. Snapshots outlive the computers they came from, and
   * an account's listing fills with generated names that say only when each was
   * taken — which is exactly the information a restore does not need. Omitted,
   * the platform generates one.
   *
   * THE REQUEST NO LONGER WAITS FOR THE CAPTURE; this method does. The route
   * answers **202** the moment the capture is accepted, with a placeholder row
   * in state `capturing` carrying the id the snapshot will keep (platform
   * OPL-4562). A capture is minutes and scales with how much has been written to
   * the disk, which is longer than an HTTP request survives. The POST ran on
   * this client's ordinary 60-second budget, which is less than the 119-124s the
   * smallest capture this platform will take was measured at three times over
   * (OPL-4561) — and however wide that budget is, a proxy on the way may give up
   * on one long request (OPL-4563). A capture the client abandons is not
   * cancelled: it finishes,
   * and before this change the caller never learned the id.
   *
   * So this polls `snapshots.list()` for that id and returns when the row stops
   * reading `capturing`. `pending` is where a finished capture lands and is the
   * point the snapshot can be restored, cloned or deleted; it is not waited for
   * BY NAME, because replication to backup storage can carry a small snapshot
   * on to `durable` between two polls and a loop watching for the literal string
   * would never match.
   *
   * RETURNING IS THE SNAPSHOT BEING USABLE, NOT THE COMPUTER BEING FREE. The
   * capture's claim on the COMPUTER is released only after the push to backup
   * storage — the step that makes the row `durable` — so a second capture of
   * this computer, and a {@link delete} that purges snapshots, are still
   * {@link ConflictError} until that finishes. Restoring, cloning and deleting
   * the snapshot itself work from `pending`.
   *
   * `wait: false` returns the placeholder instead, for a caller who would rather
   * hold the id and poll on their own schedule:
   *
   * ```ts
   * const held = await c.snapshot({ name: 'before-upgrade', wait: false });
   * held.capturing; // true — and held.id is already the final id
   * ```
   *
   * EVERY REFUSAL IS STILL SYNCHRONOUS and still carries the status it always
   * did: 404 for no such computer, {@link ConflictError} for a capture already
   * running or a disk still being copied, a plan limit for an allowance that
   * will not stretch, {@link ConflictError} (409, reason `unavailable`, which
   * is final: start the computer first) for a memory snapshot of a computer
   * that is not running. A 202 means the capture started.
   *
   * And a 503 (`UnavailableError`) while another manual capture on the account
   * is being admitted, or when admission could not be confirmed — in which case
   * the capture MAY have started. Manual captures on one account are admitted
   * one at a time, so issue them sequentially. After an `UnavailableError`,
   * list snapshots and look for a `capturing` row for this computer before
   * retrying.
   *
   * Throws {@link MandalaError} if the capture FAILS. There is no response left
   * to carry that news by then, so the platform drops the `capturing` row and
   * stores nothing; the row disappearing is the whole signal, and it is the one
   * thing that tells a failed capture from one still running.
   *
   * Throws {@link TimeoutError} if the capture is still going when the timeout
   * runs out. The capture is not stopped by that, only the waiting is, and the
   * id in the message is the one to poll on. `timeoutMs` and `pollMs` are
   * checked before anything is captured, and whether or not `wait` is going to
   * use them: a number this refuses is a mistake in the CALL, and finding it
   * after a capture has started is finding it too late to be worth anything.
   */
  async snapshot(
    opts: { memory?: boolean; name?: string; wait?: boolean } & WaitOptions & CallOptions = {},
  ): Promise<Snapshot> {
    const { timeoutMs = SNAPSHOT_WAIT_MS, pollMs = SNAPSHOT_POLL_MS, signal } = opts;
    // Both before the POST, and both validated the way `memory` is: a `wait`
    // that is not a boolean is a DIFFERENT CALL from the one the caller wrote,
    // and the one it turns into leaves a capture running with nobody waiting on
    // it. See {@link P.flag}.
    const waitForIt = P.flag(opts.wait, 'wait') ?? true;
    checkWait(timeoutMs, pollMs);
    const path = P.computerAction(this.id, 'snapshots');
    const data = await this.#t.json<Record<string, unknown>>('POST', path, {
      body: P.snapshotBody(opts.memory, opts.name),
      signal,
    });
    // The id check stays AHEAD of both returns, which is where it already was
    // and where it matters more now. The id is the whole content of an accepted
    // capture — it is what a poll matches, and no route answers "the capture you
    // just started" — so a 202 without one is unusable to either caller, and the
    // one who asked not to wait is the worse off: handed something that looks
    // like a handle, cannot be polled, and leaving a snapshot consuming storage and
    // reachable only by guessing which row it is.
    if (!P.isRecord(data) || !data.id) {
      throw new MandalaError(`expected a snapshot from POST ${path}`);
    }
    const accepted = toSnapshot(data);
    // A row carrying a landed state this client can READ is a stored snapshot
    // and there is nothing to wait for — which is what a platform predating
    // OPL-4562 answers, having done the whole capture inside the request, and is
    // the honest reading of any future answer that arrives already landed.
    //
    // Read through {@link acceptedCapture} rather than off `accepted.capturing`,
    // and the two are deliberately not the same test: a state this client cannot
    // classify has to mean "wait" HERE and "landed" in the poll loop. See that
    // function — returning a placeholder unwaited is the whole of the bug this
    // change removes, and an omitted or renamed `state` would reinstate it in
    // silence.
    if (!waitForIt || !acceptedCapture(data)) return accepted;
    return this.#awaitCapture(accepted.id, timeoutMs, pollMs, signal);
  }

  /**
   * Poll the account's snapshots until this capture lands, fails, or runs out.
   *
   * The listing rather than a per-capture route, because there is no per-capture
   * route: `GET /snapshots` is where a capture in flight is visible, and the
   * dashboard's own panel polls exactly this.
   *
   * MATCHED ON THE ID, never on "the newest snapshot of this computer". The 202
   * hands over the id the snapshot will keep, so there is something exact to
   * match — and the guess it replaces is wrong precisely where it matters, since
   * a scheduled capture landing during a long manual one puts a stranger at the
   * front of a listing that has no account-wide ordering to read anything from
   * in any case.
   *
   * The raw `id` and strict equality, for the reason the move wait filters on
   * the raw row: `str()` is a coercion and `String(['snap-1'])` is `'snap-1'`,
   * so a coerced match would let a malformed row stand in for the capture and be
   * returned as the finished snapshot.
   *
   * Not filtered to this computer first. The id is unique across the account, so
   * such a filter could only ever remove the row that was asked for — and a
   * partial listing carries stubs with no `computer_id` at all, which is exactly
   * the shape that would then read as a capture that failed.
   *
   * ASKED WITHOUT `allow_partial`, which is what makes an absent row readable as
   * a failure: a host that did not answer is then a 503 this loop rides out,
   * rather than a short listing reported as a capture that died. The listing can
   * still come back short in the one way the platform cannot prevent — rows this
   * client could not decode — and on such a poll absence says nothing, since any
   * of those rows might have been this one.
   */
  async #awaitCapture(
    snapshotId: string,
    timeoutMs: number,
    pollMs: number,
    signal?: AbortSignal,
  ): Promise<Snapshot> {
    const deadline = Date.now() + timeoutMs;
    let polled = false;
    let delayMs = pollMs;
    // The LAST poll's, both of them, as in `waitForMove`: whether it read the
    // row still capturing, and whether it read a listing that was short and
    // did not carry the row. A poll that failed or was cut short read no
    // listing, so it clears both rather than letting a timeout describe a
    // listing from half an hour ago in the present tense.
    let stillCapturing = false;
    let shortLast = false;
    // Whether the row was EVER read, which the two above cannot say between
    // them: a wait that watched the capture for twenty minutes and then lost
    // the platform has something true to report that "it never appeared" is
    // not, and the two send a reader to different places.
    let everSeen = false;
    // Cumulative, and only for the sentence a timeout that never saw the row
    // ends with. `aborts` is kept apart from `failures` because a poll this
    // wait's own deadline cut short is not a poll the platform failed.
    let reads = 0;
    let failures = 0;
    let aborts = 0;
    for (;;) {
      if (Date.now() >= deadline) {
        throw new TimeoutError(
          captureTimeoutText({
            id: this.id,
            snapshotId,
            timeoutMs,
            stillCapturing,
            shortLast,
            everSeen,
            reads,
            failures,
            aborts,
          }),
        );
      }
      // The sleep comes before every poll but the first, as every other wait
      // here does it: a capture that landed while the caller was doing
      // something else is one round trip from being known to have landed.
      if (polled) await sleepUntilNextPoll(delayMs, deadline, signal);
      polled = true;
      delayMs = pollMs;
      if (Date.now() >= deadline) continue;
      try {
        const { items, incomplete } = await this.#t.listing(P.SNAPSHOTS, {
          signal: deadlineSignal(deadline - Date.now(), signal),
        });
        reads += 1;
        const row = items.find((d) => d.id === snapshotId);
        if (row) {
          const snap = toSnapshot(row);
          stillCapturing = snap.capturing;
          everSeen = true;
          shortLast = false;
          if (!snap.capturing) return snap;
          continue;
        }
        stillCapturing = false;
        // Absence is conclusive AT ONCE on a listing read in full, and the
        // platform is what makes it so. The capture is registered before the
        // 202 is answered, and `GET /v1/snapshots` reports in-flight captures
        // alongside stored rows, exactly once each — so a healthy capture is on
        // every listing from before the 202 until the snapshot itself is, with
        // no window between them. What is left is a row that has LEFT, which on this route
        // means one thing only: the capture failed and nothing was stored.
        // Spending the rest of a half-hour deadline to reach that same sentence
        // with less in it would be its own defect.
        //
        // A FAN-OUT, unlike the single computer-keyed table `waitForMove` fails
        // fast off, and that is what the `incomplete` test below is for rather
        // than an argument against failing fast at all (/code-review, OPL-4568).
        // The captures live in one hypervisor's memory, so a host that did not
        // answer would take this row with it — and the platform turns that
        // answer into a 503 for a caller who did not pass `allow_partial`, which
        // this poll deliberately does not. So a 200 with no shortfall is every
        // host having answered. The remaining shortfall is this client's own
        // undecodable rows, and that is what `incomplete` catches.
        //
        // `incomplete` DOES NOT CATCH ALL OF THEM (OPL-4587). A row whose `id`
        // is not a string is still a record, so it is kept and counted as
        // readable, and the strict match above — which is strict precisely so a
        // coerced `String(['snap-1'])` cannot stand in for this capture — cannot
        // match it either. The row is then missing from a listing this loop
        // believes it read whole, and the verdict below is reached over it: a
        // capture running normally reported as one that FAILED, about which the
        // caller is told there is nothing to find and no storage being held.
        // Both false. See {@link unmatchableRows} — it is the same shortfall,
        // found in the one place `incomplete` cannot look, and it reads the
        // same way.
        if (incomplete === null && unmatchableRows(items, 'id') === 0) {
          throw new MandalaError(captureFailed(this.id, snapshotId));
        }
        shortLast = true;
      } catch (err) {
        if (signal?.aborted) throw err;
        // This wait's own timer firing inside a poll, which is not a failed
        // poll — `aborts` is counted apart for that reason. Both of the last
        // poll's readings still go, because a poll cut short read no listing at
        // all, and a timeout that quotes one from half an hour ago writes it in
        // the present tense. `everSeen` stays: it is a fact about the whole
        // wait rather than about the poll that just ended.
        if (isDeadlineAbort(err)) {
          aborts += 1;
          stillCapturing = false;
          shortLast = false;
          continue;
        }
        if (!isTransientForPoll(err)) throw err;
        stillCapturing = false;
        shortLast = false;
        failures += 1;
        delayMs = retryDelay(pollMs, err);
      }
    }
  }

  /**
   * How many snapshots this computer has, what they weigh, and the fingerprint
   * that names that exact set (OPL-3636).
   *
   * Read this before purging with {@link delete}: the fingerprint is what binds
   * the purge to the snapshots you were shown, so one that arrived after you
   * looked cannot be swept up in it. It cannot be reconstructed from a listing.
   *
   * This is **not** a listing of the snapshots themselves — for that, filter
   * `client.snapshots.list({ computerId })`.
   */
  async holdings(opts: CallOptions = {}): Promise<Holdings> {
    const path = P.computerAction(this.id, 'snapshots');
    const data = await this.#t.json<Record<string, unknown>>('GET', path, { signal: opts.signal });
    if (!P.isRecord(data) || !Object.keys(data).length) {
      throw new MandalaError(`expected snapshot holdings from GET ${path}`);
    }
    return toHoldings(data);
  }

  /**
   * {@link holdings}, under the name the Python SDK's method and the MCP
   * server's tool use, `snapshot_holdings`. The same request and answer.
   */
  async snapshotHoldings(opts: CallOptions = {}): Promise<Holdings> {
    return this.holdings(opts);
  }

  /** The automatic daily snapshot schedule. */
  async schedule(opts: CallOptions = {}): Promise<Schedule> {
    const data = await this.#t.json<Record<string, unknown>>(
      'GET',
      P.computerAction(this.id, 'schedule'),
      { signal: opts.signal },
    );
    // Guarded the way refresh() guards its own payload. An empty body decodes
    // to "disabled, midnight UTC" — a schedule this computer may never have
    // had, and indistinguishable from one it really has — which turns "the
    // platform did not answer" into a reading. clearSchedule below is the one
    // route where an empty body is a real answer, and it says so there.
    if (!P.isRecord(data) || !Object.keys(data).length) {
      throw new MandalaError(
        `expected a schedule from GET ${P.computerAction(this.id, 'schedule')}`,
      );
    }
    return toSchedule(data);
  }

  /**
   * Set the automatic daily snapshot window, in the given IANA timezone.
   *
   * The platform stores the four fields whole, so each of `hour`, `minute`
   * and `tz` left out is taken from the computer's current schedule (the
   * computer is read first), and `setSchedule({ enabled: false })` keeps the
   * chosen time so that `setSchedule({ enabled: true })` restores it. Only a
   * computer with no schedule at all takes the 04:00 UTC defaults. When the
   * computer's host does not answer that read, the call is refused with
   * {@link MandalaError} rather than guessing; give all three to skip it.
   *
   * That read does not refresh this handle, which keeps what it held — a
   * create's {@link startError} included. The schedule the platform stored is
   * written into {@link snapshotSchedule}.
   */
  async setSchedule(
    args: {
      enabled: boolean;
      hour?: number;
      minute?: number;
      tz?: string;
    },
    opts: CallOptions = {},
  ): Promise<Schedule> {
    // Checked before the read, so a bad value costs no request.
    let body = P.scheduleBody(args);
    if (args.hour === undefined || args.minute === undefined || args.tz === undefined) {
      // The computer read, not GET /schedule: that route answers a computer
      // with no schedule as "disabled at 00:00 UTC", the same reading as a real
      // window disabled at midnight UTC. The computer record carries
      // `snapshot_schedule` only when a schedule exists, so it is the one read
      // that tells "none" apart from that window.
      // Read into a local rather than through refresh(): a refresh replaces the
      // whole record, and with it a create's `start_error`, which the waits
      // fail fast on. Only the schedule is wanted here.
      const path = P.computer(this.id);
      const record = P.computerPayload(await this.#t.json('GET', path, { signal: opts.signal }));
      if (!record.id) throw new MandalaError(`expected a computer from GET ${path}`);
      const read = new Computer(this.#t, record);
      const projected = read.snapshotSchedule;
      if (projected === undefined && read.unreachable) {
        // A record the host did not answer lacks the field for that reason
        // alone; defaulting here would move a real window to 04:00 UTC.
        throw new MandalaError(
          `could not read the current schedule of ${this.id}: its host did not answer; give hour, minute and tz`,
        );
      }
      if (projected !== undefined) {
        const current = toSchedule(projected);
        body = P.scheduleBody({
          enabled: args.enabled,
          hour: args.hour ?? current.hour,
          minute: args.minute ?? current.minute,
          tz: args.tz ?? current.tz,
        });
      }
    }
    const data = await this.#t.json<Record<string, unknown>>(
      'PUT',
      P.computerAction(this.id, 'schedule'),
      { body, signal: opts.signal },
    );
    // What was asked for, when the platform acknowledges with no body. It
    // applied this and said so with a 2xx; echoing it beats decoding `{}` into
    // a midnight nobody chose.
    const stored = P.isRecord(data) && Object.keys(data).length ? data : body;
    // So the handle's own reading is not left describing the schedule this
    // call just replaced.
    this.#data.snapshot_schedule = { ...stored };
    return toSchedule(stored);
  }

  /**
   * Remove the schedule, as distinct from disabling it.
   *
   * `setSchedule({ enabled: false })` keeps the chosen time so toggling back on
   * restores it, and keeps the scheduler's bookkeeping with it. Clearing returns
   * the computer to never having had a schedule, and {@link snapshotSchedule}
   * reads `undefined` afterwards.
   */
  async clearSchedule(opts: CallOptions = {}): Promise<Schedule> {
    const data = await this.#t.json<Record<string, unknown>>(
      'DELETE',
      P.computerAction(this.id, 'schedule'),
      { signal: opts.signal },
    );
    // `{}` is a real answer here, and the only route where it is: a cleared
    // schedule has no window, and "disabled" with an hour nobody chose is the
    // closest this type can come to saying so. That licence is for an EMPTY
    // BODY and nothing else — an array or a scalar reached toSchedule, which
    // read enabled/hour/minute/tz off it, got undefined for every one and
    // fabricated the same "disabled, midnight UTC" with the garbage spread into
    // `raw`. So a non-object is dropped for `{}` — the empty body's meaning,
    // not the body's. Its two siblings refuse a shape they cannot read, and are
    // right to: they READ a state, so a body they cannot parse means they do
    // not know it. This one CONFIRMS an operation the DELETE already answered
    // 2xx to, and "there is no schedule now" is true whatever the body said —
    // refusing would fail a working call against a platform that acknowledges
    // with `"cleared"` or `[]`, and learn nothing by it.
    delete this.#data.snapshot_schedule;
    return toSchedule(P.isRecord(data) ? data : {});
  }

  /** Mint a WSS capability for managed Chromium (member role). An explicit
   * sessionPolicy opts into renewable leases; otherwise the ten-minute legacy
   * lifetime applies. Raw connections must renew explicitly.
   * Attach with the returned Bearer token, never the account API key.
   * Expiration closes attached sockets too.
   *
   * One CDP message may be at most 16 MiB in either direction, base64 included,
   * and a connection may have at most 1,024 commands awaiting an answer and 64
   * contexts created with `disposeOnDetach: true`; going past any of these
   * closes the socket without a CDP error.
   *
   * An {@link UnavailableError} (503) with {@link APIError.reason}
   * `contention` and a `retryAfterMs` means the host's guest-agent reply pool
   * was full: no connection was opened and no token issued, so
   * {@link isTransient} answers true for it on this call. Wait the
   * `retryAfterMs`, then send it again. The SDK does not resend it for you.
   */
  async createBrowserConnection(
    opts: CallOptions & { sessionPolicy?: BrowserSessionPolicy } = {},
  ): Promise<BrowserConnection> {
    const path = P.computerAction(this.id, 'browser-connections');
    const requested = opts.sessionPolicy;
    const wire = requested === undefined ? undefined : browserSessionOptions(requested);
    // Bind validation to the policy actually sent, even if callers mutate opts
    // while the request is in flight or use prototype-backed policy objects.
    const sessionPolicy =
      wire === undefined
        ? undefined
        : {
            leaseSeconds: wire.lease_seconds,
            maxDurationSeconds: wire.max_duration_seconds,
          };
    const { signal } = opts;
    let data: unknown;
    try {
      data = await this.#t.json('POST', path, { body: wire ?? {}, signal });
    } catch (err) {
      // A 503 `contention` here opened no connection and issued no token, so
      // sending it again is safe; see setClipboard() for the guard.
      if (!(signal?.aborted && err === signal.reason)) markBusyResendable(err);
      throw err;
    }
    try {
      return BrowserConnection.fromApi(data, this.#t.baseUrl, path, sessionPolicy);
    } catch (error) {
      // The platform minted a grant this client cannot hand out, whether a
      // downgraded one (an old server ignoring the opt-in) or one that fails
      // validation. Revoke it rather than leave a capability nobody holds.
      if (P.isRecord(data) && typeof data.id === 'string' && /^[0-9a-f]{32}$/.test(data.id)) {
        await this.revokeBrowserConnection(data.id, { signal: AbortSignal.timeout(10000) }).catch(
          () => {},
        );
      }
      throw error;
    }
  }

  /** Extend the same attached version 2 session using fresh account authorization. */
  async renewBrowserConnection(id: string, opts: CallOptions = {}): Promise<BrowserSessionLease> {
    id = connectionId(id);
    const data = await this.#t.json(
      'POST',
      `${P.computerAction(this.id, 'browser-connections')}/${id}/renew`,
      { body: {}, signal: opts.signal },
    );
    return BrowserSessionLease.fromApi(data, id);
  }

  /** Revoke a capability and close its socket without stopping Chromium. */
  async revokeBrowserConnection(id: string, opts: CallOptions = {}): Promise<void> {
    await this.#t.json(
      'DELETE',
      `${P.computerAction(this.id, 'browser-connections')}/${connectionId(id)}`,
      { signal: opts.signal },
    );
  }

  // --- SSH -------------------------------------------------------------

  /**
   * Whether SSH is on for this computer, and whether it can work here.
   *
   * Check {@link SshAccess.available} as well as `enabled`: `false` there is a
   * computer made from an image that predates SSH, or a macOS computer, neither
   * of which any setting fixes.
   */
  async sshAccess(opts: CallOptions = {}): Promise<SshAccess> {
    const path = P.computerAction(this.id, 'ssh');
    const data = await this.#t.json('GET', path, { signal: opts.signal });
    if (!P.isRecord(data) || !Object.keys(data).length) {
      throw new MandalaError(`expected an SSH setting from GET ${path}`);
    }
    return toSshAccess(data);
  }

  /**
   * Switch SSH on or off for this computer. Keys are managed on
   * `client.sshKeys`; switching on lets the registered keys of the account's
   * owners and members log in as `user`, except keys bound to another account;
   * the keys of anyone whose invitation is not yet accepted, who is suspended,
   * or whose seat is suspended; and, while the account requires two-factor
   * authentication, the keys of anyone who has not set it up. No key logs in
   * while the account is suspended. Viewers' keys never log in.
   * {@link SshAccess.keysPushed} is how many keys can log in. On a macOS
   * computer this is a {@link ConflictError} (409, reason
   * `unsupported_on_macos`) and nothing is stored.
   */
  async setSshAccess(enabled: boolean, opts: CallOptions = {}): Promise<SshAccess> {
    const path = P.computerAction(this.id, 'ssh');
    const data = await this.#t.json('PUT', path, {
      body: P.sshAccessBody(enabled),
      signal: opts.signal,
    });
    if (!P.isRecord(data) || !Object.keys(data).length) {
      throw new MandalaError(`expected an SSH setting from PUT ${path}`);
    }
    return toSshAccess(data);
  }

  // --- guest tokens ----------------------------------------------------

  /**
   * Whether programs on this computer may fetch a guest token, how many
   * unexpired ones it holds, and where they fetch them.
   *
   * A guest token lets a program on the computer call this API without an API
   * key on its disk: `GET` the {@link GuestTokenSetting.tokenUrl} from inside
   * the computer with the header `Mandala-Metadata: true`. The token works for
   * one hour, reaches only this computer, and acts with no more than the member
   * role. A copy taken off the computer still works from anywhere until it
   * expires or is revoked, so it is a credential. Anyone on the account may
   * read this setting.
   *
   * A guest token may not run a command (`exec`), send input, write or
   * upload a file, open or renew a browser connection, or change SSH access:
   * each is a `PermissionDeniedError` (403, no `reason`). Use an API key
   * for those. A token also ends early when an API key or connected app that
   * could reach the computer is revoked or the key expires, or when an SSH key
   * that could log in to the computer is removed, and no new one is issued
   * there for ten minutes after.
   *
   * Not on a macOS computer: nothing answers the token address there and a
   * connection to it times out, so its programs cannot fetch a token. The
   * setting still reads for one, `enabled: true` by default with the same
   * `tokenUrl`, but has no effect. Use an API key limited to that computer
   * (`computerIds`) instead.
   */
  async guestTokenSetting(opts: CallOptions = {}): Promise<GuestTokenSetting> {
    const path = P.computerAction(this.id, 'guest-token');
    const data = await this.#t.json('GET', path, { signal: opts.signal });
    if (!P.isRecord(data))
      throw new MandalaError(`expected a guest token setting from GET ${path}`);
    return toGuestTokenSetting(data);
  }

  /**
   * Let programs on this computer fetch guest tokens, or stop them.
   *
   * `false` stops new fetches and revokes every guest token the computer holds
   * at once: each answers 401 from its next request.
   * {@link GuestTokenSettingChange.revoked} says how many that was — the
   * switch to reach for when a token may have leaked. `true` lets the computer
   * fetch them again. On a macOS computer the setting is saved but has no
   * effect, since its programs cannot fetch a guest token. Owners only (a
   * `PermissionDeniedError` otherwise), and not with a guest token.
   */
  async setGuestTokenEnabled(
    enabled: boolean,
    opts: CallOptions = {},
  ): Promise<GuestTokenSettingChange> {
    const path = P.computerAction(this.id, 'guest-token');
    const data = await this.#t.json('PUT', path, {
      body: P.guestTokenBody(enabled),
      signal: opts.signal,
    });
    if (!P.isRecord(data))
      throw new MandalaError(`expected a guest token setting from PUT ${path}`);
    return toGuestTokenSettingChange(data);
  }

  // --- public URLs -----------------------------------------------------

  /**
   * This computer's public URLs, and whether they can answer at all.
   *
   * A public URL serves a port inside the computer at
   * `https://<label>.<base_domain>`, on port 443 with no port in the address;
   * the base domain is {@link PublicUrlList.baseDomain} (`mandala.dev`, for
   * example), so read it rather than writing one in. Check {@link PublicUrlList.enabled}: `false`, with a
   * `reason`, where public URLs are off here, the plan has none, or the
   * computer runs macOS, which does not support them. The URLs are listed
   * either way, so you can see and delete what you made.
   */
  async publicUrls(opts: CallOptions = {}): Promise<PublicUrlList> {
    const path = P.publicUrls(this.id);
    const data = await this.#t.json('GET', path, { signal: opts.signal });
    if (!P.isRecord(data)) throw new MandalaError(`expected a public URL list from GET ${path}`);
    return toPublicUrlList(data);
  }

  /**
   * Serve a port inside this computer on the internet.
   *
   * The app must listen on `0.0.0.0:<port>`, not `127.0.0.1`. A stopped or
   * suspended computer's URL answers 503 and traffic never resumes it, and any
   * request still open after five minutes is ended, WebSockets included.
   * `public` is anyone with the link and is the default on paid plans.
   * `private` is the default on trials, and a trial that asks for `public` gets
   * a `PlanLimitError` (code `PUBLIC_ACCESS_REQUIRES_PLAN`). A private URL
   * opens for a request carrying an API key of this account that has no expiry,
   * as `Authorization: Bearer` (a workspace-confined key only on that
   * workspace's computers, a key limited to computers only on those; a key that
   * expires or a guest token gets a 401), or after browser sign-in through the
   * dashboard's Open button; the key never reaches the app, and neither does a
   * Mandala key sent to a public URL. Creating or changing a URL with a key
   * that expires is a `PermissionDeniedError` (403), since the URL would
   * outlive the key. Without a `label` one is picked.
   *
   * ```ts
   * const site = await computer.createPublicUrl({ port: 3000 });
   * console.log(site.url); // https://brave-otter-3f2a.mandala.dev
   * ```
   *
   * The platform refuses a label that is taken, reserved, or reads as its own
   * or another company's address, a computer past its plan's limit, and too
   * many made in a day; see the errors in the API reference. On a macOS
   * computer, making a URL is a {@link ConflictError} (409, reason
   * `unsupported_on_macos`) that never clears; listing and deleting still work.
   */
  async createPublicUrl(args: P.PublicUrlCreateArgs, opts: CallOptions = {}): Promise<PublicUrl> {
    const path = P.publicUrls(this.id);
    const data = await this.#t.json('POST', path, {
      body: P.publicUrlCreateBody(args),
      signal: opts.signal,
    });
    if (!P.isRecord(data)) throw new MandalaError(`expected a public URL from POST ${path}`);
    return toPublicUrl(data);
  }

  /**
   * Point a public URL at another port, change who may open it, or both. The
   * label is the URL and does not change.
   *
   * A trial that asks for `public` gets a `PlanLimitError` (code
   * `PUBLIC_ACCESS_REQUIRES_PLAN`), and changing a URL with a key that expires
   * is a `PermissionDeniedError` (403). On a macOS computer, changing a URL is
   * a {@link ConflictError} (409, reason `unsupported_on_macos`) that never
   * clears; listing and deleting still work.
   */
  async updatePublicUrl(
    urlId: string,
    args: P.PublicUrlUpdateArgs,
    opts: CallOptions = {},
  ): Promise<PublicUrl> {
    const path = P.publicUrl(this.id, urlId);
    const data = await this.#t.json('PATCH', path, {
      body: P.publicUrlUpdateBody(args),
      signal: opts.signal,
    });
    if (!P.isRecord(data)) throw new MandalaError(`expected a public URL from PATCH ${path}`);
    return toPublicUrl(data);
  }

  /**
   * Remove a public URL. It stops answering at once; the app inside the
   * computer keeps running. Its label stays with this account: no other
   * account can ever take it, and this account may use it again unless the
   * platform has blocked it.
   */
  async deletePublicUrl(urlId: string, opts: CallOptions = {}): Promise<void> {
    await this.#t.json('DELETE', P.publicUrl(this.id, urlId), { signal: opts.signal });
  }

  // --- the credential gateway ------------------------------------------

  /**
   * This computer's credential gateway bindings, oldest first: where each
   * sends which secret, and the address and placeholder the computer calls it
   * with. Never a secret's value. Answered by the control plane, so it works
   * while the computer's host is down.
   */
  async credentialGatewayBindings(opts: CallOptions = {}): Promise<CredentialGatewayBinding[]> {
    const path = P.credentialGateway(this.id);
    const data = await this.#t.json('GET', path, { signal: opts.signal });
    return toCredentialGatewayBindings(data);
  }

  /**
   * Let this computer call an HTTPS API with a secret it never holds.
   *
   * The platform sends the secret's latest value to `origin`, over verified
   * TLS, as `Authorization: Bearer <secret>` or, with `authHeader:
   * 'x-api-key'`, as `x-api-key: <secret>`, for requests under `pathPrefix`
   * (at a segment boundary) using one of `methods`. Inside the computer, call
   * the returned {@link CredentialGatewayBinding.baseUrl} followed by the
   * provider's path, with the placeholder as the API key
   * (`Authorization: Bearer <placeholder>` or `x-api-key: <placeholder>`):
   *
   * ```ts
   * const gw = await computer.createCredentialGatewayBinding({
   *   secretId: 'csec-0123456789abcdef',
   *   origin: 'https://api.github.com',
   *   pathPrefix: '/repos/acme/app',
   *   methods: ['GET'],
   * });
   * await computer.exec(
   *   `curl -s -H 'Authorization: Bearer ${gw.placeholder}' ${gw.baseUrl}/repos/acme/app/issues`,
   * );
   * ```
   *
   * An Anthropic key takes `authHeader: 'x-api-key'` (origin
   * `https://api.anthropic.com`, path prefix `/v1`); Claude Code inside the
   * computer then runs with `ANTHROPIC_BASE_URL=<baseUrl>` and
   * `ANTHROPIC_API_KEY=mandala-placeholder`.
   *
   * Owners only. A computer has at most eight bindings, and a binding never
   * changes: delete it and make another. Only plain HTTP clients are supported:
   * no redirects or WebSocket upgrades. Answers stream as the provider sends
   * them, server-sent events included. A request is limited to 7 MiB, an answer
   * to 64 MiB and the call to 10 minutes. At most four calls run at once per
   * computer and per account, and an account may make 120 a minute, at most 60
   * of them from computers on one host; past any of these the computer gets a
   * `429` with no `Retry-After`, so back off and retry. Once the provider has
   * started answering, two minutes without a byte ends the call. Clones do not
   * inherit bindings, and moving the computer to another workspace or owner
   * removes them. The platform refuses an account that is not active or has no
   * paid plan, trial or pay as you go (`403`), a host whose gateway is not
   * ready (`503`), a secret outside the computer's scope (`400`), and three
   * {@link ConflictError}s (`409`): a ninth binding (no `reason`; delete one
   * first), `x-api-key` on a host that cannot send it yet
   * (`reason: 'unsupported'`), and a computer whose owner, workspace or host is changing
   * (`reason: 'contention'`, which clears by itself: nothing was made, so send
   * the same call again shortly; `isTransient()` answers true for it). Use a
   * narrowly scoped provider key: guest code can make any call the binding
   * allows.
   */
  async createCredentialGatewayBinding(
    args: P.CredentialGatewayBindingArgs,
    opts: CallOptions = {},
  ): Promise<CredentialGatewayBinding> {
    const path = P.credentialGateway(this.id);
    const data = await this.#t.json('POST', path, {
      body: P.credentialGatewayBody(args),
      signal: opts.signal,
    });
    return toCredentialGatewayBinding(data);
  }

  /**
   * Revoke a binding. Requests not yet sent upstream can no longer use it; one
   * already sent may finish. A binding that is not there is a `NotFoundError`.
   */
  async deleteCredentialGatewayBinding(bindingId: string, opts: CallOptions = {}): Promise<void> {
    await this.#t.json('DELETE', P.credentialGatewayBinding(this.id, bindingId), {
      signal: opts.signal,
    });
  }

  // --- secret bindings -------------------------------------------------

  /**
   * The secrets this computer is bound to, and the `version` to send back with
   * {@link setSecrets}. Names and revisions only: no value is ever returned.
   */
  async secrets(opts: CallOptions = {}): Promise<SecretBindings> {
    const path = P.computerAction(this.id, 'secrets');
    const data = await this.#t.json('GET', path, { signal: opts.signal });
    if (!P.isRecord(data)) throw new MandalaError(`expected secret bindings from GET ${path}`);
    return toSecretBindings(data);
  }

  /**
   * Replace the secrets this computer is bound to; `[]` removes every one.
   *
   * The new values reach the desktop at the next start or restart, and a
   * binding that names the revision the computer holds now keeps it. Binding
   * a computer for the first time needs it STOPPED. Pass the `version` a
   * {@link secrets} read answered to change only that list: a 409 if it has
   * changed since. A 409 also answers while a delivery is still in progress or
   * another operation (a stop, a snapshot, a suspend) holds the computer; those
   * clear once it finishes. On an image that supports it, new shells and every
   * `exec` on a running computer — plain (as root) or `{ desktop: true }` —
   * see the current bound variables, a changed one within seconds; programs
   * already running keep what they started with.
   *
   * On a macOS computer only a start from stopped delivers: nothing is sent to
   * a running one, and {@link restart} is refused with a {@link ConflictError}
   * (reason `unsupported`) while any secret is bound, so {@link stop} it and
   * {@link start} it. A binding this call removes or renames is deleted from a
   * running Mac before the answer: new shells and `exec` no longer see it,
   * programs already running keep what they read, and a renamed one arrives
   * under its new name at the next start. A 503 there can mean the deletion
   * could not be confirmed and the bindings are unchanged: send the same call
   * again, or stop the computer. {@link suspend} is refused (reason
   * `unsupported`) while any secret is bound, and after a binding is removed or
   * renamed on a running Mac until it has been restarted, or stopped and
   * started.
   */
  async setSecrets(
    secrets: P.SecretBindingArgs[],
    opts: CallOptions & { version?: number } = {},
  ): Promise<SecretBindings> {
    const path = P.computerAction(this.id, 'secrets');
    const data = await this.#t.json('PUT', path, {
      body: P.secretsBody(secrets, opts.version),
      signal: opts.signal,
    });
    if (!P.isRecord(data)) throw new MandalaError(`expected secret bindings from PUT ${path}`);
    return toSecretBindings(data);
  }

  // --- guest directories ----------------------------------------------

  /**
   * The names in one guest directory, with their types and regular-file sizes.
   *
   * The computer must already be running: a listing never resumes it or
   * extends its idle timer. BOUNDED, NOT PAGED — a large directory comes back
   * {@link GuestDirectory.truncated} as an unordered subset with no way to ask
   * for the rest, so narrow the path. Symbolic links are not followed, and a
   * path whose final component is one is refused. Linux images with
   * `/usr/bin/python3` only.
   */
  async listDirectory(path: string, opts: CallOptions = {}): Promise<GuestDirectory> {
    const route = P.filesList(this.id);
    const data = await this.#t.json('GET', route, {
      query: P.directoryQuery(path),
      signal: opts.signal,
    });
    return toGuestDirectory(data, 'GET', route);
  }

  // --- retained history -----------------------------------------------

  /**
   * One page of the requests sent through this computer's API — input, exec,
   * window and clipboard calls, plus one summary row per managed-agent run — as
   * safe metadata, newest first. Each input or shell command a run sends to the
   * desktop is also its own row, with channel `managed-agent`, so one run can
   * add many rows; its summary is the row whose route is `agent`. No
   * command, output or typed text is kept in a row. A run's screenshots are not
   * recorded as activities; a background or scheduled run keeps each step's
   * screenshot with the run for up to seven days, for replay in the dashboard.
   * Reads work while the computer is stopped or suspended and never wake it.
   *
   * Follow {@link ActivityPage.nextCursor} for older rows. To watch for new
   * rows and late outcomes, pass {@link ActivityPage.changesCursor} back with
   * `changes: true`; a page with `gap: true` means that journal could not be
   * honoured and history should be read afresh. Capture is best effort, and an
   * accepted background request is not its completion.
   */
  async activities(opts: P.ActivitiesArgs & CallOptions = {}): Promise<ActivityPage> {
    const path = P.computerAction(this.id, 'activities');
    const data = await this.#t.json('GET', path, {
      query: P.activitiesQuery(opts),
      signal: opts.signal,
    });
    return toActivityPage(data, 'GET', path);
  }

  /** One retained activity by id. A missing, expired or out-of-scope one is a {@link NotFoundError}. */
  async activity(activityId: string, opts: CallOptions = {}): Promise<Activity> {
    const path = P.activity(this.id, activityId);
    const data = await this.#t.json('GET', path, { signal: opts.signal });
    return toActivity(data, `the activity from GET ${path}`);
  }

  /**
   * The newest retained result versions linked to one activity — at most
   * eight, with `more` when there are others. Read one with {@link result}.
   */
  async activityResults(activityId: string, opts: CallOptions = {}): Promise<ActivityResults> {
    const path = P.activityResults(this.id, activityId);
    const data = await this.#t.json('GET', path, { signal: opts.signal });
    return toActivityResults(data, 'GET', path);
  }

  /**
   * One page of the daemon's observations of this computer — process exits,
   * starts, stops, suspends, idles — without connecting to the guest or waking
   * it.
   *
   * Omit `since` for a baseline: the answer starts at the current head and
   * replays nothing. Then pass each page's {@link SignalPage.cursor} as `since`.
   * An expired or foreign cursor answers a {@link SignalPage.gap} with a new
   * head: events happened that cannot be replayed. EPHEMERAL — not durable
   * history, not complete coverage, not proof a task succeeded; the event
   * socket ({@link events}) and webhooks are the transports to build on.
   */
  async signals(opts: P.SignalsArgs & CallOptions = {}): Promise<SignalPage> {
    const path = P.computerAction(this.id, 'signals');
    const data = await this.#t.json('GET', path, {
      query: P.signalsQuery(opts),
      signal: opts.signal,
    });
    return toSignalPage(data, 'GET', path);
  }

  // --- the agent loop -------------------------------------------------

  /**
   * Have the platform drive this computer until the task is done (OPL-3567).
   *
   * Screenshot, decide, click, type, repeat — inside the platform, on your own
   * Anthropic or OpenAI key, which it never stores. Use it to delegate a long stretch of
   * pixel work: ten clicks stop being ten images in your context.
   *
   * The computer must already be running.
   *
   * ```ts
   * const result = await c.agent({
   *   prompt: 'Open the settings and turn on dark mode.',
   *   modelKey: process.env.ANTHROPIC_API_KEY!,
   * });
   * if (!result.finished) console.warn(`did not finish: ${result.stop}`);
   * ```
   *
   * **Without `modelKey` the run spends the account's AI credits** (see
   * {@link AgentArgs.modelKey}): Anthropic only, with `maxCostUsd` as its
   * budget, and reported in `costUsd` on the result and on each step. An
   * account whose credits cannot cover the first model call is refused with
   * {@link InsufficientCreditsError}, whose `topUpUrl` is where to add more:
   * before the run when they do not cover `prompt`, or just after it starts,
   * with nothing spent, when they do not cover the history of `messages` or
   * `threadId` as well. One that runs out part-way ends with
   * `stop: 'credits_exhausted'`, and one that reaches the cap, or whose history
   * does not fit under it, with `stop: 'max_cost'`.
   *
   * Throws `MandalaError` if the stream ends without a result. It does **not**
   * throw when a run ends unfinished: `time_limit`, `max_steps`, `rate_limited`, `refusal`,
   * `credits_exhausted`, `max_cost` and the rest of {@link AgentStop} leave real
   * work on the desktop, and discarding the result would discard the only
   * account of what was done to the machine. Check {@link AgentResult.finished}.
   *
   * **A RUN CAN BE REFUSED PART-WAY THROUGH, AFTER BILLED STEPS.** Authorization
   * is not settled once at the start of a call this long: the API rechecks the
   * credential, the role and the account's standing before each model call and
   * each tool, so a key revoked, a member demoted or an account suspended mid-run
   * stops the loop with a 401 or 403 carrying `reason: "revoked"` — and the
   * steps already taken stand, on your key and on that desktop.
   *
   * **A 504 OR 529 HERE IS THE MODEL API'S STATUS** (timeout, overloaded),
   * relayed; a 504 is raised as a plain {@link APIError}, not
   * {@link GatewayTimeoutError}. A 402 whose message starts with `model API: `
   * is the model provider's billing refusal ({@link ModelProviderError}). One
   * without it is your Mandala plan refusing to resume a computer that was
   * suspended during an OpenAI run ({@link PlanLimitError}); its message names
   * the limit. One carrying `top_up_url` is the platform's refusal of a funded
   * run ({@link InsufficientCreditsError}). A 403 without `reason: "revoked"` may likewise
   * be the model key's own `permission_error`. So may a 404, 413 or 429 whose
   * `error` starts `model API: `, the prefix the platform puts on what it
   * relays: a 404 or 413 the model API answered is raised as
   * {@link ModelProviderError} (usually a model name the provider does not know,
   * or a request it found too large), not {@link NotFoundError} or
   * {@link TooLargeError}, and a 429 it answered as a {@link RateLimitError}
   * whose `limit`, `remaining` and `resetSeconds` are `undefined`, because the
   * Mandala budget did not refuse it. Once the run has taken a step,
   * {@link isTransient} answers false for that 429, and on a funded run for
   * any 429 (its provider failures carry no prefix): running the prompt again
   * would repeat the steps already on the desktop. The platform's own 404, 413
   * and 429 carry no prefix and keep their classes.
   *
   * **A REFUSAL THAT ARRIVES AS THE RUN'S `error` EVENT AFTER THE RUN HAS
   * ACTED LOSES ITS `reason` HERE.** Once a step event has arrived, or the
   * frame lists steps, this method withholds `reason` from the error it throws
   * (a word meaning "send it again" is not true of a run that has already
   * acted), so `err.reason` and `err.body.reason` are `undefined` on it, a
   * revocation included; {@link agentStream}'s `error` event keeps it as
   * `raw.reason`. A refusal before the first step, whose frame lists no steps,
   * means the run never started and keeps its `reason`: a {@link ConflictError}
   * with `reason: "contention"` (another run is driving the computer, or its
   * disk is still being made) is then transient, and the same call is safe once
   * the other run ends or the disk is ready. A 403 answered before the stream
   * opens is the HTTP response itself and keeps `err.reason` on both this method and
   * {@link agentStream} (which throws it rather than yielding an `error`
   * event). {@link agentOnce}'s HTTP error always keeps `err.reason`.
   *
   * None of the refusals after the run has acted is a transport failure, and
   * none is worth retrying unchanged;
   * {@link APIError.body} carries the `usage` and the completed steps the
   * refusal reported, so read those before deciding what to do next.
   * {@link agentStream} surfaces the same facts as `usage` and `steps` on its
   * `error` event.
   *
   * **A 503 WITH `reason: "draining"` IS THE ONE TO SEND AGAIN.** While the
   * platform updates it refuses new runs for a few minutes with an
   * {@link UnavailableError} whose `retryAfterMs` says how long to wait. It
   * answers before the stream opens and before anything starts, so nothing ran
   * and nothing was charged, and {@link isTransient} answers true for it. A
   * client constructed with `retries` sends the same request again after the
   * wait, within that budget; without it, this throws. The same holds for
   * {@link agentStream}, {@link agentOnce} and {@link startAgentRun} (OPL-6094).
   */
  async agent(args: AgentArgs): Promise<AgentResult> {
    // Named here as well, though agentStream checks the same argument a line
    // later: it would name ITSELF, and this is the method the caller called.
    // agentOnce below does the same thing for the same reason.
    const headers = modelKeyHeaders(args.modelKey, 'agent()');
    const run = { funded: !(MODEL_KEY_HEADER in headers), baseUrl: this.#t.baseUrl };
    // Steps the stream delivered before any failure: evidence the run acted,
    // even when the failure frame itself lists none (see agentRouteError).
    let steps = 0;
    for await (const ev of this.#agentStream(args, headers)) {
      if (ev.type === 'step') steps += 1;
      if (ev.type === 'done') {
        // A done event is terminal even if a proxy or server leaves the SSE
        // response open for heartbeats. Returning also cancels the reader in
        // Transport.sse's finally block.
        return ev.result;
      }
      if (ev.type === 'error') {
        // Stop consuming immediately. The stream has no request deadline, so a
        // server that reports an error and then stays open must not keep the
        // caller waiting forever. Returning from the generator also cancels
        // the response reader in Transport.sse's finally.
        // The frame goes on as the error's body, so what the run had already
        // spent and already done survives the throw. Without it a run refused
        // between two of its steps raised a sentence and nothing else, and the
        // caller could not tell it from a run that never started — on the one
        // surface where the difference is money and a desktop in an unknown
        // state. `agentStream` hands the same facts back as `usage` and `steps`.
        const message = `the agent run failed: ${ev.error}`;
        // A 402, 404, 413 or 429 relayed from the model API is the model
        // provider's and not the platform's own; see agentRouteError.
        if (!ev.status) {
          // No status to class it by, and still the thread it was kept in: the
          // one way to carry on from what it did.
          const failed = new MandalaError(message);
          if (ev.threadId !== undefined) failed.threadId = ev.threadId;
          throw failed;
        }
        // Before any step, and with no step listed on the frame, the run never
        // started: the refusal is about this one request, so its `reason`
        // (`contention` for another run driving the computer, or a disk
        // still being made) is as true as it would be on a response. Once the
        // run has acted the word is withheld; see errorForEventStatus.
        const started = steps > 0 || reportsSteps(ev.raw);
        throw agentRouteError(
          errorForEventStatus(
            ev.status,
            message,
            ev.raw,
            { method: 'POST' },
            { keepReason: !started },
          ),
          steps,
          run,
        );
      }
    }
    // UNREACHABLE, and it stays: the compiler cannot see that it is, and this
    // method is declared to answer an AgentResult. The only way the loop above
    // ends is agentStream RETURNING, which it does on `done` and on `error` —
    // both handled inside it. Every other way out of that generator is a throw,
    // and the missing-outcome case is now one of them, raised where it is
    // decided rather than inferred here from a loop that finished. Spelled with
    // the same words, so a caller who catches this cannot tell which of the two
    // spoke, and never has to.
    throw new MandalaError('the agent stream ended without a result');
  }

  /**
   * {@link agent}, as a stream of events you can report on while it runs.
   *
   * A run is minutes of clicking, and something that says nothing until it is
   * over cannot be told from a hang.
   *
   * ```ts
   * for await (const ev of c.agentStream({ prompt, modelKey })) {
   *   if (ev.type === 'step') console.log(`${ev.step.n}. ${ev.step.detail}`);
   *   if (ev.type === 'done') console.log(ev.result.text);
   * }
   * ```
   *
   * Events this SDK does not model are skipped rather than thrown on — the
   * platform is free to add types, and falling over on the first unrecognised
   * one would turn a forward-compatible addition into an outage.
   *
   * A funded run (no `modelKey`) the account's credits cannot start is refused
   * with {@link InsufficientCreditsError}: thrown, when the refusal is the
   * response, or as an `error` event with `status` 402 and `topUpUrl` set, when
   * it comes after the stream opened. Each `step` of a funded run carries
   * `costUsd` and `creditsRemainingUsd`.
   *
   * An `error` event can be a mid-run refusal rather than a model or guest
   * failure: the credential, the role and the account's standing are rechecked
   * before each model call and each tool, so a key revoked, a member demoted or
   * an account suspended while the run is going stops it with a `status` of 401
   * or 403 and `reason: "revoked"` in its `raw`. A `status` of 504 or 529
   * is the model API's own (timeout, overloaded), relayed. A 402 whose `error`
   * starts `model API: ` is the model provider's billing refusal; one without it
   * is your Mandala plan refusing to resume a computer that was suspended during
   * an OpenAI run, and its `error` names the limit. A 403 without
   * `reason: "revoked"` may be the model key's `permission_error`, as may a 404,
   * 413 or 429 whose `error` starts `model API: `. Its `usage`
   * and `steps` say what had already been spent and done, which is the
   * difference between a run that did nothing and one that did four things and
   * was then refused. Do not retry any of those unchanged.
   *
   * Throws `MandalaError` if the response ends without `done` or `error` —
   * the same refusal {@link agent} makes, made here because this is where it
   * is decided. A run is minutes of paid clicking on a real desktop, and a
   * stream that stops early has left work on that machine; ending the loop
   * quietly would read to a caller as a run that finished with nothing to say.
   * BREAKING OUT IS NOT THAT: a consumer's own `break`, `return` or `throw`
   * never resumes this generator, so the check never runs. Neither does a
   * cancellation — an aborted `signal` is reported as itself, ahead of the
   * missing outcome, because the caller already knows why the stream stopped.
   */
  agentStream(args: AgentArgs): AsyncGenerator<AgentEvent> {
    // A plain method wrapping an inner generator, rather than `async *` with
    // the check in its body. A generator's body does not run until the first
    // next(), so `const s = c.agentStream({ prompt, modelKey: '' })` SUCCEEDED
    // and the refusal surfaced wherever the stream was eventually consumed —
    // possibly in another function, possibly never. Every other local refusal
    // in this SDK happens where the mistake was made, and this is what it costs
    // to keep that true here. The name is passed too: it read `agent()`, about
    // a method the caller had not called. The body is built here for the same
    // reason, so a bad `maxCostUsd` is refused at the call too.
    const headers = modelKeyHeaders(args.modelKey, 'agentStream()');
    P.agentBody(args, { stream: true });
    return this.#agentStream(args, headers);
  }

  async *#agentStream(
    args: AgentArgs,
    headers: Record<string, string>,
  ): AsyncGenerator<AgentEvent> {
    const run = { funded: !(MODEL_KEY_HEADER in headers), baseUrl: this.#t.baseUrl };
    let steps = 0;
    try {
      for await (const raw of this.#t.sse('POST', P.computerAction(this.id, 'agent'), {
        // Every field the caller gave, read by name inside the builder: a list
        // spelled out here once kept `threadId`, `store` and `messages` off the
        // wire while the types said they were sent. Not spread into a copy
        // first, which would drop any of them that is a getter.
        body: P.agentBody(args, { stream: true }),
        headers,
        signal: args.signal,
        // Refused during a platform update before anything started: sent
        // again under the client's `retries`, before any frame (OPL-6094).
        resendDraining: true,
      })) {
        const ev = toAgentEvent(raw.event, raw.data, steps, run.baseUrl);
        if (!ev) continue;
        if (ev.type === 'step') steps += 1;
        yield ev;
        // Both frames are terminal. Do not wait for a proxy or platform that
        // leaves the response open for heartbeats after announcing the outcome.
        // Returning also closes Transport.sse and cancels its response reader.
        if (ev.type === 'done' || ev.type === 'error') return;
      }
    } catch (err) {
      // A refusal answered as the RESPONSE, before any frame: the platform
      // checks a funded run's credits before it opens the stream, and that 402
      // is the platform's own rather than the table's plan limit — the same
      // mapping agentOnce() gives the same response. Everything the mapping
      // does not rebuild is thrown exactly as it came.
      throw err instanceof APIError ? agentRouteError(err, steps, run) : err;
    }
    args.signal?.throwIfAborted();
    throw new MandalaError('the agent stream ended without a result');
  }

  /**
   * The agent loop, without streaming — one request, one result.
   *
   * Simpler than {@link agent} and worse for anything long: nothing is reported
   * until the whole run is over.
   *
   * Nothing is sent until the run ends, so your HTTP client or a proxy on the
   * way may give up first; the run is then stopped part-way and its usage and
   * steps are lost. Use {@link agent} or {@link agentStream} for anything that
   * may take more than a minute or two.
   *
   * This form can be refused mid-run too, and here the refusal is the response:
   * a 401 or 403 with `reason: "revoked"` raised from a call that authenticated
   * when it was sent means the run was stopped between two of its steps, with
   * the steps before it billed and done. A 402 whose message starts with
   * `model API: ` is the model provider's billing refusal
   * ({@link ModelProviderError}); one without it is your Mandala plan refusing
   * to resume a computer that was suspended during an OpenAI run
   * ({@link PlanLimitError}), and its message names the limit. A 404 or 413
   * whose `error` starts `model API: ` (the prefix the platform puts on what it
   * relays) is the model API's too, and raised as {@link ModelProviderError}
   * rather than {@link NotFoundError} or {@link TooLargeError}. A 429 with that
   * prefix is a {@link RateLimitError} whose `limit`, `remaining` and
   * `resetSeconds` are `undefined`, since the Mandala budget did not refuse it;
   * its `retryAfterMs` is the model API's own wait, forwarded, and when its body
   * lists steps already taken {@link isTransient} answers false for it, since
   * running the prompt again would repeat them. The platform's
   * own 404, 413 and 429 carry no prefix and keep their classes and fields. A
   * 504 whose body carries the run's `usage` or `steps_taken` is the model API's
   * `timeout_error`, raised as a plain {@link APIError} (as {@link agent} raises
   * the same 504), not {@link GatewayTimeoutError}; a body-less 504 or 524 stays
   * {@link GatewayTimeoutError}. A 529 is likewise the model API's.
   * {@link APIError.body} carries what the platform reported about the steps.
   * Do not retry any of those unchanged.
   *
   * Without `modelKey` the run is funded, as {@link agent}'s is: a 402 carrying
   * `top_up_url` is {@link InsufficientCreditsError}, and the result carries
   * `costUsd`.
   */
  async agentOnce(args: AgentArgs): Promise<AgentResult> {
    const headers = modelKeyHeaders(args.modelKey, 'agentOnce()');
    const run = { funded: !(MODEL_KEY_HEADER in headers), baseUrl: this.#t.baseUrl };
    const data = await this.#t
      .json<Record<string, unknown>>('POST', P.computerAction(this.id, 'agent'), {
        body: P.agentBody(args, { stream: false }),
        headers,
        signal: args.signal,
        // One held request for a run that is minutes of clicking — the same
        // exemption the streaming route gets, for the same reason. The
        // ordinary deadline would end every run over a minute at exactly the
        // same place. A caller's own signal is what stops one early.
        noTimeout: true,
        resendDraining: true,
      })
      .catch((err: unknown) => {
        // The HTTP form of agent()'s mapping: a relayed 402/404/413/429 is the
        // model provider's, and a 504 with the run's usage or steps is the
        // platform answering, not a proxy giving up.
        throw err instanceof APIError ? agentRouteError(err, 0, run) : err;
      });
    if (!P.isRecord(data) || data.stop == null) {
      throw new MandalaError(
        `expected an agent result from POST ${P.computerAction(this.id, 'agent')}`,
      );
    }
    return toAgentResult(data);
  }

  /**
   * Start the agent loop on this computer in the BACKGROUND, and answer at once
   * with the run (OPL-6083): `client.agentRuns.start(this.id, args)`.
   *
   * ```ts
   * const run = await c.startAgentRun({ prompt: 'Tidy the desktop.', maxSteps: 30 });
   * const ended = await client.agentRuns.wait(run.id);
   * if (!ended.finished) console.warn(`${ended.status}: ${ended.error?.error ?? ended.result?.stop}`);
   * ```
   *
   * The same loop as {@link agent}, with the same arguments, and two
   * differences. The run goes on when this request ends — it does not depend on
   * the request staying open the way {@link agentOnce} does — and it is
   * always kept, so it can be read back: `store: false` is refused before the
   * call. Read it with `client.agentRuns.get()`, wait for its end with
   * `client.agentRuns.wait()`, and stop it with `client.agentRuns.cancel()`.
   *
   * Answers once the loop holds the computer, with `status: 'running'`. What
   * refuses a run before that is thrown, and no run is recorded: an unknown
   * computer ({@link NotFoundError}), one not running ({@link ConflictError}),
   * one already driven or whose workspace is changing ({@link ConflictError}
   * with `reason: 'contention'`), a funded run whose `prompt` the account's
   * credits cannot cover ({@link InsufficientCreditsError}), and new runs
   * paused for a few minutes while the platform updates
   * ({@link UnavailableError} with `reason: 'draining'` and `retryAfterMs`,
   * which {@link isTransient} calls safe to send again; a client with `retries`
   * does, within that budget). Everything after it, the model API's errors
   * included, ends the run as `failed` with that `error`. That includes credits
   * that cover the prompt but not the history of `messages` or `threadId`: the
   * start succeeds, and the run ends `failed` with `error.status` 402 and
   * `error.topUpUrl`, with nothing spent. A history that does not fit under
   * `maxCostUsd` ends it `completed` with `stop: 'max_cost'` and no steps.
   *
   * `modelKey` is held in memory for the run's life and never stored. The run
   * uses the API key that started it: deleting that key stops it at its next
   * step. `signal` aborts this request only; a run that has started is
   * stopped with `client.agentRuns.cancel()`.
   */
  async startAgentRun(args: AgentRunArgs, opts: CallOptions = {}): Promise<AgentRun> {
    return postAgentRun(this.#t, this.id, args, opts, 'startAgentRun()');
  }
}

/**
 * `POST computers/:id/agent/runs`, for {@link Computer.startAgentRun} and
 * `client.agentRuns.start()`: one implementation, so the two spellings refuse
 * the same arguments and map the same refusals.
 *
 * The refusals are mapped as {@link Computer.agentOnce} maps them: a 402
 * carrying `top_up_url` is {@link InsufficientCreditsError}, one whose message
 * starts with `model API: ` is the model provider's billing refusal of
 * `modelKey` ({@link ModelProviderError}), and any other is
 * {@link PlanLimitError}.
 *
 * @internal
 */
export async function postAgentRun(
  t: Transport,
  computerId: string,
  args: AgentRunArgs,
  opts: CallOptions,
  what: string,
): Promise<AgentRun> {
  if (!P.isRecord(args)) {
    throw new ValidationError(`${what}: options must be an object (got ${typeof args})`);
  }
  const headers = modelKeyHeaders(args.modelKey, what);
  const body = P.agentBody(args, { background: true });
  const path = P.computerAction(computerId, 'agent/runs');
  const run = { funded: !(MODEL_KEY_HEADER in headers), baseUrl: t.baseUrl };
  const data = await t
    .json('POST', path, { body, headers, signal: opts?.signal, resendDraining: true })
    .catch((err: unknown) => {
      throw err instanceof APIError ? agentRouteError(err, 0, run) : err;
    });
  return toAgentRun(data, `the agent run from POST ${path}`, t.baseUrl);
}

/**
 * The sentence a machine that outlived its block is reported with.
 *
 * One function because there are two spellings of the feature and they must not
 * differ here. The `await using` spelling throws this out of the disposer below
 * and the runtime hangs it on `SuppressedError.error`; the callback spelling in
 * `Computers.ephemeral` builds the identical error for the identical field. A
 * caller who logs `err.error.message` gets the id either way, which is the only
 * thing on this path that costs money — and the top-level `.message` cannot be
 * that place, because the runtime writes its own generic text over it.
 */
/** Where a computer's secrets are, as {@link Computer.waitForSecrets} reads it. */
type SecretsState = 'delivered' | 'delivering' | 'unreported' | MandalaError;
/** Where a computer's browser proxy is, as {@link Computer.waitForBrowserProxy} reads it. */
type BrowserProxyState = 'applied' | 'applying' | 'unreported' | MandalaError;
/** Where a computer's egress proxy is, as {@link Computer.waitForEgressProxy} reads it. */
type EgressProxyState = 'applied' | 'applying' | MandalaError;

/** How far an answered end time may sit from an asked-for absolute one: the platform keeps whole seconds. */
const END_TIME_SLACK_MS = 1_000;

/** Why an event stream cannot open on a key that expires. */
const EXPIRING_KEY_NO_STREAM = (id: string): string =>
  `${id} has no event stream for this API key: a key that expires is not given a computer's ` +
  'desktop and event credentials, and retrying does not change that. Use an API key with no expiry.';

/**
 * Hold an answer to the end time that was asked for. A platform that does not
 * know end times ignores the field and answers as though it had not been sent,
 * which would leave a computer running with no end, or an old one, believed
 * to have the new one. So the answer's `ends_at` must be the time asked for:
 * within a second of an absolute time, or for hours, within
 * {@link P.relativeBounds} of the request's `clock`. A `replayed` answer is
 * an earlier call's, worked out from a clock this one cannot see, so for
 * hours it is held only to the upper bound: present, readable, and no later
 * than asked. Its lower bound is unconfirmed. After a clear, it
 * must carry none. Otherwise this is an error naming the computer. Nothing is
 * stopped or deleted: the computer is as the platform answered.
 */
export function confirmEndTime(
  data: Record<string, unknown>,
  want: P.EndTimeRequest | undefined,
  what: 'create' | 'update',
  clock: P.ExchangeClock,
  replayed = false,
): void {
  if (!want) return;
  const raw = data.ends_at;
  const id = str(data.id) || '(no id)';
  const absent = raw === undefined || raw === null || raw === '';
  if (want.kind === 'clear') {
    if (absent) return;
    throw new MandalaError(
      `the update of computer ${id} did not clear its end time: the platform's answer still has ${JSON.stringify(raw)}`,
    );
  }
  const got = typeof raw === 'string' ? Date.parse(raw) : Number.NaN;
  let ok = false;
  if (want.at !== undefined) {
    ok = Math.abs(got - Math.floor(want.at / 1000) * 1000) <= END_TIME_SLACK_MS;
  } else if (want.hours !== undefined) {
    const [lower, upper] = P.relativeBounds(want.hours * 3_600_000, clock);
    ok = (replayed || got >= lower) && got <= upper;
  }
  if (ok) return;
  throw new MandalaError(
    `the ${what} of computer ${id} did not apply the requested end time: the platform's answer has ` +
      `${absent ? 'none' : JSON.stringify(raw)}. The computer may not be stopped when asked; ` +
      'stop it yourself, or set the end time again',
  );
}

export const strandedText = (id: string, err: unknown): string =>
  `${id} was not deleted at the end of its block and still consumes resources: ` +
  `${err instanceof Error ? err.message : String(err)}`;

/**
 * A computer that deletes itself at the end of the block.
 *
 * What `client.computers.ephemeral()` returns. Never constructed directly, and
 * never returned from anything else: `Symbol.asyncDispose` destroys a disk, and
 * putting it on the ordinary handle would make `await using c = await
 * client.computers.get(id)` silently delete somebody's machine.
 */
export class EphemeralComputer extends Computer {
  async [Symbol.asyncDispose](): Promise<void> {
    try {
      await this.delete();
    } catch (err) {
      // A 404 is the goal state already reached: the block deleted the
      // machine itself (the documented way to purge snapshots), and nothing
      // consumes resources or is worth reporting.
      if (err instanceof NotFoundError) return;
      // Loud, and with the id: a machine that outlives its block consumes resources
      // until somebody finds it, and a swallowed failure here mentions it to
      // no one. When the block itself also threw, the runtime keeps that error
      // too — it arrives as SuppressedError.suppressed rather than being
      // replaced by this one, and THIS error arrives as SuppressedError.error.
      throw new MandalaError(strandedText(this.id, err));
    }
  }
}
