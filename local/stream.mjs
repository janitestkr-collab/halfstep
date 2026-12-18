// Bounded zstd JSONL streaming with backpressure, 32 MiB line cap, and input hashing (§2.1, §3.1).

import crypto from 'node:crypto';
import fs from 'node:fs';
import zlib from 'node:zlib';

export const MAX_LINE_BYTES = 32 * 1024 * 1024; // 32 MiB hard stop (§3.1)
export const ZSTD_CHUNK_SIZE = 131072; // 128 KiB (§2.1)

/**
 * Compute SHA-256 hex digest of a file via streaming (zero full-file buffering).
 * @param {string} filePath
 * @returns {Promise<string>}
 */
export async function hashFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(filePath, { highWaterMark: ZSTD_CHUNK_SIZE });
    rs.on('data', (chunk) => hash.update(chunk));
    rs.on('error', reject);
    rs.on('end', () => resolve(hash.digest('hex')));
  });
}

/**
 * Stream a zstd-compressed UTF-8 JSONL file line-by-line with:
 * - Node 24 native `zlib.createZstdDecompress({ chunkSize: 131072 })`
 * - Bounded 32 MiB line limit
 * - Decompressor error propagation
 * - Optional AbortSignal cancellation
 * - Simultaneous compressed SHA-256 computation
 *
 * @param {string} filePath
 * @param {(parsed: any, meta: { lineNumber: number, rawLine: string, byteLength: number }) => (void | Promise<void>)} onLine
 * @param {{ maxLineBytes?: number, signal?: AbortSignal, computeHash?: boolean }} [opts]
 * @returns {Promise<{ lineCount: number, maxLineBytes: number, compressedSha256: string | null }>}
 */
export async function streamZstdJsonl(filePath, onLine, opts = {}) {
  const maxLineBytes = opts.maxLineBytes ?? MAX_LINE_BYTES;
  const signal = opts.signal ?? null;
  const hash = opts.computeHash === false ? null : crypto.createHash('sha256');

  const rs = fs.createReadStream(filePath, { highWaterMark: ZSTD_CHUNK_SIZE });
  const dec = zlib.createZstdDecompress({ chunkSize: ZSTD_CHUNK_SIZE });

  if (hash) {
    rs.on('data', (chunk) => hash.update(chunk));
  }

  let streamError = null;
  const onError = (err) => {
    if (!streamError) streamError = err;
    rs.destroy();
    dec.destroy();
  };
  rs.on('error', onError);
  dec.on('error', onError);

  rs.pipe(dec);

  let pendingChunks = [];
  let pendingBytes = 0;
  let lineCount = 0;
  let observedMaxLineBytes = 0;

  async function emitLineBuf(lineBuf) {
    let end = lineBuf.length;
    if (end > 0 && lineBuf[end - 1] === 0x0d) end--;
    if (end === 0) return;
    if (end > maxLineBytes) {
      const err = new Error(`JSONL line exceeded ${maxLineBytes} byte hard stop`);
      err.code = 'CORRUPT';
      throw err;
    }
    if (end > observedMaxLineBytes) observedMaxLineBytes = end;
    const rawLine = lineBuf.toString('utf8', 0, end);
    lineCount++;
    let parsed;
    try {
      parsed = JSON.parse(rawLine);
    } catch (parseErr) {
      const err = new Error(`Corrupt JSONL at line ${lineCount}: ${parseErr.message}`);
      err.code = 'CORRUPT';
      throw err;
    }
    const res = onLine(parsed, { lineNumber: lineCount, rawLine, byteLength: end });
    if (res && typeof res.then === 'function') {
      await res;
    }
  }

  try {
    for await (const chunk of dec) {
      if (signal?.aborted) {
        const abortErr = new Error('Stream aborted');
        abortErr.code = 'ABORT_ERR';
        throw abortErr;
      }

      let offset = 0;
      while (offset < chunk.length) {
        const nlIdx = chunk.indexOf(0x0a, offset);
        if (nlIdx === -1) {
          const tail = offset === 0 ? chunk : chunk.subarray(offset);
          pendingBytes += tail.length;
          if (pendingBytes > maxLineBytes) {
            const err = new Error(`Unterminated JSONL line exceeded ${maxLineBytes} byte hard stop`);
            err.code = 'CORRUPT';
            throw err;
          }
          pendingChunks.push(Buffer.from(tail));
          break;
        }

        const seg = chunk.subarray(offset, nlIdx);
        let lineBuf;
        if (pendingChunks.length === 0) {
          lineBuf = seg;
        } else {
          if (pendingBytes + seg.length > maxLineBytes) {
            const err = new Error(`JSONL line exceeded ${maxLineBytes} byte hard stop`);
            err.code = 'CORRUPT';
            throw err;
          }
          pendingChunks.push(seg);
          lineBuf = Buffer.concat(pendingChunks, pendingBytes + seg.length);
          pendingChunks = [];
          pendingBytes = 0;
        }
        await emitLineBuf(lineBuf);
        offset = nlIdx + 1;
      }
    }

    if (streamError) throw streamError;

    // Flush final line without trailing newline
    if (pendingBytes > 0) {
      const lineBuf = pendingChunks.length === 1 ? pendingChunks[0] : Buffer.concat(pendingChunks, pendingBytes);
      pendingChunks = [];
      pendingBytes = 0;
      await emitLineBuf(lineBuf);
    }
  } finally {
    rs.destroy();
    dec.destroy();
  }

  return {
    lineCount,
    maxLineBytes: observedMaxLineBytes,
    compressedSha256: hash ? hash.digest('hex') : null
  };
}

/**
 * Load one series's ability supplement file into an in-RAM index (one map in RAM per series, §2.1).
 * Keeps:
 * - `byEventId`: Map<string, SupplementRow> (for unique exact join `in_grid === true`)
 * - `duplicateEventIds`: Set<string> (any grid_event_id seen >1 times is flagged conflicting)
 * - `outsideGrid`: SupplementRow[] (separate optional prep overlay, never default-included)
 * - `allRowsCount`, `qualityCounts`, `spansByGame`: Map<string, number[]>
 *
 * @param {string | null} filePath
 * @param {{ signal?: AbortSignal }} [opts]
 */
export async function loadSeriesSupplement(filePath, opts = {}) {
  const byEventId = new Map();
  const duplicateEventIds = new Set();
  const outsideGrid = [];
  const qualityCounts = Object.create(null);
  const spansByGame = new Map();
  let totalRows = 0;
  let inGridRows = 0;
  let compressedSha256 = null;

  if (!filePath || !fs.existsSync(filePath)) {
    return {
      present: false,
      byEventId,
      duplicateEventIds,
      outsideGrid,
      qualityCounts,
      spansByGame,
      totalRows,
      inGridRows,
      compressedSha256
    };
  }

  const stats = await streamZstdJsonl(
    filePath,
    (row) => {
      totalRows++;
      const q = String(row.quality ?? 'unknown');
      qualityCounts[q] = (qualityCounts[q] ?? 0) + 1;

      if (
        row.frame_before &&
        row.frame_after &&
        Number.isFinite(row.frame_before.offset_ms) &&
        Number.isFinite(row.frame_after.offset_ms)
      ) {
        const span = row.frame_after.offset_ms - row.frame_before.offset_ms;
        if (span > 0) {
          const gid = String(row.game_id ?? '');
          let arr = spansByGame.get(gid);
          if (!arr) {
            arr = [];
            spansByGame.set(gid, arr);
          }
          arr.push(span);
        }
      }

      if (row.in_grid === true && typeof row.grid_event_id === 'string' && row.grid_event_id.length > 0) {
        inGridRows++;
        if (byEventId.has(row.grid_event_id)) {
          duplicateEventIds.add(row.grid_event_id);
          byEventId.delete(row.grid_event_id);
        } else if (!duplicateEventIds.has(row.grid_event_id)) {
          byEventId.set(row.grid_event_id, row);
        }
      } else {
        outsideGrid.push(row);
      }
    },
    opts
  );

  compressedSha256 = stats.compressedSha256;

  return {
    present: true,
    byEventId,
    duplicateEventIds,
    outsideGrid,
    qualityCounts,
    spansByGame,
    totalRows,
    inGridRows,
    compressedSha256
  };
}
