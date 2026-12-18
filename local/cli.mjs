#!/usr/bin/env node
// Local CLI for Halfstep: `pilot`, `ingest`, `serve`, `status` (§8.1, §9).

import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { assertLicenseValid } from './expiry.mjs';
import {
  ALLOWED_STARTER_PATTERNS,
  checkDiskBudget,
  resolveCacheDir,
  resolveDataDir,
  resolveStarterChild
} from './paths.mjs';
import { loadIndexes, resolveSquadPresets } from './indexes.mjs';
import { hashFileSha256, loadSeriesSupplement, streamZstdJsonl } from './stream.mjs';
import { SeriesReducer } from './reducer.mjs';
import {
  compactSeriesPayload,
  computeSeriesMetadataSha256,
  isShardFresh,
  loadManifest,
  removeManifestEntry,
  saveManifest,
  writeCompactShard
} from './compact.mjs';
import { createLocalServer } from './serve.mjs';

/**
 * Ingest a list of series sequentially (1 writer) into external private compact shards (§9).
 * @param {{
 *   dataDir: string,
 *   cacheDir: string,
 *   seriesEntries: any[],
 *   scope: 'partial' | 'complete',
 *   force?: boolean
 * }} params
 */
export async function ingestSeriesBatch(params) {
  const { dataDir, cacheDir, seriesEntries, scope } = params;
  const manifest = loadManifest(cacheDir);
  const quarantinedIds = new Set(Array.isArray(manifest.quarantinedSeries) ? manifest.quarantinedSeries : []);

  const startedAt = Date.now();
  let processed = 0;
  let resumed = 0;
  let quarantined = 0;
  let validSeries = 0;
  let invalidSeries = 0;
  let totalValidGames = 0;
  let totalRetainedRounds = 0;
  let totalSessions = 0;
  let peakRssBytes = process.memoryUsage().rss;
  const target = seriesEntries.length;

  const trackRss = () => {
    const cur = process.memoryUsage().rss;
    if (cur > peakRssBytes) peakRssBytes = cur;
  };

  const quarantineSeries = (seriesId) => {
    quarantined++;
    quarantinedIds.add(seriesId);
    removeManifestEntry(cacheDir, manifest, seriesId);
  };

  for (const seriesMeta of seriesEntries) {
    let eventsPath;
    let suppPath = null;
    try {
      eventsPath = resolveStarterChild(dataDir, seriesMeta.file, ALLOWED_STARTER_PATTERNS.valEvents);
      if (seriesMeta.abilitySupplement) {
        suppPath = resolveStarterChild(
          dataDir,
          seriesMeta.abilitySupplement,
          ALLOWED_STARTER_PATTERNS.valSupplement,
          { mustExist: false }
        );
      }
    } catch {
      quarantineSeries(seriesMeta.seriesId);
      continue;
    }

    let inputSha256;
    let supplementSha256;
    try {
      inputSha256 = await hashFileSha256(eventsPath);
      supplementSha256 = suppPath ? await hashFileSha256(suppPath).catch(() => null) : null;
    } catch {
      quarantineSeries(seriesMeta.seriesId);
      continue;
    }

    const metadataSha256 = computeSeriesMetadataSha256(seriesMeta);
    if (!params.force && isShardFresh(cacheDir, manifest, seriesMeta.seriesId, inputSha256, supplementSha256, metadataSha256)) {
      const entry = manifest.entries[seriesMeta.seriesId];
      quarantinedIds.delete(seriesMeta.seriesId);
      resumed++;
      totalValidGames += entry.validGames ?? 0;
      totalRetainedRounds += entry.retainedRounds ?? 0;
      if ((entry.validGames ?? 0) > 0) validSeries++;
      else invalidSeries++;
      processed++;
      continue;
    }

    let supplement;
    try {
      supplement = await loadSeriesSupplement(suppPath);
    } catch {
      quarantineSeries(seriesMeta.seriesId);
      continue;
    }
    const whitelist = new Set(seriesMeta.validGames.map((g) => g.gameId));
    const reducer = new SeriesReducer({
      seriesId: seriesMeta.seriesId,
      eventName: seriesMeta.event,
      scheduledStart: seriesMeta.scheduledStart,
      supplement,
      validGameWhitelist: whitelist
    });

    try {
      await streamZstdJsonl(
        eventsPath,
        (env, meta) => {
          reducer.processEnvelope(env, meta.rawLine);
        },
        { computeHash: false }
      );
    } catch {
      quarantineSeries(seriesMeta.seriesId);
      continue;
    }

    const reduced = reducer.finish();
    totalSessions += reduced.sessions.length;
    const compact = compactSeriesPayload(reduced);
    const entry = writeCompactShard(cacheDir, manifest, seriesMeta.seriesId, compact, {
      inputSha256,
      supplementSha256,
      metadataSha256
    });
    quarantinedIds.delete(seriesMeta.seriesId);
    totalValidGames += entry.validGames;
    totalRetainedRounds += entry.retainedRounds;
    if (entry.validGames > 0) validSeries++;
    else invalidSeries++;
    processed++;
    trackRss();

    if (params.progress && (processed % 50 === 0 || processed === target)) {
      manifest.quarantinedSeries = Array.from(quarantinedIds).sort();
      manifest.scope = 'partial';
      saveManifest(cacheDir, manifest);
      const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000);
      const newlyDone = Math.max(1, processed - resumed);
      const remaining = target - processed - quarantined;
      const etaSec = Math.round((elapsedSec / newlyDone) * Math.max(0, remaining));
      const b = checkDiskBudget(cacheDir);
      process.stderr.write(
        `[ingest] ${processed + quarantined}/${target} (valid=${validSeries} invalid=${invalidSeries} quar=${quarantined} games=${totalValidGames} rounds=${totalRetainedRounds} cache=${b.usedCacheMiB}MiB free=${b.freeMiB}MiB rssPeak=${Math.round(peakRssBytes / (1024 * 1024))}MiB eta=${etaSec}s)\n`
      );
    }
  }

  manifest.quarantinedSeries = Array.from(quarantinedIds).sort();
  manifest.scope =
    scope === 'complete' && quarantined === 0 && processed === target && manifest.quarantinedSeries.length === 0
      ? 'complete'
      : 'partial';
  saveManifest(cacheDir, manifest);
  trackRss();
  const budget = checkDiskBudget(cacheDir);
  const elapsedMs = Date.now() - startedAt;

  return {
    scope: manifest.scope,
    targetSeries: target,
    processed,
    resumed,
    quarantined,
    validSeries,
    invalidSeries,
    totalSessions,
    totalValidGames,
    totalRetainedRounds,
    elapsedMs,
    peakRssMiB: Math.round((peakRssBytes / (1024 * 1024)) * 100) / 100,
    corpusDigestPrefix: manifest.corpusDigest ? manifest.corpusDigest.slice(0, 12) : null,
    budget
  };
}

function parseCliArgs(argv) {
  const args = argv.slice(2);
  const cmd = args[0] ?? 'status';
  const flags = {};
  for (let i = 1; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (next && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    }
  }
  return { cmd, flags };
}

async function main() {
  const { cmd, flags } = parseCliArgs(process.argv);
  const dataDir = resolveDataDir();
  const cacheDir = resolveCacheDir({ create: true });
  assertLicenseValid({ dataDir, cacheDir, requireLicenseFile: true });

  if (cmd === 'pilot') {
    const indexes = loadIndexes(dataDir);
    const presets = resolveSquadPresets(indexes);
    const pilotSeries = [...presets.vct.series, ...presets.gc.series];
    const seen = new Set();
    const uniquePilotSeries = pilotSeries.filter((s) => {
      if (seen.has(s.seriesId)) return false;
      seen.add(s.seriesId);
      return true;
    });

    const summary = await ingestSeriesBatch({
      dataDir,
      cacheDir,
      seriesEntries: uniquePilotSeries,
      scope: 'partial',
      force: Boolean(flags.force)
    });

    console.log(
      JSON.stringify(
        {
          command: 'pilot',
          status: 'PASS',
          scope: summary.scope,
          note: 'Partial coverage (two focal squad presets only). Run ingest --all for full corpus.',
          presetsResolved: 2,
          seriesProcessed: summary.processed,
          seriesResumed: summary.resumed,
          quarantined: summary.quarantined,
          validGamesCommitted: summary.totalValidGames,
          retainedRoundsCommitted: summary.totalRetainedRounds,
          elapsedMs: summary.elapsedMs,
          cacheUsedMiB: summary.budget.usedCacheMiB,
          diskFreeMiB: summary.budget.freeMiB
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === 'ingest') {
    const indexes = loadIndexes(dataDir);
    const limit = flags.limit ? Number(flags.limit) : indexes.seriesList.length;
    const batch = indexes.seriesList.slice(0, limit);
    const summary = await ingestSeriesBatch({
      dataDir,
      cacheDir,
      seriesEntries: batch,
      scope: batch.length === indexes.seriesList.length ? 'complete' : 'partial',
      force: Boolean(flags.force),
      progress: true
    });
    console.log(
      JSON.stringify(
        {
          command: 'ingest',
          status: 'PASS',
          scope: summary.scope,
          seriesProcessed: summary.processed,
          seriesResumed: summary.resumed,
          validSeries: summary.validSeries,
          invalidSeries: summary.invalidSeries,
          quarantined: summary.quarantined,
          totalSessions: summary.totalSessions,
          validGamesCommitted: summary.totalValidGames,
          retainedRoundsCommitted: summary.totalRetainedRounds,
          elapsedMs: summary.elapsedMs,
          peakRssMiB: summary.peakRssMiB,
          cacheUsedMiB: summary.budget.usedCacheMiB,
          diskFreeMiB: summary.budget.freeMiB
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === 'serve') {
    const host = String(flags.host ?? '127.0.0.1');
    const port = flags.port !== undefined ? Number(flags.port) : 4173;
    const srv = createLocalServer({ host, port, dataDir, cacheDir });
    const info = await srv.listen();
    console.log(
      JSON.stringify({
        command: 'serve',
        status: 'LISTENING',
        url: `http://${info.host}:${info.port}/`,
        scope: loadManifest(cacheDir).scope
      })
    );
    return;
  }

  if (cmd === 'status') {
    const manifest = loadManifest(cacheDir);
    const budget = checkDiskBudget(cacheDir);
    console.log(
      JSON.stringify(
        {
          command: 'status',
          scope: manifest.scope,
          cachedSeries: Object.keys(manifest.entries).length,
          cacheUsedMiB: budget.usedCacheMiB,
          diskFreeMiB: budget.freeMiB,
          budgetOk: budget.ok
        },
        null,
        2
      )
    );
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  process.exitCode = 1;
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  main().catch((err) => {
    console.error(JSON.stringify({ status: 'ERROR', code: err.code ?? 'CORRUPT', message: err.message }));
    process.exitCode = 1;
  });
}
