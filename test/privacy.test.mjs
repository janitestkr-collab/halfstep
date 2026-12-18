// Privacy, path isolation, fail-closed expiry, loopback server security, SARIF, and guard scanner tests (§9, §11.1.4, §12.2).

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { resolveStarterChild } from '../local/paths.mjs';
import { checkLicense } from '../local/expiry.mjs';
import { createLocalServer } from '../local/serve.mjs';
import { runGuard } from '../tools/guard.mjs';
import { verifySarifObject } from '../tools/verify-sarif.mjs';
import { buildQuarryFixture } from './fixtures.test.mjs';

function httpRequest(opts, bodyStr = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: res.statusCode, headers: res.headers, text, json: text ? JSON.parse(text) : null });
      });
    });
    req.on('error', reject);
    if (bodyStr) req.write(bodyStr);
    req.end();
  });
}

test('resolveStarterChild rejects traversal, absolute paths, backslash escapes, and pattern mismatches (§3.1, §9)', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'halfstep-path-test-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'meta'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'meta', 'games.csv'), 'a,b\n1,2\n');

    const ok = resolveStarterChild(tmpDir, 'meta/games.csv', /^meta\/[a-z]+\.csv$/);
    assert.ok(ok.endsWith(path.join('meta', 'games.csv')));

    assert.throws(() => resolveStarterChild(tmpDir, '../escape.csv'), { code: 'OUT_OF_SCOPE' });
    assert.throws(() => resolveStarterChild(tmpDir, 'meta/../meta/games.csv'), { code: 'OUT_OF_SCOPE' });
    assert.throws(() => resolveStarterChild(tmpDir, 'meta\\games.csv'), { code: 'OUT_OF_SCOPE' });
    assert.throws(() => resolveStarterChild(tmpDir, '/etc/passwd'), { code: 'OUT_OF_SCOPE' });
    assert.throws(() => resolveStarterChild(tmpDir, 'meta/games.csv', /^val\//), { code: 'OUT_OF_SCOPE' });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('checkLicense fails closed on expired, unknown expiry, revoked status, unacknowledged terms, or commercial purpose (§9)', () => {
  const now = Date.parse('2026-12-20T00:00:00Z');
  // Missing expiry/terms ack fails closed (P0-1)
  assert.equal(checkLicense({ now, env: {} }).code, 'EXPIRED');
  assert.equal(
    checkLicense({
      now,
      env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' }
    }).ok,
    true
  );
  assert.equal(checkLicense({ now, env: { HALFSTEP_LICENSE_EXPIRES_AT: '2026-12-19T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' } }).code, 'EXPIRED');
  assert.equal(checkLicense({ now, env: { HALFSTEP_LICENSE_EXPIRES_AT: 'unknown', HALFSTEP_TERMS_ACK: 'true' } }).code, 'EXPIRED');
  assert.equal(checkLicense({ now, env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_TERMS_ACK: 'unknown' } }).code, 'EXPIRED');
  assert.equal(checkLicense({ now, env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_LICENSE_STATUS: 'revoked', HALFSTEP_TERMS_ACK: 'true' } }).code, 'EXPIRED');
  assert.equal(checkLicense({ now, env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_TERMS_ACK: 'false' } }).code, 'EXPIRED');
  assert.equal(checkLicense({ now, env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_TERMS_ACK: 'true', HALFSTEP_PROJECT_PURPOSE: 'commercial' } }).code, 'OUT_OF_SCOPE');
});

test('loopback server enforces 127.0.0.1 binding, Host, same-origin, nonce, CSP, no-store, revision/digest replay auth, and live expiry (§9)', async () => {
  // Refuses non-loopback bind
  assert.throws(() => createLocalServer({ host: '0.0.0.0' }), { code: 'OUT_OF_SCOPE' });

  const { rounds, games } = buildQuarryFixture();
  let mockNow = Date.parse('2026-12-20T00:00:00Z');
  const srv = createLocalServer({
    host: '127.0.0.1',
    port: 0,
    env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' },
    nowFn: () => mockNow,
    preloadedRounds: rounds,
    preloadedGames: games,
    corpusDigest: 'test-corpus-digest',
    scope: 'complete'
  });

  const { port, nonce } = await srv.listen();
  try {
    // 1. Bad Host header rejected (403)
    const badHost = await httpRequest({
      host: '127.0.0.1',
      port,
      path: '/v1/session',
      method: 'GET',
      headers: { Host: 'evil.example:80' }
    });
    assert.equal(badHost.status, 403);
    assert.equal(badHost.json.code, 'OUT_OF_SCOPE');

    // 2. Cross-origin rejected (403)
    const badOrigin = await httpRequest({
      host: '127.0.0.1',
      port,
      path: '/v1/session',
      method: 'GET',
      headers: { Host: `127.0.0.1:${port}`, Origin: 'https://evil.example' }
    });
    assert.equal(badOrigin.status, 403);

    // 3. Valid POST /v1/view without nonce rejected (403)
    const query = {
      team: 'team-alpha',
      opponents: [],
      map: 'quarry',
      leagues: ['Fiction League'],
      players: [],
      agents: ['vyse'],
      comp: [],
      patches: [],
      sides: ['defender'],
      weapons: ['operator'],
      abilities: ['shear'],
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
    const noNonce = await httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/v1/view',
        method: 'POST',
        headers: { Host: `127.0.0.1:${port}`, 'Content-Type': 'application/json' }
      },
      JSON.stringify({ revision: 1, query })
    );
    assert.equal(noNonce.status, 403);

    // 4. Valid POST /v1/view with nonce succeeds with security headers & validated View
    const okView = await httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/v1/view',
        method: 'POST',
        headers: {
          Host: `127.0.0.1:${port}`,
          Origin: `http://127.0.0.1:${port}`,
          'X-Halfstep-Nonce': nonce,
          'Content-Type': 'application/json'
        }
      },
      JSON.stringify({ revision: 1, query })
    );
    assert.equal(okView.status, 200);
    assert.equal(okView.headers['cache-control'], 'no-store');
    assert.equal(okView.headers['x-frame-options'], 'DENY');
    assert.equal(okView.headers['x-content-type-options'], 'nosniff');
    assert.ok(okView.headers['content-security-policy'].includes("default-src 'self'"));
    assert.equal(okView.json.v, 1);

    // 5. POST /v1/replay with stale revision returns 409 STALE
    const staleReplay = await httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/v1/replay',
        method: 'POST',
        headers: { Host: `127.0.0.1:${port}`, 'X-Halfstep-Nonce': nonce, 'Content-Type': 'application/json' }
      },
      JSON.stringify({ revision: 99, digest: okView.json.digest, ref: okView.json.marks[0].evidence[0] })
    );
    assert.equal(staleReplay.status, 409);
    assert.equal(staleReplay.json.code, 'STALE');

    // 6. POST /v1/replay with authorized ref returns 200 validated Replay
    const okReplay = await httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/v1/replay',
        method: 'POST',
        headers: { Host: `127.0.0.1:${port}`, 'X-Halfstep-Nonce': nonce, 'Content-Type': 'application/json' }
      },
      JSON.stringify({ revision: 1, digest: okView.json.digest, ref: okView.json.marks[0].evidence[0] })
    );
    assert.equal(okReplay.status, 200);
    assert.equal(okReplay.json.round.key, okView.json.marks[0].evidence[0].round);

    // 7. Advancing clock past expiry fails closed (403 EXPIRED)
    mockNow = Date.parse('2027-02-01T00:00:00Z');
    const expiredRes = await httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/v1/view',
        method: 'POST',
        headers: { Host: `127.0.0.1:${port}`, 'X-Halfstep-Nonce': nonce, 'Content-Type': 'application/json' }
      },
      JSON.stringify({ revision: 2, query })
    );
    assert.equal(expiredRes.status, 403);
    assert.equal(expiredRes.json.code, 'EXPIRED');
  } finally {
    await srv.close();
  }
});

test('guard scanner catches renamed zstd magic bytes, source maps, and public-imports-local violations (§9, §12.2)', () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'halfstep-guard-test-'));
  try {
    fs.mkdirSync(path.join(tmpRepo, 'web'), { recursive: true });
    // Renamed zstd file disguised as .txt
    fs.writeFileSync(path.join(tmpRepo, 'disguised.txt'), Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x01]));
    // Bundled source map
    fs.writeFileSync(path.join(tmpRepo, 'bundle.js.map'), '{}');
    // Public module importing local/
    fs.writeFileSync(path.join(tmpRepo, 'web', 'bad.mjs'), "import { x } from '../local/serve.mjs';\nexport default x;\n");

    const res = runGuard({ rootDir: tmpRepo, env: {} });
    assert.equal(res.status, 'FAIL');
    const rules = new Set(res.violations.map((v) => v.rule));
    assert.ok(rules.has('forbidden_binary_signature'));
    assert.ok(rules.has('forbidden_extension'));
    assert.ok(rules.has('public_imports_local'));
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test('verify-sarif enforces completed invocation, enabled rules > 0, and 0 findings (§11.1.4)', () => {
  const passSarif = {
    runs: [
      {
        tool: { driver: { rules: [{ id: 'rule-1' }] } },
        invocations: [{ executionSuccessful: true, toolExecutionNotifications: [] }],
        artifacts: [
          { location: { uri: 'engine/query.mjs' } },
          { location: { uri: 'local/serve.mjs' } },
          { location: { uri: 'web/main.mjs' } }
        ],
        results: []
      }
    ]
  };
  assert.equal(verifySarifObject(passSarif, { requiredScopePrefixes: ['engine/', 'local/', 'web/'] }).status, 'PASS');

  // Empty artifacts -> HOLD (P2-5)
  const emptyArtifacts = { ...passSarif, runs: [{ ...passSarif.runs[0], artifacts: [] }] };
  assert.equal(verifySarifObject(emptyArtifacts, { requiredScopePrefixes: ['engine/', 'local/'] }).status, 'HOLD');

  // Disabled rule -> HOLD (P2-5)
  const disabledRules = {
    ...passSarif,
    runs: [{ ...passSarif.runs[0], tool: { driver: { rules: [{ id: 'rule-1', defaultConfiguration: { enabled: false } }] } } }]
  };
  assert.equal(verifySarifObject(disabledRules).status, 'HOLD');

  // Empty rules -> HOLD
  const emptyRules = { ...passSarif, runs: [{ ...passSarif.runs[0], tool: { driver: { rules: [] } } }] };
  assert.equal(verifySarifObject(emptyRules).status, 'HOLD');

  // Warning finding -> HOLD
  const withFinding = { ...passSarif, runs: [{ ...passSarif.runs[0], results: [{ ruleId: 'rule-1', level: 'warning' }] }] };
  assert.equal(verifySarifObject(withFinding).status, 'HOLD');
});
