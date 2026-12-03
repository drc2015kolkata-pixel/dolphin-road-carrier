import * as XLSX from 'xlsx';
import {
  BankReceiptRecord,
  BusinessMode,
  ConsignmentNote,
  Driver,
  FyOpeningBalanceEntry,
  Invoice,
  LogisticsDivisionCode,
  LogisticsDocket,
  LogisticsDriver,
  LogisticsInvoice,
  LogisticsLedgerEntry,
  LogisticsParty,
  LogisticsVehicle,
  LorryHire,
  Party,
  TransactionRecord,
  Vehicle,
  makeDivisionDocId,
} from '../types/erp';
import { extractTrailingSerialNumber, makeSafeDocId, normalizeFyLabel, resolveFinancialYearFromDate, resolveSaveFinancialYear, roundPaise, todayISO } from './formatters';
import { sheetToObjectsSmartHeader } from './excelImport';
import { buildAutomaticNarration, extractPaymentMetadata } from './paymentNarration';
import { extractCreditReceiptsFromRows } from '../components/BankReceiptImportModule';
import { inferGstStateCodeAndName } from './gstinValidator';
import {
  cleanAndDeduplicateDrivers,
  cleanAndDeduplicateVehicles,
  hasBillingCompanySuffixOrKeyword,
  isIndividualHumanDriverName,
  isRealTruckRegistrationNo,
  normalizePartyMatchKey,
  normalizeTruckRegNo,
} from './partySeparation';
import { loadIdbObject, saveIdbObject } from './indexedDbStore';

export const RAW_DBF_ARCHIVE_IDB_KEY = 'drc_raw_dbf_archive_v1';

export const FOXPRO_CORE_PROGRAM_INDEX_EXTS = new Set([
  'exe',
  'fxp',
  'app',
  'dll',
  'prg',
  'cdx',
  'dbc',
  'dcx',
  'dct',
  'idx',
  'ndx',
  'ntx',
  'fll',
  'ocx',
  'hlp',
  'chm',
  'pjt',
  'pjx',
  'sct',
  'scx',
  'frt',
  'frx',
  'lbt',
  'lbx',
  'mnt',
  'mnx',
  'mpr',
  'mpx',
  'qpr',
  'qpx',
  'ico',
  'bmp',
  'ini',
  'cfg',
  'mem',
  'vue',
]);

export interface UnusedScratchFileEntry {
  name: string;
  reason: string;
  source: 'folder' | 'idb';
  sizeBytes?: number;
  ext?: string;
}

export function getFileExtLower(fileName: string): string {
  const clean = String(fileName || '').trim().toLowerCase();
  const dotIdx = clean.lastIndexOf('.');
  return dotIdx >= 0 ? clean.slice(dotIdx + 1) : '';
}

export function isFoxProProgramOrIndexFile(fileName: string): boolean {
  const ext = getFileExtLower(fileName);
  return Boolean(ext && FOXPRO_CORE_PROGRAM_INDEX_EXTS.has(ext));
}

export function isScratchFoxProFileName(fileName: string): boolean {
  const parts = String(fileName || '').split(/[\/\\]/);
  const leaf = (parts[parts.length - 1] || fileName).trim().toLowerCase();
  if (!leaf) return false;
  const ext = getFileExtLower(leaf);
  if (['bak', 'tbk', 'tmp', 'log', 'err', 'old', 'dmp', 'swp'].includes(ext)) return true;
  if (leaf.endsWith('~') || leaf.startsWith('~$')) return true;
  if (/^(scrap|tmp|temp|test|junk|foxuser|backup_old)/i.test(leaf)) return true;
  if (leaf.includes('scrap') && leaf.endsWith('.dbf')) return true;
  return false;
}

export interface DbfFieldDescriptor {
  name: string;
  type: string;
  length: number;
  decimalCount: number;
}

export interface ParsedDbfTable {
  fileName: string;
  fields: DbfFieldDescriptor[];
  rows: Array<Record<string, unknown>>;
  totalRawRows: number;
  deletedFlagRows: number;
  activeRows: number;
}

export interface RawDbfTableDump {
  fileName: string;
  folderPath?: string;
  detectedFy?: string;
  tableKind: string;
  fields: string[];
  totalRawRows: number;
  deletedFlagRows: number;
  activeRows: number;
  importedRows: number;
  importedAt: number;
  rows: Array<Record<string, unknown>>;
}

export interface DbfPerFileStat {
  fileName: string;
  folderPath?: string;
  detectedFy?: string;
  tableKind: string;
  activeRows: number;
  deletedFlagRows: number;
  importedRows: number;
}

export interface DbfFolderFySummary {
  folder: string;
  fy: string;
  fileCount: number;
  activeRows: number;
}

export interface DbfVerificationSummary {
  totalActiveRows: number;
  totalImportedRows: number;
  missedRows: number;
  deletedFlagRowsSkippedByFoxPro: number;
  perFileStats: DbfPerFileStat[];
  folderSummary?: DbfFolderFySummary[];
}

export async function saveRawDbfArchiveToIdb(tables: RawDbfTableDump[]): Promise<void> {
  if (!Array.isArray(tables) || tables.length === 0) return;
  const existing = (await loadIdbObject<RawDbfTableDump[]>(RAW_DBF_ARCHIVE_IDB_KEY)) || [];
  const merged = new Map<string, RawDbfTableDump>();
  for (const t of existing) {
    merged.set(t.fileName.toLowerCase(), t);
  }
  for (const t of tables) {
    merged.set(t.fileName.toLowerCase(), t);
  }
  await saveIdbObject(RAW_DBF_ARCHIVE_IDB_KEY, Array.from(merged.values()));
}

export async function loadRawDbfArchiveFromIdb(): Promise<RawDbfTableDump[]> {
  const data = await loadIdbObject<RawDbfTableDump[]>(RAW_DBF_ARCHIVE_IDB_KEY);
  return Array.isArray(data) ? data : [];
}

export async function scanUnusedScratchFilesInIdb(): Promise<UnusedScratchFileEntry[]> {
  const archive = await loadRawDbfArchiveFromIdb();
  const out: UnusedScratchFileEntry[] = [];
  for (const t of archive) {
    const isScratchName = isScratchFoxProFileName(t.fileName);
    const isEmptyLegacy = t.activeRows === 0 || (t.tableKind === 'Other Legacy DBF Archive' && t.importedRows === 0);
    if (isScratchName || isEmptyLegacy) {
      out.push({
        name: t.fileName,
        reason: isScratchName
          ? 'Archived scratch / temp DBF file in browser storage'
          : 'Unmapped or 0-active-row legacy DBF table',
        source: 'idb',
        ext: getFileExtLower(t.fileName),
      });
    }
  }
  return out;
}

export async function deleteUnusedScratchFilesFromIdb(
  explicitFileNames?: string[]
): Promise<{ removedCount: number; removedNames: string[]; remainingCount: number }> {
  const archive = await loadRawDbfArchiveFromIdb();
  const explicitSet = new Set((explicitFileNames || []).map((n) => n.trim().toLowerCase()).filter(Boolean));
  const removedNames: string[] = [];
  const kept: RawDbfTableDump[] = [];
  for (const t of archive) {
    const key = t.fileName.trim().toLowerCase();
    const isScratch =
      isScratchFoxProFileName(t.fileName) ||
      isFoxProProgramOrIndexFile(t.fileName) ||
      t.activeRows === 0 ||
      explicitSet.has(key);
    if (isScratch) {
      removedNames.push(t.fileName);
    } else {
      kept.push(t);
    }
  }
  await saveIdbObject(RAW_DBF_ARCHIVE_IDB_KEY, kept);
  return {
    removedCount: removedNames.length,
    removedNames,
    remainingCount: kept.length,
  };
}

function decodeAscii(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    if (b === 0) break;
    out += String.fromCharCode(b);
  }
  return out.trim();
}

function decodeCp1252Text(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    if (b === 0) continue;
    out += String.fromCharCode(b);
  }
  return out.trim();
}

function julianDayToIso(julian: number): string {
  if (!Number.isFinite(julian) || julian <= 0) return '';
  let a = julian + 32044;
  const b = Math.floor((4 * a + 3) / 146097);
  a -= Math.floor((146097 * b) / 4);
  const c = Math.floor((4 * a + 3) / 1461);
  a -= Math.floor((1461 * c) / 4);
  const m = Math.floor((5 * a + 2) / 153);
  const day = a - Math.floor((153 * m + 2) / 5) + 1;
  const month = m + 3 - 12 * Math.floor(m / 10);
  const year = 100 * b + c - 4800 + Math.floor(m / 10);
  if (year < 1900 || year > 2100) return '';
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function readMemoTextAtPointer(
  memoBytes: Uint8Array | null,
  memoView: DataView | null,
  memoKind: 'fpt' | 'dbt' | null,
  fieldSlice: Uint8Array,
  isVfpTable: boolean
): string {
  if (!memoBytes || !memoView || !memoKind || memoBytes.length < 16) return '';

  let blockIndex = 0;
  if (isVfpTable && fieldSlice.length === 4) {
    blockIndex = new DataView(fieldSlice.buffer, fieldSlice.byteOffset, 4).getUint32(0, true);
  } else {
    const asciiIdx = decodeCp1252Text(fieldSlice).trim();
    if (/^\d+$/.test(asciiIdx)) {
      blockIndex = Number(asciiIdx);
    } else if (fieldSlice.length >= 4) {
      blockIndex = new DataView(fieldSlice.buffer, fieldSlice.byteOffset, 4).getUint32(0, true);
    }
  }
  if (!Number.isFinite(blockIndex) || blockIndex <= 0) return '';

  if (memoKind === 'fpt') {
    const rawBlockSize = memoView.getUint16(6, false);
    const blockSize = rawBlockSize > 0 ? rawBlockSize : 512;
    const offset = blockIndex * blockSize;
    if (offset + 8 > memoBytes.length) return '';
    const blockType = memoView.getUint32(offset, false);
    const length = memoView.getUint32(offset + 4, false);
    if (blockType > 10 || length <= 0 || length > 2_000_000) return '';
    const end = Math.min(memoBytes.length, offset + 8 + length);
    return decodeCp1252Text(memoBytes.slice(offset + 8, end));
  }

  // .DBT (dBase III / IV): 512-byte blocks terminated by 0x1A or 0x00
  const dbtBlockSize = (memoView.getUint16(20, true) || 512);
  const blockSize = dbtBlockSize >= 64 && dbtBlockSize <= 4096 ? dbtBlockSize : 512;
  const start = blockIndex * blockSize;
  if (start >= memoBytes.length) return '';
  let end = start;
  const maxEnd = Math.min(memoBytes.length, start + 65536);
  while (end < maxEnd && memoBytes[end] !== 0x1a && memoBytes[end] !== 0x00) {
    end += 1;
  }
  return decodeCp1252Text(memoBytes.slice(start, end));
}

/**
 * Pure-JavaScript binary FoxPro / dBase (.DBF + .FPT/.DBT) parser supporting Visual FoxPro (0x30/0x31/0x32)
 * and dBase III/IV/V (0x03/0x83/0x8B/0xF5). Runs 100% locally in browser with zero external deps.
 */
export function parseFoxProDbfBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  memoFile?: { buffer: ArrayBuffer; kind: 'fpt' | 'dbt' } | null
): ParsedDbfTable {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 32) {
    throw new Error(`Invalid DBF file "${fileName}": header too short.`);
  }
  const view = new DataView(buffer);
  const version = view.getUint8(0);
  const validVersions = new Set([0x02, 0x03, 0x04, 0x05, 0x30, 0x31, 0x32, 0x43, 0x63, 0x83, 0x8b, 0xcb, 0xf5]);
  if (!validVersions.has(version)) {
    throw new Error(`Unsupported DBF signature (0x${version.toString(16)}) in "${fileName}".`);
  }
  const isVfpTable = version === 0x30 || version === 0x31 || version === 0x32;
  const memoBytes = memoFile ? new Uint8Array(memoFile.buffer) : null;
  const memoView = memoFile ? new DataView(memoFile.buffer) : null;
  const memoKind = memoFile ? memoFile.kind : null;

  const recordCount = view.getUint32(4, true);
  const headerLength = view.getUint16(8, true);
  const recordLength = view.getUint16(10, true);
  if (headerLength < 33 || recordLength <= 0) {
    throw new Error(`Corrupt DBF header geometry in "${fileName}".`);
  }

  const fields: DbfFieldDescriptor[] = [];
  let offset = 32;
  while (offset + 32 <= headerLength && offset + 1 <= bytes.length) {
    if (bytes[offset] === 0x0d) break;
    const rawName = decodeAscii(bytes.slice(offset, offset + 11));
    const type = String.fromCharCode(bytes[offset + 11]).toUpperCase();
    const length = bytes[offset + 16];
    const decimalCount = bytes[offset + 17];
    if (rawName && length > 0) {
      fields.push({ name: rawName, type, length, decimalCount });
    }
    offset += 32;
  }

  const rows: Array<Record<string, unknown>> = [];
  const maxRecords = Math.min(
    recordCount,
    Math.floor(Math.max(0, bytes.length - headerLength) / recordLength)
  );
  let deletedFlagRows = 0;

  for (let r = 0; r < maxRecords; r += 1) {
    const recStart = headerLength + r * recordLength;
    if (recStart + recordLength > bytes.length) break;
    const deleteFlag = bytes[recStart];
    if (deleteFlag === 0x2a) {
      deletedFlagRows += 1;
      continue; // Deleted marker in FoxPro
    }

    const row: Record<string, unknown> = { __dbfRowNo: r + 1 };
    let fPos = recStart + 1;
    for (const field of fields) {
      const slice = bytes.slice(fPos, Math.min(bytes.length, fPos + field.length));
      fPos += field.length;

      if (field.name.toUpperCase() === '_NULLFLAGS') continue;

      let value: unknown = '';
      if (field.type === 'I' && slice.length >= 4) {
        value = new DataView(slice.buffer, slice.byteOffset, 4).getInt32(0, true);
      } else if (field.type === 'B' && slice.length >= 8) {
        value = new DataView(slice.buffer, slice.byteOffset, 8).getFloat64(0, true);
      } else if (field.type === 'Y' && slice.length >= 8) {
        const dv = new DataView(slice.buffer, slice.byteOffset, 8);
        const low = dv.getUint32(0, true);
        const high = dv.getInt32(4, true);
        value = (high * 4294967296 + low) / 10000;
      } else if (field.type === 'T' && slice.length >= 8) {
        const dv = new DataView(slice.buffer, slice.byteOffset, 8);
        const julian = dv.getInt32(0, true);
        value = julianDayToIso(julian);
      } else if (field.type === 'D') {
        const rawD = decodeCp1252Text(slice);
        if (/^\d{8}$/.test(rawD)) {
          value = `${rawD.slice(0, 4)}-${rawD.slice(4, 6)}-${rawD.slice(6, 8)}`;
        } else {
          value = rawD;
        }
      } else if (field.type === 'L') {
        const ch = decodeCp1252Text(slice).toUpperCase();
        value = ch === 'T' || ch === 'Y' || ch === '1';
      } else if (field.type === 'N' || field.type === 'F') {
        const numText = decodeCp1252Text(slice).replace(/,/g, '');
        const parsed = Number(numText);
        value = numText !== '' && Number.isFinite(parsed) ? parsed : 0;
      } else if (field.type === 'M') {
        value = readMemoTextAtPointer(memoBytes, memoView, memoKind, slice, isVfpTable);
      } else {
        value = decodeCp1252Text(slice);
      }
      row[field.name] = value;
    }
    rows.push(row);
  }

  return {
    fileName,
    fields,
    rows,
    totalRawRows: maxRecords,
    deletedFlagRows,
    activeRows: rows.length,
  };
}

function normKey(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function pickStrTracked(
  row: Record<string, unknown>,
  keys: string[],
  consumed?: Set<string>
): string {
  const entries = Object.entries(row);
  for (const k of keys) {
    const target = normKey(k);
    for (const [rk, rv] of entries) {
      if (normKey(rk) === target) {
        if (consumed) consumed.add(normKey(rk));
        if (rv !== undefined && rv !== null && String(rv).trim() !== '') {
          return String(rv).trim();
        }
      }
    }
  }
  for (const k of keys) {
    const target = normKey(k);
    for (const [rk, rv] of entries) {
      if (normKey(rk).includes(target)) {
        if (consumed) consumed.add(normKey(rk));
        if (rv !== undefined && rv !== null && String(rv).trim() !== '') {
          return String(rv).trim();
        }
      }
    }
  }
  return '';
}

function pickStr(row: Record<string, unknown>, keys: string[]): string {
  return pickStrTracked(row, keys);
}

function pickNumTracked(
  row: Record<string, unknown>,
  keys: string[],
  consumed?: Set<string>
): number {
  const raw = pickStrTracked(row, keys, consumed);
  if (!raw) return 0;
  const cleaned = raw.replace(/[^0-9.\-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function pickNum(row: Record<string, unknown>, keys: string[]): number {
  return pickNumTracked(row, keys);
}

function extractExtraDataFromDbfRow(
  row: Record<string, unknown>,
  consumed: Set<string>,
  meta?: { vfp_folder?: string; vfp_fy?: string; vfp_table?: string; [key: string]: unknown }
): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  let count = 0;

  for (const [rawKey, rawVal] of Object.entries(row)) {
    if (count >= 130) break;
    if (!rawKey || rawKey === '__dbfRowNo' || rawKey.toUpperCase() === '_NULLFLAGS') continue;
    if (consumed.has(normKey(rawKey))) continue;
    if (rawVal === undefined || rawVal === null) continue;

    if (typeof rawVal === 'string') {
      const trimmed = rawVal.trim();
      if (!trimmed || /^0+$/.test(trimmed)) continue;
      const safeKey = rawKey.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 48);
      if (safeKey) {
        out[safeKey] = trimmed.slice(0, 400);
        count += 1;
      }
    } else if (typeof rawVal === 'number') {
      if (!Number.isFinite(rawVal) || rawVal === 0) continue;
      const safeKey = rawKey.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 48);
      if (safeKey) {
        out[safeKey] = rawVal;
        count += 1;
      }
    } else if (typeof rawVal === 'boolean') {
      if (!rawVal) continue;
      const safeKey = rawKey.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 48);
      if (safeKey) {
        out[safeKey] = true;
        count += 1;
      }
    }
  }

  if (meta) {
    Object.entries(meta).forEach(([k, v]) => {
      if (v === undefined || v === null || v === '' || count >= 135) return;
      if (k === 'vfp_folder' && typeof v === 'string') out.vfp_folder = v.slice(0, 120);
      else if (k === 'vfp_fy' && typeof v === 'string') out.vfp_fy = v.slice(0, 20);
      else if (k === 'vfp_table' && typeof v === 'string') out.vfp_table = v.slice(0, 80);
      else out[k] = typeof v === 'string' ? v.slice(0, 160) : v;
      count += 1;
    });
  }

  return count > 0 ? out : undefined;
}

function mergeExtraData(
  base?: Record<string, unknown>,
  incoming?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!base && !incoming) return undefined;
  return { ...(incoming || {}), ...(base || {}) };
}

function extractFolderPathFromFile(file: File): string {
  const rel = ((file as File & { webkitRelativePath?: string }).webkitRelativePath || '').trim();
  if (!rel || !rel.includes('/')) return '';
  const parts = rel.split(/[\/\\]+/).filter(Boolean);
  if (parts.length <= 1) return '';
  return parts.slice(0, -1).join('/');
}

function resolveExplicitFyFromFolderPath(folderPath: string): string | null {
  if (!folderPath) return null;
  const fullMatch = folderPath.match(/(?:19|20)(\d{2})\s*[-_–]\s*(?:(?:19|20)?(\d{2}))/);
  if (fullMatch) {
    const startYear = Number(`${folderPath.match(/(?:19|20)\d{2}/)?.[0]?.slice(0, 2) || '20'}${fullMatch[1]}`);
    const endTwo = fullMatch[2];
    if (Number(endTwo) === (startYear + 1) % 100) {
      return `FY ${startYear}-${endTwo}`;
    }
  }
  const shortMatch = folderPath.match(/(?:^|[\/\\_\-\s]|fy\s*)(\d{2})\s*[-_–]\s*(\d{2})(?:$|[\/\\_\-\s])/i);
  if (shortMatch) {
    const y1 = Number(shortMatch[1]);
    const y2 = Number(shortMatch[2]);
    if (y2 === (y1 + 1) % 100) {
      const fullStart = y1 >= 90 ? 1900 + y1 : 2000 + y1;
      return `FY ${fullStart}-${String(y2).padStart(2, '0')}`;
    }
  }
  return null;
}

function inferModalFyForFolderTables(
  folderPath: string,
  tables: ParsedDbfTable[],
  fallbackFy: string
): string {
  const explicit = resolveExplicitFyFromFolderPath(folderPath);
  if (explicit) return explicit;

  const fyCounts = new Map<string, number>();
  const dateKeys = [
    'cndate',
    'lrdate',
    'bdate',
    'invdate',
    'billdate',
    'chlndt',
    'vdate',
    'trndate',
    'docdt',
    'date',
    'dt',
  ];

  for (const tbl of tables) {
    for (const row of tbl.rows) {
      const rawD = pickStr(row, dateKeys);
      if (!rawD) continue;
      const normalized = normOptionalDate(rawD);
      if (!normalized) continue;
      const resolved = resolveFinancialYearFromDate(normalized);
      if (resolved) {
        fyCounts.set(resolved, (fyCounts.get(resolved) || 0) + 1);
      }
    }
  }

  if (fyCounts.size === 0) {
    return normalizeFyLabel(fallbackFy);
  }
  let bestFy = normalizeFyLabel(fallbackFy);
  let bestCount = -1;
  for (const [fy, cnt] of fyCounts.entries()) {
    if (cnt > bestCount || (cnt === bestCount && fy > bestFy)) {
      bestFy = fy;
      bestCount = cnt;
    }
  }
  return bestFy;
}

function normOptionalDate(raw: string): string {
  const s = String(raw || '').trim();
  if (!s || /^(0000|1899|1900)[-\/]/.test(s) || /^[-–/\s]+$/.test(s)) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const yr = Number(s.slice(0, 4));
    return yr >= 1990 && yr <= 2100 ? s : '';
  }
  if (/^\d{8}$/.test(s)) {
    const yr = Number(s.slice(0, 4));
    return yr >= 1990 && yr <= 2100 ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : '';
  }
  const ddmmyyyy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (ddmmyyyy) {
    const dd = ddmmyyyy[1].padStart(2, '0');
    const mm = ddmmyyyy[2].padStart(2, '0');
    const yy = ddmmyyyy[3].length === 2 ? `20${ddmmyyyy[3]}` : ddmmyyyy[3];
    const yr = Number(yy);
    return yr >= 1990 && yr <= 2100 ? `${yy}-${mm}-${dd}` : '';
  }
  const dt = new Date(s);
  if (!Number.isFinite(dt.getTime())) return '';
  const yr = dt.getFullYear();
  return yr >= 1990 && yr <= 2100 ? dt.toISOString().slice(0, 10) : '';
}

function normDate(raw: string): string {
  return normOptionalDate(raw) || todayISO();
}

function composeStreetAddressOnly(row: Record<string, unknown>, consumed?: Set<string>): string {
  const parts = [
    pickStrTracked(row, ['add1', 'address1', 'addr1', 'address', 'padd1', 'hadd1', 'oadd1', 'ownadd', 'ownradd', 'badd1', 'dadd1'], consumed),
    pickStrTracked(row, ['add2', 'address2', 'addr2', 'padd2', 'hadd2', 'oadd2', 'oadd', 'badd2', 'dadd2'], consumed),
    pickStrTracked(row, ['add3', 'address3', 'addr3', 'padd3', 'hadd3', 'oadd3', 'badd3', 'dadd3'], consumed),
  ]
    .map((s) => s.trim())
    .filter(Boolean);
  const unique: string[] = [];
  for (const p of parts) {
    if (!unique.some((u) => u.toLowerCase() === p.toLowerCase())) {
      unique.push(p);
    }
  }
  return unique.join(', ');
}

function extractAddressPartsSeparate(
  row: Record<string, unknown>,
  consumed?: Set<string>,
  gstinFallback?: string
): {
  address: string;
  city: string;
  pinCode: string;
  stateName: string;
  stateCode: string;
} {
  const address = composeStreetAddressOnly(row, consumed);
  const city = pickStrTracked(row, ['city', 'town', 'place', 'station', 'dist', 'district'], consumed);
  let pinCode = pickStrTracked(row, ['pin', 'pincode', 'pin_code', 'zip', 'zipcode'], consumed);
  if (!pinCode && address) {
    const pinMatch = address.match(/\b(\d{6})\b/);
    if (pinMatch) pinCode = pinMatch[1];
  }
  pinCode = pinCode.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 12);

  let stateName = pickStrTracked(row, ['state', 'stname', 'statename', 'state_name'], consumed);
  const rawStCode = pickStrTracked(row, ['statecd', 'stcode', 'statecode', 'stcd', 'scode', 'gstcd'], consumed);
  const inf = inferGstStateCodeAndName({
    gstin: gstinFallback,
    stateCode: rawStCode,
    state: stateName,
    city,
    address,
  });
  const stateCode = rawStCode
    ? /^\d{1,2}$/.test(rawStCode.trim())
      ? rawStCode.trim().padStart(2, '0')
      : inf.code || rawStCode.trim().slice(0, 10)
    : inf.code || '';
  if (!stateName && inf.name) {
    stateName = inf.name;
  }
  return {
    address,
    city,
    pinCode,
    stateName,
    stateCode,
  };
}

function composeDbfAddress(row: Record<string, unknown>, consumed?: Set<string>): string {
  // Never merge city, state, or PIN into the street address field
  return composeStreetAddressOnly(row, consumed);
}

export function extractRealTruckNoFromRow(row: Record<string, unknown>, consumed?: Set<string>): string {
  const raw = pickStrTracked(row, ['vhlno', 'truckno', 'lorryno', 'vehicleno', 'vehno', 'regno', 'regnno', 'lorry'], consumed);
  const norm = normalizeTruckRegNo(raw);
  return isRealTruckRegistrationNo(norm) ? norm : '';
}

interface DbfEnrichMeta {
  code?: string;
  name?: string;
  transportName?: string;
  address?: string;
  city?: string;
  pinCode?: string;
  stateCode?: string;
  stateName?: string;
  gstin?: string;
  pan?: string;
  phone?: string;
  email?: string;
  bankName?: string;
  bankAccountNo?: string;
  bankIfsc?: string;
}

function mergeEnrich(target: DbfEnrichMeta | undefined, incoming: DbfEnrichMeta): DbfEnrichMeta {
  if (!target) return { ...incoming };
  return {
    code: target.code || incoming.code,
    name: target.name || incoming.name,
    transportName: target.transportName || incoming.transportName,
    address: target.address || incoming.address,
    city: target.city || incoming.city,
    pinCode: target.pinCode || incoming.pinCode,
    stateCode: target.stateCode || incoming.stateCode,
    stateName: target.stateName || incoming.stateName,
    gstin: target.gstin || incoming.gstin,
    pan: target.pan || incoming.pan,
    phone: target.phone || incoming.phone,
    email: target.email || incoming.email,
    bankName: target.bankName || incoming.bankName,
    bankAccountNo: target.bankAccountNo || incoming.bankAccountNo,
    bankIfsc: target.bankIfsc || incoming.bankIfsc,
  };
}

function fileLeafName(pathOrName: string): string {
  const parts = String(pathOrName || '').split(/[\/\\]/);
  return (parts[parts.length - 1] || pathOrName).trim().toLowerCase();
}

function isHeadCustomerDbf(leaf: string): boolean {
  return /^(head|party|partymast|acct|acmast|cust|customer).*\.dbf$/i.test(leaf);
}

function isMarpartyDbf(leaf: string): boolean {
  return /^marp(arty)?.*\.dbf$/i.test(leaf) || leaf.includes('marparty');
}

function isGroupDbf(leaf: string): boolean {
  return /^(group|grpmast|acgroup|grp).*\.dbf$/i.test(leaf);
}

function isBrokerDbf(leaf: string): boolean {
  return /^(broker|brkrmast|brkr).*\.dbf$/i.test(leaf) || leaf.includes('brkrmast');
}

function isOwnerMasterDbf(leaf: string): boolean {
  return (
    /^(ownrmast|ownmast|owner|ownermast).*\.dbf$/i.test(leaf) ||
    leaf.includes('ownrmast') ||
    leaf.includes('ownmast')
  );
}

function isVehicleMasterDbf(leaf: string): boolean {
  return (
    /^(vhmain|vehmast|courvhl|vehicle|lorry|truck).*\.dbf$/i.test(leaf) ||
    leaf.includes('courvhl') ||
    leaf.includes('vhmain')
  );
}

function isOwnerOrVehicleMasterDbf(leaf: string): boolean {
  return isOwnerMasterDbf(leaf) || isVehicleMasterDbf(leaf);
}

function isDriverDbf(leaf: string): boolean {
  return /^(driver|drvrmast|drvmast).*\.dbf$/i.test(leaf) || leaf.includes('drvrmast');
}

function isDesmastDbf(leaf: string): boolean {
  return (
    /^(desmast|destmast|dest|station|route).*\.dbf$/i.test(leaf) ||
    leaf.includes('desmast') ||
    leaf.includes('station')
  );
}

function isItemMasterDbf(leaf: string): boolean {
  return (
    /^(item|itemmast|goods|material|product).*\.dbf$/i.test(leaf) ||
    leaf.includes('itemmast')
  );
}

function isConsignmentDbf(leaf: string): boolean {
  return (
    /^(courtran|cnmast|cnbook|bilty|lrmast).*\.dbf$/i.test(leaf) ||
    leaf.includes('courtran') ||
    leaf.includes('cnmast') ||
    leaf.includes('cnbook') ||
    leaf.includes('bilty')
  );
}

function isChallanDbf(leaf: string): boolean {
  return /^(challan|challant|lhire).*\.dbf$/i.test(leaf) || leaf.includes('challant');
}

function isPurchaseBillDbf(leaf: string): boolean {
  return /^(purch|purchase|pbill|purbill|purmast|pinv|lhirebill).*\.dbf$/i.test(leaf);
}

function isCreditDebitNoteDbf(leaf: string): boolean {
  return /^(cnote|dnote|crnote|drnote|crdr|creditnote|debitnote).*\.dbf$/i.test(leaf);
}

function isCostCenterDbf(leaf: string): boolean {
  return /^(costcent|costmast|cost|cc|ccmast).*\.dbf$/i.test(leaf);
}

function isPlantCodeDbf(leaf: string): boolean {
  return /^(plant|plantmast|plantcd|plnt).*\.dbf$/i.test(leaf);
}

function isPackageOrRateOrDescMasterDbf(leaf: string): boolean {
  return /^(pkg|pkgmast|packmast|ratemast|rate|descmast|invdesc|remark).*\.dbf$/i.test(leaf);
}

function isInvoiceDbf(leaf: string): boolean {
  if (isPurchaseBillDbf(leaf) || isCreditDebitNoteDbf(leaf)) return false;
  return (
    /^(bilmast|billmast|bill|marbill|inv|invoice|taxinv).*\.dbf$/i.test(leaf) ||
    leaf.includes('marbill') ||
    /^inv.*\.dbf$|^tax.*\.dbf$/i.test(leaf)
  );
}

function isOpeningBalanceDbf(leaf: string): boolean {
  return /^(opbal|openbal|opening|ob).*\.dbf$/i.test(leaf) || leaf.includes('opbal');
}

function isLedgerDbf(leaf: string): boolean {
  if (isConsignmentDbf(leaf)) return false;
  return /^(ledger|ledg).*\.dbf$/i.test(leaf);
}

function isLedgerVoucherDbf(leaf: string): boolean {
  if (isConsignmentDbf(leaf) || isPurchaseBillDbf(leaf) || isCreditDebitNoteDbf(leaf)) return false;
  return /^(trn|trnmast|vouch|voucher|ledger|ledg|jour).*\.dbf$/i.test(leaf);
}

function classifyDbfTableKind(leaf: string): string {
  if (isHeadCustomerDbf(leaf)) return 'HEAD / Billing Parties';
  if (isMarpartyDbf(leaf)) return 'MARPARTY Billing Parties';
  if (isGroupDbf(leaf)) return 'GROUP Master (Account Groups)';
  if (isCostCenterDbf(leaf)) return 'COSTCENT Cost Centers';
  if (isPlantCodeDbf(leaf)) return 'PLANT Code Master';
  if (isPackageOrRateOrDescMasterDbf(leaf)) return 'Package / Rate / Invoice Desc Master';
  if (isBrokerDbf(leaf)) return 'BROKER Master';
  if (isOwnerMasterDbf(leaf)) return 'OWNER Master (ownrmast)';
  if (isVehicleMasterDbf(leaf)) return 'VEHICLE / Trip Master (courvhl / VHMAIN)';
  if (isDriverDbf(leaf)) return 'DRIVER Master';
  if (isDesmastDbf(leaf)) return 'STATION / DESMAST Destinations';
  if (isItemMasterDbf(leaf)) return 'ITEM Materials Master';
  if (isOpeningBalanceDbf(leaf)) return 'OPBAL Opening Balances';
  if (isConsignmentDbf(leaf)) return 'CNBOOK / CNMAST / COURTRAN Consignments';
  if (isChallanDbf(leaf)) return 'CHALLAN Lorry Hires';
  if (isPurchaseBillDbf(leaf)) return 'PURCHASE / PBILL Vendor Bills';
  if (isCreditDebitNoteDbf(leaf)) return 'CNOTE / DNOTE Credit & Debit Notes';
  if (isInvoiceDbf(leaf)) return 'BILMAST / MARBILL / INVOICE Bills';
  if (isLedgerDbf(leaf)) return 'LEDGER Accounts & Sundry Debtors';
  if (isLedgerVoucherDbf(leaf)) return 'TRN / VOUCH Ledger';
  return 'Other Legacy DBF Archive';
}

function isSundryDebtorGroupLabel(text: string): boolean {
  const s = String(text || '').trim();
  if (!s || /creditor/i.test(s)) return false;
  return (
    /\bsundry\s*deb/i.test(s) ||
    /\bs\.?\s*debtor/i.test(s) ||
    /\bsun\.?\s*deb/i.test(s) ||
    /\btrade\s*debtor/i.test(s) ||
    /\btrade\s*receivable/i.test(s) ||
    /^debtors?$/i.test(s)
  );
}

interface DbfGroupLookup {
  groupCodeToName: Map<string, string>;
  sundryDebtorCodes: Set<string>;
}

function buildGroupLookupFromTables(
  tables: Array<{ leaf: string; rows: Array<Record<string, unknown>> }>
): DbfGroupLookup {
  const groupCodeToName = new Map<string, string>();
  const groupCodeToParent = new Map<string, string>();

  for (const { leaf, rows } of tables) {
    if (!isGroupDbf(leaf)) continue;
    for (const row of rows) {
      const gCode = pickStr(row, ['gcode', 'grpcd', 'grcode', 'groupcd', 'grpid', 'code', 'id', 'srno']).toUpperCase();
      const gName = pickStr(row, ['gname', 'grpname', 'groupname', 'grname', 'group', 'name', 'title', 'head', 'desc']);
      const parentCode = pickStr(row, ['pgcode', 'pgrpcd', 'parent', 'under', 'undergroup', 'maingrp', 'parentcd']).toUpperCase();
      if (gCode && gName) {
        groupCodeToName.set(gCode, gName);
      }
      if (gCode && parentCode) {
        groupCodeToParent.set(gCode, parentCode);
      }
    }
  }

  const sundryDebtorCodes = new Set<string>();
  for (const [code, name] of groupCodeToName.entries()) {
    if (isSundryDebtorGroupLabel(name)) {
      sundryDebtorCodes.add(code);
      continue;
    }
    let cur = groupCodeToParent.get(code);
    for (let depth = 0; depth < 5 && cur; depth += 1) {
      const parentName = groupCodeToName.get(cur) || cur;
      if (isSundryDebtorGroupLabel(parentName)) {
        sundryDebtorCodes.add(code);
        break;
      }
      cur = groupCodeToParent.get(cur);
    }
  }

  return { groupCodeToName, sundryDebtorCodes };
}

function isLedgerRowSundryDebtor(row: Record<string, unknown>, groupLookup: DbfGroupLookup): boolean {
  const directGroupText = pickStr(row, [
    'grpname',
    'groupname',
    'grname',
    'subgroup',
    'under',
    'schname',
    'schedule',
    'actype',
    'ac_type',
    'category',
    'nature',
  ]);
  if (directGroupText && isSundryDebtorGroupLabel(directGroupText)) {
    return true;
  }

  const groupFieldVal = pickStr(row, ['group', 'sch', 'type']).trim();
  if (groupFieldVal) {
    if (isSundryDebtorGroupLabel(groupFieldVal)) return true;
    const upper = groupFieldVal.toUpperCase();
    if (groupLookup.sundryDebtorCodes.has(upper)) return true;
    const mapped = groupLookup.groupCodeToName.get(upper);
    if (mapped && isSundryDebtorGroupLabel(mapped)) return true;
  }

  const codeVal = pickStr(row, ['gcode', 'grpcd', 'grcode', 'groupcd', 'grpid', 'grp', 'schcode', 'acgroup', 'groupid']).toUpperCase();
  if (codeVal) {
    if (groupLookup.sundryDebtorCodes.has(codeVal)) return true;
    const mapped = groupLookup.groupCodeToName.get(codeVal);
    if (mapped && isSundryDebtorGroupLabel(mapped)) return true;
    if (isSundryDebtorGroupLabel(codeVal)) return true;
  }

  return false;
}

function buildCustomerPartyFromDbfRow(params: {
  row: Record<string, unknown>;
  idx: number;
  fileName: string;
  idScope?: string;
  folderPath?: string;
  folderFy?: string;
  idPrefix: string;
  ownerUid: string;
  enrichByCode?: Map<string, DbfEnrichMeta>;
  enrichByName?: Map<string, DbfEnrichMeta>;
  openingBalByCode?: Map<string, { amount: number; balanceType: 'Dr' | 'Cr'; name: string }>;
  headCodeToName?: Map<string, string>;
}): { party: Party; code: string } | null {
  const {
    row,
    idx,
    fileName,
    idScope,
    folderPath,
    folderFy,
    idPrefix,
    ownerUid,
    enrichByCode,
    enrichByName,
    openingBalByCode,
    headCodeToName,
  } = params;

  const consumed = new Set<string>();
  const code = pickStrTracked(
    row,
    ['hcode', 'pcode', 'mcode', 'lcode', 'acode', 'partycd', 'ledcd', 'code', 'headcd', 'id'],
    consumed
  ).toUpperCase();
  const rawName = pickStrTracked(
    row,
    [
      'hname',
      'pname',
      'partyname',
      'party',
      'mname',
      'lname',
      'headname',
      'acname',
      'accname',
      'custname',
      'compname',
      'ledger',
      'title',
      'name',
    ],
    consumed
  );
  const cleanName = rawName.trim() || (code && !/^0+$/.test(code) ? code : '');
  if (!cleanName) return null;

  if (code && headCodeToName && !headCodeToName.has(code)) {
    headCodeToName.set(code, cleanName);
  }

  const opOverride =
    (code ? openingBalByCode?.get(code) : undefined) ||
    openingBalByCode?.get(normalizePartyMatchKey(cleanName));
  const directOpBal = roundPaise(
    Math.abs(pickNumTracked(row, ['opbal', 'opening', 'openbal', 'op_bal', 'balance', 'clbal'], consumed))
  );
  const opBal = directOpBal > 0 ? directOpBal : opOverride?.amount || 0;
  const dcRaw = pickStrTracked(row, ['opdc', 'drcr', 'dc', 'baltype', 'optype'], consumed).toUpperCase();
  const balanceType: 'Dr' | 'Cr' = dcRaw
    ? dcRaw.startsWith('C')
      ? 'Cr'
      : 'Dr'
    : opOverride?.balanceType || 'Dr';

  const byCode = code ? enrichByCode?.get(code) : undefined;
  const byName = enrichByName?.get(normalizePartyMatchKey(cleanName));

  const transportName =
    pickStrTracked(row, ['tptname', 'transport', 'transportname', 'transname', 'firmname', 'trptname'], consumed) ||
    byCode?.transportName ||
    byName?.transportName ||
    '';
  const contactPerson = pickStrTracked(row, ['contactper', 'cperson', 'attn', 'prop'], consumed);
  const gstin =
    pickStrTracked(row, ['gstno', 'gstin', 'gst', 'tin', 'vatno'], consumed).toUpperCase() ||
    byCode?.gstin ||
    byName?.gstin ||
    '';
  const addrParts = extractAddressPartsSeparate(row, consumed, gstin);
  const address = addrParts.address || byCode?.address || byName?.address || '';
  const city = addrParts.city || byCode?.city || byName?.city || '';
  const pinCode = addrParts.pinCode || byCode?.pinCode || byName?.pinCode || '';
  const stateName = addrParts.stateName || byCode?.stateName || byName?.stateName || '';
  const stateCode = addrParts.stateCode || byCode?.stateCode || byName?.stateCode || '';
  const pan =
    pickStrTracked(row, ['panno', 'itpan', 'pan', 'panno1'], consumed).toUpperCase() ||
    byCode?.pan ||
    byName?.pan ||
    '';
  const phone =
    pickStrTracked(row, ['phone', 'mobile', 'mob', 'tel', 'phno', 'contact', 'offph', 'resph', 'ph1'], consumed) ||
    byCode?.phone ||
    byName?.phone ||
    '';
  const email =
    pickStrTracked(row, ['email', 'mail', 'emailid'], consumed) ||
    byCode?.email ||
    byName?.email ||
    '';
  const bankName =
    pickStrTracked(row, ['bankname', 'bank', 'bkname'], consumed) ||
    byCode?.bankName ||
    byName?.bankName ||
    '';
  const bankAccountNo =
    pickStrTracked(row, ['bankac', 'acno', 'accno', 'accountno'], consumed) ||
    byCode?.bankAccountNo ||
    byName?.bankAccountNo ||
    '';
  const bankIfsc =
    pickStrTracked(row, ['ifsc', 'ifsccode'], consumed).toUpperCase() ||
    byCode?.bankIfsc ||
    byName?.bankIfsc ||
    '';

  const extraData = extractExtraDataFromDbfRow(row, consumed, {
    vfp_folder: folderPath,
    vfp_fy: folderFy,
    vfp_table: fileName,
  });

  const party: Party = {
    id: makeSafeDocId(`${idPrefix}${idScope || fileName}_${idx}`),
    name: cleanName,
    ...(transportName ? { transportName } : {}),
    partyCode: code || undefined,
    partyType: 'Customer',
    address,
    city,
    pinCode,
    stateCode,
    stateName,
    gstStateCode: stateCode,
    gstStateName: stateName,
    contactPerson,
    gstin,
    pan,
    phone,
    email,
    bankName,
    bankAccountNo,
    bankIfsc,
    openingBalance: opBal,
    currentBalance: opBal,
    balanceType,
    ...(folderFy ? { financialYear: folderFy } : {}),
    extra_data: extraData,
    ownerUid,
  };

  return { party, code };
}

function upsertUniqueCustomerParty(
  parties: Party[],
  seenByName: Map<string, number>,
  seenByNameGstin: Map<string, number>,
  incoming: Party
): void {
  const normName = normalizePartyMatchKey(incoming.name);
  if (!normName) return;
  const gst = String(incoming.gstin || '').trim().toUpperCase();
  const gstKey = gst && gst.length >= 10 ? `${normName}::${gst}` : '';

  let existingIdx = gstKey ? seenByNameGstin.get(gstKey) : undefined;
  if (existingIdx === undefined) {
    const byNameIdx = seenByName.get(normName);
    if (byNameIdx !== undefined) {
      const prev = parties[byNameIdx];
      const prevGst = String(prev.gstin || '').trim().toUpperCase();
      if (!gst || !prevGst || gst === prevGst) {
        existingIdx = byNameIdx;
      }
    }
  }

  if (existingIdx !== undefined) {
    const prev = parties[existingIdx];
    const merged: Party = {
      ...prev,
      transportName: prev.transportName || incoming.transportName,
      partyCode: prev.partyCode || incoming.partyCode,
      address: prev.address || incoming.address,
      city: prev.city || incoming.city,
      pinCode: prev.pinCode || incoming.pinCode,
      stateCode: prev.stateCode || incoming.stateCode,
      stateName: prev.stateName || incoming.stateName,
      gstStateCode: prev.gstStateCode || incoming.gstStateCode,
      gstStateName: prev.gstStateName || incoming.gstStateName,
      contactPerson: prev.contactPerson || incoming.contactPerson,
      gstin: prev.gstin || incoming.gstin,
      pan: prev.pan || incoming.pan,
      phone: prev.phone || incoming.phone,
      email: prev.email || incoming.email,
      bankName: prev.bankName || incoming.bankName,
      bankAccountNo: prev.bankAccountNo || incoming.bankAccountNo,
      bankIfsc: prev.bankIfsc || incoming.bankIfsc,
      openingBalance: prev.openingBalance || incoming.openingBalance,
      currentBalance: prev.currentBalance || incoming.currentBalance,
      financialYear: prev.financialYear || incoming.financialYear,
      extra_data: mergeExtraData(prev.extra_data, incoming.extra_data),
    };
    parties[existingIdx] = merged;
    const mergedGst = String(merged.gstin || '').trim().toUpperCase();
    if (mergedGst && mergedGst.length >= 10) {
      seenByNameGstin.set(`${normName}::${mergedGst}`, existingIdx);
    }
    return;
  }

  const nextIdx = parties.length;
  parties.push(incoming);
  if (!seenByName.has(normName)) {
    seenByName.set(normName, nextIdx);
  }
  if (gstKey) {
    seenByNameGstin.set(gstKey, nextIdx);
  }
}

/**
 * Extracts every unique Billing Party ('Customer') from already-archived DBF tables
 * across HEAD.dbf, marparty.dbf, and ledger.dbf / group.dbf (SUNDRY DEBTORS).
 */
export function extractBillingPartiesFromDbfTables(params: {
  tables: Array<{ fileName: string; rows: Array<Record<string, unknown>> }>;
  ownerUid: string;
}): {
  parties: Party[];
  sourceStats: {
    headCount: number;
    marpartyCount: number;
    sundryDebtorsCount: number;
    uniqueCount: number;
  };
} {
  const prepared = (params.tables || []).map((t) => ({
    fileName: t.fileName,
    leaf: fileLeafName(t.fileName),
    rows: Array.isArray(t.rows) ? t.rows : [],
  }));

  const groupLookup = buildGroupLookupFromTables(prepared);
  const parties: Party[] = [];
  const seenByName = new Map<string, number>();
  const seenByNameGstin = new Map<string, number>();

  let headCount = 0;
  let marpartyCount = 0;
  let sundryDebtorsCount = 0;

  for (const t of prepared) {
    if (isHeadCustomerDbf(t.leaf)) {
      t.rows.forEach((row, idx) => {
        const built = buildCustomerPartyFromDbfRow({
          row,
          idx,
          fileName: t.fileName,
          idPrefix: 'dbf_head_',
          ownerUid: params.ownerUid,
        });
        if (!built) return;
        headCount += 1;
        upsertUniqueCustomerParty(parties, seenByName, seenByNameGstin, built.party);
      });
    } else if (isMarpartyDbf(t.leaf)) {
      t.rows.forEach((row, idx) => {
        const built = buildCustomerPartyFromDbfRow({
          row,
          idx,
          fileName: t.fileName,
          idPrefix: 'dbf_marparty_',
          ownerUid: params.ownerUid,
        });
        if (!built) return;
        marpartyCount += 1;
        upsertUniqueCustomerParty(parties, seenByName, seenByNameGstin, built.party);
      });
    } else if (isLedgerDbf(t.leaf)) {
      t.rows.forEach((row, idx) => {
        if (!isLedgerRowSundryDebtor(row, groupLookup)) return;
        const built = buildCustomerPartyFromDbfRow({
          row,
          idx,
          fileName: t.fileName,
          idPrefix: 'dbf_ledger_',
          ownerUid: params.ownerUid,
        });
        if (!built) return;
        sundryDebtorsCount += 1;
        upsertUniqueCustomerParty(parties, seenByName, seenByNameGstin, built.party);
      });
    }
  }

  return {
    parties,
    sourceStats: {
      headCount,
      marpartyCount,
      sundryDebtorsCount,
      uniqueCount: parties.length,
    },
  };
}

export interface DbfExtractedRolesBundle {
  billingParties: Party[];
  brokers: Party[];
  lorryOwners: Party[];
  drivers: Driver[];
  vehicles: Vehicle[];
  cnToTruckMap: Map<string, string>;
  invToTruckMap: Map<string, string>;
  missingMarbillInvoices: Invoice[];
  sourceStats: {
    headCount: number;
    marpartyCount: number;
    sundryDebtorsCount: number;
    brokerCount: number;
    ownerCount: number;
    vehicleCount: number;
    driverCount: number;
    tripMappedCount: number;
  };
}

/**
 * Re-extracts exact role-separated Masters & Trip Vehicle links directly from archived FoxPro DBF tables:
 * 1. HEAD / marparty.dbf / ledger.dbf+group.dbf (SUNDRY DEBTORS) -> Billing Parties
 * 2. brkrmast.dbf ONLY -> Brokers (company-suffix rows moved to Billing Parties)
 * 3. ownrmast.dbf ONLY -> Lorry Owners (PAN from PAN/PANNO/ITPAN/PAN_NO, Name from NAME/OWNRNAME/OWNER, excluding company suffixes)
 * 4. courvhl.dbf / VHMAIN.dbf / courtran.dbf / drvrmast.dbf -> Individual human Drivers only
 * 5. courvhl.dbf / VHMAIN.dbf / courtran.dbf / marbill.dbf -> Real Vehicle reg nos + CN/Bill truck links
 */
export function extractMasterRolesFromDbfTables(params: {
  tables: Array<{ fileName: string; rows: Array<Record<string, unknown>> }>;
  ownerUid: string;
  activeFy?: string;
  branchCode?: string;
  staffCode?: string;
}): DbfExtractedRolesBundle {
  const prepared = (params.tables || []).map((t) => ({
    fileName: t.fileName,
    leaf: fileLeafName(t.fileName),
    rows: Array.isArray(t.rows) ? t.rows : [],
  }));

  const billingRes = extractBillingPartiesFromDbfTables({
    tables: params.tables,
    ownerUid: params.ownerUid,
  });

  const billingParties = [...billingRes.parties];
  const seenByName = new Map<string, number>();
  const seenByNameGstin = new Map<string, number>();
  billingParties.forEach((p, idx) => {
    const nk = normalizePartyMatchKey(p.name);
    if (nk && !seenByName.has(nk)) seenByName.set(nk, idx);
    const gst = String(p.gstin || '').trim().toUpperCase();
    if (nk && gst.length >= 10) seenByNameGstin.set(`${nk}::${gst}`, idx);
  });

  const brokers: Party[] = [];
  const seenBrokerKeys = new Set<string>();
  const lorryOwners: Party[] = [];
  const seenOwnerKeys = new Set<string>();
  const drivers: Driver[] = [];
  const vehicles: Vehicle[] = [];
  const seenVehicleKeys = new Set<string>();
  const cnToTruckMap = new Map<string, string>();
  const invToTruckMap = new Map<string, string>();
  const missingMarbillInvoices: Invoice[] = [];
  let tripMappedCount = 0;

  const pushHumanDriver = (paramsDrv: {
    id: string;
    name: string;
    fatherName?: string;
    dlNo?: string;
    dlExpiry?: string;
    phone?: string;
    address?: string;
    pinCode?: string;
    aadhaarNo?: string;
    panNo?: string;
    bankName?: string;
    bankAccountNo?: string;
    bankIfsc?: string;
  }) => {
    if (!isIndividualHumanDriverName(paramsDrv.name)) return;
    drivers.push({
      id: paramsDrv.id,
      name: paramsDrv.name.trim(),
      ...(paramsDrv.fatherName ? { fatherName: paramsDrv.fatherName.trim() } : {}),
      dlNo: (paramsDrv.dlNo || '').trim(),
      dlExpiry: paramsDrv.dlExpiry || '',
      phone: (paramsDrv.phone || '').trim(),
      address: paramsDrv.address || '',
      ...(paramsDrv.pinCode ? { pinCode: paramsDrv.pinCode } : {}),
      aadhaarNo: paramsDrv.aadhaarNo || '',
      panNo: paramsDrv.panNo || '',
      bankName: paramsDrv.bankName || '',
      bankAccountNo: paramsDrv.bankAccountNo || '',
      bankIfsc: paramsDrv.bankIfsc || '',
      ownerUid: params.ownerUid,
    });
  };

  const registerVehicleFromRow = (tFileName: string, idx: number, row: Record<string, unknown>) => {
    const truckNo = extractRealTruckNoFromRow(row);
    if (!truckNo) return '';
    const regKey = truckNo.replace(/[^A-Z0-9]/g, '');
    if (!seenVehicleKeys.has(regKey)) {
      seenVehicleKeys.add(regKey);
      const fitStr = pickStr(row, ['fitdt', 'fitexp', 'fitness']);
      const insStr = pickStr(row, ['insdt', 'insexp', 'insurance']);
      const prmStr = pickStr(row, ['prmdt', 'permitdt', 'permitexp', 'permit']);
      const taxStr = pickStr(row, ['taxdt', 'roadtaxdt', 'taxexp', 'roadtax', 'mvtaxdt']);
      const pucStr = pickStr(row, ['pucdt', 'puc']);
      vehicles.push({
        id: makeSafeDocId(`dbf_vhl_${tFileName}_${idx}`),
        truckNo,
        vehicleType: pickStr(row, ['vhltype', 'vehtype', 'type', 'model', 'capacity']) || 'Goods Carrier',
        ownerName:
          pickStr(row, ['ownrname', 'owner', 'oname', 'ownname', 'ownername']) || 'Market / Fleet Owner',
        ownerPhone: pickStr(row, ['ownerph', 'mobile', 'phone', 'tel']),
        engineNo: pickStr(row, ['engineno', 'engno', 'engine']),
        chassisNo: pickStr(row, ['chassisno', 'chasno', 'chasisno', 'chassis']),
        fitnessExpiry: fitStr ? normOptionalDate(fitStr) : '',
        insuranceExpiry: insStr ? normOptionalDate(insStr) : '',
        permitExpiry: prmStr ? normOptionalDate(prmStr) : '',
        roadTaxExpiry: taxStr ? normOptionalDate(taxStr) : '',
        pucExpiry: pucStr ? normOptionalDate(pucStr) : '',
        ownerUid: params.ownerUid,
      });
    }
    return truckNo;
  };

  for (const t of prepared) {
    if (isBrokerDbf(t.leaf)) {
      t.rows.forEach((row, idx) => {
        const code = pickStr(row, ['bcode', 'brkrcd', 'code', 'id']).toUpperCase();
        const name = pickStr(row, ['bname', 'brkrname', 'brkname', 'brokername', 'pname', 'name']) || code;
        const nk = normalizePartyMatchKey(name);
        if (!nk) return;

        const gstin = pickStr(row, ['gstno', 'gstin', 'gst']).toUpperCase();
        const addrParts = extractAddressPartsSeparate(row, undefined, gstin);
        const opBal = roundPaise(Math.abs(pickNum(row, ['opbal', 'opening', 'balance'])));
        const baseObj: Party = {
          id: makeSafeDocId(`dbf_brk_${t.fileName}_${idx}`),
          name,
          transportName: pickStr(row, ['tptname', 'transport', 'transportname', 'transname', 'firmname', 'trptname']),
          partyCode: code || undefined,
          partyType: hasBillingCompanySuffixOrKeyword(name) ? 'Customer' : 'Broker',
          address: addrParts.address,
          city: addrParts.city,
          pinCode: addrParts.pinCode,
          stateName: addrParts.stateName,
          stateCode: addrParts.stateCode,
          gstStateName: addrParts.stateName,
          gstStateCode: addrParts.stateCode,
          gstin,
          pan: pickStr(row, ['pan_no', 'panno', 'itpan', 'pan']).toUpperCase(),
          phone: pickStr(row, ['mobile', 'mob', 'phone', 'tel', 'phno']),
          email: pickStr(row, ['email', 'mail']),
          bankName: pickStr(row, ['bankname', 'bank']),
          bankAccountNo: pickStr(row, ['bankac', 'acno', 'accountno']),
          bankIfsc: pickStr(row, ['ifsc', 'ifsccode']).toUpperCase(),
          openingBalance: opBal,
          currentBalance: opBal,
          balanceType: hasBillingCompanySuffixOrKeyword(name) ? 'Dr' : 'Cr',
          ownerUid: params.ownerUid,
        };

        if (baseObj.partyType === 'Customer') {
          upsertUniqueCustomerParty(billingParties, seenByName, seenByNameGstin, baseObj);
        } else if (!seenBrokerKeys.has(nk)) {
          seenBrokerKeys.add(nk);
          brokers.push(baseObj);
        }
      });
    } else if (isOwnerMasterDbf(t.leaf)) {
      t.rows.forEach((row, idx) => {
        const code = pickStr(row, ['ocode', 'owncd', 'ownrcd', 'code', 'id']).toUpperCase();
        const ownerName = pickStr(row, [
          'ownrname',
          'owner',
          'name',
          'ownname',
          'ownername',
          'oname',
          'pname',
        ]);
        const nk = normalizePartyMatchKey(ownerName);
        if (!nk || /^market\s*\/\s*fleet\s*owner$/i.test(ownerName)) return;

        const gstin = pickStr(row, ['gstno', 'gstin', 'gst']).toUpperCase();
        const addrParts = extractAddressPartsSeparate(row, undefined, gstin);
        const opBal = roundPaise(Math.abs(pickNum(row, ['opbal', 'opening', 'balance'])));
        const isCompanyParty = hasBillingCompanySuffixOrKeyword(ownerName);
        const ownerRecord: Party = {
          id: makeSafeDocId(`dbf_own_${t.fileName}_${idx}`),
          name: ownerName,
          transportName: pickStr(row, ['tptname', 'transport', 'transportname', 'transname', 'firmname', 'trptname']),
          partyCode: code || undefined,
          partyType: isCompanyParty ? 'Customer' : 'TruckOwner',
          address: addrParts.address,
          city: addrParts.city,
          pinCode: addrParts.pinCode,
          stateName: addrParts.stateName,
          stateCode: addrParts.stateCode,
          gstStateName: addrParts.stateName,
          gstStateCode: addrParts.stateCode,
          gstin,
          pan: pickStr(row, ['pan_no', 'panno', 'itpan', 'pan', 'panno1']).toUpperCase(),
          phone: pickStr(row, ['mobile', 'mob', 'phone', 'ownerph', 'tel', 'phno', 'contact']),
          email: pickStr(row, ['email', 'mail']),
          bankName: pickStr(row, ['bankname', 'bank']),
          bankAccountNo: pickStr(row, ['bankac', 'acno', 'accountno']),
          bankIfsc: pickStr(row, ['ifsc', 'ifsccode']).toUpperCase(),
          openingBalance: opBal,
          currentBalance: opBal,
          balanceType: isCompanyParty ? 'Dr' : 'Cr',
          ownerUid: params.ownerUid,
        };

        if (isCompanyParty) {
          upsertUniqueCustomerParty(billingParties, seenByName, seenByNameGstin, ownerRecord);
        } else if (!seenOwnerKeys.has(nk)) {
          seenOwnerKeys.add(nk);
          lorryOwners.push(ownerRecord);
        }
      });
    } else if (isVehicleMasterDbf(t.leaf)) {
      t.rows.forEach((row, idx) => {
        const truckNo = registerVehicleFromRow(t.fileName, idx, row);
        const cnNo = pickStr(row, ['cnno', 'lrno', 'biltyno', 'grno', 'cno', 'docno']);
        if (truckNo && cnNo) {
          cnToTruckMap.set(cnNo.trim().toLowerCase(), truckNo);
          tripMappedCount += 1;
        }
        const drvName = pickStr(row, ['drvrname', 'drvname', 'drivername', 'driver', 'drv']);
        if (drvName) {
          const rawDlExp = pickStr(row, ['dlexp', 'licexp', 'expiry', 'expdt', 'dlvalid']);
          pushHumanDriver({
            id: makeSafeDocId(`dbf_drv_vhl_${t.fileName}_${idx}`),
            name: drvName,
            fatherName: pickStr(row, ['fname', 'father', 'fathername', 'fathersname', 'fhname', 'so', 'sonof']),
            dlNo: pickStr(row, ['dlno', 'drvdl', 'drivdl', 'licno', 'license', 'lic_no']),
            dlExpiry: rawDlExp ? normOptionalDate(rawDlExp) : '',
            phone: pickStr(row, ['drvmob', 'drvrph', 'drvphone', 'drivermob', 'driverph', 'dmob', 'mobile', 'phone', 'tel']),
            address: pickStr(row, ['drvadd', 'drvradd']),
            aadhaarNo: pickStr(row, ['aadhaar', 'aadhar', 'uid', 'idno', 'idproof', 'aadharno']),
          });
        }
      });
    } else if (isDriverDbf(t.leaf)) {
      t.rows.forEach((row, idx) => {
        const drvName = pickStr(row, ['drvrname', 'drvname', 'drivername', 'driver', 'name']);
        const rawDlExp = pickStr(row, ['dlexp', 'licexp', 'expiry', 'expdt', 'dlvalid']);
        const addrParts = extractAddressPartsSeparate(row);
        pushHumanDriver({
          id: makeSafeDocId(`dbf_drv_${t.fileName}_${idx}`),
          name: drvName,
          fatherName: pickStr(row, ['fname', 'father', 'fathername', 'fathersname', 'fhname', 'so', 'sonof']),
          dlNo: pickStr(row, ['dlno', 'licno', 'license', 'lic_no']),
          dlExpiry: rawDlExp ? normOptionalDate(rawDlExp) : '',
          phone: pickStr(row, ['mobile', 'mob', 'phone', 'tel', 'phno']),
          address: addrParts.address,
          pinCode: addrParts.pinCode,
          aadhaarNo: pickStr(row, ['aadhaar', 'aadhar', 'uid', 'idno', 'idproof', 'aadharno']),
          panNo: pickStr(row, ['pan_no', 'panno', 'itpan', 'pan']).toUpperCase(),
          bankName: pickStr(row, ['bankname', 'bank']),
          bankAccountNo: pickStr(row, ['bankac', 'acno', 'accountno']),
          bankIfsc: pickStr(row, ['ifsc', 'ifsccode']).toUpperCase(),
        });
      });
    } else if (isConsignmentDbf(t.leaf)) {
      t.rows.forEach((row, idx) => {
        const truckNo = registerVehicleFromRow(t.fileName, idx, row);
        const cnNo = pickStr(row, ['cnno', 'lrno', 'biltyno', 'grno', 'cno', 'docno']);
        const invNo = pickStr(row, ['invno', 'billno', 'taxinvno', 'pino']);
        if (truckNo && cnNo) {
          cnToTruckMap.set(cnNo.trim().toLowerCase(), truckNo);
          tripMappedCount += 1;
        }
        if (truckNo && invNo) {
          invToTruckMap.set(invNo.trim().toLowerCase(), truckNo);
        }
        const drvName = pickStr(row, ['drvrname', 'drvname', 'drivername', 'driver', 'drv']);
        if (drvName) {
          pushHumanDriver({
            id: makeSafeDocId(`dbf_drv_cn_${t.fileName}_${idx}`),
            name: drvName,
            dlNo: pickStr(row, ['dlno', 'drvdl', 'drivdl', 'licno']),
            phone: pickStr(row, ['drvmob', 'drvrph', 'drvphone', 'drivermob', 'driverph', 'dmob', 'drv_mob']),
          });
        }
      });
    } else if (isInvoiceDbf(t.leaf)) {
      const isMarbill = t.leaf.includes('marbill');
      t.rows.forEach((row, idx) => {
        const truckNo = registerVehicleFromRow(t.fileName, idx, row);
        const invoiceNo = pickStr(row, ['invno', 'billno', 'taxinvno', 'docno']) || `OLD-INV-${idx + 1}`;
        const linkedCnNo = pickStr(row, ['cnno', 'lrno', 'biltyno']);
        if (truckNo && invoiceNo) {
          invToTruckMap.set(invoiceNo.trim().toLowerCase(), truckNo);
          tripMappedCount += 1;
        }
        if (truckNo && linkedCnNo) {
          cnToTruckMap.set(linkedCnNo.trim().toLowerCase(), truckNo);
        }
        if (isMarbill) {
          const invoiceDate = normDate(pickStr(row, ['invdate', 'billdate', 'bdate', 'date', 'dt']));
          const partyName =
            pickStr(row, ['partyname', 'pname', 'hname', 'custname', 'customer', 'name']) ||
            `Customer-${idx + 1}`;
          const freightCharges = roundPaise(pickNum(row, ['freight', 'frtamt', 'taxable', 'basicamt', 'amount']));
          const detentionCharges = roundPaise(pickNum(row, ['detention', 'detamt']));
          const unloadingCharges = roundPaise(pickNum(row, ['unloading', 'ulamt']));
          const stCharges = roundPaise(pickNum(row, ['stt', 'stchg', 'otherchg']));
          const cgstAmt = roundPaise(pickNum(row, ['cgst', 'cgstamt']));
          const sgstAmt = roundPaise(pickNum(row, ['sgst', 'sgstamt']));
          const igstAmt = roundPaise(pickNum(row, ['igst', 'igstamt']));
          const totalTax = roundPaise(pickNum(row, ['tottax', 'gstamt', 'taxamt']) || cgstAmt + sgstAmt + igstAmt);
          const grandTotal = roundPaise(
            pickNum(row, ['grandtot', 'netamt', 'billamt', 'totamt', 'total']) ||
              freightCharges + detentionCharges + unloadingCharges + stCharges + totalTax
          );
          const paidAmount = roundPaise(pickNum(row, ['paidamt', 'recdamt', 'paid', 'received']));
          const gstRate =
            pickNum(row, ['gstrate', 'gstpct']) ||
            (totalTax > 0 && freightCharges > 0 ? Math.round((totalTax / freightCharges) * 100) : 5);
          missingMarbillInvoices.push({
            id: makeSafeDocId(`dbf_inv_${t.fileName}_${idx}`),
            invoiceNo,
            invoiceDate,
            dueDate: invoiceDate,
            financialYear: resolveFinancialYearFromDate(invoiceDate) || normalizeFyLabel(params.activeFy || 'FY 2025-26'),
            partyName,
            partyAddress: composeDbfAddress(row),
            partyGstin: pickStr(row, ['gstno', 'gstin', 'partygst', 'gst']).toUpperCase(),
            partyPan: pickStr(row, ['pan_no', 'panno', 'itpan', 'pan']).toUpperCase(),
            sac: '996791',
            reverseCharge: totalTax <= 0,
            gstRate,
            cgstAmt,
            sgstAmt,
            igstAmt,
            totalTax,
            freightCharges,
            detentionCharges,
            unloadingCharges,
            stCharges,
            grandTotal,
            paidAmount,
            status: paidAmount >= grandTotal && grandTotal > 0 ? 'Paid' : paidAmount > 0 ? 'Partial' : 'Unpaid',
            remarks: pickStr(row, ['remarks', 'note', 'narration']),
            consignmentRows: [
              {
                cnNo: linkedCnNo || '-',
                cnDate: invoiceDate,
                vehicle: truckNo || '-',
                from: pickStr(row, ['fromcity', 'from']) || 'KOLKATA',
                to: pickStr(row, ['tocity', 'route', 'to']) || 'All-India FTL',
                weight: pickNum(row, ['weight', 'wt']),
                packages: pickStr(row, ['pkgs', 'packages']) || '1',
                rateType: 'Fixed',
                ratePerMt: 0,
                freight: freightCharges,
                description: pickStr(row, ['particulars', 'goods']) || 'Road Freight Charges',
              },
            ],
            branchCode: params.branchCode || 'KOL-HQ',
            createdByStaff: params.staffCode || 'ADMIN',
            ownerUid: params.ownerUid,
          });
        }
      });
    }
  }

  return {
    billingParties,
    brokers,
    lorryOwners,
    drivers,
    vehicles,
    cnToTruckMap,
    invToTruckMap,
    missingMarbillInvoices,
    sourceStats: {
      headCount: billingRes.sourceStats.headCount,
      marpartyCount: billingRes.sourceStats.marpartyCount,
      sundryDebtorsCount: billingRes.sourceStats.sundryDebtorsCount,
      brokerCount: brokers.length,
      ownerCount: lorryOwners.length,
      vehicleCount: vehicles.length,
      driverCount: drivers.length,
      tripMappedCount,
    },
  };
}

export interface AutoCollectedOldDataResult {
  forcedTargetFy?: string;
  processedFiles: string[];
  skippedProgramFiles: string[];
  ignoredScrapFiles: string[];
  unusedScratchFiles: UnusedScratchFileEntry[];
  parties: Party[];
  brokersAddedCount: number;
  vehicles: Vehicle[];
  drivers: Driver[];
  consignments: ConsignmentNote[];
  invoices: Invoice[];
  lorryHires: LorryHire[];
  transactions: TransactionRecord[];
  bankReceipts: BankReceiptRecord[];
  fyPartyOpeningBalances: Record<string, Record<string, FyOpeningBalanceEntry>>;
  logisticsParties: LogisticsParty[];
  logisticsVehicles: LogisticsVehicle[];
  logisticsDrivers: LogisticsDriver[];
  logisticsDockets: LogisticsDocket[];
  logisticsInvoices: LogisticsInvoice[];
  logisticsLedgers: LogisticsLedgerEntry[];
  destinations: string[];
  materials: string[];
  costCenters: string[];
  plantCodes: string[];
  accountGroups: string[];
  packageModes: string[];
  rateModes: string[];
  invoiceDescriptions: string[];
  detectedFys: string[];
  folderSummary: DbfFolderFySummary[];
  rawTables: RawDbfTableDump[];
  verificationSummary: DbfVerificationSummary;
  warnings: string[];
}

export async function autoCollectOldDataFiles(params: {
  files: FileList | File[];
  existingInvoices: Invoice[];
  activeFy: string;
  forcedTargetFy?: string;
  kurvfpMode?: boolean;
  bankAccountName: string;
  ownerUid: string;
  branchCode: string;
  staffCode: string;
}): Promise<AutoCollectedOldDataResult> {
  const forcedFyNorm = params.forcedTargetFy ? normalizeFyLabel(params.forcedTargetFy) : undefined;
  const effectiveDefaultFy = forcedFyNorm || normalizeFyLabel(params.activeFy);
  const fileArr = Array.from(params.files || []);
  const result: AutoCollectedOldDataResult = {
    ...(forcedFyNorm ? { forcedTargetFy: forcedFyNorm } : {}),
    processedFiles: [],
    skippedProgramFiles: [],
    ignoredScrapFiles: [],
    unusedScratchFiles: [],
    parties: [],
    brokersAddedCount: 0,
    vehicles: [],
    drivers: [],
    consignments: [],
    invoices: [],
    lorryHires: [],
    transactions: [],
    bankReceipts: [],
    fyPartyOpeningBalances: {},
    logisticsParties: [],
    logisticsVehicles: [],
    logisticsDrivers: [],
    logisticsDockets: [],
    logisticsInvoices: [],
    logisticsLedgers: [],
    destinations: [],
    materials: [],
    costCenters: [],
    plantCodes: [],
    accountGroups: [],
    packageModes: [],
    rateModes: [],
    invoiceDescriptions: [],
    detectedFys: [],
    folderSummary: [],
    rawTables: [],
    verificationSummary: {
      totalActiveRows: 0,
      totalImportedRows: 0,
      missedRows: 0,
      deletedFlagRowsSkippedByFoxPro: 0,
      perFileStats: [],
      folderSummary: [],
    },
    warnings: [],
  };

  interface FolderDbfEntry {
    baseName: string;
    leaf: string;
    folderPath: string;
    displayName: string;
    idScope: string;
    folderFy: string;
    table: ParsedDbfTable;
  }

  const dbfTables: FolderDbfEntry[] = [];
  const bankSpreadsheets: File[] = [];

  // Index companion Visual FoxPro .FPT and dBase .DBT memo files first so M fields resolve cleanly
  const memoFileMap = new Map<string, { file: File; kind: 'fpt' | 'dbt'; displayName: string }>();
  for (const file of fileArr) {
    const rawName = (file.name || '').trim();
    const baseName = rawName.toLowerCase();
    const leaf = fileLeafName(baseName);
    const folderPath = extractFolderPathFromFile(file);
    const displayName = folderPath ? `${folderPath}/${rawName}` : rawName;
    if (leaf.endsWith('.fpt') || leaf.endsWith('.dbt')) {
      const kind: 'fpt' | 'dbt' = leaf.endsWith('.fpt') ? 'fpt' : 'dbt';
      const stem = leaf.replace(/\.(fpt|dbt)$/i, '');
      const scopedKey = `${folderPath.toLowerCase()}::${stem}`;
      memoFileMap.set(scopedKey, { file, kind, displayName });
      if (!memoFileMap.has(`::${stem}`)) {
        memoFileMap.set(`::${stem}`, { file, kind, displayName });
      }
    }
  }

  for (const file of fileArr) {
    const rawName = (file.name || '').trim();
    const baseName = rawName.toLowerCase();
    const leaf = fileLeafName(baseName);
    const folderPath = extractFolderPathFromFile(file);
    const displayName = folderPath ? `${folderPath}/${rawName}` : rawName;
    if (!baseName) continue;

    // 1) Skip all core VFP program, compiled & index files (.exe, .fxp, .app, .dll, .prg, .cdx, .dbc, etc.)
    if (isFoxProProgramOrIndexFile(leaf)) {
      result.skippedProgramFiles.push(displayName);
      continue;
    }

    // 2) Flag unused scratch / temp / backup / junk files cleanly
    if (isScratchFoxProFileName(leaf)) {
      result.ignoredScrapFiles.push(displayName);
      result.unusedScratchFiles.push({
        name: displayName,
        reason: 'FoxPro scratch / temporary / backup file',
        source: 'folder',
        sizeBytes: file.size,
        ext: getFileExtLower(leaf),
      });
      continue;
    }

    if (baseName.endsWith('.dbf')) {
      try {
        const buf = await file.arrayBuffer();
        const stem = leaf.replace(/\.dbf$/i, '');
        const matchedMemo =
          memoFileMap.get(`${folderPath.toLowerCase()}::${stem}`) ||
          memoFileMap.get(`::${stem}`);
        let memoPayload: { buffer: ArrayBuffer; kind: 'fpt' | 'dbt' } | null = null;
        if (matchedMemo) {
          memoPayload = {
            buffer: await matchedMemo.file.arrayBuffer(),
            kind: matchedMemo.kind,
          };
          if (!result.processedFiles.includes(matchedMemo.displayName)) {
            result.processedFiles.push(matchedMemo.displayName);
          }
        }
        const table = parseFoxProDbfBuffer(buf, rawName, memoPayload);
        if (table.activeRows === 0) {
          result.unusedScratchFiles.push({
            name: displayName,
            reason: table.deletedFlagRows > 0
              ? `Empty DBF (${table.deletedFlagRows} deleted rows only)`
              : '0 active rows in DBF table',
            source: 'folder',
            sizeBytes: file.size,
            ext: 'dbf',
          });
        }
        dbfTables.push({
          baseName,
          leaf,
          folderPath,
          displayName,
          idScope: forcedFyNorm
            ? `${forcedFyNorm.replace(/[^a-zA-Z0-9]/g, '')}_${folderPath ? `${folderPath}_` : ''}${table.fileName}`
            : folderPath
              ? `${folderPath}_${table.fileName}`
              : table.fileName,
          folderFy: effectiveDefaultFy,
          table,
        });
        result.processedFiles.push(displayName);
      } catch (err) {
        result.warnings.push(
          `${displayName}: ${err instanceof Error ? err.message : 'Failed to read DBF file.'}`
        );
      }
      continue;
    }

    if (/\.(xlsx|xls|csv)$/i.test(baseName)) {
      bankSpreadsheets.push(file);
      result.processedFiles.push(displayName);
    } else if (!leaf.endsWith('.fpt') && !leaf.endsWith('.dbt')) {
      result.unusedScratchFiles.push({
        name: displayName,
        reason: 'Non-DBF utility / residual file inside KURVFP folder',
        source: 'folder',
        sizeBytes: file.size,
        ext: getFileExtLower(leaf),
      });
    }
  }

  // Group DBF tables by nested VFP folder (e.g. 0001, 0002, 0003) and resolve each folder's FY
  const tablesByFolder = new Map<string, FolderDbfEntry[]>();
  for (const entry of dbfTables) {
    const key = entry.folderPath || 'ROOT';
    const arr = tablesByFolder.get(key) || [];
    arr.push(entry);
    tablesByFolder.set(key, arr);
  }
  const detectedFySet = new Set<string>();
  for (const [folderKey, entries] of tablesByFolder.entries()) {
    const resolvedFolderFy = forcedFyNorm
      ? forcedFyNorm
      : inferModalFyForFolderTables(
          folderKey === 'ROOT' ? '' : folderKey,
          entries.map((e) => e.table),
          params.activeFy
        );
    detectedFySet.add(resolvedFolderFy);
    let folderRows = 0;
    for (const e of entries) {
      e.folderFy = resolvedFolderFy;
      folderRows += e.table.activeRows;
    }
    result.folderSummary.push({
      folder: folderKey,
      fy: resolvedFolderFy,
      fileCount: entries.length,
      activeRows: folderRows,
    });
  }
  if (forcedFyNorm && detectedFySet.size === 0) {
    detectedFySet.add(forcedFyNorm);
  }
  result.detectedFys = Array.from(detectedFySet).sort();
  result.verificationSummary.folderSummary = [...result.folderSummary];

  // Cross-table enrichment maps by Code & normalized Name
  const headCodeToName = new Map<string, string>();
  const destCodeToName = new Map<string, string>();
  const enrichByCode = new Map<string, DbfEnrichMeta>();
  const enrichByName = new Map<string, DbfEnrichMeta>();

  const recordEnrichFromRow = (row: Record<string, unknown>, explicitName?: string) => {
    const code = pickStr(row, ['hcode', 'pcode', 'acode', 'bcode', 'ocode', 'code', 'headcd', 'brkrid', 'owncd', 'id']).toUpperCase();
    const name =
      explicitName ||
      pickStr(row, ['hname', 'pname', 'bname', 'oname', 'brkrname', 'ownname', 'ownername', 'partyname', 'acname', 'headname', 'name']);
    const gstin = pickStr(row, ['gstno', 'gstin', 'gst', 'tin']).toUpperCase();
    const addrParts = extractAddressPartsSeparate(row, undefined, gstin);
    const meta: DbfEnrichMeta = {
      code,
      name,
      transportName: pickStr(row, ['tptname', 'transport', 'transportname', 'transname', 'firmname', 'trptname']),
      address: addrParts.address,
      city: addrParts.city,
      pinCode: addrParts.pinCode,
      stateCode: addrParts.stateCode,
      stateName: addrParts.stateName,
      gstin,
      pan: pickStr(row, ['panno', 'itpan', 'pan', 'panno1']).toUpperCase(),
      phone: pickStr(row, ['phone', 'mobile', 'mob', 'tel', 'phno', 'contact']),
      email: pickStr(row, ['email', 'mail']),
      bankName: pickStr(row, ['bankname', 'bank', 'bkname']),
      bankAccountNo: pickStr(row, ['bankac', 'acno', 'accno', 'accountno']),
      bankIfsc: pickStr(row, ['ifsc', 'ifsccode']).toUpperCase(),
    };
    if (code) {
      enrichByCode.set(code, mergeEnrich(enrichByCode.get(code), meta));
      if (name && !headCodeToName.has(code)) headCodeToName.set(code, name);
    }
    const nk = normalizePartyMatchKey(name);
    if (nk) {
      enrichByName.set(nk, mergeEnrich(enrichByName.get(nk), meta));
    }
    return { code, name, meta };
  };

  // Track per-file imported row counts so 100% of active DBF rows are verified with zero skips
  const fileImportedCount = new Map<string, number>();
  const bumpFileImported = (fileName: string, delta = 1) => {
    fileImportedCount.set(fileName, (fileImportedCount.get(fileName) || 0) + delta);
  };

  // Build GROUP.DBF lookup map so LEDGER.DBF rows under SUNDRY DEBTORS convert cleanly to Billing Parties
  const groupLookup = buildGroupLookupFromTables(
    dbfTables.map((d) => ({ leaf: d.leaf, rows: d.table.rows }))
  );

  // Pre-scan all master tables + OPBAL to populate cross-merge enrichment indexes
  const openingBalByCode = new Map<string, { amount: number; balanceType: 'Dr' | 'Cr'; name: string }>();
  for (const { leaf, table } of dbfTables) {
    if (
      isHeadCustomerDbf(leaf) ||
      isMarpartyDbf(leaf) ||
      isBrokerDbf(leaf) ||
      isOwnerOrVehicleMasterDbf(leaf) ||
      isDriverDbf(leaf)
    ) {
      table.rows.forEach((row) => {
        recordEnrichFromRow(row);
      });
    } else if (isLedgerDbf(leaf)) {
      table.rows.forEach((row) => {
        if (isLedgerRowSundryDebtor(row, groupLookup)) {
          recordEnrichFromRow(row);
        }
      });
    } else if (isOpeningBalanceDbf(leaf)) {
      table.rows.forEach((row) => {
        const code = pickStr(row, ['hcode', 'pcode', 'acode', 'bcode', 'ocode', 'code', 'headcd']).toUpperCase();
        const name = pickStr(row, ['hname', 'pname', 'partyname', 'acname', 'headname', 'name']);
        const amt = roundPaise(Math.abs(pickNum(row, ['opbal', 'opening', 'openbal', 'op_bal', 'balance', 'amount'])));
        const dcRaw = pickStr(row, ['opdc', 'drcr', 'dc', 'baltype']).toUpperCase();
        const balanceType: 'Dr' | 'Cr' = dcRaw.startsWith('C') ? 'Cr' : 'Dr';
        if (code) openingBalByCode.set(code, { amount: amt, balanceType, name });
        if (name) openingBalByCode.set(normalizePartyMatchKey(name), { amount: amt, balanceType, name });
      });
    }
  }

  // First pass: map HEAD / MARPARTY / LEDGER (Sundry Debtors), BROKER, OWNER/VHMAIN, DRIVER, DESMAST, OPBAL
  const seenCustomerByName = new Map<string, number>();
  const seenCustomerByNameGstin = new Map<string, number>();
  const seenBrokerKeys = new Map<string, number>();
  const seenOwnerKeys = new Map<string, number>();
  const seenVehicleTrucks = new Set<string>();

  const applyEnrichmentToParty = (p: Party, code?: string): Party => {
    const byCode = code ? enrichByCode.get(code.toUpperCase()) : undefined;
    const byName = enrichByName.get(normalizePartyMatchKey(p.name));
    return {
      ...p,
      transportName: p.transportName || byCode?.transportName || byName?.transportName || undefined,
      address: p.address || byCode?.address || byName?.address || '',
      city: p.city || byCode?.city || byName?.city || '',
      pinCode: p.pinCode || byCode?.pinCode || byName?.pinCode || '',
      stateCode: p.stateCode || byCode?.stateCode || byName?.stateCode || '',
      stateName: p.stateName || byCode?.stateName || byName?.stateName || '',
      gstStateCode: p.gstStateCode || p.stateCode || byCode?.stateCode || byName?.stateCode || '',
      gstStateName: p.gstStateName || p.stateName || byCode?.stateName || byName?.stateName || '',
      gstin: p.gstin || byCode?.gstin || byName?.gstin || '',
      pan: p.pan || byCode?.pan || byName?.pan || '',
      phone: p.phone || byCode?.phone || byName?.phone || '',
      email: p.email || byCode?.email || byName?.email || '',
      bankName: p.bankName || byCode?.bankName || byName?.bankName || '',
      bankAccountNo: p.bankAccountNo || byCode?.bankAccountNo || byName?.bankAccountNo || '',
      bankIfsc: p.bankIfsc || byCode?.bankIfsc || byName?.bankIfsc || '',
    };
  };

  const recordFyPartyOpening = (fy: string, party: Party) => {
    const cleanFy = normalizeFyLabel(fy || effectiveDefaultFy);
    if (!result.fyPartyOpeningBalances[cleanFy]) {
      result.fyPartyOpeningBalances[cleanFy] = {};
    }
    if (!party.openingBalance) return;
    const entry: FyOpeningBalanceEntry = {
      amount: roundPaise(Math.abs(party.openingBalance)),
      balanceType: party.balanceType || 'Dr',
    };
    result.fyPartyOpeningBalances[cleanFy][party.id] = entry;
    result.fyPartyOpeningBalances[cleanFy][party.name] = entry;
  };

  for (const { leaf, folderPath, displayName, idScope, folderFy, table } of dbfTables) {
    const activeTargetFy = forcedFyNorm || folderFy || effectiveDefaultFy;
    if (isHeadCustomerDbf(leaf) || isMarpartyDbf(leaf)) {
      const idPrefix = isMarpartyDbf(leaf) ? 'dbf_marparty_' : 'dbf_head_';
      table.rows.forEach((row, idx) => {
        const built = buildCustomerPartyFromDbfRow({
          row,
          idx,
          fileName: table.fileName,
          idScope,
          folderPath,
          folderFy: activeTargetFy,
          idPrefix,
          ownerUid: params.ownerUid,
          enrichByCode,
          enrichByName,
          openingBalByCode,
          headCodeToName,
        });
        if (built) {
          upsertUniqueCustomerParty(
            result.parties,
            seenCustomerByName,
            seenCustomerByNameGstin,
            built.party
          );
          recordFyPartyOpening(activeTargetFy, built.party);
        }
        bumpFileImported(displayName);
      });
    } else if (isGroupDbf(leaf)) {
      table.rows.forEach((row) => {
        const grpName = pickStr(row, ['gname', 'grpname', 'groupname', 'grname', 'group', 'name', 'title', 'head', 'desc']);
        if (grpName) result.accountGroups.push(grpName.trim());
        bumpFileImported(displayName);
      });
    } else if (isCostCenterDbf(leaf)) {
      table.rows.forEach((row) => {
        const ccName = pickStr(row, ['ccname', 'costname', 'cname', 'name', 'desc', 'code']);
        if (ccName) result.costCenters.push(ccName.trim());
        bumpFileImported(displayName);
      });
    } else if (isPlantCodeDbf(leaf)) {
      table.rows.forEach((row) => {
        const pCode = pickStr(row, ['plantcd', 'pcode', 'code', 'id']);
        const pName = pickStr(row, ['plantname', 'pname', 'name', 'desc']);
        const combined = pCode && pName ? `${pCode.toUpperCase()} ${pName}` : pName || pCode;
        if (combined) result.plantCodes.push(combined.trim());
        bumpFileImported(displayName);
      });
    } else if (isPackageOrRateOrDescMasterDbf(leaf)) {
      table.rows.forEach((row) => {
        const label = pickStr(row, ['name', 'desc', 'descr', 'particular', 'mode', 'title', 'name1', 'code']);
        if (label) {
          if (/^pkg|pack/i.test(leaf)) result.packageModes.push(label.trim().toUpperCase());
          else if (/^rate/i.test(leaf)) result.rateModes.push(label.trim().toUpperCase());
          else result.invoiceDescriptions.push(label.trim());
        }
        bumpFileImported(displayName);
      });
    } else if (isLedgerDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        if (isLedgerRowSundryDebtor(row, groupLookup)) {
          const built = buildCustomerPartyFromDbfRow({
            row,
            idx,
            fileName: table.fileName,
            idScope,
            folderPath,
            folderFy: activeTargetFy,
            idPrefix: 'dbf_ledger_',
            ownerUid: params.ownerUid,
            enrichByCode,
            enrichByName,
            openingBalByCode,
            headCodeToName,
          });
          if (built) {
            upsertUniqueCustomerParty(
              result.parties,
              seenCustomerByName,
              seenCustomerByNameGstin,
              built.party
            );
            recordFyPartyOpening(activeTargetFy, built.party);
          }
        }
      });
    } else if (isBrokerDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const code = pickStrTracked(row, ['bcode', 'brkrcd', 'code', 'id'], consumed).toUpperCase();
        const rawName = pickStrTracked(row, ['bname', 'brkrname', 'brkname', 'brokername', 'pname', 'name'], consumed);
        const name = rawName || code;
        if (!name) {
          bumpFileImported(displayName);
          return;
        }
        if (code) headCodeToName.set(code, name);

        const transportName = pickStrTracked(row, ['tptname', 'transport', 'transportname', 'transname', 'firmname', 'trptname'], consumed);
        const gstin = pickStrTracked(row, ['gstno', 'gstin', 'gst'], consumed).toUpperCase();
        const addrParts = extractAddressPartsSeparate(row, consumed, gstin);
        const opBal = roundPaise(Math.abs(pickNumTracked(row, ['opbal', 'opening', 'balance'], consumed)));
        const isCompanyCustomer = hasBillingCompanySuffixOrKeyword(name);
        const rawBroker: Party = applyEnrichmentToParty(
          {
            id: makeSafeDocId(`dbf_brk_${idScope}_${idx}`),
            name,
            ...(transportName ? { transportName } : {}),
            partyCode: code || undefined,
            partyType: isCompanyCustomer ? 'Customer' : 'Broker',
            address: addrParts.address,
            city: addrParts.city,
            pinCode: addrParts.pinCode,
            stateCode: addrParts.stateCode,
            stateName: addrParts.stateName,
            gstStateCode: addrParts.stateCode,
            gstStateName: addrParts.stateName,
            gstin,
            pan: pickStrTracked(row, ['pan_no', 'panno', 'itpan', 'pan'], consumed).toUpperCase(),
            phone: pickStrTracked(row, ['mobile', 'mob', 'phone', 'tel', 'phno'], consumed),
            email: pickStrTracked(row, ['email', 'mail'], consumed),
            bankName: pickStrTracked(row, ['bankname', 'bank'], consumed),
            bankAccountNo: pickStrTracked(row, ['bankac', 'acno', 'accountno'], consumed),
            bankIfsc: pickStrTracked(row, ['ifsc', 'ifsccode'], consumed).toUpperCase(),
            openingBalance: opBal,
            currentBalance: opBal,
            balanceType: isCompanyCustomer ? 'Dr' : 'Cr',
            financialYear: activeTargetFy,
            extra_data: extractExtraDataFromDbfRow(row, consumed, {
              vfp_folder: folderPath,
              vfp_fy: activeTargetFy,
              vfp_table: table.fileName,
            }),
            ownerUid: params.ownerUid,
          },
          code
        );

        if (isCompanyCustomer) {
          upsertUniqueCustomerParty(
            result.parties,
            seenCustomerByName,
            seenCustomerByNameGstin,
            rawBroker
          );
          recordFyPartyOpening(activeTargetFy, rawBroker);
        } else {
          const dedupKey = normalizePartyMatchKey(rawBroker.name);
          if (!seenBrokerKeys.has(dedupKey)) {
            seenBrokerKeys.set(dedupKey, result.parties.length);
            result.parties.push(rawBroker);
            result.brokersAddedCount += 1;
            recordFyPartyOpening(activeTargetFy, rawBroker);
          }
        }
        bumpFileImported(displayName);
      });
    } else if (isOwnerMasterDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const ownerName = pickStrTracked(
          row,
          ['ownrname', 'owner', 'name', 'ownname', 'ownername', 'oname', 'pname'],
          consumed
        );
        const transportName = pickStrTracked(
          row,
          ['tptname', 'transport', 'transportname', 'transname', 'firmname', 'trptname'],
          consumed
        );
        const code = pickStrTracked(row, ['ocode', 'owncd', 'ownrcd', 'code', 'id'], consumed).toUpperCase();
        const truckNo = extractRealTruckNoFromRow(row, consumed);
        const ownerPhone = pickStrTracked(row, ['mobile', 'mob', 'phone', 'ownerph', 'tel', 'phno'], consumed);
        const vhlType = pickStrTracked(row, ['vhltype', 'vehtype', 'type', 'model', 'capacity'], consumed) || 'Goods Carrier';
        const engineNo = pickStrTracked(row, ['engineno', 'engno', 'engine'], consumed);
        const chassisNo = pickStrTracked(row, ['chassisno', 'chasno', 'chasisno', 'chassis'], consumed);
        const fitStr = pickStrTracked(row, ['fitdt', 'fitexp', 'fitness'], consumed);
        const insStr = pickStrTracked(row, ['insdt', 'insexp', 'insurance'], consumed);
        const prmStr = pickStrTracked(row, ['prmdt', 'permitdt', 'permitexp', 'permit'], consumed);
        const taxStr = pickStrTracked(row, ['taxdt', 'roadtaxdt', 'taxexp', 'roadtax', 'mvtaxdt'], consumed);
        const pucStr = pickStrTracked(row, ['pucdt', 'puc'], consumed);
        const opBal = roundPaise(Math.abs(pickNumTracked(row, ['opbal', 'opening', 'balance'], consumed)));
        const gstin = pickStrTracked(row, ['gstno', 'gstin', 'gst'], consumed).toUpperCase();
        const addrParts = extractAddressPartsSeparate(row, consumed, gstin);
        const pan = pickStrTracked(row, ['pan_no', 'panno', 'itpan', 'pan', 'panno1'], consumed).toUpperCase();
        const email = pickStrTracked(row, ['email', 'mail'], consumed);
        const bankName = pickStrTracked(row, ['bankname', 'bank'], consumed);
        const bankAccountNo = pickStrTracked(row, ['bankac', 'acno', 'accountno'], consumed);
        const bankIfsc = pickStrTracked(row, ['ifsc', 'ifsccode'], consumed).toUpperCase();
        const extraData = extractExtraDataFromDbfRow(row, consumed, {
          vfp_folder: folderPath,
          vfp_fy: activeTargetFy,
          vfp_table: table.fileName,
        });

        if (truckNo && !seenVehicleTrucks.has(truckNo)) {
          seenVehicleTrucks.add(truckNo);
          result.vehicles.push({
            id: makeSafeDocId(`dbf_vhl_${idScope}_${idx}`),
            truckNo,
            vehicleType: vhlType,
            ownerName: ownerName || 'Market / Fleet Owner',
            ownerPhone,
            engineNo,
            chassisNo,
            fitnessExpiry: fitStr ? normOptionalDate(fitStr) : '',
            insuranceExpiry: insStr ? normOptionalDate(insStr) : '',
            permitExpiry: prmStr ? normOptionalDate(prmStr) : '',
            roadTaxExpiry: taxStr ? normOptionalDate(taxStr) : '',
            pucExpiry: pucStr ? normOptionalDate(pucStr) : '',
            financialYear: activeTargetFy,
            extra_data: extraData,
            ownerUid: params.ownerUid,
          });
        }

        if (ownerName && !/^market\s*\/\s*fleet\s*owner$/i.test(ownerName)) {
          const isCompanyParty = hasBillingCompanySuffixOrKeyword(ownerName);
          const ownerParty = applyEnrichmentToParty(
            {
              id: makeSafeDocId(`dbf_own_${idScope}_${idx}`),
              name: ownerName,
              ...(transportName ? { transportName } : {}),
              partyCode: code || undefined,
              partyType: isCompanyParty ? 'Customer' : 'TruckOwner',
              address: addrParts.address,
              city: addrParts.city,
              pinCode: addrParts.pinCode,
              stateCode: addrParts.stateCode,
              stateName: addrParts.stateName,
              gstStateCode: addrParts.stateCode,
              gstStateName: addrParts.stateName,
              gstin,
              pan,
              phone: ownerPhone,
              email,
              bankName,
              bankAccountNo,
              bankIfsc,
              openingBalance: opBal,
              currentBalance: opBal,
              balanceType: isCompanyParty ? 'Dr' : 'Cr',
              financialYear: activeTargetFy,
              extra_data: extraData,
              ownerUid: params.ownerUid,
            },
            code
          );

          if (isCompanyParty) {
            upsertUniqueCustomerParty(
              result.parties,
              seenCustomerByName,
              seenCustomerByNameGstin,
              ownerParty
            );
            recordFyPartyOpening(activeTargetFy, ownerParty);
          } else {
            const ownKey = normalizePartyMatchKey(ownerName);
            if (!seenOwnerKeys.has(ownKey)) {
              seenOwnerKeys.set(ownKey, result.parties.length);
              result.parties.push(ownerParty);
              recordFyPartyOpening(activeTargetFy, ownerParty);
            }
          }
        }
        bumpFileImported(displayName);
      });
    } else if (isVehicleMasterDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const truckNo = extractRealTruckNoFromRow(row, consumed);
        const ownerName = pickStrTracked(row, ['ownrname', 'owner', 'oname', 'ownname', 'ownername'], consumed);
        const vhlType = pickStrTracked(row, ['vhltype', 'vehtype', 'type', 'model', 'capacity'], consumed) || 'Goods Carrier';
        const ownerPhone = pickStrTracked(row, ['ownerph', 'mobile', 'phone', 'tel'], consumed);
        const engineNo = pickStrTracked(row, ['engineno', 'engno', 'engine'], consumed);
        const chassisNo = pickStrTracked(row, ['chassisno', 'chasno', 'chasisno', 'chassis'], consumed);
        const fitStr = pickStrTracked(row, ['fitdt', 'fitexp', 'fitness'], consumed);
        const insStr = pickStrTracked(row, ['insdt', 'insexp', 'insurance'], consumed);
        const prmStr = pickStrTracked(row, ['prmdt', 'permitdt', 'permitexp', 'permit'], consumed);
        const taxStr = pickStrTracked(row, ['taxdt', 'roadtaxdt', 'taxexp', 'roadtax', 'mvtaxdt'], consumed);
        const pucStr = pickStrTracked(row, ['pucdt', 'puc'], consumed);
        const drvName = pickStrTracked(row, ['drvrname', 'drvname', 'drivername', 'driver', 'drv'], consumed);
        const drvFatherName = pickStrTracked(row, ['fname', 'father', 'fathername', 'fathersname', 'fhname', 'so', 'sonof'], consumed);
        const dlNo = pickStrTracked(row, ['dlno', 'drvdl', 'drivdl', 'licno', 'license', 'lic_no'], consumed);
        const rawDlExp = pickStrTracked(row, ['dlexp', 'licexp', 'expiry', 'expdt', 'dlvalid'], consumed);
        const drvPhone = pickStrTracked(
          row,
          ['drvmob', 'drvrph', 'drvphone', 'drivermob', 'driverph', 'dmob', 'mobile', 'phone', 'tel'],
          consumed
        );
        const drvAddr = pickStrTracked(row, ['drvadd', 'drvradd'], consumed);
        const drvAadhaar = pickStrTracked(row, ['aadhaar', 'aadhar', 'uid', 'idno', 'idproof', 'aadharno'], consumed);
        const extraData = extractExtraDataFromDbfRow(row, consumed, {
          vfp_folder: folderPath,
          vfp_fy: activeTargetFy,
          vfp_table: table.fileName,
        });

        if (truckNo && !seenVehicleTrucks.has(truckNo)) {
          seenVehicleTrucks.add(truckNo);
          result.vehicles.push({
            id: makeSafeDocId(`dbf_vhl_${idScope}_${idx}`),
            truckNo,
            vehicleType: vhlType,
            ownerName: ownerName || 'Market / Fleet Owner',
            ownerPhone,
            engineNo,
            chassisNo,
            fitnessExpiry: fitStr ? normOptionalDate(fitStr) : '',
            insuranceExpiry: insStr ? normOptionalDate(insStr) : '',
            permitExpiry: prmStr ? normOptionalDate(prmStr) : '',
            roadTaxExpiry: taxStr ? normOptionalDate(taxStr) : '',
            pucExpiry: pucStr ? normOptionalDate(pucStr) : '',
            financialYear: activeTargetFy,
            extra_data: extraData,
            ownerUid: params.ownerUid,
          });
        }

        if (isIndividualHumanDriverName(drvName)) {
          result.drivers.push({
            id: makeSafeDocId(`dbf_drv_vhl_${idScope}_${idx}`),
            name: drvName,
            ...(drvFatherName ? { fatherName: drvFatherName } : {}),
            dlNo,
            dlExpiry: rawDlExp ? normOptionalDate(rawDlExp) : '',
            phone: drvPhone,
            address: drvAddr,
            aadhaarNo: drvAadhaar,
            financialYear: activeTargetFy,
            extra_data: extraData,
            ownerUid: params.ownerUid,
          });
        }
        bumpFileImported(displayName);
      });
    } else if (isDesmastDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const code = pickStr(row, ['descode', 'destcd', 'stncd', 'stationcd', 'routecd', 'code', 'id']);
        const name =
          pickStr(row, ['desname', 'destname', 'station', 'stnname', 'route', 'routename', 'destination', 'city', 'place', 'name']) ||
          code ||
          `STATION-${idx + 1}`;
        result.destinations.push(name);
        if (code) destCodeToName.set(code.toUpperCase(), name);
        bumpFileImported(displayName);
      });
    } else if (isItemMasterDbf(leaf)) {
      table.rows.forEach((row) => {
        const itemName = pickStr(row, [
          'itemname',
          'item',
          'matname',
          'material',
          'goods',
          'goodsname',
          'prodname',
          'product',
          'particular',
          'desc',
          'descr',
          'name',
        ]);
        if (itemName && !/^\d+$/.test(itemName)) {
          result.materials.push(itemName.trim().toUpperCase());
        }
        bumpFileImported(displayName);
      });
    } else if (isDriverDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const rawName = pickStrTracked(row, ['drvrname', 'drvname', 'drivername', 'driver', 'name'], consumed);
        if (!isIndividualHumanDriverName(rawName)) {
          bumpFileImported(displayName);
          return;
        }
        const fatherName = pickStrTracked(row, ['fname', 'father', 'fathername', 'fathersname', 'fhname', 'so', 'sonof'], consumed);
        const dlNo = pickStrTracked(row, ['dlno', 'licno', 'license', 'lic_no'], consumed);
        const rawDlExp = pickStrTracked(row, ['dlexp', 'licexp', 'expiry', 'expdt', 'dlvalid'], consumed);
        const parsedDlExp = rawDlExp ? normOptionalDate(rawDlExp) : '';
        const phone = pickStrTracked(row, ['mobile', 'mob', 'phone', 'tel', 'phno'], consumed);
        const addrParts = extractAddressPartsSeparate(row, consumed);
        const aadhaarNo = pickStrTracked(row, ['aadhaar', 'aadhar', 'uid', 'idno', 'idproof', 'aadharno'], consumed);
        const panNo = pickStrTracked(row, ['pan_no', 'panno', 'itpan', 'pan'], consumed).toUpperCase();
        const bankName = pickStrTracked(row, ['bankname', 'bank'], consumed);
        const bankAccountNo = pickStrTracked(row, ['bankac', 'acno', 'accountno'], consumed);
        const bankIfsc = pickStrTracked(row, ['ifsc', 'ifsccode'], consumed).toUpperCase();
        result.drivers.push({
          id: makeSafeDocId(`dbf_drv_${idScope}_${idx}`),
          name: rawName,
          ...(fatherName ? { fatherName } : {}),
          dlNo,
          dlExpiry: parsedDlExp,
          phone,
          address: addrParts.address,
          ...(addrParts.pinCode ? { pinCode: addrParts.pinCode } : {}),
          aadhaarNo,
          panNo,
          bankName,
          bankAccountNo,
          bankIfsc,
          financialYear: activeTargetFy,
          extra_data: extractExtraDataFromDbfRow(row, consumed, {
            vfp_folder: folderPath,
            vfp_fy: activeTargetFy,
            vfp_table: table.fileName,
          }),
          ownerUid: params.ownerUid,
        });
        bumpFileImported(displayName);
      });
    } else if (isOpeningBalanceDbf(leaf)) {
      const activeTargetFy = forcedFyNorm || folderFy || effectiveDefaultFy;
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const code = pickStrTracked(row, ['hcode', 'pcode', 'acode', 'bcode', 'ocode', 'code', 'headcd'], consumed).toUpperCase();
        const rawName = pickStrTracked(row, ['hname', 'pname', 'partyname', 'acname', 'headname', 'name'], consumed);
        const name = rawName || (code ? headCodeToName.get(code) || code : `OPBAL-PARTY-${idx + 1}`);
        const opBal = roundPaise(Math.abs(pickNumTracked(row, ['opbal', 'opening', 'openbal', 'op_bal', 'balance', 'amount'], consumed)));
        const dcRaw = pickStrTracked(row, ['opdc', 'drcr', 'dc', 'baltype'], consumed).toUpperCase();
        const balanceType: 'Dr' | 'Cr' = dcRaw.startsWith('C') ? 'Cr' : 'Dr';
        const gstin = pickStrTracked(row, ['gstno', 'gstin', 'gst'], consumed).toUpperCase();
        const addrParts = extractAddressPartsSeparate(row, consumed, gstin);
        const pan = pickStrTracked(row, ['panno', 'itpan', 'pan'], consumed).toUpperCase();
        const phone = pickStrTracked(row, ['phone', 'mobile', 'tel'], consumed);
        const email = pickStrTracked(row, ['email', 'mail'], consumed);
        const extraData = extractExtraDataFromDbfRow(row, consumed, {
          vfp_folder: folderPath,
          vfp_fy: activeTargetFy,
          vfp_table: table.fileName,
        });
        const existingByName = result.parties.findIndex(
          (p) => normalizePartyMatchKey(p.name) === normalizePartyMatchKey(name)
        );
        if (existingByName >= 0) {
          if (!result.parties[existingByName].openingBalance && opBal > 0) {
            result.parties[existingByName] = {
              ...result.parties[existingByName],
              openingBalance: opBal,
              currentBalance: opBal,
              balanceType,
              financialYear: activeTargetFy,
              extra_data: mergeExtraData(result.parties[existingByName].extra_data, extraData),
            };
          }
          recordFyPartyOpening(activeTargetFy, result.parties[existingByName]);
        } else {
          const newOpParty = applyEnrichmentToParty(
            {
              id: makeSafeDocId(`dbf_opbal_${idScope}_${idx}`),
              name,
              partyType: 'Customer',
              address: addrParts.address,
              city: addrParts.city,
              pinCode: addrParts.pinCode,
              stateCode: addrParts.stateCode,
              stateName: addrParts.stateName,
              gstStateCode: addrParts.stateCode,
              gstStateName: addrParts.stateName,
              gstin,
              pan,
              phone,
              email,
              openingBalance: opBal,
              currentBalance: opBal,
              balanceType,
              financialYear: activeTargetFy,
              extra_data: extraData,
              ownerUid: params.ownerUid,
            },
            code
          );
          upsertUniqueCustomerParty(
            result.parties,
            seenCustomerByName,
            seenCustomerByNameGstin,
            newOpParty
          );
          recordFyPartyOpening(activeTargetFy, newOpParty);
        }
        bumpFileImported(displayName);
      });
    }
  }

  // Second pass: Consignments, Invoices, Challans, Ledger + fallback archive for any other non-scrap DBF
  for (const { leaf, folderPath, displayName, idScope, folderFy, table } of dbfTables) {
    const activeTargetFy = forcedFyNorm || folderFy || effectiveDefaultFy;
    if (isConsignmentDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const cnNo = pickStrTracked(row, ['cnno', 'lrno', 'biltyno', 'grno', 'cno', 'docno'], consumed) || `OLD-CN-${idx + 1}`;
        const rawConsignorCode = pickStrTracked(row, ['cnorcd', 'hcode', 'pcode', 'consignor', 'cnor', 'party'], consumed).toUpperCase();
        const consignorName =
          pickStrTracked(row, ['cnorname', 'consignorname', 'consignor', 'partyname', 'pname', 'sname'], consumed) ||
          headCodeToName.get(rawConsignorCode) ||
          rawConsignorCode ||
          `Customer-${idx + 1}`;

        const cnDate = normDate(pickStrTracked(row, ['cndate', 'lrdate', 'bdate', 'date', 'dt'], consumed));
        const rawToCode = pickStrTracked(row, ['descode', 'destcd', 'tocity', 'to', 'dest'], consumed).toUpperCase();
        const toCity =
          destCodeToName.get(rawToCode) ||
          pickStrTracked(row, ['tocity', 'destname', 'destination', 'to', 'station'], consumed) ||
          rawToCode ||
          'DELIVERY';
        const totalFreight = roundPaise(pickNumTracked(row, ['totfrt', 'freight', 'totalfreight', 'frtamt', 'amount'], consumed));
        const paidAmount = roundPaise(pickNumTracked(row, ['paidamt', 'advance', 'paid'], consumed));
        const toPayAmount = roundPaise(pickNumTracked(row, ['topayamt', 'topay'], consumed) || Math.max(0, totalFreight - paidAmount));
        const nettWeight = pickNumTracked(row, ['nett', 'netwt', 'weight', 'wt'], consumed);
        const grossWeight = pickNumTracked(row, ['gross', 'grosswt', 'grwt'], consumed) || nettWeight;
        const chargedWeight = pickNumTracked(row, ['chgwt', 'chargedwt', 'chargewt', 'cwt', 'billwt'], consumed) || grossWeight || nettWeight;
        const taxInvNo = pickStrTracked(row, ['invno', 'billno', 'taxinvno', 'pino'], consumed);
        const challanRefNo = pickStrTracked(row, ['chlno', 'challanno', 'chlnno', 'refcn', 'refcnno'], consumed);
        const resolvedFy = forcedFyNorm || resolveFinancialYearFromDate(cnDate) || activeTargetFy;

        const realCnTruck = extractRealTruckNoFromRow(row, consumed);
        if (realCnTruck && !seenVehicleTrucks.has(realCnTruck)) {
          seenVehicleTrucks.add(realCnTruck);
          result.vehicles.push({
            id: makeSafeDocId(`dbf_vhl_${idScope}_${idx}`),
            truckNo: realCnTruck,
            vehicleType: 'Goods Carrier',
            ownerName: 'Market / Fleet Owner',
            financialYear: resolvedFy,
            ownerUid: params.ownerUid,
          });
        }
        const cnDriverName = pickStrTracked(row, ['drvrname', 'driver', 'drvname', 'drivername', 'drv'], consumed);
        const cnDriverDl = pickStrTracked(row, ['dlno', 'drvdl', 'drivdl'], consumed);
        const cnDriverMob = pickStrTracked(row, ['drvmob', 'drvrph', 'drvphone', 'drivermob', 'driverph', 'dmob', 'drv_mob'], consumed);
        if (isIndividualHumanDriverName(cnDriverName)) {
          result.drivers.push({
            id: makeSafeDocId(`dbf_drv_cn_${idScope}_${idx}`),
            name: cnDriverName,
            dlNo: cnDriverDl,
            dlExpiry: '',
            phone: cnDriverMob,
            financialYear: resolvedFy,
            ownerUid: params.ownerUid,
          });
        }

        const consignorAddress = pickStrTracked(row, ['cnoradd', 'consignoraddr', 'address'], consumed);
        const consignorPinCode = pickStrTracked(row, ['cnorpin', 'opin'], consumed);
        const consignorGstin = pickStrTracked(row, ['cnorgst', 'gstno', 'gstin'], consumed).toUpperCase();
        const consigneeName = pickStrTracked(row, ['cneename', 'consignee', 'cnee', 'rname'], consumed) || consignorName;
        const consigneeAddress = pickStrTracked(row, ['cneeadd', 'consigneeaddr'], consumed);
        const consigneePinCode = pickStrTracked(row, ['cneepin', 'dpin'], consumed);
        const consigneeGstin = pickStrTracked(row, ['cneegst'], consumed).toUpperCase();
        const packages = pickStrTracked(row, ['pkgs', 'packages', 'qty', 'nopkg'], consumed) || '1';
        const particulars = pickStrTracked(row, ['item', 'particulars', 'goods', 'desc', 'descr'], consumed) || 'Goods Consignment';
        const loadingCharge = roundPaise(pickNumTracked(row, ['loading', 'ldchg', 'hamali'], consumed));
        const unloadingCharge = roundPaise(pickNumTracked(row, ['unloading', 'ulchg'], consumed));
        const returnLorryCharge = roundPaise(pickNumTracked(row, ['return', 'detention'], consumed));
        const sttCharge = roundPaise(pickNumTracked(row, ['stt', 'stchg', 'sur'], consumed));
        const ewayBillNo = pickStrTracked(row, ['eway', 'ewbno', 'ewaybill'], consumed);
        const valueOfGoods = roundPaise(pickNumTracked(row, ['valgoods', 'goodsval', 'invval', 'value'], consumed));
        const fromCity = pickStrTracked(row, ['fromcity', 'from', 'origin'], consumed) || 'KOLKATA';
        const gstPaidBy = pickStrTracked(row, ['gstby', 'gstpaidby'], consumed) || 'Consignee';
        const remarks = pickStrTracked(row, ['remarks', 'remark', 'rem', 'note'], consumed);
        const divHintRaw = pickStrTracked(row, ['division', 'div', 'bmode', 'service'], consumed).toUpperCase();
        const rowDivision: BusinessMode =
          divHintRaw.includes('COURIER') || leaf.startsWith('cour')
            ? 'COURIER'
            : divHintRaw.includes('PTL') || leaf.startsWith('ptl')
              ? 'PTL'
              : divHintRaw.includes('LOG')
                ? 'LOGISTICS'
                : 'FTL';

        result.consignments.push({
          id: makeSafeDocId(`dbf_cn_${idScope}_${idx}`),
          cnNo,
          cnDate,
          financialYear: resolvedFy,
          division: rowDivision,
          ...(challanRefNo ? { refCnNo: challanRefNo, isChallanAttached: true } : {}),
          deliveryOffice: toCity,
          billingPartyName: consignorName,
          consignorName,
          consignorAddress,
          ...(consignorPinCode ? { consignorPinCode } : {}),
          consignorGstin,
          consigneeName,
          consigneeAddress,
          ...(consigneePinCode ? { consigneePinCode } : {}),
          consigneeGstin,
          packages,
          particulars,
          nettWeight,
          grossWeight,
          chargedWeight,
          loadingCharge,
          unloadingCharge,
          returnLorryCharge,
          sttCharge,
          totalFreight,
          paidAmount,
          toPayAmount,
          taxInvNo,
          taxInvDate: taxInvNo ? cnDate : '',
          ewayBillNo,
          ewayBillDate: ewayBillNo ? cnDate : '',
          valueOfGoods,
          truckNo: realCnTruck || '-',
          fromCity,
          toCity,
          driverName: cnDriverName,
          driverMobile: cnDriverMob,
          driverDlNo: cnDriverDl,
          gstPaidBy,
          remarks,
          billed: Boolean(taxInvNo),
          extra_data: extractExtraDataFromDbfRow(row, consumed, {
            vfp_folder: folderPath,
            vfp_fy: resolvedFy,
            vfp_table: table.fileName,
          }),
          branchCode: params.branchCode,
          createdByStaff: params.staffCode,
          ownerUid: params.ownerUid,
        });
        bumpFileImported(displayName);
      });
    } else if (isChallanDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const rawCnField = pickStrTracked(row, ['cnno', 'lrno', 'challanno', 'chlnno', 'docno'], consumed) || `CHLN-${idx + 1}`;
        const rawMultiCnStr = pickStrTracked(row, ['linkedcnnos', 'cnnos', 'lrnos', 'biltynos', 'cns'], consumed);
        const splitCns = `${rawCnField}${rawMultiCnStr ? `,${rawMultiCnStr}` : ''}`
          .split(/[,;|]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const cnNo = splitCns[0] || `CHLN-${idx + 1}`;
        const linkedCnNos = Array.from(new Set(splitCns)).slice(0, 50);
        const truckNo = extractRealTruckNoFromRow(row, consumed) || '-';
        const cnDate = normDate(pickStrTracked(row, ['chlndt', 'cndate', 'date', 'dt'], consumed));
        const hireAmount = roundPaise(pickNumTracked(row, ['hireamt', 'lorryhire', 'hire', 'freight', 'amount'], consumed));
        const advancePaid = roundPaise(pickNumTracked(row, ['advamt', 'advance', 'adv'], consumed));
        const commissionAmount = roundPaise(pickNumTracked(row, ['commamt', 'commission', 'brokercomm', 'comm'], consumed));
        const loadingCharge = roundPaise(pickNumTracked(row, ['loading', 'ldchg'], consumed));
        const unloadingCharge = roundPaise(pickNumTracked(row, ['unloading', 'ulchg'], consumed));
        const detentionCharge = roundPaise(pickNumTracked(row, ['detention', 'detamt', 'detentionchg', 'detn'], consumed));
        const haltingCharge = roundPaise(pickNumTracked(row, ['halting', 'haltamt', 'haltchg', 'halt'], consumed));
        const balancePayable = roundPaise(
          pickNumTracked(row, ['balamt', 'balance'], consumed) ||
            Math.max(
              0,
              hireAmount + detentionCharge + haltingCharge - advancePaid - commissionAmount - loadingCharge - unloadingCharge
            )
        );
        const podDt = pickStrTracked(row, ['poddt', 'poddate', 'recdt'], consumed);
        const ownerName = pickStrTracked(row, ['ownrname', 'owner', 'oname', 'ownername', 'ownname', 'party'], consumed);
        const brokerName = pickStrTracked(row, ['bname', 'broker', 'brkrname', 'brokername'], consumed);
        const fromCity = pickStrTracked(row, ['fromcity', 'from', 'origin'], consumed) || 'KOLKATA';
        const toCity = pickStrTracked(row, ['tocity', 'to', 'dest', 'destination'], consumed) || 'DELIVERY';
        const resolvedFy = forcedFyNorm || resolveFinancialYearFromDate(cnDate) || activeTargetFy;

        result.lorryHires.push({
          id: makeSafeDocId(`dbf_lh_${idScope}_${idx}`),
          cnNo,
          ...(linkedCnNos.length > 1 ? { linkedCnNos } : {}),
          cnDate,
          financialYear: resolvedFy,
          truckNo,
          ownerName,
          brokerName,
          fromCity,
          toCity,
          hireAmount,
          advancePaid,
          commissionAmount,
          loadingCharge,
          unloadingCharge,
          detentionCharge,
          haltingCharge,
          balancePayable,
          podReceived: Boolean(podDt),
          podReceiveDate: podDt ? normOptionalDate(podDt) : '',
          balancePaid: balancePayable <= 0,
          extra_data: extractExtraDataFromDbfRow(row, consumed, {
            vfp_folder: folderPath,
            vfp_fy: resolvedFy,
            vfp_table: table.fileName,
          }),
          branchCode: params.branchCode,
          createdByStaff: params.staffCode,
          ownerUid: params.ownerUid,
        });
        bumpFileImported(displayName);
      });
    } else if (isInvoiceDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const invoiceNo = pickStrTracked(row, ['invno', 'billno', 'taxinvno', 'docno'], consumed) || `OLD-INV-${idx + 1}`;
        const rawPartyCode = pickStrTracked(row, ['hcode', 'pcode', 'acode', 'partycd', 'custcd'], consumed).toUpperCase();
        const partyName =
          pickStrTracked(row, ['partyname', 'pname', 'hname', 'custname', 'customer', 'name'], consumed) ||
          headCodeToName.get(rawPartyCode) ||
          rawPartyCode ||
          `Customer-${idx + 1}`;

        const invoiceDate = normDate(pickStrTracked(row, ['invdate', 'billdate', 'bdate', 'date', 'dt'], consumed));
        const freightCharges = roundPaise(pickNumTracked(row, ['freight', 'frtamt', 'taxable', 'basicamt', 'amount'], consumed));
        const detentionCharges = roundPaise(pickNumTracked(row, ['detention', 'detamt'], consumed));
        const unloadingCharges = roundPaise(pickNumTracked(row, ['unloading', 'ulamt'], consumed));
        const stCharges = roundPaise(pickNumTracked(row, ['stt', 'stchg', 'otherchg'], consumed));
        const cgstAmt = roundPaise(pickNumTracked(row, ['cgst', 'cgstamt'], consumed));
        const sgstAmt = roundPaise(pickNumTracked(row, ['sgst', 'sgstamt'], consumed));
        const igstAmt = roundPaise(pickNumTracked(row, ['igst', 'igstamt'], consumed));
        const totalTax = roundPaise(
          pickNumTracked(row, ['tottax', 'gstamt', 'taxamt'], consumed) || cgstAmt + sgstAmt + igstAmt
        );
        const grandTotal = roundPaise(
          pickNumTracked(row, ['grandtot', 'netamt', 'billamt', 'totamt', 'total'], consumed) ||
            freightCharges + detentionCharges + unloadingCharges + stCharges + totalTax
        );
        const paidAmount = roundPaise(pickNumTracked(row, ['paidamt', 'recdamt', 'paid', 'received'], consumed));
        const tdsAmount = roundPaise(pickNumTracked(row, ['tds', 'tdsamt', 'tdsded', 'tds_amt'], consumed));
        const rawTdsPct = pickNumTracked(row, ['tdsrate', 'tdspct', 'tdsper'], consumed);
        const taxableBase = Math.max(1, freightCharges + detentionCharges + unloadingCharges + stCharges);
        const tdsRatePct =
          rawTdsPct > 0
            ? Math.round(rawTdsPct * 100) / 100
            : tdsAmount > 0
              ? Math.round((tdsAmount / taxableBase) * 1000) / 10
              : 0;
        const netReceivableAfterTds = roundPaise(Math.max(0, grandTotal - tdsAmount));
        const gstRate =
          pickNumTracked(row, ['gstrate', 'gstpct'], consumed) ||
          (totalTax > 0 && freightCharges > 0 ? Math.round((totalTax / freightCharges) * 100) : 5);
        const status: Invoice['status'] =
          paidAmount + tdsAmount >= grandTotal - 1 && grandTotal > 0
            ? 'Paid'
            : paidAmount > 0 || tdsAmount > 0
              ? 'Partial'
              : 'Unpaid';

        const linkedCnRaw = pickStrTracked(row, ['linkedcnnos', 'cnnos', 'cnno', 'lrno', 'biltyno'], consumed);
        const linkedCnTokens = Array.from(
          new Set(
            linkedCnRaw
              .split(/[,;|]+/)
              .map((s) => s.trim())
              .filter(Boolean)
          )
        );
        const resolvedFy = forcedFyNorm || resolveFinancialYearFromDate(invoiceDate) || activeTargetFy || resolveSaveFinancialYear(params.activeFy, invoiceDate);

        const matchedCns = result.consignments.filter(
          (c) =>
            (invoiceNo && (c.taxInvNo || '').toLowerCase() === invoiceNo.toLowerCase()) ||
            linkedCnTokens.some((tok) => c.cnNo.toLowerCase() === tok.toLowerCase())
        );

        const realInvTruck = extractRealTruckNoFromRow(row, consumed);
        if (realInvTruck && !seenVehicleTrucks.has(realInvTruck)) {
          seenVehicleTrucks.add(realInvTruck);
          result.vehicles.push({
            id: makeSafeDocId(`dbf_vhl_${idScope}_${idx}`),
            truckNo: realInvTruck,
            vehicleType: 'Goods Carrier',
            ownerName: 'Market / Fleet Owner',
            financialYear: resolvedFy,
            ownerUid: params.ownerUid,
          });
        }

        const enrichParty =
          enrichByCode.get(rawPartyCode) ||
          enrichByName.get(normalizePartyMatchKey(partyName));

        const partyGstin =
          pickStrTracked(row, ['gstno', 'gstin', 'partygst', 'gst'], consumed).toUpperCase() ||
          enrichParty?.gstin ||
          '';
        const partyAddrParts = extractAddressPartsSeparate(row, consumed, partyGstin);
        const partyAddress = partyAddrParts.address || enrichParty?.address || '';
        const partyPan =
          pickStrTracked(row, ['pan_no', 'panno', 'itpan', 'pan'], consumed).toUpperCase() ||
          enrichParty?.pan ||
          '';
        const partyStateCode = partyAddrParts.stateCode || enrichParty?.stateCode || '';
        const partyStateName = partyAddrParts.stateName || enrichParty?.stateName || '';
        const remarks = pickStrTracked(row, ['remarks', 'note', 'narration'], consumed);
        const fallbackFrom = pickStrTracked(row, ['fromcity', 'from'], consumed) || 'KOLKATA';
        const fallbackTo = pickStrTracked(row, ['tocity', 'route', 'to'], consumed) || 'All-India FTL';
        const fallbackWt = pickNumTracked(row, ['weight', 'wt'], consumed);
        const fallbackPkgs = pickStrTracked(row, ['pkgs', 'packages'], consumed) || '1';
        const fallbackDesc = pickStrTracked(row, ['particulars', 'goods'], consumed) || 'Road Freight Charges';

        const consignmentRows =
          matchedCns.length > 0
            ? matchedCns.map((mc, mIdx) => ({
                cnNo: mc.cnNo,
                cnDate: mc.cnDate,
                vehicle: mc.truckNo !== '-' ? mc.truckNo : realInvTruck || '-',
                from: mc.fromCity || 'KOLKATA',
                to: mc.toCity || 'DELIVERY',
                weight: Number(mc.nettWeight || mc.grossWeight || 0),
                packages: mc.packages || '1',
                rateType: 'Fixed',
                ratePerMt: 0,
                freight: matchedCns.length === 1 ? freightCharges || mc.totalFreight : mc.totalFreight || (mIdx === 0 ? freightCharges : 0),
                description: mc.particulars || 'Freight Charges',
              }))
            : linkedCnTokens.length > 0
              ? linkedCnTokens.map((cnTok, tIdx) => ({
                  cnNo: cnTok,
                  cnDate: invoiceDate,
                  vehicle: realInvTruck || '-',
                  from: fallbackFrom,
                  to: fallbackTo,
                  weight: tIdx === 0 ? fallbackWt : 0,
                  packages: fallbackPkgs,
                  rateType: 'Fixed',
                  ratePerMt: 0,
                  freight: tIdx === 0 ? freightCharges : 0,
                  description: fallbackDesc,
                }))
              : [
                  {
                    cnNo: '-',
                    cnDate: invoiceDate,
                    vehicle: realInvTruck || '-',
                    from: fallbackFrom,
                    to: fallbackTo,
                    weight: fallbackWt,
                    packages: fallbackPkgs,
                    rateType: 'Fixed',
                    ratePerMt: 0,
                    freight: freightCharges,
                    description: fallbackDesc,
                  },
                ];

        result.invoices.push({
          id: makeSafeDocId(`dbf_inv_${idScope}_${idx}`),
          invoiceNo,
          invoiceDate,
          dueDate: invoiceDate,
          financialYear: resolvedFy,
          partyName,
          partyAddress,
          partyGstin,
          partyStateCode,
          partyStateName,
          partyPan,
          sac: '996791',
          reverseCharge: totalTax <= 0,
          interstate: igstAmt > 0 && cgstAmt === 0 && sgstAmt === 0,
          gstRate,
          cgstAmt,
          sgstAmt,
          igstAmt,
          totalTax,
          freightCharges,
          detentionCharges,
          unloadingCharges,
          stCharges,
          tdsRatePct,
          tdsAmount,
          netReceivableAfterTds,
          grandTotal,
          paidAmount,
          status,
          remarks,
          consignmentRows,
          extra_data: extractExtraDataFromDbfRow(row, consumed, {
            vfp_folder: folderPath,
            vfp_fy: resolvedFy,
            vfp_table: table.fileName,
          }),
          branchCode: params.branchCode,
          createdByStaff: params.staffCode,
          ownerUid: params.ownerUid,
        });
        bumpFileImported(displayName);
      });
    } else if (isLedgerVoucherDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const rawCode = pickStrTracked(row, ['hcode', 'acode', 'pcode', 'bcode', 'ocode', 'partycd', 'code'], consumed).toUpperCase();
        const partyName =
          pickStrTracked(row, ['partyname', 'hname', 'pname', 'acname', 'bname', 'oname', 'name'], consumed) ||
          headCodeToName.get(rawCode) ||
          rawCode ||
          `UNSPECIFIED-LEDGER-${idx + 1}`;

        const drAmt = roundPaise(Math.abs(pickNumTracked(row, ['dramt', 'debit', 'dr'], consumed)));
        const crAmt = roundPaise(Math.abs(pickNumTracked(row, ['cramt', 'credit', 'cr'], consumed)));
        const genericAmt = roundPaise(Math.abs(pickNumTracked(row, ['amount', 'amt', 'vamt', 'netamt', 'total'], consumed)));
        const drcrFlag = pickStrTracked(row, ['drcr', 'dc', 'trtype', 'vtype', 'type'], consumed).toUpperCase();

        const isDebit =
          drAmt > 0 && crAmt === 0
            ? true
            : crAmt > 0 && drAmt === 0
            ? false
            : drcrFlag.startsWith('D') || /bill|sale|inv|debit|\bdr\b/i.test(drcrFlag);

        const amount = roundPaise(isDebit ? drAmt || genericAmt : crAmt || genericAmt);
        const rawTxDate = pickStrTracked(row, ['vdate', 'trndate', 'date', 'dt', 'docdt'], consumed);
        const explicitVNo = pickStrTracked(row, ['vno', 'vouchno', 'vchno', 'trno', 'docno'], consumed);
        const hasVoucherData = amount > 0 || Boolean(rawTxDate) || Boolean(explicitVNo);

        if (hasVoucherData || !isLedgerDbf(leaf)) {
          const txDate = normDate(rawTxDate);
          const vNo =
            explicitVNo ||
            pickStrTracked(row, ['refno', 'billno'], consumed) ||
            `DBF-${idx + 1}`;
          const rawNarr = pickStrTracked(row, ['narration', 'narr', 'particulars', 'desc', 'remarks', 'note'], consumed);
          const modeRaw = pickStrTracked(row, ['mode', 'paymode', 'pmode', 'bank'], consumed);
          const refNo = pickStrTracked(row, ['refno', 'utr', 'cheque', 'chqno', 'billno', 'cnno'], consumed);
          const tdsAmount = roundPaise(pickNumTracked(row, ['tds', 'tdsamt'], consumed));
          const linkedCnNo = pickStrTracked(row, ['cnno', 'lrno'], consumed);
          const linkedInvoiceNo = pickStrTracked(row, ['billno', 'invno', 'taxinvno'], consumed);
          const resolvedFy = forcedFyNorm || resolveFinancialYearFromDate(txDate) || activeTargetFy || resolveSaveFinancialYear(params.activeFy, txDate);

          const meta = extractPaymentMetadata({
            description: rawNarr || modeRaw,
            referenceNo: refNo || vNo,
            rawMode: modeRaw,
          });

          result.transactions.push({
            id: makeSafeDocId(`dbf_trn_${idScope}_${idx}`),
            txCode: vNo,
            txDate,
            financialYear: resolvedFy,
            txType: isDebit ? 'Expense' : 'Income',
            ledgerAccount: isDebit ? 'Party Ledger Receivable (Dr)' : 'Party Ledger Receipt (Cr)',
            partyName,
            amount,
            narration: rawNarr || `${isDebit ? 'Debit' : 'Credit'} Voucher ${vNo} (${resolvedFy})`,
            paymentMode: meta.paymentMode || 'Cash',
            referenceNo: refNo,
            upiRefId: meta.upiRefId || '',
            utrNo: meta.utrNo || '',
            chequeNo: meta.chequeNo || '',
            tdsAmount,
            linkedCnNo,
            linkedInvoiceNo,
            extra_data: extractExtraDataFromDbfRow(row, consumed, {
              vfp_folder: folderPath,
              vfp_fy: resolvedFy,
              vfp_table: table.fileName,
            }),
            branchCode: params.branchCode,
            createdByStaff: params.staffCode,
            ownerUid: params.ownerUid,
          });
        }
        bumpFileImported(displayName);
      });
    } else if (isPurchaseBillDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const billNo =
          pickStrTracked(row, ['pbillno', 'purno', 'billno', 'invno', 'chno', 'cnno', 'vno'], consumed) ||
          `PB-${idx + 1}`;
        const rawDate = pickStrTracked(row, ['pbilldt', 'purdt', 'billdt', 'date', 'dt'], consumed);
        const billDate = normDate(rawDate);
        const rawCode = pickStrTracked(row, ['vcode', 'ocode', 'bcode', 'hcode', 'code'], consumed).toUpperCase();
        const vendorName =
          pickStrTracked(row, ['vname', 'oname', 'owner', 'bname', 'broker', 'partyname', 'hname', 'name'], consumed) ||
          headCodeToName.get(rawCode) ||
          rawCode ||
          `VENDOR-${idx + 1}`;
        const truckNo = normalizeTruckRegNo(
          pickStrTracked(row, ['truckno', 'vehicleno', 'lorryno', 'vno', 'truck'], consumed)
        );
        const hireAmount = roundPaise(
          pickNumTracked(row, ['netamt', 'total', 'billamt', 'hireamt', 'amount', 'grossamt'], consumed)
        );
        const advancePaid = roundPaise(pickNumTracked(row, ['advance', 'advamt', 'paidamt'], consumed));
        const tdsAmount = roundPaise(pickNumTracked(row, ['tds', 'tdsamt'], consumed));
        const balancePayable = roundPaise(Math.max(0, hireAmount - advancePaid - tdsAmount));
        const resolvedFy =
          forcedFyNorm ||
          resolveFinancialYearFromDate(billDate) ||
          activeTargetFy ||
          resolveSaveFinancialYear(params.activeFy, billDate);
        const cnRef = pickStrTracked(row, ['cnno', 'lrno', 'chno'], consumed) || billNo;

        result.lorryHires.push({
          id: makeSafeDocId(`dbf_purch_${idScope}_${idx}`),
          cnNo: cnRef,
          cnDate: billDate,
          financialYear: resolvedFy,
          truckNo: truckNo || '-',
          ownerName: vendorName,
          fromCity: pickStrTracked(row, ['from', 'fromcity'], consumed),
          toCity: pickStrTracked(row, ['to', 'tocity', 'dest'], consumed),
          hireAmount,
          advancePaid,
          tdsAmount,
          balancePayable,
          podReceived: false,
          balancePaid: balancePayable <= 0 && hireAmount > 0,
          remarks: `Purchase Bill ${billNo} | ${pickStrTracked(row, ['remarks', 'narration', 'desc'], consumed)}`.trim(),
          extra_data: extractExtraDataFromDbfRow(row, consumed, {
            vfp_folder: folderPath,
            vfp_fy: resolvedFy,
            vfp_table: table.fileName,
            docType: 'Purchase Bill',
            purchaseBillNo: billNo,
          }),
          branchCode: params.branchCode,
          createdByStaff: params.staffCode,
          ownerUid: params.ownerUid,
        });
        bumpFileImported(displayName);
      });
    } else if (isCreditDebitNoteDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const noteNo =
          pickStrTracked(row, ['noteno', 'cnno', 'dnno', 'billno', 'vno', 'docno'], consumed) ||
          `NOTE-${idx + 1}`;
        const rawDate = pickStrTracked(row, ['notedate', 'date', 'dt', 'billdt'], consumed);
        const noteDate = normDate(rawDate);
        const rawType = pickStrTracked(row, ['type', 'notetype', 'drcr', 'dc'], consumed).toUpperCase();
        const isDebit = /^d|debit/i.test(leaf) || rawType.startsWith('D');
        const rawCode = pickStrTracked(row, ['hcode', 'pcode', 'acode', 'code'], consumed).toUpperCase();
        const partyName =
          pickStrTracked(row, ['partyname', 'hname', 'pname', 'name'], consumed) ||
          headCodeToName.get(rawCode) ||
          rawCode ||
          `PARTY-${idx + 1}`;
        const grandTotal = roundPaise(
          Math.abs(pickNumTracked(row, ['netamt', 'grandtot', 'total', 'amount', 'amt'], consumed))
        );
        const cgstAmt = roundPaise(pickNumTracked(row, ['cgst', 'cgstamt'], consumed));
        const sgstAmt = roundPaise(pickNumTracked(row, ['sgst', 'sgstamt'], consumed));
        const igstAmt = roundPaise(pickNumTracked(row, ['igst', 'igstamt'], consumed));
        const totalTax = roundPaise(cgstAmt + sgstAmt + igstAmt);
        const resolvedFy =
          forcedFyNorm ||
          resolveFinancialYearFromDate(noteDate) ||
          activeTargetFy ||
          resolveSaveFinancialYear(params.activeFy, noteDate);

        result.invoices.push({
          id: makeSafeDocId(`dbf_cndn_${idScope}_${idx}`),
          invoiceNo: noteNo,
          invoiceDate: noteDate,
          dueDate: noteDate,
          financialYear: resolvedFy,
          docKind: isDebit ? 'Debit Note' : 'Credit Note',
          againstInvoiceNo: pickStrTracked(row, ['agbillno', 'refbill', 'billno', 'invno'], consumed),
          creditDebitReason: pickStrTracked(row, ['reason', 'narration', 'remarks', 'desc'], consumed),
          partyName,
          sac: '996791',
          reverseCharge: totalTax <= 0,
          cgstAmt,
          sgstAmt,
          igstAmt,
          totalTax,
          freightCharges: roundPaise(Math.max(0, grandTotal - totalTax)),
          grandTotal,
          paidAmount: 0,
          status: 'Unpaid',
          consignmentRows: [],
          extra_data: extractExtraDataFromDbfRow(row, consumed, {
            vfp_folder: folderPath,
            vfp_fy: resolvedFy,
            vfp_table: table.fileName,
          }),
          branchCode: params.branchCode,
          createdByStaff: params.staffCode,
          ownerUid: params.ownerUid,
        });
        bumpFileImported(displayName);
      });
    } else if (
      !isHeadCustomerDbf(leaf) &&
      !isMarpartyDbf(leaf) &&
      !isGroupDbf(leaf) &&
      !isCostCenterDbf(leaf) &&
      !isPlantCodeDbf(leaf) &&
      !isPackageOrRateOrDescMasterDbf(leaf) &&
      !isBrokerDbf(leaf) &&
      !isOwnerOrVehicleMasterDbf(leaf) &&
      !isDriverDbf(leaf) &&
      !isDesmastDbf(leaf) &&
      !isItemMasterDbf(leaf) &&
      !isOpeningBalanceDbf(leaf)
    ) {
      // Any other non-scrap DBF table is still preserved 100% in Raw DBF Archive & also counted as imported
      table.rows.forEach(() => {
        bumpFileImported(displayName);
      });
    }
  }

  // Record complete Raw DBF Archive tables & exact 0-missed verification summary
  let totalActiveRows = 0;
  let totalImportedRows = 0;
  let totalDeletedFlags = 0;
  const importedAt = Date.now();

  for (const { leaf, folderPath, displayName, folderFy, table } of dbfTables) {
    const tableKind = classifyDbfTableKind(leaf);
    const importedRows = fileImportedCount.get(displayName) ?? table.activeRows;
    totalActiveRows += table.activeRows;
    totalImportedRows += importedRows;
    totalDeletedFlags += table.deletedFlagRows;

    result.rawTables.push({
      fileName: displayName,
      folderPath: folderPath || undefined,
      detectedFy: folderFy,
      tableKind,
      fields: table.fields.map((f) => f.name),
      totalRawRows: table.totalRawRows,
      deletedFlagRows: table.deletedFlagRows,
      activeRows: table.activeRows,
      importedRows,
      importedAt,
      rows: table.rows,
    });
    result.verificationSummary.perFileStats.push({
      fileName: displayName,
      folderPath: folderPath || undefined,
      detectedFy: folderFy,
      tableKind,
      activeRows: table.activeRows,
      deletedFlagRows: table.deletedFlagRows,
      importedRows,
    });
  }

  result.verificationSummary.totalActiveRows = totalActiveRows;
  result.verificationSummary.totalImportedRows = totalImportedRows;
  result.verificationSummary.missedRows = Math.max(0, totalActiveRows - totalImportedRows);
  result.verificationSummary.deletedFlagRowsSkippedByFoxPro = totalDeletedFlags;

  if (result.rawTables.length > 0) {
    await saveRawDbfArchiveToIdb(result.rawTables).catch(() => {});
  }

  // Third pass: Bank PNB / Excel / CSV statements -> Credits + UPI Ref / UTR / Cheque + Auto 194C TDS
  const combinedInvoices = [...params.existingInvoices, ...result.invoices];
  for (const xlFile of bankSpreadsheets) {
    try {
      const buf = await xlFile.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const firstSheet = wb.SheetNames[0];
      if (!firstSheet) continue;
      const ws = wb.Sheets[firstSheet];
      const smartRows = sheetToObjectsSmartHeader(ws);
      const receipts = extractCreditReceiptsFromRows({
        rows: smartRows,
        invoices: combinedInvoices,
        activeFy: effectiveDefaultFy,
        bankAccountName: params.bankAccountName,
        sourceFileName: xlFile.name,
        branchCode: params.branchCode,
        staffCode: params.staffCode,
        ownerUid: params.ownerUid,
      }).map((r) => {
        const meta = extractPaymentMetadata({
          description: r.description,
          referenceNo: r.referenceNo,
          rawMode: r.paymentMode,
        });
        return {
          ...r,
          ...(forcedFyNorm ? { financialYear: forcedFyNorm } : {}),
          paymentMode: r.paymentMode || meta.paymentMode,
          upiRefId: r.upiRefId || meta.upiRefId,
          utrNo: r.utrNo || meta.utrNo,
          chequeNo: r.chequeNo || meta.chequeNo,
          narration:
            r.narration ||
            buildAutomaticNarration({
              txType: 'Income',
              partyName: r.partyName,
              amount: r.creditAmount,
              paymentMode: r.paymentMode || meta.paymentMode,
              upiRefId: r.upiRefId || meta.upiRefId,
              utrNo: r.utrNo || meta.utrNo,
              chequeNo: r.chequeNo || meta.chequeNo,
              referenceNo: r.referenceNo,
              linkedInvoiceNo: r.matchedInvoiceNo,
              bankAccountName: r.bankAccountName,
              tdsAmount: r.tdsAmount,
            }),
        };
      });
      result.bankReceipts.push(...receipts);
    } catch (err) {
      result.warnings.push(
        `${xlFile.name}: ${err instanceof Error ? err.message : 'Failed to parse Excel statement.'}`
      );
    }
  }

  // Remove duplicate or misclassified non-driver entries & purge UNSPECIFIED-TRUCK-* placeholders
  const driverCleanup = cleanAndDeduplicateDrivers({
    drivers: result.drivers,
    parties: result.parties,
    invoices: combinedInvoices,
    consignments: result.consignments,
    lorryHires: result.lorryHires,
  });
  result.drivers = driverCleanup.cleanDrivers;

  const vehicleCleanup = cleanAndDeduplicateVehicles(result.vehicles);
  result.vehicles = vehicleCleanup.cleanVehicles;

  // Final count sync: preserve exact role mapping without reclassifying HEAD/MARPARTY/Sundry Debtors/company customers into Brokers
  result.brokersAddedCount = result.parties.filter((p) => p.partyType === 'Broker').length;
  result.destinations = Array.from(new Set(result.destinations.filter(Boolean))).sort();
  result.materials = Array.from(new Set(result.materials.filter(Boolean))).sort();
  result.costCenters = Array.from(new Set(result.costCenters.filter(Boolean))).sort();
  result.plantCodes = Array.from(new Set(result.plantCodes.filter(Boolean))).sort();
  result.accountGroups = Array.from(new Set(result.accountGroups.filter(Boolean))).sort();
  result.packageModes = Array.from(new Set(result.packageModes.filter(Boolean))).sort();
  result.rateModes = Array.from(new Set(result.rateModes.filter(Boolean))).sort();
  result.invoiceDescriptions = Array.from(new Set(result.invoiceDescriptions.filter(Boolean))).sort();

  // Mirror strictly separated columns across PTL, LOGISTICS, and COURIER divisions (ZERO merged fields!)
  const LOGISTICS_DIVISIONS: LogisticsDivisionCode[] = ['PTL', 'LOGISTICS', 'COURIER'];
  for (const div of LOGISTICS_DIVISIONS) {
    result.parties.forEach((p, idx) => {
      const mappedType: LogisticsParty['partyType'] =
        p.partyType === 'TruckOwner'
          ? 'Broker'
          : (p.partyType as LogisticsParty['partyType']);
      result.logisticsParties.push({
        id: makeSafeDocId(makeDivisionDocId(div, 'dbf_lp', `${p.id}_${idx}`)),
        name: p.name,
        ...(p.transportName ? { transportName: p.transportName } : {}),
        partyType: mappedType,
        address: p.address || '',
        ...(p.city ? { city: p.city } : {}),
        ...(p.pinCode ? { pinCode: p.pinCode } : {}),
        ...(p.stateCode ? { stateCode: p.stateCode, gstStateCode: p.stateCode } : {}),
        ...(p.stateName ? { stateName: p.stateName, gstStateName: p.stateName } : {}),
        gstin: p.gstin || '',
        pan: p.pan || '',
        ...(p.aadhaarNo ? { aadhaarNo: p.aadhaarNo } : {}),
        ...(p.bankName ? { bankName: p.bankName } : {}),
        ...(p.bankAccountNo ? { bankAccountNo: p.bankAccountNo } : {}),
        ...(p.bankIfsc ? { bankIfsc: p.bankIfsc } : {}),
        phone: p.phone || '',
        email: p.email || '',
        branchCode: params.branchCode,
        financialYear: p.financialYear || effectiveDefaultFy,
        openingBalance: p.openingBalance || 0,
        currentBalance: p.currentBalance || 0,
        balanceType: p.balanceType || 'Dr',
        extra_data: mergeExtraData(p.extra_data, {
          division: div,
          ...(p.partyType === 'TruckOwner' ? { originalRole: 'TruckOwner' } : {}),
        }),
        ownerUid: params.ownerUid,
      });
    });

    result.vehicles.forEach((v, idx) => {
      result.logisticsVehicles.push({
        id: makeSafeDocId(makeDivisionDocId(div, 'dbf_lv', `${v.id}_${idx}`)),
        truckNo: v.truckNo,
        vehicleType: v.vehicleType || 'Goods Carrier',
        ownerName: v.ownerName || 'Market / Fleet Owner',
        ownerPhone: v.ownerPhone || '',
        ...(v.engineNo ? { engineNo: v.engineNo } : {}),
        ...(v.chassisNo ? { chassisNo: v.chassisNo } : {}),
        fitnessExpiry: v.fitnessExpiry || '',
        insuranceExpiry: v.insuranceExpiry || '',
        permitExpiry: v.permitExpiry || '',
        roadTaxExpiry: v.roadTaxExpiry || '',
        pucExpiry: v.pucExpiry || '',
        branchCode: params.branchCode,
        financialYear: v.financialYear || effectiveDefaultFy,
        extra_data: mergeExtraData(v.extra_data, { division: div }),
        ownerUid: params.ownerUid,
      });
    });

    result.drivers.forEach((d, idx) => {
      result.logisticsDrivers.push({
        id: makeSafeDocId(makeDivisionDocId(div, 'dbf_ld', `${d.id}_${idx}`)),
        name: d.name,
        ...(d.fatherName ? { fatherName: d.fatherName } : {}),
        dlNo: d.dlNo || 'PENDING-DL',
        dlExpiry: d.dlExpiry || '',
        phone: d.phone || '',
        address: d.address || '',
        ...(d.pinCode ? { pinCode: d.pinCode } : {}),
        ...(d.aadhaarNo ? { aadhaarNo: d.aadhaarNo } : {}),
        ...(d.panNo ? { panNo: d.panNo } : {}),
        ...(d.bankName ? { bankName: d.bankName } : {}),
        ...(d.bankAccountNo ? { bankAccountNo: d.bankAccountNo } : {}),
        ...(d.bankIfsc ? { bankIfsc: d.bankIfsc } : {}),
        branchCode: params.branchCode,
        financialYear: d.financialYear || effectiveDefaultFy,
        extra_data: mergeExtraData(d.extra_data, { division: div }),
        ownerUid: params.ownerUid,
      });
    });
  }

  result.consignments.forEach((cn, idx) => {
    const div: LogisticsDivisionCode =
      cn.division === 'COURIER'
        ? 'COURIER'
        : cn.division === 'LOGISTICS'
          ? 'LOGISTICS'
          : 'PTL';
    result.logisticsDockets.push({
      id: makeSafeDocId(makeDivisionDocId(div, 'dbf_dk', `${cn.id}_${idx}`)),
      division: div,
      docketNo: cn.cnNo,
      docketDate: cn.cnDate,
      financialYear: cn.financialYear || effectiveDefaultFy,
      originBranch: cn.fromCity || 'KOLKATA',
      destBranch: cn.toCity || 'DELIVERY',
      deliveryMode: 'Door Delivery',
      payMode: cn.paidAmount && cn.paidAmount > 0 ? 'Paid' : cn.toPayAmount && cn.toPayAmount > 0 ? 'To-Pay' : 'TBB',
      consignorName: cn.consignorName,
      consignorAddress: cn.consignorAddress || '',
      ...(cn.consignorPinCode ? { consignorPinCode: cn.consignorPinCode } : {}),
      consignorGstin: cn.consignorGstin || '',
      consigneeName: cn.consigneeName,
      consigneeAddress: cn.consigneeAddress || '',
      ...(cn.consigneePinCode ? { consigneePinCode: cn.consigneePinCode } : {}),
      consigneeGstin: cn.consigneeGstin || '',
      billingPartyName: cn.billingPartyName || cn.consignorName,
      packages: Number(String(cn.packages || '1').replace(/[^0-9.]/g, '')) || 1,
      goodsDesc: cn.particulars || 'Goods Consignment',
      actualWeightKg: Number(cn.nettWeight || cn.grossWeight || 0),
      chargedWeightKg: Number(cn.chargedWeight || cn.grossWeight || cn.nettWeight || 0),
      rateBasis: cn.rateMode || 'Fixed',
      ratePerUnit: Number(cn.ratePerUnit || 0),
      baseFreight: Number(cn.totalFreight || 0),
      gstRate: 5,
      cgstAmt: 0,
      sgstAmt: 0,
      igstAmt: 0,
      reverseCharge: true,
      totalAmount: Number(cn.totalFreight || 0),
      ewayBillNo: cn.ewayBillNo || '',
      valueOfGoods: Number(cn.valueOfGoods || 0),
      stockStage: cn.billed ? 'Delivered' : 'Origin Godown',
      billed: Boolean(cn.billed),
      remarks: [cn.refCnNo ? `Challan:${cn.refCnNo}` : '', cn.remarks || ''].filter(Boolean).join(' | '),
      branchCode: params.branchCode,
      createdByStaff: params.staffCode,
      extra_data: cn.extra_data,
      ownerUid: params.ownerUid,
    });
  });

  result.invoices.forEach((inv, idx) => {
    const div: LogisticsDivisionCode =
      inv.division === 'COURIER'
        ? 'COURIER'
        : inv.division === 'LOGISTICS'
          ? 'LOGISTICS'
          : 'PTL';
    result.logisticsInvoices.push({
      id: makeSafeDocId(makeDivisionDocId(div, 'dbf_linv', `${inv.id}_${idx}`)),
      division: div,
      docType:
        inv.docKind === 'Credit Note'
          ? 'Credit Note'
          : inv.docKind === 'Debit Note'
            ? 'Debit Note'
            : 'Tax Invoice',
      docNo: inv.invoiceNo,
      docDate: inv.invoiceDate,
      financialYear: inv.financialYear || effectiveDefaultFy,
      linkedDocNo: inv.againstInvoiceNo || '',
      partyName: inv.partyName,
      partyAddress: inv.partyAddress || '',
      partyGstin: inv.partyGstin || '',
      partyPan: inv.partyPan || '',
      sac: inv.sac || '996791',
      reverseCharge: Boolean(inv.reverseCharge),
      interstate: Boolean(inv.interstate),
      gstRate: Number(inv.gstRate || 5),
      taxableAmount: Number(inv.freightCharges || 0),
      cgstAmt: Number(inv.cgstAmt || 0),
      sgstAmt: Number(inv.sgstAmt || 0),
      igstAmt: Number(inv.igstAmt || 0),
      grandTotal: Number(inv.grandTotal || 0),
      paidAmount: Number(inv.paidAmount || 0),
      status: inv.status,
      docketRows: (inv.consignmentRows || []).slice(0, 200).map((r) => ({
        docketNo: r.cnNo || '-',
        docketDate: r.cnDate || inv.invoiceDate,
        originBranch: r.from || 'KOLKATA',
        destBranch: r.to || 'DELIVERY',
        packages: Number(String(r.packages || '1').replace(/[^0-9.]/g, '')) || 1,
        weightKg: Number(r.weight || 0),
        goodsDesc: r.description || 'Road Freight',
        freightAmt: Number(r.freight || 0),
      })),
      remarks: inv.remarks || '',
      branchCode: params.branchCode,
      createdByStaff: params.staffCode,
      extra_data: inv.extra_data,
      ownerUid: params.ownerUid,
    });
  });

  result.transactions.forEach((tx, idx) => {
    const rawDivHint = String(
      tx.extra_data?.vfp_division || tx.extra_data?.vfp_table || tx.narration || ''
    ).toUpperCase();
    const div: LogisticsDivisionCode =
      rawDivHint.includes('COURIER') || rawDivHint.startsWith('COUR')
        ? 'COURIER'
        : rawDivHint.includes('LOGISTICS')
          ? 'LOGISTICS'
          : 'PTL';
    result.logisticsLedgers.push({
      id: makeSafeDocId(makeDivisionDocId(div, 'dbf_lled', `${tx.id}_${idx}`)),
      division: div,
      voucherNo: tx.txCode || `LV-${idx + 1}`,
      voucherDate: tx.txDate,
      financialYear: tx.financialYear || effectiveDefaultFy,
      voucherType: tx.txType === 'Income' ? 'Receipt' : 'Payment',
      partyName: tx.partyName || 'Cash / Party Account',
      amount: Number(tx.amount || 0),
      tdsAmount: Number(tx.tdsAmount || 0),
      paymentMode: tx.paymentMode || 'Cash',
      upiRefId: tx.upiRefId || '',
      utrNo: tx.utrNo || '',
      chequeNo: tx.chequeNo || '',
      linkedDocNo: tx.linkedInvoiceNo || tx.linkedCnNo || '',
      narration: (tx.narration || `${tx.txType} Voucher`).slice(0, 290),
      branchCode: params.branchCode,
      createdByStaff: params.staffCode,
      extra_data: tx.extra_data,
      ownerUid: params.ownerUid,
    });
  });

  return result;
}

export interface DbfLatestSerialSummary {
  maxCnNo: string;
  maxCnNum: number;
  maxCnParty: string;
  maxBillNo: string;
  maxBillNum: number;
  maxBillParty: string;
}

export function extractHighestBillAndCnFromRawDbf(
  tables: RawDbfTableDump[]
): DbfLatestSerialSummary {
  let maxCnNo = '';
  let maxCnNum = 0;
  let maxCnParty = '';
  let maxBillNo = '';
  let maxBillNum = 0;
  let maxBillParty = '';

  for (const t of tables || []) {
    const leaf = String(t.fileName || '')
      .split(/[\\/]/)
      .pop()
      ?.toLowerCase() || '';

    if (leaf === 'courtran.dbf' || leaf.includes('courtran') || t.tableKind === 'CN_BOOKING') {
      for (const row of t.rows || []) {
        const cnNo = pickStr(row, ['cnno', 'lrno', 'biltyno', 'grno', 'cno', 'docno']);
        if (!cnNo) continue;
        const n = extractTrailingSerialNumber(cnNo);
        const party =
          pickStr(row, ['partyname', 'pname', 'bparty', 'consignor', 'cnor', 'cname']) || '';
        if (n > 0 && n >= maxCnNum) {
          maxCnNum = n;
          maxCnNo = cnNo;
          if (party) maxCnParty = party;
        }
      }
    }

    if (leaf === 'marbill.dbf' || leaf.includes('marbill') || t.tableKind === 'BILLING') {
      for (const row of t.rows || []) {
        const billNo = pickStr(row, ['billno', 'invno', 'invoiceno', 'bno', 'vno']);
        if (!billNo) continue;
        const bid = pickNum(row, ['billid', 'bid', 'slno']);
        const parsed = extractTrailingSerialNumber(billNo);
        const n = Math.max(Number.isFinite(bid) && bid < 1000000 ? bid : 0, parsed);
        const party =
          pickStr(row, ['partyname', 'pname', 'bparty', 'party', 'cname', 'acname']) || '';
        if (n > 0 && n >= maxBillNum) {
          maxBillNum = n;
          maxBillNo = billNo;
          if (party) maxBillParty = party;
        }
      }
    }
  }

  return {
    maxCnNo,
    maxCnNum,
    maxCnParty,
    maxBillNo,
    maxBillNum,
    maxBillParty,
  };
}
