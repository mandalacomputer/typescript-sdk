/**
 * The event stream, as an async iterator.
 *
 * `GET computers/:id/events` is a websocket that says what a computer is doing
 * without being asked, and it exists so that an agent stops paying for a
 * screenshot to learn that nothing has changed. What a caller wants out of that
 * is not a socket:
 *
 * ```ts
 * for await (const ev of computer.events()) { ... }
 * await computer.waitFor('computer.ready');
 * ```
 *
 * So this file is the part between the two — the reconnect, the cursor, the
 * opening frame's state, and the three frames that are not events.
 *
 * Everything here is written against the `events_url` entry in the platform's
 * own API reference, which is the document this must not contradict.
 */

import { ConnectionError, MandalaError, ValidationError } from './errors.js';
import { decimal, type GuestWindow, said, toGuestWindow } from './models.js';
import { checkPathText, isRecord } from './paths.js';
import {
  hasToken,
  MANDALA_SOCKET_PROTOCOL,
  type SocketTarget,
  socketTarget,
} from './socket-auth.js';
import { MAX_TIMER_MS, shortfall } from './transport.js';

/**
 * Who is describing this event.
 *
 * `daemon` means the platform observed it: a command exited, a machine changed
 * power state, the idle sweep came round. `guest` means the machine reported it
 * about itself — every `window.*`, `clipboard.changed`, `file.changed`, and
 * `computer.ready` —
 * and anyone with root inside that guest can make those say anything. They are
 * the tenant's own machine describing itself, which is exactly as much as they
 * are worth.
 *
 * Kept on the event rather than folded into the type, because the same caller
 * that trusts `process.exited` to end a wait may be putting a window title on a
 * page. Flattening the two would be this SDK deciding, on the platform's
 * behalf, that the distinction it bothered to send does not matter.
 *
 * Open, like every other string on this wire: an unrecognised word must read as
 * a word this client has not heard of rather than as `daemon`.
 */
export type EventSource = 'daemon' | 'guest' | (string & {});

/**
 * The event types this SDK knows the meaning of.
 *
 * Open on purpose. The reference says in as many words that the vocabulary
 * grows and that a client must ignore a `type` it does not recognise, so a
 * closed union here would turn a forward-compatible addition into a compile
 * error for everyone — and, worse, would tempt this file into dropping the
 * frame. Nothing is dropped: an unknown type arrives with its `data` intact and
 * none of the fields below set.
 */
export type ComputerEventType =
  | 'window.opened'
  | 'window.closed'
  | 'window.focused'
  | 'window.blurred'
  | 'clipboard.changed'
  | 'file.changed'
  | 'process.exited'
  | 'computer.ready'
  | 'computer.idle'
  | 'computer.started'
  | 'computer.stopped'
  | 'computer.suspended'
  | 'gap'
  | 'closed'
  | 'capabilities'
  | (string & {});

/**
 * The frames that are statements about the STREAM rather than about the
 * computer: a hole in the history, this host ending the socket on purpose, and
 * the vocabulary being revised under an open one.
 *
 * They arrive as events because a client cannot ignore what it was never
 * handed, and they are listed here because they are never in what the opening
 * frame advertises — that list is about what the machine can produce.
 */
export const STREAM_FRAME_TYPES: readonly ComputerEventType[] = ['gap', 'closed', 'capabilities'];

/**
 * The event types the platform will only send when the GUEST can produce them.
 *
 * A list, and NOT one capability. The guest half is reported over two different
 * channels and a computer can have one without the other: everything here
 * except `file.changed` needs the X bindings the window watcher runs on, while
 * `file.changed` needs only the terminal channel — so an image too old to carry
 * the bindings emits no `window.*` at all and can still watch a tree. Read
 * {@link ComputerEvents.eventTypes} for what THIS computer says it can do;
 * treating membership here as a single yes-or-no gets that computer wrong in
 * both directions.
 */
export const GUEST_EVENT_TYPES: readonly ComputerEventType[] = [
  'window.opened',
  'window.closed',
  'window.focused',
  'window.blurred',
  'clipboard.changed',
  'file.changed',
  'computer.ready',
];

/**
 * How many trees one stream may nominate with {@link EventStreamOptions.watch}.
 *
 * DISTINCT trees, counted the way the platform counts them: it normalises and
 * de-duplicates first, so `['/a/b', '/a/b/']` is one nomination and not two.
 * Two spellings of one directory is a caller repeating themselves rather than
 * asking for something impossible, and refusing it here would be this SDK
 * turning away a stream the platform would have opened.
 *
 * Per SOCKET. There is a second, larger cap the platform applies per COMPUTER —
 * 32 distinct trees across every stream open on it — and a nomination past that
 * one is refused on the upgrade rather than here.
 */
export const MAX_WATCHES = 4;

/**
 * How long one nominated path may be, in BYTES of UTF-8 rather than characters.
 *
 * The platform's own bound. Checked here for the reason every other nomination
 * rule is: past it the upgrade is a `400`, and a `400` reaches a websocket
 * client as the same empty close a rotated credential gives.
 */
export const MAX_WATCH_PATH_BYTES = 256;

/**
 * The reason a watched tree's picture is incomplete, on {@link
 * ComputerEvent.lostReason}.
 *
 * Open, like every other word on this wire.
 *
 * - `flood` — the tree changed faster than the cap allows it to be reported.
 *   Transient: re-read the tree and keep listening. A build under a watched
 *   path costs one of these rather than thousands of events.
 * - `budget` — the tree is bigger than the directory budget one watch gets, so
 *   part of it is not being watched at all. Permanent for this watch, and the
 *   fix is to nominate a narrower path.
 * - `unwatchable` — the directory is not there yet, is not a directory, cannot
 *   be read, or is a SYMLINK. Links are refused rather than followed, because
 *   inotify pins whatever the link resolved to when the watch was added, so a
 *   followed link would report one tree under another tree's name — nominate
 *   the real path. This is the only reason that means the tree is not being
 *   watched at all, and the only one that can recover on its own: nominating
 *   the directory a job is about to create is supported, and the watch starts
 *   by itself when it appears. That recovery is announced by an `armed` event
 *   and by nothing else — there is no event for the directory's own creation.
 */
export type WatchLost = 'flood' | 'budget' | 'unwatchable' | (string & {});

/**
 * One tree this stream nominated, as the host answered for it in `hello`.
 *
 * @see ComputerEvents.watching
 */
export type WatchedTree = {
  /**
   * The nomination as the host NORMALISED it — a trailing slash and a `.`
   * segment are cleaned away — and the form every `file.changed` carries in
   * {@link ComputerEvent.watch}.
   *
   * So this is what to match on, not the string you passed: a client comparing
   * against its own `'/home/user/'` matches nothing.
   */
  path: string;
  /**
   * Whether this tree is ALREADY being watched.
   *
   * The half a client gets wrong. A nomination is accepted the moment the
   * socket opens, but the tree is not live until the guest has been asked —
   * and on a computer nobody has opened a terminal on, the host has to install
   * the watcher into the guest first, which is seconds rather than
   * milliseconds. inotify reports changes and not state, so anything that
   * happens in that window is never reported and never will be.
   *
   * `false` means wait for this tree's `{watch, armed: true}` event before
   * reading silence as "nothing has changed". `true` means live NOW and NO
   * event is coming to say so — somebody else nominated it first and the guest
   * answers a nomination once.
   *
   * The same split as {@link Hello.ready}: state in the opening frame,
   * transitions on the stream. An SDK that models only the event has the
   * wait-forever bug on both.
   */
  armed: boolean;
};

/**
 * One frame off the stream.
 *
 * A single flat shape rather than a discriminated union, and the reason is the
 * vocabulary above: a union has to have a member for "a type this build has
 * never heard of", and in TypeScript that member's discriminant can only be
 * `string` — which puts it back inside every narrowing a caller writes, so
 * `ev.type === 'process.exited'` stops implying `ev.pid`. The union would buy
 * exactness on the eleven types named here and lose it on every type added
 * after this release, which is the wrong way round for a stream whose reference
 * promises more of them.
 *
 * So the payload is promoted onto the envelope as optional fields, each one
 * documented with the types that carry it, and {@link ComputerEvent.data} keeps
 * the object the platform actually sent for anything this SDK predates.
 */
export type ComputerEvent = {
  type: ComputerEventType;
  /** RFC 3339, UTC, as the platform wrote it. */
  at: string;
  /** The computer this is about. */
  computer: string;
  /**
   * Position in this computer's stream.
   *
   * `undefined` for the three frames that are statements ABOUT the stream
   * rather than positions in it — `gap`, `closed` and `capabilities` — and for
   * a {@link synthesized} event. A gap in particular carried `seq: 0` in an
   * early build of the platform, and a client applying the obvious rule (ignore
   * anything not newer than the last sequence I saw) discarded the one frame
   * that reports unrecoverable loss. Absent is what it means.
   */
  seq?: number;
  /**
   * Where to resume from, having consumed this event.
   *
   * Opaque, and counts events CONSUMED rather than naming the last one seen —
   * so this is the position AFTER this event, not at it. {@link ComputerEvents}
   * stores it for you and passes it as `since=` on every reconnect; it is here
   * for a caller who keeps their own place across a process restart.
   *
   * `''` on `closed` and `capabilities`, which carry no position.
   */
  cursor: string;
  source: EventSource;
  /** The payload verbatim, including fields this SDK predates. */
  data: Record<string, unknown>;

  // --- promoted payloads ----------------------------------------------
  //
  // Each is set for the types named on it and `undefined` everywhere else.

  /**
   * `window.opened` and `window.focused`: the window, in the shape
   * `GET computers/:id/windows` returns.
   *
   * Position and size are as they were AT THIS EVENT. Moving or resizing a
   * window produces no event at all, so a window's geometry right now is a
   * question for the listing rather than for the last event about it.
   */
  window?: GuestWindow;
  /**
   * `window.closed` and `window.blurred`: the window's id, and nothing else.
   *
   * There is deliberately no geometry on either — a window that is gone has no
   * position to report, and a window that lost focus is otherwise unchanged.
   * Match it against a window you were told about: `hello`'s
   * {@link ComputerEvents.windows}, or a `window.opened` or `window.focused`
   * this stream sent you.
   */
  windowId?: string;
  /** `process.exited`: the pid `execBackground` handed you. */
  pid?: number;
  /**
   * `process.exited`: what the command exited with.
   *
   * `undefined` exactly when {@link lost} is true, and the pair is the whole
   * point: `-1` is already a real exit code on this path, so it could not also
   * mean "no answer". Nothing is invented for a command whose outcome this
   * platform does not know.
   */
  exitCode?: number;
  /**
   * `process.exited`: the guest stopped knowing about this command — which is
   * what a restart of the machine underneath it looks like.
   *
   * The handle goes with it, so `execPoll(pid)` answers 404 from here on. The
   * event is sent so that a caller waiting on it stops waiting, not because
   * anything was learned about how the command ended.
   *
   * `process.exited` ONLY. `file.changed` has a `lost` of its own on the wire
   * and it is a REASON rather than a flag, so it arrives as {@link lostReason};
   * this field is never set for one.
   */
  lost?: boolean;
  /** `clipboard.changed`: `clipboard` or `primary`. The contents are not on this stream. */
  selection?: string;
  /**
   * `file.changed`: which nominated tree this is about — on all three of its
   * shapes, and the only field they share.
   *
   * The path as the HOST normalised it, which is what {@link
   * ComputerEvents.watching} gives back and not necessarily the string that was
   * passed to {@link EventStreamOptions.watch}. Match on the former.
   */
  watch?: string;
  /**
   * `file.changed`: the absolute path that changed, always inside {@link watch}.
   *
   * Present on the shape that reports a change, and ABSENT on the two that
   * report the watch itself — {@link armed} and {@link lostReason}. A model
   * that assumes a path is always there is wrong for two frames in three.
   */
  path?: string;
  /**
   * `file.changed`: `created`, `modified` or `deleted`. Set with {@link path}.
   *
   * Writes are coalesced, so this is the truth about that path when the window
   * closed rather than a transcript: a file created and then written reads as
   * `created`, one written and then removed as `deleted`. A rename inside the
   * tree is a `deleted` for the old path and a `created` for the new one, not a
   * move — inotify reports the two ends separately and one of them is often
   * outside the tree.
   *
   * Named for the wire field it carries, which is `kind`. It says what happened
   * to a file; {@link type} says what kind of event this is.
   */
  kind?: string;
  /** `file.changed`: true when the thing at {@link path} is a directory. */
  dir?: boolean;
  /**
   * `file.changed`: this tree is live from HERE ON, and was not before.
   *
   * `true` or absent — never `false`, because the platform sends it only to
   * announce arming and reports no disarming for this to be the other half of.
   * Nothing that happened to the tree before it is reported or ever will be, so
   * this is what closes the window between nominating a tree and watching it;
   * until it arrives, silence means "not watching yet" rather than "nothing has
   * changed". See {@link WatchedTree.armed} for the case where it never
   * arrives because the tree was ALREADY live when this stream joined.
   *
   * It comes again after anything that re-arms the watch — a stop and a start,
   * a guest reboot, a broker replaced — and a second one means what the first
   * did: reporting starts here, so re-read the tree if what happened during the
   * interruption matters. `computer.ready` says the same thing about a desktop
   * session.
   */
  armed?: boolean;
  /**
   * `file.changed`: the picture of this tree is incomplete, and why.
   *
   * Treat any value as "what I believe about this tree is wrong". Only
   * `unwatchable` means the tree is not being watched at all; see {@link
   * WatchLost} for what each one asks of a caller.
   *
   * NOT spelled `lost`, though that is the wire field, and the difference is
   * not a whim: {@link lost} is already a BOOLEAN on `process.exited` and one
   * field cannot honestly be both. Widening that to `boolean | string` would
   * put a reason where every existing caller reads a flag. So the two are
   * separate fields — and a caller writing `if (ev.lost)` over a `file.changed`
   * gets `undefined`, which is why this one is documented from both ends.
   */
  lostReason?: WatchLost;
  /** `computer.started` / `.stopped` / `.suspended`: the state it is in now. */
  status?: string;
  /**
   * `computer.started` / `.stopped` / `.suspended`: the state it was in before.
   *
   * Absent on the first transition a host reports for a computer after the
   * daemon restarts, which has no earlier status to have moved from.
   */
  previous?: string;
  /** `computer.idle`: how long nobody had touched it. */
  idleSeconds?: number;
  /**
   * `gap`: the oldest position this host can still replay from.
   *
   * Absent when it holds nothing at all. Resuming from it is legal and is not
   * what a gap is for — the events between where you were and here are gone,
   * and the listing is what reconciles that.
   */
  oldestCursor?: string;
  /**
   * `gap`, `closed` and `capabilities`: the platform's own sentence about what
   * just happened, meant to be read by a person.
   */
  detail?: string;
  /**
   * `capabilities`: the event types this computer can emit, replacing what the
   * opening frame advertised.
   *
   * It goes both ways. A guest that turns out to have no watcher — an image
   * built without the X bindings — withdraws the guest half after `hello`
   * promised it, and a computer stopped and started under an open socket can
   * ACQUIRE the channel its watcher runs over and get it back.
   */
  events?: string[];
  /**
   * True for a `computer.ready` this SDK made out of the opening frame's STATE
   * rather than one the platform sent as an event.
   *
   * `computer.ready` fires once per desktop session. Attach to a machine whose
   * desktop is already up — somebody else got there first, or this is a
   * reconnect — and the event has happened and will not happen again, so a
   * `waitFor('computer.ready')` over the raw socket waits forever on a computer
   * that has been ready for an hour. The opening frame says which it is, and
   * this is that answer arriving in the shape the caller is already reading.
   *
   * Only where the readiness could not arrive as an event: a connection that
   * resumed from a cursor either already had it or is about to be handed it
   * out of the backlog, so nothing is made up there. A gapped resume counts as
   * no continuity and does get one, because the backlog it would have been in
   * is what the gap says is gone.
   *
   * Decided per CONNECTION, so a stream that gaps more than once can hand you
   * this for a desktop you already knew was ready — once per gap, and never
   * for an ordinary reconnect that kept its place. That is deliberate and it is
   * the cheaper of two wrong answers: the alternative was remembering across
   * reconnects, which suppressed the readiness of a desktop the client had
   * never been told about at all, because a display manager can be restarted
   * inside a running computer and a gap is exactly where the event saying so
   * went missing (OPL-4206). The reference's instruction for a second
   * `computer.ready` — treat it as a desktop you have not seen and ask
   * `GET /computers/{id}/windows` — costs one listing; the suppression cost a
   * wait that never ended.
   *
   * Flagged rather than passed off as the real thing because it is not one: it
   * has no {@link seq}, its {@link at} is when this client asked rather than
   * when the desktop came up, and its {@link cursor} is the opening frame's.
   * A caller counting desktop sessions wants it counted; a caller reconciling
   * against the platform's own record wants to know it was never there.
   */
  synthesized?: boolean;
};

/** The opening frame, once. */
export type Hello = {
  computer: string;
  /** Where this stream is for this client. Everything it sends comes after it. */
  cursor: string;
  /**
   * Whether the desktop has ALREADY been announced ready for the session it is
   * in. See {@link ComputerEvent.synthesized}, which is what this SDK does with
   * it.
   */
  ready: boolean;
  /**
   * What THIS computer can emit — not everything the platform knows how to.
   *
   * A guest with nowhere to run a watcher (a Windows one, or a Linux one whose
   * hardware carries no terminal channel) never produces the guest half, and
   * this list says so rather than leaving a caller waiting for something that
   * cannot arrive.
   */
  events: string[];
  /**
   * The desktop as this host last saw it, or `undefined`.
   *
   * Present — possibly as an empty array — on a connection with no continuity,
   * and ABSENT when a cursor was honoured, because a resuming client already
   * holds those windows. The two are different answers, so this is `undefined`
   * rather than `[]` for the second, and the difference is worth keeping: an
   * empty array means nothing is open.
   *
   * Last SEEN, not guaranteed live. A window whose close happened while this
   * host had lost its link to the guest is reported into a dead pipe and stays
   * in the picture. `GET computers/:id/windows` asks the machine and is the
   * authority on the present; this is what makes a later `window.closed`
   * correlatable.
   */
  windows?: GuestWindow[];
  /**
   * How many {@link windows} entries this client could not use, or `null` when
   * it used them all.
   *
   * `Listing.incomplete`'s spelling and its promise: presence says the array
   * above is shorter than what the host answered with, and the number is
   * detail, so `null` has to mean that collection was whole. Its own field
   * rather than one shared with {@link watchingIncomplete}, because a listing's
   * count can be a single number only by describing a single collection — one
   * shared between two of them tells a caller checking `watching` that its
   * nominations were dropped when the bad row was a window, which is the one
   * conclusion this frame is read to reach.
   *
   * `0` is the one count that is not a count: it means the host sent a
   * `windows` that is not an array at all, so the shortfall is real and
   * unsizeable — see {@link toHello}.
   */
  windowsIncomplete: number | null;
  /**
   * The trees this stream will report file changes under, or `undefined`.
   *
   * ABSENT when nothing was nominated, which is the platform saying no
   * `file.changed` can arrive on this socket at all — `file.changed` is the one
   * type that never comes unasked. Nominate with
   * {@link EventStreamOptions.watch}.
   *
   * Read it rather than assuming: each entry's `path` is the nomination as this
   * host normalised it and is the form every event carries, and its `armed`
   * says whether that tree is live already or has an `armed` event still to
   * come. See {@link WatchedTree}.
   *
   * This is the frame's answer AT CONNECT and stays it. The markers that arrive
   * afterwards move {@link ComputerEvents.watching}, which is the one to read
   * for what is true now.
   */
  watching?: WatchedTree[];
  /**
   * How many {@link watching} entries this client could not use, or `null` when
   * it used them all.
   *
   * {@link windowsIncomplete}'s rule, over the collection a caller compares
   * against what it nominated: this is the count to check before reading
   * `watching.length` as what the host accepted, and a window it could not read
   * does not move it.
   */
  watchingIncomplete: number | null;
  raw: Record<string, unknown>;
};

/** A number, or `undefined` for anything that is not one. */
const int = (v: unknown): number | undefined => {
  // The string branch goes through {@link decimal} rather than `Number()`, so
  // this file reads a stringified sequence the way models.ts reads a
  // stringified pid — one rule for what the text of a number is, in the one
  // notation this wire uses.
  const n = typeof v === 'number' ? v : typeof v === 'string' ? decimal(v) : undefined;
  if (n === undefined) return undefined;
  // An INTEGER, not merely a finite number, because every field this reads is
  // one: a sequence, a pid, a second count. `toBackgroundExec` already refuses
  // a non-integer pid, and a `91.5` reaching `ev.pid` would fail the
  // `ev.pid === job.pid` comparison the whole `process.exited` wait is built
  // on — silently, and looking like a command that never ended.
  return Number.isInteger(n) ? n : undefined;
};

/** A string, or `undefined` for anything that is not one. Empty counts as absent. */
const text = (v: unknown): string | undefined =>
  typeof v === 'string' && v !== '' ? v : undefined;

const stringList = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? v.filter((e): e is string => typeof e === 'string') : undefined;

/**
 * One text frame, as a {@link ComputerEvent}.
 *
 * `undefined` for `hello`, which is state rather than an event and is read by
 * {@link toHello}, and for anything that is not an object at all. Every other
 * frame comes through with its `type` intact, whether or not this build has
 * heard of it — the reference asks a client to ignore an unrecognised type, and
 * a client cannot ignore what it was never handed.
 */
export function toComputerEvent(frame: unknown): ComputerEvent | undefined {
  if (!isRecord(frame)) return undefined;
  const type = typeof frame.type === 'string' ? frame.type : '';
  if (!type || type === 'hello') return undefined;
  const data = isRecord(frame.data) ? frame.data : {};
  const ev: ComputerEvent = {
    type,
    // `''` rather than the clock. `at` is documented as the platform's own
    // timestamp, and a `new Date()` put there is indistinguishable from one —
    // so a frame that carried no time would have this client's wall clock read
    // back as the platform's. `closed` and `capabilities` legitimately have no
    // `at` at all. Empty is the same non-answer `cursor` gives.
    at: typeof frame.at === 'string' ? frame.at : '',
    computer: typeof frame.computer === 'string' ? frame.computer : '',
    seq: int(frame.seq),
    cursor: typeof frame.cursor === 'string' ? frame.cursor : '',
    source: typeof frame.source === 'string' ? frame.source : 'daemon',
    data,
  };
  switch (type) {
    case 'window.opened':
    case 'window.focused':
      ev.window = toGuestWindow(data);
      break;
    case 'window.closed':
    case 'window.blurred':
      ev.windowId = text(data.id);
      break;
    case 'process.exited': {
      ev.pid = int(data.pid);
      // Classified with `said`, like every other wire boolean in this SDK
      // (OPL-3850), rather than `=== true`. The polarity matters more here than
      // it does on `hello.ready`: a `lost` this client cannot read is a command
      // whose outcome is unknown, and calling that `false` presents it as one
      // that finished.
      const lost = said(data.lost);
      const code = int(data.exit_code);
      // `lost` and `exit_code` are exclusive on the wire and stay exclusive
      // here: a truthy `lost` beside a number would hand a caller both an exit
      // code and a statement that there is none.
      //
      // The reverse does NOT hold, and the type says so rather than this
      // inventing it. A frame with neither is a malformed one, and answering it
      // with `lost: true` would be this client asserting the guest lost track
      // of a command nobody said that about. `exitCode` is undefined whenever
      // no readable code arrived; `lost` is true only where the platform said
      // it.
      ev.lost = lost;
      ev.exitCode = lost ? undefined : code;
      break;
    }
    case 'clipboard.changed':
      ev.selection = text(data.selection);
      break;
    case 'file.changed': {
      ev.watch = text(data.watch);
      ev.path = text(data.path);
      ev.kind = text(data.kind);
      // Only where there is a path for it to describe. `dir` is present on the
      // wire exactly when the thing that changed is a directory, so `false` is
      // the right answer for a change to a file — and no answer at all is the
      // right one for the two shapes that name no file, where a `false` would
      // be this client describing something the frame never mentioned.
      if (ev.path !== undefined) ev.dir = said(data.dir);
      // TRUE or nothing. The platform sends `armed` only to announce a tree
      // going live and never sends a disarming, so a `false` here would be an
      // event this stream invented. See ComputerEvent.armed.
      if (said(data.armed)) ev.armed = true;
      // `lost` on the wire, `lostReason` here, because `lost` on this envelope
      // is already `process.exited`'s boolean. See ComputerEvent.lostReason.
      ev.lostReason = text(data.lost);
      break;
    }
    case 'computer.started':
    case 'computer.stopped':
    case 'computer.suspended':
      ev.status = text(data.status);
      ev.previous = text(data.previous);
      break;
    case 'computer.idle':
      ev.idleSeconds = int(data.idle_seconds);
      break;
    case 'gap':
      ev.oldestCursor = text(data.oldest_cursor);
      ev.detail = text(data.detail);
      break;
    case 'closed':
      // Not an event frame: `detail` sits at the top level beside `type`, and
      // there is no cursor, sequence or source to read.
      ev.detail = text(frame.detail);
      break;
    case 'capabilities':
      ev.detail = text(frame.detail);
      ev.events = stringList(frame.events);
      break;
    default:
      break;
  }
  // A statement ABOUT the stream is not a position IN it, and the envelope has
  // to say so however the host spelled it. The platform shipped a gap carrying
  // `"seq":0` once, and a client applying the obvious rule — ignore anything
  // not newer than the last sequence I saw — discarded the one frame that
  // reports unrecoverable loss. Copying that zero through would leave this
  // type's own promise ("Absent is what it means") false against exactly the
  // build that made the promise necessary.
  if (STREAM_FRAME_TYPES.includes(type)) ev.seq = undefined;
  return ev;
}

/**
 * One opening-frame collection, and how short reading it left it.
 *
 * An entry is DROPPED and counted, never kept as a placeholder. A row that is
 * not an object has nothing to decode; a row that decodes to no identity — a
 * window with no `id`, a tree with no `path` — is worse, because it survives as
 * something a caller can hold and never match: a nomination of
 * `/home/user/project` compared against `''` finds nothing, and the frame that
 * handed it over said it was whole. Whatever its shape was on the wire, an
 * entry that names nothing is an entry short, so it is counted as one — the
 * asymmetry with {@link toWindowListing}, which refuses a listing outright over
 * exactly that row, is narrowed to what a stream can afford rather than left
 * open.
 *
 * Not an array at all is a shortfall this client cannot SIZE, so it reports the
 * `0` a listing reports for a response with no body: the collection stays
 * `undefined` — it says nothing, which is honest, where `[]` would be this
 * decoder claiming the desktop is empty — and the count is what separates that
 * silence from the host's own. The platform does not produce this shape:
 * the platform sends `[]` for an empty set and the watch frames only run
 * under a non-empty one, so this is a guard rather than a live hazard, and it
 * is here because a frame arriving through a proxy is not a frame this daemon
 * wrote. `null` counts as absent for the same reason — it is JSON's own way of
 * saying nothing, not a collection gone missing.
 */
function helloRows<T>(
  rows: unknown,
  decode: (row: Record<string, unknown>) => T,
  names: (decoded: T) => boolean,
): { items: T[] | undefined; incomplete: number | null } {
  if (rows == null) return { items: undefined, incomplete: null };
  if (!Array.isArray(rows)) return { items: undefined, incomplete: 0 };
  const items = rows.filter(isRecord).map(decode).filter(names);
  return { items, incomplete: shortfall(rows.length - items.length) };
}

/** The opening frame, or `undefined` for anything that is not one. */
export function toHello(frame: unknown): Hello | undefined {
  if (!isRecord(frame) || frame.type !== 'hello') return undefined;
  const windows = helloRows(frame.windows, toGuestWindow, (w) => w.id !== '');
  const watching = helloRows(frame.watching, toWatchedTree, (t) => t.path !== '');
  return {
    computer: typeof frame.computer === 'string' ? frame.computer : '',
    cursor: typeof frame.cursor === 'string' ? frame.cursor : '',
    // TRUE only. A readiness nobody claimed is a readiness to wait for, which
    // is the recoverable half of being wrong: waiting on a desktop that is up
    // ends at the caller's timeout, while concluding a desktop is up because a
    // field was malformed hands an agent a screen that is still booting.
    ready: frame.ready === true,
    events: stringList(frame.events) ?? [],
    windows: windows.items,
    // An entry this client cannot use is dropped rather than refused, and the
    // shortfall is SAID rather than left in the arithmetic. Refusing the frame
    // — which is what `toWindowListing` does with the same class of garbage —
    // ends a connection over one unreadable entry in an opening frame, and
    // takes every event that would have come after it with it; the listing's
    // reading is the right one here, because a caller who is told the picture
    // is short can re-read `computers/:id/windows` and carry on.
    //
    // PER COLLECTION, which is the half a single count could not do. These are
    // two independent answers — a window the host could not describe says
    // nothing about the trees a caller nominated — so one number over both had
    // a caller following the documented rule ("check this before reading
    // `watching.length`") concluding its nominations were dropped over a bad
    // window row.
    windowsIncomplete: windows.incomplete,
    watching: watching.items,
    watchingIncomplete: watching.incomplete,
    raw: { ...frame },
  };
}

/**
 * One `hello.watching` entry.
 *
 * `armed` is TRUE ONLY, for the reason {@link toHello} reads `ready` that way
 * and it is the same split: an unreadable field must not be read as a tree that
 * is live. Wrong in that direction, a client takes silence for "nothing has
 * changed" over a tree nothing is watching yet, and never finds out. Wrong in
 * the other, it waits for an `armed` event — which ends at a caller's timeout,
 * and which the platform may well be about to send anyway.
 *
 * The empty `path` this answers for a row that named none is a value {@link
 * toHello} drops and counts rather than hands on: a tree nobody can name is a
 * tree nobody can match an event against.
 */
function toWatchedTree(entry: Record<string, unknown>): WatchedTree {
  return { path: text(entry.path) ?? '', armed: entry.armed === true };
}

// --- the socket -------------------------------------------------------------

/**
 * The part of a `WebSocket` this SDK uses.
 *
 * Structural rather than the DOM type, so that the global one Node 22 ships,
 * the `ws` package's, and a test's stand-in all satisfy it without any of them
 * being imported here. Nothing in this file sends: the stream is one-way, and
 * the reference says nothing a client writes to it means anything.
 */
export type EventSocket = {
  addEventListener(type: 'open', fn: () => void): void;
  addEventListener(type: 'message', fn: (ev: { data: unknown }) => void): void;
  addEventListener(type: 'error', fn: () => void): void;
  addEventListener(type: 'close', fn: () => void): void;
  /**
   * Detach the message listener, when the implementation has one.
   *
   * OPTIONAL, so that a `webSocket` factory written against the four methods
   * above still satisfies this type. The global `WebSocket` has it, which is
   * the implementation that needs it: `close()` is asynchronous, the socket
   * sits in CLOSING while frames already buffered still dispatch, and
   * {@link EventStreamOptions.maxQueued} promises that closing means nothing
   * more can arrive. Without this that promise held only against a test double
   * that stopped delivering the instant it was closed.
   *
   * Only `message` is ever detached. The `close` listener is what pushes the
   * `end` the read loop stops on, so removing that one would trade a bounded
   * queue for a loop that never finishes.
   */
  removeEventListener?(type: 'message', fn: (ev: { data: unknown }) => void): void;
  close(): void;
};

/**
 * How {@link ComputerEvents} opens a socket. Defaults to the global `WebSocket`.
 *
 * `protocols`, when it is passed, is the list to offer in the handshake —
 * `mandala.v1` and the `mandala.auth.` entry that carries the credential — and
 * the URL it comes with has no `token`: open it as
 * `new WebSocket(url, protocols)`. It is passed on a computer whose sockets
 * take the credential that way (`vnc.subprotocolAuth`) when the stream was
 * opened with `webSocketProtocols: true`, and whenever the URL the platform
 * returned carries no `token` (then it is the only place the credential is).
 *
 * Otherwise a factory is handed the URL as the platform returned it, with its
 * `?token=`, and no `protocols`, as before 0.34.0. That form is deprecated, and
 * refused by the platform from 2027-01-11; see `webSocketProtocols`.
 */
export type EventSocketFactory = (url: string, protocols?: string[]) => EventSocket;

/**
 * The global `WebSocket`, refused by name when this Node is too old to have one.
 *
 * A dependency-free package is the whole reason this is not `ws`: a websocket
 * library would be this SDK's only runtime dependency, carried by every user of
 * it for the sake of one method. Node 22 is where the global landed, which is
 * what `engines` already says — and `mandala terminal` has required the same global
 * since it shipped.
 */
export const globalEventSocket: EventSocketFactory = (url, protocols) =>
  openGlobalEventSocket(url, protocols);

/**
 * The global `WebSocket` with the subprotocols to offer, when there are any.
 * What {@link ComputerEvents} calls on its default path.
 */
function openGlobalEventSocket(url: string, protocols?: string[]): EventSocket {
  if (typeof WebSocket === 'undefined') {
    throw new MandalaError(
      'this Node has no global WebSocket — the event stream needs Node 22 or newer, or a ' +
        'webSocket factory passed to events()',
    );
  }
  return (protocols ? new WebSocket(url, protocols) : new WebSocket(url)) as unknown as EventSocket;
}

export type EventStreamOptions = {
  /**
   * Resume from a cursor you kept, instead of joining at the head.
   *
   * What survives a process restart. Passing the cursor of the last event you
   * acted on is what makes "the command finished while we were down" arrive
   * rather than go unmentioned; if this host can no longer replay that far you
   * get a `gap` event, which is the same news said honestly.
   */
  since?: string;
  /**
   * Directories inside the guest to be told about changes under, as
   * `file.changed` events.
   *
   * The one thing on this stream that has to be ASKED for. Without a nomination
   * no `file.changed` can arrive at all, so this is a stream option rather than
   * an event type to watch for and hope — and it is fixed for the life of the
   * subscription, re-sent on every reconnect, because a socket that came back
   * without it would go quiet rather than fail.
   *
   * ```ts
   * const stream = c.events({ watch: '/home/user/project' });
   * for await (const ev of stream) {
   *   if (ev.type !== 'file.changed') continue;
   *   if (ev.armed) continue;                  // live from here on
   *   if (ev.lostReason) continue;             // my picture of the tree is wrong
   *   console.log(ev.kind, ev.path);
   * }
   * ```
   *
   * Absolute paths, and at most {@link MAX_WATCHES} of them — both refused here
   * rather than on the wire, where the platform's `400` reaches a websocket
   * client as a socket that opens and then says nothing.
   *
   * **Match on what you were given, not on what you sent.** The host normalises
   * a nomination — a trailing slash and a `.` segment are cleaned away — and
   * the cleaned form is what every event carries in {@link ComputerEvent.watch}.
   * {@link ComputerEvents.watching} is the answer, per tree.
   *
   * **And wait for `armed` before you read silence as "nothing changed".** A
   * tree is not being watched the moment `hello` accepts it; see
   * {@link WatchedTree.armed}, which is the state, and
   * {@link ComputerEvent.armed}, which is the transition.
   *
   * Nominate the NARROWEST tree you can. A home directory under a build is
   * thousands of changes a second, and the replay history this stream keeps is
   * per computer and shared with every other subscriber to it — so a broad
   * watch spends the history a client resuming with a cursor needs. A computer
   * watches at most 32 distinct trees across every stream open on it, and a
   * nomination past that is refused on the upgrade.
   */
  watch?: string | readonly string[];
  /**
   * Reopen the socket when it drops, resuming from the last event you consumed.
   * On by default, and it is most of what this class is for.
   *
   * A socket dies on every power transition, and a restart rotates the desktop
   * credential — so each reconnect re-reads the computer for a fresh
   * `events_url` rather than reusing the one that is now a 401 nobody can
   * explain.
   *
   * Turn it off and the iteration ends when the socket does, which is the right
   * shape for a caller running their own supervision.
   *
   * A `closed` frame is not treated differently from a socket that simply
   * died, and that is deliberate. The reference says the sentence in it is the
   * difference between a socket worth reopening at once and one that is not —
   * but matching on prose is a client depending on wording, and the same
   * question is answered by the reconnect itself: the fresh
   * `GET computers/:id` it makes first either hands back a URL, or fails in a
   * way that ends the stream. A computer this host no longer holds because it
   * MOVED gets the new host's URL and carries on, which no reading of the
   * sentence would have achieved; one that is gone answers 404, which ends it.
   */
  reconnect?: boolean;
  /** First backoff step, doubling up to {@link maxBackoffMs}. */
  backoffMs?: number;
  maxBackoffMs?: number;
  /**
   * Give up after this many CONSECUTIVE failures to deliver an event. `0` never gives up.
   *
   * Consecutive, so a stream that has been up for a week and drops twice has
   * not failed twice: a connection that delivers an event resets the count.
   */
  maxRetries?: number;
  /** Milliseconds to wait for the handshake and the opening frame. */
  connectTimeoutMs?: number;
  /**
   * How many frames may sit unread before this stream reopens itself.
   *
   * A websocket cannot be paused, so frames arrive whether or not the loop
   * consuming them is keeping up, and something has to bound that. Dropping
   * the oldest would be this SDK inventing the silent loss the whole stream
   * exists to prevent. What happens instead is that the SOCKET is closed the
   * moment the queue crosses this line: nothing more can arrive, everything
   * already queued is still delivered, and the reconnect that follows resumes
   * from wherever the caller had got to by then. Nothing is lost and nothing
   * is sent twice.
   *
   * The host reaches the same conclusion about a subscriber that has stopped
   * reading and puts it down with a `closed` frame saying so; this is that
   * policy on the near side of the socket, where the queue actually is. A
   * consumer that is permanently too slow will churn between the two, which is
   * a true statement about the consumer rather than something to hide.
   */
  maxQueued?: number;
  /**
   * Called with each connection's opening frame, before any of that
   * connection's events are yielded.
   *
   * What it is for is a wait that cannot end. `hello` names the event types
   * THIS computer can emit, and a caller waiting for one it does not name is
   * waiting for something the platform has already said will not arrive —
   * which is indistinguishable, from inside a `for await`, from a desktop that
   * is merely slow. This is the one place that answer is available before the
   * first event.
   *
   * Called again on every reconnect, because the answer can change: a computer
   * stopped and started under an open socket can acquire the channel its
   * watcher runs over. It runs inside the stream's own machinery, so anything
   * it throws would be caught by the reconnect logic and read as a connection
   * that failed — call {@link ComputerEvents.close} and remember the reason
   * instead.
   */
  onConnect?: (hello: Hello) => void;
  /** Swap in a websocket implementation. Defaults to {@link globalEventSocket}. */
  webSocket?: EventSocketFactory;
  /**
   * Hand a {@link webSocket} factory the credential in the subprotocol list
   * rather than in the URL, wherever the computer's sockets take it there
   * (`vnc.subprotocolAuth`): the factory is called as `(url, protocols)` with
   * `token` out of the URL, exactly as the default path opens its own socket.
   *
   * Off by default, because a factory written before 0.34.0 ignores a second
   * argument and would then open a URL with no credential. Turn it on once
   * your factory passes `protocols` to its socket; from 2027-01-11 the
   * platform refuses the `?token=` form a factory is otherwise handed. A URL
   * the platform returned with no `token` at all is handed over with its
   * `protocols` either way, since there is no URL form to keep.
   */
  webSocketProtocols?: boolean;
  /** Stops the stream. The iteration ends; it does not throw. */
  signal?: AbortSignal;
};

/** Defaults, exported so a caller can see what they are overriding. */
export const EVENT_STREAM_DEFAULTS = {
  reconnect: true,
  backoffMs: 500,
  maxBackoffMs: 15_000,
  maxRetries: 0,
  connectTimeoutMs: 15_000,
  maxQueued: 4_096,
} as const;

/**
 * How a stream gets a URL, and a fresh one on every reconnect.
 *
 * A function rather than a string, because the credential in `events_url` is
 * rotated by a restart — and a restart is one of the ordinary reasons the
 * socket dropped in the first place. Reusing the URL that was open a second ago
 * is how a reconnect turns into a 401 that looks like a bug in this file.
 */
export type EventUrlSource = (signal?: AbortSignal) => Promise<string | EventUrl>;

/**
 * An `events_url` and, from the same answer, whether the computer's sockets
 * take the credential in a subprotocol entry (`vnc.subprotocolAuth`).
 * A bare string is the URL form.
 */
export type EventUrl = {
  url: string;
  subprotocolAuth: boolean;
  /**
   * The socket's credential, from the field that carries it (`vnc.token`).
   *
   * Sent in the `mandala.auth.` entry where `subprotocolAuth` is true, in
   * preference to a `token` in {@link url}; that is what lets a URL with no
   * `token` open. Absent, the credential is read from the URL's `token`, as
   * before 0.34.0.
   */
  credential?: string;
};

/**
 * Why the handshake failed, worked out after the fact.
 *
 * A websocket that is refused tells its client nothing. Measured on Node 22 and
 * on Node 26: a 409, a 401 and a TCP reset all arrive as an `error` event
 * carrying a `TypeError` whose message is the empty string, followed by `close`
 * with code 1006 — the status line and the body the platform wrote are not
 * exposed anywhere on the `WebSocket` API. So the three refusals the reference
 * names (`409` with `resume_required` on a suspended computer, `409` with
 * `reason: "unavailable"` on a stopped one, and a `409` with no `reason` for a
 * stream past 8 open on one computer or 128 per account on one server) cannot
 * be read off the failure.
 *
 * The first two can be read off the COMPUTER, which is what this does: one
 * `GET computers/:id` on the failure path, and the state it answers with is
 * what the message says. Inference, and named as such wherever it is reported —
 * but the alternative is "the connection failed" about a machine somebody
 * suspended, which is a true sentence that helps nobody.
 *
 * The third cannot: the computer reads `running`, exactly as it does for a
 * rotated credential or a host that dropped one connection. So a refusal on a
 * running computer is marked with {@link refusedWhileRunning} and retried, and
 * the stream settles after {@link RUNNING_REFUSALS_TO_SETTLE} of them in a row —
 * see where `#run` counts them.
 */
export type EventRefusal = (signal?: AbortSignal) => Promise<Error>;

type Frame =
  | { kind: 'frame'; value: unknown }
  | { kind: 'event'; value: ComputerEvent }
  | { kind: 'end' }
  | { kind: 'error'; err: Error };

/**
 * A one-writer, one-reader queue between the socket's listeners and the loop.
 *
 * The socket delivers in a listener and the caller pulls in a `for await`, and
 * those are two different clocks. Frames are never dropped here — see
 * {@link EventStreamOptions.maxQueued} for what happens when the reader cannot
 * keep up, which is a decision made in the loop rather than silently in a
 * buffer.
 */
class Frames {
  #items: Frame[] = [];
  #wake?: () => void;
  #full = false;

  /**
   * @param cap how many may sit unread before `onFull` is raised.
   * @param onFull raised ONCE, from inside the push that crossed the line —
   *   which is the only moment that can act on it. The reader is parked at a
   *   `yield` while a slow consumer thinks, so a check made when the loop next
   *   runs is a check made after the growth it was meant to bound.
   */
  constructor(
    private readonly cap: number,
    private readonly onFull: () => void,
  ) {}

  get size(): number {
    return this.#items.length;
  }

  /** Whether the cap was ever crossed — see the note in {@link push}. */
  get overflowed(): boolean {
    return this.#full;
  }

  push(f: Frame): void {
    // Refused once the cap has been crossed — and only for the two kinds that
    // carry DATA. `end` and `error` are how the read loop learns the socket is
    // finished, so a cap that swallowed those would bound the queue by hanging
    // the caller.
    //
    // Refusing is not the silent loss `maxQueued` was written to avoid, and the
    // cursor is why: it advances at the YIELD, never on arrival, so a frame
    // turned away here was never handed to anybody, the position never reached
    // it, and the reconnect that follows asks for it again. Everything already
    // queued is still delivered, exactly as the option promises.
    //
    // The listener is detached at the same moment, so on the global WebSocket
    // this is the second lock rather than the only one. It is the only one for
    // a `webSocket` factory that has no `removeEventListener`.
    if (this.#full && (f.kind === 'frame' || f.kind === 'event')) return;
    this.#items.push(f);
    const wake = this.#wake;
    this.#wake = undefined;
    wake?.();
    if (!this.#full && this.#items.length > this.cap) {
      this.#full = true;
      this.onFull();
    }
  }

  /** Release unread payloads and wake a reader when the stream permanently stops. */
  clear(): void {
    this.#items = [];
    const wake = this.#wake;
    this.#wake = undefined;
    wake?.();
  }

  /** The next frame, or `undefined` when `stopped()` becomes true first. */
  async take(stopped: () => boolean): Promise<Frame | undefined> {
    for (;;) {
      if (stopped()) return undefined;
      const next = this.#items.shift();
      if (next) return next;
      await new Promise<void>((resolve) => {
        // Re-checked inside, because both conditions can become true between
        // the check above and this line — and a reader parked on a wake that
        // has already happened never returns.
        if (this.#items.length > 0 || stopped()) return resolve();
        this.#wake = resolve;
      });
    }
  }
}

/**
 * A computer's event stream: an async iterable that reconnects, keeps the
 * cursor, and answers what the opening frame said.
 *
 * Single-consumer. One socket, one queue, one position — a second `for await`
 * over the same object would split the events between the two loops rather than
 * give each of them all, which is not what anybody writing the second loop
 * means, so it is refused instead.
 *
 * ```ts
 * for await (const ev of computer.events()) {
 *   if (ev.type === 'process.exited' && ev.pid === job.pid) break;
 * }
 * ```
 *
 * Breaking out closes the socket: the loop calls `return()` on the generator
 * and the `finally` there releases it. So does {@link close}, for a caller who
 * is not in a loop.
 */
export class ComputerEvents implements AsyncIterable<ComputerEvent> {
  readonly #url: EventUrlSource;
  readonly #refusal: EventRefusal;
  readonly #reconnect: boolean;
  readonly #backoffMs: number;
  readonly #maxBackoffMs: number;
  readonly #maxRetries: number;
  readonly #connectTimeoutMs: number;
  readonly #maxQueued: number;
  readonly #watch: readonly string[];
  readonly #webSocket: EventSocketFactory;
  /** True when no factory was passed, so this stream opens its own sockets. */
  readonly #ownSocket: boolean;
  /** True when the caller's factory takes `(url, protocols)`. */
  readonly #factoryProtocols: boolean;
  readonly #onConnect?: (hello: Hello) => void;
  readonly #signal?: AbortSignal;
  readonly #stop = new AbortController();

  #iterated = false;
  #closed = false;
  #socket?: EventSocket;
  #frames?: Frames;
  /** The position to resume from: after the last event YIELDED, never received. */
  #cursor?: string;
  /** Readiness inferred from an opening frame but not yet handed to the caller. */
  #pendingReady = false;
  #detachMessage?: () => void;
  #hello?: Hello;
  #types?: string[];
  #watching?: WatchedTree[];

  /** @internal — obtain one from `Computer.events()`. */
  constructor(url: EventUrlSource, refusal: EventRefusal, opts: EventStreamOptions = {}) {
    this.#url = url;
    this.#refusal = refusal;
    this.#reconnect = opts.reconnect ?? EVENT_STREAM_DEFAULTS.reconnect;
    this.#backoffMs = opts.backoffMs ?? EVENT_STREAM_DEFAULTS.backoffMs;
    this.#maxBackoffMs = opts.maxBackoffMs ?? EVENT_STREAM_DEFAULTS.maxBackoffMs;
    this.#maxRetries = opts.maxRetries ?? EVENT_STREAM_DEFAULTS.maxRetries;
    this.#connectTimeoutMs = opts.connectTimeoutMs ?? EVENT_STREAM_DEFAULTS.connectTimeoutMs;
    this.#maxQueued = opts.maxQueued ?? EVENT_STREAM_DEFAULTS.maxQueued;
    // Checked in the constructor, beside the numbers and for the same reason:
    // a nomination the platform will refuse is worth saying before a socket is
    // opened, and the refusal it would draw carries nothing a client can read.
    this.#watch = checkWatches(watchList(opts.watch));
    this.#webSocket = opts.webSocket ?? globalEventSocket;
    this.#ownSocket = this.#webSocket === globalEventSocket;
    this.#factoryProtocols = opts.webSocketProtocols === true;
    this.#onConnect = opts.onConnect;
    this.#signal = opts.signal;
    // Refused before a socket is opened, for the reason `checkWait` refuses its
    // own numbers there: `setTimeout(fn, NaN)` fires at once, so a non-finite
    // backoff is an unthrottled reconnect loop against the platform, and a
    // non-finite connect timeout is a handshake nobody ever gives up on.
    checkStreamNumbers({
      backoffMs: this.#backoffMs,
      maxBackoffMs: this.#maxBackoffMs,
      maxRetries: this.#maxRetries,
      connectTimeoutMs: this.#connectTimeoutMs,
      maxQueued: this.#maxQueued,
    });
    // An EMPTY `since` is the absence of one, not a position. Stored as it
    // arrived it was set as far as the hello frame's adoption test could tell
    // — `if (this.#cursor === undefined)` — and falsy as far as `withCursor`
    // could tell, so it was never put on the URL either. The stream believed it
    // held a position, refused the one the platform offered, and rejoined at
    // the head on every reconnect, replaying events the caller had already been
    // given. `?? ''` on a caller's own option is how one arrives (OPL-4215).
    this.#cursor = opts.since || undefined;
  }

  /**
   * The opening frame of the connection currently open, or `undefined` before
   * the first one lands.
   *
   * Replaced on every reconnect, so {@link windows} is the desktop as of the
   * newest connection — and `undefined` there when that connection resumed from
   * a cursor, which is the platform saying "you already hold this picture"
   * rather than "nothing is open".
   */
  get hello(): Hello | undefined {
    // A COPY, for the reason `eventTypes` and `windows` are each copied — and
    // this getter is why those two copies were not enough on their own. Both
    // guard one array against a caller who edits what they were handed;
    // `hello` used to return the frame those arrays live ON, so
    // `stream.hello.events.push('window.opened')` reached the vocabulary
    // through the one door nobody had shut. That list decides whether a wait
    // can ever end, and `waitFor` is the caller that asks.
    //
    // Shallow, and the arrays by hand: the windows inside are the decoder's own
    // objects and are deliberately not deep-copied, as `windows` says.
    const h = this.#hello;
    if (!h) return undefined;
    return {
      ...h,
      events: [...h.events],
      windows: h.windows ? [...h.windows] : undefined,
      watching: copyWatching(h.watching),
    };
  }

  /**
   * What this computer can emit, as last stated: the opening frame's list,
   * replaced by any `capabilities` frame since.
   *
   * The one thing worth checking it for is a wait that cannot end. An image
   * built without the X bindings the watcher needs emits no `window.*` and no
   * `computer.ready`, and a caller waiting on one of those is waiting for
   * something the platform has already said will not arrive.
   */
  get eventTypes(): string[] | undefined {
    // A COPY. The array behind this is `hello.events`, which is what decides
    // whether a wait can end — `waitFor` refuses a type that is not in it — so
    // handing out the live one lets `stream.eventTypes.push('window.opened')`
    // talk a wait into hanging on a machine that cannot produce the event.
    return this.#types ? [...this.#types] : undefined;
  }

  /**
   * The trees this stream nominated and what is true of them NOW, or
   * `undefined` when it nominated none.
   *
   * The thing to read before matching a `file.changed`, and before reading
   * silence: each entry's `path` is the nomination as the HOST spelled it,
   * which is the form the events carry, and its `armed` says whether that tree
   * is being watched.
   *
   * State rather than the opening frame's claim, because arming is announced
   * ONCE and is never restated to a client that has already been told. A list
   * that only ever reported `hello` would answer `false` for the rest of the
   * stream's life about a tree that went live a second later. So an `armed`
   * event moves the entry to live, and the one loss that means the tree is not
   * being watched — `unwatchable` — moves it back; `flood` and `budget` leave
   * it, because under those the tree IS watched and is merely being reported
   * incompletely.
   *
   * This is the live answer and {@link hello}'s `watching` is the frame's, the
   * same way {@link eventTypes} is live and `hello.events` is the frame's. Read
   * this one to decide what silence means; read that one to see what the
   * connection was told when it joined.
   *
   * `undefined` until the first opening frame lands, which is when the socket
   * is opened — and the socket is opened by the first pull on the iterator. To
   * read the answer before that, or on a computer that may say nothing for a
   * while, use {@link EventStreamOptions.onConnect}, which is handed the same
   * frame:
   *
   * ```ts
   * const stream = c.events({
   *   watch: '/home/user/project/',
   *   onConnect: (hello) => console.log(hello.watching),
   * });                                 // [{ path: '/home/user/project', armed: false }]
   * ```
   *
   * Reset by every reconnect to what that connection's opening frame said,
   * because arming is answered per connection: a tree that was `false` on the
   * connection that dropped can be `true` on the one that replaced it, and no
   * event says so.
   */
  get watching(): WatchedTree[] | undefined {
    // A copy of the array AND of the entries — see `copyWatching`, which is
    // why this one goes deeper than `windows` does. Shared, an entry handed to
    // a caller was the same object `#hello` holds and the one `onConnect` was
    // given, so editing it changed what the next read of any of the three said.
    return copyWatching(this.#watching);
  }

  /** The desktop the newest connection joined, when it was sent one. */
  get windows(): GuestWindow[] | undefined {
    // A copy of the array, for the reason `eventTypes` is copied. The windows
    // in it are the decoder's own objects and are not deep-copied: `raw` is
    // already a per-window copy, and a caller who edits a window they were
    // handed has changed their own record of it, not this stream's next answer.
    return this.#hello?.windows ? [...this.#hello.windows] : undefined;
  }

  /**
   * The position after the last event this stream YIELDED — what a reconnect
   * resumes from, and what to store if you keep your own place.
   *
   * Advanced at the yield rather than on arrival, which is the whole of why a
   * reconnect does not lose the frames that were sitting unread in the queue:
   * they were never consumed, so the position never moved past them.
   */
  get cursor(): string | undefined {
    return this.#cursor;
  }

  /** Stop the stream and release the socket. Safe to call more than once. */
  close(): void {
    this.#closed = true;
    this.#stop.abort();
    this.#shutSocket();
    // Permanent shutdown discards unread frames. Overflow only shuts the
    // socket, leaving its admitted queue to drain before resuming the cursor.
    this.#frames?.clear();
    this.#frames = undefined;
  }

  #stopped(): boolean {
    return this.#closed || this.#signal?.aborted === true;
  }

  #shutSocket(): void {
    const sock = this.#socket;
    this.#socket = undefined;
    const detach = this.#detachMessage;
    this.#detachMessage = undefined;
    if (!sock) return;
    // BEFORE the close, and that order is the point: `close()` only starts the
    // handshake, and everything the socket has already buffered dispatches
    // while it is still CLOSING. Taken off first, none of it reaches the queue.
    detach?.();
    try {
      sock.close();
    } catch {
      // A socket that is already gone is the state this is trying to reach.
    }
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<ComputerEvent> {
    if (this.#iterated) {
      throw new MandalaError(
        'this event stream is already being consumed — open a second one with events() ' +
          'rather than iterating this one twice',
      );
    }
    this.#iterated = true;
    // A reader parked on the queue is woken by a frame arriving and by nothing
    // else, so an abort has to reach it deliberately. Without this a stream
    // whose caller gave up — every `waitFor` that times out, among others —
    // sits in `Frames.take` forever on a socket that is perfectly healthy and
    // simply has nothing to say.
    const onAbort = () => this.close();
    this.#signal?.addEventListener('abort', onAbort, { once: true });
    try {
      yield* this.#run();
    } finally {
      this.#signal?.removeEventListener('abort', onAbort);
      this.close();
    }
  }

  async *#run(): AsyncGenerator<ComputerEvent> {
    let failures = 0;
    // Refused upgrades in a row on a computer that read `running` afterwards.
    // Separate from `failures`, and deliberately: `maxRetries` is the caller's
    // number and defaults to "never give up", while this is the one failure
    // that reconnecting cannot clear — see RUNNING_REFUSALS_TO_SETTLE.
    let refusedRunning = 0;
    // Capped from the FIRST sleep, and from every RESET of it. The doubling
    // below is clamped to `maxBackoffMs`; the starting value was taken raw in
    // both places it is set, so a caller who set both got a wait past the
    // ceiling they had just named — `checkStreamNumbers` validates each of
    // these numbers independently and never compares the two. Named once
    // rather than clamped at each site, because the two sites drifting apart
    // is how the first fix for this missed the second one (OPL-4215).
    const first = Math.min(this.#backoffMs, this.#maxBackoffMs);
    let backoff = first;
    for (;;) {
      if (this.#stopped()) return;
      // Closing the socket is the whole response to a queue that is filling:
      // it stops more arriving without discarding what has, and the `end` the
      // close produces sits behind the backlog rather than in front of it.
      const frames = new Frames(this.#maxQueued, () => this.#shutSocket());
      this.#frames = frames;
      // Events this connection actually handed to the caller. What resets the
      // failure count, and it is deliberately not "the handshake succeeded": a
      // host that accepts a socket and drops it a millisecond later succeeds at
      // every handshake, so a reset there is a reconnect loop that can never
      // reach `maxRetries` and never backs off. A connection that delivered
      // something was a working connection; one that did not is an attempt.
      let delivered = 0;
      try {
        await this.#connect(frames);
      } catch (err) {
        this.#shutSocket();
        if (this.#stopped()) return;
        // A refusal about the computer's STATE — suspended, stopped, gone — is
        // a decision rather than weather, and does not clear by being asked
        // again. Thrown whether or not reconnect is on, because the
        // alternative is this loop knocking on a machine that is off every
        // fifteen seconds for as long as the process lives.
        if (!this.#reconnect || isSettled(err)) throw err;
        // A refusal on a running computer is retried, because it is also what a
        // rotated credential or a host dropping one connection looks like. But
        // it is also the platform's cap on open streams, which does not lift
        // until one of the caller's own streams closes — so after a run of them
        // with nothing in between, it is reported as that and the stream ends.
        // Anything else (a re-read that did not say `running`, a handshake that
        // timed out) breaks the run.
        if (isRefusedWhileRunning(err)) {
          refusedRunning += 1;
          if (refusedRunning >= RUNNING_REFUSALS_TO_SETTLE) throw settled(err);
        } else {
          refusedRunning = 0;
        }
        failures += 1;
        if (this.#maxRetries > 0 && failures > this.#maxRetries) throw err;
        await delay(backoff, this.#stop.signal);
        backoff = Math.min(backoff * 2, this.#maxBackoffMs);
        continue;
      }
      // Upgraded and greeted: whatever refused the ones before, it was not the
      // stream cap, which refuses the upgrade itself.
      refusedRunning = 0;

      let fatal: Error | undefined;
      for (;;) {
        const item = await frames.take(() => this.#stopped());
        if (item === undefined || this.#stopped()) return;
        if (item.kind === 'end') break;
        if (item.kind === 'error') {
          fatal = item.err;
          break;
        }
        const ev = item.kind === 'event' ? item.value : this.#interpret(item.value);
        if (ev) {
          // BEFORE the yield, because the yield is the handover: a consumer
          // that takes this event and breaks out of its loop never resumes
          // this generator, so a line after the yield does not run for the one
          // event most likely to be the last. Left there, `cursor` was stale by
          // exactly one on every early exit and a caller storing it was handed
          // that event a second time on resume.
          //
          // What this must not do is move for an event nobody has been given,
          // and it does not: everything still in the queue when a socket dies
          // was never yielded, so the position never reached it and the
          // reconnect asks for it again.
          if (ev.cursor) this.#cursor = ev.cursor;
          if (ev.type === 'computer.ready') this.#pendingReady = false;
          delivered += 1;
          yield ev;
          if (this.#stopped()) return;
        }
      }

      this.#shutSocket();
      if (this.#stopped()) return;
      if (!this.#reconnect) {
        if (fatal) throw fatal;
        // Refusing frames past the cap is only lossless BECAUSE a reconnect
        // re-requests them from the cursor. With no reconnect to follow there
        // is nothing to ask again, so what was turned away is gone — and the
        // loop would otherwise end cleanly, which reads to the caller as the
        // stream having finished rather than having been cut short.
        if (frames.overflowed) {
          throw new MandalaError(
            `the event stream filled its ${this.#maxQueued}-frame queue and was closed, and ` +
              `reconnect is off, so the frames that arrived after it cannot be asked for again. ` +
              `Everything queued before the cap was delivered. Consume faster, raise maxQueued, ` +
              `or leave reconnect on so the stream can resume from its cursor`,
          );
        }
        return;
      }
      if (delivered > 0) {
        failures = 0;
        backoff = first;
      }
      failures += 1;
      if (this.#maxRetries > 0 && failures > this.#maxRetries) {
        throw fatal ?? new ConnectionError('the event stream closed and could not be reopened');
      }
      await delay(backoff, this.#stop.signal);
      backoff = Math.min(backoff * 2, this.#maxBackoffMs);
    }
  }

  /**
   * Open one socket and read its opening frame.
   *
   * Returns only once `hello` has landed, so that everything this object can be
   * asked — the vocabulary, the desktop, whether the machine is already ready —
   * is true before the first event is yielded off the new connection.
   */
  async #connect(frames: Frames): Promise<void> {
    // Caller abort is forwarded to close() while iterating. Overflow only
    // shuts the socket, so it never cancels the admitted queue or its replay.
    const signal = this.#stop.signal;
    // Nominations first, cursor last. Both go on every connection: a reconnect
    // that dropped the `watch=` would come back to a socket that is healthy and
    // silent, which is the one failure a caller cannot tell from a quiet tree.
    const source = await untilAbort(this.#url(signal), signal);
    if (this.#stopped()) return;
    // The credential comes from its field and moves into the handshake. A
    // caller's factory that has not said it takes `protocols` keeps the URL
    // form it was written for while the URL still carries one; a URL with no
    // `token` has no URL form left, so it goes over with its protocols.
    let target: SocketTarget = { url: typeof source === 'string' ? source : source.url };
    if (typeof source !== 'string') {
      const moved = socketTarget(
        source.url,
        MANDALA_SOCKET_PROTOCOL,
        source.subprotocolAuth,
        source.credential,
      );
      if (this.#ownSocket || this.#factoryProtocols || !hasToken(source.url)) target = moved;
    }
    const url = withCursor(withWatches(target.url, this.#watch), this.#cursor);
    const sock = !target.protocols
      ? this.#webSocket(url)
      : this.#ownSocket
        ? openGlobalEventSocket(url, target.protocols)
        : this.#webSocket(url, target.protocols);
    this.#socket = sock;
    if (this.#stopped()) {
      this.#shutSocket();
      return;
    }

    let settleHello: ((h: Hello | undefined) => void) | undefined;
    const helloFrame = new Promise<Hello | undefined>((resolve) => {
      settleHello = resolve;
    });
    // Registered before anything is awaited. The opening frame is written the
    // moment the platform has upgraded, so it can arrive in the same turn as
    // `open` — a listener attached after the handshake resolves would miss it,
    // and this method would then wait out its whole connect timeout on a
    // perfectly healthy socket.
    const onMessage = (ev: { data: unknown }) => {
      if (this.#stopped() || this.#socket !== sock) return;
      const frame = decode(ev.data);
      if (frame === undefined) return;
      if (settleHello) {
        const hello = toHello(frame);
        if (hello) {
          const settle = settleHello;
          settleHello = undefined;
          // Taken HERE rather than after the awaits below, so that anything
          // this connection sends next is queued behind it. A socket that says
          // hello and closes in the same turn — which is what a host putting a
          // subscriber down looks like — otherwise put its `end` in the queue
          // ahead of the readiness this frame implies, and the loop broke on
          // the end without ever yielding it.
          this.#acceptHello(hello, frames);
          settle(hello);
          return;
        }
      }
      frames.push({ kind: 'frame', value: frame });
    };
    sock.addEventListener('message', onMessage);
    // Kept so `#shutSocket` can take it off again. See `removeEventListener` on
    // {@link EventSocket} for why only this one is ever detached.
    this.#detachMessage = () => sock.removeEventListener?.('message', onMessage);

    // ONE deadline across both phases, not one each. The option says
    // "milliseconds to wait for the handshake and the opening frame", and two
    // sequential timers of that length mean a caller who set five seconds waits
    // ten — on the one number they set to bound how long a dead connection ties
    // them up.
    const deadline = Date.now() + this.#connectTimeoutMs;
    const remaining = () => Math.max(deadline - Date.now(), 0);

    let handshake: 'pending' | 'open' | 'failed' = 'pending';
    const opened = new Promise<void>((resolve, reject) => {
      const done = (fn: () => void) => {
        if (handshake !== 'pending') return;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        fn();
      };
      const onAbort = () =>
        done(() => {
          handshake = 'failed';
          reject(signal.reason);
        });
      const timer = setTimeout(
        () =>
          done(() => {
            handshake = 'failed';
            // Closed HERE rather than left for `#run`'s catch. Until the socket
            // is shut its message listener is still live and independent of
            // `handshake`, so a hello arriving in that gap runs `#acceptHello`
            // on a connection this method has already given up on — queueing a
            // readiness into a queue nobody will read, on top of leaving the
            // socket open for as long as the catch takes to arrive.
            this.#shutSocket();
            reject(
              new ConnectionError(
                `the event stream did not open within ${this.#connectTimeoutMs}ms`,
              ),
            );
          }),
        remaining(),
      );
      sock.addEventListener('open', () =>
        done(() => {
          handshake = 'open';
          resolve();
        }),
      );
      // A close before open is a failed handshake, and so is an error: a
      // refused upgrade produces both and neither carries the status. See
      // EventRefusal, which is what turns that silence into a sentence.
      const refused = () =>
        done(() => {
          handshake = 'failed';
          reject(HANDSHAKE_REFUSED);
        });
      sock.addEventListener('error', refused);
      sock.addEventListener('close', refused);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    });

    sock.addEventListener('close', () => {
      // Only ever after a handshake that succeeded. Before that this is the
      // refusal above, and pushing an `end` for it would have the loop treat a
      // rejected connection as a connection that ended.
      settleHello?.(undefined);
      settleHello = undefined;
      if (handshake === 'open') frames.push({ kind: 'end' });
    });

    try {
      await opened;
    } catch (err) {
      this.#shutSocket();
      if (this.#stopped()) return;
      if (err === HANDSHAKE_REFUSED) throw await untilAbort(this.#refusal(signal), signal);
      throw err;
    }
    if (this.#stopped()) return;

    let hello: Hello | undefined;
    try {
      hello = await withTimeout(
        helloFrame,
        remaining(),
        () =>
          new ConnectionError(`the event stream said nothing within ${this.#connectTimeoutMs}ms`),
        signal,
      );
    } catch (err) {
      // Closed here rather than inside the error factory, and the difference is
      // not tidiness: closing the socket settles `helloFrame` with `undefined`
      // through the close listener, so a factory that closed before it returned
      // lost its own race — `Promise.race` took the resolution and this method
      // reported "closed before it said what it was" about a socket IT had just
      // closed for saying nothing. Reject first, shut second.
      this.#shutSocket();
      throw err;
    }
    if (this.#stopped()) return;
    if (!hello) {
      throw new ConnectionError('the event stream closed before it said what it was');
    }
    // The hook runs HERE, inside this method's own try, and not from the
    // message listener that read the frame. Called from the listener a throw
    // was an EventTarget exception: it skipped `settle(hello)`, so this method
    // sat out its whole connect deadline and reported a stream that said
    // nothing — while the option's own documentation promised the throw would
    // be caught by the reconnect logic. `waitFor` was written around that
    // promise, which is what makes it worth keeping rather than restating.
    //
    // Everything the hook can read is already true by this line: the
    // vocabulary, the desktop, the cursor, and the readiness queued ahead of
    // any event this connection will deliver.
    this.#onConnect?.(hello);
  }

  /** What the opening frame settles, in the order it has to settle it. */
  #acceptHello(hello: Hello, frames: Frames): void {
    // A SNAPSHOT of the frame, not the frame. `#onConnect` is handed the live
    // `hello` a line later, and storing that same object left the two getters
    // over it able to disagree: `eventTypes` reported what the platform said
    // while `hello.events` reported what a connect hook had added to it.
    this.#hello = {
      ...hello,
      events: [...hello.events],
      windows: hello.windows ? [...hello.windows] : undefined,
      // Deeper than the arrays beside it: `#onConnect` is handed the live
      // `hello` a line later, and sharing the entries left a hook able to edit
      // what this stream reports having been told.
      watching: copyWatching(hello.watching),
    };
    // The vocabulary is snapshotted for the same reason and separately, because
    // a `capabilities` frame replaces this one without touching `#hello`.
    this.#types = [...hello.events];
    // The nominations, snapshotted separately for exactly that reason: an
    // `armed` marker and an `unwatchable` loss move THIS list and must not
    // reach `#hello`, which is documented as the opening frame of the
    // connection currently open and has to stay the frame. Same split as
    // `events` and `eventTypes`, and the same one `windows` keeps. Written into
    // the frame instead, `stream.hello.watching` drifted into live state while
    // the `hello` a connect hook was handed stayed the original, so the two
    // doors disagreed about the same tree (OPL-4255).
    //
    // Replaced per connection, like the two beside it: a reconnect
    // re-nominates and is answered afresh, and the answer can differ — a guest
    // reboot in between disarms a tree that was live on the last socket — so
    // carrying the old list forward would report a watch that is not running.
    this.#watching = copyWatching(hello.watching);
    // The cursor a client stores when it disconnects before seeing an event.
    // Adopted only when nothing has been consumed, because it names a position
    // BEFORE the backlog this connection is about to deliver: taken while
    // events were queued it would resume in front of frames the caller has
    // already been given, and they would arrive twice.
    if (this.#cursor === undefined) this.#cursor = hello.cursor;
    // The readiness a subscriber would otherwise never hear about, and ONLY
    // where it could not arrive as an event.
    //
    // `windows` is present exactly when this connection has no continuity — no
    // cursor, or one that gapped — which is the platform's own test and the
    // reason it is read here rather than `since` being remembered. With
    // continuity there is nothing to make up: either this client was already
    // sent the readiness on an earlier connection, or the event that would
    // carry it is sitting in the backlog about to arrive. Manufacturing one
    // there puts a second `computer.ready` in front of the real one, and the
    // reference tells a client to read that as a desktop it has not seen — so
    // the invention would be a session replacement that never happened.
    //
    // PER CONNECTION, and it used to be per stream: a `#sawReady` latch
    // survived the reconnects on the argument that this client had already
    // been told. It had been told about a DIFFERENT DESKTOP (OPL-4206).
    //
    // The latch could only ever suppress where `windows` is present, which is
    // the platform saying this connection has no continuity — so it was live
    // exactly where the client has least information of its own, and answered a
    // question about the session it is joining with a fact about the session it
    // left. A display manager restarting inside the guest destroys the desktop
    // and brings up a new one without the computer leaving `running`; if the
    // socket then drops and the resume gaps, session B's own `computer.ready`
    // is in the backlog the gap says is gone, the latch suppresses the
    // synthesized one, and `waitFor('computer.ready')` runs to its timeout on a
    // desktop that is up. That is the hang this synthesis exists to prevent,
    // reached through the one path where nothing else could correct it.
    //
    // The cost is a readiness a caller may already have known about, once per
    // gap. The reference's own instruction for a second `computer.ready` is to
    // treat it as a desktop you have not seen and ask
    // `GET /computers/{id}/windows` — so it costs one listing, against a wait
    // that never ends. Gaps are not routine: one means this host could not
    // replay what the client missed.
    // A failed onConnect discards this connection's queue, but its adopted
    // cursor makes the retry a resume, whose hello may omit windows. Keep the
    // undelivered inference until handover, and rebuild it from the newest
    // hello rather than retaining an old desktop's frame. A new hello saying
    // not ready clears it: that desktop must announce its own readiness.
    this.#pendingReady = hello.ready && (hello.windows !== undefined || this.#pendingReady);
    if (this.#pendingReady) {
      frames.push({ kind: 'event', value: this.#readyFromHello(hello) });
    }
  }

  /**
   * A `computer.ready` built from the opening frame's `ready`.
   *
   * Not a replay, and marked so. It carries THIS STREAM'S position rather than
   * hello's, which are the same thing on a fresh join and are not on a resume:
   * hello's cursor names where the connection starts, which on a gapped resume
   * is behind the `since` the caller already holds. Yielded, that rewound the
   * stream's own position and put it in front of the `gap` — so a `waitFor`
   * that returned on this event handed back a cursor pointing into history it
   * had already been told was unrecoverable.
   *
   * No sequence, because it never had one.
   */
  #readyFromHello(hello: Hello): ComputerEvent {
    return {
      type: 'computer.ready',
      at: new Date().toISOString(),
      computer: hello.computer,
      cursor: this.#cursor ?? hello.cursor,
      source: 'guest',
      data: {},
      synthesized: true,
    };
  }

  /** One frame, as an event, with the bookkeeping that happens as it goes past. */
  #interpret(frame: unknown): ComputerEvent | undefined {
    const ev = toComputerEvent(frame);
    if (!ev) return undefined;
    // Snapshot, for the reason `#acceptHello` snapshots: `ev` is about to be
    // YIELDED, so this is the same aliasing one door along — a consumer that
    // does `ev.events.push(...)` inside its own `for await` edits the list a
    // wait consults.
    if (ev.type === 'capabilities' && ev.events) this.#types = [...ev.events];
    else if (ev.type === 'file.changed' && ev.watch) {
      if (ev.armed) this.#recordArmed(ev.watch, true);
      // The ONE loss that means the tree is not being watched, and therefore
      // the one that moves this record. `flood` and `budget` say the tree IS
      // watched and is being reported incompletely, so a client is still right
      // to read silence under them as nothing having changed — see
      // {@link WatchLost}, where that division is the whole difference between
      // the three.
      else if (ev.lostReason === 'unwatchable') this.#recordArmed(ev.watch, false);
    }
    return ev;
  }

  /**
   * Move one nominated tree between live and not.
   *
   * What makes {@link watching} the tree's STATE rather than the opening
   * frame's claim about it. Arming is announced once and never restated to a
   * client that was already told, so a stream that only ever reported `hello`
   * would answer `armed: false` for the rest of its life about a tree that went
   * live a second later — on the one field a caller reads to decide whether
   * silence means "nothing has changed".
   *
   * Only for a tree the opening frame named. A marker for anything else is
   * either a host this build does not understand or an event that leaked past
   * the nomination, and inventing a row for it would put a path in
   * {@link watching} that this stream never asked about — which is the one
   * thing that list is relied on to mean.
   */
  #recordArmed(tree: string, armed: boolean): void {
    const watching = this.#watching;
    if (!watching) return;
    for (const w of watching) {
      if (w.path === tree) w.armed = armed;
    }
  }
}

/** The rejection that means "the upgrade was refused and said nothing about why". */
const HANDSHAKE_REFUSED = Symbol('mandala.handshakeRefused');

/**
 * A frame's JSON, or `undefined` for anything that is not a text frame of it.
 *
 * Binary frames are dropped rather than decoded: nothing on this stream sends
 * one, and a client that guessed at its meaning would be inventing a shape. So
 * is a text frame that is not JSON — a proxy's error page reaching a websocket
 * is not an event, and a parse failure is not worth ending a stream over.
 */
function decode(data: unknown): unknown {
  if (typeof data !== 'string') return undefined;
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

/** `events_url` with a resume position on it, keeping the credential it carries. */
export function withCursor(url: string, cursor?: string): string {
  if (!cursor) return url;
  // Appended rather than assembled through `URL`, which normalises the path and
  // re-encodes the query it parsed. The token in this URL was percent-encoded
  // by the platform, and a round trip through a parser is a chance to change
  // one byte of a credential.
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}since=${encodeURIComponent(cursor)}`;
}

/**
 * `events_url` with this stream's nominations on it, one `&watch=` each.
 *
 * Appended rather than assembled through `URL`, for the reason
 * {@link withCursor} appends: the credential in this URL is already
 * percent-encoded and a parser is a chance to change a byte of it. Repeated
 * rather than joined, because that is the shape the reference names — and the
 * paths are NOT normalised on the way out. The host normalises, and its answer
 * comes back in `hello.watching`; a second normaliser here could only ever
 * disagree with the one that decides.
 */
export function withWatches(url: string, watch: readonly string[]): string {
  let out = url;
  for (const path of watch) {
    out += `${out.includes('?') ? '&' : '?'}watch=${encodeURIComponent(path)}`;
  }
  return out;
}

/**
 * Whether this event is the one a `waitFor` asked for.
 *
 * Matching on {@link ComputerEvent.type} alone is right for every type but one.
 * `file.changed` carries THREE shapes under a single name and only one of them
 * is a change: the other two say the tree went live and that the picture of it
 * is incomplete. A wait matched on the type returned whichever arrived first,
 * so `waitFor('file.changed', { watch })` on a fresh nomination came back with
 * the arming marker — no file had changed — and closed the socket.
 *
 * Worse, it did that only SOMETIMES. The guest answers a nomination once, so
 * the same call against a tree somebody else had already armed never sees that
 * marker and waits for a real change. One call, two meanings, decided by who
 * got there first — and `waitFor(['file.changed', 'process.exited'])` completed
 * on arming before the process had done anything.
 *
 * That is the `computer.ready` trap in a new place: state in `hello`, the
 * transition on the wire. It is the trap {@link ComputerEvent.synthesized}
 * exists to remove, and here there is nothing to synthesize, because the caller
 * did not ask about arming at all (OPL-4255).
 *
 * So a wait for `file.changed` ends on a change and nothing else. The markers
 * are still DELIVERED — `events()` yields every frame, and
 * {@link ComputerEvents.watching} folds them into each tree's state — they
 * simply do not answer this question.
 */
export function answersWait(ev: ComputerEvent, wanted: ReadonlySet<string>): boolean {
  if (!wanted.has(ev.type)) return false;
  // A change is the shape that names a path. `armed` and a loss name only the
  // tree, and so does a frame this build could not read — which a wait should
  // sit through rather than end on, for the same reason.
  return ev.type === 'file.changed' ? ev.path !== undefined : true;
}

/**
 * The nominated trees that were not being watched when a wait ran out of time.
 *
 * A watch that is not armed is silent in exactly the way a tree where nothing
 * happened is, and the difference is the whole of what `armed` is for. Left
 * unsaid, a nomination the guest could not honour — a directory that is not
 * there, or is a symlink — reaches a caller as an ordinary timeout with nothing
 * in it to explain the wait.
 *
 * The state AT THE DEADLINE, and the sentence built from it says exactly that
 * rather than "never armed". Two different histories end here: a tree that
 * stayed dark from the start, and one that went live and was then taken back
 * out by an `unwatchable`. Only the first never armed, and a diagnosis that
 * claimed it of the second would be false about the one thing this sentence
 * exists to be true about.
 *
 * Not an error, and deliberately: `unwatchable` recovers on its own, and
 * nominating the directory a job is about to create is a supported thing to do.
 * So this is a sentence added to the timeout rather than a reason to end the
 * wait early.
 */
export function unarmedTrees(watching: readonly WatchedTree[] | undefined): string[] {
  return watching ? watching.filter((t) => !t.armed).map((t) => t.path) : [];
}

/**
 * {@link EventStreamOptions.watch} as a list, without judging what is in it.
 *
 * Anything that is neither a string nor an array comes back as a one-element
 * list holding it, so that {@link checkWatches} is the one place a bad
 * nomination is refused. Answering `[]` here instead would read a `watch` this
 * SDK cannot make sense of as a stream that nominated nothing — which opens
 * quietly and reports no file change ever, on a call that asked for them.
 */
export function watchList(watch?: string | readonly string[]): readonly string[] {
  if (watch === undefined) return [];
  if (Array.isArray(watch)) return watch;
  return [watch as string];
}

/**
 * The nominations, refused here rather than on the upgrade.
 *
 * A `400` for a path this host cannot honour, and a `409` for one tree too
 * many, are both invisible to a websocket client: what reaches it is the same
 * empty 1006 close a rotated credential gives, and with `reconnect` on — the
 * default — the result is a stream that reopens forever and never says why. So
 * the two refusals this SDK can make locally are made locally, before a socket
 * is opened at all.
 *
 * POSIX-absolute, and only that. `file.changed` runs on inotify, so it is a
 * Linux guest by construction — and a Windows computer has no event stream to
 * nominate anything on, which {@link Computer.events} already refuses in as
 * many words. A `C:\` path here can only be a mistake.
 */
function checkWatches(watch: readonly string[]): string[] {
  const paths = watch.map((path) => {
    if (typeof path !== 'string' || path === '') {
      throw new ValidationError(`watch takes directories to watch, not ${JSON.stringify(path)}`);
    }
    if (!path.startsWith('/')) {
      throw new ValidationError(
        `a watched directory must be an absolute guest path: ${JSON.stringify(path)}`,
      );
    }
    // The length, the control characters and the lone surrogate, in the one
    // place those three rules live: they are the same rules the file and exec
    // routes apply to a path bound for the same guest, and a second copy here
    // is a second thing to keep in step. The CAP is this route's own — the
    // platform bounds a nomination far below what a file path may be — so it is
    // passed in.
    checkPathText(path, 'a watched directory', MAX_WATCH_PATH_BYTES);
    if (cleanWatchPath(path) === '/') {
      throw new ValidationError(
        `watching / is not a nomination; name the directory you are waiting on ` +
          `(got ${JSON.stringify(path)})`,
      );
    }
    return path;
  });
  // DISTINCT trees, because that is what the platform counts: it cleans and
  // de-duplicates before it applies the cap, so five spellings of four
  // directories is a stream it opens. Counting the array instead was this SDK
  // refusing a nomination the platform accepts, which is the same defect as
  // accepting one it refuses, pointed the other way.
  const trees = new Set(paths.map(cleanWatchPath));
  if (trees.size > MAX_WATCHES) {
    throw new ValidationError(
      `watch takes at most ${MAX_WATCHES} directories on one stream (got ${trees.size}): ` +
        'open a second stream, or nominate a parent of several of them',
    );
  }
  return paths;
}

/**
 * A copy of the `watching` list AND of the entries in it.
 *
 * Deeper than the copies beside it, and deliberately: a {@link WatchedTree} is
 * two scalars, so there is nothing to share and no cost to copying — while
 * `hello.windows` carries a `raw` of everything the platform sent, which is the
 * caller's own record and is not this SDK's to duplicate on every read. Shared,
 * the entries made three "snapshots" one object: `stream.watching[0].armed =
 * true` reached `#hello`, and the next read handed the edit back as though the
 * host had said it.
 */
function copyWatching(watching: WatchedTree[] | undefined): WatchedTree[] | undefined {
  return watching?.map((w) => ({ ...w }));
}

/**
 * One nominated path as the platform's `path.Clean` would leave it — for the
 * two REFUSALS above, and for nothing else.
 *
 * NOT a second normaliser on the way out. {@link withWatches} still sends what
 * the caller wrote, because the host's answer in `hello.watching` is what a
 * client matches on and a second opinion could only ever disagree with the one
 * that decides. This answers the two questions a refusal has to settle before a
 * socket is opened — whether two nominations name one tree, and whether one of
 * them is the root — and neither answer reaches the wire.
 *
 * Exact rather than a guess: the algorithm is the platform's own, segment by
 * segment. Empty and `.` segments go, `..` pops the one before it, and popping
 * past the root is the root.
 */
function cleanWatchPath(p: string): string {
  const out: string[] = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') out.pop();
    else out.push(seg);
  }
  return `/${out.join('/')}`;
}

/**
 * Mark a refusal that will not clear by being tried again.
 *
 * The three the reference names — a suspended computer, a stopped one, and a
 * computer this platform no longer holds — are decisions rather than weather. A
 * reconnect loop over one is a client asking the same question every fifteen
 * seconds forever, and never saying the answer out loud.
 *
 * A symbol on the error rather than a class, because the error itself is
 * whatever the follow-up read produced — a `NotFoundError` for a computer that
 * is gone, this SDK's own sentence for one that is suspended — and wrapping
 * those in a new class would hide the type a caller already knows how to catch.
 */
const SETTLED = Symbol('mandala.settled');

export function settled<E extends Error>(err: E): E {
  (err as unknown as Record<symbol, boolean>)[SETTLED] = true;
  return err;
}

/** Whether {@link settled} marked this. */
export function isSettled(err: unknown): boolean {
  return !!err && typeof err === 'object' && (err as Record<symbol, unknown>)[SETTLED] === true;
}

/**
 * How many refused upgrades in a row, each on a computer that read `running`
 * afterwards, end a stream rather than being retried.
 *
 * The platform refuses a stream past 8 open on one computer, or 128 per account
 * on one server, with a `409` on the upgrade and no `reason` — and waiting does
 * not lift it until one of the caller's own streams closes. That `409` reaches
 * a websocket client as the same empty error and 1006 close as everything else
 * (see {@link EventRefusal}), and the computer reads `running` throughout, so
 * one such refusal cannot be told from a rotated credential or a host that
 * dropped a single connection. A run of them can be told from those, because
 * those clear on the next attempt or two. Five is the backoff's first four
 * steps — about eight seconds at the defaults — before saying so.
 *
 * Not `maxRetries`, which is the caller's number and stays theirs. It counts
 * retries after the first attempt, so `maxRetries: N` allows N+1 attempts: a
 * caller who set it to 1-3 stops before the fifth refusal, with the same
 * sentence unsettled, and 4 or more settles here.
 */
export const RUNNING_REFUSALS_TO_SETTLE = 5;

const REFUSED_RUNNING = Symbol('mandala.refusedWhileRunning');

/**
 * Mark a refused upgrade on a computer that reads `running` afterwards — the
 * one refusal the stream retries, and the one it counts.
 */
export function refusedWhileRunning<E extends Error>(err: E): E {
  (err as unknown as Record<symbol, boolean>)[REFUSED_RUNNING] = true;
  return err;
}

function isRefusedWhileRunning(err: unknown): err is Error {
  return (
    err instanceof Error && (err as unknown as Record<symbol, unknown>)[REFUSED_RUNNING] === true
  );
}

function checkStreamNumbers(o: {
  backoffMs: number;
  maxBackoffMs: number;
  maxRetries: number;
  connectTimeoutMs: number;
  maxQueued: number;
}): void {
  const positive = (name: string, v: number) => {
    if (!Number.isFinite(v) || v <= 0) {
      throw new ValidationError(`${name} must be a positive finite number (got ${v})`);
    }
  };
  const whole = (name: string, v: number) => {
    if (!Number.isInteger(v)) {
      throw new ValidationError(`${name} must be a whole number (got ${v})`);
    }
  };
  // The ceiling matters for the same reason the floor does, and it was the half
  // this refusal was missing. `setTimeout` stores its delay in a 32-bit signed
  // int, so anything past MAX_TIMER_MS wraps to 1ms and fires AT ONCE — a
  // `backoffMs` of 2e10, meant as "back off for ages", is the unthrottled
  // reconnect loop against the platform that a NaN would have produced.
  // `checkWait` and `Transport` both cap here already; this did not.
  const timer = (name: string, v: number) => {
    positive(name, v);
    if (v > MAX_TIMER_MS) {
      throw new ValidationError(
        `${name} must be no greater than ${MAX_TIMER_MS} (got ${v}): a longer delay wraps to 1ms`,
      );
    }
  };
  timer('backoffMs', o.backoffMs);
  timer('maxBackoffMs', o.maxBackoffMs);
  timer('connectTimeoutMs', o.connectTimeoutMs);
  // A COUNT, where the three above are durations: a queue holds whole frames
  // and a retry either happens or does not, so a fraction is a number with no
  // reading. Left unchecked it was not treated as one either — `maxQueued: 0.5`
  // is a queue that overflows on the FIRST frame, and overflow here closes the
  // socket, so a stream that reconnects forever and delivers nothing was a
  // typo's whole diagnosis. `maxRetries: 0.5` is the same shape one step over:
  // the attempt count passes 0.5 before it is ever 1, so the first failure is
  // final on a stream told to retry.
  positive('maxQueued', o.maxQueued);
  whole('maxQueued', o.maxQueued);
  if (!Number.isFinite(o.maxRetries) || o.maxRetries < 0) {
    throw new ValidationError(
      `maxRetries must be a non-negative finite number (got ${o.maxRetries})`,
    );
  }
  whole('maxRetries', o.maxRetries);
}

/** Stop waiting even when an injected provider ignores its cancellation signal. */
async function untilAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  let onAbort!: () => void;
  try {
    return await new Promise<T>((resolve, reject) => {
      // Attach both handlers even when already aborted: a late rejection from
      // abandoned discovery must remain handled, with no continuation effects.
      promise.then(resolve, reject);
      onAbort = () => reject(signal.reason);
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    });
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

/** A promise with a deadline on it, for a socket that opened and then said nothing. */
async function withTimeout<T>(
  p: Promise<T>,
  ms: number,
  err: () => Error,
  signal: AbortSignal,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await untilAbort(
      Promise.race([
        p,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(err()), ms);
        }),
      ]),
      signal,
    );
  } finally {
    // Cleared on both paths. Left running, a 15-second timer holds the process
    // open past the end of a stream that finished in a millisecond.
    if (timer) clearTimeout(timer);
  }
}

/** A sleep that ends early when the caller gives up, and does NOT throw for it. */
function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    // The listener comes off on the ordinary path too. Left in place, a stream
    // that reconnects for a week adds one listener per attempt to the caller's
    // single signal — the leak `sleep` in wait.ts was fixed for.
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
