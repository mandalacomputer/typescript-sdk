/** Resource collections hanging off the client. */

import {
  type AgentResult,
  type AgentRun,
  type AgentRunArgs,
  type AgentRunPage,
  type AgentThread,
  type AgentThreadPage,
  agentRunEnded,
  toAgentRun,
  toAgentRunPage,
  toAgentThread,
  toAgentThreadPage,
} from './agent.js';
import {
  Computer,
  confirmEndTime,
  EphemeralComputer,
  MACOS_READY_MS,
  postAgentRun,
  strandedText,
} from './computer.js';
import {
  AcceptedUnconfirmedError,
  type APIError,
  type AuthenticationError,
  ConflictError,
  errorForEventStatus,
  type isTransient,
  MandalaError,
  NotFoundError,
  OperationFailedError,
  type PermissionDeniedError,
  suppressing,
  TimeoutError,
  type UnavailableError,
  ValidationError,
  WaitCancelledError,
  WaitFailedError,
} from './errors.js';
import type {
  AccountClosure,
  AccountClosureCancelled,
  AccountPolicy,
  AccountQuota,
  ApiKey,
  ApiKeyCreated,
  ApiKeyRevoked,
  AuditLogExport,
  AuditLogPage,
  BuildProgress,
  CredentialGatewayBinding,
  CreditReport,
  LifecycleAck,
  Move,
  Operation,
  OperationPage,
  PublicUrl,
  PublicUrlList,
  PublishedTemplate,
  RestoreAck,
  Retention,
  RetiredTemplates,
  Secret,
  SecretList,
  Size,
  Snapshot,
  SshKey,
  SshKeyChallenge,
  Template,
  TemplateBuild,
  TemplateCheck,
  UsageReport,
  Webhook,
  WebhookCreated,
  WebhookDelivery,
  Whoami,
  Workspace,
  WorkspaceDeleted,
  WorkspaceMember,
} from './models.js';
import {
  belongsToComputer,
  buildContradiction,
  expectMoves,
  isBuildTerminal,
  isUnreachableStub,
  listRow,
  str,
  toAccountClosure,
  toAccountClosureCancelled,
  toAccountPolicy,
  toAccountQuota,
  toApiKey,
  toApiKeyCreated,
  toApiKeyRevoked,
  toAuditLogPage,
  toBuildProgress,
  toCredentialGatewayBinding,
  toCredentialGatewayBindings,
  toCreditReport,
  toLifecycleAck,
  toMove,
  toOperation,
  toOperationPage,
  toPublicUrl,
  toPublicUrlList,
  toPublishedTemplate,
  toRetention,
  toRetiredTemplates,
  toSecret,
  toSecretList,
  toSize,
  toSnapshot,
  toSshKey,
  toSshKeyChallenge,
  toTemplate,
  toTemplateBuild,
  toTemplateCheck,
  toUsageReport,
  toWebhook,
  toWebhookCreated,
  toWebhookDelivery,
  toWhoami,
  toWorkspace,
  toWorkspaceDeleted,
  toWorkspaceMember,
  unmatchableRows,
} from './models.js';
import * as P from './paths.js';
import { replayedComputer, replayedComputerId } from './replay.js';
import {
  IDEMPOTENCY_KEY_HEADER,
  idempotencyHeaders,
  type Listing,
  type SSEEvent,
  type Transport,
} from './transport.js';
import {
  checkWait,
  deadlineSignal,
  isDeadlineAbort,
  isTransientForPoll,
  retryDelay,
  sleep,
  sleepUntilNextPoll,
  type WaitOptions,
} from './wait.js';

/**
 * Options for the three reads that fan out across the fleet.
 *
 * `allowPartial` opts into a short answer when a hypervisor cannot be reached,
 * instead of the 503 the platform answers by default. The platform fails closed
 * here on purpose: a short list reads exactly like the missing rows were
 * deleted, and the failure that produces is a duplicate create or a report that
 * an account is empty when it is not.
 *
 * Opting in means taking on that check yourself — {@link Listing.incomplete} is
 * how, and it is `null` exactly when the answer was complete. On
 * {@link Builds.list} it is the ONLY way, because that listing never carries
 * stub rows to notice — so `listWithStatus` is the spelling to reach for there.
 * It is the only way on a SNAPSHOT listing too whenever the key is scoped to
 * one workspace: those stubs come from the placement cache, which has no
 * workspace column, and the platform withholds them rather than name such a
 * credential ids from workspaces it cannot see. The computer listing is the one
 * exception since OPL-4554 — its unreachable rows are served from the control
 * plane's own record, which does have that column, so a workspace-scoped key
 * sees them.
 */
export type ListOptions = { allowPartial?: boolean; signal?: AbortSignal };

/**
 * {@link ListOptions}, plus the lifecycle filter only the computer listing has.
 *
 * Its own type rather than a field on `ListOptions`, because the other two
 * listings do not read a `state`: widening the shared type would make
 * `snapshots.list({ state: 'deleted' })` compile and then narrow nothing —
 * which is the silent no-op this SDK refuses everywhere else it can.
 */
export type ComputerListOptions = ListOptions & {
  state?: P.ComputerState;
  /**
   * Only the computers in this workspace (an id from
   * `client.workspaces.list()`), or with `'unassigned'` only the computers in
   * no workspace. A workspace the key cannot reach — and `'unassigned'` from a
   * key confined to a workspace — is a `NotFoundError`.
   */
  workspaceId?: string;
};

/** What every method here accepts beyond its own arguments. */
export type CallOptions = { signal?: AbortSignal };

/**
 * What a lifecycle call — create, clone, start, stop, suspend, restart,
 * restore, update, rename, relocate, delete, and the create inside `launch`
 * and `ephemeral` — accepts beside {@link CallOptions}
 * (platform OPL-5127).
 *
 * Every lifecycle call sends an `Idempotency-Key`: a fresh random one per call
 * unless you pass your own here. Pass one when you may send the SAME call again
 * after losing its answer — a crash, a timeout, a dropped connection — and it
 * will not be done twice: for 24 hours the platform answers the same key and
 * request with the first call's answer, or `ConflictError` with `code:
 * "idempotency_in_progress"` while it still runs. A replayed answer carries no
 * desktop credentials (`vnc`); `refresh()` the computer for them.
 *
 * A `5xx` that names an `operation_id` is an unknown outcome: the key is
 * spent, and for 24 hours a resend answers `ConflictError` with `code:
 * "idempotency_outcome_unknown"`. Then, and after that answer, read the
 * computer, or the operation with `operations.get(err.operationId)` or
 * `operations.list({ idempotencyKey })`. A `5xx` that names none may have been
 * refused before it was sent anywhere, which releases the key, and a resend is
 * carried out. One made in front of the platform (such as a `504` from a
 * proxy) can arrive while the first call is still running: a resend then
 * answers `ConflictError` with `code: "idempotency_in_progress"`, and that
 * call's own answer once it has ended. Resending the same call under the same
 * key is safe after ANY `5xx`. Keys are kept per credential scope.
 *
 * An error whose outcome is unknown carries the key it was sent with as
 * `idempotencyKey`. 1 to 255 characters, each printable ASCII other than a
 * space.
 */
export type IdempotencyOptions = { idempotencyKey?: string };

/**
 * How {@link Snapshots.clone} treats a MEMORY snapshot (platform OPL-4964).
 * Ignored for a disk snapshot, which has no session to resume.
 */
export type SnapshotCloneOptions = CallOptions &
  IdempotencyOptions & {
    /**
     * `false` builds the new computer from the snapshot's disk alone, with its
     * own network identity: it ends its build stopped, and boots fresh when you
     * start it. The way out when the saved session is what is broken. Defaults
     * to `true`, which resumes the session.
     */
    memory?: boolean;
    /**
     * Consent to resuming a memory snapshot of a computer that held secrets. The
     * new computer holds the SAME credentials, bound to the same secrets at the
     * revisions its memory holds, and gets current values at its next reboot.
     * Without it such a clone is built from the disk and says so — see
     * {@link Computer.memoryDropped}. It lands in the source's workspace. A
     * resumed copy gets its own MAC and address, its name as hostname, a new
     * machine ID and SSH host keys, and its own desktop password before its
     * network comes up, so it runs beside its source; if that fails it is left
     * stopped.
     */
    inheritSecrets?: boolean;
  };

/**
 * The one computer a route promised, refused when the payload was not one.
 *
 * {@link Computer.refresh} already guards its own answer this way, and for the
 * same reason: an empty body flattens to a handle with no id, and everything
 * that handle can do throws about an empty id somewhere else entirely — a
 * TypeError out of a path builder, naming neither the request that came back
 * empty nor the route it came from.
 */
const computerRecord = (data: unknown, method: string, path: string): Record<string, unknown> => {
  const payload = P.computerPayload(data);
  if (!payload.id) throw new MandalaError(`expected a computer from ${method} ${path}`);
  return payload;
};

const oneComputer = (t: Transport, data: unknown, method: string, path: string): Computer =>
  new Computer(t, computerRecord(data, method, path));

export class Computers {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /**
   * Every computer on this account.
   *
   * Desktop credentials are deliberately omitted from a listing — see
   * {@link Computer.vnc}. `(await c.refresh()).vnc` is how a listed computer
   * gets one.
   *
   * Throws `UnavailableError` if part of the fleet could not be reached, unless
   * `allowPartial` is set. Use {@link listWithStatus} to see how short it was.
   *
   * `state` narrows the listing to one point of the lifecycle — and is the only
   * way to see a `deleted` or `lost` computer at all, since no host holds one to
   * list. See {@link P.ComputerState}.
   *
   * `workspaceId` narrows it to one workspace, or with `'unassigned'` to the
   * computers in none; it combines with `state`.
   */
  async list(opts: ComputerListOptions = {}): Promise<Computer[]> {
    return (await this.listWithStatus(opts)).items;
  }

  /**
   * {@link list}, plus whether the platform could answer it in full.
   *
   * The only honest shape for `allowPartial`: the header saying an inventory is
   * short is the whole reason opting in is safe, and a method that dropped it
   * would turn "here is part of the fleet" into "here is the fleet".
   */
  async listWithStatus(opts: ComputerListOptions = {}): Promise<Listing<Computer>> {
    const { items, incomplete } = await this.#t.listing(P.COMPUTERS, {
      // Validated, not tested for truthiness: `allowPartial: "false"` used to
      // send `allow_partial=1` and turn the fail-closed guarantee this method
      // documents into a partial fleet handed over as the whole one. See
      // {@link P.flag}.
      query: {
        allow_partial: P.flag(opts.allowPartial, 'allowPartial') ? 1 : undefined,
        // Refused here rather than at the platform's 400, for the reason
        // {@link P.computerState} gives.
        state: P.computerState(opts.state),
        workspace_id: P.computerWorkspace(opts.workspaceId),
      },
      signal: opts.signal,
    });
    return {
      items: items.map((c) => oneComputer(this.#t, c, 'GET', P.COMPUTERS)),
      incomplete,
    };
  }

  async get(computerId: string, opts: CallOptions = {}): Promise<Computer> {
    const path = P.computer(computerId);
    const data = await this.#t.json('GET', path, { signal: opts.signal });
    return oneComputer(this.#t, data, 'GET', path);
  }

  /**
   * Provision a computer.
   *
   * Anything omitted falls back to the template's defaults. Sizing is capped by
   * the account's plan; exceeding a cap throws `PlanLimitError` naming the
   * limit.
   *
   * `size` is a named size from `client.sizes.list()` — a template and a
   * CPU/RAM/disk shape together, and the shapes the platform keeps pre-booted,
   * so naming one is the likeliest way to get a computer in about a second
   * rather than a cold boot. It cannot be combined with `template`, `cpu`,
   * `ramMb`, `diskGb` or `templateTransfer`; sending both throws before any request is made.
   *
   * On a `template_image_preparing` conflict, inspect the error body's
   * `preparation.state` and `preparation.error`. To continue preparation, wait
   * for `retryAfterMs`, then repeat the original create body with the same
   * `template` and add its `template_transfer` as `templateTransfer`. The token
   * is not an idempotency key: stop after success and do not automatically
   * replay after an ambiguous response. This method never retries a create.
   *
   * `workspaceId` creates it in that workspace rather than the key's own, and
   * names its secrets from there; see {@link P.CreateArgs.workspaceId}.
   *
   * `resolution` is `"WIDTHxHEIGHT"` or `"WIDTHxHEIGHTxDEPTH"` and defaults to
   * `"1280x800x24"`. It is a create-time choice and **only** a create-time
   * choice: the screen is part of the machine QEMU builds, so changing it needs
   * a new one. Pick it deliberately if a model is going to drive this desktop —
   * computer-use accuracy is resolution-sensitive, and every coordinate the
   * model produces is in this space. On a macOS template it cannot be chosen;
   * see {@link P.CreateArgs.resolution}.
   *
   * Returns as soon as the API does — the machine is starting, not ready. Follow
   * with {@link Computer.waitForGuest}.
   *
   * A create that builds a computer which then will not boot is **not** an
   * error: it returns the computer, stopped, with {@link Computer.startError}
   * saying what went wrong. The machine exists and consumes resources either way, so it
   * comes back rather than being thrown away with the exception — check
   * `startError` if it matters, and `start()` may work on a second attempt.
   *
   * On a macOS computer the answer comes once the boot has begun, with status
   * `building`. Poll while it reads `building`, allowing about five minutes;
   * `stopped` means the boot failed, and `startError` does not report it
   * (without secrets it is never set; with secrets it is set only when the start
   * itself was refused). The create's operation reads `running` during the boot
   * and then `succeeded` even if the boot failed. Confirm with a short exec
   * before relying on it.
   */
  async create(
    args: P.CreateArgs = {},
    opts: CallOptions & IdempotencyOptions = {},
  ): Promise<Computer> {
    return (await this.#create(args, opts)).computer;
  }

  /**
   * {@link create}, also saying whether the answer was a replay of an earlier
   * call's, and whether the computer was read just now, through the operation
   * the answer named, rather than taken from the answer itself.
   */
  async #create(
    args: P.CreateArgs,
    opts: CallOptions & IdempotencyOptions,
  ): Promise<{ computer: Computer; replayed: boolean; readAfresh: boolean }> {
    let replayed = false;
    const body = P.createBody(args);
    const endTime = P.endTimeRequest(args);
    const timing = P.exchangeClock();
    const data = await this.#t.json(
      'POST',
      P.COMPUTERS,
      {
        body,
        headers: idempotencyHeaders(opts.idempotencyKey),
        signal: opts.signal,
      },
      (_, headers) => {
        replayed = headers.get('idempotent-replayed')?.trim().toLowerCase() === 'true';
        timing.headers(headers);
      },
    );
    const clock = timing.finish();
    const answer = await replayedComputer(this.#t, data, 'POST', P.COMPUTERS, opts.signal);
    const computer = oneComputer(this.#t, answer, 'POST', P.COMPUTERS);
    confirmEndTime(computer.raw, endTime, 'create', clock, replayed);
    return { computer, replayed, readAfresh: answer !== data };
  }

  /**
   * Create a computer, start it if needed, and wait for its guest agent to answer.
   *
   * Accepts every {@link create} argument unchanged. `start: false` defers the
   * start until the disk is built; launch still starts it before returning.
   * An admitted start is waited on, and a failed start is not retried within
   * one call; a launch resent under its key reads the computer afresh and
   * starts it again.
   *
   * `timeoutMs` defaults to 180,000, or 300,000 for a macOS computer (which can
   * take about five minutes to boot), and is one readiness budget beginning after
   * create returns. Disk, running, guest, secrets, browser proxy, egress
   * proxy and desktop waits share the remaining time; elapsed start work also consumes it. Create and start keep their usual
   * transport deadlines, so this is not a total wall-clock limit on launch.
   * `pollMs` defaults to 3,000 for every stage, and is the ceiling for the
   * secrets, browser proxy, egress proxy and desktop stages, which poll 250ms
   * after their first read and double from there (the desktop probes every
   * 100ms for its first ten answers first): a stage whose answer lands
   * just after a read is noticed within moments rather than a whole interval
   * later. `signal` cancels all stages.
   *
   * `idempotencyKey` is sent on the create only, so a launch resent under the
   * same key after its answer was lost does not create a second computer; the
   * start launch may make afterwards gets a key of its own. An error from the
   * create itself is the create's error, and follows the ordinary rules of
   * {@link IdempotencyOptions}: after a dropped connection a resend replays,
   * and after a `5xx` naming an `operation_id` the key is spent, so read
   * `operations.list({ idempotencyKey })` or `operations.get(err.operationId)`.
   *
   * An error thrown AFTER the create returned — its message starts `launch of
   * <id> failed:` — that carries an `idempotencyKey` carries the CREATE's key
   * (the one given, or the one made when none was) even when the stage that
   * failed was that later start, so passing it back to launch replays the
   * create (the same computer) and runs the rest again. A replayed create
   * answer (`Idempotent-Replayed: true`) is the first attempt's, so launch
   * reads the computer afresh before acting on it: a start that attempt
   * reported failed is sent again rather than thrown again, and a computer
   * stopped or suspended since is started. The start's own key is
   * never handed out as a launch key: sent on a create, it would make a second
   * computer. That create succeeded, so `operations.list({ idempotencyKey })`
   * with the key finds the create's operation, not the failed stage's; when
   * such an error names an `operationId`, that one is the failed stage's own,
   * and `operations.get(err.operationId)` reads how it ended.
   *
   * A computer with secrets bound is also waited on until they have reached
   * its desktop ({@link Computer.waitForSecrets}), so a command run on the
   * returned computer sees them; a delivery that failed throws, naming why.
   * One with a browser proxy is waited on until its guest has it
   * ({@link Computer.waitForBrowserProxy}), so a browser opened on the returned
   * computer uses it. One whose egress proxy names credentials is waited on
   * until its host holds them ({@link Computer.waitForEgressProxy}): until then
   * every connection the computer opens is closed. A Linux computer is waited
   * on until its desktop session exists ({@link Computer.waitForDesktop}), so
   * `exec(..., { desktop: true })` on the returned computer is not refused as
   * "no active desktop session".
   *
   * A macOS computer reads `building` while it boots. If it then reads `stopped`,
   * or `suspended` for a resume, its boot failed, and that is thrown at once.
   *
   * The returned computer is persistent. Failure never deletes it. SDK errors
   * after creation retain their type and include its id; cancellation retains
   * the caller's original reason. Use {@link ephemeral} for scoped cleanup.
   */
  async launch(
    args: P.CreateArgs = {},
    opts: WaitOptions & IdempotencyOptions = {},
  ): Promise<Computer> {
    const { timeoutMs: given, pollMs = 3_000, signal, idempotencyKey } = opts;
    checkWait(given === undefined ? 180_000 : given, pollMs);
    const endTime = P.endTimeRequest(args);
    // A launch with an end time never starts the computer itself (see
    // below), so one that asks to be created stopped could only fail later.
    if (endTime && args.start === false) {
      throw new ValidationError(
        'launch with an end time needs start: create it with computers.create({ start: false }) instead',
      );
    }
    signal?.throwIfAborted();
    // Settled here rather than in create, so an error from a later stage can
    // be handed back with the key that replays THIS create.
    const launchKey = idempotencyKey ?? globalThis.crypto.randomUUID();
    const { computer, replayed, readAfresh } = await this.#create(args, {
      signal,
      idempotencyKey: launchKey,
    });
    const id = computer.id;
    // Which system it runs is known only once the create has answered.
    const macos = computer.os === 'macos';
    const timeoutMs = given === undefined ? (macos ? MACOS_READY_MS : 180_000) : given;
    const deadline = performance.now() + timeoutMs;
    const remaining = (): number => {
      signal?.throwIfAborted();
      const left = deadline - performance.now();
      if (left <= 0) throw new TimeoutError(`readiness budget of ${timeoutMs}ms expired`);
      return left;
    };
    try {
      // A replayed create is the FIRST call's answer, up to 24 hours old: its
      // `start_error`, status and held RAM describe that attempt, not now. A
      // computer it said was running may have been stopped or suspended since,
      // and a start it said failed may be worth sending again. So nothing is
      // read from it until the computer has been read afresh.
      let stale = replayed;
      // A macOS computer reports no held RAM. What tells a boot that has just
      // failed from a computer that was already down is whether this launch saw
      // it `building`. A replayed computer saying so does not count: that is the
      // first call's answer.
      let sawBuilding = readAfresh && computer.isBuilding;
      let startAdmitted = !stale && (computer.runningRamMb ?? 0) > 0;
      let delayMs = 0;
      for (;;) {
        signal?.throwIfAborted();
        // A stale answer goes straight to the refresh below, which clears it.
        if (!stale) {
          // Both terminal states: waitUntilBuilt throws on either at once,
          // with the sentence the other waits use.
          if (computer.buildFailed || computer.halfRemoved) {
            await computer.waitUntilBuilt({ timeoutMs: 0, pollMs, signal });
          }
          if (computer.startError) {
            throw new MandalaError(`did not start: ${computer.startError}`);
          }
          const status = computer.raw.status;
          if (status === 'running' || status === 'stopped' || status === 'suspended') break;
        }
        if (delayMs > 0) await sleep(Math.min(delayMs, remaining()), signal);
        try {
          await computer.refresh({ signal: deadlineSignal(remaining(), signal) });
          stale = false;
          // A later stopped row must not erase an earlier admitted attempt.
          startAdmitted ||= (computer.runningRamMb ?? 0) > 0;
          sawBuilding ||= computer.isBuilding;
          delayMs = pollMs;
        } catch (err) {
          signal?.throwIfAborted();
          if (!isDeadlineAbort(err) && !isTransientForPoll(err)) throw err;
          remaining();
          delayMs = retryDelay(pollMs, err);
        }
      }
      await computer.waitUntilBuilt({ timeoutMs: remaining(), pollMs, signal });
      signal?.throwIfAborted();
      if (computer.startError) {
        throw new MandalaError(`did not start: ${computer.startError}`);
      }
      if (
        !startAdmitted &&
        (computer.status === 'stopped' || computer.isSuspended) &&
        (computer.runningRamMb === 0 ||
          (computer.runningRamMb === undefined &&
            (args.start === false || (macos && replayed && !sawBuilding))))
      ) {
        // A computer asked for an end time is never started here. Stopped,
        // its end time may already have come (a launch resent under its key
        // replays a create that may be hours old), and a start would bring it
        // back with none. Whether to start it is the caller's call.
        if (endTime) {
          throw new MandalaError(
            `${id} is ${computer.status}, and it was asked for an end time that may have passed; ` +
              'launch does not start it. Call computer.start() if you still want it running',
          );
        }
        remaining();
        await computer.start({ signal });
      }
      await computer.waitUntilRunning({ timeoutMs: remaining(), pollMs, signal });
      await computer.waitForGuest({ timeoutMs: remaining(), pollMs, signal });
      // A bound computer's guest answers seconds before its secrets land, and
      // a command run in between sees them unset. Asked of the record as well
      // as the arguments, so a binding the record reports is waited on too.
      const bound = computer.raw.secrets;
      if ((args.secrets?.length ?? 0) > 0 || (Array.isArray(bound) && bound.length > 0)) {
        // Told they are bound, so a read that leaves them out is not taken
        // for "nothing bound" and returned on before anything arrived.
        await computer.waitForSecrets({
          timeoutMs: remaining(),
          pollMs,
          signal,
          expectSecrets: true,
        });
      }
      // The same gap for a browser proxy: the guest answers before the policy
      // is on disk, and a browser opened in between goes out directly. Told
      // one is set, as the secrets wait is, so a read that leaves the setting
      // out is not taken for "none" and returned on.
      // `null` asked for no proxy (a template's default declined), so only an
      // object is one to wait for.
      if (
        (args.browserProxy !== undefined && args.browserProxy !== null) ||
        computer.browserProxy !== undefined
      ) {
        await computer.waitForBrowserProxy({
          timeoutMs: remaining(),
          pollMs,
          signal,
          expectBrowserProxy: true,
        });
      }
      // Just after a create every connection is closed until the host holds
      // the proxy's credentials (egress_proxy_pending), so a command run on
      // the returned computer would fail to reach anything. Told they are
      // named, as the waits above are, so a read that leaves the setting out
      // before the computer runs is not taken for "none" and returned on.
      if (args.egressProxy?.credentialsSecretId || computer.egressProxy?.credentialsSecretId) {
        await computer.waitForEgressProxy({
          timeoutMs: remaining(),
          pollMs,
          signal,
          expectCredentials: true,
        });
      }
      // The guest agent answers, and the secrets land, seconds before the
      // desktop user is logged in, and a desktop command run in between is
      // refused with a 409 that cannot say "still booting". Last, so every
      // wait above has had that time too. Returns at once for a computer that
      // is not reported as Linux.
      await computer.waitForDesktop({ timeoutMs: remaining(), pollMs, signal });
      signal?.throwIfAborted();
      return computer;
    } catch (err) {
      // start() may wrap a cancelled refresh after its POST succeeded.
      signal?.throwIfAborted();
      if (err instanceof MandalaError) {
        // Keep API status, response body, causes and the original error identity.
        err.message = `launch of ${id} failed: ${err.message}`;
        // Every error here came after the create. One carrying a key carries
        // the start's, and a launch resent under it would create a second
        // computer; the create's replays this one.
        if (err.idempotencyKey !== undefined) err.idempotencyKey = launchKey;
      }
      throw err;
    }
  }

  /**
   * Provision a computer that destroys itself when the block ends.
   *
   * {@link create} deliberately does not do this. Deleting a computer destroys
   * its disk, so tying that to a scope is only safe when the scope is
   * unambiguously the machine's whole lifetime — which is exactly what this
   * method declares and `create` does not.
   *
   * Two ways to say it. With a callback, which works everywhere:
   *
   * ```ts
   * await client.computers.ephemeral({ template: 'base' }, async (c) => {
   *   await c.waitForGuest();
   *   await c.open('https://example.com');
   * });
   * ```
   *
   * Or with `await using`, on a runtime with explicit resource management:
   *
   * ```ts
   * await using c = await client.computers.ephemeral({ template: 'base' });
   * await c.waitForGuest();
   * ```
   *
   * Cleanup runs even if the block throws. It does not run if the process is
   * killed — nothing in a language can promise that — so a long-lived fleet
   * wants the platform's idle suspend as the real backstop, not this.
   *
   * WHEN THE BLOCK THROWS AND THE CLEANUP DELETE FAILS TOO, both errors arrive
   * rather than one. A `SuppressedError`: `.suppressed` is the block's own
   * error, which is the fault to read first, and `.error` is a `MandalaError`
   * naming the machine that still consumes resources. Both spellings of this feature
   * fill those two fields the same way, so `.error.message` carries the id
   * whichever one was used — a cleanup failure that went unmentioned would be a
   * cloud machine nothing anywhere names.
   *
   * Read `.error`, not `.message`. The top-level message is the one field the
   * two spellings cannot agree on: the runtime writes its own generic text over
   * it for `await using`, and only the callback spelling gets to say anything
   * there.
   *
   * On Node 22, where `SuppressedError` is not a global, the same three fields
   * arrive on a plain `Error` named `SuppressedError` — so `err.name` is the
   * portable test and `instanceof` is not.
   *
   * A 404 from the cleanup is not one of these: the block deleted the machine
   * itself, no computer remains, and its error stands alone.
   *
   * `idempotencyKey`, in either spelling's options, is sent on the create, as
   * {@link create} sends it. See {@link IdempotencyOptions}.
   */
  async ephemeral(
    args?: P.CreateArgs,
    opts?: CallOptions & IdempotencyOptions,
  ): Promise<EphemeralComputer>;
  async ephemeral<T>(
    args: P.CreateArgs,
    fn: (computer: EphemeralComputer) => Promise<T>,
    opts?: CallOptions & IdempotencyOptions,
  ): Promise<T>;
  async ephemeral<T>(
    args: P.CreateArgs = {},
    fnOrOpts?: ((computer: EphemeralComputer) => Promise<T>) | (CallOptions & IdempotencyOptions),
    rest: CallOptions & IdempotencyOptions = {},
  ): Promise<T | EphemeralComputer> {
    // The callback is optional and the options follow it, so the second
    // argument is whichever of the two the caller supplied.
    const fn = typeof fnOrOpts === 'function' ? fnOrOpts : undefined;
    const opts = typeof fnOrOpts === 'function' ? rest : (fnOrOpts ?? {});
    // Only the create carries the signal. Cancelling the cleanup delete would
    // leave a machine behind, which is the one thing this method
    // exists to prevent.
    const body = P.createBody(args);
    const endTime = P.endTimeRequest(args);
    const timing = P.exchangeClock();
    let replayed = false;
    const data = await this.#t.json(
      'POST',
      P.COMPUTERS,
      { body, headers: idempotencyHeaders(opts.idempotencyKey), signal: opts.signal },
      (_, headers) => {
        replayed = headers.get('idempotent-replayed')?.trim().toLowerCase() === 'true';
        timing.headers(headers);
      },
    );
    const clock = timing.finish();
    const replayId = replayedComputerId(data, 'POST', P.COMPUTERS);
    let record: Record<string, unknown>;
    if (replayId === undefined) {
      record = computerRecord(data, 'POST', P.COMPUTERS);
    } else {
      // A replay names the computer before it is read, so the computer is
      // this call's to delete from here on: a read that fails or is
      // cancelled must not leave it running with nothing naming it. The
      // delete carries no signal, for the same reason the cleanup below
      // carries none.
      try {
        record = computerRecord(
          await this.#t.json('GET', P.computer(replayId), { signal: opts.signal }),
          'POST',
          P.COMPUTERS,
        );
      } catch (err) {
        try {
          await this.#t.json('DELETE', P.computer(replayId), { query: P.deleteQuery({}) });
        } catch (cleanupErr) {
          if (!(cleanupErr instanceof NotFoundError)) {
            throw suppressing(
              new MandalaError(strandedText(replayId, cleanupErr)),
              err,
              strandedText(replayId, cleanupErr),
            );
          }
        }
        throw err;
      }
    }
    const computer = new EphemeralComputer(this.#t, record);
    try {
      confirmEndTime(computer.raw, endTime, 'create', clock, replayed);
    } catch (err) {
      // The computer is this call's to delete either way: a block never run
      // is no reason to keep it, and the `await using` form never gets a
      // handle to dispose of when this throws.
      try {
        await computer.delete();
      } catch (cleanupErr) {
        if (!(cleanupErr instanceof NotFoundError)) {
          throw suppressing(
            new MandalaError(strandedText(computer.id, cleanupErr)),
            err,
            strandedText(computer.id, cleanupErr),
          );
        }
      }
      throw err;
    }
    if (!fn) return computer;
    let result: T;
    try {
      result = await fn(computer);
    } catch (err) {
      try {
        await computer.delete();
      } catch (cleanupErr) {
        // A 404 is the goal state already reached: the block deleted the
        // machine itself — delete({ deleteSnapshots: true }) inside the block is
        // the documented way to purge snapshots — so no computer remains and the
        // block's error travels alone, exactly as it does when the cleanup
        // succeeds.
        if (!(cleanupErr instanceof NotFoundError)) {
          // BOTH, and the block's stays primary. Replacing it hides the actual
          // fault behind a secondary one; a `.catch(() => {})` in its place
          // swallows this one and strands a machine with nothing
          // anywhere naming it — the outcome the success path below calls
          // unacceptable, in as many words. `SuppressedError` is how the
          // language already says both, and it is what the runtime hands the
          // `await using` spelling out of `EphemeralComputer`'s
          // `Symbol.asyncDispose` on this same pair of failures: `.error` is the
          // cleanup, `.suppressed` is the block's. Two spellings of one feature
          // must not disagree about the half that costs money.
          //
          // Which is why `.error` is the SAME `MandalaError` the disposer
          // builds, rather than the raw transport failure. The runtime writes
          // its own generic text over `.message` for the `await using`
          // spelling, so `.message` is not where the id can live; `.error` is
          // the one field both spellings fill, and it has to name the machine
          // in both or a caller reading it loses the id under exactly one of
          // them.
          throw suppressing(
            new MandalaError(strandedText(computer.id, cleanupErr)),
            err,
            strandedText(computer.id, cleanupErr),
          );
        }
      }
      throw err;
    }
    // On the success path there is no error to protect, and a swallowed
    // failure here is a machine leaking with nothing ever going to
    // mention it. Loud, and with the id, so a stranded machine can still be
    // found.
    try {
      await computer.delete();
    } catch (err) {
      // Except a 404, which is the goal state already reached: the block
      // deleted the machine itself — delete({ deleteSnapshots: true }) inside
      // the block is the documented way to purge snapshots — and a claim that
      // a provably-gone machine still consumes resources would be false, and would
      // replace the block's result with it.
      if (!(err instanceof NotFoundError)) {
        throw new MandalaError(
          `the block succeeded but ${computer.id} was not deleted and still consumes resources: ` +
            `${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return result;
  }
}

/**
 * How long {@link Snapshots.delete} waits for a row to go, and how often it asks.
 *
 * A POLL DEADLINE, not a request budget. `DELETE /v1/snapshots/:id` settles
 * every refusal, marks the snapshot and answers 202 (platform OPL-4572), so the
 * flattening, the index commit and the walk over the local files and the bucket
 * objects all happen after the request and the number belongs on the loop that
 * watches them. As a request budget it was this client's ordinary 60 seconds,
 * which a multi-gigabyte snapshot ran straight past in testing — and however wide
 * it is, a proxy on the way may give up on one long request (OPL-4563). A wait
 * made of many short listings has nothing for a proxy to abandon.
 *
 * WHAT THE BUDGET HAS TO COVER IS THE CHAIN, not the size, and measurement is
 * what says so. A lone multi-gigabyte snapshot with no dependents was measured
 * deleting in a few seconds at `durable` — backing store walked and all — and in
 * well under one at `pending`, where it had never left its host. A snapshot of
 * that same size is what ran past 60 seconds in the report this came from, so
 * neither the size nor the push to backup storage is what did that: what scales
 * is flattening the snapshots that read THROUGH the one being deleted, which a
 * single capture has none of. The budget is set for the chain that has them.
 *
 * 1800000 for {@link Builds.wait}'s reason and {@link Computer.snapshot}'s: it
 * is this SDK's figure for how long a platform-side image operation takes, and
 * the work here is the same order — a deletion walks a chain the captures built.
 * It also spans the platform's own periodic retry of a stalled deletion twice
 * over, so a wait that gives up has genuinely seen the platform decline to
 * finish rather than merely arrived before its first retry.
 *
 * Five seconds between polls, again as the capture wait: the answer is a listing
 * the dashboard reads on a timer anyway. But it is a CEILING here rather than a
 * fixed interval, which is where this parts company with every other wait in
 * this SDK, and the measurements above are the reason. A capture is minutes, so
 * five seconds is a few percent of it; a deletion is usually seconds, so a flat
 * five-second interval makes the ordinary `delete()` — a lone snapshot, no
 * dependents, gone in well under a second — take five seconds where the synchronous call took
 * under one, and calls that a wait. A tenfold regression on the common path is
 * not a fair price for the chain case, which the deadline is what covers.
 *
 * So the sleep RAMPS: 250ms, doubling to `pollMs` and staying there. A deletion
 * that finishes in the first second is noticed in the first second, the
 * half-hour chain reaches the full interval after five polls and about ten
 * seconds, and a caller who passes their own `pollMs` gets it as the ceiling —
 * `pollMs: 1` is still every millisecond, which is what the suite relies on.
 * A poll the platform FAILED goes straight to the full interval, backing off
 * rather than ramping: that is {@link retryDelay}'s business and the ramp has
 * nothing to say about a host that is not answering.
 */
const SNAP_DELETE_WAIT_MS = 1_800_000;

/** Longer than a run may last, so a default wait sees even a full-length run end. */
export const AGENT_RUN_WAIT_MS = 3_900_000;
const SNAP_DELETE_POLL_MS = 5_000;
const SNAP_DELETE_FIRST_POLL_MS = 250;

/**
 * What a deletion wait ran out of time doing, in the sentence that is true of it.
 *
 * {@link captureTimeoutText}'s shape and its reasons, over the silences this
 * wait has — and one sentence the capture wait has no equivalent of. A ROW THAT
 * STAYS `deleting` IS A DELETION STILL RUNNING OR ONE THAT STALLED, and the row
 * does not say which. Either finishes by itself: the platform retries a stalled
 * one about every fifteen minutes. A fresh `delete()` is refused while the first
 * is working and accepted once it has stalled.
 *
 * A ROW THAT STAYS IN ITS ORDINARY STATE is the third sentence, and it is not
 * the same news. Only a row that reached `deleting` is picked up by that retry.
 * A deletion that stopped before it got there leaves the row exactly as it was,
 * having destroyed nothing, and what finishes it is another delete rather than
 * waiting.
 *
 * `lastState` is `unknown` and is encoded ONCE, here. Held as a string and
 * encoded again at the point of use, it was encoded twice: a numeric `42` read
 * back as the string `"42"`, and an absent `state` went through
 * `JSON.stringify(undefined)` — which answers the VALUE `undefined` rather than
 * a string — to arrive in a `string` variable and render as bare `undefined`.
 * The state is the only thing this branch tells a caller, so a quoted value
 * means a string and an unquoted one means the row's `state` was not one
 * (/code-review).
 *
 * `stillListed`, `deleting`, `lastState` and `shortLast` are the LAST poll's;
 * `everSeen`, `reads`, `failures` and `aborts` are the whole wait's. Kept apart
 * for the reason the other waits keep them apart: the present tense belongs only
 * to what the last poll actually read.
 */
const deleteTimeoutText = (w: {
  snapshotId: string;
  timeoutMs: number;
  stillListed: boolean;
  deleting: boolean;
  lastState: unknown;
  shortLast: boolean;
  everSeen: boolean;
  reads: number;
  failures: number;
  aborts: number;
}): string => {
  if (w.stillListed) {
    // `?? String(v)` for the one value JSON has no encoding of: `undefined` is
    // what `stringify` answers `undefined` FOR, and returning it unchanged puts
    // a non-string into a template.
    const state = JSON.stringify(w.lastState) ?? String(w.lastState);
    const where =
      `it is on snapshots.list({ includeUnfinished: true }) under that id, and it still holds ` +
      `objects and still counts against storage`;
    return w.deleting
      ? `${w.snapshotId} was still listed as \`deleting\` after ${w.timeoutMs}ms: the deletion ` +
          `has begun and is either still running or stalled. It finishes without you, because ` +
          `the platform retries a stalled one itself about every fifteen minutes; deleting the ` +
          `id again is a ConflictError while the first is working and is accepted if it ` +
          `stalled — ${where}.`
      : `${w.snapshotId} was still listed after ${w.timeoutMs}ms, in state ` +
          `${state} rather than \`deleting\` — so either the deletion is ` +
          `still detaching the snapshots that read through it, or it stopped there having ` +
          `destroyed nothing, which is what a dependent that is ITSELF being deleted does to it. ` +
          `The platform's fifteen-minute sweep only picks up rows that reached \`deleting\`, so ` +
          `this one is finished by deleting the id again once that dependent has gone — ` +
          `${where}.`;
  }
  if (w.shortLast) {
    return (
      `${w.snapshotId} was not on the last listing GET ${P.SNAPSHOTS} answered within ` +
      `${w.timeoutMs}ms, and that listing could not be read as a whole one — so whether the ` +
      `deletion finished cannot be told from it, since the rows it did not carry, or carried ` +
      `under an id this client could not match, might have held this one`
    );
  }
  // Seen listed, and then not reachable — a statement about the polls rather
  // than about the deletion, and worded as one.
  if (w.everSeen) {
    return (
      `the deletion of ${w.snapshotId} could not be reached for the last part of ${w.timeoutMs}ms; ` +
      `when the listing last carried it, the row was still there. The deletion has not stopped, ` +
      `only this wait has — read snapshots.list({ includeUnfinished: true }) for where it got to.`
    );
  }
  const gaveUp = `the deletion of ${w.snapshotId} could not be observed within ${w.timeoutMs}ms: `;
  if (w.reads > 0) {
    return (
      `${gaveUp}${w.reads} listing(s) were read` +
      (w.failures > 0 ? ` and ${w.failures} poll(s) failed outright` : '') +
      `, and none of those listings both accounted for every row and was missing this one, which ` +
      `is what it takes to call the deletion finished`
    );
  }
  // No poll ever finished, and the three ways that happens are three sentences —
  // Builds.wait's, for its reason: charging the platform for silences this
  // wait's own deadline caused is a bill sent to the wrong place.
  if (w.failures > 0 && w.aborts > 0) {
    return (
      `${gaveUp}no poll finished — ${w.failures} failed outright and ${w.aborts} were cut short ` +
      `by this wait's own deadline`
    );
  }
  return w.failures > 0
    ? `${gaveUp}every poll failed`
    : `${gaveUp}no poll finished before the deadline did, so nothing about the deletion was ever read`;
};

/**
 * How long {@link Snapshots.restore} waits for a restore the platform accepted
 * before finishing it. A restore of a large snapshot or a long chain can take
 * tens of minutes, and fetching the snapshot alone is allowed about half an
 * hour, so the default is longer than that rather than the operation wait's own.
 */
const SNAP_RESTORE_WAIT_MS = 2_700_000;
const SNAP_RESTORE_POLL_MS = 2_000;

/**
 * `err`, carrying the idempotency key and operation of a restore the platform
 * accepted, so the caller can find out how it ended without starting another.
 *
 * A CANCELLED wait is always wrapped in a fresh {@link WaitCancelledError},
 * with whatever it was rejected with as `cause`, and the caller's reason is
 * never written to. One `AbortSignal` can cancel several calls, and they all
 * reject with the same reason object: fields set on it by one restore would
 * read as another's, and naming the wrong restore's key is how a resend starts
 * a second one. Otherwise an error this SDK raised for this wait gets the two
 * fields (any already set are kept), and anything else is wrapped in a
 * {@link WaitFailedError} that carries them, with it as `cause`.
 */
function withRestoreRecovery(
  err: unknown,
  idempotencyKey: string,
  operationId: string,
  cancelled: boolean,
): unknown {
  if (cancelled) {
    const wrapped = new WaitCancelledError(
      `the wait for restore operation ${operationId} was cancelled; the restore was accepted ` +
        'and may still be running',
      { cause: err },
    );
    wrapped.idempotencyKey = idempotencyKey;
    wrapped.operationId = operationId;
    return wrapped;
  }
  if (err instanceof MandalaError) {
    err.idempotencyKey ??= idempotencyKey;
    err.operationId ??= operationId;
    return err;
  }
  // Anything else — what a custom `fetch` rejected a poll with, an abort that
  // was not the caller's, a `TypeError` — is not this SDK's to annotate, and
  // passing it on bare would lose the two fields. A fresh error carries them,
  // with it as `cause`.
  const wrapped = new WaitFailedError(
    `the wait for restore operation ${operationId} failed: ${describeCause(err)}; the restore ` +
      'was accepted and may still be running',
    { cause: err },
  );
  wrapped.idempotencyKey = idempotencyKey;
  wrapped.operationId = operationId;
  return wrapped;
}

/**
 * What a restore rejects with when its caller cancelled it before the platform
 * answered: a fresh {@link WaitCancelledError} with the key the request was sent
 * under, and no operation, since none was named. The reason itself is `cause`
 * and is never written to, as in {@link withRestoreRecovery}.
 */
function restoreCancelledUnanswered(cause: unknown, idempotencyKey: string): WaitCancelledError {
  const wrapped = new WaitCancelledError(
    'the restore was cancelled before the platform answered; it may have been received and may ' +
      `still be running, so send it again only under idempotency key ${idempotencyKey}`,
    { cause },
  );
  wrapped.idempotencyKey = idempotencyKey;
  return wrapped;
}

/** A thrown value, in a few words, for a message. */
const describeCause = (err: unknown): string =>
  err instanceof Error ? `${err.name}: ${err.message}` : String(err);

/** Whether an operation id from an answer is one a wait can be sent for. */
const isUsableOperationId = (id: string): boolean => {
  try {
    P.operation(id);
    return true;
  } catch {
    return false;
  }
};

export class Snapshots {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /**
   * Snapshots on this account.
   *
   * `computerId` filters to one computer's, and is refused with a
   * `ValidationError` before the request goes out unless it is a non-empty
   * string. An empty one is the case worth naming: `computerId: ''` is a
   * perfectly typed argument and it used to fall through to the account-wide
   * listing, so a variable that arrived empty — an unset environment value, a
   * `?id=` with nothing after it — silently widened a scoped read into every
   * snapshot on the account, and the caller most likely to act on that is the
   * one about to delete what it lists. Omit the field to mean the whole
   * account; `undefined` means the same thing, because that is what an absent
   * property already is. The filter **keeps unreachable placeholders**, and
   * that is not a nicety: a partial listing does not merely
   * omit rows, it appends one `{ id, unreachable: true }` stub per snapshot the
   * platform could not reach, with no `computerId` on it because there was no
   * host to say what it belongs to. Filtering on equality would delete precisely
   * the markers that say something is missing, and then report a confident count.
   *
   * It **drops a row it cannot attribute to any computer** — one whose
   * `computer_id` is not a string — and says so through `incomplete` on
   * {@link listWithStatus}. Dropping is right: a strict `computer_id` is the
   * whole of what keeps somebody else's snapshots out of this answer. Saying
   * nothing about it was not, because the caller then holds a list one row
   * shorter than the estate over a listing that claims to be whole (OPL-4587).
   *
   * `includeUnfinished` also returns deletions that began and did not finish.
   * They are not usable — nothing can be restored or cloned from one — but they
   * still hold objects and still count against storage, so this is the flag for when the
   * question is about storage rather than about what can be restored. It is also
   * what {@link delete}'s own wait polls with, and for that reading it is not
   * optional: without it a stalled deletion is missing from the listing and
   * reads as one that finished.
   *
   * CAPTURES IN FLIGHT ARE LISTED TOO, and they are not snapshots yet: a row in
   * state `capturing` is a placeholder that restore, clone and delete all answer
   * 404 on (on a macOS computer, a {@link ConflictError} with
   * `reason: "contention"` instead, code `capturing` for a delete and
   * `not_ready` for a restore or clone, which clears when the capture lands).
   * Its id is nonetheless the id the snapshot will keep, which is what
   * makes this listing the thing to poll after {@link Computer.snapshot} — see
   * {@link Snapshot.capturing}. Read `state` on every row rather than on the
   * newest one: this is one answer per host concatenated in a fixed host order,
   * so it carries no account-wide ordering to read anything from, and a capture
   * running on one host appears after finished snapshots from another.
   */
  async list(
    opts: ListOptions & { computerId?: string; includeUnfinished?: boolean } = {},
  ): Promise<Snapshot[]> {
    return (await this.listWithStatus(opts)).items;
  }

  /**
   * {@link list}, plus whether the platform could answer it in full.
   *
   * Refuses an empty or non-string `computerId` the same way and for the same
   * reason — see {@link list}.
   */
  async listWithStatus(
    opts: ListOptions & { computerId?: string; includeUnfinished?: boolean } = {},
  ): Promise<Listing<Snapshot>> {
    const id = opts.computerId;
    if (id !== undefined && (typeof id !== 'string' || id.length === 0)) {
      throw new ValidationError(
        'computerId must be a non-empty string; omit it to list all snapshots',
      );
    }
    const { items, incomplete } = await this.#t.listing(P.SNAPSHOTS, {
      query: {
        include: P.flag(opts.includeUnfinished, 'includeUnfinished') ? 'unfinished' : undefined,
        allow_partial: P.flag(opts.allowPartial, 'allowPartial') ? 1 : undefined,
      },
      signal: opts.signal,
    });
    const all = items.map(toSnapshot);
    if (id === undefined) return { items: all, incomplete };
    // THE ROW on both halves, not the decoded fields. `unreachable` is the
    // marker saying this listing is short, and filtering it out reports a
    // confident count over an incomplete answer — but a FULL row carrying the
    // flag is a real snapshot belonging to a real computer, and admitting one
    // hands somebody else's snapshots to a caller who asked for their own,
    // from a listing usually read just before an irreversible delete
    // (OPL-3850). Only the row's shape tells the two apart, and only the raw
    // `computer_id` decides which computer it is: the decoded one has been
    // through `str()`, and `String(['vm-1'])` is `'vm-1'`.
    const kept = all.filter((s) => belongsToComputer(s.raw, id) || isUnreachableStub(s.raw));
    // A ROW THIS FILTER COULD NOT ATTRIBUTE MAKES THIS ANSWER SHORT, and it is
    // the same rule the three waits follow, on the other side of it (OPL-4587).
    // There an unmatchable row stops a verdict about a row that is missing; here
    // it IS the missing row — dropped, because a strict `computer_id` is the
    // whole of what keeps somebody else's snapshots out, and `['vm-1']` is
    // exactly the shape of a row that is this computer's and malformed.
    //
    // Dropping it stays right; saying nothing about it does not. `incomplete`
    // read `null` over a list one row shorter than the estate, which is this
    // method telling a caller it answered in full — and the caller most likely
    // to act on that is the one reading a computer's snapshots before purging
    // them. So the row is counted into the channel that already exists for
    // exactly this: "how many rows this client could not decode and dropped".
    //
    // STUBS ARE NOT COUNTED. They carry no `computer_id` at all, they are KEPT
    // by the filter above, and they are the platform's own marker that its
    // answer was short — counting them would double-report a shortfall that is
    // already visible in the rows themselves.
    const unattributable = unmatchableRows(
      all.map((s) => s.raw).filter((r) => !isUnreachableStub(r)),
      'computer_id',
    );
    return {
      items: kept,
      // Presence is the signal and the number is detail, which is why this adds
      // rather than replaces: a platform shortfall and a client-side one are
      // both "this list is shorter than the estate", and {@link Listing} keeps
      // them on one channel deliberately.
      incomplete: unattributable > 0 ? (incomplete ?? 0) + unattributable : incomplete,
    };
  }

  /**
   * Roll a computer back to a snapshot, replacing its current disk, and wait
   * for the restore to finish (on a macOS computer, only until its boot has
   * started: see below).
   *
   * Refused on an orphaned snapshot — {@link clone} is what works there, because
   * a restore puts the disk back on a source that no longer exists. Refused too
   * on a macOS computer that has secrets bound ({@link ConflictError}, reason
   * `unsupported`, nothing is changed): clone the snapshot there as well.
   *
   * Done when this returns, by default. The request asks the platform to answer
   * as soon as it has accepted the restore (`Prefer: respond-async`), since a
   * restore of a large snapshot or a long chain can take longer than an HTTP
   * request survives. When it does — 202, with an `operation_id` — this waits
   * on that operation with {@link Operations.wait}, and throws
   * {@link OperationFailedError} if the restore fails (codes such as
   * `restore_failed` or `lost`; an unknown code is a failure too, with the
   * platform's sentence). When the platform answers 200 the restore has already
   * finished, and this returns without polling: that is what a platform that
   * cannot answer early, or that predates the preference, always does.
   *
   * So does the restore of a DISK snapshot onto a Linux computer that holds
   * secrets: the request is held open until the restore has finished, which can
   * take minutes. With `wait` on, the request is given `timeoutMs` too. With
   * `wait: false` it can outlast the client's own timeout and throw
   * {@link ConnectionInterruptedError} while the restore carries on. Your
   * runtime can also give up first (Node's built-in fetch waits 300 seconds for
   * response headers; pass a `fetch` that waits longer to the client if you
   * need one). After that error, send the restore again only under
   * `err.idempotencyKey`.
   *
   * On a macOS computer the return does not mean the computer is ready: an
   * accepted restore is always answered 200 there, once the restored disk is in
   * place and its boot has been started, not finished. The computer then reads
   * `building` until that boot ends, and the restore's operation already reads
   * `succeeded`, so neither this return nor the operation proves the Mac is
   * ready. Poll the computer (`computers.get`) while its status is `building`,
   * allowing about five minutes. `stopped` or `suspended` means the boot
   * failed. A failed boot can also stay `running`, so check the computer works
   * (for example a short exec) before relying on it, and never poll only until
   * `running`.
   *
   * Every refusal still arrives on the request, with the status it always had.
   * A second restore of the same computer while one is running is
   * {@link ConflictError}, and worth retrying once the first has ended.
   *
   * `timeoutMs` defaults to 45 minutes. It bounds the wait on an accepted
   * restore and, with `wait` on, is also the least time the request itself is
   * given. Running out of it stops only the waiting, never the restore: a
   * {@link TimeoutError} from the wait, a {@link ConnectionInterruptedError}
   * from the request. `pollMs` defaults to 2 seconds. Both are checked before
   * anything is sent.
   *
   * `wait: false` returns as soon as the platform answers (for a Linux computer
   * that holds secrets, restored from a disk snapshot, only once the restore
   * has finished). The ack's {@link RestoreAck.running} is then `true` when the
   * restore was accepted and is still under way — pass its `operationId` to
   * {@link Operations.wait} — and `false` when it had already finished.
   *
   * An acceptance that names no operation cannot be waited on. With `wait`
   * on, that throws {@link AcceptedUnconfirmedError}, carrying the answer and
   * the `idempotencyKey` the call was sent with: the restore may still be
   * running, so read the computer, and send the restore again only under that
   * key. With `wait: false` it is returned as `running: true` with no
   * `operationId`.
   *
   * An error from the wait itself — {@link TimeoutError},
   * {@link OperationFailedError}, or a poll that failed — is thrown as it is,
   * with `err.operationId` set to the restore's operation and
   * `err.idempotencyKey` to the key the call was sent with (the one passed, or
   * the one generated). The restore was accepted either way: read the
   * operation, and if the call is sent again, send it under that key, never a
   * new one, which would start a second restore.
   *
   * Cancelling with `signal` stops the wait, not the restore, and rejects with
   * a {@link WaitCancelledError} carrying the same two fields: named
   * `AbortError`, with the signal's reason (or whatever the cancelled poll
   * threw) as `cause`. Cancelled before the platform answered, with `wait` on
   * or off, it carries only `idempotencyKey`: the restore may have been
   * received and may still be running, so look for it with
   * {@link Operations.list} by that `idempotencyKey`. The reason itself is
   * never written to, so restores sharing one signal each report their own key
   * and operation. A signal that had already aborted when this was called sends
   * nothing, and its reason is thrown as it is.
   * A failure of the wait from outside this SDK — something a custom `fetch`
   * threw, or an abort that was not `signal`'s — is wrapped in
   * {@link WaitFailedError}, with the same two fields and the failure as
   * `cause`.
   *
   * The returned `operationId` names the operation the platform recorded for
   * the restore. It is absent where none could be recorded; on an ack with
   * `running: false` the restore happened either way.
   */
  async restore(
    snapshotId: string,
    opts: { wait?: boolean } & WaitOptions & CallOptions & IdempotencyOptions = {},
  ): Promise<RestoreAck> {
    const { timeoutMs = SNAP_RESTORE_WAIT_MS, pollMs = SNAP_RESTORE_POLL_MS, signal } = opts;
    const waitForIt = P.flag(opts.wait, 'wait') ?? true;
    checkWait(timeoutMs, pollMs);
    const headers = idempotencyHeaders(opts.idempotencyKey);
    // The key this call was sent with, one the caller passed or the fresh one
    // generated for them: a restore the platform accepted is recovered by it.
    const key = headers[IDEMPOTENCY_KEY_HEADER] as string;
    let status = 0;
    // Already cancelled: nothing is sent, so there is no restore to recover.
    signal?.throwIfAborted();
    let data: unknown;
    try {
      data = await this.#t.json(
        'POST',
        P.snapshotAction(snapshotId, 'restore'),
        {
          headers: { ...headers, Prefer: 'respond-async' },
          // Some restores are answered only once they have finished.
          minTimeoutMs: waitForIt ? timeoutMs : undefined,
          signal,
        },
        (s) => {
          status = s;
        },
      );
    } catch (err) {
      // The transport throws the caller's own reason for a cancellation, which
      // does not name this restore's key (it can be another call's error, naming
      // that call's). Any other error is the platform's answer or a failure that
      // already says what is known.
      if (signal?.aborted && Object.is(err, signal.reason))
        throw restoreCancelledUnanswered(err, key);
      throw err;
    }
    const ack = toLifecycleAck(data);
    // 202 is the platform saying it accepted the restore and has not finished
    // it; any other success is a restore that is already done.
    const running = status === 202;
    if (!running || !waitForIt) return { ...ack, running };
    const operationId = ack.operationId;
    if (operationId === undefined || !isUsableOperationId(operationId)) {
      throw new AcceptedUnconfirmedError(
        `the restore of ${snapshotId} was accepted, but the answer named no operation to wait ` +
          'on, so whether it has finished is not known: read the computer for how it ended, ' +
          `and send the restore again only under idempotency key ${key}`,
        ack.raw,
        key,
      );
    }
    try {
      await new Operations(this.#t).wait(operationId, { timeoutMs, pollMs, signal });
    } catch (err) {
      // The restore was accepted, so whatever ended the wait — a timeout, the
      // restore failing, a poll that could not be read — leaves the caller
      // holding a call that ran. The key and the operation are how to find out
      // how it ended without starting another.
      //
      //
      // A CANCELLATION is no different: aborting the signal stops the wait,
      // never the restore. It rejects with a {@link WaitCancelledError} of this
      // restore's own, named `AbortError`, with the signal's reason as `cause`;
      // see {@link withRestoreRecovery} for why the reason is never used itself.
      throw withRestoreRecovery(err, key, operationId, signal?.aborted === true);
    }
    return { ...ack, running: false };
  }

  /**
   * Create a new computer from a snapshot, leaving the original untouched.
   *
   * Cloning a memory snapshot forks it: the new machine resumes from the
   * captured RAM rather than booting, with the same processes and open windows.
   * A resumed copy gets its own MAC and address, its name as hostname, a new
   * machine ID and SSH host keys, and its own desktop password before its
   * network comes up, so it runs beside its source; if that fails it is left
   * stopped, and starting it boots its disk fresh.
   *
   * Returns as soon as the computer exists, which is before its disk does. A
   * snapshot has to be copied out — and one taken incrementally is collapsed out
   * of its whole chain — which runs for minutes, so the computer comes back
   * `"building"`. Until that lands there is nothing to boot and starting it
   * throws `ConflictError`; wait with {@link Computer.waitUntilBuilt}.
   *
   * A clone built from disk (a disk snapshot, `memory: false`, or one whose
   * {@link Computer.memoryDropped} is true) ends its build stopped: call
   * `start()` after `waitUntilBuilt()`.
   *
   * The new computer does not take the settings of the computer the snapshot was
   * taken of: the idle window (a never-suspend `0` included), the snapshot
   * schedule, the end time, the browser proxy and the egress proxy are all unset
   * on it, on a memory fork too. A memory fork resumes by itself once it is
   * built, so its traffic is not proxied until you set a proxy on it; pass
   * `memory: false` to set one before its first start.
   *
   * `memory: false` clones a memory snapshot from its disk alone. A memory
   * snapshot of a computer that held secrets is resumed only with
   * `inheritSecrets: true`; otherwise it too is built from the disk, and the
   * returned computer's {@link Computer.memoryDropped} says so — check it
   * before assuming the session came across.
   */
  async clone(
    snapshotId: string,
    name?: string,
    opts: SnapshotCloneOptions = {},
  ): Promise<Computer> {
    const path = P.snapshotAction(snapshotId, 'clone');
    const data = await this.#t.json('POST', path, {
      body: P.snapshotCloneBody(name, opts),
      headers: idempotencyHeaders(opts.idempotencyKey),
      signal: opts.signal,
    });
    const answer = await replayedComputer(this.#t, data, 'POST', path, opts.signal);
    return oneComputer(this.#t, answer, 'POST', path);
  }

  /**
   * Remove a snapshot permanently, and wait for it to be gone.
   *
   * Later snapshots in the same chain are unaffected: the ones that read
   * through this snapshot are flattened onto what it held before it goes.
   *
   * THE REQUEST NO LONGER WAITS FOR THE DELETION; this method does. The route
   * answers **202** the moment the deletion is accepted, with the snapshot's own
   * row, and does the work afterwards (platform OPL-4572). Flattening every
   * dependent, committing the index and then walking both the local files and
   * the bucket objects scales with the chain and with what is stored, which is
   * longer than an HTTP request survives — the same reason a capture could not
   * be delivered inside its own request. Deleting a multi-gigabyte snapshot ran
   * past this client's 60-second budget and surfaced as a
   * {@link ConnectionInterruptedError} while the deletion went on and finished,
   * so the caller was told nothing about what had happened and the next
   * `DELETE` on that id answered `this snapshot is already being deleted`
   * (OPL-4575). The size is not what did that — a lone snapshot of that same
   * size deletes in seconds — it is the chain. See
   * {@link SNAP_DELETE_WAIT_MS}.
   *
   * WHAT IS POLLED IS THE ROW'S ABSENCE. There is no state that means deleted —
   * `GET /snapshots` no longer listing the id is the deletion having finished —
   * so this polls {@link list} and returns when the row is gone. The polarity is
   * the opposite of {@link Computer.snapshot}'s, where absence is a capture that
   * FAILED: a capture that dies leaves no row, and a deletion that dies leaves
   * one.
   *
   * ASKED WITH `includeUnfinished`, which is not optional here. Once the
   * dependents are detached the daemon marks the snapshot `deleting`, and a bare
   * listing leaves that state out — so a poll without the flag would read a
   * deletion that had stalled as one that had finished, and say a snapshot was
   * gone while it was still holding objects and still counting against storage.
   *
   * EVERY REFUSAL IS STILL SYNCHRONOUS and still carries the status it always
   * did: 404 for no such snapshot, {@link ConflictError} for a capture reading
   * through it, for a clone or a migration holding it, and for a deletion of
   * this id that is already running. And {@link UnavailableError} (503) when a
   * host that holds, or may hold, a copy of the snapshot does not answer:
   * nothing was deleted, so send it again shortly. Repeating a snapshot delete
   * is safe. A 202 means the deletion started. On a
   * macOS computer, deleting a snapshot still being taken (code `capturing`)
   * or being restored onto its computer (code `in_use`) is a `ConflictError`
   * with `reason: "contention"`, which ends by itself.
   *
   * A SECOND `delete()` IS NOT FATAL, which is what makes a retry safe. While
   * the first is working it is refused with `ConflictError`; against a row whose
   * deletion stalled it is accepted again and finishes the job. Neither is a
   * reason to give up on the id.
   *
   * A RETRY CAN ALSO LAND ON 404, and that one is the success arriving as an
   * exception. The platform's own sweep may finish a stalled deletion between
   * this wait giving up and the caller acting on the timeout, and a delete of an
   * id that is no longer there is {@link NotFoundError} — the same class a bad
   * id answers, which is why it is worth saying: after a `TimeoutError` from
   * this method, a 404 means the snapshot is gone rather than that it was never
   * there.
   *
   * ONE CONFLICT ARRIVES AFTER THE 202 and cannot be raised by this call, which
   * is the one gap a wait on a row's absence has: a dependent that is ITSELF
   * being deleted cannot be flattened, and whether that is so is settled when
   * the flatten runs rather than when the request is accepted. Nothing is
   * destroyed — the row stays exactly as it was, in its ordinary state rather
   * than `deleting` — so this wait sees a row that will not go and says so at
   * its deadline. Deleting a chain one link at a time, each `delete()` waiting
   * for its row to leave the listing, never meets it.
   *
   * `wait: false` returns as soon as the 202 lands, for a caller who would
   * rather hold the id and poll on their own schedule — the shape
   * {@link Computer.snapshot} has:
   *
   * ```ts
   * await client.snapshots.delete('snap-1', { wait: false });
   * const { items, incomplete } = await client.snapshots.listWithStatus({
   *   includeUnfinished: true,
   * });
   * // `raw.id`, not `id`: the decoded field has been through `str()`, and
   * // `String(['snap-1'])` is `'snap-1'`, so matching on it lets a malformed
   * // row stand in for this snapshot — here the SAFE direction, but the same
   * // mistake the wait refuses. A row whose own id is not a string is the
   * // second way a listing is short: kept, so `incomplete` does not count it,
   * // and unmatchable, so it might be this one. An id coercing to nothing
   * // never reaches here — {@link listWithStatus} refuses such a row and throws
   * // — which is why the SDK's own wait, reading the RAW listing, sees a case
   * // this loop cannot.
   * const blind =
   *   incomplete !== null || items.some((s) => typeof s.raw.id !== 'string');
   * const gone = !blind && !items.some((s) => s.raw.id === 'snap-1');
   * ```
   *
   * Throws {@link TimeoutError} if the row is still listed when the timeout runs
   * out. The deletion is still running or has stalled; only the wait ended. The
   * platform retries a stalled one itself about every fifteen minutes, and a
   * fresh `delete()` on the same id is accepted once it has stalled. `timeoutMs`
   * and `pollMs` are checked before anything is deleted, and whether or not
   * `wait` is going to use them — a number this refuses is a mistake in the
   * CALL, and finding it after a deletion has started is finding it too late to
   * be worth anything.
   */
  async delete(
    snapshotId: string,
    opts: { wait?: boolean } & WaitOptions & CallOptions = {},
  ): Promise<void> {
    const { timeoutMs = SNAP_DELETE_WAIT_MS, pollMs = SNAP_DELETE_POLL_MS, signal } = opts;
    const waitForIt = P.flag(opts.wait, 'wait') ?? true;
    checkWait(timeoutMs, pollMs);
    // The ORDINARY request budget, and a failure of it is a failure of this
    // call rather than something to poll through. A pre-OPL-4572 host still
    // deleting inside its request could exceed 60s and arrive as
    // {@link ConnectionInterruptedError} before the wait below ever starts,
    // which is the symptom this change exists to remove — but swallowing that
    // to poll anyway would read a request that never ARRIVED as a deletion in
    // flight, and spend half an hour to report a stall that never began. The
    // platform answers this route in about 400ms now (measured), so the case is
    // historical, and the honest reading of a connection that failed is that
    // this client does not know whether anything was accepted (/code-review).
    await this.#t.json('DELETE', P.snapshot(snapshotId), { signal });
    // No predicate on the answer, and that is the difference from
    // {@link Computer.snapshot}, which needs one. There a wait can only be
    // decided from the body, because the placeholder and a stored snapshot are
    // the same shape and the transport does not carry the status. Here the
    // wait's own terminating condition — the row is not listed — is already
    // true of a platform that deleted synchronously and answered 200
    // `{"ok":true}`, so the older answer costs one listing and returns. There is
    // nothing an unreadable body could tell this call that the listing does not.
    if (!waitForIt) return;
    await this.#awaitDeletion(snapshotId, timeoutMs, pollMs, signal);
  }

  /**
   * Poll the account's snapshots until this row is gone, or time runs out.
   *
   * The listing rather than a per-snapshot read, because a read of a deleted
   * snapshot is a 404 and a 404 is also what a bad id answers — the listing is
   * where "not there" is a fact about this account rather than a guess.
   *
   * MATCHED ON THE ID, on the raw `id` and by strict equality, for the reason
   * {@link Computer.snapshot}'s wait matches that way: `str()` is a coercion and
   * `String(['snap-1'])` is `'snap-1'`, so a coerced match would let a malformed
   * row stand in for this snapshot — and here that error runs the other way and
   * is worse, since a row that fails to match reads as a deletion that FINISHED.
   *
   * ASKED WITHOUT `allow_partial`, which is what makes an absent row mean
   * anything: a host that did not answer is then a 503 this loop rides out,
   * rather than a short listing read as a snapshot that is gone. The listing can
   * still come back short in the one way the platform cannot prevent — rows this
   * client could not decode — and on such a poll absence says nothing, since any
   * of those rows might have been this one. Both halves are the mirror of the
   * capture wait's rule, and both matter more here: there, reading absence
   * wrongly reports a failure that did not happen; here it reports a snapshot as
   * destroyed while it is still on a host.
   */
  async #awaitDeletion(
    snapshotId: string,
    timeoutMs: number,
    pollMs: number,
    signal?: AbortSignal,
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    let polled = false;
    // The NEXT sleep, ramping toward `pollMs` rather than sitting on it. See
    // {@link SNAP_DELETE_POLL_MS}: a deletion is usually seconds, so the
    // interval that suits a capture makes the ordinary case ten times slower
    // than the call it replaced.
    let delayMs = Math.min(SNAP_DELETE_FIRST_POLL_MS, pollMs);
    // The LAST poll's, all three, as in the capture wait: whether it read the
    // row at all, what state it read, and whether it read a listing that was
    // short and did not carry the row. A poll that failed or was cut short read
    // no listing, so it clears them rather than letting a timeout describe a
    // listing from half an hour ago in the present tense.
    let stillListed = false;
    let deleting = false;
    let lastState: unknown;
    let shortLast = false;
    // Whether the row was EVER read, which the flags above cannot say between
    // them: a wait that watched the deletion for twenty minutes and then lost
    // the platform has something true to report that "it was still listed" is
    // not.
    let everSeen = false;
    let reads = 0;
    let failures = 0;
    let aborts = 0;
    for (;;) {
      if (Date.now() >= deadline) {
        throw new TimeoutError(
          deleteTimeoutText({
            snapshotId,
            timeoutMs,
            stillListed,
            deleting,
            lastState,
            shortLast,
            everSeen,
            reads,
            failures,
            aborts,
          }),
        );
      }
      // The sleep comes before every poll but the first, as every other wait
      // here does it: a deletion that finished while the caller was doing
      // something else is one round trip from being known to have finished.
      if (polled) {
        await sleepUntilNextPoll(delayMs, deadline, signal);
        delayMs = Math.min(delayMs * 2, pollMs);
      }
      polled = true;
      if (Date.now() >= deadline) continue;
      try {
        const { items, incomplete } = await this.#t.listing(P.SNAPSHOTS, {
          // `unfinished`, and this is the whole reason the flag exists on this
          // route. A `deleting` row is left out of a bare listing, so without it
          // a stalled deletion reads as a finished one on the very first poll.
          query: { include: 'unfinished' },
          signal: deadlineSignal(deadline - Date.now(), signal),
        });
        reads += 1;
        const row = items.find((d) => d.id === snapshotId);
        if (row) {
          stillListed = true;
          everSeen = true;
          shortLast = false;
          // THE RAW state, the way the snapshot decoders read theirs: this
          // chooses which sentence a timeout ends with, and a coercion cannot
          // classify. Only `deleting` is a deletion that has begun, whether
          // still running or stalled; every other state is one still working
          // through the chain ahead of it.
          deleting = row.state === 'deleting';
          lastState = row.state;
          continue;
        }
        stillListed = false;
        deleting = false;
        // The row is gone from a listing read WHOLE, which on this route is the
        // deletion having finished — there is no state that means deleted, so
        // absence is the entire signal. Conclusive at once for the reason the
        // capture wait's absence is: not passing `allow_partial` makes a host
        // that did not answer a 503 rather than a quiet short listing, so a 200
        // with no shortfall is every host having answered. What `incomplete`
        // catches is the remaining case, this client's own undecodable rows.
        //
        // `incomplete` DOES NOT CATCH ALL OF THEM, which is the second half of
        // this test and the finding that put it here (/code-review). A row whose
        // `id` is not a nonempty string is still a record, so the transport keeps it and
        // counts no shortfall — and the match above, which is strict equality on
        // the raw `id` precisely so that `String(['snap-1'])` cannot stand in
        // for this snapshot, then cannot match it either. Absence over such a
        // listing is not absence: this row might BE the one, and returning on it
        // reports a snapshot as destroyed while it is still on a host, still
        // holding objects and still counted against storage. So it is the same shortfall
        // `incomplete` describes, found the only other place it can hide, and it
        // reads the same way: this poll says nothing, and the wait goes on.
        // {@link unmatchableRows}, shared with the capture and move waits since
        // OPL-4587 rather than spelled out here: all three make the same
        // verdict over an absent row, all three match strictly, and a second
        // copy is a second chance to omit one of them.
        if (incomplete === null && unmatchableRows(items, 'id') === 0) return;
        shortLast = true;
      } catch (err) {
        if (signal?.aborted) throw err;
        // This wait's own timer firing inside a poll, which is not a failed
        // poll — `aborts` is counted apart for that reason. The last poll's
        // readings go, because a poll cut short read no listing at all;
        // `everSeen` stays, being a fact about the whole wait.
        if (isDeadlineAbort(err)) {
          aborts += 1;
          stillListed = false;
          deleting = false;
          lastState = undefined;
          shortLast = false;
          continue;
        }
        if (!isTransientForPoll(err)) throw err;
        stillListed = false;
        deleting = false;
        lastState = undefined;
        shortLast = false;
        failures += 1;
        delayMs = retryDelay(pollMs, err);
      }
    }
  }

  /**
   * How long the automatic ones are kept — your plan's retention window.
   *
   * The other half of {@link Computer.setSchedule}, which decides when they are
   * TAKEN and deliberately has no field for how long they survive. Without this
   * a caller setting a daily schedule had to hardcode a number per plan tier or
   * infer one by watching `auto` snapshots disappear.
   *
   * On this collection rather than on a `Computer` because the window belongs to
   * the ACCOUNT — every computer you own is aged out on the same one, though
   * each keeps its own set, so two computers on `7/4/12` keep up to twenty-three
   * snapshots each rather than twenty-three between them.
   *
   * Read-only, and there is no write anywhere: the plan owns retention, so
   * setting it would be granting yourself history you have not paid for. It
   * changes when the subscription does, and that can delete snapshots you
   * already have. MOVING TO A SMALLER PAID PLAN HAS NO GRACE PERIOD: the
   * smaller window applies at once, and within about an hour the automatic
   * snapshots outside it are deleted and cannot be recovered. Take a manual
   * snapshot of anything you need before you switch.
   *
   * When a subscription lapses and its plan kept more than the last 7 daily
   * automatic snapshots, that plan's window goes on applying for at least 30
   * more days, and the account's owners are emailed the date it ends. After
   * that, an account with no plan keeps the last 7 daily automatic snapshots,
   * and one that bought a smaller plan meanwhile keeps what that plan keeps;
   * the rest are deleted. If that smaller plan lapses too before the emailed
   * date, the date does not move and no new email is sent, so what it kept can go
   * less than 30 days after its own lapse. This method does not report that grace
   * period.
   *
   * See {@link Retention} for what the three numbers select.
   */
  async retention(opts: CallOptions = {}): Promise<Retention> {
    const data = await this.#t.json('GET', P.RETENTION, { signal: opts.signal });
    if (!P.isRecord(data))
      throw new MandalaError(`expected a retention window from GET ${P.RETENTION}`);
    return toRetention(data);
  }
}

export class Templates {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /** The base images a computer can be created from. */
  async list(opts: CallOptions = {}): Promise<Template[]> {
    return (await this.listWithStatus(opts)).items;
  }

  /**
   * {@link list}, plus whether the catalogue is incomplete. A present header
   * with a count of `0` still means degraded; only `null` means complete.
   */
  async listWithStatus(opts: CallOptions = {}): Promise<Listing<Template>> {
    const { items, incomplete } = await this.#t.listing(P.TEMPLATES, { signal: opts.signal });
    return { items: items.map(toTemplate), incomplete };
  }

  /**
   * The JSON Schema for a `mandala/v1` document.
   *
   * Returned rather than wrapped in a type, because it is a schema: what a
   * caller does with it is point an editor or a validator at it, and a shape of
   * our own over the top would be a second, worse description of the same
   * thing. The URL it is served from needs an API key, so an editor cannot
   * fetch it by its `$id`: save what this returns to a file and point the
   * editor at the file.
   */
  async schema(opts: CallOptions = {}): Promise<Record<string, unknown>> {
    const data = await this.#t.json('GET', P.TEMPLATE_SCHEMA, { signal: opts.signal });
    if (!P.isRecord(data))
      throw new MandalaError(`expected a schema from GET ${P.TEMPLATE_SCHEMA}`);
    return data;
  }

  /**
   * Check a document without publishing it.
   *
   * Side-effect free and claims no ref, so it is safe on a draft and safe to
   * call repeatedly. Worth doing while iterating: a document that is wrong
   * comes back with EVERY problem at once and claims no ref. ({@link publish}
   * refuses an invalid document with a `400` listing every problem too, in
   * `err.body.problems`.)
   *
   * Does not throw for an invalid document. That is not leniency — an invalid
   * document is the answer to the question this method asks, and the platform
   * says so with a 200. Read {@link TemplateCheck.valid}.
   *
   * The document goes as raw bytes, JSON or YAML, exactly as written. There is
   * no envelope to build and none to get wrong.
   */
  async validate(document: string, opts: CallOptions = {}): Promise<TemplateCheck> {
    const data = await this.#t.json('POST', P.TEMPLATE_VALIDATE, {
      raw: new TextEncoder().encode(P.templateDocument(document)),
      signal: opts.signal,
    });
    if (!P.isRecord(data)) {
      throw new MandalaError(`expected a check from POST ${P.TEMPLATE_VALIDATE}`);
    }
    return toTemplateCheck(data);
  }

  /**
   * Publish a document under a ref of your own, so a create can launch it by name.
   *
   * NEEDS AN ACCOUNT-WIDE KEY. Templates are the account's catalogue, not a
   * workspace's: an API key confined to a workspace is refused this with a
   * {@link PermissionDeniedError} (`403`) whatever it sends, as it is
   * {@link get} on the account's own namespace and {@link retire}. Such a key
   * can still {@link list} templates and launch a computer from one by its ref.
   *
   * THE NAMESPACE IS YOUR ACCOUNT. `metadata.namespace` has to be your account
   * id — anything else is a 403, `system` included — and this SDK does not
   * rewrite it, because silently relocating somebody's document would publish a
   * ref that is not the one in the file they submitted.
   *
   * A REF IS IMMUTABLE. Publishing the identical document again succeeds and
   * changes nothing, so a pipeline that republishes on every commit is safe.
   * Publishing a DIFFERENT document under the same ref is a
   * {@link ConflictError}, and the fix is to bump `metadata.version`. What
   * counts as different is the digest, so a changed label is a change.
   *
   * A ref you have RETIRED stays spoken for and cannot be republished, identical
   * bytes included. See {@link retire}.
   *
   * RETRYING A PUBLISH CONFLICT DOES NOT HELP. Every {@link ConflictError} this
   * raises — a different document under the ref, a retired ref, or one of the
   * account's two template ceilings — answers the same way however often it is
   * sent, so it carries a permanent {@link APIError.reason} (`exists` where the
   * platform sent none) and {@link isTransient} answers false. Bump
   * `metadata.version`, or retire a template you no longer launch with.
   */
  async publish(document: string, opts: CallOptions = {}): Promise<PublishedTemplate> {
    const data = await this.#t
      .json('POST', P.TEMPLATES, {
        raw: new TextEncoder().encode(P.templateDocument(document)),
        signal: opts.signal,
      })
      .catch((err: unknown) => {
        // None of this route's 409s clears by waiting, and none carried a
        // reason, so isTransient read them as an ordinary conflict worth
        // sending again. A reason the platform DID send is kept as it came.
        if (err instanceof ConflictError && err.reason === undefined) {
          (err as { reason?: string }).reason = 'exists';
        }
        throw err;
      });
    if (!P.isRecord(data)) throw new MandalaError(`expected a template from POST ${P.TEMPLATES}`);
    return toPublishedTemplate(data);
  }

  /**
   * Read one template back, as the document it was written as.
   *
   * Works for your own namespace and for `system`, so you can read what you are
   * layering onto. Another account's namespace is a {@link NotFoundError}, the
   * same answer a name that does not exist gets.
   *
   * Your account's own namespace needs an account-wide key: an API key confined
   * to a workspace is a {@link PermissionDeniedError} (`403`) there, because the
   * document is the account's and may carry its build steps and scripts. It can
   * still read `system` templates.
   *
   * Reading any template document, a `system` one included, needs the member
   * role or higher. A viewer gets a {@link PermissionDeniedError} (`403`) but
   * can still list the catalogue with {@link list}.
   *
   * Without `version` this is the newest published version of that name — which
   * is also what a create naming the unpinned `namespace/name` resolves to.
   * {@link PublishedTemplate.versions} lists the rest.
   *
   * A ref you retired is a {@link NotFoundError} whose message names the date it
   * went, rather than claiming the template never existed. Read the message
   * before concluding you mistyped something.
   */
  async get(
    namespace: string,
    name: string,
    opts: CallOptions & { version?: string } = {},
  ): Promise<PublishedTemplate> {
    const path = P.templateRef(namespace, name);
    const data = await this.#t.json('GET', path, {
      query: P.templateVersion(opts.version),
      signal: opts.signal,
    });
    if (!P.isRecord(data)) throw new MandalaError(`expected a template from GET ${path}`);
    return toPublishedTemplate(data);
  }

  /**
   * Retire a template you published, so it stops resolving and stops counting
   * against your ceiling.
   *
   * WITH `version` this retires that one version. WITHOUT it, this retires EVERY
   * version of the name — which is what "retire this template" means, and is
   * deliberately not {@link get}'s "the newest": a delete that quietly took the
   * latest one would let a loop walk backwards through a history it never asked
   * about. An empty string is refused here rather than sent, for the same
   * reason.
   *
   * COMPUTERS ARE NOT AFFECTED. A computer is built from the IMAGE the ref
   * resolved to and holds no reference to the document, so anything already
   * running, stopped or suspended is untouched. What a retire breaks is
   * resolution: a NEW create naming the ref is refused.
   *
   * THE REF IS STILL SPOKEN FOR, AND STILL COUNTS ONCE. Publishing it again
   * afterwards is a {@link ConflictError}, identical bytes included, and
   * {@link RetiredTemplates.refsClaimed} does not go down. Publish the next
   * version instead.
   *
   * Retiring is for an account-wide key: an API key confined to a workspace is a
   * {@link PermissionDeniedError} (`403`) whatever it names.
   */
  async retire(
    namespace: string,
    name: string,
    opts: CallOptions & { version?: string } = {},
  ): Promise<RetiredTemplates> {
    const path = P.templateRef(namespace, name);
    const data = await this.#t.json('DELETE', path, {
      query: P.templateVersion(opts.version),
      signal: opts.signal,
    });
    if (!P.isRecord(data)) throw new MandalaError(`expected a result from DELETE ${path}`);
    return toRetiredTemplates(data);
  }
}

/**
 * Compiling template documents into images.
 *
 * Its own collection rather than methods on {@link Templates}, because a build
 * is not a property of a published template: `POST /builds` takes a DOCUMENT,
 * not a ref, and the job it answers with outlives the request and is read back
 * by its own id. Publishing and building are separate acts with very different
 * costs, and the platform keeps them apart for that reason.
 *
 * ACCOUNT-WIDE KEYS ONLY. Builds are the account's, like the templates they
 * build: an API key confined to a workspace is refused every method here with a
 * {@link PermissionDeniedError} (`403`) — starting, listing, reading, polling,
 * streaming and waiting alike. Such a key launches a computer from a published
 * template by its ref instead.
 *
 * MEMBER ROLE OR HIGHER, READS INCLUDED. A viewer is refused every method here
 * with a {@link PermissionDeniedError} (`403`): list, get, progress, events and
 * wait as well as start and cancel. A build's step names and a failed build's
 * output echo the template document's scripts and environment values, and
 * reading a template document needs the member role. A role lowered to viewer
 * while events() is open, or while wait() is polling, ends it with that error,
 * the same way a revoked key does.
 */
export class Builds {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /**
   * Compile a document into a golden image, and return immediately with a job.
   *
   * A build takes minutes — an agent image is roughly fifteen — so this never
   * blocks. {@link wait} is what watches one, {@link progress} is the poll and
   * {@link events} is the stream.
   *
   * THE NAMESPACE AND THE FAMILY BOTH HAVE TO BE YOURS, and either one is a
   * {@link PermissionDeniedError}. `spec.family` is what the built image is
   * CALLED on a hypervisor, in a directory shared with every computer on that
   * machine, so a build may only write into `golden-<your account id>` or that
   * and a `-` and a name of your choosing.
   *
   * `spec.from` has to name a `system/...` template; anything else is a `400`.
   *
   * A document may name secrets for its build steps under `spec.secrets` (on by
   * default), by id and the variable to read each `as` — never by value. They
   * are resolved among the account-wide secrets, each at the revision current
   * when the build is submitted, and there may be at most 32;
   * `templates.validate()` does not check that limit. A malformed reference is a
   * `400` saying what is wrong, and one that does not resolve — a workspace's
   * secret, another account's, or one that was deleted — a `400` that does not
   * say which (so a secret you cannot see cannot be probed for); neither is
   * worth retrying.
   *
   * NOT EVERY {@link ConflictError} HERE IS WORTH RETRYING; `reason` tells them
   * apart, and {@link isTransient} reads it. `"contention"` means every builder
   * is busy with another build or has no room for one: nothing is wrong with the
   * document and it is worth retrying, though a build can hold a builder for up
   * to about 45 minutes. `"unsupported"` is final. Either a secret the document
   * names cannot be delivered (its value cannot be read, is not text an
   * environment variable can carry, or it was deleted or left the account-wide
   * scope), so replace it or name another; or the builders that answered need
   * operator recovery or hold no image of the `spec.from` parent.
   *
   * ONE BUILD RUNS PER ACCOUNT AT A TIME. Another started meanwhile is a
   * {@link RateLimitError}; wait for the running one, or {@link cancel} it. So is
   * going past the number of builds your plan allows in a rolling day, or the
   * ceiling on build requests, which is ten times that. `retryAfterMs` carries
   * the wait the platform suggests.
   *
   * Two builds can hold that one place with nothing to wait for or cancel. A
   * `start()` answered by a `503` whose outcome is unknown (see below) counts
   * as running for up to an hour, whether or not a build started and even if
   * the one it started has ended, so this can be refused while {@link list}
   * shows nothing running. A running build whose hypervisor stops answering
   * counts until the hypervisor answers and says it has ended, or until the
   * build was started more than two hours ago and the hypervisor has been down
   * for at least ten minutes, or until the platform gives the hypervisor up as
   * lost, whichever is first; in the last two cases it still counts against
   * your daily build allowance.
   *
   * A {@link PlanLimitError} means the plan does not include building, or that
   * the build would take the account past its storage pool, which the builds it
   * keeps count against. Waiting clears neither.
   *
   * A `503` that says secrets are not available, or whose `code` is
   * `store_not_encrypted` (no builder verified as encrypting its storage is
   * taking builds), started nothing and is worth trying again later. Any other
   * `503` may have started a build, and counts as your running build for up to
   * an hour: read {@link list} before sending it again.
   *
   * `noReuse` builds again even when an image already carries this document's
   * build digest. Identical documents normally share an image, which is what
   * makes a repeated build cheap.
   */
  async start(
    document: string,
    opts: CallOptions & { noReuse?: boolean } = {},
  ): Promise<TemplateBuild> {
    const data = await this.#t.json('POST', P.BUILDS, {
      raw: new TextEncoder().encode(P.templateDocument(document)),
      // Validated rather than tested for truthiness: the flag is expensive to
      // get wrong in the direction truthiness gets it wrong. See
      // {@link P.noReuse}.
      query: P.noReuse(opts.noReuse),
      signal: opts.signal,
    });
    if (!P.isRecord(data)) throw new MandalaError(`expected a build from POST ${P.BUILDS}`);
    return toTemplateBuild(data);
  }

  /**
   * Every build the fleet still holds a record of, newest first.
   *
   * A build lives on the hypervisor that ran it, so this is a fan-out — and
   * like every other fan-out on this surface it FAILS CLOSED. A response
   * carrying `X-GC-Incomplete` becomes a 503, so a hypervisor that may hold
   * one of your builds and cannot be reached (or one that answers with rows
   * that cannot be read) arrives as an {@link UnavailableError} rather than as
   * a short list. For an account created after 2026-11-12, an unreachable
   * hypervisor that was never sent one of your builds does not fail the
   * listing. For an older account, any unreachable hypervisor does.
   *
   * `allowPartial` is the way through, exactly as on {@link Computers.list}.
   * The platform honoured it here all along and did not DOCUMENT it until
   * OPL-3840, which is why this method did not send it and why a comment here
   * used to say a build listing had no way through at all. What that cost was a
   * build listing being strictly less available than a computer listing: one
   * host down and this threw with no remedy.
   *
   * A partial build listing carries no marker of its own. The platform tracks
   * which hypervisors may hold your builds, which decides whether an
   * unreachable one fails the listing, but not which builds each one still
   * holds. So the missing ones are simply absent: {@link listWithStatus} is the
   * only thing that can tell you the answer was short, and its count is always
   * `0` for the same reason.
   *
   * Computers and snapshots do append a row per one they could not reach — a
   * snapshot's is the `{ id, unreachable: true }` stub and nothing more, while
   * a computer's carries the identity the control plane has on record (name,
   * os, template, size, workspace, `created_at`, `state`) and nothing only its
   * host knows, so it has no `status`.
   */
  async list(opts: ListOptions = {}): Promise<TemplateBuild[]> {
    return (await this.listWithStatus(opts)).items;
  }

  /**
   * {@link list}, plus whether the platform could answer it in full.
   *
   * The only honest shape for `allowPartial` on this route, and more so than on
   * the other two: with nothing in the rows to notice, a caller who opted in and
   * threw the status away cannot tell a fleet with a host down from a fleet that
   * has never built anything.
   */
  async listWithStatus(opts: ListOptions = {}): Promise<Listing<TemplateBuild>> {
    const { items, incomplete } = await this.#t.listing(P.BUILDS, {
      // Validated, not tested for truthiness, the way the other two listings
      // do it: `allowPartial: "false"` sending `allow_partial=1` would turn the
      // fail-closed guarantee this method documents into a short list handed
      // over as the whole one. See {@link P.flag}.
      query: { allow_partial: P.flag(opts.allowPartial, 'allowPartial') ? 1 : undefined },
      signal: opts.signal,
    });
    return { items: items.map(toTemplateBuild), incomplete };
  }

  /** What became of one build. `error` says why a failed one failed. */
  async get(id: string, opts: CallOptions = {}): Promise<TemplateBuild> {
    const path = P.build(id);
    const data = await this.#t.json('GET', path, { signal: opts.signal });
    if (!P.isRecord(data)) throw new MandalaError(`expected a build from GET ${path}`);
    return toTemplateBuild(data);
  }

  /**
   * Stop one of the account's builds that is still running.
   *
   * Answers the build as it stands, still `running`: it is stopped on its
   * hypervisor and its record says what became of it once it has ended,
   * usually within seconds, so read it with {@link get} or {@link wait}. A
   * cancelled build is `failed`, its `error` says it was cancelled, and nothing
   * is published. Until it has ended it still counts as the account's running
   * build, so {@link start} is refused until then.
   *
   * A cancelled build counts against the daily build allowance like any build
   * that failed, unless it was stopped before its hypervisor began copying its
   * base image. A build that has already finished, or is finishing, is a
   * {@link ConflictError}: there is nothing to stop, so read it for its
   * outcome. A build that finished publishing before the stop reached it stays
   * `succeeded`. Needs an account-wide key: one confined to a workspace is a
   * {@link PermissionDeniedError}.
   */
  async cancel(id: string, opts: CallOptions = {}): Promise<TemplateBuild> {
    const path = P.buildAction(id, 'cancel');
    const data = await this.#t.json('POST', path, { signal: opts.signal });
    if (!P.isRecord(data)) throw new MandalaError(`expected a build from POST ${path}`);
    return toTemplateBuild(data);
  }

  /**
   * What a build is DOING, as against what became of it.
   *
   * The polling half; {@link events} is the same record as a stream. Use this
   * for anything that reconnects, restarts, or cannot hold a socket open. It
   * stays readable after the build has finished, so a program that was not
   * attached at the time can still see which step failed.
   */
  async progress(id: string, opts: CallOptions = {}): Promise<BuildProgress> {
    const path = P.buildAction(id, 'progress');
    const data = await this.#t.json('GET', path, { signal: opts.signal });
    if (!P.isRecord(data)) throw new MandalaError(`expected progress from GET ${path}`);
    return toBuildProgress(data);
  }

  /**
   * The same record as {@link progress}, as an event stream, for as long as the
   * build runs.
   *
   * Yields every `progress` and the final `done`. A `progress` is sent only when
   * something actually moved, so every one of them is news; the `done` is the
   * last event of a build that finished, INCLUDING one that failed — a failed
   * build is a `done` whose `status` says `failed`, not an `error` event.
   *
   * An `error` event means the STREAM could not go on and says nothing about the
   * build; it is thrown, because a caller who kept reading would be told nothing
   * more and a build they still care about needs {@link progress}. One that
   * carries a status is the caller's authority ending while the stream was open
   * — a revoked key, a removed member — and is thrown as that status's error
   * ({@link AuthenticationError}, {@link PermissionDeniedError}), with its
   * `reason` and `requestId`, the refusal a new request would get. Attaching to
   * a build that has already finished is not an error — one `progress` and one
   * `done` arrive immediately.
   *
   * A `done` that does not say the build finished is thrown too, and for the
   * same reason a stream that stops without one is: the value this yields last
   * is the outcome a caller reads, so it has to be an outcome.
   *
   * An aborted `signal` is reported as itself, ahead of that missing-`done`
   * refusal — a caller who cancelled already knows why the stream stopped, and
   * a protocol error in its place reads as a defect in the build. Breaking out
   * of the loop is different again: a consumer's own `break`, `return` or
   * `throw` never resumes this generator, so neither check runs.
   *
   * An account may hold eight of these open at once; the ninth is a
   * {@link RateLimitError}.
   */
  async *events(id: string, opts: CallOptions = {}): AsyncGenerator<BuildProgress> {
    const path = P.buildAction(id, 'events');
    let sawEvent = false;
    for await (const ev of this.#t.sse('GET', path, {
      signal: opts.signal,
    }) as AsyncGenerator<SSEEvent>) {
      if (ev.event === 'error') {
        // The stream's own failure, not the build's. Named as such, because a
        // caller told "the build failed" would go and read a document that is
        // fine.
        const frame = P.isRecord(ev.data) ? ev.data : undefined;
        const detail = frame ? str(frame.error) : str(ev.data);
        // A frame with a status is a refusal the platform would have answered
        // as a response, had the stream not already been open: the caller's
        // authority ended part-way (a revoked key, a removed member). It is
        // thrown as that status's error, with its reason and request id, as
        // the agent stream throws its own; and polling builds.progress would
        // be refused the same way, so it is not the advice (OPL-5973).
        const status = frame?.status;
        if (
          typeof status === 'number' &&
          Number.isInteger(status) &&
          status >= 400 &&
          status < 600
        ) {
          throw errorForEventStatus(
            status,
            `the build event stream for ${id} was refused: ${detail || 'no reason given'} ` +
              '(the build itself is not affected)',
            frame,
            { method: 'GET' },
            { keepReason: true },
          );
        }
        throw new MandalaError(
          `the build event stream for ${id} ended: ${detail || 'no reason given'} ` +
            `(this says nothing about the build itself — read builds.progress(${JSON.stringify(id)}))`,
        );
      }
      // Every event the stream actually delivered, not only the usable ones:
      // the message below distinguishes "sent nothing at all" from "stopped
      // early", and a stream whose frames were all skipped had still sent
      // something (/code-review, OPL-3835).
      sawEvent = true;
      if (ev.event !== 'progress' && ev.event !== 'done') continue;
      if (!P.isRecord(ev.data)) {
        // A `done` whose payload is not a record is the end of the stream with
        // the answer missing, and skipping it was worse than either half of that
        // (adversarial review, OPL-3835). The loop would keep waiting on a
        // connection the platform has finished with — `sse` deliberately has no
        // deadline — holding one of the account's eight slots until the socket
        // happens to close. A `progress` is different: it is news, not an
        // answer, so one that is malformed is skipped and the next one is read.
        if (ev.event === 'done') {
          throw new MandalaError(
            `the build event stream for ${id} ended with a malformed final event; ` +
              `read builds.progress(${JSON.stringify(id)}) for the outcome`,
          );
        }
        continue;
      }
      const now = toBuildProgress(ev.data);
      // EVERY record, before branching on the event name. Checked only on the
      // final frame, a `progress` carrying `{done: true, status: "running"}`
      // was yielded to the caller and the stream then reported "ended without a
      // final event" — a record that disagrees with itself, handed over as
      // news. The Python half checks each event and this one did not
      // (adversarial review, OPL-3835).
      const contradiction = buildContradiction(now);
      if (contradiction !== null) throw new MandalaError(contradiction);
      if (ev.event === 'done') {
        // A `done` frame has to actually BE one. The decoders in models.ts
        // coerce rather than refuse — deliberately, and everywhere on this
        // surface — so `toBuildProgress({})` answers a well-formed record whose
        // `done` is false and whose `status` is the empty string. Returning on
        // that is this generator's worst failure: a caller looping over these
        // reads the last value it yielded as the outcome, and would report a
        // build that never finished as one that did, with no status to say
        // otherwise (adversarial review, OPL-3835).
        //
        // Checked on the decoded record and not on the frame, so a platform
        // that stringifies the field — `"false"`, which `wire` classifies as
        // FALSE — is judged on what it meant. Thrown BEFORE the yield, for the same
        // reason the non-record case above throws: half an answer handed over as
        // a whole one is the thing being prevented.
        if (!isBuildTerminal(now)) {
          throw new MandalaError(
            `the build event stream for ${id} ended with a final event that does not say the ` +
              `build finished (done ${now.done}, status ${JSON.stringify(now.status)}); ` +
              `read builds.progress(${JSON.stringify(id)}) for the outcome`,
          );
        }
        yield now;
        return;
      }
      yield now;
    }
    // Cancellation first, the way the agent stream reports it. An abort that
    // lands after the last frame was read leaves this generator at an EOF with
    // no `done`, which is indistinguishable HERE from a stream the platform cut
    // short — and reporting a protocol failure for a stream the CALLER stopped
    // sends a reader hunting a defect in the build. The abort is the reason they
    // already have, so it wins.
    opts.signal?.throwIfAborted();
    // The stream ended without saying so. A generator that simply returns here
    // is indistinguishable from one that finished, so a caller looping over
    // these would report a build it stopped watching as a build that ended.
    throw new MandalaError(
      `the build event stream for ${id} ended without a final event` +
        (sawEvent ? '' : ', and sent nothing at all') +
        `; the build is probably still running — read builds.progress(${JSON.stringify(id)})`,
    );
  }

  /**
   * Wait for a build to stop running, and answer where it got to.
   *
   * Polls {@link progress} rather than holding the stream open, because a wait
   * is the case the stream is worst at: it reconnects badly, it is bounded to
   * eight per account, and a caller who only wants the outcome has no use for
   * the events in between.
   *
   * It does NOT throw for a build that failed. `succeeded` and `failed` are two
   * situations with two remedies — one has an image and the other has a step to
   * fix — and an exception flattens them into "something went wrong", which is
   * the mistake the move work established the rule about. Read `status`, and
   * `error`, and `steps` to see which step stopped it.
   *
   * Throws {@link TimeoutError} if the build is still going when the timeout
   * runs out. The build is not stopped by that; only the waiting is.
   *
   * The default timeout is generous because the work is: most of a build is
   * copying a multi-gigabyte base image before a single step of the document
   * runs, and an agent image is roughly fifteen minutes in total.
   */
  async wait(id: string, opts: WaitOptions = {}): Promise<BuildProgress> {
    const { timeoutMs = 1_800_000, pollMs = 5_000, signal } = opts;
    checkWait(timeoutMs, pollMs);
    const deadline = Date.now() + timeoutMs;
    let polled = false;
    let delayMs = pollMs;
    let last: BuildProgress | undefined;
    // Whether the MOST RECENT poll answered, as against whether any ever did.
    // Without it the timeout quotes a stale `last` and says the build "was still
    // running" — a claim about the present tense, made from an observation that
    // may be half an hour old and followed by nothing but failures.
    let observed = false;
    // Only for the sentence a timeout that never read a progress record ends
    // with, and counted apart for the reason `Computer.waitForMove` counts them
    // apart: a poll this wait's own deadline cut short is not a poll the
    // platform failed. Both took the same silent path, so a wait whose every
    // attempt expired mid-request reported that every poll had failed when none
    // had — a bill sent to the platform for silences this deadline caused.
    let failures = 0;
    let aborts = 0;
    for (;;) {
      if (Date.now() >= deadline) {
        // Three ways to reach a deadline having read nothing, and they are three
        // sentences: the platform failing every time, this wait never allowing a
        // poll to finish, and a wait that did some of each — which claims only
        // what it counted.
        const gaveUp = `build ${id} could not be observed within ${timeoutMs}ms: `;
        throw new TimeoutError(
          last && observed
            ? `build ${id} was still running after ${timeoutMs}ms (phase ${last.phase}, ` +
                `step ${last.step} of ${last.of}; the build has not stopped, only this wait has)`
            : last
              ? `build ${id} could not be reached for the last part of ${timeoutMs}ms; when it last ` +
                `answered it was in phase ${last.phase}, step ${last.step} of ${last.of}. The build ` +
                `has not stopped, only this wait has — read builds.progress for where it got to.`
              : failures > 0 && aborts > 0
                ? `${gaveUp}no poll finished — ${failures} failed outright and ${aborts} were cut ` +
                  `short by this wait's own deadline`
                : failures > 0
                  ? `${gaveUp}every poll failed`
                  : `${gaveUp}no poll finished before the deadline did, so nothing about the ` +
                    `build was ever read`,
        );
      }
      // The sleep comes before every poll but the first: a build that finished
      // while the caller was doing something else is one round trip from being
      // known to have finished.
      if (polled) await sleepUntilNextPoll(delayMs, deadline, signal);
      polled = true;
      delayMs = pollMs;
      if (Date.now() >= deadline) continue;
      try {
        const now = await this.progress(id, {
          signal: deadlineSignal(deadline - Date.now(), signal),
        });
        last = now;
        observed = true;
        // `done` and not the PHASE: the platform derives `done` from the job,
        // and the phase is read out of a log the document's own steps write
        // into. But `done` is not the whole test either — a record claiming to
        // be finished while its status still says `running` contradicts itself,
        // and returning it reports an active build as a settled one. Terminal
        // means both (adversarial review, second pass, OPL-3835).
        const contradiction = buildContradiction(now);
        if (contradiction !== null) throw new MandalaError(contradiction);
        if (now.done) return now;
      } catch (err) {
        if (signal?.aborted) throw err;
        // This wait's own timer firing inside a poll, which is not a failed
        // poll (/code-review, OPL-3835). Swallowed so the check at the top
        // composes the timeout — and `observed` is deliberately left ALONE,
        // because the platform did not fail: counting it reported a build every
        // poll of which had succeeded as one that could not be reached, on the
        // ordinary path where the last poll is slower than what is left.
        if (isDeadlineAbort(err)) {
          aborts += 1;
          continue;
        }
        // The one policy every poll in this SDK now shares. This comment used to
        // name two — waitForGuest's, which retried all but a handful of
        // permanent classes, and this one, which retried only a named few —
        // and observed that the difference was the guest agent versus the
        // CONTROL PLANE. That was the right observation and the wrong
        // conclusion: what the two loops have in common is that both replay an
        // idempotent read under a deadline, and that is what decides the
        // policy. The distinction it was reaching for survives intact, because
        // a 400, a malformed body or a TLS failure is a defect rather than a
        // phase in isTransientForPoll too, and swallowing one still burns the
        // whole half-hour default before saying anything (OPL-3724).
        //
        // Judged with no `Date.now() < deadline` clause, unlike the loop this
        // was copied from: with the abort above handled by name, a real 401
        // arriving on the last poll is a real 401 and reaches the caller,
        // instead of being replaced by a timeout.
        if (!isTransientForPoll(err)) throw err;
        observed = false;
        failures += 1;
        delayMs = retryDelay(pollMs, err);
      }
    }
  }
}

/**
 * The moves on this account, live and recently finished.
 *
 * Its own collection because `GET /moves` is its own route, account-scoped
 * rather than hanging off a computer — which is the platform's decision and the
 * right one: a move is a fact about a computer that is currently on one host and
 * about to be on another, and during the window that matters that is exactly
 * what nobody can say.
 */
export class Moves {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /**
   * Every move worth reading: the ones still running, and the ones that finished
   * within the last day and have not been dismissed.
   *
   * Two things to get from a listing rather than a per-computer read. A move you
   * started is found by its `computerId` — {@link Computer.waitForMove} does
   * exactly that. And a move you did NOT start is what the "another computer on
   * this account is being moved right now" refusal is about: one runs per
   * account at a time, and this is where you find out which and how far along.
   *
   * A finished move stays here for a day so that an outcome is still readable by
   * somebody who went away while it ran. Read `live`, not the row's absence.
   *
   * An API key issued against a workspace sees the moves of computers in that
   * workspace only.
   */
  async list(opts: CallOptions = {}): Promise<Move[]> {
    const data = await this.#t.json('GET', P.MOVES, { signal: opts.signal });
    return expectMoves(data, 'GET', P.MOVES).map(toMove);
  }
}

export class Sizes {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /**
   * The named sizes a computer can be launched at.
   *
   * These are the shapes the platform keeps pre-booted, so a create naming one
   * is typically answered in about a second where a custom shape boots cold.
   */
  async list(opts: CallOptions = {}): Promise<Size[]> {
    const data = await this.#t.jsonArray('GET', P.SIZES, { signal: opts.signal });
    return data.map((row, i) => listRow(row, i, 'size', toSize));
  }
}

/**
 * Instantaneous account-wide quota, who the credential is, and whether the
 * account is scheduled to be closed. Historical metering is on {@link Usage}.
 */
export class Account {
  #t: Transport;

  /** The account's audit log: who did what on the account. Owners only. */
  readonly auditLog: AuditLog;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
    this.auditLog = new AuditLog(transport);
  }

  /**
   * Read current plan ceilings and observed consumption. Check each
   * `complete` group before using its remaining headroom; unknowns stay null.
   * This advisory observation reserves nothing and can become stale immediately.
   */
  async read(opts: CallOptions = {}): Promise<AccountQuota> {
    return toAccountQuota(await this.#t.json('GET', P.ACCOUNT, { signal: opts.signal }));
  }

  /**
   * Who this client's credential is: the person it was issued to, the account
   * and role it acts with (the role as it is now), the workspace it is
   * confined to, and the key itself — whether it can manage keys included.
   *
   * Needs no permission and any role, and a suspended account can ask it:
   * `account.status` is how such a caller finds out why nothing else works.
   */
  async whoami(opts: CallOptions = {}): Promise<Whoami> {
    const data = await this.#t.json('GET', P.WHOAMI, { signal: opts.signal });
    return toWhoami(data, 'GET', P.WHOAMI);
  }

  /**
   * Whether an owner has asked for the account to be closed, and when it will
   * be deleted. `status` is `none` when it is not being closed.
   *
   * A closure is asked for in the dashboard, by an owner who signs in and
   * proves who they are again. THERE IS NO CALL THAT ASKS FOR ONE, on purpose:
   * an API key cannot start the deletion of an account. From the request the
   * account has seven days, in which it works as usual except that nothing new
   * can be bought for it, and any owner can cancel
   * ({@link Account.cancelClosure}). At `purgeAt` everything in the account is
   * deleted.
   *
   * OWNERS ONLY, WITH AN ACCOUNT-WIDE CREDENTIAL. A member or viewer is
   * refused with {@link PermissionDeniedError}, and so is a key confined to a
   * workspace or to computers, even an owner's. Where closing an account from
   * the dashboard is not offered, this is a {@link NotFoundError} whose `code`
   * is `ACCOUNT_CLOSURE_DISABLED`: no closure can be scheduled there.
   */
  async closure(opts: CallOptions = {}): Promise<AccountClosure> {
    const data = await this.#t.json('GET', P.ACCOUNT_CLOSURE, { signal: opts.signal });
    return toAccountClosure(data, 'GET', P.ACCOUNT_CLOSURE);
  }

  /**
   * Cancel a scheduled closure, so the account is kept. Nothing in the
   * account was deleted, and nothing is. Every owner is emailed that it was
   * cancelled, and by whom, and the cancellation is recorded on the audit log.
   *
   * `renewal` in the answer says what became of the subscription's renewal:
   * `restored` when the closure request had stopped it and it is back on,
   * `pending` while it is being turned back on, `ended` when the subscription
   * ended in the meantime (choose a plan to continue), `unchanged` when the
   * request had not changed it.
   *
   * Owners only, with an account-wide credential, as {@link Account.closure}
   * is. The refusals, told apart by the error's `code`:
   * - {@link NotFoundError} `ACCOUNT_CLOSURE_NOT_REQUESTED`: the account is
   *   not scheduled to be closed, so there is nothing to cancel.
   * - {@link NotFoundError} `ACCOUNT_CLOSURE_DISABLED`: closing an account
   *   from the dashboard is not offered here.
   * - {@link ConflictError} `ACCOUNT_CLOSURE_IN_PROGRESS`: the deletion has
   *   started and can no longer be cancelled. Waiting does not change that.
   * - {@link UnavailableError} (503): the cancellation could not be recorded,
   *   so nothing was changed and the closure is still scheduled. Send it again.
   *
   * It is not retried for you. After any other failure, read
   * {@link Account.closure} before deciding the account is kept.
   */
  async cancelClosure(opts: CallOptions = {}): Promise<AccountClosureCancelled> {
    const data = await this.#t.json('POST', P.ACCOUNT_CLOSURE_CANCEL, { signal: opts.signal });
    return toAccountClosureCancelled(data, 'POST', P.ACCOUNT_CLOSURE_CANCEL);
  }

  /**
   * The account's policy switches: restrictions an owner turns on for
   * everyone on the account, every API key and every connected app
   * (`disableAgent`, `disableSnapshotSchedules`, `requireMfa`). Any role can
   * read them, so a member whose call was refused can see why.
   *
   * A switch in `lockedByOperator` was set by Mandala, and only Mandala
   * support can turn it off. `pending` names a switch not yet in force on
   * every host, with how many have not confirmed it.
   */
  async policy(opts: CallOptions = {}): Promise<AccountPolicy> {
    const data = await this.#t.json('GET', P.ACCOUNT_POLICY, { signal: opts.signal });
    return toAccountPolicy(data, 'GET', P.ACCOUNT_POLICY);
  }

  /**
   * Turn policy switches on or off, and answer the policy as it now stands.
   * Send only the switches you are changing; one you leave out is left as it
   * is. An unknown switch, a value that is not `true` or `false`, or an update
   * that sets nothing is a `ValidationError` before anything is sent.
   *
   * Owners only, with an account-wide credential. The refusals, all
   * {@link PermissionDeniedError} (403):
   * - `code` `POLICY_LOCKED`: the request turns off a switch Mandala set
   *   (`lockedByOperator`). Nothing in it was applied.
   * - `code` `MFA_NOT_ENROLLED`: turning `requireMfa` on needs two-factor
   *   authentication set up for the person making the change first. Nothing
   *   was applied.
   * - no `code`: a member or viewer, or a key limited to a workspace or to
   *   some computers, even an owner's.
   *
   * An {@link UnavailableError} (503) means the change could not be recorded
   * on the audit trail, so nothing in it was applied; send it again. It is
   * not retried for you.
   *
   * Turning `disableAgent` on stops a run already going at its next model
   * call. Turning `disableSnapshotSchedules` on (or off) is in force on a host
   * once that host confirms it: until every host running one of the account's
   * computers has, the answer's `pending` counts the ones that have not. Read
   * {@link Account.policy} again to see it clear. Every switch that moved is
   * on the audit log as a `policy.changed` entry.
   *
   * Turning `requireMfa` on while anyone on the account has no two-factor
   * authentication also reissues the desktop credentials (`vnc.token` and
   * `vnc.viewToken`) of every computer on the account: saved desktop and
   * terminal URLs and every `vnc.embedUrl` you have published stop working at
   * once, and open desktops and terminals close as each computer is reissued.
   * Read each computer again (`refresh()` or `computers.get(id)`) for fresh
   * ones. The same happens later if somebody on the account turns their
   * two-factor authentication off or has it removed. Nothing is reissued when
   * everyone already has it.
   */
  async updatePolicy(
    args: P.AccountPolicyUpdateArgs,
    opts: CallOptions = {},
  ): Promise<AccountPolicy> {
    const body = P.accountPolicyBody(args);
    const data = await this.#t.json('PATCH', P.ACCOUNT_POLICY, { body, signal: opts.signal });
    return toAccountPolicy(data, 'PATCH', P.ACCOUNT_POLICY);
  }
}

/** One page of the audit log: filters, paging, and a signal to cancel the read. */
export type AuditLogListOptions = P.AuditLogListArgs & CallOptions;

/** One export of the audit log: filters, the format, and a signal to cancel the read. */
export type AuditLogExportOptions = P.AuditLogExportArgs & CallOptions;

/**
 * The account's audit log: sign-ins, a member's password and two-factor
 * changes, members, API keys and OAuth apps, SSH keys, desktop credentials
 * reissued after a leak, secrets, workspaces, webhooks, public URLs, computer
 * lifecycle, snapshots, schedules, plan changes, account policy changes, an
 * account closure being requested, cancelled or started, artifacts and retained
 * results the platform removed early from a full store (`result.evicted`), what
 * else the platform did on its own, such as suspending or stopping a computer
 * over its plan or out of credit, and the actions Mandala staff take on the
 * account, newest first, kept for {@link AuditLogPage.retentionDays} days.
 *
 * An entry the platform wrote on its own names no person: its actor's `type`
 * is `system` and its `email` is `null`.
 *
 * OWNERS ONLY, WITH AN ACCOUNT-WIDE CREDENTIAL. A member or viewer is refused
 * with {@link PermissionDeniedError}, and so is a key confined to a workspace
 * or to computers, even an owner's. While the log cannot be read the platform
 * answers 503 rather than an empty page.
 *
 * Entries never hold content: what a computer was asked to do interactively
 * (input, exec, windows, clipboard, files) is in its activity history, not here.
 */
export class AuditLog {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /**
   * One page of entries, newest first.
   *
   * Filter by `from`/`to`, `actor` (a user id, email, key id or `op_…` label),
   * `action` (exact, or a prefix ending in `.*` such as `computer.*`) and
   * `target`. Pass the page's `nextCursor` back as `cursor`, WITH THE SAME
   * FILTERS, for the next, older page; it is `null` on the last.
   *
   * READ {@link AuditLogPage.complete} BEFORE RELYING ON AN ABSENCE: when the
   * platform knows entries are missing in the window, it is `false` and
   * {@link AuditLogPage.gaps} says when.
   *
   * ```ts
   * let cursor: string | undefined;
   * do {
   *   const page = await client.account.auditLog.list({ action: 'computer.*', cursor });
   *   for (const e of page.entries) console.log(e.time, e.actor.email ?? e.actor.id, e.action, e.target);
   *   cursor = page.nextCursor ?? undefined;
   * } while (cursor);
   * ```
   *
   * The arguments are checked before anything is sent: `limit` is 1 to 200
   * (the platform's default is 50), and the filters are 1 to 254 printable
   * characters.
   */
  async list(opts: AuditLogListOptions = {}): Promise<AuditLogPage> {
    const { signal, ...args } = opts;
    const data = await this.#t.json('GET', P.ACCOUNT_AUDIT, {
      query: P.auditLogQuery(args),
      signal,
    });
    return toAuditLogPage(data, 'GET', P.ACCOUNT_AUDIT);
  }

  /**
   * The same entries as {@link list}, with the same filters, as CSV (the
   * default) or JSON Lines, up to 10,000 per call, newest first.
   *
   * When there are more, {@link AuditLogExport.nextCursor} is the `cursor`
   * for the next call, with the same filters. {@link AuditLogExport.complete}
   * is `false` when entries are known to be missing in the window; read the
   * gaps from {@link list}. CSV cells that would start a spreadsheet formula
   * arrive prefixed with an apostrophe. The export is itself recorded on the
   * log, as `audit_log.export`.
   */
  async export(opts: AuditLogExportOptions = {}): Promise<AuditLogExport> {
    const { signal, ...args } = opts;
    const query = P.auditLogQuery(args, true);
    let headers: Headers | undefined;
    const res = await this.#t.bytes('GET', P.ACCOUNT_AUDIT_EXPORT, { query, signal }, (h) => {
      headers = h;
    });
    const format = args.format ?? 'csv';
    const expected = format === 'jsonl' ? 'application/x-ndjson' : 'text/csv';
    if (res.contentType.split(';')[0]?.trim().toLowerCase() !== expected) {
      throw new MandalaError(
        `expected ${expected} from GET ${P.ACCOUNT_AUDIT_EXPORT}, got ${res.contentType}`,
      );
    }
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(res.bytes);
    } catch (cause) {
      throw new MandalaError(`expected UTF-8 text from GET ${P.ACCOUNT_AUDIT_EXPORT}`, { cause });
    }
    const next = headers?.get('x-next-cursor')?.trim();
    return {
      format,
      bytes: res.bytes,
      text,
      contentType: res.contentType,
      ...(res.filename === undefined ? {} : { filename: res.filename }),
      nextCursor: next ? next : null,
      // Only an explicit `true` is whole: a missing header is not evidence.
      complete: headers?.get('x-audit-complete')?.trim().toLowerCase() === 'true',
    };
  }
}

/**
 * The window to read usage over.
 *
 * Both bounds accept a `Date`, which is the shape to prefer: `toISOString()` is
 * UTC by construction, so the timestamp cannot arrive without a zone. A string
 * is taken too and checked before it is sent — see `usageQuery` in paths.
 */
export type UsageOptions = { from?: Date | string; to?: Date | string; signal?: AbortSignal };

/**
 * What this account has used.
 *
 * Its own collection because `GET /usage` is its own route, account-scoped like
 * `GET /moves` rather than hanging off a computer — which it could not: the
 * figures include computers that have since been deleted, and those are exactly
 * the ones an unexpected usage total belongs to.
 */
export class Usage {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /**
   * Running hours weighted by cores and memory, the storage held, and the
   * per-computer breakdown behind the totals.
   *
   * Use this to monitor resource use. On a subscription these measurements add
   * no usage charge; AI-credit usage is separate. On pay as you go they are what
   * compute and disk are priced from, and `credits.read()` is the record of
   * what was charged.
   *
   * With no arguments the window is the account's current billing period so
   * far, capped at its most recent 62 days: a longer period (an annual plan, a
   * long trial) is measured over only its last 62 days. `period` still
   * describes the whole billing period, so compare `from` with `period.start`
   * before treating the totals as the whole period's. Name both `from` and `to`
   * for a window that has closed.
   *
   * Check {@link UsageReport.degraded} and {@link UsageReport.unmetered} on the
   * way out. Each figure is a sum across the fleet, so a hypervisor that did not
   * answer leaves a total that is quietly short rather than an obviously missing
   * row, and those two flags are the only thing that says so.
   *
   * macOS computers are not in these figures: their hours, disk and snapshots
   * are left out of every total and of `usage.computers`, and neither flag is
   * set for it. Where a Mac is charged for on pay as you go, it is by the UTC
   * day, as a `compute` entry in `credits.read()`.
   */
  async read(opts: UsageOptions = {}): Promise<UsageReport> {
    const data = await this.#t.json('GET', P.USAGE, {
      query: P.usageQuery(opts.from, opts.to),
      signal: opts.signal,
    });
    if (!P.isRecord(data)) throw new MandalaError(`expected a usage report from GET ${P.USAGE}`);
    return toUsageReport(data);
  }
}

/** Which page of the credit ledger to read, and a signal to cancel the read. */
export type CreditsOptions = P.CreditsArgs & CallOptions;

/**
 * The account's Mandala AI credits: what funds an agent run sent without a
 * model key of your own (see {@link Computer.agent}).
 *
 * Its own collection because `GET /credits` is its own route, account-wide like
 * `usage`. A workspace-scoped key is refused with {@link PermissionDeniedError}:
 * the ledger belongs to the whole account. Every role can read it, and so can
 * an account with no plan or a suspended one.
 */
export class Credits {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /**
   * The balance, the live lots, this plan period's grant, and one page of the
   * journal, newest first.
   *
   * Amounts are integer USD micros (1,000,000 = $1), markup included. Pass the
   * page's {@link CreditReport.nextBefore} as `before` for older entries; the
   * balances and lots are current on every page, not pinned to the first. A
   * read never issues or expires credits. After a plan renews, the last
   * period's allowance has expired and the new one is issued once the renewal
   * invoice is paid, usually about an hour later: until then
   * `grant.grantedMicros` is 0. `before` and `limit` (1 to 100, default 50) are
   * checked before anything is sent.
   */
  async read(opts: CreditsOptions = {}): Promise<CreditReport> {
    const { signal, ...page } = opts;
    const data = await this.#t.json('GET', P.CREDITS, {
      query: P.creditsQuery(page),
      signal,
    });
    return toCreditReport(data, 'GET', P.CREDITS);
  }
}

/**
 * The account's webhook subscriptions: the other transport for events.
 *
 * The socket on a computer is for a caller that is attached to it and waiting.
 * This is for one that is not — CI, a queue worker, anything that wants to be
 * WOKEN rather than to wait. Each delivery is one `POST` per event to the URL
 * you name, whose body is the event object exactly as the socket would frame
 * it, signed with Standard Webhooks v1; `verify` from this package checks one.
 *
 * Its own collection because `GET /webhooks` is its own route, account-scoped
 * like `moves` and `usage`: a subscription receives events from many
 * computers, including ones that do not exist yet, so there is no computer for
 * it to hang off.
 *
 * `file.changed` never arrives here. It exists only because a socket nominated
 * a tree, and a subscription has nothing to nominate against.
 *
 * macOS computers send no webhook events at all: a subscription that names one
 * is accepted and receives nothing for it, so poll the computer instead. Windows
 * computers never send `window.*`, `clipboard.changed`, `computer.ready` or
 * `process.exited`; they do send the other `computer.*` types.
 */
export class Webhooks {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /**
   * Every subscription on the account, oldest first, with its health — and
   * never a secret.
   *
   * An API key issued against a workspace sees the subscriptions confined to
   * that workspace only.
   */
  async list(opts: CallOptions = {}): Promise<Webhook[]> {
    const data = await this.#t.jsonArray('GET', P.WEBHOOKS, { signal: opts.signal });
    return data.map((row, i) => listRow(row, i, 'webhook', toWebhook));
  }

  /**
   * Subscribe an HTTPS endpoint to this account's events.
   *
   * The answer carries the signing `secret` ONCE. Store it before doing
   * anything else; it is not readable again, and {@link rotate} is the only
   * way to get another.
   *
   * ```ts
   * const hook = await client.webhooks.create({
   *   url: 'https://ci.example.com/mandala',
   *   events: ['process.exited', 'computer.ready'],
   * });
   * await vault.put('mandala-webhook-secret', hook.secret);
   * ```
   *
   * A paid plan or pay as you go allows ten subscriptions per account; the
   * eleventh is a `ConflictError` naming the cap, and a trial or an account
   * with no plan gets a `PlanLimitError`. Acknowledge each delivery with a 2xx
   * before doing the work: an attempt is cut at ten seconds, and anything but a
   * 2xx is tried again — eight attempts (seven retries) over about fourteen
   * hours — before the delivery is `exhausted`, visible in {@link deliveries}.
   * While the account is active nothing is dropped without a record, except
   * events reported from inside the computer (`source: 'guest'`), which reach
   * webhooks at a limited rate per computer and are not sent when their `data`
   * is over 16 KiB; both still reach the event stream. Events the platform
   * reads while the account is suspended are skipped for good, with no `gap`
   * standing in for them. An endpoint that keeps failing is disabled after a
   * day; `update({ enabled: true })` starts it again.
   *
   * Until the email address of the person making the call (or who made the
   * API key) is verified, this is a `PermissionDeniedError` whose message
   * begins `Verify your email before`, with no `reason`; it is not a role
   * refusal, and verifying the address is the fix.
   */
  async create(args: P.WebhookCreateArgs, opts: CallOptions = {}): Promise<WebhookCreated> {
    const data = await this.#t.json('POST', P.WEBHOOKS, {
      body: P.webhookCreateBody(args),
      signal: opts.signal,
    });
    if (!P.isRecord(data)) throw new MandalaError(`expected a webhook from POST ${P.WEBHOOKS}`);
    return toWebhookCreated(data, 'POST', P.WEBHOOKS);
  }

  /** One subscription, with its health. Never the secret. */
  async get(webhookId: string, opts: CallOptions = {}): Promise<Webhook> {
    const path = P.webhook(webhookId);
    const data = await this.#t.json('GET', path, { signal: opts.signal });
    if (!P.isRecord(data)) throw new MandalaError(`expected a webhook from GET ${path}`);
    return toWebhook(data);
  }

  /**
   * Change the endpoint, the description, the filters, or `enabled`. Fields
   * you omit are left as they are; an empty update is refused before it is
   * sent.
   *
   * A new `url` is checked exactly as on create. `enabled: true` clears a
   * `failing` disable and starts fresh; `enabled: false` stops deliveries and
   * records that you chose to. `events: []` or `computers: []` CLEARS that
   * filter — the empty list is the platform's spelling of "every one".
   *
   * Until the email address of the person making the call (or who made the
   * API key) is verified, a `url` other than the current one, or
   * `enabled: true` on a disabled subscription, is a `PermissionDeniedError`
   * whose message begins `Verify your email before`, with no `reason`, and
   * nothing changes. A change to the description or filters only,
   * `enabled: false`, or the same `url` again is not refused.
   */
  async update(
    webhookId: string,
    args: P.WebhookUpdateArgs,
    opts: CallOptions = {},
  ): Promise<Webhook> {
    const path = P.webhook(webhookId);
    const data = await this.#t.json('PATCH', path, {
      body: P.webhookUpdateBody(args),
      signal: opts.signal,
    });
    if (!P.isRecord(data)) throw new MandalaError(`expected a webhook from PATCH ${path}`);
    return toWebhook(data);
  }

  /**
   * Remove the subscription and every delivery record it holds, pending ones
   * included. Nothing more is sent to the endpoint.
   */
  async delete(webhookId: string, opts: CallOptions = {}): Promise<void> {
    await this.#t.json('DELETE', P.webhook(webhookId), { signal: opts.signal });
  }

  /**
   * Mint a new secret, answered once like a create.
   *
   * The old one goes on being honoured for 24 hours: every delivery in that
   * window carries a signature under each secret on the one header, and
   * `verify` with either passes throughout — so switch the receiver over at
   * leisure, and never in a hurry. Rotating again inside the window replaces
   * the previous secret rather than keeping three.
   *
   * Until the email address of the person making the call (or who made the
   * API key) is verified, this is a `PermissionDeniedError` whose message
   * begins `Verify your email before`, with no `reason`, and the secret is
   * unchanged.
   */
  async rotate(webhookId: string, opts: CallOptions = {}): Promise<WebhookCreated> {
    const path = P.webhookAction(webhookId, 'rotate');
    const data = await this.#t.json('POST', path, { signal: opts.signal });
    if (!P.isRecord(data)) throw new MandalaError(`expected a webhook from POST ${path}`);
    return toWebhookCreated(data, 'POST', path);
  }

  /**
   * Queue one signed delivery of a synthetic `webhook.test` event through the
   * ordinary path, so it is signed, retried and recorded exactly as a real one.
   *
   * The answer is the delivery ACCEPTED, not finished: read what the endpoint
   * said back from {@link deliveries}, by the id returned here. A disabled
   * subscription is a `ConflictError`; enable it first.
   *
   * A test sent while the subscription's queue is full (10,000 deliveries not
   * yet finished) is still answered, but with a delivery already in state
   * `dropped` and a `lastError` that starts with `queue full`: it is never
   * sent, so check `state` before waiting on it.
   */
  async test(webhookId: string, opts: CallOptions = {}): Promise<WebhookDelivery> {
    const path = P.webhookAction(webhookId, 'test');
    const data = await this.#t.json('POST', path, { signal: opts.signal });
    if (!P.isRecord(data)) throw new MandalaError(`expected a delivery from POST ${path}`);
    return toWebhookDelivery(data);
  }

  /**
   * One page of deliveries to this subscription, newest first by when they were
   * queued, each with its state, its attempt count and the status or one-line
   * error of its newest attempt: the newest hundred, unless `limit` says fewer.
   *
   * This is where an `exhausted` delivery shows up — nothing is dropped
   * silently — and where a receiver that logged a `webhook-id` it refused can
   * find out what it was. Finished deliveries are kept until seven days after
   * they were queued, and at most the newest 200 in each finished state
   * (`delivered`, `exhausted`, `dropped`), so on a busy subscription one can
   * go within minutes; pending ones are kept until they finish. A delivery
   * exhausts about fourteen hours after it was queued, so on a busy
   * subscription it is far from the newest: ask for `state: 'exhausted'`, or
   * page back with `before`. A `before` id pruned since the page it came from
   * is refused with a 400 ({@link APIError}): start again from the newest
   * page.
   *
   * Events dropped while the queue is full are one `dropped` delivery per
   * stretch, for the first of them, whose `lastError` counts them:
   * `queue full: N events dropped` (plain `queue full` for one). Match on the
   * `queue full` prefix, and read the count from it rather than counting rows.
   *
   * The answer is a plain list. A page shorter than `limit` (100 when not
   * given) is the last one; otherwise pass the `id` of its last delivery as
   * `before` for the page after it.
   *
   * ```ts
   * let page = await client.webhooks.deliveries(id, { state: 'exhausted' });
   * while (page.length === 100) {
   *   page = await client.webhooks.deliveries(id, { state: 'exhausted', before: page.at(-1)!.id });
   * }
   * ```
   */
  async deliveries(
    webhookId: string,
    opts: P.WebhookDeliveriesArgs & CallOptions = {},
  ): Promise<WebhookDelivery[]> {
    const path = P.webhookAction(webhookId, 'deliveries');
    const { signal, ...args } = opts;
    const data = await this.#t.jsonArray('GET', path, {
      query: P.webhookDeliveriesQuery(args),
      signal,
    });
    return data.map((row, i) => listRow(row, i, 'webhook delivery', toWebhookDelivery));
  }
}

/**
 * A computer's public URLs, by the computer's id: the same four calls as
 * {@link Computer.publicUrls} and its siblings, for when you have the id and
 * no handle. They are answered by the control plane, not the computer's host,
 * so they work for a computer whose host is down, a lost one (whose labels you
 * may want back for a replacement) and, for the delete, one mid-move.
 *
 * ```ts
 * await client.publicUrls.delete('vm-0123456789ab', 'pu-0123456789abcdef');
 * ```
 */
export class PublicUrls {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /** The computer's public URLs, and whether they can answer. See {@link Computer.publicUrls}. */
  async list(computerId: string, opts: CallOptions = {}): Promise<PublicUrlList> {
    const path = P.publicUrls(computerId);
    const data = await this.#t.json('GET', path, { signal: opts.signal });
    if (!P.isRecord(data)) throw new MandalaError(`expected a public URL list from GET ${path}`);
    return toPublicUrlList(data);
  }

  /** Serve a port inside the computer. See {@link Computer.createPublicUrl}. */
  async create(
    computerId: string,
    args: P.PublicUrlCreateArgs,
    opts: CallOptions = {},
  ): Promise<PublicUrl> {
    const path = P.publicUrls(computerId);
    const data = await this.#t.json('POST', path, {
      body: P.publicUrlCreateBody(args),
      signal: opts.signal,
    });
    if (!P.isRecord(data)) throw new MandalaError(`expected a public URL from POST ${path}`);
    return toPublicUrl(data);
  }

  /** Change one's port or access. See {@link Computer.updatePublicUrl}. */
  async update(
    computerId: string,
    urlId: string,
    args: P.PublicUrlUpdateArgs,
    opts: CallOptions = {},
  ): Promise<PublicUrl> {
    const path = P.publicUrl(computerId, urlId);
    const data = await this.#t.json('PATCH', path, {
      body: P.publicUrlUpdateBody(args),
      signal: opts.signal,
    });
    if (!P.isRecord(data)) throw new MandalaError(`expected a public URL from PATCH ${path}`);
    return toPublicUrl(data);
  }

  /**
   * Remove one. Its label stays with this account: no other account can ever
   * take it, and this account may use it again unless the platform has blocked
   * it. See {@link Computer.deletePublicUrl}.
   */
  async delete(computerId: string, urlId: string, opts: CallOptions = {}): Promise<void> {
    await this.#t.json('DELETE', P.publicUrl(computerId, urlId), { signal: opts.signal });
  }
}

/**
 * A computer's credential gateway bindings, by the computer's id: the same
 * three calls as {@link Computer.credentialGatewayBindings} and its siblings,
 * for when you have the id and no handle. Answered by the control plane, so
 * they work while the computer's host is down.
 *
 * ```ts
 * await client.credentialGateway.delete('vm-0123456789ab', 'cgw-0123456789abcdef01234567');
 * ```
 */
export class CredentialGateway {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /** The computer's bindings, oldest first. See {@link Computer.credentialGatewayBindings}. */
  async list(computerId: string, opts: CallOptions = {}): Promise<CredentialGatewayBinding[]> {
    const data = await this.#t.json('GET', P.credentialGateway(computerId), {
      signal: opts.signal,
    });
    return toCredentialGatewayBindings(data);
  }

  /** Bind a secret to an upstream API. See {@link Computer.createCredentialGatewayBinding}. */
  async create(
    computerId: string,
    args: P.CredentialGatewayBindingArgs,
    opts: CallOptions = {},
  ): Promise<CredentialGatewayBinding> {
    const data = await this.#t.json('POST', P.credentialGateway(computerId), {
      body: P.credentialGatewayBody(args),
      signal: opts.signal,
    });
    return toCredentialGatewayBinding(data);
  }

  /** Revoke one. See {@link Computer.deleteCredentialGatewayBinding}. */
  async delete(computerId: string, bindingId: string, opts: CallOptions = {}): Promise<void> {
    await this.#t.json('DELETE', P.credentialGatewayBinding(computerId, bindingId), {
      signal: opts.signal,
    });
  }
}

/**
 * The caller's SSH public keys.
 *
 * Keys belong to the person the credential belongs to, not to a computer, and
 * {@link list} shows all of them whichever account the credential acts on. A
 * key added here, with an API key or a connected app, is bound to the account
 * that credential acts on and to the credential itself: it opens the
 * computers of that account only, on each where SSH is switched on
 * ({@link Computer.setSshAccess}), and it is removed when the credential is
 * revoked. A key added from the dashboard instead opens every computer the
 * person can reach, on every account where they are an owner or member. Each
 * listed key's {@link SshKey.reach} says which of those it is, from the account
 * this credential acts on. A key is registered once across the platform, so
 * registering one somebody else holds, or one you already hold on any account,
 * is a `ConflictError`, as is a person's key past the per-person limit. With an
 * account-wide key, this client removes only keys whose reach is
 * `this_account` (any other key is a `NotFoundError` to {@link remove}, and is
 * removed from the dashboard). A key confined to a workspace can neither add
 * nor remove keys ({@link PermissionDeniedError}).
 */
export class SshKeys {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /** Every key registered to the caller. */
  async list(opts: CallOptions = {}): Promise<SshKey[]> {
    const data = await this.#t.jsonArray('GET', P.SSH_KEYS, { signal: opts.signal });
    return data.map((row, i) => listRow(row, i, 'SSH key', toSshKey));
  }

  /**
   * A challenge to sign with the private half of a key you are about to
   * {@link add}, so that it is registered as `proven` ({@link SshKey.possession}).
   *
   * ```ts
   * const c = await client.sshKeys.challenge();
   * // printf '%s' "$CHALLENGE" | ssh-keygen -Y sign -n "$NAMESPACE" -f ~/.ssh/id_ed25519
   * const key = await client.sshKeys.add({ publicKey, challenge: c.challenge, signature });
   * ```
   *
   * Sign it with `signCommand`, replacing the key file with yours, or with
   * `ssh-keygen -Y sign -n <namespace>` over exactly the challenge text. A
   * challenge is yours alone, works once, and expires at `expiresAt`; asking for
   * more than eight at once drops the oldest. Refused where adding a key is, with
   * a {@link PermissionDeniedError}: an API key confined to a workspace, one
   * that expires, one limited to computers, or a holder who has not verified
   * their email address.
   */
  async challenge(opts: CallOptions = {}): Promise<SshKeyChallenge> {
    const path = P.SSH_KEY_CHALLENGE;
    const data = await this.#t.json('POST', path, { signal: opts.signal });
    return toSshKeyChallenge(data, `POST ${path}`);
  }

  /**
   * Register one public key, bound to the account this client's credential
   * acts on and removed when that credential is revoked.
   *
   * ```ts
   * const key = await client.sshKeys.add({
   *   publicKey: await readFile(`${homedir()}/.ssh/id_ed25519.pub`, 'utf8'),
   * });
   * ```
   *
   * PROOF THAT THE KEY IS YOURS is optional: pass `challenge` (from
   * {@link challenge}) and the `signature` over it, both or neither. A key
   * added with one is `proven` and connects to computers named by id or by
   * name; one added without is `unproven` and connects by id only (see
   * {@link SshKey.possession}). With a valid signature, a key already
   * registered without one, to you or to anybody, is not a conflict: that
   * registration is removed and the key is registered to you. A signature that
   * does not verify, or a challenge not issued to you, used or expired, is a
   * `400` from the platform; the challenge is used up only when the key is
   * registered.
   *
   * Registering a key that is already registered is a `ConflictError`, unless
   * it was registered without a signature and this call carries a valid one. A
   * matching {@link SshKey.fingerprint} in {@link list} proves only that the
   * key is registered to you, not that this account accepts it: {@link list}
   * shows every key you hold, including one bound to another account's
   * credential, which this account's computers refuse. {@link SshKey.reach}
   * tells them apart: `another_account` is a key this account refuses. Adding
   * it again is a `ConflictError`, and this client cannot remove it, so to use
   * that key on every account remove it and add it again from the dashboard;
   * otherwise add a separate key here.
   */
  async add(args: P.SshKeyAddArgs, opts: CallOptions = {}): Promise<SshKey> {
    const data = await this.#t.json('POST', P.SSH_KEYS, {
      body: P.sshKeyBody(args),
      signal: opts.signal,
    });
    if (!P.isRecord(data)) throw new MandalaError(`expected an ssh key from POST ${P.SSH_KEYS}`);
    return toSshKey(data);
  }

  /**
   * Remove one key. Computers stop accepting it once they receive the new list.
   * Guest tokens end at once on every computer the key could log in to (their
   * next request is a 401), and no new one is issued there for ten minutes, so
   * programs on those computers that use a guest token stop working for that
   * long. See {@link Computer.guestTokenSetting}.
   * With an account-wide API key or connected app, which is what this client
   * uses, only a key whose {@link SshKey.reach} is `this_account` can be
   * removed. Any other key, `everywhere` (added from the dashboard, or through
   * the API before keys were bound to an account) or `another_account`, is a
   * `NotFoundError`, as for a key that does not exist. Remove it from the
   * dashboard. An API key confined to a workspace cannot remove any key: every
   * call is a {@link PermissionDeniedError}. Use an account-wide key or the
   * dashboard.
   */
  async remove(keyId: string, opts: CallOptions = {}): Promise<void> {
    await this.#t.json('DELETE', P.sshKey(keyId), { signal: opts.signal });
  }
}

/**
 * The account's secret store (platform OPL-4984): named values that computers
 * are bound to with {@link Computer.setSecrets}, and delivered into at start.
 *
 * VALUES ARE WRITE-ONLY. They go in with {@link create} and {@link replace}
 * and no route ever returns one — every answer here is the name, the scope and
 * the `revisionId`. Keep your own copy if you need it again.
 *
 * Scopes: omit `workspaceId` for the account-wide secrets, which a computer in
 * any workspace may be bound to, or name a workspace. An API key confined to a
 * workspace works in that workspace, and naming any other scope is a
 * {@link PermissionDeniedError}. Reads need the `member` role; writes need
 * `owner`.
 *
 * `revisionId` is optimistic concurrency. {@link replace} and {@link delete}
 * send back the revision a read answered, and a stale one is a
 * {@link ConflictError} with nothing changed: read again and decide. Neither is
 * retried by this SDK — a 503 answer to a write means it may or may not have
 * happened, so read the secret before sending it again.
 */
export class Secrets {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /**
   * The secrets in one scope, whether delivery is on here, and the store's
   * limits. Names, ids and revisions only.
   */
  async list(opts: P.SecretScopeArgs & CallOptions = {}): Promise<SecretList> {
    const data = await this.#t.json('GET', P.SECRETS, {
      query: P.secretScopeQuery(opts),
      signal: opts.signal,
    });
    return toSecretList(data, 'GET', P.SECRETS);
  }

  /**
   * Store a value under a name. The answer is the secret without its value.
   *
   * ```ts
   * const s = await client.secrets.create({ name: 'OPENAI_API_KEY', value: key });
   * // A first binding needs the computer stopped; start it to deliver.
   * await computer.stop();
   * await computer.setSecrets([{ secretId: s.id, env: 'OPENAI_API_KEY' }]);
   * await computer.start();
   * ```
   *
   * A name already taken in the scope is a {@link ConflictError}; replace that
   * secret instead. Two limits are answered 400 ({@link APIError}): how many the
   * account holds at once, and how many it holds counting deleted secrets
   * still kept — {@link list} reports both. A deleted secret nothing uses frees
   * its place at once; one a computer, credential gateway or egress proxy
   * still uses keeps counting until nothing uses it, so at the second limit
   * delete secrets you no longer need, or unbind deleted ones still in use.
   */
  async create(args: P.SecretCreateArgs, opts: CallOptions = {}): Promise<Secret> {
    const data = await this.#t.json('POST', P.SECRETS, {
      body: P.secretCreateBody(args),
      signal: opts.signal,
    });
    return toSecret(data, `the secret from POST ${P.SECRETS}`);
  }

  /** One secret's name, scope and current `revisionId`, without its value. */
  async get(secretId: string, opts: P.SecretScopeArgs & CallOptions = {}): Promise<Secret> {
    const path = P.secret(secretId);
    const data = await this.#t.json('GET', path, {
      query: P.secretScopeQuery(opts),
      signal: opts.signal,
    });
    return toSecret(data, `the secret from GET ${path}`);
  }

  /**
   * Replace the value, moving `revisionId`. Send the revision you read: if it
   * has moved since, the answer is a {@link ConflictError} and nothing changed.
   *
   * A computer bound to it gets the new value at its next start or restart.
   * A running Linux one bound as a FILE, and one bound as a variable on an
   * image that supports it (new shells and every `exec`), is also sent the
   * value live — asynchronously and on a best-effort basis, so the answer does
   * not say whether that landed; read {@link Computer.secretsPending} to find
   * out. A running macOS computer is never sent a replaced value, file or
   * variable: `stop()` it and `start()` it, because `restart()` of a Mac with
   * secrets bound is refused with a {@link ConflictError} (reason
   * `unsupported`).
   */
  async replace(
    secretId: string,
    args: P.SecretReplaceArgs,
    opts: CallOptions = {},
  ): Promise<Secret> {
    const path = P.secret(secretId);
    const data = await this.#t.json('PUT', path, {
      body: P.secretReplaceBody(args),
      signal: opts.signal,
    });
    return toSecret(data, `the secret from PUT ${path}`);
  }

  /**
   * Delete it. `revisionId` is REQUIRED, and a stale one is a
   * {@link ConflictError} with nothing deleted.
   *
   * Deleting does not recall a value already delivered, and is not refused
   * while computers are bound to it — but a computer still bound cannot be
   * given its secrets again: its next start is refused, and a restart stops it
   * (on macOS a restart with secrets bound is always refused). Remove the
   * binding with {@link Computer.setSecrets} first.
   *
   * That does not save memory: a suspended session or memory snapshot saved
   * while the secret was bound can never be resumed or restored after the
   * delete. To rotate without losing a suspended session, resume the computer,
   * bind the new secret and restart it before deleting. A computer whose egress
   * proxy signs in with the secret has every new connection refused until its
   * proxy is saved naming a secret that exists.
   */
  async delete(secretId: string, args: P.SecretDeleteArgs, opts: CallOptions = {}): Promise<void> {
    await this.#t.json('DELETE', P.secret(secretId), {
      query: P.secretDeleteQuery(args),
      signal: opts.signal,
    });
  }

  /**
   * Create `name` in the scope, or replace its value if it exists.
   *
   * The one call to reach for when the caller means "this name should hold
   * this value" and does not care which. It reads the scope, then creates or
   * replaces with the `revisionId` it read. Names are trimmed as the platform
   * trims them, and match the way it keeps them unique: ignoring ASCII case.
   *
   * ```ts
   * await client.secrets.set({ name: 'OPENAI_API_KEY', value: key });
   * ```
   *
   * If the name is created, or its revision moves, between the read and the
   * write — a {@link ConflictError} — it reads again and tries again, up to
   * three times, and then throws. So a concurrent writer
   * is overwritten, never silently lost track of. Any other failure is thrown
   * at once; in particular a 503, whose outcome is unknown, is never sent again.
   */
  async set(args: P.SecretCreateArgs, opts: CallOptions = {}): Promise<Secret> {
    // Everything checked before the first request, the read included, and the
    // name normalized the way the platform stores it, so a padded name finds
    // the secret it created last time.
    const name = P.secretCreateBody(args).name as string;
    const scope = args.workspaceId === undefined ? {} : { workspaceId: args.workspaceId };
    for (let attempt = 0; ; attempt++) {
      const { secrets } = await this.list({ ...scope, signal: opts.signal });
      const found = namedSecret(secrets, name);
      try {
        return found
          ? await this.replace(
              found.id,
              { value: args.value, revisionId: found.revisionId, ...scope },
              opts,
            )
          : await this.create({ name, value: args.value, ...scope }, opts);
      } catch (err) {
        if (!(err instanceof ConflictError) || attempt >= SECRET_SET_RETRIES) throw err;
      }
    }
  }
}

/** How many times {@link Secrets.set} reads again after a conflict. */
const SECRET_SET_RETRIES = 3;

/**
 * The secret called `name` in a listing of one scope, or `undefined`.
 *
 * Ignoring ASCII case and nothing else, because that is how the platform keeps
 * names unique in a scope: `openai_api_key` is taken when `OPENAI_API_KEY` is.
 */
function namedSecret(secrets: readonly Secret[], name: string): Secret | undefined {
  const fold = (text: string) => text.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const wanted = fold(name);
  return secrets.find((s) => fold(s.name) === wanted);
}

/**
 * The API keys of the person this key belongs to (platform OPL-5053).
 *
 * EVERY CALL HERE NEEDS THE KEY TO BE ALLOWED TO MANAGE KEYS. That is off for
 * every key until its holder turns it on from a signed-in dashboard session
 * (Settings → Credentials → API keys → the key's menu → Allow managing keys),
 * and nothing a key can call turns it on — without it each method is a
 * {@link PermissionDeniedError} whose message says so. A key minted here never
 * has the permission, so a leaked key that manages keys cannot pass the
 * permission on. The plain keys it minted DO keep working after it is revoked:
 * see {@link ApiKeys.revoke}.
 *
 * Reach: the holder's own keys on the account this key acts on — never
 * another person's, which answer like an id that does not exist. A key
 * confined to a workspace sees, mints and revokes only keys confined to that
 * same workspace. Listing needs the viewer role; minting and revoking need
 * member.
 */
export class ApiKeys {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /** The keys this key may reach, newest first. Never a raw key. */
  async list(opts: CallOptions = {}): Promise<ApiKey[]> {
    const data = await this.#t.jsonArray('GET', P.API_KEYS, { signal: opts.signal });
    return data.map((row, i) => toApiKey(row, `API key ${i}`));
  }

  /**
   * Mint a key. The answer carries it ONCE, as {@link ApiKeyCreated.key}:
   * store it before doing anything else.
   *
   * ```ts
   * const ci = await client.apiKeys.create({ name: 'ci' });
   * await vault.put('mandala-ci', ci.key);
   * ```
   *
   * Not retried on a 503: a mint that may already have happened is a key
   * nobody holds, so list and revoke rather than send it again. An account
   * holds at most 1000 keys, and the one past that is a 400.
   *
   * A mint asking for an expiry or a computer limit is held to its answer: one
   * that does not carry them is revoked and thrown, the key never returned.
   * So that a cancellation cannot strand such a key, `signal` is honoured only
   * until the mint is sent; the request then runs to a deadline of its own
   * (60 seconds, whatever the client's `timeoutMs`), and the revoke, if one is
   * needed, to another.
   */
  async create(args: P.ApiKeyCreateArgs = {}, opts: CallOptions = {}): Promise<ApiKeyCreated> {
    const body = P.apiKeyCreateBody(args);
    const limited =
      body.expires_at !== undefined ||
      body.expires_in_hours !== undefined ||
      body.computer_ids !== undefined;
    opts.signal?.throwIfAborted();
    const timing = P.exchangeClock();
    // A limited mint runs to a finite deadline of its own, not the caller's
    // signal, so neither a cancellation nor a client with no timeout can leave
    // it hanging or its answer unread.
    const deadline = limited ? new AbortController() : undefined;
    const timer = deadline
      ? setTimeout(() => deadline.abort(new Error('deadline')), KEY_MINT_TIMEOUT_MS)
      : undefined;
    let data: unknown;
    try {
      data = await this.#t.json(
        'POST',
        P.API_KEYS,
        // A limited mint's deadline is its own timer's alone: the client's
        // timeout could cut it off before its answer is checked.
        { body, signal: deadline ? deadline.signal : opts.signal, noTimeout: limited },
        (_, headers) => timing.headers(headers),
      );
    } catch (err) {
      if (deadline?.signal.aborted) {
        throw new MandalaError(
          `POST ${P.API_KEYS} did not answer within ${KEY_MINT_TIMEOUT_MS / 1000}s; a key may have ` +
            'been minted: list your keys and revoke any you do not hold',
        );
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
    const clock = timing.finish();
    // Read before the decode, so an answer that cannot be decoded can still
    // be revoked by it when it was meant to be limited.
    const id = P.isRecord(data) && typeof data.id === 'string' ? data.id : '';
    const secret = P.isRecord(data) && typeof data.raw === 'string' ? data.raw : '';
    let created: ApiKeyCreated;
    try {
      created = toApiKeyCreated(data, 'POST', P.API_KEYS);
    } catch (err) {
      if (!limited || !id || id !== id.trim()) throw err;
      return this.#refuseUnlimited(
        id,
        `the platform's answer for the new key ${id} could not be read (${scrub(
          err instanceof Error ? err.message : String(err),
          secret,
        )}), so the requested limits cannot be confirmed`,
      );
    }
    const missed = unappliedKeyLimits(created, body, clock);
    if (!missed.length) return created;
    return this.#refuseUnlimited(
      created.id,
      `the platform did not apply the requested ${missed.join(' and ')} to the new key ${created.id}`,
    );
  }

  /**
   * A platform that does not know a limit ignores it and mints a key without
   * it: one that never expires, or that reaches every computer. Such a key is
   * not handed back; it is revoked, best effort, and never shown.
   */
  async #refuseUnlimited(id: string, why: string): Promise<never> {
    let revoked = false;
    let revokeError = '';
    try {
      // Not the caller's signal: a cancellation after the mint must not leave
      // the unlimited key alive. Bounded on its own instead.
      // Its own deadline, not the client's timeout, which may be shorter.
      await this.#t.json('DELETE', P.apiKey(id), {
        signal: AbortSignal.timeout(KEY_ROLLBACK_TIMEOUT_MS),
        noTimeout: true,
      });
      revoked = true;
    } catch (err) {
      revokeError = err instanceof Error ? err.message : String(err);
    }
    throw new MandalaError(
      `${why}; ` +
        (revoked
          ? 'it was revoked, and the key is not returned'
          : `revoking it failed (${revokeError}); the key is not returned: revoke ${id} yourself`),
    );
  }

  /**
   * Revoke one key. It is refused from its next request. A key may revoke
   * itself, and the call that does so is the last one it makes. An id out of
   * this key's reach is a {@link NotFoundError}, the same as one that does not
   * exist.
   *
   * No other API key is revoked. The plain keys it minted keep working after
   * it is revoked: find them by {@link ApiKey.mintedByKeyId} and revoke them
   * too (the dashboard can revoke a key's children in one step).
   *
   * Webhook subscriptions made through the key keep sending, so that rotating
   * a key does not end the integrations it set up. The answer lists them in
   * `webhooks`, so you can decide what to do with each: disable or delete the
   * ones you no longer want. Empty from a platform that does not list them.
   *
   * Public URLs made through the key, or that it last made public or moved to
   * another port, stay as they are for the same reason, and are listed in
   * `publicUrls`: one that is `public` is still open to anyone with the link, so
   * make private or delete the ones you no longer want. Empty from a platform
   * that does not list them.
   *
   * Three things do stop, and the answer lists none of them:
   *
   * - Agent schedules that act as the key (it created them, or was the last to
   *   change them) are paused, with `pausedReason` `'credential'`. Resume each
   *   with `agentSchedules.resume()` from a client using another key, which it
   *   then acts as. To rotate a key without pausing them, call
   *   `agentSchedules.update()` on each with the new key before revoking the old
   *   one. Read the schedules just before (`agentSchedules.list()`): the update
   *   writes the value you send over any newer edit. A schedule that was already
   *   paused keeps its own reason.
   * - Guest tokens end at once on every computer the key could reach, and none
   *   is issued there for ten minutes. For a key that had already expired, both
   *   count from its expiry: revoking it later does not end the tokens issued
   *   since.
   * - SSH keys added through the key are removed.
   */
  async revoke(keyId: string, opts: CallOptions = {}): Promise<ApiKeyRevoked> {
    const data = await this.#t.json('DELETE', P.apiKey(keyId), { signal: opts.signal });
    return toApiKeyRevoked(data, keyId);
  }
}

/** A message with a key's secret taken out, should one ever be quoted in it. */
const scrub = (message: string, secret: string): string =>
  secret ? message.split(secret).join('[key]') : message;

/** How long a limited mint may take, whatever the client's own timeout. */
const KEY_MINT_TIMEOUT_MS = 60_000;

/** How long the revoke of a key minted without its limits may take. */
const KEY_ROLLBACK_TIMEOUT_MS = 15_000;

/**
 * The limits a mint asked for that its answer does not carry: an expiry that
 * is missing or later than asked, a computer limit that is missing, empty, or
 * names a computer that was not asked for.
 */
function unappliedKeyLimits(
  key: ApiKey,
  body: Record<string, unknown>,
  clock: P.ExchangeClock,
): string[] {
  const missed: string[] = [];
  let latest: number | undefined;
  if (typeof body.expires_at === 'string') latest = Date.parse(body.expires_at);
  if (typeof body.expires_in_hours === 'number') {
    // An expiry earlier than asked is no wider a key, so only the upper
    // bound of the window holds.
    latest = P.relativeBounds(body.expires_in_hours * 3_600_000, clock)[1];
  }
  if (latest !== undefined) {
    const got = key.expiresAt === null ? Number.NaN : Date.parse(key.expiresAt);
    if (!(got <= latest)) missed.push('expiry');
  }
  if (Array.isArray(body.computer_ids)) {
    const asked = new Set(body.computer_ids as string[]);
    const got = key.computerIds;
    if (!got?.length || !got.every((id) => asked.has(id))) missed.push('computer limit');
  }
  return missed;
}

/**
 * The account's workspaces (platform OPL-5057). A workspace partitions the
 * account's computers; a key confined to one reaches that workspace's
 * computers only.
 *
 * {@link Workspaces.create}, {@link Workspaces.rename} and
 * {@link Workspaces.delete} (platform OPL-5473) need an owner's ACCOUNT-WIDE
 * key: any key confined to a workspace is refused them with a
 * {@link PermissionDeniedError}, and so is a member or viewer.
 */
export class Workspaces {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /**
   * The account's workspaces, oldest first. A key confined to a workspace
   * lists that one workspace and no other; an account-wide key sees them all.
   */
  async list(opts: CallOptions = {}): Promise<Workspace[]> {
    const data = await this.#t.jsonArray('GET', P.WORKSPACES, { signal: opts.signal });
    return data.map((row, i) => toWorkspace(row, `workspace ${i}`));
  }

  /**
   * One workspace. An id this key cannot see is a {@link NotFoundError}, the
   * same as one that does not exist: another account's, and for a key confined
   * to a workspace, any workspace but its own. So is the id of a deleted
   * workspace a computer may still name.
   */
  async get(workspaceId: string, opts: CallOptions = {}): Promise<Workspace> {
    const path = P.workspace(workspaceId);
    return toWorkspace(
      await this.#t.json('GET', path, { signal: opts.signal }),
      `the workspace from GET ${path}`,
    );
  }

  /**
   * The account's accepted members, oldest member first, with their account
   * role in every workspace. Invitations not yet accepted are left out.
   * Members waiting for a plan seat remain listed with `seatSuspended: true`;
   * the separate `suspended` flag is a global sign-in restriction. An older
   * server may omit the seat state, leaving `seatSuspended` undefined.
   *
   * A key confined to a workspace is refused with a
   * {@link PermissionDeniedError}, because the list is the whole account's:
   * use an account-wide key.
   */
  async members(workspaceId: string, opts: CallOptions = {}): Promise<WorkspaceMember[]> {
    const data = await this.#t.jsonArray('GET', P.workspaceMembers(workspaceId), {
      signal: opts.signal,
    });
    return data.map((row, i) => toWorkspaceMember(row, `workspace member ${i}`));
  }

  /**
   * Make a workspace. The platform trims the name, which must be 1 to 40
   * characters and one the account does not already use; an account holds at
   * most 500. Each of those is an {@link APIError} with status 400.
   *
   * ```ts
   * const ws = await client.workspaces.create({ name: 'customer-acme' });
   * ```
   *
   * Not retried: a create whose answer was lost may have happened, so list
   * before sending it again.
   */
  async create(args: { name: string }, opts: CallOptions = {}): Promise<Workspace> {
    if (!P.isRecord(args)) {
      throw new ValidationError(`options must be an object (got ${typeof args})`);
    }
    const data = await this.#t.json('POST', P.WORKSPACES, {
      body: P.workspaceNameBody(args.name),
      signal: opts.signal,
    });
    return toWorkspace(data, `the workspace from POST ${P.WORKSPACES}`);
  }

  /**
   * Rename a workspace. Its id does not change, so the keys confined to it
   * and the computers in it are untouched. The name follows the rules
   * {@link Workspaces.create} gives; an id this key cannot see is a
   * {@link NotFoundError}.
   */
  async rename(workspaceId: string, name: string, opts: CallOptions = {}): Promise<Workspace> {
    const path = P.workspace(workspaceId);
    const data = await this.#t.json('PATCH', path, {
      body: P.workspaceNameBody(name),
      signal: opts.signal,
    });
    return toWorkspace(data, `the workspace from PATCH ${path}`);
  }

  /**
   * Delete a workspace. Only an empty workspace can be deleted: one that still
   * holds computers or active secrets is refused with a {@link ConflictError}
   * (409) saying how many, and nothing is deleted or revoked. Move the computers
   * to another workspace with {@link Computer.moveToWorkspace} or delete them,
   * and explicitly delete the active secrets before retrying.
   * An active-secret refusal has `reason: 'unsupported'` and is not retried
   * automatically. Deleted secrets do not block workspace deletion. One that a
   * computer, credential gateway or egress proxy still uses keeps counting
   * toward the account's limit of 1000 secrets until nothing uses it; one
   * nothing uses frees its place when it is deleted. If the
   * platform cannot confirm the workspace is empty, the answer is an
   * `UnavailableError` (503), also with nothing deleted; try again shortly. On
   * success every API key confined to the workspace is REVOKED in the same
   * step, whoever holds it, and the answer says how many. Webhook subscriptions
   * confined to the workspace (those created with a key scoped to it) are
   * deleted in the same step, with every delivery record they hold; the answer
   * does not count them, and account-wide subscriptions are not affected. List
   * them first with {@link Webhooks.list} if you need to recreate them.
   */
  async delete(workspaceId: string, opts: CallOptions = {}): Promise<WorkspaceDeleted> {
    const path = P.workspace(workspaceId);
    return toWorkspaceDeleted(
      await this.#t.json('DELETE', path, { signal: opts.signal }),
      `the answer to DELETE ${path}`,
    );
  }
}

/**
 * The lifecycle operations started on this account, from the API or the
 * dashboard (platform OPL-5055).
 *
 * Every accepted create, clone, start, stop, suspend, restart, snapshot
 * restore, resize, move and delete records one and answers its id: as
 * {@link Computer.operationId}, {@link LifecycleAck.operationId},
 * {@link Move.operationId} or {@link DeleteResult.operationId}. A refused call records nothing, since its error is
 * its outcome, and calls made from the dashboard are recorded and listed too,
 * on the same terms, except a move. Operations are kept for a limited time,
 * after which a read is a {@link NotFoundError}.
 *
 * An API key confined to a workspace sees the operations of computers in that
 * workspace only; any other id answers {@link NotFoundError}, the same as one
 * that never existed.
 */
export class Operations {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /** One operation, brought up to date by the platform as it is read. */
  async get(operationId: string, opts: CallOptions = {}): Promise<Operation> {
    const path = P.operation(operationId);
    return toOperation(
      await this.#t.json('GET', path, { signal: opts.signal }),
      `the operation from GET ${path}`,
    );
  }

  /**
   * One page of operations, newest first. Pass the page's `nextCursor` back as
   * `cursor` for the next; it is `null` on the last page.
   *
   * ```ts
   * let cursor: string | undefined;
   * do {
   *   const page = await client.operations.list({ computerId: 'vm-1', cursor });
   *   for (const op of page.operations) console.log(op.kind, op.state);
   *   cursor = page.nextCursor ?? undefined;
   * } while (cursor);
   * ```
   */
  async list(args: P.OperationListArgs = {}, opts: CallOptions = {}): Promise<OperationPage> {
    const data = await this.#t.json('GET', P.OPERATIONS, {
      query: P.operationsQuery(args),
      signal: opts.signal,
    });
    return toOperationPage(data, 'GET', P.OPERATIONS);
  }

  /**
   * Poll an operation until it is final, and answer it.
   *
   * ```ts
   * const clone = await vm.clone('copy');
   * if (clone.operationId) await client.operations.wait(clone.operationId);
   * await clone.start();
   * ```
   *
   * Resolves on `succeeded`, and throws {@link OperationFailedError} on
   * `failed`, carrying the platform's `code` and sentence. For a create or
   * clone, code `lost` does not prove nothing was made: read the operation
   * again or list computers before creating another. `pending`, `running`, and
   * a state this client does not know yet while the operation is still live,
   * are polled through.
   *
   * `succeeded` IS NOT A BOOTED DESKTOP. It means the platform finished its
   * step: a create or a start that succeeded has a guest that was started, not
   * one that is ready. Follow with {@link Computer.waitForGuest} for that — the
   * two waits answer different questions and neither stands in for the other.
   *
   * Throws {@link TimeoutError} if it is still live when `timeoutMs` (default
   * 15 minutes, the length of a long clone) runs out; the operation is not
   * stopped by that, only the waiting is. A transient failure of a poll is
   * ridden out, as every wait in this SDK does; an id this credential cannot
   * see, or one that has expired, is a {@link NotFoundError} at once.
   */
  async wait(operation: Operation | string, opts: WaitOptions = {}): Promise<Operation> {
    const { timeoutMs = 900_000, pollMs = 2_000, signal } = opts;
    checkWait(timeoutMs, pollMs);
    const id = typeof operation === 'string' ? operation : operation?.id;
    if (typeof id !== 'string' || !id) {
      // The usual way to get here is `wait(computer.operationId)` on an answer
      // that carried none, which is not the caller's typo and deserves a
      // sentence that says what happened.
      throw new ValidationError(
        'operation id must be a non-empty string; a lifecycle call whose answer carried no ' +
          'operationId has no operation to wait on',
      );
    }
    P.operation(id);
    const deadline = Date.now() + timeoutMs;
    let polled = false;
    let delayMs = pollMs;
    let last: Operation | undefined;
    let observed = false;
    for (;;) {
      if (Date.now() >= deadline) {
        throw new TimeoutError(
          last && observed
            ? `operation ${id} (${last.kind}) was still ${last.state} after ${timeoutMs}ms; ` +
                'the operation has not stopped, only this wait has'
            : last
              ? `operation ${id} could not be read for the last part of ${timeoutMs}ms; when it ` +
                `last answered it was ${last.state}. Read operations.get for where it got to.`
              : `operation ${id} could not be read within ${timeoutMs}ms`,
        );
      }
      if (polled) await sleepUntilNextPoll(delayMs, deadline, signal);
      polled = true;
      delayMs = pollMs;
      if (Date.now() >= deadline) continue;
      try {
        const now = await this.get(id, { signal: deadlineSignal(deadline - Date.now(), signal) });
        last = now;
        observed = true;
        if (now.state === 'succeeded') return now;
        if (now.state === 'failed') throw new OperationFailedError(now);
        // A state this client does not know, on an operation the platform says
        // has FINISHED, is a final state added after this client was written.
        // Polling it would run to the deadline and then report it as still
        // live; neither resolving nor throwing it as a failure would be true.
        if (now.finishedAt !== null && now.state !== 'pending' && now.state !== 'running') {
          throw new MandalaError(
            `operation ${id} finished in state ${JSON.stringify(now.state)}, which this client ` +
              'does not know; read operations.get for it',
          );
        }
      } catch (err) {
        if (signal?.aborted) throw err;
        if (isDeadlineAbort(err)) continue;
        if (!isTransientForPoll(err)) throw err;
        observed = false;
        delayMs = retryDelay(pollMs, err);
      }
    }
  }
}

/**
 * The conversations agent runs keep (OPL-6083).
 *
 * Unless a run is sent with `store: false`, one that acted on the desktop or
 * finished with an answer is kept as an exchange — the prompt, and the run's
 * closing text and how it ended — in a thread on its computer, and its id
 * comes back as {@link AgentResult.threadId}. Pass that as `threadId` on the
 * next run to continue the conversation. Runs through `chat/completions` keep
 * threads too.
 *
 * Needs the `member` role or higher: a viewer is refused with a
 * {@link PermissionDeniedError}, since a prompt is where private text ends up.
 * A key confined to a workspace sees that workspace's threads only. An account
 * keeps 1000 threads: a new one replaces the least recently used that this key
 * could delete, never one a schedule continues, and when there is none the run
 * is not kept and has no `threadId`, so delete threads you no longer need. A
 * thread goes with its computer.
 */
export class AgentThreads {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /**
   * One page of threads, most recently used first. Pass the page's
   * `nextBefore` back as `before` for the next; it is `null` on the last page.
   *
   * ```ts
   * let before: string | undefined;
   * do {
   *   const page = await client.agentThreads.list({ computerId: 'vm-1', before });
   *   for (const t of page.threads) console.log(t.id, t.title, t.turns);
   *   before = page.nextBefore ?? undefined;
   * } while (before);
   * ```
   */
  async list(args: P.AgentThreadListArgs = {}, opts: CallOptions = {}): Promise<AgentThreadPage> {
    const data = await this.#t.json('GET', P.AGENT_THREADS, {
      query: P.agentThreadsQuery(args),
      signal: opts.signal,
    });
    return toAgentThreadPage(data, 'GET', P.AGENT_THREADS);
  }

  /**
   * One thread and every turn in it, oldest first: each `user` turn a prompt,
   * and each `assistant` turn how the run answered it — its closing text,
   * `stop`, `steps`, and `costUsd` on a funded run. A thread this key cannot
   * see is a {@link NotFoundError}.
   */
  async get(threadId: string, opts: CallOptions = {}): Promise<AgentThread> {
    const path = P.agentThread(threadId);
    return toAgentThread(
      await this.#t.json('GET', path, { signal: opts.signal }),
      `the agent thread from GET ${path}`,
    );
  }

  /**
   * Delete a thread and its turns; its id can no longer be continued. What its
   * runs did to the desktop stands. A thread this key cannot see is a
   * {@link NotFoundError}.
   */
  async delete(threadId: string, opts: CallOptions = {}): Promise<void> {
    await this.#t.json('DELETE', P.agentThread(threadId), { signal: opts.signal });
  }
}

/**
 * Background agent runs (OPL-6083): the agent loop started on a computer and
 * then read back by id, rather than streamed.
 *
 * ```ts
 * const run = await client.agentRuns.start('vm-1', { prompt: 'Tidy the desktop.' });
 * const ended = await client.agentRuns.wait(run.id);
 * if (ended.finished) console.log(ended.result?.text);
 * else console.warn(ended.status, ended.error?.error ?? ended.result?.stop);
 * ```
 *
 * Needs the `member` role or higher. A key confined to a workspace sees that
 * workspace's runs only. An account keeps its 1000 newest runs that have
 * ended, and every run still going.
 */
export class AgentRuns {
  #t: Transport;

  /** @internal */
  constructor(transport: Transport) {
    this.#t = transport;
  }

  /**
   * Start one on a computer, which must already be running. See
   * {@link Computer.startAgentRun}, which this is by the computer's id.
   */
  async start(computerId: string, args: AgentRunArgs, opts: CallOptions = {}): Promise<AgentRun> {
    return postAgentRun(this.#t, computerId, args, opts, 'agentRuns.start()');
  }

  /**
   * One run as it stands: its status, every step so far, its cost on a funded
   * run, and once it has ended, its `result` (`completed`) or `error`
   * (`failed`, `interrupted`). A run this key cannot see is a
   * {@link NotFoundError}.
   */
  async get(runId: string, opts: CallOptions = {}): Promise<AgentRun> {
    const path = P.agentRun(runId);
    return toAgentRun(
      await this.#t.json('GET', path, { signal: opts.signal }),
      `the agent run from GET ${path}`,
      this.#t.baseUrl,
    );
  }

  /**
   * One page of runs, newest first, each with an EMPTY `stepsTaken`: read a run
   * by id for its steps. Pass the page's `nextBefore` back as `before` for the
   * next; it is `null` on the last page.
   */
  async list(args: P.AgentRunListArgs = {}, opts: CallOptions = {}): Promise<AgentRunPage> {
    const data = await this.#t.json('GET', P.AGENT_RUNS, {
      query: P.agentRunsQuery(args),
      signal: opts.signal,
    });
    return toAgentRunPage(data, 'GET', P.AGENT_RUNS, this.#t.baseUrl);
  }

  /**
   * Stop a running run where it is: no further action is taken, and a model
   * call in flight on your own key is abandoned. A model call in flight on AI
   * credits is left to finish and is charged, though nothing of its reply is
   * acted on, so `costUsd` and `updatedAt` can change after this answers: read
   * the run again for the final cost. What it already did to the desktop stands,
   * and so does what it cost. Answers the run, `cancelled`; cancelling one that
   * already ended answers it as it is, unchanged.
   */
  async cancel(runId: string, opts: CallOptions = {}): Promise<AgentRun> {
    const path = P.agentRunCancel(runId);
    return toAgentRun(
      await this.#t.json('POST', path, { signal: opts.signal }),
      `the agent run from POST ${path}`,
      this.#t.baseUrl,
    );
  }

  /**
   * Poll a run until it has ended, and answer it.
   *
   * Resolves on EVERY ending — `completed`, `failed`, `cancelled`,
   * `interrupted`, or a status this client does not know on a run whose
   * `endedAt` is set — and throws on none of them: a run that failed has still
   * taken real steps on the desktop, listed in `stepsTaken`, and an exception
   * would be a worse place to find them. {@link AgentRun.finished} is the one
   * check most callers want; `status`, `error` and `result.stop` say the rest.
   *
   * Polls every `pollMs` (default 3 seconds; a step takes at least that long)
   * until `timeoutMs` (default 65 minutes; a run may last 60) runs out, then
   * throws {@link TimeoutError}. THE RUN IS NOT STOPPED BY THAT, only the waiting is:
   * {@link cancel} stops it. A transient failure of a poll is ridden out, as
   * every wait in this SDK does; a run this key cannot see is a
   * {@link NotFoundError} at once. `signal` aborts the wait, not the run.
   */
  async wait(run: AgentRun | string, opts: WaitOptions = {}): Promise<AgentRun> {
    const { timeoutMs = AGENT_RUN_WAIT_MS, pollMs = 3_000, signal } = opts;
    checkWait(timeoutMs, pollMs);
    const id = typeof run === 'string' ? run : run?.id;
    if (typeof id !== 'string' || !id) {
      throw new ValidationError('run id must be a non-empty string');
    }
    P.agentRun(id);
    const deadline = Date.now() + timeoutMs;
    let polled = false;
    let delayMs = pollMs;
    let last: AgentRun | undefined;
    let observed = false;
    for (;;) {
      if (Date.now() >= deadline) {
        throw new TimeoutError(
          last && observed
            ? `agent run ${id} was still ${last.status} after ${timeoutMs}ms; the run has not ` +
                'stopped, only this wait has. Stop it with agentRuns.cancel().'
            : last
              ? `agent run ${id} could not be read for the last part of ${timeoutMs}ms; when it ` +
                `last answered it was ${last.status}. Read agentRuns.get for where it got to.`
              : `agent run ${id} could not be read within ${timeoutMs}ms`,
        );
      }
      if (polled) await sleepUntilNextPoll(delayMs, deadline, signal);
      polled = true;
      delayMs = pollMs;
      if (Date.now() >= deadline) continue;
      try {
        const now = await this.get(id, { signal: deadlineSignal(deadline - Date.now(), signal) });
        last = now;
        observed = true;
        if (agentRunEnded(now)) return now;
      } catch (err) {
        if (signal?.aborted) throw err;
        if (isDeadlineAbort(err)) continue;
        if (!isTransientForPoll(err)) throw err;
        observed = false;
        delayMs = retryDelay(pollMs, err);
      }
    }
  }
}
