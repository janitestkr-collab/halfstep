import test from 'node:test';
import assert from 'node:assert/strict';
import { exportBook, parseScrim, place, snapshot, template } from '../web/playbook.mjs';
import { scout } from '../web/pro.mjs';

test('Lotus Odin uses all defender rounds and Corrode omits missing observations', () => {
  const { panels, call } = scout('Lotus', 'NRG');
  assert.deepEqual(panels[0].bars.map(([team, rate]) => [team, rate.toFixed(1)]).filter(
    ([name]) => name === 'NRG' || name === 'Cloud9 VCT'), [['NRG', '40.2'], ['Cloud9 VCT', '0.7']]);
  assert.match(call, /Displace/);
  assert.equal(scout('Corrode', 'Cloud9 GC').available.length, 4);
});

test('Full buys, contact timing and two-origin control retain their own scope', () => {
  const all = scout('All maps', 'Cloud9 VCT');
  assert.match(all.panels[0].note, /\+2\.0 pp/);
  assert.match(all.panels[1].note, /OXY.*96\.9%/);
  assert.match(scout('Haven', 'Cloud9 VCT').panels[1].note, /\+9\.4 pp/);
  assert.match(scout('All maps', 'Cloud9 GC').panels[0].note, /\+11\.1 pp/);
  assert.equal(all.panels[1].bars.find(([name]) => name === 'Sentinels')[1], 17.3);
  assert.match(scout('Pearl', 'Cloud9 VCT').call, /both lanes/);
});

test('CSV template groups rounds and preserves quoted commas and escaped quotes', () => {
  const rounds = parseScrim('\uFEFF' + template.replace('then cross', 'then ""cross""'), 'csv');
  assert.equal(rounds.length, 2);
  assert.equal(rounds[0].frames[6].callout, 'Flash West, then "cross"');
  assert.equal(rounds[1].frames.length, 2);
});

test('Portable drill keeps earlier positions when a later keyframe moves', () => {
  const rounds = parseScrim(template, 'csv');
  const first = rounds[0];
  const point = { marker: 'A1', x: 22, y: 43, time: 6, callout: 'Trade' };
  first.frames = place(first.frames, point);
  const restored = parseScrim(exportBook(rounds), 'json');
  assert.deepEqual(restored, rounds);
  assert.equal(snapshot(first.frames, 5.9).get('A1').y, 24);
  assert.deepEqual(snapshot(first.frames, 6).get('A1'), point);
  assert.equal(first.frames.length, 9);
});

test('Reject malformed scrims, conflicting frames, walls and non-numeric coordinates', () => {
  for (const bad of ['31,63', ',24', '0,0']) {
    assert.throws(() => parseScrim(template.replace('20,24', bad), 'csv'), /open floor/);
  }
  assert.throws(() => parseScrim(template.replace('D2', 'D1'), 'csv'), /Duplicate/);
  assert.throws(() => parseScrim(template.replace('"Flash', 'Flash'), 'csv'), /quotes/);
  const json = exportBook(parseScrim(template, 'csv'));
  assert.throws(() => parseScrim(json.replace('"x":21', '"x":"21"'), 'json'), /open floor/);
  assert.throws(() => parseScrim('[{}]', 'json'), /fields/);
});
