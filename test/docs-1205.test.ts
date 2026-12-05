/**
 * Documentation the 12-05 SDK audit found stale against the platform: webhook
 * disable reasons and the creator pause, the unverified-email refusal on
 * webhook changes, the 4 KiB minimum retained charge, a schedule's thread, and
 * the exec command limit and background awake rule.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sources = new Map<string, string>();
const read = (file: string): string => {
  let text = sources.get(file);
  if (text === undefined) {
    text = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
    sources.set(file, text);
  }
  return text;
};

/** The docblock directly above `declaration` in `file`, flattened to one line. */
function doc(file: string, declaration: string): string {
  const source = read(file);
  const at = source.indexOf(declaration);
  expect(at, declaration).toBeGreaterThan(0);
  const close = source.lastIndexOf('*/', at);
  expect(source.slice(close + 2, at).trim(), declaration).toBe('');
  return source
    .slice(source.lastIndexOf('/**', close), close)
    .replace(/\s*\*\s*/g, ' ')
    .replace(/\s+/g, ' ');
}

describe('webhook docs', () => {
  it('name every security disable reason, and the OAuth refresh reuse behind key_revoked', () => {
    const reason = doc('models.ts', '  disabledReason?: string;');
    for (const word of [
      'creator_removed',
      'key_revoked',
      'session_revoked',
      'pre_verification',
      'reset_unproven_identity',
    ]) {
      expect(reason).toContain(`\`${word}\``);
    }
    expect(reason).toMatch(/refresh token was used again/);
    expect(reason).toMatch(/None of these five comes back on its own/);
  });

  it('say an enabled subscription is paused while its creator is suspended', () => {
    expect(doc('models.ts', '  enabled: boolean;\n  /**\n   * Why {@link enabled}')).toMatch(
      /paused: the person this subscription answers for is suspended/,
    );
    expect(doc('models.ts', '  state: string;\n  /** How many times it has been sent.')).toMatch(
      /paused: the person this subscription answers for is suspended/,
    );
  });

  it('say create, retarget, re-enable and rotate wait for a verified email', () => {
    for (const declaration of [
      '  async create(args: P.WebhookCreateArgs',
      '  async update(\n    webhookId: string,\n    args: P.WebhookUpdateArgs',
      '  async rotate(webhookId: string',
    ]) {
      expect(doc('resources.ts', declaration)).toMatch(
        /PermissionDeniedError` whose message begins `Verify your email before`/,
      );
    }
  });
});

describe('retained store docs', () => {
  it('say every object is charged at least 4 KiB while listed sizes stay exact', () => {
    expect(doc('results.ts', 'export type RetainedQuota = {')).toMatch(/at least 4 KiB/);
    expect(doc('results.ts', '  bytes: number;\n  /**\n   * The workspace')).toMatch(
      /exact size.*at least 4 KiB/,
    );
    expect(
      doc('artifacts.ts', '  size: number;\n  /**\n   * The workspace it was recorded in'),
    ).toMatch(/exact size.*at least 4 KiB/);
  });

  it('no longer promise that capacity always clears by itself', () => {
    const reason = doc('errors.ts', 'export type RetainedOutputReason');
    expect(reason).not.toMatch(/which clears by itself/);
    expect(reason).toMatch(/equal share/);
  });
});

describe('agent schedule docs', () => {
  it('say a null thread keeps no thread, and a full one moves to a new id', () => {
    const field = doc('schedules.ts', '  threadId: string | null;');
    expect(field).not.toMatch(/a new thread each time/);
    expect(field).toMatch(/keeps no thread/);
    expect(field).toMatch(/names the new one/);
    expect(doc('schedules.ts', '  threadId?: string | null;')).toMatch(/keeps no thread/);
  });
});

describe('exec docs', () => {
  it('give the 64 KiB command limit and the cmd.exe limit', () => {
    const exec = doc('computer.ts', '  async exec(\n');
    expect(exec).toMatch(/65536 bytes/);
    expect(exec).toMatch(/8191 characters/);
    expect(doc('computer.ts', '  async execBackground(')).toMatch(/64 KiB/);
  });

  it('say a background command keeps the computer awake for its first hour only', () => {
    const background = doc('computer.ts', '  async execBackground(');
    expect(background).toMatch(/FIRST HOUR only/);
    expect(background).toMatch(/never-suspend slots/);
    expect(background).toMatch(/idleSuspendMin: 0/);
  });
});
