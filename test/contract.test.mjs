// Contract tests: canonical JSON, SHA-256 parity with node:crypto, round keys, xorshift32, v1 closed schema (§8.2).

import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  canonicalStringify,
  canonicalPayloadWithoutRevision,
  computeQueryDigest,
  decodeRoundKey,
  encodeRoundKey,
  roundHalfAwayFromZero,
  sha256Hex,
  xorshift32
} from '../contracts/canonical.mjs';
import {
  makeErrorEnvelope,
  validateError,
  validateQuery,
  validateReplay,
  validateView
} from '../contracts/validate.mjs';

test('pure-JS sha256Hex matches node:crypto bit-for-bit', () => {
  const inputs = ['', 'halfstep', 'a'.repeat(1000), JSON.stringify({ k: '한글', n: 42 })];
  for (const s of inputs) {
    const expected = crypto.createHash('sha256').update(s, 'utf8').digest('hex');
    assert.equal(sha256Hex(s), expected);
  }
});

test('canonicalStringify enforces NFC, code-unit key sort, -0 normalization, and rejects NaN/duplicate normalized keys', () => {
  assert.equal(canonicalStringify({ b: -0, a: 1 }), '{"a":1,"b":0}');
  // NFC vs NFD normalization
  const nfd = 'e\u0301';
  const nfc = '\u00e9';
  assert.equal(canonicalStringify({ [nfd]: 1 }), canonicalStringify({ [nfc]: 1 }));
  assert.throws(() => canonicalStringify({ [nfd]: 1, [nfc]: 2 }), /Duplicate normalized key/);
  assert.throws(() => canonicalStringify({ x: Number.NaN }), /NaN/);
  assert.throws(() => canonicalStringify({ x: Number.POSITIVE_INFINITY }), /Infinity/);
});

test('roundHalfAwayFromZero rounds symmetric halves away from zero', () => {
  assert.equal(roundHalfAwayFromZero(0.5), 1);
  assert.equal(roundHalfAwayFromZero(2.5), 3);
  assert.equal(roundHalfAwayFromZero(-0.5), -1);
  assert.equal(roundHalfAwayFromZero(-2.5), -3);
  assert.equal(Object.is(roundHalfAwayFromZero(-0), 0), true);
});

test('encodeRoundKey / decodeRoundKey round-trips opaque base64url 6-tuple', () => {
  const key = encodeRoundKey('val', 's1', 2, 'g1', 'seg-9', 1);
  assert.ok(!key.includes('/') && !key.includes('+') && !key.includes('='));
  assert.deepEqual(decodeRoundKey(key), ['val', 's1', 2, 'g1', 'seg-9', 1]);
});

test('xorshift32(20261218) is strictly deterministic and in [0, 1)', () => {
  const r1 = xorshift32(20261218);
  const r2 = xorshift32(20261218);
  for (let i = 0; i < 20; i++) {
    const a = r1.nextFloat();
    const b = r2.nextFloat();
    assert.equal(a, b);
    assert.ok(a >= 0 && a < 1);
  }
});

test('v1 closed schema rejects extra keys, invariant violations, and self-intersecting polygons', () => {
  const baseQuery = {
    team: 't1',
    opponents: [],
    map: 'quarry',
    leagues: [],
    players: [],
    agents: [],
    comp: [],
    patches: [],
    sides: ['defender'],
    weapons: [],
    abilities: [],
    weaponScope: 'barrier',
    samePlayer: false,
    bin: 'prep',
    phase: 'prep',
    layer: 'origin',
    cell: null,
    polygon: [],
    leadMs: 2000,
    model: null
  };
  assert.equal(validateQuery(baseQuery).ok, true);

  // Extra key rejected
  assert.equal(validateQuery({ ...baseQuery, extra: 1 }).ok, false);

  // Self-intersecting bowtie polygon rejected
  const bowtie = [
    [0, 0],
    [1000, 1000],
    [1000, 0],
    [0, 1000]
  ];
  assert.equal(validateQuery({ ...baseQuery, polygon: bowtie }).ok, false);

  // Valid convex square polygon accepted
  const square = [
    [0, 0],
    [1000, 0],
    [1000, 1000],
    [0, 1000]
  ];
  assert.equal(validateQuery({ ...baseQuery, polygon: square }).ok, true);

  // Support invariant violation: hits > observed
  const badView = {
    v: 1,
    mode: 'fiction',
    corpus: 'c1',
    digest: computeQueryDigest({ mode: 'fiction', corpus: 'c1', query: baseQuery }),
    revision: 1,
    query: baseQuery,
    scope: 'complete',
    marks: [
      {
        key: 'm1',
        at: [12000, 8000],
        cell: [1, 1],
        stat: {
          unit: 'round',
          hits: 3,
          eligible: 2,
          observed: 2,
          series: 1,
          games: 1,
          unknown: 0,
          win: null,
          lowBp: null,
          highBp: null
        },
        evidence: [],
        exceptions: [],
        kind: 'origin'
      }
    ],
    profiles: [],
    veto: [],
    call: null,
    exclusions: []
  };
  assert.equal(validateView(badView).ok, false);

  // Revision stripping leaves canonical payload identical
  const envA = makeErrorEnvelope('STALE', 1, true);
  const envB = makeErrorEnvelope('STALE', 9, true);
  assert.equal(validateError(envA).ok, true);
  assert.equal(canonicalPayloadWithoutRevision(envA), canonicalPayloadWithoutRevision(envB));

  // Replay validation
  const replay = {
    v: 1,
    mode: 'fiction',
    corpus: 'c1',
    digest: 'd1',
    revision: 1,
    round: {
      key: encodeRoundKey('val', 's1', 1, 'g1', 'seg1', 1),
      series: 's1',
      session: 1,
      game: 'g1',
      segment: 'seg1',
      attempt: 1,
      number: 1,
      map: 'quarry',
      patch: '1.0',
      bounds: [
        [0, 0],
        [100000, 100000]
      ],
      start: -10000,
      end: 30000,
      winner: 't1',
      actors: [],
      casts: [],
      spans: [],
      samples: [],
      beats: [],
      flags: []
    }
  };
  assert.equal(validateReplay(replay).ok, true);
});
