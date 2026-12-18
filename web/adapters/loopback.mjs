/**
 * Local licensed loopback adapter (§8.2 & §9).
 * Calls same-origin POST /v1/view and POST /v1/replay with per-process nonce header.
 * NEVER imported by the public static build (enforced by tools/build-public.mjs).
 */

export function createLoopbackAdapter({ nonce = '', baseUrl = '' } = {}) {
  const resolvedNonce = nonce || (typeof document !== 'undefined'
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
        : { v: 1, code: res.status === 409 ? 'STALE' : 'INCOMPLETE', revision: payload.revision ?? 0, retryable: res.status >= 500 };
      const err = new Error(`Local API error (${envelope.code})`);
      err.envelope = envelope;
      throw err;
    }
    return data;
  }

  return {
    mode: 'local',
    corpusId: 'local-loopback',
    corpusDigest: 'local-pending',
    catalog: null,

    async queryView(query, revision = 1, options = {}) {
      return postJson('/v1/view', {
        v: 1,
        revision,
        query,
        selfScout: Boolean(options.selfScout),
        rehearsalCompId: options.rehearsalCompId ?? null,
      }, options.signal);
    },

    async getReplay(ref, revision = 1, digest = '', options = {}) {
      return postJson('/v1/replay', {
        v: 1,
        revision,
        digest,
        ref,
      }, options.signal);
    },

    getMapGeometry() {
      // Local mode renders empirical 2m-bin movement footprint only; never fabricates walls (§7.2).
      return null;
    },
  };
}
