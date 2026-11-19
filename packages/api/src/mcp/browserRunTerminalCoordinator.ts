import type {
  BrowserTransportCompletionReceipt,
  BrowserTransportSchedulerError as BrowserTransportSchedulerErrorType,
  BrowserTransportTerminalWorkReceipt,
  BrowserRunTransportScheduler,
} from './browserTransportScheduler';
import type { CapabilityRunEndReason } from './capabilityHub';
import { BrowserTransportSchedulerError } from './browserTransportScheduler';

type Scheduler = Pick<
  BrowserRunTransportScheduler<unknown>,
  'prepareEnd' | 'disposeAfterHub' | 'finishRecoveredCleanup'
>;

/** Stable run terminal; each disposal attempt must honor its own cleanup signal. */
type CoordinatedEnd = {
  hubFinished: Promise<unknown>;
  completed: Promise<void>;
  dispose: (cleanupSignal: AbortSignal) => Promise<void>;
};

export type BrowserRunTerminalRuntime = {
  beginCoordinatedEnd: (
    reason: CapabilityRunEndReason,
    cleanupSignal: AbortSignal,
  ) => CoordinatedEnd;
  waitForPendingTerminalWork: (signal: AbortSignal) => Promise<void>;
};

export type BrowserRunTerminalCoordinatorDependencies = {
  scheduler: Scheduler;
  runtime: BrowserRunTerminalRuntime;
  /** Must persist the job's terminal failure and use its generation epoch as a fence. */
  failJob: (error: BrowserTransportSchedulerErrorType) => Promise<void>;
};

/**
 * Coordinates one Browser source in one server-owned run. Failure notification and terminal
 * cleanup are deliberately separate: failJob may enter the job cleanup hook, which calls finish
 * again. finish is single-flight and never waits for failJob, preventing recursive deadlock.
 */
export class BrowserRunTerminalCoordinator {
  private endingReason: CapabilityRunEndReason | undefined;
  private finishPromise: Promise<BrowserTransportCompletionReceipt> | undefined;
  private failurePromise: Promise<void> | undefined;
  private coordinatedEnd: CoordinatedEnd | undefined;
  private terminalReceipt: BrowserTransportTerminalWorkReceipt | undefined;

  constructor(private readonly dependencies: BrowserRunTerminalCoordinatorDependencies) {}

  /** Single-flight adapter for BrowserRunTransportScheduler.onFailure. */
  public notifyJobFailure(error: BrowserTransportSchedulerErrorType): Promise<void> {
    this.failurePromise ??= Promise.resolve().then(() => this.dependencies.failJob(error));
    return this.failurePromise;
  }

  /**
   * Drain this source before starting run terminal work, then dispose both ownership layers.
   * The caller supplies the bounded cleanup signal created by the server-owned job lifecycle.
   */
  public finish(
    reason: CapabilityRunEndReason,
    cleanupSignal: AbortSignal,
  ): Promise<BrowserTransportCompletionReceipt> {
    if (this.endingReason != null && this.endingReason !== reason) {
      return Promise.reject(new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID'));
    }
    if (this.finishPromise) {
      return this.finishPromise;
    }

    this.endingReason = reason;
    const finishPromise = this.finishOnce(reason, cleanupSignal);
    this.finishPromise = finishPromise;
    void finishPromise.catch(() => {
      if (this.finishPromise === finishPromise) {
        this.finishPromise = undefined;
      }
    });
    return finishPromise;
  }

  /** Recover disposal after a separately verified close using the same sealed run. */
  public async finishRecoveredCleanup(
    reason: CapabilityRunEndReason,
    signal: AbortSignal,
  ): Promise<void> {
    if (this.endingReason !== reason)
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_STATE_INVALID');
    // Drain the original receipt first, including any operation that outlived its first timeout.
    try {
      await this.finish(reason, signal);
      return;
    } catch (error) {
      if (signal.aborted) throw error;
    }
    await this.dependencies.scheduler.finishRecoveredCleanup(reason);
  }

  private async finishOnce(
    reason: CapabilityRunEndReason,
    cleanupSignal: AbortSignal,
  ): Promise<BrowserTransportCompletionReceipt> {
    await this.dependencies.scheduler.prepareEnd(reason);

    this.coordinatedEnd ??= this.dependencies.runtime.beginCoordinatedEnd(reason, cleanupSignal);
    const terminal = this.coordinatedEnd;
    const terminalReceipt = (this.terminalReceipt ??= Object.freeze({
      hubFinished: terminal.hubFinished,
      waitForPendingTerminalWork: (signal: AbortSignal) =>
        this.dependencies.runtime.waitForPendingTerminalWork(signal),
    }));

    // Start each disposal with this attempt's signal. Runtime disposal can be retried after an
    // abort, while the Hub terminal promise and its one-use cleanup receipt remain single-flight.
    const runtimeDisposal = Promise.resolve().then(() => terminal.dispose(cleanupSignal));
    const schedulerDisposal = Promise.resolve().then(() =>
      this.dependencies.scheduler.disposeAfterHub(reason, terminalReceipt),
    );
    const [schedulerResult, runtimeResult] = await Promise.allSettled([
      schedulerDisposal,
      runtimeDisposal,
    ]);
    const failures: unknown[] = [];
    if (schedulerResult.status === 'rejected') {
      failures.push(schedulerResult.reason);
    }
    if (runtimeResult.status === 'rejected') {
      failures.push(runtimeResult.reason);
    }
    // `completed` can remain pending after an aborted disposal attempt. Observe it only after the
    // current disposal succeeds; a failed attempt must return so its caller can retry with a new
    // cleanup signal.
    if (runtimeResult.status === 'fulfilled') {
      const completedResult = await Promise.allSettled([terminal.completed]);
      if (completedResult[0].status === 'rejected') {
        failures.push(completedResult[0].reason);
      }
    }
    if (
      failures.length === 1 ||
      (failures.length > 1 && failures.every((failure) => failure === failures[0]))
    ) {
      throw failures[0];
    }
    if (failures.length > 1) {
      throw new AggregateError(failures, 'Browser run terminal cleanup failed');
    }
    if (schedulerResult.status !== 'fulfilled') throw schedulerResult.reason;
    const receipt = schedulerResult.value;
    if (
      receipt.reason !== reason ||
      receipt.terminalWorkSettled !== true ||
      receipt.transportDisposed !== true
    ) {
      throw new BrowserTransportSchedulerError('BROWSER_TRANSPORT_CLEANUP_FAILED');
    }
    return receipt;
  }
}
