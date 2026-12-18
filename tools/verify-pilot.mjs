#!/usr/bin/env node
// Separate pilot diagnostic verification script implementing exact §§2.2, 4.2-4.3, 5.1-5.2 recipes.
// Zero real team IDs, series IDs, hashes, or expected counts are embedded in source (§8.1, §9).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertLicenseValid } from '../local/expiry.mjs';
import { ALLOWED_STARTER_PATTERNS, resolveCacheDir, resolveDataDir, resolveStarterChild } from '../local/paths.mjs';
import { loadIndexes, resolveSquadPresets } from '../local/indexes.mjs';
import { loadSeriesSupplement, streamZstdJsonl } from '../local/stream.mjs';
import { SeriesReducer } from '../local/reducer.mjs';
import { computeCellIncidence } from '../engine/incidence.mjs';
import { extractImpactLabels } from '../engine/labels.mjs';
import { evaluateImpactRows, fitHybridModel, splitSeriesChronologically } from '../engine/fit.mjs';
import { computeCalibrationRadius } from '../engine/uncertainty.mjs';
import { summarizeWeaponPossession } from '../engine/possession.mjs';
import { summarizeAngleWindows } from '../engine/angles.mjs';

const TARGET_IMPACT_ABILITIES = ['snake-bite', 'paint-shells', 'shock-bolt', 'showstopper'];

/**
 * Run pilot reduction for one dynamically resolved squad preset (§2.2).
 * Retains final valid games and finished round attempts with freeze end, round end, and winner,
 * excluding mismatched round IDs or reversed attempts (`!`), preserving feed order.
 *
 * @param {string} dataDir
 * @param {{ league: string, teamId: string, teamName: string, series: any[] }} preset
 */
async function reducePresetPilot(dataDir, preset) {
  const retainedRounds = [];
  const orderedSeriesIds = [];
  let rawEnvelopes = 0;
  let rawEvents = 0;
  let fullFlags = 0;
  let timestampReversals = 0;
  let finalGames = 0;
  let suppInGrid = 0;
  let suppOutsideGrid = 0;

  for (const sMeta of preset.series) {
    orderedSeriesIds.push(sMeta.seriesId);
    const eventsPath = resolveStarterChild(dataDir, sMeta.file, ALLOWED_STARTER_PATTERNS.valEvents);
    const suppPath = sMeta.abilitySupplement
      ? resolveStarterChild(dataDir, sMeta.abilitySupplement, ALLOWED_STARTER_PATTERNS.valSupplement, {
          mustExist: false
        })
      : null;
    const supplement = await loadSeriesSupplement(suppPath);
    suppInGrid += supplement.inGridRows;
    suppOutsideGrid += supplement.outsideGrid.length;

    const whitelist = new Set(sMeta.validGames.map((g) => g.gameId));
    const reducer = new SeriesReducer({
      seriesId: sMeta.seriesId,
      eventName: sMeta.event,
      scheduledStart: sMeta.scheduledStart,
      supplement,
      validGameWhitelist: whitelist,
      strictSpanCap: false // §2.2 uses source `ok` flag directly
    });

    await streamZstdJsonl(
      eventsPath,
      (env, meta) => {
        reducer.processEnvelope(env, meta.rawLine);
      },
      { computeHash: false }
    );

    const reduced = reducer.finish();
    for (const sess of reduced.sessions) {
      rawEnvelopes += sess.envelopes;
      rawEvents += sess.events;
      fullFlags += sess.fullFlags;
      timestampReversals += sess.timestampReversals;
      if (!sess.valid) continue;
      for (const g of sess.games) {
        finalGames++;
        for (const r of g.rounds) {
          if (r.mismatchRoundId) continue;
          retainedRounds.push({
            ...r,
            league: sMeta.event || preset.league,
            scheduledStart: sMeta.scheduledStart
          });
        }
      }
    }
  }

  return {
    league: preset.league,
    teamId: preset.teamId,
    seriesCount: preset.series.length,
    orderedSeriesIds,
    finalGames,
    rawEnvelopes,
    rawEvents,
    fullFlags,
    timestampReversals,
    suppInGrid,
    suppOutsideGrid,
    retainedRounds
  };
}

/**
 * Run §2.2 Lotus Defender Vyse prep Shear anchor query on a cohort.
 * @param {Awaited<ReturnType<typeof reducePresetPilot>>} cohort
 */
function runAnchorQuery(cohort) {
  const eligible = cohort.retainedRounds.filter((r) => {
    if (String(r.map).toLowerCase() !== 'lotus') return false;
    return (r.actors ?? []).some(
      (a) => a.team === cohort.teamId && a.side === 'defender' && String(a.agent).toLowerCase() === 'vyse'
    );
  });

  const prepared = eligible.map((r) => {
    const vyse = r.actors.find(
      (a) => a.team === cohort.teamId && a.side === 'defender' && String(a.agent).toLowerCase() === 'vyse'
    );
    const qualifyingCasts = (r.casts ?? [])
      .filter((c) => c.actorId === vyse.id && c.phase === 'prep' && String(c.ability).toLowerCase() === 'shear')
      .map((c) => ({
        eventId: c.eventId,
        actorId: c.actorId,
        ability: 'shear',
        tMs: c.tMs,
        ordinal: c.ordinal,
        xyCm: c.quality?.rawPosCm ?? null,
        eligibleSpatial: Boolean(c.quality?.q === 'ok' && c.quality?.rawPosCm && !c.quality?.outOfBounds)
      }));

    return {
      key: r.key,
      seriesId: r.seriesId,
      gameId: r.gameId,
      patch: r.patch,
      scheduledStart: r.scheduledStart,
      winnerTeamId: r.winnerTeamId,
      focalTeamId: cohort.teamId,
      bounds: r.bounds,
      qualifyingCasts
    };
  });

  const inc = computeCellIncidence({ eligibleRounds: prepared, cellSizeCm: 800 });
  const top = inc.cells[0] ?? null;

  // Sensitivity check: 6 m (600 cm) circle at the top cell center (§2.2.3)
  let circle6mHits = 0;
  if (top) {
    for (const r of prepared) {
      const hit = r.qualifyingCasts.some(
        (c) =>
          c.eligibleSpatial &&
          c.xyCm &&
          Math.hypot(c.xyCm.x - top.centerCm.x, c.xyCm.y - top.centerCm.y) <= 600
      );
      if (hit) circle6mHits++;
    }
  }

  return {
    eligible: inc.eligible,
    tracked: inc.observed,
    topCell: top ? top.cell : null,
    topCellHits: top ? top.stat.hits : 0,
    topCellSeries: top ? top.stat.series : 0,
    circle6mHits
  };
}

/**
 * Run §4.2-4.3 chronological split impact-zone reproduction for a cohort.
 * @param {Awaited<ReturnType<typeof reducePresetPilot>>} cohort
 */
function runImpactBench(cohort) {
  const nSeries = cohort.orderedSeriesIds.length;
  // Chronological split (~53% fit / ~27% cal / remainder test -> 10/5/4 for 19 series, 4/2/3 for 9 series)
  const nFit = Math.floor(nSeries * 0.53);
  const nCal = Math.floor(nSeries * 0.27);
  const split = splitSeriesChronologically(cohort.orderedSeriesIds, {
    counts: [nFit, nCal, nSeries - nFit - nCal]
  });

  const { labels } = extractImpactLabels(cohort.retainedRounds, {
    abilities: TARGET_IMPACT_ABILITIES,
    mode: 'pilot'
  });

  const results = {};
  for (const ab of TARGET_IMPACT_ABILITIES) {
    const abRows = labels.filter((l) => l.ability === ab);
    const fitRows = abRows.filter((l) => split.fitSeries.has(l.seriesId));
    const calRows = abRows.filter((l) => split.calSeries.has(l.seriesId));
    const testRows = abRows.filter((l) => split.testSeries.has(l.seriesId));

    const model = fitHybridModel(fitRows, { weighted: true });
    const calEval = evaluateImpactRows(calRows, model);
    const testEval = evaluateImpactRows(testRows, model);
    const r95 = computeCalibrationRadius(
      calEval.residuals.map((r) => r.hybridErrM),
      0.95
    );
    const testInsideR95 =
      r95.radiusM !== null
        ? testEval.residuals.filter((r) => r.hybridErrM <= r95.radiusM).length
        : null;

    results[ab] = {
      nFit: fitRows.length,
      nCal: calRows.length,
      nTest: testRows.length,
      originRmseM: testEval.originRmseM !== null ? Number(testEval.originRmseM.toFixed(2)) : null,
      rayRmseM: testEval.rayRmseM !== null ? Number(testEval.rayRmseM.toFixed(2)) : null,
      hybridRmseM: testEval.hybridRmseM !== null ? Number(testEval.hybridRmseM.toFixed(2)) : null,
      killTestN: testEval.killN,
      killRmseM: testEval.killHybridRmseM !== null ? Number(testEval.killHybridRmseM.toFixed(2)) : null,
      r95M: r95.radiusM !== null ? Number(r95.radiusM.toFixed(2)) : null,
      testInsideR95
    };
  }
  return results;
}

/**
 * Run §5.1 & §5.2 Operator/Odin self-scout and angle/contact benchmarks for a cohort.
 * @param {Awaited<ReturnType<typeof reducePresetPilot>>} cohort
 */
function runWeaponBench(cohort) {
  const selfOp = summarizeWeaponPossession({
    rounds: cohort.retainedRounds,
    teamId: cohort.teamId,
    side: 'defender',
    weaponId: 'operator'
  });
  const selfOdin = summarizeWeaponPossession({
    rounds: cohort.retainedRounds,
    teamId: cohort.teamId,
    side: 'defender',
    weaponId: 'odin'
  });
  const selfOpAngles = summarizeAngleWindows({
    rounds: cohort.retainedRounds,
    teamId: cohort.teamId,
    side: 'defender',
    weaponId: 'operator',
    checkContinuousContacts: false
  });
  const oppOpAngles = summarizeAngleWindows({
    rounds: cohort.retainedRounds,
    excludeTeamId: cohort.teamId,
    side: 'defender',
    weaponId: 'operator',
    checkContinuousContacts: false
  });
  const oppOdinAngles = summarizeAngleWindows({
    rounds: cohort.retainedRounds,
    excludeTeamId: cohort.teamId,
    side: 'defender',
    weaponId: 'odin',
    checkContinuousContacts: false
  });

  return {
    selfDefOpTeam: `${selfOp.team.hits}/${selfOp.team.eligible}`,
    selfDefOpWinsWith: `${selfOp.withWin.hits}/${selfOp.withWin.eligible}`,
    selfDefOpWinsWithout: `${selfOp.withoutWin.hits}/${selfOp.withoutWin.eligible}`,
    selfDefOpPrimaryAgent: selfOp.primaryAgents[0] ?? null,
    selfDefOdinTeam: `${selfOdin.team.hits}/${selfOdin.team.eligible}`,
    selfDefOpRich: `${selfOp.rich.hits}/${selfOp.rich.eligible}`,
    selfDefOpLow: `${selfOp.low.hits}/${selfOp.low.eligible}`,
    selfOpWindows: selfOpAngles.windows.map((w) => ({
      bin: w.bin,
      forward: w.forward,
      observable: w.observable,
      atRisk: w.atRisk,
      firstContact: w.firstContact
    })),
    selfOpNeverContact: selfOpAngles.neverContact,
    oppOpWindows: oppOpAngles.windows.map((w) => ({
      bin: w.bin,
      forward: w.forward,
      observable: w.observable,
      atRisk: w.atRisk
    })),
    oppOpRawMidDipPp:
      oppOpAngles.rawMidDipPp !== null ? Number(oppOpAngles.rawMidDipPp.toFixed(2)) : null,
    oppOdinWindows: oppOdinAngles.windows.map((w) => ({
      bin: w.bin,
      forward: w.forward,
      observable: w.observable,
      atRisk: w.atRisk
    }))
  };
}

/**
 * Compare computed metrics against an external (outside-git) expected-values JSON if supplied.
 * @param {any} computed
 * @param {any} expected
 * @param {number} [tolM=0.02]
 */
function compareWithExternalExpectations(computed, expected, tolM = 0.02) {
  const failures = [];
  const checkExact = (label, actual, exp) => {
    if (actual !== exp) failures.push(`${label}: expected ${exp}, got ${actual}`);
  };
  const checkTol = (label, actual, exp) => {
    if (exp === null && actual === null) return;
    if (typeof actual !== 'number' || typeof exp !== 'number' || Math.abs(actual - exp) > tolM) {
      failures.push(`${label}: expected ${exp} +/- ${tolM}, got ${actual}`);
    }
  };

  for (const key of ['vct', 'gc']) {
    if (!expected[key]) continue;
    const c = computed[key];
    const e = expected[key];
    if (e.retainedRounds != null) checkExact(`${key}.retainedRounds`, c.retainedRounds, e.retainedRounds);
    if (e.anchor) {
      checkExact(`${key}.anchor.eligible`, c.anchor.eligible, e.anchor.eligible);
      checkExact(`${key}.anchor.tracked`, c.anchor.tracked, e.anchor.tracked);
      checkExact(`${key}.anchor.topCellHits`, c.anchor.topCellHits, e.anchor.topCellHits);
      checkExact(`${key}.anchor.circle6mHits`, c.anchor.circle6mHits, e.anchor.circle6mHits);
    }
    if (e.impact) {
      for (const [ab, expAb] of Object.entries(e.impact)) {
        const actAb = c.impact[ab];
        checkExact(`${key}.impact.${ab}.nFit`, actAb.nFit, expAb.nFit);
        checkExact(`${key}.impact.${ab}.nCal`, actAb.nCal, expAb.nCal);
        checkExact(`${key}.impact.${ab}.nTest`, actAb.nTest, expAb.nTest);
        checkTol(`${key}.impact.${ab}.originRmseM`, actAb.originRmseM, expAb.originRmseM);
        checkTol(`${key}.impact.${ab}.rayRmseM`, actAb.rayRmseM, expAb.rayRmseM);
        checkTol(`${key}.impact.${ab}.hybridRmseM`, actAb.hybridRmseM, expAb.hybridRmseM);
        if (expAb.r95M !== undefined) checkTol(`${key}.impact.${ab}.r95M`, actAb.r95M, expAb.r95M);
      }
    }
  }
  return failures;
}

async function main() {
  const dataDir = resolveDataDir();
  const cacheDir = resolveCacheDir({ create: false });
  assertLicenseValid({ dataDir, cacheDir, requireLicenseFile: true });
  const indexes = loadIndexes(dataDir);
  const presets = resolveSquadPresets(indexes);

  const startedAt = Date.now();
  const vctCohort = await reducePresetPilot(dataDir, presets.vct);
  const gcCohort = await reducePresetPilot(dataDir, presets.gc);

  const computed = {
    vct: {
      seriesCount: vctCohort.seriesCount,
      finalGames: vctCohort.finalGames,
      retainedRounds: vctCohort.retainedRounds.length,
      anchor: runAnchorQuery(vctCohort),
      impact: runImpactBench(vctCohort),
      weapons: runWeaponBench(vctCohort)
    },
    gc: {
      seriesCount: gcCohort.seriesCount,
      finalGames: gcCohort.finalGames,
      retainedRounds: gcCohort.retainedRounds.length,
      anchor: runAnchorQuery(gcCohort),
      impact: runImpactBench(gcCohort),
      weapons: runWeaponBench(gcCohort)
    }
  };

  // Structural invariant checks (always run)
  const invariantFailures = [];
  for (const k of ['vct', 'gc']) {
    const c = computed[k];
    if (c.retainedRounds <= 0) invariantFailures.push(`${k}: zero retained rounds`);
    if (c.anchor.topCellHits > c.anchor.tracked || c.anchor.tracked > c.anchor.eligible) {
      invariantFailures.push(`${k}: anchor support hierarchy violated`);
    }
    for (const w of c.weapons.selfOpWindows) {
      if (w.forward > w.observable || w.observable > w.atRisk) {
        invariantFailures.push(`${k}: window invariant violated in ${w.bin}`);
      }
    }
  }

  // Optional external expectations comparison (held outside git)
  const expArgIdx = process.argv.indexOf('--expected-file');
  const expPath =
    expArgIdx >= 0 ? process.argv[expArgIdx + 1] : process.env.HALFSTEP_PILOT_EXPECTATIONS || null;
  let expectationFailures = [];
  if (expPath && fs.existsSync(expPath)) {
    const expected = JSON.parse(fs.readFileSync(expPath, 'utf8'));
    expectationFailures = compareWithExternalExpectations(computed, expected, 0.02);
  }

  const allFailures = [...invariantFailures, ...expectationFailures];
  const verbose = process.argv.includes('--verbose');

  const report = {
    tool: 'verify-pilot',
    status: allFailures.length === 0 ? 'PASS' : 'FAIL',
    elapsedMs: Date.now() - startedAt,
    cohortsVerified: 2,
    structuralChecksPassed: invariantFailures.length === 0,
    externalExpectationsChecked: Boolean(expPath && fs.existsSync(expPath)),
    failures: allFailures
  };

  if (verbose) {
    report.localDiagnostics = computed;
  }

  console.log(JSON.stringify(report, null, 2));
  if (allFailures.length > 0) process.exitCode = 1;
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  main().catch((err) => {
    console.error(JSON.stringify({ tool: 'verify-pilot', status: 'ERROR', code: err.code ?? 'CORRUPT', message: err.message }));
    process.exitCode = 1;
  });
}
