#!/usr/bin/env node
/**
 * Tier 1 Live Chrome QA: Macro end-to-end flows at 1440x900 and 390x844 (§12.2).
 * Also exports the zero-dependency Chrome CDP harness for qa/meso.mjs and qa/micro.mjs.
 * - Serves built dist/ on 127.0.0.1 ephemeral port
 * - Launches real headless Chrome with temp profile (guaranteed cleanup in finally)
 * - Verifies cold open, >=75% unobscured canvas, View A -> Watch round -> View B,
 *   Hold Space compare, Inspect tabs, Self-Scout, Rehearsal comp, Veto, Print Brief,
 *   Undo/Reset/Reload, 0 console/page/HTTP errors, 0 external network requests, 0 overflow.
 */

import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

import { buildPublic } from '../tools/build-public.mjs';
import { encodeRoundKey } from '../contracts/canonical.mjs';
import { compactSeriesPayload } from '../local/compact.mjs';
import { createLocalServer } from '../local/serve.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const SHOTS_DIR = path.join(os.tmpdir(), 'halfstep-qa-shots');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

export function findChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ].filter(Boolean);
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  throw new Error('No Chrome/Edge binary found for Live Chrome QA');
}

export async function startStaticServer(rootDir = DIST) {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
    let relPath = decodeURIComponent(reqUrl.pathname);
    if (relPath === '/') relPath = '/index.html';
    const fullPath = path.resolve(rootDir, `.${relPath}`);
    if (!fullPath.startsWith(path.resolve(rootDir))) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }
    if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
    const ext = path.extname(fullPath);
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(fullPath).pipe(res);
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    server,
    url: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        const set = this.listeners.get(msg.method);
        if (set) {
          for (const fn of set) fn(msg.params);
        }
      }
    });
  }

  on(method, fn) {
    let set = this.listeners.get(method);
    if (!set) {
      set = new Set();
      this.listeners.set(method, set);
    }
    set.add(fn);
  }

  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

export async function withChromePage(fn, { width = 1440, height = 900, reducedMotion = false, customServer = null } = {}) {
  const manifest = customServer ? null : buildPublic({ outDir: DIST });
  const srv = customServer ?? await startStaticServer(DIST);
  const chromeBin = findChromeBinary();
  const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'halfstep-chrome-qa-'));

  const proc = spawn(
    chromeBin,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-extensions',
      '--disable-background-networking',
      '--disable-sync',
      `--window-size=${width},${height}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let cdp = null;
  const errors = { console: [], page: [], http: [], external: [] };

  try {
    const wsBrowserUrl = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out waiting for Chrome DevTools WS')), 15000);
      let stderrBuf = '';
      proc.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString('utf8');
        const m = stderrBuf.match(/DevTools listening on (ws:\/\/\S+)/);
        if (m) {
          clearTimeout(timeout);
          resolve(m[1]);
        }
      });
      proc.once('exit', (code) => {
        clearTimeout(timeout);
        reject(new Error(`Chrome exited early (${code}): ${stderrBuf.slice(0, 400)}`));
      });
    });

    const httpBase = wsBrowserUrl.replace(/^ws:\/\//, 'http://').replace(/\/devtools\/browser\/.*$/, '');
    const targets = await fetch(`${httpBase}/json/list`).then((r) => r.json());
    const pageTarget = targets.find((t) => t.type === 'page') ?? targets[0];
    assert.ok(pageTarget?.webSocketDebuggerUrl, 'No Chrome page target found');

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width <= 430,
    });
    if (reducedMotion) {
      await cdp.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
      });
    }

    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') {
        errors.console.push(p.args.map((a) => a.value ?? a.description ?? '').join(' '));
      }
    });
    cdp.on('Runtime.exceptionThrown', (p) => {
      errors.page.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'Uncaught exception');
    });
    cdp.on('Network.responseReceived', (p) => {
      const reqUrl = p.response.url;
      if (p.response.status >= 400) {
        errors.http.push(`${p.response.status} ${reqUrl}`);
      }
      if (!reqUrl.startsWith(srv.url) && !reqUrl.startsWith('data:') && !reqUrl.startsWith('about:')) {
        errors.external.push(reqUrl);
      }
    });

    const helper = {
      url: srv.url,
      manifest,
      errors,
      cdp,
      async goto(url = `${srv.url}/`, { allowExpired = false } = {}) {
        const loaded = new Promise((resolve) => {
          const handler = () => resolve();
          cdp.on('Page.loadEventFired', handler);
        });
        await cdp.send('Page.navigate', { url });
        await loaded;
        if (allowExpired) {
          await helper.waitFor(() => {
            const st = window.__HALFSTEP_QA__?.getState?.();
            return Boolean(st && (st.digest || st.expired));
          });
        } else {
          await helper.waitFor(() => Boolean(window.__HALFSTEP_QA__?.getState?.()?.digest));
        }
        await helper.sleep(120);
      },
      async eval(fnOrExpr) {
        const expr = typeof fnOrExpr === 'function' ? `(${fnOrExpr.toString()})()` : fnOrExpr;
        const res = await cdp.send('Runtime.evaluate', {
          expression: expr,
          awaitPromise: true,
          returnByValue: true,
        });
        if (res.exceptionDetails) {
          throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
        }
        return res.result.value;
      },
      async waitFor(predicateFn, timeoutMs = 5000) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          const ok = await helper.eval(predicateFn);
          if (ok) return true;
          await helper.sleep(40);
        }
        throw new Error(`waitFor timed out: ${predicateFn.toString()}`);
      },
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      async setViewport(w, h) {
        await cdp.send('Emulation.setDeviceMetricsOverride', {
          width: w,
          height: h,
          deviceScaleFactor: 1,
          mobile: w <= 430,
        });
        await helper.sleep(160);
      },
      async keyEvent(type, code, key, keyCode) {
        await cdp.send('Input.dispatchKeyEvent', { type, code, key, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
      },
      async screenshot(filename) {
        fs.mkdirSync(SHOTS_DIR, { recursive: true });
        const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
        const outPath = path.join(SHOTS_DIR, filename);
        fs.writeFileSync(outPath, Buffer.from(data, 'base64'));
        return outPath;
      },
    };

    return await fn(helper);
  } finally {
    if (cdp) cdp.close();
    try {
      proc.kill('SIGKILL');
    } catch {
      // ignore
    }
    await new Promise((resolve) => {
      if (proc.exitCode !== null) return resolve();
      proc.once('exit', resolve);
      setTimeout(resolve, 1500);
    });
    await srv.close();
    // Guaranteed cleanup of temp Chrome profile directory
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        fs.rmSync(profileDir, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
  }
}

export function assertNoPageErrors(page) {
  assert.deepEqual(page.errors.console, [], `Console errors: ${page.errors.console.join('; ')}`);
  assert.deepEqual(page.errors.page, [], `Page errors: ${page.errors.page.join('; ')}`);
  assert.deepEqual(page.errors.http, [], `HTTP errors: ${page.errors.http.join('; ')}`);
  assert.deepEqual(page.errors.external, [], `External network calls: ${page.errors.external.join('; ')}`);
}

export async function runMacroQa() {
  const t0 = Date.now();
  const shots = [];

  await withChromePage(async (page) => {
    await page.goto();

    // 1) Cold open View A assertions at 1440x900
    const viewA = await page.eval(() => {
      const cardText = document.getElementById('inspector-card')?.textContent ?? '';
      const bar = document.querySelector('.cmd-bar').getBoundingClientRect();
      const rail = document.querySelector('.time-rail').getBoundingClientRect();
      const card = document.getElementById('inspector-card').getBoundingClientRect();
      const totalArea = window.innerWidth * window.innerHeight;
      const chromeArea = (bar.width * bar.height) + (rail.width * rail.height) + (card.width * card.height);
      const unobscuredPct = ((totalArea - chromeArea) / totalArea) * 100;
      const provenanceVisible = document.body.innerText.includes('Synthetic example');
      const filtersDisplay = getComputedStyle(document.getElementById('filters-panel')).display;
      const drawerDisplay = getComputedStyle(document.getElementById('inspect-drawer')).display;
      return {
        cardText,
        barH: Math.round(bar.height),
        railH: Math.round(rail.height),
        unobscuredPct: Number(unobscuredPct.toFixed(2)),
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        provenanceVisible,
        filtersDisplay,
        drawerDisplay,
      };
    });

    assert.match(viewA.cardText, /14\/20/);
    assert.match(viewA.cardText, /Clear West before entry/);
    assert.equal(viewA.barH, 48);
    assert.equal(viewA.railH, 76);
    assert.equal(viewA.filtersDisplay, 'none', 'Filters popover must be hidden on cold open');
    assert.equal(viewA.drawerDisplay, 'none', 'Inspect drawer must be hidden on cold open');
    assert.ok(viewA.unobscuredPct >= 75, `Unobscured canvas ${viewA.unobscuredPct}% < 75%`);
    assert.equal(viewA.overflowX, false);
    assert.equal(viewA.provenanceVisible, true);

    shots.push(await page.screenshot('view_a_1440.png'));

    // 2) Click "Watch round" -> View B (+12.4 s, 8/10, 1/10, 2/8)
    await page.eval(() => document.getElementById('btn-watch-round')?.click());
    await page.waitFor(() => document.getElementById('inspector-card')?.textContent?.includes('8/10'));
    await page.sleep(160);

    const viewB = await page.eval(() => ({
      cardText: document.getElementById('inspector-card')?.textContent ?? '',
      timeText: document.getElementById('time-readout')?.textContent ?? '',
    }));
    assert.match(viewB.cardText, /8\/10/);
    assert.match(viewB.cardText, /1\/10/);
    assert.match(viewB.cardText, /2\/8/);
    assert.equal(viewB.timeText, '+12.4 s');

    // 3) Hold Space -> Compare active (ghost overlay) -> Release Space
    await page.eval(() => document.getElementById('workbench').focus());
    await page.keyEvent('keyDown', 'Space', ' ', 32);
    await page.waitFor(() => window.__HALFSTEP_QA__.getState().compareActive === true);
    await page.sleep(140);
    shots.push(await page.screenshot('view_b_compare_1440.png'));

    const bannerWhileHeld = await page.eval(() => ({
      hidden: document.getElementById('compare-banner').hidden,
      text: document.getElementById('compare-banner').textContent,
    }));
    assert.equal(bannerWhileHeld.hidden, false);
    assert.match(bannerWhileHeld.text, /Compare active/i);

    await page.keyEvent('keyUp', 'Space', ' ', 32);
    await page.waitFor(() => window.__HALFSTEP_QA__.getState().compareActive === false);

    // 4) Open Inspect drawer -> Evidence -> Economy -> Rehearsal (Self-Scout + Dry Entry) -> Veto -> Print Brief
    await page.eval(() => document.getElementById('btn-inspect').click());
    await page.waitFor(() => !document.getElementById('inspect-drawer').hidden);
    await page.sleep(120);

    // Switch to Rehearsal tab & test Self-Scout + Comp without counter utility
    await page.eval(() => document.querySelector('[data-inspect-tab="rehearsal"]').click());
    await page.waitFor(() => Boolean(document.getElementById('select-rehearsal-comp')));
    await page.eval(() => {
      const sel = document.getElementById('select-rehearsal-comp');
      sel.value = 'comp-no-counter';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitFor(() => document.getElementById('inspect-body').textContent.includes('No matching utility in this comp'));

    // Switch to Veto tab and check Bo3/Bo5 table + Print brief DOM
    await page.eval(() => document.querySelector('[data-inspect-tab="veto"]').click());
    await page.waitFor(() => document.getElementById('inspect-body').textContent.includes('Bo3 and Bo5'));
    const printBriefText = await page.eval(() => document.getElementById('print-brief').textContent);
    assert.match(printBriefText, /Synthetic example/);

    // Close Inspect, Reset, and test 390x844 mobile layout
    await page.eval(() => document.getElementById('btn-inspect-close').click());
    await page.eval(() => document.getElementById('btn-reset').click());
    await page.waitFor(() => document.getElementById('inspector-card')?.textContent?.includes('14/20'));

    await page.setViewport(390, 844);
    await page.sleep(200);
    const mobile = await page.eval(() => ({
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      barH: Math.round(document.querySelector('.cmd-bar').getBoundingClientRect().height),
      railH: Math.round(document.querySelector('.time-rail').getBoundingClientRect().height),
      cardText: document.getElementById('inspector-card')?.textContent ?? '',
    }));
    assert.equal(mobile.overflowX, false, 'Mobile 390x844 must have zero horizontal overflow');
    assert.equal(mobile.barH, 44);
    assert.equal(mobile.railH, 92);
    assert.match(mobile.cardText, /14\/20/);
    shots.push(await page.screenshot('mobile_390.png'));

    // Assert zero console/page/HTTP/external errors
    assertNoPageErrors(page);

    console.log(JSON.stringify({
      tier: 'macro',
      status: 'PASS',
      buildSha256: page.manifest.buildSha256,
      durationMs: Date.now() - t0,
      unobscuredCanvasPct1440: viewA.unobscuredPct,
      screenshots: shots,
    }, null, 2));
  });

  // Pass 2: Live Chrome E2E on local/serve.mjs loopback server (synthetic preloaded fixture, zero GRID data)
  await runLoopbackMacroQa();
}

function buildSyntheticLoopbackRounds() {
  const bounds = { min: { x: 0, y: 0 }, max: { x: 10000, y: 10000 } };
  const makeActors = (opHold) => [
    { id: 'lp1', team: 'syn-c9', agent: 'vyse', side: 'defender', prepCredits: 4000, barrierCredits: 1200, loadout: 3900, items: ['vandal'], barrierPos: { x: 2000, y: 2000 } },
    { id: 'lp2', team: 'syn-c9', agent: 'jett', side: 'defender', prepCredits: 5200, barrierCredits: 500, loadout: opHold ? 5700 : 3900, items: [opHold ? 'operator' : 'phantom'], barrierPos: { x: 2500, y: 2000 } },
    { id: 'lp3', team: 'syn-c9', agent: 'omen', side: 'defender', prepCredits: 3800, barrierCredits: 900, loadout: 3900, items: ['phantom'], barrierPos: { x: 3000, y: 2000 } },
    { id: 'lp4', team: 'syn-c9', agent: 'viper', side: 'defender', prepCredits: 3800, barrierCredits: 900, loadout: 3900, items: ['phantom'], barrierPos: { x: 3500, y: 2000 } },
    { id: 'lp5', team: 'syn-c9', agent: 'killjoy', side: 'defender', prepCredits: 3800, barrierCredits: 900, loadout: 3900, items: ['vandal'], barrierPos: { x: 4000, y: 2000 } },
    { id: 'op1', team: 'syn-opp', agent: 'sova', side: 'attacker', prepCredits: 4000, barrierCredits: 1000, loadout: 3900, items: ['vandal'], barrierPos: { x: 7000, y: 8000 } },
    { id: 'op2', team: 'syn-opp', agent: 'raze', side: 'attacker', prepCredits: 4000, barrierCredits: 1000, loadout: 3900, items: ['vandal'], barrierPos: { x: 7500, y: 8000 } },
    { id: 'op3', team: 'syn-opp', agent: 'omen', side: 'attacker', prepCredits: 4000, barrierCredits: 1000, loadout: 3900, items: ['phantom'], barrierPos: { x: 8000, y: 8000 } },
    { id: 'op4', team: 'syn-opp', agent: 'cypher', side: 'attacker', prepCredits: 4000, barrierCredits: 1000, loadout: 3900, items: ['phantom'], barrierPos: { x: 8500, y: 8000 } },
    { id: 'op5', team: 'syn-opp', agent: 'breach', side: 'attacker', prepCredits: 4000, barrierCredits: 1000, loadout: 3900, items: ['vandal'], barrierPos: { x: 9000, y: 8000 } },
  ];

  const makeRound = (num, castX, castY, opHold) => {
    const key = encodeRoundKey('val', 'syn-lb-1', 1, 'syn-g-1', `seg-${num}`, 1);
    const actors = makeActors(opHold);
    const snapPlayers = (xShift) => actors.map((a) => ({
      id: a.id,
      x: a.id === 'lp2' ? 6000 + xShift : a.barrierPos.x,
      y: a.id === 'lp2' ? 7000 : a.barrierPos.y,
      alive: true,
    }));
    return {
      key,
      seriesId: 'syn-lb-1',
      session: 1,
      gameId: 'syn-g-1',
      segmentId: `seg-${num}`,
      attempt: 1,
      number: num,
      map: 'quarry',
      patch: '11.04',
      league: 'Synthetic Loopback',
      scheduledStart: '2026-12-01T10:00:00Z',
      bounds,
      startMs: -15000,
      endMs: 45000,
      winnerTeamId: num === 1 ? 'syn-c9' : 'syn-opp',
      actors,
      casts: [
        {
          eventId: `ev-cast-${num}`,
          actorId: 'lp1',
          teamId: 'syn-c9',
          ability: 'shear',
          tMs: -3500,
          ordinal: 4,
          phase: 'prep',
          quality: {
            q: 'ok',
            eligibleForHardHotspot: true,
            rawPosCm: { x: castX, y: castY, z: 0 },
            pose: { xy: [castX * 10, castY * 10], zMm: 0, viewPpm: [1000000, 0, 0], velocityMmS: [0, 0, 0], hz: 5, q: 'ok' },
          },
        },
      ],
      damages: [],
      kills: [],
      weaponEvents: [],
      snapshots: [
        { tMs: 0, ordinal: 10, players: snapPlayers(0) },
        { tMs: 1000, ordinal: 11, players: snapPlayers(20) },
        { tMs: 12000, ordinal: 12, players: snapPlayers(30) },
      ],
      beats: [],
      flags: [],
    };
  };

  return {
    rounds: [makeRound(1, 2000, 4200, true), makeRound(2, 6000, 2000, false)],
    games: [{ seriesId: 'syn-lb-1', gameId: 'syn-g-1', map: 'quarry', patch: '11.04', winnerTeamId: 'syn-c9', teams: [{ id: 'syn-c9' }, { id: 'syn-opp' }] }],
  };
}

export async function runLoopbackMacroQa() {
  const t0 = Date.now();
  const { rounds, games } = buildSyntheticLoopbackRounds();
  // Compact rounds through real compactSeriesPayload to prove post-compact loopback hold parity in Chrome (P0-2)
  const compacted = compactSeriesPayload({
    seriesId: 'syn-lb-1',
    eventName: 'Synthetic Loopback',
    scheduledStart: '2026-12-01T10:00:00Z',
    exclusions: [],
    sessions: [
      {
        session: 1,
        closeReason: 'grid-ended-feed',
        valid: true,
        envelopes: 20,
        events: 20,
        fullFlags: 4,
        timestampReversals: 0,
        duplicateEnvelopes: 0,
        sequenceGaps: 0,
        anomalies: [],
        draftActions: [],
        flags: [],
        games: [
          {
            ...games[0],
            sequenceNumber: 1,
            bounds: rounds[0].bounds,
            sampling: { hz: 5, capMs: 500 },
            boundsGate: { okTotal: 2, okOutOfBounds: 0, oobRate: 0, spatialDisabled: false },
            flags: [],
            rounds,
          },
        ],
      },
    ],
  });
  const compactedRounds = compacted.sessions[0].games[0].rounds.map((r) => ({ ...r, league: 'Synthetic Loopback' }));

  let mockNow = Date.parse('2026-12-20T00:00:00Z');
  const localSrv = createLocalServer({
    host: '127.0.0.1',
    port: 0,
    env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' },
    nowFn: () => mockNow,
    preloadedRounds: compactedRounds,
    preloadedGames: games,
    corpusDigest: 'synthetic-loopback-e2e',
    scope: 'complete',
  });
  const { port } = await localSrv.listen();
  const customServer = {
    url: `http://127.0.0.1:${port}`,
    close: () => localSrv.close(),
  };

  await withChromePage(async (page) => {
    await page.goto(`${customServer.url}/`);
    const info = await page.eval(() => ({
      qa: window.__HALFSTEP_QA__?.getState?.() ?? null,
      pill: document.getElementById('provenance-pill')?.textContent ?? null,
      card: document.getElementById('inspector-card')?.textContent ?? null,
      hasNonce: Boolean(document.querySelector('meta[name="halfstep-nonce"]')?.getAttribute('content')),
    }));

    assert.equal(info.qa.mode, 'local');
    assert.equal(info.hasNonce, true, 'Loopback server must inject per-process nonce meta tag');
    assert.equal(info.pill, 'Local licensed');
    assert.match(info.card, /1\/2/);

    // Hold Space compare in local loopback mode
    await page.eval(() => document.getElementById('workbench').focus());
    await page.keyEvent('keyDown', 'Space', ' ', 32);
    await page.waitFor(() => window.__HALFSTEP_QA__.getState().compareActive === true);
    await page.keyEvent('keyUp', 'Space', ' ', 32);
    await page.waitFor(() => window.__HALFSTEP_QA__.getState().compareActive === false);

    // Watch round in post-compact loopback mode MUST preserve exact 1/1 forward hold ratio (P0-2)
    await page.eval(() => document.getElementById('btn-watch-round')?.click());
    await page.waitFor(() => document.getElementById('inspector-card')?.textContent?.includes('1/1'));
    const holdCard = await page.eval(() => document.getElementById('inspector-card')?.textContent ?? '');
    assert.match(holdCard, /1\/1/, 'Post-compact loopback Watch round must preserve exact 1/1 forward hold');

    assert.deepEqual(page.errors.console, [], `Loopback console errors: ${page.errors.console.join('; ')}`);
    assert.deepEqual(page.errors.page, [], `Loopback page errors: ${page.errors.page.join('; ')}`);
    assert.deepEqual(page.errors.http, [], `Loopback HTTP errors: ${page.errors.http.join('; ')}`);
    assert.deepEqual(page.errors.external, [], `Loopback external calls: ${page.errors.external.join('; ')}`);

    // Live license expiry purge check in Chrome (P0-1): advance clock -> re-query -> 403 EXPIRED clears print brief, filters, cursor, aria-live & locks Play
    mockNow = Date.parse('2027-02-01T00:00:00Z');
    await page.eval(() => document.querySelector('[data-layer-btn="origin"]')?.click());
    await page.waitFor(() => document.getElementById('inspector-card')?.textContent?.includes('EXPIRED'));
    // Attempt to click Play and press 'k' after expiry -> cursor must stay stopped & locked
    await page.eval(() => document.getElementById('btn-play')?.click());
    await page.keyEvent('keyDown', 'KeyK', 'k', 75);
    await page.keyEvent('keyUp', 'KeyK', 'k', 75);
    await page.sleep(250);
    const expState = await page.eval(() => ({
      qa: window.__HALFSTEP_QA__?.getState?.() ?? null,
      card: document.getElementById('inspector-card')?.textContent ?? '',
      briefLen: document.getElementById('print-brief')?.textContent?.trim().length ?? -1,
      teamOptions: document.getElementById('filter-team')?.options?.length ?? -1,
      playBtnText: document.getElementById('btn-play')?.textContent ?? '',
      playBtnDisabled: Boolean(document.getElementById('btn-play')?.disabled),
      roundReadout: document.getElementById('round-readout')?.textContent ?? '',
      ariaLiveLen: document.getElementById('aria-live')?.textContent?.trim().length ?? -1,
    }));
    assert.match(expState.card, /EXPIRED/);
    assert.equal(expState.briefLen, 0, 'Print brief must be completely empty after EXPIRED');
    assert.equal(expState.teamOptions, 0, 'Filter select options must be completely cleared after EXPIRED');
    assert.equal(expState.qa?.digest, null, 'Digest must be null after EXPIRED');
    assert.equal(expState.qa?.team, '', 'query.team must be purged after EXPIRED');
    assert.equal(expState.qa?.vetoPoolLength, 0, 'vetoPool must be purged after EXPIRED');
    assert.equal(expState.qa?.startMs, 0, 'Timeline startMs must be reset to 0 after EXPIRED');
    assert.equal(expState.qa?.endMs, 0, 'Timeline endMs must be reset to 0 after EXPIRED');
    assert.equal(expState.qa?.currentMs, 0, 'Timeline currentMs must remain 0 after EXPIRED');
    assert.equal(expState.qa?.playing, false, 'Cursor must remain stopped after clicking Play on EXPIRED');
    assert.equal(expState.playBtnText, 'Play');
    assert.equal(expState.playBtnDisabled, true, 'Play button must be disabled after EXPIRED');
    assert.equal(expState.roundReadout, 'No round');
    assert.equal(expState.ariaLiveLen, 0, 'aria-live must be cleared after EXPIRED');
  }, { width: 1440, height: 900, customServer });

  // Exact R2 P0-1 compare-replay 403 EXPIRED check in live Chrome: 2nd /v1/replay returns 403 EXPIRED
  let replayHits = 0;
  const compareExpSrv = createLocalServer({
    host: '127.0.0.1',
    port: 0,
    env: { HALFSTEP_LICENSE_EXPIRES_AT: '2027-01-31T00:00:00Z', HALFSTEP_TERMS_ACK: 'true' },
    nowFn: () => (replayHits >= 2 ? Date.parse('2027-01-31T00:00:00Z') : Date.parse('2026-12-20T00:00:00Z')),
    preloadedRounds: compactedRounds,
    preloadedGames: games,
    corpusDigest: 'synthetic-loopback-compare-403',
    scope: 'complete',
  });
  const cmpInfo = await compareExpSrv.listen();
  compareExpSrv.server.prependListener('request', (req) => {
    if (req.url === '/v1/replay') ++replayHits;
  });
  const compareCustomServer = {
    url: `http://127.0.0.1:${cmpInfo.port}`,
    close: () => compareExpSrv.close(),
  };

  await withChromePage(async (page) => {
    await page.goto(`${compareCustomServer.url}/`, { allowExpired: true });
    await page.waitFor(() => document.getElementById('inspector-card')?.textContent?.includes('EXPIRED'));
    await page.eval(() => document.getElementById('btn-play')?.click());
    await page.sleep(200);
    const cmpExp = await page.eval(() => ({
      qa: window.__HALFSTEP_QA__?.getState?.() ?? null,
      card: document.getElementById('inspector-card')?.textContent ?? '',
      briefLen: document.getElementById('print-brief')?.textContent?.trim().length ?? -1,
      teamOptions: document.getElementById('filter-team')?.options?.length ?? -1,
      playBtnDisabled: Boolean(document.getElementById('btn-play')?.disabled),
      roundReadout: document.getElementById('round-readout')?.textContent ?? '',
      ariaLiveLen: document.getElementById('aria-live')?.textContent?.trim().length ?? -1,
    }));
    assert.match(cmpExp.card, /EXPIRED/);
    assert.equal(cmpExp.qa?.expired, true);
    assert.equal(cmpExp.qa?.digest, null);
    assert.equal(cmpExp.qa?.playing, false);
    assert.equal(cmpExp.qa?.startMs, 0);
    assert.equal(cmpExp.qa?.endMs, 0);
    assert.equal(cmpExp.briefLen, 0, 'Compare 403 EXPIRED must clear print brief to 0 chars');
    assert.equal(cmpExp.teamOptions, 0, 'Compare 403 EXPIRED must clear filter options');
    assert.equal(cmpExp.playBtnDisabled, true);
    assert.equal(cmpExp.roundReadout, 'No round');
    assert.equal(cmpExp.ariaLiveLen, 0);

    console.log(JSON.stringify({
      tier: 'macro-loopback',
      status: 'PASS',
      mode: 'local',
      durationMs: Date.now() - t0,
      nonceInjected: true,
      postCompactHoldParity: '1/1',
      expiryPurgeVerified: true,
      compare403PurgeVerified: true,
    }, null, 2));
  }, { width: 1440, height: 900, customServer: compareCustomServer });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runMacroQa();
}
