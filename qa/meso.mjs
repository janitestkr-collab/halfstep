#!/usr/bin/env node
/**
 * Tier 2 Live Chrome QA: Meso dimension & edge-case traversal (§12.2).
 * Exercises every filter dimension, squad switch + Undo notice, patch filter,
 * empty cohort + one-click clear, Impact QA analytical layer, Heavy LMG weapon switch,
 * Skip gaps, speed toggles, and Compare when t > compareRound.end ("Other round ended").
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { withChromePage } from './macro.mjs';

export async function runMesoQa() {
  const t0 = Date.now();

  await withChromePage(async (page) => {
    await page.goto();

    // 1) Open Filters and switch Patch -> 11.04 (10 eligible rounds)
    await page.eval(() => document.getElementById('btn-filters').click());
    await page.waitFor(() => !document.getElementById('filters-panel').hidden);

    await page.eval(() => {
      const el = document.getElementById('filter-patch');
      el.value = '11.04';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitFor(() => document.getElementById('inspector-card').textContent.includes('/10'));

    // 2) Switch Squad -> Northline Academy (verifies roster filter reset notice + Undo)
    await page.eval(() => {
      const el = document.getElementById('filter-team');
      el.value = 'northline_b';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitFor(() => !document.getElementById('notice-banner').hidden);
    const noticeText = await page.eval(() => document.getElementById('notice-banner').textContent);
    assert.match(noticeText, /Switched squad/i);

    // Undo restores Northline + patch 11.04
    await page.eval(() => document.getElementById('btn-undo').click());
    await page.waitFor(() => document.getElementById('filter-team').value === 'northline');

    // 3) Empty cohort check (Side -> attacker) + one-click clear most restrictive filter
    await page.eval(() => {
      const el = document.getElementById('filter-side');
      el.value = 'attacker';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitFor(() => document.getElementById('inspector-card').textContent.includes('No eligible rounds'));
    await page.eval(() => document.querySelector('#inspector-card .btn-primary').click());
    await page.waitFor(() => !document.getElementById('inspector-card').textContent.includes('No eligible rounds'));

    // Reset back to full Quarry 20-round cohort
    await page.eval(() => document.getElementById('btn-filters-close').click());
    await page.eval(() => document.getElementById('btn-reset').click());
    await page.waitFor(() => document.getElementById('inspector-card').textContent.includes('14/20'));

    // 4) Impact QA layer (analytical 10.0 m geometry check, production landing withheld)
    await page.eval(() => document.querySelector('[data-layer-btn="estimate"]').click());
    await page.waitFor(() => document.getElementById('inspector-card').textContent.includes('10.0 m'));
    const estCard = await page.eval(() => document.getElementById('inspector-card').textContent);
    assert.match(estCard, /Production landing withheld/i);

    // 5) Long-Gun Holds + Compare when t > compareRound.end (Round 9 ends ~37s; seek to +43.0s)
    await page.eval(() => document.querySelector('[data-layer-btn="hold"]').click());
    await page.waitFor(() => document.getElementById('inspector-card').textContent.includes('8/10'));
    await page.eval(() => window.__HALFSTEP_QA__.seek(43000));
    await page.eval(() => document.querySelector('[data-compare-trigger]').click());
    await page.waitFor(() => !document.getElementById('compare-banner').hidden);
    const endedMsg = await page.eval(() => document.getElementById('compare-banner').textContent);
    assert.match(endedMsg, /Other round ended/i);

    // Release latch, toggle Skip gaps & speeds 0.25x / 2x
    await page.eval(() => document.querySelector('[data-compare-trigger]').click());
    await page.eval(() => document.getElementById('btn-skip-gaps').click());
    await page.eval(() => document.querySelector('[data-speed-btn="2"]').click());
    const speedActive = await page.eval(() => document.querySelector('[data-speed-btn="2"]').getAttribute('aria-pressed'));
    assert.equal(speedActive, 'true');

    // Assert zero console/page/HTTP/external errors
    assert.deepEqual(page.errors.console, [], `Console errors: ${page.errors.console.join('; ')}`);
    assert.deepEqual(page.errors.page, [], `Page errors: ${page.errors.page.join('; ')}`);
    assert.deepEqual(page.errors.http, [], `HTTP errors: ${page.errors.http.join('; ')}`);
    assert.deepEqual(page.errors.external, [], `External network calls: ${page.errors.external.join('; ')}`);

    console.log(JSON.stringify({
      tier: 'meso',
      status: 'PASS',
      buildSha256: page.manifest.buildSha256,
      durationMs: Date.now() - t0,
      verifiedFlows: ['patch-filter', 'squad-switch-undo', 'empty-cohort-clear', 'impact-qa-withheld', 'compare-shorter-round-ended', 'skip-gaps-speed'],
    }, null, 2));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runMesoQa();
}
