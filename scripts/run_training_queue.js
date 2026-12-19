#!/usr/bin/env node
/**
 * Sequential Training Queue Runner for Smart Operation Training Studio.
 * Executes multiple queued studio jobs one by one so they share active.lock safely.
 * Usage: node scripts/run_training_queue.js <jobId1> [jobId2 ...]
 */

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

// Ignore SIGINT so pm2 restart saqr-web never interrupts a running training queue
process.on('SIGINT', () => {});

const SAQR_ROOT = process.env.SAQR_ROOT || path.resolve(__dirname, '..');
const STUDIO_DIR = path.join(SAQR_ROOT, 'storage', 'training_studio');
const JOBS_DIR = path.join(STUDIO_DIR, 'jobs');
const LOCK_FILE = path.join(STUDIO_DIR, 'active.lock');
const PYTHON_BIN = process.env.PYTHON_BIN || path.join(SAQR_ROOT, '.venv', 'bin', 'python');
const TRAIN_SCRIPT = path.join(SAQR_ROOT, 'scripts', 'train_custom_studio.py');

const jobIds = process.argv.slice(2).filter((id) => /^[a-zA-Z0-9_-]{4,64}$/.test(id));
if (jobIds.length === 0) {
  process.exit(0);
}

function updateJobJson(jobId, patch) {
  const jobPath = path.join(JOBS_DIR, jobId, 'job.json');
  if (!fs.existsSync(jobPath)) return;
  try {
    const cur = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
    Object.assign(cur, patch, { updatedAt: new Date().toISOString() });
    fs.writeFileSync(jobPath, JSON.stringify(cur, null, 2), 'utf8');
  } catch {}
}

function runSingleJob(jobId) {
  return new Promise((resolve) => {
    const jobDir = path.join(JOBS_DIR, jobId);
    const logPath = path.join(jobDir, 'train.log');
    fs.mkdirSync(jobDir, { recursive: true });
    const logFd = fs.openSync(logPath, 'a');

    const child = spawn(PYTHON_BIN, ['-u', TRAIN_SCRIPT, '--job-id', jobId], {
      cwd: SAQR_ROOT,
      stdio: ['ignore', logFd, logFd],
    });
    fs.closeSync(logFd);

    if (child.pid) {
      updateJobJson(jobId, { pid: child.pid, status: 'preparing' });
      try {
        fs.writeFileSync(
          LOCK_FILE,
          JSON.stringify({ jobId, pid: child.pid, createdAt: new Date().toISOString() }),
          'utf8'
        );
      } catch {}
    }

    child.on('error', (err) => {
      updateJobJson(jobId, { status: 'failed', error: err.message });
      resolve();
    });

    child.on('close', () => {
      resolve();
    });
  });
}

(async () => {
  for (const jobId of jobIds) {
    // Skip if job was cancelled while queued
    const jobPath = path.join(JOBS_DIR, jobId, 'job.json');
    if (fs.existsSync(jobPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(jobPath, 'utf8'));
        if (meta.status === 'cancelled') continue;
      } catch {}
    }
    await runSingleJob(jobId);
  }
  try {
    if (fs.existsSync(LOCK_FILE)) fs.unlinkSync(LOCK_FILE);
  } catch {}
})();
