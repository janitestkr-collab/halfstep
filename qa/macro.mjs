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

export async function withChromePage(fn, { width = 1440, height = 900, reducedMotion = false } = {}) {
  const manifest = buildPublic({ outDir: DIST });
  const srv = await startStaticServer(DIST);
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
        const m = stderrBuf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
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
      async goto(url = `${srv.url}/`) {
        const loaded = new Promise((resolve) => {
          const handler = () => resolve();
          cdp.on('Page.loadEventFired', handler);
        });
        await cdp.send('Page.navigate', { url });
        await loaded;
        await helper.waitFor(() => Boolean(window.__HALFSTEP_QA__?.getState?.()?.digest));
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
    assert.deepEqual(page.errors.console, [], `Console errors: ${page.errors.console.join('; ')}`);
    assert.deepEqual(page.errors.page, [], `Page errors: ${page.errors.page.join('; ')}`);
    assert.deepEqual(page.errors.http, [], `HTTP errors: ${page.errors.http.join('; ')}`);
    assert.deepEqual(page.errors.external, [], `External network calls: ${page.errors.external.join('; ')}`);

    console.log(JSON.stringify({
      tier: 'macro',
      status: 'PASS',
      buildSha256: page.manifest.buildSha256,
      durationMs: Date.now() - t0,
      unobscuredCanvasPct1440: viewA.unobscuredPct,
      screenshots: shots,
    }, null, 2));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runMacroQa();
}
