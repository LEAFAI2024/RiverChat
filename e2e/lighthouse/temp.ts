import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export interface ReportLimits {
  maxRuns: number;
  maxBytes: number;
}

const DEFAULT_REPORT_LIMITS: ReportLimits = { maxRuns: 10, maxBytes: 100 * 1024 * 1024 };
const COMPLETE_MARKER = '.lighthouse-complete.json';
const KEEP_COMPLETED_RUNS = 3;

export class AttemptAndCleanupError extends AggregateError {}
export class ReportQuotaError extends Error {}

type CompletedFile = { name: string; sha256: string };
type CompletedRun = { version: 1; completedAt: number; files: CompletedFile[] };

function fileHash(filename: string): string {
  return createHash('sha256').update(fs.readFileSync(filename)).digest('hex');
}

function pendingMarker(token: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(token)) {
    throw new Error('Invalid Lighthouse invocation ID');
  }
  return `.lighthouse-pending-${token}.json`;
}

/** Prepare an exact, clean set of reports for finalization after the runner exits. */
export function prepareCompletedReports(directory: string, runs: number, token: string): void {
  const pending = pendingMarker(token);
  if (!Number.isSafeInteger(runs) || runs < 1) throw new Error('Invalid Lighthouse report count');
  const names = Array.from({ length: runs }, (_, index) => [
    `lhr-${index + 1}.report.json`,
    `lhr-${index + 1}.report.html`,
  ]).flat();
  const actual = fs.readdirSync(directory);
  if (actual.length !== names.length || names.some((name) => !actual.includes(name))) {
    throw new Error(`Lighthouse run has unexpected files: ${directory}`);
  }
  const files = names.map((name) => {
    const filename = path.join(directory, name);
    if (!fs.lstatSync(filename).isFile()) throw new Error(`Invalid Lighthouse report: ${filename}`);
    return { name, sha256: fileHash(filename) };
  });
  const marker: CompletedRun = { version: 1, completedAt: Date.now(), files };
  fs.writeFileSync(path.join(directory, pending), JSON.stringify(marker), { flag: 'wx' });
}

function completedRun(directory: string, markerName = COMPLETE_MARKER): CompletedRun | null {
  try {
    const entries = fs.readdirSync(directory, { withFileTypes: true });
    const markerEntry = entries.find((entry) => entry.name === markerName);
    if (!markerEntry?.isFile()) return null;
    const marker = JSON.parse(fs.readFileSync(path.join(directory, markerName), 'utf8'));
    if (
      marker.version !== 1 ||
      !Number.isSafeInteger(marker.completedAt) ||
      !Array.isArray(marker.files) ||
      marker.files.length === 0
    )
      return null;
    const names = new Set<string>();
    for (const file of marker.files) {
      if (
        typeof file.name !== 'string' ||
        !/^lhr-[1-9]\d*\.report\.(json|html)$/.test(file.name) ||
        typeof file.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(file.sha256) ||
        names.has(file.name)
      )
        return null;
      names.add(file.name);
      const entry = entries.find((item) => item.name === file.name);
      if (!entry?.isFile() || fileHash(path.join(directory, file.name)) !== file.sha256)
        return null;
    }
    if (names.size % 2 !== 0) return null;
    for (let index = 1; index <= names.size / 2; index++) {
      if (!names.has(`lhr-${index}.report.json`) || !names.has(`lhr-${index}.report.html`)) {
        return null;
      }
    }
    if (entries.length !== names.size + 1) return null;
    return marker;
  } catch {
    return null;
  }
}

/** Only the outer runner calls this after the entire Playwright process succeeds. */
export function finalizeCompletedReports(root: string, token: string): void {
  const pending = pendingMarker(token);
  const matches = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('run-'))
    .map((entry) => path.join(root, entry.name))
    .filter((directory) => fs.existsSync(path.join(directory, pending)));
  if (matches.length !== 1 || !completedRun(matches[0], pending)) {
    throw new Error('Lighthouse completed report could not be verified');
  }
  fs.renameSync(path.join(matches[0], pending), path.join(matches[0], COMPLETE_MARKER));
}

/** Retire only verified complete reports; unknown and failed directories are never touched. */
export function retireCompletedReports(root: string, keep = KEEP_COMPLETED_RUNS): void {
  const completed = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('run-'))
    .map((entry) => ({
      directory: path.join(root, entry.name),
      marker: completedRun(path.join(root, entry.name)),
    }))
    .filter((item): item is { directory: string; marker: CompletedRun } => item.marker !== null)
    .sort((a, b) => b.marker.completedAt - a.marker.completedAt);
  for (const { directory } of completed.slice(keep)) {
    const marker = completedRun(directory);
    if (!marker) continue;
    for (const file of marker.files) fs.unlinkSync(path.join(directory, file.name));
    fs.unlinkSync(path.join(directory, COMPLETE_MARKER));
    fs.rmdirSync(directory);
  }
}

export function configuredReportLimits(): ReportLimits {
  const runs = process.env.LIGHTHOUSE_MAX_REPORT_RUNS;
  const bytes = process.env.LIGHTHOUSE_MAX_REPORT_BYTES;
  return {
    maxRuns: runs === undefined ? DEFAULT_REPORT_LIMITS.maxRuns : Number(runs),
    maxBytes: bytes === undefined ? DEFAULT_REPORT_LIMITS.maxBytes : Number(bytes),
  };
}

function validateReportLimits(limits: ReportLimits): void {
  if (
    !Number.isSafeInteger(limits.maxRuns) ||
    limits.maxRuns < 1 ||
    !Number.isSafeInteger(limits.maxBytes) ||
    limits.maxBytes < 1
  ) {
    throw new Error('Invalid Lighthouse report limits');
  }
}

function reportBytes(entry: string): number {
  const stat = fs.lstatSync(entry);
  if (stat.isSymbolicLink())
    throw new Error(`Lighthouse report quota cannot inspect a link: ${entry}`);
  if (stat.isFile()) return stat.size;
  if (!stat.isDirectory()) throw new Error(`Lighthouse report quota cannot inspect: ${entry}`);
  return fs.readdirSync(entry).reduce((sum, name) => sum + reportBytes(path.join(entry, name)), 0);
}

/** Refuse a new run when retained reports or residuals reach the configured limit. */
export function assertReportCapacity(
  root: string,
  limits: ReportLimits = configuredReportLimits(),
  reserveRun = false,
): void {
  validateReportLimits(limits);
  const entries = fs.readdirSync(root, { withFileTypes: true });
  const runs = entries.filter(
    (entry) => entry.isDirectory() && entry.name.startsWith('run-'),
  ).length;
  const bytes = entries.reduce((sum, entry) => sum + reportBytes(path.join(root, entry.name)), 0);
  if (runs + (reserveRun ? 1 : 0) > limits.maxRuns || bytes >= limits.maxBytes) {
    throw new ReportQuotaError(
      `Lighthouse report quota reached in ${root}; inspect retained reports and residuals`,
    );
  }
}

/** Keep earlier reports and failed attempts separate from each new run. */
export function createReportDirectory(root: string, limits?: ReportLimits): string {
  const effectiveLimits = limits ?? configuredReportLimits();
  validateReportLimits(effectiveLimits);
  fs.mkdirSync(root, { recursive: true });
  if (fs.lstatSync(root).isSymbolicLink()) {
    throw new Error(`Lighthouse report root must not be a link: ${root}`);
  }
  const lock = path.join(root, '.quota.lock');
  fs.mkdirSync(lock);
  try {
    // Verify the full root is inspectable before retiring any completed report.
    reportBytes(root);
    let keep = KEEP_COMPLETED_RUNS;
    retireCompletedReports(root, keep);
    for (;;) {
      try {
        assertReportCapacity(root, effectiveLimits, true);
        break;
      } catch (error) {
        if (!(error instanceof ReportQuotaError) || keep === 0) throw error;
        retireCompletedReports(root, --keep);
      }
    }
    return fs.mkdtempSync(path.join(root, 'run-'));
  } finally {
    fs.rmdirSync(lock);
  }
}

/** Isolate each Lighthouse attempt so cleanup can be checked without touching other profiles. */
export function createAttemptTemp(reportDirectory: string): string {
  return fs.mkdtempSync(path.join(reportDirectory, 'chrome-temp-'));
}

/** Remove only an empty attempt directory. Leave any residual data for inspection. */
export function removeEmptyAttemptTemp(directory: string): void {
  try {
    fs.rmdirSync(directory);
  } catch (error) {
    throw new Error(`Lighthouse temporary directory was not removed: ${directory}`, {
      cause: error,
    });
  }
}

/** Preserve both failure categories without exposing unsanitized execution errors. */
export function finishAttemptTemp(
  directory: string,
  outcome: { ok: true } | { ok: false; error: unknown },
  describeFailure: (error: unknown) => string,
): void {
  try {
    removeEmptyAttemptTemp(directory);
  } catch (cleanupError) {
    if (outcome.ok === false) {
      throw new AttemptAndCleanupError(
        [new Error(describeFailure(outcome.error)), cleanupError],
        'Lighthouse attempt and temporary directory cleanup failed',
      );
    }
    throw cleanupError;
  }
}

/** Remove headers and redact reports independently, without exposing their contents in errors. */
export function cleanupAuditArtifacts(
  headersFile: string,
  reportDirectory: string,
  cookie: string,
  removeHeaders = true,
): void {
  const failures: string[] = [];
  if (removeHeaders) {
    try {
      fs.rmSync(headersFile, { force: true });
    } catch {
      failures.push('could not remove temporary headers');
    }
  }

  let files: string[] = [];
  try {
    files = fs.readdirSync(reportDirectory);
  } catch {
    failures.push('could not read the report directory');
  }
  for (const file of files) {
    if (!/\.report\.(json|html)$/.test(file)) continue;
    try {
      const filename = path.join(reportDirectory, file);
      const content = fs.readFileSync(filename, 'utf8');
      fs.writeFileSync(filename, cookie ? content.replaceAll(cookie, '[redacted]') : content);
    } catch {
      failures.push('could not redact a report');
    }
  }
  if (failures.length) throw new Error(`Lighthouse cleanup failed: ${failures.join('; ')}`);
}

/** Always clean after an attempted header write, including setup failures. */
export async function withAuditArtifacts<T>(
  headersFile: string,
  reportDirectory: string,
  cookie: string,
  run: () => Promise<T>,
  describeFailure: (error: unknown) => string,
): Promise<T> {
  let outcome: { ok: true; value: T } | { ok: false; error: unknown };
  let headersCreated = false;
  try {
    const fd = fs.openSync(headersFile, 'wx', 0o600);
    headersCreated = true;
    try {
      fs.writeFileSync(fd, JSON.stringify({ Cookie: cookie }));
    } finally {
      fs.closeSync(fd);
    }
    outcome = { ok: true, value: await run() };
  } catch (error) {
    outcome = { ok: false, error };
  }
  try {
    cleanupAuditArtifacts(headersFile, reportDirectory, cookie, headersCreated);
  } catch (error) {
    if (outcome.ok === false) {
      throw new AggregateError(
        [
          outcome.error instanceof AttemptAndCleanupError
            ? outcome.error
            : new Error(describeFailure(outcome.error)),
          error,
        ],
        'Lighthouse execution and cleanup failed',
      );
    }
    throw error;
  }
  if (outcome.ok === false) {
    if (outcome.error instanceof AttemptAndCleanupError) throw outcome.error;
    throw new Error(describeFailure(outcome.error));
  }
  return outcome.value;
}
