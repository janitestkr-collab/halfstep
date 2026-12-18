import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createFictionCorpus,
  reduceOriginMarks,
  reduceWeaponProfile,
  solveAnalyticalProjectile,
} from '../fiction/create.mjs';
import { ANALYTICAL_PROJECTILE_SPEC } from '../fiction/scenes.mjs';
import { createFictionAdapter } from '../web/adapters/fiction.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Seed 2627 generates exact 14/20 West Cut setups and Pair 1 vs 15', async () => {
  const corpus = createFictionCorpus(2627);
  const quarryRounds = corpus.rounds.filter((r) => r.map === 'quarry' && r.actors.some((a) => a.team === 'northline'));
  assert.equal(quarryRounds.length, 20);

  const marks = reduceOriginMarks(quarryRounds, 'quarry', 'northline');
  assert.ok(marks.length >= 2);
  const top = marks[0];

  assert.deepEqual(top.cell, [2, 5]);
  assert.equal(top.stat.hits, 14);
  assert.equal(top.stat.eligible, 20);
  assert.equal(top.stat.observed, 20);
  assert.equal(top.stat.unknown, 0);
  assert.equal(top.stat.series, 4);
  assert.equal(top.evidence.length, 14);
  assert.equal(top.exceptions.length, 6);

  const primaryRound = corpus.byKey.get(top.evidence[0].round);
  const exceptionRound = corpus.byKey.get(top.exceptions[0].round);
  assert.equal(primaryRound.number, 1);
  assert.equal(exceptionRound.number, 15);
});

test('Seed 2627 generates exact 8/10, 1/10, 2/8 forward holds via formation reducer and Pair 1 vs 9', () => {
  const corpus = createFictionCorpus(2627);
  const quarryRounds = corpus.rounds.filter((r) => r.map === 'quarry' && r.actors.some((a) => a.team === 'northline'));
  const wp = reduceWeaponProfile(quarryRounds, 'northline', 'long-rifle');

  assert.equal(wp.team.hits, 10);
  assert.equal(wp.team.eligible, 20);
  assert.equal(wp.windows.length, 3);

  const [b1, b2, b3] = wp.windows;
  assert.equal(b1.bin, '0-20');
  assert.equal(b1.forward, 8);
  assert.equal(b1.observable, 10);
  assert.equal(b1.deep, 2);

  assert.equal(b2.bin, '20-40');
  assert.equal(b2.forward, 1);
  assert.equal(b2.observable, 10);
  assert.equal(b2.deep, 9);

  assert.equal(b3.bin, '40+');
  assert.equal(b3.forward, 2);
  assert.equal(b3.observable, 8);
  assert.equal(b3.atRisk, 8);
  assert.equal(b3.deep, 6);

  // Conservation invariants (§8.2)
  for (const w of wp.windows) {
    assert.equal(w.forward + w.deep + w.mixed, w.observable);
    assert.ok(w.observable <= w.atRisk);
    assert.ok(w.atRisk <= w.start);
    assert.ok(w.pixel <= w.deep);
  }
  const totalContacts = wp.windows.reduce((acc, w) => acc + w.firstContact, 0);
  assert.equal(totalContacts + wp.neverContact, 10);

  // Pair 1 vs 9 and between-round carrier shift p_soren -> p_lin
  const forwardRound = corpus.byKey.get(b1._forwardRefs[0].round);
  const deepExceptionRound = corpus.byKey.get(b1._exceptionRefs[0].round);
  assert.equal(forwardRound.number, 1);
  assert.equal(deepExceptionRound.number, 9);
  assert.ok(wp.shifts.some((s) => s.from === 'p_soren' && s.to === 'p_lin' && s.kind === 'between'));
});

test('Analytical projectile QA fixture satisfies exact §4.2 10.000 m free-fall invariant', () => {
  const solved = solveAnalyticalProjectile(ANALYTICAL_PROJECTILE_SPEC);
  assert.ok(Math.abs(solved.t - 0.5) < 1e-12);
  assert.ok(Math.abs(solved.displacementM - 10.0) < 1e-12);
  assert.deepEqual(solved.landingCm, [2000, 4600]);
});

test('Fiction adapter outputs strict §8.2 View & Replay shapes and deterministic digests', async () => {
  const adapter = createFictionAdapter(2627);
  const v1 = await adapter.queryView({ team: 'northline', map: 'quarry', layer: 'origin' }, 1);
  const v2 = await adapter.queryView({ team: 'northline', map: 'quarry', layer: 'origin' }, 99);

  assert.equal(v1.v, 1);
  assert.equal(v1.mode, 'fiction');
  assert.equal(v1.digest, v2.digest, 'Digest must ignore transport revision');
  assert.equal(v1.call.action, 'Clear West before entry');
  assert.equal(v1.call.effect.status, 'insufficient');
  assert.ok(Array.isArray(v1.veto) && v1.veto.length === 3);

  // Check Replay closed shape
  const rep = await adapter.getReplay(v1.marks[0].evidence[0], 1, v1.digest);
  assert.equal(rep.v, 1);
  assert.equal(rep.mode, 'fiction');
  assert.equal(rep.round.number, 1);
  assert.equal(rep.round.actors.length, 10);

  // Check filtering across patch, opponent, and empty cohort
  const vPatch = await adapter.queryView({ team: 'northline', map: 'quarry', patches: ['11.04'], layer: 'origin' }, 2);
  assert.equal(vPatch.marks[0].stat.eligible, 10);

  const vEmpty = await adapter.queryView({ team: 'northline', map: 'quarry', sides: ['attacker'], layer: 'origin' }, 3);
  assert.equal(vEmpty.marks.filter((m) => m.kind === 'origin').length, 0);

  // Comp without utility prints exact §6.1 message
  const vNoUtil = await adapter.queryView(
    { team: 'northline', map: 'quarry', layer: 'origin' },
    4,
    { rehearsalCompId: 'comp-no-counter' }
  );
  assert.equal(vNoUtil.call.action, 'No matching utility in this comp');
});

test('Public web entry NEVER imports loopback.mjs or local/', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'web/main.mjs'), 'utf8');
  const fictionSrc = fs.readFileSync(path.join(ROOT, 'web/adapters/fiction.mjs'), 'utf8');
  assert.doesNotMatch(mainSrc, /loopback\.mjs/i);
  assert.doesNotMatch(mainSrc, /\.\.\/local\//i);
  assert.doesNotMatch(fictionSrc, /loopback\.mjs/i);
  assert.doesNotMatch(fictionSrc, /\.\.\/local\//i);
});
