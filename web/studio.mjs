import { FICTION_MAPS, clipRayAgainstWorldCm, clipSightConeCm } from '../fiction/avenues.mjs';
import { createCamera } from './camera.mjs';
import { drawFictionBase } from './footprint.mjs';
import { mountBrief } from './pro.mjs';
import { exportBook, floorPoint, markers, parseScrim, place, snapshot, template } from './playbook.mjs';

const blue = '#0066CC';
const ink = '#1D1D1F';

function drawMarks(ctx, camera, floor, visible, selected) {
  const world = { outerShell: floor.outerShell, obstacles: floor.interiorBlocks };
  const screen = ([x, y]) => camera.worldToScreen(x, y);
  for (const [start, end] of [['U', 'Aim'], ['Op', 'End']]) {
    const a = visible.get(start);
    const b = visible.get(end);
    if (!a || !b) continue;
    const origin = [a.x * 100, a.y * 100];
    const dx = (b.x - a.x) * 100;
    const dy = (b.y - a.y) * 100;
    const from = screen(origin);
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.strokeStyle = blue;
    ctx.lineWidth = 2;
    if (start === 'U') {
      const cone = clipSightConeCm(origin, Math.atan2(dy, dx), {
        ...world, maxRangeCm: Math.hypot(dx, dy), halfAngleRad: Math.PI / 8,
      });
      for (const point of cone.polygon) {
        const p = screen(point);
        ctx.lineTo(p.x, p.y);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(0,102,204,.14)';
      ctx.fill();
    } else {
      const ray = clipRayAgainstWorldCm(origin, dx, dy, world);
      const to = screen(ray.endCm);
      ctx.lineTo(to.x, to.y);
    }
    ctx.stroke();
  }
  ctx.font = '600 12px system-ui';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  for (const { marker, x, y } of visible.values()) {
    const p = screen([x * 100, y * 100]);
    const attack = /^A\d/.test(marker);
    const color = /^[AD]\d/.test(marker) ? ink : blue;
    ctx.beginPath();
    ctx.arc(p.x, p.y, marker.length > 2 ? 15 : 12, 0, Math.PI * 2);
    ctx.fillStyle = attack ? 'white' : color;
    ctx.fill();
    ctx.strokeStyle = attack ? color : 'white';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = attack ? ink : 'white';
    ctx.fillText(marker, p.x, p.y);
    if (marker === selected) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 18, 0, Math.PI * 2);
      ctx.strokeStyle = blue;
      ctx.stroke();
    }
  }
}

function download(filename, data, type) {
  const link = document.createElement('a');
  link.download = filename;
  link.href = URL.createObjectURL(new Blob([data], { type }));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function mountCoach(pause) {
  const el = id => document.getElementById(id);
  const dialog = el('coach');
  const studio = el('studio');
  const canvas = el('drill-board');
  const camera = createCamera(FICTION_MAPS.quarry.boundsCm);
  const ctx = canvas.getContext('2d');
  const tool = el('marker');
  const choice = el('round-choice');
  const call = el('drill-call');
  const play = el('drill-play');
  const brief = el('drill-brief');
  const notice = text => { el('drill-notice').textContent = text; };
  let rounds = parseScrim(template, 'csv');
  let active = rounds[0];
  let time = 6;
  let animation = 0;
  let history = [];
  let sample = true;

  function draw() {
    if (!dialog.open || studio.hidden) return;
    const { clientWidth: w, clientHeight: h } = canvas;
    const scale = Math.min(2, window.devicePixelRatio);
    if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
    }
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    const floor = FICTION_MAPS[active.map];
    camera.setBounds(floor.boundsCm);
    camera.setViewport(w, h, w < 500 ? 18 : 28);
    drawFictionBase(ctx, floor, camera, w, h, { showTitle: false, showScaleBar: true });
    drawMarks(ctx, camera, floor, snapshot(active.frames, time), tool.value);
  }

  function stop() {
    cancelAnimationFrame(animation);
    animation = 0;
    play.textContent = 'Play';
  }

  function showBrief(open) {
    brief.hidden = !open;
    el('brief-toggle').textContent = open ? 'Edit' : 'Brief';
    el('drill-edit').hidden = open;
    if (!open) return;
    el('brief-name').textContent = choice.selectedOptions[0].text + ' · ' + el('floor').selectedOptions[0].text;
    const list = el('brief-list');
    list.replaceChildren();
    for (const f of active.frames.toSorted((a, b) => a.time - b.time)) {
      const cue = document.createElement('button');
      cue.textContent = '+' + f.time + 's · ' + f.marker + '  ' + (f.callout || f.x + ', ' + f.y + ' m');
      cue.onclick = () => {
        stop();
        tool.value = f.marker;
        showBrief(false);
        seek(f.time);
      };
      list.append(cue);
    }
    if (!list.childElementCount) list.textContent = 'Place a marker to build your brief.';
  }

  function currentPoint() {
    return active.frames.find(f => f.marker === tool.value && f.time === time);
  }

  function seek(seconds) {
    time = Math.max(0, Math.min(150, Math.round(seconds * 10) / 10));
    el('seconds').value = time;
    el('drill-time').value = time;
    const point = currentPoint();
    if (active.frames.length) call.value = point?.callout ?? '';
    el('remove-point').disabled = !point;
    el('floor').disabled = active.frames.length > 0;
    el('undo-point').disabled = !history.length;
    const cue = active.frames.reduce((last, f) =>
      f.callout && f.time <= time && f.time >= (last?.time ?? -1) ? f : last, null);
    notice(cue ? '+' + cue.time + 's · ' + cue.callout : 'Select a marker and tap the floor. Drop CSV / JSON here · no upload.');
    draw();
  }

  function selectRound(round, seconds) {
    stop();
    active = round;
    choice.replaceChildren(...rounds.map(r => new Option((sample ? 'Sample · ' : '') + r.team + ' / R' + r.round, r.round)));
    choice.value = active.round;
    el('floor').value = active.map;
    showBrief(false);
    call.value = '';
    seek(seconds);
  }

  function remember() {
    history.push({ rounds, active, frames: active.frames, time, sample, map: active.map });
    if (history.length > 30) history.shift();
  }

  function addRound(prompt = '') {
    if (!active.frames.length) {
      call.value = prompt || call.value;
      return;
    }
    remember();
    const team = sample ? 'Practice' : active.team;
    const keep = sample ? [] : rounds;
    let number = keep.length + 1;
    while (keep.some(r => r.round === String(number))) number++;
    const round = { round: String(number), team, map: active.map, frames: [] };
    rounds = [...keep, round];
    sample = false;
    tool.value = 'A1';
    selectRound(round, 0);
    call.value = prompt;
  }

  function open(studioMode) {
    stop();
    if (!dialog.open) {
      pause();
      dialog.showModal();
    }
    studio.hidden = !studioMode;
    el('pro').hidden = studioMode;
    el('pro-tab').setAttribute('aria-pressed', String(!studioMode));
    el('studio-tab').setAttribute('aria-pressed', String(studioMode));
    draw();
  }

  el('coach-open').hidden = el('studio-open').hidden = false;
  el('coach-open').onclick = el('pro-tab').onclick = () => open(false);
  el('studio-open').onclick = el('studio-tab').onclick = () => open(true);
  el('coach-close').onclick = () => dialog.close();
  dialog.onclose = stop;
  dialog.onkeydown = dialog.onkeyup = event => event.stopPropagation();
  mountBrief(dialog, prompt => {
    open(true);
    showBrief(false);
    addRound(prompt);
    notice('Practice on a fictional floor. Tap to attach the call to the first marker.');
  });

  for (const [key, label] of Object.entries(markers)) tool.add(new Option(label, key));
  new ResizeObserver(draw).observe(canvas);
  selectRound(active, time);
  choice.onchange = () => {
    const round = rounds[choice.selectedIndex];
    selectRound(round, Math.max(0, ...round.frames.map(f => f.time)));
  };
  el('round-new').onclick = () => addRound();
  el('floor').onchange = () => {
    active.map = el('floor').value;
    draw();
  };
  tool.onchange = () => {
    stop();
    seek(time);
  };
  el('seconds').onchange = el('drill-time').oninput = event => {
    stop();
    seek(Number(event.target.value));
  };
  el('brief-toggle').onclick = () => {
    stop();
    showBrief(brief.hidden);
  };
  play.onclick = () => {
    if (animation) return stop();
    const end = Math.min(150, Math.max(0, ...active.frames.map(f => f.time)) + 1);
    if (!active.frames.length) return notice('Place a marker before playing.');
    if (time >= end - 1) seek(0);
    const start = performance.now() - time * 1000;
    play.textContent = 'Pause';
    function tick(now) {
      const seconds = Math.min(end, (now - start) / 1000);
      if (Math.round(seconds * 10) !== time * 10) seek(seconds);
      if (seconds < end) animation = requestAnimationFrame(tick);
      else stop();
    }
    animation = requestAnimationFrame(tick);
  };

  function commit(frames) {
    stop();
    remember();
    active.frames = frames;
    if (sample) {
      sample = false;
      rounds = [active];
      selectRound(active, time);
    } else seek(time);
  }
  canvas.onclick = event => {
    if (!brief.hidden) return;
    stop();
    const point = camera.screenToWorld(event.offsetX, event.offsetY);
    const x = Math.round(point.x) / 100;
    const y = Math.round(point.y) / 100;
    if (!floorPoint(active.map, x, y)) return notice('Choose an open floor position inside the walls.');
    const marker = tool.value;
    commit(place(active.frames, { marker, time, x, y, callout: call.value }));
    if (marker === 'U' || marker === 'Op') {
      tool.value = marker === 'U' ? 'Aim' : 'End';
      seek(time);
      notice('Tap a target to aim. Walls clip the preview.');
    }
  };
  call.onfocus = stop;
  call.onchange = () => {
    const point = currentPoint();
    if (point && point.callout !== call.value) {
      commit(place(active.frames, { ...point, callout: call.value }));
    }
  };
  el('remove-point').onclick = () => {
    const point = currentPoint();
    commit(active.frames.filter(f => f !== point));
  };
  el('undo-point').onclick = () => {
    const prev = history.pop();
    rounds = prev.rounds;
    sample = prev.sample;
    prev.active.frames = prev.frames;
    prev.active.map = prev.map;
    selectRound(prev.active, prev.time);
  };
  function roundCount() {
    return rounds.length + (rounds.length === 1 ? ' round' : ' rounds');
  }
  el('sample').onclick = () => download('practice.csv', template, 'text/csv');
  el('book-save').onclick = () => {
    try {
      const json = exportBook(rounds);
      if (new Blob([json]).size > 2_000_000) {
        notice('Playbook exceeds 2 MB. Shorten callouts.');
        return;
      }
      download('practice.json', json, 'application/json');
      notice('JSON prepared · ' + roundCount());
    } catch (error) {
      notice(error.message);
    }
  };
  async function load(file) {
    if (!file) return;
    stop();
    try {
      if (file.size > 2_000_000) {
        notice('File limit is 2 MB.');
        return;
      }
      const incoming = parseScrim(await file.text(), file.name.split('.').pop().toLowerCase());
      remember();
      rounds = incoming;
      sample = false;
      selectRound(rounds[0], Math.max(...rounds[0].frames.map(f => f.time)));
      notice('Loaded ' + roundCount() + ' in memory · Undo restores the previous book.');
    } catch (error) {
      notice(error.message);
    }
  }
  const picker = el('scrim-file');
  el('scrim-load').onclick = () => picker.click();
  picker.onchange = () => {
    void load(picker.files[0]);
    picker.value = '';
  };
  dialog.ondragover = event => event.preventDefault();
  dialog.ondrop = event => {
    event.preventDefault();
    open(true);
    void load(event.dataTransfer.files[0]);
  };
}
