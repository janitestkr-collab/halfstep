#!/usr/bin/env node
/**
 * Tier 2 Live Chrome QA: Meso dimension, 3-map x 4-lens, 6-drill, & edge-case traversal (§10).
 * Exercises patch filter, squad switch + Undo, empty cohort recovery, Impact QA (Geometry + Calibrated 39->18 + Withheld),
 * Operator $4,700+ vs Odin (threshold hidden), Carriers, Foundry & Harbor 5v5 drills A/B,
 * #map=harbor deep link normalization -> canonical canal + Harbor display name,
 * Compare shorter round ended (+43.0 s), Skip gaps, and speed toggles.
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertNoPageErrors, withChromePage } from './macro.mjs';

export async function runMesoQa() {
  const t0 = Date.now();
  const shots = [];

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
    assert.equal(await page.eval(() => window.__HALFSTEP_QA__.getState().source), 'evidence');

    // 2) Switch Squad -> Northline Academy (verifies roster filter reset notice + Undo)
    await page.eval(() => {
      const el = document.getElementById('filter-team');
      el.value = 'northline_b';
      el.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitFor(() => !document.getElementById('notice-banner').hidden);
    const noticeText = await page.eval(() => document.getElementById('notice-banner').textContent);
    assert.match(noticeText, /Switched squad/i);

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

    // 4) Impact QA: Geometry QA -> Calibrated demo (39 -> 1.90 m, 18 -> Withheld/null) -> Withheld
    await page.eval(() => document.querySelector('[data-sub-btn="impact-qa"]').click());
    await page.waitFor(() => document.getElementById('inspector-card').textContent.includes('10.0 m'));
    const estCard = await page.eval(() => document.getElementById('inspector-card').textContent);
    assert.match(estCard, /Production landing withheld/i);

    await page.eval(() => {
      const calBtn = [...document.querySelectorAll('#inspector-card button')].find((b) => b.textContent.trim() === 'Calibrated demo');
      calBtn.click();
    });
    await page.waitFor(() => document.getElementById('inspector-card').textContent.includes('1.90 m'));
    await page.sleep(140);
    shots.push(await page.screenshot('impact_calibrated_39.png'));

    await page.eval(() => {
      const btn18 = [...document.querySelectorAll('#inspector-card button')].find((b) => b.textContent.includes('18 examples'));
      btn18.click();
    });
    await page.waitFor(() => document.getElementById('inspector-card').textContent.includes('n=18'));
    await page.sleep(140);
    const cal18Text = await page.eval(() => document.getElementById('inspector-card').textContent);
    assert.match(cal18Text, /Withheld/);
    assert.match(cal18Text, /Rank 19 exceeds n=18/);
    shots.push(await page.screenshot('impact_withheld_18.png'));

    // 5) Operator & Odin lens: $4,700+ step curve, Odin hides $4,700, Carriers, R9 ended at +43.0 s
    await page.eval(() => document.querySelector('[data-sub-btn="threshold"]').click());
    await page.waitFor(() => Boolean(document.querySelector('.step-curve-svg')));
    await page.sleep(140);
    const opThreshText = await page.eval(() => document.getElementById('inspector-card').textContent);
    assert.match(opThreshText, /4,700/);
    shots.push(await page.screenshot('lens2_economy_4700.png'));

    await page.eval(() => {
      const odinBtn = [...document.querySelectorAll('#inspector-card button')].find((b) => b.textContent.includes('Odin'));
      odinBtn.click();
    });
    await page.waitFor(() => document.getElementById('inspector-card').textContent.includes('hidden for Odin'));

    await page.eval(() => document.querySelector('[data-sub-btn="carriers"]').click());
    await page.waitFor(() => Boolean(document.querySelector('.carrier-list')));

    await page.eval(() => {
      const opBtn = [...document.querySelectorAll('#inspector-card button')].find((b) => b.textContent.includes('Long Rifle'));
      opBtn.click();
    });
    await page.waitFor(() => document.getElementById('inspector-card').textContent.includes('Soren'));

    await page.eval(() => document.querySelector('[data-lens-btn="weapon"]').click());
    await page.waitFor(() => document.getElementById('inspector-card').textContent.includes('8/10'));
    await page.eval(() => window.__HALFSTEP_QA__.seek(43000));
    await page.eval(() => document.querySelector('[data-sub-btn="hold-space"]').click());
    await page.waitFor(() => !document.getElementById('compare-banner').hidden);
    const endedMsg = await page.eval(() => document.getElementById('compare-banner').textContent);
    assert.match(endedMsg, /Other round ended/i);

    await page.eval(() => document.querySelector('[data-sub-btn="hold-space"]').click());
    await page.eval(() => document.getElementById('btn-skip-gaps').click());
    await page.eval(() => document.querySelector('[data-speed-btn="2"]').click());
    const speedActive = await page.eval(() => document.querySelector('[data-speed-btn="2"]').getAttribute('aria-pressed'));
    assert.equal(speedActive, 'true');

    // 6) Foundry 5v5 drills A & B (Kiln Walk 4/6) + Split Compare + Plant +34.2 s
    await page.eval(() => document.getElementById('btn-reset').click());
    await page.waitFor(() => window.__HALFSTEP_QA__.getState().source === 'drill');
    await page.eval(() => {
      const sel = document.getElementById('cmd-map');
      sel.value = 'foundry';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitFor(() => document.getElementById('inspector-card').textContent.includes('4/6'));
    const foundryCardText = await page.eval(() => document.getElementById('inspector-card').textContent);
    assert.match(foundryCardText, /Clear Kiln Walk before entry/);
    assert.doesNotMatch(foundryCardText, /Clear West before entry/);
    await page.eval(() => {
      window.__HALFSTEP_QA__.seek(12400);
      document.querySelector('[data-sub-btn="hold-space"]').click();
    });
    await page.waitFor(() => window.__HALFSTEP_QA__.getState().compareActive === true);
    await page.sleep(140);
    shots.push(await page.screenshot('foundry_drill_12_4s_cmp.png'));

    await page.eval(() => {
      document.querySelector('[data-sub-btn="hold-space"]').click();
      window.__HALFSTEP_QA__.seek(34200);
    });
    await page.waitFor(() => window.__HALFSTEP_QA__.getState().compareActive === false);
    await page.sleep(140);
    shots.push(await page.screenshot('foundry_drill_34_2s.png'));

    // Verify Drill B switch on Foundry
    await page.eval(() => document.querySelector('[data-lens-btn="replay"]').click());
    await page.waitFor(() => document.getElementById('inspector-card').textContent.includes('5v5 drill B'));
    await page.eval(() => {
      const bBtn = [...document.querySelectorAll('#inspector-card button')].find((b) => b.textContent.trim() === '5v5 drill B');
      bBtn.click();
    });
    await page.waitFor(() => window.__HALFSTEP_QA__.getState().drillVariant === 'b');

    assertNoPageErrors(page);
  });

  // 7) Cold load #map=harbor deep link -> canonical 'canal', display 'Harbor', tied 3/6, Harbor 5v5 drills A & B
  await withChromePage(async (page) => {
    await page.goto(`${page.url}/#map=harbor`);
    await page.waitFor(() => window.__HALFSTEP_QA__.getState().map === 'canal');
    const harborInfo = await page.eval(() => ({
      qa: window.__HALFSTEP_QA__.getState(),
      mapLabel: document.getElementById('cmd-map')?.selectedOptions?.[0]?.textContent ?? '',
      cardText: document.getElementById('inspector-card')?.textContent ?? '',
    }));
    assert.equal(harborInfo.qa.map, 'canal', '#map=harbor must normalize to canonical canal');
    assert.equal(harborInfo.mapLabel, 'Harbor', 'Fiction canal must display as Harbor');
    assert.match(harborInfo.cardText, /3\/6/);
    assert.match(harborInfo.cardText, /Tied/);
    assert.doesNotMatch(harborInfo.cardText, /Clear West before entry/);

    await page.eval(() => {
      window.__HALFSTEP_QA__.seek(12400);
      document.querySelector('[data-sub-btn="hold-space"]').click();
    });
    await page.waitFor(() => window.__HALFSTEP_QA__.getState().compareActive === true);
    await page.sleep(140);
    shots.push(await page.screenshot('harbor_drill_12_4s_cmp.png'));

    await page.eval(() => {
      document.querySelector('[data-sub-btn="hold-space"]').click();
      window.__HALFSTEP_QA__.seek(34200);
    });
    await page.waitFor(() => window.__HALFSTEP_QA__.getState().compareActive === false);
    await page.sleep(140);
    shots.push(await page.screenshot('harbor_drill_34_2s.png'));

    assertNoPageErrors(page);

    console.log(JSON.stringify({
      tier: 'meso',
      status: 'PASS',
      buildSha256: page.manifest.buildSha256,
      durationMs: Date.now() - t0,
      verifiedFlows: [
        'patch-filter',
        'squad-switch-undo',
        'empty-cohort-clear',
        'impact-qa-calibrated-39-to-18',
        'operator-threshold-and-odin-hidden',
        'carriers',
        'compare-shorter-round-ended',
        'skip-gaps-speed',
        'foundry-drills-ab',
        'harbor-deep-link-and-drills-ab',
      ],
      screenshots: shots,
    }, null, 2));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await runMesoQa();
}
