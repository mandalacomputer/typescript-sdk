/** Shared command inventory for parsing, help, manifest, and shell completions. */
import { AGENT_RUN_STATUSES } from './paths.js';

export type Flag = {
  name: string;
  alias?: string;
  type: 'boolean' | 'string' | 'number';
  description: string;
  required?: boolean;
  /** Any of these explicitly supplied flags satisfies this flag's requirement. */
  required_unless?: readonly string[];
  /**
   * A required confirmation (`--yes`): the command refuses its absence itself,
   * as `confirmation_required` with what the flag agrees to, rather than the
   * parser refusing it as a usage error.
   */
  confirms?: boolean;
  repeatable?: boolean;
  choices?: readonly string[];
  conflicts?: readonly string[];
  /**
   * The flag this one completes: it must come directly after that one, and
   * once for it at most (`--secret SECRET --as VAR`). Each value is kept with
   * the occurrence it follows, in {@link Parsed.paired}.
   */
  follows?: string;
};

export type Command = {
  path: string;
  description: string;
  /** Positional names; a trailing `?` marks an optional one (shown as `[name]`). */
  args: readonly string[];
  argumentChoices?: Readonly<Record<string, readonly string[]>>;
  flags: readonly Flag[];
  jsonMode?: 'unsupported' | 'ndjson';
  /**
   * Everything after the positionals is handed on verbatim (`mandala ssh`),
   * unless one of these flags was given before them.
   */
  passthrough?: { unless: readonly string[] };
};

const flag = (name: string, description: string, opts: Partial<Flag> = {}): Flag => ({
  name,
  description,
  type: 'string',
  ...opts,
});
const bool = (name: string, description: string, opts: Partial<Flag> = {}): Flag =>
  flag(name, description, { type: 'boolean', ...opts });
const num = (name: string, description: string, opts: Partial<Flag> = {}): Flag =>
  flag(name, description, { type: 'number', ...opts });
const name = flag('name', 'Name for the new resource');
/** `--yes` on a command that refuses to run without it (OPL-5973). */
const confirm: Partial<Flag> = { required: true, confirms: true };
const partial = bool(
  'allow-partial',
  'Allow incomplete listings; output retains incomplete status',
);
const waits = [
  num('timeout-ms', 'Wait deadline in milliseconds'),
  num('poll-ms', 'Poll interval in milliseconds'),
];
const noWait = bool('no-wait', 'Return after acceptance without waiting for completion');
const version = flag('version', 'Template version; omit on retire to retire every version');
const event = flag('event', 'Event type; repeat for several', {
  repeatable: true,
  conflicts: ['all-events'],
});
const computers = flag('computer', 'Computer ID filter; repeat for several', {
  repeatable: true,
  conflicts: ['all-computers'],
});
const secretScope = flag(
  'workspace',
  "Workspace ID (default: the saved profile's workspace from workspaces use, else the account-wide secrets)",
);
/**
 * The binding flags `computers create` and `computers secrets set` share: one
 * syntax, one validation (cli-secrets.ts bindingSpecs) for both.
 */
const bindingFlags = [
  flag(
    'secret',
    'Bind a stored secret, by name or id, as an environment variable named by --as (default: its name); repeat for several. SECRET=VAR is deprecated',
    { repeatable: true },
  ),
  flag('as', 'The variable the --secret right before it is bound as', {
    repeatable: true,
    follows: 'secret',
  }),
  flag(
    'secret-file',
    'Bind a stored secret as a file in /run/mandala-secrets/user/files (macOS: /var/run/mandala-secrets/files) named by --path (default: its name); repeat for several. SECRET=FILE is deprecated',
    { repeatable: true },
  ),
  flag('path', 'The file the --secret-file right before it is bound as', {
    repeatable: true,
    follows: 'secret-file',
  }),
  bool(
    'no-value-check',
    "Send each --as, --path and deprecated =VAR or =FILE as typed, even one that looks like a secret's value rather than a name. The check is best-effort: it can miss a URL-safe base64 or short key",
  ),
];
/**
 * The `Idempotency-Key` a lifecycle command sends, instead of one the SDK
 * makes up: every command whose call is keyed takes it, so a failed one's
 * error can be answered by sending the same command again with the key it
 * names (cli-output.ts). `operations list` has its own `--idempotency-key`,
 * a filter.
 */
export const IDEMPOTENCY_KEY_FLAG = flag(
  'idempotency-key',
  'Send this Idempotency-Key (1-255 printable ASCII, no space) instead of a new one; resending a command under the key an error named does not carry it out twice',
);
const keyed = [IDEMPOTENCY_KEY_FLAG];
const proxyWait = bool(
  'wait',
  "Return once the computer's browsers have it (a stopped one gets it as it starts)",
);
/** What every run takes, from `agent run` and from each line of `agent chat` and `resume`. */
const agentFlags = [
  num(
    'max-steps',
    'Maximum desktop actions, 1 to 100 (default 20); up to 500 with agent run --background',
  ),
  num(
    'max-cost-usd',
    'Budget in USD for a run on AI credits, 0.25 to 20 (default 2); the final model call can still exceed it, for example when a fallback model is billed too; ignored with MANDALA_MODEL_KEY',
  ),
  flag('provider', 'Model provider (default: inferred from --model, else anthropic)', {
    choices: ['anthropic', 'openai'],
  }),
  flag('model', 'Model override'),
  flag('system', 'Standing instructions'),
];
const command = (
  path: string,
  description: string,
  args: string[] = [],
  flags: Flag[] = [],
  jsonMode?: Command['jsonMode'],
): Command => ({ path, description, args, flags, jsonMode });

export const GLOBAL_FLAGS: readonly Flag[] = [
  flag('profile', 'Local credential profile (after explicit/environment API keys)'),
  bool('json', 'Emit version 2 JSON (snake_case); streaming commands emit NDJSON'),
  bool('help', 'Show help without credentials or network', { alias: 'h' }),
];

const scheduleFields = [
  flag('timezone', 'The IANA time zone the cron is read in, such as Europe/London (default UTC)'),
  flag('model', 'The model each run uses'),
  num('max-steps', 'The step cap of each run, 1 to 500'),
  num(
    'max-cost-usd',
    'The budget of each run, in USD, 0.25 to 20; the final model call can still exceed it, for example when a fallback model is billed too',
  ),
];

export const COMMANDS: readonly Command[] = [
  command(
    'login',
    'Sign in through browser approval and save a local credential',
    [],
    [
      flag('workspace', 'Request exactly one workspace (default: whole account)'),
      flag('base-url', 'Explicit login API base (default: MANDALA_BASE_URL or public API)'),
    ],
  ),
  command(
    'logout',
    'Forget a saved profile on this machine (default: the default profile); its key stays valid until revoked',
  ),
  command(
    'whoami',
    'Show who the credential is: person, account, role, workspace and key; needs no permission',
  ),
  command('version', 'Print the CLI version (also: mandala --version)'),
  command('account', 'Read instantaneous account-wide quota and advisory headroom'),
  command(
    'usage',
    'Read historical metered usage (default: current billing period so far, at most its last 62 days)',
    [],
    [
      flag('from', 'Window start: RFC 3339 timestamp with a time zone'),
      flag(
        'to',
        'Window end: RFC 3339 timestamp with a time zone; future ends are capped by the API',
      ),
    ],
  ),
  command(
    'billing',
    'Show the plan and the current billing period on one screen: usage totals and the computers that ran longest',
  ),
  command(
    'credits',
    "Read the account's AI credits: balance, live lots, this period's grant, and one page of the ledger, newest first",
    [],
    [
      num('before', 'Entries older than this id: the next_before of the page before'),
      num('limit', 'Entries per page, 1 to 100 (default 50)'),
    ],
  ),
  command(
    'closure get',
    "Read whether the account is scheduled to be closed, and when it would be deleted; needs an owner's account-wide key. A closure is asked for in the dashboard only: no command starts one",
  ),
  command(
    'closure cancel',
    "Cancel a scheduled account closure, so the account is kept, and say what became of the subscription's renewal; needs an owner's account-wide key",
  ),
  command(
    'computers list',
    'List computers with completeness status',
    [],
    [
      partial,
      flag('state', 'Computer lifecycle state', {
        choices: ['live', 'unreachable', 'deleting', 'deleted', 'lost'],
      }),
      flag(
        'workspace',
        "Only this workspace ID's computers, or `unassigned` for those in none (default: the saved profile's workspace from workspaces use, else all the key can see)",
      ),
    ],
  ),
  command(
    'computers create',
    'Create a computer (on a macOS computer it returns once the boot has started, not finished)',
    [],
    [
      name,
      flag('size', 'Named size', {
        conflicts: ['template', 'cpu', 'ram-mb', 'disk-gb', 'template-transfer'],
      }),
      flag('template', 'Template reference'),
      flag('template-transfer', 'Preparation token for the original template'),
      num('cpu', 'vCPU count'),
      num('ram-mb', 'RAM in MiB'),
      num('disk-gb', 'Disk in GiB'),
      flag(
        'resolution',
        'WIDTHxHEIGHT or WIDTHxHEIGHTxDEPTH; leave it out for a macOS template, whose screen size is fixed',
      ),
      bool('no-start', 'Create without starting'),
      num(
        'ends-in',
        'Stop the computer (keeping its disk) this many hours from now; at least 10 minutes, at most 366 days',
        { conflicts: ['ends-at'] },
      ),
      flag(
        'ends-at',
        'Stop the computer (keeping its disk) at this RFC 3339 time, e.g. 2026-01-31T18:00:00Z',
      ),
      flag(
        'workspace',
        "Create it in this workspace ID (default: the saved profile's workspace from workspaces use, else the key's own scope); --secret and --secret-file names are then looked up in that workspace first, then account-wide",
      ),
      ...bindingFlags,
      flag(
        'browser-proxy',
        "Send the computer's browsers through this proxy URL, e.g. http://proxy.example.com:3128",
      ),
      bool(
        'no-browser-proxy',
        "Create it with no browser proxy, declining a template's default proxy",
        { conflicts: ['browser-proxy'] },
      ),
      flag(
        'browser-proxy-bypass',
        'Hosts the browsers reach directly, comma-separated (with --browser-proxy); repeat for more',
        { repeatable: true },
      ),
      flag(
        'browser-proxy-credentials',
        'The id of a secret holding user:password for the proxy (with --browser-proxy); bind it with --secret-file too',
      ),
      flag(
        'egress-proxy',
        "Send ALL of the computer's outbound TCP through this proxy URL, e.g. https://proxy.example.com:3128; it fails closed",
      ),
      flag(
        'egress-proxy-credentials',
        'The id of a secret holding user:password for the egress proxy (with --egress-proxy); not bound to the computer',
      ),
      ...keyed,
    ],
  ),
  command('computers get', 'Get a computer by name or ID', ['computer']),
  command(
    'computers start',
    'Start or resume a computer (on a macOS computer it returns once the boot has started, not finished)',
    ['computer'],
    [
      bool(
        'resume-only',
        'Resume only if a saved session exists; on a stopped computer with none it succeeds without booting (check status)',
      ),
      ...keyed,
    ],
  ),
  command(
    'computers stop',
    'Stop a computer',
    ['computer'],
    [bool('force', 'Force power off'), ...keyed],
  ),
  command('computers suspend', 'Suspend a computer', ['computer'], keyed),
  command(
    'computers restart',
    'Restart a computer (on a macOS computer it returns once the boot has started, not finished)',
    ['computer'],
    keyed,
  ),
  command(
    'computers delete',
    'Delete a computer',
    ['computer'],
    [
      bool(
        'delete-snapshots',
        'Also delete snapshots; requires --expect. Exits 1 when the purge did not complete (ok: false)',
      ),
      flag('expect', 'Snapshot holdings fingerprint'),
      ...keyed,
    ],
  ),
  command('computers clone', 'Clone a computer', ['computer'], [name, ...keyed]),
  command(
    'computers rename',
    'Give a computer a new name; nothing else changes',
    ['computer', 'name'],
    keyed,
  ),
  command(
    'computers resize',
    'Change vCPU, RAM or disk; the computer must be stopped, and disks grow only. A size its host cannot run is refused with move_required: see computers move',
    ['computer'],
    [
      num('cpu', 'vCPU count'),
      num('ram-mb', 'RAM in MiB'),
      num('disk-gb', 'Disk in GiB'),
      ...keyed,
    ],
  ),
  command(
    'computers move',
    'Move a computer to an explicit workspace with --workspace (member/owner account-wide credential; stopped, no snapshots or secret bindings), or relocate a stopped computer to another host with --ram-mb after resize answered move_required (leave it stopped until the move ends, or the move can fail with nothing moved); one host move runs per account at a time',
    ['computer'],
    [
      flag('workspace', 'Destination workspace ID, or unassigned; never uses the saved default', {
        conflicts: ['ram-mb', 'cpu', 'disk-gb', 'wait', 'timeout-ms', 'poll-ms', 'idempotency-key'],
      }),
      num('ram-mb', 'RAM in MiB: the size that did not fit, more than the computer has now', {
        required: true,
        required_unless: ['workspace'],
      }),
      num('cpu', 'vCPU count to apply with the move (default: unchanged)'),
      num('disk-gb', 'Disk in GiB to apply with the move; disks grow only (default: unchanged)'),
      bool(
        'wait',
        'Wait for the move to finish and exit 0 only when it is done; moved, failed and lost exit 1',
      ),
      ...waits,
      ...keyed,
    ],
  ),
  command(
    'computers idle-suspend',
    "Set how many idle minutes before the host suspends a computer: a number up to 10080, off (never; capped by plan), or default (the host's own window)",
    ['computer', 'minutes'],
    keyed,
  ),
  command(
    'computers end-time',
    'Set when the host stops a computer (keeping its disk): hours from now (fractions allowed), an RFC 3339 time, or clear',
    ['computer', 'when'],
    keyed,
  ),
  command(
    'computers browser-proxy set',
    "Send a computer's browsers through a proxy, replacing any it has; its credentials are kept when the server is unchanged",
    ['computer', 'url'],
    [
      flag('bypass', 'Hosts the browsers reach directly, comma-separated; repeat for more', {
        repeatable: true,
      }),
      flag(
        'credentials',
        'The id of a secret holding user:password for the proxy, bound to the computer as a file',
      ),
      bool('no-credentials', "Remove the proxy's credentials rather than keep them"),
      proxyWait,
      ...keyed,
    ],
  ),
  command(
    'computers browser-proxy clear',
    "Remove a computer's browser proxy; its browsers go out directly",
    ['computer'],
    [proxyWait, ...keyed],
  ),
  command(
    'computers browser-proxy get',
    "Read a computer's browser proxy, and whether its browsers have it yet",
    ['computer'],
  ),
  command(
    'computers egress-proxy set',
    "Send ALL of a computer's outbound TCP through a proxy, replacing any it has; its credentials are kept when the server is unchanged",
    ['computer', 'url'],
    [
      flag(
        'credentials',
        "The id of a secret holding user:password for the proxy; the computer's host signs in with it",
      ),
      bool('no-credentials', "Remove the proxy's credentials rather than keep them"),
      ...keyed,
    ],
  ),
  command(
    'computers egress-proxy clear',
    "Remove a computer's egress proxy; its traffic goes out directly",
    ['computer'],
    keyed,
  ),
  command(
    'computers egress-proxy get',
    "Read a computer's egress proxy, and whether it is in effect yet",
    ['computer'],
  ),
  {
    ...command(
      'computers guest-token',
      'Show whether programs on a computer may fetch a guest token (a short-lived key for this computer alone), or turn that on or off; off revokes every token it holds; no effect on a macOS computer, whose programs cannot fetch one',
      ['computer', 'state?'],
    ),
    argumentChoices: { state: ['on', 'off'] },
  },
  command('computers urls list', "List a computer's public URLs, and whether they can answer", [
    'computer',
  ]),
  command(
    'computers urls create',
    'Serve a port inside a computer at https://<label>.<base_domain>; the app must listen on 0.0.0.0',
    ['computer'],
    [
      num('port', 'The port inside the computer: 1-65535, not 22', { required: true }),
      flag(
        'label',
        'The name before the domain: 3-40 letters, digits and hyphens (default: one is picked)',
      ),
      flag(
        'access',
        "Who may open it: public (paid-plan default), anyone with the link; private (trial default), an account API key with no expiry (a workspace-scoped key only on that workspace's computers, a computer-limited key only on those computers; never a key that expires) or dashboard browser sign-in. Trials cannot request public access; keys never reach the app",
        { choices: ['public', 'private'] },
      ),
    ],
  ),
  command(
    'computers urls update',
    'Point a public URL at another port, or change who may open it; the label does not change',
    ['computer', 'url'],
    [
      num('port', 'The port inside the computer: 1-65535, not 22'),
      bool('id', 'URL is the public URL id; send it without looking it up'),
      flag(
        'access',
        "Who may open it: public, anyone with the link; private, an account API key with no expiry (a workspace-scoped key only on that workspace's computers, a computer-limited key only on those computers; never a key that expires) or dashboard browser sign-in. Trials cannot request public access; keys never reach the app",
        { choices: ['public', 'private'] },
      ),
    ],
  ),
  command(
    'computers urls rm',
    "Remove a public URL; it stops answering at once and the app keeps running. Its label stays this account's: no other account can take it, and this account may reuse it unless the platform has blocked it",
    ['computer', 'url'],
    [
      bool(
        'id',
        'URL is the public URL id; send it without looking it up (works while a workspace move is unsettled)',
      ),
    ],
  ),
  command(
    'computers gateway list',
    "List a computer's credential gateway bindings: where each sends which secret, and the base_url and placeholder the computer calls it with (never values)",
    ['computer'],
  ),
  command(
    'computers gateway create',
    'Let a computer call an HTTPS API with a secret it never holds: the platform sends the secret to ORIGIN, as a Bearer token or in x-api-key, for the paths and methods given. Inside the computer, call base_url plus the provider path with the placeholder as the API key (Authorization: Bearer <placeholder> or x-api-key: <placeholder>)',
    ['computer'],
    [
      flag('secret-id', 'The id of the secret to send upstream (csec-…; secrets list shows them)', {
        required: true,
      }),
      flag('origin', 'The exact https origin, e.g. https://api.github.com (no path or port)', {
        required: true,
      }),
      flag(
        'path-prefix',
        'Allow only paths under this one, at a segment boundary, e.g. /repos/acme/app; / allows all',
        { required: true },
      ),
      flag(
        'method',
        'An allowed method: GET, HEAD, POST, PUT, PATCH or DELETE; repeat, or separate with commas, for more',
        { required: true, repeatable: true },
      ),
      flag(
        'auth-header',
        'Where the secret goes upstream: authorization (default), as Authorization: Bearer; or x-api-key, which Anthropic takes',
        { choices: ['authorization', 'x-api-key'] },
      ),
    ],
  ),
  command(
    'computers gateway rm',
    'Revoke a credential gateway binding; requests not yet sent upstream can no longer use it',
    ['computer', 'binding'],
  ),
  command(
    'computers secrets get',
    'Show the secrets a computer is bound to: secret ids, revisions and the variable or file each is bound as (never values)',
    ['computer'],
  ),
  command(
    'computers secrets set',
    "Replace the secrets a computer is bound to with those given (the whole list); binding a computer's first secret needs it stopped",
    ['computer'],
    [
      ...bindingFlags,
      bool('clear', 'Remove every binding', { conflicts: ['secret', 'secret-file'] }),
      bool(
        'keep-revision',
        'Keep the revision the computer holds now for each secret it is already bound to, rather than record the latest; a secret new to it gets the latest',
        { conflicts: ['clear'] },
      ),
    ],
  ),
  command(
    'computers view',
    "Open the computer's dashboard page in a browser, and print its URL; the desktop there needs no VNC password, as your dashboard sign-in is the credential",
    ['computer'],
    [bool('no-open', 'Print the URL without opening a browser')],
  ),
  command(
    'computers screenshot',
    'Save exact screenshot bytes to a file',
    ['computer'],
    [
      flag('output', 'Destination file', { alias: 'o', required: true }),
      num('width', 'Image width', { conflicts: ['scale'] }),
      bool('fresh', 'Request a fresh screenshot', { conflicts: ['capture'] }),
      flag('capture', 'Answer from this earlier screenshot, by the capture name it reported', {
        conflicts: ['fresh'],
      }),
      flag('region', 'Crop to X,Y,WIDTH,HEIGHT in screen pixels, before any scaling'),
      num('scale', 'Shrink by this factor, greater than 0 and at most 1', {
        conflicts: ['width'],
      }),
      flag('format', 'Image encoding (default png; jpeg with --width)', {
        choices: ['png', 'jpeg', 'jpg'],
      }),
      num('quality', 'JPEG quality, 1 to 100'),
    ],
  ),
  command(
    'computers exec',
    'Execute -c text or piped stdin; return the remote exit status',
    ['computer'],
    [
      flag('command', 'Command text; otherwise read stdin', { alias: 'c' }),
      num('timeout', 'Foreground execution timeout in seconds', { conflicts: ['background'] }),
      bool('background', 'Start a background command and return its handle (Linux computers only)'),
      flag('cwd', 'Working directory'),
      flag('env', 'NAME=VALUE; repeat for several', { repeatable: true }),
      bool('desktop', 'Run on the desktop (Linux computers only)'),
      bool(
        'retain-output',
        'Keep the output on the platform as a retained result, named by result_id (foreground only)',
        { conflicts: ['background'] },
      ),
    ],
  ),
  command(
    'computers exec-poll',
    'Read what a background command has printed since the last read, and whether it has finished; exits 0 while it runs, then with its exit status',
    ['computer', 'pid'],
  ),
  command(
    'computers exec-kill',
    'Kill a background command and everything it started, printing what it wrote that was not read yet',
    ['computer', 'pid'],
  ),
  command(
    'computers wait',
    'Wait for a computer',
    ['computer'],
    [
      flag(
        'until',
        'Readiness condition (default running; guest: the guest agent answers; desktop: the desktop session is logged in and takes commands, which comes after guest; secrets: bound secrets delivered; browser-proxy: browsers have the proxy; egress-proxy: the host holds the egress proxy credentials)',
        {
          choices: [
            'built',
            'running',
            'guest',
            'desktop',
            'secrets',
            'browser-proxy',
            'egress-proxy',
          ],
        },
      ),
      ...waits,
    ],
  ),
  command('sizes list', 'List the named sizes computers create --size accepts'),
  command('templates list', 'List templates with completeness status'),
  command('templates get', 'Read a published template', ['namespace', 'name'], [version]),
  command('templates validate', 'Validate a template document from a file or - for stdin', [
    'file',
  ]),
  command('templates publish', 'Publish a template document from a file or - for stdin', ['file']),
  command(
    'templates build',
    'Start a template build from a file or - for stdin',
    ['file'],
    [bool('no-reuse', 'Build even if an image can be reused')],
  ),
  command(
    'templates watch',
    'Stream build progress until a terminal result',
    ['build'],
    [],
    'ndjson',
  ),
  command('templates retire', 'Retire a template', ['namespace', 'name'], [version]),
  command(
    'templates schema',
    'Print the JSON Schema for a mandala/v1 template document; save it and point an editor at the file',
  ),
  command('builds list', 'List template builds with completeness status', [], [partial]),
  command('builds get', 'Read what became of one template build', ['build']),
  command('builds progress', 'Read what a template build is doing, step by step', ['build']),
  command(
    'snapshots list',
    'List snapshots with completeness status',
    [],
    [
      partial,
      flag('computer', 'Filter by computer name or ID'),
      bool('include-unfinished', 'Include unfinished deletions'),
    ],
  ),
  command(
    'snapshots create',
    'Capture a computer snapshot',
    ['computer'],
    [name, bool('memory', 'Include memory'), noWait, ...waits],
  ),
  command(
    'snapshots restore',
    'Restore a snapshot (on a macOS computer it returns once the boot has started, not finished)',
    ['snapshot'],
    [noWait, ...waits, ...keyed],
  ),
  command(
    'snapshots clone',
    'Clone a snapshot into a computer',
    ['snapshot'],
    [
      name,
      bool(
        'disk-only',
        "Build a memory snapshot's clone from its disk alone; it ends its build stopped",
        {
          conflicts: ['inherit-secrets'],
        },
      ),
      bool(
        'inherit-secrets',
        'Resume a memory snapshot of a computer that held secrets; the copy holds the same credentials',
        { conflicts: ['disk-only'] },
      ),
      ...keyed,
    ],
  ),
  command('snapshots delete', 'Delete a snapshot', ['snapshot'], [noWait, ...waits]),
  command('snapshots holdings', 'Read snapshot count, bytes and fingerprint', ['computer']),
  command('snapshots schedule get', 'Read the daily snapshot schedule', ['computer']),
  command(
    'snapshots schedule set',
    'Set or disable the daily snapshot schedule',
    ['computer'],
    [
      bool('disabled', 'Keep the window but disable capture'),
      num('hour', 'Hour in the selected timezone'),
      num('minute', 'Minute'),
      flag('tz', 'IANA timezone'),
    ],
  ),
  command('snapshots schedule clear', 'Remove the daily snapshot schedule', ['computer']),
  command('snapshots retention', 'Read snapshot retention settings'),
  command('webhooks list', 'List webhook subscriptions'),
  command(
    'webhooks create',
    'Create a subscription; prints the new secret once',
    ['url'],
    [
      flag('description', 'Subscription description'),
      event,
      computers,
      bool('disabled', 'Create disabled'),
    ],
  ),
  command('webhooks get', 'Read a subscription', ['id']),
  command(
    'webhooks update',
    'Update a subscription',
    ['id'],
    [
      flag('url', 'New HTTPS endpoint'),
      flag('description', 'Subscription description'),
      event,
      computers,
      bool('all-events', 'Clear the event filter'),
      bool('all-computers', 'Clear the computer filter'),
      bool('enable', 'Enable delivery', { conflicts: ['disable'] }),
      bool('disable', 'Disable delivery'),
    ],
  ),
  command('webhooks delete', 'Delete a subscription and its delivery records', ['id']),
  command('webhooks rotate', 'Rotate the secret; prints the new secret once', ['id']),
  command('webhooks test', 'Queue a test delivery; inspect deliveries for its outcome', ['id']),
  command(
    'webhooks deliveries',
    'One page of deliveries, newest first (the newest hundred by default)',
    ['id'],
    [
      flag('state', 'Only deliveries in this state', {
        choices: ['pending', 'in_flight', 'delivered', 'exhausted', 'dropped'],
      }),
      num('limit', 'How many, 1 to 100 (default 100)'),
      flag('before', 'The page before this delivery id: the last one of the previous page'),
    ],
  ),
  command(
    'secrets list',
    'List stored secrets by name, id and revision (never values)',
    [],
    [secretScope],
  ),
  command(
    'secrets set',
    'Create or replace a secret; the value is read from stdin or a hidden prompt, never argv',
    ['name'],
    [
      secretScope,
      bool(
        'no-value-check',
        "Send NAME as typed, even one that looks like a secret's value rather than a name. The check is best-effort: it can miss a URL-safe base64 or short key",
      ),
      bool(
        'keep-newline',
        'Keep the one trailing newline (LF or CRLF) otherwise dropped from a value piped on stdin',
      ),
    ],
  ),
  command(
    'secrets get',
    "Read one secret's metadata by name or id: id, name, workspace, revision and dates (never its value)",
    ['name'],
    [secretScope],
  ),
  command(
    'secrets rm',
    'Delete a secret by name or id; suspended sessions and memory snapshots that hold it are lost',
    ['name'],
    [secretScope],
  ),
  command(
    'api-keys list',
    "List your API keys this key can reach (never the keys themselves); the key must be allowed to manage keys (dashboard: the key's menu → Allow managing keys)",
  ),
  command(
    'api-keys create',
    'Mint an API key and print it once; the calling key must be allowed to manage keys, and the new key never is',
    [],
    [
      flag('name', 'Label for the key (up to 60 characters)'),
      flag(
        'workspace',
        "Confine the key to this workspace ID (default: the saved profile's workspace from workspaces use, else the calling key's own scope)",
      ),
      num('expires-in', 'Expire the key this many hours from now (at most 8784, 366 days)', {
        conflicts: ['expires-at'],
      }),
      flag('expires-at', 'Expire the key at this RFC 3339 time, at most 366 days ahead'),
      flag('computer', 'Limit the key to this computer ID; repeat for more (up to 50)', {
        repeatable: true,
      }),
    ],
  ),
  command(
    'api-keys revoke',
    'Revoke an API key by id; it is refused from its next request, agent schedules that act as it are paused, guest tokens on the computers it could reach end, and SSH keys added through it are removed',
    ['id'],
  ),
  command(
    'operations list',
    'List lifecycle operations, newest first; pass next_cursor back as --cursor for the next page',
    [],
    [
      flag(
        'computer',
        'Only this computer, by name or ID (for a clone, the new computer); a deleted one by its ID',
      ),
      flag(
        'idempotency-key',
        'Only the operation a call sent with this Idempotency-Key started (an error names it as idempotency_key)',
      ),
      num('limit', 'Page size, 1 to 100 (default 20)'),
      flag('cursor', 'The next_cursor of the page before'),
    ],
  ),
  command('operations get', 'Read one lifecycle operation', ['id']),
  command(
    'operations wait',
    'Wait until an operation succeeds (exit 0) or fails (operation_failed); succeeded is not a booted desktop',
    ['id'],
    waits,
  ),
  command(
    'moves list',
    "List moves still running and those finished in the last day: each one's computer, state and target size",
    [],
    [flag('computer', 'Only this computer, by name or ID')],
  ),
  command('workspaces list', "List the account's workspaces, oldest first"),
  command('workspaces get', 'Read one workspace, by name or ID', ['workspace']),
  command(
    'workspaces members',
    "List the account's accepted members for a workspace, by name or ID; needs an account-wide key",
    ['workspace'],
  ),
  command(
    'workspaces create',
    "Make a workspace; needs an owner's key that is not confined to a workspace",
    ['name'],
  ),
  command(
    'workspaces rename',
    "Rename a workspace, by name or ID; its id, keys and computers are unchanged; needs an owner's account-wide key",
    ['workspace', 'new-name'],
  ),
  command(
    'workspaces rm',
    "Delete a workspace, by name or ID, REVOKING every API key confined to it and deleting its webhook subscriptions (it must hold no computers or active secrets); needs an owner's account-wide key",
    ['workspace'],
    [bool('yes', 'Confirm the deletion and the key revocation', confirm)],
  ),
  command(
    'workspaces use',
    'Save a default workspace, by name or ID, in the saved profile for secrets, api-keys create, computers create and computers list (an explicit --workspace still wins); --clear goes back to account-wide. Never changes the key or credentials.json',
    ['workspace?'],
    [bool('clear', "Remove the profile's default workspace")],
  ),
  command(
    'workspaces current',
    "Show the workspace secrets, api-keys create, computers create and computers list use, and why: the key's own workspace, the profile's default, or none (account-wide); needs no network",
  ),
  command(
    'files list',
    'List one guest directory: names, types and file sizes (bounded, not paged)',
    ['computer', 'path'],
  ),
  command(
    'files upload',
    'Copy one local file to an absolute guest path; a path ending in / keeps the file name',
    ['computer', 'file', 'path'],
    [
      bool('no-overwrite', 'Create the guest file, refusing if something is there'),
      flag(
        'upload-id',
        'Resume a large Linux upload with this 32-character lowercase hex ID (no dashes); keep the source unchanged',
      ),
      bool('no-wake', 'Fail with not_running rather than resume a suspended computer for the copy'),
    ],
  ),
  command(
    'files download',
    'Copy one guest file to a local path (default: the current directory)',
    ['computer', 'path', 'dest?'],
    [bool('no-wake', 'Fail with not_running rather than resume a suspended computer for the copy')],
  ),
  command('artifacts get', "Read one artifact's metadata: size, SHA-256, creation and expiry", [
    'computer',
    'artifact',
  ]),
  command(
    'artifacts export',
    'Keep one guest file as an immutable artifact; the computer must be running. Its size and SHA-256 are read on the computer first unless --size and --sha256 give them',
    ['computer', 'path'],
    [
      num('size', 'The file size in bytes, with --sha256; skips reading it on the computer'),
      flag('sha256', "The file's SHA-256 in lowercase hex, with --size"),
      num('max-bytes', 'Largest file to accept, up to 67108864 (default 8388608)'),
      num(
        'retention-seconds',
        'How long the artifact is kept, up to 604800 (default 86400, a day)',
      ),
    ],
  ),
  command(
    'artifacts download',
    "Save an artifact's bytes, verified against its SHA-256, to a local file",
    ['computer', 'artifact'],
    [flag('output', 'Destination file (default: ./ARTIFACT_ID.bin)', { alias: 'o' })],
  ),
  command(
    'artifacts rm',
    'Delete an artifact; it cannot be read or downloaded again',
    ['computer', 'artifact'],
    [bool('yes', 'Confirm the deletion', confirm)],
  ),
  command(
    'agent run',
    "Run an agent on MANDALA_MODEL_KEY, your own model key, or without it on the account's AI credits",
    ['prompt'],
    [
      flag(
        'computer',
        "Target computer name or ID (default with --thread: the thread's computer)",
        {
          required: true,
          required_unless: ['thread'],
        },
      ),
      ...agentFlags,
      flag(
        'thread',
        'Continue this thread, the thread_id an earlier run on the computer was kept in: the model is given its earlier turns',
        { conflicts: ['no-store'] },
      ),
      bool('no-store', 'Keep nothing: the run starts no thread and adds to none', {
        conflicts: ['thread', 'background'],
      }),
      bool(
        'background',
        'Start the run in the background, print its id and exit 0; agent runs get --wait reads how it ended',
        { conflicts: ['no-store'] },
      ),
    ],
    'ndjson',
  ),
  command(
    'agent chat',
    'Start a conversation with the agent on a computer: each line typed on stdin runs it, streamed as agent run streams, and every run after the first continues the thread the first one started. Ends at Ctrl-D or /exit; Ctrl-C stops the run in flight',
    [],
    [flag('computer', 'Target computer name or ID', { required: true }), ...agentFlags],
    'ndjson',
  ),
  command(
    'agent resume',
    'Continue a thread as agent chat does: each line typed on stdin runs the agent on it. With no thread, pick one of the most recently used (stdin must be a terminal)',
    ['thread?'],
    agentFlags,
    'ndjson',
  ),
  command(
    'agent runs list',
    'List background agent runs, newest first; pass next_before back as --before for the next page',
    [],
    [
      flag('computer', "Only this computer's runs, by name or ID; a deleted one by its ID"),
      flag('status', 'Only runs in this status', { choices: AGENT_RUN_STATUSES }),
      num('limit', 'Page size, 1 to 100 (default 20)'),
      flag('before', 'The next_before of the page before'),
    ],
  ),
  command(
    'agent runs get',
    'Read a background run: its status, steps, cost, and once it has ended its result or error. With --wait, exits 0 only when it finished (completed at end_turn)',
    ['run'],
    [
      bool(
        'wait',
        'Poll until the run has ended, then print it (default deadline 65 minutes; the run goes on past it)',
      ),
      ...waits,
    ],
  ),
  command(
    'agent runs cancel',
    'Stop a background run where it is; what it already did and cost stands. A run that has ended is answered unchanged',
    ['run'],
  ),
  command(
    'agent threads list',
    'List the conversations agent runs keep, most recently used first; pass next_before back as --before for the next page',
    [],
    [
      flag('computer', "Only this computer's threads, by name or ID"),
      num('limit', 'Page size, 1 to 100 (default 20)'),
      flag('before', 'The next_before of the page before'),
    ],
  ),
  command('agent threads get', 'Read a thread and every turn in it, oldest first', ['thread']),
  command(
    'agent threads delete',
    'Delete a thread and its turns; it cannot be continued again. What its runs did to the desktop stands',
    ['thread'],
    [bool('yes', 'Confirm the deletion', confirm)],
  ),
  command(
    'agent schedules create',
    "Make a schedule on a computer: each time its cron comes round, a background agent run is started with the prompt, on the account's AI credits",
    ['prompt'],
    [
      flag('computer', 'Target computer name or ID', { required: true }),
      flag(
        'cron',
        'When to run: five fields, minute hour day-of-month month day-of-week; at most once every five minutes',
        { required: true },
      ),
      ...scheduleFields,
      flag(
        'thread',
        "A thread of the computer's for every fire to continue (default: each fire starts afresh and keeps no thread)",
      ),
      flag('name', 'A label of your choosing'),
      bool('paused', 'Make it paused: it does not fire until resumed'),
    ],
  ),
  command(
    'agent schedules list',
    'List agent schedules, newest first; pass next_before back as --before for the next page',
    [],
    [
      flag('computer', "Only this computer's schedules, by name or ID"),
      num('limit', 'Page size, 1 to 100 (default 20)'),
      flag('before', 'The next_before of the page before'),
    ],
  ),
  command('agent schedules get', 'Read a schedule: when it next fires, and its 20 latest fires', [
    'schedule',
  ]),
  command(
    'agent schedules update',
    "Change a schedule's fields; what is not given stays. It acts as this key from then on, and its next fire is the first time after now",
    ['schedule'],
    [
      flag('cron', 'When to run: five fields; at most once every five minutes'),
      flag('prompt', 'What each run is asked to do'),
      ...scheduleFields,
      flag('thread', "A thread of the computer's for every fire to continue", {
        conflicts: ['no-thread'],
      }),
      bool('no-thread', 'Each fire starts afresh and keeps no thread', { conflicts: ['thread'] }),
      flag('name', 'A label of your choosing', { conflicts: ['no-name'] }),
      bool('no-name', 'Remove its label', { conflicts: ['name'] }),
    ],
  ),
  command('agent schedules pause', 'Pause a schedule: it does not fire until resumed', [
    'schedule',
  ]),
  command(
    'agent schedules resume',
    'Resume a schedule, whatever paused it; it acts as this key from then on',
    ['schedule'],
  ),
  command(
    'agent schedules delete',
    'Delete a schedule; runs it already started are untouched',
    ['schedule'],
    [bool('yes', 'Confirm the deletion', confirm)],
  ),
  {
    ...command(
      'ssh',
      'OpenSSH session through the Mandala gateway; arguments after the computer go to ssh',
      ['computer'],
      [
        bool('setup', 'Register your public key if needed, turn SSH on, print the connect command'),
        flag(
          'key',
          'Public key for --setup (default: ~/.ssh/id_ed25519.pub, id_ecdsa.pub, id_rsa.pub)',
        ),
        bool(
          'no-proof',
          'With --setup: register the key without signing a challenge with ssh-keygen (it then connects by computer id only)',
        ),
      ],
      'unsupported',
    ),
    passthrough: { unless: ['setup'] },
  },
  command('ssh-key list', 'List your registered SSH public keys'),
  command(
    'ssh-key add',
    'Register an SSH public key, signing a challenge with ssh-keygen to prove it is yours (default: ~/.ssh/id_ed25519.pub, id_ecdsa.pub, id_rsa.pub)',
    ['path?'],
    [
      flag('name', 'Label for the key (default: the key comment)'),
      bool(
        'no-proof',
        'Register without signing a challenge with ssh-keygen; the key then connects to a computer by its id only',
      ),
    ],
  ),
  command('ssh-key rm', 'Remove a registered SSH public key', ['id']),
  {
    ...command('ssh-access', 'Show SSH status for a computer, or turn it on or off', [
      'computer',
      'state?',
    ]),
    argumentChoices: { state: ['on', 'off'] },
  },
  command(
    'ssh-config',
    'Print a ~/.ssh/config block for ssh, scp, sftp and VS Code Remote-SSH',
    ['computer'],
    [bool('write', 'Add or replace the block in ~/.ssh/config')],
  ),
  command(
    'terminal',
    'Interactive shell; --json fails before connecting',
    ['computer'],
    [
      flag(
        'session',
        "Terminal session name, 1-32 characters of letters, digits, '.', '_' or '-' (default main)",
        { alias: 's' },
      ),
    ],
    'unsupported',
  ),
  command(
    'scp',
    'Copy one file; exactly one side is computer:/path',
    ['src', 'dst'],
    [
      bool('no-overwrite', 'Upload only: create the guest file, refusing if something is there'),
      flag(
        'upload-id',
        'Upload only: resume a large Linux upload with this 32-character lowercase hex ID (no dashes); keep the source unchanged',
      ),
    ],
  ),
  command('manifest', 'Print the machine-readable command contract'),
  {
    ...command('completion', 'Print a shell completion script; does not install it', ['shell']),
    argumentChoices: { shell: ['bash', 'zsh', 'fish'] },
  },
];

/**
 * Routes with no command, on purpose. The route table has a list of its
 * exclusions and this is the CLI's: these work one step at a time from code,
 * and a shell gives them no state to carry between calls.
 *
 * - `input`, `clipboard` and `windows`: driving a desktop, which is for a program
 *   holding a screenshot, or the MCP server.
 * - `signals` and `activities`: paged, cursored reads for a program. `executions`,
 *   `results` and `retained-output` follow from `--retain-output` the same way.
 * - `browser-connections`: a lease that has to be renewed while it is in use.
 */
export class CliError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
    /** The process exit status, when it is not 1. */
    public readonly exitCode?: number,
    /**
     * The command's full usage, for a mistake in how it was typed: printed
     * under the message, so the fix is on the screen rather than behind --help.
     */
    public readonly usage?: string,
  ) {
    super(message);
    this.name = 'CliError';
  }
  /**
   * The command a refused command line was read as, when the parser got that
   * far: what the JSON envelope's `command` names for a usage error.
   */
  command?: string;
}

export type Parsed = {
  command?: Command;
  path: string;
  args: string[];
  flags: Record<string, string | number | boolean | string[]>;
  help: boolean;
  json: boolean;
  /** Arguments handed on verbatim, for a command with {@link Command.passthrough}. */
  rest: string[];
  /**
   * For each flag another one {@link Flag.follows}, one entry per time it was
   * given, in order: the follower's value typed directly after it, or
   * `undefined` for none.
   */
  paired: Record<string, (string | undefined)[]>;
};

export function usage(c: Command): string {
  return `mandala ${c.path}${c.args.map((a) => (a.endsWith('?') ? ` [${a.slice(0, -1)}]` : ` <${a}>`)).join('')}${c.passthrough ? ' [ssh-args...]' : ''}`;
}

/**
 * Whether a diagnostic may repeat what was typed. Not under `secrets`: a value
 * typed there is most often the secret itself, where `secrets set` meant to
 * read it from stdin or a prompt, and any shape it has — `--sk-live-0123`
 * reads exactly like an option name — is one some real secret has too. These
 * messages fire before any command could register the value for redaction.
 */
function quotesInput(path: string): boolean {
  return path !== 'secrets' && !path.startsWith('secrets ');
}

const NOT_REPEATED = 'not repeated here, as under secrets it may be a secret value';

/**
 * The message for an option nobody declared, naming it only when it is shaped
 * like an option name (`-x`, `--name`) and typed outside `secrets`.
 *
 * Anything else that starts with a dash is as likely to be a value — a key or
 * a token that happens to begin with one — as a mistyped flag, and it is read
 * before any command could mark it secret, so it is described and not echoed.
 */
function unknownOption(spelling: string, path: string): string {
  if (!quotesInput(path))
    // list and rm read no value, so where one is read would be beside the point.
    return path === 'secrets list' || path === 'secrets rm'
      ? `unknown option, ${NOT_REPEATED}`
      : `unknown option, ${NOT_REPEATED}; secrets set reads the value from stdin or a hidden prompt, never argv`;
  if (/^(?:-[A-Za-z0-9]|--[A-Za-z][A-Za-z0-9-]{0,39})$/.test(spelling))
    return `unknown option ${spelling}`;
  return 'unknown option: an argument starts with "-" but is not an option name; put -- before a value that starts with one';
}

/** Whether `word` extends `path`, the words read so far, towards some command. */
function leadsOn(path: string, word: string): boolean {
  const next = [path, word].filter(Boolean).join(' ');
  return COMMANDS.some((c) => c.path === next || c.path.startsWith(`${next} `));
}

/** Where a walk of the words ahead ended, and how many words it passed over. */
type Reading = { path: string; passed: number };

/**
 * Of the two readings of a global option's value that would extend the command
 * read so far — as the command, and as its value — the one the line more
 * likely meant. The reading that passed over fewer words wins, each word
 * passed over being one that had to be taken for a value to make that reading
 * fit; on a tie the reading under `secrets` wins, as the one that repeats
 * nothing. `mandala --profile secrets --sk-live-0123 computers list` names a
 * profile: read as the command, `computers` would be a word under `secrets`.
 */
function likelier(asCommand: Reading, asValue: Reading): Reading {
  if (asCommand.passed !== asValue.passed)
    return asCommand.passed < asValue.passed ? asCommand : asValue;
  return quotesInput(asCommand.path) ? asValue : asCommand;
}

/**
 * The command an option typed before its verb was meant for: `path`, the
 * words read so far, extended by the words from `from` on. Options are passed
 * over, with the value of a global one that takes one (no other is declared
 * before a verb), and so are `--` and a leading `help`. A word that extends
 * `path` to no command is passed over too, and counted, as most likely a
 * value: it could only fail as an unknown command, and a verb past it still
 * says what was meant. It stops at the first full command, so `mandala
 * --sk-live-0123 help secrets list` is judged as typed under `secrets list`;
 * with none it returns the group reached, `secrets` for `mandala secrets
 * --sk-live-0123`.
 *
 * A global option's value that would extend the command read so far — a word
 * a command starts with, or a verb under the group reached — is read both
 * ways, as its value and as that command, and {@link likelier} picks one:
 * `mandala --sk-live-0123 --profile secrets set A` left the value out and
 * meant `secrets set`, and `mandala secrets --sk-live-0123 --profile list`
 * meant `secrets list`, while `--profile computers secrets set A` names a
 * profile. Only the first such value is read both ways, so the walk costs
 * two readings and never one per option.
 *
 * `given` names the global options read before `from`. One that takes a value
 * and is typed again is refused here, as the parse would refuse it, before a
 * reading the repeat skews could name the option: in `mandala --sk-live-0123
 * --profile computers --profile secrets set A` either `--profile` may be the
 * one whose value was left out.
 */
function readAhead(
  argv: string[],
  from: number,
  path: string,
  given: readonly string[],
  fork = true,
): Reading {
  const seen = new Set(given);
  let positional = false;
  let passed = 0;
  for (let i = from; i < argv.length; i++) {
    const word = argv[i]!;
    if (!positional && word === '--') {
      positional = true;
      continue;
    }
    if (!positional && word.startsWith('-') && word !== '-') {
      const [spelling, ...tail] = word.split('=');
      const spec = GLOBAL_FLAGS.find(
        (f) => spelling === `--${f.name}` || spelling === `-${f.alias}`,
      );
      if (!spec || spec.type === 'boolean') continue;
      if (seen.has(spec.name))
        throw usageError(undefined, `--${spec.name} may only be supplied once`);
      seen.add(spec.name);
      if (tail.length) continue;
      const value = argv[i + 1];
      if (fork && value !== undefined && leadsOn(path, value)) {
        const meant = likelier(
          readAhead(argv, i + 1, path, [...seen], false),
          readAhead(argv, i + 2, path, [...seen], false),
        );
        return { path: meant.path, passed: passed + meant.passed };
      }
      i++;
      continue;
    }
    if (!path && word === 'help') continue;
    const next = [path, word].filter(Boolean).join(' ');
    if (COMMANDS.some((c) => c.path === next)) return { path: next, passed };
    if (COMMANDS.some((c) => c.path.startsWith(`${next} `))) path = next;
    else passed++;
  }
  return { path, passed };
}

/** A value an earlier global option took that would also have extended the command. */
type Taken = {
  /** Where the value sits in argv. */
  at: number;
  /** The command read before it. */
  path: string;
  /** The global options read up to it, the one that took it included. */
  given: readonly string[];
};

/**
 * The command an unknown option at `at`, typed before any full command, was
 * meant for. {@link readAhead} reads on from it. `taken` is the first value an
 * earlier global option took that would also have extended the command read
 * so far — `mandala --profile secrets --sk-live-0123 set A` may have left the
 * profile out — and it is read as that command too, {@link likelier} choosing
 * between the two as in readAhead's own fork. That reading walks again over
 * the options the parse read after the value, so it starts from the options
 * given up to the value, not from all of them.
 */
function meantPath(argv: string[], at: number, parsed: Parsed, taken: Taken | undefined): string {
  const asValue = readAhead(argv, at + 1, parsed.path, Object.keys(parsed.flags));
  if (!taken) return asValue.path;
  return likelier(readAhead(argv, taken.at, taken.path, taken.given, false), asValue).path;
}

export function parseArgs(argv: string[]): Parsed {
  const parsed: Parsed = {
    path: '',
    args: [],
    flags: {},
    help: false,
    json: false,
    rest: [],
    paired: {},
  };
  try {
    return readArgs(argv, parsed);
  } catch (error) {
    // Named after the command it was read as, so the JSON envelope says which
    // command was mistyped rather than `""`. A line that never reached a whole
    // command (an unknown word, a bare group) names none.
    if (error instanceof CliError && parsed.command && error.command === undefined)
      error.command = parsed.command.path;
    throw error;
  }
}

function readArgs(argv: string[], parsed: Parsed): Parsed {
  let positional = false;
  // The option read just before this word, for a flag that must follow it.
  let previous: Flag | undefined;
  // The first --as or --path that did not directly follow its own flag.
  let stray: CliError | undefined;
  // The first value a global option took that would also have extended the
  // command read so far, for judging an unknown option after it (meantPath).
  let taken: Taken | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const through = parsed.command?.passthrough;
    if (
      through &&
      parsed.args.length === parsed.command!.args.length &&
      !through.unless.some((name) => parsed.flags[name] !== undefined)
    ) {
      parsed.rest = argv.slice(i);
      break;
    }
    if (!positional && arg === '--') {
      positional = true;
      previous = undefined;
      continue;
    }
    // `--version` is the conventional spelling, and only before a command: after
    // one it is `templates get`'s own `--version`, a template version.
    if (!parsed.command && !parsed.path && arg === '--version') {
      parsed.path = 'version';
      parsed.command = COMMANDS.find((c) => c.path === 'version');
      continue;
    }
    if (!positional && arg.startsWith('-') && arg !== '-') {
      const [spelling, ...tail] = arg.split('=');
      const flags = [...GLOBAL_FLAGS, ...(parsed.command?.flags ?? [])];
      const spec = flags.find((f) => spelling === `--${f.name}` || spelling === `-${f.alias}`);
      // Said plainly, as the one option a person may reasonably expect on
      // every command: only a command whose call is keyed takes it.
      if (!spec && parsed.command && spelling === `--${IDEMPOTENCY_KEY_FLAG.name}`)
        throw usageError(
          parsed.command,
          `mandala ${parsed.path} sends no Idempotency-Key, so it takes no --idempotency-key; the commands that do: ${COMMANDS.filter(
            (c) => c.flags.includes(IDEMPOTENCY_KEY_FLAG),
          )
            .map((c) => c.path)
            .join(', ')}`,
        );
      if (!spec)
        throw usageError(
          parsed.command,
          unknownOption(
            spelling!,
            parsed.command ? parsed.path : meantPath(argv, i, parsed, taken),
          ),
        );
      if (parsed.flags[spec.name] !== undefined && !spec.repeatable)
        throw usageError(undefined, `--${spec.name} may only be supplied once`);
      let value: string | number | boolean = true;
      if (spec.type === 'boolean') {
        if (tail.length) throw usageError(undefined, `--${spec.name} takes no value`);
      } else {
        const raw = tail.length ? tail.join('=') : argv[++i];
        if (
          raw === undefined ||
          (raw.startsWith('--') && !tail.length) ||
          (!raw.trim() && spec.name !== 'description')
        ) {
          throw usageError(
            undefined,
            `--${spec.name} needs ${spec.name === 'session' ? 'a name' : 'a value'}`,
          );
        }
        value = spec.type === 'number' ? Number(raw) : raw;
        if (!parsed.command && !tail.length && !taken && leadsOn(parsed.path, raw))
          taken = { at: i, path: parsed.path, given: [...Object.keys(parsed.flags), spec.name] };
        if (
          spec.type === 'number' &&
          (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(raw) || !Number.isFinite(value))
        )
          throw usageError(undefined, `--${spec.name} needs a finite number`);
        if (spec.choices && !spec.choices.includes(raw))
          throw usageError(undefined, `--${spec.name} must be one of: ${spec.choices.join(', ')}`);
      }
      if (spec.follows) {
        // Refused rather than attached to some earlier one: which binding a
        // stray --as meant is a guess, and the value is never repeated here.
        // The refusal waits for the end of argv, so that --help anywhere in
        // it still prints help rather than this error.
        const leads = parsed.paired[spec.follows];
        if (previous?.name !== spec.follows || !leads) {
          stray ??= usageError(parsed.command, followError(spec, previous, parsed.command));
          previous = spec;
          continue;
        }
        leads[leads.length - 1] = value as string;
      } else if (parsed.command?.flags.some((f) => f.follows === spec.name)) {
        parsed.paired[spec.name] ??= [];
        parsed.paired[spec.name]!.push(undefined);
      }
      previous = spec;
      if (spec.repeatable) parsed.flags[spec.name] ??= [];
      if (spec.repeatable) (parsed.flags[spec.name] as string[]).push(value as string);
      else parsed.flags[spec.name] = value;
      if (spec.name === 'json') parsed.json = true;
      if (spec.name === 'help') parsed.help = true;
      continue;
    }
    previous = undefined;
    if (!parsed.command && arg === 'help' && !parsed.path) {
      parsed.help = true;
      continue;
    }
    if (!parsed.command) {
      // The group the word is typed under, '' for the first word.
      const group = parsed.path;
      parsed.path = [parsed.path, arg].filter(Boolean).join(' ');
      parsed.command = COMMANDS.find((c) => c.path === parsed.path);
      if (!parsed.command && !COMMANDS.some((c) => c.path.startsWith(`${parsed.path} `))) {
        // The help shown is that group's — the root help for an unknown first
        // word — which never contains the word.
        if (quotesInput(parsed.path))
          throw usageError(undefined, `unknown command ${parsed.path}`, help(group));
        const verbs = COMMANDS.filter((c) => c.path.startsWith('secrets ')).map((c) =>
          c.path.slice('secrets '.length),
        );
        throw usageError(
          undefined,
          `unknown command under secrets; choose one of: ${verbs.join(', ')} (the word typed is ${NOT_REPEATED})`,
          help(group),
        );
      }
    } else parsed.args.push(arg);
  }
  if (parsed.help || !argv.length) return parsed;
  if (stray) throw stray;
  const c = parsed.command;
  if (!c)
    throw usageError(
      undefined,
      `choose a command${parsed.path ? ` under ${parsed.path}` : ''}; use --help`,
      help(parsed.path),
    );
  const required = c.args.filter((a) => !a.endsWith('?')).length;
  const named = (a: string) => (a.endsWith('?') ? `[${a.slice(0, -1)}]` : `<${a}>`);
  if (c.path === 'terminal' && parsed.args.length > 1)
    throw usageError(c, 'mandala terminal takes one computer and runs no command');
  if (parsed.args.length > c.args.length) {
    // Counted, never quoted. An operand past the last one a command takes is
    // most often a value typed where a prompt or stdin was meant to read it —
    // `mandala secrets set NAME "$TOKEN"` — and this fails before any command
    // has registered a value for redaction, so echoing it would print the
    // credential into whatever log captures stderr or the JSON error.
    const extra = parsed.args.length - c.args.length;
    throw usageError(
      c,
      `${extra} argument${extra > 1 ? 's' : ''} too many: mandala ${c.path} ` +
        (c.args.length
          ? `takes ${c.args.map(named).join(' ')} and nothing more (quote a value that has spaces in it)`
          : 'takes no arguments'),
    );
  }
  if (parsed.args.length < required)
    throw usageError(
      c,
      `missing ${c.args.slice(parsed.args.length, required).map(named).join(' ')}`,
    );
  const blank = parsed.args.findIndex((a) => !a.trim());
  if (blank >= 0) throw usageError(c, `${named(c.args[blank]!)} is blank`);
  c.args.forEach((name, i) => {
    const bare = name.replace(/\?$/, '');
    const choices = c.argumentChoices?.[bare];
    if (choices && i < parsed.args.length && !choices.includes(parsed.args[i]!))
      throw usageError(c, `${bare} must be one of: ${choices.join(', ')}`);
  });
  for (const f of c.flags) {
    if (
      f.required &&
      !f.confirms &&
      parsed.flags[f.name] === undefined &&
      !f.required_unless?.some((name) => parsed.flags[name] !== undefined)
    )
      throw usageError(c, `${usage(c)} requires --${f.name}`);
    if (parsed.flags[f.name] !== undefined)
      for (const conflict of f.conflicts ?? []) {
        if (parsed.flags[conflict] !== undefined)
          throw usageError(c, `--${f.name} conflicts with --${conflict}`);
      }
  }
  return parsed;
}

/**
 * Why `spec`, a flag that must follow another, cannot follow `previous`: it
 * names the flag it goes after, and never the value it was given.
 */
function followError(spec: Flag, previous: Flag | undefined, c: Command | undefined): string {
  const leader = `--${spec.follows}`;
  const shape = `${leader} SECRET --${spec.name} ${spec.name === 'as' ? 'VAR' : 'FILE'}`;
  const sibling = c?.flags.find((f) => f.follows !== undefined && f.follows === previous?.name);
  if (sibling)
    return `--${spec.name} goes after ${leader}; --${previous!.name} takes --${sibling.name}`;
  if (previous?.name === spec.name)
    return `--${spec.name} was given twice for one ${leader}; each takes one: ${shape}`;
  return `--${spec.name} names what the ${leader} directly before it is bound as; type it right after one: ${shape}`;
}

/**
 * The exit status of a command line the parser refuses, as `mandala-py` and
 * POSIX tools use. Every other failure keeps 1: a value that parses and the
 * SDK then refuses (`--cpu 0`, also `invalid_arguments`), and any refusal
 * from the platform.
 */
const USAGE_EXIT = 2;

/**
 * A mistake in how a command was typed, exiting {@link USAGE_EXIT} and
 * carrying that command's full usage — the usage line, what it does and every
 * flag — rather than the one line that used to be the whole message. Without a
 * command there is nothing to show unless the caller passes the help to show,
 * a group's for a word typed under it.
 */
function usageError(
  c: Command | undefined,
  message: string,
  shown: string | undefined = c && help(c.path),
): CliError {
  return new CliError('invalid_arguments', message, undefined, USAGE_EXIT, shown);
}

export function help(path = ''): string {
  const matches = COMMANDS.filter((c) => !path || c.path === path || c.path.startsWith(`${path} `));
  const exact = matches.length === 1 ? matches[0] : undefined;
  return `mandala — cloud computers from your terminal\n\n${matches.map((c) => `  ${usage(c)}\n    ${c.description}`).join('\n')}\n\n${[...GLOBAL_FLAGS, ...(exact?.flags ?? [])].map((f) => `  --${f.name}${f.alias ? `, -${f.alias}` : ''}${f.type === 'boolean' ? '' : ` <${f.type}>`}${f.required ? (f.required_unless?.length ? ` (required unless ${f.required_unless.map((name) => `--${name}`).join(' or ')})` : ' (required)') : ''}  ${f.description}`).join('\n')}\n\nMANDALA_API_KEY authenticates requests; MANDALA_BASE_URL optionally selects a server.\nMANDALA_MODEL_KEY is your own model key for agent run, chat and resume; unset, a run spends the account's AI credits. No credentials are needed for help, version, manifest, completion, login or logout.\n${path.startsWith('ssh') ? `\nmandala ssh: our options go before <computer> (with --setup, --key, --no-proof and --json may follow it);\neverything after it goes to ssh unchanged. It never falls back to mandala terminal.\nMANDALA_SSH_GATEWAY=host[:port] (default ssh.mandala.computer:2222) and\nMANDALA_SSH_GATEWAY_KNOWN_HOSTS (a known_hosts line, or file, pinning that gateway's key)\npoint the SSH commands at another gateway.\n` : ''}`;
}
