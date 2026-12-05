/**
 * The guest token setting: reading whether programs on a computer may fetch a
 * guest token, and the owner's switch that revokes every token it holds.
 */

import { describe, expect, it } from 'vitest';
import { Client, MandalaError, ValidationError } from '../src/index.js';
import {
  BASE,
  type Call,
  COMPUTER,
  GUEST_TOKEN_SETTING,
  json,
  type Responder,
  recorder,
} from './harness.js';

function client(respond: Responder) {
  const rec = recorder(respond);
  return { rec, client: new Client({ apiKey: 'com_test', baseUrl: BASE, fetch: rec.fetch }) };
}

const onGuestToken =
  (answer: (call: Call) => unknown): Responder =>
  (call) =>
    call.path.endsWith('/guest-token') ? json(answer(call)) : json(COMPUTER);

describe('guest token setting', () => {
  it('reads the setting', async () => {
    const { client: c, rec } = client(onGuestToken(() => GUEST_TOKEN_SETTING));
    const vm = await c.computers.get('vm-1');
    expect(await vm.guestTokenSetting()).toEqual({
      enabled: true,
      activeTokens: 2,
      tokenUrl: 'http://10.100.0.1:17842/identity/token',
      raw: GUEST_TOKEN_SETTING,
    });
    expect(rec.last()).toMatchObject({ method: 'GET', path: '/computers/vm-1/guest-token' });
  });

  it('turns it off and reports how many tokens that revoked', async () => {
    const { client: c, rec } = client(
      onGuestToken((call) => ({
        ...GUEST_TOKEN_SETTING,
        enabled: (call.body as { enabled: boolean }).enabled,
        active_tokens: 0,
        revoked: 3,
      })),
    );
    const vm = await c.computers.get('vm-1');
    const change = await vm.setGuestTokenEnabled(false);
    expect(rec.last()).toMatchObject({
      method: 'PUT',
      path: '/computers/vm-1/guest-token',
      body: { enabled: false },
    });
    expect(change).toMatchObject({ enabled: false, activeTokens: 0, revoked: 3 });
  });

  it('refuses a non-boolean switch before sending it', async () => {
    const { client: c, rec } = client(onGuestToken(() => GUEST_TOKEN_SETTING));
    const vm = await c.computers.get('vm-1');
    const before = rec.calls.length;
    await expect(vm.setGuestTokenEnabled('no' as unknown as boolean)).rejects.toThrow(
      ValidationError,
    );
    expect(rec.calls.length).toBe(before);
  });

  it('refuses an answer whose enabled cannot be read, rather than guessing', async () => {
    for (const enabled of ['true', 1, null, undefined]) {
      const { client: c } = client(onGuestToken(() => ({ ...GUEST_TOKEN_SETTING, enabled })));
      const vm = await c.computers.get('vm-1');
      await expect(vm.guestTokenSetting()).rejects.toThrow(
        'expected the guest token setting to say whether it is enabled',
      );
    }
  });

  it('refuses an answer without its count or address', async () => {
    for (const bad of [
      { ...GUEST_TOKEN_SETTING, active_tokens: -1 },
      { ...GUEST_TOKEN_SETTING, active_tokens: '2' },
      { ...GUEST_TOKEN_SETTING, token_url: '' },
      {},
    ]) {
      const { client: c } = client(onGuestToken(() => bad));
      const vm = await c.computers.get('vm-1');
      await expect(vm.guestTokenSetting()).rejects.toThrow(MandalaError);
    }
  });

  it('refuses a change that does not say how many tokens it revoked', async () => {
    const { client: c } = client(onGuestToken(() => ({ ...GUEST_TOKEN_SETTING, enabled: false })));
    const vm = await c.computers.get('vm-1');
    await expect(vm.setGuestTokenEnabled(false)).rejects.toThrow(
      'expected the guest token setting to carry its revoked count',
    );
  });
});
