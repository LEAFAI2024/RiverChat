const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const workflowPath = path.resolve(__dirname, '../.github/workflows/retry-docker-builds.yml');
const workflow = fs.readFileSync(workflowPath, 'utf8');
const cancelledBranch = workflow.match(
  /          if \[ "\$cancelled_jobs" -gt 0 \]; then\r?\n((?:            .*\r?\n)+)          fi/,
);

assert.ok(cancelledBranch, 'workflow must contain the cancelled-jobs decision');

const bashCandidates =
  process.platform === 'win32'
    ? [
        process.env.GIT_BASH_PATH,
        process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'Git', 'bin', 'bash.exe'),
        process.env['ProgramFiles(x86)'] &&
          path.join(process.env['ProgramFiles(x86)'], 'Git', 'bin', 'bash.exe'),
        process.env.LOCALAPPDATA &&
          path.join(process.env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe'),
      ].filter(Boolean)
    : ['/bin/bash'];
const bashPath = bashCandidates.find((candidate) => fs.existsSync(candidate));

assert.ok(bashPath, 'Git Bash is required to execute the workflow decision branch');

test('cancelled build jobs fail with review evidence and are not retried automatically', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'retry-docker-builds-'));
  const summaryPath = path.join(directory, 'summary.md').replaceAll('\\', '/');

  try {
    const script = `if [ "$cancelled_jobs" -gt 0 ]; then\n${cancelledBranch[1]}fi\nprintf '%s' RETRY_DISPATCH_REACHED`;
    const result = spawnSync(bashPath, ['--noprofile', '--norc', '-c', script], {
      env: {
        ...process.env,
        cancelled_jobs: '2',
        GITHUB_STEP_SUMMARY: summaryPath,
      },
      encoding: 'utf8',
    });

    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stdout, /BUILD_RETRY_NEEDS_REVIEW/);
    assert.doesNotMatch(result.stdout, /RETRY_DISPATCH_REACHED/);
    assert.match(fs.readFileSync(summaryPath, 'utf8'), /original build remains unsuccessful/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('non-cancelled failures retry only failed jobs', () => {
  assert.match(workflow, /if \[ "\$cancelled_jobs" -gt 0 \]; then[\s\S]*?exit 1\s+fi\s+endpoint="rerun-failed-jobs"/);
  assert.doesNotMatch(workflow, /endpoint="rerun"/);
  assert.match(workflow, /actions\/runs\/\$\{RUN_ID\}\/\$\{endpoint\}/);
});
