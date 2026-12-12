/**
 * Carrying a socket's credential in `Sec-WebSocket-Protocol` rather than in
 * its URL (OPL-7236).
 *
 * Every socket on a computer's connect surface — the desktop, the terminal and
 * the event stream — arrives as a URL with the credential in its `token` query
 * parameter. A URL is the part of a request that ends up in logs, so where the
 * platform says a computer's sockets accept the credential another way
 * (`vnc.subprotocol_auth: true`), this client sends it there instead: the URL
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
 * The socket target for `url`: with `subprotocolAuth`, the URL without its
 * `token` and the protocols `[own, mandala.auth.<token>]`; otherwise `url`
 * unchanged with no protocols.
 *
 * Only `token` is taken out. Everything else in the query stays exactly as the
 * platform wrote it, byte for byte — the remaining parameters are kept as raw
 * segments rather than re-serialised through a parser, so a session name or a
 * cursor cannot be re-encoded on the way through.
 *
 * Falls back to the URL form, unchanged, where there is nothing unambiguous to
 * move: no `token` in the URL, more than one, or one that cannot be decoded.
 * The platform reads the URL's `token` when there is one and ignores the
 * header, so the URL form is always the safe answer.
 */
export function socketTarget(url: string, own: string, subprotocolAuth: boolean): SocketTarget {
  if (!subprotocolAuth) return { url };
  const hash = url.indexOf('#');
  const fragment = hash === -1 ? '' : url.slice(hash);
  const beforeHash = hash === -1 ? url : url.slice(0, hash);
  const q = beforeHash.indexOf('?');
  if (q === -1) return { url };
  const base = beforeHash.slice(0, q);
  const segments = beforeHash.slice(q + 1).split('&');
  const kept: string[] = [];
  const tokens: string[] = [];
  for (const seg of segments) {
    const eq = seg.indexOf('=');
    const key = eq === -1 ? seg : seg.slice(0, eq);
    let name: string;
    try {
      name = decodeURIComponent(key.replace(/\+/g, ' '));
    } catch {
      return { url };
    }
    if (name === 'token') {
      tokens.push(eq === -1 ? '' : seg.slice(eq + 1));
    } else {
      kept.push(seg);
    }
  }
  if (tokens.length !== 1) return { url };
  let credential: string;
  try {
    credential = decodeURIComponent((tokens[0] as string).replace(/\+/g, ' '));
  } catch {
    return { url };
  }
  if (!credential) return { url };
  const query = kept.join('&');
  return {
    url: `${base}${query ? `?${query}` : ''}${fragment}`,
    protocols: [own, authProtocol(credential)],
  };
}
