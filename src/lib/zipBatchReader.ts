import JSZip from 'jszip';

export interface ZipCentralDirEntry {
  index: number;
  rawName: string;
  isDirectory: boolean;
  compressionMethod: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  isEncrypted: boolean;
}

export interface UnpackedZipItem {
  relativePath: string;
  folder: string;
  leafLower: string;
  ext: string;
  sizeBytes: number;
  compressedSizeBytes: number;
  sourceZip: string;
  isDataEntry: boolean;
  bytes?: Uint8Array;
  file?: File;
  error?: string;
}

export interface ZipBatchProgress {
  phase: 'reading_directory' | 'extracting_batch' | 'finalizing';
  zipName: string;
  batchIndex: number;
  totalBatches: number;
  entriesChecked: number;
  totalEntries: number;
  currentEntry?: string;
}

export interface StreamingZipScanResult {
  zipPath: string;
  status: 'OK' | 'CORRUPT_OR_UNREADABLE';
  totalEntriesDiscovered: number;
  entriesChecked: number;
  batchesProcessed: number;
  nestedZipsProcessed: number;
  failedEntries: Array<{ path: string; reason: string }>;
  error?: string;
}

const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_EOCD_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const CENTRAL_DIR_HEADER_SIG = 0x02014b50;
const LOCAL_FILE_HEADER_SIG = 0x04034b50;

function decodeZipString(bytes: Uint8Array, utf8Flag: boolean): string {
  try {
    if (utf8Flag) {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    }
    // DOS CP437 / UTF-8 compatible ASCII decoding
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    let out = '';
    for (let i = 0; i < bytes.length; i += 1) {
      out += String.fromCharCode(bytes[i]);
    }
    return out;
  }
}

function readUint64AsNumber(view: DataView, offset: number): number {
  const low = view.getUint32(offset, true);
  const high = view.getUint32(offset + 4, true);
  return high * 4294967296 + low;
}

function parseZip64ExtraField(
  extraBytes: Uint8Array,
  needUncomp: boolean,
  needComp: boolean,
  needOffset: boolean
): { uncompressedSize?: number; compressedSize?: number; localHeaderOffset?: number } {
  const view = new DataView(extraBytes.buffer, extraBytes.byteOffset, extraBytes.byteLength);
  let pos = 0;
  while (pos + 4 <= extraBytes.byteLength) {
    const headerId = view.getUint16(pos, true);
    const dataSize = view.getUint16(pos + 2, true);
    const dataStart = pos + 4;
    if (headerId === 0x0001 && dataStart + dataSize <= extraBytes.byteLength) {
      let cur = dataStart;
      const out: { uncompressedSize?: number; compressedSize?: number; localHeaderOffset?: number } = {};
      if (needUncomp && cur + 8 <= dataStart + dataSize) {
        out.uncompressedSize = readUint64AsNumber(view, cur);
        cur += 8;
      }
      if (needComp && cur + 8 <= dataStart + dataSize) {
        out.compressedSize = readUint64AsNumber(view, cur);
        cur += 8;
      }
      if (needOffset && cur + 8 <= dataStart + dataSize) {
        out.localHeaderOffset = readUint64AsNumber(view, cur);
      }
      return out;
    }
    pos += 4 + dataSize;
  }
  return {};
}

export function makeVirtualSliceFile(relPath: string, bytes: Uint8Array): File {
  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = cleanRel.split('/');
  const leaf = parts[parts.length - 1] || cleanRel;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const ab = copy.buffer;

  if (typeof File !== 'undefined') {
    const file = new File([copy], leaf, {
      type: 'application/octet-stream',
      lastModified: Date.now(),
    });
    try {
      Object.defineProperty(file, 'webkitRelativePath', {
        value: cleanRel,
        configurable: true,
      });
    } catch {
      // Fallback handled below if defineProperty is disallowed
    }
    return file;
  }

  return {
    name: leaf,
    size: copy.byteLength,
    type: 'application/octet-stream',
    lastModified: Date.now(),
    webkitRelativePath: cleanRel,
    arrayBuffer: async () => ab,
    slice: (start?: number, end?: number) => {
      const sliced = ab.slice(start ?? 0, end ?? ab.byteLength);
      return {
        size: sliced.byteLength,
        arrayBuffer: async () => sliced,
      };
    },
  } as unknown as File;
}

export function sanitizeArchiveRelPath(
  rawName: string,
  zipLeafName: string,
  zipFolderPrefix = ''
): string | null {
  let clean = String(rawName || '').replace(/\\/g, '/').trim();
  while (clean.startsWith('./')) {
    clean = clean.slice(2);
  }
  if (!clean) return null;
  clean = clean.replace(/^[a-zA-Z]:/, '');
  if (clean.startsWith('/') || clean.includes('\0')) return null;
  const segs = clean.split('/').filter(Boolean);
  if (segs.length === 0 || segs.some((s) => s === '.' || s === '..')) return null;
  const leaf = String(zipLeafName || '').split(/[\\/]/).pop() || zipLeafName;
  const zipStem = leaf.replace(/\.zip$/i, '').trim() || 'archive';
  const joined = segs.join('/');
  const prefix = zipFolderPrefix && zipFolderPrefix !== 'ROOT' ? `${zipFolderPrefix.replace(/\/+$/, '')}/` : '';
  return segs.length === 1 ? `${prefix}${zipStem}/${joined}` : `${prefix}${joined}`;
}

/**
 * Reads ONLY the ZIP End-of-Central-Directory and Central Directory via Blob.slice().
 * Works cleanly on 500 MB–2 GB ZIP archives using < 5 MB of RAM.
 */
export async function inspectZipCentralDirectory(zipBlob: Blob): Promise<ZipCentralDirEntry[]> {
  const fileSize = zipBlob.size;
  if (fileSize < 22) {
    throw new Error('Archive is smaller than minimum 22-byte ZIP header.');
  }

  const tailLen = Math.min(fileSize, 65557);
  const tailStart = fileSize - tailLen;
  const tailBuf = await zipBlob.slice(tailStart, fileSize).arrayBuffer();
  const tailView = new DataView(tailBuf);

  let eocdPos = -1;
  for (let i = tailLen - 22; i >= 0; i -= 1) {
    if (tailView.getUint32(i, true) === EOCD_SIGNATURE) {
      const commentLen = tailView.getUint16(i + 20, true);
      if (i + 22 + commentLen === tailLen) {
        eocdPos = i;
        break;
      }
    }
  }
  if (eocdPos < 0) {
    // Retry relaxed signature scan in case archive has trailing padding
    for (let i = tailLen - 22; i >= 0; i -= 1) {
      if (tailView.getUint32(i, true) === EOCD_SIGNATURE) {
        eocdPos = i;
        break;
      }
    }
  }
  if (eocdPos < 0) {
    throw new Error('End of Central Directory (PK\\x05\\x06) not found — invalid or incomplete ZIP file.');
  }

  let cdSize = tailView.getUint32(eocdPos + 12, true);
  let cdOffset = tailView.getUint32(eocdPos + 16, true);
  let expectedEntries = tailView.getUint16(eocdPos + 10, true);

  // ZIP64 check (when markers are 0xFFFF or 0xFFFFFFFF)
  if (
    eocdPos >= 20 &&
    (cdOffset === 0xffffffff || cdSize === 0xffffffff || expectedEntries === 0xffff)
  ) {
    const locOffsetInTail = eocdPos - 20;
    if (tailView.getUint32(locOffsetInTail, true) === ZIP64_EOCD_LOCATOR_SIG) {
      const zip64EocdOffset = readUint64AsNumber(tailView, locOffsetInTail + 8);
      if (zip64EocdOffset >= 0 && zip64EocdOffset + 56 <= fileSize) {
        const z64Buf = await zipBlob.slice(zip64EocdOffset, zip64EocdOffset + 56).arrayBuffer();
        const z64View = new DataView(z64Buf);
        if (z64View.getUint32(0, true) === ZIP64_EOCD_SIG) {
          expectedEntries = readUint64AsNumber(z64View, 32);
          cdSize = readUint64AsNumber(z64View, 40);
          cdOffset = readUint64AsNumber(z64View, 48);
        }
      }
    }
  }

  if (cdOffset < 0 || cdOffset + cdSize > fileSize) {
    throw new Error('Corrupt ZIP Central Directory bounds.');
  }

  const cdBuf = await zipBlob.slice(cdOffset, cdOffset + cdSize).arrayBuffer();
  const cdView = new DataView(cdBuf);
  const cdBytes = new Uint8Array(cdBuf);
  const entries: ZipCentralDirEntry[] = [];

  let ptr = 0;
  let idx = 0;
  while (ptr + 46 <= cdBytes.byteLength) {
    const sig = cdView.getUint32(ptr, true);
    if (sig !== CENTRAL_DIR_HEADER_SIG) break;

    const flags = cdView.getUint16(ptr + 8, true);
    const method = cdView.getUint16(ptr + 10, true);
    const crc32 = cdView.getUint32(ptr + 16, true);
    let compSize = cdView.getUint32(ptr + 20, true);
    let uncompSize = cdView.getUint32(ptr + 24, true);
    const nameLen = cdView.getUint16(ptr + 28, true);
    const extraLen = cdView.getUint16(ptr + 30, true);
    const commentLen = cdView.getUint16(ptr + 32, true);
    const extAttrs = cdView.getUint32(ptr + 38, true);
    let localOffset = cdView.getUint32(ptr + 42, true);

    const nameStart = ptr + 46;
    const extraStart = nameStart + nameLen;
    const nextPtr = extraStart + extraLen + commentLen;
    if (nextPtr > cdBytes.byteLength) break;

    const utf8Flag = (flags & 0x0800) !== 0;
    const isEncrypted = (flags & 0x0001) !== 0;
    const rawName = decodeZipString(cdBytes.subarray(nameStart, extraStart), utf8Flag);

    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
      const z64 = parseZip64ExtraField(
        cdBytes.subarray(extraStart, extraStart + extraLen),
        uncompSize === 0xffffffff,
        compSize === 0xffffffff,
        localOffset === 0xffffffff
      );
      if (z64.uncompressedSize !== undefined) uncompSize = z64.uncompressedSize;
      if (z64.compressedSize !== undefined) compSize = z64.compressedSize;
      if (z64.localHeaderOffset !== undefined) localOffset = z64.localHeaderOffset;
    }

    const isDirectory =
      rawName.endsWith('/') || rawName.endsWith('\\') || ((extAttrs & 0x10) !== 0 && uncompSize === 0);

    entries.push({
      index: idx,
      rawName,
      isDirectory,
      compressionMethod: method,
      crc32,
      compressedSize: compSize,
      uncompressedSize: uncompSize,
      localHeaderOffset: localOffset,
      isEncrypted,
    });

    idx += 1;
    ptr = nextPtr;
  }

  if (entries.length === 0 && expectedEntries > 0) {
    throw new Error('Failed to parse Central Directory records.');
  }
  return entries;
}

async function inflateRawBytes(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'undefined') {
    const ds = new DecompressionStream('deflate-raw');
    const copy = new Uint8Array(compressed.byteLength);
    copy.set(compressed);
    const stream = new Blob([copy]).stream().pipeThrough(ds);
    const ab = await new Response(stream).arrayBuffer();
    return new Uint8Array(ab);
  }
  throw new Error('Browser DecompressionStream API unavailable for deflate-raw');
}

/**
 * Extracts ONE single entry slice from a ZIP Blob (without loading the full archive).
 */
export async function extractSingleZipEntryBytes(
  zipBlob: Blob,
  entry: ZipCentralDirEntry
): Promise<Uint8Array> {
  if (entry.isEncrypted) {
    throw new Error('Encrypted/password-protected ZIP entry cannot be auto-extracted.');
  }
  if (entry.localHeaderOffset < 0 || entry.localHeaderOffset + 30 > zipBlob.size) {
    throw new Error('Local ZIP header offset out of bounds.');
  }

  const lfhBuf = await zipBlob
    .slice(entry.localHeaderOffset, entry.localHeaderOffset + 30)
    .arrayBuffer();
  const lfhView = new DataView(lfhBuf);
  if (lfhView.getUint32(0, true) !== LOCAL_FILE_HEADER_SIG) {
    throw new Error('Invalid ZIP local file header signature.');
  }
  const nameLen = lfhView.getUint16(26, true);
  const extraLen = lfhView.getUint16(28, true);
  const dataStart = entry.localHeaderOffset + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > zipBlob.size) {
    throw new Error('Compressed entry payload extends beyond ZIP file size.');
  }

  if (entry.compressedSize === 0 && entry.uncompressedSize === 0) {
    return new Uint8Array(0);
  }

  const payloadBuf = await zipBlob.slice(dataStart, dataEnd).arrayBuffer();
  const compressedBytes = new Uint8Array(payloadBuf);

  if (entry.compressionMethod === 0) {
    return compressedBytes;
  }
  if (entry.compressionMethod === 8) {
    try {
      return await inflateRawBytes(compressedBytes);
    } catch {
      // Never load a large (e.g. 95+ MB) archive completely into RAM via JSZip; limit fallback strictly <= 16 MB
      if (zipBlob.size <= 16 * 1024 * 1024) {
        const z = await JSZip.loadAsync(await zipBlob.arrayBuffer());
        const hit = z.file(entry.rawName);
        if (hit) return await hit.async('uint8array');
      }
      throw new Error('Deflate decompression failed for ZIP entry.');
    }
  }

  throw new Error(`Unsupported ZIP compression method (${entry.compressionMethod}).`);
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/**
 * Streams a 450–500+ MB ZIP (and any nested .ZIP archives inside it) in small internal batches.
 * Groups same-folder files cleanly (keeping .DBF + .FPT/.DBT pairs together in batch calls),
 * processes every entry, and never loads the entire ZIP archive into RAM at once.
 */
export async function streamZipArchiveInBatches(params: {
  zipBlob: Blob;
  zipDisplayPath: string;
  zipFolderPrefix: string;
  maxBatchFiles?: number;
  maxBatchBytes?: number;
  shouldExtractPayload: (entry: ZipCentralDirEntry, safeRelPath: string) => boolean;
  onBatch: (items: UnpackedZipItem[], meta: { batchIndex: number; totalBatches: number }) => Promise<void> | void;
  onProgress?: (progress: ZipBatchProgress) => void;
  nestedDepth?: number;
}): Promise<StreamingZipScanResult> {
  const maxBatchFiles = Math.max(1, params.maxBatchFiles ?? 24);
  const maxBatchBytes = Math.max(2 * 1024 * 1024, params.maxBatchBytes ?? 32 * 1024 * 1024);
  const nestedDepth = params.nestedDepth ?? 0;

  params.onProgress?.({
    phase: 'reading_directory',
    zipName: params.zipDisplayPath,
    batchIndex: 0,
    totalBatches: 1,
    entriesChecked: 0,
    totalEntries: 0,
  });

  let rawEntries: ZipCentralDirEntry[];
  try {
    rawEntries = await inspectZipCentralDirectory(params.zipBlob);
  } catch (err) {
    // Fallback to JSZip only for small (<= 16 MB) ZIPs so large archives never stall or OOM RAM
    if (params.zipBlob.size <= 16 * 1024 * 1024) {
      try {
        const ab = await params.zipBlob.arrayBuffer();
        const zip = await JSZip.loadAsync(ab);
        const jsEntries = Object.values(zip.files).filter((e) => !e.dir);
        const failedEntries: Array<{ path: string; reason: string }> = [];
        const items: UnpackedZipItem[] = [];
        let checked = 0;
        for (let i = 0; i < jsEntries.length; i += 1) {
          const je = jsEntries[i];
          const safeRel = sanitizeArchiveRelPath(je.name, params.zipDisplayPath, params.zipFolderPrefix);
          if (!safeRel) {
            failedEntries.push({ path: `${params.zipDisplayPath} -> ${je.name}`, reason: 'Blocked unsafe path inside ZIP' });
            checked += 1;
            continue;
          }
          const leafLower = (safeRel.split('/').pop() || '').toLowerCase();
          const dotIdx = leafLower.lastIndexOf('.');
          const ext = dotIdx > 0 ? leafLower.slice(dotIdx + 1) : '';
          const folder = safeRel.includes('/') ? safeRel.slice(0, safeRel.lastIndexOf('/')) : 'ROOT';
          const bytes = await je.async('uint8array');
          const pseudoDesc: ZipCentralDirEntry = {
            index: i,
            rawName: je.name,
            isDirectory: false,
            compressionMethod: 8,
            crc32: 0,
            compressedSize: 0,
            uncompressedSize: bytes.byteLength,
            localHeaderOffset: 0,
            isEncrypted: false,
          };
          const extractIt = params.shouldExtractPayload(pseudoDesc, safeRel);
          items.push({
            relativePath: safeRel,
            folder,
            leafLower,
            ext,
            sizeBytes: bytes.byteLength,
            compressedSizeBytes: 0,
            sourceZip: params.zipDisplayPath,
            isDataEntry: extractIt,
            ...(extractIt ? { bytes, file: makeVirtualSliceFile(safeRel, bytes) } : {}),
          });
          checked += 1;
          if (items.length >= maxBatchFiles || i === jsEntries.length - 1) {
            await params.onBatch(items.splice(0, items.length), { batchIndex: 1, totalBatches: 1 });
            await yieldToEventLoop();
          }
        }
        return {
          zipPath: params.zipDisplayPath,
          status: 'OK',
          totalEntriesDiscovered: jsEntries.length,
          entriesChecked: checked,
          batchesProcessed: 1,
          nestedZipsProcessed: 0,
          failedEntries,
        };
      } catch {
        // Return primary error below
      }
    }
    const msg = err instanceof Error ? err.message : 'Corrupt or unreadable ZIP archive.';
    return {
      zipPath: params.zipDisplayPath,
      status: 'CORRUPT_OR_UNREADABLE',
      totalEntriesDiscovered: 0,
      entriesChecked: 0,
      batchesProcessed: 0,
      nestedZipsProcessed: 0,
      failedEntries: [{ path: params.zipDisplayPath, reason: msg }],
      error: msg,
    };
  }

  const fileEntries = rawEntries.filter((e) => !e.isDirectory);
  // Sort entries by folder & stem so companion .DBF/.FPT/.DBT sit adjacent inside the same batch
  const sorted = [...fileEntries].sort((a, b) => a.rawName.localeCompare(b.rawName));

  // Partition into small internal batches by file count + byte budget
  const batches: ZipCentralDirEntry[][] = [];
  let curBatch: ZipCentralDirEntry[] = [];
  let curBytes = 0;

  for (const e of sorted) {
    const estBytes = Math.max(4096, e.uncompressedSize);
    if (
      curBatch.length > 0 &&
      (curBatch.length >= maxBatchFiles || curBytes + estBytes > maxBatchBytes)
    ) {
      batches.push(curBatch);
      curBatch = [];
      curBytes = 0;
    }
    curBatch.push(e);
    curBytes += estBytes;
  }
  if (curBatch.length > 0) batches.push(curBatch);

  let entriesChecked = 0;
  let nestedZipsProcessed = 0;
  const failedEntries: Array<{ path: string; reason: string }> = [];
  const totalBatches = Math.max(1, batches.length);

  for (let bIdx = 0; bIdx < batches.length; bIdx += 1) {
    const batch = batches[bIdx];
    const unpackedItems: UnpackedZipItem[] = [];

    for (const entry of batch) {
      const safeRel = sanitizeArchiveRelPath(
        entry.rawName,
        params.zipDisplayPath,
        params.zipFolderPrefix
      );
      if (!safeRel) {
        entriesChecked += 1;
        failedEntries.push({
          path: `${params.zipDisplayPath} -> ${entry.rawName}`,
          reason: 'Blocked unsafe path inside ZIP archive',
        });
        continue;
      }

      const leafLower = (safeRel.split('/').pop() || '').toLowerCase();
      const dotIdx = leafLower.lastIndexOf('.');
      const ext = dotIdx > 0 ? leafLower.slice(dotIdx + 1) : '';
      const folder = safeRel.includes('/') ? safeRel.slice(0, safeRel.lastIndexOf('/')) : 'ROOT';

      // Recursively inspect & unpack nested ZIP archives (up to depth 2)
      if (ext === 'zip' && nestedDepth < 2) {
        entriesChecked += 1;
        try {
          const nestedBytes = await extractSingleZipEntryBytes(params.zipBlob, entry);
          const nestedCopy = new Uint8Array(nestedBytes.byteLength);
          nestedCopy.set(nestedBytes);
          const nestedBlob = new Blob([nestedCopy.buffer], { type: 'application/zip' });
          const nestedRes = await streamZipArchiveInBatches({
            zipBlob: nestedBlob,
            zipDisplayPath: `${params.zipDisplayPath} -> ${safeRel}`,
            zipFolderPrefix: folder === 'ROOT' ? '' : folder,
            maxBatchFiles,
            maxBatchBytes,
            shouldExtractPayload: params.shouldExtractPayload,
            onBatch: params.onBatch,
            onProgress: params.onProgress,
            nestedDepth: nestedDepth + 1,
          });
          nestedZipsProcessed += 1 + nestedRes.nestedZipsProcessed;
          for (const fe of nestedRes.failedEntries) {
            failedEntries.push(fe);
          }
        } catch (err) {
          failedEntries.push({
            path: `${params.zipDisplayPath} -> ${safeRel}`,
            reason: err instanceof Error ? err.message : 'Failed to extract nested ZIP archive',
          });
        }
        continue;
      }

      const wantBytes = params.shouldExtractPayload(entry, safeRel);
      if (wantBytes) {
        try {
          const bytes = await extractSingleZipEntryBytes(params.zipBlob, entry);
          unpackedItems.push({
            relativePath: safeRel,
            folder,
            leafLower,
            ext,
            sizeBytes: bytes.byteLength,
            compressedSizeBytes: entry.compressedSize,
            sourceZip: params.zipDisplayPath,
            isDataEntry: true,
            bytes,
            file: makeVirtualSliceFile(safeRel, bytes),
          });
        } catch (err) {
          const reason = err instanceof Error ? err.message : 'Failed to decompress ZIP entry';
          failedEntries.push({
            path: `${params.zipDisplayPath} -> ${safeRel}`,
            reason,
          });
          unpackedItems.push({
            relativePath: safeRel,
            folder,
            leafLower,
            ext,
            sizeBytes: entry.uncompressedSize,
            compressedSizeBytes: entry.compressedSize,
            sourceZip: params.zipDisplayPath,
            isDataEntry: false,
            error: reason,
          });
        }
      } else {
        unpackedItems.push({
          relativePath: safeRel,
          folder,
          leafLower,
          ext,
          sizeBytes: entry.uncompressedSize,
          compressedSizeBytes: entry.compressedSize,
          sourceZip: params.zipDisplayPath,
          isDataEntry: false,
        });
      }

      entriesChecked += 1;
      params.onProgress?.({
        phase: 'extracting_batch',
        zipName: params.zipDisplayPath,
        batchIndex: bIdx + 1,
        totalBatches,
        entriesChecked,
        totalEntries: sorted.length,
        currentEntry: safeRel,
      });
    }

    if (unpackedItems.length > 0) {
      await params.onBatch(unpackedItems, { batchIndex: bIdx + 1, totalBatches });
    }
    await yieldToEventLoop();
  }

  params.onProgress?.({
    phase: 'finalizing',
    zipName: params.zipDisplayPath,
    batchIndex: totalBatches,
    totalBatches,
    entriesChecked,
    totalEntries: sorted.length,
  });

  return {
    zipPath: params.zipDisplayPath,
    status: failedEntries.some((f) => f.path === params.zipDisplayPath)
      ? 'CORRUPT_OR_UNREADABLE'
      : 'OK',
    totalEntriesDiscovered: sorted.length,
    entriesChecked,
    batchesProcessed: batches.length,
    nestedZipsProcessed,
    failedEntries,
  };
}
