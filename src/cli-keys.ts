/**
 * `mandala whoami`, `mandala api-keys list | create | revoke` and
 * `mandala logout` (platform OPL-5053).
 *
 * The three `api-keys` verbs need the calling key to be allowed to manage keys,
 * which only a dashboard session turns on (the key's menu → Allow managing
 * keys). Without it the platform answers 403 with a sentence that says exactly
 * that, and it is printed as it came: it says where to allow it, which nothing
 * here could say better.
 *
 * `logout` touches nothing but this machine: it forgets a saved profile. The key
 * it held stays valid until it is revoked, and the output says so.
 */

import { CliError } from './cli-options.js';
import { type Output, terminalSafe } from './cli-output.js';
import type { CliIO } from './cli-runtime.js';
import { removeCredentials, selectedProfile } from './credentials.js';
import type { ApiKey, Client, Whoami } from './index.js';

const scopeText = (k: ApiKey): string =>
  k.workspaceId === null
    ? 'account-wide'
    : `workspace ${k.workspaceName ?? '?'} (${k.workspaceId})`;

/**
 * One key in a line: what the Credentials page shows for it. Escaped whole:
 * a key's name, and its workspace's, are whatever someone typed.
 */
const keyLine = (k: ApiKey): string =>
  terminalSafe(
    [
      k.id,
      k.name ?? '(unnamed)',
      k.prefix,
      scopeText(k),
      k.manageKeys ? 'manages keys' : '-',
      k.lastUsedAt ? `last used ${k.lastUsedAt}` : 'never used',
      // Only a key minted over the API names its minter; one made in the
      // dashboard has none, and says nothing rather than a placeholder.
      ...(k.mintedByKeyId ? [`minted by ${k.mintedByKeyId}`] : []),
      ...(k.expiresAt ? [`expires ${k.expiresAt}`] : []),
      ...(k.computerIds ? [`computers ${k.computerIds.join(',')}`] : []),
    ].join('  '),
  );

export async function apiKeysList(
  client: Client,
  io: CliIO,
  output: Output,
  signal: AbortSignal,
): Promise<number> {
  const keys = await client.apiKeys.list({ signal });
  // The platform's own projection, which never carries a raw key.
  if (output.json) return output.result(keys.map((k) => k.raw));
  if (!keys.length) io.stdout.write('no API keys this key can reach\n');
  for (const k of keys) io.stdout.write(`${keyLine(k)}\n`);
  return 0;
}

/**
 * `mandala api-keys create [--name NAME] [--workspace ID]`.
 *
 * The key is shown once. For a person it is the ONLY thing on stdout, so
 * `KEY=$(mandala api-keys create --name ci)` captures it and nothing else; what
 * it is and the warning go to stderr. `--json` answers the platform's object,
 * key included as `raw`.
 */
export async function apiKeysCreate(
  client: Client,
  io: CliIO,
  output: Output,
  args: {
    name?: string;
    workspace?: string;
    expiresInHours?: number;
    expiresAt?: string;
    computerIds?: string[];
  },
  signal: AbortSignal,
): Promise<number> {
  const created = await client.apiKeys.create(
    {
      ...(args.name === undefined ? {} : { name: args.name }),
      ...(args.workspace === undefined ? {} : { workspaceId: args.workspace }),
      ...(args.expiresInHours === undefined ? {} : { expiresInHours: args.expiresInHours }),
      ...(args.expiresAt === undefined ? {} : { expiresAt: args.expiresAt }),
      ...(args.computerIds?.length ? { computerIds: args.computerIds } : {}),
    },
    { signal },
  );
  output.diagnostic(
    // Escaped whole, line feed included, so a name cannot start a line of its
    // own; diagnostic() does it after redacting, so it is passed raw here.
    `Created ${created.id} (${created.name ?? 'unnamed'}, ${scopeText(created)}). ` +
      'Store the key now: it is shown once and cannot be read again.',
    { keepNewlines: false },
  );
  if (output.json) return output.result(created.raw);
  io.stdout.write(`${created.key}\n`);
  return 0;
}

export async function apiKeysRevoke(
  client: Client,
  output: Output,
  id: string,
  signal: AbortSignal,
): Promise<number> {
  const { webhooks, publicUrls } = await client.apiKeys.revoke(id, { signal });
  if (webhooks.length) {
    output.diagnostic(
      `${webhooks.length} webhook subscription${webhooks.length === 1 ? ' was' : 's were'} made ` +
        'through this key and keep sending: disable or delete any you no longer want.',
    );
  }
  const n = publicUrls.length;
  if (n) {
    output.diagnostic(
      `${n} public URL${n === 1 ? ' was' : 's were'} made or changed through this key and ` +
        `${n === 1 ? 'stays as it is' : 'stay as they are'}: make private or delete any you no ` +
        'longer want.',
    );
  }
  return output.result({
    id,
    revoked: true,
    webhooks,
    public_urls: publicUrls.map((u) => ({
      id: u.id,
      computer_id: u.computerId,
      url: u.url,
      port: u.port,
      access: u.access,
    })),
  });
}

/**
 * The person and account lines of `whoami`. The platform withholds the user's
 * name and email and the account's name and plan from a workspace-scoped key
 * (it is the credential handed to an end customer), so for one of those an
 * empty field is left out and named at the end of its line rather than
 * printed as `<>`, `(unnamed)` or `plan ,`. An unscoped answer prints exactly
 * as it always has.
 */
function whoamiPersonAccount(w: Whoami): [string, string] {
  const { user, account } = w;
  if (!w.workspace) {
    return [
      `${user.name ? `${user.name} ` : ''}<${user.email}> (${user.id})`,
      `Account: ${account.name ?? '(unnamed)'} (${account.id}), plan ${account.plan}, ${account.status}`,
    ];
  }
  const withheld = (fields: string[]) =>
    fields.length ? ` (${fields.join(' and ')} withheld from a workspace-scoped key)` : '';
  const person =
    user.name || user.email
      ? `${user.name ? `${user.name} ` : ''}${user.email ? `<${user.email}> ` : ''}(${user.id})`
      : `User ${user.id}`;
  return [
    person + withheld([...(user.name ? [] : ['name']), ...(user.email ? [] : ['email'])]),
    `Account: ${account.name ? `${account.name} (${account.id})` : account.id}` +
      `${account.plan ? `, plan ${account.plan}` : ''}, ${account.status}` +
      withheld([...(account.name ? [] : ['name']), ...(account.plan ? [] : ['plan'])]),
  ];
}

function whoamiText(w: Whoami): string {
  const k = w.key;
  return (
    [
      ...whoamiPersonAccount(w),
      `Role: ${w.role}`,
      `Scope: ${w.workspace ? `workspace ${w.workspace.name} (${w.workspace.id})` : 'the whole account'}`,
      k
        ? `Key: ${k.name ?? '(unnamed)'} (${k.id}, ${k.prefix}); ${k.manageKeys ? 'can' : 'cannot'} manage API keys`
        : 'Key: not reported',
    ]
      // Each line escaped on its own: a name holding a newline must not start one.
      .map((line) => terminalSafe(line))
      .join('\n')
  );
}

export async function whoamiCommand(
  client: Client,
  io: CliIO,
  output: Output,
  signal: AbortSignal,
): Promise<number> {
  const who = await client.account.whoami({ signal });
  if (output.json) return output.result(who.raw);
  io.stdout.write(`${whoamiText(who)}\n`);
  if (who.account.status === 'suspended')
    output.diagnostic('mandala: this account is suspended; other commands will be refused.');
  return 0;
}

/**
 * `mandala logout [--profile NAME]`: forget one saved profile — the one
 * `--profile` or `MANDALA_PROFILE` names, else the default.
 *
 * With nothing saved at all, there is nothing to be wrong about: it says so
 * and succeeds, so a script that logs out before logging in does not fail.
 *
 * A profile that is not there while others are is an error rather than a quiet
 * success: the person believes they are signed in somewhere, and "nothing to
 * do" would let them keep believing the wrong thing about which profile that
 * was.
 */
export async function logoutCommand(
  profile: string | undefined,
  io: CliIO,
  output: Output,
  signal: AbortSignal,
): Promise<number> {
  const removed = await removeCredentials(selectedProfile({ profile }, io.env), { signal });
  // No store, or one with no profiles: the store names a default whenever it
  // holds any, so a null default here means nothing is saved.
  if (!removed.removed && removed.defaultProfile === null) {
    output.diagnostic('Not logged in; nothing to remove.');
    envKeyNote(io, output);
    if (!output.json) return 0;
    return output.result({
      profile: removed.profile,
      removed: false,
      path: removed.path,
      key_id: null,
      default_profile: null,
    });
  }
  if (!removed.removed)
    throw new CliError(
      'not_logged_in',
      `No saved profile named ${removed.profile}; nothing was removed.` +
        (removed.defaultProfile ? ` The default profile is ${removed.defaultProfile}.` : ''),
    );
  output.diagnostic(`Removed profile ${removed.profile} from ${removed.path}.`);
  output.diagnostic(
    `Its key ${removed.keyId} still works until it is revoked: revoke it under Credentials in the dashboard, ` +
      `or run mandala api-keys revoke ${removed.keyId} with a key that can manage keys.`,
  );
  if (removed.defaultProfile !== null && removed.defaultProfile !== removed.profile)
    output.diagnostic(`The default profile is ${removed.defaultProfile}.`);
  envKeyNote(io, output);
  if (!output.json) return 0;
  return output.result({
    profile: removed.profile,
    removed: true,
    path: removed.path,
    key_id: removed.keyId,
    default_profile: removed.defaultProfile,
  });
}

/** An API key in the environment authenticates whatever logout removed. */
function envKeyNote(io: CliIO, output: Output): void {
  if (io.env.MANDALA_API_KEY?.trim())
    output.diagnostic(
      'MANDALA_API_KEY is set in this environment, and it still authenticates every command.',
    );
}
