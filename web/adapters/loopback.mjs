/**
 * Local licensed loopback adapter (§8.2 & §9).
 * Calls same-origin POST /v1/view and POST /v1/replay with per-process nonce header.
 * NEVER imported by the public static build (enforced by tools/build-public.mjs).
 */

import { validateView, validateReplay } from '../../contracts/validate.mjs';

export function createLoopbackAdapter({ nonce = '', baseUrl = '' } = {}) {
  let resolvedNonce = nonce || (typeof document !== 'undefined'
    ? (document.querySelector('meta[name="halfstep-nonce"]')?.getAttribute('content') ?? '')
    : '');

  async function postJson(path, payload, signal) {
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (resolvedNonce) {
      headers['X-Halfstep-Nonce'] = resolvedNonce;
    }

    const res = await fetch(`${baseUrl}${path}`, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      body: JSON.stringify(payload),
      signal,
    });

    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const envelope = data && data.v === 1 && data.code
        ? data
        : { v: 1, code: res.status === 409 ? 'STALE' : res.status === 403 ? 'EXPIRED' : 'INCOMPLETE', revision: payload.revision ?? 0, retryable: res.status >= 500 };
      if (envelope.code === 'EXPIRED') {
        adapter.expired = true;
        adapter.clearVolatileData();
        adapter.onExpired?.(envelope);
      }
      const err = new Error(`Local API error (${envelope.code})`);
      err.envelope = envelope;
      throw err;
    }
    return data;
  }

  function assertNotExpiredLocally(revision = 0) {
    if (adapter.expired) {
      adapter.clearVolatileData();
      const envelope = { v: 1, code: 'EXPIRED', revision, retryable: false };
      adapter.onExpired?.(envelope);
      const err = new Error('Local API error (EXPIRED)');
      err.envelope = envelope;
      throw err;
    }
    if (adapter.expiresAt) {
      const expMs = Date.parse(adapter.expiresAt);
      if (!Number.isFinite(expMs) || Date.now() >= expMs) {
        adapter.expired = true;
        adapter.clearVolatileData();
        const envelope = { v: 1, code: 'EXPIRED', revision, retryable: false };
        adapter.onExpired?.(envelope);
        const err = new Error('Local API error (EXPIRED)');
        err.envelope = envelope;
        throw err;
      }
    }
  }

  const adapter = {
    mode: 'local',
    corpusId: 'local-loopback',
    corpusDigest: 'local-pending',
    scope: 'partial',
    expiresAt: null,
    expired: false,
    onExpired: null,
    presets: [],
    catalog: null,
    initialQuery: null,
    footprints: {},

    clearVolatileData() {
      adapter.scope = 'partial';
      adapter.corpusDigest = null;
      adapter.expiresAt = null;
      adapter.presets = [];
      adapter.catalog = null;
      adapter.initialQuery = null;
      adapter.footprints = {};
    },

    async init() {
      const res = await fetch(`${baseUrl}/v1/session`, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        const envelope = data && data.v === 1 && data.code
          ? data
          : { v: 1, code: res.status === 403 ? 'EXPIRED' : 'INCOMPLETE', revision: 0, retryable: false };
        if (envelope.code === 'EXPIRED') {
          adapter.expired = true;
          adapter.clearVolatileData();
          adapter.onExpired?.(envelope);
        }
        const err = new Error(`Local session init failed (${envelope.code})`);
        err.envelope = envelope;
        throw err;
      }
      adapter.expired = false;
      if (!resolvedNonce && typeof data.nonce === 'string') {
        resolvedNonce = data.nonce;
      }
      adapter.scope = data.scope ?? 'partial';
      adapter.expiresAt = typeof data.expiresAt === 'string' ? data.expiresAt : null;
      adapter.presets = Array.isArray(data.presets) ? data.presets : [];
      adapter.catalog = data.catalog ?? null;
      adapter.initialQuery = data.initialQuery ?? null;
      adapter.footprints = data.footprints && typeof data.footprints === 'object' ? data.footprints : {};
      if (typeof data.corpus === 'string') {
        adapter.corpusId = data.corpus;
        adapter.corpusDigest = data.corpus;
      }
      return data;
    },

    async queryView(query, revision = 1, options = {}) {
      assertNotExpiredLocally(revision);
      const view = await postJson('/v1/view', {
        v: 1,
        revision,
        query,
        selfScout: Boolean(options.selfScout),
        rehearsalCompId: options.rehearsalCompId ?? null,
      }, options.signal);
      const check = validateView(view);
      if (!check.ok) {
        const err = new Error(`Loopback view failed contract validation: ${check.errors.join('; ')}`);
        err.envelope = { v: 1, code: 'CORRUPT', revision, retryable: false };
        throw err;
      }
      return view;
    },

    async getReplay(ref, revision = 1, digest = '', options = {}) {
      assertNotExpiredLocally(revision);
      const replay = await postJson('/v1/replay', {
        v: 1,
        revision,
        digest,
        ref,
      }, options.signal);
      const check = validateReplay(replay);
      if (!check.ok) {
        const err = new Error(`Loopback replay failed contract validation: ${check.errors.join('; ')}`);
        err.envelope = { v: 1, code: 'CORRUPT', revision, retryable: false };
        throw err;
      }
      return replay;
    },

    getMapGeometry() {
      // Local mode renders empirical 2m-bin movement footprint only; never fabricates walls (§7.2).
      return null;
    },

    getEmpiricalFootprint(mapId) {
      if (!mapId) return [];
      const key = String(mapId).toLowerCase();
      return Array.isArray(adapter.footprints?.[key]) ? adapter.footprints[key] : [];
    },
  };

  return adapter;
}

// Auto-bootstrap strictly when served by local/serve.mjs with an injected per-process nonce meta tag.
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const nonceMeta = document.querySelector('meta[name="halfstep-nonce"]')?.getAttribute('content');
  if (nonceMeta && !window.__HALFSTEP_ADAPTER__) {
    window.__HALFSTEP_ADAPTER__ = createLoopbackAdapter({ nonce: nonceMeta });
  }
}
