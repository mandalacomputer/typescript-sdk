/**
 * The platform's `/api/v1` route table, mirrored.
 *
 * Keep in step with the platform's own `/api/v1` route table, which is where
 * these come from. `scripts/check-surface.mjs` does that comparison whenever both
 * repos are checked out — a mirror nobody compares is just a comment, and the Python SDK
 * has no such script, which is how three routes reached the platform without it
 * ever noticing.
 *
 * This mirrors the table in FULL, including the routes this SDK cannot yet
 * call. Those are named in UNIMPLEMENTED, which is what keeps the distance
 * between the two visible rather than letting it grow quietly: "every call
 * lands on an allowlisted route" stays true no matter how few calls there are.
 */

export type Route = [method: string, pattern: string];

export const ALLOWED: ReadonlySet<string> = new Set(
  (
    [
      // A computer's credential gateway bindings: secrets sent upstream for
      // it, never delivered to it.
      ['GET', 'computers/:id/credential-gateway'],
      ['POST', 'computers/:id/credential-gateway'],
      ['DELETE', 'computers/:id/credential-gateway/:binding'],
      ['GET', 'computers/:id/guest-token'],
      ['PUT', 'computers/:id/guest-token'],
      ['GET', 'templates'],
      // The template document format (platform OPL-3568): the published JSON
      // Schema, and a check of a document against it that stores nothing.
      ['GET', 'templates/schema'],
      ['POST', 'templates/validate'],
      // The store (platform OPL-3789, OPL-3830). Publish a document under a ref
      // of your own, read one back, retire one.
      ['POST', 'templates'],
      ['GET', 'templates/:namespace/:name'],
      ['DELETE', 'templates/:namespace/:name'],
      // Compiling a document into an image (platform OPL-3791, OPL-3794). The
      // job, its record, and the two halves of watching it — a poll and a
      // stream.
      ['POST', 'builds'],
      ['GET', 'builds'],
      ['GET', 'builds/:id'],
      ['POST', 'builds/:id/cancel'],
      ['GET', 'builds/:id/progress'],
      ['GET', 'builds/:id/events'],
      ['GET', 'sizes'],
      ['GET', 'account'],
      // The account's policy switches: everyone reads them, owners change them.
      ['GET', 'account/policy'],
      ['PATCH', 'account/policy'],
      ['GET', 'account/audit'],
      ['GET', 'account/audit/export'],
      // A pending account closure: owners read whether one is scheduled, and
      // cancel it.
      ['GET', 'account/closure'],
      ['POST', 'account/closure/cancel'],

      ['GET', 'computers'],
      ['POST', 'computers'],
      ['GET', 'computers/:id'],
      ['PATCH', 'computers/:id'],
      ['DELETE', 'computers/:id'],
      ['POST', 'computers/:id/start'],
      ['POST', 'computers/:id/stop'],
      ['POST', 'computers/:id/suspend'],
      ['POST', 'computers/:id/restart'],
      ['POST', 'computers/:id/clone'],

      // Taking up the offer a refused resize makes, and reading how it went.
      // `moves` is a collection rather than `computers/:id/move`, which is the
      // platform's decision: a per-computer read could not tell a computer with
      // no move from an id that does not exist.
      ['POST', 'computers/:id/move'],
      ['PUT', 'computers/:id/workspace'],
      // Public URLs (platform OPL-3753): a port inside a computer served on
      // `<label>.mandala.dev`.
      ['GET', 'computers/:id/public-urls'],
      ['POST', 'computers/:id/public-urls'],
      ['PATCH', 'computers/:id/public-urls/:urlId'],
      ['DELETE', 'computers/:id/public-urls/:urlId'],
      ['GET', 'moves'],

      // Computer use.
      ['GET', 'computers/:id/screenshot'],
      ['POST', 'computers/:id/input'],
      ['POST', 'computers/:id/exec'],
      ['POST', 'computers/:id/browser-connections'],
      ['DELETE', 'computers/:id/browser-connections/:connection'],
      ['POST', 'computers/:id/browser-connections/:connection/renew'],
      ['GET', 'computers/:id/exec/:pid'],
      ['DELETE', 'computers/:id/exec/:pid'],
      ['GET', 'computers/:id/executions/:executionId'],
      ['GET', 'computers/:id/executions/:executionId/output'],
      ['POST', 'computers/:id/executions/:executionId/retained-output'],
      ['GET', 'computers/:id/results'],
      ['GET', 'computers/:id/results/:resultId'],
      ['GET', 'computers/:id/results/:resultId/output'],
      ['DELETE', 'computers/:id/results/:resultId'],
      ['GET', 'computers/:id/artifacts'],
      ['POST', 'computers/:id/artifacts'],
      ['GET', 'computers/:id/artifacts/:artifactId'],
      ['GET', 'computers/:id/artifacts/:artifactId/download'],
      ['DELETE', 'computers/:id/artifacts/:artifactId'],
      ['GET', 'computers/:id/activities'],
      ['GET', 'computers/:id/activities/:activity'],
      ['GET', 'computers/:id/activities/:activity/results'],
      ['GET', 'computers/:id/signals'],
      ['GET', 'computers/:id/windows'],
      ['POST', 'computers/:id/windows/:window'],
      // The desktop's clipboard (platform OPL-3743, OPL-3768). Session-only for
      // its first month; on v1 since the shape settled by not moving.
      ['GET', 'computers/:id/clipboard'],
      ['PUT', 'computers/:id/clipboard'],

      // The agent loop, and the same engine behind an OpenAI-shaped door.
      ['POST', 'computers/:id/agent'],
      ['POST', 'chat/completions'],
      // Agent threads: the conversations agent runs keep, continued by id.
      ['GET', 'agent/threads'],
      ['GET', 'agent/threads/:thread'],
      ['DELETE', 'agent/threads/:thread'],
      // Background agent runs: started, then read back or cancelled by id.
      ['POST', 'computers/:id/agent/runs'],
      ['GET', 'agent/runs'],
      ['GET', 'agent/runs/:run'],
      ['POST', 'agent/runs/:run/cancel'],
      // Agent schedules: background runs started on a timetable.
      ['POST', 'computers/:id/agent/schedules'],
      ['GET', 'agent/schedules'],
      ['GET', 'agent/schedules/:schedule'],
      ['PATCH', 'agent/schedules/:schedule'],
      ['DELETE', 'agent/schedules/:schedule'],

      // Files in and out of the guest.
      ['PUT', 'computers/:id/files'],
      ['GET', 'computers/:id/files'],
      ['GET', 'computers/:id/files/list'],
      ['PUT', 'computers/:id/files/uploads'],
      ['GET', 'computers/:id/files/uploads'],
      ['DELETE', 'computers/:id/files/uploads'],

      // Snapshots.
      ['GET', 'snapshots'],
      ['GET', 'computers/:id/snapshots'],
      ['POST', 'computers/:id/snapshots'],
      ['POST', 'snapshots/:id/restore'],
      ['POST', 'snapshots/:id/clone'],
      ['DELETE', 'snapshots/:id'],
      ['GET', 'computers/:id/schedule'],
      ['PUT', 'computers/:id/schedule'],
      ['DELETE', 'computers/:id/schedule'],

      // What the account has used. Account-scoped like `moves`, and for a
      // related reason: the figures include computers that have since been
      // deleted, which is precisely the line an unexplained invoice is about.
      ['GET', 'usage'],
      ['GET', 'credits'],

      // How long the automatic snapshots a schedule takes are kept. Account
      // scoped like `usage` and `moves`, and read-only on every surface: the
      // plan owns retention.
      ['GET', 'retention'],

      // Account webhooks (platform OPL-4300): the transport for a caller that
      // wants to be woken rather than to wait. Account-scoped like `usage`,
      // and for a related reason: one subscription hears from many computers,
      // some of which do not exist yet. The secret is answered by exactly two
      // of these — the create and the rotate — and never by a read.
      ['GET', 'webhooks'],
      ['POST', 'webhooks'],
      ['GET', 'webhooks/:id'],
      ['PATCH', 'webhooks/:id'],
      ['DELETE', 'webhooks/:id'],
      ['POST', 'webhooks/:id/rotate'],
      ['POST', 'webhooks/:id/test'],
      ['GET', 'webhooks/:id/deliveries'],

      // SSH access: the caller's own public keys, which belong to the person
      // rather than the account, and whether SSH is on for one computer.
      ['GET', 'ssh-keys'],
      ['POST', 'ssh-keys'],
      ['POST', 'ssh-keys/challenge'],
      ['DELETE', 'ssh-keys/:id'],
      ['GET', 'computers/:id/ssh'],
      ['PUT', 'computers/:id/ssh'],

      // A computer's secret bindings, read and replaced whole (OPL-4963).
      ['GET', 'computers/:id/secrets'],
      ['PUT', 'computers/:id/secrets'],

      // The account's secret store (OPL-4984).
      ['GET', 'secrets'],
      ['POST', 'secrets'],
      ['GET', 'secrets/:id'],
      ['PUT', 'secrets/:id'],
      ['DELETE', 'secrets/:id'],

      // The account's workspaces (OPL-5057), and their create, rename and
      // delete (OPL-5473).
      ['GET', 'workspaces'],
      ['POST', 'workspaces'],
      ['GET', 'workspaces/:id'],
      ['PATCH', 'workspaces/:id'],
      ['DELETE', 'workspaces/:id'],
      ['GET', 'workspaces/:id/members'],

      // Who the credential is, and the holder's own API keys (OPL-5053).
      ['GET', 'whoami'],
      ['GET', 'api-keys'],
      ['POST', 'api-keys'],
      ['DELETE', 'api-keys/:id'],

      // Lifecycle operations, read only (OPL-5055).
      ['GET', 'operations'],
      ['GET', 'operations/:id'],
    ] as Route[]
  ).map(([m, p]) => `${m} ${p}`),
);

/**
 * Routes the platform exposes that this SDK deliberately does not wrap, each
 * with its reason.
 *
 * Two kinds belong here, and each entry says which:
 *
 * - A route intentionally not exposed, with the reason it never will be.
 * - A route the platform has shipped ahead of this SDK's method for it,
 *   marked "no client method yet" and naming the ticket that added it. It
 *   leaves this set in the change that adds the method.
 *
 * What does not belong is a route nobody decided about (OPL-5026 closed the
 * last of those). Adding one means saying why here, which is the point: the
 * alternative is a set of routes nobody is tracking, on a surface whose whole
 * design is that it is enumerable.
 */
export const UNIMPLEMENTED: ReadonlySet<string> = new Set([
  // The OpenAI-shaped door onto the agent loop. Deliberately not wrapped: a
  // caller who wants it already has an OpenAI client and points its baseURL
  // here, and a second, worse OpenAI client inside this SDK would be a
  // maintenance obligation with no user.
  'POST chat/completions',
  // The account's policy switches, new on the platform. Not wrapped yet: an
  // owner sets them in the dashboard, and a caller who needs them from code can
  // send the request directly until a release wraps them.
  'GET account/policy',
  'PATCH account/policy',
  // A pending account closure, new on the platform: whether one is scheduled,
  // and its cancellation. Not wrapped yet: an owner asks for a closure and
  // cancels it in the dashboard, and a caller who needs the read or the cancel
  // from code can send the request directly until a release wraps them.
  'GET account/closure',
  'POST account/closure/cancel',
]);

/**
 * Every query parameter, header and body field the platform documents, by route.
 *
 * The second mirror, and the one the first turned out to need. ALLOWED proves
 * the SDK can reach every route; it cannot say whether a call carries the
 * arguments that make the route worth reaching, and for four parameters it did
 * not. `POST computers/:id/stop` was reachable and `force` was not, so a guest
 * that would not shut down had no answer. `GET computers/:id/screenshot` was
 * reachable and `fresh` was not, so every drive loop read the screen as it was
 * up to 1.5 seconds before its own last click. Both routes were green in every
 * test in this directory.
 *
 * Mirrored from the platform's own documented-parameter table, compared by
 * `scripts/check-surface.mjs` whenever both are checked out. That
 * table is the published contract — it is what generates the OpenAPI document
 * and the docs site — so a parameter absent from it is one no caller has been
 * told about, and a parameter here that is absent from it is one this SDK is
 * sending into a handler that ignores it.
 *
 * Kept in the wire spelling, not this SDK's: `ram_mb` and not `ramMb`, so the
 * comparison is against what the platform actually reads.
 */
export const PARAMETERS: ReadonlyMap<string, readonly string[]> = new Map([
  ['GET computers/:id/credential-gateway', []],
  ['DELETE computers/:id/credential-gateway/:binding', []],
  ['GET computers/:id/guest-token', []],
  ['PUT computers/:id/guest-token', ['body:enabled']],
  [
    'POST computers/:id/credential-gateway',
    ['body:auth_header', 'body:methods', 'body:origin', 'body:path_prefix', 'body:secret_id'],
  ],

  [
    'POST computers/:id/browser-connections',
    ['body:lifecycle_version', 'body:lease_seconds', 'body:max_duration_seconds'],
  ],
  ['POST computers/:id/browser-connections/:connection/renew', []],
  ['DELETE computers/:id/browser-connections/:connection', []],
  ['GET templates', []],
  ['GET templates/schema', []],
  ['POST templates/validate', []],
  ['POST templates', []],
  // `version` on both halves of the ref route, and the two mean different
  // things by omission: the newest on a read, every version on a retire. An
  // EMPTY one is refused by this SDK before it is sent — see
  // paths.templateVersion, and the platform defect it exists to be on the right
  // side of.
  ['GET templates/:namespace/:name', ['query:version']],
  ['DELETE templates/:namespace/:name', ['query:version']],
  ['POST builds', ['query:no_reuse']],
  // The third fan-out listing, and the last to be able to say so: the platform
  // has answered 503 on this route since it started merging across the fleet,
  // and only documented the way out of it in OPL-3840.
  ['GET builds', ['query:allow_partial']],
  ['GET builds/:id', []],
  ['POST builds/:id/cancel', []],
  ['GET builds/:id/progress', []],
  ['GET builds/:id/events', []],
  ['GET sizes', []],
  ['GET account', []],
  ['GET account/policy', []],
  [
    'PATCH account/policy',
    ['body:disable_agent', 'body:disable_snapshot_schedules', 'body:require_mfa'],
  ],
  [
    'GET account/audit',
    [
      'query:action',
      'query:actor',
      'query:cursor',
      'query:from',
      'query:limit',
      'query:target',
      'query:to',
    ],
  ],
  [
    'GET account/audit/export',
    [
      'query:action',
      'query:actor',
      'query:cursor',
      'query:format',
      'query:from',
      'query:target',
      'query:to',
    ],
  ],
  ['GET account/closure', []],
  ['POST account/closure/cancel', []],

  ['GET computers', ['query:allow_partial', 'query:state', 'query:workspace_id']],
  [
    'POST computers',
    [
      'body:name',
      'body:size',
      'body:template',
      'body:template_transfer',
      'body:cpu',
      'body:ram_mb',
      'body:disk_gb',
      'body:resolution',
      'body:start',
      'body:secrets',
      'body:browser_proxy',
      'body:egress_proxy',
      'body:workspace_id',
      'body:ends_at',
      'body:ends_in_hours',
      // Every lifecycle call carries one (platform OPL-5127).
      'header:Idempotency-Key',
    ],
  ],
  ['GET computers/:id', []],
  [
    'PATCH computers/:id',
    [
      'body:name',
      'body:cpu',
      'body:ram_mb',
      'body:disk_gb',
      'body:idle_suspend_min',
      'body:browser_proxy',
      'body:egress_proxy',
      'body:ends_at',
      'body:ends_in_hours',
      'header:Idempotency-Key',
    ],
  ],
  ['DELETE computers/:id', ['query:snapshots', 'query:expect', 'header:Idempotency-Key']],
  ['POST computers/:id/start', ['query:resume_only', 'header:Idempotency-Key']],
  ['POST computers/:id/stop', ['query:force', 'header:Idempotency-Key']],
  ['POST computers/:id/suspend', ['header:Idempotency-Key']],
  ['POST computers/:id/restart', ['header:Idempotency-Key']],
  ['POST computers/:id/clone', ['body:name', 'header:Idempotency-Key']],
  // The sizing group and nothing else. The platform reads only these three off a
  // move and ignores the rest, so a name sent here would be dropped silently —
  // which is why MoveArgs has no room for one.
  [
    'POST computers/:id/move',
    ['body:cpu', 'body:ram_mb', 'body:disk_gb', 'header:Idempotency-Key'],
  ],
  ['PUT computers/:id/workspace', ['body:workspace_id']],
  ['POST computers/:id/public-urls', ['body:port', 'body:label', 'body:access']],
  ['PATCH computers/:id/public-urls/:urlId', ['body:port', 'body:access']],
  ['GET moves', []],

  // Computer use.
  [
    'GET computers/:id/screenshot',
    [
      'query:w',
      'query:fresh',
      'query:format',
      'query:quality',
      'query:region',
      'query:scale',
      'query:capture',
    ],
  ],
  [
    'POST computers/:id/input',
    [
      'body:type',
      'body:path',
      'body:scroll_x',
      'body:scroll_y',
      'body:action',
      'body:x',
      'body:y',
      'body:coordinate',
      'body:start_coordinate',
      'body:text',
      'body:key',
      'body:keys',
      'body:button',
      'body:scroll_direction',
      'body:amount',
      'body:scroll_amount',
      'body:duration',
      // A click's repeat count and the post-action window context (OPL-5472).
      'body:count',
      'query:context',
    ],
  ],
  [
    'POST computers/:id/exec',
    [
      'body:command',
      'body:session',
      'body:timeout_s',
      'body:background',
      'body:cwd',
      'body:env',
      'body:retain_output',
    ],
  ],
  ['GET computers/:id/exec/:pid', []],
  ['DELETE computers/:id/exec/:pid', []],
  ['GET computers/:id/executions/:executionId', []],
  ['GET computers/:id/activities', ['query:cursor', 'query:changes']],
  ['GET computers/:id/activities/:activity', []],
  ['GET computers/:id/activities/:activity/results', []],
  ['GET computers/:id/signals', ['query:since', 'query:limit']],
  [
    'GET computers/:id/executions/:executionId/output',
    ['query:stdout_offset', 'query:stderr_offset', 'query:limit'],
  ],
  ['GET computers/:id/windows', ['query:include']],
  [
    'POST computers/:id/executions/:executionId/retained-output',
    ['body:max_bytes_per_stream', 'body:retention_seconds'],
  ],
  ['GET computers/:id/results', []],
  ['GET computers/:id/results/:resultId', []],
  ['GET computers/:id/results/:resultId/output', ['query:stream', 'query:offset', 'query:limit']],
  ['DELETE computers/:id/results/:resultId', []],
  ['GET computers/:id/artifacts', []],
  [
    'POST computers/:id/artifacts',
    [
      'body:path',
      'body:expected_size',
      'body:expected_sha256',
      'body:execution_id',
      'body:max_bytes',
      'body:retention_seconds',
    ],
  ],
  ['GET computers/:id/artifacts/:artifactId', []],
  ['GET computers/:id/artifacts/:artifactId/download', []],
  ['DELETE computers/:id/artifacts/:artifactId', []],
  [
    'POST computers/:id/windows/:window',
    ['body:action', 'body:x', 'body:y', 'body:width', 'body:height'],
  ],
  ['GET computers/:id/clipboard', []],
  ['PUT computers/:id/clipboard', ['body:text']],

  [
    'POST computers/:id/agent',
    [
      'body:max_cost_usd',
      'header:X-Model-Key',
      'body:prompt',
      'body:system',
      'body:max_steps',
      'body:model',
      'body:provider',
      'body:stream',
      'body:thread_id',
      'body:store',
      'body:messages',
    ],
  ],
  [
    'POST chat/completions',
    [
      'header:X-Model-Key',
      'body:computer_id',
      'body:messages',
      'body:model',
      'body:provider',
      'body:max_steps',
      'body:stream',
      'body:thread_id',
      'body:store',
    ],
  ],
  ['GET agent/threads', ['query:computer_id', 'query:limit', 'query:before']],
  ['GET agent/threads/:thread', []],
  ['DELETE agent/threads/:thread', []],
  [
    'POST computers/:id/agent/runs',
    [
      'header:X-Model-Key',
      'body:prompt',
      'body:system',
      'body:max_cost_usd',
      'body:max_steps',
      'body:model',
      'body:provider',
      'body:thread_id',
      'body:store',
      'body:messages',
    ],
  ],
  ['GET agent/runs', ['query:computer_id', 'query:status', 'query:limit', 'query:before']],
  ['GET agent/runs/:run', []],
  ['POST agent/runs/:run/cancel', []],
  [
    'POST computers/:id/agent/schedules',
    [
      'body:cron',
      'body:max_cost_usd',
      'body:max_steps',
      'body:model',
      'body:name',
      'body:paused',
      'body:prompt',
      'body:provider',
      'body:thread_id',
      'body:timezone',
    ],
  ],
  ['GET agent/schedules', ['query:before', 'query:computer_id', 'query:limit']],
  ['GET agent/schedules/:schedule', []],
  [
    'PATCH agent/schedules/:schedule',
    [
      'body:cron',
      'body:max_cost_usd',
      'body:max_steps',
      'body:model',
      'body:name',
      'body:paused',
      'body:prompt',
      'body:provider',
      'body:thread_id',
      'body:timezone',
    ],
  ],
  ['DELETE agent/schedules/:schedule', []],

  // The file body is the file, raw — there are no named fields to mirror.
  ['PUT computers/:id/files', ['query:path', 'query:no_wake', 'query:overwrite']],
  ['GET computers/:id/files', ['query:path', 'query:no_wake', 'header:Range']],
  ['GET computers/:id/files/list', ['query:path']],
  [
    'PUT computers/:id/files/uploads',
    [
      'query:no_wake',
      'query:offset',
      'query:overwrite',
      'query:path',
      'query:size',
      'query:upload_id',
    ],
  ],
  ['GET computers/:id/files/uploads', ['query:no_wake', 'query:path', 'query:upload_id']],
  ['DELETE computers/:id/files/uploads', ['query:no_wake', 'query:path', 'query:upload_id']],

  ['GET snapshots', ['query:allow_partial', 'query:include']],
  ['GET computers/:id/snapshots', []],
  ['POST computers/:id/snapshots', ['body:name', 'body:memory']],
  ['POST snapshots/:id/restore', ['header:Idempotency-Key']],
  [
    'POST snapshots/:id/clone',
    ['body:name', 'body:memory', 'body:inherit_secrets', 'header:Idempotency-Key'],
  ],
  ['DELETE snapshots/:id', []],
  ['GET computers/:id/schedule', []],
  ['PUT computers/:id/schedule', ['body:enabled', 'body:hour', 'body:minute', 'body:tz']],
  ['DELETE computers/:id/schedule', []],

  // Both bounds, and both optional: with neither, the platform answers over the
  // account's current billing period.
  ['GET usage', ['query:from', 'query:to']],
  ['GET credits', ['query:before', 'query:limit']],

  ['GET retention', []],

  // The same five fields on the create and the update, with `url` the one the
  // create cannot omit. `events` and `computers` are lists, and an EMPTY one is
  // the platform's spelling of "every one" — sent as itself, never dropped.
  ['GET webhooks', []],
  [
    'POST webhooks',
    ['body:url', 'body:description', 'body:events', 'body:computers', 'body:enabled'],
  ],
  ['GET webhooks/:id', []],
  [
    'PATCH webhooks/:id',
    ['body:url', 'body:description', 'body:events', 'body:computers', 'body:enabled'],
  ],
  ['DELETE webhooks/:id', []],
  ['POST webhooks/:id/rotate', []],
  ['POST webhooks/:id/test', []],
  ['GET webhooks/:id/deliveries', ['query:before', 'query:limit', 'query:state']],

  // A key is one OpenSSH public key line; `name` is optional.
  ['GET ssh-keys', []],
  [
    'POST ssh-keys',
    ['body:public_key', 'body:name', 'body:challenge', 'body:signature', 'body:replaces'],
  ],
  ['POST ssh-keys/challenge', []],
  ['DELETE ssh-keys/:id', []],
  ['GET computers/:id/ssh', []],
  ['PUT computers/:id/ssh', ['body:enabled']],

  // The replace takes the whole list and the version it was read at.
  ['GET computers/:id/secrets', []],
  ['PUT computers/:id/secrets', ['body:secrets', 'body:version']],

  // The account's secret store (OPL-4984).
  ['GET secrets', ['query:workspace_id']],
  ['POST secrets', ['body:name', 'body:value', 'body:workspace_id']],
  ['GET secrets/:id', ['query:workspace_id']],
  ['PUT secrets/:id', ['body:revision_id', 'body:value', 'body:workspace_id']],
  ['DELETE secrets/:id', ['query:revision_id', 'query:workspace_id']],

  // The account's workspaces (OPL-5057). The reads take no parameter; the
  // create and the rename take a name (OPL-5473).
  ['GET workspaces', []],
  ['POST workspaces', ['body:name']],
  ['GET workspaces/:id', []],
  ['PATCH workspaces/:id', ['body:name']],
  ['DELETE workspaces/:id', []],
  ['GET workspaces/:id/members', []],

  // Who the credential is, and the holder's own API keys (OPL-5053).
  ['GET whoami', []],
  ['GET api-keys', []],
  [
    'POST api-keys',
    [
      'body:computer_ids',
      'body:expires_at',
      'body:expires_in_hours',
      'body:manage_keys',
      'body:name',
      'body:workspace_id',
    ],
  ],
  ['DELETE api-keys/:id', []],

  // Lifecycle operations, read only (OPL-5055).
  ['GET operations', ['query:computer_id', 'query:cursor', 'query:limit', 'query:idempotency_key']],
  ['GET operations/:id', []],
]);

/**
 * Parameters the SDK deliberately omits.
 *
 * The input parameters are alternate spellings of something it does send. The
 * input route accepts Anthropic and OpenAI computer-use vocabularies alongside this API's own, so a
 * model's `tool_use.input` block can be forwarded without translation — which
 * leaves several fields with two names apiece. Picking one and sending it
 * consistently is the point; sending both would be two ways for the same call
 * to mean different things. The OpenAI dialect's own fields (`type`, `path`,
 * `scroll_x`, `scroll_y`, `button`) are sent by `inputBatch()`, which speaks it
 * whole; the single-action helpers keep this API's own vocabulary.
 *
 * Parameters of a route in UNIMPLEMENTED are not listed here — a route nobody
 * calls sends none of its parameters, and repeating all six of chat/completions'
 * would say nothing the route's own line does not.
 */
export const UNIMPLEMENTED_PARAMETERS: ReadonlySet<string> = new Set([
  // `manage_keys: true` is refused from every API key (403): the permission is
  // granted only from a dashboard session, and false is the default. There is
  // nothing for this SDK to send.
  'POST api-keys  body:manage_keys',
  // `keys: ['ctrl', 'c']` is sent instead. The chord-as-one-string form cannot
  // express a key whose own name contains the separator.
  'POST computers/:id/input  body:key',
  // `amount` is sent instead. Same value, two names.
  'POST computers/:id/input  body:scroll_amount',
]);

/**
 * Reduce a concrete path to its route shape, as the platform's proxy does.
 *
 * `:pid` and `:window` rather than a second `:id`, because that is how the
 * platform's own route table spells them and this one is compared against it.
 */
export function patternFor(path: string): string {
  const parts = path.split('/').filter(Boolean);
  const out: string[] = [];
  for (const seg of parts) {
    // Keyed off what the previous segment was normalised TO, not what it was.
    // Read off the raw path, a computer whose id happens to be spelled "exec"
    // turns the action after it into a ':pid' — `computers/exec/start` becomes
    // `computers/:id/:pid`, a shape the platform has no route for, failing this
    // test for a reason nothing about the failure would explain. A segment that
    // already became a parameter is an id, and what follows an id is a literal.
    const prev = out[out.length - 1];
    if (prev === undefined || PATH_PARAMETERS.has(prev)) out.push(seg);
    else if (
      prev === 'computers' ||
      prev === 'snapshots' ||
      prev === 'builds' ||
      prev === 'webhooks' ||
      // `challenge` is a literal after `ssh-keys` (platform OPL-6531); no key
      // id is one, since every key id starts `sshk-`.
      (prev === 'ssh-keys' && seg !== 'challenge') ||
      prev === 'api-keys' ||
      // The account's store, and only there: `computers/:id/secrets` is a
      // literal at the end of a computer's path and has nothing after it.
      (prev === 'secrets' && out.length === 1) ||
      // A workspace (OPL-5057) and an operation (OPL-5055), first segment
      // only, as the platform's patternFor pins them.
      (prev === 'workspaces' && out.length === 1) ||
      (prev === 'operations' && out.length === 1)
    )
      out.push(':id');
    else if (out.length === 3 && out[0] === 'computers' && prev === 'activities')
      out.push(':activity');
    else if (prev === 'exec') out.push(':pid');
    else if (out.length === 3 && out[0] === 'computers' && prev === 'browser-connections')
      out.push(':connection');
    else if (prev === 'executions') out.push(':executionId');
    else if (out.length === 3 && out[0] === 'computers' && prev === 'results')
      out.push(':resultId');
    else if (out.length === 3 && out[0] === 'computers' && prev === 'artifacts')
      out.push(':artifactId');
    else if (out.length === 3 && out[0] === 'computers' && prev === 'credential-gateway')
      out.push(':binding');
    else if (out.length === 3 && out[0] === 'computers' && prev === 'public-urls')
      out.push(':urlId');
    else if (prev === 'windows') out.push(':window');
    // An agent thread's and a background run's id, second segment under
    // `agent` only, as the platform pins them.
    else if (out.length === 2 && out[0] === 'agent' && prev === 'threads') out.push(':thread');
    else if (out.length === 2 && out[0] === 'agent' && prev === 'runs') out.push(':run');
    else if (out.length === 2 && out[0] === 'agent' && prev === 'schedules') out.push(':schedule');
    else out.push(seg);
  }
  // A template ref's two halves, pinned to a THREE-segment path under
  // `templates` — which is what keeps the two-segment literals,
  // `templates/schema` and `templates/validate`, reducing to themselves. The
  // platform's own patternFor pins them the same way and for the same reason,
  // and a mirror that reduced them differently would compare two different
  // tables and call them equal.
  //
  // After the loop rather than inside it, because the rule is about the path's
  // LENGTH: reading it per segment means deciding what `templates/schema` is
  // before knowing whether a third segment follows.
  //
  // Two placeholders and not one: a namespace is an account id and a name is
  // not, so a table entry reading `templates/:id/:id` would look like a typo.
  if (out[0] === 'templates' && out.length === 3) return `templates/:namespace/:name`;
  return out.join('/');
}

/** The placeholders {@link patternFor} produces — path parameters, not request ones. */
const PATH_PARAMETERS: ReadonlySet<string> = new Set([
  ':connection',
  ':binding',
  ':id',
  ':pid',
  ':executionId',
  ':resultId',
  ':artifactId',
  ':window',
  ':activity',
  ':namespace',
  ':name',
  ':thread',
  ':run',
]);
