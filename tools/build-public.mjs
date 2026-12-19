#!/usr/bin/env node
/**
 * Deterministic public static builder (§8.1 & §9).
 * - Copies ONLY allowlisted public web + fiction assets into dist/.
 * - Enforces hard isolation: zero loopback.mjs, zero local/, zero source maps, zero raw match records.
 * - Normalizes line endings and emits sorted SHA-256 manifest with zero timestamps so
 *   repeated builds produce byte-identical output and identical build SHA-256.
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

const PUBLIC_FILES = [
  { src: 'web/index.html', dst: 'index.html' },
  { src: 'web/screen.css', dst: 'screen.css' },
  { src: 'web/print.css', dst: 'print.css' },
  { src: 'web/mark.svg', dst: 'mark.svg' },
  { src: 'web/coach.css', dst: 'coach.css' },
  { src: 'web/studio.mjs', dst: 'studio.mjs' },
  { src: 'web/pro.mjs', dst: 'pro.mjs' },
  { src: 'web/playbook.mjs', dst: 'playbook.mjs' },
  { src: 'web/main.mjs', dst: 'main.mjs' },
  { src: 'web/scene.mjs', dst: 'scene.mjs' },
  { src: 'web/state.mjs', dst: 'state.mjs' },
  { src: 'web/controls.mjs', dst: 'controls.mjs' },
  { src: 'web/camera.mjs', dst: 'camera.mjs' },
  { src: 'web/footprint.mjs', dst: 'footprint.mjs' },
  { src: 'web/canvas.mjs', dst: 'canvas.mjs' },
  { src: 'web/cursor.mjs', dst: 'cursor.mjs' },
  { src: 'web/compare.mjs', dst: 'compare.mjs' },
  { src: 'web/brief.mjs', dst: 'brief.mjs' },
  { src: 'web/access.mjs', dst: 'access.mjs' },
  { src: 'web/adapters/fiction.mjs', dst: 'adapters/fiction.mjs' },
  { src: 'contracts/canonical.mjs', dst: 'contracts/canonical.mjs' },
  { src: 'contracts/validate.mjs', dst: 'contracts/validate.mjs' },
  { src: 'engine/uncertainty.mjs', dst: 'engine/uncertainty.mjs' },
  { src: 'engine/bootstrap.mjs', dst: 'engine/bootstrap.mjs' },
  { src: 'fiction/avenues.mjs', dst: 'fiction/avenues.mjs' },
  { src: 'fiction/scenes.mjs', dst: 'fiction/scenes.mjs' },
  { src: 'fiction/create.mjs', dst: 'fiction/create.mjs' },
  { src: 'fiction/drills.mjs', dst: 'fiction/drills.mjs' },
];

const FORBIDDEN_PATTERNS = [
  /loopback\.mjs/i,
  /\.\.\/local\//i,
  /STL_DATA_DIR/,
  /sourceMappingURL=/i,
  /\/v1\/view\b/,
  /\/v1\/replay\b/,
  /127\.0\.0\.1/,
  /\blocalhost\b/i,
];

function sha256Hex(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function rewritePublicImports(dstRel, text) {
  if (['canvas.mjs', 'footprint.mjs', 'studio.mjs', 'playbook.mjs'].includes(dstRel)) {
    return text.replaceAll("'../fiction/avenues.mjs'", "'./fiction/avenues.mjs'");
  }
  if (dstRel === 'adapters/fiction.mjs') {
    return text
      .replaceAll("'../../fiction/", "'../fiction/")
      .replaceAll("'../../contracts/", "'../contracts/");
  }
  return text;
}

export function buildPublic({ outDir = DIST } = {}) {
  if (fs.existsSync(outDir)) {
    fs.rmSync(outDir, { recursive: true, force: true });
  }
  fs.mkdirSync(outDir, { recursive: true });

  const files = [];

  for (const entry of PUBLIC_FILES) {
    const absSrc = path.join(ROOT, entry.src);
    if (!fs.existsSync(absSrc)) {
      throw new Error(`Missing required public source file: ${entry.src}`);
    }
    const raw = fs.readFileSync(absSrc, 'utf8');
    // Normalize CRLF -> LF for OS-independent deterministic hashing
    const normalized = rewritePublicImports(entry.dst, raw.replace(/\r\n/g, '\n'));

    // Hard §9 isolation scan
    for (const pat of FORBIDDEN_PATTERNS) {
      if (pat.test(normalized)) {
        throw new Error(`Public isolation violation in ${entry.src}: matched ${pat}`);
      }
    }

    const absDst = path.join(outDir, entry.dst);
    fs.mkdirSync(path.dirname(absDst), { recursive: true });
    const buf = Buffer.from(normalized, 'utf8');
    fs.writeFileSync(absDst, buf);

    files.push({
      path: entry.dst,
      bytes: buf.length,
      sha256: sha256Hex(buf),
    });
  }

  // Verify no forbidden files slipped into dist/
  if (fs.existsSync(path.join(outDir, 'adapters', 'loopback.mjs'))) {
    throw new Error('Forbidden loopback.mjs detected in dist/');
  }

  files.sort((a, b) => a.path.localeCompare(b.path));
  const combined = sha256Hex(Buffer.from(files.map((f) => `${f.path}:${f.sha256}`).join('\n'), 'utf8'));

  const manifest = {
    v: 1,
    mode: 'fiction',
    seed: 2627,
    buildSha256: combined,
    files,
  };
  const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
  fs.writeFileSync(path.join(outDir, 'manifest.json'), Buffer.from(manifestJson, 'utf8'));

  return manifest;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const manifest = buildPublic();
  console.log(JSON.stringify({
    status: 'ok',
    outDir: 'dist',
    fileCount: manifest.files.length,
    buildSha256: manifest.buildSha256,
  }, null, 2));
}
