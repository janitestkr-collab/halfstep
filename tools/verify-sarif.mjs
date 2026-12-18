#!/usr/bin/env node
// Qodana SARIF verification gate (§11.1.4).
// Enforces: readable SARIF, completed invocation, enabled inspections > 0, no tool errors,
// expected source scope present as real on-disk `.mjs` files under repo root,
// and total result count === 0 (including warnings).

import fs from 'node:fs';
import path from 'node:path';
import { URL, fileURLToPath, pathToFileURL } from 'node:url';

export const DEFAULT_REQUIRED_SCOPE_PREFIXES = Object.freeze(['engine/', 'local/', 'web/']);
const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function isWindowsDrivePath(uri) {
  return /^[A-Za-z]:[\\/]/.test(uri);
}

function isFileScheme(uri) {
  return /^file:/i.test(uri);
}

function hasNonFileUriScheme(uri) {
  if (isWindowsDrivePath(uri)) return false;
  if (isFileScheme(uri)) return false;
  return /^[A-Za-z][A-Za-z0-9+.-]*:/.test(uri);
}

function isAbsoluteUriOrPath(uri) {
  return isFileScheme(uri) || uri.startsWith('/') || uri.startsWith('\\\\') || isWindowsDrivePath(uri);
}

function decodeUriText(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

function hasDisallowedDotDotSegment(rawText) {
  const decoded = decodeUriText(rawText);
  if (decoded === null || decoded.includes('\0')) return true;
  const normalized = decoded.replace(/\\/g, '/');
  return normalized.split('/').some((seg) => seg === '..');
}

function toDirectoryUrl(url) {
  const dirUrl = new URL(url.href);
  if (!dirUrl.pathname.endsWith('/')) {
    dirUrl.pathname = `${dirUrl.pathname}/`;
  }
  return dirUrl;
}

/**
 * Parse an absolute `file:` URI or absolute filesystem path into a canonical `file:` URL
 * without ever stripping the root into a repo-relative path.
 */
function parseAbsoluteToFileUrl(raw, { asDirectory = false } = {}) {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\0') || hasNonFileUriScheme(trimmed)) return null;
  if (hasDisallowedDotDotSegment(trimmed)) return null;

  let parsed = null;
  try {
    if (isFileScheme(trimmed)) {
      // Reject opaque non-hierarchical file: URIs such as "file:engine/angles.mjs"
      if (!/^file:\//i.test(trimmed)) return null;
      parsed = new URL(trimmed);
    } else if (isWindowsDrivePath(trimmed) || trimmed.startsWith('\\\\')) {
      if (process.platform !== 'win32') return null;
      parsed = pathToFileURL(trimmed);
    } else if (trimmed.startsWith('/')) {
      // Preserve filesystem-root absolute semantics (never drop leading '/')
      parsed = new URL(trimmed, 'file:///');
    } else {
      return null;
    }
  } catch {
    return null;
  }

  if (!parsed || parsed.protocol !== 'file:' || parsed.search || parsed.hash) {
    return null;
  }
  return asDirectory ? toDirectoryUrl(parsed) : parsed;
}

function normalizeRelativeUriPart(raw, { allowTrailingSlash = false } = {}) {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\0') || hasNonFileUriScheme(trimmed)) return null;
  if (isAbsoluteUriOrPath(trimmed)) return null;
  if (trimmed.includes('?') || trimmed.includes('#')) return null;

  const decoded = decodeUriText(trimmed);
  if (decoded === null || decoded.includes('\0')) return null;

  let rel = trimmed.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');
  let decodedRel = decoded.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '');

  if (allowTrailingSlash) {
    rel = rel.replace(/\/+$/, '');
    decodedRel = decodedRel.replace(/\/+$/, '');
    if (!rel) return '';
  } else if (!rel || rel.endsWith('/')) {
    return null;
  }

  const rawSegments = rel.split('/');
  const decodedSegments = decodedRel.split('/');
  if (
    rawSegments.some((seg) => seg === '' || seg === '.' || seg === '..') ||
    decodedSegments.some((seg) => seg === '' || seg === '.' || seg === '..')
  ) {
    return null;
  }

  return allowTrailingSlash ? `${rel}/` : rel;
}

/**
 * Resolve `run.originalUriBaseIds[uriBaseId]` ONLY when `uriBaseId` is explicitly present
 * on `artifact.location` and matches an own key in `run.originalUriBaseIds`.
 * Returns a directory `file:` URL or `null` if invalid/unknown/cyclic.
 */
function resolveExplicitUriBaseUrl(uriBaseId, run, repoBaseUrl) {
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

    let entryUri = '';
    if (entry.uri !== undefined && entry.uri !== null) {
      if (typeof entry.uri !== 'string') return null;
      entryUri = entry.uri.trim();
      if (entryUri.includes('\0') || hasNonFileUriScheme(entryUri)) return null;
    }

    let parentId = null;
    if (entry.uriBaseId !== undefined && entry.uriBaseId !== null && entry.uriBaseId !== '') {
      if (typeof entry.uriBaseId !== 'string') return null;
      parentId = entry.uriBaseId;
    }

    chain.push({ uri: entryUri, hasParent: parentId !== null });
    currentId = parentId;
  }

  let currentUrl = toDirectoryUrl(repoBaseUrl);
  for (let i = chain.length - 1; i >= 0; i--) {
    const { uri, hasParent } = chain[i];
    if (!uri) continue;

    if (isAbsoluteUriOrPath(uri)) {
      if (hasParent) return null;
      const absUrl = parseAbsoluteToFileUrl(uri, { asDirectory: true });
      if (!absUrl) return null;
      currentUrl = absUrl;
    } else {
      const relPart = normalizeRelativeUriPart(uri, { allowTrailingSlash: true });
      if (relPart === null) return null;
      if (relPart) {
        try {
          currentUrl = toDirectoryUrl(new URL(relPart, currentUrl));
        } catch {
          return null;
        }
      }
    }
  }

  return currentUrl;
}

function isOutsideRelativePath(rel) {
  return !rel || rel === '..' || rel.startsWith(`..${path.sep}`) || rel.startsWith('../') || path.isAbsolute(rel);
}

/**
 * Normalize a SARIF artifact location (or URI string) to a strict repo-relative POSIX `.mjs`
 * source path that exists as a regular file on disk inside `repoRoot`.
 * Resolves `originalUriBaseIds[uriBaseId]` ONLY when `location.uriBaseId` is explicitly present.
 * Preserves absolute `file:` / filesystem-root URI semantics via standard `URL` + `fileURLToPath`.
 * Returns null for directories, missing files, traversal outside root, unreferenced/unknown bases,
 * platform-unconvertible file URIs, or non-`.mjs` files.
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

  const resolvedRoot = path.resolve(repoRoot ?? DEFAULT_REPO_ROOT);
  const repoBaseUrl = toDirectoryUrl(pathToFileURL(resolvedRoot));

  let resolvedUrl = null;

  // Resolve originalUriBaseIds ONLY when artifact.location.uriBaseId is explicitly present
  if (explicitBaseId !== undefined && explicitBaseId !== null && explicitBaseId !== '') {
    if (typeof explicitBaseId !== 'string') return null;
    if (isAbsoluteUriOrPath(trimmedUri)) return null;
    const baseUrl = resolveExplicitUriBaseUrl(explicitBaseId, run, repoBaseUrl);
    if (!baseUrl) return null;
    const relUri = normalizeRelativeUriPart(trimmedUri);
    if (!relUri) return null;
    try {
      resolvedUrl = new URL(relUri, baseUrl);
    } catch {
      return null;
    }
  } else if (isAbsoluteUriOrPath(trimmedUri)) {
    resolvedUrl = parseAbsoluteToFileUrl(trimmedUri);
  } else {
    const relUri = normalizeRelativeUriPart(trimmedUri);
    if (!relUri) return null;
    try {
      resolvedUrl = new URL(relUri, repoBaseUrl);
    } catch {
      return null;
    }
  }

  if (!resolvedUrl || resolvedUrl.protocol !== 'file:' || resolvedUrl.search || resolvedUrl.hash) {
    return null;
  }
  if (resolvedUrl.pathname.endsWith('/')) {
    return null;
  }

  let absPath;
  try {
    absPath = fileURLToPath(resolvedUrl);
  } catch {
    return null;
  }
  if (!absPath || absPath.includes('\0')) return null;

  // Verify containment inside repoRoot and actual regular-file existence on disk
  const relFromRoot = path.relative(resolvedRoot, absPath);
  if (isOutsideRelativePath(relFromRoot)) {
    return null;
  }

  const stat = fs.statSync(absPath, { throwIfNoEntry: false });
  if (!stat || !stat.isFile()) {
    return null;
  }

  let relFromReal;
  try {
    const realRoot = fs.realpathSync(resolvedRoot);
    const realFile = fs.realpathSync(absPath);
    relFromReal = path.relative(realRoot, realFile);
    if (isOutsideRelativePath(relFromReal)) {
      return null;
    }
  } catch {
    return null;
  }

  const normalizedPosix = relFromReal.replace(/\\/g, '/');
  const segments = normalizedPosix.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return null;
  }

  // Require a real `.mjs` source file (non-empty basename before `.mjs`)
  const basename = segments[segments.length - 1];
  if (!/^[^/]+\.mjs$/.test(basename) || basename === '.mjs') {
    return null;
  }

  return normalizedPosix;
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

function hasValidVcsProvenance(run) {
  const prov = run?.versionControlProvenance;
  return (
    Array.isArray(prov) &&
    prov.some((entry) => typeof entry?.revisionId === 'string' && entry.revisionId.trim().length > 0)
  );
}

function collectDiskScopeMjsFiles(repoRoot, scopePrefixes) {
  const found = [];
  const prefixes = scopePrefixes.length > 0 ? scopePrefixes : DEFAULT_REQUIRED_SCOPE_PREFIXES;
  for (const rawPrefix of prefixes) {
    const cleanPrefix = rawPrefix.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
    if (!cleanPrefix || cleanPrefix.includes('..')) continue;
    const startDir = path.join(repoRoot, ...cleanPrefix.split('/'));
    const st = fs.statSync(startDir, { throwIfNoEntry: false });
    if (!st || !st.isDirectory()) continue;

    const stack = [{ absDir: startDir, relPrefix: cleanPrefix }];
    while (stack.length > 0) {
      const { absDir, relPrefix } = stack.pop();
      let entries;
      try {
        entries = fs.readdirSync(absDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const childRel = `${relPrefix}/${entry.name}`;
        const childAbs = path.join(absDir, entry.name);
        if (entry.isDirectory()) {
          stack.push({ absDir: childAbs, relPrefix: childRel });
        } else if (entry.isFile() && entry.name.endsWith('.mjs')) {
          const normalized = normalizeSarifArtifactUri(childRel, { repoRoot });
          if (normalized) found.push(normalized);
        }
      }
    }
  }
  return found;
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
    let runCompletedInvocations = 0;
    let runFailedInvocations = 0;
    let runToolErrorCount = 0;
    for (const inv of invocations) {
      if (inv?.executionSuccessful === true) {
        completedInvocations++;
        runCompletedInvocations++;
      } else {
        runFailedInvocations++;
        failures.push(`run[${i}]: invocation did not complete successfully`);
      }

      const notifications = Array.isArray(inv?.toolExecutionNotifications) ? inv.toolExecutionNotifications : [];
      for (const n of notifications) {
        if (n?.level === 'error') {
          toolErrorCount++;
          runToolErrorCount++;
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
    let runExtEnabledRules = 0;
    for (const rule of rules) {
      if (isRuleEnabled(rule, disabledRuleIds)) {
        enabledRules++;
      }
    }
    for (const rule of extRules) {
      if (isRuleEnabled(rule, disabledRuleIds)) {
        enabledRules++;
        runExtEnabledRules++;
      }
    }

    const results = Array.isArray(run?.results) ? run.results : [];
    totalResults += results.length;

    const isRealQdjsCleanRun =
      driver?.name === 'QDJS' &&
      run?.artifacts === undefined &&
      runCompletedInvocations > 0 &&
      runFailedInvocations === 0 &&
      runToolErrorCount === 0 &&
      runExtEnabledRules > 0 &&
      hasValidVcsProvenance(run) &&
      results.length === 0;

    if (isRealQdjsCleanRun) {
      for (const relPath of collectDiskScopeMjsFiles(repoRoot, opts.requiredScopePrefixes ?? [])) {
        scannedArtifacts.add(relPath);
      }
    } else {
      for (const art of run?.artifacts ?? []) {
        const normalized = normalizeSarifArtifactUri(art?.location, { run, repoRoot });
        if (normalized) {
          scannedArtifacts.add(normalized);
        }
      }
    }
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
