#!/usr/bin/env node
/**
 * Tier 3 Live Chrome QA: Micro accessibility, precision, typography, tap targets,
 * keyboard-only flow, focus restoration, reduced-motion, and 360/390/1440 viewports (§12.2).
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { withChromePage } from './macro.mjs';

export async function runMicroQa() {
  const t0 = Date.now();
  const shotPaths = [];

  // Pass A: 360x800, 390x844, 1440x900 precision checks
  await withChromePage(async (page) => {
    await page.goto();

    for (const [w, h] of [[1440, 900], [390, 844], [360, 800]]) {
      await page.setViewport(w, h);
      await page.sleep(160);

      const audit = await page.eval(() => {
        const overflowX = document.documentElement.scrollWidth > document.documentElement.clientWidth;
        const smallText = [];
        const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          if (!node.nodeValue || !node.nodeValue.trim()) continue;
          const el = node.parentElement;
          if (!el || el.closest('[hidden]') || el.closest('.sr-only') || el.closest('.print-brief')) continue;
          const cs = getComputedStyle(el);
          if (cs.display === 'none' || cs.visibility === 'hidden') continue;
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          const fsPx = parseFloat(cs.fontSize);
          if (fsPx < 12) {
            smallText.push({ text: node.nodeValue.trim().slice(0, 24), fsPx });
          }
        }

        const smallTaps = [];
        const clippedBtns = [];
        if (window.innerWidth <= 430) {
          for (const btn of document.querySelectorAll('button')) {
            if (btn.closest('[hidden]')) continue;
            const cs = getComputedStyle(btn);
            if (cs.display === 'none' || cs.visibility === 'hidden') continue;
            const rect = btn.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) continue;
            if (rect.height < 43.5) {
              smallTaps.push({ label: btn.textContent.trim(), w: Math.round(rect.width), h: Math.round(rect.height) });
            }
            if (rect.right > window.innerWidth + 1 || rect.left < -1) {
              clippedBtns.push({ label: btn.textContent.trim(), left: Math.round(rect.left), right: Math.round(rect.right), vw: window.innerWidth });
            }
          }
        }

        return {
          width: window.innerWidth,
          overflowX,
          smallText,
          smallTaps,
          clippedBtns,
        };
      });

      assert.equal(audit.overflowX, false, `Horizontal overflow detected at ${w}x${h}`);
      assert.deepEqual(audit.smallText, [], `Text < 12px at ${w}x${h}: ${JSON.stringify(audit.smallText)}`);
      assert.deepEqual(audit.smallTaps, [], `Mobile tap targets < 44px at ${w}x${h}: ${JSON.stringify(audit.smallTaps)}`);
      assert.deepEqual(audit.clippedBtns, [], `Buttons clipped off-screen at ${w}x${h}: ${JSON.stringify(audit.clippedBtns)}`);

      if (w === 360) {
        shotPaths.push(await page.screenshot('mobile_360.png'));
      }
    }

    // Mobile 360x800 navigation parity (P1-11) & dynamic card Escape focus restoration (P2-4)
    await page.setViewport(360, 800);
    await page.sleep(160);
    await page.eval(() => document.getElementById('btn-watch-round')?.click());
    await page.waitFor(() => document.getElementById('inspector-card')?.textContent?.includes('8/10'));
    await page.sleep(120);

    // Focus Evidence and Economy button inside dynamically re-rendered card, open drawer, press Escape -> focus restores!
    await page.eval(() => {
      const btn = document.querySelector('[data-focus-id="card-evidence-economy"]');
      btn.focus();
      btn.click();
    });
    await page.waitFor(() => !document.getElementById('inspect-drawer').hidden);
    await page.keyEvent('keyDown', 'Escape', 'Escape', 27);
    await page.waitFor(() => document.getElementById('inspect-drawer').hidden);
    const restoredFocusId = await page.eval(() => document.activeElement?.dataset?.focusId ?? document.activeElement?.tagName);
    assert.equal(restoredFocusId, 'card-evidence-economy', 'Escape must restore focus to re-rendered Evidence and Economy button at 360px');

    // Return from Holds -> Setup Origins -> Impact QA -> Reset without reload at 360px
    await page.eval(() => document.querySelector('[data-mobile-layer-btn="origin"]')?.click());
    await page.waitFor(() => document.getElementById('inspector-card')?.textContent?.includes('14/20'));
    await page.eval(() => document.querySelector('[data-mobile-layer-btn="estimate"]')?.click());
    await page.waitFor(() => document.getElementById('inspector-card')?.textContent?.includes('10.0 m'));
    await page.eval(() => document.querySelector('[data-mobile-reset-btn]')?.click());
    await page.waitFor(() => document.getElementById('inspector-card')?.textContent?.includes('14/20'));

    // Also verify 390x844 Watch round -> return to Setup Origins without reload
    await page.setViewport(390, 844);
    await page.sleep(120);
    await page.eval(() => document.getElementById('btn-watch-round')?.click());
    await page.waitFor(() => document.getElementById('inspector-card')?.textContent?.includes('8/10'));
    await page.eval(() => document.querySelector('[data-mobile-layer-btn="origin"]')?.click());
    await page.waitFor(() => document.getElementById('inspector-card')?.textContent?.includes('14/20'));

    // Keyboard-only timeline step (+1s / -1s) and Escape focus restoration on Inspect drawer
    await page.setViewport(1440, 900);
    await page.eval(() => document.getElementById('workbench').focus());
    const tBefore = await page.eval(() => window.__HALFSTEP_QA__.getState().currentMs);
    await page.keyEvent('keyDown', 'ArrowRight', 'ArrowRight', 39);
    await page.sleep(80);
    const tAfterRight = await page.eval(() => window.__HALFSTEP_QA__.getState().currentMs);
    assert.equal(tAfterRight, tBefore + 1000, 'ArrowRight must step +1000 ms');

    await page.keyEvent('keyDown', 'ArrowLeft', 'ArrowLeft', 37);
    await page.sleep(80);
    const tAfterLeft = await page.eval(() => window.__HALFSTEP_QA__.getState().currentMs);
    assert.equal(tAfterLeft, tBefore, 'ArrowLeft must step -1000 ms');

    // Open Inspect via button, then press Escape and verify focus restores to #btn-inspect
    await page.eval(() => {
      const btn = document.getElementById('btn-inspect');
      btn.focus();
      btn.click();
    });
    await page.waitFor(() => !document.getElementById('inspect-drawer').hidden);
    await page.keyEvent('keyDown', 'Escape', 'Escape', 27);
    await page.waitFor(() => document.getElementById('inspect-drawer').hidden);
    const activeId = await page.eval(() => document.activeElement?.id);
    assert.equal(activeId, 'btn-inspect', 'Escape must restore focus to triggering Inspect button');

    assert.deepEqual(page.errors.console, []);
    assert.deepEqual(page.errors.page, []);
    assert.deepEqual(page.errors.http, []);
    assert.deepEqual(page.errors.external, []);
  }, { width: 1440, height: 900 });

  // Pass B: prefers-reduced-motion: reduce (Play steps discretely without continuous autoplay)
  await withChromePage(async (page) => {
    await page.goto();
    const t0Ms = await page.eval(() => window.__HALFSTEP_QA__.getState().currentMs);
    await page.eval(() => document.getElementById('btn-play').click());
    await page.sleep(150);
    const afterPlay = await page.eval(() => ({
      ms: window.__HALFSTEP_QA__.getState().currentMs,
      pressed: document.getElementById('btn-play').getAttribute('aria-pressed'),
    }));
    assert.equal(afterPlay.pressed, 'false', 'Reduced motion must not enter continuous autoplay');
    assert.ok(afterPlay.ms > t0Ms, 'Reduced motion Play must step discretely to next beat');

    assert.deepEqual(page.errors.console, []);
    assert.deepEqual(page.errors.page, []);
    assert.deepEqual(page.errors.http, []);
    assert.deepEqual(page.errors.external, []);

    console.log(JSON.stringify({
      tier: 'micro',
      status: 'PASS',
      buildSha256: page.manifest.buildSha256,
      durationMs: Date.now() - t0,
      viewportsChecked: ['1440x900', '390x844', '360x800'],
      reducedMotionVerified: true,
      screenshots: shotPaths,
    }, null, 2));
  }, { width: 1440, height: 900, reducedMotion: true });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runMicroQa();
}
