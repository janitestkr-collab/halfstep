// Halfstep v2 Wave 1 — Lane B independent verification suite (W01–W10).
// Covers scene resolver, strict event index, segment classifier, rehearsal planner,
// playback cursor, compare controller, stale option race guard, and atomic expiry purge.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  displayMapName,
  normalizeMapInput,
  classifySegment,
  buildEventIndex,
  resolveScene,
  resolveCue,
  resolveCalloutCopy,
  resolveEvidencePair,
  planWindow,
  alignLeadMs,
  projectFrame,
} from '../web/scene.mjs';
import {
  indexRoundSamples,
  samplePlayerAt,
  createPlaybackCursor,
  formatElapsedMs,
} from '../web/cursor.mjs';
import {
  createWorkbenchState,
  createExpiryMonitor,
  reconcileSubView,
} from '../web/state.mjs';
import {
  HOLD_THRESHOLD_MS,
  createCompareController,
} from '../web/compare.mjs';
import { createCamera } from '../web/camera.mjs';
import { createCadCanvas } from '../web/canvas.mjs';
import { renderPrintBrief } from '../web/brief.mjs';
import { createControls, renderAtlasCalloutCard } from '../web/controls.mjs';
import { createFictionAdapter } from '../web/adapters/fiction.mjs';
import { FICTION_MAPS } from '../fiction/avenues.mjs';

function makeMinimalDrillPair(mapId = 'quarry') {
  const makeRound = (variant) => ({
    key: `drill-${mapId}-${variant}`,
    series: `drill-s-${mapId}`,
    session: 1,
    game: `drill-g-${mapId}`,
    segment: `seg-${variant}`,
    attempt: 1,
    number: variant === 'a' ? 1 : 2,
    map: mapId,
    patch: '11.05',
    bounds: [[0, 0], [112000, 96000]],
    start: -15000,
    end: 50000,
    winner: variant === 'a' ? 'northline' : 'meridian',
    actors: [
      { id: 'p_soren', team: 'northline', agent: 'strider', side: 'defender', prepCredits: 5200, barrierCredits: 500, loadout: 5700, items: ['long-rifle'] },
      { id: 'o_voss', team: 'meridian', agent: 'warden', side: 'attacker', prepCredits: 4300, barrierCredits: 400, loadout: 3900, items: ['carbine'] },
    ],
    casts: [],
    spans: [
      { player: 'p_soren', agent: 'strider', weapon: 'long-rifle', start: 0, end: 50000, basis: 'barrier', from: null },
    ],
    samples: [
      { ms: 0, ordinal: 1, player: 'p_soren', xy: [20000, 48000], alive: true, gap: false },
      { ms: 12400, ordinal: 2, player: 'p_soren', xy: [20000, 48000], alive: true, gap: false },
      { ms: 0, ordinal: 3, player: 'o_voss', xy: [20000, 15500], alive: true, gap: false },
      { ms: 12400, ordinal: 4, player: 'o_voss', xy: [20000, 23400], alive: true, gap: false },
    ],
    beats: variant === 'a'
      ? [
          { ref: { round: `drill-${mapId}-a`, subject: null, event: 'bar-a', ms: 0, ordinal: 0 }, type: 'round-ended-freezetime', target: null, source: null, xy: null, victim: null, phase: 'live' },
          { ref: { round: `drill-${mapId}-a`, subject: 'p_soren', event: 'kill-a-1', ms: 12400, ordinal: 5 }, type: 'kill', target: 'o_voss', source: 'long-rifle', xy: [20000, 48000], victim: [20000, 23400], phase: 'live' },
          { ref: { round: `drill-${mapId}-a`, subject: 'northline', event: 'end-a', ms: 50000, ordinal: 99 }, type: 'team-won-round', target: 'northline', source: null, xy: null, victim: null, phase: 'ended' },
        ]
      : [
          { ref: { round: `drill-${mapId}-b`, subject: null, event: 'bar-b', ms: 0, ordinal: 0 }, type: 'round-ended-freezetime', target: null, source: null, xy: null, victim: null, phase: 'live' },
          { ref: { round: `drill-${mapId}-b`, subject: 'meridian', event: 'end-b', ms: 50000, ordinal: 99 }, type: 'team-won-round', target: 'meridian', source: null, xy: null, victim: null, phase: 'ended' },
        ],
    flags: ['synthetic', 'drill'],
  });

  return {
    a: {
      id: `drill-${mapId}-a`,
      round: makeRound('a'),
      defaultCueMs: 12200,
      cues: [{ id: 'cue-screen-clear', ms: 12100, ordinal: 4, kind: 'cue', label: 'West screen clears' }],
      aimKeys: [{ player: 'p_soren', ms: 0, rad: -Math.PI / 2 }, { player: 'p_soren', ms: 12400, rad: -Math.PI / 2 }],
      volumes: [{ id: 'smoke-1', kind: 'smoke', startMs: 8000, endMs: 12100, centerCm: [2000, 3300], radiusCm: 450 }],
    },
    b: {
      id: `drill-${mapId}-b`,
      round: makeRound('b'),
      defaultCueMs: 12200,
      cues: [{ id: 'cue-screen-held', ms: 12400, ordinal: 5, kind: 'cue', label: 'Screen held' }],
      aimKeys: [{ player: 'p_soren', ms: 0, rad: -Math.PI / 2 }],
      volumes: [{ id: 'smoke-2', kind: 'smoke', startMs: 10800, endMs: 17800, centerCm: [2000, 5600], radiusCm: 320 }],
    },
  };
}

test('W01: buildEventIndex deduplicates IDs, coalesces corroborated damage+kill, keeps simultaneous & 1ms events, handles missing XY/weapon, and steps strictly', () => {
  const round = {
    key: 'r-w01',
    start: -5000,
    end: 30000,
    winner: 'northline',
    actors: [
      { id: 'd1', team: 'northline', agent: 'strider', side: 'defender' },
      { id: 'd2', team: 'northline', agent: 'warden', side: 'defender' },
      { id: 'a1', team: 'meridian', agent: 'warden', side: 'attacker' },
      { id: 'a2', team: 'meridian', agent: 'veil', side: 'attacker' },
    ],
    casts: [],
    spans: [
      { player: 'd1', agent: 'strider', weapon: 'long-rifle', start: 0, end: 30000, basis: 'barrier', from: null },
      { player: 'd2', agent: 'warden', weapon: 'long-rifle', start: 15000, end: 30000, basis: 'pickup', from: 'd1' },
    ],
    samples: [],
    beats: [
      // Duplicate event ID -> keep once
      { ref: { round: 'r-w01', subject: 'd1', event: 'ev-dup', ms: 10000, ordinal: 1 }, type: 'damage', target: 'a1', source: 'carbine', xy: [10000, 10000], victim: [15000, 10000], phase: 'live' },
      { ref: { round: 'r-w01', subject: 'd1', event: 'ev-dup', ms: 10000, ordinal: 1 }, type: 'damage', target: 'a1', source: 'carbine', xy: [10000, 10000], victim: [15000, 10000], phase: 'live' },
      // Corroborated damage + kill at 12400 -> coalesce into 1 kill row
      { ref: { round: 'r-w01', subject: 'd1', event: 'ev-dmg-1', ms: 12400, ordinal: 2 }, type: 'player-damaged-player', target: 'a1', source: 'long-rifle', xy: [20000, 48000], victim: [20000, 23400], phase: 'live' },
      { ref: { round: 'r-w01', subject: 'd1', event: 'ev-kill-1', ms: 12400, ordinal: 3 }, type: 'kill', target: 'a1', source: 'long-rifle', xy: [20000, 48000], victim: [20000, 23400], phase: 'live' },
      // Distinct simultaneous engagement at EXACT same 12400 ms -> must be preserved
      { ref: { round: 'r-w01', subject: 'd2', event: 'ev-sim-2', ms: 12400, ordinal: 4 }, type: 'damage', target: 'a2', source: 'carbine', xy: [30000, 30000], victim: [40000, 30000], phase: 'live' },
      // Adjacent 1 ms event (12401 ms) with missing weapon & missing XY -> preserved, no fabricated distance
      { ref: { round: 'r-w01', subject: 'd2', event: 'ev-kill-noxy', ms: 12401, ordinal: 5 }, type: 'kill', target: 'a2', source: null, xy: [30000, 30000], victim: null, phase: 'live' },
      // Uncorroborated damage at 12401 (weapon null -> uncertain match with kill -> keep independent)
      { ref: { round: 'r-w01', subject: 'd2', event: 'ev-dmg-uncertain', ms: 12401, ordinal: 6 }, type: 'damage', target: 'a2', source: 'carbine', xy: null, victim: null, phase: 'live' },
      // Duplicate kill on already-dead a1 at 12419 ms -> death timestamp must remain 12400 (recorded once)
      { ref: { round: 'r-w01', subject: 'd2', event: 'ev-kill-late-dup', ms: 12419, ordinal: 7 }, type: 'kill', target: 'a1', source: 'carbine', xy: [20000, 20000], victim: [20000, 25000], phase: 'live' },
    ],
  };

  const idx = buildEventIndex(round, [], { source: 'evidence' });

  // Duplicate ev-dup kept once
  assert.equal(idx.events.filter((e) => e.eventId === 'ev-dup').length, 1);

  // Corroborated damage+kill at 12400 coalesced: ev-dmg-1 dropped, ev-kill-1 kept with corroboratedDamageId
  const at12400 = idx.events.filter((e) => e.ms === 12400);
  assert.equal(at12400.length, 2, 'Must keep coalesced d1->a1 kill AND distinct simultaneous d2->a2 hit');
  const kill1 = at12400.find((e) => e.eventId === 'ev-kill-1');
  assert.equal(kill1.kind, 'kill');
  assert.equal(kill1.corroboratedDamageId, 'ev-dmg-1');
  assert.equal(kill1.distanceLabel, '24.6 m');
  assert.equal(kill1.hasVector, true);

  // Same-ms rows merge into a single timeline tick
  const tick12400 = idx.ticks.find((t) => t.ms === 12400);
  assert.equal(tick12400.eventKeys.length, 2);

  // Missing XY and missing weapon at 12401 ms
  const killNoXy = idx.events.find((e) => e.eventId === 'ev-kill-noxy');
  assert.equal(killNoXy.weaponLabel, 'Weapon unknown');
  assert.equal(killNoXy.distanceM, null);
  assert.equal(killNoXy.hasVector, false);
  // Uncertain damage at 12401 stays independent
  assert.ok(idx.events.some((e) => e.eventId === 'ev-dmg-uncertain'));

  // Confirmed death recorded once at first kill (12400, not 12419)
  assert.equal(idx.deathByPlayer.get('a1').ms, 12400);
  assert.equal(idx.deathByPlayer.get('a2').ms, 12401);

  // Mid-round pickup span at 15000 included, barrier span at 0 excluded from pickup events
  const pickups = idx.events.filter((e) => e.kind === 'pickup');
  assert.equal(pickups.length, 1);
  assert.equal(pickups[0].ms, 15000);
  assert.equal(pickups[0].subject, 'd2');

  // Strict binary search in cursor.stepEvent never skips 1 ms (12400->12401) or 18 ms (12401->12419)
  const cursor = createPlaybackCursor();
  cursor.configure(round, { cueMs: 12400, events: idx });
  cursor.stepEvent(1);
  assert.equal(cursor.getState().currentMs, 12401);
  cursor.stepEvent(1);
  assert.equal(cursor.getState().currentMs, 12419);
  cursor.stepEvent(-1);
  assert.equal(cursor.getState().currentMs, 12401);
  cursor.stepEvent(-1);
  assert.equal(cursor.getState().currentMs, 12400);
  assert.equal(formatElapsedMs(12401, { precisionMs: true }), '+12.401 s');
});

test('W02: Seed 2627 R1 separates 0.216 m hold from 11.0 m hit and clears past damage line by +31.7 s', async () => {
  const adapter = createFictionAdapter(2627);
  const view = await adapter.queryView({ team: 'northline', map: 'quarry', layer: 'hold', weapons: ['long-rifle'] }, 1);
  const forwardMark = view.marks.find((m) => m.kind === 'forward');
  const r1Replay = await adapter.getReplay(forwardMark.evidence[0], 1, view.digest);

  const scene = resolveScene({
    mode: 'fiction',
    expired: false,
    loading: false,
    error: null,
    query: view.query,
    view,
    source: 'evidence',
    selectedMarkKey: forwardMark.key,
    activeReplay: r1Replay,
    compareReplay: null,
  }, adapter);

  assert.equal(scene.status, 'ready');
  assert.equal(scene.source, 'evidence');
  assert.equal(scene.clipLabel, 'Evidence R1');

  // At +12.4 s: Soren sample pair (11400->12400) is a 0.216 m hold; contact-lr-1 is an 11.0 m hit (NOT kill)
  const frame124 = projectFrame(scene, 12400, { focalId: 'p_soren' });
  const soren = frame124.actors.find((a) => a.id === 'p_soren');
  assert.ok(soren?.hold, 'Soren must have hold metadata on 11400->12400 stable pair');
  assert.equal(soren.hold.durationMs, 1000);
  assert.ok(Math.abs(soren.hold.distM - Math.hypot(180, -120) / 1000) < 1e-6);
  assert.equal(soren.hold.label, 'Held 1.0 s · moved 0.22 m');

  assert.equal(frame124.activeCombat.length, 1);
  const hit = frame124.activeCombat[0];
  assert.equal(hit.kind, 'damage');
  assert.equal(hit.verb, 'hit');
  assert.equal(hit.distanceLabel, '11.0 m');
  assert.equal(frame124.aliveCount.total, 10, 'Damage beat must never kill Voss');
  assert.equal(frame124.winner, null);

  // At +31.7 s: past +12.4 s damage line is cleared (0 active combat vectors), winner still hidden
  const frame317 = projectFrame(scene, 31700, { focalId: 'p_soren' });
  assert.equal(frame317.activeCombat.length, 0, 'Past damage vector must not linger at +31.7 s');
  assert.equal(frame317.winner, null);
});

test('W03: classifySegment enforces exact 2000/2001 ms, 9/9.001 m/s, 500/501 ms, null life, and non-gap breaks', () => {
  const s = (ms, xy, extra = {}) => ({ ms, ordinal: 1, player: 'p1', xy, alive: true, gap: false, ...extra });

  // 2000 ms vs 2001 ms
  const ok2000 = classifySegment(s(1000, [10000, 10000]), s(3000, [14000, 10000]));
  assert.equal(ok2000.continuous, true);
  assert.equal(ok2000.isGap, false);

  const gap2001 = classifySegment(s(1000, [10000, 10000]), s(3001, [14000, 10000]));
  assert.equal(gap2001.continuous, false);
  assert.equal(gap2001.isGap, true);
  assert.equal(gap2001.kind, 'gap');
  assert.equal(gap2001.reason, 'gap_exceeded');

  // 9.000 m/s vs 9.001 m/s (speed outlier is a break, NEVER a fabricated gap)
  const ok9 = classifySegment(s(1000, [0, 0]), s(2000, [9000, 0]));
  assert.equal(ok9.continuous, true);
  assert.equal(ok9.speedMps, 9);

  const bad9001 = classifySegment(s(1000, [0, 0]), s(2000, [9001, 0]));
  assert.equal(bad9001.continuous, false);
  assert.equal(bad9001.isGap, false);
  assert.equal(bad9001.kind, 'break');
  assert.equal(bad9001.reason, 'speed_outlier');

  // Non-gap breaks: unknown life (null), barrier, plant, death, revive, duplicate timestamp, observedOnly, occluded
  assert.deepEqual(
    [
      classifySegment(s(1000, [0, 0], { alive: null }), s(2000, [1000, 0])).reason,
      classifySegment(s(-500, [0, 0]), s(500, [1000, 0])).reason,
      classifySegment(s(34000, [0, 0]), s(34500, [1000, 0]), { plantMs: 34200 }).reason,
      classifySegment(s(1000, [0, 0]), s(2000, [1000, 0], { alive: false })).reason,
      classifySegment(s(1000, [0, 0], { alive: false }), s(2000, [1000, 0], { alive: true })).reason,
      classifySegment(s(1000, [0, 0]), s(1000, [1000, 0])).reason,
      classifySegment(s(1000, [0, 0]), s(2000, [1000, 0]), { observedOnly: true }).reason,
      classifySegment(s(1000, [0, 0]), s(2000, [1000, 0]), { isOccluded: () => true }).reason,
    ],
    [
      'unknown_life',
      'barrier_boundary',
      'plant_boundary',
      'death',
      'revive',
      'duplicate_timestamp',
      'observed_only',
      'occluded',
    ]
  );

  // None of those non-gap breaks may set isGap=true
  for (const seg of [
    classifySegment(s(1000, [0, 0], { alive: null }), s(2000, [1000, 0])),
    classifySegment(s(-500, [0, 0]), s(500, [1000, 0])),
    classifySegment(s(34000, [0, 0]), s(34500, [1000, 0]), { plantMs: 34200 }),
    classifySegment(s(1000, [0, 0]), s(2000, [1000, 0], { alive: false })),
    classifySegment(s(1000, [0, 0]), s(2000, [1000, 0]), { observedOnly: true }),
    classifySegment(s(1000, [0, 0]), s(2000, [1000, 0]), { isOccluded: () => true }),
  ]) {
    assert.equal(seg.isGap, false, `${seg.reason} must not fabricate gap`);
  }

  // Exact 500 ms vs 501 ms hollow hold boundary on a speed-outlier break
  const outlierArr = [s(1000, [0, 0]), s(2000, [20000, 0])];
  const at500 = samplePlayerAt(outlierArr, 1500);
  const at501 = samplePlayerAt(outlierArr, 1501);
  assert.equal(at500.status, 'hollow');
  assert.equal(at500.isGap, false);
  assert.equal(at501.xy, null);
  assert.equal(at501.reason, 'speed_outlier');
  assert.equal(at501.isGap, false);
});

test('W04: distinguishes empty R1 gap marker from local/replay.mjs post-gap re-entry sample (gap:true + valid xy) with zero gap chords', () => {
  const localStyleSamples = [
    { ms: 0, ordinal: 1, player: 'p1', xy: [10000, 10000], alive: true, gap: false },
    { ms: 1000, ordinal: 2, player: 'p1', xy: [12000, 10000], alive: true, gap: false },
    // local/replay.mjs stamps gap:true ON the first valid re-entry sample after >2000 ms
    { ms: 5000, ordinal: 3, player: 'p1', xy: [20000, 20000], alive: true, gap: true },
    { ms: 6000, ordinal: 4, player: 'p1', xy: [22000, 20000], alive: true, gap: false },
  ];

  // Incoming segment (1000 -> 5000) is a genuine gap with reentryAtB=true
  const incoming = classifySegment(localStyleSamples[1], localStyleSamples[2]);
  assert.equal(incoming.isGap, true);
  assert.equal(incoming.reentryAtB, true);

  // Outgoing segment (5000 -> 6000) starts fresh continuity from valid re-entry sample
  const outgoing = classifySegment(localStyleSamples[2], localStyleSamples[3]);
  assert.equal(outgoing.continuous, true);
  assert.equal(outgoing.isGap, false);

  // Exact re-entry timestamp 5000 is observed (NOT gap), and 5500 interpolates cleanly
  const atReentry = samplePlayerAt(localStyleSamples, 5000);
  assert.equal(atReentry.status, 'observed');
  assert.deepEqual(atReentry.xy, [20000, 20000]);
  assert.equal(atReentry.reason, 'reentry_observed');
  assert.equal(atReentry.isGap, false);

  const afterReentry = samplePlayerAt(localStyleSamples, 5500);
  assert.equal(afterReentry.status, 'interpolated');
  assert.deepEqual(afterReentry.xy, [21000, 20000]);

  // Empty gap marker (R1 style: xy:null, gap:true) reports genuine gap without leaking future recovery time
  const emptyGapRound = {
    key: 'r-gap',
    start: 0,
    end: 15000,
    winner: null,
    actors: [{ id: 'p1', team: 'northline', agent: 'strider', side: 'defender' }],
    casts: [],
    spans: [],
    beats: [],
    samples: [
      { ms: 0, ordinal: 1, player: 'p1', xy: [10000, 10000], alive: true, gap: false },
      { ms: 5400, ordinal: 2, player: 'p1', xy: [12000, 10000], alive: true, gap: false },
      { ms: 8500, ordinal: 3, player: 'p1', xy: null, alive: true, gap: true },
      { ms: 11400, ordinal: 4, player: 'p1', xy: [20000, 20000], alive: true, gap: false },
    ],
  };
  const indexedEmpty = indexRoundSamples(emptyGapRound);
  assert.deepEqual(indexedEmpty.gaps, [
    { player: 'p1', startMs: 0, endMs: 5400 },
    { player: 'p1', startMs: 5400, endMs: 11400 },
  ]);

  const localRound = { ...emptyGapRound, key: 'r-local-reentry', samples: localStyleSamples };
  const indexedLocal = indexRoundSamples(localRound);
  assert.deepEqual(indexedLocal.gaps, [{ player: 'p1', startMs: 1000, endMs: 5000 }]);

  // Trail projection at 5500 ms must contain ONLY post-reentry segment (5000->5500), ZERO gap chord (1000->5000)
  const localScene = {
    status: 'ready',
    source: 'evidence',
    primary: { id: localRound.key, round: localRound, cues: [], aimKeys: [], volumes: [] },
    primaryRound: localRound,
    primaryEvents: buildEventIndex(localRound),
  };
  const f5500 = projectFrame(localScene, 5500);
  const p1 = f5500.actors[0];
  assert.equal(p1.trail.length, 1);
  assert.equal(p1.trail[0].fromMs, 5000);
  assert.equal(p1.trail[0].toMs, 5500);

  // During gap (3000 ms), gapInfo never reveals future recovery timestamp before t reaches it
  const f3000 = projectFrame(localScene, 3000);
  assert.equal(f3000.actors[0].status, 'gap');
  assert.equal(f3000.actors[0].gapInfo.startMs, 1000);
  assert.equal(f3000.actors[0].gapInfo.endMs, null);
});

test('W05: displayMapName/normalizeMapInput, resolveCue priority chain, and negative-origin / split-viewport camera accuracy', () => {
  // Fiction canal <-> Harbor isolation vs local raw catalog preservation
  assert.equal(displayMapName('fiction', 'canal'), 'Harbor');
  assert.equal(displayMapName('fiction', 'quarry'), 'Quarry');
  assert.equal(displayMapName('local', 'canal'), 'canal');
  assert.equal(displayMapName('local', 'Ascent'), 'Ascent');
  assert.equal(normalizeMapInput('fiction', 'Harbor'), 'canal');
  assert.equal(normalizeMapInput('fiction', '  HARBOR  '), 'canal');
  assert.equal(normalizeMapInput('local', 'Harbor'), 'Harbor');

  // resolveCue priority: explicit beat -> evidence ms -> holder first contact -> barrier/start
  const round = {
    key: 'r-cue',
    start: -15000,
    end: 45000,
    winner: null,
    actors: [],
    casts: [{ ref: { round: 'r-cue', subject: 'p_kade', event: 'ev-cast', ms: -4110, ordinal: 1 }, agent: 'warden', ability: 'wire-anchor', slot: null, phase: 'prep', pose: {}, zone: {} }],
    spans: [{ player: 'p_soren', agent: 'strider', weapon: 'long-rifle', start: 0, end: 45000, basis: 'barrier', from: null }],
    samples: [],
    beats: [
      { ref: { round: 'r-cue', subject: null, event: 'ev-bar', ms: 0, ordinal: 2 }, type: 'round-ended-freezetime', target: null, source: null, xy: null, victim: null, phase: 'live' },
      { ref: { round: 'r-cue', subject: 'p_soren', event: 'ev-hit', ms: 12400, ordinal: 3 }, type: 'damage', target: 'o_voss', source: 'long-rifle', xy: [1000, 1000], victim: [2000, 1000], phase: 'live' },
    ],
  };
  const events = buildEventIndex(round);
  const scene = { status: 'ready', source: 'evidence', primaryRound: round, primaryEvents: events };
  const mark = { evidence: [{ round: 'r-cue', subject: 'p_kade', event: null, ms: -4110, ordinal: 1 }] };

  const cExplicit = resolveCue(scene, mark, { round: 'r-cue', event: 'ev-hit', ms: 12400 });
  assert.equal(cExplicit.reason, 'explicit_beat');
  assert.equal(cExplicit.ms, 12400);

  const cEvidence = resolveCue(scene, mark, null);
  assert.equal(cEvidence.reason, 'evidence_ms');
  assert.equal(cEvidence.ms, -4110);

  const cHolder = resolveCue(scene, null, null, { weapon: 'long-rifle' });
  assert.equal(cHolder.reason, 'holder_first_contact');
  assert.equal(cHolder.ms, 12400);

  const noCombatRound = { ...round, beats: [round.beats[0]] };
  const cBarrier = resolveCue({ status: 'ready', source: 'evidence', primaryRound: noCombatRound, primaryEvents: buildEventIndex(noCombatRound) });
  assert.equal(cBarrier.reason, 'barrier');
  assert.equal(cBarrier.ms, 0);

  // Camera negative-origin, mm-array vs cm-object, and split-viewport round-trip <= 1e-6 m
  const camCm = createCamera({ min: { x: -4850, y: -11100 }, max: { x: 7550, y: 2200 } }, 720, 720, 32);
  const camMm = createCamera([[-48500, -111000], [75500, 22000]], 720, 720, 32);
  const testPt = [-1234.5, -6789.25];
  const sCm = camCm.worldToScreen(testPt[0], testPt[1]);
  const sMm = camMm.worldToScreen(testPt[0], testPt[1]);
  assert.ok(Math.hypot(sCm.x - sMm.x, sCm.y - sMm.y) <= 1e-9);
  const back = camMm.screenToWorld(sMm.x, sMm.y);
  assert.ok(Math.hypot(back.x - testPt[0], back.y - testPt[1]) / 100 <= 1e-6);
  assert.ok(Math.abs(camMm.scaleBar10mPx() - 1000 * camMm.getState().scalePxPerCm) <= 1e-9);
});

test('W06: Compare controller handles 220 ms hold vs short tap/Enter latch, ignores repeat/inputs, cancels cleanly, and formats R9 shorter end', () => {
  let now = 1000;
  let nextTimerId = 1;
  const timers = new Map();
  const events = [];
  const winListeners = new Map();
  const fakeWin = {
    addEventListener(type, fn) {
      winListeners.set(type, fn);
    },
    removeEventListener(type) {
      winListeners.delete(type);
    },
  };

  const cmp = createCompareController({
    holdThresholdMs: HOLD_THRESHOLD_MS,
    nowFn: () => now,
    setTimeoutFn: (fn, ms) => {
      const id = nextTimerId++;
      timers.set(id, { fn, at: now + ms });
      return id;
    },
    clearTimeoutFn: (id) => {
      timers.delete(id);
    },
    onChange: (st) => events.push(st),
  });
  const detach = cmp.attach(fakeWin);

  const fire = (type, ev) => winListeners.get(type)?.(ev);
  const flushTimers = () => {
    for (const [id, t] of [...timers.entries()]) {
      if (t.at <= now) {
        timers.delete(id);
        t.fn();
      }
    }
  };

  // 1) Ignore form inputs, links, non-compare buttons, and key auto-repeat
  const inputTarget = { tagName: 'INPUT' };
  const linkTarget = { tagName: 'A' };
  const plainBtn = { tagName: 'BUTTON', hasAttribute: () => false };
  fire('keydown', { code: 'Space', target: inputTarget, preventDefault() {} });
  fire('keydown', { code: 'Space', target: linkTarget, preventDefault() {} });
  fire('keydown', { code: 'Space', target: plainBtn, preventDefault() {} });
  fire('keydown', { code: 'Space', repeat: true, target: { tagName: 'BODY' }, preventDefault() {} });
  assert.equal(events.length, 0);
  assert.equal(cmp.isActive(), false);

  // 2) Space hold (>= 220 ms) -> temporary compare releasing on keyup without latching
  const compareBtn = { tagName: 'BUTTON', hasAttribute: (a) => a === 'data-compare-trigger' };
  fire('keydown', { code: 'Space', target: compareBtn, preventDefault() {} });
  now += 220;
  flushTimers();
  assert.equal(cmp.isActive(), true);
  assert.equal(events.at(-1).heldByKey, true);
  assert.equal(events.at(-1).latched, false);

  // Auto-repeat while held is ignored
  fire('keydown', { code: 'Space', repeat: true, target: compareBtn, preventDefault() {} });
  now += 80;
  fire('keyup', { code: 'Space', target: compareBtn });
  assert.equal(cmp.isActive(), false);
  assert.equal(events.at(-1).latched, false);
  // Duplicate synthetic click right after Space on compare button is suppressed!
  const countBeforeClick = events.length;
  cmp.handleClick();
  assert.equal(events.length, countBeforeClick);
  assert.equal(cmp.isActive(), false);

  // 3) Short Space tap (< 220 ms) -> latch toggle ON, then Enter on trigger -> latch OFF
  now += 100;
  fire('keydown', { code: 'Space', target: { tagName: 'BODY' }, preventDefault() {} });
  now += 120;
  fire('keyup', { code: 'Space', target: { tagName: 'BODY' } });
  assert.equal(cmp.isActive(), true);
  assert.equal(events.at(-1).latched, true);

  fire('keydown', { code: 'Enter', target: compareBtn, preventDefault() {} });
  assert.equal(cmp.isActive(), false);
  assert.equal(events.at(-1).latched, false);
  // Suppress synthetic click after Enter
  cmp.handleClick();
  assert.equal(cmp.isActive(), false);

  // 4) Hold Space -> window blur releases hold cleanly
  fire('keydown', { code: 'Space', target: { tagName: 'BODY' }, preventDefault() {} });
  now += 230;
  flushTimers();
  assert.equal(cmp.isActive(), true);
  fire('blur', {});
  assert.equal(cmp.isActive(), false);

  // 5) Pointer press-and-hold -> pointercancel / lostpointercapture releases without latching
  cmp.handlePointerDown({ button: 0 });
  now += 230;
  flushTimers();
  assert.equal(cmp.isActive(), true);
  cmp.handlePointerCancel();
  assert.equal(cmp.isActive(), false);

  // 6) R9 shorter end (37851 ms) and missing pair status
  const r9 = { number: 9, end: 37851 };
  assert.equal(cmp.getCompareStatus(r9, 37851).ended, false);
  const afterR9 = cmp.getCompareStatus(r9, 37852);
  assert.equal(afterR9.ended, true);
  assert.equal(afterR9.label, 'Other round ended at +37.9 s');
  assert.equal(cmp.getCompareStatus(null, 12400).available, false);
  assert.equal(cmp.getCompareStatus(null, 12400).label, 'No comparable exception in this filter');

  detach();
});

test('W07: resolveScene selects drill only in compatible synthetic default state, falls back to evidence on filters/local, and never mutates query.layer', async () => {
  const baseAdapter = createFictionAdapter(2627);
  let drillCalls = 0;
  const drillAdapter = {
    ...baseAdapter,
    getDrillPair(mapId) {
      drillCalls += 1;
      return makeMinimalDrillPair(mapId);
    },
  };

  const store = createWorkbenchState(drillAdapter);
  await store.refresh('boot');

  // Default fiction state -> drill A, query.layer untouched
  const sDefault = store.getScene();
  assert.equal(sDefault.status, 'ready');
  assert.equal(sDefault.source, 'drill');
  assert.equal(sDefault.clipLabel, '5v5 drill A');
  assert.equal(store.state.query.layer, 'origin');
  assert.ok(drillCalls >= 1);

  // Default map switch to Harbor (normalized to canonical 'canal') stays drill-compatible
  await store.updateQuery({ map: 'Harbor' });
  assert.equal(store.state.query.map, 'canal');
  const sHarbor = store.getScene();
  assert.equal(sHarbor.source, 'drill');
  assert.equal(sHarbor.displayMap, 'Harbor');

  // Observed-only immediately switches drill -> evidence
  store.setLocalUi({ observedOnly: true });
  assert.equal(store.state.source, 'evidence');
  assert.equal(store.getScene().source, 'evidence');

  // Restoring observedOnly=false allows explicit drill return; detail filter falls back to evidence
  store.setLocalUi({ observedOnly: false });
  store.setSource('drill');
  assert.equal(store.getScene().source, 'drill');

  await store.updateQuery({ patches: ['11.05'] });
  assert.equal(store.state.source, 'evidence');
  assert.equal(store.getScene().source, 'evidence');

  // Incompatible weapon (heavy-lmg), team change (northline_b), and estimate layer on Quarry force evidence
  await store.updateQuery({ map: 'quarry', patches: [], weapons: ['heavy-lmg'] });
  assert.equal(store.getScene().source, 'evidence');
  await store.updateQuery({ weapons: [], team: 'northline_b' });
  assert.equal(store.getScene().source, 'evidence');
  await store.updateQuery({ team: 'northline', layer: 'estimate' });
  assert.equal(store.getScene().source, 'evidence');

  // Empty cohort (attacker side on Quarry has 0 eligible rounds) fails closed with no drill
  await store.updateQuery({ layer: 'origin', sides: ['attacker'] });
  const emptyScene = store.getScene();
  assert.equal(emptyScene.status, 'empty');
  assert.equal(emptyScene.source, 'none');
  assert.equal(emptyScene.fallbackReason, 'empty_cohort');

  // Evidence click (selectMark) immediately switches drill -> evidence
  await store.resetAll();
  assert.equal(store.getScene().source, 'drill');
  await store.selectMark(store.state.view.marks[0].key);
  assert.equal(store.state.source, 'evidence');
  assert.equal(store.getScene().source, 'evidence');

  // Local mode MUST NEVER call getDrillPair even if present on adapter object
  let localDrillCalls = 0;
  const localMock = {
    mode: 'local',
    getDrillPair() {
      localDrillCalls += 1;
      return makeMinimalDrillPair('quarry');
    },
    async queryView(q, rev) {
      return { ...(await baseAdapter.queryView(q, rev)), mode: 'local' };
    },
    async getReplay(ref, rev, digest) {
      return { ...(await baseAdapter.getReplay(ref, rev, digest)), mode: 'local' };
    },
  };
  const localStore = createWorkbenchState(localMock);
  await localStore.refresh('boot');
  localStore.setSource('drill');
  const localScene = localStore.getScene();
  assert.equal(localScene.source, 'evidence');
  assert.equal(localDrillCalls, 0, 'Local mode must never invoke getDrillPair');
});

test('W08: projectFrame enforces zero-spoiler visibility (> tMs hidden), half-open windows, and cursor reduced-motion stop', () => {
  const pair = makeMinimalDrillPair('quarry');
  const scene = {
    status: 'ready',
    source: 'drill',
    mode: 'fiction',
    mapId: 'quarry',
    displayMap: 'Quarry',
    primary: pair.a,
    paired: pair.b,
    primaryRound: pair.a.round,
    pairedRound: pair.b.round,
    primaryEvents: buildEventIndex(pair.a.round, pair.a.cues, { source: 'drill' }),
    pairedEvents: buildEventIndex(pair.b.round, pair.b.cues, { source: 'drill' }),
  };

  // Smoke [8000, 12100) active at 12099, cleared at 12100
  assert.equal(projectFrame(scene, 12099).activeVolumes.length, 1);
  assert.equal(projectFrame(scene, 12100).activeVolumes.length, 0);

  // At 12399 ms: kill at 12400 is strictly hidden (0 combat, both alive, winner null)
  const fBefore = projectFrame(scene, 12399);
  assert.equal(fBefore.activeCombat.length, 0);
  assert.equal(fBefore.aliveCount.total, 2);
  assert.equal(fBefore.winner, null);
  assert.ok(fBefore.futureEvents.some((e) => e.ms === 12400 && e.kind === 'kill'));
  assert.equal('target' in fBefore.futureEvents[0], false, 'Future event ticks must not leak victim/spoiler fields');

  // At 12400 ms: kill appears, Voss switches to dead_marker, winner still hidden
  const fAt = projectFrame(scene, 12400);
  assert.equal(fAt.activeCombat.length, 1);
  assert.equal(fAt.aliveCount.total, 1);
  assert.equal(fAt.deadActors.length, 1);
  assert.equal(fAt.deadActors[0].status, 'dead_marker');
  assert.equal(fAt.winner, null);

  // At 13601 ms (> 1200 ms fade): death marker removed and combat line gone
  const fAfterFade = projectFrame(scene, 13601);
  assert.equal(fAfterFade.activeCombat.length, 0);
  assert.equal(fAfterFade.deadActors[0].status, 'dead');
  assert.equal(fAfterFade.deadActors[0].xy, null);

  // Winner revealed ONLY at t >= round.end (50000 ms)
  assert.equal(projectFrame(scene, 49999).winner, null);
  const fEnd = projectFrame(scene, 50000);
  assert.equal(fEnd.ended, true);
  assert.equal(fEnd.winner, 'northline');

  // Cursor reduced-motion single-beat step & immediate pause when toggled on
  const cursor = createPlaybackCursor({ reducedMotion: false });
  cursor.configure(pair.a.round, { cueMs: 0, events: scene.primaryEvents });
  cursor.play();
  assert.equal(cursor.getState().playing, true);
  cursor.setReducedMotion(true);
  assert.equal(cursor.getState().playing, false);
  cursor.play();
  assert.equal(cursor.getState().playing, false);
  assert.equal(cursor.getState().currentMs, 12100);
});

test('W09: planWindow (2.0/3.5/0.5 s + half-open exclusion), alignLeadMs, Bo5 open slots, and v2 Undo', async () => {
  // T = 12400 ms, delay = 1200 ms, duration = 1200 ms
  const w20 = planWindow(12400, 2000, 1200, 1200);
  assert.equal(w20.valid, true);
  assert.equal(w20.status, 'overlaps');
  assert.equal(w20.startMs, 10400);
  assert.equal(w20.effectStartMs, 11600);
  assert.equal(w20.effectEndMs, 12800);
  assert.equal(w20.remainingMs, 400);
  assert.equal(w20.marginMs, 400);

  const w35 = planWindow(12400, 3500, 1200, 1200);
  assert.equal(w35.status, 'early');
  assert.equal(w35.effectStartMs, 10100);
  assert.equal(w35.effectEndMs, 11300);
  assert.equal(w35.earlyByMs, 1100);

  const w05 = planWindow(12400, 500, 1200, 1200);
  assert.equal(w05.status, 'late');
  assert.equal(w05.effectStartMs, 13100);
  assert.equal(w05.effectEndMs, 14300);
  assert.equal(w05.lateByMs, 700);

  // Strict half-open [effectStartMs, effectEndMs): T === effectEndMs is early (excluded), T === effectStartMs overlaps
  const wEndExcl = planWindow(12400, 2400, 1200, 1200);
  assert.equal(wEndExcl.effectEndMs, 12400);
  assert.equal(wEndExcl.status, 'early');
  assert.equal(wEndExcl.earlyByMs, 0);

  const wStartIncl = planWindow(12400, 1200, 1200, 1200);
  assert.equal(wStartIncl.effectStartMs, 12400);
  assert.equal(wStartIncl.status, 'overlaps');
  assert.equal(wStartIncl.remainingMs, 1200);

  // alignLeadMs picks 2000 ms on 0.5 s grid in [0, 6000]
  assert.equal(alignLeadMs(12400, 1200, 1200), 2000);
  assert.equal(alignLeadMs(12400, 9000, 1200), null);

  // Local unknown utility delay/duration returns unplanned bracket without fabricating delay
  const wLocal = planWindow(12400, 2000, null, null);
  assert.equal(wLocal.valid, false);
  assert.equal(wLocal.status, 'unplanned');
  assert.equal(wLocal.reason, 'unknown_utility_timing');
  assert.equal(wLocal.startMs, 10400);
  assert.equal(wLocal.effectStartMs, null);

  // v2 state: Bo5 on 3 fiction maps keeps 2 open null slots; lens never touches query.layer; Undo restores
  const adapter = createFictionAdapter(2627);
  const store = createWorkbenchState(adapter);
  await store.refresh('boot');
  store.setLens('prep');
  assert.equal(store.state.lens, 'prep');
  assert.equal(store.state.query.layer, 'origin');

  store.setVetoFormat('bo5');
  assert.equal(store.state.vetoFormat, 'bo5');
  assert.deepEqual(store.state.vetoOrder, ['quarry', 'foundry', 'canal', null, null]);

  await store.undo();
  assert.equal(store.state.vetoFormat, 'bo3');
  assert.deepEqual(store.state.vetoOrder, ['quarry', 'foundry', 'canal']);
});

test('W10: guards stale out-of-order responses across identical-digest option toggles and performs atomic purge() on compare-403 EXPIRED & tab resume', async () => {
  const realAdapter = createFictionAdapter(2627);
  let callNum = 0;
  const raceAdapter = {
    ...realAdapter,
    async queryView(q, rev, opts) {
      callNum += 1;
      const delay = callNum === 1 ? 60 : 5;
      await new Promise((r) => setTimeout(r, delay));
      return realAdapter.queryView(q, rev, opts);
    },
  };

  // Same query digest, different rehearsalCompId / selfScout options racing out of order
  const raceStore = createWorkbenchState(raceAdapter);
  const pSlowDry = raceStore.setRehearsalComp('comp-no-counter');
  const pFastRecon = raceStore.setRehearsalComp('comp-recon-flash');
  await Promise.all([pSlowDry, pFastRecon]);

  assert.equal(raceStore.state.rehearsalCompId, 'comp-recon-flash');
  assert.notEqual(raceStore.state.view?.call?.action, 'No matching utility in this comp');

  // Compare-403 EXPIRED + tab-resume expiry triggers full atomic purge of ALL v1+v2 state and locks cursor
  let resolvePrimary;
  let rejectCompare;
  const primaryP = new Promise((res) => { resolvePrimary = res; });
  const compareP = new Promise((_, rej) => { rejectCompare = rej; });
  let volatileCleared = false;
  let purgeHookFired = 0;

  const expAdapter = {
    mode: 'local',
    catalog: { teams: [{ id: 't1', name: 'T1' }], maps: [{ id: 'quarry', name: 'Quarry' }] },
    initialQuery: { team: 't1', map: 'quarry', leagues: ['VCT'], sides: ['defender'], layer: 'origin' },
    clearVolatileData() {
      volatileCleared = true;
      this.catalog = null;
    },
    async queryView(q, rev) {
      return {
        v: 1,
        mode: 'local',
        corpus: 'c-exp',
        digest: 'd-exp',
        revision: rev,
        query: q,
        scope: 'complete',
        marks: [
          {
            key: 'm1',
            kind: 'origin',
            at: [1000, 1000],
            cell: [0, 0],
            stat: { unit: 'round', hits: 1, eligible: 2, observed: 2, series: 1, games: 1, unknown: 0, win: 1, lowBp: null, highBp: null },
            evidence: [{ round: 'r1', subject: 'p1', event: null, ms: 0, ordinal: 1 }],
            exceptions: [{ round: 'r2', subject: 'p1', event: null, ms: 0, ordinal: 2 }],
          },
        ],
        profiles: [],
        veto: [],
        call: null,
        exclusions: [],
      };
    },
    getReplay(ref) {
      return ref.round === 'r1' ? primaryP : compareP;
    },
  };

  const store = createWorkbenchState(expAdapter);
  const cursor = createPlaybackCursor();
  cursor.configure({ key: 'r1', start: -5000, end: 20000, samples: [], casts: [], beats: [] }, { cueMs: 1000 });
  store.registerPurgeHandler(() => {
    purgeHookFired += 1;
    cursor.reset({ lock: true });
  });

  store.setLens('prep');
  store.setFocus('p1', 'beat-1');
  store.setDraftLeadMs(2500);
  store.setPlanTool('flash-arc');
  store.setVetoFormat('bo5');
  store.setLocalUi({ inspectTab: 'veto', skipGaps: true, calibrationDemo: { n: 39, radiusM: 1.9 } }, 'ui');
  cursor.setSpeed(2);
  cursor.setSkipGaps(true);

  const bootP = store.refresh('boot');
  await new Promise((r) => setTimeout(r, 10));
  const err403 = new Error('EXPIRED');
  err403.envelope = { v: 1, code: 'EXPIRED', revision: 1, retryable: false };
  rejectCompare(err403);
  await new Promise((r) => setTimeout(r, 10));
  resolvePrimary({ v: 1, mode: 'local', corpus: 'c-exp', digest: 'd-exp', revision: 1, round: { key: 'r1', number: 1, start: 0, end: 1000 } });
  const res = await bootP;

  const assertPurged = (targetStore) => {
    const s = targetStore.state;
    assert.deepEqual(
      {
        expired: s.expired,
        errorCode: s.error?.code,
        view: s.view,
        activeReplay: s.activeReplay,
        compareReplay: s.compareReplay,
        team: s.query.team,
        lens: s.lens,
        source: s.source,
        inspectTab: s.inspectTab,
        skipGaps: s.skipGaps,
        calibrationDemo: s.calibrationDemo,
        focalId: s.focalId,
        selectedBeatKey: s.selectedBeatKey,
        draftLeadMs: s.draftLeadMs,
        planTool: s.planTool,
        vetoPool: s.vetoPool,
        vetoOrder: s.vetoOrder,
        undoStack: s.undoStack,
        sceneStatus: targetStore.getScene().status,
      },
      {
        expired: true,
        errorCode: 'EXPIRED',
        view: null,
        activeReplay: null,
        compareReplay: null,
        team: '',
        lens: 'atlas',
        source: 'evidence',
        inspectTab: 'evidence',
        skipGaps: false,
        calibrationDemo: null,
        focalId: null,
        selectedBeatKey: null,
        draftLeadMs: null,
        planTool: null,
        vetoPool: [],
        vetoOrder: [],
        undoStack: [],
        sceneStatus: 'expired',
      }
    );
  };

  assert.equal(res, null);
  assert.equal(volatileCleared, true);
  assert.equal(purgeHookFired, 1);
  assertPurged(store);

  // Cursor locked and minor playback settings reset on locked reset; post-expiry mutators are strict no-ops
  cursor.play();
  assert.equal(cursor.getState().locked, true);
  assert.equal(cursor.getState().playing, false);
  assert.equal(cursor.getState().speed, 1);
  assert.equal(cursor.getState().skipGaps, false);
  store.setLens('weapon');
  store.setFocus('p99', 'b99');
  assert.equal(store.state.lens, 'atlas');
  assert.equal(store.state.focalId, null);

  // Tab-resume expiry monitor fires purge() immediately when returning to visible tab past deadline
  let fakeNow = Date.parse('2026-12-20T00:00:00Z');
  const store2 = createWorkbenchState({ ...expAdapter, catalog: { teams: [], maps: [] } });
  const visHandlers = [];
  const mon = createExpiryMonitor({
    expiresAt: fakeNow + 5000,
    nowFn: () => fakeNow,
    setTimeoutFn: () => 1,
    clearTimeoutFn: () => {},
    onExpire: () => store2.purge(),
  });
  mon.attach(
    { addEventListener() {}, removeEventListener() {} },
    {
      visibilityState: 'visible',
      addEventListener(ev, fn) {
        if (ev === 'visibilitychange') visHandlers.push(fn);
      },
      removeEventListener() {},
    }
  );
  fakeNow += 6000;
  visHandlers[0]();
  assertPurged(store2);
});

function renderFakeDomText(tag, renderFn) {
  const prevDoc = globalThis.document;
  const makeNode = (t) => ({
    tag: t,
    className: '',
    textContent: '',
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {} },
    children: [],
    addEventListener() {},
    setAttribute() {},
    append(...nodes) {
      this.children.push(...nodes);
    },
    replaceChildren(...nodes) {
      this.children.length = 0;
      this.children.push(...nodes);
    },
  });
  const flatten = (n) => [n.textContent, ...n.children.flatMap(flatten)].filter(Boolean).join('\n');
  globalThis.document = { createElement: makeNode };
  try {
    const root = makeNode(tag);
    renderFn(root);
    return flatten(root);
  } finally {
    globalThis.document = prevDoc;
  }
}

function collectBriefText(state, scene = null) {
  return renderFakeDomText('section', (root) => renderPrintBrief(root, state, scene));
}

function collectAtlasCardText(state, mark) {
  return renderFakeDomText('aside', (root) => renderAtlasCalloutCard(root, state, state.view, mark));
}

function createRecordingCanvas(width = 1200, height = 700) {
  const texts = [];
  const strokes = [];
  let pathOps = [];
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    save() {},
    restore() {},
    setTransform() {},
    translate() {},
    rotate() {},
    clip() {},
    setLineDash() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    drawImage() {},
    beginPath() { pathOps = []; },
    closePath() {},
    rect() {},
    roundRect() {},
    arc() {},
    quadraticCurveTo() {},
    moveTo(x, y) { pathOps.push(['M', x, y]); },
    lineTo(x, y) { pathOps.push(['L', x, y]); },
    fill() {},
    stroke() {
      strokes.push({ lineWidth: this.lineWidth, strokeStyle: this.strokeStyle, ops: [...pathOps] });
    },
    measureText(s) { return { width: String(s).length * 7 }; },
    fillText(text, x, y) { texts.push({ text: String(text), x, y }); },
    strokeText() {},
  };
  return {
    canvas: { width, height, style: {}, getContext: () => ctx },
    texts,
    strokes,
  };
}

test('W11: P1-1 preserves exception role on Lin Carriers & Harbor hold->origin, never pairs same round, and clears unpaired compare', async () => {
  const adapter = createFictionAdapter(2627);
  const store = createWorkbenchState(adapter);

  // Quarry Operator -> Carriers -> Lin (R9 is an exception of forward hold mark, R1 is supporting evidence)
  await store.updateQuery({ map: 'quarry', layer: 'hold', phase: null, weapons: ['long-rifle'] });
  const opProfile = store.state.view.profiles.find((p) => p.id === 'long-rifle');
  const linContact = opProfile.contacts.find((c) => c.subject === 'p_lin');
  assert.ok(linContact?.round, 'Lin contact round must exist in Quarry Operator profile');

  await store.selectRound(linContact.round, { asCompare: false });
  assert.equal(store.state.activeReplay.round.key, linContact.round);
  assert.ok(store.state.compareReplay?.round?.key, 'Opposite supporting evidence must pair with Lin exception');
  assert.notEqual(store.state.activeReplay.round.key, store.state.compareReplay.round.key);
  const sceneLin = store.getScene();
  assert.equal(sceneLin.primaryRole, 'exception');
  assert.equal(sceneLin.pairedRole, 'evidence');
  const briefLin = collectBriefText(store.state, sceneLin);
  assert.match(briefLin, /Supporting evidence: Round 1 \| Comparable exception: Round 9/);
  assert.doesNotMatch(briefLin, /Round 9 \| Comparable exception: Round 9/);

  // Harbor hold -> origin must never pair R1 with R1
  await store.updateQuery({ map: 'canal', layer: 'hold', phase: null, weapons: ['long-rifle'] });
  await store.updateQuery({ map: 'canal', layer: 'origin', phase: 'prep', weapons: [] });
  assert.ok(store.state.activeReplay?.round?.key);
  if (store.state.compareReplay) {
    assert.notEqual(store.state.activeReplay.round.key, store.state.compareReplay.round.key);
  }
  const harborPair = resolveEvidencePair(store.getSelectedMark(), store.state.activeReplay, store.state.compareReplay);
  assert.equal(harborPair.hasPair, true);
  assert.notEqual(harborPair.evidenceRound.key, harborPair.exceptionRound.key);

  // Duplicate raw state passed directly to resolveEvidencePair & renderPrintBrief rejects self-pair
  const mark = store.getSelectedMark();
  const samePair = resolveEvidencePair(mark, store.state.activeReplay, store.state.activeReplay);
  assert.equal(samePair.hasPair, false);
  assert.equal(samePair.pairedRound, null);
  const dupBrief = collectBriefText({ ...store.state, compareReplay: store.state.activeReplay });
  assert.doesNotMatch(dupBrief, /Round (\d+) \| Comparable exception: Round \1/);
});

test('W12: P1-2 zero compare spoiler at 11200..12399 ms in both A-primary and B-primary drill orders; P2-2 LOS blocks occluded combat line', async () => {
  const adapter = createFictionAdapter(2627);
  const mapDef = FICTION_MAPS.quarry;

  for (const primaryVariant of ['a', 'b']) {
    const store = createWorkbenchState(adapter);
    await store.refresh('boot');
    store.setDrillVariant(primaryVariant);
    store.setLocalUi({ compareActive: true, compareLatched: true }, 'compare');
    const scene = store.getScene();

    const rec = createRecordingCanvas(1200, 700);
    const cam = createCamera(scene.primaryRound.bounds, 1200, 700, 32);
    const canvasApi = createCadCanvas(rec.canvas, cam);
    canvasApi.resize(1200, 700, 1);

    for (const tMs of [11200, 12399]) {
      rec.texts.length = 0;
      canvasApi.render(store.state, mapDef, tMs, [], { scene });
      const labels = rec.texts.map((t) => t.text);
      assert.equal(labels.some((s) => s.includes('Screen held')), false, `${primaryVariant} @ ${tMs}ms must not spoil Screen held`);
      assert.equal(labels.some((s) => s.includes('Soren → Voss')), false, `${primaryVariant} @ ${tMs}ms must not spoil kill caption`);
    }

    rec.texts.length = 0;
    canvasApi.render(store.state, mapDef, 12400, [], { scene });
    const labelsAt = rec.texts.map((t) => t.text);
    assert.equal(labelsAt.some((s) => s.includes('Screen held')), true, `${primaryVariant} @ 12400ms must show Screen held`);
    assert.equal(labelsAt.some((s) => s.includes('Soren → Voss')), true, `${primaryVariant} @ 12400ms must show kill caption`);
  }

  // P2-2: Occluded combat vector (2600,6150)->(3600,6150) across Quarry wall x=2700..3500 omits 2.25px line
  const storeLos = createWorkbenchState(adapter);
  await storeLos.refresh('boot');
  const baseScene = storeLos.getScene();
  const occludedRound = structuredClone(baseScene.primaryRound);
  const killBeat = occludedRound.beats.find((b) => b.ref.ms === 12400 && b.type === 'kill');
  killBeat.xy = [26000, 61500];
  killBeat.victim = [36000, 61500];
  const occludedScene = {
    ...baseScene,
    primary: { ...baseScene.primary, round: occludedRound },
    primaryRound: occludedRound,
    primaryEvents: buildEventIndex(occludedRound, baseScene.cues, { source: 'drill' }),
  };

  const recOcc = createRecordingCanvas(1200, 700);
  const camOcc = createCamera(baseScene.primaryRound.bounds, 1200, 700, 32);
  const apiOcc = createCadCanvas(recOcc.canvas, camOcc);
  apiOcc.resize(1200, 700, 1);
  apiOcc.render(storeLos.state, mapDef, 12400, [], { scene: occludedScene });
  const combatStrokesOcc = recOcc.strokes.filter((s) => s.lineWidth === 2.25 && s.strokeStyle === '#0066CC');
  assert.equal(combatStrokesOcc.length, 0, 'Wall-occluded combat vector must not draw 2.25px line');

  // Unobstructed drill A combat vector draws 2.25px line
  recOcc.strokes.length = 0;
  apiOcc.render(storeLos.state, mapDef, 12400, [], { scene: baseScene });
  const combatStrokesClear = recOcc.strokes.filter((s) => s.lineWidth === 2.25 && s.strokeStyle === '#0066CC');
  assert.equal(combatStrokesClear.length, 1, 'Clear LOS combat vector must draw 2.25px line');
});

test('W13: P1-3 Foundry & Harbor print brief and callout copy never leak West Cut; P1-4 observedOnly mid-fetch never stalls loading', async () => {
  const adapter = createFictionAdapter(2627);
  const store = createWorkbenchState(adapter);

  // Foundry origin & hold
  await store.updateQuery({ map: 'foundry', layer: 'origin', phase: 'prep', weapons: [] });
  const foundryOriginBrief = collectBriefText(store.state, store.getScene());
  assert.match(foundryOriginBrief, /Clear Kiln Walk before entry/);
  assert.doesNotMatch(foundryOriginBrief, /Clear West|West Cut/);
  assert.match(resolveCalloutCopy(store.state).drillSummaryB, /Kiln Walk smoke/);

  await store.updateQuery({ map: 'foundry', layer: 'hold', phase: null, weapons: ['long-rifle'] });
  const foundryHoldBrief = collectBriefText(store.state, store.getScene());
  assert.match(foundryHoldBrief, /Hold flash before Kiln Walk contact/);
  assert.doesNotMatch(foundryHoldBrief, /West Cut/);

  // Harbor origin (tied South Dock & Lock Gate) & hold
  await store.updateQuery({ map: 'canal', layer: 'origin', phase: 'prep', weapons: [] });
  const harborOriginBrief = collectBriefText(store.state, store.getScene());
  assert.match(harborOriginBrief, /Check South Dock & Lock Gate/);
  assert.doesNotMatch(harborOriginBrief, /Clear West|West Cut/);
  assert.match(resolveCalloutCopy(store.state).drillSummaryB, /Lock Gate smoke/);

  await store.updateQuery({ map: 'canal', layer: 'hold', phase: null, weapons: ['long-rifle'] });
  const harborHoldBrief = collectBriefText(store.state, store.getScene());
  assert.match(harborHoldBrief, /Hold flash before Lock Gate contact/);
  assert.doesNotMatch(harborHoldBrief, /West Cut/);

  // P1-4: Toggling observedOnly while queryView is in flight in local mode must NOT stall loading=true, view=null
  let releaseSecondView;
  let queryCount = 0;
  const localAsyncAdapter = {
    mode: 'local',
    catalog: adapter.catalog,
    initialQuery: { team: 'northline', map: 'quarry', leagues: ['circuit-alpha'], sides: ['defender'], layer: 'origin' },
    async queryView(q, rev, opts) {
      queryCount += 1;
      if (queryCount === 2) {
        await new Promise((r) => { releaseSecondView = r; });
      }
      return { ...(await adapter.queryView(q, rev, opts)), mode: 'local' };
    },
    async getReplay(ref, rev, digest, opts) {
      return { ...(await adapter.getReplay(ref, rev, digest, opts)), mode: 'local' };
    },
  };

  const localStore = createWorkbenchState(localAsyncAdapter);
  await localStore.refresh('boot');
  assert.equal(localStore.state.loading, false);
  assert.ok(localStore.state.view);

  const foundryPromise = localStore.updateQuery({ map: 'foundry' });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(localStore.state.loading, true);
  localStore.setLocalUi({ observedOnly: true }, 'observed-only');
  releaseSecondView();
  await foundryPromise;

  assert.equal(localStore.state.loading, false, 'Loading must clear after mid-fetch observedOnly toggle');
  assert.equal(localStore.state.observedOnly, true);
  assert.equal(localStore.state.view?.query?.map, 'foundry');
  assert.ok(localStore.state.activeReplay?.round?.key, 'Active replay must finish loading');
  assert.equal(localStore.state.error, null);
});

test('W14: Scan Dart filter with zero origin marks withholds entry directive and forward holderRound stats across Quarry, Foundry, and Harbor', async () => {
  const adapter = createFictionAdapter(2627);
  const store = createWorkbenchState(adapter);
  await store.refresh('boot');

  for (const mapId of ['quarry', 'foundry', 'canal']) {
    await store.updateQuery({
      map: mapId,
      layer: 'origin',
      phase: 'prep',
      abilities: ['scan-dart'],
      weapons: [],
    });

    const { view } = store.state;
    assert.equal(view.call, null, `${mapId} Scan Dart must have null call`);
    assert.equal(view.marks.some((m) => m.kind === 'origin'), false, `${mapId} Scan Dart must have 0 origin marks`);
    assert.equal(view.marks.some((m) => m.kind === 'forward'), true, `${mapId} still carries unrelated forward mark in view`);
    assert.equal(store.state.selectedMarkKey, null, `${mapId} selectedMarkKey must not fall back to forward mark`);
    assert.equal(store.getSelectedMark(), null, `${mapId} getSelectedMark() must be null`);
    assert.equal(store.state.activeReplay, null, `${mapId} must not bind forward replay as Scan Dart evidence`);
    assert.equal(store.state.compareReplay, null, `${mapId} must not bind forward compare replay as Scan Dart exception`);

    const scene = store.getScene();
    assert.equal(scene.hasComparePair, false, `${mapId} scene must not expose forward compare pair`);
    assert.equal(scene.aggregateLabel, '0 eligible rounds', `${mapId} aggregateLabel must not report forward holderRound count`);

    const callout = resolveCalloutCopy(store.state, view, store.getSelectedMark());
    assert.equal(callout.action, 'Review supporting clips before committing utility');
    assert.doesNotMatch(callout.action, /Clear .+ before entry/);

    // Direct card render (both with null mark and even if a mismatched forward mark were passed)
    for (const candidateMark of [store.getSelectedMark(), view.marks.find((m) => m.kind === 'forward')]) {
      const cardText = collectAtlasCardText(store.state, candidateMark);
      assert.match(cardText, /No eligible rounds/);
      assert.match(cardText, /No Scan Dart origin observations in this filter\./);
      assert.doesNotMatch(cardText, /Clear .+ before entry/);
      assert.doesNotMatch(cardText, /\b8\/10\b|\b2\/3\b|West Cut|Kiln Walk|Lock Gate/);
    }

    // Print brief withholds entry callout, denominator, and forward compare pair
    const briefText = collectBriefText(store.state, scene);
    const primarySection = briefText.split('Rehearsal Plan and Assumptions')[0];
    assert.match(primarySection, /Review supporting clips before committing utility/);
    assert.match(primarySection, /Denominator: — \(no eligible rounds in current filter\)\./);
    assert.match(primarySection, /No comparable exception in this filter\./);
    assert.doesNotMatch(primarySection, /Clear .+ before entry/);
    assert.doesNotMatch(primarySection, /\b8\/10\b|\b2\/3\b|Supporting evidence: Round/);
  }

  // Clearing most restrictive filter relaxes Scan Dart ability and restores origin marks
  await store.updateQuery({ map: 'quarry', layer: 'origin', phase: 'prep', abilities: ['scan-dart'], weapons: [] });
  await store.clearMostRestrictiveFilter();
  assert.deepEqual(store.state.query.abilities, []);
  assert.equal(store.getSelectedMark()?.kind, 'origin');
});

test('W15: clearMostRestrictiveFilter relaxes bin on Foundry/Harbor 40+ hold, preserves empty estimate state without Quarry reset, and formats contact empty label', async () => {
  const adapter = createFictionAdapter(2627);
  const store = createWorkbenchState(adapter);
  await store.refresh('boot');

  const mapCases = [
    { id: 'foundry', label: 'Foundry', lane: 'Kiln Walk' },
    { id: 'canal', label: 'Harbor', lane: 'Lock Gate' },
  ];

  // 1) Foundry & Harbor Operator & Odin (hold) -> long-rifle -> 40+ -> clearMostRestrictiveFilter relaxes bin only
  for (const m of mapCases) {
    store.setLens('weapon');
    await store.updateQuery({
      map: m.id,
      layer: 'hold',
      phase: null,
      weapons: ['long-rifle'],
      bin: '40+',
    });
    assert.equal(store.getSelectedMark(), null, `${m.id} 40+ hold must start empty`);

    await store.clearMostRestrictiveFilter();

    assert.equal(store.state.query.map, m.id, `${m.id} hold clear must preserve map`);
    assert.equal(store.state.query.layer, 'hold', `${m.id} hold clear must preserve layer`);
    assert.deepEqual(store.state.query.weapons, ['long-rifle'], `${m.id} hold clear must preserve weapon`);
    assert.equal(store.state.query.bin, 'all', `${m.id} hold clear must relax bin to all`);
    assert.match(store.state.notice, /Cleared time window filter/i);

    const mark = store.getSelectedMark();
    assert.equal(mark?.key, `${m.id}-hold-long-rifle-0-20`);
    assert.equal(mark?.stat?.hits, 2);
    assert.equal(mark?.stat?.eligible, 3);

    const profile = store.state.view.profiles.find((p) => p.id === 'long-rifle');
    assert.equal(profile?.windows?.[0]?.forward, 2);
    assert.equal(profile?.windows?.[0]?.observable, 3);

    const briefText = collectBriefText(store.state, store.getScene());
    assert.match(briefText, new RegExp(`Map: ${m.label}`));
    assert.match(briefText, new RegExp(`Hold flash before ${m.lane} contact`));
    assert.match(briefText, /Denominator: 2\/3 eligible rounds/);
    assert.doesNotMatch(briefText, /Map: Quarry|Clear West before entry|14\/20/);
  }

  // 2) Foundry & Harbor Impact QA (estimate) -> clearMostRestrictiveFilter keeps map/layer empty without resetting to Quarry origin 14/20
  for (const m of mapCases) {
    store.setLens('atlas');
    await store.updateQuery({
      map: m.id,
      layer: 'estimate',
      phase: null,
      weapons: [],
      bin: 'all',
    });
    assert.equal(store.getSelectedMark(), null, `${m.id} estimate must start empty`);
    const undoDepthBefore = store.state.undoStack.length;

    await store.clearMostRestrictiveFilter();

    assert.equal(store.state.query.map, m.id, `${m.id} estimate clear must preserve map`);
    assert.equal(store.state.query.layer, 'estimate', `${m.id} estimate clear must preserve layer`);
    assert.equal(store.state.query.phase, null);
    assert.deepEqual(store.state.query.weapons, []);
    assert.equal(store.getSelectedMark(), null);
    assert.equal(store.state.activeReplay, null);
    assert.equal(store.state.compareReplay, null);
    assert.equal(store.state.undoStack.length, undoDepthBefore, 'No-op clear must not push duplicate undo entry');
    assert.equal(store.state.view.marks.some((mk) => mk.kind === 'estimate'), false);
    assert.match(store.state.notice, /No matching observations on this map and layer; use Reset/i);

    const briefText = collectBriefText(store.state, store.getScene());
    const primarySection = briefText.split('Rehearsal Plan and Assumptions')[0];
    assert.match(primarySection, new RegExp(`Map: ${m.label}`));
    assert.match(primarySection, /Review supporting clips before committing utility/);
    assert.match(primarySection, /Denominator: — \(no eligible rounds in current filter\)\./);
    assert.match(primarySection, /No comparable exception in this filter\./);
    assert.doesNotMatch(primarySection, /Map: Quarry|Clear West before entry|14\/20|Supporting evidence: Round/);
  }

  // 3) Non-origin empty wording interpolates active layer label ('contact', not hardcoded 'origin')
  await store.updateQuery({
    map: 'quarry',
    layer: 'contact',
    phase: null,
    abilities: ['wire-anchor'],
    weapons: [],
  });
  assert.equal(store.getSelectedMark(), null);
  const contactCardText = collectAtlasCardText(store.state, store.getSelectedMark());
  assert.match(contactCardText, /No Wire Anchor contact observations in this filter\./);
  assert.doesNotMatch(contactCardText, /origin observations in this filter/);
});

function createControlsHarness(adapter) {
  const prevDoc = globalThis.document;
  const byId = new Map();
  const byAttr = new Map();
  const makeNode = (tag, id = null, attrs = {}) => {
    const classes = new Set();
    const attrMap = new Map(Object.entries(attrs));
    const listeners = new Map();
    const dataset = {};
    for (const [k, v] of attrMap) {
      if (k.startsWith('data-')) {
        const camel = k.slice(5).replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase());
        dataset[camel] = v;
      }
    }
    const node = {
      tag,
      id: id ?? '',
      className: '',
      textContent: '',
      value: '',
      checked: false,
      disabled: false,
      hidden: false,
      style: {},
      dataset,
      children: [],
      classList: {
        add(...cs) { for (const c of cs) classes.add(c); },
        remove(...cs) { for (const c of cs) classes.delete(c); },
        toggle(c, force) {
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c);
            else classes.add(c);
          } else if (force) {
            classes.add(c);
          } else {
            classes.delete(c);
          }
        },
        contains(c) { return classes.has(c); },
      },
      setAttribute(k, v) { attrMap.set(k, String(v)); },
      getAttribute(k) { return attrMap.get(k) ?? null; },
      removeAttribute(k) { attrMap.delete(k); },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      click() {
        for (const fn of listeners.get('click') ?? []) fn({ target: node });
      },
      append(...nodes) { this.children.push(...nodes); },
      replaceChildren(...nodes) {
        this.children.length = 0;
        this.children.push(...nodes);
      },
    };
    if (id) byId.set(id, node);
    for (const k of attrMap.keys()) {
      if (!byAttr.has(k)) byAttr.set(k, []);
      byAttr.get(k).push(node);
    }
    return node;
  };

  for (const id of [
    'workbench', 'cmd-map', 'cmd-team', 'cmd-side', 'btn-filters', 'btn-self-scout',
    'btn-undo', 'btn-reset', 'btn-fit', 'btn-inspect', 'btn-print', 'compare-banner',
    'provenance-pill', 'notice-banner', 'inspector-card', 'event-feed', 'event-feed-source',
    'event-feed-list', 'event-feed-summary', 'filters-panel', 'btn-filters-close',
    'inspect-drawer', 'btn-inspect-close', 'inspect-body', 'btn-play', 'btn-prev-event',
    'btn-next-event', 'btn-skip-gaps', 'time-scrubber', 'scrubber-visual', 'time-readout',
    'round-readout', 'btn-source-toggle', 'filter-team', 'filter-league', 'filter-map',
    'filter-opponent', 'filter-patch', 'filter-side', 'filter-player', 'filter-agent',
    'filter-weapon', 'filter-weapon-scope', 'filter-ability', 'filter-same-player',
    'filter-observed-only', 'btn-filters-reset', 'print-brief',
  ]) {
    makeNode('div', id);
  }
  const barrierLabel = makeNode('span');
  for (const l of ['atlas', 'weapon', 'replay', 'prep']) {
    makeNode('div', null, { 'data-lens-cell': l });
    makeNode('button', null, { 'data-lens-btn': l });
  }
  for (const s of ['heatmap', 'impact-qa', 'threshold', 'carriers', 'drill-5v5', 'hold-space', 'rehearse', 'veto']) {
    makeNode('button', null, { 'data-sub-btn': s });
  }
  for (const t of ['evidence', 'economy', 'rehearsal', 'veto']) {
    makeNode('button', null, { 'data-inspect-tab': t });
  }
  for (const sp of ['0.25', '1', '2']) {
    makeNode('button', null, { 'data-speed-btn': sp });
  }

  globalThis.document = {
    createElement: (t) => makeNode(t),
    createElementNS: (_ns, t) => makeNode(t),
    getElementById: (id) => byId.get(id) ?? null,
    querySelector: (sel) => (sel === '.rail-barrier-label' ? barrierLabel : null),
    querySelectorAll: (sel) => {
      const m = sel.match(/^\[([a-z-]+)\]$/);
      return m ? (byAttr.get(m[1]) ?? []) : [];
    },
  };

  const store = createWorkbenchState(adapter);
  const cursor = createPlaybackCursor();
  const compare = createCompareController();
  const controls = createControls({
    store,
    adapter,
    cursor,
    compare,
    camera: { fit() {} },
    canvasApi: { invalidateBase() {} },
    access: { announce() {}, rememberFocus() {}, focusFirst() {}, restoreFocus() {} },
  });
  store.subscribe((state) => {
    controls.sync(state, cursor.getState(), store.getScene());
  });

  const textOf = (node) => [node.textContent, ...node.children.map(textOf)].filter(Boolean).join('\n');
  const subBtn = (name) => (byAttr.get('data-sub-btn') ?? []).find((b) => b.dataset.subBtn === name);
  const flush = () => new Promise((r) => setTimeout(r, 15));

  return {
    store,
    controls,
    subBtn,
    cardText: () => textOf(byId.get('inspector-card')),
    drawerText: () => textOf(byId.get('inspect-body')),
    briefText: () => textOf(byId.get('print-brief')),
    flush,
    cleanup() {
      globalThis.document = prevDoc;
    },
  };
}

test('W16: Undo 1x from Impact QA restores Heatmap uiSubView and keeps card, tab, evidence, and print brief synced on Foundry & Harbor', async () => {
  const adapter = createFictionAdapter(2627);
  const h = createControlsHarness(adapter);
  try {
    await h.store.refresh('boot');

    const mapCases = [
      { id: 'foundry', directive: 'Clear Kiln Walk before entry', ratio: '4/6' },
      { id: 'canal', directive: 'Check South Dock & Lock Gate', ratio: '3/6' },
    ];

    for (const m of mapCases) {
      for (const withClear of [true, false]) {
        await h.store.updateQuery(
          { map: m.id, layer: 'origin', phase: 'prep', weapons: [], abilities: ['wire-anchor'], bin: 'all' },
          { uiPatch: { lens: 'atlas', uiSubView: 'heatmap' } }
        );
        h.store.setLocalUi({ inspectOpen: true, inspectTab: 'evidence' }, 'inspect-open');
        const undoBefore = h.store.state.undoStack.length;

        // Heatmap -> Impact QA
        h.subBtn('impact-qa').click();
        await h.flush();
        assert.equal(h.store.state.undoStack.length, undoBefore + 1, `${m.id} Impact QA must push exactly 1 undo`);
        assert.equal(h.store.state.query.layer, 'estimate');
        assert.equal(h.store.state.uiSubView, 'impact-qa');
        assert.equal(h.subBtn('impact-qa').getAttribute('aria-pressed'), 'true');
        assert.equal(h.subBtn('heatmap').getAttribute('aria-pressed'), 'false');
        assert.match(h.cardText(), /Impact QA[\s\S]*Withheld/);

        if (withClear) {
          await h.store.clearMostRestrictiveFilter();
          assert.equal(h.store.state.undoStack.length, undoBefore + 1, `${m.id} no-op clear must not duplicate undo`);
          assert.equal(h.store.state.query.layer, 'estimate');
          assert.equal(h.store.state.uiSubView, 'impact-qa');
        }

        // Undo 1x restores origin Heatmap across tab, card, evidence drawer, and print brief
        await h.store.undo();
        assert.equal(h.store.state.undoStack.length, undoBefore);
        assert.equal(h.store.state.query.layer, 'origin');
        assert.equal(h.store.state.lens, 'atlas');
        assert.equal(h.store.state.uiSubView, 'heatmap');
        assert.equal(h.subBtn('heatmap').getAttribute('aria-pressed'), 'true');
        assert.equal(h.subBtn('impact-qa').getAttribute('aria-pressed'), 'false');

        const card = h.cardText();
        const drawer = h.drawerText();
        const brief = h.briefText();
        assert.match(card, new RegExp(m.directive));
        assert.match(card, new RegExp(m.ratio));
        assert.doesNotMatch(card, /Impact QA|Production landing withheld/);
        assert.match(drawer, new RegExp(`Denominator: ${m.ratio.replace('/', ' positive of ')} eligible rounds`));
        assert.match(brief, new RegExp(m.directive));
        assert.match(brief, new RegExp(`Denominator: ${m.ratio} eligible rounds`));
      }
    }

    // Rehearse -> Veto and Operators -> $4,700+ remain cleanly synced
    h.subBtn('rehearse').click();
    assert.equal(h.store.state.lens, 'prep');
    assert.equal(h.store.state.uiSubView, 'rehearse');
    assert.equal(h.subBtn('rehearse').getAttribute('aria-pressed'), 'true');
    assert.match(h.cardText(), /Anti-Strat Rehearsal/);

    h.subBtn('veto').click();
    assert.equal(h.store.state.lens, 'prep');
    assert.equal(h.store.state.uiSubView, 'veto');
    assert.equal(h.subBtn('veto').getAttribute('aria-pressed'), 'true');
    assert.equal(h.subBtn('rehearse').getAttribute('aria-pressed'), 'false');
    assert.match(h.cardText(), /Bo3 \/ Bo5 Map Prep/);

    h.subBtn('threshold').click();
    await h.flush();
    assert.equal(h.store.state.lens, 'weapon');
    assert.equal(h.store.state.uiSubView, 'threshold');
    assert.equal(h.subBtn('threshold').getAttribute('aria-pressed'), 'true');
    assert.match(h.cardText(), /\$4,700/);

    // Deterministic reconciliation prevents stale subView across lenses/layers
    assert.equal(reconcileSubView({ lens: 'atlas', query: { layer: 'origin' }, uiSubView: 'impact-qa' }), 'heatmap');
    assert.equal(reconcileSubView({ lens: 'atlas', query: { layer: 'estimate' }, uiSubView: 'heatmap' }), 'impact-qa');
    assert.equal(reconcileSubView({ lens: 'prep', query: { layer: 'origin' }, uiSubView: 'impact-qa' }), 'rehearse');
    assert.equal(reconcileSubView({ lens: 'weapon', query: { layer: 'hold' }, uiSubView: 'veto' }), 'windows');
  } finally {
    h.cleanup();
  }
});
