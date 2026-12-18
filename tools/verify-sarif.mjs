#!/usr/bin/env node
// Qodana SARIF verification gate (§11.1.4).
// Enforces: readable SARIF, completed invocation, enabled inspections > 0, no tool errors,
// expected source scope present as real on-disk `.mjs` files under repo root,
// and total result count === 0 (including warnings).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_REQUIRED_SCOPE_PREFIXES = Object.freeze(['engine/', 'local/', 'web/']);
const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function hasNonFileUriScheme(uri) {
  if (/^[A-Za-z]:[\\/]/.test(uri)) return false;
  if (/^file:/i.test(uri)) return false;
  return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(uri);
}

function isAbsoluteUriOrPath(uri) {
  return /^file:/i.test(uri) || uri.startsWith('/') || /^[A-Za-z]:[\\/]/.test(uri);
}

function decodeUriText(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function stripFileScheme(uri) {
  let u = uri.trim().replace(/\\/g, '/');
  if (/^file:\/\/\/[A-Za-z]:\//i.test(u)) {
    u = u.slice('file:///'.length);
  } else if (/^file:\/\/localhost\/[A-Za-z]:\//i.test(u)) {
    u = u.slice('file://localhost/'.length);
  } else if (/^file:\/\/localhost\//i.test(u)) {
    u = u.slice('file://localhost/'.length);
  } else if (/^file:\/\/\//i.test(u)) {
    u = u.slice('file:///'.length);
  } else if (/^file:\/\//i.test(u)) {
    u = u.slice('file://'.length);
  }
  return u;
}

function joinUriParts(base, child) {
  if (!base) return child;
  const cleanBase = base.endsWith('/') ? base : `${base}/`;
  return `${cleanBase}${child}`;
}

/**
 * Resolve `run.originalUriBaseIds[uriBaseId]` ONLY when `uriBaseId` is explicitly present
 * on `artifact.location` and matches an own key in `run.originalUriBaseIds`.
 */
function resolveExplicitUriBase(uriBaseId, run) {
  const baseIds = run?.originalUriBaseIds;
  if (!baseIds || typeof baseIds !== 'object') return null;

  const chain = [];
  const visited = new Set();
  let currentId = uriBaseId;

  while (currentId) {
    if (visited.has(currentId)) return null;
    if (!Object.prototype.hasOwnProperty.call(baseIds, currentId)) return null;
    visited.add(currentId);

    const entry = baseIds[currentId];
    if (!entry || typeof entry !== 'object') return null;

    if (entry.uri !== undefined && entry.uri !== null) {
      if (typeof entry.uri !== 'string') return null;
      const trimmed = entry.uri.trim();
      if (trimmed) {
        if (hasNonFileUriScheme(trimmed)) return null;
        const decoded = decodeUriText(trimmed);
        if (decoded === null || decoded.includes('\0')) return null;
        chain.push(decoded.replace(/\\/g, '/'));
      }
    }

    if (entry.uriBaseId !== undefined && entry.uriBaseId !== null && entry.uriBaseId !== '') {
      if (typeof entry.uriBaseId !== 'string') return null;
      currentId = entry.uriBaseId;
    } else {
      currentId = null;
    }
  }

  let resolvedBase = '';
  for (let i = chain.length - 1; i >= 0; i--) {
    const part = chain[i];
    if (isAbsoluteUriOrPath(part)) {
      resolvedBase = part;
    } else {
      resolvedBase = joinUriParts(resolvedBase, part);
    }
  }
  return resolvedBase;
}

function isOutsideRelativePath(rel) {
  return !rel || rel === '..' || rel.startsWith(`..${path.sep}`) || rel.startsWith('../') || path.isAbsolute(rel);
}

/**
 * Normalize a SARIF artifact location (or URI string) to a strict repo-relative POSIX `.mjs`
 * source path that exists as a regular file on disk inside `repoRoot`.
 * Resolves `originalUriBaseIds[uriBaseId]` ONLY when `location.uriBaseId` is explicitly present.
 * Returns null for directories, missing files, traversal outside root, unreferenced/unknown bases,
 * or non-`.mjs` files.
 */
export function normalizeSarifArtifactUri(
  rawLocationOrUri,
  { run = null, repoRoot = DEFAULT_REPO_ROOT, uriBaseId = undefined } = {}
) {
  let rawUri = rawLocationOrUri;
  let explicitBaseId = uriBaseId;

  if (rawLocationOrUri && typeof rawLocationOrUri === 'object') {
    rawUri = rawLocationOrUri.uri;
    if (explicitBaseId === undefined) {
      explicitBaseId = rawLocationOrUri.uriBaseId;
    }
  }

  if (typeof rawUri !== 'string') return null;
  const trimmedUri = rawUri.trim();
  if (!trimmedUri || trimmedUri.includes('\0') || hasNonFileUriScheme(trimmedUri)) return null;

  const decodedUri = decodeUriText(trimmedUri);
  if (decodedUri === null || decodedUri.includes('\0')) return null;

  let combined = decodedUri.replace(/\\/g, '/');

  // Resolve originalUriBaseIds ONLY when artifact.location.uriBaseId is explicitly present
  if (explicitBaseId !== undefined && explicitBaseId !== null && explicitBaseId !== '') {
    if (typeof explicitBaseId !== 'string') return null;
    const basePrefix = resolveExplicitUriBase(explicitBaseId, run);
    if (basePrefix === null) return null;
    if (isAbsoluteUriOrPath(combined)) return null;
    if (basePrefix) {
      combined = joinUriParts(basePrefix, combined);
    }
  }

  let u = stripFileScheme(combined);
  if (!u || u.includes('\0')) return null;

  const resolvedRoot = path.resolve(repoRoot ?? DEFAULT_REPO_ROOT);

  // Strip repoRoot absolute prefix when artifact URI resolved to an absolute path inside repoRoot
  const rootPosix = resolvedRoot.replace(/\\/g, '/');
  const rootWithSlash = rootPosix.endsWith('/') ? rootPosix : `${rootPosix}/`;
  const rootNoLeadSlash = rootWithSlash.startsWith('/') ? rootWithSlash.slice(1) : rootWithSlash;
  const cmpU = process.platform === 'win32' ? u.toLowerCase() : u;
  const cmpRootWithSlash = process.platform === 'win32' ? rootWithSlash.toLowerCase() : rootWithSlash;
  const cmpRootNoLead = process.platform === 'win32' ? rootNoLeadSlash.toLowerCase() : rootNoLeadSlash;

  if (cmpU.startsWith(cmpRootWithSlash)) {
    u = u.slice(rootWithSlash.length);
  } else if (rootNoLeadSlash !== rootWithSlash && cmpU.startsWith(cmpRootNoLead)) {
    u = u.slice(rootNoLeadSlash.length);
  }

  // Strip leading ./ segments
  u = u.replace(/^(?:\.\/)+/, '');

  // Reject directories, absolute paths outside root, drive letters, and traversal/empty segments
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

  // Verify containment inside repoRoot and actual regular-file existence on disk
  const absPath = path.resolve(resolvedRoot, ...segments);
  const relFromRoot = path.relative(resolvedRoot, absPath);
  if (isOutsideRelativePath(relFromRoot)) {
    return null;
  }

  const stat = fs.statSync(absPath, { throwIfNoEntry: false });
  if (!stat || !stat.isFile()) {
    return null;
  }

  try {
    const realRoot = fs.realpathSync(resolvedRoot);
    const realFile = fs.realpathSync(absPath);
    const relFromReal = path.relative(realRoot, realFile);
    if (isOutsideRelativePath(relFromReal)) {
      return null;
    }
  } catch {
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
  const repoRoot = opts.repoRoot ? path.resolve(opts.repoRoot) : DEFAULT_REPO_ROOT;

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
      const normalized = normalizeSarifArtifactUri(art?.location, { run, repoRoot });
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

function parseCliArgs(argv) {
  let sarifPath = null;
  let repoRoot = DEFAULT_REPO_ROOT;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        return { error: 'missing_root_argument', sarifPath: null, repoRoot };
      }
      repoRoot = path.resolve(next);
      i++;
    } else if (arg.startsWith('--root=')) {
      const val = arg.slice('--root='.length);
      if (!val) {
        return { error: 'missing_root_argument', sarifPath: null, repoRoot };
      }
      repoRoot = path.resolve(val);
    } else if (!sarifPath) {
      sarifPath = arg;
    }
  }
  return { error: null, sarifPath, repoRoot };
}

function main() {
  const { error, sarifPath, repoRoot } = parseCliArgs(process.argv.slice(2));
  if (error) {
    console.log(
      JSON.stringify(
        {
          tool: 'verify-sarif',
          status: 'HOLD',
          failures: [error]
        },
        null,
        2
      )
    );
    process.exitCode = 1;
    return;
  }

  const sarifStat = sarifPath ? fs.statSync(sarifPath, { throwIfNoEntry: false }) : null;
  if (!sarifPath || !sarifStat || !sarifStat.isFile()) {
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

  const res = verifySarifObject(parsed, {
    requiredScopePrefixes: DEFAULT_REQUIRED_SCOPE_PREFIXES,
    repoRoot
  });
  console.log(JSON.stringify({ tool: 'verify-sarif', ...res }, null, 2));
  if (res.status !== 'PASS') process.exitCode = 1;
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  main();
}
