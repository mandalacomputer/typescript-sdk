/**
 * The bodies and paths, tested without any IO.
 *
 * Everything here is a refusal that happens before a request is made. The
 * platform refuses each of them too — these exist so a caller learns from a
 * stack trace at the call site rather than from a 400 a round trip later.
 */

import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ValidationError } from '../src/errors.js';
import * as P from '../src/paths.js';

describe('clipboardBody', () => {
  it('sends the text as the one field the platform decodes', () => {
    expect(P.clipboardBody('hello')).toEqual({ text: 'hello' });
  });

  it('sends empty text, which is how the platform clears the clipboard', () => {
    // The only way to say "clear": a password left on the clipboard otherwise
    // stays there until something else replaces it.
    expect(P.clipboardBody('')).toEqual({ text: '' });
  });

  it('refuses a NUL, which would otherwise land and be reported as a failure', () => {
    // The platform confirms a write by reading the selection back through a
    // command substitution, and a shell truncates one at the first NUL. So the
    // write succeeds, the read-back disagrees, and the answer is a 409 inviting
    // a retry at something that has already worked — forever.
    expect(() => P.clipboardBody('a\0b')).toThrow(/NUL/);
  });

  it('refuses unpaired surrogates rather than silently replacing them', () => {
    expect(() => P.clipboardBody('\ud800')).toThrow(/unpaired surrogate/);
    expect(() => P.clipboardBody('\udfff')).toThrow(/unpaired surrogate/);
    expect(() => P.clipboardBody('before\ud800after')).toThrow(/unpaired surrogate/);
    expect(() => P.clipboardBody('before\udfffafter')).toThrow(/unpaired surrogate/);

    // A valid pair is one Unicode scalar value and must still be accepted.
    expect(P.clipboardBody('\ud83d\ude00')).toEqual({ text: '\u{1f600}' });
  });

  it('counts the cap in bytes, not characters', () => {
    // An emoji is four UTF-8 bytes, so a string a quarter the cap in LENGTH is
    // exactly at it — and a `text.length` check would have let four times the
    // legal payload through to an execve that answers E2BIG.
    expect(() => P.clipboardBody('x'.repeat(P.MAX_CLIPBOARD_BYTES))).not.toThrow();
    expect(() => P.clipboardBody('x'.repeat(P.MAX_CLIPBOARD_BYTES + 1))).toThrow(/at most/);
    expect(() => P.clipboardBody('\u{1F600}'.repeat(P.MAX_CLIPBOARD_BYTES / 4))).not.toThrow();
    expect(() => P.clipboardBody('\u{1F600}'.repeat(P.MAX_CLIPBOARD_BYTES / 4 + 1))).toThrow(
      /at most/,
    );
  });

  it('says what it was given when it was not a string', () => {
    // Every JS caller can hand this anything, and without the check the next
    // line throws a bare "Cannot read properties of undefined" — the one
    // refusal on this surface that would not say what was wrong.
    expect(() => P.clipboardBody(undefined as unknown as string)).toThrow(/must be a string/);
    expect(() => P.clipboardBody(null as unknown as string)).toThrow(/not null/);
  });
});

describe('createBody', () => {
  it('preserves the exact-image retry token', () => {
    expect(
      P.createBody({ template: 'acc-1/tool@1.0.0', templateTransfer: 'prepare-token' }),
    ).toEqual({ template: 'acc-1/tool@1.0.0', template_transfer: 'prepare-token', start: true });
  });
  it('omits what was not set, so template defaults survive', () => {
    expect(P.createBody({ template: 'base' })).toEqual({ template: 'base', start: true });
  });

  it('maps camelCase to the wire names', () => {
    expect(P.createBody({ cpu: 2, ramMb: 4096, diskGb: 40, start: false })).toEqual({
      cpu: 2,
      ram_mb: 4096,
      disk_gb: 40,
      start: false,
    });
  });

  it('refuses a size combined with what a size already names', () => {
    expect(() => P.createBody({ size: 'large', cpu: 2 })).toThrow(/size alone/);
    expect(() => P.createBody({ size: 'large', template: 'base' })).toThrow(/size alone/);
    expect(() => P.createBody({ size: 'large' })).not.toThrow();
  });

  it('refuses an all-whitespace name', () => {
    expect(() => P.createBody({ name: '  ' })).toThrow(/must not be empty/);
  });

  it('sends an end time as a time or as hours from now', () => {
    expect(P.createBody({ template: 'base', endsAt: '2030-01-01T00:00:00Z' })).toEqual({
      template: 'base',
      ends_at: '2030-01-01T00:00:00Z',
      start: true,
    });
    expect(P.createBody({ endsAt: new Date('2030-01-01T00:00:00Z') })).toMatchObject({
      ends_at: '2030-01-01T00:00:00.000Z',
    });
    expect(P.createBody({ endsInHours: 0.5 })).toMatchObject({ ends_in_hours: 0.5 });
  });

  it.each([
    [{ endsAt: '2030-01-01T00:00:00Z', endsInHours: 2 }, /not both/],
    [{ endsAt: 'next week' }, /RFC 3339/],
    [{ endsAt: ' 2030-01-01T00:00:00Z' }, /RFC 3339/],
    [{ endsAt: new Date(Number.NaN) }, /invalid Date/],
    [{ endsAt: 7 }, /endsAt/],
    [{ endsInHours: 0 }, /more than 0/],
    [{ endsInHours: -2 }, /more than 0/],
    [{ endsInHours: Number.POSITIVE_INFINITY }, /finite/],
    [{ endsInHours: '2' }, /number of hours/],
  ])('refuses the end time %j', (args, message) => {
    expect(() => P.createBody(args as never)).toThrow(message);
  });
});

describe('updateBody', () => {
  it('keeps a null idle window, which means "follow the host"', () => {
    expect(P.updateBody({ idleSuspendMin: null })).toEqual({ idle_suspend_min: null });
    expect(P.updateBody({ idleSuspendMin: 30 })).toEqual({ idle_suspend_min: 30 });
  });

  it('sets and clears an end time, which travels alone', () => {
    expect(P.updateBody({ endsAt: '2030-01-01T00:00:00Z' })).toEqual({
      ends_at: '2030-01-01T00:00:00Z',
    });
    expect(P.updateBody({ endsInHours: 3 })).toEqual({ ends_in_hours: 3 });
    expect(P.updateBody({ endsAt: null })).toEqual({ ends_at: null });
    expect(P.updateBody({ endsInHours: null })).toEqual({ ends_in_hours: null });
    expect(() => P.updateBody({ endsAt: null, endsInHours: null })).toThrow(/not both/);
    expect(() => P.updateBody({ endsInHours: 0 })).toThrow(/more than 0/);
    for (const other of [
      { name: 'renamed' },
      { cpu: 2 },
      { idleSuspendMin: null },
      { browserProxy: null },
    ]) {
      expect(() => P.updateBody({ ...other, endsAt: null })).toThrow(/endsAt travels alone/);
      expect(() => P.updateBody({ ...other, endsInHours: 1 })).toThrow(/endsInHours travels alone/);
    }
    expect(() => P.updateBody({ egressProxy: null, endsAt: null })).toThrow(/travels alone/);
  });

  it('sends one setting at a time, and the three sizes together', () => {
    expect(P.updateBody({ cpu: 2, ramMb: 4096, diskGb: 80 })).toEqual({
      cpu: 2,
      ram_mb: 4096,
      disk_gb: 80,
    });
    for (const two of [
      { name: 'renamed', idleSuspendMin: 120 },
      { cpu: 2, idleSuspendMin: null },
      { name: 'renamed', cpu: 2 },
      { name: 'renamed', browserProxy: null },
      { idleSuspendMin: 0, browserProxy: null },
    ]) {
      expect(() => P.updateBody(two), JSON.stringify(two)).toThrow(/travels alone/);
    }
  });

  it('refuses an empty patch and an empty name', () => {
    expect(() => P.updateBody({})).toThrow(/nothing to update/);
    expect(() => P.updateBody({ name: '  ' })).toThrow(/must not be empty/);
  });
});

describe('browserProxy', () => {
  const server = 'http://proxy.example.com:3128';

  it('sends the setting on create, and only when given', () => {
    expect(P.createBody({ browserProxy: { server } })).toEqual({
      browser_proxy: { server },
      start: true,
    });
    expect(
      P.createBody({ browserProxy: { server, bypass: ['<local>', '*.example.com'] } }),
    ).toEqual({ browser_proxy: { server, bypass: ['<local>', '*.example.com'] }, start: true });
    expect(P.createBody({})).not.toHaveProperty('browser_proxy');
  });

  it('keeps a null on update, which removes it, and on create, which declines a template default', () => {
    expect(P.updateBody({ browserProxy: null })).toEqual({ browser_proxy: null });
    expect(P.updateBody({ browserProxy: { server, bypass: [] } })).toEqual({
      browser_proxy: { server, bypass: [] },
    });
    // A template may carry a default proxy, inherited only when the field is
    // left out, so `null` on create is the one way to ask for none.
    expect(P.createBody({ template: 'acme/web', browserProxy: null })).toEqual({
      template: 'acme/web',
      browser_proxy: null,
      start: true,
    });
  });

  it('checks the shape and leaves the rules on values to the platform', () => {
    const bad = (v: unknown) => () => P.updateBody({ browserProxy: v as P.BrowserProxyArgs });
    expect(bad('http://proxy:1')).toThrow(/must be an object/);
    expect(bad([server])).toThrow(/must be an object/);
    expect(bad({})).toThrow(/browserProxy.server must be a string/);
    expect(bad({ server: '  ' })).toThrow(/browserProxy.server must not be empty/);
    expect(bad({ server, bypass: 'example.com' })).toThrow(/bypass must be a list/);
    expect(bad({ server, bypass: [1] })).toThrow(/bypass\[0\] must be a string/);
    expect(bad({ server, bypass: ['a.com', ' '] })).toThrow(/bypass\[1\] must not be empty/);
    // Schemes, hosts and ports are the platform's to judge: the set it accepts
    // grows, and a copy here would refuse what it has since learned to take.
    for (const other of ['https://proxy.example.com:443', 'ftp://x', 'proxy.example.com']) {
      expect(P.updateBody({ browserProxy: { server: other } })).toEqual({
        browser_proxy: { server: other },
      });
    }
  });

  it('sends a credentials id, and leaves it out when there is none', () => {
    const credentialsSecretId = 'csec-0123456789abcdef';
    expect(P.updateBody({ browserProxy: { server, credentialsSecretId } })).toEqual({
      browser_proxy: { server, credentials_secret_id: credentialsSecretId },
    });
    expect(
      P.createBody({ browserProxy: { server, bypass: ['a.com'], credentialsSecretId } }),
    ).toEqual({
      browser_proxy: { server, bypass: ['a.com'], credentials_secret_id: credentialsSecretId },
      start: true,
    });
    for (const none of [undefined, null]) {
      expect(P.updateBody({ browserProxy: { server, credentialsSecretId: none } })).toEqual({
        browser_proxy: { server },
      });
    }
  });

  it('refuses a credentials id that is not a secret id', () => {
    // Refused here rather than dropped: a proxy sent without its id is a proxy
    // whose credentials the update removed.
    for (const bad of [
      '',
      'csec-0123',
      'csec-0123456789ABCDEF',
      ' csec-0123456789abcdef',
      'my-secret',
    ]) {
      expect(() => P.updateBody({ browserProxy: { server, credentialsSecretId: bad } })).toThrow(
        ValidationError,
      );
    }
    expect(() =>
      P.updateBody({ browserProxy: { server, credentialsSecretId: 7 as unknown as string } }),
    ).toThrow(/credentialsSecretId must be a string/);
  });
});

describe('numbers that would go out as null', () => {
  // JSON.stringify writes a NaN as `null`, and the platform reads that as the
  // field's zero value — or, on the idle window, as "follow the host". The
  // request succeeds, configured as nobody asked, and nothing says so.
  it('refuses a non-finite shape on create', () => {
    expect(() => P.createBody({ cpu: Number.NaN })).toThrow(/cpu must be a finite number/);
    expect(() => P.createBody({ ramMb: Number.POSITIVE_INFINITY })).toThrow(/ramMb/);
    expect(() => P.createBody({ diskGb: Number.NaN })).toThrow(/diskGb/);
  });

  it('refuses a non-finite shape or idle window on update', () => {
    expect(() => P.updateBody({ cpu: Number.NaN })).toThrow(/cpu must be a finite number/);
    expect(() => P.updateBody({ idleSuspendMin: Number.NaN })).toThrow(/idleSuspendMin/);
    // Null stays a real value on that field: it is how a caller says "follow
    // the host's own window", and is the reason a NaN is worth catching.
    expect(() => P.updateBody({ idleSuspendMin: null })).not.toThrow();
  });

  it('refuses a negative or fractional shape rather than sending it', () => {
    expect(() => P.createBody({ cpu: -1 })).toThrow(/positive integer/);
    expect(() => P.createBody({ ramMb: 1.5 })).toThrow(/positive integer/);
    expect(() => P.updateBody({ diskGb: 0 })).toThrow(/positive integer/);
    expect(() => P.updateBody({ idleSuspendMin: -1 })).toThrow(/non-negative integer/);
    expect(() => P.updateBody({ idleSuspendMin: 1.5 })).toThrow(/non-negative integer/);
  });

  it('refuses a non-positive exec timeout', () => {
    expect(() => P.execBody({ command: 'ls', timeoutS: -1 })).toThrow(/positive/);
    expect(() => P.execBody({ command: 'ls', timeoutS: Number.NaN })).toThrow(/finite/);
    expect(() => P.execBody({ command: 'ls', timeoutS: 0 })).toThrow(/positive/);
  });

  it('refuses a pid that is not one, rather than pathing to it', () => {
    // `computers/vm-1/exec/NaN` is a 404 about a route, not a sentence about
    // the pid that was wrong.
    expect(() => P.execHandle('vm-1', Number.NaN)).toThrow(/pid must be a positive integer/);
    expect(() => P.execHandle('vm-1', 0)).toThrow(/pid/);
    expect(() => P.execHandle('vm-1', 12.5)).toThrow(/pid/);
    expect(P.execHandle('vm-1', 42)).toBe('computers/vm-1/exec/42');
  });

  it('refuses an all-whitespace name on the routes that take an optional one', () => {
    // updateBody and snapshotBody both refuse one; a clone should not be the
    // way to get a computer called "  ".
    expect(() => P.nameBody('  ')).toThrow(/must not be empty/);
    expect(P.nameBody()).toEqual({});
    expect(P.nameBody('fork')).toEqual({ name: 'fork' });
  });
});

describe('input bodies', () => {
  it('omits the coordinate when there is none, rather than sending 0,0', () => {
    // "Where the pointer is" and "the corner of the screen" are different
    // requests, and the platform carries the distinction all the way down.
    expect(P.clickBody('left_click')).toEqual({ action: 'left_click' });
    expect(P.clickBody('left_click', 0, 0)).toEqual({ action: 'left_click', x: 0, y: 0 });
  });

  it('refuses half a coordinate rather than filling in a zero', () => {
    expect(() => P.clickBody('left_click', 5)).toThrow(/both x and y/);
    expect(() => P.buttonBody('left_mouse_down', undefined, 5)).toThrow(/both x and y/);
    expect(() => P.scrollBody({ direction: 'down', amount: 3, x: 5 })).toThrow(/both x and y/);
  });

  it('refuses half a drag origin', () => {
    expect(() => P.dragBody(9, 9, 1)).toThrow(/both fromX and fromY/);
    expect(P.dragBody(9, 9)).toEqual({ action: 'left_click_drag', coordinate: [9, 9] });
    expect(P.dragBody(9, 9, 1, 2)).toEqual({
      action: 'left_click_drag',
      coordinate: [9, 9],
      start_coordinate: [1, 2],
    });
  });

  it('scrolls with `coordinate`, not the flat pair', () => {
    // The platform reads a flat x:0,y:0 on a scroll as "no position", because
    // that is what the Python SDK sent for every defaulted scroll before the
    // keys became optional. `coordinate` has no such history, which is what
    // makes scroll(0, 0) mean the corner again.
    expect(P.scrollBody({ direction: 'up', amount: 3, x: 0, y: 0 })).toEqual({
      action: 'scroll',
      scroll_direction: 'up',
      amount: 3,
      coordinate: [0, 0],
    });
    expect(P.scrollBody({ direction: 'up', amount: 3 })).not.toHaveProperty('coordinate');
  });

  it('joins modifiers the way the platform reads them', () => {
    expect(P.clickBody('left_click', 1, 2, ['ctrl', 'shift']).text).toBe('ctrl+shift');
  });

  it('refuses an empty chord and a non-positive duration', () => {
    expect(() => P.keyBody([])).toThrow(/at least one key/);
    expect(() => P.holdKeyBody([], 1)).toThrow(/at least one key/);
    expect(() => P.holdKeyBody(['a'], 0)).toThrow(/positive/);
    expect(() => P.waitBody(0)).toThrow(/positive/);
  });

  it('refuses a wait past the platform cap rather than truncating it', () => {
    // A wait is a held HTTP request crossing a reverse proxy. 100 seconds would
    // not return, it would fail.
    expect(() => P.waitBody(31)).toThrow(/30 seconds/);
    expect(P.waitBody(30)).toEqual({ action: 'wait', duration: 30 });
  });

  it('refuses a held key past the same cap, for the same reason', () => {
    expect(() => P.holdKeyBody(['shift'], 31)).toThrow(/30 seconds \(10 on a macOS computer\)/);
    expect(P.holdKeyBody(['shift'], 30)).toEqual({
      action: 'hold_key',
      keys: ['shift'],
      duration: 30,
    });
  });

  it('rejects a direction the platform has no verb for', () => {
    expect(() => P.scrollBody({ direction: 'sideways' as never, amount: 1 })).toThrow(/one of/);
  });
});

describe('execBody', () => {
  it('refuses a missing or empty command rather than sending none', () => {
    expect(() => P.execBody({ command: '' })).toThrow(/command must not be empty/);
    expect(() => P.execBody({ command: '   ' })).toThrow(/command must not be empty/);
    expect(() => P.execBody({ command: undefined as unknown as string })).toThrow(
      /command must not be empty/,
    );
  });

  it('omits session unless the desktop was asked for', () => {
    expect(P.execBody({ command: 'ls' })).toEqual({ command: 'ls' });
    expect(P.execBody({ command: 'ls', desktop: true }).session).toBe('desktop');
  });

  it('carries background and cwd only when set', () => {
    expect(P.execBody({ command: 'make', background: true, cwd: '/src' })).toEqual({
      command: 'make',
      background: true,
      cwd: '/src',
    });
  });

  it('refuses a relative cwd under the documented absolute-path contract', () => {
    expect(() => P.execBody({ command: 'make', cwd: 'src' })).toThrow(/cwd must be absolute/);
    expect(() => P.execBody({ command: 'make', cwd: '' })).toThrow(/cwd must be absolute/);
    expect(P.execBody({ command: 'make', cwd: 'C:\\src' }).cwd).toBe('C:\\src');
  });

  it('carries an environment, and omits an empty one', () => {
    expect(P.execBody({ command: 'make', env: { CI: '1' } }).env).toEqual({ CI: '1' });
    // No env and an empty env are the same request; sending the key would
    // claim the caller asked for something they did not.
    expect(P.execBody({ command: 'make', env: {} })).not.toHaveProperty('env');
  });

  it('copies the environment, so a later mutation cannot change the request', () => {
    const env: Record<string, string> = { TOKEN: 'a' };
    const body = P.execBody({ command: 'make', env });
    env.TOKEN = 'b';
    expect(body.env).toEqual({ TOKEN: 'a' });
  });

  it('refuses the entries that would not fail, they would mean something else', () => {
    // The guest agent takes KEY=value pairs, so a '=' in a name splits the
    // entry at the wrong place, and a NUL truncates whichever half holds it.
    // Both run the command with an environment nobody asked for, successfully.
    expect(() => P.execBody({ command: 'x', env: { 'A=B': 'c' } })).toThrow(/must not contain/);
    expect(() => P.execBody({ command: 'x', env: { 'A\0B': 'c' } })).toThrow(/must not contain/);
    expect(() => P.execBody({ command: 'x', env: { A: 'b\0c' } })).toThrow(/NUL/);
    expect(() => P.execBody({ command: 'x', env: { '': 'c' } })).toThrow(/empty name/);
  });

  it('names the key when a value is not a string', () => {
    // `{ TOKEN: process.env.TOKEN }` with the variable unset is the shape this
    // catches. Cast rather than checked, it reached .includes() and threw
    // "Cannot read properties of undefined", naming neither the parameter nor
    // the entry — the one refusal here that did not say what was wrong.
    const unset = { TOKEN: undefined } as unknown as Record<string, string>;
    expect(() => P.execBody({ command: 'x', env: unset })).toThrow(/"TOKEN" must be a string/);
    const numeric = { PORT: 8080 } as unknown as Record<string, string>;
    expect(() => P.execBody({ command: 'x', env: numeric })).toThrow(
      /must be a string, not number/,
    );
  });

  it('refuses more than the platform accepts, before the round trip', () => {
    const many = Object.fromEntries(
      Array.from({ length: P.MAX_ENV_ENTRIES + 1 }, (_, i) => [`K${i}`, 'v']),
    );
    expect(() => P.execBody({ command: 'x', env: many })).toThrow(/at most 64/);
    const long = { K: 'v'.repeat(P.MAX_ENV_ENTRY_BYTES) };
    expect(() => P.execBody({ command: 'x', env: long })).toThrow(/4096/);
  });

  it('refuses an env that is not an object, rather than spreading a string', () => {
    // The one bad env that passed every check below it: `Object.keys('FOO=bar')`
    // is '0'..'6', each value is a one-character STRING so the type check
    // passes, and the '=' lands in a VALUE where the name check cannot see it.
    // Seven variables named after array indices reached the guest, successfully.
    const asString = 'FOO=bar' as unknown as Record<string, string>;
    expect(() => P.execBody({ command: 'x', env: asString })).toThrow(ValidationError);
    expect(() => P.execBody({ command: 'x', env: asString })).toThrow(
      /env must be an object of NAME to value, not string/,
    );
    const asArray = [['FOO', 'bar']] as unknown as Record<string, string>;
    expect(() => P.execBody({ command: 'x', env: asArray })).toThrow(/not an array/);
    // A number has no keys at all, so a gate written on the key count dropped
    // it silently instead of naming it.
    const asNumber = 5 as unknown as Record<string, string>;
    expect(() => P.execBody({ command: 'x', env: asNumber })).toThrow(/not number/);
  });

  it('refuses a key/value bag that is not a plain object, and names what it was', () => {
    // `typeof v === 'object'` is true of a Map, a Date and a class instance
    // alike, and `Object.keys` then answers `[]` for all three — so an env that
    // passed only that check was dropped in silence and the command ran in the
    // guest with none of the variables it asked for, reporting success. A Map is
    // the ordinary mistake of the three: a key/value bag is what one is FOR.
    const asMap = new Map([['FOO', 'bar']]) as unknown as Record<string, string>;
    expect(() => P.execBody({ command: 'x', env: asMap })).toThrow(ValidationError);
    expect(() => P.execBody({ command: 'x', env: asMap })).toThrow(
      /env must be an object of NAME to value, not a Map/,
    );
    const asDate = new Date() as unknown as Record<string, string>;
    expect(() => P.execBody({ command: 'x', env: asDate })).toThrow(/not a Date/);
    class Environment {
      FOO = 'bar';
    }
    const asInstance = new Environment() as unknown as Record<string, string>;
    expect(() => P.execBody({ command: 'x', env: asInstance })).toThrow(/not an Environment/);
  });

  it('still takes the bag a caller built with no prototype at all', () => {
    // `Object.create(null)` is a deliberate way of building exactly this — a
    // name-to-value map with nothing inherited to collide with a variable called
    // `constructor` — so the plain-object rule accepts a null prototype beside
    // `Object.prototype` rather than refusing the most careful caller.
    const bare = Object.assign(Object.create(null) as Record<string, string>, { FOO: 'bar' });
    expect(P.execBody({ command: 'x', env: bare })).toEqual({
      command: 'x',
      env: { FOO: 'bar' },
    });
  });

  it('names a null env rather than dereferencing it', () => {
    // `Array.isArray(null)` is false and `typeof null` is `'object'`, so a null
    // reaches the constructor lookup and throws a TypeError from inside the
    // refusal — a crash out of the SDK where every other wrong shape gets a
    // ValidationError naming what was passed. `execBody` reads `null` as "no
    // env" and never gets here, which is exactly the problem: this function's
    // safety was a property of its one caller, and the caller can change.
    expect(P.envShape(null)).toBe('null');
    // And the caller's own reading of null is unchanged: absent, not refused.
    const none = null as unknown as Record<string, string>;
    expect(P.execBody({ command: 'x', env: none })).not.toHaveProperty('env');
  });

  it('measures an entry in bytes, as the platform does', () => {
    // A limit counted in characters passes a value the platform then refuses:
    // these are two bytes each, so 2048 of them are 4096 bytes and the entry is
    // over the line once the name and the '=' are added.
    const wide = { K: 'é'.repeat(2048) };
    expect(() => P.execBody({ command: 'x', env: wide })).toThrow(/4096/);
  });
});

describe('snapshotBody', () => {
  it('always sends memory, because false is a request and not an absence', () => {
    expect(P.snapshotBody(false)).toEqual({ memory: false });
    expect(P.snapshotBody(true)).toEqual({ memory: true });
  });

  it('omits an unset name, which is what asks the platform to generate one', () => {
    expect(P.snapshotBody(false, 'before-upgrade')).toEqual({
      memory: false,
      name: 'before-upgrade',
    });
    expect(() => P.snapshotBody(false, '  ')).toThrow(/must not be empty/);
  });
});

describe('openUrlCommand', () => {
  it('picks the browser the image has, in the foreground, and fails loudly without one', () => {
    // Byte for byte the command the Python SDK and the MCP server send, so
    // the three clients open the same browser on the same image (OPL-3705).
    expect(P.openUrlCommand('https://example.com')).toBe(
      'b=$(command -v firefox-esr || command -v firefox || command -v chromium) || ' +
        "{ echo 'no browser (firefox-esr, firefox or chromium) on this image' >&2; exit 127; }; " +
        `nohup "$b" 'https://example.com' >/dev/null 2>&1 &`,
    );
  });

  // Run for real under /bin/sh with a PATH holding only stubs, so what is
  // proved is the choice the shell makes, not the string this file expects.
  describe.skipIf(process.platform === 'win32')('run by a shell', () => {
    const run = async (browsers: string[]) => {
      const dir = await mkdtemp(join(tmpdir(), 'mandala-open-'));
      const log = join(dir, 'opened');
      // nohup is a stub too: a runner's real PATH can hold a real browser.
      await writeFile(join(dir, 'nohup'), '#!/bin/sh\nexec "$@"\n', { mode: 0o755 });
      for (const b of browsers) {
        await writeFile(join(dir, b), `#!/bin/sh\necho "${b} $1" > '${log}'\n`, {
          mode: 0o755,
        });
      }
      const res = spawnSync('/bin/sh', ['-c', P.openUrlCommand('https://example.com/?q=1&r=2')], {
        env: { PATH: dir },
        encoding: 'utf8',
      });
      let opened = '';
      for (let i = 0; i < 100 && browsers.length && !opened; i++) {
        opened = await readFile(log, 'utf8').catch(() => '');
        if (!opened) await new Promise((r) => setTimeout(r, 20));
      }
      await rm(dir, { recursive: true, force: true });
      return { status: res.status, stderr: res.stderr, opened: opened.trim() };
    };

    it('opens chromium where it is the only browser, as on the Omarchy image', async () => {
      expect(await run(['chromium'])).toEqual({
        status: 0,
        stderr: '',
        opened: 'chromium https://example.com/?q=1&r=2',
      });
    });

    it('prefers firefox-esr, then firefox, over chromium', async () => {
      expect((await run(['firefox-esr', 'firefox', 'chromium'])).opened).toBe(
        'firefox-esr https://example.com/?q=1&r=2',
      );
      expect((await run(['firefox', 'chromium'])).opened).toBe(
        'firefox https://example.com/?q=1&r=2',
      );
    });

    it('exits 127 with a sentence when the image has none of the three', async () => {
      const res = await run([]);
      expect(res.status).toBe(127);
      expect(res.stderr).toBe('no browser (firefox-esr, firefox or chromium) on this image\n');
    });
  });

  it('quotes a URL so it reaches the browser as one argument', () => {
    const cmd = P.openUrlCommand("https://x.test/?a=1&b='2'");
    expect(cmd).toContain(`'https://x.test/?a=1&b='\\''2'\\'''`);
  });

  it('refuses what a browser would read as a flag', () => {
    expect(() => P.openUrlCommand('')).toThrow(/must not be empty/);
    expect(() => P.openUrlCommand('   ')).toThrow(/must not be empty/);
    expect(() => P.openUrlCommand('--version')).toThrow(/must not start with/);
  });
});

describe('filesQuery', () => {
  it('refuses a relative path, which has no working directory to be relative to', () => {
    expect(() => P.filesQuery('notes.txt')).toThrow(/must be absolute/);
    expect(P.filesQuery('/home/user/notes.txt')).toEqual({ path: '/home/user/notes.txt' });
  });

  it('accepts a Windows drive-letter path as the absolute path it is', () => {
    // Absolute has two spellings because there are two guest OSes. Requiring a
    // leading '/' made every file on a Windows guest unrepresentable.
    expect(P.filesQuery('C:\\Users\\dev\\out.txt')).toEqual({ path: 'C:\\Users\\dev\\out.txt' });
    expect(P.filesQuery('c:/temp/a.txt')).toEqual({ path: 'c:/temp/a.txt' });
    // C:relative.txt is cmd.exe's "relative to C:'s current directory" — which
    // is exactly the working directory a transfer does not have.
    expect(() => P.filesQuery('C:notes.txt')).toThrow(/must be absolute/);
  });

  it('accepts the other absolute Windows spellings: a UNC share and the \\\\?\\ form', () => {
    // A network-share file on a domain-joined guest is absolute with no drive
    // letter in sight; refusing it re-opened the unrepresentable-file class
    // the drive-letter fix closed.
    expect(P.filesQuery('\\\\fileserver\\share\\out.txt')).toEqual({
      path: '\\\\fileserver\\share\\out.txt',
    });
    expect(P.filesQuery('\\\\?\\C:\\very\\long\\path.txt')).toEqual({
      path: '\\\\?\\C:\\very\\long\\path.txt',
    });
    // A single backslash is still Windows drive-relative, not absolute.
    expect(() => P.filesQuery('\\notes.txt')).toThrow(/must be absolute/);
  });

  it('refuses a lone surrogate, which reaches the guest as a different file', () => {
    // This path rides the query, and `URLSearchParams` — which is what builds
    // it, in transport's `#url` — substitutes a lone surrogate rather than
    // refusing it: `path=/home/user/\ud800.txt` goes out as
    // `%2Fhome%2Fuser%2F%EF%BF%BD.txt`, so the platform is handed a VALID path
    // that is not the one the caller named, reads or writes whatever is at it,
    // and answers as though nothing were wrong. The one shape of bad path the
    // platform cannot refuse for us. The watch route encodes with
    // `encodeURIComponent`, which throws a bare `URIError` on the same input
    // instead — two failures, neither of them the refusal a caller can catch,
    // which is why one guard sits in front of both.
    expect(() => P.filesQuery('/home/user/\ud800.txt')).toThrow(ValidationError);
    expect(() => P.filesQuery('/home/user/\ud800.txt')).toThrow(/must be valid UTF-8/);
    expect(() => P.execBody({ command: 'make', cwd: '/srv/\udfff' })).toThrow(
      /cwd must be valid UTF-8/,
    );
    // A well-formed pair is one code point and is a filename somebody has.
    expect(P.filesQuery('/home/user/😀.txt')).toEqual({ path: '/home/user/😀.txt' });
  });

  it('refuses a control character, and a path past what the guest accepts', () => {
    // The platform refuses both before the path reaches the guest agent — the
    // control characters because a path holding one is not the path it prints
    // as in a log or on somebody's screen, and the length in BYTES rather than
    // characters. Both are knowable here, and a
    // refusal here is a stack trace at the call site rather than a 400.
    expect(() => P.filesQuery('/tmp/a\nb')).toThrow(/cannot contain control characters/);
    expect(() => P.filesQuery('/tmp/a\u007f')).toThrow(/cannot contain control characters/);
    expect(() => P.execBody({ command: 'make', cwd: '/srv/\u0000' })).toThrow(
      /cwd cannot contain control characters/,
    );
    const long = `/${'a'.repeat(4096)}`;
    expect(() => P.filesQuery(long)).toThrow(/at most 4096 bytes/);
    // Counted in bytes, not characters: 2048 two-byte characters is over it.
    expect(() => P.filesQuery(`/${'é'.repeat(2048)}`)).toThrow(/at most 4096 bytes/);
    expect(() => P.filesQuery(`/${'a'.repeat(4095)}`)).not.toThrow();
  });
});

describe('screenshotQuery shaping', () => {
  it('leaves every call that predates the shape byte-for-byte alone', () => {
    expect(P.screenshotQuery(undefined, undefined, {})).toBeUndefined();
    expect(P.screenshotQuery(320, true, {})).toEqual({ w: 320, fresh: 1 });
  });

  it('spells a region the way the platform reads it', () => {
    expect(
      P.screenshotQuery(undefined, false, { region: { x: 0, y: 5, width: 1, height: 2 } }),
    ).toEqual({ region: '0,5,1,2' });
    for (const bad of [
      { x: -1, y: 0, width: 1, height: 1 },
      { x: 0, y: 0, width: 0, height: 1 },
      { x: 0, y: 0, width: 1, height: 1.5 },
      { x: 0, y: 0, width: 1 },
      '0,0,1,1',
    ]) {
      expect(() =>
        P.screenshotQuery(undefined, false, { region: bad as unknown as P.ScreenshotRegion }),
      ).toThrow(ValidationError);
    }
  });

  it('takes a scale in (0, 1], never beside a width', () => {
    expect(P.screenshotQuery(undefined, false, { scale: 1 })).toEqual({ scale: 1 });
    expect(P.screenshotQuery(undefined, false, { scale: 0.25 })).toEqual({ scale: 0.25 });
    for (const bad of [0, -0.5, 1.01, Number.NaN, Number.POSITIVE_INFINITY, '0.5']) {
      expect(() =>
        P.screenshotQuery(undefined, false, { scale: bad as unknown as number }),
      ).toThrow(ValidationError);
    }
    expect(() => P.screenshotQuery(320, false, { scale: 0.5 })).toThrow(/not both/);
  });

  it('takes the three spellings of an encoding and nothing else', () => {
    for (const format of P.SCREENSHOT_FORMATS) {
      expect(P.screenshotQuery(undefined, false, { format })).toEqual({ format });
    }
    expect(() =>
      P.screenshotQuery(undefined, false, { format: 'webp' as unknown as P.ScreenshotFormat }),
    ).toThrow(/format must be one of/);
  });

  it('takes a quality only where the answer will be a JPEG', () => {
    // The platform's rule: JPEG when format says so, or when it says nothing
    // and a width was given.
    expect(P.screenshotQuery(undefined, false, { format: 'jpeg', quality: 1 })).toEqual({
      format: 'jpeg',
      quality: 1,
    });
    expect(P.screenshotQuery(undefined, false, { format: 'jpg', quality: 100 })).toEqual({
      format: 'jpg',
      quality: 100,
    });
    expect(P.screenshotQuery(320, false, { quality: 50 })).toEqual({ w: 320, quality: 50 });
    expect(() => P.screenshotQuery(undefined, false, { quality: 50 })).toThrow(/JPEG only/);
    expect(() => P.screenshotQuery(320, false, { format: 'png', quality: 50 })).toThrow(
      /JPEG only/,
    );
    for (const bad of [0, 101, 50.5]) {
      expect(() => P.screenshotQuery(undefined, false, { format: 'jpeg', quality: bad })).toThrow(
        /1 to 100/,
      );
    }
  });
});

describe('screenshotQuery', () => {
  it('distinguishes no width from a zero one', () => {
    // Truthiness silently converted screenshot(0) — the natural result of a
    // miscomputed thumbnail scale — into the full-resolution call.
    expect(P.screenshotQuery()).toBeUndefined();
    expect(P.screenshotQuery(320)).toEqual({ w: 320 });
    expect(() => P.screenshotQuery(0)).toThrow(/positive/);
    expect(() => P.screenshotQuery(-5)).toThrow(/positive/);
  });

  it('refuses a width the API could only answer with a 400', () => {
    // `w` is parsed as an integer on the other end, so a fractional width — what
    // a miscomputed scale actually produces — and one large enough to serialise
    // in exponent form are both round trips that can only fail. Refused with the
    // argument that caused them instead.
    expect(() => P.screenshotQuery(320.5)).toThrow(/whole number/);
    expect(() => P.screenshotQuery(320.5, true)).toThrow(/whole number/);
    expect(() => P.screenshotQuery(1e21)).toThrow(/whole number/);
    expect(() => P.screenshotQuery(1e21, true)).toThrow(/whole number/);
  });

  it('asks for an uncached frame only when told to', () => {
    // The bare call builds the URL it built before `fresh` existed — an empty
    // object here would put a '?' on every screenshot the SDK has ever taken.
    expect(P.screenshotQuery(undefined, false)).toBeUndefined();
    expect(P.screenshotQuery(undefined, true)).toEqual({ fresh: 1 });
    expect(P.screenshotQuery(320, false)).toEqual({ w: 320 });
  });

  it('sends a width together with fresh, which the API honours', () => {
    // This pair used to be refused client-side, which left "a cheap thumbnail of
    // what the screen looks like NOW" unaskable through this SDK at all. The API
    // builds the downscaled image from a capture taken after the request
    // arrived when both are present, so both go on the wire.
    // Two widths, so reinstating the refusal for a band of them would still be
    // caught: one throw restored below 320 would pass a single-width assertion.
    expect(P.screenshotQuery(320, true)).toEqual({ w: 320, fresh: 1 });
    expect(P.screenshotQuery(64, true)).toEqual({ w: 64, fresh: 1 });
    expect(P.screenshotQuery(1920, true)).toEqual({ w: 1920, fresh: 1 });
  });

  it('checks the width even alongside fresh', () => {
    // A width error, not a combination error: the width is validated before the
    // flag is looked at, so a miscomputed scale still names itself.
    expect(() => P.screenshotQuery(0, true)).toThrow(/positive/);
    expect(() => P.screenshotQuery(Number.NaN, true)).toThrow(/positive/);
  });
});

describe('startQuery', () => {
  it('sends nothing for an ordinary start, which is the default', () => {
    expect(P.startQuery()).toEqual({});
    expect(P.startQuery(false)).toEqual({});
  });

  it('spells resume_only as the documented literal true', () => {
    expect(P.startQuery(true)).toEqual({ resume_only: 'true' });
  });

  it('refuses non-booleans rather than silently changing start behavior', () => {
    for (const bad of ['false', 'true', 0, 1, null, new Boolean(false)]) {
      expect(() => P.startQuery(bad as unknown as boolean)).toThrow(ValidationError);
      expect(() => P.startQuery(bad as unknown as boolean)).toThrow(/resumeOnly/);
    }
  });
});

describe('stopQuery', () => {
  it('sends nothing for the graceful stop, which is the default', () => {
    expect(P.stopQuery()).toEqual({});
    expect(P.stopQuery(false)).toEqual({});
  });

  it("spells force the one way the daemon reads: 'true'", () => {
    // Compared as a string against "true" by the platform. Anything else — 1, yes,
    // TRUE — is a graceful stop reporting success, which is the failure the
    // caller reached for force to escape.
    expect(P.stopQuery(true)).toEqual({ force: 'true' });
  });
});

describe('deleteQuery', () => {
  it('sends nothing when the snapshots are being kept', () => {
    expect(P.deleteQuery({})).toEqual({});
    expect(P.deleteQuery({ deleteSnapshots: false })).toEqual({});
  });

  it('refuses a purge with no fingerprint to bind it to', () => {
    expect(() => P.deleteQuery({ deleteSnapshots: true })).toThrow(/holdings\(\)/);
  });

  it('binds the purge to the set that was read', () => {
    expect(P.deleteQuery({ deleteSnapshots: true, expect: 'abc' })).toEqual({
      snapshots: 'delete',
      expect: 'abc',
    });
  });
});

describe('scheduleBody', () => {
  it('bounds the clock', () => {
    expect(() => P.scheduleBody({ enabled: true, hour: 24 })).toThrow(/0-23/);
    // `tz` was the one field in this builder taken as given, between two that
    // are range-checked. TypeScript refuses these; this file is what a
    // JavaScript caller gets instead of `"[object Object]"` on the wire.
    for (const tz of [{}, 42, ['UTC'], null, true]) {
      expect(() => P.scheduleBody({ enabled: true, tz: tz as unknown as string })).toThrow(
        /tz must be a string/,
      );
    }
    expect(P.scheduleBody({ enabled: true, tz: 'Europe/London' }).tz).toBe('Europe/London');
    expect(() => P.scheduleBody({ enabled: true, hour: 4, minute: 60 })).toThrow(/0-59/);
    expect(P.scheduleBody({ enabled: true, hour: 4 })).toEqual({
      enabled: true,
      hour: 4,
      minute: 0,
      tz: 'UTC',
    });
  });
});

describe('windowBody', () => {
  it('rejects an action the platform has no verb for', () => {
    expect(() => P.windowBody({ action: 'wiggle' as never })).toThrow(/one of/);
  });

  it('refuses a size that is not a positive integer, the way every other shape field is', () => {
    // finiteIf only stops a NaN becoming JSON null. A window -5.5 pixels wide is
    // as knowable a mistake as `cpu: -1`, and createBody, moveBody and
    // updateBody all draw the line here — this builder was the outlier, and
    // `{ action: 'resize', width: -5.5, height: 0 }` went on the wire.
    for (const width of [-5.5, 0, -1, 320.5]) {
      expect(() => P.windowBody({ action: 'resize', width }), String(width)).toThrow(
        /width must be a positive integer/,
      );
    }
    expect(() => P.windowBody({ action: 'resize', height: 0 })).toThrow(
      /height must be a positive integer/,
    );
    expect(P.windowBody({ action: 'resize', width: 1280, height: 720 })).toEqual({
      action: 'resize',
      width: 1280,
      height: 720,
    });
  });

  it('still takes a negative origin, which a second monitor really has', () => {
    // x and y are NOT sizes. A display left of the primary puts its windows at a
    // negative origin, so the positive-integer rule would refuse a correct move.
    expect(P.windowBody({ action: 'move', x: -1920, y: -12 })).toEqual({
      action: 'move',
      x: -1920,
      y: -12,
    });
  });
});

describe('agentBody', () => {
  it('refuses an empty prompt', () => {
    expect(() => P.agentBody({ prompt: '  ', stream: true })).toThrow(/must not be empty/);
  });
});

describe('computerPayload', () => {
  it('unwraps a create that built a machine which would not boot', () => {
    // Read as an ordinary computer the envelope is a computer with no id: the id
    // the platform went out of its way to return is the one thing dropped.
    const out = P.computerPayload({
      computer: { id: 'vm-1', status: 'stopped' },
      start_error: 'no host had room',
    });
    expect(out.id).toBe('vm-1');
    expect(out.start_error).toBe('no host had room');
  });

  it('leaves a plain computer alone', () => {
    expect(P.computerPayload({ id: 'vm-1' })).toEqual({ id: 'vm-1' });
  });

  it('does not invent a start_error key the platform never sent', () => {
    // raw claims to be the response verbatim; a `start_error: undefined` key
    // showing up in Object.keys() would not be.
    expect(P.computerPayload({ computer: { id: 'vm-1' } })).toEqual({ id: 'vm-1' });
  });

  it('answers with an empty record for a body that is not one', () => {
    expect(P.computerPayload(null)).toEqual({});
    expect(P.computerPayload([1, 2])).toEqual({});
  });
});

describe('path encoding', () => {
  it('encodes ids, so a stray slash cannot become another path segment', () => {
    expect(P.computer('a/b')).toBe('computers/a%2Fb');
    expect(P.snapshot('a b')).toBe('snapshots/a%20b');
    expect(P.windowPath('vm-1', '0x1?x')).toBe('computers/vm-1/windows/0x1%3Fx');
  });

  it('refuses an empty id rather than aiming at the collection route', () => {
    // encodeURIComponent('') is '', so an empty id does not 404 — it produces
    // `computers/`, and a get then decodes the whole listing as one computer.
    expect(() => P.computer('')).toThrow(/computer id must not be empty/);
    expect(() => P.snapshot('')).toThrow(/snapshot id must not be empty/);
    expect(() => P.windowPath('vm-1', '')).toThrow(/window id must not be empty/);
  });

  it('refuses dot-segment ids before URL parsing can rewrite the route', () => {
    expect(() => P.computer('.')).toThrow(/computer id/);
    expect(() => P.computer('..')).toThrow(/computer id/);
    expect(() => P.snapshot('..')).toThrow(/snapshot id/);
    expect(() => P.windowPath('vm-1', '.')).toThrow(/window id/);
  });

  it('refuses a lone surrogate as a ValidationError, not a bare URIError', () => {
    // `encodeURIComponent('\ud800')` throws `URIError: URI malformed`, which
    // names neither the argument nor the call, and is not the class every other
    // refusal on this surface is caught as — a CLI that prints a ValidationError
    // as a sentence would print this one as a stack trace. `clipboardBody` and
    // the watch paths in events.ts already draw this line.
    for (const id of ['\ud800', 'vm-\udfff', 'a\ud800b']) {
      expect(() => P.computer(id), JSON.stringify(id)).toThrow(ValidationError);
      expect(() => P.computer(id), JSON.stringify(id)).toThrow(/computer id must be valid UTF-8/);
    }
    expect(() => P.snapshot('\ud800')).toThrow(/snapshot id must be valid UTF-8/);
    expect(() => P.windowPath('vm-1', '\ud800')).toThrow(/window id must be valid UTF-8/);
    // A well-formed pair is one Unicode scalar value and still encodes.
    expect(P.computer('vm-😀')).toBe('computers/vm-%F0%9F%98%80');
  });
});

describe('finite numbers', () => {
  // A NaN passes every range check written as a comparison, and JSON.stringify
  // then writes it as `null` — which the platform reads as the field's zero
  // value. The call succeeds, at the wrong place, and nothing says so.
  it('refuses a NaN duration, which both range checks let through', () => {
    expect(() => P.waitBody(Number.NaN)).toThrow(/finite number/);
    expect(() => P.holdKeyBody(['ctrl'], Number.NaN)).toThrow(/finite number/);
    expect(() => P.waitBody(Number.POSITIVE_INFINITY)).toThrow(/finite number/);
  });

  it('refuses a NaN coordinate, which would click the corner of the screen', () => {
    expect(() => P.pointerBody('move', Number.NaN, 5)).toThrow(/finite number/);
    expect(() => P.clickBody('left_click', 5, Number.NaN)).toThrow(/finite number/);
    expect(() => P.buttonBody('left_mouse_down', Number.NaN, 5)).toThrow(/finite number/);
    expect(() => P.dragBody(Number.NaN, 5)).toThrow(/finite number/);
    expect(() => P.dragBody(1, 2, 3, Number.NaN)).toThrow(/finite number/);
  });

  // The platform reads x and y as whole pixels and answers a fraction with a
  // 400 (OPL-5973); the Python SDK and the MCP server refuse the same values.
  it('refuses a fractional coordinate on every pointer action, before sending it', () => {
    expect(() => P.pointerBody('move', 100.5, 200)).toThrow(ValidationError);
    expect(() => P.pointerBody('move', 100, 200.25)).toThrow(/whole number of pixels/);
    expect(() => P.clickBody('left_click', 100.5, 200)).toThrow(/whole number of pixels/);
    expect(() => P.buttonBody('left_mouse_up', 1, 0.5)).toThrow(/whole number of pixels/);
    expect(() => P.dragBody(10.5, 5)).toThrow(/whole number of pixels/);
    expect(() => P.dragBody(10, 5, 1.5, 2)).toThrow(/whole number of pixels/);
    expect(() => P.scrollBody({ direction: 'down', amount: 1, x: 3.5, y: 4 })).toThrow(
      /whole number of pixels/,
    );
    // Whole numbers, negative ones included, go through unchanged.
    expect(P.pointerBody('move', -5, 0)).toEqual({ action: 'move', x: -5, y: 0 });
    expect(P.clickBody('left_click', 100, 200)).toEqual({ action: 'left_click', x: 100, y: 200 });
  });

  it('refuses a fractional or out-of-range window move or resize', () => {
    expect(() => P.windowBody({ action: 'move', x: 1.5, y: 2 })).toThrow(/whole number of pixels/);
    expect(() => P.windowBody({ action: 'move', x: 1, y: 32768 })).toThrow(/-32768 to 32767/);
    expect(() => P.windowBody({ action: 'move', x: -32769, y: 0 })).toThrow(/-32768 to 32767/);
    expect(() => P.windowBody({ action: 'resize', width: 32768, height: 10 })).toThrow(
      /1 to 32767/,
    );
    expect(() => P.windowBody({ action: 'resize', width: 10.5, height: 10 })).toThrow(
      /positive integer/,
    );
    expect(P.windowBody({ action: 'move', x: -32768, y: 32767 })).toEqual({
      action: 'move',
      x: -32768,
      y: 32767,
    });
    expect(P.windowBody({ action: 'resize', width: 32767, height: 1 })).toEqual({
      action: 'resize',
      width: 32767,
      height: 1,
    });
  });

  it('refuses a NaN amount, max_steps, timeout or window geometry', () => {
    expect(() => P.scrollBody({ direction: 'down', amount: Number.NaN })).toThrow(/finite number/);
    expect(() => P.agentBody({ prompt: 'go', stream: true, maxSteps: Number.NaN })).toThrow(
      /positive integer/,
    );
    expect(() => P.execBody({ command: 'ls', timeoutS: Number.NaN })).toThrow(/finite number/);
    expect(() => P.windowBody({ action: 'move', x: Number.NaN, y: 2 })).toThrow(/finite number/);
  });

  it('refuses an agent step count the platform cannot execute', () => {
    for (const maxSteps of [0, -1, 1.5]) {
      expect(() => P.agentBody({ prompt: 'go', stream: true, maxSteps })).toThrow(
        /positive integer/,
      );
    }
  });

  it('refuses an agent step count past the ceiling, and takes the ceiling itself', () => {
    // Mirrored from the platform (OPL-4862): the Python SDK and the MCP server
    // already refuse this before the call, and this one sent it to be told 400.
    expect(P.MAX_AGENT_STEPS).toBe(100);
    expect(P.agentBody({ prompt: 'go', stream: true, maxSteps: P.MAX_AGENT_STEPS })).toEqual({
      prompt: 'go',
      max_steps: P.MAX_AGENT_STEPS,
      stream: true,
    });
    expect(() =>
      P.agentBody({ prompt: 'go', stream: true, maxSteps: P.MAX_AGENT_STEPS + 1 }),
    ).toThrow(/at most 100/);
    expect(() => P.agentBody({ prompt: 'go', stream: true, maxSteps: 500 })).toThrow(
      /maxSteps is 500; the platform accepts at most 100/,
    );
  });

  it('still takes the zeros and the ordinary values', () => {
    expect(P.pointerBody('move', 0, 0)).toEqual({ action: 'move', x: 0, y: 0 });
    expect(P.waitBody(0.5)).toEqual({ action: 'wait', duration: 0.5 });
    expect(P.scrollBody({ direction: 'down', amount: 1 }).amount).toBe(1);
  });

  it('refuses a scroll amount the platform would not take as asked', () => {
    // 0 became the platform's default of 3, and 2.5 went on the wire (OPL-5520).
    for (const amount of [0, -1, 2.5, 51]) {
      expect(() => P.scrollBody({ direction: 'down', amount })).toThrow(ValidationError);
      expect(() => P.scrollBody({ direction: 'down', amount })).toThrow(/1 to 50/);
    }
    expect(P.scrollBody({ direction: 'down', amount: 50 }).amount).toBe(50);
  });
});

describe('rangeHeader', () => {
  it('sends nothing at all for a whole-file read', () => {
    expect(P.rangeHeader()).toBeUndefined();
    expect(P.rangeHeaders()).toBeUndefined();
  });

  it('spells an offset and a length as an inclusive bytes= window', () => {
    // The off-by-one everybody writes once: last-byte-pos is inclusive, so a
    // 1024-byte window from 0 ends at 1023 and asking for 1024 reads one byte
    // too many.
    expect(P.rangeHeader(0, 1024)).toBe('bytes=0-1023');
    expect(P.rangeHeader(1024, 1024)).toBe('bytes=1024-2047');
    expect(P.rangeHeaders(100, 1)).toEqual({ Range: 'bytes=100-100' });
  });

  it('leaves an open-ended window open', () => {
    expect(P.rangeHeader(1048576)).toBe('bytes=1048576-');
    expect(P.rangeHeader(0)).toBe('bytes=0-');
  });

  it('reads a negative offset as the tail, in the spelling that stays one', () => {
    // `bytes=-N` and not `bytes=(total-N)-`: the suffix form is anchored at the
    // END, which is what keeps an over-long tail the tail of the file.
    expect(P.rangeHeader(-4096)).toBe('bytes=-4096');
  });

  it('takes a length with no offset as the first bytes of the file', () => {
    expect(P.rangeHeader(undefined, 512)).toBe('bytes=0-511');
  });

  it('refuses a tail with a length, which no byte range can express', () => {
    expect(() => P.rangeHeader(-100, 10)).toThrow(/cannot also take a length/);
  });

  it('refuses a window of no bytes, which is a 416 rather than an empty answer', () => {
    expect(() => P.rangeHeader(0, 0)).toThrow(/at least one byte/);
    expect(() => P.rangeHeader(10, -5)).toThrow(/at least one byte/);
  });

  it('refuses positions that are not whole numbers of bytes', () => {
    // A NaN reaches the header as the string "NaN", which the platform refuses
    // with a 400 a round trip later; a float reads as a byte position nothing
    // has.
    expect(() => P.rangeHeader(Number.NaN)).toThrow(/whole number of bytes/);
    expect(() => P.rangeHeader(1.5)).toThrow(/whole number of bytes/);
    expect(() => P.rangeHeader(0, Number.POSITIVE_INFINITY)).toThrow(/whole number of bytes/);
    expect(() => P.rangeHeader(Number.MAX_SAFE_INTEGER, 2)).toThrow(/whole number of bytes/);
  });
});

/**
 * The bodies a JavaScript caller can reach that TypeScript's overloads refuse.
 *
 * All of it one shape of mistake: this surface puts an optional positional
 * argument in front of `CallOptions`, and every other input method takes
 * `CallOptions` last, so `{ signal }` in the natural place binds to the
 * positional instead. Nothing threw, the gesture was sent, and the only thing
 * lost was the ability to cancel it — see OPL-4215.
 */
describe('an options object in a positional slot', () => {
  it('refuses a CallOptions bound to click() modifiers, rather than clicking uncancellably', () => {
    // `{ signal }.length` is undefined, so no `text` went on the wire and the
    // click was sent exactly as if no modifiers had been asked for.
    expect(() => P.clickBody('left_click', 100, 200, { signal: undefined } as never)).toThrow(
      /must be an array of key names/,
    );
    expect(() => P.clickBody('left_click', 100, 200, ['shift'])).not.toThrow();
    expect(P.clickBody('left_click', 100, 200).text).toBeUndefined();
  });

  it('refuses a non-string inside the modifier list too', () => {
    expect(() => P.clickBody('left_click', 1, 2, [null as never])).toThrow(/must be a string/);
  });

  it('refuses a CallOptions bound to scroll() modifiers, with advice scroll can take', () => {
    // The click advice is not merely unhelpful here, it is impossible: `scroll`
    // takes its modifiers as a NAMED option, so the positional slot the click
    // message describes does not exist on it.
    const bad = () =>
      P.scrollBody({ direction: 'down', amount: 3, modifiers: { signal: undefined } as never });
    expect(bad).toThrow(/scroll\(\) modifiers must be an array of key names/);
    expect(bad).toThrow(/already an option here/);
    expect(bad).not.toThrow(/click\(x, y/);
  });

  it('names the click method the caller actually called', () => {
    // Five methods reach `clickBody`, and a message naming `click()` at a
    // `rightClick` call site sends the reader to the wrong line.
    expect(() => P.clickBody('right_click', 1, 2, {} as never)).toThrow(/right_click\(x, y/);
    expect(() => P.clickBody('double_click', 1, 2, {} as never)).toThrow(/double_click\(x, y/);
  });

  it('refuses a key windowAction() geometry does not have, rather than sending it', () => {
    // The builder spreads its argument onto the body, so an options object
    // bound to `geometry` reached the platform as part of the request.
    const { signal } = new AbortController();
    expect(() => P.windowBody({ action: 'close', signal } as never)).toThrow(
      /geometry takes only x, y, width, height/,
    );
    expect(P.windowBody({ action: 'close' })).toEqual({ action: 'close' });
    expect(P.windowBody({ action: 'move', x: 300, y: 200 })).toEqual({
      action: 'move',
      x: 300,
      y: 200,
    });
  });

  it('takes an undefined value, which was never going to reach the wire anyway', () => {
    // Presence is not a value. The builder drops undefined keys on the way out,
    // so refusing one turns away a request that was correct — and a caller
    // spreading a partly-filled object is the same population the guard is for.
    expect(P.windowBody({ action: 'close', signal: undefined } as never)).toEqual({
      action: 'close',
    });
    expect(P.windowBody({ action: 'move', x: 1, y: 2, width: undefined })).toEqual({
      action: 'move',
      x: 1,
      y: 2,
    });
  });
});

/**
 * The builders that trimmed a value they had not checked was a string.
 *
 * Each of these failed closed — a `TypeError` from inside this SDK naming
 * neither the argument nor the call, which is the thing `requireString` exists
 * to end. `snapshotBody` and `createBody`'s own `name` were already right;
 * these were the ones the sweep missed (OPL-4215).
 */
describe('strings refused rather than trimmed unchecked', () => {
  it('names the argument when clone() is given an options object as a name', () => {
    expect(() => P.nameBody({ signal: undefined } as never)).toThrow(/name must be a string/);
    expect(P.nameBody('copy')).toEqual({ name: 'copy' });
    expect(P.nameBody()).toEqual({});
    expect(() => P.nameBody('   ')).toThrow(/must not be empty/);
  });

  it('names the argument when an update carries a non-string name', () => {
    expect(() => P.updateBody({ name: 42 as never })).toThrow(/name must be a string/);
  });

  it('names the argument when an agent run carries a non-string prompt', () => {
    expect(() => P.agentBody({ prompt: 42 as never, stream: false })).toThrow(
      /prompt must be a string/,
    );
  });

  it('names the argument when an agent run carries a non-string system or model', () => {
    // Same hole createBody closed for size/template/resolution: a JS object or
    // number passed through omitUndefined into JSON.stringify and reached the
    // platform as a JSON value where a string was meant (OPL-4215 leftover).
    expect(() => P.agentBody({ prompt: 'go', stream: false, system: 1 as never })).toThrow(
      /system must be a string/,
    );
    expect(() =>
      P.agentBody({ prompt: 'go', stream: false, model: { id: 'claude' } as never }),
    ).toThrow(/model must be a string/);
    expect(
      P.agentBody({ prompt: 'go', stream: false, system: 'be brief', model: 'claude' }),
    ).toEqual({ prompt: 'go', system: 'be brief', model: 'claude', stream: false });
  });

  it('refuses a create whose size, template or resolution is not a string', () => {
    // Not trimmed, so none of these threw locally: they passed through
    // `omitUndefined` into `JSON.stringify` and reached the platform as a JSON
    // object where a name was meant.
    expect(() => P.createBody({ size: { cpu: 2 } as never })).toThrow(/size must be a string/);
    expect(() => P.createBody({ template: 7 as never })).toThrow(/template must be a string/);
    expect(() => P.createBody({ resolution: [] as never })).toThrow(/resolution must be a string/);
    // `size` and `template` are mutually exclusive, so the valid case is one
    // of each rather than both.
    expect(P.createBody({ size: 'small' }).size).toBe('small');
    expect(P.createBody({ template: 'base', resolution: '1920x1080x24' }).template).toBe('base');
  });
});

describe('the chord itself', () => {
  it('refuses a bare string, which spreads into one key per character', () => {
    // `holdKey('shift', 1)` from JavaScript: a string is iterable, so `[...keys]`
    // was `['s','h','i','f','t']` — five keys held down, none of them the one
    // that was asked for, and nothing anywhere said so.
    expect(() => P.holdKeyBody('shift' as never, 1)).toThrow(/not a bare string/);
    expect(() => P.keyBody('ctrl' as never)).toThrow(/array of key names/);
  });

  it('refuses an empty key name, which is not a key', () => {
    expect(() => P.keyBody(['ctrl', ''])).toThrow(/one was empty/);
    expect(() => P.holdKeyBody(['shift', ''], 1)).toThrow(/one was empty/);
  });

  it('refuses a non-string keystroke rather than serializing it', () => {
    expect(() => P.keyBody(['ctrl', 3 as never])).toThrow(/must be a string/);
  });

  it('still takes the chords that were always valid', () => {
    expect(P.keyBody(['ctrl', 'c'])).toEqual({ action: 'key', keys: ['ctrl', 'c'] });
    expect(P.holdKeyBody(['shift'], 2)).toEqual({
      action: 'hold_key',
      keys: ['shift'],
      duration: 2,
    });
  });
});

describe.each([false, true])('exec timeout decoding with background=%s', (background) => {
  it.each([0.5, 1.5, 600.5])('refuses fractional timeout %s before serialization', (timeoutS) => {
    expect(() => P.execBody({ command: 'true', background, timeoutS })).toThrow(ValidationError);
  });

  it.each([1, 300, 600])('preserves whole timeout %s', (timeoutS) => {
    expect(P.execBody({ command: 'true', background, timeoutS }).timeout_s).toBe(timeoutS);
  });

  it.each([true, false, null, '1', Number.NaN, Infinity, -Infinity, 0, -1])(
    'refuses malformed or nonpositive timeout %s',
    (timeoutS) => {
      expect(() =>
        P.execBody({ command: 'true', background, timeoutS: timeoutS as number }),
      ).toThrow(/timeoutS/);
    },
  );

  it('applies the server ceiling only to foreground commands', () => {
    const args = { command: 'true', background, timeoutS: 601 };
    if (background) expect(P.execBody(args).timeout_s).toBe(601);
    else expect(() => P.execBody(args)).toThrow(/no greater than 600/);
  });
});
