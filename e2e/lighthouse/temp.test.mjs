import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import test from 'node:test';
import {
  assertReportCapacity,
  createAttemptTemp,
  createReportDirectory,
  finishAttemptTemp,
  finalizeCompletedReports,
  prepareCompletedReports,
  removeEmptyAttemptTemp,
  retireCompletedReports,
  withAuditArtifacts,
} from './temp.ts';

const { finalizeLighthouseRun } = createRequire(import.meta.url)('../setup/playwright.js');

function completeReports(directory, runs) {
  const token = randomUUID();
  prepareCompletedReports(directory, runs, token);
  finalizeCompletedReports(path.dirname(directory), token);
}

test('invalid limits do not retire any completed reports', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-temp-test-'));
  const dirs = Array.from({ length: 4 }, () => fs.mkdtempSync(path.join(root, 'run-')));
  try {
    for (const dir of dirs) {
      fs.writeFileSync(path.join(dir, 'lhr-1.report.json'), 'json');
      fs.writeFileSync(path.join(dir, 'lhr-1.report.html'), 'html');
      completeReports(dir, 1);
    }
    assert.throws(() => createReportDirectory(root, { maxRuns: 0, maxBytes: 1000 }), /Invalid/);
    assert.equal(
      dirs.every((dir) => fs.existsSync(dir)),
      true,
    );
  } finally {
    for (const dir of dirs) {
      for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
      fs.rmdirSync(dir);
    }
    fs.rmdirSync(root);
  }
});

test('an unfinalized run remains protected until the outer runner confirms success', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-temp-test-'));
  const run = fs.mkdtempSync(path.join(root, 'run-'));
  const token = randomUUID();
  try {
    fs.writeFileSync(path.join(run, 'lhr-1.report.json'), 'json');
    fs.writeFileSync(path.join(run, 'lhr-1.report.html'), 'html');
    prepareCompletedReports(run, 1, token);
    finalizeLighthouseRun(1, root, token);
    retireCompletedReports(root, 0);
    assert.equal(fs.existsSync(run), true);
    finalizeLighthouseRun(0, root, token);
    retireCompletedReports(root, 0);
    assert.equal(fs.existsSync(run), false);
  } finally {
    if (fs.existsSync(run)) {
      for (const name of fs.readdirSync(run)) fs.unlinkSync(path.join(run, name));
      fs.rmdirSync(run);
    }
    fs.rmdirSync(root);
  }
});

test('does not finalize reports changed after scenario validation', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-temp-test-'));
  const run = fs.mkdtempSync(path.join(root, 'run-'));
  const token = randomUUID();
  try {
    fs.writeFileSync(path.join(run, 'lhr-1.report.json'), 'json');
    fs.writeFileSync(path.join(run, 'lhr-1.report.html'), 'html');
    prepareCompletedReports(run, 1, token);
    fs.writeFileSync(path.join(run, 'lhr-1.report.json'), 'changed');
    assert.throws(() => finalizeLighthouseRun(0, root, token), /could not be verified/);
    retireCompletedReports(root, 0);
    assert.equal(fs.readFileSync(path.join(run, 'lhr-1.report.json'), 'utf8'), 'changed');
  } finally {
    for (const name of fs.readdirSync(run)) fs.unlinkSync(path.join(run, name));
    fs.rmdirSync(run);
    fs.rmdirSync(root);
  }
});

test('retires only verified completed reports and preserves changed or unknown files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-temp-test-'));
  const dirs = Array.from({ length: 5 }, () => fs.mkdtempSync(path.join(root, 'run-')));
  try {
    dirs.forEach((dir, index) => {
      fs.writeFileSync(path.join(dir, 'lhr-1.report.json'), `json-${index}`);
      fs.writeFileSync(path.join(dir, 'lhr-1.report.html'), `html-${index}`);
      completeReports(dir, 1);
    });
    fs.writeFileSync(path.join(dirs[3], 'unknown.txt'), 'keep');
    fs.writeFileSync(path.join(dirs[4], 'lhr-1.report.json'), 'changed');
    retireCompletedReports(root, 1);
    assert.equal(dirs.slice(0, 3).filter((dir) => fs.existsSync(dir)).length, 1);
    assert.equal(fs.readFileSync(path.join(dirs[3], 'unknown.txt'), 'utf8'), 'keep');
    assert.equal(fs.readFileSync(path.join(dirs[4], 'lhr-1.report.json'), 'utf8'), 'changed');
  } finally {
    for (const dir of dirs) {
      if (!fs.existsSync(dir)) continue;
      for (const name of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, name));
      fs.rmdirSync(dir);
    }
    fs.rmdirSync(root);
  }
});

test('cannot mark a run with a residual profile as completed', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-temp-test-'));
  const report = path.join(root, 'lhr-1.report.json');
  const html = path.join(root, 'lhr-1.report.html');
  const residual = path.join(root, 'chrome-temp-residual');
  try {
    fs.writeFileSync(report, 'json');
    fs.writeFileSync(html, 'html');
    fs.mkdirSync(residual);
    assert.throws(() => prepareCompletedReports(root, 1, randomUUID()), /unexpected files/);
    assert.equal(fs.existsSync(residual), true);
  } finally {
    fs.rmdirSync(residual);
    fs.unlinkSync(report);
    fs.unlinkSync(html);
    fs.rmdirSync(root);
  }
});

test('detects quota exceeded during a run before another attempt starts', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-temp-test-'));
  const limits = { maxRuns: 10, maxBytes: 5 };
  const run = createReportDirectory(root, limits);
  const report = path.join(run, 'lhr-1.report.json');
  try {
    fs.writeFileSync(report, '12345');
    assert.throws(() => assertReportCapacity(root, limits), /quota reached/);
    assert.throws(() => createReportDirectory(root, limits), /quota reached/);
    assert.equal(fs.readFileSync(report, 'utf8'), '12345');
  } finally {
    fs.unlinkSync(report);
    fs.rmdirSync(run);
    fs.rmdirSync(root);
  }
});

test('stops creating reports at the run limit while preserving residual data', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-temp-test-'));
  const run = createReportDirectory(root, { maxRuns: 1, maxBytes: 1000 });
  const residual = path.join(run, 'profile.lock');
  try {
    fs.writeFileSync(residual, 'test');
    assert.throws(
      () => createReportDirectory(root, { maxRuns: 1, maxBytes: 1000 }),
      /quota reached/,
    );
    assert.equal(fs.readFileSync(residual, 'utf8'), 'test');
    assert.equal(fs.existsSync(path.join(root, '.quota.lock')), false);
  } finally {
    fs.unlinkSync(residual);
    fs.rmdirSync(run);
    fs.rmdirSync(root);
  }
});

test('frees quota by retiring a verified completed run', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-temp-test-'));
  const limits = { maxRuns: 1, maxBytes: 1000 };
  const first = createReportDirectory(root, limits);
  let next;
  try {
    fs.writeFileSync(path.join(first, 'lhr-1.report.json'), 'json');
    fs.writeFileSync(path.join(first, 'lhr-1.report.html'), 'html');
    completeReports(first, 1);
    next = createReportDirectory(root, limits);
    assert.equal(fs.existsSync(first), false);
    assert.equal(fs.existsSync(next), true);
  } finally {
    if (next) fs.rmdirSync(next);
    if (fs.existsSync(first)) {
      for (const name of fs.readdirSync(first)) fs.unlinkSync(path.join(first, name));
      fs.rmdirSync(first);
    }
    fs.rmdirSync(root);
  }
});

test('stops creating reports at the byte limit without deleting existing files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-temp-test-'));
  const existing = path.join(root, 'existing.report.json');
  try {
    fs.writeFileSync(existing, '12345');
    assert.throws(() => createReportDirectory(root, { maxRuns: 10, maxBytes: 5 }), /quota reached/);
    assert.equal(fs.readFileSync(existing, 'utf8'), '12345');
  } finally {
    fs.unlinkSync(existing);
    fs.rmdirSync(root);
  }
});

test('attempt and cleanup errors remain visible through outer artifact cleanup', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-temp-test-'));
  const headers = path.join(root, 'headers.json');
  const attempt = createAttemptTemp(root);
  const marker = path.join(attempt, 'profile.lock');
  try {
    fs.writeFileSync(marker, 'test');
    await assert.rejects(
      withAuditArtifacts(
        headers,
        root,
        'synthetic-cookie',
        async () => {
          finishAttemptTemp(
            attempt,
            { ok: false, error: new Error('synthetic-cookie') },
            () => '[redacted]',
          );
        },
        () => '[redacted]',
      ),
      (error) => {
        assert.equal(error instanceof AggregateError, true);
        assert.equal(error.errors.length, 2);
        assert.match(String(error.errors), /temporary directory was not removed/);
        assert.equal(String(error.errors).includes('synthetic-cookie'), false);
        return true;
      },
    );
    assert.equal(fs.existsSync(headers), false);
  } finally {
    fs.unlinkSync(marker);
    fs.rmdirSync(attempt);
    fs.rmdirSync(root);
  }
});

test('preserves both attempt and cleanup failures without exposing execution details', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-temp-test-'));
  const attempt = createAttemptTemp(root);
  const marker = path.join(attempt, 'profile.lock');
  try {
    fs.writeFileSync(marker, 'test');
    assert.throws(
      () =>
        finishAttemptTemp(
          attempt,
          { ok: false, error: new Error('synthetic-cookie') },
          () => '[redacted]',
        ),
      (error) => {
        assert.equal(error instanceof AggregateError, true);
        assert.equal(error.errors.length, 2);
        assert.equal(String(error.errors).includes('synthetic-cookie'), false);
        assert.match(String(error.errors), /temporary directory was not removed/);
        return true;
      },
    );
    assert.equal(fs.existsSync(marker), true);
  } finally {
    fs.unlinkSync(marker);
    fs.rmdirSync(attempt);
    fs.rmdirSync(root);
  }
});

test('setup failure removes created headers and redacts reports', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-artifacts-test-'));
  const headers = path.join(root, 'headers.json');
  const report = path.join(root, 'lhr-1.report.json');
  const cookie = 'synthetic-cookie';
  try {
    await assert.rejects(
      withAuditArtifacts(
        headers,
        root,
        cookie,
        async () => {
          fs.writeFileSync(report, cookie);
          throw new Error('setup failed');
        },
        () => 'setup failed',
      ),
      /setup failed/,
    );
    assert.equal(fs.existsSync(headers), false);
    assert.equal(fs.readFileSync(report, 'utf8'), '[redacted]');
  } finally {
    fs.unlinkSync(report);
    fs.rmdirSync(root);
  }
});

test('header removal failure does not prevent report redaction', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-artifacts-test-'));
  const headers = path.join(root, 'headers.json');
  const report = path.join(root, 'lhr-1.report.json');
  try {
    await assert.rejects(
      withAuditArtifacts(
        headers,
        root,
        'synthetic-cookie',
        async () => {
          fs.unlinkSync(headers);
          fs.mkdirSync(headers);
          fs.writeFileSync(report, 'synthetic-cookie');
        },
        () => 'failed',
      ),
      /could not remove temporary headers/,
    );
    assert.equal(fs.readFileSync(report, 'utf8'), '[redacted]');
  } finally {
    fs.rmdirSync(headers);
    fs.unlinkSync(report);
    fs.rmdirSync(root);
  }
});

test('reports execution and cleanup failures without exposing the execution error', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-artifacts-test-'));
  const headers = path.join(root, 'headers.json');
  try {
    await assert.rejects(
      withAuditArtifacts(
        headers,
        root,
        'synthetic-cookie',
        async () => {
          fs.unlinkSync(headers);
          fs.mkdirSync(headers);
          throw new Error('synthetic-cookie');
        },
        () => '[redacted]',
      ),
      (error) => {
        assert.equal(error instanceof AggregateError, true);
        assert.equal(error.errors.length, 2);
        assert.equal(String(error.errors).includes('synthetic-cookie'), false);
        return true;
      },
    );
  } finally {
    fs.rmdirSync(headers);
    fs.rmdirSync(root);
  }
});

test('a report redaction failure does not prevent header removal or other redaction', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-artifacts-test-'));
  const headers = path.join(root, 'headers.json');
  const badReport = path.join(root, 'bad.report.json');
  const report = path.join(root, 'good.report.html');
  try {
    await assert.rejects(
      withAuditArtifacts(
        headers,
        root,
        'synthetic-cookie',
        async () => {
          fs.mkdirSync(badReport);
          fs.writeFileSync(report, 'synthetic-cookie');
        },
        () => 'failed',
      ),
      /could not redact a report/,
    );
    assert.equal(fs.existsSync(headers), false);
    assert.equal(fs.readFileSync(report, 'utf8'), '[redacted]');
  } finally {
    fs.rmdirSync(badReport);
    fs.unlinkSync(report);
    fs.rmdirSync(root);
  }
});

test('does not remove a pre-existing headers file', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-artifacts-test-'));
  const headers = path.join(root, 'headers.json');
  try {
    fs.writeFileSync(headers, 'existing');
    await assert.rejects(
      withAuditArtifacts(
        headers,
        root,
        'synthetic-cookie',
        async () => {},
        () => 'failed',
      ),
    );
    assert.equal(fs.readFileSync(headers, 'utf8'), 'existing');
  } finally {
    fs.unlinkSync(headers);
    fs.rmdirSync(root);
  }
});

test('a new report directory does not remove earlier reports or residual files', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-temp-test-'));
  const previous = createReportDirectory(root);
  const residual = path.join(previous, 'profile.lock');
  let next;
  try {
    fs.writeFileSync(residual, 'previous');
    next = createReportDirectory(root);
    assert.notEqual(next, previous);
    assert.equal(fs.readFileSync(residual, 'utf8'), 'previous');
  } finally {
    fs.unlinkSync(residual);
    if (next) fs.rmdirSync(next);
    fs.rmdirSync(previous);
    fs.rmdirSync(root);
  }
});

test('removes an empty attempt directory', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-temp-test-'));
  try {
    const attempt = createAttemptTemp(root);
    assert.equal(path.dirname(attempt), root);
    removeEmptyAttemptTemp(attempt);
    assert.equal(fs.existsSync(attempt), false);
  } finally {
    fs.rmdirSync(root);
  }
});

test('reports and preserves a directory containing a residual profile', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lighthouse-temp-test-'));
  const attempt = createAttemptTemp(root);
  const marker = path.join(attempt, 'profile.lock');
  try {
    fs.writeFileSync(marker, 'test');
    assert.throws(() => removeEmptyAttemptTemp(attempt), /temporary directory was not removed/);
    assert.equal(fs.readFileSync(marker, 'utf8'), 'test');
  } finally {
    fs.unlinkSync(marker);
    fs.rmdirSync(attempt);
    fs.rmdirSync(root);
  }
});
