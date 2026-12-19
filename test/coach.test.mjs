import test from 'node:test';
import assert from 'node:assert/strict';
import { groupedCalls } from '../web/brief.mjs';
import { counterDrill, entryCheck, exportBook, parseScrim, place, snapshot, template } from '../web/playbook.mjs';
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

test('Missing map data keeps the squad and offers no substitute call', () => {
  const missing = scout('Corrode', 'Cloud9 GC');
  assert.equal(missing.squad.name, 'Cloud9 GC');
  assert.match(missing.reason, /Corrode.*Cloud9 GC/);
  assert.equal(missing.call, '');
  assert.deepEqual(missing.panels, []);
});

test('Odin frequency, conditional wins and practice location stay distinct', () => {
  const { evidence, call } = scout('Lotus', 'NRG');
  assert.match(evidence, /47\/117 defender rounds.*Full-buy wins.*32\/46.*18\/36/);
  assert.match(call, /C or A.*hypothesis/);
  assert.doesNotMatch(scout('Lotus', 'G2').evidence, /32\/46/);
});

const makePair = () => counterDrill(1, 'NRG', 'Lotus', 'Listen for spam', 'Rifle seen');

test('Both branches open populated and retain the coach cues across a JSON round trip', () => {
  const pair = makePair();
  assert.deepEqual(parseScrim(exportBook(pair), 'json'), pair);
  for (const round of pair) assert.equal(snapshot(round.frames, 0).size, 4);
  assert.ok(snapshot(pair[0].frames, 4).has('U'));
  assert.ok(!snapshot(pair[1].frames, 8).has('U'));
});

test('Entry before the landing is exposed, equality is covered and B holds utility', () => {
  const [a, b] = makePair();
  const { entry } = entryCheck(a);
  entry.time = 3.9;
  assert.equal(entryCheck(a).risk, true);
  entry.time = 4;
  assert.equal(entryCheck(a).risk, false);
  assert.match(entryCheck(b).message, /Save utility/);
  assert.equal(entryCheck(b).entry.time, 4);
});

test('Player sheet combines simultaneous team calls and sorts by numeric time', () => {
  const [, b] = makePair();
  const groups = groupedCalls(b.frames.toReversed());
  assert.deepEqual(groups.map(group => group.time), [0, 2, 4]);
  assert.match(groups[1].text, /A3.*keep utility.*A1.*clear/);
  assert.match(groups[2].text, /A2.*D1/);
});
