import JSZip from 'jszip';
import {
  getFileExtLower,
  isScratchFoxProFileName,
  PreRejectedSourceEntry,
} from './foxproDbfImport';
import { isBlockedDangerousFileName, validateSafeUploadFile } from './gstinValidator';
import {
  makeVirtualSliceFile,
  sanitizeArchiveRelPath,
  streamZipArchiveInBatches,
} from './zipBatchReader';

export const FOXPRO_ARCHIVE_MAX_MB = 1536;
export const FOXPRO_SINGLE_FILE_MAX_MB = 512;

export const RECOGNIZED_FOXPRO_EXTENSIONS = [
  'dbf',
  'fpt',
  'dbt',
  'cdx',
  'idx',
  'mem',
  'dbc',
  'dct',
  'dcx',
  'bak',
  'prg',
  'fxp',
] as const;

const RECOGNIZED_FOXPRO_EXT_SET = new Set<string>(RECOGNIZED_FOXPRO_EXTENSIONS);

export function isRecognizedFoxProExtension(extOrPath: string): boolean {
  const cleaned = String(extOrPath || '').trim().toLowerCase().replace(/^\./, '');
  if (!cleaned) return false;
  if (RECOGNIZED_FOXPRO_EXT_SET.has(cleaned)) return true;
  const ext = getFileExtLower(cleaned);
  return RECOGNIZED_FOXPRO_EXT_SET.has(ext);
}

export type UploadFileCategory =
  | 'SUPPORTED_DBF'
  | 'SUPPORTED_FPT'
  | 'SUPPORTED_DBT'
  | 'SUPPORTED_INDEX'
  | 'SUPPORTED_CONTAINER'
  | 'SUPPORTED_MEMORY'
  | 'SUPPORTED_BACKUP'
  | 'SUPPORTED_PROGRAM'
  | 'SUPPORTED_ZIP'
  | 'SUPPORTED_SPREADSHEET'
  | 'UNSUPPORTED_FORMAT'
  | 'BLOCKED_UNSAFE'
  | 'OVERSIZED'
  | 'FOXPRO_PROGRAM_OR_INDEX'
  | 'SCRATCH_OR_TEMP'
  | 'OS_METADATA';

export interface ClassifiedUploadEntry {
  key: string;
  file: File;
  fileName: string;
  relativePath: string;
  folder: string;
  folderSlot: '0001' | '0002' | 'OTHER';
  ext: string;
  sizeBytes: number;
  supported: boolean;
  category: UploadFileCategory;
  reason: string;
  preRejectedEntry?: PreRejectedSourceEntry;
}

export interface UploadBatchClassificationSummary {
  totalSelected: number;
  supportedCount: number;
  unsupportedOrSkippedCount: number;
  dbfCount: number;
  fptCount: number;
  dbtCount: number;
  indexCount: number;
  containerCount: number;
  memoryCount: number;
  backupCount: number;
  programCount: number;
  zipCount: number;
  spreadsheetCount: number;
  unsupportedFormatCount: number;
  blockedUnsafeCount: number;
  oversizedCount: number;
  programOrIndexCount: number;
  scratchCount: number;
  osMetadataCount: number;
  folder0001Count: number;
  folder0002Count: number;
  supportedFiles: File[];
  preRejectedEntries: PreRejectedSourceEntry[];
  unsupportedAndSkipped: ClassifiedUploadEntry[];
  allEntries: ClassifiedUploadEntry[];
}

export function detectFolderSlotFromPath(relPath: string): '0001' | '0002' | 'OTHER' {
  const norm = relPath.replace(/\\/g, '/').trim();
  const segments = norm.split('/').filter(Boolean);
  // Inspect folder segments from innermost to outermost (exclude leaf filename)
  const dirSegments = segments.length > 1 ? segments.slice(0, -1) : [];
  for (let i = dirSegments.length - 1; i >= 0; i -= 1) {
    const seg = dirSegments[i].trim().toLowerCase();
    if (seg === '0001' || /(^|[^0-9])0001($|[^0-9])/.test(seg)) return '0001';
    if (seg === '0002' || /(^|[^0-9])0002($|[^0-9])/.test(seg)) return '0002';
  }
  return 'OTHER';
}

export function withRelativePathOnFile(file: File, relPath: string): File {
  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const currentRel = ((file as File & { webkitRelativePath?: string }).webkitRelativePath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  if (currentRel === cleanRel) return file;

  try {
    Object.defineProperty(file, 'webkitRelativePath', {
      value: cleanRel,
      configurable: true,
    });
    const after = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
    if (after === cleanRel) return file;
  } catch {
    // Fallback wrapper below
  }

  return {
    name: file.name,
    size: file.size,
    type: file.type,
    lastModified: file.lastModified,
    webkitRelativePath: cleanRel,
    arrayBuffer: () => file.arrayBuffer(),
    text: () => file.text(),
    slice: (start?: number, end?: number, contentType?: string) => file.slice(start, end, contentType),
    stream: () => file.stream(),
  } as unknown as File;
}

function isOsMetadataFilePath(relPath: string, leafLower: string): boolean {
  const segments = relPath.replace(/\\/g, '/').split('/').filter(Boolean);
  if (segments.some((seg) => seg.toUpperCase() === '__MACOSX')) return true;
  if (
    leafLower.startsWith('._') ||
    leafLower === '.ds_store' ||
    leafLower === 'thumbs.db' ||
    leafLower === 'desktop.ini'
  ) {
    return true;
  }
  return false;
}

export function classifySingleUploadFile(
  rawFile: File,
  folderSlotHint: '0001' | '0002' | 'AUTO' = 'AUTO',
  isFolderModeHint = false
): ClassifiedUploadEntry {
  const rawRel = ((rawFile as File & { webkitRelativePath?: string }).webkitRelativePath || rawFile.name || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');

  let effectiveRel = rawRel || rawFile.name || 'unknown';
  if (folderSlotHint === '0001' || folderSlotHint === '0002') {
    const existingSlot = detectFolderSlotFromPath(effectiveRel);
    if (existingSlot !== folderSlotHint) {
      effectiveRel = effectiveRel.includes('/')
        ? `${folderSlotHint}/${effectiveRel}`
        : `${folderSlotHint}/${rawFile.name}`;
    }
  }

  const fileWithPath = effectiveRel !== rawRel ? withRelativePathOnFile(rawFile, effectiveRel) : rawFile;
  const folder = effectiveRel.includes('/') ? effectiveRel.slice(0, effectiveRel.lastIndexOf('/')) : 'ROOT';
  const leaf = (effectiveRel.split('/').pop() || rawFile.name || '').trim();
  const leafLower = leaf.toLowerCase();
  const ext = getFileExtLower(leafLower);
  const extLabel = ext ? `.${ext}` : '(no ext)';
  const isFolderSelection =
    isFolderModeHint || folderSlotHint === '0001' || folderSlotHint === '0002' || effectiveRel.includes('/');
  const detectedSlot = detectFolderSlotFromPath(effectiveRel);
  const folderSlot: '0001' | '0002' | 'OTHER' =
    folderSlotHint === '0001' || folderSlotHint === '0002' ? folderSlotHint : detectedSlot;
  const key = `${effectiveRel.toLowerCase()}::${rawFile.size}`;

  if (isOsMetadataFilePath(effectiveRel, leafLower)) {
    return {
      key,
      file: fileWithPath,
      fileName: leaf,
      relativePath: effectiveRel,
      folder,
      folderSlot,
      ext: extLabel,
      sizeBytes: rawFile.size || 0,
      supported: false,
      category: 'OS_METADATA',
      reason: 'OS metadata / Finder / Windows thumbnail file (ignored cleanly).',
      preRejectedEntry: {
        path: effectiveRel,
        folder,
        sizeBytes: rawFile.size || 0,
        reason: 'OS metadata / Finder / Windows thumbnail file',
        category: 'os_metadata',
      },
    };
  }

  if (isBlockedDangerousFileName(leaf)) {
    const chk = validateSafeUploadFile(fileWithPath, 'foxpro_batch', FOXPRO_SINGLE_FILE_MAX_MB);
    const reason =
      chk.reason || `Blocked executable/script file "${leaf}" — rejected by upload safety policy.`;
    return {
      key,
      file: fileWithPath,
      fileName: leaf,
      relativePath: effectiveRel,
      folder,
      folderSlot,
      ext: extLabel,
      sizeBytes: rawFile.size || 0,
      supported: false,
      category: 'BLOCKED_UNSAFE',
      reason,
      preRejectedEntry: {
        path: effectiveRel,
        folder,
        sizeBytes: rawFile.size || 0,
        reason,
        category: 'blocked_or_unsupported',
      },
    };
  }

  const isRecognizedFoxProExt = RECOGNIZED_FOXPRO_EXT_SET.has(ext);
  const isRecognizedArchiveOrSheet = ['zip', 'xlsx', 'xls', 'csv'].includes(ext);

  if (!isRecognizedFoxProExt && !isRecognizedArchiveOrSheet) {
    if (isScratchFoxProFileName(leafLower)) {
      return {
        key,
        file: fileWithPath,
        fileName: leaf,
        relativePath: effectiveRel,
        folder,
        folderSlot,
        ext: extLabel,
        sizeBytes: rawFile.size || 0,
        supported: false,
        category: 'SCRATCH_OR_TEMP',
        reason: `Temporary / scratch file (${extLabel}) ignored cleanly.`,
        preRejectedEntry: {
          path: effectiveRel,
          folder,
          sizeBytes: rawFile.size || 0,
          reason: `Temporary / scratch file (${extLabel})`,
          category: 'scratch_temp',
        },
      };
    }

    const unsupportedReason = `Unsupported file "${leaf}" (${extLabel}) ignored cleanly. Recognized FoxPro formats: .DBF, .FPT, .DBT, .CDX, .IDX, .MEM, .DBC, .DCT, .DCX, .BAK, .PRG, .FXP, .ZIP.`;
    return {
      key,
      file: fileWithPath,
      fileName: leaf,
      relativePath: effectiveRel,
      folder,
      folderSlot,
      ext: extLabel,
      sizeBytes: rawFile.size || 0,
      supported: false,
      category: 'UNSUPPORTED_FORMAT',
      reason: unsupportedReason,
      preRejectedEntry: {
        path: effectiveRel,
        folder,
        sizeBytes: rawFile.size || 0,
        reason: unsupportedReason,
        category: 'os_metadata',
      },
    };
  }

  // Note: ignore temporary/prefix scratch rules ONLY for recognized extensions unless file is a ~$ lock file
  if (leafLower.startsWith('~$') || leafLower.endsWith('~')) {
    return {
      key,
      file: fileWithPath,
      fileName: leaf,
      relativePath: effectiveRel,
      folder,
      folderSlot,
      ext: extLabel,
      sizeBytes: rawFile.size || 0,
      supported: false,
      category: 'SCRATCH_OR_TEMP',
      reason: `Lock / temp file "${leaf}" ignored cleanly.`,
      preRejectedEntry: {
        path: effectiveRel,
        folder,
        sizeBytes: rawFile.size || 0,
        reason: `Lock / temp file "${leaf}"`,
        category: 'scratch_temp',
      },
    };
  }

  const maxLimitMb = ext === 'zip' ? FOXPRO_ARCHIVE_MAX_MB : FOXPRO_SINGLE_FILE_MAX_MB;
  const safetyCheck = validateSafeUploadFile(fileWithPath, 'foxpro_batch', maxLimitMb);
  if (!safetyCheck.valid) {
    const isOversized = Boolean(safetyCheck.reason && safetyCheck.reason.includes('safety limit'));
    const reason =
      safetyCheck.reason ||
      `Unsupported file "${leaf}" (${extLabel}).`;
    return {
      key,
      file: fileWithPath,
      fileName: leaf,
      relativePath: effectiveRel,
      folder,
      folderSlot,
      ext: extLabel,
      sizeBytes: rawFile.size || 0,
      supported: false,
      category: isOversized ? 'OVERSIZED' : 'UNSUPPORTED_FORMAT',
      reason,
      preRejectedEntry: {
        path: effectiveRel,
        folder,
        sizeBytes: rawFile.size || 0,
        reason,
        category: isOversized ? 'unreadable' : 'blocked_or_unsupported',
      },
    };
  }

  const category: UploadFileCategory =
    ext === 'dbf'
      ? 'SUPPORTED_DBF'
      : ext === 'fpt'
      ? 'SUPPORTED_FPT'
      : ext === 'dbt'
      ? 'SUPPORTED_DBT'
      : ext === 'cdx' || ext === 'idx'
      ? 'SUPPORTED_INDEX'
      : ext === 'dbc' || ext === 'dct' || ext === 'dcx'
      ? 'SUPPORTED_CONTAINER'
      : ext === 'mem'
      ? 'SUPPORTED_MEMORY'
      : ext === 'bak'
      ? 'SUPPORTED_BACKUP'
      : ext === 'prg' || ext === 'fxp'
      ? 'SUPPORTED_PROGRAM'
      : ext === 'zip'
      ? 'SUPPORTED_ZIP'
      : 'SUPPORTED_SPREADSHEET';

  return {
    key,
    file: fileWithPath,
    fileName: leaf,
    relativePath: effectiveRel,
    folder,
    folderSlot,
    ext: extLabel,
    sizeBytes: rawFile.size || 0,
    supported: true,
    category,
    reason:
      category === 'SUPPORTED_ZIP'
        ? 'ZIP archive ready for client-side JSZip extraction'
        : `Recognized FoxPro ${extLabel.toUpperCase()} file (${
            isFolderSelection ? `slot ${folderSlot}` : folderSlot
          }) ready for read-only scan`,
  };
}

export function classifyAndMergeFoxProUploads(params: {
  incomingFiles: File[];
  existingEntries?: ClassifiedUploadEntry[];
  folderSlotHint?: '0001' | '0002' | 'AUTO';
  isFolderModeHint?: boolean;
  replaceExisting?: boolean;
}): UploadBatchClassificationSummary {
  const map = new Map<string, ClassifiedUploadEntry>();
  if (!params.replaceExisting && params.existingEntries) {
    for (const prev of params.existingEntries) {
      map.set(prev.relativePath.toLowerCase(), prev);
    }
  }
  for (const f of params.incomingFiles) {
    const entry = classifySingleUploadFile(
      f,
      params.folderSlotHint || 'AUTO',
      Boolean(params.isFolderModeHint)
    );
    map.set(entry.relativePath.toLowerCase(), entry);
  }

  const allEntries = Array.from(map.values()).sort((a, b) =>
    a.relativePath.localeCompare(b.relativePath)
  );
  const supportedFiles: File[] = [];
  const preRejectedEntries: PreRejectedSourceEntry[] = [];
  const unsupportedAndSkipped: ClassifiedUploadEntry[] = [];

  let dbfCount = 0;
  let fptCount = 0;
  let dbtCount = 0;
  let indexCount = 0;
  let containerCount = 0;
  let memoryCount = 0;
  let backupCount = 0;
  let programCount = 0;
  let zipCount = 0;
  let spreadsheetCount = 0;
  let unsupportedFormatCount = 0;
  let blockedUnsafeCount = 0;
  let oversizedCount = 0;
  let programOrIndexCount = 0;
  let scratchCount = 0;
  let osMetadataCount = 0;
  let folder0001Count = 0;
  let folder0002Count = 0;

  for (const item of allEntries) {
    if (item.supported) {
      if (item.folderSlot === '0001') folder0001Count += 1;
      else if (item.folderSlot === '0002') folder0002Count += 1;

      supportedFiles.push(item.file);
      if (item.category === 'SUPPORTED_DBF') dbfCount += 1;
      else if (item.category === 'SUPPORTED_FPT') fptCount += 1;
      else if (item.category === 'SUPPORTED_DBT') dbtCount += 1;
      else if (item.category === 'SUPPORTED_INDEX') indexCount += 1;
      else if (item.category === 'SUPPORTED_CONTAINER') containerCount += 1;
      else if (item.category === 'SUPPORTED_MEMORY') memoryCount += 1;
      else if (item.category === 'SUPPORTED_BACKUP') backupCount += 1;
      else if (item.category === 'SUPPORTED_PROGRAM') programCount += 1;
      else if (item.category === 'SUPPORTED_ZIP') zipCount += 1;
      else if (item.category === 'SUPPORTED_SPREADSHEET') spreadsheetCount += 1;
    } else {
      unsupportedAndSkipped.push(item);
      if (item.preRejectedEntry) {
        preRejectedEntries.push(item.preRejectedEntry);
      }
      if (item.category === 'UNSUPPORTED_FORMAT') unsupportedFormatCount += 1;
      else if (item.category === 'BLOCKED_UNSAFE') blockedUnsafeCount += 1;
      else if (item.category === 'OVERSIZED') oversizedCount += 1;
      else if (item.category === 'FOXPRO_PROGRAM_OR_INDEX') programOrIndexCount += 1;
      else if (item.category === 'SCRATCH_OR_TEMP') scratchCount += 1;
      else if (item.category === 'OS_METADATA') osMetadataCount += 1;
    }
  }

  return {
    totalSelected: allEntries.length,
    supportedCount: supportedFiles.length,
    unsupportedOrSkippedCount: unsupportedAndSkipped.length,
    dbfCount,
    fptCount,
    dbtCount,
    indexCount,
    containerCount,
    memoryCount,
    backupCount,
    programCount,
    zipCount,
    spreadsheetCount,
    unsupportedFormatCount,
    blockedUnsafeCount,
    oversizedCount,
    programOrIndexCount,
    scratchCount,
    osMetadataCount,
    folder0001Count,
    folder0002Count,
    supportedFiles,
    preRejectedEntries,
    unsupportedAndSkipped,
    allEntries,
  };
}

export interface FolderScanTraversalProgress {
  scannedFiles: number;
  scannedBytes: number;
  currentPath: string;
}

export async function readDropDataTransferToFiles(
  dataTransfer: DataTransfer,
  onProgress?: (progress: FolderScanTraversalProgress) => void
): Promise<{
  files: File[];
  hasDirectory: boolean;
}> {
  const out: File[] = [];
  let hasDirectory = false;
  let scannedBytes = 0;

  const items = Array.from(dataTransfer.items || []);
  const entries = items
    .map((item) => {
      const fn = (item as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null })
        .webkitGetAsEntry;
      return typeof fn === 'function' ? fn.call(item) : null;
    })
    .filter((e): e is FileSystemEntry => Boolean(e));

  if (entries.length === 0) {
    return {
      files: Array.from(dataTransfer.files || []),
      hasDirectory: false,
    };
  }

  const walkEntry = async (entry: FileSystemEntry, parentPath: string): Promise<void> => {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      const file = await new Promise<File>((resolve, reject) => {
        fileEntry.file(resolve, reject);
      });
      const rel = parentPath ? `${parentPath}/${file.name}` : file.name;
      out.push(withRelativePathOnFile(file, rel));
      scannedBytes += file.size || 0;
      if (onProgress && (out.length === 1 || out.length % 15 === 0)) {
        onProgress({ scannedFiles: out.length, scannedBytes, currentPath: rel });
        await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      }
    } else if (entry.isDirectory) {
      hasDirectory = true;
      const dirEntry = entry as FileSystemDirectoryEntry;
      const reader = dirEntry.createReader();
      const nextParent = parentPath ? `${parentPath}/${dirEntry.name}` : dirEntry.name;
      // DirectoryReader returns batches of up to 100 entries; loop until empty
      while (true) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => {
          reader.readEntries(resolve, reject);
        });
        if (!batch || batch.length === 0) break;
        for (const child of batch) {
          await walkEntry(child, nextParent);
        }
      }
    }
  };

  for (const entry of entries) {
    await walkEntry(entry, '');
  }

  if (onProgress && out.length > 0) {
    onProgress({
      scannedFiles: out.length,
      scannedBytes,
      currentPath: (out[out.length - 1] as File & { webkitRelativePath?: string }).webkitRelativePath || out[out.length - 1].name,
    });
  }

  return { files: out, hasDirectory };
}

export interface DirectoryHandleLike {
  kind: 'file' | 'directory';
  name: string;
  getFile?: () => Promise<File>;
  values?: () => AsyncIterable<DirectoryHandleLike>;
}

export async function collectDirectoryHandleFiles(
  rootHandle: DirectoryHandleLike,
  rootPrefix: string,
  onProgress?: (progress: FolderScanTraversalProgress) => void
): Promise<File[]> {
  const collected: File[] = [];
  let scannedBytes = 0;

  const walkHandle = async (handle: DirectoryHandleLike, prefix: string): Promise<void> => {
    if (!handle.values) return;
    for await (const entry of handle.values()) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.kind === 'file' && entry.getFile) {
        const file = await entry.getFile();
        collected.push(withRelativePathOnFile(file, rel));
        scannedBytes += file.size || 0;
        if (onProgress && (collected.length === 1 || collected.length % 15 === 0)) {
          onProgress({ scannedFiles: collected.length, scannedBytes, currentPath: rel });
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        }
      } else if (entry.kind === 'directory') {
        await walkHandle(entry, rel);
      }
    }
  };

  await walkHandle(rootHandle, rootPrefix);
  if (onProgress && collected.length > 0) {
    onProgress({
      scannedFiles: collected.length,
      scannedBytes,
      currentPath:
        (collected[collected.length - 1] as File & { webkitRelativePath?: string }).webkitRelativePath ||
        collected[collected.length - 1].name,
    });
  }
  return collected;
}

export function buildUnsupportedFilesCsv(entries: ClassifiedUploadEntry[]): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const lines = ['RelativePath,FileName,FolderSlot,Extension,SizeBytes,Category,Reason'];
  for (const e of entries) {
    lines.push(
      [
        e.relativePath,
        e.fileName,
        e.folderSlot,
        e.ext,
        e.sizeBytes,
        e.category,
        e.reason,
      ]
        .map(esc)
        .join(',')
    );
  }
  return lines.join('\r\n');
}

// ============================================================================
// Streaming FIPS 180-4 SHA-256 + Resumable 8 MB Raw Folder Upload Engine
// Preserves original filenames, folder hierarchy & source bytes without ZIP
// ============================================================================

export const FOXPRO_RAW_CHUNK_BYTES = 8 * 1024 * 1024; // 8 MB
export const FOXPRO_MAX_CHUNK_RETRIES = 3;
export const FOXPRO_FOLDER_RESUME_STORAGE_KEY = 'drc_foxpro_folder_upload_resume_v1';

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export class StreamingSha256 {
  private state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  private buffer = new Uint8Array(64);
  private bufferLen = 0;
  private totalBytes = 0;
  private w = new Uint32Array(64);

  update(data: Uint8Array): this {
    let offset = 0;
    this.totalBytes += data.byteLength;

    if (this.bufferLen > 0) {
      const need = 64 - this.bufferLen;
      if (data.byteLength < need) {
        this.buffer.set(data, this.bufferLen);
        this.bufferLen += data.byteLength;
        return this;
      }
      this.buffer.set(data.subarray(0, need), this.bufferLen);
      this.compressBlock(this.buffer, 0);
      this.bufferLen = 0;
      offset = need;
    }

    while (offset + 64 <= data.byteLength) {
      this.compressBlock(data, offset);
      offset += 64;
    }

    if (offset < data.byteLength) {
      const rem = data.subarray(offset);
      this.buffer.set(rem, 0);
      this.bufferLen = rem.byteLength;
    }
    return this;
  }

  private compressBlock(block: Uint8Array, off: number): void {
    const w = this.w;
    for (let i = 0; i < 16; i += 1) {
      const j = off + i * 4;
      w[i] =
        ((block[j] << 24) |
          (block[j + 1] << 16) |
          (block[j + 2] << 8) |
          block[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, h] = this.state;
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    this.state[0] = (this.state[0] + a) >>> 0;
    this.state[1] = (this.state[1] + b) >>> 0;
    this.state[2] = (this.state[2] + c) >>> 0;
    this.state[3] = (this.state[3] + d) >>> 0;
    this.state[4] = (this.state[4] + e) >>> 0;
    this.state[5] = (this.state[5] + f) >>> 0;
    this.state[6] = (this.state[6] + g) >>> 0;
    this.state[7] = (this.state[7] + h) >>> 0;
  }

  digestHex(): string {
    const bitLenHi = Math.floor((this.totalBytes * 8) / 0x100000000) >>> 0;
    const bitLenLo = ((this.totalBytes * 8) >>> 0);
    const padLen = this.bufferLen < 56 ? 56 - this.bufferLen : 120 - this.bufferLen;
    const pad = new Uint8Array(padLen + 8);
    pad[0] = 0x80;
    pad[padLen] = (bitLenHi >>> 24) & 0xff;
    pad[padLen + 1] = (bitLenHi >>> 16) & 0xff;
    pad[padLen + 2] = (bitLenHi >>> 8) & 0xff;
    pad[padLen + 3] = bitLenHi & 0xff;
    pad[padLen + 4] = (bitLenLo >>> 24) & 0xff;
    pad[padLen + 5] = (bitLenLo >>> 16) & 0xff;
    pad[padLen + 6] = (bitLenLo >>> 8) & 0xff;
    pad[padLen + 7] = bitLenLo & 0xff;

    let pos = 0;
    while (pos < pad.byteLength) {
      const take = Math.min(64 - this.bufferLen, pad.byteLength - pos);
      this.buffer.set(pad.subarray(pos, pos + take), this.bufferLen);
      this.bufferLen += take;
      pos += take;
      if (this.bufferLen === 64) {
        this.compressBlock(this.buffer, 0);
        this.bufferLen = 0;
      }
    }

    let hex = '';
    for (let i = 0; i < 8; i += 1) {
      hex += (this.state[i] >>> 0).toString(16).padStart(8, '0');
    }
    return hex;
  }
}

export async function computeBytesSha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    try {
      const digest = await globalThis.crypto.subtle.digest(
        'SHA-256',
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      );
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      // Fall through to pure TS SHA-256
    }
  }
  return new StreamingSha256().update(bytes).digestHex();
}

export async function computeFileSha256Streaming(
  file: File,
  chunkBytes = FOXPRO_RAW_CHUNK_BYTES,
  waitWhilePaused?: () => Promise<void>,
  signal?: AbortSignal
): Promise<string> {
  const hasher = new StreamingSha256();
  let offset = 0;
  const total = file.size || 0;
  while (offset < total) {
    if (signal?.aborted) {
      throw new DOMException('Upload cancelled by user', 'AbortError');
    }
    if (waitWhilePaused) {
      await waitWhilePaused();
    }
    const end = Math.min(total, offset + chunkBytes);
    const slice = await file.slice(offset, end).arrayBuffer();
    hasher.update(new Uint8Array(slice));
    offset = end;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
  return hasher.digestHex();
}

export interface FolderUploadProgressState {
  phase: 'scanning_folder' | 'hashing' | 'uploading' | 'paused' | 'verifying' | 'complete' | 'cancelled' | 'error';
  sessionId?: string;
  rootFolderName: string;
  totalFiles: number;
  filesUploaded: number;
  totalBytes: number;
  uploadedBytes: number;
  percent: number;
  currentFilePath: string;
  currentChunkIndex: number;
  totalChunksInFile: number;
  retryAttempt: number;
  maxRetries: number;
  detailText: string;
}

export interface FolderUploadFinalizeResult {
  ok: boolean;
  complete: boolean;
  sessionId: string;
  rootFolderName: string;
  totalDeclaredFiles: number;
  verifiedFilesCount: number;
  totalDeclaredBytes: number;
  totalVerifiedBytes: number;
  missingFiles: Array<{ relativePath: string; expectedBytes: number; reason: string }>;
  incompleteFiles: Array<{
    relativePath: string;
    expectedBytes: number;
    actualBytes: number;
    reason: string;
  }>;
  shaMismatchFiles: Array<{
    relativePath: string;
    expectedSha256: string;
    actualSha256: string;
  }>;
  duplicateRelativePaths: Array<{
    relativePath: string;
    duplicateOf: string;
    sizeBytes: number;
  }>;
  contentDuplicates: Array<{ sha256: string; paths: string[] }>;
  memoPairingIssues: Array<{ kind: string; filePath: string; detail: string }>;
  protectedMemoPairs: Array<{ dbfPath: string; memoPath: string; memoKind: 'fpt' | 'dbt' }>;
  entries: Array<{ relativePath: string; sizeBytes: number; ext: string; sha256: string }>;
}

export interface SavedFolderUploadResumeState {
  sessionId: string;
  rootFolderName: string;
  totalFiles: number;
  totalBytes: number;
  uploadedBytes: number;
  verifiedFiles: number;
  updatedAt: number;
}

export function loadSavedFolderUploadResumeState(): SavedFolderUploadResumeState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(FOXPRO_FOLDER_RESUME_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedFolderUploadResumeState;
    if (!parsed?.sessionId || !parsed?.totalFiles) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveFolderUploadResumeState(state: SavedFolderUploadResumeState | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!state) {
      window.localStorage.removeItem(FOXPRO_FOLDER_RESUME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(FOXPRO_FOLDER_RESUME_STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // Non-fatal storage quota error
  }
}

export class FolderUploadControlHandle {
  private paused = false;
  private cancelled = false;
  private activeAbortController: AbortController | null = null;
  private resumeWaiters: Array<() => void> = [];
  private onPauseChange?: (isPaused: boolean) => void;

  constructor(onPauseChange?: (isPaused: boolean) => void) {
    this.onPauseChange = onPauseChange;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  get isCancelled(): boolean {
    return this.cancelled;
  }

  createRequestSignal(): AbortSignal {
    this.activeAbortController = new AbortController();
    if (this.cancelled) {
      this.activeAbortController.abort('cancelled');
    }
    return this.activeAbortController.signal;
  }

  pause(): void {
    if (this.cancelled || this.paused) return;
    this.paused = true;
    this.onPauseChange?.(true);
  }

  resume(): void {
    if (this.cancelled || !this.paused) return;
    this.paused = false;
    const waiters = this.resumeWaiters.splice(0, this.resumeWaiters.length);
    for (const wake of waiters) wake();
    this.onPauseChange?.(false);
  }

  cancel(): void {
    this.cancelled = true;
    this.paused = false;
    if (this.activeAbortController) {
      this.activeAbortController.abort('cancelled');
    }
    const waiters = this.resumeWaiters.splice(0, this.resumeWaiters.length);
    for (const wake of waiters) wake();
  }

  async waitIfPausedOrThrowIfCancelled(): Promise<void> {
    if (this.cancelled) {
      throw new DOMException('Upload cancelled by user', 'AbortError');
    }
    if (!this.paused) return;
    await new Promise<void>((resolve) => {
      this.resumeWaiters.push(resolve);
    });
    if (this.cancelled) {
      throw new DOMException('Upload cancelled by user', 'AbortError');
    }
  }
}

export function extractRawFolderUploadCandidates(params: {
  files: File[];
  folderSlotHint?: '0001' | '0002' | 'AUTO';
}): {
  uploadableFiles: Array<{ file: File; relativePath: string }>;
  blockedOrSkipped: ClassifiedUploadEntry[];
  duplicateRelativePaths: Array<{ relativePath: string; duplicateOf: string; sizeBytes: number }>;
} {
  const uploadableFiles: Array<{ file: File; relativePath: string }> = [];
  const blockedOrSkipped: ClassifiedUploadEntry[] = [];
  const duplicateRelativePaths: Array<{ relativePath: string; duplicateOf: string; sizeBytes: number }> = [];
  const seenLowerRel = new Map<string, string>();

  for (const rawFile of params.files) {
    const classified = classifySingleUploadFile(rawFile, params.folderSlotHint || 'AUTO', true);
    if (
      classified.category === 'OS_METADATA' ||
      classified.category === 'BLOCKED_UNSAFE' ||
      classified.category === 'OVERSIZED'
    ) {
      blockedOrSkipped.push(classified);
      continue;
    }

    const lowerRel = classified.relativePath.toLowerCase();
    const firstSeen = seenLowerRel.get(lowerRel);
    if (firstSeen) {
      duplicateRelativePaths.push({
        relativePath: classified.relativePath,
        duplicateOf: firstSeen,
        sizeBytes: classified.sizeBytes,
      });
      continue;
    }
    seenLowerRel.set(lowerRel, classified.relativePath);
    uploadableFiles.push({ file: classified.file, relativePath: classified.relativePath });
  }

  return { uploadableFiles, blockedOrSkipped, duplicateRelativePaths };
}

export async function uploadRawFolderInChunks(params: {
  uploadableFiles: Array<{ file: File; relativePath: string }>;
  rootFolderName: string;
  resumeSessionId?: string;
  getAuthHeaders: (extra?: Record<string, string>) => Record<string, string>;
  controller: FolderUploadControlHandle;
  chunkBytes?: number;
  maxRetries?: number;
  onProgress: (progress: FolderUploadProgressState) => void;
}): Promise<{
  sessionId: string;
  finalizeResult: FolderUploadFinalizeResult;
}> {
  const chunkBytes = Math.min(FOXPRO_RAW_CHUNK_BYTES, params.chunkBytes || FOXPRO_RAW_CHUNK_BYTES);
  const maxRetries = params.maxRetries ?? FOXPRO_MAX_CHUNK_RETRIES;
  const totalFiles = params.uploadableFiles.length;
  const totalBytes = params.uploadableFiles.reduce((sum, item) => sum + (item.file.size || 0), 0);

  if (totalFiles === 0) {
    throw new Error('No safe uploadable files found in the selected folder.');
  }

  params.onProgress({
    phase: 'scanning_folder',
    sessionId: params.resumeSessionId,
    rootFolderName: params.rootFolderName,
    totalFiles,
    filesUploaded: 0,
    totalBytes,
    uploadedBytes: 0,
    percent: 0,
    currentFilePath: params.uploadableFiles[0]?.relativePath || '',
    currentChunkIndex: 0,
    totalChunksInFile: 1,
    retryAttempt: 0,
    maxRetries,
    detailText: `Initializing raw folder staging (${totalFiles} files, ${(totalBytes / (1024 * 1024)).toFixed(2)} MB)...`,
  });

  const initResp = await fetch('/api/foxpro/folder-init', {
    method: 'POST',
    credentials: 'same-origin',
    headers: params.getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      sessionId: params.resumeSessionId || undefined,
      rootFolderName: params.rootFolderName,
      files: params.uploadableFiles.map((entry) => ({
        relativePath: entry.relativePath,
        sizeBytes: entry.file.size || 0,
        lastModified: entry.file.lastModified || 0,
      })),
    }),
  });
  const initJson = (await initResp.json()) as {
    ok?: boolean;
    sessionId?: string;
    resumed?: boolean;
    uploadedBytes?: number;
    verifiedFiles?: number;
    files?: Array<{
      relativePath: string;
      sizeBytes: number;
      receivedBytes: number;
      verifiedSha256: boolean;
      status: string;
    }>;
    error?: string;
  };
  if (!initResp.ok || !initJson.ok || !initJson.sessionId || !initJson.files) {
    throw new Error(initJson.error || 'Failed to initialize server folder staging session.');
  }

  const sessionId = initJson.sessionId;
  const serverStatusByLowerRel = new Map<
    string,
    { receivedBytes: number; verifiedSha256: boolean; status: string }
  >();
  for (const sf of initJson.files) {
    serverStatusByLowerRel.set(sf.relativePath.toLowerCase(), {
      receivedBytes: sf.receivedBytes || 0,
      verifiedSha256: Boolean(sf.verifiedSha256),
      status: sf.status,
    });
  }

  let completedFiles = 0;
  let globalUploadedBytes = 0;
  for (const entry of params.uploadableFiles) {
    const st = serverStatusByLowerRel.get(entry.relativePath.toLowerCase());
    if (st?.verifiedSha256) {
      completedFiles += 1;
      globalUploadedBytes += entry.file.size || 0;
    } else if (st?.receivedBytes) {
      globalUploadedBytes += Math.min(entry.file.size || 0, st.receivedBytes);
    }
  }

  const persistResumeSnapshot = (filesDone: number, bytesDone: number) => {
    saveFolderUploadResumeState({
      sessionId,
      rootFolderName: params.rootFolderName,
      totalFiles,
      totalBytes,
      uploadedBytes: bytesDone,
      verifiedFiles: filesDone,
      updatedAt: Date.now(),
    });
  };
  persistResumeSnapshot(completedFiles, globalUploadedBytes);

  for (const entry of params.uploadableFiles) {
    await params.controller.waitIfPausedOrThrowIfCancelled();

    const file = entry.file;
    const relPath = entry.relativePath;
    const fileSize = file.size || 0;
    const serverState = serverStatusByLowerRel.get(relPath.toLowerCase());
    if (serverState?.verifiedSha256) {
      continue;
    }

    const totalChunks = Math.max(1, Math.ceil(fileSize / chunkBytes));
    let offset = Math.min(fileSize, serverState?.receivedBytes || 0);

    // Stream full-file SHA-256 in 8 MB slices before finishing so server enforces SHA-256 on final byte
    params.onProgress({
      phase: params.controller.isPaused ? 'paused' : 'hashing',
      sessionId,
      rootFolderName: params.rootFolderName,
      totalFiles,
      filesUploaded: completedFiles,
      totalBytes,
      uploadedBytes: globalUploadedBytes,
      percent: totalBytes > 0 ? Math.min(98, Math.round((globalUploadedBytes / totalBytes) * 100)) : 0,
      currentFilePath: relPath,
      currentChunkIndex: Math.floor(offset / chunkBytes) + 1,
      totalChunksInFile: totalChunks,
      retryAttempt: 0,
      maxRetries,
      detailText: `Computing SHA-256 for ${relPath} (${(fileSize / (1024 * 1024)).toFixed(2)} MB)...`,
    });

    const fullFileSha256 = await computeFileSha256Streaming(
      file,
      chunkBytes,
      () => params.controller.waitIfPausedOrThrowIfCancelled()
    );

    if (fileSize === 0) {
      completedFiles += 1;
      persistResumeSnapshot(completedFiles, globalUploadedBytes);
      continue;
    }

    while (offset < fileSize) {
      await params.controller.waitIfPausedOrThrowIfCancelled();

      const end = Math.min(fileSize, offset + chunkBytes);
      const chunkIndex = Math.floor(offset / chunkBytes) + 1;
      const sliceBuf = await file.slice(offset, end).arrayBuffer();
      const sliceBytes = new Uint8Array(sliceBuf);
      const chunkSha256 = await computeBytesSha256Hex(sliceBytes);
      const isFinalChunk = end >= fileSize;

      let uploadedThisChunk = false;
      let lastErr: Error | null = null;

      for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
        await params.controller.waitIfPausedOrThrowIfCancelled();
        try {
          const pctNow =
            totalBytes > 0
              ? Math.min(99, Math.round(((globalUploadedBytes + sliceBytes.byteLength) / totalBytes) * 100))
              : 0;
          params.onProgress({
            phase: params.controller.isPaused ? 'paused' : 'uploading',
            sessionId,
            rootFolderName: params.rootFolderName,
            totalFiles,
            filesUploaded: completedFiles,
            totalBytes,
            uploadedBytes: globalUploadedBytes,
            percent: totalBytes > 0 ? Math.min(99, Math.round((globalUploadedBytes / totalBytes) * 100)) : 0,
            currentFilePath: relPath,
            currentChunkIndex: chunkIndex,
            totalChunksInFile: totalChunks,
            retryAttempt: attempt - 1,
            maxRetries,
            detailText: `Uploading ${relPath} · 8 MB Chunk ${chunkIndex}/${totalChunks} (${pctNow}%)${
              attempt > 1 ? ` · Retry ${attempt - 1}/${maxRetries}` : ''
            }`,
          });

          const url =
            `/api/foxpro/folder-chunk?sessionId=${encodeURIComponent(sessionId)}` +
            `&relPath=${encodeURIComponent(relPath)}` +
            `&offset=${offset}` +
            `&chunkSha256=${chunkSha256}` +
            (isFinalChunk ? `&fileSha256=${fullFileSha256}` : '');

          const resp = await fetch(url, {
            method: 'POST',
            credentials: 'same-origin',
            signal: params.controller.createRequestSignal(),
            headers: params.getAuthHeaders({ 'Content-Type': 'application/octet-stream' }),
            body: sliceBuf,
          });
          const respJson = (await resp.json().catch(() => ({}))) as {
            ok?: boolean;
            expectedOffset?: number;
            shaMismatch?: boolean;
            receivedBytes?: number;
            fileCompleted?: boolean;
            error?: string;
          };

          if (resp.status === 409 && typeof respJson.expectedOffset === 'number') {
            // Re-sync byte offset cleanly with server without re-uploading finished chunks
            const delta = respJson.expectedOffset - offset;
            offset = respJson.expectedOffset;
            globalUploadedBytes = Math.max(0, globalUploadedBytes + delta);
            uploadedThisChunk = true;
            break;
          }

          if (resp.status === 422 && respJson.shaMismatch) {
            // File assembly SHA mismatch: server reset file offset to 0 for clean retry
            globalUploadedBytes = Math.max(0, globalUploadedBytes - offset);
            offset = 0;
            throw new Error(respJson.error || `SHA-256 verification mismatch for ${relPath}`);
          }

          if (!resp.ok || !respJson.ok) {
            throw new Error(respJson.error || `HTTP ${resp.status} while transferring chunk ${chunkIndex}`);
          }

          globalUploadedBytes += sliceBytes.byteLength;
          offset = end;
          uploadedThisChunk = true;
          if (respJson.fileCompleted) {
            completedFiles += 1;
          }
          persistResumeSnapshot(completedFiles, globalUploadedBytes);
          break;
        } catch (err) {
          if (params.controller.isCancelled || (err instanceof DOMException && err.name === 'AbortError')) {
            throw new DOMException('Upload cancelled by user', 'AbortError');
          }
          lastErr = err instanceof Error ? err : new Error('Network error during chunk upload');
          if (attempt < maxRetries) {
            const backoffMs = 500 * Math.pow(2, attempt - 1);
            params.onProgress({
              phase: 'uploading',
              sessionId,
              rootFolderName: params.rootFolderName,
              totalFiles,
              filesUploaded: completedFiles,
              totalBytes,
              uploadedBytes: globalUploadedBytes,
              percent: totalBytes > 0 ? Math.min(99, Math.round((globalUploadedBytes / totalBytes) * 100)) : 0,
              currentFilePath: relPath,
              currentChunkIndex: chunkIndex,
              totalChunksInFile: totalChunks,
              retryAttempt: attempt,
              maxRetries,
              detailText: `Network/checksum hiccup on ${relPath} (Chunk ${chunkIndex}/${totalChunks}): retrying attempt ${attempt + 1}/${maxRetries}...`,
            });
            await new Promise<void>((resolve) => setTimeout(resolve, backoffMs));
          }
        }
      }

      if (!uploadedThisChunk) {
        throw lastErr || new Error(`Failed to upload ${relPath} after ${maxRetries} retry attempts.`);
      }
    }
  }

  params.onProgress({
    phase: 'verifying',
    sessionId,
    rootFolderName: params.rootFolderName,
    totalFiles,
    filesUploaded: completedFiles,
    totalBytes,
    uploadedBytes: globalUploadedBytes,
    percent: 99,
    currentFilePath: '',
    currentChunkIndex: 0,
    totalChunksInFile: 0,
    retryAttempt: 0,
    maxRetries,
    detailText: 'Verifying SHA-256 hashes, missing/incomplete/duplicate files, and DBF/FPT/DBT companions...',
  });

  const finResp = await fetch('/api/foxpro/folder-finalize', {
    method: 'POST',
    credentials: 'same-origin',
    headers: params.getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ sessionId }),
  });
  const finJson = (await finResp.json()) as FolderUploadFinalizeResult & { error?: string };
  if (!finResp.ok || !finJson.ok) {
    throw new Error(finJson.error || 'Server SHA-256 folder verification failed.');
  }

  if (finJson.complete) {
    saveFolderUploadResumeState(null);
  }

  params.onProgress({
    phase: 'complete',
    sessionId,
    rootFolderName: params.rootFolderName,
    totalFiles,
    filesUploaded: finJson.verifiedFilesCount,
    totalBytes,
    uploadedBytes: finJson.totalVerifiedBytes,
    percent: 100,
    currentFilePath: '',
    currentChunkIndex: 0,
    totalChunksInFile: 0,
    retryAttempt: 0,
    maxRetries,
    detailText: `Verified ${finJson.verifiedFilesCount}/${finJson.totalDeclaredFiles} file(s) via SHA-256 (${(
      finJson.totalVerifiedBytes /
      (1024 * 1024)
    ).toFixed(2)} MB).`,
  });

  return { sessionId, finalizeResult: finJson };
}

// ============================================================================
// Resumable 8 MB Chunked ZIP Uploader (Worker-ready, SHA-256, Retry, Pause)
// ============================================================================

export const FOXPRO_ZIP_RESUME_STORAGE_KEY = 'drc_foxpro_zip_upload_resume_v1';

export interface SavedZipUploadResumeState {
  sessionId: string;
  fileName: string;
  totalBytes: number;
  receivedBytes: number;
  lastModified: number;
  expectedSha256?: string;
  updatedAt: number;
}

export function loadSavedZipUploadResumeState(): SavedZipUploadResumeState | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(FOXPRO_ZIP_RESUME_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedZipUploadResumeState;
    if (!parsed?.sessionId || !parsed?.fileName || !parsed?.totalBytes) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveZipUploadResumeState(state: SavedZipUploadResumeState | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!state) {
      window.localStorage.removeItem(FOXPRO_ZIP_RESUME_STORAGE_KEY);
    } else {
      window.localStorage.setItem(FOXPRO_ZIP_RESUME_STORAGE_KEY, JSON.stringify(state));
    }
  } catch {
    // Non-fatal storage quota error
  }
}

export interface ZipUploadProgressState {
  phase: 'hashing' | 'uploading' | 'paused' | 'extracting' | 'loading_tables' | 'complete' | 'cancelled' | 'error';
  sessionId?: string;
  fileName: string;
  totalBytes: number;
  uploadedBytes: number;
  percent: number;
  currentChunkIndex: number;
  totalChunks: number;
  retryAttempt: number;
  maxRetries: number;
  detailText: string;
}

export interface ZipUploadFinalizeResult {
  ok: boolean;
  sessionId: string;
  fileName: string;
  archiveBytes?: number;
  archiveSha256?: string;
  totalEntries: number;
  errorCount: number;
  entries: Array<{ relativePath: string; sizeBytes: number; ext: string; kind: string }>;
  errors: Array<{ path: string; reason: string }>;
}

export async function uploadZipArchiveInChunks(params: {
  file: File;
  resumeSessionId?: string;
  getAuthHeaders: (extra?: Record<string, string>) => Record<string, string>;
  controller: FolderUploadControlHandle;
  chunkBytes?: number;
  maxRetries?: number;
  sliceAndHashChunk?: (args: {
    file: File;
    offset: number;
    end: number;
    signal?: AbortSignal;
  }) => Promise<{ buffer: ArrayBuffer; chunkSha256: string }>;
  computeFileSha256?: (args: {
    file: File;
    chunkBytes?: number;
    signal?: AbortSignal;
    onHashProgress?: (info: {
      hashedBytes: number;
      totalBytes: number;
      chunkIndex: number;
      totalChunks: number;
    }) => void;
  }) => Promise<string>;
  onProgress: (progress: ZipUploadProgressState) => void;
}): Promise<{
  sessionId: string;
  fileSha256: string;
  finalizeResult: ZipUploadFinalizeResult;
}> {
  const { file } = params;
  const totalBytes = file.size || 0;
  const chunkSize = Math.min(FOXPRO_RAW_CHUNK_BYTES, params.chunkBytes || FOXPRO_RAW_CHUNK_BYTES);
  const maxRetries = params.maxRetries ?? FOXPRO_MAX_CHUNK_RETRIES;
  const totalChunks = Math.max(1, Math.ceil(totalBytes / chunkSize));

  if (totalBytes === 0) {
    throw new Error(`ZIP archive "${file.name}" is empty (0 bytes).`);
  }

  await params.controller.waitIfPausedOrThrowIfCancelled();

  params.onProgress({
    phase: 'hashing',
    sessionId: params.resumeSessionId,
    fileName: file.name,
    totalBytes,
    uploadedBytes: 0,
    percent: 1,
    currentChunkIndex: 1,
    totalChunks,
    retryAttempt: 0,
    maxRetries,
    detailText: `Computing streaming SHA-256 for ${file.name} (${(totalBytes / (1024 * 1024)).toFixed(2)} MB) in Web Worker...`,
  });

  const fileSha256 = params.computeFileSha256
    ? await params.computeFileSha256({
        file,
        chunkBytes: chunkSize,
        signal: params.controller.createRequestSignal(),
        onHashProgress: (hp) => {
          const pct = Math.min(8, Math.max(1, Math.round((hp.hashedBytes / Math.max(1, hp.totalBytes)) * 8)));
          params.onProgress({
            phase: params.controller.isPaused ? 'paused' : 'hashing',
            sessionId: params.resumeSessionId,
            fileName: file.name,
            totalBytes,
            uploadedBytes: 0,
            percent: pct,
            currentChunkIndex: hp.chunkIndex,
            totalChunks: hp.totalChunks,
            retryAttempt: 0,
            maxRetries,
            detailText: `Hashing ${file.name} (Chunk ${hp.chunkIndex}/${hp.totalChunks}) · ${(
              hp.hashedBytes /
              (1024 * 1024)
            ).toFixed(1)}/${(hp.totalBytes / (1024 * 1024)).toFixed(1)} MB...`,
          });
        },
      })
    : await computeFileSha256Streaming(
        file,
        chunkSize,
        () => params.controller.waitIfPausedOrThrowIfCancelled()
      );

  await params.controller.waitIfPausedOrThrowIfCancelled();

  const initResp = await fetch('/api/foxpro/upload-init', {
    method: 'POST',
    credentials: 'same-origin',
    signal: params.controller.createRequestSignal(),
    headers: params.getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      sessionId: params.resumeSessionId || undefined,
      fileName: file.name,
      totalBytes,
      expectedSha256: fileSha256,
      lastModified: file.lastModified || 0,
    }),
  });
  const initJson = (await initResp.json().catch(() => ({}))) as {
    ok?: boolean;
    sessionId?: string;
    resumed?: boolean;
    receivedBytes?: number;
    maxChunkBytes?: number;
    error?: string;
  };
  if (!initResp.ok || !initJson.ok || !initJson.sessionId) {
    throw new Error(initJson.error || 'Failed to initialize resumable ZIP upload session.');
  }

  const sessionId = initJson.sessionId;
  const effectiveChunkSize = Math.min(
    chunkSize,
    initJson.maxChunkBytes || FOXPRO_RAW_CHUNK_BYTES
  );
  const effectiveTotalChunks = Math.max(1, Math.ceil(totalBytes / effectiveChunkSize));
  let offset = Math.min(totalBytes, Math.max(0, Number(initJson.receivedBytes) || 0));

  const persistResume = (bytesReceived: number) => {
    saveZipUploadResumeState({
      sessionId,
      fileName: file.name,
      totalBytes,
      receivedBytes: bytesReceived,
      lastModified: file.lastModified || 0,
      expectedSha256: fileSha256,
      updatedAt: Date.now(),
    });
  };
  persistResume(offset);

  while (offset < totalBytes) {
    await params.controller.waitIfPausedOrThrowIfCancelled();

    const end = Math.min(totalBytes, offset + effectiveChunkSize);
    const chunkIdx = Math.floor(offset / effectiveChunkSize) + 1;

    const { buffer: sliceBuf, chunkSha256 } = params.sliceAndHashChunk
      ? await params.sliceAndHashChunk({
          file,
          offset,
          end,
          signal: params.controller.createRequestSignal(),
        })
      : await (async () => {
          const buffer = await file.slice(offset, end).arrayBuffer();
          const hash = await computeBytesSha256Hex(new Uint8Array(buffer));
          return { buffer, chunkSha256: hash };
        })();

    const isFinalChunk = end >= totalBytes;
    let uploadedThisChunk = false;
    let lastErr: Error | null = null;

    for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
      await params.controller.waitIfPausedOrThrowIfCancelled();
      try {
        const transferPct = Math.min(
          50,
          Math.max(8, 8 + Math.round((offset / Math.max(1, totalBytes)) * 42))
        );
        params.onProgress({
          phase: params.controller.isPaused ? 'paused' : 'uploading',
          sessionId,
          fileName: file.name,
          totalBytes,
          uploadedBytes: offset,
          percent: transferPct,
          currentChunkIndex: chunkIdx,
          totalChunks: effectiveTotalChunks,
          retryAttempt: attempt - 1,
          maxRetries,
          detailText: `Uploading ${file.name} · 8 MB Chunk ${chunkIdx}/${effectiveTotalChunks} (${(
            offset /
            (1024 * 1024)
          ).toFixed(1)}/${(totalBytes / (1024 * 1024)).toFixed(1)} MB)${
            attempt > 1 ? ` · Retry ${attempt - 1}/${maxRetries}` : ''
          }`,
        });

        const url =
          `/api/foxpro/upload-chunk?sessionId=${encodeURIComponent(sessionId)}` +
          `&offset=${offset}` +
          `&chunkSha256=${chunkSha256}` +
          (isFinalChunk ? `&fileSha256=${fileSha256}` : '');

        const chunkResp = await fetch(url, {
          method: 'POST',
          credentials: 'same-origin',
          signal: params.controller.createRequestSignal(),
          headers: params.getAuthHeaders({ 'Content-Type': 'application/octet-stream' }),
          body: sliceBuf,
        });
        const chunkJson = (await chunkResp.json().catch(() => ({}))) as {
          ok?: boolean;
          expectedOffset?: number;
          shaMismatch?: boolean;
          receivedBytes?: number;
          error?: string;
        };

        if (chunkResp.status === 409 && typeof chunkJson.expectedOffset === 'number') {
          offset = Math.min(totalBytes, Math.max(0, chunkJson.expectedOffset));
          persistResume(offset);
          uploadedThisChunk = true;
          break;
        }

        if (chunkResp.status === 422 && chunkJson.shaMismatch) {
          if (typeof chunkJson.expectedOffset === 'number') {
            offset = chunkJson.expectedOffset;
            persistResume(offset);
          }
          throw new Error(chunkJson.error || `SHA-256 verification failed for chunk ${chunkIdx}`);
        }

        if (!chunkResp.ok || !chunkJson.ok) {
          throw new Error(chunkJson.error || `HTTP ${chunkResp.status} uploading chunk ${chunkIdx}`);
        }

        offset = typeof chunkJson.receivedBytes === 'number' ? chunkJson.receivedBytes : end;
        persistResume(offset);
        uploadedThisChunk = true;
        break;
      } catch (err) {
        if (params.controller.isCancelled || (err instanceof DOMException && err.name === 'AbortError')) {
          throw new DOMException('Upload cancelled by user', 'AbortError');
        }
        lastErr = err instanceof Error ? err : new Error(`Network error uploading chunk ${chunkIdx}`);
        if (attempt < maxRetries) {
          const backoffMs = 500 * Math.pow(2, attempt - 1);
          params.onProgress({
            phase: 'uploading',
            sessionId,
            fileName: file.name,
            totalBytes,
            uploadedBytes: offset,
            percent: Math.min(50, Math.max(8, 8 + Math.round((offset / Math.max(1, totalBytes)) * 42))),
            currentChunkIndex: chunkIdx,
            totalChunks: effectiveTotalChunks,
            retryAttempt: attempt,
            maxRetries,
            detailText: `Transient chunk ${chunkIdx}/${effectiveTotalChunks} error: retrying attempt ${
              attempt + 1
            }/${maxRetries}...`,
          });
          await new Promise<void>((resolve) => setTimeout(resolve, backoffMs));
        }
      }
    }

    if (!uploadedThisChunk) {
      throw lastErr || new Error(`Failed uploading ${file.name} at chunk ${chunkIdx} after ${maxRetries} retries.`);
    }
  }

  await params.controller.waitIfPausedOrThrowIfCancelled();

  params.onProgress({
    phase: 'extracting',
    sessionId,
    fileName: file.name,
    totalBytes,
    uploadedBytes: totalBytes,
    percent: 54,
    currentChunkIndex: effectiveTotalChunks,
    totalChunks: effectiveTotalChunks,
    retryAttempt: 0,
    maxRetries,
    detailText: `Extracting ${file.name} on server & verifying archive SHA-256 (0001, 0002, DBF/FPT/DBT)...`,
  });

  const finResp = await fetch('/api/foxpro/upload-finalize', {
    method: 'POST',
    credentials: 'same-origin',
    signal: params.controller.createRequestSignal(),
    headers: params.getAuthHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ sessionId }),
  });
  const finJson = (await finResp.json().catch(() => ({}))) as ZipUploadFinalizeResult & {
    error?: string;
  };
  if (!finResp.ok || !finJson.ok || !finJson.entries) {
    throw new Error(finJson.error || 'Server ZIP extraction/verification failed.');
  }

  saveZipUploadResumeState(null);

  return {
    sessionId,
    fileSha256,
    finalizeResult: finJson,
  };
}

// ============================================================================
// 100% Client-Side In-Browser JSZip Extractor (95 MB up to 1536 MB — Zero Server Session)
// ============================================================================

export interface ClientZipExtractionProgress {
  phase: 'reading_archive' | 'extracting_files' | 'mapping_folders' | 'complete';
  fileName: string;
  totalBytes: number;
  percent: number;
  entriesProcessed: number;
  totalEntries: number;
  extractedFoxProCount: number;
  folder0001Count: number;
  folder0002Count: number;
  ignoredCount: number;
  currentEntryPath: string;
  detailText: string;
  usedStreamingFallback?: boolean;
}

export interface ClientZipExtractionResult {
  zipName: string;
  zipSizeBytes: number;
  totalEntriesDiscovered: number;
  entriesChecked: number;
  batchesProcessed: number;
  nestedZipsProcessed: number;
  extractedFiles: File[];
  ignoredEntries: ClassifiedUploadEntry[];
  preRejectedEntries: PreRejectedSourceEntry[];
  folder0001Count: number;
  folder0002Count: number;
  otherFolderCount: number;
  recognizedExtensionCounts: Record<string, number>;
  usedStreamingFallback: boolean;
  warnings: string[];
}

const CLIENT_EXTRACTABLE_EXT_SET = new Set<string>([
  ...RECOGNIZED_FOXPRO_EXTENSIONS,
  'xlsx',
  'xls',
  'csv',
]);

function yieldForUiFrame(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

function makeIgnoredUploadEntry(params: {
  relPath: string;
  leaf: string;
  extLabel: string;
  sizeBytes: number;
  category: UploadFileCategory;
  reason: string;
  auditCategory: PreRejectedSourceEntry['category'];
  sourceZip: string;
}): { entry: ClassifiedUploadEntry; pre: PreRejectedSourceEntry } {
  const folder = params.relPath.includes('/')
    ? params.relPath.slice(0, params.relPath.lastIndexOf('/'))
    : 'ROOT';
  const folderSlot = detectFolderSlotFromPath(params.relPath);
  const dummyFile = makeVirtualSliceFile(params.relPath, new Uint8Array(0));
  const pre: PreRejectedSourceEntry = {
    path: `${params.sourceZip} -> ${params.relPath}`,
    folder,
    sizeBytes: params.sizeBytes,
    reason: params.reason,
    category: params.auditCategory,
  };
  const entry: ClassifiedUploadEntry = {
    key: `${params.relPath.toLowerCase()}::${params.sizeBytes}`,
    file: dummyFile,
    fileName: params.leaf,
    relativePath: params.relPath,
    folder,
    folderSlot,
    ext: params.extLabel,
    sizeBytes: params.sizeBytes,
    supported: false,
    category: params.category,
    reason: params.reason,
    preRejectedEntry: pre,
  };
  return { entry, pre };
}

export async function extractFoxProZipClientSide(params: {
  file: File;
  signal?: AbortSignal;
  onProgress?: (progress: ClientZipExtractionProgress) => void;
}): Promise<ClientZipExtractionResult> {
  const { file, signal, onProgress } = params;
  const totalBytes = file.size || 0;
  const maxBytes = FOXPRO_ARCHIVE_MAX_MB * 1024 * 1024;

  // Clear any legacy server-chunked resume marker so old banners never persist
  saveZipUploadResumeState(null);

  if (totalBytes <= 0) {
    throw new Error(`ZIP archive "${file.name}" is empty (0 bytes).`);
  }
  if (totalBytes > maxBytes) {
    throw new Error(
      `ZIP archive "${file.name}" (${(totalBytes / (1024 * 1024)).toFixed(
        1
      )} MB) exceeds the ${FOXPRO_ARCHIVE_MAX_MB} MB browser limit.`
    );
  }

  const assertNotAborted = () => {
    if (signal?.aborted) {
      throw new DOMException('ZIP extraction cancelled by user', 'AbortError');
    }
  };

  assertNotAborted();

  onProgress?.({
    phase: 'reading_archive',
    fileName: file.name,
    totalBytes,
    percent: 4,
    entriesProcessed: 0,
    totalEntries: 0,
    extractedFoxProCount: 0,
    folder0001Count: 0,
    folder0002Count: 0,
    ignoredCount: 0,
    currentEntryPath: file.name,
    detailText: `Reading ${file.name} (${(totalBytes / (1024 * 1024)).toFixed(
      2
    )} MB) locally in browser with JSZip...`,
  });
  await yieldForUiFrame();
  assertNotAborted();

  const extractedFiles: File[] = [];
  const ignoredEntries: ClassifiedUploadEntry[] = [];
  const preRejectedEntries: PreRejectedSourceEntry[] = [];
  const warnings: string[] = [];
  const seenScopedKeys = new Set<string>();
  const recognizedExtensionCounts: Record<string, number> = {};

  let totalEntriesDiscovered = 0;
  let entriesChecked = 0;
  let nestedZipsProcessed = 0;
  let folder0001Count = 0;
  let folder0002Count = 0;
  let otherFolderCount = 0;
  let usedStreamingFallback = false;

  const bumpExtCount = (extLower: string) => {
    const key = `.${extLower.toUpperCase()}`;
    recognizedExtensionCounts[key] = (recognizedExtensionCounts[key] || 0) + 1;
  };

  const trackRecognizedFile = (extractedFile: File, relPath: string, extLower: string) => {
    const folder = relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/')) : 'ROOT';
    const leafLower = (relPath.split('/').pop() || extractedFile.name).toLowerCase();
    const scopedKey = `${folder.toLowerCase()}::${leafLower}`;
    if (seenScopedKeys.has(scopedKey)) return;
    seenScopedKeys.add(scopedKey);

    extractedFiles.push(extractedFile);
    bumpExtCount(extLower);
    const slot = detectFolderSlotFromPath(relPath);
    if (slot === '0001') folder0001Count += 1;
    else if (slot === '0002') folder0002Count += 1;
    else otherFolderCount += 1;
  };

  const handleNonExtractableEntry = (paramsEntry: {
    safeRel: string;
    sizeBytes: number;
    sourceZip: string;
  }) => {
    const { safeRel, sizeBytes, sourceZip } = paramsEntry;
    const leaf = safeRel.split('/').pop() || safeRel;
    const leafLower = leaf.toLowerCase();
    const ext = getFileExtLower(leafLower);
    const extLabel = ext ? `.${ext}` : '(no ext)';

    if (isOsMetadataFilePath(safeRel, leafLower)) {
      const { entry, pre } = makeIgnoredUploadEntry({
        relPath: safeRel,
        leaf,
        extLabel,
        sizeBytes,
        category: 'OS_METADATA',
        reason: 'OS metadata / Finder / Windows system file ignored cleanly',
        auditCategory: 'os_metadata',
        sourceZip,
      });
      ignoredEntries.push(entry);
      preRejectedEntries.push(pre);
      return;
    }

    if (isBlockedDangerousFileName(leaf)) {
      const { entry, pre } = makeIgnoredUploadEntry({
        relPath: safeRel,
        leaf,
        extLabel,
        sizeBytes,
        category: 'BLOCKED_UNSAFE',
        reason: `Blocked executable/script "${leaf}" ignored by upload safety policy`,
        auditCategory: 'blocked_or_unsupported',
        sourceZip,
      });
      ignoredEntries.push(entry);
      preRejectedEntries.push(pre);
      return;
    }

    const { entry, pre } = makeIgnoredUploadEntry({
      relPath: safeRel,
      leaf,
      extLabel,
      sizeBytes,
      category: 'UNSUPPORTED_FORMAT',
      reason: `Unsupported file "${leaf}" (${extLabel}) ignored cleanly`,
      auditCategory: 'os_metadata',
      sourceZip,
    });
    ignoredEntries.push(entry);
    preRejectedEntries.push(pre);
  };

  const unpackWithJsZipRecursive = async (
    zipData: File | ArrayBuffer | Uint8Array,
    zipDisplayName: string,
    folderPrefix: string,
    nestedDepth: number
  ): Promise<void> => {
    assertNotAborted();
    let payloadForJsZip: File | ArrayBuffer | Uint8Array = zipData;
    if (
      typeof FileReader === 'undefined' &&
      typeof Blob !== 'undefined' &&
      zipData instanceof Blob
    ) {
      payloadForJsZip = await zipData.arrayBuffer();
    }

    const zip = await JSZip.loadAsync(payloadForJsZip);
    const entries = Object.values(zip.files)
      .filter((e) => !e.dir)
      .sort((a, b) => a.name.localeCompare(b.name));

    if (nestedDepth === 0) {
      totalEntriesDiscovered = entries.length;
    } else {
      totalEntriesDiscovered += entries.length;
    }

    let bytesSinceYield = 0;
    let itemsSinceYield = 0;

    for (let i = 0; i < entries.length; i += 1) {
      assertNotAborted();
      const entry = entries[i];
      const safeRel = sanitizeArchiveRelPath(entry.name, zipDisplayName, folderPrefix);
      if (!safeRel) {
        entriesChecked += 1;
        warnings.push(`${zipDisplayName}: Ignored invalid/unsafe entry path "${entry.name}".`);
        continue;
      }

      const leaf = safeRel.split('/').pop() || safeRel;
      const leafLower = leaf.toLowerCase();
      const ext = getFileExtLower(leafLower);
      const rawDataSize = (entry as unknown as { _data?: { uncompressedSize?: number } })._data
        ?.uncompressedSize;
      const estSize = typeof rawDataSize === 'number' && rawDataSize >= 0 ? rawDataSize : 0;

      // OS metadata files (e.g. __MACOSX, ._*, .DS_Store, Thumbs.db) — ignore immediately without inflating
      if (isOsMetadataFilePath(safeRel, leafLower)) {
        handleNonExtractableEntry({ safeRel, sizeBytes: estSize, sourceZip: zipDisplayName });
        entriesChecked += 1;
      } else if (ext === 'zip' && nestedDepth < 2) {
        entriesChecked += 1;
        try {
          const nestedBytes = await entry.async('uint8array');
          const nestedFolder = safeRel.includes('/')
            ? safeRel.slice(0, safeRel.lastIndexOf('/'))
            : '';
          nestedZipsProcessed += 1;
          await unpackWithJsZipRecursive(
            nestedBytes,
            `${zipDisplayName} -> ${safeRel}`,
            nestedFolder,
            nestedDepth + 1
          );
        } catch (nestedErr) {
          const reason =
            nestedErr instanceof Error ? nestedErr.message : 'Failed extracting nested ZIP entry';
          warnings.push(`${zipDisplayName} -> ${safeRel}: ${reason}`);
          const { entry: ign, pre } = makeIgnoredUploadEntry({
            relPath: safeRel,
            leaf,
            extLabel: '.zip',
            sizeBytes: estSize,
            category: 'UNSUPPORTED_FORMAT',
            reason,
            auditCategory: 'unreadable',
            sourceZip: zipDisplayName,
          });
          ignoredEntries.push(ign);
          preRejectedEntries.push(pre);
        }
      } else if (
        leafLower.startsWith('~$') ||
        leafLower.endsWith('~') ||
        isBlockedDangerousFileName(leaf) ||
        !CLIENT_EXTRACTABLE_EXT_SET.has(ext)
      ) {
        handleNonExtractableEntry({ safeRel, sizeBytes: estSize, sourceZip: zipDisplayName });
        entriesChecked += 1;
      } else {
        try {
          const bytes = await entry.async('uint8array');
          const vFile = makeVirtualSliceFile(safeRel, bytes);
          trackRecognizedFile(vFile, safeRel, ext);
          bytesSinceYield += bytes.byteLength;
        } catch (entryErr) {
          const reason =
            entryErr instanceof Error ? entryErr.message : 'Failed to extract entry from ZIP';
          warnings.push(`${zipDisplayName} -> ${safeRel}: ${reason}`);
          const { entry: ign, pre } = makeIgnoredUploadEntry({
            relPath: safeRel,
            leaf,
            extLabel: ext ? `.${ext}` : '(no ext)',
            sizeBytes: estSize,
            category: 'UNSUPPORTED_FORMAT',
            reason,
            auditCategory: 'unreadable',
            sourceZip: zipDisplayName,
          });
          ignoredEntries.push(ign);
          preRejectedEntries.push(pre);
        }
        entriesChecked += 1;
      }

      itemsSinceYield += 1;
      if (itemsSinceYield >= 6 || bytesSinceYield >= 4 * 1024 * 1024 || i === entries.length - 1) {
        const pct = Math.min(
          94,
          Math.max(8, 8 + Math.round((entriesChecked / Math.max(1, totalEntriesDiscovered)) * 86))
        );
        onProgress?.({
          phase: 'extracting_files',
          fileName: file.name,
          totalBytes,
          percent: pct,
          entriesProcessed: entriesChecked,
          totalEntries: totalEntriesDiscovered,
          extractedFoxProCount: extractedFiles.length,
          folder0001Count,
          folder0002Count,
          ignoredCount: ignoredEntries.length,
          currentEntryPath: safeRel,
          detailText: `JSZip extracting ${entriesChecked}/${totalEntriesDiscovered}: ${safeRel} (0001: ${folder0001Count}, 0002: ${folder0002Count})`,
        });
        itemsSinceYield = 0;
        bytesSinceYield = 0;
        await yieldForUiFrame();
      }
    }
  };

  try {
    await unpackWithJsZipRecursive(file, file.name, '', 0);
  } catch (jszipErr) {
    if (jszipErr instanceof DOMException && jszipErr.name === 'AbortError') {
      throw jszipErr;
    }
    const errMsg = jszipErr instanceof Error ? jszipErr.message : String(jszipErr);
    const isLikelyMemoryOrHugeArchiveError =
      totalBytes > 128 * 1024 * 1024 ||
      /memory|rangeerror|array buffer allocation|string length|offset is out of bounds/i.test(
        errMsg
      );

    if (!isLikelyMemoryOrHugeArchiveError) {
      throw new Error(`Failed to extract ZIP archive "${file.name}" in browser: ${errMsg}`);
    }

    // Client-side streaming fallback using Blob.slice + DecompressionStream (0 server calls)
    usedStreamingFallback = true;
    extractedFiles.length = 0;
    ignoredEntries.length = 0;
    preRejectedEntries.length = 0;
    seenScopedKeys.clear();
    folder0001Count = 0;
    folder0002Count = 0;
    otherFolderCount = 0;
    entriesChecked = 0;
    totalEntriesDiscovered = 0;
    nestedZipsProcessed = 0;

    const streamRes = await streamZipArchiveInBatches({
      zipBlob: file,
      zipDisplayPath: file.name,
      zipFolderPrefix: '',
      maxBatchFiles: 24,
      maxBatchBytes: 24 * 1024 * 1024,
      shouldExtractPayload: (_entry, safeRel) => {
        const leaf = (safeRel.split('/').pop() || '').toLowerCase();
        const ext = getFileExtLower(leaf);
        return (
          !isOsMetadataFilePath(safeRel, leaf) &&
          !leaf.startsWith('~$') &&
          !leaf.endsWith('~') &&
          !isBlockedDangerousFileName(leaf) &&
          CLIENT_EXTRACTABLE_EXT_SET.has(ext)
        );
      },
      onProgress: (zp) => {
        if (signal?.aborted) return;
        totalEntriesDiscovered = Math.max(totalEntriesDiscovered, zp.totalEntries);
        entriesChecked = zp.entriesChecked;
        const pct = Math.min(
          94,
          Math.max(8, 8 + Math.round((zp.entriesChecked / Math.max(1, zp.totalEntries)) * 86))
        );
        onProgress?.({
          phase: 'extracting_files',
          fileName: file.name,
          totalBytes,
          percent: pct,
          entriesProcessed: zp.entriesChecked,
          totalEntries: zp.totalEntries,
          extractedFoxProCount: extractedFiles.length,
          folder0001Count,
          folder0002Count,
          ignoredCount: ignoredEntries.length,
          currentEntryPath: zp.currentEntry || file.name,
          detailText: `Streaming browser ZIP extraction ${zp.entriesChecked}/${zp.totalEntries}: ${
            zp.currentEntry || file.name
          } (0001: ${folder0001Count}, 0002: ${folder0002Count})`,
          usedStreamingFallback: true,
        });
      },
      onBatch: async (items) => {
        assertNotAborted();
        for (const item of items) {
          if (item.error) {
            warnings.push(`${file.name} -> ${item.relativePath}: ${item.error}`);
            const leaf = item.relativePath.split('/').pop() || item.relativePath;
            const { entry, pre } = makeIgnoredUploadEntry({
              relPath: item.relativePath,
              leaf,
              extLabel: item.ext ? `.${item.ext}` : '(no ext)',
              sizeBytes: item.sizeBytes,
              category: 'UNSUPPORTED_FORMAT',
              reason: item.error,
              auditCategory: 'unreadable',
              sourceZip: file.name,
            });
            ignoredEntries.push(entry);
            preRejectedEntries.push(pre);
            continue;
          }
          if (item.file && CLIENT_EXTRACTABLE_EXT_SET.has(item.ext)) {
            trackRecognizedFile(item.file, item.relativePath, item.ext);
          } else {
            handleNonExtractableEntry({
              safeRel: item.relativePath,
              sizeBytes: item.sizeBytes,
              sourceZip: file.name,
            });
          }
        }
      },
    });

    totalEntriesDiscovered = streamRes.totalEntriesDiscovered;
    entriesChecked = streamRes.entriesChecked;
    nestedZipsProcessed = streamRes.nestedZipsProcessed;
    if (streamRes.status === 'CORRUPT_OR_UNREADABLE') {
      throw new Error(
        streamRes.error || `Corrupt or password-protected ZIP archive "${file.name}".`
      );
    }
  }

  assertNotAborted();

  onProgress?.({
    phase: 'mapping_folders',
    fileName: file.name,
    totalBytes,
    percent: 98,
    entriesProcessed: entriesChecked,
    totalEntries: totalEntriesDiscovered,
    extractedFoxProCount: extractedFiles.length,
    folder0001Count,
    folder0002Count,
    ignoredCount: ignoredEntries.length,
    currentEntryPath: '',
    detailText: `Mapping folders 0001 (${folder0001Count} files) and 0002 (${folder0002Count} files)...`,
    usedStreamingFallback,
  });
  await yieldForUiFrame();

  onProgress?.({
    phase: 'complete',
    fileName: file.name,
    totalBytes,
    percent: 100,
    entriesProcessed: entriesChecked,
    totalEntries: totalEntriesDiscovered,
    extractedFoxProCount: extractedFiles.length,
    folder0001Count,
    folder0002Count,
    ignoredCount: ignoredEntries.length,
    currentEntryPath: '',
    detailText: `Extracted ${extractedFiles.length} FoxPro file(s) from ${file.name} (0001: ${folder0001Count}, 0002: ${folder0002Count}, Ignored: ${ignoredEntries.length}).`,
    usedStreamingFallback,
  });

  return {
    zipName: file.name,
    zipSizeBytes: totalBytes,
    totalEntriesDiscovered,
    entriesChecked,
    batchesProcessed: Math.max(1, Math.ceil(totalEntriesDiscovered / 24)),
    nestedZipsProcessed,
    extractedFiles,
    ignoredEntries,
    preRejectedEntries,
    folder0001Count,
    folder0002Count,
    otherFolderCount,
    recognizedExtensionCounts,
    usedStreamingFallback,
    warnings,
  };
}



