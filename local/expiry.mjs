// Fail-closed license expiry, terms acknowledgement, and purpose guard (§9).

import fs from 'node:fs';
import path from 'node:path';

// Default judging window end covering Cloud9 x JetBrains Sky's The Limit 2026 judging.
export const DEFAULT_LICENSE_END_UTC = '2027-02-28T23:59:59Z';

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

/**
 * Evaluate whether local licensed mode is currently permitted.
 * Fails closed whenever end-of-license is unknown/expired, status is revoked/breached,
 * terms are unacknowledged, or purpose is outside hackathon project scope.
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

  // 1. Explicit status kill-switch
  const rawStatus = (env.HALFSTEP_LICENSE_STATUS ?? 'active').trim().toLowerCase();
  if (FORBIDDEN_STATUSES.has(rawStatus) || rawStatus !== 'active') {
    return { ok: false, code: 'EXPIRED', reason: `license_status_${rawStatus || 'unknown'}`, expiresAt: null };
  }

  // 2. Project-purpose check
  const rawPurpose = (env.HALFSTEP_PROJECT_PURPOSE ?? 'hackathon-project').trim().toLowerCase();
  if (!ALLOWED_PURPOSES.has(rawPurpose)) {
    return { ok: false, code: 'OUT_OF_SCOPE', reason: `disallowed_purpose_${rawPurpose}`, expiresAt: null };
  }

  // 3. Terms acknowledgement check
  const rawAck = (env.HALFSTEP_TERMS_ACK ?? 'true').trim().toLowerCase();
  if (rawAck === 'false' || rawAck === '0' || rawAck === 'no' || rawAck === '') {
    return { ok: false, code: 'EXPIRED', reason: 'terms_unacknowledged', expiresAt: null };
  }

  // 4. Optional receipt override from external private cache
  let receiptExpiresAt = null;
  if (opts.cacheDir) {
    const receiptPath = path.join(opts.cacheDir, 'license-receipt.json');
    if (fs.existsSync(receiptPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(receiptPath, 'utf8'));
        if (parsed.revoked === true || FORBIDDEN_STATUSES.has(String(parsed.status ?? 'active').toLowerCase())) {
          return { ok: false, code: 'EXPIRED', reason: 'receipt_revoked', expiresAt: null };
        }
        if (parsed.termsAcknowledged === false) {
          return { ok: false, code: 'EXPIRED', reason: 'receipt_terms_unacknowledged', expiresAt: null };
        }
        if (typeof parsed.expiresAt === 'string') {
          receiptExpiresAt = parsed.expiresAt;
        }
      } catch {
        return { ok: false, code: 'EXPIRED', reason: 'corrupt_license_receipt', expiresAt: null };
      }
    }
  }

  // 5. Verify LICENSE.md presence when dataDir is provided and required
  if (opts.requireLicenseFile && opts.dataDir) {
    const licenseFile = path.join(opts.dataDir, 'LICENSE.md');
    if (!fs.existsSync(licenseFile)) {
      return { ok: false, code: 'EXPIRED', reason: 'starter_license_missing', expiresAt: null };
    }
  }

  // 6. Verified end-of-license time (unknown or expired => fail closed)
  const rawExpiry = env.HALFSTEP_LICENSE_EXPIRES_AT ?? receiptExpiresAt ?? DEFAULT_LICENSE_END_UTC;
  if (!rawExpiry || rawExpiry.trim().toLowerCase() === 'unknown') {
    return { ok: false, code: 'EXPIRED', reason: 'expiry_unknown', expiresAt: null };
  }
  const expiryMs = Date.parse(rawExpiry);
  if (!Number.isFinite(expiryMs)) {
    return { ok: false, code: 'EXPIRED', reason: 'expiry_unparseable', expiresAt: null };
  }
  if (nowMs >= expiryMs) {
    return { ok: false, code: 'EXPIRED', reason: 'license_expired', expiresAt: new Date(expiryMs).toISOString() };
  }

  return {
    ok: true,
    code: null,
    reason: null,
    expiresAt: new Date(expiryMs).toISOString()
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
