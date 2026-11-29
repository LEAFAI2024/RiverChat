import type { CapabilityRunEndReason } from './capabilityHub';

export type BrowserRunTransportScope = {
  tenantId: string;
  actor: { kind: 'user' | 'service'; id: string };
  runId: string;
  sourceRef: string;
  sourceRevision: string;
};

export type IssuedBrowserTransport = {
  token: string;
  jti: string;
  expiresAt: string;
};

export type BrowserTransportConnection<TConnection> = {
  readonly jti: string;
  readonly expiresAt: string;
  readonly connection: TConnection;
};

export type BrowserTransportCleanupWindow = {
  sourceRef: string;
  close: () => void;
};

/** Settles the Hub's primary terminal call and any work detached from that call. */
export type BrowserTransportTerminalWorkReceipt = {
  hubFinished: Promise<unknown>;
  /** Call only after hubFinished settles. Resolution means tracked work stopped, not cleanup succeeded. */
  waitForPendingTerminalWork: (signal: AbortSignal) => Promise<void>;
};

/** Evidence returned only after Hub work settled and this source transport was disposed. */
export type BrowserTransportCompletionReceipt = {
  runId: string;
  sourceRef: string;
  reason: CapabilityRunEndReason;
  terminalWorkSettled: true;
  transportDisposed: true;
};

export type BrowserTransportControl = {
  signal: AbortSignal;
  deadlineAt: string;
};

export type BrowserTransportDisposalReason =
  | 'retired'
  | 'late_candidate'
  | 'suspended'
  | 'ended'
  | 'failed';

export type BrowserTransportSchedulerErrorCode =
  | 'BROWSER_TRANSPORT_SCOPE_INVALID'
  | 'BROWSER_TRANSPORT_STATE_INVALID'
  | 'BROWSER_TRANSPORT_RUN_ENDED'
  | 'BROWSER_TRANSPORT_ISSUE_FAILED'
  | 'BROWSER_TRANSPORT_ISSUE_TIMEOUT'
  | 'BROWSER_TRANSPORT_INITIALIZE_TIMEOUT'
  | 'BROWSER_TRANSPORT_INITIALIZE_FAILED'
  | 'BROWSER_TRANSPORT_JTI_REUSED'
  | 'BROWSER_TRANSPORT_EXPIRY_INVALID'
  | 'BROWSER_TRANSPORT_DISPOSE_TIMEOUT'
  | 'BROWSER_TRANSPORT_DISPOSE_FAILED'
  | 'BROWSER_TRANSPORT_DRAIN_TIMEOUT'
  | 'BROWSER_TRANSPORT_CLEANUP_FAILED';

export class BrowserTransportSchedulerError extends Error {
  public readonly code: BrowserTransportSchedulerErrorCode;

  constructor(code: BrowserTransportSchedulerErrorCode, cause?: unknown) {
    super(code, cause instanceof Error ? { cause } : undefined);
    this.name = 'BrowserTransportSchedulerError';
    this.code = code;
  }
}

export type BrowserTransportSchedulerDependencies<TConnection> = {
  /** Issues a fresh run-bound JTI. Keep the returned bearer token out of shared server config. */
  issueTransport: (
    scope: BrowserRunTransportScope,
    control: BrowserTransportControl,
  ) => Promise<IssuedBrowserTransport>;
  /** Must return only after a new MCP transport has initialized successfully with this JTI. */
  initialize: (
    scope: BrowserRunTransportScope,
    issued: IssuedBrowserTransport,
    control: BrowserTransportControl,
  ) => Promise<TConnection>;
  /** Closes one MCP transport/session and honors the supplied bounded control. */
  dispose: (
    scope: BrowserRunTransportScope,
    session: BrowserTransportConnection<TConnection>,
    reason: BrowserTransportDisposalReason,
    control: BrowserTransportControl,
  ) => Promise<void>;
  /** Calls Hub endRun and any one-use Browser close using the current connection. */
  endRun: (
    scope: BrowserRunTransportScope,
    reason: CapabilityRunEndReason,
    current: BrowserTransportConnection<TConnection> | undefined,
    control: BrowserTransportControl,
  ) => Promise<void>;
  /** Closes Browser state without ending the logical run, for a resumable/HITL pause. */
  closeForSuspend: (
    scope: BrowserRunTransportScope,
    current: BrowserTransportConnection<TConnection> | undefined,
    control: BrowserTransportControl,
  ) => Promise<void>;
  /** Notifies the server-owned job lifecycle that this run must fail closed. */
  onFailure: (scope: BrowserRunTransportScope, error: BrowserTransportSchedulerError) => void;
  /** A verified until_closed Browser session keeps its established MCP connection without renewal timers. */
  persistentConnection?: boolean;
  /** Joins this source to one job-owned terminal operation when the run has a coordinator. */
  coordinateRunEnd?: (
    scope: BrowserRunTransportScope,
    reason: CapabilityRunEndReason,
    error?: BrowserTransportSchedulerError,
  ) => Promise<void>;
  now?: () => number;
  setTimeout?: typeof setTimeout;
  clearTimeout?: typeof clearTimeout;
};

export type BrowserTransportSchedulerOptions = {
  maximumLifetimeMs: number;
  renewBeforeMs: number;
  createTimeoutMs: number;
  drainTimeoutMs: number;
  cleanupTimeoutMs: number;
};

export type BrowserTransportSchedulerState =
  | 'new'
  | 'starting'
  | 'active'
  | 'suspending'
  | 'suspended'
  | 'ending'
  | 'ended'
  | 'failed';

type SessionRecord<TConnection> = {
  session: BrowserTransportConnection<TConnection>;
  inFlight: number;
  retired: boolean;
  disposed: boolean;
  disposal?: Promise<void>;
};

const VALID_END_REASONS: CapabilityRunEndReason[] = [
  'completed',
  'cancelled',
  'failed',
  'timed_out',
  'revoked',
  'lease_expired',
];

/**
 * Owns one Browser transport lifecycle per immutable tenant/actor/run/source scope.
 * D4 supplies Hub, initialize, cleanup, and real job-lifecycle hooks. HTTP response finish
 * is not a run-lifecycle signal; use suspend/resume for HITL and end only for terminal runs.
 */
export class BrowserRunTransportScheduler<TConnection> {
  private readonly scope: BrowserRunTransportScope;
  private readonly options: BrowserTransportSchedulerOptions;
  private readonly now: () => number;
  private readonly setTimer: typeof setTimeout;
  private readonly clearTimer: typeof clearTimeout;
  private state: BrowserTransportSchedulerState = 'new';
  private current?: SessionRecord<TConnection>;
  private readonly sessions = new Set<SessionRecord<TConnection>>();
  private readonly seenJtis = new Set<string>();
  private readonly drainWaiters = new Set<() => void>();
  private readonly lateCleanupTasks = new Set<Promise<void>>();
  private readonly lateCleanupErrors: unknown[] = [];
  private readonly lateDisposals = new Map<string, Promise<void>>();
  private readonly disposalTasks = new Map<string, Promise<void>>();
  private readonly completedDisposals = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;
  private rotation?: Promise<void>;
  private rotationAbort?: AbortController;
  private failureCleanup?: Promise<void>;
  private failureCleanupError?: unknown;
  private failureCause?: BrowserTransportSchedulerError;
  private endPromise?: Promise<void>;
  private preparePromise?: Promise<BrowserTransportCleanupWindow>;
  private disposePromise?: Promise<BrowserTransportCompletionReceipt>;
  private terminalWorkReceipt?: BrowserTransportTerminalWorkReceipt;
  private terminalWork?: Promise<void>;
  private terminalWorkSettled = false;
  private legacyTerminalReceipt?: BrowserTransportTerminalWorkReceipt;
  private cleanupWindow?: BrowserTransportCleanupWindow;
  private endingReason?: CapabilityRunEndReason;
  private suspendPromise?: Promise<void>;
  private preparedForEnd = false;
  private cleanupWindowActive = false;
  private failureReported = false;

  constructor(
    scope: BrowserRunTransportScope,
    private readonly dependencies: BrowserTransportSchedulerDependencies<TConnection>,
    options: BrowserTransportSchedulerOptions,
  ) {
    if (scope == null || typeof scope !== 'object' || scope.actor == null) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_SCOPE_INVALID');
    }
    this.scope = Object.freeze({ ...scope, actor: Object.freeze({ ...scope.actor }) });
    this.options = Object.freeze({ ...options });
    this.now = dependencies.now ?? Date.now;
    this.setTimer = dependencies.setTimeout ?? setTimeout;
    this.clearTimer = dependencies.clearTimeout ?? clearTimeout;
    this.validateScope();
    for (const value of Object.values(options)) {
      if (!Number.isSafeInteger(value) || value <= 0) {
        throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
      }
    }
    if (
      options.renewBeforeMs >= options.maximumLifetimeMs ||
      options.createTimeoutMs + options.renewBeforeMs >= options.maximumLifetimeMs
    ) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
    }
  }

  public get lifecycleState(): BrowserTransportSchedulerState {
    return this.state;
  }

  /** First connection for a newly-created, server-owned run. */
  public async start(): Promise<void> {
    if (this.state !== 'new') {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
    }
    this.state = 'starting';
    try {
      await this.runRotation();
    } catch (error) {
      await this.waitForFailureCleanup();
      throw error;
    }
  }

  /** Reopens a suspended run with a fresh JTI and the same immutable run identity. */
  public async resume(): Promise<void> {
    if (this.state !== 'suspended') {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
    }
    this.state = 'starting';
    try {
      await this.runRotation();
    } catch (error) {
      await this.waitForFailureCleanup();
      throw error;
    }
  }

  /** Starts a single-flight renewal; the old connection remains callable until atomic swap. */
  public async refresh(): Promise<void> {
    if (this.state !== 'active') {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_RUN_ENDED');
    }
    if (this.rotation) {
      return this.rotation;
    }
    this.clearRenewalTimer();
    return this.runRotation();
  }

  /** Invoke on the active connection; a replaced connection drains before it is disposed. */
  public async withCurrent<T>(
    operation: (
      connection: TConnection,
      session: BrowserTransportConnection<TConnection>,
    ) => Promise<T>,
  ): Promise<T> {
    if (
      !this.dependencies.persistentConnection &&
      this.state === 'active' &&
      this.current &&
      Date.parse(this.current.session.expiresAt) <= this.now()
    ) {
      await this.refresh();
    }
    if (this.state !== 'active' || !this.current || this.current.disposed) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_RUN_ENDED');
    }
    const record = this.current;
    return this.invokeCurrent(record, operation);
  }

  /**
   * Use the current initialized connection only while a bounded Hub close callback is running.
   * Ordinary model/tool dispatch stays blocked while the scheduler is suspending or ending.
   */
  public async withCurrentForCleanup<T>(
    operation: (
      connection: TConnection,
      session: BrowserTransportConnection<TConnection>,
    ) => Promise<T>,
  ): Promise<T> {
    if (
      !this.cleanupWindowActive ||
      (this.state !== 'suspending' && this.state !== 'ending' && this.state !== 'failed') ||
      !this.current ||
      this.current.disposed
    ) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_RUN_ENDED');
    }
    return this.invokeCurrent(this.current, operation);
  }

  private async invokeCurrent<T>(
    record: SessionRecord<TConnection>,
    operation: (
      connection: TConnection,
      session: BrowserTransportConnection<TConnection>,
    ) => Promise<T>,
  ): Promise<T> {
    if (
      !this.dependencies.persistentConnection &&
      Date.parse(record.session.expiresAt) <= this.now()
    ) {
      const error = new BrowserTransportSchedulerError('BROWSER_TRANSPORT_EXPIRY_INVALID');
      this.failClosed(error);
      throw error;
    }
    record.inFlight += 1;
    let result!: T;
    let operationError: unknown;
    let operationFailed = false;
    try {
      result = await operation(record.session.connection, record.session);
    } catch (error) {
      operationFailed = true;
      operationError = error;
    }
    record.inFlight -= 1;
    this.notifyDrainWaiters();
    if (record.retired && record.inFlight === 0) {
      try {
        await this.disposeRecord(record, 'retired');
      } catch (error) {
        this.failClosed(this.toSchedulerError(error, 'BROWSER_TRANSPORT_CLEANUP_FAILED'));
        throw error;
      }
    }
    if (operationFailed) {
      throw operationError;
    }
    return result;
  }

  /**
   * Close Browser state and transport for a resumable wait that does not need a live Browser
   * takeover. Browser user takeover uses browser_control claim/release and keeps this scheduler
   * active; calling suspend would close the session the user needs.
   */
  public async suspend(): Promise<void> {
    if (this.state === 'suspended') {
      return;
    }
    if (this.suspendPromise) {
      return this.suspendPromise;
    }
    if (this.state !== 'active' && this.state !== 'starting') {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
    }
    this.state = 'suspending';
    this.clearRenewalTimer();
    this.rotationAbort?.abort(new BrowserTransportSchedulerError('BROWSER_TRANSPORT_RUN_ENDED'));
    this.suspendPromise = this.finishSuspend();
    try {
      await this.suspendPromise;
    } catch (error) {
      this.failClosed(this.toSchedulerError(error, 'BROWSER_TRANSPORT_CLEANUP_FAILED'));
      await this.waitForFailureCleanup();
      throw error;
    } finally {
      this.suspendPromise = undefined;
    }
  }

  /** Terminal cleanup. Call from the server-owned job lifecycle, never HTTP response finish. */
  public async end(reason: CapabilityRunEndReason): Promise<void> {
    if (!VALID_END_REASONS.includes(reason)) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
    }
    if (this.endPromise) {
      return this.endPromise;
    }
    if (this.state === 'ended') {
      return;
    }
    if (this.state === 'failed' && this.failureCleanup) {
      this.endPromise = this.failureCleanup;
      return this.endPromise;
    }
    if (this.endingReason != null && this.endingReason !== reason) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
    }
    this.endingReason = reason;
    const work = (async () => {
      if (this.suspendPromise) {
        await this.suspendPromise;
      }
      if (this.dependencies.coordinateRunEnd) {
        this.sealForEnd();
        await this.dependencies.coordinateRunEnd(this.scope, reason, this.failureCause);
        if (this.state !== 'ended') {
          throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_CLEANUP_FAILED');
        }
        return;
      }
      await this.finishEnd(reason);
    })();
    this.endPromise = work;
    void work.catch(() => {
      if (this.endPromise === work && this.state !== 'ended') {
        this.endPromise = undefined;
      }
    });
    return work;
  }

  /**
   * Seals this source, waits for renewal and in-flight work, then opens its cleanup-only window.
   * A failed preparation remains retryable; callers must not start Hub terminal work until every
   * source in the run has returned a window.
   */
  public async prepareEnd(reason: CapabilityRunEndReason): Promise<BrowserTransportCleanupWindow> {
    if (!VALID_END_REASONS.includes(reason)) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
    }
    if (this.state === 'ended') {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
    }
    if (this.endingReason != null && this.endingReason !== reason) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
    }
    this.endingReason = reason;
    if (this.cleanupWindow && this.preparedForEnd) {
      return this.cleanupWindow;
    }
    if (this.preparePromise) {
      return this.preparePromise;
    }
    this.sealForEnd();
    const preparation = this.prepareEndInner();
    this.preparePromise = preparation;
    try {
      return await preparation;
    } catch (error) {
      if (this.preparePromise === preparation) {
        this.preparePromise = undefined;
      }
      this.cleanupWindow = undefined;
      this.preparedForEnd = false;
      this.cleanupWindowActive = false;
      throw error;
    }
  }

  /**
   * Waits for Hub terminal work to actually settle before closing the cleanup window and
   * disposing this source. The same receipt is required for retries, preventing duplicate
   * one-use Hub cleanup grants.
   */
  public async disposeAfterHub(
    reason: CapabilityRunEndReason,
    receipt: BrowserTransportTerminalWorkReceipt,
  ): Promise<BrowserTransportCompletionReceipt> {
    if (!VALID_END_REASONS.includes(reason) || receipt == null) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
    }
    if (this.endingReason != null && this.endingReason !== reason) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
    }
    const terminalWorkCanRetry = this.terminalWorkSettled && this.terminalWorkReceipt === receipt;
    if ((!this.cleanupWindowActive || !this.preparedForEnd) && !terminalWorkCanRetry) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
    }
    if (this.terminalWorkReceipt != null && this.terminalWorkReceipt !== receipt) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
    }
    if (this.disposePromise) {
      return this.disposePromise;
    }
    this.endingReason = reason;
    this.terminalWorkReceipt = receipt;
    const disposal = this.disposeAfterHubInner(reason, receipt);
    this.disposePromise = disposal;
    void disposal.catch(() => {
      if (this.disposePromise === disposal) {
        this.disposePromise = undefined;
      }
    });
    return disposal;
  }

  /** Complete transport disposal after independently verified Browser cleanup. */
  public async finishRecoveredCleanup(reason: CapabilityRunEndReason): Promise<void> {
    if (this.endingReason !== reason || !this.terminalWorkSettled) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
    }
    if (this.state === 'ended') return;
    if (this.state !== 'failed')
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
    const errors: unknown[] = [];
    await this.disposeAll('ended', errors);
    if (errors.length > 0)
      throw new BrowserTransportSchedulerError(
        'BROWSER_TRANSPORT_CLEANUP_FAILED',
        new AggregateError(errors),
      );
    this.current = undefined;
    this.state = 'ended';
  }

  /** Await timer-driven failure cleanup; the original failure is available via failureReason. */
  public async waitForFailureCleanup(): Promise<void> {
    if (this.state === 'failed' && !this.failureCleanup) {
      this.startFailureCleanup();
    }
    if (this.failureCleanup) {
      await this.failureCleanup;
    }
    if (this.failureCleanupError != null) {
      throw this.toSchedulerError(this.failureCleanupError, 'BROWSER_TRANSPORT_CLEANUP_FAILED');
    }
  }

  public get failureReason(): BrowserTransportSchedulerError | undefined {
    return this.failureCause;
  }

  private sealForEnd(): void {
    if (this.state !== 'failed' && this.state !== 'ended') {
      this.state = 'ending';
    }
    this.clearRenewalTimer();
    this.rotationAbort?.abort(new BrowserTransportSchedulerError('BROWSER_TRANSPORT_RUN_ENDED'));
  }

  private async runRotation(): Promise<void> {
    if (this.rotation) {
      return this.rotation;
    }
    const controller = new AbortController();
    this.rotationAbort = controller;
    const work = this.rotateAndSwap(controller.signal);
    this.rotation = work;
    try {
      await work;
    } catch (error) {
      if (
        this.state !== 'ending' &&
        this.state !== 'suspending' &&
        this.state !== 'ended' &&
        !(this.dependencies.persistentConnection && this.state === 'active' && this.current)
      ) {
        this.failClosed(this.toSchedulerError(error, 'BROWSER_TRANSPORT_ISSUE_FAILED'));
      }
      throw error;
    } finally {
      if (this.rotation === work) {
        this.rotation = undefined;
        this.rotationAbort = undefined;
      }
      if (this.state === 'failed') {
        this.startFailureCleanup();
      }
    }
  }

  private async rotateAndSwap(signal: AbortSignal): Promise<void> {
    const canStart = () => this.state === 'starting' || this.state === 'active';
    if (!canStart()) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_RUN_ENDED');
    }
    let issued: IssuedBrowserTransport;
    try {
      issued = await this.runBounded(
        (control) => this.dependencies.issueTransport(this.scope, control),
        this.options.createTimeoutMs,
        'BROWSER_TRANSPORT_ISSUE_TIMEOUT',
        signal,
      );
    } catch (error) {
      throw this.toSchedulerError(error, 'BROWSER_TRANSPORT_ISSUE_FAILED');
    }
    const issuedAt = this.now();
    this.validateIssuedTransport(issued, issuedAt);
    if (!canStart()) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_RUN_ENDED');
    }

    const frozenIssued = Object.freeze({ ...issued });
    let connection: TConnection;
    try {
      connection = await this.runBounded(
        (control) => this.dependencies.initialize(this.scope, frozenIssued, control),
        this.options.createTimeoutMs,
        'BROWSER_TRANSPORT_INITIALIZE_TIMEOUT',
        signal,
        (lateConnection) =>
          this.disposeRaw(
            {
              jti: frozenIssued.jti,
              expiresAt: frozenIssued.expiresAt,
              connection: lateConnection,
            },
            'late_candidate',
          ),
      );
    } catch (error) {
      throw this.toSchedulerError(error, 'BROWSER_TRANSPORT_INITIALIZE_FAILED');
    }
    const candidate: BrowserTransportConnection<TConnection> = Object.freeze({
      jti: frozenIssued.jti,
      expiresAt: frozenIssued.expiresAt,
      connection,
    });
    if (!canStart()) {
      await this.disposeRaw(candidate, 'late_candidate');
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_RUN_ENDED');
    }
    if (this.seenJtis.has(candidate.jti)) {
      await this.disposeRaw(candidate, 'late_candidate');
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_JTI_REUSED');
    }

    this.seenJtis.add(candidate.jti);
    const record: SessionRecord<TConnection> = {
      session: candidate,
      inFlight: 0,
      retired: false,
      disposed: false,
    };
    this.sessions.add(record);
    const previous = this.current;
    this.current = record;
    this.state = 'active';
    this.scheduleRenewal(candidate.expiresAt);

    if (previous) {
      previous.retired = true;
      if (previous.inFlight === 0) {
        await this.disposeRecord(previous, 'retired');
      }
    }
  }

  private async finishSuspend(): Promise<void> {
    await this.awaitRotation();
    const drainErrors = await this.waitForDrain();
    if (drainErrors.length > 0) {
      throw new BrowserTransportSchedulerError(
        'BROWSER_TRANSPORT_DRAIN_TIMEOUT',
        new AggregateError(drainErrors),
      );
    }
    this.cleanupWindowActive = true;
    try {
      await this.runBounded(
        (control) => this.dependencies.closeForSuspend(this.scope, this.current?.session, control),
        this.options.cleanupTimeoutMs,
        'BROWSER_TRANSPORT_DISPOSE_TIMEOUT',
      );
    } finally {
      this.cleanupWindowActive = false;
    }
    const disposalErrors: unknown[] = [];
    await this.disposeAll('suspended', disposalErrors);
    if (disposalErrors.length > 0) {
      throw new BrowserTransportSchedulerError(
        'BROWSER_TRANSPORT_CLEANUP_FAILED',
        new AggregateError(disposalErrors),
      );
    }
    this.current = undefined;
    this.state = 'suspended';
  }

  private async finishEnd(reason: CapabilityRunEndReason): Promise<void> {
    await this.prepareEnd(reason);
    this.legacyTerminalReceipt ??= this.createLegacyTerminalReceipt(reason);
    try {
      await this.disposeAfterHub(reason, this.legacyTerminalReceipt);
    } catch (error) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_CLEANUP_FAILED', error);
    }
  }

  private async prepareEndInner(): Promise<BrowserTransportCleanupWindow> {
    await this.awaitRotation();
    const drainErrors = await this.waitForDrain();
    if (drainErrors.length > 0) {
      throw new BrowserTransportSchedulerError(
        'BROWSER_TRANSPORT_DRAIN_TIMEOUT',
        new AggregateError(drainErrors),
      );
    }
    this.cleanupWindowActive = true;
    this.preparedForEnd = true;
    const window: BrowserTransportCleanupWindow = Object.freeze({
      sourceRef: this.scope.sourceRef,
      close: () => this.closeCleanupWindow(window),
    });
    this.cleanupWindow = window;
    return window;
  }

  private async disposeAfterHubInner(
    reason: CapabilityRunEndReason,
    receipt: BrowserTransportTerminalWorkReceipt,
  ): Promise<BrowserTransportCompletionReceipt> {
    const errors: unknown[] = [];
    const hubSettlement = Promise.resolve(receipt.hubFinished).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    let hubResult: Awaited<typeof hubSettlement>;
    try {
      hubResult = await this.runBounded(
        () => hubSettlement,
        this.options.cleanupTimeoutMs,
        'BROWSER_TRANSPORT_DISPOSE_TIMEOUT',
      );
    } catch (error) {
      // Keep the cleanup window open. A timeout only ends this wait, not Hub terminal work.
      throw this.toSchedulerError(error, 'BROWSER_TRANSPORT_CLEANUP_FAILED');
    }
    if (!hubResult.ok) {
      errors.push(hubResult.error);
    }

    if (!this.terminalWorkSettled) {
      if (!this.terminalWork) {
        const controller = new AbortController();
        this.terminalWork = Promise.resolve().then(() =>
          receipt.waitForPendingTerminalWork(controller.signal),
        );
      }
      const pendingWork = this.terminalWork;
      let settled = false;
      void pendingWork.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        },
      );
      try {
        await this.runBounded(
          () => pendingWork,
          this.options.cleanupTimeoutMs,
          'BROWSER_TRANSPORT_DISPOSE_TIMEOUT',
        );
      } catch (error) {
        if (settled) {
          this.terminalWork = undefined;
        }
        // The window remains open unless the receipt proves all detached terminal work settled.
        throw this.toSchedulerError(error, 'BROWSER_TRANSPORT_CLEANUP_FAILED');
      }
      this.terminalWork = undefined;
      this.terminalWorkSettled = true;
    }

    this.closeCleanupWindowAfterTerminalWork();
    await this.disposeAll(reason === 'failed' ? 'failed' : 'ended', errors);
    if (errors.length > 0) {
      this.state = 'failed';
      const cleanupError = new BrowserTransportSchedulerError(
        'BROWSER_TRANSPORT_CLEANUP_FAILED',
        new AggregateError(errors),
      );
      this.reportFailure(cleanupError);
      throw cleanupError;
    }

    this.current = undefined;
    this.state = 'ended';
    return Object.freeze({
      runId: this.scope.runId,
      sourceRef: this.scope.sourceRef,
      reason,
      terminalWorkSettled: true,
      transportDisposed: true,
    });
  }

  private createLegacyTerminalReceipt(
    reason: CapabilityRunEndReason,
  ): BrowserTransportTerminalWorkReceipt {
    const controller = new AbortController();
    const deadlineAt = this.deadlineAt(this.options.cleanupTimeoutMs);
    const timer = this.setTimer(() => {
      controller.abort(new BrowserTransportSchedulerError('BROWSER_TRANSPORT_DISPOSE_TIMEOUT'));
    }, this.options.cleanupTimeoutMs);
    timer.unref?.();
    const actualEndRun = Promise.resolve().then(() =>
      this.dependencies.endRun(this.scope, reason, this.current?.session, {
        signal: controller.signal,
        deadlineAt,
      }),
    );
    void actualEndRun.then(
      () => this.clearTimer(timer),
      () => this.clearTimer(timer),
    );
    return Object.freeze({
      hubFinished: actualEndRun,
      waitForPendingTerminalWork: async (signal: AbortSignal) => {
        signal.throwIfAborted();
        await actualEndRun.then(
          () => undefined,
          () => undefined,
        );
        signal.throwIfAborted();
      },
    });
  }

  private closeCleanupWindow(window = this.cleanupWindow): void {
    if (window == null || this.cleanupWindow !== window) {
      return;
    }
    if (!this.terminalWorkSettled) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
    }
    this.cleanupWindowActive = false;
    this.preparedForEnd = false;
    this.cleanupWindow = undefined;
    this.preparePromise = undefined;
  }

  private closeCleanupWindowAfterTerminalWork(): void {
    const window = this.cleanupWindow;
    if (window == null) {
      return;
    }
    this.terminalWorkSettled = true;
    this.cleanupWindowActive = false;
    this.preparedForEnd = false;
    this.cleanupWindow = undefined;
    this.preparePromise = undefined;
  }

  private async waitForDrain(): Promise<unknown[]> {
    if (this.totalInFlight() === 0) {
      return [];
    }
    let waiter: (() => void) | undefined;
    const drained = new Promise<void>((resolve) => {
      waiter = resolve;
      this.drainWaiters.add(resolve);
      if (this.totalInFlight() === 0) {
        resolve();
      }
    });
    try {
      await this.runBounded(
        () => drained,
        this.options.drainTimeoutMs,
        'BROWSER_TRANSPORT_DRAIN_TIMEOUT',
      );
      return [];
    } catch (error) {
      return [error];
    } finally {
      if (waiter) {
        this.drainWaiters.delete(waiter);
      }
    }
  }

  private async awaitRotation(): Promise<void> {
    const pending = this.rotation;
    if (!pending) {
      return;
    }
    try {
      await this.runBounded(
        () => pending,
        this.options.createTimeoutMs * 2 + this.options.cleanupTimeoutMs,
        'BROWSER_TRANSPORT_INITIALIZE_TIMEOUT',
      );
    } catch (error) {
      if (this.state !== 'ending' && this.state !== 'suspending') {
        throw error;
      }
      if (
        !(error instanceof BrowserTransportSchedulerError) ||
        error.code !== 'BROWSER_TRANSPORT_RUN_ENDED'
      ) {
        throw error;
      }
    }
  }

  private async disposeAll(
    reason: 'suspended' | 'ended' | 'failed',
    errors: unknown[],
  ): Promise<void> {
    const records = [...this.sessions];
    const results = await Promise.allSettled(
      records.map((record) => this.disposeRecord(record, reason)),
    );
    for (const result of results) {
      if (result.status === 'rejected') {
        errors.push(result.reason);
      }
    }
    const lateTasks = [...this.lateCleanupTasks, ...this.lateDisposals.values()];
    if (lateTasks.length > 0) {
      try {
        await this.runBounded(
          () => Promise.all(lateTasks).then(() => undefined),
          this.options.cleanupTimeoutMs,
          'BROWSER_TRANSPORT_DISPOSE_TIMEOUT',
        );
      } catch (error) {
        errors.push(error);
      }
    }
    errors.push(...this.lateCleanupErrors);
    this.lateCleanupErrors.length = 0;
  }

  private async disposeRecord(
    record: SessionRecord<TConnection>,
    reason: BrowserTransportDisposalReason,
  ): Promise<void> {
    if (record.disposed) {
      return;
    }
    if (record.disposal) {
      return record.disposal;
    }
    const disposal = this.disposeRaw(record.session, reason).then(() => {
      record.disposed = true;
      this.sessions.delete(record);
      if (this.current === record) {
        this.current = undefined;
      }
    });
    record.disposal = disposal;
    try {
      await disposal;
    } catch (error) {
      record.disposal = undefined;
      throw error;
    }
  }

  private async disposeRaw(
    session: BrowserTransportConnection<TConnection>,
    reason: BrowserTransportDisposalReason,
  ): Promise<void> {
    if (this.completedDisposals.has(session.jti)) {
      return;
    }
    const pending = this.disposalTasks.get(session.jti);
    if (pending) {
      try {
        await this.runBounded(
          () => pending,
          this.options.cleanupTimeoutMs,
          'BROWSER_TRANSPORT_DISPOSE_TIMEOUT',
        );
      } catch (error) {
        if (
          error instanceof BrowserTransportSchedulerError &&
          error.code === 'BROWSER_TRANSPORT_DISPOSE_TIMEOUT'
        ) {
          this.trackLateDisposal(session.jti, pending);
        }
        throw this.toSchedulerError(error, 'BROWSER_TRANSPORT_DISPOSE_FAILED');
      }
      return;
    }

    let actual: Promise<void> | undefined;
    try {
      await this.runBounded(
        (control) => {
          actual = Promise.resolve().then(() =>
            this.dependencies.dispose(this.scope, session, reason, control),
          );
          const task = actual;
          this.disposalTasks.set(session.jti, task);
          void task.then(
            () => {
              this.completedDisposals.add(session.jti);
              if (this.disposalTasks.get(session.jti) === task) {
                this.disposalTasks.delete(session.jti);
              }
            },
            () => {
              if (this.disposalTasks.get(session.jti) === task) {
                this.disposalTasks.delete(session.jti);
              }
            },
          );
          return task;
        },
        this.options.cleanupTimeoutMs,
        'BROWSER_TRANSPORT_DISPOSE_TIMEOUT',
      );
    } catch (error) {
      if (
        actual &&
        error instanceof BrowserTransportSchedulerError &&
        error.code === 'BROWSER_TRANSPORT_DISPOSE_TIMEOUT'
      ) {
        this.trackLateDisposal(session.jti, actual);
      }
      throw this.toSchedulerError(error, 'BROWSER_TRANSPORT_DISPOSE_FAILED');
    }
  }

  private trackLateDisposal(jti: string, task: Promise<void>): void {
    if (this.lateDisposals.has(jti)) {
      return;
    }
    const tracked = task.then(
      () => undefined,
      (error: unknown) => {
        this.lateCleanupErrors.push(error);
      },
    );
    this.lateDisposals.set(jti, tracked);
    void tracked.then(() => {
      if (this.lateDisposals.get(jti) === tracked) {
        this.lateDisposals.delete(jti);
      }
    });
  }

  private scheduleRenewal(expiresAt: string): void {
    this.clearRenewalTimer();
    if (this.dependencies.persistentConnection) return;
    const delay = Math.max(0, Date.parse(expiresAt) - this.now() - this.options.renewBeforeMs);
    this.timer = this.setTimer(() => {
      this.timer = undefined;
      void this.refresh().catch((error: unknown) => {
        this.failureCause ??= this.toSchedulerError(error, 'BROWSER_TRANSPORT_ISSUE_FAILED');
      });
    }, delay);
    this.timer.unref?.();
  }

  private clearRenewalTimer(): void {
    if (this.timer) {
      this.clearTimer(this.timer);
      this.timer = undefined;
    }
  }

  private validateScope(): void {
    if (
      typeof this.scope.tenantId !== 'string' ||
      !this.scope.tenantId.trim() ||
      (this.scope.actor.kind !== 'user' && this.scope.actor.kind !== 'service') ||
      typeof this.scope.actor.id !== 'string' ||
      !this.scope.actor.id.trim() ||
      typeof this.scope.runId !== 'string' ||
      !this.scope.runId.trim() ||
      typeof this.scope.sourceRef !== 'string' ||
      !this.scope.sourceRef.trim() ||
      typeof this.scope.sourceRevision !== 'string' ||
      !this.scope.sourceRevision.trim()
    ) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_SCOPE_INVALID');
    }
  }

  private validateIssuedTransport(issued: IssuedBrowserTransport, issuedAt: number): void {
    const expiresAt = Date.parse(issued?.expiresAt ?? '');
    if (
      typeof issued?.token !== 'string' ||
      !issued.token.trim() ||
      typeof issued.jti !== 'string' ||
      !issued.jti.trim()
    ) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_ISSUE_FAILED');
    }
    if (
      !Number.isFinite(expiresAt) ||
      expiresAt <= this.now() + this.options.renewBeforeMs ||
      expiresAt > issuedAt + this.options.maximumLifetimeMs ||
      this.seenJtis.has(issued.jti)
    ) {
      throw new BrowserTransportSchedulerError(
        this.seenJtis.has(issued.jti)
          ? 'BROWSER_TRANSPORT_JTI_REUSED'
          : 'BROWSER_TRANSPORT_EXPIRY_INVALID',
      );
    }
  }

  private runBounded<T>(
    operation: (control: BrowserTransportControl) => Promise<T>,
    timeoutMs: number,
    timeoutCode: BrowserTransportSchedulerErrorCode,
    parentSignal?: AbortSignal,
    onLate?: (value: T) => Promise<void>,
  ): Promise<T> {
    if (parentSignal?.aborted) {
      return Promise.reject(this.abortError(parentSignal));
    }
    const controller = new AbortController();
    const deadlineAt = this.deadlineAt(timeoutMs);
    const control = { signal: controller.signal, deadlineAt };
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let abortListener: (() => void) | undefined;
    let parentAbort: (() => void) | undefined;
    let lateTracked = false;

    const operationPromise = Promise.resolve().then(() => {
      if (controller.signal.aborted) {
        throw this.abortError(controller.signal);
      }
      return operation(control);
    });

    return new Promise<T>((resolve, reject) => {
      const finish = (callback: () => void) => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer) {
          this.clearTimer(timer);
        }
        if (abortListener) {
          controller.signal.removeEventListener('abort', abortListener);
        }
        if (parentSignal && parentAbort) {
          parentSignal.removeEventListener('abort', parentAbort);
        }
        callback();
      };
      const captureLate = (value: T) => {
        if (!onLate || lateTracked) {
          return;
        }
        lateTracked = true;
        this.trackLateCleanup(Promise.resolve().then(() => onLate(value)));
      };

      abortListener = () => {
        if (onLate && !settled && !lateTracked) {
          lateTracked = true;
          const late = operationPromise.then(
            (value) => onLate(value),
            () => undefined,
          );
          this.trackLateCleanup(late);
        }
        finish(() => reject(this.abortError(controller.signal)));
      };
      controller.signal.addEventListener('abort', abortListener, { once: true });
      if (parentSignal) {
        parentAbort = () => controller.abort(parentSignal.reason);
        parentSignal.addEventListener('abort', parentAbort, { once: true });
      }
      timer = this.setTimer(() => {
        const error = new BrowserTransportSchedulerError(timeoutCode);
        controller.abort(error);
        finish(() => reject(error));
      }, timeoutMs);
      timer.unref?.();

      operationPromise.then(
        (value) => {
          if (settled) {
            captureLate(value);
            return;
          }
          finish(() => resolve(value));
        },
        (error: unknown) => {
          if (!settled) {
            finish(() => reject(error));
          }
        },
      );
    });
  }

  private deadlineAt(timeoutMs: number): string {
    return new Date(this.now() + timeoutMs).toISOString();
  }

  private abortError(signal: AbortSignal): Error {
    return signal.reason instanceof Error
      ? signal.reason
      : new BrowserTransportSchedulerError('BROWSER_TRANSPORT_RUN_ENDED');
  }

  private markFailed(error: BrowserTransportSchedulerError): void {
    if (this.state === 'ending' || this.state === 'ended' || this.state === 'failed') {
      return;
    }
    this.state = 'failed';
    this.failureCause = error;
    this.clearRenewalTimer();
    this.rotationAbort?.abort(error);
    this.reportFailure(error);
  }

  private failClosed(error: BrowserTransportSchedulerError): void {
    this.markFailed(error);
    if (!this.rotation) {
      this.startFailureCleanup();
    }
  }

  private reportFailure(error: BrowserTransportSchedulerError): void {
    if (this.failureReported) {
      return;
    }
    this.failureReported = true;
    try {
      this.dependencies.onFailure(this.scope, error);
    } catch (callbackError) {
      this.failureCleanupError = callbackError;
    }
  }

  private startFailureCleanup(): void {
    if (!this.failureCleanup) {
      const cleanup = this.end('failed');
      this.failureCleanup = cleanup;
      void cleanup.then(
        () => undefined,
        (error: unknown) => {
          this.failureCleanupError = error;
          if (this.failureCleanup === cleanup) {
            this.failureCleanup = undefined;
          }
        },
      );
    }
  }

  private trackLateCleanup(task: Promise<void>): void {
    const tracked = task.then(
      () => undefined,
      (error: unknown) => {
        this.lateCleanupErrors.push(error);
      },
    );
    this.lateCleanupTasks.add(tracked);
    void tracked.then(() => this.lateCleanupTasks.delete(tracked));
  }

  private totalInFlight(): number {
    let total = 0;
    for (const record of this.sessions) {
      total += record.inFlight;
    }
    return total;
  }

  private notifyDrainWaiters(): void {
    if (this.totalInFlight() !== 0) {
      return;
    }
    for (const resolve of this.drainWaiters) {
      resolve();
    }
    this.drainWaiters.clear();
  }

  private toSchedulerError(
    error: unknown,
    fallback: BrowserTransportSchedulerErrorCode,
  ): BrowserTransportSchedulerError {
    return error instanceof BrowserTransportSchedulerError
      ? error
      : new BrowserTransportSchedulerError(fallback, error);
  }
}
