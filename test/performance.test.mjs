import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { runBench } from '../tools/bench.mjs';
import { buildPublic } from '../tools/build-public.mjs';

test('Performance targets: warm query p95 <= 100 ms and 60fps playback lookup p95 <= 10 ms', async () => {
  const metrics = await runBench();
  assert.ok(metrics.warmQueryP95Ms <= 100, `Warm query p95 ${metrics.warmQueryP95Ms} ms > 100 ms`);
  assert.ok(metrics.replayFrameP95Ms <= 10, `Replay frame p95 ${metrics.replayFrameP95Ms} ms > 10 ms`);
  assert.equal(metrics.replayFrames, 1800);
});

test('Public build is strictly isolated and produces identical SHA-256 across rebuilds', () => {
  const tmp1 = fs.mkdtempSync(path.join(os.tmpdir(), 'halfstep-dist-a-'));
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'halfstep-dist-b-'));
  try {
    const m1 = buildPublic({ outDir: tmp1 });
    const m2 = buildPublic({ outDir: tmp2 });

    assert.equal(m1.buildSha256, m2.buildSha256, 'Back-to-back builds must match SHA-256 identically');
    assert.deepEqual(m1.files, m2.files);
    assert.equal(fs.existsSync(path.join(tmp1, 'adapters', 'loopback.mjs')), false);
    assert.ok(fs.existsSync(path.join(tmp1, 'index.html')));
    assert.ok(fs.existsSync(path.join(tmp1, 'fiction', 'create.mjs')));
  } finally {
    fs.rmSync(tmp1, { recursive: true, force: true });
    fs.rmSync(tmp2, { recursive: true, force: true });
  }
});
