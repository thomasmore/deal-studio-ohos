/**
 * Shared plumbing for the bundled embedding-vector caches: the normalized
 * embedding text and FNV-1a hashes that bind vectors to their source text and
 * model, and the loader that reads and validates the binary header.
 *
 * The host generators (tools/build-sdk-embeddings.py and
 * tools/build-celia-intent-embeddings.py) compute the same hashes, so changes
 * here must stay byte-for-byte compatible with them and with
 * tools/vera-harness/sdk-data-check.js.
 */

import { resourceManager } from '@kit.LocalizationKit'
import { EMBED_MODEL_DIMENSION, MODEL_FILE } from './VeraEmbeddings'

const HEADER_INTS = 6 // magic, version, count, dimension, source hash, model hash
const HEADER_BYTES = HEADER_INTS * 4

/**
 * The exact normalized text fed to the embedding model for one entry: non-empty
 * parts joined by one space, with embedded line breaks replaced by spaces so a
 * host prompt file stays one line per entry.
 */
export function normalizedEmbeddingText(parts: string[]): string {
  let text: string = ''
  for (let part of parts) {
    if (part.length > 0) {
      if (text.length > 0) { text += ' ' }
      text += part
    }
  }
  return text.replace(/\n/g, ' ').replace(/\r/g, ' ')
}

function fnv1a(s: string, seed: number): number {
  let h = seed
  for (let i = 0; i < s.length; i++) {
    h = h ^ s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * Adds one entry's normalized embedding text, followed by a NUL separator, to
 * a running FNV-1a hash. The separator keeps adjacent entries from running
 * together ambiguously.
 */
export function hashEmbeddingText(seed: number, parts: string[]): number {
  let h = fnv1a(normalizedEmbeddingText(parts), seed)
  return fnv1a('\u0000', h)
}

/** Over VeraEmbeddings.MODEL_FILE, as both host generators compute it. */
function modelHash(): number {
  return fnv1a(MODEL_FILE, 0x811c9dc5)
}

function mismatchError(rawfile: string, indexName: string, rebuildTool: string): Error {
  return new Error(rawfile + ' does not match ' + indexName + ' or the embedding model: rebuild it with ' + rebuildTool)
}

/** One L2-normalized vector per entry, in index order, flattened. */
export class EmbeddingVectorCache {
  vectors: Float32Array
  dimension: number

  constructor(vectors: Float32Array, dimension: number) {
    this.vectors = vectors
    this.dimension = dimension
  }
}

/**
 * Reads and validates one bundled cache file. The header is six little-endian
 * uint32 values (magic, format version, count, dimension, source hash, model
 * hash), followed by count × dimension float32 values. Every header field is
 * read through `>>> 0`: Int32Array reads a 32-bit pattern as signed while the
 * hashes are unsigned (modelHash is above 0x80000000).
 */
export async function loadEmbeddingCache(mgr: resourceManager.ResourceManager, rawfile: string,
    magic: number, formatVersion: number, count: number, sourceHash: number,
    indexName: string, rebuildTool: string): Promise<EmbeddingVectorCache> {
  let data: Uint8Array
  try {
    // getRawFileContent's Uint8Array may not start at byte 0 of its buffer:
    // slice() gives views a buffer of their own.
    data = await mgr.getRawFileContent(rawfile)
  } catch (e) {
    throw new Error('Could not read ' + rawfile + ': ' + (e as Error).message)
  }
  if (data.byteLength < HEADER_BYTES) {
    throw mismatchError(rawfile, indexName, rebuildTool)
  }
  let header = new Int32Array(data.slice(0, HEADER_BYTES).buffer)
  let fileCount = header[2] >>> 0
  let dim = header[3] >>> 0
  if ((header[0] >>> 0) !== magic || (header[1] >>> 0) !== formatVersion || fileCount !== count ||
      dim !== EMBED_MODEL_DIMENSION || (header[4] >>> 0) !== sourceHash || (header[5] >>> 0) !== modelHash() ||
      data.byteLength !== HEADER_BYTES + fileCount * EMBED_MODEL_DIMENSION * 4) {
    throw mismatchError(rawfile, indexName, rebuildTool)
  }
  let vectors = new Float32Array(data.slice(HEADER_BYTES).buffer)
  return new EmbeddingVectorCache(vectors, dim)
}
