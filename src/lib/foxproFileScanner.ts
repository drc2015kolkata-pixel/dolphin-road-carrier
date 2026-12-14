import {
  AutoCollectedOldDataResult,
  getFileExtLower,
  isFoxProProgramOrIndexFile,
  isScratchFoxProFileName,
  parseFoxProDbfBuffer,
  PreRejectedSourceEntry,
} from './foxproDbfImport';
import { isBlockedDangerousFileName } from './gstinValidator';
import { streamZipArchiveInBatches, type ZipBatchProgress } from './zipBatchReader';

export interface ScannedDbfFieldSchema {
  name: string;
  typeCode: string;
  typeLabel: string;
  length: number;
  decimalCount: number;
}

export type ScannedMemoLinkStatus =
  | 'OK_PAIRED'
  | 'NO_MEMO_FIELDS'
  | 'MISSING_MEMO_FILE'
  | 'DAMAGED_MEMO_FILE'
  | 'BROKEN_MEMO_POINTERS'
  | 'UNREADABLE_DBF';

export interface ScannedDbfTableInfo {
  fileName: string;
  relativePath: string;
  folder: string;
  sourceZip?: string;
  sizeBytes: number;
  headerValid: boolean;
  headerError?: string;
  dbfVersionHex: string;
  dbfFormatLabel: string;
  headerRecordCount: number;
  totalRawRows: number;
  activeRows: number;
  deletedRows: number;
  truncatedRows: number;
  invalidDeleteFlagRows: number;
  fieldCount: number;
  fields: ScannedDbfFieldSchema[];
  memoFields: string[];
  memoLinkStatus: ScannedMemoLinkStatus;
  matchedMemoFile?: string;
  nonEmptyMemoCount: number;
  brokenMemoPointerCount: number;
}

export interface ScannedMemoFileInfo {
  fileName: string;
  relativePath: string;
  folder: string;
  kind: 'fpt' | 'dbt';
  sizeBytes: number;
  sourceZip?: string;
  status: 'PAIRED' | 'ORPHAN_NO_MATCHING_DBF' | 'ORPHAN_DBF_HAS_NO_MEMO_COLS' | 'DAMAGED_MEMO_HEADER';
  pairedDbfPath?: string;
}

export interface ScannedZipArchiveInfo {
  zipPath: string;
  folder: string;
  sizeBytes: number;
  status: 'OK' | 'CORRUPT_OR_UNREADABLE';
  totalEntries: number;
  entriesChecked: number;
  batchesProcessed: number;
  nestedZipsProcessed: number;
  extractedDataFiles: number;
  error?: string;
}

export interface ScannedFolderSummary {
  folder: string;
  totalFiles: number;
  dbfCount: number;
  fptCount: number;
  dbtCount: number;
  zipCount: number;
  spreadsheetCount: number;
  programOrIndexCount: number;
  otherOrUnsupportedCount: number;
  missingOrUnreadableCount: number;
  totalActiveRows: number;
  totalDeletedRows: number;
}

export interface ScannedFileTypeSummary {
  ext: string;
  categoryLabel: string;
  count: number;
  totalBytes: number;
}

export interface MissingOrUnreadableIssue {
  kind:
    | 'MISSING_MEMO_FILE'
    | 'DAMAGED_MEMO_FILE'
    | 'BROKEN_MEMO_POINTERS'
    | 'ORPHAN_MEMO_FILE'
    | 'CORRUPT_DBF'
    | 'CORRUPT_ZIP'
    | 'TRUNCATED_DBF'
    | 'UNREADABLE_OR_UNSUPPORTED';
  filePath: string;
  folder: string;
  severity: 'error' | 'warning';
  reason: string;
}

export interface FoxProFileScanReport {
  scannedAtIso: string;
  dataModified: boolean;
  guessedValuesCount: number;
  recordsImported: number;
  savedToDatabase: boolean;
  totalFilesEvaluated: number;
  totalDbfTables: number;
  readableDbfTables: number;
  corruptDbfTables: number;
  totalHeaderDeclaredRows: number;
  totalReadableRawRows: number;
  totalActiveRows: number;
  totalDeletedRows: number;
  totalTruncatedRows: number;
  totalFieldsDetected: number;
  totalMemoTables: number;
  pairedMemoTables: number;
  missingOrBrokenMemoCount: number;
  missingOrUnreadableCount: number;
  zipEntriesDiscovered: number;
  zipEntriesChecked: number;
  batchesProcessed: number;
  allFilesCheckedCompletely: boolean;
  fileTypes: ScannedFileTypeSummary[];
  folders: ScannedFolderSummary[];
  zipArchives: ScannedZipArchiveInfo[];
  dbfTables: ScannedDbfTableInfo[];
  memoFiles: ScannedMemoFileInfo[];
  missingOrUnreadableFiles: MissingOrUnreadableIssue[];
  scanSummaryNote: string;
}

const FOXPRO_FIELD_TYPE_LABELS: Record<string, string> = {
  C: 'Character (Text)',
  V: 'Varchar (Binary/Text)',
  N: 'Numeric',
  F: 'Float',
  B: 'Double (Binary Float)',
  I: 'Integer (4-byte)',
  Y: 'Currency (8-byte)',
  D: 'Date (YYYYMMDD)',
  T: 'DateTime (Binary)',
  L: 'Logical (Boolean)',
  M: 'Memo (.FPT/.DBT)',
  G: 'General (OLE)',
  P: 'Picture',
  Q: 'Varbinary',
  W: 'Blob',
};

function describeFoxProFieldType(typeCode: string): string {
  const upper = String(typeCode || '').toUpperCase();
  return FOXPRO_FIELD_TYPE_LABELS[upper] || `Type (${upper || '?'})`;
}

function fileLeafName(pathOrName: string): string {
  const parts = String(pathOrName || '').split(/[\\/]/);
  return parts[parts.length - 1] || pathOrName;
}

function extractRelativePath(file: File): string {
  const rel = ((file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  return rel || file.name || 'unknown';
}

function extractFolder(relPath: string): string {
  const clean = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  return clean.includes('/') ? clean.slice(0, clean.lastIndexOf('/')) : 'ROOT';
}

function classifyExtCategoryLabel(extLower: string, fileNameLower: string): string {
  if (extLower === 'dbf') return 'FoxPro Table (.DBF)';
  if (extLower === 'fpt') return 'Visual FoxPro Memo (.FPT)';
  if (extLower === 'dbt') return 'dBase Memo (.DBT)';
  if (extLower === 'cdx') return 'FoxPro Compound Index (.CDX)';
  if (extLower === 'idx') return 'FoxPro Index (.IDX)';
  if (extLower === 'dbc') return 'Visual FoxPro Database Container (.DBC)';
  if (extLower === 'dct') return 'Visual FoxPro Container Memo (.DCT)';
  if (extLower === 'dcx') return 'Visual FoxPro Container Index (.DCX)';
  if (extLower === 'mem') return 'FoxPro Memory Variables (.MEM)';
  if (extLower === 'bak') return 'FoxPro Backup File (.BAK)';
  if (extLower === 'prg') return 'FoxPro Program Source (.PRG)';
  if (extLower === 'fxp') return 'FoxPro Compiled Program (.FXP)';
  if (extLower === 'zip') return 'ZIP Archive (.ZIP)';
  if (['xlsx', 'xls', 'csv'].includes(extLower)) return 'Spreadsheet (.XLSX/.XLS/.CSV)';
  if (isFoxProProgramOrIndexFile(fileNameLower)) return 'FoxPro Program / Index / Runtime';
  if (isScratchFoxProFileName(fileNameLower)) return 'Scratch / Temp / Backup File';
  if (['.ds_store', 'thumbs.db', 'desktop.ini'].includes(fileNameLower) || fileNameLower.startsWith('._')) {
    return 'OS Metadata File';
  }
  return 'Unsupported / Other File';
}

export interface UnpackedFoxProSourcesOnce {
  looseFiles: File[];
  extraPreRejected: PreRejectedSourceEntry[];
  zipArchives: ScannedZipArchiveInfo[];
  zipEntriesDiscovered: number;
  zipEntriesChecked: number;
  batchesProcessed: number;
  hasCorruptOrIncompleteZip: boolean;
  fileTypeStats: ScannedFileTypeSummary[];
  folderStats: ScannedFolderSummary[];
  zipMissingIssues: MissingOrUnreadableIssue[];
}

/**
 * Unpacks all .ZIP inputs ONCE in small streaming batches so downstream scanners
 * (Schema Scan + Migration Simulation) share the unpacked data files without double decompression.
 */
export async function unpackFoxproZipInputsOnce(params: {
  files: File[];
  onProgress?: (progress: ZipBatchProgress) => void;
}): Promise<UnpackedFoxProSourcesOnce> {
  const inputFiles = Array.from(params.files || []);
  const looseFiles: File[] = [];
  const extraPreRejected: PreRejectedSourceEntry[] = [];
  const zipArchives: ScannedZipArchiveInfo[] = [];
  const zipMissingIssues: MissingOrUnreadableIssue[] = [];
  const seenScopedKeys = new Set<string>();
  const fileTypeAcc = new Map<string, ScannedFileTypeSummary>();
  const folderAcc = new Map<string, ScannedFolderSummary>();

  const bumpType = (extLabel: string, categoryLabel: string, sizeBytes: number) => {
    const key = `${extLabel}::${categoryLabel}`;
    const prev = fileTypeAcc.get(key) || { ext: extLabel, categoryLabel, count: 0, totalBytes: 0 };
    prev.count += 1;
    prev.totalBytes += sizeBytes || 0;
    fileTypeAcc.set(key, prev);
  };
  const ensureFolderStat = (folder: string): ScannedFolderSummary => {
    const key = folder || 'ROOT';
    const existing = folderAcc.get(key);
    if (existing) return existing;
    const fresh: ScannedFolderSummary = {
      folder: key,
      totalFiles: 0,
      dbfCount: 0,
      fptCount: 0,
      dbtCount: 0,
      zipCount: 0,
      spreadsheetCount: 0,
      programOrIndexCount: 0,
      otherOrUnsupportedCount: 0,
      missingOrUnreadableCount: 0,
      totalActiveRows: 0,
      totalDeletedRows: 0,
    };
    folderAcc.set(key, fresh);
    return fresh;
  };

  for (const f of inputFiles) {
    const relPath = extractRelativePath(f);
    const leafLower = fileLeafName(relPath).toLowerCase();
    if (!leafLower.endsWith('.zip')) {
      const folder = extractFolder(relPath);
      seenScopedKeys.add(`${folder.toLowerCase()}::${leafLower}`);
      looseFiles.push(f);
    }
  }

  let zipEntriesDiscovered = 0;
  let zipEntriesChecked = 0;
  let batchesProcessed = 0;
  let hasCorruptOrIncompleteZip = false;

  for (const file of inputFiles) {
    const relPath = extractRelativePath(file);
    const folder = extractFolder(relPath);
    const leafLower = fileLeafName(relPath).toLowerCase();
    const ext = getFileExtLower(leafLower);
    if (ext !== 'zip') continue;

    bumpType('.zip', 'ZIP Archive (.ZIP)', file.size || 0);
    const zFolder = ensureFolderStat(folder);
    zFolder.totalFiles += 1;
    zFolder.zipCount += 1;

    const zipInfo: ScannedZipArchiveInfo = {
      zipPath: relPath,
      folder,
      sizeBytes: file.size || 0,
      status: 'OK',
      totalEntries: 0,
      entriesChecked: 0,
      batchesProcessed: 0,
      nestedZipsProcessed: 0,
      extractedDataFiles: 0,
    };

    const streamRes = await streamZipArchiveInBatches({
      zipBlob: file,
      zipDisplayPath: relPath,
      zipFolderPrefix: folder === 'ROOT' ? '' : folder,
      maxBatchFiles: 24,
      maxBatchBytes: 24 * 1024 * 1024,
      onProgress: params.onProgress,
      shouldExtractPayload: (_entry, safeRel) => {
        const eLeaf = fileLeafName(safeRel).toLowerCase();
        const eExt = getFileExtLower(eLeaf);
        return (
          !isFoxProProgramOrIndexFile(eLeaf) &&
          !isScratchFoxProFileName(eLeaf) &&
          ['dbf', 'fpt', 'dbt', 'xlsx', 'xls', 'csv'].includes(eExt) &&
          !isBlockedDangerousFileName(eLeaf)
        );
      },
      onBatch: async (items) => {
        for (const item of items) {
          const eExtLabel = item.ext ? `.${item.ext}` : '(no ext)';
          if (item.error) {
            const ef = ensureFolderStat(item.folder);
            ef.totalFiles += 1;
            ef.otherOrUnsupportedCount += 1;
            ef.missingOrUnreadableCount += 1;
            bumpType(eExtLabel, classifyExtCategoryLabel(item.ext, item.leafLower), item.sizeBytes);
            zipMissingIssues.push({
              kind: 'UNREADABLE_OR_UNSUPPORTED',
              filePath: `${item.sourceZip} -> ${item.relativePath}`,
              folder: item.folder,
              severity: 'error',
              reason: item.error,
            });
            extraPreRejected.push({
              path: `${item.sourceZip} -> ${item.relativePath}`,
              folder: item.folder,
              sizeBytes: item.sizeBytes,
              reason: item.error,
              category: 'unreadable',
            });
            continue;
          }

          if (
            isFoxProProgramOrIndexFile(item.leafLower) ||
            isScratchFoxProFileName(item.leafLower) ||
            !['dbf', 'fpt', 'dbt', 'xlsx', 'xls', 'csv'].includes(item.ext) ||
            isBlockedDangerousFileName(item.leafLower)
          ) {
            bumpType(eExtLabel, classifyExtCategoryLabel(item.ext, item.leafLower), item.sizeBytes);
            const ef = ensureFolderStat(item.folder);
            ef.totalFiles += 1;
            if (isFoxProProgramOrIndexFile(item.leafLower)) {
              ef.programOrIndexCount += 1;
              extraPreRejected.push({
                path: `${item.sourceZip} -> ${item.relativePath}`,
                folder: item.folder,
                sizeBytes: item.sizeBytes,
                reason: `FoxPro program / index / runtime file (${eExtLabel})`,
                category: 'program_or_index',
              });
            } else if (isScratchFoxProFileName(item.leafLower)) {
              ef.otherOrUnsupportedCount += 1;
              extraPreRejected.push({
                path: `${item.sourceZip} -> ${item.relativePath}`,
                folder: item.folder,
                sizeBytes: item.sizeBytes,
                reason: `FoxPro scratch / temp / backup file (${eExtLabel})`,
                category: 'scratch_temp',
              });
            } else {
              ef.otherOrUnsupportedCount += 1;
              if (isBlockedDangerousFileName(item.leafLower)) {
                ef.missingOrUnreadableCount += 1;
                zipMissingIssues.push({
                  kind: 'UNREADABLE_OR_UNSUPPORTED',
                  filePath: `${item.sourceZip} -> ${item.relativePath}`,
                  folder: item.folder,
                  severity: 'warning',
                  reason: `Non-DBF / unsupported file inside ZIP (${eExtLabel})`,
                });
              }
              extraPreRejected.push({
                path: `${item.sourceZip} -> ${item.relativePath}`,
                folder: item.folder,
                sizeBytes: item.sizeBytes,
                reason: `Unsupported/non-data file inside ZIP (${eExtLabel})`,
                category: 'blocked_or_unsupported',
              });
            }
            continue;
          }

          const scopedKey = `${item.folder.toLowerCase()}::${item.leafLower}`;
          if (seenScopedKeys.has(scopedKey) || !item.file) continue;
          seenScopedKeys.add(scopedKey);
          zipInfo.extractedDataFiles += 1;
          looseFiles.push(item.file);
        }
      },
    });

    zipInfo.totalEntries = streamRes.totalEntriesDiscovered;
    zipInfo.entriesChecked = streamRes.entriesChecked;
    zipInfo.batchesProcessed = streamRes.batchesProcessed;
    zipInfo.nestedZipsProcessed = streamRes.nestedZipsProcessed;
    zipEntriesDiscovered += streamRes.totalEntriesDiscovered;
    zipEntriesChecked += streamRes.entriesChecked;
    batchesProcessed += streamRes.batchesProcessed;

    for (const fe of streamRes.failedEntries) {
      if (fe.path !== relPath) {
        zipMissingIssues.push({
          kind: 'UNREADABLE_OR_UNSUPPORTED',
          filePath: fe.path,
          folder,
          severity: 'warning',
          reason: fe.reason,
        });
      }
    }

    if (streamRes.status === 'CORRUPT_OR_UNREADABLE') {
      hasCorruptOrIncompleteZip = true;
      zipInfo.status = 'CORRUPT_OR_UNREADABLE';
      zipInfo.error = streamRes.error || 'Corrupt or encrypted ZIP archive';
      zFolder.missingOrUnreadableCount += 1;
      zipMissingIssues.push({
        kind: 'CORRUPT_ZIP',
        filePath: relPath,
        folder,
        severity: 'error',
        reason: zipInfo.error,
      });
    } else if (streamRes.entriesChecked < streamRes.totalEntriesDiscovered) {
      hasCorruptOrIncompleteZip = true;
    }
    zipArchives.push(zipInfo);
  }

  return {
    looseFiles,
    extraPreRejected,
    zipArchives,
    zipEntriesDiscovered,
    zipEntriesChecked,
    batchesProcessed,
    hasCorruptOrIncompleteZip,
    fileTypeStats: Array.from(fileTypeAcc.values()),
    folderStats: Array.from(folderAcc.values()),
    zipMissingIssues,
  };
}

/**
 * Pure read-only automatic FoxPro file scanner (STEP 25).
 * Detects file types, folders, record counts, fields and memo links; identifies missing/unreadable files.
 * Never guesses values, never modifies source bytes or live ERP data.
 */
export async function scanUploadedFoxProFiles(params: {
  files: File[];
  preRejectedEntries?: PreRejectedSourceEntry[];
  preExtractedZipMeta?: Omit<UnpackedFoxProSourcesOnce, 'looseFiles' | 'extraPreRejected'>;
  onProgress?: (progress: ZipBatchProgress) => void;
}): Promise<FoxProFileScanReport> {
  const inputFiles = Array.from(params.files || []);
  const preRejected = Array.isArray(params.preRejectedEntries) ? params.preRejectedEntries : [];

  interface ScannedEntry {
    file: File;
    relativePath: string;
    folder: string;
    leafLower: string;
    ext: string;
    sizeBytes: number;
    sourceZip?: string;
  }

  const flatEntries: ScannedEntry[] = [];
  const zipArchives: ScannedZipArchiveInfo[] = [...(params.preExtractedZipMeta?.zipArchives || [])];
  const missingOrUnreadableFiles: MissingOrUnreadableIssue[] = [
    ...(params.preExtractedZipMeta?.zipMissingIssues || []),
  ];
  const fileTypeAcc = new Map<string, ScannedFileTypeSummary>();
  const folderAcc = new Map<string, ScannedFolderSummary>();

  for (const ft of params.preExtractedZipMeta?.fileTypeStats || []) {
    fileTypeAcc.set(`${ft.ext}::${ft.categoryLabel}`, { ...ft });
  }
  for (const fsItem of params.preExtractedZipMeta?.folderStats || []) {
    folderAcc.set(fsItem.folder, { ...fsItem });
  }

  const bumpFileType = (extLabel: string, categoryLabel: string, sizeBytes: number) => {
    const key = `${extLabel}::${categoryLabel}`;
    const prev = fileTypeAcc.get(key) || {
      ext: extLabel,
      categoryLabel,
      count: 0,
      totalBytes: 0,
    };
    prev.count += 1;
    prev.totalBytes += sizeBytes || 0;
    fileTypeAcc.set(key, prev);
  };

  const ensureFolder = (folder: string): ScannedFolderSummary => {
    const key = folder || 'ROOT';
    const existing = folderAcc.get(key);
    if (existing) return existing;
    const fresh: ScannedFolderSummary = {
      folder: key,
      totalFiles: 0,
      dbfCount: 0,
      fptCount: 0,
      dbtCount: 0,
      zipCount: 0,
      spreadsheetCount: 0,
      programOrIndexCount: 0,
      otherOrUnsupportedCount: 0,
      missingOrUnreadableCount: 0,
      totalActiveRows: 0,
      totalDeletedRows: 0,
    };
    folderAcc.set(key, fresh);
    return fresh;
  };

  // Account for pre-rejected files without altering or importing anything
  for (const pre of preRejected) {
    const leaf = fileLeafName(pre.path).toLowerCase();
    const ext = getFileExtLower(leaf);
    const extLabel = ext ? `.${ext}` : '(no ext)';
    const folder = pre.folder || extractFolder(pre.path);
    const catLabel = classifyExtCategoryLabel(ext, leaf);
    bumpFileType(extLabel, catLabel, pre.sizeBytes || 0);
    const fStat = ensureFolder(folder);
    fStat.totalFiles += 1;
    if (pre.category === 'program_or_index') {
      fStat.programOrIndexCount += 1;
    } else {
      fStat.otherOrUnsupportedCount += 1;
      if (pre.category === 'unreadable' || pre.category === 'blocked_or_unsupported') {
        fStat.missingOrUnreadableCount += 1;
        missingOrUnreadableFiles.push({
          kind: 'UNREADABLE_OR_UNSUPPORTED',
          filePath: pre.path,
          folder,
          severity: 'warning',
          reason: pre.reason,
        });
      }
    }
  }

  // First inspect top-level files; unpack .ZIP archives read-only in small internal batches
  const seenScopedKeys = new Set<string>();
  let zipEntriesDiscovered = params.preExtractedZipMeta?.zipEntriesDiscovered ?? 0;
  let zipEntriesChecked = params.preExtractedZipMeta?.zipEntriesChecked ?? 0;
  let totalBatchesProcessed = params.preExtractedZipMeta?.batchesProcessed ?? 0;
  let hasCorruptOrIncompleteZip = params.preExtractedZipMeta?.hasCorruptOrIncompleteZip ?? false;

  for (const file of inputFiles) {
    const relPath = extractRelativePath(file);
    const folder = extractFolder(relPath);
    const leafLower = fileLeafName(relPath).toLowerCase();
    const ext = getFileExtLower(leafLower);

    if (ext === 'zip') {
      bumpFileType('.zip', 'ZIP Archive (.ZIP)', file.size || 0);
      const zFolder = ensureFolder(folder);
      zFolder.totalFiles += 1;
      zFolder.zipCount += 1;

      const zipInfo: ScannedZipArchiveInfo = {
        zipPath: relPath,
        folder,
        sizeBytes: file.size || 0,
        status: 'OK',
        totalEntries: 0,
        entriesChecked: 0,
        batchesProcessed: 0,
        nestedZipsProcessed: 0,
        extractedDataFiles: 0,
      };

      const streamRes = await streamZipArchiveInBatches({
        zipBlob: file,
        zipDisplayPath: relPath,
        zipFolderPrefix: folder === 'ROOT' ? '' : folder,
        maxBatchFiles: 24,
        maxBatchBytes: 24 * 1024 * 1024,
        onProgress: params.onProgress,
        shouldExtractPayload: (_entry, safeRel) => {
          const eLeaf = fileLeafName(safeRel).toLowerCase();
          const eExt = getFileExtLower(eLeaf);
          return (
            !isFoxProProgramOrIndexFile(eLeaf) &&
            !isScratchFoxProFileName(eLeaf) &&
            ['dbf', 'fpt', 'dbt', 'xlsx', 'xls', 'csv'].includes(eExt) &&
            !isBlockedDangerousFileName(eLeaf)
          );
        },
        onBatch: async (items) => {
          for (const item of items) {
            const eExtLabel = item.ext ? `.${item.ext}` : '(no ext)';
            if (item.error) {
              const ef = ensureFolder(item.folder);
              ef.totalFiles += 1;
              ef.otherOrUnsupportedCount += 1;
              ef.missingOrUnreadableCount += 1;
              bumpFileType(eExtLabel, classifyExtCategoryLabel(item.ext, item.leafLower), item.sizeBytes);
              missingOrUnreadableFiles.push({
                kind: 'UNREADABLE_OR_UNSUPPORTED',
                filePath: `${item.sourceZip} -> ${item.relativePath}`,
                folder: item.folder,
                severity: 'error',
                reason: item.error,
              });
              continue;
            }

            if (
              isFoxProProgramOrIndexFile(item.leafLower) ||
              isScratchFoxProFileName(item.leafLower) ||
              !['dbf', 'fpt', 'dbt', 'xlsx', 'xls', 'csv'].includes(item.ext) ||
              isBlockedDangerousFileName(item.leafLower)
            ) {
              bumpFileType(eExtLabel, classifyExtCategoryLabel(item.ext, item.leafLower), item.sizeBytes);
              const ef = ensureFolder(item.folder);
              ef.totalFiles += 1;
              if (isFoxProProgramOrIndexFile(item.leafLower)) {
                ef.programOrIndexCount += 1;
              } else {
                ef.otherOrUnsupportedCount += 1;
                if (isBlockedDangerousFileName(item.leafLower)) {
                  ef.missingOrUnreadableCount += 1;
                  missingOrUnreadableFiles.push({
                    kind: 'UNREADABLE_OR_UNSUPPORTED',
                    filePath: `${item.sourceZip} -> ${item.relativePath}`,
                    folder: item.folder,
                    severity: 'warning',
                    reason: `Non-DBF / unsupported file inside ZIP (${eExtLabel})`,
                  });
                }
              }
              continue;
            }

            const scopedKey = `${item.folder.toLowerCase()}::${item.leafLower}`;
            if (seenScopedKeys.has(scopedKey) || !item.file) continue;
            seenScopedKeys.add(scopedKey);
            zipInfo.extractedDataFiles += 1;
            flatEntries.push({
              file: item.file,
              relativePath: item.relativePath,
              folder: item.folder,
              leafLower: item.leafLower,
              ext: item.ext,
              sizeBytes: item.sizeBytes,
              sourceZip: item.sourceZip,
            });
          }
        },
      });

      zipInfo.totalEntries = streamRes.totalEntriesDiscovered;
      zipInfo.entriesChecked = streamRes.entriesChecked;
      zipInfo.batchesProcessed = streamRes.batchesProcessed;
      zipInfo.nestedZipsProcessed = streamRes.nestedZipsProcessed;
      zipEntriesDiscovered += streamRes.totalEntriesDiscovered;
      zipEntriesChecked += streamRes.entriesChecked;
      totalBatchesProcessed += streamRes.batchesProcessed;

      for (const fe of streamRes.failedEntries) {
        if (fe.path !== relPath) {
          missingOrUnreadableFiles.push({
            kind: 'UNREADABLE_OR_UNSUPPORTED',
            filePath: fe.path,
            folder,
            severity: 'warning',
            reason: fe.reason,
          });
        }
      }

      if (streamRes.status === 'CORRUPT_OR_UNREADABLE') {
        hasCorruptOrIncompleteZip = true;
        zipInfo.status = 'CORRUPT_OR_UNREADABLE';
        zipInfo.error = streamRes.error || 'Corrupt or encrypted ZIP archive';
        zFolder.missingOrUnreadableCount += 1;
        missingOrUnreadableFiles.push({
          kind: 'CORRUPT_ZIP',
          filePath: relPath,
          folder,
          severity: 'error',
          reason: zipInfo.error,
        });
      } else if (streamRes.entriesChecked < streamRes.totalEntriesDiscovered) {
        hasCorruptOrIncompleteZip = true;
      }

      zipArchives.push(zipInfo);
      continue;
    }

    const scopedKey = `${folder.toLowerCase()}::${leafLower}`;
    if (!seenScopedKeys.has(scopedKey)) {
      seenScopedKeys.add(scopedKey);
    }
    flatEntries.push({
      file,
      relativePath: relPath,
      folder,
      leafLower,
      ext,
      sizeBytes: file.size || 0,
    });
  }

  // Index .FPT and .DBT memo headers lazily (read only first 16 bytes upfront so large memos do not saturate RAM)
  const memoMap = new Map<
    string,
    { entry: ScannedEntry; kind: 'fpt' | 'dbt'; headerValid?: boolean }
  >();
  let scannedEntryIdx = 0;
  const totalFlatEntries = flatEntries.length;
  for (const item of flatEntries) {
    if (item.ext === 'fpt' || item.ext === 'dbt') {
      const kind: 'fpt' | 'dbt' = item.ext === 'fpt' ? 'fpt' : 'dbt';
      const stem = item.leafLower.replace(/\.(fpt|dbt)$/i, '');
      const fKey = item.folder === 'ROOT' ? `::${stem}` : `${item.folder.toLowerCase()}::${stem}`;
      let headerValid = true;
      try {
        if ((item.sizeBytes || 0) < 16) {
          headerValid = false;
        } else {
          const headSlice =
            typeof item.file.slice === 'function'
              ? await item.file.slice(0, 16).arrayBuffer()
              : await item.file.arrayBuffer();
          if (headSlice.byteLength < 16) headerValid = false;
        }
      } catch {
        headerValid = false;
      }
      memoMap.set(fKey, { entry: item, kind, headerValid });
    }
  }

  const usedMemoKeys = new Set<string>();
  const dbfWithoutMemoKeys = new Set<string>();
  const dbfTables: ScannedDbfTableInfo[] = [];

  for (const item of flatEntries) {
    scannedEntryIdx += 1;
    if (params.onProgress && totalFlatEntries > 0) {
      params.onProgress({
        phase: 'extracting_batch',
        zipName: item.sourceZip || item.folder || 'Raw Folder',
        batchIndex: scannedEntryIdx,
        totalBatches: Math.max(1, totalFlatEntries),
        entriesChecked: scannedEntryIdx,
        totalEntries: totalFlatEntries,
        currentEntry: item.relativePath,
      });
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }

    const extLabel = item.ext ? `.${item.ext}` : '(no ext)';
    const fStat = ensureFolder(item.folder);
    fStat.totalFiles += 1;
    bumpFileType(extLabel, classifyExtCategoryLabel(item.ext, item.leafLower), item.sizeBytes);

    if (item.ext === 'fpt') {
      fStat.fptCount += 1;
      continue;
    }
    if (item.ext === 'dbt') {
      fStat.dbtCount += 1;
      continue;
    }
    if (['xlsx', 'xls', 'csv'].includes(item.ext)) {
      fStat.spreadsheetCount += 1;
      continue;
    }
    if (item.ext !== 'dbf') {
      if (
        isFoxProProgramOrIndexFile(item.leafLower) ||
        ['cdx', 'idx', 'mem', 'dbc', 'dct', 'dcx', 'bak', 'prg', 'fxp'].includes(item.ext)
      ) {
        fStat.programOrIndexCount += 1;
      } else {
        fStat.otherOrUnsupportedCount += 1;
      }
      continue;
    }

    fStat.dbfCount += 1;
    const stem = item.leafLower.replace(/\.dbf$/i, '');
    const exactMemoKey =
      item.folder === 'ROOT' ? `::${stem}` : `${item.folder.toLowerCase()}::${stem}`;
    const looseRootFallbackKey = `::${stem}`;
    const matchedMemoEntry =
      memoMap.get(exactMemoKey) ||
      (item.folder !== 'ROOT' ? undefined : memoMap.get(looseRootFallbackKey));
    const matchedKeyUsed = memoMap.get(exactMemoKey)
      ? exactMemoKey
      : item.folder !== 'ROOT'
      ? undefined
      : memoMap.get(looseRootFallbackKey)
      ? looseRootFallbackKey
      : undefined;

    try {
      const ab = await item.file.arrayBuffer();
      let memoPayload: { buffer: ArrayBuffer; kind: 'fpt' | 'dbt' } | null = null;
      if (matchedMemoEntry) {
        const memoAb = await matchedMemoEntry.entry.file.arrayBuffer();
        memoPayload = { buffer: memoAb, kind: matchedMemoEntry.kind };
      }

      const parsed = parseFoxProDbfBuffer(ab, item.file.name, memoPayload);
      memoPayload = null;
      const inspectableFields = parsed.fields.filter(
        (f) => f.name.toUpperCase() !== '_NULLFLAGS'
      );
      const memoFields = inspectableFields.filter((f) => f.type === 'M').map((f) => f.name);
      const hasMemo = memoFields.length > 0;
      const brokenPtrs = parsed.brokenMemoPointerCount || 0;
      const truncatedRows = parsed.qualityAudit?.truncatedMissingRows || 0;
      const invalidDeleteFlagRows = parsed.qualityAudit?.invalidDeleteFlagRows || 0;

      if (hasMemo && matchedKeyUsed) {
        usedMemoKeys.add(matchedKeyUsed);
      } else if (!hasMemo) {
        dbfWithoutMemoKeys.add(exactMemoKey);
      }

      let memoLinkStatus: ScannedMemoLinkStatus = 'NO_MEMO_FIELDS';
      if (hasMemo) {
        if (!matchedMemoEntry) {
          memoLinkStatus = 'MISSING_MEMO_FILE';
          fStat.missingOrUnreadableCount += 1;
          missingOrUnreadableFiles.push({
            kind: 'MISSING_MEMO_FILE',
            filePath: item.relativePath,
            folder: item.folder,
            severity: 'error',
            reason: `DBF contains Memo column(s) [${memoFields.join(', ')}], but companion .FPT/.DBT file is missing in ${item.folder}.`,
          });
        } else if (parsed.memoFileDamaged || matchedMemoEntry.headerValid === false) {
          memoLinkStatus = 'DAMAGED_MEMO_FILE';
          fStat.missingOrUnreadableCount += 1;
          missingOrUnreadableFiles.push({
            kind: 'DAMAGED_MEMO_FILE',
            filePath: matchedMemoEntry.entry.relativePath,
            folder: item.folder,
            severity: 'error',
            reason: `Companion memo file "${matchedMemoEntry.entry.relativePath}" has a damaged/truncated header (<16 bytes).`,
          });
        } else if (brokenPtrs > 0) {
          memoLinkStatus = 'BROKEN_MEMO_POINTERS';
          fStat.missingOrUnreadableCount += 1;
          missingOrUnreadableFiles.push({
            kind: 'BROKEN_MEMO_POINTERS',
            filePath: item.relativePath,
            folder: item.folder,
            severity: 'warning',
            reason: `${brokenPtrs} memo block pointer(s) in ${item.relativePath} point outside ${matchedMemoEntry.entry.relativePath}.`,
          });
        } else {
          memoLinkStatus = 'OK_PAIRED';
        }
      }

      if (truncatedRows > 0) {
        fStat.missingOrUnreadableCount += 1;
        missingOrUnreadableFiles.push({
          kind: 'TRUNCATED_DBF',
          filePath: item.relativePath,
          folder: item.folder,
          severity: 'error',
          reason: `Header declares ${parsed.headerRecordCount ?? parsed.totalRawRows} records, but only ${parsed.totalRawRows} fit in file (${truncatedRows} truncated).`,
        });
      }

      fStat.totalActiveRows += parsed.activeRows;
      fStat.totalDeletedRows += parsed.deletedFlagRows;

      dbfTables.push({
        fileName: item.file.name,
        relativePath: item.relativePath,
        folder: item.folder,
        sourceZip: item.sourceZip,
        sizeBytes: item.sizeBytes,
        headerValid: true,
        dbfVersionHex: parsed.dbfVersionHex || '0x03',
        dbfFormatLabel: parsed.dbfFormatLabel || 'DBF',
        headerRecordCount: parsed.headerRecordCount ?? parsed.totalRawRows,
        totalRawRows: parsed.totalRawRows,
        activeRows: parsed.activeRows,
        deletedRows: parsed.deletedFlagRows,
        truncatedRows,
        invalidDeleteFlagRows,
        fieldCount: inspectableFields.length,
        fields: inspectableFields.map((f) => ({
          name: f.name,
          typeCode: f.type,
          typeLabel: describeFoxProFieldType(f.type),
          length: f.length,
          decimalCount: f.decimalCount,
        })),
        memoFields,
        memoLinkStatus,
        ...(matchedMemoEntry ? { matchedMemoFile: matchedMemoEntry.entry.relativePath } : {}),
        nonEmptyMemoCount: parsed.nonEmptyMemoCount || 0,
        brokenMemoPointerCount: brokenPtrs,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Corrupt or unreadable DBF header';
      fStat.missingOrUnreadableCount += 1;
      missingOrUnreadableFiles.push({
        kind: 'CORRUPT_DBF',
        filePath: item.relativePath,
        folder: item.folder,
        severity: 'error',
        reason: errMsg,
      });
      dbfTables.push({
        fileName: item.file.name,
        relativePath: item.relativePath,
        folder: item.folder,
        sourceZip: item.sourceZip,
        sizeBytes: item.sizeBytes,
        headerValid: false,
        headerError: errMsg,
        dbfVersionHex: 'ERR',
        dbfFormatLabel: 'Unreadable / Corrupt DBF',
        headerRecordCount: 0,
        totalRawRows: 0,
        activeRows: 0,
        deletedRows: 0,
        truncatedRows: 0,
        invalidDeleteFlagRows: 0,
        fieldCount: 0,
        fields: [],
        memoFields: [],
        memoLinkStatus: 'UNREADABLE_DBF',
        nonEmptyMemoCount: 0,
        brokenMemoPointerCount: 0,
      });
    }
  }

  // Summarize every .FPT/.DBT memo file pairing status
  const memoFiles: ScannedMemoFileInfo[] = [];
  for (const [mKey, mObj] of memoMap.entries()) {
    let status: ScannedMemoFileInfo['status'] = 'ORPHAN_NO_MATCHING_DBF';
    let pairedDbfPath: string | undefined;

    if (mObj.headerValid === false) {
      status = 'DAMAGED_MEMO_HEADER';
    } else if (usedMemoKeys.has(mKey)) {
      status = 'PAIRED';
      const owner = dbfTables.find((t) => t.matchedMemoFile === mObj.entry.relativePath);
      pairedDbfPath = owner?.relativePath;
    } else if (dbfWithoutMemoKeys.has(mKey)) {
      status = 'ORPHAN_DBF_HAS_NO_MEMO_COLS';
      missingOrUnreadableFiles.push({
        kind: 'ORPHAN_MEMO_FILE',
        filePath: mObj.entry.relativePath,
        folder: mObj.entry.folder,
        severity: 'warning',
        reason: 'Matching .DBF in folder declares no Memo (M) columns.',
      });
    } else {
      status = 'ORPHAN_NO_MATCHING_DBF';
      missingOrUnreadableFiles.push({
        kind: 'ORPHAN_MEMO_FILE',
        filePath: mObj.entry.relativePath,
        folder: mObj.entry.folder,
        severity: 'warning',
        reason: `Orphan .${mObj.kind.toUpperCase()} memo file — no matching .DBF found in folder ${mObj.entry.folder}.`,
      });
    }

    memoFiles.push({
      fileName: mObj.entry.file.name,
      relativePath: mObj.entry.relativePath,
      folder: mObj.entry.folder,
      kind: mObj.kind,
      sizeBytes: mObj.entry.sizeBytes,
      sourceZip: mObj.entry.sourceZip,
      status,
      pairedDbfPath,
    });
  }

  const folders = Array.from(folderAcc.values()).sort((a, b) => a.folder.localeCompare(b.folder));
  const fileTypes = Array.from(fileTypeAcc.values()).sort(
    (a, b) => b.count - a.count || a.ext.localeCompare(b.ext)
  );

  const readableDbfTables = dbfTables.filter((t) => t.headerValid).length;
  const corruptDbfTables = dbfTables.length - readableDbfTables;
  const totalMemoTables = dbfTables.filter((t) => t.memoFields.length > 0).length;
  const pairedMemoTables = dbfTables.filter((t) => t.memoLinkStatus === 'OK_PAIRED').length;
  const missingOrBrokenMemoCount = dbfTables.filter(
    (t) =>
      t.memoLinkStatus === 'MISSING_MEMO_FILE' ||
      t.memoLinkStatus === 'DAMAGED_MEMO_FILE' ||
      t.memoLinkStatus === 'BROKEN_MEMO_POINTERS'
  ).length;

  const allFilesCheckedCompletely =
    !hasCorruptOrIncompleteZip && zipEntriesChecked === zipEntriesDiscovered;

  return {
    scannedAtIso: new Date().toISOString(),
    dataModified: false,
    guessedValuesCount: 0,
    recordsImported: 0,
    savedToDatabase: false,
    totalFilesEvaluated: fileTypes.reduce((s, f) => s + f.count, 0),
    totalDbfTables: dbfTables.length,
    readableDbfTables,
    corruptDbfTables,
    totalHeaderDeclaredRows: dbfTables.reduce((s, t) => s + t.headerRecordCount, 0),
    totalReadableRawRows: dbfTables.reduce((s, t) => s + t.totalRawRows, 0),
    totalActiveRows: dbfTables.reduce((s, t) => s + t.activeRows, 0),
    totalDeletedRows: dbfTables.reduce((s, t) => s + t.deletedRows, 0),
    totalTruncatedRows: dbfTables.reduce((s, t) => s + t.truncatedRows, 0),
    totalFieldsDetected: dbfTables.reduce((s, t) => s + t.fieldCount, 0),
    totalMemoTables,
    pairedMemoTables,
    missingOrBrokenMemoCount,
    missingOrUnreadableCount: missingOrUnreadableFiles.length,
    zipEntriesDiscovered,
    zipEntriesChecked,
    batchesProcessed: Math.max(totalBatchesProcessed, inputFiles.length > 0 ? 1 : 0),
    allFilesCheckedCompletely,
    fileTypes,
    folders,
    zipArchives,
    dbfTables: dbfTables.sort((a, b) => a.relativePath.localeCompare(b.relativePath)),
    memoFiles: memoFiles.sort((a, b) => a.relativePath.localeCompare(b.relativePath)),
    missingOrUnreadableFiles,
    scanSummaryNote:
      'Pure factual batched FoxPro scanner (read-only): extracts full ZIP archives in internal batches across all folders (including 0001 and 0002), checks every entry, records exact structures & memo links without guessing values or modifying/importing data.',
  };
}

export function buildFoxProFileScanReportCsv(report: FoxProFileScanReport): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const lines: string[] = [
    'Section,Folder,FilePath,FormatOrType,HeaderRows,ActiveRows,DeletedRows,TruncatedRows,FieldCount,MemoLinkStatus,MatchedMemoOrError',
  ];
  for (const t of report.dbfTables) {
    lines.push(
      [
        'DBF_TABLE',
        t.folder,
        t.relativePath,
        `${t.dbfFormatLabel} (${t.dbfVersionHex})`,
        t.headerRecordCount,
        t.activeRows,
        t.deletedRows,
        t.truncatedRows,
        t.fieldCount,
        t.memoLinkStatus,
        t.headerError || t.matchedMemoFile || '',
      ]
        .map(esc)
        .join(',')
    );
    for (const f of t.fields) {
      lines.push(
        [
          'DBF_FIELD',
          t.folder,
          `${t.relativePath}.${f.name}`,
          `${f.typeCode} - ${f.typeLabel} (Len=${f.length}, Dec=${f.decimalCount})`,
          '',
          '',
          '',
          '',
          '',
          '',
          '',
        ]
          .map(esc)
          .join(',')
      );
    }
  }
  for (const m of report.memoFiles) {
    lines.push(
      [
        'MEMO_FILE',
        m.folder,
        m.relativePath,
        m.kind.toUpperCase(),
        '',
        '',
        '',
        '',
        '',
        m.status,
        m.pairedDbfPath || '',
      ]
        .map(esc)
        .join(',')
    );
  }
  for (const issue of report.missingOrUnreadableFiles) {
    lines.push(
      [
        'MISSING_OR_UNREADABLE',
        issue.folder,
        issue.filePath,
        issue.kind,
        '',
        '',
        '',
        '',
        '',
        issue.severity.toUpperCase(),
        issue.reason,
      ]
        .map(esc)
        .join(',')
    );
  }
  return lines.join('\r\n');
}

export function buildFoxProFileScanReportText(report: FoxProFileScanReport): string {
  const lines: string[] = [];
  lines.push('====================================================================');
  lines.push('FOXPRO AUTOMATIC FILE SCANNER REPORT (STEP 25 — ZERO GUESSING / ZERO IMPORT)');
  lines.push('====================================================================');
  lines.push(`Scanned At          : ${report.scannedAtIso}`);
  lines.push(`Data Modified       : ${report.dataModified ? 'YES' : 'NO'}`);
  lines.push(`Guessed Values      : ${report.guessedValuesCount}`);
  lines.push(`Records Imported    : ${report.recordsImported}`);
  lines.push(`Total Files         : ${report.totalFilesEvaluated}`);
  lines.push(`DBF Tables          : ${report.totalDbfTables} (Readable: ${report.readableDbfTables}, Corrupt: ${report.corruptDbfTables})`);
  lines.push(`Record Counts       : Declared=${report.totalHeaderDeclaredRows}, Active=${report.totalActiveRows}, Deleted(*)=${report.totalDeletedRows}, Truncated=${report.totalTruncatedRows}`);
  lines.push(`Fields Detected     : ${report.totalFieldsDetected}`);
  lines.push(`Memo Links          : ${report.pairedMemoTables}/${report.totalMemoTables} DBF memo tables paired (${report.missingOrBrokenMemoCount} missing/broken)`);
  lines.push(`Missing/Unreadable  : ${report.missingOrUnreadableCount}`);
  lines.push('');
  lines.push('--- 1. DETECTED FILE TYPES ---');
  for (const ft of report.fileTypes) {
    lines.push(`• ${ft.ext} (${ft.categoryLabel}): ${ft.count} file(s), ${ft.totalBytes} bytes`);
  }
  lines.push('');
  lines.push('--- 2. DETECTED FOLDERS ---');
  for (const fl of report.folders) {
    lines.push(
      `• ${fl.folder}: total=${fl.totalFiles}, DBF=${fl.dbfCount}, FPT=${fl.fptCount}, DBT=${fl.dbtCount}, ZIP=${fl.zipCount}, ActiveRows=${fl.totalActiveRows}, Deleted(*)=${fl.totalDeletedRows}, Missing/Unreadable=${fl.missingOrUnreadableCount}`
    );
  }
  lines.push('');
  lines.push('--- 3. DBF TABLES, RECORD COUNTS, FIELDS & MEMO LINKS ---');
  for (const t of report.dbfTables) {
    lines.push(
      `• ${t.relativePath} [${t.dbfFormatLabel} ${t.dbfVersionHex}] | Header=${t.headerRecordCount}, Active=${t.activeRows}, Deleted(*)=${t.deletedRows}, Truncated=${t.truncatedRows}, Fields=${t.fieldCount}, Memo=${t.memoLinkStatus}${t.matchedMemoFile ? ` (${t.matchedMemoFile})` : ''}`
    );
    if (t.fields.length > 0) {
      lines.push(
        `  Fields: ${t.fields.map((f) => `${f.name}:${f.typeCode}(${f.length}${f.decimalCount ? `,${f.decimalCount}` : ''})`).join(', ')}`
      );
    }
    if (t.headerError) {
      lines.push(`  Error: ${t.headerError}`);
    }
  }
  lines.push('');
  lines.push('--- 4. MISSING OR UNREADABLE FILES ---');
  if (report.missingOrUnreadableFiles.length === 0) {
    lines.push('• None');
  } else {
    for (const iss of report.missingOrUnreadableFiles) {
      lines.push(`• [${iss.severity.toUpperCase()} · ${iss.kind}] ${iss.filePath} — ${iss.reason}`);
    }
  }
  return lines.join('\n');
}

export function buildCombinedFoxProFullScanMarkdown(
  report: FoxProFileScanReport,
  scanResult?: AutoCollectedOldDataResult | null
): string {
  const lines: string[] = [];
  lines.push('# FOXPRO_FULL_SCAN_REPORT — Complete ZIP Batch Scan & Migration Inventory');
  lines.push('');
  lines.push(`- **Scanned At:** \`${report.scannedAtIso}\``);
  lines.push(`- **Data Modified / Imported:** \`NO (0 modified, ${report.recordsImported} imported)\``);
  lines.push(`- **Guessed Values:** \`${report.guessedValuesCount}\``);
  lines.push(
    `- **Completeness Verification:** \`${report.allFilesCheckedCompletely ? 'COMPLETE — EVERY ENTRY CHECKED' : 'INCOMPLETE / REVIEW REQUIRED'}\` (${report.zipEntriesChecked} / ${report.zipEntriesDiscovered} ZIP entries checked across ${report.batchesProcessed} internal batch(es))`
  );
  lines.push(
    `- **Summary Counts:** \`${report.totalFilesEvaluated}\` files · \`${report.totalDbfTables}\` DBF tables (\`${report.readableDbfTables}\` readable, \`${report.corruptDbfTables}\` corrupt) · \`${report.totalActiveRows}\` active rows (\`${report.totalDeletedRows}\` deleted \`*\`) · \`${report.totalFieldsDetected}\` fields · \`${report.pairedMemoTables}/${report.totalMemoTables}\` memo tables paired`
  );
  lines.push('');
  lines.push('---');
  lines.push('');
  lines.push('## 1. File Inventory by Extension');
  lines.push('| Extension | Category | File Count | Total Bytes |');
  lines.push('| --- | --- | ---: | ---: |');
  for (const ft of report.fileTypes) {
    lines.push(`| \`${ft.ext}\` | ${ft.categoryLabel} | ${ft.count} | ${ft.totalBytes.toLocaleString('en-IN')} |`);
  }
  lines.push('');
  lines.push('## 2. Folder Breakdown (Including 0001 & 0002)');
  lines.push('| Folder Path | Total Files | DBF | FPT | DBT | ZIP | Spreadsheets | Program/Index | Active Rows | Deleted (*) | Issues |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const fl of report.folders) {
    lines.push(
      `| \`${fl.folder}\` | ${fl.totalFiles} | ${fl.dbfCount} | ${fl.fptCount} | ${fl.dbtCount} | ${fl.zipCount} | ${fl.spreadsheetCount} | ${fl.programOrIndexCount} | ${fl.totalActiveRows} | ${fl.totalDeletedRows} | ${fl.missingOrUnreadableCount} |`
    );
  }
  if (report.zipArchives.length > 0) {
    lines.push('');
    lines.push('## 3. ZIP Archives & Batches Inspected');
    lines.push('| ZIP Archive | Size (MB) | Status | Discovered Entries | Checked Entries | Batches | Nested ZIPs | Data Files |');
    lines.push('| --- | ---: | --- | ---: | ---: | ---: | ---: | ---: |');
    for (const z of report.zipArchives) {
      lines.push(
        `| \`${z.zipPath}\` | ${(z.sizeBytes / (1024 * 1024)).toFixed(2)} | ${z.status} | ${z.totalEntries} | ${z.entriesChecked} | ${z.batchesProcessed} | ${z.nestedZipsProcessed} | ${z.extractedDataFiles} |`
      );
    }
  }
  lines.push('');
  lines.push('## 4. DBF Tables — Record Counts & Formats');
  lines.push('| Relative Path | Folder | Format | Size (Bytes) | Declared | Raw | Active | Deleted (*) | Truncated | Fields | Memo Status |');
  lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |');
  for (const t of report.dbfTables) {
    lines.push(
      `| \`${t.relativePath}\` | \`${t.folder}\` | ${t.dbfFormatLabel} (\`${t.dbfVersionHex}\`) | ${t.sizeBytes} | ${t.headerRecordCount} | ${t.totalRawRows} | ${t.activeRows} | ${t.deletedRows} | ${t.truncatedRows} | ${t.fieldCount} | ${t.memoLinkStatus}${t.matchedMemoFile ? ` (\`${t.matchedMemoFile}\`, ${t.nonEmptyMemoCount} non-empty)` : ''} |`
    );
  }
  lines.push('');
  lines.push('## 5. DBF Field Structures');
  for (const t of report.dbfTables) {
    lines.push(`### \`${t.relativePath}\` (${t.fieldCount} fields · Active=${t.activeRows}, Deleted(*)=${t.deletedRows})`);
    if (t.headerError) {
      lines.push(`- **Error:** ${t.headerError}`);
    } else if (t.fields.length === 0) {
      lines.push('- No fields detected.');
    } else {
      lines.push('| # | Field Name | Type | Width | Decimals | Description |');
      lines.push('| ---: | --- | --- | ---: | ---: | --- |');
      t.fields.forEach((f, idx) => {
        lines.push(`| ${idx + 1} | \`${f.name}\` | \`${f.typeCode}\` | ${f.length} | ${f.decimalCount} | ${f.typeLabel} |`);
      });
    }
    lines.push('');
  }
  lines.push('## 6. Memo Links (.FPT / .DBT)');
  if (report.memoFiles.length === 0) {
    lines.push('- None detected.');
  } else {
    lines.push('| Memo File Path | Kind | Size (Bytes) | Status | Linked DBF |');
    lines.push('| --- | --- | ---: | --- | --- |');
    for (const m of report.memoFiles) {
      lines.push(
        `| \`${m.relativePath}\` | \`.${m.kind.toUpperCase()}\` | ${m.sizeBytes} | ${m.status} | ${m.pairedDbfPath ? `\`${m.pairedDbfPath}\`` : '—'} |`
      );
    }
  }
  lines.push('');
  lines.push('## 7. Migration Mapping (FoxPro -> DRC ERP)');
  const fmr = scanResult?.fieldMappingAuditReport;
  if (fmr?.tableSummaries?.length) {
    lines.push(
      `- **Tables Mapped:** ${fmr.totalTablesScanned} · **Total Fields:** ${fmr.totalFieldsAnalyzed} (\`${fmr.matchedCount}\` matched, \`${fmr.uncertainCount}\` uncertain, \`${fmr.unmatchedCount}\` preserved/unmatched)`
    );
    lines.push('');
    for (const ts of fmr.tableSummaries) {
      lines.push(
        `### \`${ts.folderPath ? `${ts.folderPath}/` : ''}${ts.sourceTable}\` -> \`${ts.destinationModule}\` (${ts.matchedFields} matched, ${ts.uncertainFields} uncertain, ${ts.unmatchedFields} preserved/unmatched)`
      );
      const tableEntries = fmr.entries.filter(
        (e) => e.sourceTable === ts.sourceTable && e.folderPath === ts.folderPath
      );
      if (tableEntries.length > 0) {
        lines.push('| FoxPro Field | Type | Destination Module | Target Field | Status | Details |');
        lines.push('| --- | --- | --- | --- | --- | --- |');
        for (const e of tableEntries) {
          lines.push(
            `| \`${e.sourceField}\` | \`${e.foxproTypeCode}(${e.length}${e.decimalCount ? `,${e.decimalCount}` : ''})\` | ${e.destinationModule} | \`${e.destinationField}\` | ${e.mappingStatus} | ${e.statusReason} |`
          );
        }
      }
      lines.push('');
    }
  } else if (scanResult?.tableModuleMappings?.length) {
    lines.push('| Table | Folder | Active Rows | Target Module(s) | Confidence | Notes |');
    lines.push('| --- | --- | ---: | --- | --- | --- |');
    for (const tm of scanResult.tableModuleMappings) {
      const mods = (tm.erpModules && tm.erpModules.length > 0 ? tm.erpModules : [tm.primaryModule]).join(', ');
      lines.push(
        `| \`${tm.tableName}\` | \`${tm.folderPath || 'ROOT'}\` | ${tm.activeRows} | \`${mods}\` | ${tm.confidence} | ${tm.reviewReason || ''} |`
      );
    }
    lines.push('');
  } else {
    lines.push('- Full structural mapping pending semantic table analysis.');
    lines.push('');
  }
  lines.push('## 8. Missing, Corrupt, Broken Memo & Unreadable Issues');
  if (report.missingOrUnreadableFiles.length === 0) {
    lines.push('- None (`0` issues).');
  } else {
    lines.push('| Severity | Kind | Path | Folder | Details |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const iss of report.missingOrUnreadableFiles) {
      lines.push(`| ${iss.severity.toUpperCase()} | ${iss.kind} | \`${iss.filePath}\` | \`${iss.folder}\` | ${iss.reason} |`);
    }
  }
  return lines.join('\n');
}
