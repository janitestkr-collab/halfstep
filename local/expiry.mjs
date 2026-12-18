// Fail-closed license expiry, terms acknowledgement, and purpose guard (§9).

import fs from 'node:fs';
import path from 'node:path';

// Fail-closed: no unverified default license end date is assumed (must be supplied via verified env/receipt).
export const DEFAULT_LICENSE_END_UTC = null;

const FORBIDDEN_STATUSES = new Set([
  'expired',
  'revoked',
  'disqualified',
  'withdrawn',
  'breached',
  'unknown'
]);

const ALLOWED_PURPOSES = new Set([
  'hackathon-project',
  'hackathon-judging',
  'local-verification'
]);

const TRUE_TOKENS = new Set(['true', '1', 'yes']);
const FALSE_TOKENS = new Set(['false', '0', 'no']);

function parseExplicitExpiryMs(raw) {
  if (typeof raw !== 'string') return { ok: false, reason: 'expiry_unknown', ms: null };
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === 'unknown') {
    return { ok: false, reason: 'expiry_unknown', ms: null };
  }
  const ms = Date.parse(trimmed);
  if (!Number.isFinite(ms)) {
    return { ok: false, reason: 'expiry_unparseable', ms: null };
  }
  return { ok: true, reason: null, ms };
}

/**
 * Evaluate whether local licensed mode is currently permitted.
 * Fails closed whenever end-of-license is missing/unknown/expired/conflicting, status is revoked/breached/unknown,
 * terms are unacknowledged/unknown/conflicting, or purpose is outside hackathon project scope.
 * When multiple verified deadlines exist (env + receipt), applies the earliest verified deadline.
 *
 * @param {{
 *   now?: Date | number,
 *   env?: Record<string, string | undefined>,
 *   dataDir?: string | null,
 *   cacheDir?: string | null,
 *   requireLicenseFile?: boolean
 * }} [opts]
 * @returns {{ ok: boolean, code: string | null, reason: string | null, expiresAt: string | null }}
 */
export function checkLicense(opts = {}) {
  const env = opts.env ?? process.env;
  const nowMs = opts.now instanceof Date ? opts.now.getTime() : Number(opts.now ?? Date.now());
  if (!Number.isFinite(nowMs)) {
    return { ok: false, code: 'EXPIRED', reason: 'invalid_clock', expiresAt: null };
  }

  // 1. Explicit status kill-switch (must be 'active' when provided; never allow unknown/revoked)
  const rawStatus = env.HALFSTEP_LICENSE_STATUS === undefined ? 'active' : String(env.HALFSTEP_LICENSE_STATUS).trim().toLowerCase();
  if (FORBIDDEN_STATUSES.has(rawStatus) || rawStatus !== 'active') {
    return { ok: false, code: 'EXPIRED', reason: `license_status_${rawStatus || 'unknown'}`, expiresAt: null };
  }

  // 2. Project-purpose check
  const rawPurpose = (env.HALFSTEP_PROJECT_PURPOSE ?? 'hackathon-project').trim().toLowerCase();
  if (!ALLOWED_PURPOSES.has(rawPurpose)) {
    return { ok: false, code: 'OUT_OF_SCOPE', reason: `disallowed_purpose_${rawPurpose}`, expiresAt: null };
  }

  // 3. Optional receipt override from external private cache
  let receiptExpiresMs = null;
  let receiptTermsAck = null; // null = absent, true = explicitly acknowledged, false = denied/unknown
  if (opts.cacheDir) {
    const receiptPath = path.join(opts.cacheDir, 'license-receipt.json');
    if (fs.existsSync(receiptPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return { ok: false, code: 'EXPIRED', reason: 'corrupt_license_receipt', expiresAt: null };
        }
        const receiptStatus = parsed.status === undefined ? 'active' : String(parsed.status).trim().toLowerCase();
        if (parsed.revoked === true || FORBIDDEN_STATUSES.has(receiptStatus) || receiptStatus !== 'active') {
          return { ok: false, code: 'EXPIRED', reason: 'receipt_revoked', expiresAt: null };
        }
        if (Object.prototype.hasOwnProperty.call(parsed, 'termsAcknowledged')) {
          if (parsed.termsAcknowledged === true) {
            receiptTermsAck = true;
          } else {
            return { ok: false, code: 'EXPIRED', reason: 'receipt_terms_unacknowledged', expiresAt: null };
          }
        }
        if (Object.prototype.hasOwnProperty.call(parsed, 'expiresAt')) {
          const parsedExp = parseExplicitExpiryMs(parsed.expiresAt);
          if (!parsedExp.ok) {
            return { ok: false, code: 'EXPIRED', reason: `receipt_${parsedExp.reason}`, expiresAt: null };
          }
          receiptExpiresMs = parsedExp.ms;
        }
      } catch {
        return { ok: false, code: 'EXPIRED', reason: 'corrupt_license_receipt', expiresAt: null };
      }
    }
  }

  // 4. Terms acknowledgement check (fail closed on missing, unknown, false, or conflicting ack)
  let envTermsAck = null;
  if (env.HALFSTEP_TERMS_ACK !== undefined) {
    const rawAck = String(env.HALFSTEP_TERMS_ACK).trim().toLowerCase();
    if (TRUE_TOKENS.has(rawAck)) {
      envTermsAck = true;
    } else if (FALSE_TOKENS.has(rawAck)) {
      return { ok: false, code: 'EXPIRED', reason: 'terms_unacknowledged', expiresAt: null };
    } else {
      return { ok: false, code: 'EXPIRED', reason: 'terms_ack_unknown', expiresAt: null };
    }
  }
  if (envTermsAck !== true && receiptTermsAck !== true) {
    return { ok: false, code: 'EXPIRED', reason: 'terms_unacknowledged', expiresAt: null };
  }

  // 5. Verify LICENSE.md presence when dataDir is provided and required
  if (opts.requireLicenseFile && opts.dataDir) {
    const licenseFile = path.join(opts.dataDir, 'LICENSE.md');
    if (!fs.existsSync(licenseFile)) {
      return { ok: false, code: 'EXPIRED', reason: 'starter_license_missing', expiresAt: null };
    }
  }

  // 6. Verified end-of-license time (missing, unknown, unparseable, or conflicting/expired => fail closed)
  // Never assume an unverified default future deadline.
  let envExpiresMs = null;
  if (env.HALFSTEP_LICENSE_EXPIRES_AT !== undefined) {
    const parsedEnv = parseExplicitExpiryMs(env.HALFSTEP_LICENSE_EXPIRES_AT);
    if (!parsedEnv.ok) {
      return { ok: false, code: 'EXPIRED', reason: parsedEnv.reason, expiresAt: null };
    }
    envExpiresMs = parsedEnv.ms;
  }

  const verifiedDeadlines = [];
  if (envExpiresMs !== null) verifiedDeadlines.push(envExpiresMs);
  if (receiptExpiresMs !== null) verifiedDeadlines.push(receiptExpiresMs);

  if (verifiedDeadlines.length === 0) {
    return { ok: false, code: 'EXPIRED', reason: 'expiry_unknown', expiresAt: null };
  }

  // Apply the earliest verified deadline across all active sources (receipt cannot be extended by env)
  const effectiveExpiryMs = Math.min(...verifiedDeadlines);
  if (nowMs >= effectiveExpiryMs) {
    return {
      ok: false,
      code: 'EXPIRED',
      reason: 'license_expired',
      expiresAt: new Date(effectiveExpiryMs).toISOString()
    };
  }

  return {
    ok: true,
    code: null,
    reason: null,
    expiresAt: new Date(effectiveExpiryMs).toISOString()
  };
}

/**
 * Assert license validity and throw a typed error on failure.
 * @param {Parameters<typeof checkLicense>[0]} [opts]
 */
export function assertLicenseValid(opts = {}) {
  const status = checkLicense(opts);
  if (!status.ok) {
    const err = new Error(`Licensed mode disabled (${status.reason})`);
    err.code = status.code;
    err.reason = status.reason;
    throw err;
  }
  return status;
}
