/**
 * Carrying a socket's credential in `Sec-WebSocket-Protocol` rather than in
 * its URL (OPL-7236, OPL-7286).
 *
 * Every socket on a computer's connect surface — the desktop, the terminal and
 * the event stream — has its credential in a field of its own: `vnc.token` for
 * the controlling sockets (`url`, `terminal_url`, `events_url`) and
 * `vnc.view_token` for the watch-only one. The URLs the platform returns carry
 * the same credential in a `token` query parameter today, a form that is
 * deprecated; one day they will not carry it at all. So the credential is taken
 * from its field, never read out of the URL, and a URL without `token` is the
 * normal case.
 *
 * Where the platform says a computer's sockets accept the credential in the
 * handshake (`vnc.subprotocol_auth: true`), this client sends it there: the URL
 * goes without `token`, and the handshake offers two subprotocols, the socket's
 * own and `mandala.auth.<credential as unpadded base64url>`. The server answers
 * with the socket's own protocol and never echoes the credential.
 *
 * Where the flag is absent the URL is used exactly as it was given. That is the
 * fallback for a computer whose sockets do not take the header form yet, and
 * the only form that works there: an offered subprotocol nobody answers fails
 * the handshake.
 *
 * Nothing here logs, and nothing that reports a failure includes the protocol
 * list: the `mandala.auth.` entry IS the credential.
 */

/** The subprotocol the terminal and event-stream sockets answer with. */
export const MANDALA_SOCKET_PROTOCOL = 'mandala.v1';

/** The prefix of the subprotocol entry that carries a socket's credential. */
export const AUTH_PROTOCOL_PREFIX = 'mandala.auth.';

/**
 * Where to open a socket: the URL, and the subprotocols to offer with it.
 *
 * `protocols` is absent for the URL form, which is what a caller must then do —
 * pass no protocols at all, as before.
 */
export type SocketTarget = { url: string; protocols?: string[] };

/**
 * `bytes` as base64url without padding (RFC 4648 §5).
 *
 * `btoa` rather than `Buffer`, because this SDK also runs in a browser.
 */
function base64url(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * The subprotocol entry that carries `credential`: `mandala.auth.` and the
 * credential's UTF-8 bytes as unpadded base64url. Credential `a` gives
 * `mandala.auth.YQ`.
 */
export function authProtocol(credential: string): string {
  return AUTH_PROTOCOL_PREFIX + base64url(new TextEncoder().encode(credential));
}

/**
 * The query of `url` split into raw segments, and which of them are `token`.
 *
 * A segment whose name cannot be decoded is not `token` (no reading of it
 * gives that name) and is kept as it is.
 */
function splitQuery(url: string): {
  base: string;
  fragment: string;
  kept: string[];
  tokens: string[];
} {
  const hash = url.indexOf('#');
  const fragment = hash === -1 ? '' : url.slice(hash);
  const beforeHash = hash === -1 ? url : url.slice(0, hash);
  const q = beforeHash.indexOf('?');
  if (q === -1) return { base: beforeHash, fragment, kept: [], tokens: [] };
  const kept: string[] = [];
  const tokens: string[] = [];
  for (const seg of beforeHash.slice(q + 1).split('&')) {
    const eq = seg.indexOf('=');
    const key = eq === -1 ? seg : seg.slice(0, eq);
    let name: string | undefined;
    try {
      name = decodeURIComponent(key.replace(/\+/g, ' '));
    } catch {
      name = undefined;
    }
    if (name === 'token') tokens.push(eq === -1 ? '' : seg.slice(eq + 1));
    else kept.push(seg);
  }
  return { base: beforeHash.slice(0, q), fragment, kept, tokens };
}

/** `url` without any `token` parameter; every other segment kept byte for byte. */
export function withoutToken(url: string): string {
  const { base, fragment, kept } = splitQuery(url);
  const query = kept.join('&');
  return `${base}${query ? `?${query}` : ''}${fragment}`;
}

/** Whether `url` carries a `token` query parameter at all. */
export function hasToken(url: string): boolean {
  return splitQuery(url).tokens.length > 0;
}

/**
 * The one readable credential in `url`'s `token` parameter, or `undefined`
 * where there is none, more than one, or one that cannot be decoded.
 *
 * Only a fallback, for a socket whose credential field is missing: the field
 * is the documented source and wins wherever it is present.
 */
function urlCredential(url: string): string | undefined {
  const { tokens } = splitQuery(url);
  if (tokens.length !== 1) return undefined;
  try {
    return decodeURIComponent((tokens[0] as string).replace(/\+/g, ' ')) || undefined;
  } catch {
    return undefined;
  }
}

/**
 * The socket target for `url`: with `subprotocolAuth`, the URL without its
 * `token` and the protocols `[own, mandala.auth.<credential>]`; otherwise `url`
 * unchanged with no protocols.
 *
 * `credential` is the socket's credential from its field (`vnc.token`, or
 * `vnc.view_token` for the watch-only desktop). It wins over a `token` in the
 * URL when the two differ, because the field is the documented source and the
 * platform reads a URL's `token` in preference to the header: every `token`
 * segment is taken out so that the credential sent is the field's. A URL with
 * no `token` at all is the normal case and gives the same wire result as one
 * that carries it.
 *
 * Only `token` is taken out. Everything else in the query stays exactly as the
 * platform wrote it, byte for byte — the remaining parameters are kept as raw
 * segments rather than re-serialised through a parser, so a session name or a
 * cursor cannot be re-encoded on the way through.
 *
 * Without a `credential` (an empty one counts as none) the credential is read
 * from the URL's `token`, as before 0.34.0, and the URL form is used unchanged
 * where there is nothing unambiguous to move: no `token`, more than one, or one
 * that cannot be decoded.
 */
export function socketTarget(
  url: string,
  own: string,
  subprotocolAuth: boolean,
  credential?: string,
): SocketTarget {
  if (!subprotocolAuth) return { url };
  const cred = credential || urlCredential(url);
  if (!cred) return { url };
  return { url: withoutToken(url), protocols: [own, authProtocol(cred)] };
}
