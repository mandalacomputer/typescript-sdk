/**
 * TypeScript SDK for Mandala Computer — cloud desktops for AI agents.
 *
 * ```ts
 * import { Client } from 'mandala-computer';
 *
 * const client = new Client();                  // MANDALA_API_KEY
 *
 * await client.computers.ephemeral({ template: 'base' }, async (c) => {
 *   await c.waitForGuest();
 *   await c.open('https://example.com');        // on the screen, not as root
 *   const png = await c.screenshot();
 *   await c.click(640, 400);
 *   await c.type('hello');
 * });                                           // destroyed here, even on throw
 * ```
 *
 * This binds only to the platform's curated `/api/v1` surface, never to the
 * hypervisor daemon's own routes — see the README for why that boundary exists.
 */

import {
  Account,
  AgentRuns,
  AgentThreads,
  ApiKeys,
  Builds,
  Computers,
  CredentialGateway,
  Credits,
  Moves,
  Operations,
  PublicUrls,
  Secrets,
  Sizes,
  Snapshots,
  SshKeys,
  Templates,
  Usage,
  Webhooks,
  Workspaces,
} from './resources.js';
import { AgentSchedules } from './schedules.js';
import { DEFAULT_BASE_URL, Transport, type TransportOptions } from './transport.js';

export type ClientOptions = TransportOptions;

/**
 * Entry point to the Mandala Computer API.
 *
 * There is no `close()`. The transport holds no socket of its own — `fetch`
 * manages its own pool — so there is nothing to release, and a method that did
 * nothing but exist for symmetry with the Python client would be a thing to get
 * wrong rather than a thing to use.
 */
export class Client {
  readonly account: Account;
  /** Background agent runs: start one, read it back, cancel it, wait for its end. */
  readonly agentRuns: AgentRuns;
  /** Agent schedules: background runs started on a timetable. */
  readonly agentSchedules: AgentSchedules;
  /** The conversations agent runs keep, continued by passing `threadId`. */
  readonly agentThreads: AgentThreads;
  readonly apiKeys: ApiKeys;
  readonly builds: Builds;
  readonly computers: Computers;
  /** Credential gateway bindings by a computer's id: secrets a computer uses but never holds. */
  readonly credentialGateway: CredentialGateway;
  readonly credits: Credits;
  readonly moves: Moves;
  readonly operations: Operations;
  readonly secrets: Secrets;
  readonly snapshots: Snapshots;
  readonly publicUrls: PublicUrls;
  readonly sshKeys: SshKeys;
  readonly templates: Templates;
  readonly sizes: Sizes;
  readonly usage: Usage;
  readonly webhooks: Webhooks;
  readonly workspaces: Workspaces;
  readonly #t: Transport;

  /**
   * @param opts.apiKey defaults to `MANDALA_API_KEY`.
   * @param opts.baseUrl defaults to `MANDALA_BASE_URL`, then the public API.
   */
  constructor(opts: ClientOptions = {}) {
    this.#t = new Transport(opts, `mandala-computer-ts/${VERSION}`);
    this.account = new Account(this.#t);
    this.agentRuns = new AgentRuns(this.#t);
    this.agentSchedules = new AgentSchedules(this.#t);
    this.agentThreads = new AgentThreads(this.#t);
    this.apiKeys = new ApiKeys(this.#t);
    this.builds = new Builds(this.#t);
    this.computers = new Computers(this.#t);
    this.credentialGateway = new CredentialGateway(this.#t);
    this.credits = new Credits(this.#t);
    this.moves = new Moves(this.#t);
    this.operations = new Operations(this.#t);
    this.secrets = new Secrets(this.#t);
    this.snapshots = new Snapshots(this.#t);
    this.publicUrls = new PublicUrls(this.#t);
    this.sshKeys = new SshKeys(this.#t);
    this.templates = new Templates(this.#t);
    this.sizes = new Sizes(this.#t);
    this.usage = new Usage(this.#t);
    this.webhooks = new Webhooks(this.#t);
    this.workspaces = new Workspaces(this.#t);
  }

  get baseUrl(): string {
    return this.#t.baseUrl;
  }
}

export type {
  AgentArgs,
  AgentEvent,
  AgentHistoryMessage,
  AgentResult,
  AgentRun,
  AgentRunArgs,
  AgentRunError,
  AgentRunPage,
  AgentRunStatus,
  AgentStep,
  AgentStop,
  AgentThread,
  AgentThreadPage,
  AgentThreadStop,
  AgentThreadSummary,
  AgentThreadTurn,
  AgentUsage,
} from './agent.js';
export type {
  ClickOptions,
  DeleteOptions,
  DragOptions,
  FileChunk,
  InputBatchOptions,
  InputBatchScreenshot,
  InputOptions,
  PasteOptions,
  ScrollOptions,
  WaitForOptions,
  WaitOptions,
} from './computer.js';
export {
  Computer,
  DEFAULT_RESOLUTION,
  EphemeralComputer,
  GUEST_PROBE,
  SCREEN_HEIGHT,
  SCREEN_WIDTH,
} from './computer.js';
export type { ErrorMetadata, RateLimitInfo, RetainedOutputReason } from './errors.js';
export {
  AcceptedUnconfirmedError,
  APIError,
  AuthenticationError,
  ComputerNotRunningError,
  ConflictError,
  ConnectionError,
  ConnectionInterruptedError,
  CreateOnlyConflictError,
  FileExistsError,
  GatewayTimeoutError,
  InputBatchError,
  InsufficientBalanceError,
  InsufficientCreditsError,
  isTransient,
  MandalaError,
  MethodNotAllowedError,
  ModelProviderError,
  MoveRequiredError,
  NotFoundError,
  OperationFailedError,
  OriginResponseError,
  OriginTLSError,
  OriginUnreachableError,
  PermissionDeniedError,
  PlanLimitError,
  RangeNotSatisfiableError,
  RateLimitError,
  suspendNotStarted,
  TimeoutError,
  TooLargeError,
  trialUnavailable,
  UnavailableError,
  ValidationError,
  WaitCancelledError,
  WaitFailedError,
} from './errors.js';
export type {
  ComputerEvent,
  ComputerEventType,
  EventRefusal,
  EventSocket,
  EventSocketFactory,
  EventSource,
  EventStreamOptions,
  EventUrl,
  EventUrlSource,
  Hello,
  WatchedTree,
  WatchLost,
} from './events.js';
export {
  answersWait,
  ComputerEvents,
  EVENT_STREAM_DEFAULTS,
  GUEST_EVENT_TYPES,
  globalEventSocket,
  isSettled,
  MAX_WATCH_PATH_BYTES,
  MAX_WATCHES,
  STREAM_FRAME_TYPES,
  unarmedTrees,
} from './events.js';
export type { ExecutionMetadata, ExecutionOutput, ExecutionOutputOptions } from './executions.js';
export type {
  AccountCapabilities,
  AccountClosure,
  AccountClosureCancelled,
  AccountClosureRenewal,
  AccountClosureStatus,
  AccountCompleteness,
  AccountLimits,
  AccountPerComputer,
  AccountPlan,
  AccountPolicy,
  AccountPolicySwitch,
  AccountQuota,
  AccountRemaining,
  AccountUsage,
  Activity,
  ActivityHealth,
  ActivityPage,
  ActivityResultItem,
  ActivityResults,
  ApiKey,
  ApiKeyCreated,
  ApiKeyRevoked,
  ApiKeyRevokedPublicUrl,
  ApiKeyRevokedWebhook,
  AuditActor,
  AuditActorType,
  AuditEntry,
  AuditGap,
  AuditLogExport,
  AuditLogPage,
  AuditResult,
  AuditVia,
  BackgroundExec,
  BillingMode,
  BrowserProxy,
  BuildProgress,
  BuildStep,
  ComputerUsage,
  CredentialGatewayBinding,
  CreditEntry,
  CreditEntryKind,
  CreditGrant,
  CreditLot,
  CreditLotKind,
  CreditReport,
  DeleteResult,
  EgressProxy,
  EgressProxyLastError,
  ExecResult,
  GuestDirectory,
  GuestDirectoryEntry,
  GuestTokenSetting,
  GuestTokenSettingChange,
  GuestWindow,
  Holdings,
  HostPaused,
  InputBatchActionResult,
  InputBatchResult,
  InputContext,
  LifecycleAck,
  Move,
  Operation,
  OperationKind,
  OperationPage,
  OperationState,
  OutOfMemory,
  PageContext,
  PageElement,
  PlatformSignal,
  PlatformSignalGap,
  Point,
  PublicUrl,
  PublicUrlList,
  PublishedTemplate,
  RestoreAck,
  Retention,
  RetiredTemplates,
  Role,
  Schedule,
  ScreenshotInfo,
  Secret,
  SecretBinding,
  SecretBindings,
  SecretList,
  SecretsApplied,
  SignalPage,
  Size,
  Snapshot,
  SnapshotPurge,
  SshAccess,
  SshKey,
  SshKeyChallenge,
  SshKeyPossession,
  SshKeyReach,
  Template,
  TemplateBuild,
  TemplateCheck,
  TypeResult,
  UsagePeriod,
  UsageReport,
  UsageTotals,
  VncConnect,
  Webhook,
  WebhookCreated,
  WebhookDelivery,
  WebhookLastError,
  Whoami,
  WindowResult,
  Workspace,
  WorkspaceDeleted,
  WorkspaceMember,
} from './models.js';
export type {
  AccountPolicyUpdateArgs,
  ActivitiesArgs,
  AgentRunListArgs,
  AgentScheduleListArgs,
  AgentThreadListArgs,
  ApiKeyCreateArgs,
  AuditLogExportArgs,
  AuditLogExportFormat,
  AuditLogFilters,
  AuditLogListArgs,
  BrowserProxyArgs,
  ComputerState,
  CreateArgs,
  CredentialGatewayAuthHeader,
  CredentialGatewayBindingArgs,
  CredentialGatewayMethod,
  CreditsArgs,
  EgressProxyArgs,
  ExecArgs,
  InputBatchAction,
  InputWaitForAction,
  MoveArgs,
  OpenAIComputerAction,
  OperationListArgs,
  PasteShortcut,
  PublicUrlAccess,
  PublicUrlCreateArgs,
  PublicUrlUpdateArgs,
  ScreenshotFormat,
  ScreenshotRegion,
  ScreenshotShape,
  ScrollDirection,
  SecretBindingArgs,
  SecretCreateArgs,
  SecretDeleteArgs,
  SecretReplaceArgs,
  SecretScopeArgs,
  SignalsArgs,
  SshKeyAddArgs,
  UpdateArgs,
  WebhookCreateArgs,
  WebhookDeliveriesArgs,
  WebhookDeliveryState,
  WebhookUpdateArgs,
  WindowAction,
} from './paths.js';
export {
  AGENT_PAGE_MAX,
  AGENT_RUN_STATUSES,
  AUDIT_LOG_EXPORT_FORMATS,
  AUDIT_LOG_PAGE_MAX,
  COMPUTER_STATES,
  CREDENTIAL_GATEWAY_AUTH_HEADERS,
  CREDENTIAL_GATEWAY_BINDINGS_MAX,
  CREDENTIAL_GATEWAY_METHODS,
  CREDITS_PAGE_MAX,
  INPUT_BATCH_MAX,
  OPERATIONS_PAGE_MAX,
  PASTE_MAX_BYTES,
  SCREENSHOT_FORMATS,
  SCROLL_DIRECTIONS,
  SECRET_BINDINGS_MAX,
  SECRET_FILES_MAX,
  SECRET_NAME_MAX_CHARS,
  SECRET_VALUE_MAX_BYTES,
  TYPE_MAX_CHARS,
  WEBHOOK_COMPUTERS_MAX,
  WEBHOOK_DELIVERIES_PAGE_MAX,
  WEBHOOK_DESCRIPTION_MAX,
  WEBHOOK_URL_MAX,
  WINDOW_ACTIONS,
} from './paths.js';
export type {
  AuditLogExportOptions,
  AuditLogListOptions,
  CallOptions,
  ComputerListOptions,
  CreditsOptions,
  IdempotencyOptions,
  ListOptions,
  SnapshotCloneOptions,
  UsageOptions,
} from './resources.js';
export {
  Account,
  AgentRuns,
  AgentThreads,
  ApiKeys,
  AuditLog,
  Builds,
  Computers,
  CredentialGateway,
  Credits,
  Moves,
  Operations,
  PublicUrls,
  Secrets,
  Sizes,
  Snapshots,
  SshKeys,
  Templates,
  Usage,
  Webhooks,
  Workspaces,
} from './resources.js';
export type {
  AgentSchedule,
  AgentScheduleArgs,
  AgentScheduleFire,
  AgentScheduleFireOutcome,
  AgentSchedulePage,
  AgentSchedulePausedReason,
  AgentScheduleUpdate,
} from './schedules.js';
export { AgentSchedules } from './schedules.js';
export type { Bytes, ContentRange, Listing, SSEEvent, TransportOptions } from './transport.js';
export { DEFAULT_BASE_URL, IDEMPOTENCY_KEY_HEADER, MODEL_KEY_HEADER } from './transport.js';
export type { VerifyOptions, WebhookBody, WebhookHeaders } from './webhooks.js';
export {
  replayRetentionS,
  verify,
  WEBHOOK_SECRET_PREFIX,
  WEBHOOK_TOLERANCE_S,
} from './webhooks.js';

export const VERSION = '0.37.0';

export type {
  Artifact,
  ArtifactAssociation,
  ArtifactListing,
  ArtifactSummary,
  DownloadArtifactOptions,
  PublishArtifactOptions,
} from './artifacts.js';
export {
  BrowserConnection,
  BrowserSessionLease,
  type BrowserSessionPolicy,
} from './browser-connection.js';
export type {
  BackgroundResult,
  ResultObservation,
  ResultOutput,
  ResultOutputOptions,
  ResultPrefix,
  ResultStream,
  RetainedQuota,
  RetainedResult,
  RetainedResultListing,
  RetainedResultSummary,
  RetainedUsage,
  RetainOutputOptions,
  SynchronousResult,
  SynchronousResultPrefix,
} from './results.js';
export {
  type FileUpload,
  UploadInterruptedError,
  UploadProgressError,
  type UploadSource,
} from './uploads.js';
/** Re-exported so a caller can build a URL against the same default. */
export { DEFAULT_BASE_URL as BASE_URL };
