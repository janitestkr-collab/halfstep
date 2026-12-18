/**
 * One-page coaching Print Brief generator (§7.1 & §9).
 * Renders decision, supporting counts + denominator, one exception, alternative drill,
 * scope, and a visible "Synthetic example" watermark in public mode.
 * Uses textContent strictly (zero innerHTML with untrusted data).
 */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

export function renderPrintBrief(container, state) {
  if (!container) return;
  container.replaceChildren();

  const view = state.view;
  if (!view || state.expired || state.error?.code === 'EXPIRED') return;

  const isFiction = state.mode === 'fiction';
  const mark = view.marks.find((m) => m.key === state.selectedMarkKey) ?? view.marks[0];
  const defaultWeapon = isFiction ? 'long-rifle' : 'operator';
  const weapon = view.profiles.find((p) => p.id === (state.query.weapons[0] || defaultWeapon)) ?? view.profiles[0];

  const header = el('div', 'brief-header');
  const titleBlock = el('div', 'brief-title-block');
  titleBlock.append(
    el('h2', 'brief-title', 'Halfstep Practice Call Brief'),
    el('p', 'brief-subtitle', `Squad: ${state.query.team} | Map: ${state.query.map} | Side: ${state.query.sides.join(', ')} | Scope: ${view.scope}`)
  );
  const badge = el(
    'span',
    'brief-watermark',
    isFiction ? 'Synthetic example' : (view.scope === 'partial' ? 'Authorized local analysis (partial)' : 'Authorized local analysis')
  );
  header.append(titleBlock, badge);

  const decisionBox = el('section', 'brief-section');
  decisionBox.append(
    el('h3', 'brief-heading', 'Primary Practice Call'),
    el('p', 'brief-call', view.call?.action ?? 'Review supporting clips before committing utility'),
    el(
      'p',
      'brief-meta',
      mark
        ? `Supporting count: ${mark.stat.hits}/${mark.stat.eligible} eligible rounds (${mark.stat.observed} observed across ${mark.stat.series} series).`
        : 'No eligible rounds in current filter.'
    )
  );

  const exceptionBox = el('section', 'brief-section');
  const mainNum = state.activeReplay?.round?.number;
  const compNum = state.compareReplay?.round?.number;
  exceptionBox.append(
    el('h3', 'brief-heading', 'Paired Proof and Exception'),
    el(
      'p',
      'brief-meta',
      mainNum != null && compNum != null
        ? `Primary clip: Round ${mainNum} | Comparable exception: Round ${compNum} (compare at identical barrier clock).`
        : 'No comparable exception available under current filters.'
    )
  );

  const weaponBox = el('section', 'brief-section');
  if (weapon) {
    const binSummary = weapon.windows
      .map((w) => `${w.bin}s: ${w.forward}/${w.observable} forward (${w.atRisk} at risk)`)
      .join(' | ');
    weaponBox.append(
      el('h3', 'brief-heading', 'Opening Long-Gun Hold Windows'),
      el('p', 'brief-meta', binSummary),
      el('p', 'brief-meta', `Counter-utility causal estimate: Effect unknown (${view.call?.effect?.reasons?.join(', ') ?? 'observational data only'}).`)
    );
  }

  const scopeBox = el('section', 'brief-section brief-scope');
  scopeBox.append(
    el('h3', 'brief-heading', 'Scope and Limitations'),
    el(
      'p',
      'brief-meta',
      isFiction
        ? 'Synthetic example generated from Seed 2627 fictional fixtures. No licensed match records or empirical win-rate claims.'
        : 'Local authorized excerpt for coach/judge verification only. No raw feeds or player identifiers exported.'
    )
  );

  container.append(header, decisionBox, exceptionBox, weaponBox, scopeBox);
}
