// Pure deterministic serialization, hashing, PRNG, and round-key encoding (§8.2).
// Zero Node-specific imports so browser ESM and Node 24 share identical logic.

export const CONTRACT_VERSION = 1;
export const ENGINE_VERSION = 'halfstep-engine-1.0.0';
export const REDUCER_VERSION = 'halfstep-reducer-1.0.0';
export const QUALITY_RULES_VERSION = 'halfstep-quality-1.0.0';

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

// Standard FIPS 180-4 SHA-256 constants
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

/**
 * Round half away from zero (§8.2 output rounding rule).
 * @param {number} value
 * @returns {number}
 */
export function roundHalfAwayFromZero(value) {
  if (!Number.isFinite(value)) {
    throw new RangeError('Non-finite value cannot be rounded');
  }
  if (value === 0) return 0;
  const rounded = value > 0 ? Math.floor(value + 0.5) : Math.ceil(value - 0.5);
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Convert centimetres to integer millimetres using round-half-away-from-zero.
 * @param {number} cm
 * @returns {number}
 */
export function cmToMm(cm) {
  return roundHalfAwayFromZero(cm * 10);
}

/**
 * Convert metres to integer millimetres using round-half-away-from-zero.
 * @param {number} metres
 * @returns {number}
 */
export function metresToMm(metres) {
  return roundHalfAwayFromZero(metres * 1000);
}

/**
 * Convert a ratio or percentage point delta to integer basis points (100 bp = 1 pp).
 * @param {number} fraction - e.g. 0.125 -> 1250 bp
 * @returns {number}
 */
export function fractionToBp(fraction) {
  return roundHalfAwayFromZero(fraction * 10000);
}

/**
 * Compare two strings strictly by UTF-16 code unit order.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareCodeUnits(a, b) {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * Sort and deduplicate a string set array using NFC normalization and code-unit order.
 * @param {string[]} items
 * @returns {string[]}
 */
export function normalizeStringSet(items) {
  if (!Array.isArray(items)) return [];
  const seen = new Set();
  for (const item of items) {
    if (typeof item !== 'string') {
      throw new TypeError('Expected string in set array');
    }
    seen.add(item.normalize('NFC'));
  }
  return Array.from(seen).sort(compareCodeUnits);
}

/**
 * Normalize a comp multiset (sorted 5-agent array) and deduplicate list of comps.
 * @param {string[][]} comps
 * @returns {string[][]}
 */
export function normalizeCompList(comps) {
  if (!Array.isArray(comps)) return [];
  const seen = new Map();
  for (const comp of comps) {
    if (!Array.isArray(comp)) continue;
    const sorted = comp.map((a) => String(a).normalize('NFC')).sort(compareCodeUnits);
    const key = sorted.join('\u0000');
    if (!seen.has(key)) seen.set(key, sorted);
  }
  return Array.from(seen.entries())
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([, v]) => v);
}

/**
 * Canonicalize any JSON value recursively:
 * - Strings normalized to NFC
 * - Numbers checked finite, -0 normalized to 0
 * - Objects sorted by UTF-16 code unit of NFC-normalized key; rejects duplicate normalized keys
 * - Arrays preserve order (callers normalize set arrays via normalizeStringSet beforehand)
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalStringify(value) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('Canonical JSON rejects NaN and Infinity');
    }
    const normalized = Object.is(value, -0) ? 0 : value;
    return JSON.stringify(normalized);
  }
  if (t === 'string') {
    return JSON.stringify(value.normalize('NFC'));
  }
  if (Array.isArray(value)) {
    const parts = new Array(value.length);
    for (let i = 0; i < value.length; i++) {
      const el = value[i];
      if (el === undefined || typeof el === 'function' || typeof el === 'symbol') {
        throw new TypeError('Canonical JSON rejects undefined/function/symbol in arrays');
      }
      parts[i] = canonicalStringify(el);
    }
    return '[' + parts.join(',') + ']';
  }
  if (t === 'object') {
    const rawKeys = Object.keys(value);
    const normalizedMap = new Map();
    for (const rawKey of rawKeys) {
      const val = value[rawKey];
      if (val === undefined) {
        throw new TypeError(`Canonical JSON rejects undefined property: ${rawKey}`);
      }
      const normKey = rawKey.normalize('NFC');
      if (normalizedMap.has(normKey)) {
        throw new Error(`Duplicate normalized key in canonical JSON: ${normKey}`);
      }
      normalizedMap.set(normKey, val);
    }
    const sortedKeys = Array.from(normalizedMap.keys()).sort(compareCodeUnits);
    const parts = new Array(sortedKeys.length);
    for (let i = 0; i < sortedKeys.length; i++) {
      const k = sortedKeys[i];
      parts[i] = JSON.stringify(k) + ':' + canonicalStringify(normalizedMap.get(k));
    }
    return '{' + parts.join(',') + '}';
  }
  throw new TypeError(`Unsupported type in canonical JSON: ${t}`);
}

/**
 * Pure synchronous SHA-256 returning lowercase 64-char hex.
 * @param {string | Uint8Array} input
 * @returns {string}
 */
export function sha256Hex(input) {
  const bytes = typeof input === 'string' ? UTF8_ENCODER.encode(input) : input;
  const len = bytes.length;
  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;

  const paddedLen = ((len + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = [h0, h1, h2, h3, h4, h5, h6, h7];
  return out.map((n) => n.toString(16).padStart(8, '0')).join('');
}

/**
 * Base64url encode raw UTF-8 bytes without padding.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function bytesToBase64Url(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/**
 * Base64url decode back to Uint8Array.
 * @param {string} b64url
 * @returns {Uint8Array}
 */
function base64UrlToBytes(b64url) {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

/**
 * Encode an opaque round key = base64url(canonical JSON tuple [title,series,session,game,segment,attempt]).
 * @param {string} title
 * @param {string} series
 * @param {number} session
 * @param {string} game
 * @param {string} segment
 * @param {number} attempt
 * @returns {string}
 */
export function encodeRoundKey(title, series, session, game, segment, attempt) {
  if (!Number.isSafeInteger(session) || session < 0) {
    throw new RangeError('session must be a nonnegative safe integer');
  }
  if (!Number.isSafeInteger(attempt) || attempt < 0) {
    throw new RangeError('attempt must be a nonnegative safe integer');
  }
  const json = canonicalStringify([
    String(title),
    String(series),
    session,
    String(game),
    String(segment),
    attempt
  ]);
  return bytesToBase64Url(UTF8_ENCODER.encode(json));
}

/**
 * Decode an opaque round key back to its 6-tuple.
 * @param {string} key
 * @returns {[string, string, number, string, string, number]}
 */
export function decodeRoundKey(key) {
  if (typeof key !== 'string' || key.length === 0) {
    throw new TypeError('Round key must be a nonempty string');
  }
  const text = UTF8_DECODER.decode(base64UrlToBytes(key));
  const tuple = JSON.parse(text);
  if (!Array.isArray(tuple) || tuple.length !== 6) {
    throw new Error('Malformed round key tuple');
  }
  return tuple;
}

/**
 * Canonicalize a Query object by sorting/deduplicating its set dimensions.
 * @param {object} query
 * @returns {object}
 */
export function canonicalizeQuery(query) {
  return {
    team: String(query.team).normalize('NFC'),
    opponents: normalizeStringSet(query.opponents ?? []),
    map: String(query.map).normalize('NFC'),
    leagues: normalizeStringSet(query.leagues ?? []),
    players: normalizeStringSet(query.players ?? []),
    agents: normalizeStringSet(query.agents ?? []),
    comp: normalizeCompList(query.comp ?? []),
    patches: normalizeStringSet(query.patches ?? []),
    sides: normalizeStringSet(query.sides ?? []),
    weapons: normalizeStringSet(query.weapons ?? []),
    abilities: normalizeStringSet(query.abilities ?? []),
    weaponScope: query.weaponScope,
    samePlayer: Boolean(query.samePlayer),
    bin: query.bin,
    phase: query.phase ?? null,
    layer: query.layer,
    cell: query.cell ? [query.cell[0], query.cell[1]] : null,
    polygon: Array.isArray(query.polygon) ? query.polygon.map(([x, y]) => [x, y]) : [],
    leadMs: query.leadMs,
    model: query.model ?? null
  };
}

/**
 * Compute deterministic SHA-256 digest over [v, mode, corpus, canonicalQuery, engineVersion].
 * @param {{ v?: number, mode: string, corpus: string, query: object, engineVersion?: string }} params
 * @returns {string}
 */
export function computeQueryDigest({
  v = CONTRACT_VERSION,
  mode,
  corpus,
  query,
  engineVersion = ENGINE_VERSION
}) {
  const payload = canonicalStringify([v, mode, corpus, canonicalizeQuery(query), engineVersion]);
  return sha256Hex(payload);
}

/**
 * Compute corpus digest from ordered input hashes and reducer/model versions (local)
 * or seed and generator version (fiction).
 * @param {object} descriptor
 * @returns {string}
 */
export function computeCorpusDigest(descriptor) {
  return sha256Hex(canonicalStringify(descriptor));
}

/**
 * Strip transport-only revision before comparing payload determinism across worker counts.
 * @param {object} payload
 * @returns {string}
 */
export function canonicalPayloadWithoutRevision(payload) {
  const clone = { ...payload };
  delete clone.revision;
  return canonicalStringify(clone);
}

/**
 * Unsigned xorshift32 (13, 17, 5) deterministic PRNG (§8.2).
 * Divide unsigned output by 2^32 to get uniform [0, 1).
 * @param {number} seed - non-zero 32-bit unsigned integer
 */
export function xorshift32(seed) {
  let state = (seed >>> 0) || 0x9e3779b9;
  return {
    nextUint32() {
      state ^= (state << 13) >>> 0;
      state ^= state >>> 17;
      state ^= (state << 5) >>> 0;
      state >>>= 0;
      return state;
    },
    nextFloat() {
      return this.nextUint32() / 4294967296;
    },
    nextIndex(length) {
      if (!Number.isSafeInteger(length) || length <= 0) {
        throw new RangeError('length must be positive integer');
      }
      return Math.floor(this.nextFloat() * length);
    }
  };
}
