#!/usr/bin/env node
// Corpus metadata integrity, path canonicalization, and cache audit script (§3.2, §8.1).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertLicenseValid } from '../local/expiry.mjs';
import {
  ALLOWED_STARTER_PATTERNS,
  checkDiskBudget,
  resolveCacheDir,
  resolveDataDir,
  resolveStarterChild
} from '../local/paths.mjs';
import { loadIndexes, resolveSquadPresets } from '../local/indexes.mjs';
import { loadManifest } from '../local/compact.mjs';

async function main() {
  const dataDir = resolveDataDir();
  const cacheDir = resolveCacheDir();
  assertLicenseValid({ dataDir, cacheDir, requireLicenseFile: true });

  const indexes = loadIndexes(dataDir);
  const presets = resolveSquadPresets(indexes);

  let eventFilesExist = 0;
  let eventFilesMissing = 0;
  let supplementFilesExist = 0;
  let supplementFilesMissing = 0;
  let pathViolations = 0;

  for (const s of indexes.seriesList) {
    try {
      const p = resolveStarterChild(dataDir, s.file, ALLOWED_STARTER_PATTERNS.valEvents, { mustExist: false });
      if (fs.existsSync(p)) eventFilesExist++;
      else eventFilesMissing++;
    } catch {
      pathViolations++;
    }

    if (s.abilitySupplement) {
      try {
        const sp = resolveStarterChild(
          dataDir,
          s.abilitySupplement,
          ALLOWED_STARTER_PATTERNS.valSupplement,
          { mustExist: false }
        );
        if (fs.existsSync(sp)) supplementFilesExist++;
        else supplementFilesMissing++;
      } catch {
        pathViolations++;
      }
    }
  }

  const manifest = loadManifest(cacheDir);
  const budget = checkDiskBudget(cacheDir);
  const cachedSeries = Object.keys(manifest.entries).length;

  const ok =
    pathViolations === 0 &&
    eventFilesMissing === 0 &&
    supplementFilesMissing === 0 &&
    budget.ok &&
    presets.vct.series.length > 0 &&
    presets.gc.series.length > 0;

  console.log(
    JSON.stringify(
      {
        tool: 'verify-corpus',
        status: ok ? 'PASS' : 'FAIL',
        presetsResolved: 2,
        metadataValid: indexes.summary.indexedSeries > 0 && indexes.summary.validSeriesCount > 0,
        allIndexedFilesPresent: eventFilesMissing === 0 && supplementFilesMissing === 0,
        pathViolations,
        cacheScope: manifest.scope,
        cachedSeries,
        cacheUsedMiB: budget.usedCacheMiB,
        diskFreeMiB: budget.freeMiB,
        budgetOk: budget.ok
      },
      null,
      2
    )
  );

  if (!ok) process.exitCode = 1;
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  main().catch((err) => {
    console.error(JSON.stringify({ tool: 'verify-corpus', status: 'ERROR', code: err.code ?? 'CORRUPT', message: err.message }));
    process.exitCode = 1;
  });
}
