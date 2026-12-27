/**
 * Response objects.
 *
 * Deliberately permissive: unknown fields are preserved in `raw` rather than
 * rejected, so a platform that starts returning more does not break older
 * clients. Every shape here is read through a `from*` function rather than cast
 * from JSON, because a cast is a claim about a payload nobody checked — and the
 * failure it produces is `undefined` in arithmetic three calls later, at a
 * place that has nothing to do with the response that was wrong.
 */

import { MandalaError, type RetainedOutputReason, ValidationError } from './errors.js';
import {
  CREDENTIAL_GATEWAY_METHODS,
  type CredentialGatewayAuthHeader,
  type CredentialGatewayMethod,
  isExecutionId,
  isRecord,
  MOVES,
  type PublicUrlAccess,
  SECRET_ENV,
  SECRET_FILE,
  SECRET_REVISION,
} from './paths.js';

/**
 * A string from a payload, with a fallback for an absent one.
 *
 * `String()` THROWS rather than coercing on a value with no primitive
 * conversion — `{"toString": "x"}` off the wire is an object whose `toString`
 * is not callable, and `Object.create(null)` has none at all. Both are
 * `TypeError` out of the middle of a decode, which is a crash where this file's
 * whole contract is that a payload nobody checked is preserved rather than
 * rejected: one such field on one row of a listing took down the listing
 * (OPL-3850, found while testing the coercion fixes). The fallback answers
 * instead, and `raw` still carries the value that could not be read.
 */
export const str = (v: unknown, fallback = ''): string => {
  if (v == null) return fallback;
  try {
    return String(v);
  } catch {
    return fallback;
  }
};
/**
 * A number from a payload, with a fallback for anything that is not one.
 *
 * Exported for {@link Computer}'s own getters, which read the same platform
 * fields off the same records: a bare `Number()` there answers NaN where this
 * answers the fallback, and the two disagreeing about one payload is worse than
 * either rule on its own.
 *
 * A NUMBER OR THE TEXT OF ONE, and the same guard {@link count} carries for the
 * same reason: `Number()` is a coercion and not a parser, so `Number([7])` is 7
 * and `Number([])` and `Number('  ')` are both 0. Every one of those is a value
 * this client invented rather than read, and the fallback is what it is for.
 */
export const num = (v: unknown, fallback = 0): number => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : fallback;
  if (typeof v !== 'string') return fallback;
  return decimal(v) ?? fallback;
};
/**
 * The number a STRING spells, in the one notation a payload can mean by it.
 *
 * `Number()` is where the last of the coercion hides. It is not only lenient
 * about what is a number, it is lenient about how one is written: `'0x10'` is
 * 16 to it, `'0b101'` is 5, `'0o17'` is 15. Nothing on this wire is written
 * that way — and the client at the other end of the same payload disagrees,
 * because Python's `int('0x10')` raises rather than answering sixteen. A field
 * two clients read as different numbers is worse than one neither can read, so
 * a shape is required before the coercion is allowed to run, and anything else
 * is the non-answer the callers already know how to report.
 *
 * Surrounding space is still tolerated, because a host that stringifies its
 * numbers may pad them and the digits it sent are not in doubt.
 */
export const decimal = (v: string): number | undefined => {
  const s = v.trim();
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
};
/**
 * What a boolean field on the wire actually WAS, before anything decides what it
 * MEANS.
 *
 * Five states, because five is how many there are. The decoder this replaces
 * returned a `boolean` and fell through to `Boolean(v)`, so a value it could NOT
 * read came back true — and true is the wrong direction on the two fields here
 * that are a control rather than a caveat (OPL-3850). `valid` reported an
 * unreadable verdict as publishable, on the field whose whole job is to say
 * whether a document is fit to publish; `more` is a backoff switch, and the poll
 * loop printed in this package's own README polls again immediately while it is
 * set, so an unreadable one is an unbounded zero-delay poll against a metered
 * endpoint.
 *
 * No single fallback fixes that, because every fallback boolean is wrong
 * somewhere: the right answer needs context a one-field decoder cannot see. So
 * this classifies and decides nothing, and each call site below says what an
 * unreadable value means for ITS field.
 *
 * THE SAME FIVE THE PYTHON SDK CLASSIFIES INTO (`_Wire`), so a payload neither
 * client can read decodes the same way in both.
 */
export const WIRE = {
  /** The key was not there. An older host that never heard of the field. */
  ABSENT: 'absent',
  /**
   * `null`. NOT APPLICABLE in this API's own convention — `cpu`, `finished_at`
   * and `exit_code` all use it that way — rather than "cannot tell".
   */
  NULL: 'null',
  TRUE: 'true',
  FALSE: 'false',
  /** Present, and not anything this client can read. */
  MALFORMED: 'malformed',
} as const;
export type Wire = (typeof WIRE)[keyof typeof WIRE];

/**
 * Classify one boolean field. It decides nothing.
 *
 * `true`/`false` and `1`/`0` are recognised however they are spelled — as JSON
 * booleans, as numbers, or as strings. The defect this comes from was
 * TRUTHINESS, not recognition: `Boolean("false")` is true, which is wrong, but
 * `"false"` still plainly means false, and a backend that encodes its booleans
 * that way must not be told that every flag it sends is unreadable. Strings are
 * lowercased first because the platform this mirrors is the one whose own SDK is
 * Python, where `str(False)` is `'False'`, capital F.
 *
 * Takes the VALUE where the Python classifier takes the record and the key:
 * `JSON.parse` never produces `undefined`, so absent and null stay
 * distinguishable here without passing the record around. That stops holding for
 * a record built in JavaScript rather than decoded from a response, and nothing
 * in this file reads one.
 */
export const wire = (v: unknown): Wire => {
  if (typeof v === 'boolean') return v ? WIRE.TRUE : WIRE.FALSE;
  if (v === undefined) return WIRE.ABSENT;
  if (v === null) return WIRE.NULL;
  // 1 and 0 exactly, rather than `Number(v)` over everything else: a coercing
  // test reads `[]`, `''` and `false` as 0, which is how truthiness got in here
  // in the first place. `1.0` is `1` in JavaScript, which is the agreement the
  // Python classifier has to accept integral floats explicitly to reach.
  if (typeof v === 'number') return v === 1 ? WIRE.TRUE : v === 0 ? WIRE.FALSE : WIRE.MALFORMED;
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase();
    if (s === 'true' || s === '1') return WIRE.TRUE;
    if (s === 'false' || s === '0') return WIRE.FALSE;
  }
  return WIRE.MALFORMED;
};

/**
 * True only where the wire SAID so.
 *
 * The reading for a field whose true is a claim about the world — `valid`,
 * `allowed`, `killed`, `gone`, `auto`. Absent, null and unreadable are all
 * "nobody said that", and asserting it on the platform's behalf is exactly the
 * failure the old decoder produced.
 */
export const said = (v: unknown): boolean => wire(v) === WIRE.TRUE;

/**
 * A flag read strictly: absent or null is false, and anything this client
 * cannot read as true or false fails the answer rather than reading as false
 * (OPL-6079). `required` makes absent and null fail too, for a field the
 * platform always sends.
 */
export const flag = (v: unknown, what: string, required = false): boolean => {
  const w = wire(v);
  if (w === WIRE.TRUE) return true;
  if (w === WIRE.FALSE) return false;
  if (w === WIRE.MALFORMED || required)
    throw new MandalaError(`expected ${what} to be true or false`);
  return false;
};

/**
 * The object rows of an array field, refused whole when the field is not an
 * array or a row is not an object (OPL-6079). Absent or null is no rows. A row
 * left out silently is one the caller never sees, which is the defect listRow
 * exists to stop.
 */
export const objectRows = (v: unknown, what: string): Record<string, unknown>[] => {
  if (v == null) return [];
  if (!Array.isArray(v)) throw new MandalaError(`expected ${what} to be a list`);
  return v.map((row, i) => {
    if (!isRecord(row)) throw new MandalaError(`expected ${what} ${i} to be an object`);
    return row;
  });
};

/**
 * True where the wire said so, AND where it sent something unreadable.
 *
 * The reading for a caveat — `degraded`, `unmatched`, `timed_out`, the
 * truncation flags. Every one of them means "there is more to this than you can
 * see", so over-reporting costs a caller a little time and under-reporting hands
 * back a short answer as though it were whole. A field present and unreadable is
 * itself a reason to doubt the payload carrying it.
 *
 * ABSENT and NULL are NOT caveats. A host too old to send the field is not
 * reporting a problem, and reading it as one would put a caveat on every
 * response such a host ever gives.
 */
export const caveat = (v: unknown): boolean => {
  const w = wire(v);
  return w === WIRE.TRUE || w === WIRE.MALFORMED;
};

/**
 * A count the platform may simply not have sent.
 *
 * `undefined` for an absent one and for a `null`, which is the shape the
 * difference matters in: a route typed `number | undefined` that hands back the
 * raw field hands back `null` too, against a type that says it cannot, and the
 * `=== undefined` check the caller wrote to find out whether the platform
 * answered is false for it.
 *
 * A NUMBER OR THE TEXT OF ONE, and nothing else. `Number()` is a coercion
 * rather than a parser: `Number([])` is 0 and `Number([7])` is 7, so an array
 * walked straight through the finiteness test written to catch garbage and came
 * out the far side as a coordinate — `{known: true, x: [], y: [7]}` reported the
 * pointer at `(0, 7)` (Codex adversarial review, OPL-3850). Python raises on
 * `int([])` and answers nothing, which is the same answer this now gives.
 *
 * A string of nothing but SPACE is the same non-answer as the empty one, and
 * catching only `''` left the same zero one keystroke away: `Number('  ')` is 0,
 * so `{known: true, x: ' '}` still reported the corner of the screen (Codex
 * review, third pass, OPL-3850).
 */
export const count = (v: unknown): number | undefined => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v !== 'string') return undefined;
  return decimal(v);
};

/**
 * The bytes a base64 field carries, or a refusal naming the field.
 *
 * THROWS where the rest of this file falls back, and the reason is that there is
 * no empty answer to give. A command's output has no "the platform did not send
 * one" spelling: `''` is a real, ordinary result — a command that printed
 * nothing — so an unreadable field read as empty is indistinguishable from a
 * quiet command, on the one route whose whole purpose is to carry what a command
 * said. The shape this catches is a client pointed at a daemon that still sends
 * `stdout`/`stderr` (before platform OPL-4403): every field absent, every
 * command reported as having printed nothing, every exit code and flag intact so
 * that nothing else looks wrong. `toBackgroundExec` refuses an unreadable pid
 * for the same reason — a wrong answer that reads as fine is worse than a loud
 * one.
 *
 * STRICT about the alphabet and the length rather than handing it to `atob`,
 * which tolerates whitespace and, on some runtimes, missing padding. Go writes
 * `base64.StdEncoding`, so padded standard base64 is the only thing that can
 * arrive, and text that is not that is evidence the field is not what this
 * thinks it is — better said than decoded into something shorter than what the
 * command actually printed.
 *
 * The value is deliberately NOT quoted into the message: it is a command's
 * output, up to 16 MiB of it, and quite possibly a token the caller passed in
 * `env` and the command echoed back. The field name and the length are what
 * identifies the failure.
 */
const b64 = (v: unknown, field: string): Uint8Array => {
  if (typeof v !== 'string') {
    // Null NAMED, rather than left to `typeof`, which calls it an object and
    // makes the one shape an always-emits-every-key serialiser sends read like
    // `{}` or `[]`. `toBackgroundExec`'s pid refusal draws the same line.
    const got = v === undefined ? 'no such field' : v === null ? 'null' : typeof v;
    throw new MandalaError(`expected ${field} to be base64 output, got ${got}`);
  }
  const bytes = base64Bytes(v);
  if (bytes === undefined) {
    throw new MandalaError(`${field} is not base64 (${v.length} characters)`);
  }
  return bytes;
};

/**
 * Standard base64 with padding, decoded, or `undefined` for text that is not.
 *
 * ONE decoder, for {@link b64} here and for `verify()`'s signature entries in
 * `webhooks.ts`, which is where it started. Two copies is what this avoids: the
 * strictness is the substance of both — the webhook one decides what a MAC even
 * is — and a rule tightened in one copy and not the other is the shape of drift
 * that neither caller's tests would show. What each caller does with a failure
 * still differs, which is why this ANSWERS rather than throws: an entry that is
 * not base64 is a header this SDK skips, and an exec field that is not is a
 * response it refuses.
 *
 * Checked before `atob`, which is lenient about whitespace and, on some
 * runtimes, about padding. Neither a signature nor Go's `base64.StdEncoding` is
 * ever written that way, and text that is nearly base64 is better said than
 * decoded into something shorter than what was sent.
 *
 * `Buffer` first where there is one. The loop below is fine for a 32-byte MAC
 * and is the hot path of `exec`, which carries up to 16 MiB per call: measured
 * on that, `Buffer.from` is 6ms against 47ms. The loop stays for every runtime
 * without one — this SDK's other web-standard paths (WebCrypto, TextDecoder)
 * are the reason it cannot simply assume Node. Leniency in `Buffer.from`, which
 * ignores characters outside the alphabet, costs nothing here: the text has
 * already been checked.
 */
export function base64Bytes(text: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(text) || text.length % 4 !== 0) return undefined;
  const buffer = (globalThis as { Buffer?: { from(s: string, enc: string): Uint8Array } }).Buffer;
  if (buffer) return new Uint8Array(buffer.from(text, 'base64'));
  try {
    const bin = atob(text);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return undefined;
  }
}

/**
 * Bytes as text, for the accessors beside {@link ExecResult.stdout}.
 *
 * LOSSY, and that is the difference between this and `readTextFile`, which
 * throws. A caller reaching for `.stdoutText` has a log in mind, and the two
 * ways a log arrives with a byte that is not UTF-8 are both ordinary: a stray
 * latin-1 byte in a build's output, and — more often — a multi-byte rune split
 * across the 1 MiB cut a background poll makes on a BYTE offset, where the next
 * poll carries the other half. Throwing would make the text accessor unusable
 * for exactly the streams it exists for, and the bytes are right there beside it
 * for anyone who cannot accept a `U+FFFD`.
 *
 * `ignoreBOM` so that a leading `U+FEFF` survives into the string: the default
 * decoder eats one, and this accessor is meant to be the same bytes in another
 * form rather than a tidied version of them.
 */
const TEXT = new TextDecoder('utf-8', { ignoreBOM: true });

/**
 * The two text accessors, decoded when they are read and not before.
 *
 * ON DEMAND rather than eagerly, which is the difference between a convenience
 * and a tax. `exec` carries up to 16 MiB and a poll a megabyte per call, and the
 * caller who most wants the bytes is the one this would charge the most: the
 * README's own example reads a PNG out of the guest, and decoding it eagerly
 * builds a 32 MB string of `U+FFFD` that nothing ever reads. Memoised on first
 * read, so a caller that scans the text twice decodes once.
 *
 * Read through a getter in each decoder's own object literal, so `stdoutText` is
 * an ordinary enumerable `string` property to every caller and to the type.
 * NOT built here and spread in: object spread reads every getter it copies,
 * which would have decoded both streams at the moment this tried not to.
 */
const lazyText = (bytes: Uint8Array): (() => string) => {
  let text: string | undefined;
  return () => {
    text ??= TEXT.decode(bytes);
    return text;
  };
};

/**
 * The instant Go's zero `time.Time` names, in every spelling of it.
 *
 * A number and not a string, because the zero time has more than one written
 * form and they are all the same moment: marshalled in UTC it is
 * `0001-01-01T00:00:00Z`, carried east of it `0001-01-01T01:00:00+01:00`, and
 * west of it the date rolls back to `0000-12-31T23:00:00-01:00`. Comparing text
 * would catch whichever one was in front of whoever wrote the check; comparing
 * the instant catches the class, which is what the platform can actually send.
 */
const GO_ZERO_TIME = Date.parse('0001-01-01T00:00:00Z');

/**
 * A timestamp the platform may simply not have, as {@link count} is for a number.
 *
 * Decides on the PRODUCED string rather than on the raw field, because those
 * are two different questions and only one of them is the one being asked:
 * `str([])` is `''`, so a wire value that is not a time at all clears a
 * `== null` guard and settles into a field the type declares as a time. `''` is
 * the same non-answer however it arrived, and the key is omitted rather than
 * set to it — every field this reads for documents itself as absent when the
 * thing did not happen, and `''` reads instead as a time that is known and
 * blank.
 *
 * The zero time is dropped BY NAME, not by a floor on how old a stamp may be —
 * a floor is a guess at a boundary nobody has defined, and this is a value with
 * an exact identity. It arrives because Go's `omitempty` does not elide a zero
 * `time.Time`: a struct is never empty to `encoding/json`, so a daemon's unset
 * stamp marshals as a year-one date rather than going missing. Left in, it is
 * the worst of the readings — truthy, RFC3339-shaped and parseable — so
 * `if (build.finishedAt)` reports a running build as finished, and anything
 * ordering on it files that build two millennia ahead of every real one, where
 * an unreadable value would at least have sorted itself to one end. The control
 * plane strips it on the way out too; this is the tier whose types promise the
 * field is optional, so it does not take that on trust.
 *
 * NOT a check that what survives is a time. A string that is neither empty nor
 * the zero instant is passed through as it came, on this file's standing rule
 * that a payload nobody can read is preserved rather than invented over.
 */
const stamp = (v: unknown): string | undefined => {
  const s = str(v);
  if (s === '') return undefined;
  return Date.parse(s) === GO_ZERO_TIME ? undefined : s;
};

/**
 * Everything needed to put a computer's live desktop on a page.
 *
 * Two credentials rather than one, and the difference is enforced by the
 * platform rather than by the client asking politely:
 *
 * - `token` — full control: keyboard and pointer. Root-equivalent on that one
 *   machine, so it belongs on a server or in a page you trust. The CLIPBOARD
 *   crosses this socket where the bridge was provisioned, and
 *   {@link VncConnect.clipboard} is the field that says whether it was on this
 *   computer. Everything this bullet used to spend on that condition was
 *   written so a caller could work the answer out; it is read rather than
 *   inferred now, and what is left is what to do with it.
 *
 *   `true` is the transport being OPEN and not a promise that a copy or a
 *   paste succeeds. The first paste of a session is often dropped, because the
 *   guest PULLS the text and vdagent may not own the selection yet, and a
 *   browser will not hand over the guest's clipboard without focus and
 *   permission. `false` means text a client pastes reaches QEMU and stops —
 *   silently, with no error to catch — and what to do about THAT is on the
 *   field, because it differs by which half of the bridge is missing. Keep the
 *   route below whichever you get.
 *
 *   `Computer.clipboard()` and `Computer.setClipboard()` are the route to build
 *   on — the reliable one, not merely the fallback — because they need nothing
 *   of the HARDWARE: no cold boot, and no permission from a browser. What they
 *   do want is a guest with a signed-in desktop session, since they drive it:
 *   on Linux, a display and its desktop's clipboard tool in the image (`xclip`
 *   on X11, `wl-clipboard` on Wayland), and a computer whose image lacks that
 *   tool gets a permanent 400 that names it; on Windows, nothing more.
 *   That is a much smaller set than the socket's two
 *   conditions, and unlike them it is stated in the answer rather than left to
 *   be inferred. Where the socket does carry the clipboard the two do not fight
 *   over it — the endpoints write the same X CLIPBOARD selection the agent then
 *   offers onward.
 *
 *   Those two methods replace what this SDK used to document here as a recipe
 *   over `exec` with `desktop: true`, and going back to it is a mistake worth
 *   naming. Public `exec` runs a LOGIN shell, which sources the desktop user's
 *   own profile onto the same stdout your command prints to, ahead of it —
 *   wanted when you asked to run a command the way the user would, and fatal
 *   for reading a value, since an `echo` left in a `.profile` corrupts the
 *   answer and a deliberate one forges it. No framing you add fixes that: a
 *   profile that prints your frame owns everything after it. The clipboard
 *   endpoints do not share that stream. The write was worse — an X selection
 *   belongs to a live process, so the holder had to outlive the exec under
 *   `setsid` and have its output redirected or the call hung to its full
 *   timeout; the text had to be base64 and quoted or an apostrophe ended the
 *   shell word; and the result had to be polled for in a bounded loop, each
 *   attempt an extra request, because being granted a selection is asynchronous.
 *   `setClipboard` does all of it, confirms the selection was taken before it
 *   returns, in one request.
 * - `viewToken` — watch only. The platform drops input on a socket opened with
 *   it, so a browser holding this one cannot type even from a patched client.
 *   The guest's CLIPBOARD does not come back over it either, and that is
 *   enforced rather than asked for: the daemon takes the clipboard capability
 *   out of the connection as it is negotiated. Worth knowing if you embed this
 *   — whatever the person using the desktop copies, including a password, is
 *   not visible to anyone holding this URL.
 *
 * Both are scoped to a single computer, and neither is the account API key —
 * which is every computer on the account, forever, and must never reach a
 * browser. Neither expires on a timer, but both are reissued. On this computer,
 * a restart or a move to another workspace reissues both (a stop and a start
 * do not). On every computer of the account, both are reissued when anyone is
 * removed from the account, someone is lowered to viewer, the account or
 * someone on it is suspended, a credential is revoked as leaked, required
 * two-factor authentication is turned on
 * (`account.updatePolicy({ requireMfa: true })`) while anyone on the account
 * has none, or someone on an account that requires it turns theirs off or has
 * it removed. Losing seats reissues both when a member or owner loses a seat,
 * and only `viewToken` when only viewers do. After a reissue the old credential
 * is refused for new connections, and open desktop, terminal and event sockets
 * of the computer are closed. So an embed can stop working with no restart:
 * do not cache these values. Read the computer again (`refresh()`, or
 * `computers.get`) for fresh ones.
 */
export type VncConnect = {
  /**
   * Websocket URL of the desktop, full control. Its credential is
   * {@link token}; the URL may also carry it as `?token=`, a deprecated form it
   * is not promised to keep. The number of desktop connections open at once is
   * limited: see {@link viewUrl}.
   */
  url: string;
  /**
   * Websocket URL of the desktop, watch only. Its credential is {@link viewToken}.
   *
   * At most 16 desktop connections can be open to one computer at once, counting
   * {@link url}, this URL and every open {@link embedUrl} viewer, and at most 12
   * of them may be watch-only or through a share link. Across all of one
   * account's computers on the same server the limits are 48 and 40, and a busy
   * server can allow fewer. They count against the account that owns the
   * computer, whoever is connected. A connection past a limit is refused with a
   * 409 on the upgrade, with no `reason`: retrying does not help until an open
   * connection closes. These limits do not apply to a macOS computer.
   */
  viewUrl: string;
  /**
   * The controlling credential: of {@link url}, {@link terminalUrl} and
   * {@link eventsUrl}. The documented source of it, rather than those URLs.
   */
  token: string;
  /** The watch-only credential, of {@link viewUrl}. */
  viewToken: string;
  /**
   * The platform's hosted viewer, watch-only, for an `<iframe>`. The credential
   * is in the URL fragment, which browsers never send to a server — so it stays
   * out of access logs and out of `Referer` on everything the page then loads.
   *
   * Each open viewer is a watch-only desktop connection, and at most 12 of those
   * can be open to one computer at once (not on macOS): see {@link viewUrl}. An
   * embed with more viewers than that turns the rest away.
   */
  embedUrl: string;
  /**
   * Websocket URL opening an interactive terminal — a PTY in the guest, carried
   * on the same controlling credential as {@link url}, so treat it as that
   * credential. `''` on a Windows guest, which has no terminal yet.
   *
   * Present and refused is the case to plan for, and it is about the COMPUTER
   * rather than the platform: the serial channel a terminal runs over is added
   * to a guest's hardware at COLD boot, so a computer last started before
   * terminals shipped has a URL here that answers 409 until it is stopped and
   * started. A restart will not do it — that resets the same QEMU, and the
   * command line only changes on a cold boot. The refusal says as much.
   */
  terminalUrl: string;
  /**
   * Websocket URL streaming what this computer DOES — windows opening and
   * closing, the clipboard changing hands, a background command exiting, the
   * desktop becoming ready, power transitions. Nothing is ever sent to it.
   *
   * The point of it is that an agent stops paying for a screenshot to learn
   * that nothing has changed. {@link Computer.events} is the way to read it —
   * an async iterator that keeps the cursor and reconnects — and
   * {@link Computer.waitFor} is the one call that replaces a polling loop.
   *
   * Carries the same controlling credential as {@link url}, so treat it as that
   * credential. `''` for a viewer, because a window title is content and a
   * watch-only credential must not read it, `''` on a Windows guest, which
   * has nowhere to run the watcher the guest half needs, and `''` on a macOS
   * computer, which has no event stream.
   *
   * Present and refused is a case to plan for, and both refusals are a `409` on
   * the upgrade rather than a socket that closes: a suspended computer is NOT
   * resumed for you here, and a stopped one is answered with
   * `reason: "unavailable"`. Neither reaches a websocket client as a status —
   * see {@link Computer.events}, which reads the computer to find out which of
   * them it was.
   */
  eventsUrl: string;
  /**
   * Whether this socket was provisioned with the platform-controlled halves of
   * the guest clipboard bridge (platform OPL-3870): the vdagent channel QEMU
   * was given at its last cold boot, and an original image whose capability
   * metadata matches its content digest — that is, one verified to ship
   * `spice-vdagent`.
   *
   * A PROVISIONING signal rather than current availability, and the distinction
   * is not pedantic: somebody with root in the guest can install, remove,
   * disable or stop the agent afterwards and this does not move. Treat it as
   * stale after anything that modified the guest, and use
   * {@link Computer.clipboard} / {@link Computer.setClipboard} — or your own
   * guest check — there.
   *
   * Always `false` on a socket opened with {@link viewToken}, because the
   * daemon takes the extended-clipboard pseudo-encoding out of a watch-only
   * connection as it is negotiated. There the `false` is about the CREDENTIAL
   * rather than about the computer.
   *
   * When it is false, what to do depends on which half is missing and both are
   * needed. The CHANNEL is hardware and comes from a COLD start: stop the
   * computer and start it again, or start one that is already stopped.
   * Restarting a RUNNING computer will not do it — that resets the guest rather
   * than rebuilding the machine QEMU was given — and a computer back from a
   * suspend or a snapshot keeps whatever the capture had, so it can lose the
   * channel and need a stop and a start to get it back. The AGENT comes from
   * the image the computer was created from, which nothing moves it off:
   * installing the package yourself can make the bridge work but does not
   * change this signal, an unverified image reads `false` even where the agent
   * is present, and Windows guests never have it whatever the hardware says.
   *
   * `false` when the platform does not send it at all, which is the
   * conservative reading and deliberately not "unknown": the two ways to be
   * wrong are not symmetric. A `false` about a working bridge costs a caller
   * nothing but the socket, since the clipboard methods work there too, while a
   * `true` about an absent one is the silently dropped paste this field exists
   * to end. {@link said} is that rule — true only where the wire said so.
   */
  clipboard: boolean;
  /**
   * Whether this computer's sockets — {@link url}, {@link viewUrl},
   * {@link terminalUrl} and {@link eventsUrl} — also accept their credential
   * in a `Sec-WebSocket-Protocol` entry instead of the URL.
   *
   * When it is true, open the socket URL with its `token` query parameter
   * removed (every other parameter stays) and offer two subprotocols: the
   * socket's own — `binary` for the desktop, `mandala.v1` for the terminal and
   * the event stream — and `mandala.auth.` followed by the credential from
   * its field ({@link token} for {@link url}, {@link terminalUrl} and
   * {@link eventsUrl}; {@link viewToken} for {@link viewUrl}) as base64url
   * without padding. Take it from the field rather than from the URL's
   * `token`: the URLs are not promised to keep carrying it. The server answers with the socket's own
   * protocol and never echoes the credential. A URL that still carries `token`
   * keeps working, and then the entry is ignored.
   *
   * `false` when the platform does not send it, and then only the URL form
   * works: offering a subprotocol nobody answers fails the handshake.
   * {@link Computer.events} and `mandala terminal` read this and choose the
   * form for you.
   */
  subprotocolAuth: boolean;
  raw: Record<string, unknown>;
};

/**
 * Build a {@link VncConnect}, or `undefined` when the platform did not supply a
 * full set.
 *
 * Absent rather than partial is the platform's own rule: a URL built over a
 * missing credential is a string indistinguishable from a working one that
 * answers 401 forever. Anything short of both credentials is treated as no
 * connect surface at all.
 */
export function toVncConnect(d: unknown): VncConnect | undefined {
  if (!isRecord(d)) return undefined;
  const token = str(d.token);
  const viewToken = str(d.view_token);
  if (!token || !viewToken) return undefined;
  return {
    url: str(d.url),
    viewUrl: str(d.view_url),
    token,
    viewToken,
    embedUrl: str(d.embed_url),
    terminalUrl: str(d.terminal_url),
    eventsUrl: str(d.events_url),
    clipboard: said(d.clipboard),
    subprotocolAuth: said(d.subprotocol_auth),
    raw: { ...d },
  };
}

/**
 * The `events_url` off a raw connect surface, read WITHOUT the two desktop
 * credentials {@link toVncConnect} requires.
 *
 * A safety net rather than a fix for an observed payload, and worth saying
 * plainly which it is. The platform returns the whole connect surface or none
 * of it unless the caller is a viewer, and the viewer shape carries
 * `view_token` with no `token` and NO `events_url` at all — the stream URL is
 * built over the controlling credential, and a watch-only credential is not
 * given window titles. So the platform does not today send a surface that has
 * this field and is short a token.
 *
 * It is read separately anyway because the COUPLING was the mistake, not the
 * payload. `url` and `view_url` are built here over the two credentials, so
 * half a set is no connect surface — that is {@link toVncConnect}'s rule and it
 * stays. `events_url` is not built over either of them; it arrives whole. A
 * rule that happens to be safe because a second rule elsewhere never violates
 * it is one platform change away from not being safe, and the cost of not
 * relying on that is three lines.
 *
 * What actually bit is in {@link Computer.events}: a viewer's surface decoded
 * to `undefined`, and the absence read as "the platform could not reach the
 * host" — weather, retried forever, on a computer whose host had answered.
 * That branch now tests the raw `vnc` key (OPL-4215).
 */
export function vncEventsUrl(d: unknown): string {
  return isRecord(d) ? str(d.events_url) : '';
}

/**
 * Whether a raw connect surface says its sockets take the credential in a
 * subprotocol entry; see {@link VncConnect.subprotocolAuth}. Read off the raw
 * surface for {@link vncEventsUrl}'s reason, so that the flag always comes from
 * the same answer as the URL it is about.
 */
export function vncSubprotocolAuth(d: unknown): boolean {
  return isRecord(d) && said(d.subprotocol_auth);
}

/**
 * The controlling credential (`token`) off a raw connect surface, or
 * `undefined` where there is none — read raw for {@link vncEventsUrl}'s reason.
 * The credential the event stream and the terminal carry; their URLs are not
 * promised to.
 */
export function vncToken(d: unknown): string | undefined {
  return (isRecord(d) && str(d.token)) || undefined;
}

export type Template = {
  name: string;
  /**
   * The pinned `namespace/name@version`, when the platform sent one.
   *
   * Absent only from a host too old to advertise refs. It matters more than it
   * looks: since OPL-3789 a template an account PUBLISHED is named by its ref
   * and by nothing else — the short `name` still resolves to the platform's own
   * catalogue — so a listing without this cannot tell a caller how to launch
   * their own template. The platform publishes it for exactly that reason, and
   * this model was dropping it.
   */
  ref?: string;
  label: string;
  /** `'linux'`, `'windows'` or `'macos'`; an open set. */
  os: string;
  /**
   * The display protocol this template's desktop speaks: `'wayland'`, `'x11'`,
   * or ABSENT where the platform did not say.
   *
   * THREE READINGS AND NOT TWO. `if (t.desktop)` is the wrong test — an
   * explicit `'x11'` passes it — and so is treating the absence as X11. Branch
   * on `=== 'wayland'`.
   *
   * `os` is `linux` for both, so this is the field that separates them, and it
   * changes what a caller gets from routes they already use: on a Wayland guest
   * a window id is a compositor address rather than an X window id, and moving
   * or resizing a TILED window is refused rather than quietly ignored. A caller
   * who cannot see it cannot tell which of those two worlds they are driving.
   * That is the platform's own argument for publishing it where it drops
   * `family` as internal (OPL-4223), and this model dropped it anyway until
   * OPL-4259 — the same miss as `ref` above, found the same way.
   *
   * WHY THE ABSENCE IS NOT `'x11'`, which is the whole care in this field. A
   * host deployed before OPL-4223 does not send it, and the platform's
   * projector passes that silence through rather than inventing a value,
   * because naming one would assert a property of an image nobody claimed.
   * Defaulting to `'x11'` here would put that assertion back on this side of
   * the wire; defaulting to `''` would answer with a display protocol that does
   * not exist.
   *
   * It is also ALWAYS absent on a template you published, even one whose
   * document says `spec.desktop: wayland`: read `spec.desktop` in the document
   * `templates.get()` answers, or {@link Computer.desktop} on a computer created
   * from it.
   *
   * READ {@link Computer.desktop} WHEN YOU HAVE A COMPUTER. A computer keeps the
   * image it was cut from while a template's version can advance, so this
   * answers a question about the CATALOGUE and that one answers a question about
   * the MACHINE. The platform publishes the field in both places for exactly
   * that reason.
   */
  desktop?: string;
  /** The template's icon, absent when the platform did not supply one. */
  icon?: string;
  cpu: number;
  ramMb: number;
  diskGb: number;
  raw: Record<string, unknown>;
};

export function toTemplate(d: Record<string, unknown>): Template {
  return {
    name: str(d.name),
    ...(d.ref == null ? {} : { ref: str(d.ref) }),
    label: str(d.label),
    os: str(d.os),
    // Absent stays absent, like `ref` and for a stronger reason: `str()`'s
    // fallback would answer '' — a display protocol no host speaks — and a
    // fallback of 'x11' would be this client claiming something the platform
    // deliberately declines to claim.
    ...(d.desktop == null ? {} : { desktop: str(d.desktop) }),
    ...(d.icon == null ? {} : { icon: str(d.icon) }),
    cpu: num(d.cpu),
    ramMb: num(d.ram_mb),
    diskGb: num(d.disk_gb),
    raw: { ...d },
  };
}

/**
 * A template document this account published, from `POST` or `GET /templates/{ns}/{name}`.
 *
 * {@link Template} is what a LISTING answers — a name, a size, enough to launch
 * it. This is what a template IS, and the two are different shapes on purpose:
 * the listing has to stay small enough to render a picker from, and the document
 * carries build steps that can run to pages.
 */
export type PublishedTemplate = {
  /** `namespace/name@version`. What you pass as `template` to create a computer. */
  ref: string;
  /**
   * `sha256:…` of the document. Two publishes of the same digest are the same
   * template, which is what makes republishing an unchanged document a no-op
   * rather than a conflict.
   */
  docDigest: string;
  /**
   * The document itself, in its canonical form — the bytes {@link docDigest} is
   * over. Key order and whitespace may differ from what was sent; nothing else
   * does.
   */
  document: Record<string, unknown>;
  /** The catalogue row this document describes. */
  template: Template;
  /** Every version of this name, newest first. Read one with `version`. */
  versions: string[];
  /** Absent on a template the platform publishes — nobody published it. */
  publishedAt?: string;
  raw: Record<string, unknown>;
};

export function toPublishedTemplate(d: Record<string, unknown>): PublishedTemplate {
  const doc = d.document;
  const tpl = d.template;
  // Absent stays absent rather than becoming '': a shipped template was not
  // published by anybody, and an empty timestamp reads as one that is known
  // and blank rather than one that does not apply.
  const publishedAt = stamp(d.published_at);
  return {
    ref: str(d.ref),
    docDigest: str(d.doc_digest),
    document: isRecord(doc) ? { ...doc } : {},
    template: toTemplate(isRecord(tpl) ? tpl : {}),
    versions: Array.isArray(d.versions) ? d.versions.map((v) => str(v)) : [],
    ...(publishedAt === undefined ? {} : { publishedAt }),
    raw: { ...d },
  };
}

/**
 * What `POST /templates/validate` said about a document.
 *
 * Both outcomes are a 200 — an invalid document is an answer to the question,
 * not a failed request — so this never throws for {@link valid} being false.
 * {@link problems} lists EVERY problem at once. Publishing an invalid document
 * reports every problem too, as a `400` whose `err.body.problems` holds them;
 * validating gets them without claiming the ref.
 */
export type TemplateCheck = {
  valid: boolean;
  /** Every problem with the document, not just the first. Empty when valid. */
  problems: string[];
  /** The ref the document claims. Present only when it parsed far enough to have one. */
  ref?: string;
  /**
   * `sha256:…` of {@link canonical}. Changes with anything that changes what
   * the document means, a label included, and not with comments, key order,
   * whitespace or YAML vs JSON.
   */
  docDigest?: string;
  /**
   * `sha256:…` of only what decides the IMAGE.
   *
   * A new label or a version bump leaves it alone. Present only for a document
   * with no `spec.from`, which builds nothing (build steps need a parent to
   * layer onto). A document naming a parent has {@link buildDigestNeeds}
   * instead, since its digest cannot be computed without the parent's.
   */
  buildDigest?: string;
  /**
   * What the build digest would need, for a document that names a parent.
   *
   * REPLACES {@link buildDigest} rather than accompanying it. The platform
   * decides on `spec.from`: no parent gets a digest, a parent gets this
   * instead. So the two are never both present, and
   * a caller watching only for the digest sees a field missing and is told
   * nothing about why.
   *
   * A sentence meant to be read, naming what could not be computed: an
   * identity for the contents of the parent's image, which is a fact about a
   * host holding it rather than anything the author of a document has or could
   * send. That is why it is prose and not a second digest. This SDK dropped it
   * until OPL-4195, so a caller read {@link buildDigest}'s doc comment where
   * the platform had sent the answer for their own document.
   */
  buildDigestNeeds?: string;
  /**
   * The document as the digests were taken over it, key order and whitespace
   * normalised. Compact JSON, no trailing newline.
   *
   * What lets a caller check {@link docDigest} THEMSELVES rather than trusting
   * the platform to have hashed honestly. It is also what a ref is immutably
   * bound to: two YAML files differing only in comments and key order are the
   * same document and hash the same, which is why republishing one of them is
   * accepted as identical despite looking different.
   */
  canonical?: string;
  /**
   * The catalogue row this document describes — the same {@link Template} shape
   * `templates.list()` answers. Present only on a valid document.
   *
   * A raw record until OPL-4256, and the reason was true when it was written:
   * the route was forwarded with no projector, so what arrived was the daemon's
   * OWN row, carrying the `family` the document names where `GET /templates`
   * answers a projected shape that does not. Decoding two different shapes
   * through one function is what that comment refused, and rightly.
   *
   * OPL-4190 gave the route the public projection — the same one the listing
   * and `GET /templates/{ns}/{name}` already went through — so there is one
   * `Template` shape on the surface again and nothing left for a second reading
   * to preserve. What the raw record cost in the meantime was silence: a caller
   * who believed the comment wrote `check.template.family` and got `undefined`
   * from the day the control plane rolled, with no throw and, on a
   * `Record<string, unknown>`, no type error either.
   *
   * {@link raw} still carries whatever arrived, so `family` is readable there on
   * a control plane deployed before that projection.
   */
  template?: Template;
  raw: Record<string, unknown>;
};

export function toTemplateCheck(d: Record<string, unknown>): TemplateCheck {
  // The verdict is the whole answer, so it has to have been GIVEN. A decoder
  // turns an absent field into `false`, which here reads as "the platform
  // examined your document and rejected it" — a sentence nobody said. A
  // response that carries no verdict is drift, and drift that looks like a
  // rejection is worse than drift that says so (adversarial review, second
  // pass, OPL-3835).
  if (d.valid == null) {
    throw new MandalaError('expected a validation verdict to say whether the document is valid');
  }
  return {
    // TRUE ONLY. An unreadable verdict is not a verdict, and this is the field
    // whose whole job is to say whether a document is fit to publish — the one
    // direction a decoder must never guess in (OPL-3850).
    valid: said(d.valid),
    problems: Array.isArray(d.problems) ? d.problems.map((p) => str(p)) : [],
    ...(d.ref == null ? {} : { ref: str(d.ref) }),
    ...(d.doc_digest == null ? {} : { docDigest: str(d.doc_digest) }),
    ...(d.build_digest == null ? {} : { buildDigest: str(d.build_digest) }),
    // The digest and its absence-with-a-reason are an if/else on the wire, so
    // nothing here has to reconcile them: whichever one arrived is the one that
    // appears, and a payload carrying both would report both rather than pick.
    ...(d.build_digest_needs == null ? {} : { buildDigestNeeds: str(d.build_digest_needs) }),
    ...(d.canonical == null ? {} : { canonical: str(d.canonical) }),
    // A RECORD or nothing, still: `toTemplate` on a string or an array would
    // publish a row of empty names and zero sizes — a template present, typed,
    // and describing nothing — where absent says the truth, and `raw` keeps
    // whatever did arrive.
    ...(isRecord(d.template) ? { template: toTemplate(d.template) } : {}),
    raw: { ...d },
  };
}

/**
 * What a retire took away, from `DELETE /templates/{ns}/{name}`.
 *
 * Not a {@link PublishedTemplate} with a flag on it: the document is gone, so
 * there is nothing of that shape left to answer with.
 *
 * WHAT A RETIRE COSTS is worth knowing before calling it. It breaks RESOLUTION
 * and nothing else — a computer is built from the image the ref resolved to and
 * holds no reference to the document, so anything already running, stopped or
 * suspended is untouched. What it does not give back is the NAME: a retired ref
 * is refused for ever, identical bytes included, and {@link refsClaimed} does
 * not go down.
 */
export type RetiredTemplates = {
  /** The refs that were retired, newest version first. Never empty — an empty retire is a 404. */
  retired: string[];
  /** One value: everything in {@link retired} went in the same write. */
  retiredAt: string;
  /** The versions of this name still published, newest first. Empty means the name is gone. */
  versions: string[];
  /** How many templates the account holds now — the number the per-account ceiling is against. */
  templates: number;
  /**
   * How many refs this account has ever claimed, live and retired together.
   *
   * It does NOT go down when you retire, and there is a much larger ceiling on
   * it than on {@link templates}. The two move differently, and somebody
   * watching only the first would conclude that retiring is free.
   */
  refsClaimed: number;
  raw: Record<string, unknown>;
};

export function toRetiredTemplates(d: Record<string, unknown>): RetiredTemplates {
  return {
    retired: Array.isArray(d.retired) ? d.retired.map((r) => str(r)) : [],
    retiredAt: str(d.retired_at),
    versions: Array.isArray(d.versions) ? d.versions.map((v) => str(v)) : [],
    templates: num(d.templates),
    refsClaimed: num(d.refs_claimed),
    raw: { ...d },
  };
}

/**
 * A template build (platform OPL-3791) — compiling a document into an image.
 *
 * Not to be confused with a computer's disk copy, which the platform also calls
 * a build. This one is minutes long: `POST /builds` answers immediately with a
 * job, and {@link Builds.wait} is what watches it.
 */
export type TemplateBuild = {
  /** `bld-a1b2c3d4e5f6`-shaped. */
  id: string;
  /** The document this was built from, as `namespace/name@version`. */
  ref: string;
  /** `running`, `succeeded` or `failed`. */
  status: string;
  /** Why it failed, when it did. For a failing `run:` step, the end of that step's own output. */
  error: string;
  startedAt: string;
  /** Absent while it is still running. */
  finishedAt?: string;
  raw: Record<string, unknown>;
};

/**
 * A build's own id, refused when the record does not carry one.
 *
 * The tier this surface was missing. `.filter(isRecord)` drops an element that
 * is not a record at all — deliberately, and http.test.ts pins it — but a
 * record whose required identity is absent is the OTHER case, and the SDK
 * already had an answer for it: `computerRecord` throws a named,
 * route-specific error rather than letting an empty id reach a path builder and
 * fail somewhere else entirely.
 *
 * The build decoders coerced instead, so `toTemplateBuild({})` answered a
 * well-formed build with an empty id, and `builds.list` turned schema drift
 * into a shorter inventory that looked complete (adversarial review,
 * OPL-3835). Every build record the live platform sends carries `id`; this only
 * fires on one that does not.
 */
const buildId = (d: Record<string, unknown>, what: string): string => {
  const id = str(d.id);
  if (!id) throw new MandalaError(`expected ${what} to carry an id`);
  return id;
};

export function toTemplateBuild(d: Record<string, unknown>): TemplateBuild {
  const finishedAt = stamp(d.finished_at);
  return {
    id: buildId(d, 'a build'),
    ref: str(d.ref),
    status: str(d.status),
    error: str(d.error),
    startedAt: str(d.started_at),
    ...(finishedAt === undefined ? {} : { finishedAt }),
    raw: { ...d },
  };
}

/** One step of a build, in the order the document declares them. */
export type BuildStep = {
  /** Its position, 1-based. */
  n: number;
  /** `apt`, `run`, `file`, `mkdir`, `env`, or `finish` for the cleanup every build ends with. */
  kind: string;
  /** What the step does, from the document — the packages, the path, or the first real line of the script. */
  label: string;
  /**
   * `pending`, `running`, `done`, `failed`, or `skipped` for one an earlier
   * failure meant we never reached. `unknown` is a step whose record was lost
   * mid-build and rebuilt from the document: it ran, and what became of it
   * cannot be recovered. It also marks the last steps of a build whose log could
   * not be read to its end in time, which may or may not have run; if such a
   * build fails, no step is `failed` and {@link BuildProgress.step} is `0`.
   */
  status: string;
  startedAt?: string;
  finishedAt?: string;
  raw: Record<string, unknown>;
};

export function toBuildStep(d: Record<string, unknown>): BuildStep {
  // A `pending` step is the case both of these exist for: it has no start and
  // no finish, and the daemon's struct still carries two zero times.
  const startedAt = stamp(d.started_at);
  const finishedAt = stamp(d.finished_at);
  return {
    n: num(d.n),
    kind: str(d.kind),
    label: str(d.label),
    status: str(d.status),
    ...(startedAt === undefined ? {} : { startedAt }),
    ...(finishedAt === undefined ? {} : { finishedAt }),
    raw: { ...d },
  };
}

/**
 * What a build is DOING, as against what became of it (platform OPL-3794).
 *
 * A build is minutes long — most of them spent copying a multi-gigabyte base
 * image and then running the document's steps — so this says which step of how
 * many is running, and which one failed. It stays readable after the build has
 * finished, so a program that was not attached at the time can still see where
 * it stopped.
 */
export type BuildProgress = {
  id: string;
  /** The job's own status, restated so one poll answers both questions. */
  status: string;
  /**
   * Whether to stop polling.
   *
   * Derived from {@link status} and not from {@link phase}: a phase is read out
   * of the build's log, which the document's own `run:` steps write into, and
   * only the job decides whether a build worked.
   */
  done: boolean;
  /**
   * Where the build is in itself: `planning`, `staging`, `copying`, `building`,
   * `publishing`, and then `published`, `reused` or `failed`.
   *
   * `unknown` means the build finished without keeping a step-by-step record —
   * every build from before the endpoint existed is one. It is not reported as
   * `published` because a build that REUSED an existing image succeeds too, and
   * that distinction lived in the record that is missing. {@link status} is
   * still the answer.
   */
  phase: string;
  /**
   * Which step is running, 1-based, or the one that failed. `0` before the
   * first, and on a failed build when which step failed is not known.
   */
  step: number;
  /** How many steps there are. */
  of: number;
  /** Every step, in order, whatever its status — so the whole list renders from the first read. */
  steps: BuildStep[];
  /** One line about the phase, or why a failed build failed. */
  note: string;
  /** Why it failed, when it did. The same value `GET /builds/{id}` gives. */
  error: string;
  /**
   * When the build last MOVED, and not when this was last read — a build whose
   * steps have stopped advancing is one whose `updatedAt` stops advancing.
   */
  updatedAt: string;
  /**
   * True only where the fleet could not recognise its own build tool's output,
   * so the per-step position is unavailable. The build itself is unaffected and
   * {@link status} is still the answer.
   */
  unmatched: boolean;
  raw: Record<string, unknown>;
};

/**
 * The statuses a build STOPS on — two of the three the platform declares, the
 * third being `running`. There is no cancelled state on this
 * wire, so a build that is not running is one of these.
 */
const BUILD_TERMINAL = ['succeeded', 'failed'];

/**
 * Whether the wire sent a status a build STOPS on.
 *
 * Reads the raw value, and requires a string. `str()` coerces, and in
 * JavaScript coercion is not a classifier: `String(['succeeded'])` is
 * `'succeeded'`, because an array of one joins to its element. So a status of
 * `["succeeded"]` — which is not a status at all — read as terminal, and with a
 * `done` of true it produced a settled build and no contradiction (adversarial
 * review, OPL-3835). Python is safe from this by accident of formatting:
 * `str(["succeeded"])` is `"['succeeded']"` and matches nothing. Accident is
 * not agreement, so this is explicit on both sides.
 */
const terminalStatus = (v: unknown): boolean => typeof v === 'string' && BUILD_TERMINAL.includes(v);

/**
 * Whether this progress record says the build has STOPPED.
 *
 * THE SAME RULE THE PYTHON SDK USES, and getting there took both. The two
 * clients shipped this surface hours apart, each had its own adversarial review,
 * and each review found a real defect the other did not:
 *
 * - This one caught the contradiction. `{id, done: true, status: "running"}`
 *   claims to be finished while its status says otherwise, and taking `done` at
 *   its word turns an active build into a settled one. Python trusted the flag.
 * - Python caught the omission. A recognised `done` is authoritative, but an
 *   ABSENT or null one is a host that said nothing, and the status answers for
 *   it. This one read that as `false` and polled a finished build to its
 *   deadline.
 *
 * Neither had both halves, so the same payload ended a wait in one client and
 * not the other. A recognised TRUE is terminal only against a terminal status;
 * a recognised FALSE is not terminal; anything else falls back to the status.
 */
export const isBuildTerminal = (p: BuildProgress): boolean => p.done;

/**
 * Why this record cannot be believed, or `null` if it can.
 *
 * Only one shape qualifies: a `done` the wire actually said was true, against a
 * status a build does not stop on. Absent, null and unreadable are NOT
 * contradictions — they are a host that said nothing, and `isBuildTerminal`
 * answers them from the status.
 */
export function buildContradiction(p: BuildProgress): string | null {
  if (wire(p.raw.done) !== WIRE.TRUE) return null;
  // The RAW status, for the reason `terminalStatus` gives: `p.status` has been
  // through `str()` and a coerced value cannot be trusted to classify.
  if (terminalStatus(p.raw.status)) return null;
  return (
    `build ${p.id || '?'} reports done with status ${JSON.stringify(p.status)}, which is ` +
    `not one a build stops on (${BUILD_TERMINAL.join(' or ')}). The record contradicts ` +
    `itself, so neither half of it can be trusted — read builds.progress for the outcome`
  );
}

export function toBuildProgress(d: Record<string, unknown>): BuildProgress {
  return {
    id: buildId(d, 'build progress'),
    status: str(d.status),
    // A recognised FALSE is not terminal; everything else — a recognised TRUE,
    // an absent, null or unreadable one — is answered by the status. That makes
    // a `done` of true against a running status read FALSE, and
    // `buildContradiction` reports it (OPL-3835).
    done: wire(d.done) === WIRE.FALSE ? false : terminalStatus(d.status),
    phase: str(d.phase),
    step: num(d.step),
    of: num(d.of),
    steps: objectRows(d.steps, 'build step').map(toBuildStep),
    note: str(d.note),
    error: str(d.error),
    updatedAt: str(d.updated_at),
    // A caveat: it says the per-step position is unavailable, never that the
    // build is in trouble. Over-reporting it costs a caller the step counter.
    unmatched: caveat(d.unmatched),
    raw: { ...d },
  };
}

/**
 * A named size: a template plus a CPU/RAM/disk shape, from `GET /sizes`.
 *
 * These are the shapes the platform keeps pre-booted, so a create that passes
 * `id` as `size` is typically answered from the warm pool in about a second
 * where a custom shape boots cold.
 *
 * `allowed` is about the plan's per-computer ceilings only — what the account
 * already holds is not counted, so a create at an allowed size can still be
 * refused against the plan's pools. `cheapestPlan` is the plan to name when it
 * is false, or `undefined` if no purchasable plan admits the row.
 */
export type Size = {
  id: string;
  label: string;
  template: string;
  cpu: number;
  ramMb: number;
  diskGb: number;
  allowed: boolean;
  cheapestPlan?: string;
  raw: Record<string, unknown>;
};

export function toSize(d: Record<string, unknown>, which = 'a size'): Size {
  const cheapest = d.cheapest_plan;
  const shape = (key: string): number => {
    const n = count(d[key]);
    if (n === undefined || n < 0) throw new MandalaError(`expected ${which} to carry ${key}`);
    return n;
  };
  return {
    // Strict (OPL-6079): the id is what a create names, and a size whose
    // numbers or permission cannot be read is not one to offer at all.
    id: rowId(d, which),
    label: str(d.label),
    template: str(d.template),
    cpu: shape('cpu'),
    ramMb: shape('ram_mb'),
    diskGb: shape('disk_gb'),
    // Always sent. An unreadable or missing one fails the answer rather than
    // reading as "not allowed", which would hide a size the plan admits.
    allowed: flag(d.allowed, `${which}'s allowed`, true),
    cheapestPlan: cheapest == null ? undefined : str(cheapest),
    raw: { ...d },
  };
}

/** Effective plan catalogue identity, without account or billing identifiers. */
export type AccountPlan = { id: string; label: string };

/** Account pool ceilings. Zero is a real ceiling, never unlimited. */
export type AccountLimits = {
  maxComputers: number;
  vcpuPool: number;
  ramPoolMb: number;
  diskPoolGb: number;
  snapshotStorageBytes: number;
};

export type AccountPerComputer = { maxVcpu: number; maxRamMb: number; maxDiskGb: number };
/**
 * What the account may create beyond Linux computers.
 *
 * `windows`: whether this account may create Windows computers, which come only
 * from an administrator's grant to the account; no plan includes them. `macos`:
 * whether this account may create macOS computers, which are granted per
 * account on request rather than by a plan. A platform that does not send
 * `macos` reads `false`.
 */
export type AccountCapabilities = { windows: boolean; macos: boolean };
/** Independent inventory observations; false means that group's figures are null. */
export type AccountCompleteness = { computers: boolean; snapshots: boolean };

export type AccountUsage = {
  keptComputers: number | null;
  /** Configured CPU and disk include stopped computers. Disk is provisioned GB. */
  configuredVcpu: number | null;
  configuredDiskGb: number | null;
  runningOrReservedComputers: number | null;
  runningOrReservedVcpu: number | null;
  /** Running guest RAM plus pending reservations, in MB. */
  runningOrReservedRamMb: number | null;
  /** Indexed stored bytes, excluding in-flight capture reservations. */
  snapshotStorageBytes: number | null;
  /**
   * Nominal GB of the template builds the account keeps (each at its
   * template's disk size), including builds still running. They share the disk
   * pool with {@link configuredDiskGb}, which leaves them out: a create or a
   * disk resize is checked against `configuredDiskGb + keptBuildGb`, so the
   * room either has is `remaining.configuredDiskGb - keptBuildGb` (clamped at
   * zero). Independent of `complete`. `null` while the account's build history
   * could not be read, when a create or disk growth can be refused with a 503
   * until it is, and on a platform that does not send it.
   */
  keptBuildGb: number | null;
};

/** Headroom clamped at zero; usage remains visible even above plan ceilings. */
export type AccountRemaining = {
  keptComputers: number | null;
  configuredVcpu: number | null;
  /**
   * Disk ceiling minus configured disk. Kept template builds share the pool
   * and are NOT subtracted here: subtract `usage.keptBuildGb` too for the room
   * a create or disk resize has.
   */
  configuredDiskGb: number | null;
  runningOrReservedRamMb: number | null;
  /** Indexed-byte headroom does not predict snapshot capture admission. */
  snapshotStorageBytes: number | null;
};

/**
 * Instantaneous quota for the whole account, including for workspace-scoped keys.
 * Read `complete` before using numbers. This observation is advisory, reserves
 * nothing, and is separate from the historical metering in {@link UsageReport}.
 * Unknown future fields remain in `raw`, using the same shallow copy as Usage.
 */
export type AccountQuota = {
  scope: 'account';
  advisory: true;
  /** UTC collection completion time, not a consistency token. */
  observedAt: string;
  plan: AccountPlan;
  limits: AccountLimits;
  perComputer: AccountPerComputer;
  capabilities: AccountCapabilities;
  complete: AccountCompleteness;
  usage: AccountUsage;
  remaining: AccountRemaining;
  raw: Record<string, unknown>;
};

/** Decode required fields without coercing unknown consumption into zero. */
export function toAccountQuota(value: unknown): AccountQuota {
  const refuse = (field: string, expected: string): never => {
    throw new MandalaError(`expected an account quota report: ${field} must be ${expected}`);
  };
  const record = (v: unknown, field: string): Record<string, unknown> =>
    isRecord(v) ? v : refuse(field, 'an object');
  const text = (v: unknown, field: string): string =>
    typeof v === 'string' && v.length > 0 ? v : refuse(field, 'a nonempty string');
  const flag = (v: unknown, field: string): boolean =>
    typeof v === 'boolean' ? v : refuse(field, 'a boolean');
  const quantity = (v: unknown, field: string): number =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
      ? v
      : refuse(field, 'a nonnegative safe integer');
  const observed = (v: unknown, field: string, complete: boolean): number | null =>
    complete ? quantity(v, field) : v === null ? null : refuse(field, 'null when incomplete');
  const d = record(value, 'response');
  if (d.scope !== 'account') refuse('scope', 'account');
  if (d.advisory !== true) refuse('advisory', 'true');
  const observedAt = text(d.observed_at, 'observed_at');
  const instant = new Date(observedAt);
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(observedAt) ||
    !Number.isFinite(instant.getTime()) ||
    instant.toISOString().slice(0, 19) !== observedAt.slice(0, 19)
  )
    refuse('observed_at', 'a UTC timestamp');
  const plan = record(d.plan, 'plan');
  const limits = record(d.limits, 'limits');
  const per = record(d.per_computer, 'per_computer');
  const caps = record(d.capabilities, 'capabilities');
  const complete = record(d.complete, 'complete');
  const usage = record(d.usage, 'usage');
  const remaining = record(d.remaining, 'remaining');
  const computers = flag(complete.computers, 'complete.computers');
  const snapshots = flag(complete.snapshots, 'complete.snapshots');
  return {
    scope: 'account',
    advisory: true,
    observedAt,
    plan: { id: text(plan.id, 'plan.id'), label: text(plan.label, 'plan.label') },
    limits: {
      maxComputers: quantity(limits.max_computers, 'limits.max_computers'),
      vcpuPool: quantity(limits.vcpu_pool, 'limits.vcpu_pool'),
      ramPoolMb: quantity(limits.ram_pool_mb, 'limits.ram_pool_mb'),
      diskPoolGb: quantity(limits.disk_pool_gb, 'limits.disk_pool_gb'),
      snapshotStorageBytes: quantity(
        limits.snapshot_storage_bytes,
        'limits.snapshot_storage_bytes',
      ),
    },
    perComputer: {
      maxVcpu: quantity(per.max_vcpu, 'per_computer.max_vcpu'),
      maxRamMb: quantity(per.max_ram_mb, 'per_computer.max_ram_mb'),
      maxDiskGb: quantity(per.max_disk_gb, 'per_computer.max_disk_gb'),
    },
    capabilities: {
      windows: flag(caps.windows, 'capabilities.windows'),
      macos: caps.macos === undefined ? false : flag(caps.macos, 'capabilities.macos'),
    },
    complete: { computers, snapshots },
    usage: {
      keptComputers: observed(usage.kept_computers, 'usage.kept_computers', computers),
      configuredVcpu: observed(usage.configured_vcpu, 'usage.configured_vcpu', computers),
      configuredDiskGb: observed(usage.configured_disk_gb, 'usage.configured_disk_gb', computers),
      runningOrReservedComputers: observed(
        usage.running_or_reserved_computers,
        'usage.running_or_reserved_computers',
        computers,
      ),
      runningOrReservedVcpu: observed(
        usage.running_or_reserved_vcpu,
        'usage.running_or_reserved_vcpu',
        computers,
      ),
      runningOrReservedRamMb: observed(
        usage.running_or_reserved_ram_mb,
        'usage.running_or_reserved_ram_mb',
        computers,
      ),
      snapshotStorageBytes: observed(
        usage.snapshot_storage_bytes,
        'usage.snapshot_storage_bytes',
        snapshots,
      ),
      // Its own completeness, not `complete.computers`: null while build
      // history is unread, and an older platform leaves the key out.
      keptBuildGb:
        usage.kept_build_gb === undefined || usage.kept_build_gb === null
          ? null
          : quantity(usage.kept_build_gb, 'usage.kept_build_gb'),
    },
    remaining: {
      keptComputers: observed(remaining.kept_computers, 'remaining.kept_computers', computers),
      configuredVcpu: observed(remaining.configured_vcpu, 'remaining.configured_vcpu', computers),
      configuredDiskGb: observed(
        remaining.configured_disk_gb,
        'remaining.configured_disk_gb',
        computers,
      ),
      runningOrReservedRamMb: observed(
        remaining.running_or_reserved_ram_mb,
        'remaining.running_or_reserved_ram_mb',
        computers,
      ),
      snapshotStorageBytes: observed(
        remaining.snapshot_storage_bytes,
        'remaining.snapshot_storage_bytes',
        snapshots,
      ),
    },
    raw: { ...d },
  };
}

/** The period an account is billed on. */
export type UsagePeriod = {
  start: string;
  end: string;
  /**
   * `"subscription"` when the boundary came from the plan's own billing period,
   * which is what an invoice is anchored to. `"subscription-projected"` for a
   * short time after a renewal: `start` is exact, but `end` is an estimate, so
   * never quote it as a renewal date. `"calendar-month"` when there is no
   * billing period to take it from, in which case the period is the current UTC
   * month. That does not mean the account has no subscription, so do not branch
   * on it to decide whether there is a plan. An open set: new values may be
   * added.
   */
  source: string;
};

/** One computer's share of a window. */
export type ComputerUsage = {
  id: string;
  name: string;
  runHours: number;
  vcpuHours: number;
  ramGbHours: number;
  /**
   * This computer is no longer on the fleet. It ran during the window and was
   * deleted, which is why it appears in usage and not in `client.computers.list()`
   * — the line is not stale, the machine is gone.
   */
  gone: boolean;
};

/**
 * What an account used, with the per-computer breakdown behind the totals.
 *
 * The two storage figures stay separate because the remedies are: a computer's
 * disk is provisioned at create and released at delete, and snapshots come and
 * go under your plan's retention and your own deletions. One summed number
 * would be a figure nobody could act on.
 */
export type UsageTotals = {
  runHours: number;
  vcpuHours: number;
  ramGbHours: number;
  snapshotGbHours: number;
  snapshotGbMonths: number;
  diskGbHours: number;
  diskGbMonths: number;
  /**
   * The breakdown, which is what makes a total checkable.
   *
   * EMPTY on a workspace-scoped API key, and empty rather than absent so that
   * reading it never needs a null check. Usage is metered per
   * ACCOUNT, so these lines cover the whole account and would name computers
   * outside such a key's scope; the platform withholds them and sends the
   * account-wide totals either way. {@link UsageReport.breakdown} is how to tell
   * "no metered computers ran" from "this key may not see which did". macOS
   * computers are never listed.
   */
  computers: ComputerUsage[];
};

/**
 * What `client.usage.read()` answers.
 *
 * READ {@link UsageReport.degraded} AND {@link UsageReport.unmetered} BEFORE
 * USING THE NUMBERS. Every figure is a sum across the hypervisors this
 * account's computers are on, so a host that did not contribute does not leave
 * a hole anybody could notice — it leaves a total that is quietly too small.
 * The platform answers 200 with these two flags rather than refusing, because a
 * caveat in the same body cannot be missed the way a missing row can, and
 * because neither is guaranteed to clear by retrying.
 *
 * `raw` carries the whole payload, nested objects included, so a field the
 * platform adds later is readable without a release of this package. It is on
 * this type only and not on the three above, which would be three more copies
 * of the same bytes.
 */
export type UsageReport = {
  /**
   * The period this ACCOUNT is billed on — not necessarily the window that was
   * measured. {@link UsageReport.from} and {@link UsageReport.to} are that, and
   * they differ whenever a window was named, and also on a billing period
   * longer than 62 days, which the default window measures over only its most
   * recent 62 days.
   */
  period: UsagePeriod;
  from: string;
  /**
   * The end of the measured window, and worth reading rather than assuming: a
   * `to` in the future is answered as now, because the future holds no usage.
   */
  to: string;
  usage: UsageTotals;
  /**
   * Some usage history could not be read or was written off, so every figure
   * may be too small. A later read can recover from an outage, but a window that
   * includes written-off history stays degraded, so do not poll until this is
   * false.
   */
  degraded: boolean;
  /**
   * The same shortfall from the other cause: a hypervisor is up and running a
   * daemon older than the meter, so it has no hours to report. Waiting does not
   * fix this one, which is why it is a separate flag rather than the same one.
   */
  unmetered: boolean;
  /**
   * Whether {@link UsageTotals.computers} is the real breakdown rather than a
   * withheld one — false on a workspace-scoped key. Derived from the payload's
   * shape (the platform omits the field rather than sending an empty array), so
   * an empty breakdown can be told from an invisible one.
   */
  breakdown: boolean;
  /**
   * The last UTC day (`YYYY-MM-DD`) whose usage has settled for metering — a
   * contiguous prefix, so a day still being held back stops the count where it
   * is. `undefined` when none of the window has settled yet.
   *
   * NOT a caveat on the totals, which are live from the ledger and true through
   * {@link UsageReport.to}. It answers the other question, and it is the one to
   * check to distinguish settled metering from live usage.
   */
  reportedThrough?: string;
  raw: Record<string, unknown>;
};

export function toUsageReport(d: Record<string, unknown>): UsageReport {
  const period = isRecord(d.period) ? d.period : {};
  // The totals object has to have been SENT. Absent, every `num()` below
  // answers 0 and both caveat flags read false, so a body carrying no figures
  // at all was presented as a real and empty billing window — a bill nobody
  // rendered, reported as a bill of nothing, to the one caller who reads this
  // route to find out what they are spending.
  //
  // REFUSED rather than caveated, which was the first fix and the wrong one.
  // `degraded` is documented as history that could not be read or was written
  // off, and `unmetered` as a host with no meter; a response with no totals
  // object is neither, it is drift, and either flag would misreport it.
  // `Usage.read` already refuses a body that is not a record; this is the same
  // refusal one field in (OPL-4215).
  if (!isRecord(d.usage)) {
    throw new MandalaError('expected a usage report to carry its totals');
  }
  const totals = d.usage;
  const rows = objectRows(totals.computers, 'usage computer');
  const through = d.reported_through;
  return {
    period: { start: str(period.start), end: str(period.end), source: str(period.source) },
    from: str(d.from),
    to: str(d.to),
    usage: {
      runHours: num(totals.run_hours),
      vcpuHours: num(totals.vcpu_hours),
      ramGbHours: num(totals.ram_gb_hours),
      snapshotGbHours: num(totals.snapshot_gb_hours),
      snapshotGbMonths: num(totals.snapshot_gb_months),
      diskGbHours: num(totals.disk_gb_hours),
      diskGbMonths: num(totals.disk_gb_months),
      computers: rows.map((c, i) => ({
        id: rowId(c, `usage computer ${i}`),
        name: str(c.name),
        runHours: num(c.run_hours),
        vcpuHours: num(c.vcpu_hours),
        ramGbHours: num(c.ram_gb_hours),
        // Absent is a line about a computer that still exists; an unreadable
        // value fails the answer rather than guessing which.
        gone: flag(c.gone, `usage computer ${i}'s gone`),
      })),
    },
    // Caveats on every figure above, and the reason this type tells callers to
    // read them first. An unreadable one leaves the totals unexplained, which is
    // the state these two exist to make impossible.
    degraded: caveat(d.degraded),
    unmetered: caveat(d.unmetered),
    // Presence, not emptiness. The platform drops the key for a scoped
    // credential and sends `[]` for an account that ran nothing, and those are
    // different answers: one is "you may not see this", the other is "there was
    // nothing to see".
    breakdown: Array.isArray(totals.computers),
    reportedThrough: through == null ? undefined : str(through),
    raw: { ...d },
  };
}

/**
 * Where a lot of AI credits came from: `plan_grant` (the plan's monthly
 * grant), `trial_grant` (the free trial's AI credit grant), `admin_grant`,
 * `topup` (a purchased pack) or `adjust`. An open set: a kind this version
 * does not know is kept as sent.
 */
export type CreditLotKind =
  | 'plan_grant'
  | 'trial_grant'
  | 'admin_grant'
  | 'topup'
  | 'adjust'
  | (string & {});

/**
 * What one ledger entry did: `credit` adds a lot, `debit` and `clawback`
 * consume credits (and may create debt), `expire` removes a remainder, and
 * `debt_settle` applies a new credit to existing debt. An open set, like
 * {@link CreditLotKind}: the amounts carry no sign, so never add up a kind you
 * do not know the direction of.
 */
export type CreditEntryKind =
  | 'credit'
  | 'debit'
  | 'expire'
  | 'clawback'
  | 'debt_settle'
  /**
   * One host's share of one UTC day of pay-as-you-go computers, charged once the
   * day has closed. A day can have several: add them up. Consumes credits and
   * may create debt.
   */
  | 'compute'
  | (string & {});

/** One unexpired lot of credits with something left in it. Amounts are USD micros. */
export type CreditLot = {
  id: string;
  kind: CreditLotKind;
  /** What the lot was issued with. One USD is 1,000,000 micros. */
  amountMicros: number;
  /** What is left in it, before account debt and active reservations. */
  remainingMicros: number;
  /** Exclusive expiry instant, RFC 3339 UTC. */
  expiresAt: string;
  createdAt: string;
};

/** The current plan period's grant. */
export type CreditGrant = {
  periodStart: string;
  /** Exclusive end of the period. */
  periodEnd: string;
  /**
   * Issued this period, upgrade differences included, less what a downgrade took
   * back: unspent allowance, and allowance already spent above the share for the
   * time on each plan, which is charged as a `"clawback"` entry and may create
   * debt. 0 from a renewal until that period's invoice is paid, usually about
   * an hour, and for as long as the payment is declined; until then only other
   * credit, such as a top-up, funds a run. An invoice paid after its period has
   * ended issues nothing.
   */
  grantedMicros: number;
  /** Issued minus remaining: spending, debt settlement and removed credits, not only model use. */
  usedMicros: number;
};

/** One line of the credit journal. */
export type CreditEntry = {
  /** The journal sequence number; entries come newest first. */
  id: number;
  /**
   * The lot a `"credit"`, `"expire"` or `"debt_settle"` entry applies to; always
   * null on `"debit"`, `"compute"` and `"clawback"`.
   */
  lotId: string | null;
  kind: CreditEntryKind;
  /** Nonnegative: read the direction off {@link CreditEntry.kind}. */
  amountMicros: number;
  /** New debt this entry created — not the account's running debt. */
  debtMicros: number;
  /** The model a debit was billed for; `null` otherwise. */
  model: string | null;
  /** The funded run a debit belongs to; `null` otherwise. */
  runId: string | null;
  /** The model call within that run; `null` otherwise. */
  step: number | null;
  createdAt: string;
};

/**
 * What `client.credits.read()` answers: the account's AI credit balance, its
 * live lots, the current plan grant, and ONE page of the journal.
 *
 * Every amount is an integer number of USD micros (1,000,000 = $1), markup
 * already included. The balances and lots are current on every page, not pinned
 * to the first; follow {@link CreditReport.nextBefore} for older entries.
 */
export type CreditReport = {
  /** Unexpired, unspent lot remainders, summed. */
  balanceMicros: number;
  /**
   * Balance minus debt, held credits and pay-as-you-go compute priced but not
   * yet charged. May be negative, and is zero while {@link CreditReport.frozen}.
   * Not a promise that a funded run will be admitted.
   */
  availableMicros: number;
  /** Reserved for model calls in flight. */
  heldMicros: number;
  /** Outstanding debt, which the next grant or top-up settles first. */
  debtMicros: number;
  /** No recognized plan, or the account is suspended: credits are kept, but cannot be spent, and still expire. */
  frozen: boolean;
  /** This plan period's grant; `null` with no current plan period. */
  grant: CreditGrant | null;
  /** Unexpired lots with a positive remainder, earliest expiry first. */
  lots: CreditLot[];
  /** This page of the journal, newest first. */
  entries: CreditEntry[];
  /** Pass as `before` for the next, older page; `null` on the last one. */
  nextBefore: number | null;
  /**
   * How the account pays for computers: `subscription`, `trial`, `payg` (pay
   * as you go, from this same balance) or `none`. An open set. `null` from a
   * platform that does not say.
   */
  billingMode: BillingMode | null;
  /**
   * On pay as you go, what the account's computers cost an hour right now, in
   * USD micros: compute for the running ones (and any your own templates are
   * booting to prepare fast launches), disk for every one that exists (none
   * while the balance is used up). macOS computers are not counted: where a Mac
   * is charged for, it is by the UTC day, which
   * {@link CreditReport.runwaySeconds} allows for. `null` on any other billing
   * mode, and while the platform cannot read every computer's state, rather than a
   * figure that would be short.
   */
  burnMicrosPerHour: number | null;
  /**
   * On pay as you go, how many seconds the balance lasts at
   * {@link CreditReport.burnMicrosPerHour} and with any Mac's daily charge. `0`
   * once it is used up, even with nothing burning (running computers are then
   * suspended, or stopped where a session cannot be saved, and nothing new
   * starts); `null` when nothing is burning and the credit outlasts any Mac days
   * still to be charged for, when the burn is unknown, and on any other billing
   * mode.
   */
  runwaySeconds: number | null;
  raw: Record<string, unknown>;
};

/** How an account pays for computers. An open set: treat a value you do not know as `none`. */
export type BillingMode = 'subscription' | 'trial' | 'payg' | 'none' | (string & {});

/**
 * Decode a credit report, refusing rather than guessing.
 *
 * Every field the platform documents is required and type-checked, the way
 * {@link toAccountQuota} reads the account: this is money, and an amount this
 * SDK could not read reported as zero would be a balance nobody has. Unknown
 * extra fields are not refused — they stay in `raw` — and the two `kind`s are
 * open sets, so the platform can add one without breaking every read.
 */
export function toCreditReport(value: unknown, method: string, path: string): CreditReport {
  const refuse = (field: string, expected: string): never => {
    throw new MandalaError(
      `expected a credit report from ${method} ${path}: ${field} must be ${expected}`,
    );
  };
  const record = (v: unknown, field: string): Record<string, unknown> =>
    isRecord(v) ? v : refuse(field, 'an object');
  const text = (v: unknown, field: string): string =>
    typeof v === 'string' && v.length > 0 ? v : refuse(field, 'a nonempty string');
  const nullableText = (v: unknown, field: string): string | null =>
    v === null
      ? null
      : typeof v === 'string' && v.length > 0
        ? v
        : refuse(field, 'null or a nonempty string');
  const micros = (v: unknown, field: string): number =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 0
      ? v
      : refuse(field, 'a nonnegative safe integer');
  const signedMicros = (v: unknown, field: string): number =>
    typeof v === 'number' && Number.isSafeInteger(v) ? v : refuse(field, 'a safe integer');
  const positive = (v: unknown, field: string): number =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= 1
      ? v
      : refuse(field, 'a positive safe integer');
  const instant = (v: unknown, field: string): string => {
    const s = text(v, field);
    const at = new Date(s);
    if (
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(s) ||
      !Number.isFinite(at.getTime()) ||
      at.toISOString().slice(0, 19) !== s.slice(0, 19)
    )
      refuse(field, 'an RFC 3339 UTC timestamp');
    return s;
  };
  const list = (v: unknown, field: string): unknown[] =>
    Array.isArray(v) ? v : refuse(field, 'an array');

  const d = record(value, 'the response');
  if (typeof d.frozen !== 'boolean') refuse('frozen', 'a boolean');
  const grant =
    d.grant === null
      ? null
      : (() => {
          const g = record(d.grant, 'grant');
          return {
            periodStart: instant(g.period_start, 'grant.period_start'),
            periodEnd: instant(g.period_end, 'grant.period_end'),
            grantedMicros: micros(g.granted_micros, 'grant.granted_micros'),
            usedMicros: micros(g.used_micros, 'grant.used_micros'),
          };
        })();
  const lots = list(d.lots, 'lots').map((v, i): CreditLot => {
    const at = `lots[${i}]`;
    const lot = record(v, at);
    return {
      id: text(lot.id, `${at}.id`),
      kind: text(lot.kind, `${at}.kind`),
      amountMicros: micros(lot.amount_micros, `${at}.amount_micros`),
      remainingMicros: micros(lot.remaining_micros, `${at}.remaining_micros`),
      expiresAt: instant(lot.expires_at, `${at}.expires_at`),
      createdAt: instant(lot.created_at, `${at}.created_at`),
    };
  });
  const entries = list(d.entries, 'entries').map((v, i): CreditEntry => {
    const at = `entries[${i}]`;
    const entry = record(v, at);
    return {
      id: positive(entry.id, `${at}.id`),
      lotId: nullableText(entry.lot_id, `${at}.lot_id`),
      kind: text(entry.kind, `${at}.kind`),
      amountMicros: micros(entry.amount_micros, `${at}.amount_micros`),
      debtMicros: micros(entry.debt_micros, `${at}.debt_micros`),
      model: nullableText(entry.model, `${at}.model`),
      runId: nullableText(entry.run_id, `${at}.run_id`),
      step: entry.step === null ? null : micros(entry.step, `${at}.step`),
      createdAt: instant(entry.created_at, `${at}.created_at`),
    };
  });
  return {
    balanceMicros: micros(d.balance_micros, 'balance_micros'),
    availableMicros: signedMicros(d.available_micros, 'available_micros'),
    heldMicros: micros(d.held_micros, 'held_micros'),
    debtMicros: micros(d.debt_micros, 'debt_micros'),
    frozen: d.frozen as boolean,
    grant,
    lots,
    entries,
    nextBefore: d.next_before === null ? null : positive(d.next_before, 'next_before'),
    // Absent from a platform that predates pay as you go; read as unknown
    // rather than refused, so this SDK can be upgraded first.
    billingMode: d.billing_mode === undefined ? null : text(d.billing_mode, 'billing_mode'),
    burnMicrosPerHour:
      d.burn_micros_per_hour === undefined || d.burn_micros_per_hour === null
        ? null
        : micros(d.burn_micros_per_hour, 'burn_micros_per_hour'),
    runwaySeconds:
      d.runway_seconds === undefined || d.runway_seconds === null
        ? null
        : micros(d.runway_seconds, 'runway_seconds'),
    raw: { ...d },
  };
}

/**
 * The one snapshot state that is not a snapshot.
 *
 * A capture registers its row before any bytes move and that row becomes
 * `pending` in place, under the id it was allocated (platform OPL-4562). So
 * "still going" is a STATE to read and not an id to recognise — it used to be
 * both, when the placeholder was called `cap-` and the computer's own id.
 */
const CAPTURING = 'capturing';

/**
 * The snapshot states that are not a capture in flight, named rather than
 * inferred.
 *
 * Only {@link acceptedCapture} reads this, and only about a POST answer — see
 * there for why that one question needs an allow-list where every other state
 * test on this surface is a deny-list.
 */
const LANDED = ['pending', 'durable', 'deleting'];

export type Snapshot = {
  id: string;
  computerId: string;
  /**
   * The source computer's name — its current one where the computer still
   * exists, so a rename shows through without re-reading anything, and the name
   * at capture for an orphan, which is all there is left of it.
   *
   * `''` on a snapshot taken before the platform recorded this, and on an
   * {@link unreachable} placeholder.
   */
  computerName: string;
  name: string;
  /** `"disk"`, or `"memory"` for a live RAM+disk capture. */
  kind: string;
  /**
   * Where these bytes have got to, and what may be done with them.
   *
   * - `"capturing"` — still being taken, and NOT a snapshot yet: restore, clone
   *   and delete all answer 404 on one (on a macOS computer they throw a
   *   ConflictError instead, with `reason: "contention"`: code `capturing` for
   *   a delete, `not_ready` for a restore or clone; it clears when the capture
   *   lands, so it is safe to retry), and one can appear anywhere in a
   *   listing, so read `state` on every row. THE ID
   *   IS ALREADY THE SNAPSHOT'S OWN — allocated before the copy starts and kept
   *   when it lands — so this is the row to poll rather than a stand-in that
   *   gets replaced by something under another id (platform OPL-4562). It used
   *   to be `cap-` and the computer's own id, which named the WORK rather than
   *   the thing, leaving a caller nothing to match on but "the newest row of a
   *   fresh listing" — a guess a scheduled capture landing in the same window
   *   gets wrong. See {@link capturing}.
   *
   *   A capture that FAILS leaves nothing: the row disappears and no snapshot
   *   takes its place, which is the only signal there is.
   * - `"pending"` — on its host and usable. This is the point to act from.
   * - `"durable"` — in backup storage too. See {@link durable}.
   * - `"deleting"` — a deletion that began and has not finished, whether still
   *   running or stalled; only listed when asked for, with `includeUnfinished`. THERE IS NO STATE THAT MEANS DELETED:
   *   a deletion that finished takes its row with it, so what a deletion is
   *   waited on is the row's ABSENCE — the opposite polarity to a capture, which
   *   leaves no row when it FAILS. See {@link Snapshots.delete}.
   */
  state: string;
  sizeBytes: number;
  createdAt: string;
  incremental: boolean;
  /** True if the scheduler took this rather than a person. */
  auto: boolean;
  /** True once replicated to backup storage. */
  durable: boolean;
  /**
   * True while this is a capture in flight rather than a snapshot.
   *
   * What {@link Computer.snapshot} hands back under `wait: false`, and what a
   * listing shows for a capture somebody else started. Restore, clone and
   * delete all answer 404 on one (a macOS computer answers a retryable
   * ConflictError with `reason: "contention"` instead, code `capturing` on a
   * delete and `not_ready` on a restore or clone); {@link id} is nonetheless
   * the id the snapshot
   * will keep, so it is what to poll on.
   */
  capturing: boolean;
  /** A live capture: forks and restores without booting. */
  memory: boolean;
  /**
   * True when its computer is gone.
   *
   * Such a snapshot can still be cloned into a new computer, but cannot be
   * restored — a restore puts the disk back on a source that no longer exists.
   */
  orphaned: boolean;
  /**
   * `true` when the platform could not establish whether the source computer
   * exists (absent otherwise) — so {@link orphaned} is false because nobody could say, not because
   * the computer was seen. The snapshot's bytes may still be reachable.
   */
  computerUnreachable?: boolean;
  /**
   * Whether the source computer's CURRENT host holds a usable copy, which is
   * what a restore needs. `false` for a copy left on a host the computer has
   * since moved away from — a clone still works whenever the snapshot itself is
   * reachable. `undefined` when the platform did not say (an older platform, or
   * an {@link unreachable} placeholder).
   */
  restoreAvailable?: boolean;
  /**
   * True for a placeholder the platform appended for a snapshot it could not
   * reach during a partial listing.
   *
   * It carries an id and nothing else — not even `computerId`, because there
   * was no host to say what it belongs to. Filtering a listing by computer must
   * keep these, or the filter deletes precisely the markers that say something
   * is missing and then reports a confident count.
   */
  unreachable: boolean;
  /**
   * The shape a clone of this snapshot comes up as.
   *
   * Carried on the snapshot rather than read off its computer, because the
   * computer may be gone and the snapshot is still cloneable — and because a
   * computer that was resized after the capture no longer describes it. Zero and
   * `''` on an {@link unreachable} placeholder, which carries an id and nothing
   * else.
   */
  os: string;
  template: string;
  cpu: number;
  ramMb: number;
  diskGb: number;
  /**
   * The screen the capture was taken at, `WIDTHxHEIGHTxDEPTH`, and the
   * coordinate space a clone of it will click in. Not recorded for a macOS
   * computer's snapshot, where it always reads `1280x800x24`: read the
   * `resolution` of the computer, or of the clone once it is running.
   */
  resolution: string;
  raw: Record<string, unknown>;
};

/**
 * The rows out of a `GET /moves` envelope, or a refusal naming what arrived.
 *
 * `{ moves: [...] }` is the shape. Anything else is the platform failing to
 * answer, and reading it as `[]` turned one malformed 200 into two different
 * false statements: a quiet account from {@link Moves.list}, and — in
 * `Computer.waitForMove` — the claim that the computer had been DELETED, which
 * that wait now makes on the FIRST poll of a listing it could read whole. All
 * the more reason the envelope has to be held to its shape here: an empty array
 * is a listing that does not carry the move, and a listing nobody can parse is
 * not one of those.
 */
export function moveRows(
  data: unknown,
  method: string,
  path: string,
): { rows: Record<string, unknown>[]; unreadable: number } {
  if (!isRecord(data) || !Array.isArray(data.moves)) {
    throw new MandalaError(
      `expected a JSON object with a moves array from ${method} ${path}, got: ${`${JSON.stringify(data)}`.slice(0, 200)}`,
    );
  }
  const rows = data.moves.filter(isRecord);
  return { rows, unreadable: data.moves.length - rows.length };
}

/**
 * The rows, refused whole if any of them is not one.
 *
 * The posture {@link toWindowListing} takes, and it belongs to the LISTING
 * callers: `Moves.list` answers "these are the moves on this account", and a
 * row it dropped makes that answer short with nothing to say so.
 *
 * `Computer.waitForMove` deliberately does NOT come through here, and what
 * makes the difference is what `/moves` is. It is account-WIDE — which is why
 * that method filters it by computer id at all — so a row this client cannot
 * read is most likely another computer's, and refusing on it would abort a
 * wait over a move that is present, readable and running. It reads
 * {@link moveRows} instead and spends `unreadable` only where the count
 * changes the answer: a listing that has stopped carrying this move may be
 * called a dropped row only if every row of it was decodable, because a row
 * this client could not read might be that very move.
 */
export function expectMoves(
  data: unknown,
  method: string,
  path: string,
): Record<string, unknown>[] {
  const { rows, unreadable } = moveRows(data, method, path);
  if (unreadable > 0) {
    const all = (data as { moves: unknown[] }).moves;
    const bad = all.findIndex((m) => !isRecord(m));
    throw new MandalaError(
      `expected every move from ${method} ${path} to be a JSON object, but row ${bad} of ` +
        `${all.length} is ${`${JSON.stringify(all[bad] ?? null)}`.slice(0, 200)}`,
    );
  }
  return rows;
}

/**
 * An RFC3339 instant, zone and all.
 *
 * The zone is the point. `Date.parse('2026-08-23 01:00:00')` answers a number —
 * for that wall clock in the LOCAL zone — so a hand-written stamp with no `Z`
 * silently names an instant hours from the one it reads as.
 */
const RFC3339 = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/;

/**
 * The `startedAt` a wait is anchored to: the exact string to match rows against.
 *
 * WHAT THE PLATFORM GUARANTEES, since everything here follows from it.
 * `computer_moves` is keyed by `computer_id` — one row per computer, ever — and
 * a move is written with `INSERT OR REPLACE` inside the transaction that
 * precedes the 202. So a listing filtered to one computer has at most ONE row,
 * and there is nothing to select between: no nearest, no tolerance, no window.
 * The `started_at` on that row is the same stored string the 202 handed back,
 * out of one database and written once, so the two are compared by EQUALITY and
 * not by distance. There is no second rendering to be off by a fraction of a
 * second, and no clock skew, because there is no second clock.
 *
 * The anchor still earns its place, for the other half of `INSERT OR REPLACE`:
 * a second relocate on the same computer REPLACES this move's row mid-wait.
 * Without the anchor the wait would read the new move's `state` and `detail` as
 * the outcome of the one it was started for. Equality is what notices.
 *
 * A string is held to RFC3339-with-a-zone rather than to whatever `Date.parse`
 * will take, because that catches a typo before any request is made. It is only
 * a SHAPE test: the match is exact string equality, so a persisted anchor must
 * be the value the platform stored, verbatim — `2026-08-23T02:00:12.699Z` and
 * not the same instant re-formatted by a date library, which is a different
 * string and matches nothing.
 *
 * A {@link Move}'s own `startedAt` is checked with `Date.parse` and no shape
 * test, because it came off the platform in the platform's own spelling and
 * holding it to a stricter rule than the rows it will be compared against would
 * refuse a wait that can otherwise be answered perfectly well. What is refused
 * is a move with no readable start at all, which is a move nothing can be
 * anchored to — `str()` renders an absent `started_at` as `''`, and an anchor of
 * `''` would match a row whose start the platform never sent.
 *
 * WHOSE MISTAKE IT WAS decides the class, and `raw` is what tells them apart.
 * Every `Move` comes out of `toMove`, which always sets `raw`, so a value
 * carrying one came off the wire: `Computer.relocate` guards its own 202, which
 * leaves `client.moves.list()` as the route that can hand back a row the
 * platform sent with no readable `started_at` — a platform omission, so a
 * {@link MandalaError} naming that route, for the reason `relocate`'s guard
 * exists. Anything else with no `raw` is a value the caller assembled or a
 * misplaced options object, and stays a {@link ValidationError} — which now says
 * what changed, because the old two-argument-optional signature let
 * `waitForMove({ pollMs: 1 })` compile, and a message that only reports an
 * unreadable `startedAt` never tells that caller where their options went.
 */
const SIGNATURE =
  `waitForMove's first argument is the move to wait for and is required; options are the ` +
  `SECOND argument — waitForMove(move, { pollMs })`;

export const moveAnchor = (move: Move | string): string => {
  if (typeof move === 'string') {
    if (!RFC3339.test(move)) {
      throw new ValidationError(
        `move must be the Move that relocate() returned, or an RFC3339 timestamp with a zone ` +
          `like 2026-08-23T01:00:00Z — got ${JSON.stringify(move).slice(0, 120)}. ${SIGNATURE}`,
      );
    }
    return move;
  }
  const startedAt = isRecord(move) ? str(move.startedAt) : '';
  if (Number.isNaN(Date.parse(startedAt))) {
    const shown = `${JSON.stringify(move)}`.slice(0, 120);
    if (isRecord(move) && isRecord(move.raw)) {
      throw new MandalaError(
        `this Move has no readable startedAt to wait from, which is what waitForMove anchors ` +
          `to; a Move off GET ${MOVES} with no readable started_at is the platform having ` +
          `omitted it, not a value you chose — got: ${shown}`,
      );
    }
    throw new ValidationError(
      `move must be the Move that relocate() returned, and this one has no readable startedAt ` +
        `to wait from: ${shown}. ${SIGNATURE}`,
    );
  }
  return startedAt;
};

/**
 * Whether a ROW off the wire belongs to the computer named.
 *
 * The raw field against the id, rather than the decoded `computerId`, for the
 * reason {@link terminalStatus} gives about a status: `str()` is a coercion and
 * a coercion cannot decide identity. `String(['vm-1'])` is `'vm-1'`, because an
 * array of one joins to its element — so a row whose `computer_id` arrived as
 * `["vm-1"]` matched a filter for `vm-1` and was handed to a caller who asked
 * for their own snapshots, on a listing usually read just before an
 * irreversible delete (Codex adversarial review, OPL-3850). Python is safe from
 * this by accident of formatting: `str(["vm-1"])` is `"['vm-1']"` and matches
 * nothing. Accident is not agreement, so this is explicit.
 *
 * Shared with `waitForMove`, which had the identical hole and did not get the
 * identical fix the first time: it picks this computer's row out of an
 * account-wide listing, so a malformed `computer_id` there returns somebody
 * else's move as this one's outcome — or polls it as this one's live move
 * (Codex review, third pass, OPL-3850). One invariant, one function.
 */
export const belongsToComputer = (d: Record<string, unknown>, id: string): boolean =>
  d.computer_id === id;

/**
 * How many rows carry no nonempty string at `key`: the shortfall a MATCH cannot
 * see, and the one a listing's own shortfall count does not report.
 *
 * Every wait in this SDK that watches for a row reaches a verdict when the row
 * is not there — "the capture failed", "this move is not listed", "the deletion
 * finished" — and every one of them guards that verdict with a test for whether
 * the listing was read whole, because a row nobody could decode might have been
 * the row. That guard counts rows which failed {@link isRecord}: `incomplete` on
 * a {@link Listing}, `unreadable` out of {@link moveRows}.
 *
 * THERE IS A SECOND WAY TO BE SHORT, and it falls between the two tests. Those
 * waits match on the RAW field and by strict equality, deliberately — `str()` is
 * a coercion and `String(['snap-1'])` is `'snap-1'`, so a coerced match lets a
 * malformed row stand in for the very thing being waited on and be returned as
 * the finished snapshot or the settled move (OPL-3850). The cost of that
 * correctness is this: a row carrying `['snap-1']` is still a RECORD, so it is
 * kept and counted as readable, and it is also unmatchable — so the row is
 * missing from a listing every one of these waits believes it read in full, and
 * each reaches its verdict over it (OPL-4587). An empty string likewise names
 * nothing, so it must count against the verdict too.
 *
 * A COUNT rather than a boolean, because the move wait says how short its
 * listing was in the sentence it ends with, and "some" is not something to put
 * in a message that exists to be precise.
 *
 * `key` because the field differs and the reasoning does not: a snapshot is
 * matched by its own `id`, a move by the `computer_id` it is attributed to.
 */
export const unmatchableRows = (rows: Record<string, unknown>[], key: string): number =>
  rows.reduce((n, d) => (typeof d[key] === 'string' && d[key] !== '' ? n : n + 1), 0);

/**
 * Whether a snapshot ROW stands in for one nobody could read.
 *
 * The documented placeholder is an id and this flag and nothing more:
 * `computer_id` is absent because there was no host to say what the snapshot
 * belonged to, and `state` is what every real snapshot carries and no
 * placeholder does. Key PRESENCE decides both, not truthiness — a row carrying
 * `"computer_id": null` is a full row that failed to fill the field in, and
 * reading it as a stub admits it into every computer's filtered list.
 *
 * THE SHAPE IS REQUIRED WHATEVER THE FLAG SAYS. `unreachable` means opposite
 * things on the two rows it can appear on, and this is the reason a filtered
 * listing tests the row rather than the decoded flag: on a stub the flag is the
 * marker saying the listing is short, and dropping it reports a confident count
 * over an incomplete answer; on a FULL row belonging to another computer,
 * believing it hands somebody else's snapshots to a caller who filtered for
 * their own — from a listing often read just before an irreversible delete.
 * Applying the shape test only to the values this client cannot read left
 * exactly that hole one branch over (Codex review, OPL-3850), which is the same
 * hole the Python SDK's own review of this surface found.
 *
 * A tolerant test rather than an exact whitelist, for the reason Python gives:
 * `Object.keys(d)` against `{id, unreachable}` stops recognising a stub the
 * moment the platform adds a `created_at` or a `kind` to it, and filtering those
 * out drops precisely the markers saying an answer is short.
 */
export const isUnreachableStub = (d: Record<string, unknown>): boolean => {
  if ('computer_id' in d) return false;
  const w = wire(d.unreachable);
  if (w === WIRE.FALSE || w === WIRE.ABSENT) return false;
  return !('state' in d);
};

/**
 * Whether a snapshot's `unreachable` FIELD should read true.
 *
 * Not the same question as {@link isUnreachableStub}, and deliberately so: a
 * flag the wire actually said was true is reported as given, whatever row it
 * came on, because the field's contract is that malformed input is preserved
 * rather than rejected. It is the FILTER that needs the row shape, because that
 * is where believing a full row costs a caller somebody else's snapshots.
 *
 * An unreadable or null flag is believed only on a row that could not be
 * anything but a placeholder — otherwise a caller told to check this before
 * believing anything else on the row stops believing valid data. Python's
 * reading, field for field.
 */
const snapshotUnreachable = (d: Record<string, unknown>): boolean => {
  const w = wire(d.unreachable);
  if (w === WIRE.TRUE) return true;
  return (w === WIRE.NULL || w === WIRE.MALFORMED) && isUnreachableStub(d);
};

/**
 * A snapshot's id, refused when there is not one.
 *
 * Not a hazard to the unreachable placeholder rows this listing exists to
 * surface: the platform sets `id` on every row it emits, bare ones included
 * — what a bare row drops is `computer_id`, `state`, `kind` and the rest, which
 * is exactly what {@link isUnreachableStub} recognises it by. A row short an
 * `id` is drift, not a placeholder.
 */
const snapshotId = (d: Record<string, unknown>): string => {
  const id = str(d.id);
  if (!id) throw new MandalaError('expected a snapshot to carry an id');
  return id;
};

/**
 * Whether a `POST computers/:id/snapshots` answer is an accepted CAPTURE rather
 * than a stored snapshot.
 *
 * The protocol signal is the status — 202 against 200 — and {@link Transport.json}
 * does not carry one, so this reads the body instead. It reads it the other way
 * round from {@link Snapshot.capturing}, and the inversion is the point: this
 * answers "is there something to wait for", where an unreadable answer must mean
 * YES.
 *
 * `capturing` decides the way `durable` does, on the raw value, so a state
 * nobody can classify is not a claim — the safe direction inside a poll loop,
 * where the alternative is polling a row whose state can never be read until the
 * deadline. Here the same reading is the unsafe one. A 202 whose `state` arrives
 * missing, empty, misspelled or under another key would then read as a finished
 * snapshot: {@link Computer.snapshot} would hand back the placeholder unwaited,
 * with `sizeBytes: 0` and an id that restore, clone and delete all refuse (404,
 * or a 409 with `reason: "contention"` on a macOS computer), which
 * is precisely the bug OPL-4568 exists to remove — reinstated silently, by drift
 * this SDK cannot see.
 *
 * So only a state this client can actually READ as a landed one skips the wait,
 * and that is an ALLOW-LIST rather than "anything but `capturing`" (Codex
 * review, gpt-5.6-sol). The deny-list spelling says the same thing about a
 * missing state and the opposite thing about a misspelt or renamed one:
 * `state: "capturin"` is every bit as unreadable as no state at all, and it read
 * as landed — which is the failure above reached through a typo instead of an
 * omission. The three names are the ones the platform documents beside
 * `capturing`, and `deleting` is among them because a row in it is a row the
 * capture is over for, whatever else is true of it.
 *
 * Waiting on a snapshot that had in fact landed costs one listing: the row is
 * there, carrying whatever state it really has, and the poll returns it at once
 * — which is also what a platform that invents a FOURTH landed name gets, since
 * the loop's own rule is the deny-list. So the cost of this list going stale is
 * a round trip, and the cost of the other spelling is the bug.
 */
export const acceptedCapture = (d: Record<string, unknown>): boolean =>
  typeof d.state !== 'string' || !LANDED.includes(d.state);

export function toSnapshot(d: Record<string, unknown>): Snapshot {
  return {
    // Refused rather than coerced to `''`, the way {@link buildId} refuses a
    // build with no id and `toWindowListing` refuses a listing carrying one.
    // A snapshot is the thing a restore names, so a row that names nothing is
    // a row nothing can be done with — and `snapshots.list()` handed it back
    // looking as well-formed as every other row beside it. The same drift
    // OPL-3835 and OPL-4200 refused elsewhere, on the inventory they missed
    // (OPL-4215).
    id: snapshotId(d),
    computerId: str(d.computer_id),
    computerName: str(d.computer_name),
    name: str(d.name),
    kind: str(d.kind, 'disk'),
    state: str(d.state),
    sizeBytes: num(d.size_bytes),
    createdAt: str(d.created_at),
    // TRUE only, all three. Each is a claim about how this snapshot came to be
    // or what is left of it, and none of them is safe to assert unasked:
    // `orphaned` in particular is what tells a caller a restore cannot work.
    incremental: said(d.incremental),
    auto: said(d.auto),
    // THE RAW state and kind, for the reason `terminalStatus` gives: `str()` is
    // a coercion and a coercion cannot classify. `String(['durable'])` is
    // `'durable'`, so a malformed row claimed its bytes were replicated to
    // backup storage — the field a caller reads before believing a snapshot
    // outlives the host holding it (Codex review, fourth pass, OPL-3850). The
    // coerced `state` and `kind` above are still what gets REPORTED; they are
    // not what gets decided on.
    durable: d.state === 'durable',
    // THE RAW state here too, and it decides the same way `durable` does: a
    // value nobody can classify is not a claim, so a malformed one reads as a
    // stored snapshot rather than as a capture still running. That is the safe
    // direction for this field as well — {@link Computer.snapshot}'s wait
    // returns the row rather than polling a listing until its deadline over a
    // state it will never be able to read.
    capturing: d.state === CAPTURING,
    memory: d.kind === 'memory',
    orphaned: said(d.orphaned),
    // Present only when the platform said, so an older shape stays an older shape.
    ...(said(d.computer_unreachable) ? { computerUnreachable: true } : {}),
    ...(typeof d.restore_available === 'boolean' ? { restoreAvailable: d.restore_available } : {}),
    unreachable: snapshotUnreachable(d),
    os: str(d.os),
    template: str(d.template),
    cpu: num(d.cpu),
    ramMb: num(d.ram_mb),
    diskGb: num(d.disk_gb),
    resolution: str(d.resolution),
    raw: { ...d },
  };
}

/**
 * A move in flight, or the outcome of one that has finished.
 *
 * A resize past what a computer's host can run is refused with an offer (see
 * {@link MoveRequiredError}); {@link Computer.relocate} takes it up, and the
 * platform answers 202 with one of these while the disk copy runs behind it.
 * `client.moves.list()` is where it is read afterwards.
 *
 * Two fields are deliberately absent because the platform does not send them:
 * which host the computer is leaving and which it is going to. Both are recorded
 * on its side for an operator; a tenant is told "another host in this region"
 * and never which machine.
 */
export type Move = {
  computerId: string;
  /**
   * Where it has got to. `staging`, `moving` and `resizing` are live; `done`,
   * `moved`, `failed` and `lost` are terminal — and the three failures are three
   * different things, which is the whole reason they are three words:
   *
   * - `done` — on the new host at the new size.
   * - `moved` — on the new host at its OLD size. The move landed and the resize
   *   did not, so the computer HAS changed hardware and an ordinary
   *   {@link Computer.update} finishes the job where it now is. Reading this as
   *   "the move failed" sends you looking for a machine that has moved.
   * - `failed` — nothing happened. The computer is where it was, untouched.
   *   `detail` says why; one that was started before the copy began has to be
   *   stopped before the move is asked for again.
   * - `lost` — we stopped watching. It may well have completed; read the
   *   computer.
   */
  state: string;
  /** A sentence about the state, meant to be shown to a person. Empty while nothing has gone wrong. */
  detail: string;
  /** Still running. The flag to poll on, rather than comparing {@link state} to a list. */
  live: boolean;
  /** Present only where the move is applying a new value. */
  cpu?: number;
  ramMb?: number;
  diskGb?: number;
  startedAt: string;
  /** Absent while {@link live}. */
  finishedAt?: string;
  /**
   * The move's lifecycle operation, on the answer to {@link Computer.relocate}
   * only — never on a row of {@link Moves.list}. `client.operations.wait(id)`
   * is the same wait as {@link Computer.waitForMove}. Absent where the platform
   * could not record one; the move was accepted either way.
   */
  operationId?: string;
  raw: Record<string, unknown>;
};

/** The move states a disk copy is still running in. */
const MOVE_LIVE = ['staging', 'moving', 'resizing'];

/**
 * Whether a move is still running, where the flag alone cannot say.
 *
 * Reads the RAW state and requires a string, for the reason
 * {@link terminalStatus} gives one route over: `String(['moving'])` is
 * `'moving'`, so a state that arrived as an array of one was classified as a
 * live move and `waitForMove` polled the garbage to its deadline (Codex
 * adversarial review, OPL-3850). The coerced `state` is fine to REPORT and not
 * to decide on — which is the distinction this file already draws for a build
 * status and did not draw here.
 */
const liveMove = (v: unknown, state: unknown): boolean => {
  const w = wire(v);
  if (w === WIRE.TRUE || w === WIRE.FALSE) return w === WIRE.TRUE;
  return typeof state === 'string' && MOVE_LIVE.includes(state);
};

export function toMove(d: Record<string, unknown>): Move {
  const state = str(d.state);
  // Same reason, and the same shape of fix: a move still running has no finish
  // time, and `str(null)` is `''` — a finish time of the empty string rather
  // than none, on the field `moveStamp` orders the whole listing by.
  const finishedAt = stamp(d.finished_at);
  return {
    computerId: str(d.computer_id),
    state,
    detail: str(d.detail),
    // `live` needs `state`, which is why this cannot be a decoder call on its
    // own. `waitForMove` returns the moment this is false, so reading an
    // unreadable or absent one as false ends the wait on a computer whose state
    // says `moving` and hands back a half-copied disk as a finished move;
    // reading it as true polls a FINISHED move to its deadline. Neither is
    // answerable without the other field, so only a value the wire actually gave
    // overrides the state — the Python SDK's reading, and its review found the
    // absent case the hard way.
    live: liveMove(d.live, d.state),
    // Absent stays absent rather than becoming 0, because the platform omits a
    // dimension the move is NOT changing — `ram_mb: 0` would read as a resize to
    // nothing, on the field this whole operation exists to grow.
    //
    // `== null` rather than `=== undefined`: JSON has a second way of saying a
    // field is not there, and a serialiser that writes `"ram_mb": null` instead
    // of omitting the key is the ordinary case rather than a strange one.
    // `num(null)` is 0, so the check that exists to prevent a resize-to-nothing
    // was passing one straight through.
    ...(d.cpu == null ? {} : { cpu: num(d.cpu) }),
    ...(d.ram_mb == null ? {} : { ramMb: num(d.ram_mb) }),
    ...(d.disk_gb == null ? {} : { diskGb: num(d.disk_gb) }),
    startedAt: str(d.started_at),
    ...(finishedAt === undefined ? {} : { finishedAt }),
    ...(operationIdOf(d) === undefined ? {} : { operationId: operationIdOf(d) }),
    raw: { ...d },
  };
}

/**
 * What a computer would leave behind, from `GET computers/:id/snapshots`.
 *
 * NOT a listing of the snapshots themselves — that is `client.snapshots.list()`,
 * and the two answer different shapes.
 *
 * `fingerprint` is why this route exists rather than being a total a caller
 * could compute: it names that exact set, and it is the interlock on an
 * irreversible operation. Pass it to `computer.delete({ deleteSnapshots: true,
 * expect })` and a capture that finished after you looked cannot be swept up in
 * a decision that was never about it.
 */
export type Holdings = {
  /**
   * Physical snapshot copies across the whole fleet — the same id on two hosts
   * counts twice — including captures in flight and unfinished deletions.
   */
  count: number;
  sizeBytes: number;
  /** Pass back as `expect` to a purging delete; a changed inventory is refused before anything is deleted. */
  fingerprint: string;
  /**
   * Whether the source computer is present now. Bound into the fingerprint; a
   * snapshot-only cleanup confirmation should require `false`. `undefined` when
   * the platform did not say.
   */
  computerPresent?: boolean;
  /** Captures in flight. A purge is refused while any remain. `undefined` when not said. */
  capturing?: number;
  /** Copies with unfinished deletion work. `undefined` when not said. */
  deleting?: number;
  raw: Record<string, unknown>;
};

export function toHoldings(d: Record<string, unknown>): Holdings {
  return {
    count: num(d.count),
    sizeBytes: num(d.size_bytes),
    fingerprint: str(d.fingerprint),
    ...(typeof d.computer_present === 'boolean' ? { computerPresent: d.computer_present } : {}),
    ...(count(d.capturing) === undefined ? {} : { capturing: count(d.capturing) }),
    ...(count(d.deleting) === undefined ? {} : { deleting: count(d.deleting) }),
    raw: { ...d },
  };
}

/**
 * What a purging delete did to each snapshot copy it selected.
 *
 * Counts of PHYSICAL copies: the same snapshot id on two hosts is two.
 */
export type SnapshotPurge = {
  /** Copies the confirmation selected. */
  selected: number;
  /** Selected copies confirmed absent afterwards. */
  confirmed: number;
  /** Still listed with a deleting intent — an outcome not yet known. */
  queued: number;
  /** Whose deletion was refused. */
  failed: number;
  /** With an unknown outcome, including requests never sent after a transport failure. */
  unknown: number;
  /** Selected copies still visible afterwards; `null` when the final inventory could not be read. */
  remaining: number | null;
  /** New copies the request did not select, which need new consent; `null` when unknown. */
  unselected: number | null;
  /** Every selected copy was confirmed absent. Says nothing about later imports. */
  complete: boolean;
};

/**
 * Everything `DELETE computers/:id` answered, for the caller who purged.
 *
 * A 202 is PENDING, not done, and `ok: false` arrives as a success status: the
 * computer can be gone while its snapshot copies are still queued, refused or
 * unknown. Read {@link computerDeleted} and {@link purge} even when nothing
 * was thrown.
 */
export type DeleteResult = {
  /**
   * Whether the requested selected-copy cleanup completed. `false` arrives on a
   * success status — the platform answers 202 while work remains queued.
   */
  ok: boolean;
  /** Copies confirmed deleted; `undefined` when the platform did not say. */
  snapshotsDeleted: number | undefined;
  /**
   * For a purge: `true` records a confirmed deletion (not that the computer
   * stays absent), `false` unconfirmed or seen present again, `null` unknown.
   * `undefined` when the answer did not carry it.
   */
  computerDeleted: boolean | null | undefined;
  /** The platform's account of a partial, queued, refused or unknown outcome. */
  error: string | undefined;
  purge: SnapshotPurge | undefined;
  /**
   * This delete's operation (kind `delete`), `succeeded` because the delete
   * was accepted: this result, not the operation, says what was removed and
   * what is still queued. `undefined` where the platform recorded none.
   */
  operationId?: string;
  raw: Record<string, unknown>;
};

function nullableCount(v: unknown): number | null {
  return count(v) ?? null;
}

export function toDeleteResult(d: unknown): DeleteResult {
  const r = isRecord(d) ? d : {};
  const p = isRecord(r.purge) ? r.purge : undefined;
  return {
    // TRUE only: an answer that did not say the cleanup completed has not said so.
    ok: r.ok === true,
    snapshotsDeleted: count(r.snapshots_deleted),
    computerDeleted:
      typeof r.computer_deleted === 'boolean' || r.computer_deleted === null
        ? r.computer_deleted
        : undefined,
    error: typeof r.error === 'string' && r.error ? r.error : undefined,
    purge:
      p === undefined
        ? undefined
        : {
            selected: num(p.selected),
            confirmed: num(p.confirmed),
            queued: num(p.queued),
            failed: num(p.failed),
            unknown: num(p.unknown),
            remaining: nullableCount(p.remaining),
            unselected: nullableCount(p.unselected),
            complete: p.complete === true,
          },
    ...(operationIdOf(r) === undefined ? {} : { operationId: operationIdOf(r) }),
    raw: { ...r },
  };
}

/**
 * A screenshot with what the response said about it, from
 * `Computer.screenshotWithInfo()`.
 */
export type ScreenshotInfo = {
  /** The image, exactly as {@link Computer.screenshot} returns it. */
  bytes: Uint8Array;
  /** Its media type, e.g. `image/png` or `image/jpeg`. */
  contentType: string;
  /**
   * True when this is a suspended computer's SAVED frame (`X-GC-Frame:
   * suspended`): a stored picture of the desktop as it was suspended, not a
   * live capture, and its pixels are not screen coordinates to click on.
   */
  suspended: boolean;
  /**
   * The name of the capture this picture was cut from (`X-GC-Capture`, platform
   * OPL-5852). Pass it back as `capture` to cut another picture from the same
   * capture: measure on this one, then crop that one, and the crop cannot come
   * from a later frame of another size. Absent on a saved frame, and from a
   * platform that does not name its captures.
   */
  capture?: string;
  /**
   * That capture's own size in pixels (`X-GC-Capture-Size`), which is the space
   * a `region` is read in — whatever size this picture was shrunk or cropped
   * to. Ordinarily the computer's `resolution`, but not always: a desktop
   * resumed from a capture taken at another size, or resized from inside the
   * guest, can differ. Absent wherever {@link capture} is.
   */
  captureSize?: { width: number; height: number };
};

/**
 * The outcome of a shell command run inside the guest.
 *
 * {@link stdout} and {@link stderr} are BYTES, and the text is beside them in
 * {@link stdoutText} and {@link stderrText}. The platform sends both streams
 * base64-encoded (OPL-4403) precisely because a JSON string could not carry
 * them: a JSON string is UTF-8 by definition, so every byte that was not valid
 * UTF-8 became `U+FFFD` on the way out, and a command that printed a tarball, a
 * PNG, or a latin-1 build log came back altered with a 200 and no flag saying
 * so. Decoding that back into a string here would move the same defect to this
 * SDK's own boundary, so what this hands back is what the command wrote.
 */
export type ExecResult = {
  /** Confirmed optional retained synchronous output; absent on older servers or unconfirmed capture. */
  resultId?: string;
  /**
   * `'unavailable'` when `retainOutput` was asked for and the platform says no
   * retained result was published. The command's own answer is unchanged. Absent
   * when one was published, when retention was not asked for, and on a platform
   * that does not say. Never send the command again to repair retention.
   */
  retainedOutput?: 'unavailable';
  /**
   * Why, beside {@link retainedOutput}, when a limit is why: `computer_quota`
   * or `account_quota` (full until objects expire or are deleted: list them
   * with `results()` and `artifacts()`; or, just after a failed capture or
   * publish, for a few seconds) or `capacity` (shared capacity, which usually
   * clears by itself; see {@link RetainedOutputReason}). Absent for any other
   * reason, and on a platform that does not say.
   */
  retainedOutputReason?: RetainedOutputReason;
  exitCode: number;
  /** What the command wrote to stdout, byte for byte. */
  stdout: Uint8Array;
  /** The same for stderr. */
  stderr: Uint8Array;
  /**
   * {@link stdout} decoded as UTF-8, with `U+FFFD` for anything that is not.
   *
   * The convenience for the ordinary case, where the command printed a line of
   * text and you want to read it. It replaces rather than throws, because a
   * build log with one stray byte in it is still a log; when the exact bytes
   * matter — anything binary, anything you are hashing or writing to a file —
   * read {@link stdout}.
   */
  stdoutText: string;
  /** The same for {@link stderr}. */
  stderrText: string;
  timedOut: boolean;
  /**
   * True when the guest agent stopped capturing stdout before the command
   * stopped producing it. See {@link truncated}.
   */
  outTruncated: boolean;
  /** The same for stderr. */
  errTruncated: boolean;
  /**
   * The command ran and exited zero.
   *
   * Deliberately says nothing about {@link truncated}: a command that succeeded
   * and produced more output than the guest agent would carry is still a
   * command that succeeded. Whether a short answer is acceptable depends on what
   * you were going to do with it.
   */
  ok: boolean;
  /**
   * True if either stream was cut short.
   *
   * The guest agent caps captured output at 16 MiB. Past that the command keeps
   * running and keeps producing, and what comes back is the first 16 MiB with
   * no other sign there was more — which is why this is worth checking before
   * parsing the output of anything that could be large. Redirect to a file
   * inside the guest and `readFile` it instead when it might be.
   */
  truncated: boolean;
  raw: Record<string, unknown>;
};

export function toExecResult(d: Record<string, unknown>): ExecResult {
  // -1 when the platform did not send one this client can read, not 0: such a
  // response is not evidence the command succeeded, and `ok` must not affirm
  // what nobody said. Same reasoning as delete()'s undefined snapshot count.
  //
  // Through `count`, which is the only test that catches every way of not
  // sending one. Null and the empty string were checked by hand and the
  // coercible values were not, so `exit_code: []` decoded as a clean exit and
  // `ok` reported a command that never ran as successful (Codex review, third
  // pass, OPL-3850).
  const exitCode = count(d.exit_code) ?? -1;
  // Caveats, all three. `timed_out` reading false on a value nobody can read
  // makes `ok` affirm a command that never finished, and a truncation flag
  // reading false hands back the first 16 MiB of an answer with nothing saying
  // there was more — which is the whole reason these fields exist.
  const timedOut = caveat(d.timed_out);
  const outTruncated = caveat(d.out_truncated);
  const errTruncated = caveat(d.err_truncated);
  // Both streams decoded before anything is built, so that a payload this
  // client cannot read is a refusal rather than a result with an empty stream
  // in it. See b64: there is no absent output, only quiet commands.
  const stdout = b64(d.stdout_b64, 'stdout_b64');
  const stderr = b64(d.stderr_b64, 'stderr_b64');
  const outText = lazyText(stdout);
  const errText = lazyText(stderr);
  return {
    exitCode,
    stdout,
    stderr,
    get stdoutText() {
      return outText();
    },
    get stderrText() {
      return errText();
    },
    timedOut,
    outTruncated,
    errTruncated,
    ok: exitCode === 0 && !timedOut,
    truncated: outTruncated || errTruncated,
    raw: { ...d },
  };
}

/**
 * A command still running inside the guest, from an `exec({ background: true })`.
 *
 * The output is a **cursor, not a buffer**: each {@link Computer.execPoll} gives
 * you only the bytes since the last one, so two readers on one pid split the
 * output between them rather than each seeing all of it.
 */
export type BackgroundExec = {
  pid: number;
  /** Stable identity when supported; PID routes remain shared, consuming reads. */
  executionId?: string;
  /** When it started, RFC 3339. */
  startedAt?: string;
  /**
   * The command line, echoed back. On a command that was already running when
   * the service on the computer's host restarted, it is the platform's kept
   * copy: at most the first 1 KiB, with {@link commandTruncated} set where it
   * was cut, and empty if the command started before the platform kept one.
   */
  command: string;
  /**
   * True when {@link command} is only the first part of the command line. Set
   * only on a command that was already running when the service on the
   * computer's host restarted, and whose command line was longer than the
   * platform keeps. A value that is present but unreadable reads `true`: the
   * claim it might be making is that {@link command} is not the whole line.
   */
  commandTruncated: boolean;
  running: boolean;
  /** Set once it has exited. `undefined` while it is still running. */
  exitCode?: number;
  /** What the command has printed since the last poll, byte for byte. */
  stdout: Uint8Array;
  /** The same for stderr. */
  stderr: Uint8Array;
  /**
   * {@link stdout} decoded as UTF-8, with `U+FFFD` for anything that is not.
   *
   * A poll is cut at 1 MiB on a BYTE offset, so a rune that straddles the cut
   * arrives in halves and each half decodes to a replacement character here —
   * which is the plainest reason to concatenate the BYTES across polls and
   * decode once at the end if you are keeping the whole log. For printing each
   * chunk as it arrives, write {@link stdout} to a stream and let it do the
   * decoding.
   */
  stdoutText: string;
  /** The same for {@link stderr}. */
  stderrText: string;
  /** True when the platform has more output waiting — poll again straight away. */
  more: boolean;
  killed: boolean;
  outTruncated: boolean;
  errTruncated: boolean;
  /**
   * Set when {@link stdout} and {@link stderr} are empty because the platform
   * cannot read this command's output, not because it printed nothing.
   * `undefined` otherwise.
   *
   * `'daemon_restarted'` is the one value today: the command was already
   * running when the service on the computer's host restarted, so its status
   * and exit code are still reported but its output never is, on this poll or
   * any later one. Treat any value, including one this version does not
   * name, as "no output is coming". Losing the output undid nothing the
   * command did, so running it again to recover the output repeats its
   * effects; check what it changed inside the computer first. A value that
   * is present but is not text reads
   * `'unknown'` rather than being dropped, since dropping it would present
   * empty streams as a quiet command.
   */
  outputUnavailable?: 'daemon_restarted' | (string & {});
  raw: Record<string, unknown>;
};

/**
 * Why a background command's streams carry no output, as a field to spread,
 * empty when nothing says they do not.
 *
 * Absent, `null` and the empty string are all "not said". Anything else that
 * is not a non-empty string is still a claim that the streams are not the
 * command's output, which is the one reading that must not be lost.
 */
export const outputUnavailable = (v: unknown): { outputUnavailable?: string } => {
  if (v == null || v === '') return {};
  return { outputUnavailable: typeof v === 'string' ? v : 'unknown' };
};

/**
 * Whether a background command is still going.
 *
 * AFFIRMATIVE EVIDENCE TO STOP. `false` here is the claim that the command has
 * exited. The README's loop also checks that no output remains before stopping,
 * so an absent, null or unreadable flag must not claim an exit on the platform's behalf.
 *
 * All three fall back to the EXIT CODE instead, which is what "running" means in
 * the first place. An unreadable flag was read as running outright at first, and
 * that is the one reading that can never end: `{running: "maybe", exit_code: 0}`
 * is a command that has plainly exited, reported as running forever, and the
 * loop in this package's README requires `!running` and so never breaks (Codex
 * adversarial review, OPL-3850). With no exit code the fallback still answers
 * running, which is the property the first reading was reaching for — a poll is
 * not ended on a field nobody could read, abandoning a command with its output
 * still queued.
 */
const stillRunning = (d: Record<string, unknown>): boolean => {
  const w = wire(d.running);
  if (w === WIRE.TRUE) return true;
  if (w === WIRE.FALSE) return false;
  // A READABLE one. An exit code is the affirmative evidence standing in for the
  // flag here, and a value nobody can read is not evidence of anything — testing
  // only for absence let `{running: "maybe", exit_code: []}` end the poll and
  // report a clean exit, which is the fabricated success this whole branch is
  // about (Codex review, third pass, OPL-3850).
  return count(d.exit_code) === undefined;
};

export function toBackgroundExec(d: Record<string, unknown>): BackgroundExec {
  // An EMPTY id is the platform saying it has none for this command, which a
  // command running from before a host upgrade can answer; it reads as absent,
  // like a reply from a platform with no stable IDs. Anything else that is
  // not an execution ID is refused rather than dropped.
  if ('execution_id' in d && d.execution_id !== '' && !isExecutionId(d.execution_id)) {
    throw new MandalaError('invalid background execution_id');
  }
  const pid = num(d.pid);
  // The pid is the handle: every poll and every kill is aimed at it, and 0 is
  // not a job on either guest OS. Defaulted to 0 the way every other number
  // here is, an empty or truncated payload decodes as a *finished job on pid
  // 0* — a command that ran and exited cleanly, which is the one wrong answer
  // on this route that reads as fine and that nothing downstream can catch.
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new MandalaError(
      `expected a background command's pid, got ${JSON.stringify(d.pid ?? null)}`,
    );
  }
  // As in toExecResult, and for the same reason. The offsets the platform
  // carries beside these — `stdout_offset`, `stderr_offset` — count DECODED
  // bytes, which is worth knowing and nothing this SDK has to act on: the
  // cursor lives on the platform, and a poll asks for what is new by pid alone
  // rather than by telling it where it got to (OPL-4403).
  const stdout = b64(d.stdout_b64, 'stdout_b64');
  const stderr = b64(d.stderr_b64, 'stderr_b64');
  const outText = lazyText(stdout);
  const errText = lazyText(stderr);
  return {
    pid,
    ...(isExecutionId(d.execution_id) ? { executionId: d.execution_id } : {}),
    command: typeof d.command === 'string' ? d.command : '',
    commandTruncated: caveat(d.command_truncated),
    ...(typeof d.started_at === 'string' && d.started_at ? { startedAt: d.started_at } : {}),
    running: stillRunning(d),
    // Absent and null are "did not send one" and read `undefined`; anything
    // else that `count` cannot read as a number — `"killed"`, `"signal:9"`, an
    // object, an array, and a string of nothing but space — gets toExecResult's
    // -1, because something arrived and it was not an exit code. Through
    // `count` rather than `Number`, which is what keeps a 0 out of both:
    // `Number('')` and `Number([])` are the exit code this must not invent.
    //
    // ONE rule for a blank string, where there used to be two: an `=== ''` test
    // here read the empty string as absent while `'  '` — which `count`'s own
    // doc calls the same non-answer — fell through to -1. Neither shape can
    // arrive, the platform sending the exit code as an optional integer so
    // that "has not exited" is absent rather than 0, so the two readings never
    // disagreed about a real payload; they disagreed about what this file
    // believes, which is worth more than the branch that carried it.
    exitCode: d.exit_code == null ? undefined : (count(d.exit_code) ?? -1),
    stdout,
    stderr,
    get stdoutText() {
      return outText();
    },
    get stderrText() {
      return errText();
    },
    // FALSE on anything unreadable, and this is the counter-example worth
    // keeping: `more` reads like a caveat and behaves like a SWITCH. The loop in
    // this package's README polls again with no sleep while it is set, so the
    // caveat reading — true when in doubt — turns a poll every second into a
    // poll as fast as the network allows, against a metered endpoint (OPL-3850).
    // A stopped command can still have unread output: drain while `more` is
    // true, and stop only when `running` and `more` are both false.
    more: said(d.more),
    // A claim that something killed the command. Nobody said it.
    killed: said(d.killed),
    outTruncated: caveat(d.out_truncated),
    errTruncated: caveat(d.err_truncated),
    ...outputUnavailable(d.output_unavailable),
    raw: { ...d },
  };
}

/**
 * One window on the guest's desktop.
 *
 * A screenshot says what the desktop looks like; this says what any of it *is*,
 * which is how you tell a browser that failed to open from one that has not
 * painted yet. Match on {@link windowClass}, not {@link title}: the class is the
 * application, the title is whatever page it is showing.
 */
export type GuestWindow = {
  /**
   * `0x2600003`-shaped. What {@link Computer.windowAction} takes.
   *
   * THE SHAPE IS THE SAME ON BOTH DESKTOPS and the THING IS NOT. It is an X
   * window id on an X11 guest and a Hyprland client address on a Wayland one
   * (OPL-4223); the daemon validates both against one `0x`-and-hex pattern,
   * deliberately, so nothing a caller does with the string breaks. What breaks
   * is taking it somewhere else: a compositor address means nothing to `xdotool`
   * or `xprop`, so an id read here and handed to X tooling through
   * {@link Computer.exec} finds no window on a Wayland guest and fails in the
   * guest rather than at this API.
   *
   * {@link Computer.desktop} is what says which one you are holding. This doc
   * named only the X11 case until OPL-4260.
   */
  id: string;
  title: string;
  /**
   * The application, not its current document.
   *
   * The X11 window class on an X11 guest and the compositor's `class` on a
   * Wayland one, which is what `hyprctl clients` calls the same idea. Matching
   * on it works on both; what differs is one case worth knowing about, since
   * the daemon records it and nothing publishes it: an XWayland client — an X11
   * application running under the Wayland compositor — reports a class that
   * need not look like its Wayland neighbours'. So on a Wayland guest, a class
   * that matches nothing you expected is more likely an XWayland application
   * than a missing window.
   */
  windowClass: string;
  type: string;
  /**
   * The process inside the guest that owns this window, where the window says
   * so.
   *
   * IT DOES NOT IDENTIFY THE WINDOW. An application that keeps one process for
   * several windows — `xfce4-terminal` is one — reports the same pid on all of
   * them, so killing this pid can take windows you never asked about. That
   * paragraph is the reference's (OPL-4179) and the daemon's before it, which
   * ends "Learned the way these things are learned"; it is here rather than
   * summarised away because a one-line "the process that owns this window" is
   * an invitation to exactly the mistake it describes.
   *
   * `undefined` RATHER THAN `0` where the window does not say, which is why
   * this is not a `num(d.pid)` like every other number on this type. The
   * platform sends it as an optional integer, so that absent and zero stay
   * different things: a
   * guest is free to advertise `_NET_WM_PID` 0, and reporting that as "no pid"
   * would be inventing an answer — as would reporting a window that said
   * nothing as owned by pid 0, which is what `num`'s fallback does.
   *
   * Sent on real windows, and the pid it names is a live process in the guest
   * — verified against app.mandala.computer rather than read off the
   * reference. This SDK published ten of the route's eleven fields until
   * OPL-4194: `visible` was being read under a key that has never existed on
   * this wire and was fixed as the bug it was (OPL-4176), and `pid` was simply
   * absent, which is the half with no wrong answer attached to point at it.
   */
  pid?: number;
  /**
   * Where the window is, and how big it is — or nothing, where the wire did not
   * say.
   *
   * `undefined` RATHER THAN `0`, for the reason {@link pid} is not a `num()`
   * either, and with more behind it: `num`'s fallback for an absent, null or
   * unreadable field is 0, and 0 on this field is not a missing answer but A
   * PLACE. The `WINDOW` fixture in this repo has `x: 0` on a perfectly real
   * window, so a coordinate this client could not read came back
   * indistinguishable from the top-left corner of the screen — and the corner
   * of the screen is where an agent then clicks. `cursorPosition` refuses
   * exactly this and says why in as many words ("that corner of the screen
   * again"); the window decoder went on inventing it until OPL-4200.
   *
   * THE PLATFORM ALREADY REFUSES THIS AT THE ORIGIN, which is what makes the
   * fallback a divergence rather than a house rule. All four coordinates have
   * to be present and parsed, and they are not optional for a reason: a window
   * whose position cannot be read is a window a caller cannot click, and
   * reporting it at the origin with no size is the "plausible but wrong" answer
   * rather than a missing one. A row that fails it is skipped from the listing and the whole
   * answer is then returned as an error, and the guest broker's own decoder
   * drops a window event the same way. So `num`'s zero was this client putting
   * back the exact answer the platform declines to give.
   *
   * All four are declared without `omitempty`, so absent here means something
   * is already wrong — schema drift, a truncated body, a proxy answering in the
   * platform's place. `w.x ?? 0` is the repair to avoid: there is no sensible
   * fallback for a place, and the one this replaced is the bug. Ask
   * {@link Computer.windows} again, or act on a window that answered.
   */
  x?: number;
  /** As {@link x}: absent where the wire did not say. */
  y?: number;
  /** As {@link x}: absent where the wire did not say. */
  width?: number;
  /** As {@link x}: absent where the wire did not say. */
  height?: number;
  focused: boolean;
  /**
   * Whether this window is on the screen rather than minimised.
   *
   * The platform's own name for the property and the one it puts on the wire
   * (OPL-3583): visible distinguishes a minimised window from one on screen.
   * Minimised windows stay on the client list, and an agent that clicks at the
   * coordinates of one is clicking at whatever is actually there.
   *
   * This was `minimized` until OPL-4176, reading a key that has never existed
   * on this wire — so it was `false` for every window on every desktop,
   * including the minimised ones, which is the answer the daemon's comment says
   * gets a click sent somewhere nobody asked for. The fixture supplied the
   * missing key, so nothing was red.
   *
   * TRUE only, and the polarity is the daemon's argument rather than a
   * convention: a window wrongly reported as minimised is one a caller skips,
   * and a window wrongly reported as on screen is a click landing on whatever
   * is really at those coordinates. So an answer that did not say gets the
   * harmless half.
   */
  visible: boolean;
  raw: Record<string, unknown>;
};

/**
 * A window's pid, or nothing that could not be one.
 *
 * {@link count} is the right starting point — absent, null, a boolean and an
 * array all answer `undefined`, and 0 survives as the real answer the daemon's
 * `PID *int` exists to preserve. It is not the whole guard, because `count` is
 * this file's general optional number and a pid is narrower than that: it
 * answers -5 for `-5` and 3.7 for `3.7`, and neither is a process on either
 * guest OS. Publishing one puts a number a caller may `kill` behind a field
 * typed as a pid.
 *
 * A NON-NEGATIVE INTEGER, therefore, and nothing else. `toBackgroundExec`
 * already draws this line for the exec handle with `Number.isInteger` — it
 * THROWS there, because that pid is what every poll and every kill is aimed at
 * and a wrong one is unrecoverable. Here the field is informational and absent
 * is a legitimate answer, so the same test refuses rather than raises: a window
 * whose pid could not be read is a window that did not say, which is the
 * reading the rest of this decoder gives.
 */
const windowPid = (v: unknown): number | undefined => {
  const n = count(v);
  return n !== undefined && Number.isInteger(n) && n >= 0 ? n : undefined;
};

/**
 * One window row, decoded and never refused.
 *
 * TOTAL, unlike `toTemplateBuild` and `computerRecord` next door, which throw
 * on a record whose identity is missing. It cannot join them, and the reason is
 * where it is called from rather than what it decodes: this runs inside the
 * event stream's own message listener (`toComputerEvent`, `toHello`), where a
 * throw is not a rejected call a caller can catch but an exception out of a
 * socket callback — and the stream's stated policy for a frame it cannot read
 * is to skip it and read the next one, never to end the connection over it.
 *
 * So a row this decoder cannot make sense of is REPORTED rather than refused,
 * and the refusing is done one layer out by whoever is handing a caller
 * something to act on: {@link toWindowListing} for the listing, and
 * {@link windowContradiction} at {@link Computer.windowAction}. That split is
 * the one `buildContradiction` already draws — a pure reading here, the throw
 * at the call site that acts on it (OPL-4200).
 */
export function toGuestWindow(d: Record<string, unknown>): GuestWindow {
  return {
    id: str(d.id),
    title: str(d.title),
    windowClass: str(d.class),
    type: str(d.type),
    // NOT `num`, and the difference is the whole of the field: `num` answers 0
    // for an absent key, and 0 is a pid a guest may genuinely advertise. See
    // {@link windowPid} for the rest of what it refuses.
    pid: windowPid(d.pid),
    // NOT `num`, for the reason {@link GuestWindow.x} gives: `num` answers 0,
    // and 0 is an origin a window really has rather than one it failed to
    // report. `count` is the same optional-number rule `cursorPosition` reads
    // the pointer with, and it refuses the same coercions — `[]`, `[7]` and
    // `'  '` all decode to nothing rather than to a coordinate (OPL-3850).
    x: count(d.x),
    y: count(d.y),
    width: count(d.width),
    height: count(d.height),
    // TRUE only. Both are claims about one window against every other, and a
    // caller matching on them is picking which window to type into.
    focused: said(d.focused),
    visible: said(d.visible),
    raw: { ...d },
  };
}

/**
 * The rows of a window listing, refused when one of them names no window.
 *
 * `id` is the whole of what a listing is FOR — every one of the eight window
 * actions takes it, and a row without one is a window a caller can see and
 * cannot touch. `str(d.id)` answers `''` for an absent, null or unreadable one,
 * which is a value that compares equal to nothing on the desktop and is not
 * refused anywhere downstream either: `windowPath` goes through `pathId` and
 * throws, so the empty id never reaches the wire as an empty path segment — it
 * simply sits in the caller's list, matching nothing.
 *
 * This is the answer `buildId` already gives one surface along, and for the
 * failure it was written for: the build decoders coerced, `builds.list` turned
 * schema drift into a shorter inventory that looked complete, and nothing was
 * red (OPL-3835). Dropping the row here would reproduce exactly that — a
 * desktop that looks like it has one window fewer — so the listing is refused
 * whole and says which row was wrong.
 *
 * Refusing the LISTING rather than the row is also the posture the platform
 * takes on its own side of this route: a window it could not describe is left
 * out and the answer then carries an error — "a window on this desktop could
 * not be described, so this list is missing one that exists" — because a prefix
 * of a window list is a complete-looking answer that is wrong.
 *
 * Every window the live route sends carries `id`; this fires only on one that
 * does not. The EVENT stream deliberately does not share it: a `window.opened`
 * frame is news rather than an answer, and `window.closed` already reads an
 * empty id there as "did not say" rather than as an identity.
 */
export function toWindowListing(rows: unknown[], what: string): GuestWindow[] {
  // Refused BEFORE the decode, and this is the half the `id` check below could
  // not reach. `rows.filter(isRecord)` dropped a row that is not an object at
  // all, so it never became a window and never met the refusal — and what came
  // back was a shorter desktop with nothing to say it was short, which is the
  // exact answer the comment above calls wrong.
  const bad = rows.findIndex((r) => !isRecord(r));
  if (bad !== -1) {
    throw new MandalaError(
      `${what} answered a window that is not an object (row ${bad} of ${rows.length}, ` +
        `got ${`${JSON.stringify(rows[bad] ?? null)}`.slice(0, 200)}); a row this client cannot ` +
        `read is a window ` +
        `it cannot leave out, so the listing is refused whole rather than returned one short`,
    );
  }
  const windows = (rows as Record<string, unknown>[]).map(toGuestWindow);
  const nameless = windows.findIndex((w) => w.id === '');
  if (nameless !== -1) {
    throw new MandalaError(
      `${what} answered a window with no id (row ${nameless} of ${windows.length}, ` +
        `title ${JSON.stringify(windows[nameless]?.title ?? '')}); every window action takes ` +
        `an id, so a listing carrying one that names nothing is drift rather than a desktop`,
    );
  }
  return windows;
}

/**
 * What a window action left behind.
 *
 * {@link window} is the window AS IT NOW IS rather than an acknowledgement of
 * what was asked. Believe it rather than the request: the window manager places
 * the frame and applications snap to their own increments, so a move to
 * (300, 200) routinely lands at (305, 229).
 *
 * A named object rather than the window alone, because the platform sends one
 * and because the window is genuinely absent in two different situations —
 * `{"gone":true,"ok":true,"window":null}` when a close closed the window, or
 * `gone` false when the guest could not describe the result — and {@link gone}
 * is the only thing that tells them apart. A `close` that left the window open
 * answers `gone` false WITH the window. This SDK read the body
 * as a bare window until OPL-4176 and therefore threw on every call, close or
 * not.
 */
export type WindowResult = {
  /**
   * The window afterwards, or `undefined` when there is none to describe.
   *
   * `undefined` for a `null` as well as for an absent key, which is the shape
   * this actually arrives in: the field is always present and carries `null`,
   * so a caller testing `'window' in result` would get a different answer from
   * one testing the value.
   */
  window?: GuestWindow;
  /**
   * The window closed. `true` means it is gone.
   *
   * `false` with no {@link window} means the action happened and the guest could
   * not describe the result: an outcome, not a failure, and not a reason to
   * repeat the action. `false` WITH a {@link window} after a `close` means the
   * window was still open when the computer answered: `close` asks the
   * application, which may be showing a prompt such as "save changes?" or may
   * still be closing. Check the screen before sending input.
   */
  gone: boolean;
  raw: Record<string, unknown>;
};

export function toWindowResult(d: Record<string, unknown>): WindowResult {
  const w = d.window;
  return {
    window: isRecord(w) ? toGuestWindow(w) : undefined,
    // TRUE only: a close nobody confirmed is not a close, and reporting one
    // that did not happen is how a caller stops looking for a window that is
    // still on the screen.
    gone: said(d.gone),
    raw: { ...d },
  };
}

/**
 * Why this result cannot be believed, or `null` if it can.
 *
 * One shape qualifies: a `gone` the wire actually said was true, beside a
 * window object describing the window it says is gone. The two halves are read
 * by different callers — one drives `result.window`, another branches on
 * `result.gone` — so a body carrying both is answered differently by two
 * correct programs. The first keeps clicking at a window that is not there; the
 * second throws away a window that is.
 *
 * The reading, not the raw record, unlike {@link buildContradiction}: `gone` is
 * already `said()` and {@link WindowResult.window} is already "a record was
 * there", so neither field has been through a coercion this could be fooled by.
 *
 * Absent, null and unreadable are NOT contradictions, for the same reason they
 * are not on a build: they are a host that said nothing, and `gone` false with
 * no window is a documented outcome — the action happened and the guest could
 * not describe it.
 *
 * A REPORT rather than a refusal, and deliberately: the live close is
 * `{"gone":true,"ok":true,"window":null}`, so nothing sends this today, and the
 * shape has an obvious legitimate future — "closed, and here is what it was".
 * The day the platform documents that, this stops being a contradiction and the
 * change is deleting one throw at the one call site, not unpicking a rule from
 * the decoder. Until then the caller is told rather than quietly handed the
 * half of the body it happened to read first (OPL-4200).
 */
export function windowContradiction(r: WindowResult): string | null {
  if (!r.gone || !r.window) return null;
  return (
    `the window action reports the window gone and describes window ` +
    `${JSON.stringify(r.window.id)} in the same body. The record contradicts itself, so ` +
    `neither half of it can be trusted — read windows() for what is on the desktop`
  );
}

/**
 * Whether a body is a window-action result at all.
 *
 * `{}` and `{"ok":true}` decode perfectly well through {@link toWindowResult} —
 * `window` absent is `undefined`, `gone` absent is `false` — and that pair is
 * the one outcome the type says a caller must NOT retry: the action happened
 * and the guest could not describe what it left. So a truncated 200, or a proxy
 * answering in the platform's place, read as a deliberate no-op with a
 * documented instruction attached to it.
 *
 * The live envelope always carries both keys — `{"gone":false,"ok":true,
 * "window":{...}}`, and `{"gone":true,"ok":true,"window":null}` on a close,
 * verified against app.mandala.computer — so requiring one of them costs
 * nothing a real platform sends. `window` may be `null`; what is refused is its
 * ABSENCE, which is why this tests the key rather than the value.
 *
 * The same refusal `windows()` makes one route along, and it was missing here
 * only because the guard there was written for a shape that could not decode at
 * all while this one decodes into a lie.
 */
export function isWindowResult(d: Record<string, unknown>): boolean {
  return 'window' in d || 'gone' in d;
}

/** The automatic daily snapshot schedule. */
export type Schedule = {
  enabled: boolean;
  hour: number;
  minute: number;
  tz: string;
  raw: Record<string, unknown>;
};

export function toSchedule(d: Record<string, unknown>): Schedule {
  return {
    // TRUE only: a schedule nobody said was on is off, and reporting one that
    // is not running is how a caller stops taking snapshots by hand.
    enabled: said(d.enabled),
    hour: num(d.hour),
    minute: num(d.minute),
    tz: str(d.tz, 'UTC'),
    raw: { ...d },
  };
}

/**
 * How long automatic snapshots are kept, as the plan grants it.
 *
 * A grandfather-father-son window rather than an age: what survives is the
 * newest automatic snapshot in each of the last `daily` days THAT HAVE ONE, the
 * last `weekly` such ISO weeks and the last `monthly` such calendar months.
 * Counting periods that contain a snapshot rather than periods on the calendar
 * is what stops a computer that was switched off for a month losing the history
 * it had — nothing ages out for the passage of time alone.
 *
 * Boundaries are cut in UTC, whatever `tz` the {@link Schedule} runs in. A
 * capture at 23:30 on a Sunday in `America/Chicago` is Monday in UTC and counts
 * toward the following ISO week.
 *
 * A zero turns that tier off. All three zero means the plan grants no retained
 * automatic history at all, which is what an account on no plan (no
 * subscription, no trial and not on pay as you go) reads, and what a trial
 * reads. Pay as you go has no subscription and still keeps 7 daily automatic
 * snapshots (`daily: 7`).
 *
 * ONLY SNAPSHOTS WITH `auto` SET ARE TOUCHED. One taken by hand is never aged
 * out by this window. Retention is not the only way one can go: a pay-as-you-go
 * account whose balance has been used up for 30 days may, after a warning, have
 * its computers and all their snapshots deleted, these included.
 */
export type Retention = {
  daily: number;
  weekly: number;
  monthly: number;
  raw: Record<string, unknown>;
};

export function toRetention(d: Record<string, unknown>): Retention {
  return {
    daily: num(d.daily),
    weekly: num(d.weekly),
    monthly: num(d.monthly),
    raw: { ...d },
  };
}

/** Where the pointer is. */
export type Point = { x: number; y: number };

// --- webhooks -------------------------------------------------------------

/**
 * A webhook subscription, as the platform projects it: never with its secret.
 *
 * The secret is on {@link WebhookCreated} and nowhere else, answered once at
 * create and once at rotate. A listing or a read that carried it would be a
 * credential readable forever by anything that can read the account, which is
 * the property an API key has and this deliberately does not.
 *
 * The four `last*` fields and `disabledAt` are absent rather than empty until
 * there is something to say — the platform sends `null`, and `''` for "never
 * succeeded" reads exactly like a timestamp that was lost.
 */
export type Webhook = {
  /** `whk-` and sixteen hex characters. */
  id: string;
  /** Where deliveries are POSTed. */
  url: string;
  /** Free text, for your listing. Empty when none was given. */
  description: string;
  /** The event types delivered. EMPTY MEANS EVERY TYPE. */
  events: string[];
  /**
   * The computer ids delivered for. EMPTY MEANS EVERY COMPUTER IN SCOPE. A macOS
   * computer sends no webhook events, so naming one delivers nothing.
   */
  computers: string[];
  /**
   * Whether deliveries are made. Set `false` by the platform when the endpoint
   * has failed for a day, when the account moves to a plan without webhooks,
   * or when the person, key or dashboard session behind it loses access — see
   * {@link disabledReason}. Back to `true` by you with an update, which starts
   * fresh, or, for `plan`, by the platform when you choose a plan that includes
   * webhooks.
   *
   * `true` does not promise deliveries in one case: while the person who created
   * the subscription, or who last turned it back on, is suspended or has lost
   * their seat, it is paused. It stays `enabled: true` with no
   * {@link disabledReason}, nothing new is queued, and deliveries already queued
   * end `dropped` with {@link WebhookDelivery.lastError} `paused: the person this
   * subscription answers for is suspended`. It resumes by itself once that person
   * is restored; events in between are not delivered.
   */
  enabled: boolean;
  /**
   * Why {@link enabled} is false: `customer` when you disabled it, `failing`
   * when the platform did after a day of failures, `plan` when the account
   * moved to a plan without webhooks. A `plan` subscription is enabled again,
   * oldest first, as many as the plan allows, when the account chooses a plan
   * that includes webhooks; until then `enabled: true` is refused (402).
   * `creator_removed` when the person behind {@link createdBy}, or the person
   * who last turned it back on, was removed from the account, left it, or was
   * made a viewer; `key_revoked` when the API key it was made, retargeted or
   * last turned back on through was revoked as leaked from the dashboard, or
   * when that key belongs to a connected app (OAuth) whose grant was revoked
   * because its refresh token was used again after it had been exchanged (a
   * repeat inside the short grace window that follows the exchange is only
   * refused, and disables nothing). No field names whoever last turned it back
   * on, so either reason can appear while {@link createdBy} is still active;
   * `session_revoked` when the dashboard session
   * it was made, retargeted or turned back on from was signed out as leaked;
   * `pre_verification` when it was made, retargeted or turned back on before
   * that person's email was verified, and the first proof of the address (a
   * password reset, the verification link or code, or a Google or GitHub
   * sign-in) turned it off; `reset_unproven_identity` when that person reset
   * their password and the reset disconnected a GitHub or Google sign-in whose
   * email was never confirmed by a code, since whoever held that sign-in could
   * have made it. None of these five comes back on its own: an owner or member
   * enables it again with an update, deliberately. A plain string, not a closed
   * set: the platform may add reasons. Absent while enabled.
   */
  disabledReason?: string;
  disabledAt?: string;
  /** When the endpoint last answered 2xx to any delivery. */
  lastSuccessAt?: string;
  /** When a delivery attempt last failed. */
  lastFailureAt?: string;
  /** The HTTP status of the newest attempt. Absent before any, or when the newest got no answer. */
  lastStatus?: number;
  /**
   * Why the newest attempt failed, and the delivery it was for. Absent before
   * any attempt has failed, once the newest attempt was accepted, and on a
   * platform that does not send it. An attempt still in flight does not count.
   */
  lastError?: WebhookLastError;
  /** Present only on a subscription confined to a workspace. */
  workspaceId?: string;
  /**
   * Who created it, or last changed its `url`: the email of the person signed
   * in to the dashboard, or `apikey:` and the `key-` id of the API key used.
   * Their removal, demotion to viewer or leaked key disables it with
   * {@link disabledReason} `creator_removed` or `key_revoked`, and so does that
   * of whoever last turned it back on with an update, whom no field names; a
   * leaked dashboard session it was made, retargeted or turned back on from
   * disables it with `session_revoked`. `null` to a workspace-scoped key when it
   * was a person, whose address such a key is not told. Absent on a platform
   * that does not send it.
   */
  createdBy?: string | null;
  createdAt: string;
  updatedAt: string;
  raw: Record<string, unknown>;
};

/** Why a subscription's newest delivery attempt failed. */
export type WebhookLastError = {
  /** When the failure was recorded: the answer, or the 10-second cut for a timeout. */
  at: string;
  /** The HTTP status the endpoint answered, or `null` when it gave no answer. */
  status: number | null;
  /** The one-line error, as on the delivery: `timeout`, `dns`, `refused`, `tls`, `status 503`, ... */
  error: string;
  /** The `whd-` id of the delivery the attempt was for, as {@link Webhooks.deliveries} lists it. */
  deliveryId: string;
};

/**
 * A webhook's `last_error`: `undefined` for absent or `null`, and a refusal for
 * one this client cannot read rather than reading it as no failure.
 */
function toWebhookLastError(v: unknown, which: string): WebhookLastError | undefined {
  if (v === undefined || v === null) return undefined;
  const what = `${which}'s last_error`;
  if (!isRecord(v)) throw new MandalaError(`expected ${what} to be an object`);
  if (typeof v.at !== 'string' || !v.at) throw new MandalaError(`expected ${what} to say when`);
  if (v.status !== null && !(typeof v.status === 'number' && Number.isInteger(v.status))) {
    throw new MandalaError(`expected ${what}'s status to be a number or null`);
  }
  if (typeof v.error !== 'string') throw new MandalaError(`expected ${what} to carry its error`);
  if (typeof v.delivery !== 'string' || !v.delivery) {
    throw new MandalaError(`expected ${what} to name its delivery`);
  }
  return { at: v.at, status: v.status, error: v.error, deliveryId: v.delivery };
}

/** {@link Webhook} with the one thing only a create or a rotate answers. */
export type WebhookCreated = Webhook & {
  /**
   * The signing secret: `whsec_` and 44 characters of base64. SHOWN HERE AND
   * NEVER AGAIN — store it now. It is what `verify` takes.
   */
  secret: string;
};

/**
 * A list of strings off the wire, keeping only the strings.
 *
 * Not `str()` per element: a `null` in an id list would become `''`, which is
 * not an id and would read as one, and this list is what decides which
 * computers a subscription hears about.
 */
const strings = (v: unknown, what: string): string[] => {
  if (v == null) return [];
  if (!Array.isArray(v)) throw new MandalaError(`expected ${what} to be a list`);
  return v.map((x, i) => {
    // Refused rather than dropped (OPL-6079): `computers: []` means every
    // computer in scope, so a list whose one id was unreadable must not come
    // back as that.
    if (typeof x !== 'string' || !x) throw new MandalaError(`expected ${what} ${i} to be a string`);
    return x;
  });
};

/**
 * A row's `id`, refused when it is missing or empty (OPL-5973). The id is what
 * every later call on the row names, so a row without one cannot be acted on,
 * and a listing that kept it would hand back something no call can reach.
 */
function rowId(d: Record<string, unknown>, which: string): string {
  if (typeof d.id !== 'string' || !d.id) throw new MandalaError(`expected ${which} to carry an id`);
  return d.id;
}

/**
 * One row of a listing, refused when it is not an object rather than dropped:
 * a subscription or a key left out of a listing is one the caller never sees
 * and so never deletes (OPL-5973).
 */
export function listRow<T>(
  row: unknown,
  at: number,
  what: string,
  decode: (d: Record<string, unknown>, which: string) => T,
): T {
  const which = `${what} ${at}`;
  if (!isRecord(row)) throw new MandalaError(`expected ${which} to be an object`);
  return decode(row, which);
}

export function toWebhook(d: Record<string, unknown>, which = 'a webhook'): Webhook {
  const id = rowId(d, which);
  // Strict: an `enabled` this client cannot read fails the answer rather than
  // reading as false, which would report a delivering subscription as off.
  const enabled = wire(d.enabled);
  if (enabled !== WIRE.TRUE && enabled !== WIRE.FALSE) {
    throw new MandalaError(`expected ${which} to say whether it is enabled`);
  }
  // `count`, not `num`, and the key omitted rather than set: the field's whole
  // job is to be able to say the newest attempt got no answer, and `num`'s
  // fallback is 0 — which is not an HTTP status but reads as one, so a caller
  // branching on `lastStatus >= 500` is told the endpoint answered when it
  // never did. This is the same rule `windowPid` and the geometry read by, for
  // the same reason: absent is a real answer here and 0 cannot stand in for it.
  const lastStatus = count(d.last_status);
  const disabledAt = stamp(d.disabled_at);
  const lastSuccessAt = stamp(d.last_success_at);
  const lastFailureAt = stamp(d.last_failure_at);
  const lastError = toWebhookLastError(d.last_error, which);
  return {
    id,
    url: str(d.url),
    description: str(d.description),
    events: strings(d.events, `${which}'s event`),
    computers: strings(d.computers, `${which}'s computer`),
    enabled: enabled === WIRE.TRUE,
    ...(d.disabled_reason == null ? {} : { disabledReason: str(d.disabled_reason) }),
    ...(disabledAt === undefined ? {} : { disabledAt }),
    ...(lastSuccessAt === undefined ? {} : { lastSuccessAt }),
    ...(lastFailureAt === undefined ? {} : { lastFailureAt }),
    ...(lastStatus === undefined ? {} : { lastStatus }),
    ...(lastError === undefined ? {} : { lastError }),
    ...(d.workspace_id == null ? {} : { workspaceId: str(d.workspace_id) }),
    ...(d.created_by === undefined
      ? {}
      : { createdBy: nullableText(d.created_by, `${which}'s created_by`) }),
    createdAt: str(d.created_at),
    updatedAt: str(d.updated_at),
    raw: { ...d },
  };
}

/**
 * The answer to a create or a rotate, refused when the secret is not in it.
 *
 * This is the one decoder in this file that throws on an absent field, and it
 * is the one field that justifies it: the secret is shown once, so a caller
 * handed a subscription without one has a webhook nothing can ever verify and
 * no way to get the secret short of rotating — which is what the caller would
 * learn three tiers away, on the first delivery, from a 401 in their own logs.
 */
export function toWebhookCreated(
  d: Record<string, unknown>,
  method: string,
  path: string,
): WebhookCreated {
  const secret = d.secret;
  if (typeof secret !== 'string' || !secret) {
    throw new MandalaError(
      `expected a secret from ${method} ${path}: the platform answers it once, and it is not here`,
    );
  }
  return { ...toWebhook(d), secret };
}

/**
 * One delivery — one event to one subscription — and what became of it.
 *
 * `id` is the `webhook-id` header the delivery carried, unchanged across its
 * attempts, which makes this the record to look up when a receiver logs one
 * it refused.
 */
export type WebhookDelivery = {
  /** `whd-` and sixteen hex characters: the `webhook-id` header, fixed across attempts. */
  id: string;
  /** The event's `type`. `gap` for a gap frame; `webhook.test` for a test delivery. */
  eventType: string;
  /** The computer the event is about. Empty on a test delivery. */
  computer: string;
  /**
   * The event's own cursor — what to pass as `since` to the socket to read on
   * from it. Except a value beginning `test:` (a test delivery) or `body:` (an
   * event that carried no cursor), which is not a stream position: do not pass
   * it as `since`.
   */
  cursor: string;
  /**
   * `pending` (an attempt is scheduled), `in_flight` (one is running),
   * `delivered` (a 2xx came back), `exhausted` (eight attempts failed) or
   * `dropped` (the subscription was disabled or deleted first; its queue
   * was full: 10,000 deliveries not yet finished, with {@link lastError}
   * `queue full`; or it is paused while the person it answers for is suspended
   * or has lost their seat, with {@link lastError} `paused: the person this
   * subscription answers for is suspended` — see {@link Webhook.enabled}). A
   * dropped delivery is never sent.
   *
   * Events dropped while the queue is full are ONE `dropped` delivery per
   * stretch, for the first of them, whose {@link lastError} counts them once
   * there is more than one: `queue full: N events dropped`. Match on the
   * `queue full` prefix, and read the count rather than counting rows.
   *
   * Finished deliveries (`delivered`, `exhausted`, `dropped`) are kept for
   * seven days after they were queued, and at most the newest 200 in each of
   * those states per subscription, whichever ends first.
   */
  state: string;
  /** How many times it has been sent. Eight is the last. */
  attempts: number;
  /** When the next attempt is due. Absent once the delivery is finished. */
  nextAt?: string;
  /** When the newest attempt started. Absent before the first. */
  attemptedAt?: string;
  /** The HTTP status of the newest attempt. Absent when it got no answer. */
  lastStatus?: number;
  /**
   * One line about the newest failure — for example `timeout`, `dns`,
   * `refused`, `reset`, `unreachable`, `tls`, `redirect`, `address refused` or
   * `status NNN`. AN OPEN SET: other values are possible, so show it rather
   * than switch on it. A `dropped` delivery says why it was dropped; one
   * dropped at a full queue reads `queue full`, or `queue full: N events
   * dropped` when it stands for a stretch of N. Absent after a success and
   * before any attempt.
   */
  lastError?: string;
  /** When the 2xx came back. */
  deliveredAt?: string;
  /** When the event reached the queue. */
  createdAt: string;
  raw: Record<string, unknown>;
};

export function toWebhookDelivery(
  d: Record<string, unknown>,
  which = 'a webhook delivery',
): WebhookDelivery {
  const id = rowId(d, which);
  // As on {@link toWebhook}, and it matters more here: this is the row a
  // caller reads to decide whether the endpoint refused the delivery or never
  // saw it, and `num`'s 0 answers that question wrongly in the one direction.
  const lastStatus = count(d.last_status);
  const nextAt = stamp(d.next_at);
  const attemptedAt = stamp(d.attempted_at);
  const deliveredAt = stamp(d.delivered_at);
  return {
    id,
    eventType: str(d.event_type),
    computer: str(d.computer),
    cursor: str(d.cursor),
    state: str(d.state),
    attempts: num(d.attempts),
    ...(nextAt === undefined ? {} : { nextAt }),
    ...(attemptedAt === undefined ? {} : { attemptedAt }),
    ...(lastStatus === undefined ? {} : { lastStatus }),
    ...(d.last_error == null ? {} : { lastError: str(d.last_error) }),
    ...(deliveredAt === undefined ? {} : { deliveredAt }),
    createdAt: str(d.created_at),
    raw: { ...d },
  };
}

// --- SSH ------------------------------------------------------------------

/**
 * Where an SSH key can connect, from the account the credential acts on
 * (platform OPL-5617). `everywhere`: added from the dashboard, accepted on every
 * account where you are an owner or member. `this_account`: added through an
 * API key or connected app on this account, accepted here only.
 * `another_account`: added through an API key or connected app on a different
 * account, and refused here; which account is never said. Open, so a value a
 * newer platform adds reads as itself rather than failing the listing.
 */
export type SshKeyReach = 'everywhere' | 'this_account' | 'another_account' | (string & {});

/**
 * Whether whoever registered an SSH key proved they hold its private half.
 * `proven`: it was added with a signature over a challenge
 * ({@link SshKeys.challenge}), and connects to a computer named by its id or
 * its name. `unproven`: it was added from the public line alone, and connects
 * to a computer named by its id; a computer named by its name is refused,
 * because anybody can copy a public key and register it first. `legacy`: it
 * was added before proof was asked for, and connects by id or name as it
 * always did. Adding an `unproven` or `legacy` key again with a signature
 * replaces that registration and makes it `proven`. Open, so a value a newer
 * platform adds reads as itself.
 */
export type SshKeyPossession = 'proven' | 'unproven' | 'legacy' | (string & {});

/**
 * One OpenSSH public key registered to the person the credential belongs to.
 *
 * A key is a person's, and is listed whichever account the credential acts on.
 * One added from the dashboard is accepted by every computer on every account
 * that person can reach, once SSH is switched on there; one added through an
 * API key or a connected app only by that credential's account, until the
 * credential is revoked. {@link SshKey.reach} says which, from here.
 */
export type SshKey = {
  /** `sshk-` and sixteen hex characters. */
  id: string;
  /** The label. Defaults to the comment that followed the key when it was added. */
  name: string;
  /** `<type> <base64>`, re-encoded: no options and no comment. */
  publicKey: string;
  /** `SHA256:` and 43 characters, exactly as `ssh-keygen -l -f <file>` prints it. */
  fingerprint: string;
  /** `ssh-ed25519`, `ecdsa-sha2-nistp256`, `ssh-rsa` and so on. */
  keyType: string;
  createdAt: string;
  /** When the key last opened a connection to a computer; `null` until it has. */
  lastUsedAt: string | null;
  /**
   * Whether this account's computers accept the key: see {@link SshKeyReach}.
   * A key whose reach is `another_account` is refused here even though it is
   * listed. `null` from a platform that does not report it.
   */
  reach: SshKeyReach | null;
  /**
   * Whether the key was proven to be its registrant's: see
   * {@link SshKeyPossession}. `null` from a platform that does not report it.
   */
  possession: SshKeyPossession | null;
  raw: Record<string, unknown>;
};

export function toSshKey(d: Record<string, unknown>, which = 'an SSH key'): SshKey {
  return {
    id: rowId(d, which),
    name: str(d.name),
    publicKey: str(d.public_key),
    fingerprint: str(d.fingerprint),
    keyType: str(d.key_type),
    createdAt: str(d.created_at),
    lastUsedAt: stamp(d.last_used_at) ?? null,
    reach: nullableText(d.reach, "an SSH key's reach"),
    possession: nullableText(d.possession, "an SSH key's possession"),
    raw: { ...d },
  };
}

/** A challenge to sign with a key's private half before adding it. */
export type SshKeyChallenge = {
  /** `sshkc-` and 64 hex characters. Sign exactly this text. */
  challenge: string;
  /** The signature namespace, as `ssh-keygen -Y sign -n` takes it. */
  namespace: string;
  /** When it expires, RFC 3339. Add the key before then. */
  expiresAt: string;
  /**
   * A shell command that signs the challenge and prints the signature. It names
   * `~/.ssh/id_ed25519`: replace that with your private key file.
   */
  signCommand: string;
  raw: Record<string, unknown>;
};

/**
 * Strict about the two fields a signature is made from: a challenge or a
 * namespace read as `''` would be signed, and refused, with nothing saying why.
 */
export function toSshKeyChallenge(d: unknown, where: string): SshKeyChallenge {
  if (!isRecord(d)) throw new MandalaError(`expected a challenge from ${where}`);
  for (const key of ['challenge', 'namespace'] as const) {
    if (typeof d[key] !== 'string' || !d[key]) {
      throw new MandalaError(`expected the challenge from ${where} to carry its ${key}`);
    }
  }
  return {
    challenge: d.challenge as string,
    namespace: d.namespace as string,
    expiresAt: str(d.expires_at),
    signCommand: str(d.sign_command),
    raw: { ...d },
  };
}

/**
 * Whether SSH is on for one computer, and whether it can work there.
 *
 * `available` has three answers and all three matter: `false` is a computer
 * made from an image that predates SSH (a new computer is the fix) or a macOS
 * computer, which does not support SSH (`error` says so); `null` is
 * one that has not been asked yet (it is asked when it next starts).
 */
export type SshAccess = {
  /** The computer this is about. */
  computer: string;
  /** Switched on for this computer. Off until somebody switches it on. */
  enabled: boolean;
  /** Whether the computer can run SSH at all; `null` while that is not yet known. */
  available: boolean | null;
  /** The computer has yet to receive the current setting and key list. */
  pending: boolean;
  /**
   * How many keys the account has for this computer: the keys of its owners and
   * members, less keys bound to another account and those of anyone whose
   * invitation is not yet accepted, who is suspended, or whose seat is
   * suspended. Not all of them can necessarily log in: see `keysPushed`. `0`
   * while SSH is off, and while the account is suspended.
   */
  keyCount: number;
  /**
   * How many of those the computer is given; only these can log in. Lower than
   * `keyCount` in two cases. While the account requires two-factor
   * authentication (`requireMfa` in the account policy), the keys of a person
   * who has not set it up are counted in `keyCount` but left out here until
   * they do. And when more than 200 keys remain, the most one computer accepts,
   * the keys of the members who joined most recently, and each person's newest
   * keys, are left out.
   */
  keysPushed: number;
  /**
   * Why the computer refused the current setting, or, on a macOS computer, that
   * SSH is not supported there; `null` otherwise.
   */
  error: string | null;
  raw: Record<string, unknown>;
};

export function toSshAccess(d: Record<string, unknown>): SshAccess {
  const available = wire(d.available);
  return {
    computer: str(d.computer),
    // Strict: an `enabled` this client cannot read is not one to connect on.
    enabled: said(d.enabled),
    available: available === WIRE.TRUE ? true : available === WIRE.FALSE ? false : null,
    pending: said(d.pending),
    keyCount: num(d.key_count),
    keysPushed: num(d.keys_pushed),
    error: d.error == null ? null : str(d.error),
    raw: { ...d },
  };
}

// --- guest tokens -----------------------------------------------------------

/**
 * Whether programs on one computer may fetch a guest token: a short-lived bearer
 * token, fetched from inside the computer, that calls this API for that
 * computer only, so no API key has to sit on its disk.
 *
 * A guest token may not run commands (`exec`), send input, write or upload
 * files, open browser connections or change SSH access (403). It ends early
 * when an API key or connected app that could reach the computer is revoked or
 * the key expires, or when an SSH key that could log in to the computer is
 * removed, and none is issued there for ten minutes after.
 */
export type GuestTokenSetting = {
  /**
   * Whether programs on the computer may fetch a guest token. On by default.
   * Also `true` by default on a macOS computer, where it has no effect.
   */
  enabled: boolean;
  /** How many unexpired guest tokens the computer holds. */
  activeTokens: number;
  /**
   * The address a program on the computer fetches a token from, sending the
   * header `Mandala-Metadata: true`. Reachable only from inside the computer.
   * Nothing answers it on a macOS computer: the connection times out.
   */
  tokenUrl: string;
  raw: Record<string, unknown>;
};

/** The setting after a change, and how many tokens turning it off revoked. */
export type GuestTokenSettingChange = GuestTokenSetting & {
  /** How many guest tokens turning it off revoked at once; `0` otherwise. */
  revoked: number;
};

const tokenCount = (v: unknown, what: string): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
    throw new MandalaError(`expected the guest token setting to carry ${what}`);
  }
  return v;
};

/**
 * Strict on every field: `enabled` is what an owner reads to know whether
 * tokens can still be fetched, so one this client cannot read refuses the
 * answer rather than reading as off, or on.
 */
export function toGuestTokenSetting(d: unknown): GuestTokenSetting {
  if (!isRecord(d)) throw new MandalaError('expected a guest token setting');
  if (typeof d.enabled !== 'boolean') {
    throw new MandalaError('expected the guest token setting to say whether it is enabled');
  }
  if (!nonEmpty(d.token_url)) {
    throw new MandalaError('expected the guest token setting to carry its token_url');
  }
  return {
    enabled: d.enabled,
    activeTokens: tokenCount(d.active_tokens, 'its active_tokens'),
    tokenUrl: d.token_url,
    raw: { ...d },
  };
}

/** {@link toGuestTokenSetting}, and the count of tokens the change revoked. */
export function toGuestTokenSettingChange(d: unknown): GuestTokenSettingChange {
  const setting = toGuestTokenSetting(d);
  return { ...setting, revoked: tokenCount(setting.raw.revoked, 'its revoked count') };
}

// --- public URLs ------------------------------------------------------------

/**
 * One public URL: a port inside a computer served at `url`
 * (`https://<label>.<base_domain>`, port 443, no port in it).
 */
export type PublicUrl = {
  /** `pu-` and sixteen hex characters: what an update or a delete names. */
  id: string;
  /** The address to open. */
  url: string;
  /** `<label>.<base_domain>`, the base domain being the list's {@link PublicUrlList.baseDomain}. */
  hostname: string;
  /** The name before the domain, lowercase. Fixed for the URL's life. */
  label: string;
  /** The port inside the computer it serves. */
  port: number;
  /** `public`: anyone with the link. `private`: an appropriately scoped account API key or dashboard browser sign-in. */
  access: PublicUrlAccess;
  /**
   * `true` when the platform has turned this URL off, by its name, its
   * computer or its account. It answers 404 until the platform turns it back
   * on; deleting it and making it again does not.
   */
  disabled: boolean;
  createdAt: string;
  /** The last change to its port or access. */
  updatedAt: string;
  raw: Record<string, unknown>;
};

/** A computer's public URLs, and whether they can answer at all. */
export type PublicUrlList = {
  /**
   * Whether this computer's URLs can answer here: `false` where the feature is
   * off, the account's plan has none, or the computer runs macOS (which does
   * not support public URLs), with {@link reason} saying which. The
   * URLs are listed either way, so you can see and delete what you made.
   */
  enabled: boolean;
  /** Why {@link enabled} is false. Absent while it is true. */
  reason?: string;
  /**
   * The domain every label sits under, e.g. `mandala.dev`: the platform's, so
   * read it here rather than writing one in.
   */
  baseDomain: string;
  /** How many public URLs this computer may have on the account's plan. */
  limit: number;
  /** Oldest first. */
  publicUrls: PublicUrl[];
  raw: Record<string, unknown>;
};

const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v !== '';

/**
 * Strict on what decides who can reach the computer: the id a delete names,
 * the port, the access and whether it is switched off. A row this client
 * cannot read refuses the answer rather than vanish from it, since a URL left
 * out of a listing is a port served to the internet that the caller never saw
 * and so never deletes.
 */
export function toPublicUrl(d: unknown, at?: number): PublicUrl {
  const which = at === undefined ? 'a public URL' : `public URL ${at}`;
  if (!isRecord(d)) throw new MandalaError(`expected ${which} to be an object`);
  if (!nonEmpty(d.id) || !nonEmpty(d.url) || !nonEmpty(d.hostname) || !nonEmpty(d.label)) {
    throw new MandalaError(`expected ${which} to carry an id, url, hostname and label`);
  }
  const port = d.port;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new MandalaError(`expected ${which} to carry its port`);
  }
  if (d.access !== 'public' && d.access !== 'private') {
    throw new MandalaError(`expected ${which} to say whether it is public or private`);
  }
  if (typeof d.disabled !== 'boolean') {
    throw new MandalaError(`expected ${which} to say whether it is disabled`);
  }
  return {
    id: d.id,
    url: d.url,
    hostname: d.hostname,
    label: d.label,
    port,
    access: d.access,
    disabled: d.disabled,
    createdAt: str(d.created_at),
    updatedAt: str(d.updated_at),
    raw: { ...d },
  };
}

export function toPublicUrlList(d: Record<string, unknown>): PublicUrlList {
  if (!Array.isArray(d.public_urls)) throw new MandalaError('expected a list of public URLs');
  // Strict, and unreadable is not "enabled": a caller deciding whether its URL
  // answers must not be told yes on a field this client could not read.
  if (typeof d.enabled !== 'boolean') {
    throw new MandalaError('expected the public URL list to say whether URLs are enabled');
  }
  const limit = d.limit;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 0) {
    throw new MandalaError('expected the public URL list to carry its limit');
  }
  return {
    enabled: d.enabled,
    ...(d.reason == null ? {} : { reason: str(d.reason) }),
    baseDomain: str(d.base_domain),
    limit,
    publicUrls: d.public_urls.map((row, i) => toPublicUrl(row, i)),
    raw: { ...d },
  };
}

// --- the credential gateway -------------------------------------------------

/**
 * One credential gateway binding: a secret the platform sends upstream for
 * this computer, to one origin, under one path prefix, for the methods named.
 * The secret's value never reaches the computer.
 *
 * Inside the computer, call {@link baseUrl} followed by the provider's path,
 * with the placeholder as the API key, as `Authorization: Bearer <placeholder>`
 * or `x-api-key: <placeholder>`, whichever the client sends:
 *
 * ```sh
 * curl -H "Authorization: Bearer $PLACEHOLDER" "$BASE_URL/repos/acme/app/issues"
 * ```
 */
export type CredentialGatewayBinding = {
  /** `cgw-` and twenty-four hex characters: what a delete names. */
  id: string;
  computerId: string;
  /** The secret sent upstream. Its value is never returned. */
  secretId: string;
  /** The upstream origin, e.g. `https://api.github.com`. */
  origin: string;
  /** Requests must be under this path, at a segment boundary. */
  pathPrefix: string;
  /** The methods allowed. */
  methods: CredentialGatewayMethod[];
  /**
   * Where the secret goes upstream: `'authorization'` as a Bearer token, or
   * `'x-api-key'`. A platform that does not report it reads `'authorization'`,
   * which is what it sends.
   */
  authHeader: CredentialGatewayAuthHeader | (string & {});
  createdAt: string;
  /**
   * The address to call from inside the computer, with the provider's path
   * after it. Reachable only from that computer; read it here rather than
   * writing one in.
   */
  baseUrl: string;
  /**
   * The API key to send to {@link baseUrl} in place of the secret, as
   * `Authorization: Bearer <placeholder>` or `x-api-key: <placeholder>`; the
   * gateway replaces it with the secret's latest value.
   */
  placeholder: string;
  raw: Record<string, unknown>;
};

/**
 * Strict on what decides where a secret is sent: the id a delete names, the
 * origin, the path prefix, the methods and the address the guest calls. A row
 * this client cannot read refuses the answer rather than vanish from it, since
 * a binding left out of a listing is a credential in use that the caller never
 * saw and so never revokes.
 */
export function toCredentialGatewayBinding(d: unknown, at?: number): CredentialGatewayBinding {
  const which =
    at === undefined ? 'a credential gateway binding' : `credential gateway binding ${at}`;
  if (!isRecord(d)) throw new MandalaError(`expected ${which} to be an object`);
  if (
    !nonEmpty(d.id) ||
    !nonEmpty(d.secret_id) ||
    !nonEmpty(d.origin) ||
    !nonEmpty(d.path_prefix) ||
    !nonEmpty(d.base_url) ||
    !nonEmpty(d.placeholder)
  ) {
    throw new MandalaError(
      `expected ${which} to carry an id, secret_id, origin, path_prefix, base_url and placeholder`,
    );
  }
  const methods = d.methods;
  if (
    !Array.isArray(methods) ||
    !methods.length ||
    methods.some((m) => !CREDENTIAL_GATEWAY_METHODS.includes(m as CredentialGatewayMethod))
  ) {
    throw new MandalaError(`expected ${which} to carry the methods it allows`);
  }
  return {
    id: d.id,
    computerId: str(d.computer_id),
    secretId: d.secret_id,
    origin: d.origin,
    pathPrefix: d.path_prefix,
    methods: [...methods] as CredentialGatewayMethod[],
    authHeader: nonEmpty(d.auth_header) ? d.auth_header : 'authorization',
    createdAt: str(d.created_at),
    baseUrl: d.base_url,
    placeholder: d.placeholder,
    raw: { ...d },
  };
}

/** `GET computers/:id/credential-gateway`: `{ bindings: [...] }`, oldest first. */
export function toCredentialGatewayBindings(d: unknown): CredentialGatewayBinding[] {
  if (!isRecord(d) || !Array.isArray(d.bindings)) {
    throw new MandalaError('expected a list of credential gateway bindings');
  }
  return d.bindings.map((row, i) => toCredentialGatewayBinding(row, i));
}

// --- browser proxy ----------------------------------------------------------

/**
 * The proxy a computer's browsers are sent through, as the platform reports it:
 * `server` in its stored spelling (lower-cased), and the bypass list as
 * stored, duplicates dropped. `bypass` is absent when there is none, and
 * `credentialsSecretId` when the proxy is used without credentials.
 *
 * Its shape is {@link BrowserProxyArgs}'s, so a proxy read here can be spread,
 * edited and passed back to {@link Computer.update} with nothing lost. Its
 * `credentialsSecretId` is for its `server`: drop it or give it again when
 * changing the server, since the credentials are sent to the server named.
 */
export type BrowserProxy = {
  server: string;
  bypass?: string[];
  /**
   * The id of the secret (`csec-` and sixteen hex characters) whose value,
   * `user:password`, is what the browsers' traffic authenticates to the proxy
   * with. The id only, never the value. See
   * {@link BrowserProxyArgs.credentialsSecretId}.
   */
  credentialsSecretId?: string;
};

/**
 * Strict, for the reason {@link toSecretBinding} is: a change replaces the
 * setting whole, so what is read here is what a caller edits and sends back. A
 * bypass entry or a credentials id dropped, or a server coerced, on the read is
 * one the caller never saw, removed by an update that looked like it kept
 * everything: a credentials id lost that way leaves every browser on the
 * computer answered `407` by its upstream. Fields this client does not know are
 * left out rather than refused, so a platform that grows the setting is still
 * readable.
 */
export function toBrowserProxy(d: unknown, id = 'the computer'): BrowserProxy | undefined {
  if (d === undefined || d === null) return undefined;
  if (!isRecord(d)) throw new MandalaError(`expected ${id}'s browser_proxy to be an object`);
  if (typeof d.server !== 'string' || !d.server) {
    throw new MandalaError(`expected ${id}'s browser_proxy to name its server`);
  }
  const out: BrowserProxy = { server: d.server };
  if (d.bypass !== undefined && d.bypass !== null) {
    if (!Array.isArray(d.bypass) || !d.bypass.every((e) => typeof e === 'string' && e !== '')) {
      throw new MandalaError(`expected ${id}'s browser_proxy bypass to be a list of hosts`);
    }
    if (d.bypass.length) out.bypass = [...d.bypass];
  }
  const creds = d.credentials_secret_id;
  if (creds !== undefined && creds !== null) {
    if (typeof creds !== 'string' || !creds) {
      throw new MandalaError(
        `expected ${id}'s browser_proxy credentials_secret_id to be a secret's id`,
      );
    }
    out.credentialsSecretId = creds;
  }
  return out;
}

// --- egress proxy -----------------------------------------------------------

/**
 * The proxy ALL of a computer's outbound TCP is sent through, as the platform
 * reports it: `server` in its stored spelling (lower-cased), and
 * `credentialsSecretId` when the proxy is signed in to with a secret's value.
 *
 * Its shape is {@link EgressProxyArgs}'s, so a proxy read here can be spread,
 * edited and passed back to {@link Computer.update} with nothing lost. Its
 * `credentialsSecretId` is for its `server`: drop it or give it again when
 * changing the server, since the credentials are sent to the server named.
 */
export type EgressProxy = {
  server: string;
  /**
   * The id of the secret (`csec-` and sixteen hex characters) whose value,
   * `user:password`, the computer's host signs in to the proxy with. The id
   * only, never the value. See {@link EgressProxyArgs.credentialsSecretId}.
   */
  credentialsSecretId?: string;
};

/**
 * Strict, for {@link toBrowserProxy}'s reason: an update replaces the setting
 * whole, so a credentials id dropped on the read is one the caller's next
 * update removes without knowing — and the computer's connections are then
 * refused by its upstream. Fields this client does not know are left out
 * rather than refused, so a platform that grows the setting is still readable.
 */
/**
 * Why a running computer's proxied connections are failing: the reason the
 * last one was closed without a tunnel, when, and how many have failed since
 * one last opened through the proxy.
 */
export type EgressProxyLastError = {
  /**
   * `credentials_refused`, `credentials_required`, `credentials_unusable`,
   * `proxy_refused`, `dns`, `proxy_unreachable`, `refused_address`, `tls`,
   * `proxy_error`, `budget_full` or `port_blocked`. Open: the platform may add
   * a reason.
   */
  reason:
    | 'credentials_refused'
    | 'credentials_required'
    | 'credentials_unusable'
    | 'proxy_refused'
    | 'dns'
    | 'proxy_unreachable'
    | 'refused_address'
    | 'tls'
    | 'proxy_error'
    | 'budget_full'
    | 'port_blocked'
    | (string & {});
  /** When the last one failed, RFC 3339. */
  at: string;
  /** How many have failed since a connection last opened, the setting changed or the computer started. */
  count: number;
};

/**
 * Why a running computer is held paused by its host: `disk_low`,
 * `disk_emergency`, `disk_full` or `disk_recovery`, and since when.
 */
export type HostPaused = {
  /**
   * `disk_low`: among the computers writing fastest while the host was low on
   * disk space. `disk_emergency`: the host was critically low and paused every
   * running computer on it. `disk_full`: a write the full disk refused paused
   * it. `disk_recovery`: a suspend or memory snapshot that failed for want of
   * space left it held until the host resumes it. Open: the platform may add a
   * reason.
   */
  reason: 'disk_low' | 'disk_emergency' | 'disk_full' | 'disk_recovery' | (string & {});
  /** When it was paused, RFC 3339. */
  since: string;
};

/**
 * Why a stopped computer's last run ended because it ran out of memory on its
 * host, and when.
 */
export type OutOfMemory = {
  /**
   * `memory_limit`: the emulator running it used more of its host's memory than
   * the computer is allowed, and the host stopped it rather than let it take
   * memory from other computers. `host_memory`: the host as a whole ran out of
   * memory and this computer was the one stopped to free some. Open: the
   * platform may add a reason.
   */
  reason: 'memory_limit' | 'host_memory' | (string & {});
  /** When it was stopped, RFC 3339, UTC. */
  at: string;
};

/**
 * One of the computer's nested diagnostics: `undefined` when absent or `null`,
 * and a refusal when present in a shape this client cannot read, rather than
 * reading it as nothing wrong.
 */
const nestedRecord = (v: unknown, what: string): Record<string, unknown> | undefined => {
  if (v === undefined || v === null) return undefined;
  if (!isRecord(v)) throw new MandalaError(`expected ${what} to be an object`);
  return v;
};

const nonEmptyText = (d: Record<string, unknown>, key: string, what: string): string => {
  const v = d[key];
  if (typeof v !== 'string' || !v) throw new MandalaError(`expected ${what} to carry its ${key}`);
  return v;
};

export function toEgressProxyLastError(
  d: unknown,
  id = 'the computer',
): EgressProxyLastError | undefined {
  const what = `${id}'s egress_proxy_last_error`;
  const v = nestedRecord(d, what);
  if (!v) return undefined;
  const failures = v.count;
  if (typeof failures !== 'number' || !Number.isInteger(failures) || failures < 0) {
    throw new MandalaError(`expected ${what} to carry its count`);
  }
  return {
    reason: nonEmptyText(v, 'reason', what),
    at: nonEmptyText(v, 'at', what),
    count: failures,
  };
}

export function toHostPaused(d: unknown, id = 'the computer'): HostPaused | undefined {
  const what = `${id}'s host_paused`;
  const v = nestedRecord(d, what);
  if (!v) return undefined;
  return { reason: nonEmptyText(v, 'reason', what), since: nonEmptyText(v, 'since', what) };
}

export function toOutOfMemory(d: unknown, id = 'the computer'): OutOfMemory | undefined {
  const what = `${id}'s out_of_memory`;
  const v = nestedRecord(d, what);
  if (!v) return undefined;
  return { reason: nonEmptyText(v, 'reason', what), at: nonEmptyText(v, 'at', what) };
}

export function toEgressProxy(d: unknown, id = 'the computer'): EgressProxy | undefined {
  if (d === undefined || d === null) return undefined;
  if (!isRecord(d)) throw new MandalaError(`expected ${id}'s egress_proxy to be an object`);
  if (typeof d.server !== 'string' || !d.server) {
    throw new MandalaError(`expected ${id}'s egress_proxy to name its server`);
  }
  const out: EgressProxy = { server: d.server };
  const creds = d.credentials_secret_id;
  if (creds !== undefined && creds !== null) {
    if (typeof creds !== 'string' || !creds) {
      throw new MandalaError(
        `expected ${id}'s egress_proxy credentials_secret_id to be a secret's id`,
      );
    }
    out.credentialsSecretId = creds;
  }
  return out;
}

// --- secret bindings --------------------------------------------------------

/**
 * One secret a computer is bound to, as the platform records it.
 *
 * `revisionId` is the revision last delivered to the computer: every start and
 * restart delivers the secret's latest value and moves it there, and so does a
 * replaced value that reaches the running computer live — sent asynchronously
 * and best effort, so read {@link Computer.secretsPending} rather than assume
 * it landed. A macOS computer takes neither a live value nor a restart while
 * bound: only a start from stopped delivers there. Exactly one of `env` and
 * `file` is set.
 */
export type SecretBinding = {
  secretId: string;
  revisionId: string;
  env?: string;
  file?: string;
};

/** A computer's secret bindings, and the `version` a change sends back. */
export type SecretBindings = {
  secrets: SecretBinding[];
  /** Send this with {@link Computer.setSecrets} to change only the list you read. */
  version: number;
  raw: Record<string, unknown>;
};

/**
 * Strict, because the list is what a caller edits and sends back whole: a row
 * dropped or coerced here is a secret the caller never saw, unbound by a
 * replace that looked like it kept everything. So a row this client cannot
 * read refuses the whole answer, as a window list does.
 */
export function toSecretBinding(d: unknown, at = 0): SecretBinding {
  if (!isRecord(d)) throw new MandalaError(`expected secret binding ${at} to be an object`);
  const id = d.secret_id;
  const rev = d.revision_id;
  const exact = (v: unknown): v is string => typeof v === 'string' && v !== '' && v === v.trim();
  if (!exact(id) || !exact(rev)) {
    throw new MandalaError(`expected secret binding ${at} to carry a secret_id and a revision_id`);
  }
  // Held to what setSecrets would send, so a list read here can be sent back:
  // a row this client would refuse to write is refused on the read instead.
  const env = d.env === undefined || d.env === null ? undefined : d.env;
  const file = d.file === undefined || d.file === null ? undefined : d.file;
  if ((env === undefined) === (file === undefined)) {
    throw new MandalaError(`expected secret binding ${at} to name exactly one of env and file`);
  }
  if (env !== undefined && (typeof env !== 'string' || !SECRET_ENV.test(env))) {
    throw new MandalaError(`expected secret binding ${at} to name an environment variable`);
  }
  if (file !== undefined && (typeof file !== 'string' || !SECRET_FILE.test(file))) {
    throw new MandalaError(`expected secret binding ${at} to name a file`);
  }
  return env !== undefined
    ? { secretId: id, revisionId: rev, env: env as string }
    : { secretId: id, revisionId: rev, file: file as string };
}

export function toSecretBindings(d: Record<string, unknown>): SecretBindings {
  if (!Array.isArray(d.secrets)) throw new MandalaError('expected a list of secret bindings');
  // The token a change sends back to say which list it is changing. Never
  // invented: a 0 this client made up is one the platform never issued.
  if (typeof d.version !== 'number' || !Number.isInteger(d.version) || d.version < 0) {
    throw new MandalaError('expected secret bindings to carry their version');
  }
  return {
    secrets: d.secrets.map((row, i) => toSecretBinding(row, i)),
    version: d.version,
    raw: { ...d },
  };
}

/**
 * The receipt that a computer's bound secrets reached its desktop session.
 *
 * `generation` is the delivering start it is for: a receipt behind
 * {@link Computer.secretsGeneration} is from an earlier start, whose successor
 * did not land.
 */
export type SecretsApplied = {
  generation: number;
  /** RFC 3339: when the values reached the desktop session. */
  appliedAt: string;
  /** Secret id to the revision id that was delivered, for every binding. */
  revisions: Record<string, string>;
};

/** A receipt, or `undefined` when the record carries none or one this client cannot read. */
export function toSecretsApplied(d: unknown): SecretsApplied | undefined {
  if (!isRecord(d)) return undefined;
  const generation = d.generation;
  if (typeof generation !== 'number' || !Number.isInteger(generation) || generation < 0) {
    return undefined;
  }
  if (typeof d.applied_at !== 'string' || !isRecord(d.revisions)) return undefined;
  const revisions: Record<string, string> = Object.create(null);
  for (const [id, rev] of Object.entries(d.revisions)) {
    if (typeof rev !== 'string') return undefined;
    revisions[id] = rev;
  }
  return { generation, appliedAt: d.applied_at, revisions };
}

// --- the secret store -------------------------------------------------------

/**
 * One secret in the account's store: its name, scope and revision. NEVER its
 * value — no route answers one, and this type has nowhere to put it.
 */
export type Secret = {
  /** `csec-` and sixteen hex characters. What a binding names as `secretId`. */
  id: string;
  /** Unique within its scope, ignoring ASCII case. */
  name: string;
  /** The workspace it belongs to, or `null` for one available account-wide. */
  workspaceId: string | null;
  /**
   * `csr-` and twenty-four hex characters. Moves every time the value is
   * replaced; a replace or a delete sends back the one it read, and a stale one
   * is a `ConflictError` that changes nothing.
   */
  revisionId: string;
  createdAt: string;
  /** The last replace, or the create. */
  updatedAt: string;
  /** When it was last delivered to a computer; `null` until it has been. */
  lastUsedAt: string | null;
  raw: Record<string, unknown>;
};

/** One scope's secrets, whether delivery is on, and the store's limits. */
export type SecretList = {
  secrets: Secret[];
  /**
   * Whether a secret can be bound to a computer and delivered into it on this
   * platform. While `false`, secrets can be stored but a binding is refused.
   */
  delivery: boolean;
  limits: {
    /** The longest name, in characters. */
    nameMaxChars: number;
    /** The largest value, in bytes of UTF-8. */
    valueMaxBytes: number;
    /** How many the account may hold at once, across every workspace. Deleting one frees a place. */
    activePerAccount: number;
    /**
     * How many the account may hold counting deleted secrets still kept. A
     * secret nothing uses is removed when it is deleted and frees its place at
     * once; one a computer, credential gateway or egress proxy still uses keeps
     * counting until nothing uses it any more.
     */
    createdPerAccount: number;
  };
  raw: Record<string, unknown>;
};

/**
 * Strict, for the reason {@link toSecretBinding} is: the id and the revision
 * are what the next call sends back, and a replace or delete aimed at an id
 * or revision this client invented is one the platform never issued. A row
 * that does not carry both, exactly, refuses the answer rather than reading
 * as a secret nobody can act on.
 */
export function toSecret(d: unknown, what = 'a secret'): Secret {
  if (!isRecord(d)) throw new MandalaError(`expected ${what} to be an object`);
  const exact = (v: unknown): v is string => typeof v === 'string' && v !== '' && v === v.trim();
  if (!exact(d.id)) throw new MandalaError(`expected ${what} to carry its id`);
  if (typeof d.revision_id !== 'string' || !SECRET_REVISION.test(d.revision_id)) {
    throw new MandalaError(`expected ${what} to carry a revision_id (csr- and 24 hex characters)`);
  }
  if (typeof d.name !== 'string') throw new MandalaError(`expected ${what} to carry its name`);
  if (d.workspace_id !== null && typeof d.workspace_id !== 'string') {
    throw new MandalaError(`expected ${what} to carry workspace_id, a string or null`);
  }
  return {
    id: d.id,
    name: d.name,
    workspaceId: d.workspace_id,
    revisionId: d.revision_id,
    createdAt: str(d.created_at),
    updatedAt: str(d.updated_at),
    lastUsedAt: typeof d.last_used_at === 'string' ? d.last_used_at : null,
    raw: { ...d },
  };
}

export function toSecretList(d: unknown, method: string, path: string): SecretList {
  if (!isRecord(d) || !Array.isArray(d.secrets)) {
    throw new MandalaError(
      `expected a JSON object with a secrets array from ${method} ${path}, got: ${`${JSON.stringify(d)}`.slice(0, 200)}`,
    );
  }
  // A listing that cannot say whether binding works is not one to answer
  // `false` for: that would tell a caller delivery is off when nobody said so.
  if (typeof d.delivery !== 'boolean') {
    throw new MandalaError(`expected ${method} ${path} to say whether delivery is on`);
  }
  const limits = isRecord(d.limits) ? d.limits : {};
  const limit = (key: string): number => {
    const v = count(limits[key]);
    if (v === undefined)
      throw new MandalaError(`expected ${method} ${path} to carry limits.${key}`);
    return v;
  };
  return {
    secrets: d.secrets.map((row, i) => toSecret(row, `secret ${i}`)),
    delivery: d.delivery,
    limits: {
      nameMaxChars: limit('name_max_chars'),
      valueMaxBytes: limit('value_max_bytes'),
      activePerAccount: limit('active_per_account'),
      createdPerAccount: limit('created_per_account'),
    },
    raw: { ...d },
  };
}

// --- input ------------------------------------------------------------------

/**
 * What a `type` answered: how the text was typed.
 *
 * On a Linux or Windows computer: `physical` for plain ASCII typed as US-layout
 * key events, `unicode` for text with no ASCII typed by GTK Unicode composition,
 * `mixed` for both, in request order. On a macOS computer it is always `vnc`.
 * Read as an open set — a word this version does not know is kept as sent. It
 * confirms DISPATCH, not that the application accepted the text: verify the
 * result. `undefined` when the platform did not say (an older one).
 */
export type TypeResult = {
  mechanism: 'physical' | 'unicode' | 'mixed' | 'vnc' | (string & {}) | undefined;
  /**
   * The desktop just after the typing, for a call made with
   * `{ context: true }`. Absent otherwise.
   */
  context?: InputContext;
  raw: Record<string, unknown>;
};

/**
 * The desktop just after an input action, for a call made with
 * `{ context: true }` (platform `?context=1`).
 *
 * `windows` is what {@link Computer.windows} would list by default, read once
 * straight after the action — there is no settle wait, so a window still opening
 * is not in it yet. `focused` is the one of them holding the keyboard, or `null`
 * when none does (focus on the desktop itself included).
 *
 * `dom` is the page on screen when `focused` is Chromium: its URL, title and the
 * interactive elements visible in it, with boxes in screen pixels. It is `null`
 * for any other focused window (Firefox, the default browser, included), and
 * whenever the page could not be read.
 *
 * `windows` is `null`, never `[]`, when the platform could not read them — a
 * Windows guest, a macOS computer (which never reports a context), no desktop
 * session, a guest agent slow to answer — and `error`
 * then says why. `error` can also sit beside `windows`, saying why `dom` is
 * `null`: no window has focus, the focused window is not Chromium, Chromium is
 * not listening, or the page was not read in time. The action itself still
 * happened either way: do not send it again.
 */
export type InputContext = {
  windows: GuestWindow[] | null;
  focused: GuestWindow | null;
  dom: PageContext | null;
  error: string | null;
};

/** The page in the focused Chromium window, after an input action. */
export type PageContext = {
  url: string;
  title: string;
  /**
   * The interactive elements visible in the viewport, in document order: links,
   * buttons, form fields and elements with an interactive role. At most 150.
   */
  elements: PageElement[];
  /** The page had more interactive elements than `elements` holds. */
  truncated: boolean;
};

/**
 * One interactive element, with the visible part of its box in SCREEN pixels —
 * the coordinates {@link Computer.click} takes. Click its centre:
 * `Math.round(x + width / 2)`, `Math.round(y + height / 2)` — a click takes
 * whole pixels only.
 */
export type PageElement = {
  /** The lower-case tag name: `a`, `button`, `input`. */
  tag: string;
  /** Its `role` attribute, or `''`. */
  role: string;
  /** Its accessible label (aria-label, title, placeholder, alt or name), or `''`. */
  name: string;
  /** Its text, or a field's value. A password field's value is never read. */
  text: string;
  /** A link's resolved target. Absent on anything but a link. */
  href?: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

/** Decode `context.dom`, strictly: a page with a field missing is refused. */
export function toPageContext(d: unknown, what: string): PageContext {
  const bad = (field: string): never => {
    throw new MandalaError(`expected context.dom.${field} from ${what}`);
  };
  if (!isRecord(d)) bad('to be an object');
  const p = d as Record<string, unknown>;
  if (typeof p.url !== 'string') bad('url to be a string');
  if (typeof p.title !== 'string') bad('title to be a string');
  if (typeof p.truncated !== 'boolean') bad('truncated to be a boolean');
  if (!Array.isArray(p.elements)) bad('elements to be an array');
  const elements = (p.elements as unknown[]).map((e, i): PageElement => {
    if (!isRecord(e)) return bad(`elements[${i}] to be an object`);
    for (const k of ['tag', 'role', 'name', 'text'] as const) {
      if (typeof e[k] !== 'string') bad(`elements[${i}].${k} to be a string`);
    }
    for (const k of ['x', 'y', 'width', 'height'] as const) {
      if (!Number.isInteger(e[k])) bad(`elements[${i}].${k} to be a whole number`);
    }
    if (e.href !== undefined && typeof e.href !== 'string')
      bad(`elements[${i}].href to be a string`);
    const el: PageElement = {
      tag: e.tag as string,
      role: e.role as string,
      name: e.name as string,
      text: e.text as string,
      x: e.x as number,
      y: e.y as number,
      width: e.width as number,
      height: e.height as number,
    };
    if (typeof e.href === 'string') el.href = e.href;
    return el;
  });
  return {
    url: p.url as string,
    title: p.title as string,
    elements,
    truncated: p.truncated as boolean,
  };
}

/**
 * Decode the context an input answer carries. An answer that carries neither a
 * context nor a reason (a macOS computer) decodes to `windows: null` with an
 * `error` saying so; a malformed one is refused. Called only for a request that
 * asked.
 */
export function toInputContext(d: unknown, what: string): InputContext {
  const r = isRecord(d) ? d : {};
  if (isRecord(r.context)) {
    const c = r.context;
    if (!Array.isArray(c.windows)) {
      throw new MandalaError(`expected context.windows to be an array from ${what}`);
    }
    if (c.focused !== null && !isRecord(c.focused)) {
      throw new MandalaError(`expected context.focused to be a window or null from ${what}`);
    }
    if (r.context_error !== undefined && typeof r.context_error !== 'string') {
      throw new MandalaError(`expected context_error to be a string from ${what}`);
    }
    return {
      windows: toWindowListing(c.windows, what),
      focused: c.focused === null ? null : toGuestWindow(c.focused),
      // Absent from a platform that predates page context, and whenever the
      // focused window is not Chromium.
      dom: c.dom === undefined || c.dom === null ? null : toPageContext(c.dom, what),
      error: typeof r.context_error === 'string' && r.context_error ? r.context_error : null,
    };
  }
  if (typeof r.context_error === 'string' && r.context_error) {
    return { windows: null, focused: null, dom: null, error: r.context_error };
  }
  // A macOS computer carries out the action and answers no context at all. The
  // action has happened, so this is a context that could not be read, not a
  // failure: throwing would invite the caller to send the action again.
  if (
    (r.context === undefined || r.context === null) &&
    (r.context_error === undefined || r.context_error === null || r.context_error === '')
  ) {
    return {
      windows: null,
      focused: null,
      dom: null,
      error: 'the answer carried no context; a macOS computer does not report one',
    };
  }
  throw new MandalaError(
    `expected context to be an object or context_error to be a string from ${what}`,
  );
}

/** What one completed action of a batch answered. */
export type InputBatchActionResult = {
  ok: boolean;
  /**
   * On a completed `type`: how it was typed, as {@link TypeResult.mechanism}. On
   * a macOS computer every completed action carries it, always `vnc`, so its
   * presence does not mark a `type` there.
   */
  mechanism?: 'physical' | 'unicode' | 'mixed' | 'vnc' | (string & {});
  /**
   * On a passed `wait_for` check: how long it waited, in milliseconds. A failed
   * check is not in `results`, so its wait is not reported. On a macOS computer,
   * which has no `wait_for`, a completed `wait` carries it instead.
   */
  waitedMs?: number;
  raw: Record<string, unknown>;
};

/**
 * What {@link Computer.inputBatch} answers: the actions it carried out, in
 * order, one result each.
 *
 * A returned result is a batch that completed — `ok` is `true` and
 * `completed` is every action sent. One that stopped part-way is raised as
 * {@link InputBatchError}, carrying this same shape with `ok: false`,
 * `failedIndex` and `error`.
 */
export type InputBatchResult = {
  ok: boolean;
  /** How many actions completed, from the first. Not a rollback guarantee. */
  completed: number;
  /** One per completed action. */
  results: InputBatchActionResult[];
  /**
   * Zero-based index of the action that failed, on a batch that stopped.
   * That action may have partly applied.
   */
  failedIndex?: number;
  /** Why the batch stopped, on a batch that did. */
  error?: string;
  /** The desktop after the batch, for a call made with `{ context: true }`. */
  context?: InputContext;
  /**
   * The screen after the batch, for a call made with `screenshot` (OPL-7059):
   * a fresh capture taken `settleMs` after the last action, on a batch that
   * completed and on one that stopped part-way. `suspended` is always false.
   */
  screenshot?: ScreenshotInfo;
  /**
   * Why that picture could not be taken, in its place. The batch itself is
   * unaffected: its other fields still say what ran.
   */
  screenshotError?: string;
  raw: Record<string, unknown>;
};

/**
 * Decode a batch answer, refusing rather than guessing: `ok`, `completed` and
 * `results` are required, `completed` must count `results`, and a stopped
 * batch must say where. `context` is decoded only when `asked`.
 */
export function toInputBatchResult(d: unknown, what: string, asked = false): InputBatchResult {
  const refuse = (field: string, expected: string): never => {
    throw new MandalaError(
      `expected an input batch result from ${what}: ${field} must be ${expected}`,
    );
  };
  if (!isRecord(d)) return refuse('the response', 'an object');
  if (typeof d.ok !== 'boolean') refuse('ok', 'a boolean');
  const completed = d.completed;
  if (typeof completed !== 'number' || !Number.isSafeInteger(completed) || completed < 0)
    refuse('completed', 'a nonnegative whole number');
  if (!Array.isArray(d.results)) refuse('results', 'an array');
  const rows = d.results as unknown[];
  if (rows.length !== completed)
    refuse('results', `one result per completed action (${completed})`);
  const results = rows.map((row, i): InputBatchActionResult => {
    if (!isRecord(row) || typeof row.ok !== 'boolean') refuse(`results[${i}].ok`, 'a boolean');
    const r = row as Record<string, unknown>;
    if (r.mechanism !== undefined && typeof r.mechanism !== 'string')
      refuse(`results[${i}].mechanism`, 'a string when present');
    if (
      r.waited_ms !== undefined &&
      (typeof r.waited_ms !== 'number' || !Number.isSafeInteger(r.waited_ms) || r.waited_ms < 0)
    )
      refuse(`results[${i}].waited_ms`, 'a nonnegative whole number when present');
    const out: InputBatchActionResult = { ok: r.ok as boolean, raw: { ...r } };
    if (typeof r.mechanism === 'string' && r.mechanism) out.mechanism = r.mechanism;
    if (typeof r.waited_ms === 'number') out.waitedMs = r.waited_ms;
    return out;
  });
  const result: InputBatchResult = {
    ok: d.ok as boolean,
    completed: completed as number,
    results,
    raw: { ...d },
  };
  if (d.failed_index !== undefined) {
    const at = d.failed_index;
    if (typeof at !== 'number' || !Number.isSafeInteger(at) || at < 0)
      refuse('failed_index', 'a nonnegative whole number when present');
    result.failedIndex = at as number;
  }
  if (d.error !== undefined) {
    if (typeof d.error !== 'string') refuse('error', 'a string when present');
    if (d.error) result.error = d.error as string;
  }
  if (!result.ok && result.failedIndex === undefined)
    refuse('failed_index', 'present on a batch that stopped');
  if (asked && result.ok) result.context = toInputContext(d, what);
  // Never fatal: the actions have already run, and a picture that cannot be
  // read must not cost the caller the batch's own result (completed,
  // failedIndex), least of all on a batch that stopped part-way.
  if (typeof d.screenshot_error === 'string') result.screenshotError = d.screenshot_error;
  if (d.screenshot !== undefined && d.screenshot !== null) {
    const shot = toBatchScreenshot(d.screenshot);
    if (shot) result.screenshot = shot;
    else result.screenshotError ??= 'the screenshot in the answer could not be read';
  }
  return result;
}

/**
 * The picture in a batch answer: media type, base64 bytes, and the capture it
 * was cut from. Undefined for one that cannot be read.
 */
function toBatchScreenshot(v: unknown): ScreenshotInfo | undefined {
  if (!isRecord(v)) return undefined;
  if (typeof v.media_type !== 'string' || !v.media_type.toLowerCase().startsWith('image/'))
    return undefined;
  if (typeof v.data !== 'string') return undefined;
  const bytes = base64Bytes(v.data);
  if (bytes === undefined) return undefined;
  const info: ScreenshotInfo = {
    bytes: bytes as Uint8Array,
    contentType: v.media_type as string,
    suspended: false,
  };
  // Both or neither, as screenshotWithInfo reads the same two headers.
  const size =
    typeof v.capture_size === 'string'
      ? /^([1-9]\d{0,8})x([1-9]\d{0,8})$/.exec(v.capture_size)
      : null;
  if (typeof v.capture === 'string' && /^[0-9a-f]{16}$/.test(v.capture) && size) {
    info.capture = v.capture;
    info.captureSize = { width: Number(size[1]), height: Number(size[2]) };
  }
  return info;
}

export function toTypeResult(d: unknown): TypeResult {
  const r = isRecord(d) ? d : {};
  return {
    mechanism: typeof r.mechanism === 'string' && r.mechanism ? r.mechanism : undefined,
    raw: { ...r },
  };
}

// --- guest directories ------------------------------------------------------

/** One name in a guest directory. */
export type GuestDirectoryEntry = {
  /** The exact filename. Preserve its Unicode, spaces and punctuation when building a path. */
  name: string;
  /**
   * `file`, `directory`, `symlink`, `special` or `unavailable`. Kept as sent,
   * so a word this version does not know is not mistaken for one it does.
   */
  type: 'file' | 'directory' | 'symlink' | 'special' | 'unavailable' | (string & {});
  /** A regular file's size, when known. Absent for every other type. */
  sizeBytes?: number;
};

/**
 * A bounded directory listing.
 *
 * NOT A PAGE. A large directory comes back {@link truncated}: an unordered
 * subset with no continuation, so narrow the path instead. Names that cannot
 * cross this API (control characters, non-UTF-8) are left out and counted in
 * {@link skipped}.
 */
export type GuestDirectory = {
  path: string;
  entries: GuestDirectoryEntry[];
  /** The directory exceeded the bounded listing, and {@link entries} is a partial sample. */
  truncated: boolean;
  /** Names omitted because this file API cannot carry them. */
  skipped: number;
  raw: Record<string, unknown>;
};

/**
 * Strict about the two things a caller acts on: every entry's name, which the
 * next call builds a path from, and `truncated`, which says whether an absent
 * name means absent. A listing that cannot say it is complete is refused rather
 * than read as complete.
 */
export function toGuestDirectory(d: unknown, method: string, path: string): GuestDirectory {
  const where = `${method} ${path}`;
  if (!isRecord(d) || !Array.isArray(d.entries)) {
    throw new MandalaError(`expected a directory listing with an entries array from ${where}`);
  }
  if (typeof d.truncated !== 'boolean') {
    throw new MandalaError(`expected ${where} to say whether the listing was truncated`);
  }
  const skipped = count(d.skipped);
  if (skipped === undefined) throw new MandalaError(`expected ${where} to count skipped names`);
  const entries = d.entries.map((e, i): GuestDirectoryEntry => {
    if (!isRecord(e) || typeof e.name !== 'string' || !e.name || typeof e.type !== 'string') {
      throw new MandalaError(
        `expected directory entry ${i} from ${where} to carry a name and a type`,
      );
    }
    const size = count(e.size_bytes);
    return size === undefined
      ? { name: e.name, type: e.type }
      : { name: e.name, type: e.type, sizeBytes: size };
  });
  return { path: str(d.path), entries, truncated: d.truncated, skipped, raw: { ...d } };
}

// --- activities ---------------------------------------------------------------

/**
 * One retained, safe summary of a request sent through the computer API.
 *
 * Metadata only: no command, output, input text or error prose is kept. The
 * enumerated fields are kept as sent — read them as open sets.
 */
export type Activity = {
  activityId: string;
  accountId: string;
  computerId: string;
  workspaceId: string | null;
  /**
   * `api` (an API key), `session-api` (the signed-in dashboard) or
   * `managed-agent` (an agent run: its summary row, and a row for each input or
   * shell command it sent to the desktop).
   */
  channel: string;
  /** `input`, `exec`, `window`, `clipboard` or `agent` (a managed-agent run's summary row). Open set. */
  route: string;
  /** What was asked for — `click`, `type`, `exec`, `background-exec`, `agent` and so on. */
  action: string;
  /** `pending`, `acknowledged`, `exited`, `accepted`, `refused` or `unknown`. */
  state: string;
  receivedAt: string;
  observedAt: string;
  /** Moves when the row changes, including a late result link. */
  revision?: number;
  hasResults?: boolean;
  dispatchedAt?: string;
  elapsedMs?: number;
  /** Why a refused or unknown row is so, as a word — `transport`, `wait-ended` and so on. */
  reason?: string;
  httpStatus?: number;
  exitCode?: number;
  executionId?: string;
  /**
   * On a managed-agent run's summary: whether the run spent the account's AI
   * credits (`true`) or ran on its caller's own model key (`false`).
   */
  funded?: boolean;
  /**
   * On a managed-agent run's summary: what it charged the account's AI
   * credits, in USD. Zero for a run on its caller's own key, whose model bill
   * is that provider's.
   */
  costUsd?: number;
  raw: Record<string, unknown>;
};

/** How complete the history is. */
export type ActivityHealth = {
  recordingStartedAt: string;
  earliestRetainedAt: string | null;
  countTruncated: boolean;
  ageTruncated: boolean;
  /** `available` or `degraded`. */
  capture: string;
  /** `best-effort`: capture is never promised complete. */
  completeness: string;
  gapAt: string | null;
  recoveredAt: string | null;
};

/** One page of activity history, newest first, or one page of the change journal. */
export type ActivityPage = {
  items: Activity[];
  /** Pass as `cursor` for the next, older page; `null` at the end. */
  nextCursor: string | null;
  /** Pass as `cursor` with `changes: true` to read inserts and final updates since this page. */
  changesCursor: string;
  /** The change cursor could not be honoured: refresh history rather than trusting a replay. */
  gap: boolean;
  /**
   * How complete the history is. Absent when the platform did not say (no
   * `health`, or `null`): that is no claim either way, never an untruncated
   * history.
   */
  health?: ActivityHealth;
  raw: Record<string, unknown>;
};

/**
 * One retained object linked to an activity: a retained result, or an
 * artifact the caller selected.
 *
 * The {@link kind} says which reader takes the {@link id}: a
 * `background-output` or `synchronous-output` item is a `res_` id that
 * {@link Computer.result} reads, and an `artifact` item is an `art_` id that
 * {@link Computer.artifact} reads. Passing an `art_` id to the result reader
 * is a 404. The per-kind details of an available item (stream byte counts and
 * truncation flags, the exit observation, an artifact's `bytes`) are in
 * {@link raw}.
 */
export type ActivityResultItem = {
  /** `res_` and 32 hex characters for an output, `art_` and 32 for an artifact. */
  id: string;
  /** `background-output`, `synchronous-output` or `artifact`. Open: the platform may add a kind. */
  kind: string;
  /** `background_execution_output`, `synchronous_exec_response` or `caller_selected_artifact`. */
  association: string;
  /** `available` or `unavailable`. */
  availability: string;
  /** When an available item was captured, RFC 3339. Absent on an unavailable one. */
  capturedAt?: string;
  /** When an available item expires, RFC 3339. Absent on an unavailable one. */
  expiresAt?: string;
  raw: Record<string, unknown>;
};

/** The newest retained result versions of one activity. */
export type ActivityResults = {
  activityId: string;
  revision: number;
  /** More versions exist than are listed. */
  more: boolean;
  items: ActivityResultItem[];
  raw: Record<string, unknown>;
};

const nullableStamp = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const optionalCount = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

/**
 * A flag a page is read by: true or false as {@link wire} reads them, and a
 * refusal for anything else, absent and `null` included. `more` read as false
 * hides result versions that exist, and a truncation flag read as false
 * reports a history as whole when it is not, so an answer that cannot say
 * plainly is refused rather than read as the reassuring half. The Python SDK
 * accepts and refuses exactly the same values (OPL-5979).
 */
const pageFlag = (d: Record<string, unknown>, key: string, where: string): boolean => {
  const said = wire(d[key]);
  if (said === WIRE.TRUE) return true;
  if (said === WIRE.FALSE) return false;
  throw new MandalaError(`expected ${where} to carry ${key} as a boolean`);
};

/**
 * An optional flag on a row: `undefined` when absent or `null`, and a refusal
 * when present as anything {@link wire} cannot read, rather than reading it as
 * not said (OPL-5979).
 */
const rowFlag = (d: Record<string, unknown>, key: string, what: string): boolean | undefined => {
  const said = wire(d[key]);
  if (said === WIRE.MALFORMED) throw new MandalaError(`expected ${key} on ${what} to be a boolean`);
  return said === WIRE.TRUE ? true : said === WIRE.FALSE ? false : undefined;
};

/**
 * `undefined` for a page that says nothing about its health (absent or
 * `null`), and a refusal for one that says something unreadable: a `health`
 * that is not an object, or a truncation flag that is not a boolean. A history
 * read as untruncated when it was is the misreading that matters (OPL-5979).
 */
function toActivityHealth(v: unknown, where: string): ActivityHealth | undefined {
  if (v === undefined || v === null) return undefined;
  const at = `the health from ${where}`;
  if (!isRecord(v)) throw new MandalaError(`expected ${at} to be an object`);
  return {
    recordingStartedAt: str(v.recording_started_at),
    earliestRetainedAt: nullableStamp(v.earliest_retained_at),
    countTruncated: pageFlag(v, 'count_truncated', at),
    ageTruncated: pageFlag(v, 'age_truncated', at),
    capture: str(v.capture),
    completeness: str(v.completeness),
    gapAt: nullableStamp(v.gap_at),
    recoveredAt: nullableStamp(v.recovered_at),
  };
}

export function toActivity(d: unknown, what = 'an activity'): Activity {
  if (!isRecord(d) || typeof d.activity_id !== 'string' || !d.activity_id) {
    throw new MandalaError(`expected ${what} to carry its activity_id`);
  }
  const out: Activity = {
    activityId: d.activity_id,
    accountId: str(d.account_id),
    computerId: str(d.computer_id),
    workspaceId: typeof d.workspace_id === 'string' ? d.workspace_id : null,
    channel: str(d.channel),
    route: str(d.route),
    action: str(d.action),
    state: str(d.state),
    receivedAt: str(d.received_at),
    observedAt: str(d.observed_at),
    raw: { ...d },
  };
  const revision = optionalCount(d.revision);
  if (revision !== undefined) out.revision = revision;
  const hasResults = rowFlag(d, 'has_results', what);
  if (hasResults !== undefined) out.hasResults = hasResults;
  if (typeof d.dispatched_at === 'string') out.dispatchedAt = d.dispatched_at;
  const elapsed = optionalCount(d.elapsed_ms);
  if (elapsed !== undefined) out.elapsedMs = elapsed;
  if (typeof d.reason === 'string') out.reason = d.reason;
  const http = optionalCount(d.http_status);
  if (http !== undefined) out.httpStatus = http;
  const exit = optionalCount(d.exit_code);
  if (exit !== undefined) out.exitCode = exit;
  if (typeof d.execution_id === 'string') out.executionId = d.execution_id;
  if (typeof d.funded === 'boolean') out.funded = d.funded;
  // A charge is a finite, nonnegative number or it is not reported: the same
  // rule the agent's own cost fields follow.
  if (typeof d.cost_usd === 'number' && Number.isFinite(d.cost_usd) && d.cost_usd >= 0)
    out.costUsd = d.cost_usd;
  return out;
}

/**
 * A page, strict about what paging depends on: the rows, the cursors and the
 * gap flag. A page that cannot say whether it has a gap is refused rather than
 * read as one without, and so is a `health` it sent that cannot be read.
 */
export function toActivityPage(d: unknown, method: string, path: string): ActivityPage {
  const where = `${method} ${path}`;
  if (!isRecord(d) || !Array.isArray(d.items)) {
    throw new MandalaError(`expected an activity page with an items array from ${where}`);
  }
  if (typeof d.gap !== 'boolean')
    throw new MandalaError(`expected ${where} to say whether there is a gap`);
  if (d.next_cursor !== null && typeof d.next_cursor !== 'string') {
    throw new MandalaError(`expected ${where} to carry next_cursor, a string or null`);
  }
  if (typeof d.changes_cursor !== 'string') {
    throw new MandalaError(`expected ${where} to carry a changes_cursor`);
  }
  const page: ActivityPage = {
    items: d.items.map((row, i) => toActivity(row, `activity ${i} from ${where}`)),
    nextCursor: d.next_cursor,
    changesCursor: d.changes_cursor,
    gap: d.gap,
    raw: { ...d },
  };
  const health = toActivityHealth(d.health, where);
  if (health !== undefined) page.health = health;
  return page;
}

/**
 * Refuses an answer without its item list, an item that is not an object or
 * has no `id`, and a `more` that is not a boolean, which read as false would
 * hide result versions that exist (OPL-5979).
 */
export function toActivityResults(d: unknown, method: string, path: string): ActivityResults {
  const where = `${method} ${path}`;
  if (!isRecord(d) || !Array.isArray(d.items)) {
    throw new MandalaError(`expected activity results with an items array from ${where}`);
  }
  return {
    activityId: str(d.activity_id),
    revision: num(d.revision),
    more: pageFlag(d, 'more', where),
    items: d.items.map((row, i) => {
      if (!isRecord(row) || typeof row.id !== 'string' || !row.id) {
        throw new MandalaError(`expected result ${i} from ${where} to carry its id`);
      }
      const item: ActivityResultItem = {
        id: row.id,
        kind: str(row.kind),
        association: str(row.association),
        availability: str(row.availability),
        raw: { ...row },
      };
      if (typeof row.captured_at === 'string' && row.captured_at) item.capturedAt = row.captured_at;
      if (typeof row.expires_at === 'string' && row.expires_at) item.expiresAt = row.expires_at;
      return item;
    }),
    raw: { ...d },
  };
}

// --- platform signals -----------------------------------------------------------

/**
 * One daemon observation: a process exit, a start, a stop, a suspend, an idle.
 *
 * Ephemeral — not durable history, not complete coverage and not proof a task
 * succeeded. Never join executions by pid: use `data.execution_id` when present.
 */
export type PlatformSignal = {
  seq: number;
  /** The checkpoint after this event. */
  cursor: string;
  at: string;
  computer: string;
  /** `process.exited`, `computer.started`, `computer.stopped`, `computer.suspended` or `computer.idle`. Kept as sent. */
  type: string;
  data: Record<string, unknown>;
  raw: Record<string, unknown>;
};

/** A reset: events happened that can no longer be replayed. */
export type PlatformSignalGap = {
  cursor: string;
  at: string;
  /** The oldest cursor still replayable, when the platform said. */
  oldestCursor?: string;
  detail: string;
};

/** One page of signals: a baseline, a replay, or a gap with a new head. */
export type SignalPage = {
  computer: string;
  /** Where this page started — the current head on a baseline or a reset. */
  from: string;
  /** Pass as `since` for the next page. Advances past filtered rows too. */
  cursor: string;
  events: PlatformSignal[];
  /** Another eligible event is owed: read again with {@link cursor}. */
  more: boolean;
  /** A first read: it starts at the current head and replays nothing. */
  baseline: boolean;
  /** Present when the cursor could not be honoured. Anything you were waiting on may already have happened. */
  gap?: PlatformSignalGap;
  /** The event types this computer's host emits. */
  supported: string[];
  /** `ephemeral`. */
  retention: string;
  raw: Record<string, unknown>;
};

/**
 * Strict about the cursor and the gap, which are what a replay loop runs on: a
 * page whose next cursor is missing cannot be continued, and one that cannot say
 * whether it is a baseline or has more would read as "nothing happened".
 */
export function toSignalPage(d: unknown, method: string, path: string): SignalPage {
  const where = `${method} ${path}`;
  if (!isRecord(d) || !Array.isArray(d.events)) {
    throw new MandalaError(`expected a signal page with an events array from ${where}`);
  }
  if (typeof d.cursor !== 'string' || !d.cursor) {
    throw new MandalaError(`expected ${where} to carry the next cursor`);
  }
  if (typeof d.more !== 'boolean' || typeof d.baseline !== 'boolean') {
    throw new MandalaError(
      `expected ${where} to say whether there is more and whether it is a baseline`,
    );
  }
  const events = d.events.map((e, i): PlatformSignal => {
    if (!isRecord(e) || typeof e.cursor !== 'string' || typeof e.type !== 'string') {
      throw new MandalaError(`expected signal ${i} from ${where} to carry a cursor and a type`);
    }
    return {
      seq: num(e.seq),
      cursor: e.cursor,
      at: str(e.at),
      computer: str(e.computer),
      type: e.type,
      data: isRecord(e.data) ? { ...e.data } : {},
      raw: { ...e },
    };
  });
  const page: SignalPage = {
    computer: str(d.computer),
    from: str(d.from),
    cursor: d.cursor,
    events,
    more: d.more,
    baseline: d.baseline,
    supported: Array.isArray(d.supported)
      ? d.supported.filter((t): t is string => typeof t === 'string')
      : [],
    retention: str(d.retention),
    raw: { ...d },
  };
  if (d.gap !== undefined && d.gap !== null) {
    if (!isRecord(d.gap)) throw new MandalaError(`expected ${where}'s gap to be an object`);
    const data = isRecord(d.gap.data) ? d.gap.data : {};
    page.gap = {
      cursor: str(d.gap.cursor),
      at: str(d.gap.at),
      ...(typeof data.oldest_cursor === 'string' ? { oldestCursor: data.oldest_cursor } : {}),
      detail: str(data.detail),
    };
  }
  return page;
}

// --- API keys and whoami ------------------------------------------------------

/**
 * One API key, as the platform lists it: never the key itself.
 *
 * The raw key is on {@link ApiKeyCreated} and nowhere else, answered once by
 * the mint. {@link prefix} is what the Credentials page shows beside it, for
 * telling keys apart, and cannot be used to authenticate.
 */
export type ApiKey = {
  /** `key-` and twelve hex characters. What {@link ApiKeys.revoke} takes. */
  id: string;
  /** The label it was minted with; `null` when it has none. */
  name: string | null;
  /** The first characters of the key and an ellipsis, for display only. `oauth` for a Connected app's key. */
  prefix: string;
  createdAt: string;
  /** When it last authenticated a request; `null` until it has. */
  lastUsedAt: string | null;
  /** The workspace it is confined to, or `null` for one that acts on the whole account. */
  workspaceId: string | null;
  workspaceName: string | null;
  /**
   * Whether it may list, mint and revoke keys. Only a dashboard session turns
   * this on, and a key minted over the API never has it.
   */
  manageKeys: boolean;
  /**
   * The id of the key that minted this one over the API, or `null` for a key
   * made in a signed-in dashboard session. Kept after that key is revoked:
   * the plain keys a key minted keep working when it is revoked, so this is
   * how to find them and revoke them too.
   */
  mintedByKeyId: string | null;
  /** When it stops working (RFC 3339), or `null` for a key that does not expire. */
  expiresAt: string | null;
  /**
   * The computers it is limited to, or `null` for a key that reaches every
   * computer in its scope.
   */
  computerIds: string[] | null;
  raw: Record<string, unknown>;
};

/** {@link ApiKey} with the one thing only the mint answers. */
export type ApiKeyCreated = ApiKey & {
  /**
   * The key: `com_` and 48 hex characters. SHOWN HERE AND NEVER AGAIN — store
   * it now. Named `key` because `raw` is the wire object on every type here.
   */
  key: string;
};

/** A webhook subscription made through a key, as its revoke lists it. */
export type ApiKeyRevokedWebhook = {
  /** The subscription, as {@link Webhooks.list} lists it. */
  id: string;
  /** Where it delivers. */
  url: string;
  /** Whether it is on. The revoke does not change it. */
  enabled: boolean;
};

/** A public URL made or changed through a key, as its revoke lists it. */
export type ApiKeyRevokedPublicUrl = {
  /** The public URL, as {@link PublicUrls.list} lists it. */
  id: string;
  /** The computer it opens. */
  computerId: string;
  /** The address it answers on. */
  url: string;
  /** The port on the computer it leads to. */
  port: number;
  /** Who may open it. The revoke does not change it. */
  access: PublicUrlAccess;
};

/** What revoking an API key answers. */
export type ApiKeyRevoked = {
  /**
   * The webhook subscriptions on this account made, or turned back on, through
   * the revoked key, oldest first; for a workspace-scoped key, only those in its
   * workspace. THE REVOKE LEAVES THEM SENDING: disable or delete any you no
   * longer want with `webhooks.update()` or `webhooks.delete()`. Empty when
   * there are none, and from a platform that does not list them.
   */
  webhooks: ApiKeyRevokedWebhook[];
  /**
   * The public URLs on this account made through the revoked key, or that it
   * last made public or moved to another port, oldest first; for a
   * workspace-scoped key, only those in its workspace. THE REVOKE LEAVES THEM AS
   * THEY ARE: make private or delete any you no longer want with
   * `client.publicUrls.update(computerId, id, { access: 'private' })` or
   * `client.publicUrls.delete(computerId, id)`. Empty when there are none, and
   * from a platform that does not list them.
   */
  publicUrls: ApiKeyRevokedPublicUrl[];
  raw: Record<string, unknown>;
};

/**
 * The answer to a revoke. The key is revoked by the time this runs, so a list
 * this client cannot read is refused with that said, rather than read as
 * empty: an empty list tells a key-rotation script there is nothing left to
 * re-own or delete.
 */
export function toApiKeyRevoked(d: unknown, keyId: string): ApiKeyRevoked {
  const body = isRecord(d) ? d : {};
  return {
    webhooks: revokedWebhooks(body.webhooks, keyId),
    publicUrls: revokedPublicUrls(body.public_urls, keyId),
    raw: { ...body },
  };
}

function revokedWebhooks(rows: unknown, keyId: string): ApiKeyRevokedWebhook[] {
  const unreadable = (why: string): never => {
    throw new MandalaError(
      `${keyId} was revoked, but the webhooks made through it could not be read from the answer ` +
        `(${why}): list them with webhooks.list()`,
    );
  };
  if (rows === undefined || rows === null) return [];
  if (!Array.isArray(rows)) return unreadable('webhooks is not a list');
  return rows.map((row, i): ApiKeyRevokedWebhook => {
    if (!isRecord(row) || typeof row.id !== 'string' || !row.id) {
      return unreadable(`webhook ${i} has no id`);
    }
    const enabled = wire(row.enabled);
    if (enabled !== WIRE.TRUE && enabled !== WIRE.FALSE) {
      return unreadable(`webhook ${i} does not say whether it is enabled`);
    }
    return { id: row.id, url: str(row.url), enabled: enabled === WIRE.TRUE };
  });
}

function revokedPublicUrls(rows: unknown, keyId: string): ApiKeyRevokedPublicUrl[] {
  const unreadable = (why: string): never => {
    throw new MandalaError(
      `${keyId} was revoked, but the public URLs made through it could not be read from the ` +
        `answer (${why}): list each computer's with publicUrls.list(computerId)`,
    );
  };
  if (rows === undefined || rows === null) return [];
  if (!Array.isArray(rows)) return unreadable('public_urls is not a list');
  return rows.map((row, i): ApiKeyRevokedPublicUrl => {
    if (!isRecord(row) || typeof row.id !== 'string' || !row.id) {
      return unreadable(`public URL ${i} has no id`);
    }
    const { id, computer_id: computerId, url, port, access } = row;
    if (typeof computerId !== 'string' || !computerId) {
      return unreadable(`public URL ${i} has no computer_id`);
    }
    if (typeof url !== 'string' || !url) return unreadable(`public URL ${i} has no url`);
    if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
      return unreadable(`public URL ${i} has no port from 1 to 65535`);
    }
    if (access !== 'public' && access !== 'private') {
      return unreadable(`public URL ${i} does not say whether it is public or private`);
    }
    return { id, computerId, url, port, access };
  });
}

const nullableText = (v: unknown, what: string): string | null => {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string') throw new MandalaError(`expected ${what} to be a string or null`);
  return v;
};

/**
 * A key's computer limit. Strict, as `manage_keys` is: it narrows what the key
 * can reach, and a limit this client cannot read is not one to report as none.
 */
const keyComputers = (v: unknown, what: string): string[] | null => {
  if (v === null || v === undefined) return null;
  if (!Array.isArray(v) || !v.every((id) => typeof id === 'string')) {
    throw new MandalaError(`expected ${what}'s computer_ids to be a list of computer ids or null`);
  }
  return [...v];
};

/**
 * Strict on the two fields a caller acts on: the id is what a revoke sends
 * back, and `manage_keys` is a permission — a key this client cannot say
 * whether it holds is not one to report as holding none.
 */
export function toApiKey(d: unknown, what = 'an API key'): ApiKey {
  if (!isRecord(d)) throw new MandalaError(`expected ${what} to be an object`);
  if (typeof d.id !== 'string' || !d.id || d.id !== d.id.trim()) {
    throw new MandalaError(`expected ${what} to carry its id`);
  }
  if (typeof d.manage_keys !== 'boolean') {
    throw new MandalaError(`expected ${what} to say whether it manages keys (manage_keys)`);
  }
  return {
    id: d.id,
    name: nullableText(d.name, `${what}'s name`),
    prefix: str(d.prefix),
    createdAt: str(d.created_at),
    lastUsedAt: stamp(d.last_used_at) ?? null,
    workspaceId: nullableText(d.workspace_id, `${what}'s workspace_id`),
    workspaceName: nullableText(d.workspace_name, `${what}'s workspace_name`),
    manageKeys: d.manage_keys,
    mintedByKeyId: nullableText(d.minted_by_key_id, `${what}'s minted_by_key_id`),
    expiresAt: nullableText(d.expires_at, `${what}'s expires_at`),
    computerIds: keyComputers(d.computer_ids, what),
    raw: { ...d },
  };
}

/**
 * The mint's answer, refused when the key is not in it — for the reason
 * {@link toWebhookCreated} refuses a subscription without its secret: shown
 * once, so an answer without it is a key nobody can ever use, reported as made.
 */
export function toApiKeyCreated(d: unknown, method: string, path: string): ApiKeyCreated {
  const key = toApiKey(d, `the API key from ${method} ${path}`);
  const secret = (d as Record<string, unknown>).raw;
  if (typeof secret !== 'string' || !secret.startsWith('com_')) {
    throw new MandalaError(
      `expected the new key from ${method} ${path}: the platform answers it once, and it is not here`,
    );
  }
  return { ...key, key: secret };
}

/** The role a credential acts with. An open set: show one this client does not know rather than refuse it. */
export type Role = 'owner' | 'member' | 'viewer' | (string & {});

/** Who a credential is: {@link Account.whoami}. */
export type Whoami = {
  /**
   * The person the key was issued to. For a key confined to a workspace,
   * `email` and `name` are `null`: such a key is not told who the account's
   * people are.
   */
  user: { id: string; email: string | null; name: string | null };
  /**
   * The account it acts on. `status` is `active` or `suspended`; a suspended
   * account can still ask this. For a key confined to a workspace, `name` and
   * `plan` are `null`; such a key reads the plan with `client.account.read()`.
   */
  account: { id: string; name: string | null; plan: string | null; status: string };
  /** The role it acts with, as it is NOW — not as it was when the key was minted. */
  role: Role;
  /** The workspace it is confined to, or `null` for a key that acts on the whole account. */
  workspace: { id: string; name: string; createdAt: string } | null;
  /**
   * The key itself. `null` is possible but not expected. On a Connected app's
   * access token this is the app's hidden key: `prefix` is `oauth`, and `name`
   * is `Connected app: <client_name>`, up to 100 characters.
   */
  key: ApiKey | null;
  raw: Record<string, unknown>;
};

export function toWhoami(d: unknown, method: string, path: string): Whoami {
  const where = `${method} ${path}`;
  if (!isRecord(d) || !isRecord(d.user) || !isRecord(d.account)) {
    throw new MandalaError(`expected a user and an account from ${where}`);
  }
  const { user, account } = d;
  if (typeof user.id !== 'string' || !user.id) {
    throw new MandalaError(`expected the user from ${where} to carry its id`);
  }
  if (typeof account.id !== 'string' || !account.id) {
    throw new MandalaError(`expected the account from ${where} to carry its id`);
  }
  if (typeof d.role !== 'string' || !d.role) {
    throw new MandalaError(`expected ${where} to name the role`);
  }
  let workspace: Whoami['workspace'] = null;
  if (d.workspace !== null && d.workspace !== undefined) {
    const ws = d.workspace;
    if (!isRecord(ws) || typeof ws.id !== 'string' || !ws.id) {
      throw new MandalaError(`expected the workspace from ${where} to be null or carry its id`);
    }
    workspace = { id: ws.id, name: str(ws.name), createdAt: str(ws.created_at) };
  }
  return {
    user: {
      id: user.id,
      email: nullableText(user.email, "the user's email"),
      name: nullableText(user.name, "the user's name"),
    },
    account: {
      id: account.id,
      name: nullableText(account.name, "the account's name"),
      plan: nullableText(account.plan, "the account's plan"),
      status: str(account.status),
    },
    role: d.role,
    workspace,
    key: d.key === null || d.key === undefined ? null : toApiKey(d.key, `the key from ${where}`),
    raw: { ...d },
  };
}

// --- workspaces ----------------------------------------------------------------

/**
 * One of the account's workspaces (platform OPL-5057). A workspace partitions
 * the account's computers: a key confined to one reaches its computers only,
 * and a computer's `workspaceId` names the workspace it is in.
 */
export type Workspace = {
  /** `wsp-` and twelve hex characters. */
  id: string;
  /** Unique within the account. */
  name: string;
  createdAt: string;
  raw: Record<string, unknown>;
};

/**
 * What deleting a workspace answers (platform OPL-5473): how many API keys were
 * confined to it and were revoked with it, whoever held them. Only an empty
 * workspace is deleted, so there is no answer for one that holds computers or
 * active secrets.
 */
export type WorkspaceDeleted = {
  /** The API keys confined to the workspace, revoked in the same step. */
  revokedKeys: number;
  raw: Record<string, unknown>;
};

/**
 * An accepted member of the account, since workspaces do not divide people.
 * `role` is their account role in every workspace. The roster includes members
 * waiting for a plan seat and members restricted from signing in; presence
 * alone does not mean they can act on the account.
 */
export type WorkspaceMember = {
  /** `usr-` and sixteen hex characters. */
  userId: string;
  /** The address they sign in with. */
  email: string;
  /** Their display name, or `null` when they have not set one. */
  name: string | null;
  role: Role;
  /** When they joined the account. */
  acceptedAt: string;
  /** A global sign-in restriction; independent of `seatSuspended`. */
  suspended: boolean;
  /**
   * `true` while they are waiting for a plan seat and cannot act on the
   * account. Independent of the global sign-in restriction in `suspended`.
   * `undefined` when an older server omits the field: the seat state is unknown.
   */
  seatSuspended?: boolean;
  raw: Record<string, unknown>;
};

/** Strict on the id, which is what a later read or a key's scope names. */
export function toWorkspace(d: unknown, what = 'a workspace'): Workspace {
  if (!isRecord(d) || typeof d.id !== 'string' || !d.id) {
    throw new MandalaError(`expected ${what} to carry its id`);
  }
  return { id: d.id, name: str(d.name), createdAt: str(d.created_at), raw: { ...d } };
}

/**
 * Strict: a delete that cannot say how many keys it revoked is not one to
 * report as having revoked none.
 */
export function toWorkspaceDeleted(d: unknown, what = 'a workspace deletion'): WorkspaceDeleted {
  if (!isRecord(d) || d.ok !== true) {
    throw new MandalaError(`expected ${what} to answer ok: true`);
  }
  const n = d.revoked_keys;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) {
    throw new MandalaError(`expected ${what} to say how many API keys it revoked`);
  }
  return { revokedKeys: n, raw: { ...d } };
}

/**
 * Strict on the id and on `suspended`. A supplied `seat_suspended` must also
 * be boolean; an older server's missing field leaves the seat state unknown.
 */
export function toWorkspaceMember(d: unknown, what = 'a workspace member'): WorkspaceMember {
  if (!isRecord(d) || typeof d.user_id !== 'string' || !d.user_id) {
    throw new MandalaError(`expected ${what} to carry its user_id`);
  }
  if (typeof d.suspended !== 'boolean') {
    throw new MandalaError(`expected ${what} to say whether they are suspended`);
  }
  if ('seat_suspended' in d && typeof d.seat_suspended !== 'boolean') {
    throw new MandalaError(`expected ${what}'s seat_suspended to be a boolean`);
  }
  const member: WorkspaceMember = {
    userId: d.user_id,
    email: str(d.email),
    name: nullableText(d.name, `${what}'s name`),
    role: str(d.role),
    acceptedAt: str(d.accepted_at),
    suspended: d.suspended,
    raw: { ...d },
  };
  if (typeof d.seat_suspended === 'boolean') member.seatSuspended = d.seat_suspended;
  return member;
}

// --- lifecycle operations ------------------------------------------------------

/**
 * The call that started an operation. An open set: the platform adds kinds, and
 * one this client does not know is a kind, not a malformed answer.
 */
export type OperationKind =
  | 'create'
  | 'clone'
  | 'start'
  | 'stop'
  | 'suspend'
  | 'restart'
  | 'restore'
  | 'resize'
  | 'move'
  | 'delete'
  | (string & {});

/**
 * Where an operation has got to. `succeeded` and `failed` are final, except that
 * a create or clone that `failed` with `lost` can later move to `running` or
 * `succeeded` if the computer it made is found; `pending` and `running` are
 * live. Open for the same reason as {@link OperationKind}.
 */
export type OperationState = 'pending' | 'running' | 'succeeded' | 'failed' | (string & {});

/**
 * One lifecycle operation (platform OPL-5055): what an accepted create, clone,
 * start, stop, suspend, restart, restore, resize, move or delete started, and
 * how it ended. {@link Operations.wait} polls one to its end.
 *
 * A call sent with an `Idempotency-Key` — every lifecycle call this SDK makes
 * — is recorded `pending` before the platform carries it out (platform
 * OPL-5127), so `operations.list({ idempotencyKey })` finds it even when its
 * answer was lost. It ends as that answer says, or `failed` with `code:
 * "lost"` when the platform never heard how it went.
 *
 * `succeeded` MEANS THE PLATFORM FINISHED ITS STEP, not that the desktop inside
 * has booted: a create or a start that succeeded is a guest that was started.
 * {@link Computer.waitForGuest} is still the wait for a desktop that answers.
 *
 * Most operations are already `succeeded` when the call that started them
 * answers, because the platform did the step before answering. A clone is
 * `running` until its disk is copied, a macOS create until its boot ends
 * (`succeeded` even if the boot failed: read the computer's status), a restore
 * accepted before it finished until it ends, and a move until it lands.
 */
export type Operation = {
  /** `op_` and 24 hex characters: the `operationId` a lifecycle call answered. */
  id: string;
  kind: OperationKind;
  /**
   * The computer it is about — for a create or a clone, the new one. `null` for
   * a restore whose computer could not be named when it was recorded, and for a
   * create or clone sent with an `Idempotency-Key` (every one this SDK sends)
   * until its answer or its host names the computer.
   */
  computerId: string | null;
  state: OperationState;
  /**
   * Why a `failed` one failed, `null` otherwise. `code` is the part to act on
   * (`start_failed`, `build_failed`, `computer_gone`, `move_failed`,
   * `resize_not_applied`, `restore_failed`, `lost`, and more may be added);
   * `message` is a sentence for a person.
   */
  error: { code: string; message: string } | null;
  /**
   * The `Idempotency-Key` the call that started it was sent with, and `null`
   * for one sent without — or read from a platform that does not report it.
   */
  idempotencyKey: string | null;
  createdAt: string;
  /** When `state` or `error` last changed. */
  updatedAt: string;
  /** `null` while it is live. */
  finishedAt: string | null;
  raw: Record<string, unknown>;
};

/** One page of {@link Operations.list}, newest first. */
export type OperationPage = {
  operations: Operation[];
  /** Pass as `cursor` for the page after this one; `null` on the last page. */
  nextCursor: string | null;
  raw: Record<string, unknown>;
};

/**
 * Strict on the three fields a wait decides on — the id it polls, the state it
 * ends on, and the error it throws — and on the error's shape, because a
 * `failed` operation whose reason this client silently dropped would be thrown
 * as a failure with nothing to say about why. The kind is required to be a
 * string and is otherwise opaque.
 */
export function toOperation(d: unknown, what = 'an operation'): Operation {
  if (!isRecord(d)) throw new MandalaError(`expected ${what} to be an object`);
  if (typeof d.id !== 'string' || !d.id || d.id !== d.id.trim()) {
    throw new MandalaError(`expected ${what} to carry its id`);
  }
  if (typeof d.state !== 'string' || !d.state) {
    throw new MandalaError(`expected ${what} to carry its state`);
  }
  if (typeof d.kind !== 'string' || !d.kind) {
    throw new MandalaError(`expected ${what} to carry its kind`);
  }
  let error: Operation['error'] = null;
  if (d.error !== null && d.error !== undefined) {
    const e = d.error;
    if (!isRecord(e) || typeof e.code !== 'string' || typeof e.message !== 'string') {
      throw new MandalaError(`expected ${what}'s error to be null or carry a code and a message`);
    }
    error = { code: e.code, message: e.message };
  }
  return {
    id: d.id,
    kind: d.kind,
    computerId: nullableText(d.computer_id, `${what}'s computer_id`),
    state: d.state,
    error,
    idempotencyKey: nullableText(d.idempotency_key, `${what}'s idempotency_key`),
    createdAt: str(d.created_at),
    updatedAt: str(d.updated_at),
    finishedAt: stamp(d.finished_at) ?? null,
    raw: { ...d },
  };
}

export function toOperationPage(d: unknown, method: string, path: string): OperationPage {
  const where = `${method} ${path}`;
  if (!isRecord(d) || !Array.isArray(d.operations)) {
    throw new MandalaError(`expected a list of operations from ${where}`);
  }
  // Strict, because a page is how a caller walks to the next one: a cursor that
  // is not a string would be sent back as `[object Object]`, and one silently
  // read as null would end the walk early and call the listing complete.
  const next = d.next_cursor;
  if (next !== null && next !== undefined && (typeof next !== 'string' || !next)) {
    throw new MandalaError(`expected the next_cursor from ${where} to be a string or null`);
  }
  return {
    operations: d.operations.map((row, i) => toOperation(row, `operation ${i} from ${where}`)),
    nextCursor: next ?? null,
    raw: { ...d },
  };
}

/**
 * The `operation_id` a lifecycle answer carried, or `undefined` for none.
 *
 * Absent is ordinary and never an error: the platform leaves it out, with the
 * call still done, when it could not record the operation, and an older
 * platform never sends one. Anything that is not a non-empty string is read as
 * absent for the same reason — the call it came back on already happened.
 */
export const operationIdOf = (d: unknown): string | undefined => {
  if (!isRecord(d)) return undefined;
  const v = d.operation_id;
  return typeof v === 'string' && v ? v : undefined;
};

/**
 * What a lifecycle call that finishes before it answers returns (platform
 * `LifecycleAck`): `{"ok": true}` and the operation it recorded.
 */
export type LifecycleAck = {
  /**
   * The operation this call recorded. `undefined` where the platform could not
   * record one or predates operations. For a call that returns once its work is
   * done the operation has `succeeded`; a {@link RestoreAck} with
   * `running: true` names one that may still be running.
   */
  operationId?: string;
  raw: Record<string, unknown>;
};

export function toLifecycleAck(d: unknown): LifecycleAck {
  const operationId = operationIdOf(d);
  return {
    ...(operationId === undefined ? {} : { operationId }),
    raw: isRecord(d) ? { ...d } : {},
  };
}

/**
 * What {@link Snapshots.restore} returns: a {@link LifecycleAck}, and whether
 * the restore was still running when the call returned (OPL-6761).
 *
 * The platform may answer a restore as soon as it has accepted it (202), with
 * the restore still under way, or once it has finished (200). By default
 * `restore()` waits out the first case on the operation, so the ack it returns
 * has `running: false` and `operationId` names an operation that `succeeded`.
 * On a macOS computer that is weaker: the platform answers 200 once the
 * restored disk is in place and its boot has been started, not finished, so
 * the computer may still read `building` and its boot can still fail. See
 * {@link Snapshots.restore}.
 */
export type RestoreAck = LifecycleAck & {
  /**
   * `true` when the platform accepted the restore but had not finished it, and
   * this call did not wait: with `wait: false`, or on an acceptance that named
   * no operation to wait on. The restore's outcome is then the operation's —
   * pass `operationId` to `operations.wait()` — and it may still fail. With no
   * `operationId` there is nothing to wait on; read the computer instead.
   * `false` means the restore is done (on a macOS computer: the disk was
   * replaced and its boot started; the computer may still read `building`).
   */
  running: boolean;
};

// --- account closure ------------------------------------------------------

/**
 * Where an account's closure stands. `none`: the account is not being closed.
 * `scheduled`: an owner asked for the account to be closed, and it will be
 * deleted at `purgeAt` unless an owner cancels first. `in_progress`: the
 * deletion has started and cannot be cancelled. An open set: treat a value
 * you do not know as "being closed", never as `none`.
 */
export type AccountClosureStatus = 'none' | 'scheduled' | 'in_progress' | (string & {});

/**
 * What became of the subscription's renewal when a closure was cancelled.
 * `restored`: the closure request had stopped it, and it is back on.
 * `pending`: it is being turned back on and the platform keeps trying; the
 * Billing page shows when it is done. `ended`: the subscription ended while
 * the closure was scheduled, so there was nothing to turn back on; choose a
 * plan to continue. `unchanged`: the request had not changed renewal (no
 * subscription, or one that was already set to end). An open set.
 */
export type AccountClosureRenewal = 'restored' | 'pending' | 'ended' | 'unchanged' | (string & {});

/** Whether the account is scheduled to be closed, and when: {@link Account.closure}. */
export type AccountClosure = {
  status: AccountClosureStatus;
  /** When the closure was asked for, RFC 3339 UTC; `null` when `status` is `none`. */
  requestedAt: string | null;
  /** The email address of the owner who asked for it; `null` when `status` is `none`. */
  requestedBy: string | null;
  /**
   * When the account and everything in it will be deleted, RFC 3339 UTC:
   * seven days after the request. It can move later, never earlier. `null`
   * when `status` is `none`.
   */
  purgeAt: string | null;
  /** Whether {@link Account.cancelClosure} would cancel it now: `true` only while `scheduled`. */
  cancellable: boolean;
  raw: Record<string, unknown>;
};

/** What {@link Account.cancelClosure} answers: the account is no longer being closed. */
export type AccountClosureCancelled = AccountClosure & {
  /** Always `none`: an answer that said anything else is refused, not returned. */
  status: 'none';
  /** What became of the subscription's renewal. */
  renewal: AccountClosureRenewal;
};

/**
 * Decode the account's closure, refusing rather than guessing.
 *
 * Strict on every documented field, the way the audit log is read: a caller
 * acts on this to decide whether an account is about to be deleted, and a
 * field this SDK could not read handed back as `none` or `null` would be a
 * fact nobody stated. Unknown extra fields are kept in `raw`.
 */
export function toAccountClosure(value: unknown, method: string, path: string): AccountClosure {
  const refuse = (field: string, expected: string): never => {
    throw new MandalaError(
      `expected the account closure from ${method} ${path}: ${field} must be ${expected}`,
    );
  };
  if (!isRecord(value)) return refuse('the response', 'an object');
  const d = value;
  const instant = (v: unknown, field: string): string | null => {
    if (v === null) return null;
    const at = typeof v === 'string' ? new Date(v) : undefined;
    if (
      typeof v !== 'string' ||
      at === undefined ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(v) ||
      !Number.isFinite(at.getTime()) ||
      at.toISOString().slice(0, 19) !== v.slice(0, 19)
    )
      return refuse(field, 'null or an RFC 3339 UTC timestamp');
    return v;
  };
  if (typeof d.status !== 'string' || !d.status) refuse('status', 'a nonempty string');
  const by = d.requested_by;
  if (by !== null && typeof by !== 'string') refuse('requested_by', 'null or a string');
  if (typeof d.cancellable !== 'boolean') refuse('cancellable', 'a boolean');
  return {
    status: d.status as string,
    requestedAt: instant(d.requested_at, 'requested_at'),
    requestedBy: by as string | null,
    purgeAt: instant(d.purge_at, 'purge_at'),
    cancellable: d.cancellable as boolean,
    raw: { ...d },
  };
}

/**
 * Decode the answer to a cancellation. It is believed only when it says the
 * account is no longer being closed (`status` `none`) and what became of
 * renewal: an answer this SDK cannot read is an error that tells the caller
 * to read the closure, never a cancellation reported on a guess.
 */
export function toAccountClosureCancelled(
  value: unknown,
  method: string,
  path: string,
): AccountClosureCancelled {
  const unread = (field: string, expected: string): never => {
    throw new MandalaError(
      `expected the cancelled closure from ${method} ${path}: ${field} must be ${expected}. Read the closure to see where it stands`,
    );
  };
  let closure: AccountClosure;
  try {
    closure = toAccountClosure(value, method, path);
  } catch (cause) {
    throw new MandalaError(`${(cause as Error).message}. Read the closure to see where it stands`, {
      cause,
    });
  }
  if (closure.status !== 'none') unread('status', '"none"');
  const renewal = closure.raw.renewal;
  if (typeof renewal !== 'string' || !renewal) unread('renewal', 'a nonempty string');
  return { ...closure, status: 'none', renewal: renewal as string };
}

// --- account policy -------------------------------------------------------

/** One of the account's policy switches, by its wire name. An open set: the platform may add one. */
export type AccountPolicySwitch =
  | 'disable_agent'
  | 'disable_snapshot_schedules'
  | 'require_mfa'
  | (string & {});

/**
 * The account's policy switches: {@link Account.policy}. Every switch is a
 * restriction, `true` is on, and it applies to everyone on the account, every
 * API key and every connected app.
 */
export type AccountPolicy = {
  /**
   * The built-in agent is off for the whole account, in every mode (funded and
   * with your own model key, background and scheduled runs, continuing a
   * thread, the dashboard). Each is refused with a `PermissionDeniedError`
   * whose `code` is `AGENT_DISABLED_BY_POLICY`, before anything is sent to a
   * model provider. Threads and runs already kept stay readable and deletable.
   */
  disableAgent: boolean;
  /**
   * Snapshot schedules are off for the whole account: setting one is refused
   * with `code` `SNAPSHOT_SCHEDULES_DISABLED_BY_POLICY`, and the schedules
   * already set take no snapshots. They are kept, and resume when this is
   * turned off. Manual snapshots still work.
   */
  disableSnapshotSchedules: boolean;
  /**
   * Everyone on the account needs two-factor authentication to use it. A
   * member without it is refused on this account, by every credential acting
   * with their role, with a 403 whose `code` is `MFA_REQUIRED`, until they set
   * it up. Their SSH keys are also refused on this account's computers until
   * then. Their other accounts are not affected.
   */
  requireMfa: boolean;
  /**
   * The switches Mandala set for this account (for an account under a
   * data-handling agreement). An owner cannot turn these off; Mandala support
   * can.
   */
  lockedByOperator: AccountPolicySwitch[];
  /**
   * Switches set but not yet in force on every host, each with how many hosts
   * have not confirmed it; `{}` when nothing is waiting. Only
   * `disable_snapshot_schedules` can appear today: a host that could not be
   * reached when it moved keeps its previous setting until it is. Read the
   * policy again to see it clear.
   */
  pending: Record<string, number>;
  raw: Record<string, unknown>;
};

/**
 * Decode the account's policy, refusing rather than guessing.
 *
 * Strict on every documented field: a caller reads this to know whether a
 * restriction is in force, and a switch this SDK could not read handed back
 * as `false` would be a fact nobody stated. Unknown extra fields are kept in
 * `raw`.
 */
export function toAccountPolicy(value: unknown, method: string, path: string): AccountPolicy {
  const refuse = (field: string, expected: string): never => {
    throw new MandalaError(
      `expected the account policy from ${method} ${path}: ${field} must be ${expected}`,
    );
  };
  if (!isRecord(value)) return refuse('the response', 'an object');
  const d = value;
  const flag = (field: string): boolean =>
    typeof d[field] === 'boolean' ? (d[field] as boolean) : refuse(field, 'a boolean');
  const locked = d.locked_by_operator;
  if (!Array.isArray(locked) || !locked.every((n) => typeof n === 'string' && n !== ''))
    refuse('locked_by_operator', 'an array of switch names');
  const pending = d.pending;
  if (!isRecord(pending)) return refuse('pending', 'an object');
  const counts: Record<string, number> = {};
  for (const [name, n] of Object.entries(pending)) {
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1)
      refuse(`pending.${name}`, 'a positive integer');
    counts[name] = n as number;
  }
  return {
    disableAgent: flag('disable_agent'),
    disableSnapshotSchedules: flag('disable_snapshot_schedules'),
    requireMfa: flag('require_mfa'),
    lockedByOperator: [...(locked as string[])],
    pending: counts,
    raw: { ...d },
  };
}

// --- audit log ------------------------------------------------------------

/** Who an audit entry's actor is. An open set: treat one you do not know as opaque. */
export type AuditActorType = 'user' | 'operator' | 'system' | (string & {});

/** How the actor's request was authenticated. An open set. */
export type AuditVia =
  | 'session'
  | 'api-key'
  | 'oauth'
  | 'support-session'
  | 'operator-console'
  | 'system'
  | (string & {});

/**
 * How the action ended. `refused`: the platform said no (a role, a plan, a
 * 4xx). `unknown`: the answer was lost or a fault followed, so the action may
 * or may not have taken effect.
 */
export type AuditResult = 'ok' | 'refused' | 'failed' | 'unknown' | (string & {});

/**
 * Who did it, as the platform saw them at the time. Not always a person: an
 * entry the platform wrote on its own (a `result.evicted`, an
 * `account.closure_started`) has `type` `system` and no email.
 */
export type AuditActor = {
  /** `user` (a person on the account), `operator` (Mandala staff) or `system` (the platform itself). */
  type: AuditActorType;
  /** The user id for a person; a stable `op_…` label for Mandala staff; what the platform is for `system`. */
  id: string;
  /** The person's email address at the time; `null` for staff and the platform. */
  email: string | null;
  /** Their role on the account at the time (owner, member, viewer), or the staff role. */
  role: string | null;
  via: AuditVia;
  /** The API key (or guest token) id the request carried, never the key itself. */
  keyId: string | null;
  /** The `op_…` label of the staff member behind an operator action or a support session. */
  operator: string | null;
  /**
   * The address the request came from, when it was known. `null` on an account
   * other than the one the person was working in, and for staff and the platform.
   */
  ip: string | null;
};

/** One entry of the account's audit log. Never content: no command, typed text, file, secret value or request body. */
export type AuditEntry = {
  /** `aud_…`. */
  id: string;
  /** When it happened, RFC 3339 UTC. */
  time: string;
  /** `object.verb`, such as `computer.start`, `member.role_changed` or `result.evicted`. An open set. */
  action: string;
  /**
   * What it was done to: a computer, snapshot, key, secret, workspace or member id or address,
   * or the name of a policy switch. For most entries about the account as a whole it is the
   * account's own id (`acc-…`), as for `plan.changed`, `account.renamed`,
   * `account.closure_requested`, `desktop_credentials.rotated` and `computer.deletion_warned`.
   * `null` when the entry names no one thing, as for `result.evicted`, `audit_log.export` and
   * `session.signed_in`, or a create that made nothing.
   */
  target: string | null;
  result: AuditResult;
  actor: AuditActor;
  /** A short description written by the platform, such as a role change; `null` when there is none. */
  detail: string | null;
  raw: Record<string, unknown>;
};

/** A window in which the platform knows entries are missing. */
export type AuditGap = {
  /** Earliest affected time, RFC 3339 UTC. */
  from: string;
  /** Latest affected time, RFC 3339 UTC. */
  to: string;
  /** How many entries are missing, when known. */
  lost: number | null;
  /**
   * `store-unavailable`: entries could not be written when they happened.
   * Entries still waiting for a retry are written later with their original
   * time, and the gap then goes away; a gap that stays means the entries were
   * given up on and will never appear in the log or the export.
   * `row-limit-refused`: the oldest refused entries were removed because the
   * account passed its ceiling (refused entries are removed first).
   * `row-limit-sign-ins` and `row-limit-switches`: the oldest sign-ins
   * (`session.signed_in`) or account switches (`session.switched_in`) were
   * removed because the account was still over its ceiling with no refused
   * entry left to remove; the two are removed together, oldest first.
   * `row-limit`: the oldest other entries were removed because the account
   * was still over its ceiling with none of these left to remove. A
   * `row-limit` gap recorded before `row-limit-sign-ins` existed can include
   * sign-ins. An open set.
   */
  reason: string;
};

/** One page of `client.account.auditLog.list()`, newest first. */
export type AuditLogPage = {
  entries: AuditEntry[];
  /** Pass as `cursor` (with the same filters) for the next, older page; `null` on the last one. */
  nextCursor: string | null;
  /**
   * `false` when the platform knows entries are missing in the window asked
   * for; {@link AuditLogPage.gaps} says where. Read this before relying on an
   * absence: a quiet log is not a complete one while it is `false`.
   */
  complete: boolean;
  /**
   * Known gaps overlapping the window asked for, newest-ending first. At most
   * the 20 most recently ended gaps, plus at most one gap for entries still
   * waiting to be written. When 20 are listed there may be others: ask again
   * with a narrower `from`/`to` and skip gaps already seen. Gaps can overlap,
   * so even a narrower window cannot promise a complete list.
   */
  gaps: AuditGap[];
  /** How long entries are kept, in days. */
  retentionDays: number;
  raw: Record<string, unknown>;
};

/** What `client.account.auditLog.export()` answers: one batch of entries as CSV or JSON Lines. */
export type AuditLogExport = {
  format: 'csv' | 'jsonl';
  /** The body as it came. */
  bytes: Uint8Array;
  /** The body as UTF-8 text: a CSV with a header row, or one JSON entry per line. */
  text: string;
  contentType: string;
  /** From Content-Disposition, when the platform named the file. */
  filename?: string;
  /** Pass as `cursor` (with the same filters) for the next batch; `null` when this was the last. */
  nextCursor: string | null;
  /**
   * `false` when the platform knows entries are missing in the window, or did
   * not say. Read the gaps from `list()` with the same filters.
   */
  complete: boolean;
};

/**
 * Decode one audit log page, refusing rather than guessing.
 *
 * Strict on every documented field, the way the credit report is read: this
 * is an oversight record, and an entry this SDK could not read handed back as
 * an empty field would be a fact nobody stated. `complete` is required to be a
 * boolean because reading a missing one as `true` would call a log with known
 * holes whole. Unknown extra fields are kept in `raw`.
 */
export function toAuditLogPage(value: unknown, method: string, path: string): AuditLogPage {
  const refuse = (field: string, expected: string): never => {
    throw new MandalaError(
      `expected an audit log page from ${method} ${path}: ${field} must be ${expected}`,
    );
  };
  const record = (v: unknown, field: string): Record<string, unknown> =>
    isRecord(v) ? v : refuse(field, 'an object');
  const text = (v: unknown, field: string): string =>
    typeof v === 'string' && v.length > 0 ? v : refuse(field, 'a nonempty string');
  const nullable = (v: unknown, field: string): string | null =>
    v === null ? null : typeof v === 'string' ? v : refuse(field, 'null or a string');
  const instant = (v: unknown, field: string): string => {
    const s = text(v, field);
    const at = new Date(s);
    if (
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(s) ||
      !Number.isFinite(at.getTime()) ||
      at.toISOString().slice(0, 19) !== s.slice(0, 19)
    )
      refuse(field, 'an RFC 3339 UTC timestamp');
    return s;
  };
  const list = (v: unknown, field: string): unknown[] =>
    Array.isArray(v) ? v : refuse(field, 'an array');

  const d = record(value, 'the response');
  const entries = list(d.entries, 'entries').map((v, i): AuditEntry => {
    const at = `entries[${i}]`;
    const e = record(v, at);
    const a = record(e.actor, `${at}.actor`);
    return {
      id: text(e.id, `${at}.id`),
      time: instant(e.time, `${at}.time`),
      action: text(e.action, `${at}.action`),
      target: nullable(e.target, `${at}.target`),
      result: text(e.result, `${at}.result`),
      actor: {
        type: text(a.type, `${at}.actor.type`),
        id: text(a.id, `${at}.actor.id`),
        email: nullable(a.email, `${at}.actor.email`),
        role: nullable(a.role, `${at}.actor.role`),
        via: text(a.via, `${at}.actor.via`),
        keyId: nullable(a.key_id, `${at}.actor.key_id`),
        operator: nullable(a.operator, `${at}.actor.operator`),
        ip: nullable(a.ip, `${at}.actor.ip`),
      },
      detail: nullable(e.detail, `${at}.detail`),
      raw: { ...e },
    };
  });
  const gaps = list(d.gaps, 'gaps').map((v, i): AuditGap => {
    const at = `gaps[${i}]`;
    const g = record(v, at);
    const lost = g.lost;
    return {
      from: instant(g.from, `${at}.from`),
      to: instant(g.to, `${at}.to`),
      lost:
        lost === null
          ? null
          : typeof lost === 'number' && Number.isSafeInteger(lost) && lost >= 0
            ? lost
            : refuse(`${at}.lost`, 'null or a nonnegative safe integer'),
      reason: text(g.reason, `${at}.reason`),
    };
  });
  if (typeof d.complete !== 'boolean') refuse('complete', 'a boolean');
  const next = d.next_cursor;
  if (next !== null && (typeof next !== 'string' || !next)) {
    refuse('next_cursor', 'null or a nonempty string');
  }
  const days = d.retention_days;
  if (typeof days !== 'number' || !Number.isSafeInteger(days) || days < 1) {
    refuse('retention_days', 'a positive safe integer');
  }
  return {
    entries,
    nextCursor: next as string | null,
    complete: d.complete as boolean,
    gaps,
    retentionDays: days as number,
    raw: { ...d },
  };
}
