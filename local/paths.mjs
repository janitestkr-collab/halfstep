// Canonical external path & storage budget guards (§3.1, §9).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(MODULE_DIR, '..');

export const DEFAULT_DISK_FLOOR_MIB = 1280;
export const DEFAULT_CACHE_CAP_MIB = 1600;
const MIB = 1024 * 1024;

export const ALLOWED_STARTER_PATTERNS = {
  seriesCsv: /^val\/series\.csv$/,
  metaCsv: /^meta\/(games|rosters|teams|players|characters|tournaments)\.csv$/,
  valEvents: /^val\/events_[A-Za-z0-9_-]+_grid\.jsonl\.zst$/,
  valSupplement: /^val-ability-supplements\/[A-Za-z0-9_-]+\.jsonl\.zst$/,
  license: /^LICENSE\.md$/
};

/**
 * Normalize a path for case-insensitive prefix comparisons on Windows.
 * @param {string} p
 * @returns {string}
 */
function normalizeForCompare(p) {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Check if `candidate` is strictly inside or equal to `parent`.
 * @param {string} parent
 * @param {string} candidate
 * @returns {boolean}
 */
export function isPathInside(parent, candidate) {
  const normParent = normalizeForCompare(parent);
  const normCandidate = normalizeForCompare(candidate);
  if (normParent === normCandidate) return true;
  const rel = path.relative(normParent, normCandidate);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * Check if a directory or any ancestor inside a git checkout contains `.git`.
 * @param {string} targetPath
 * @returns {boolean}
 */
function isInsideRepoWorktree(targetPath) {
  const realRepo = fs.existsSync(REPO_ROOT) ? fs.realpathSync(REPO_ROOT) : REPO_ROOT;
  const realTarget = fs.existsSync(targetPath) ? fs.realpathSync(targetPath) : path.resolve(targetPath);
  return isPathInside(realRepo, realTarget);
}

/**
 * Resolve `STL_DATA_DIR` to a verified real external path (§9).
 * @param {{ env?: Record<string, string | undefined>, repoRoot?: string }} [opts]
 * @returns {string}
 */
export function resolveDataDir(opts = {}) {
  const env = opts.env ?? process.env;
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const raw = env.STL_DATA_DIR || path.resolve(repoRoot, '..', 'stl-hackathon-2026-grid-starter');
  if (!fs.existsSync(raw)) {
    const err = new Error('External starter data directory not found');
    err.code = 'NO_DATA';
    throw err;
  }
  const real = fs.realpathSync(raw);
  const st = fs.statSync(real);
  if (!st.isDirectory()) {
    const err = new Error('STL_DATA_DIR is not a directory');
    err.code = 'INVALID_QUERY';
    throw err;
  }
  const realRepo = fs.existsSync(repoRoot) ? fs.realpathSync(repoRoot) : path.resolve(repoRoot);
  if (isPathInside(realRepo, real)) {
    const err = new Error('STL_DATA_DIR must remain outside every Git worktree');
    err.code = 'OUT_OF_SCOPE';
    throw err;
  }
  return real;
}

/**
 * Resolve the private external cache directory (`../halfstep-private-cache` by default).
 * Never inside the git worktree.
 * @param {{ env?: Record<string, string | undefined>, repoRoot?: string, create?: boolean }} [opts]
 * @returns {string}
 */
export function resolveCacheDir(opts = {}) {
  const env = opts.env ?? process.env;
  const repoRoot = opts.repoRoot ?? REPO_ROOT;
  const raw = env.HALFSTEP_CACHE_DIR || path.resolve(repoRoot, '..', 'halfstep-private-cache');
  const resolved = path.resolve(raw);
  const realRepo = fs.existsSync(repoRoot) ? fs.realpathSync(repoRoot) : path.resolve(repoRoot);
  if (isPathInside(realRepo, resolved)) {
    const err = new Error('Private cache directory must remain outside the Git worktree');
    err.code = 'OUT_OF_SCOPE';
    throw err;
  }
  if (opts.create) {
    fs.mkdirSync(resolved, { recursive: true });
    const realCache = fs.realpathSync(resolved);
    if (isPathInside(realRepo, realCache)) {
      const err = new Error('Private cache symlink escapes into Git worktree');
      err.code = 'OUT_OF_SCOPE';
      throw err;
    }
    return realCache;
  }
  return fs.existsSync(resolved) ? fs.realpathSync(resolved) : resolved;
}

/**
 * Resolve a relative CSV path strictly as a canonical descendant of `dataDir` matching `pattern`.
 * Rejects path traversal, UNC/absolute paths, NUL bytes, symlink escapes, and pattern mismatches.
 * @param {string} dataDir
 * @param {string} relPath
 * @param {RegExp} [pattern]
 * @param {{ mustExist?: boolean }} [opts]
 * @returns {string}
 */
export function resolveStarterChild(dataDir, relPath, pattern = null, opts = {}) {
  const mustExist = opts.mustExist ?? true;
  if (typeof relPath !== 'string' || relPath.length === 0) {
    const err = new Error('Empty relative path');
    err.code = 'OUT_OF_SCOPE';
    throw err;
  }
  if (relPath.includes('\0') || relPath.includes('\\') || path.isAbsolute(relPath)) {
    const err = new Error('Disallowed path syntax');
    err.code = 'OUT_OF_SCOPE';
    throw err;
  }
  const normalizedRel = path.posix.normalize(relPath);
  if (
    normalizedRel.startsWith('..') ||
    normalizedRel.startsWith('/') ||
    normalizedRel !== relPath
  ) {
    const err = new Error('Non-canonical relative path rejected');
    err.code = 'OUT_OF_SCOPE';
    throw err;
  }
  if (pattern && !pattern.test(normalizedRel)) {
    const err = new Error('Path failed expected starter pattern');
    err.code = 'OUT_OF_SCOPE';
    throw err;
  }
  const realRoot = fs.realpathSync(dataDir);
  const candidate = path.resolve(realRoot, ...normalizedRel.split('/'));
  if (!isPathInside(realRoot, candidate)) {
    const err = new Error('Path escapes starter root');
    err.code = 'OUT_OF_SCOPE';
    throw err;
  }
  if (!fs.existsSync(candidate)) {
    if (mustExist) {
      const err = new Error('Expected starter file missing');
      err.code = 'NO_DATA';
      throw err;
    }
    return candidate;
  }
  const realCandidate = fs.realpathSync(candidate);
  if (!isPathInside(realRoot, realCandidate) || isInsideRepoWorktree(realCandidate)) {
    const err = new Error('Symlink escape detected');
    err.code = 'OUT_OF_SCOPE';
    throw err;
  }
  return realCandidate;
}

/**
 * Recursively measure bytes used by a directory (returns 0 if missing).
 * @param {string} dirPath
 * @returns {number}
 */
export function measureDirectoryBytes(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  const stack = [dirPath];
  while (stack.length > 0) {
    const cur = stack.pop();
    const entries = fs.readdirSync(cur, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(cur, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        total += fs.statSync(full).size;
      }
    }
  }
  return total;
}

/**
 * Check drive free space floor (>= 1280 MiB) and private cache cap (<= 1600 MiB) (§9).
 * @param {string} cacheDir
 * @param {{ floorMiB?: number, capMiB?: number }} [opts]
 */
export function checkDiskBudget(cacheDir, opts = {}) {
  const floorMiB = opts.floorMiB ?? DEFAULT_DISK_FLOOR_MIB;
  const capMiB = opts.capMiB ?? DEFAULT_CACHE_CAP_MIB;
  const probePath = fs.existsSync(cacheDir) ? cacheDir : path.dirname(cacheDir);
  const stats = fs.statfsSync(probePath);
  const freeBytes = Number(stats.bavail) * Number(stats.bsize);
  const usedCacheBytes = measureDirectoryBytes(cacheDir);
  const freeMiB = freeBytes / MIB;
  const usedCacheMiB = usedCacheBytes / MIB;
  const ok = freeMiB >= floorMiB && usedCacheMiB <= capMiB;
  return {
    ok,
    code: ok ? null : 'BUDGET',
    freeBytes,
    freeMiB: Math.round(freeMiB * 100) / 100,
    usedCacheBytes,
    usedCacheMiB: Math.round(usedCacheMiB * 100) / 100,
    floorMiB,
    capMiB
  };
}
