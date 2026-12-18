#!/usr/bin/env node
// Repository privacy, data-isolation, binary-signature, and public/local boundary guard (§9, §12.2).

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(MODULE_DIR, '..');

const FORBIDDEN_EXTENSIONS = new Set([
  '.zst',
  '.jsonl',
  '.csv',
  '.sqlite',
  '.sqlite3',
  '.db',
  '.parquet',
  '.duckdb',
  '.bin',
  '.shard',
  '.map'
]);

const FORBIDDEN_BASENAMES = new Set([
  'CLOUD9_CAT1_BREAKTHROUGH_DESIGN.md',
  'STAGE1_FORENSIC_AUDIT.md',
  'DEVPOST_SUBMISSION_SPECIFICS.txt',
  'events_grid.jsonl'
]);

const FORBIDDEN_DIR_PREFIXES = [
  'meta/',
  'val/',
  'val-ability-supplements/',
  'stl-hackathon-2026-grid-starter/',
  'private/',
  'halfstep-private-cache/',
  '.cache/'
];

// Binary file signatures (catches renamed proprietary files, §9 / §12.2)
const MAGIC_SIGNATURES = [
  { name: 'zstd', bytes: Buffer.from([0x28, 0xb5, 0x2f, 0xfd]) },
  { name: 'sqlite', bytes: Buffer.from('SQLite format 3\0', 'ascii') },
  { name: 'parquet', bytes: Buffer.from('PAR1', 'ascii') },
  { name: 'duckdb', bytes: Buffer.from('DUCK', 'ascii') }
];

// Starter CSV header signatures & proprietary raw GRID row patterns (constructed dynamically to avoid self-match)
const RAW_PROPRIETARY_PATTERNS = [
  {
    name: 'starter_val_series_csv_header',
    re: new RegExp(['series_id', 'event', 'stage', 'scheduled_start', 'teams', 'file', 'ability_supplement'].join(','))
  },
  {
    name: 'starter_meta_games_csv_header',
    re: new RegExp(['title', 'series_id', 'game_id', 'game_number', 'map', 'patch', 'started_at', 'finished'].join(','))
  },
  {
    name: 'starter_meta_rosters_csv_header',
    re: new RegExp(['title', 'series_id', 'game_id', 'game_number', 'team_id', 'team_name', 'side', 'player_id'].join(','))
  },
  {
    name: 'raw_grid_envelope_dump',
    re: new RegExp('"correlationId"\\s*:\\s*"[0-9a-f-]{36}"[\\s\\S]{0,400}"seriesState"\\s*:\\s*\\{')
  }
];

function runGit(root, args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}

function walkFiles(root, relDir = '', out = []) {
  const fullDir = relDir ? path.join(root, relDir) : root;
  if (!fs.existsSync(fullDir)) return out;
  for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
    if (entry.isSymbolicLink()) {
      out.push({ rel, full: path.join(fullDir, entry.name), isSymlink: true });
    } else if (entry.isDirectory()) {
      walkFiles(root, rel, out);
    } else if (entry.isFile()) {
      out.push({ rel, full: path.join(fullDir, entry.name), isSymlink: false });
    }
  }
  return out;
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function collectStarterFingerprints(env) {
  const fingerprints = new Set();
  const dataDir = env?.STL_DATA_DIR;
  if (!dataDir || !fs.existsSync(dataDir)) return fingerprints;
  for (const rel of ['val/series.csv', 'meta/games.csv', 'meta/rosters.csv', 'meta/teams.csv']) {
    const p = path.join(dataDir, ...rel.split('/'));
    if (fs.existsSync(p) && fs.statSync(p).isFile()) {
      fingerprints.add(sha256File(p));
    }
  }
  return fingerprints;
}

/**
 * Run all repository isolation, privacy, signature, and import-boundary checks (§9).
 *
 * @param {{ rootDir?: string, stagedOnly?: boolean, env?: Record<string, string | undefined> }} [opts]
 */
export function runGuard(opts = {}) {
  const rootDir = path.resolve(opts.rootDir ?? DEFAULT_ROOT);
  const env = opts.env ?? process.env;
  const violations = [];

  const tracked = runGit(rootDir, ['ls-files']);
  const staged = runGit(rootDir, ['diff', '--cached', '--name-only']);
  const workspaceFiles = walkFiles(rootDir);

  const fileSet = new Map();
  if (opts.stagedOnly) {
    for (const rel of staged) {
      const full = path.join(rootDir, ...rel.split('/'));
      if (fs.existsSync(full)) fileSet.set(rel, { rel, full, isSymlink: false });
    }
  } else {
    for (const f of workspaceFiles) fileSet.set(f.rel, f);
    for (const rel of [...tracked, ...staged]) {
      const full = path.join(rootDir, ...rel.split('/'));
      if (fs.existsSync(full) && !fileSet.has(rel)) {
        fileSet.set(rel, { rel, full, isSymlink: false });
      }
    }
  }

  const starterHashes = collectStarterFingerprints(env);
  let filesScanned = 0;

  for (const { rel, full, isSymlink } of fileSet.values()) {
    filesScanned++;
    const lowerRel = rel.toLowerCase();
    const base = path.basename(rel);
    const ext = path.extname(rel).toLowerCase();

    if (isSymlink) {
      violations.push({ file: rel, rule: 'no_symlinks_in_repo', detail: 'Symlink found inside repository' });
      continue;
    }

    if (FORBIDDEN_BASENAMES.has(base)) {
      violations.push({ file: rel, rule: 'forbidden_private_document', detail: `Forbidden filename: ${base}` });
    }

    if (FORBIDDEN_EXTENSIONS.has(ext)) {
      violations.push({ file: rel, rule: 'forbidden_extension', detail: `Forbidden extension: ${ext}` });
    }

    for (const prefix of FORBIDDEN_DIR_PREFIXES) {
      if (lowerRel.startsWith(prefix)) {
        violations.push({ file: rel, rule: 'forbidden_directory', detail: `Path under forbidden prefix ${prefix}` });
      }
    }

    let buf;
    try {
      buf = fs.readFileSync(full);
    } catch {
      continue;
    }

    // 1. Magic byte check (catches copied proprietary files renamed under any extension!)
    for (const sig of MAGIC_SIGNATURES) {
      if (buf.length >= sig.bytes.length && buf.subarray(0, sig.bytes.length).equals(sig.bytes)) {
        violations.push({
          file: rel,
          rule: 'forbidden_binary_signature',
          detail: `Detected ${sig.name} binary header`
        });
      }
    }

    // 2. Starter fingerprint check (when STL_DATA_DIR is present locally)
    if (starterHashes.size > 0) {
      const fileHash = crypto.createHash('sha256').update(buf).digest('hex');
      if (starterHashes.has(fileHash)) {
        violations.push({
          file: rel,
          rule: 'starter_file_fingerprint_match',
          detail: 'File byte-identical to licensed starter data'
        });
      }
    }

    // 3. Text pattern and import boundary checks
    const isText = ['.mjs', '.js', '.json', '.html', '.css', '.md', '.txt', '.yml', '.yaml', '.svg'].includes(ext);
    if (isText) {
      const text = buf.toString('utf8');

      // Check starter SHA-256 hashes embedded in source
      for (const h of starterHashes) {
        if (text.includes(h)) {
          violations.push({
            file: rel,
            rule: 'embedded_starter_hash',
            detail: 'Embedded SHA-256 fingerprint of starter data file'
          });
        }
      }

      // Check proprietary CSV/JSONL raw dumps
      for (const pat of RAW_PROPRIETARY_PATTERNS) {
        if (pat.re.test(text)) {
          violations.push({
            file: rel,
            rule: pat.name,
            detail: 'Raw starter header or GRID envelope dump detected'
          });
        }
      }

      // Check public-graph isolation (§8.1, §9): contracts/, engine/, fiction/, web/ (except loopback adapter)
      // must never import local/ or node:* built-ins
      const isSharedOrPublic =
        lowerRel.startsWith('contracts/') ||
        lowerRel.startsWith('engine/') ||
        lowerRel.startsWith('fiction/') ||
        lowerRel.startsWith('web/');
      if (isSharedOrPublic && (ext === '.mjs' || ext === '.js')) {
        if (/from\s+['"][^'"]*\/local\//.test(text) || /import\s*\(\s*['"][^'"]*\/local\//.test(text)) {
          violations.push({
            file: rel,
            rule: 'public_imports_local',
            detail: 'Shared/public module imports local/ graph'
          });
        }
        if (/from\s+['"]node:/.test(text) || /import\s*\(\s*['"]node:/.test(text)) {
          violations.push({
            file: rel,
            rule: 'browser_module_imports_node_builtin',
            detail: 'Shared/public ESM module imports node:* builtin'
          });
        }
      }
    }
  }

  return {
    status: violations.length === 0 ? 'PASS' : 'FAIL',
    rootDir: path.basename(rootDir),
    filesScanned,
    violations
  };
}

const isEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isEntry) {
  const stagedOnly = process.argv.includes('--staged');
  const res = runGuard({ stagedOnly });
  console.log(JSON.stringify(res, null, 2));
  if (res.status !== 'PASS') process.exitCode = 1;
}
