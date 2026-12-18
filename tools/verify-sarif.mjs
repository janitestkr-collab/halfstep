#!/usr/bin/env node
// Qodana SARIF verification gate (§11.1.4).
// Enforces: readable SARIF, completed invocation, enabled inspections > 0, no tool errors,
// expected source scope present, and total result count === 0 (including warnings).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_REQUIRED_SCOPE_PREFIXES = Object.freeze(['engine/', 'local/', 'web/']);
const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function stripFileScheme(uri) {
  let u = uri.trim().replace(/\\/g, '/');
  if (/^file:\/\/\/[A-Za-z]:\//i.test(u)) {
    u = u.slice('file:///'.length);
  } else if (u.startsWith('file://localhost/')) {
    u = u.slice('file://localhost/'.length);
  } else if (u.startsWith('file:///')) {
    u = u.slice('file:///'.length);
  } else if (u.startsWith('file://')) {
    u = u.slice('file://'.length);
  }
  return u;
}

function normalizeBasePrefix(rawBase) {
  if (typeof rawBase !== 'string' || !rawBase.trim()) return null;
  let b = stripFileScheme(rawBase);
  if (!b.endsWith('/')) b += '/';
  return b;
}

/**
 * Normalize a SARIF artifact URI to a strict repo-relative POSIX `.mjs` source path.
 * Returns null for directories (ending in `/`), traversal segments, unresolved absolute paths,
 * or non-source files.
 */
export function normalizeSarifArtifactUri(rawUri, { run = null, repoRoot = DEFAULT_REPO_ROOT } = {}) {
  if (typeof rawUri !== 'string') return null;
  let u = stripFileScheme(rawUri);
  if (!u || u.includes('\0')) return null;

  // Strip known SARIF originalUriBaseIds prefix (if artifact URI included the base)
  const baseIds = run?.originalUriBaseIds;
  if (baseIds && typeof baseIds === 'object') {
    for (const entry of Object.values(baseIds)) {
      const base = normalizeBasePrefix(entry?.uri);
      if (base && u.startsWith(base)) {
        u = u.slice(base.length);
        break;
      }
    }
  }

  // Strip repoRoot absolute prefix when artifact URI used an absolute file:/// path
  if (repoRoot) {
    let rootNorm = path.resolve(repoRoot).replace(/\\/g, '/');
    if (rootNorm.startsWith('/')) rootNorm = rootNorm.slice(1);
    if (!rootNorm.endsWith('/')) rootNorm += '/';
    const cmpU = process.platform === 'win32' ? u.toLowerCase() : u;
    const cmpRoot = process.platform === 'win32' ? rootNorm.toLowerCase() : rootNorm;
    if (cmpU.startsWith(cmpRoot)) {
      u = u.slice(rootNorm.length);
    }
  }

  // Strip leading ./ segments
  u = u.replace(/^(?:\.\/)+/, '');

  // Reject directories, absolute paths, and traversal/empty segments
  if (!u || u.endsWith('/') || u.startsWith('/') || /^[A-Za-z]:\//.test(u)) {
    return null;
  }
  const segments = u.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return null;
  }

  // Require a real `.mjs` source file (non-empty basename before `.mjs`)
  const basename = segments[segments.length - 1];
  if (!/^[^/]+\.mjs$/.test(basename) || basename === '.mjs') {
    return null;
  }

  return u;
}

function matchesRequiredScopeFile(normalizedUri, prefix) {
  const cleanPrefix = prefix.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  if (!cleanPrefix || !normalizedUri.startsWith(cleanPrefix)) return false;
  const rest = normalizedUri.slice(cleanPrefix.length);
  return /^(?:[^/]+\/)*[^/]+\.mjs$/.test(rest) && !rest.endsWith('/.mjs') && rest !== '.mjs';
}

function isRuleEnabled(rule, disabledRuleIds) {
  if (!rule || typeof rule !== 'object') return false;
  if (rule.enabled === false) return false;
  if (rule.defaultConfiguration && rule.defaultConfiguration.enabled === false) return false;
  if (typeof rule.id === 'string' && disabledRuleIds.has(rule.id)) return false;
  return true;
}

/**
 * Verify a parsed SARIF 2.1.0 report object against §11.1.4 requirements.
 * @param {any} sarif
 * @param {{ requiredScopePrefixes?: string[], repoRoot?: string }} [opts]
 */
export function verifySarifObject(sarif, opts = {}) {
  const failures = [];
  if (!sarif || typeof sarif !== 'object' || !Array.isArray(sarif.runs) || sarif.runs.length === 0) {
    return {
      status: 'HOLD',
      failures: ['missing_or_empty_sarif_runs'],
      totalResults: null,
      enabledRules: 0,
      scannedArtifactCount: 0
    };
  }

  let totalResults = 0;
  let enabledRules = 0;
  let completedInvocations = 0;
  let toolErrorCount = 0;
  const scannedArtifacts = new Set();
  const repoRoot = opts.repoRoot ?? DEFAULT_REPO_ROOT;

  for (let i = 0; i < sarif.runs.length; i++) {
    const run = sarif.runs[i];
    const invocations = Array.isArray(run?.invocations) ? run.invocations : [];
    const disabledRuleIds = new Set();
    for (const inv of invocations) {
      if (inv?.executionSuccessful === true) completedInvocations++;
      else failures.push(`run[${i}]: invocation did not complete successfully`);

      const notifications = Array.isArray(inv?.toolExecutionNotifications) ? inv.toolExecutionNotifications : [];
      for (const n of notifications) {
        if (n?.level === 'error') {
          toolErrorCount++;
          failures.push(`run[${i}]: tool execution error: ${n.message?.text ?? 'unknown'}`);
        }
      }

      const overrides = Array.isArray(inv?.ruleConfigurationOverrides) ? inv.ruleConfigurationOverrides : [];
      for (const ov of overrides) {
        if (ov?.configuration?.enabled === false && typeof ov?.descriptor?.id === 'string') {
          disabledRuleIds.add(ov.descriptor.id);
        }
      }
    }

    const driver = run?.tool?.driver;
    const rules = Array.isArray(driver?.rules) ? driver.rules : [];
    const extRules = (run?.tool?.extensions ?? []).flatMap((ext) => (Array.isArray(ext?.rules) ? ext.rules : []));
    for (const rule of [...rules, ...extRules]) {
      if (isRuleEnabled(rule, disabledRuleIds)) {
        enabledRules++;
      }
    }

    for (const art of run?.artifacts ?? []) {
      const normalized = normalizeSarifArtifactUri(art?.location?.uri, { run, repoRoot });
      if (normalized) {
        scannedArtifacts.add(normalized);
      }
    }

    const results = Array.isArray(run?.results) ? run.results : [];
    totalResults += results.length;
  }

  if (completedInvocations === 0) failures.push('no_completed_invocation');
  if (enabledRules <= 0) failures.push('zero_enabled_inspections');
  if (totalResults > 0) failures.push(`nonzero_findings_${totalResults}`);
  if (scannedArtifacts.size === 0) failures.push('zero_scanned_artifacts');

  const required = opts.requiredScopePrefixes ?? [];
  if (required.length > 0) {
    for (const prefix of required) {
      const found = Array.from(scannedArtifacts).some((u) => matchesRequiredScopeFile(u, prefix));
      if (!found) failures.push(`missing_expected_scope_${prefix}`);
    }
  }

  return {
    status: failures.length === 0 ? 'PASS' : 'HOLD',
    completedInvocations,
    enabledRules,
    toolErrorCount,
    totalResults,
    scannedArtifactCount: scannedArtifacts.size,
    failures
  };
}

function main() {
  const sarifPath = process.argv[2];
  if (!sarifPath || !fs.existsSync(sarifPath)) {
    console.log(
      JSON.stringify(
        {
          tool: 'verify-sarif',
          status: 'HOLD',
          failures: ['sarif_file_missing']
        },
        null,
        2
      )
    );
    process.exitCode = 1;
    return;
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(sarifPath, 'utf8'));
  } catch {
    console.log(
      JSON.stringify(
        {
          tool: 'verify-sarif',
          status: 'HOLD',
          failures: ['sarif_json_unparseable']
        },
        null,
        2
      )
    );
    process.exitCode = 1;
    return;
  }

  const res = verifySarifObject(parsed, { requiredScopePrefixes: DEFAULT_REQUIRED_SCOPE_PREFIXES });
  console.log(JSON.stringify({ tool: 'verify-sarif', ...res }, null, 2));
  if (res.status !== 'PASS') process.exitCode = 1;
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  main();
}
