// Defender aggregates only. Denominators differ by panel.
const squads = [
  { name: 'Cloud9 VCT', lotus: [1, 134], corrode: [1, 26], op: [58.1, 56.1], carrier: 'OXY · 93/96 (96.9%)',
    contact: 11.5, call: 'Track the bank of OXY before exposing the first angle. Check the rifle setup if the Op is unlikely.' },
  { name: 'Cloud9 GC', lotus: [1, 71], op: [67.1, 56.0], carrier: 'marceline · 57/70 (81.4%)',
    contact: 20, call: 'Reserve a late smoke for the retake. Operator contact reaches 35.3% after 40 seconds.' },
  { name: 'NRG', lotus: [47, 117], corrode: [27, 43], op: [54.6, 60.9], carrier: 'mada · 115/120 (95.8%)',
    contact: 15, call: 'Save displacement for the retake. Operator contact reaches 36.2% after 40 seconds.' },
  { name: 'G2', lotus: [20, 146], corrode: [6, 38], op: [65.1, 62.0], carrier: 'JAWGEMO · 154/217 (71.0%)',
    contact: 13, call: 'Check secondary carriers before clearing the long lane. One round had two Operators.' },
  { name: 'Sentinels', lotus: [25, 157], corrode: [3, 44], op: [53.8, 59.0], carrier: 'zekken · 68/81 (84.0%)',
    contact: 17.3, call: 'Jump-peek before committing. First 20 seconds lead the next two contact windows (8.8% and 15.2%).' },
];
const setups = {
  Haven: [
    ['Poison Cloud', 34, 7, 63, 'Probe the usual cloud first. Rehearse a rifle crossfire from a second origin.'],
    ['Cyber Cage', 26, 18, 38, 'Clear both cage starts. Multiple casts can count in one round.'],
  ],
  Pearl: [['Trapwire', 28, 24, 72, 'Balanced split. Check both lanes before choosing the entry route.']],
};

function opPair([withOp, without]) {
  const difference = withOp - without;
  return {
    title: 'Full-buy win rate',
    bars: [['With Operator', withOp], ['Without', without]],
    note: (difference > 0 ? '+' : '') + difference.toFixed(1) + ' pp · team loadout ≥ 19,500 credits',
  };
}

export function scout(map, id) {
  const available = squads.filter((s, i) => map === 'All maps' || s[map.toLowerCase()] || setups[map]?.[i]);
  const squad = squads.find(s => s.name === id);
  if (!available.includes(squad)) return {
    available, squad, panels: [], call: '', reason: 'No ' + map + ' sample for ' + id + '. Choose another map.',
  };
  const index = squads.indexOf(squad);
  const result = { available, squad, panels: [], call: squad.call, threat: 'Operator' };
  if (map === 'All maps') {
    result.evidence = 'Full-buy wins · ' + squad.op[0] + '% with Operator vs ' + squad.op[1] + '% without';
    result.panels.push(opPair(squad.op), {
      title: 'Early Operator contact',
      bars: squads.map(s => [s.name, s.contact]),
      note: 'Damage or kill in the first 20 s · primary carrier for ' + squad.name + ' across all Op slots is ' + squad.carrier,
    });
  } else if (setups[map]) {
    const [ability, a, b, n, call] = setups[map][index];
    result.call = call;
    result.threat = ability;
    result.evidence = ability + ' origins · leading cells ' + a + '/' + n + ' and ' + b + '/' + n + ' eligible rounds (first 20 s)';
    result.panels.push({
      title: ability + ' origins',
      bars: [['Top cell', 100*a/n, a + '/' + n], ['Second cell', 100*b/n, b + '/' + n]],
      note: '8 m cells · caster position through 20 s · eligible defender rounds',
    });
    if (index === 0 && map === 'Haven') {
      result.panels.push(opPair([48.3, 38.9]));
      result.panels[1].note += ' · 14/29 vs 7/18';
    }
    if (map === 'Pearl') result.panels.push({
      title: 'Gatecrash origins',
      bars: [['Top cell', 100*28/72, '28/72'], ['Second cell', 100*7/72, '7/72']],
      note: 'Same grid and clock · a 4:1 preference for one start',
    });
  } else {
    const key = map.toLowerCase();
    const [count, total] = squad[key];
    result.threat = 'Odin';
    result.evidence = 'Odin held · ' + count + '/' + total + ' defender rounds (all buys)';
    if (map === 'Lotus' && id === 'NRG') {
      result.evidence += '  /  Full-buy wins · 32/46 with Odin vs 18/36 without';
    }
    const bars = available.map(s => {
      const [hits, n] = s[key];
      return [s.name, 100 * hits / n, hits + '/' + n];
    }).sort((a, b) => b[1] - a[1]);
    result.panels.push({
      title: 'Odin on defense', bars,
      note: map === 'Lotus' ? 'Share of all defender rounds' : 'Small sample · 3–4 series per squad',
    });
    if (map === 'Lotus') {
      result.panels.push({
        title: 'Operator on defense',
        bars: squads.map((s, i) => [s.name, [1.5, 19.7, 12, 21.2, 7.6][i]]),
        note: 'Same defender rounds · includes all buys',
      });
      result.call = [
        'Trial a selective Odin hold in practice. Compare it with your rifle defense before committing to the buy.',
        'Smoke the long cross before entry. Cloud9 GC held an Operator in 14 of 71 rounds.',
        'Displace the holder before entry. C or A is a coach practice hypothesis. The counts do not establish location.',
        'Clear long sightlines first. Budget a second clear for a possible Fade or Breach Odin.',
        'Scout Fade before crossing thin cover. N4RRATE carried 20 of the 25 Odins.',
      ][index];
    } else {
      result.call = squad.name === 'NRG'
        ? 'Force brawk off the spam angle before crossing. Sova held all 27 Odins.'
        : 'Probe the spam angle. Save displacement for the rifle crossfire unless you confirm an Odin.';
    }
  }
  return result;
}

export function mountBrief(root, rehearse) {
  const team = root.querySelector('#pro-team');
  const map = root.querySelector('#pro-map');
  const chart = root.querySelector('#pro-chart');
  const action = root.querySelector('#pro-call');
  const cue = root.querySelector('#pro-cue');
  const abort = root.querySelector('#pro-abort');
  const start = root.querySelector('#pro-practice');
  const drafts = new Map();
  const key = () => team.value + '/' + map.value;
  team.replaceChildren(...squads.map(s => new Option(s.name, s.name)));
  function save() {
    drafts.set(key(), [cue.value, abort.value]);
    start.disabled = !cue.value.trim() || !abort.value.trim();
  }
  cue.oninput = abort.oninput = save;
  function update() {
    for (const option of map.options) {
      const name = option.value;
      option.disabled = Boolean(scout(name, team.value).reason);
      option.textContent = name + (option.disabled ? ' — no ' + team.value + ' sample' : '');
    }
    const { squad, panels, call, evidence, threat, reason } = scout(map.value, team.value);
    root.querySelector('#pro-evidence').textContent = reason || evidence;
    root.querySelector('#pro-plan').hidden = Boolean(reason);
    start.disabled = Boolean(reason);
    action.textContent = call;
    chart.replaceChildren();
    if (reason) return;
    [cue.value, abort.value] = drafts.get(key()) ?? [
      'Scout confirms ' + threat + ' at the first angle',
      'No ' + threat + ' on the scout pass — hold utility',
    ];
    save();
    for (const { title, bars, note } of panels) {
      const section = document.createElement('section');
      const heading = document.createElement('h2');
      heading.textContent = title;
      section.append(heading);
      for (const [name, value, counts] of bars) {
        const row = document.createElement('div');
        row.className = 'metric';
        row.classList.toggle('focus', name === squad.name || name === 'Top cell' || name === 'With Operator');
        const label = document.createElement('span');
        label.textContent = name;
        const bar = document.createElement('div');
        const fill = document.createElement('div');
        fill.style.width = value + '%';
        bar.append(fill);
        const rate = document.createElement('strong');
        rate.textContent = value.toFixed(1) + '%';
        const sample = document.createElement('small');
        sample.textContent = counts ?? '';
        row.append(label, bar, rate, sample);
        section.append(row);
      }
      const footer = document.createElement('p');
      footer.textContent = note;
      section.append(footer);
      chart.append(section);
    }
  }
  team.onchange = map.onchange = update;
  start.onclick = () => rehearse(team.value, map.value, cue.value.trim(), abort.value.trim());
  update();
}
