#!/usr/bin/env node
/**
 * Reproducible Halfstep web/fiction performance benchmark (§7.3).
 * Measures real query latency and 30s @ 60Hz (1,800 frame) 10-actor playback lookup timings.
 */

import { performance } from 'node:perf_hooks';
import { createFictionAdapter } from '../web/adapters/fiction.mjs';
import { indexRoundSamples, samplePlayerAt } from '../web/cursor.mjs';
import { createCamera } from '../web/camera.mjs';

function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

export async function runBench() {
  const coldT0 = performance.now();
  const adapter = createFictionAdapter(2627);
  const initialView = await adapter.queryView({ team: 'northline', map: 'quarry', layer: 'origin' }, 1);
  const coldQueryMs = performance.now() - coldT0;

  // Warm query filter sweep (50 iterations across varied dimensions)
  const warmTimes = [];
  const queries = [
    { team: 'northline', map: 'quarry', layer: 'origin' },
    { team: 'northline', map: 'quarry', layer: 'hold', weapons: ['long-rifle'] },
    { team: 'northline', map: 'quarry', layer: 'origin', patches: ['11.04'] },
    { team: 'northline', map: 'quarry', layer: 'origin', opponents: ['vesper'] },
    { team: 'northline', map: 'foundry', layer: 'origin' },
  ];
  for (let i = 0; i < 50; i += 1) {
    const t0 = performance.now();
    await adapter.queryView(queries[i % queries.length], i + 2);
    warmTimes.push(performance.now() - t0);
  }

  // 30 s @ 60 Hz (1,800 frames) x 10 actors replay evaluation + world-to-screen projection
  const rep = await adapter.getReplay(initialView.marks[0].evidence[0], 1, initialView.digest);
  const indexed = indexRoundSamples(rep.round);
  const camera = createCamera(rep.round.bounds, 1440, 776, 44);

  // Warmup
  for (let f = 0; f < 60; f += 1) {
    const tMs = f * (1000 / 60);
    for (const actor of rep.round.actors) {
      const pose = samplePlayerAt(indexed.byPlayer.get(actor.id), tMs);
      if (pose.xy) camera.mmToScreen(pose.xy);
    }
  }

  const frameTimes = [];
  for (let f = 0; f < 1800; f += 1) {
    const t0 = performance.now();
    const tMs = f * (1000 / 60);
    for (const actor of rep.round.actors) {
      const pose = samplePlayerAt(indexed.byPlayer.get(actor.id), tMs);
      if (pose.xy) camera.mmToScreen(pose.xy);
    }
    frameTimes.push(performance.now() - t0);
  }

  return {
    v: 1,
    seed: 2627,
    coldQueryMs: Number(coldQueryMs.toFixed(3)),
    warmQueryP50Ms: Number(percentile(warmTimes, 50).toFixed(3)),
    warmQueryP95Ms: Number(percentile(warmTimes, 95).toFixed(3)),
    replayFrames: frameTimes.length,
    replayFrameP50Ms: Number(percentile(frameTimes, 50).toFixed(4)),
    replayFrameP95Ms: Number(percentile(frameTimes, 95).toFixed(4)),
    replayFrameMaxMs: Number(Math.max(...frameTimes).toFixed(4)),
  };
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('bench.mjs')) {
  const result = await runBench();
  console.log(JSON.stringify(result, null, 2));
}
