import {
  BankReceiptRecord,
  CompanySettings,
  ConsignmentNote,
  Declaration194C,
  Driver,
  Invoice,
  LorryHire,
  Party,
  Quotation,
  StaffCommissionEntry,
  TransactionRecord,
  TripExpenseRecord,
  Vehicle,
} from '../types/erp';
import {
  formatReadablePdfName,
  getDynamicFinancialYear,
  getFyShortCode,
  matchesMasterFinancialYear,
  matchesSelectedFinancialYear,
  normalizeFyLabel,
  todayISO,
} from './formatters';
import {
  filterStrictBrokers,
  filterStrictDrivers,
  filterStrictTruckOwners,
  normalizePartyMatchKey,
} from './partySeparation';
import { getVaultPdfEntry, listVaultPdfs } from './pdfVaultStorage';
import { generateInvoicePDF, generateLR3CopyPDF } from './pdfEngine';

export const APPS_SCRIPT_WEBHOOK_URL =
  'https://script.google.com/macros/s/AKfycbypjfkBy6Kt9rm2BmlCZhk_Xo23gMCJnJMP-KFt6jIKJBOPBVfQQGkMWXsRE9xBejlNCA/exec';

const JOURNAL_DB_NAME = 'drc_indestructible_journal_v1';
const JOURNAL_DB_VERSION = 1;
const STORE_JOURNAL = 'journal';
const STORE_APPS_QUEUE = 'apps_script_queue';
const LAST_SYNC_STORAGE_KEY = 'drc_apps_script_last_sync_iso_v1';

export interface IndestructibleJournalEntry {
  id?: number;
  collectionName: string;
  docId: string;
  opType: 'upsert' | 'bulk-upsert' | 'settings';
  financialYear: string;
  createdAtIso: string;
  summary: string;
  payload: unknown;
}

export interface AppsScriptQueueItem {
  id: string;
  action: 'upsert' | 'bulk-upsert' | 'settings' | 'full-snapshot';
  collectionName: string;
  docId?: string;
  financialYear: string;
  createdAtIso: string;
  payload: unknown;
  attempts: number;
}

export interface IndestructibleSyncStats {
  journalCount: number;
  pendingAppsScriptCount: number;
  lastSyncedAtIso: string | null;
}

function dispatchSyncEvent(): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent('drc-indestructible-sync-updated'));
  } catch {
    // Ignore CustomEvent restriction
  }
}

function openJournalDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(JOURNAL_DB_NAME, JOURNAL_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_JOURNAL)) {
        const journal = db.createObjectStore(STORE_JOURNAL, {
          keyPath: 'id',
          autoIncrement: true,
        });
        journal.createIndex('collectionName', 'collectionName', { unique: false });
        journal.createIndex('financialYear', 'financialYear', { unique: false });
      }
      if (!db.objectStoreNames.contains(STORE_APPS_QUEUE)) {
        db.createObjectStore(STORE_APPS_QUEUE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open journal IndexedDB'));
  });
}

function resolvePayloadFy(payload: unknown): string {
  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    if (typeof rec.financialYear === 'string' && rec.financialYear.trim()) {
      return normalizeFyLabel(rec.financialYear);
    }
    const dateCandidate =
      (typeof rec.cnDate === 'string' && rec.cnDate) ||
      (typeof rec.invoiceDate === 'string' && rec.invoiceDate) ||
      (typeof rec.date === 'string' && rec.date) ||
      (typeof rec.quotationDate === 'string' && rec.quotationDate) ||
      (typeof rec.declarationDate === 'string' && rec.declarationDate) ||
      '';
    if (dateCandidate) {
      return getDynamicFinancialYear(dateCandidate);
    }
  }
  return getDynamicFinancialYear();
}

export async function appendImmutableJournalEntry(params: {
  collectionName: string;
  docId: string;
  opType: 'upsert' | 'bulk-upsert' | 'settings';
  payload: unknown;
  summary?: string;
}): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await openJournalDb();
    const entry: IndestructibleJournalEntry = {
      collectionName: params.collectionName,
      docId: params.docId,
      opType: params.opType,
      financialYear: resolvePayloadFy(params.payload),
      createdAtIso: new Date().toISOString(),
      summary: params.summary || `${params.opType}:${params.collectionName}:${params.docId}`,
      payload: params.payload,
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_JOURNAL, 'readwrite');
      tx.objectStore(STORE_JOURNAL).add(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    dispatchSyncEvent();
  } catch {
    // Never block primary ERP workflow
  }
}

async function sendToAppsScriptEndpoint(item: AppsScriptQueueItem): Promise<boolean> {
  if (typeof fetch === 'undefined') return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  try {
    const body = JSON.stringify({
      source: 'DolphinRoadCarrierERP',
      action: item.action,
      collection: item.collectionName,
      docId: item.docId || '',
      financialYear: item.financialYear,
      timestampIso: item.createdAtIso,
      data: item.payload,
    });
    // Use no-cors + text/plain to prevent CORS preflight rejections against Google Apps Script web apps
    await fetch(APPS_SCRIPT_WEBHOOK_URL, {
      method: 'POST',
      mode: 'no-cors',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      body,
    });
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(LAST_SYNC_STORAGE_KEY, new Date().toISOString());
    }
    return true;
  } catch {
    return false;
  }
}

export async function enqueueAppsScriptSync(params: {
  action: 'upsert' | 'bulk-upsert' | 'settings' | 'full-snapshot';
  collectionName: string;
  docId?: string;
  payload: unknown;
  financialYear?: string;
}): Promise<boolean> {
  const item: AppsScriptQueueItem = {
    id: `asq_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    action: params.action,
    collectionName: params.collectionName,
    docId: params.docId,
    financialYear: params.financialYear || resolvePayloadFy(params.payload),
    createdAtIso: new Date().toISOString(),
    payload: params.payload,
    attempts: 0,
  };

  // Attempt immediate background dispatch; persist to IndexedDB queue if offline/failed
  const sent = await sendToAppsScriptEndpoint(item);
  if (sent) {
    dispatchSyncEvent();
    return true;
  }

  if (typeof indexedDB !== 'undefined') {
    try {
      const db = await openJournalDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_APPS_QUEUE, 'readwrite');
        tx.objectStore(STORE_APPS_QUEUE).put({ ...item, attempts: 1 });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      dispatchSyncEvent();
    } catch {
      // Ignore storage fallback error
    }
  }
  return false;
}

let flushQueuePromise: Promise<number> | null = null;

export async function flushAppsScriptSyncQueue(): Promise<number> {
  if (typeof indexedDB === 'undefined') return 0;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 0;
  if (flushQueuePromise) return flushQueuePromise;

  flushQueuePromise = (async () => {
    let flushedCount = 0;
    try {
      const db = await openJournalDb();
      const pending = await new Promise<AppsScriptQueueItem[]>((resolve, reject) => {
        const tx = db.transaction(STORE_APPS_QUEUE, 'readonly');
        const req = tx.objectStore(STORE_APPS_QUEUE).getAll();
        req.onsuccess = () => resolve((req.result as AppsScriptQueueItem[]) || []);
        req.onerror = () => reject(req.error);
      });

      for (const item of pending) {
        const ok = await sendToAppsScriptEndpoint(item);
        if (ok) {
          await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(STORE_APPS_QUEUE, 'readwrite');
            tx.objectStore(STORE_APPS_QUEUE).delete(item.id);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          });
          flushedCount += 1;
        }
      }
      if (flushedCount > 0) {
        dispatchSyncEvent();
      }
    } catch {
      // Non-blocking
    } finally {
      flushQueuePromise = null;
    }
    return flushedCount;
  })();

  return flushQueuePromise;
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    void flushAppsScriptSyncQueue();
  });
}

export async function repairAndInspectAppsScriptQueue(): Promise<{
  repairedCount: number;
  pendingCount: number;
}> {
  if (typeof indexedDB === 'undefined') {
    return { repairedCount: 0, pendingCount: 0 };
  }
  let repairedCount = 0;
  let pendingCount = 0;
  try {
    const db = await openJournalDb();
    const items = await new Promise<AppsScriptQueueItem[]>((resolve, reject) => {
      const tx = db.transaction(STORE_APPS_QUEUE, 'readonly');
      const req = tx.objectStore(STORE_APPS_QUEUE).getAll();
      req.onsuccess = () => resolve((req.result as AppsScriptQueueItem[]) || []);
      req.onerror = () => reject(req.error);
    });
    const toDelete: string[] = [];
    const now = Date.now();
    const maxAgeMs = 30 * 24 * 60 * 60 * 1000;

    for (const item of items) {
      if (
        !item ||
        typeof item !== 'object' ||
        typeof item.id !== 'string' ||
        !item.id ||
        typeof item.action !== 'string' ||
        typeof item.collectionName !== 'string'
      ) {
        if (item && typeof (item as { id?: unknown }).id === 'string') {
          toDelete.push((item as { id: string }).id);
        }
        repairedCount += 1;
        continue;
      }
      const createdAtMs = Date.parse(item.createdAtIso || '');
      if (Number(item.attempts || 0) >= 30 && Number.isFinite(createdAtMs) && now - createdAtMs > maxAgeMs) {
        toDelete.push(item.id);
        repairedCount += 1;
        continue;
      }
      pendingCount += 1;
    }

    if (toDelete.length > 0) {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_APPS_QUEUE, 'readwrite');
        const store = tx.objectStore(STORE_APPS_QUEUE);
        for (const id of toDelete) {
          store.delete(id);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      dispatchSyncEvent();
    }
  } catch {
    // Non-blocking
  }
  return { repairedCount, pendingCount };
}

export async function readIndestructibleJournalEntries(): Promise<IndestructibleJournalEntry[]> {
  if (typeof indexedDB === 'undefined') return [];
  try {
    const db = await openJournalDb();
    return await new Promise<IndestructibleJournalEntry[]>((resolve, reject) => {
      const tx = db.transaction(STORE_JOURNAL, 'readonly');
      const req = tx.objectStore(STORE_JOURNAL).getAll();
      req.onsuccess = () => resolve((req.result as IndestructibleJournalEntry[]) || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function readAppsScriptQueueItems(): Promise<AppsScriptQueueItem[]> {
  if (typeof indexedDB === 'undefined') return [];
  try {
    const db = await openJournalDb();
    return await new Promise<AppsScriptQueueItem[]>((resolve, reject) => {
      const tx = db.transaction(STORE_APPS_QUEUE, 'readonly');
      const req = tx.objectStore(STORE_APPS_QUEUE).getAll();
      req.onsuccess = () => resolve((req.result as AppsScriptQueueItem[]) || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function clearAppsScriptQueueItems(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await openJournalDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_APPS_QUEUE, 'readwrite');
      tx.objectStore(STORE_APPS_QUEUE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    dispatchSyncEvent();
  } catch {
    // Non-blocking
  }
}

export async function wipeIndestructibleJournalAndQueue(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  try {
    const db = await openJournalDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_JOURNAL, STORE_APPS_QUEUE], 'readwrite');
      tx.objectStore(STORE_JOURNAL).clear();
      tx.objectStore(STORE_APPS_QUEUE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    dispatchSyncEvent();
  } catch {
    // Non-blocking
  }
}

export async function getIndestructibleSyncStats(): Promise<IndestructibleSyncStats> {
  const lastSyncedAtIso =
    typeof localStorage !== 'undefined' ? localStorage.getItem(LAST_SYNC_STORAGE_KEY) : null;
  if (typeof indexedDB === 'undefined') {
    return { journalCount: 0, pendingAppsScriptCount: 0, lastSyncedAtIso };
  }
  try {
    const db = await openJournalDb();
    const [journalCount, pendingAppsScriptCount] = await Promise.all([
      new Promise<number>((resolve) => {
        const tx = db.transaction(STORE_JOURNAL, 'readonly');
        const req = tx.objectStore(STORE_JOURNAL).count();
        req.onsuccess = () => resolve(req.result || 0);
        req.onerror = () => resolve(0);
      }),
      new Promise<number>((resolve) => {
        const tx = db.transaction(STORE_APPS_QUEUE, 'readonly');
        const req = tx.objectStore(STORE_APPS_QUEUE).count();
        req.onsuccess = () => resolve(req.result || 0);
        req.onerror = () => resolve(0);
      }),
    ]);
    return { journalCount, pendingAppsScriptCount, lastSyncedAtIso };
  } catch {
    return { journalCount: 0, pendingAppsScriptCount: 0, lastSyncedAtIso };
  }
}

/**
 * STRICT PRIVACY RULE: Tax Invoices & Tax_Invoice_Bill_File MUST NEVER expose Broker Name or Lorry Hire Freight.
 * Only Party's Original Freight, GST, and payment/balance fields are preserved.
 */
export function scrubTaxInvoiceRecordForExport(inv: Invoice): Record<string, unknown> {
  const cloned: Record<string, unknown> = { ...inv };
  delete cloned.brokerName;
  delete cloned.hireAmount;
  delete cloned.lorryHire;
  delete cloned.lorryHireAmount;
  delete cloned.ownerName;
  if (Array.isArray(cloned.lineItems)) {
    cloned.lineItems = (cloned.lineItems as Array<Record<string, unknown>>).map((row) => {
      const cleanRow = { ...row };
      delete cleanRow.brokerName;
      delete cleanRow.hireAmount;
      delete cleanRow.lorryHire;
      return cleanRow;
    });
  }
  return cloned;
}

// ============================================================================
// PURE-TS UNCOMPRESSED STORE .ZIP ARCHIVE GENERATOR (Zero External Dependencies)
// ============================================================================

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function computeCrc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipInputEntry {
  path: string;
  data: Uint8Array;
}

function buildStoreZipBlob(entries: ZipInputEntry[]): Blob {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  const now = new Date();
  const dosTime =
    ((now.getHours() & 0x1f) << 11) |
    ((now.getMinutes() & 0x3f) << 5) |
    ((now.getSeconds() >> 1) & 0x1f);
  const dosDate =
    (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
    (((now.getMonth() + 1) & 0x0f) << 5) |
    (now.getDate() & 0x1f);

  for (const entry of entries) {
    const cleanPath = entry.path.replace(/^\/+/, '').replace(/\\/g, '/');
    const nameBytes = encoder.encode(cleanPath);
    const data = entry.data;
    const crc = computeCrc32(data);

    const localHeader = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(localHeader.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8
    lv.setUint16(8, 0, true); // STORE (no compression)
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    localHeader.set(nameBytes, 30);

    localParts.push(localHeader, data);

    const centralHeader = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(centralHeader.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    centralHeader.set(nameBytes, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + data.length;
  }

  let centralSize = 0;
  for (const part of centralParts) centralSize += part.length;

  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const blobParts: BlobPart[] = [
    ...localParts.map((u) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer),
    ...centralParts.map((u) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer),
    eocd.buffer.slice(eocd.byteOffset, eocd.byteOffset + eocd.byteLength) as ArrayBuffer,
  ];
  return new Blob(blobParts, { type: 'application/zip' });
}

export interface LocalDriveExportPayload {
  activeFy: string;
  company: CompanySettings;
  parties: Party[];
  vehicles: Vehicle[];
  drivers: Driver[];
  consignments: ConsignmentNote[];
  invoices: Invoice[];
  quotations: Quotation[];
  lorryHires: LorryHire[];
  transactions: TransactionRecord[];
  declarations: Declaration194C[];
  tripExpenses?: TripExpenseRecord[];
  bankReceipts?: BankReceiptRecord[];
  staffCommissions?: StaffCommissionEntry[];
  includeAllLrAndBillPdfs?: boolean;
}

export interface LocalDriveExportResult {
  mode: 'directory-picker' | 'zip-download';
  rootFolderName: string;
  filesWritten: number;
  pdfCount: number;
}

interface FsWritable {
  write: (data: Blob | Uint8Array | string) => Promise<void>;
  close: () => Promise<void>;
}

interface FsFileHandle {
  createWritable: () => Promise<FsWritable>;
}

interface FsDirectoryHandle {
  getDirectoryHandle: (name: string, options?: { create?: boolean }) => Promise<FsDirectoryHandle>;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<FsFileHandle>;
}

async function writeFileToSubfolder(
  rootDir: FsDirectoryHandle,
  subFolder: string,
  fileName: string,
  data: Uint8Array
): Promise<void> {
  const dir = await rootDir.getDirectoryHandle(subFolder, { create: true });
  const fh = await dir.getFileHandle(fileName, { create: true });
  const writable = await fh.createWritable();
  const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
  await writable.write(new Blob([ab]));
  await writable.close();
}

function escapeCsvCell(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  let str: string;
  if (typeof raw === 'object') {
    try {
      str = JSON.stringify(raw);
    } catch {
      str = String(raw);
    }
  } else {
    str = String(raw);
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function serializeRecordsToPortableCsv(
  rows: Array<Record<string, unknown>>,
  fallbackHeaders: string[] = ['id', 'note']
): Uint8Array {
  const encoder = new TextEncoder();
  const headerSet = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    for (const k of Object.keys(row)) {
      headerSet.add(k);
    }
  }
  const headers = headerSet.size > 0 ? Array.from(headerSet) : fallbackHeaders;
  const lines: string[] = [headers.map((h) => escapeCsvCell(h)).join(',')];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    lines.push(headers.map((h) => escapeCsvCell(row[h])).join(','));
  }
  // Prepend UTF-8 BOM (\uFEFF) so Microsoft Excel & Calc decode Unicode/Indian symbols cleanly for decades
  return encoder.encode(`\uFEFF${lines.join('\r\n')}`);
}

export async function saveAllFilesToLocalDrive(
  input: LocalDriveExportPayload,
  onProgress?: (msg: string) => void
): Promise<LocalDriveExportResult> {
  const activeFy = normalizeFyLabel(input.activeFy || getDynamicFinancialYear());
  const fyShort = getFyShortCode(activeFy);
  const rootFolderName = `Dolphin_ERP_FY_${fyShort}`;
  const encoder = new TextEncoder();

  const fyParties = input.parties.filter((p) => matchesMasterFinancialYear(p.financialYear, activeFy));
  const fyVehicles = input.vehicles.filter((v) => matchesMasterFinancialYear(v.financialYear, activeFy));
  const fyDrivers = filterStrictDrivers(
    input.drivers.filter((d) => matchesMasterFinancialYear(d.financialYear, activeFy)),
    fyParties
  );
  const fyOwners = filterStrictTruckOwners(fyParties);
  const fyBrokers = filterStrictBrokers(fyParties);
  const fyCns = input.consignments.filter((cn) =>
    matchesSelectedFinancialYear(cn.financialYear, cn.cnDate, activeFy)
  );
  const fyInvoices = input.invoices.filter((inv) =>
    matchesSelectedFinancialYear(inv.financialYear, inv.invoiceDate, activeFy)
  );
  const fyQuotes = input.quotations.filter((q) =>
    matchesSelectedFinancialYear(q.financialYear, q.quotationDate, activeFy)
  );
  const fyHires = input.lorryHires.filter((lh) =>
    matchesSelectedFinancialYear(lh.financialYear, lh.cnDate, activeFy)
  );
  const fyTxns = input.transactions.filter((t) =>
    matchesSelectedFinancialYear(t.financialYear, t.txDate, activeFy)
  );
  const fyDecls = input.declarations.filter((d) =>
    matchesSelectedFinancialYear(d.financialYear, d.declarationDate, activeFy)
  );
  const fyTripExpenses = (input.tripExpenses || []).filter((te) =>
    matchesSelectedFinancialYear(te.financialYear, te.cnDate, activeFy)
  );
  const fyBankReceipts = (input.bankReceipts || []).filter((br) =>
    matchesSelectedFinancialYear(br.financialYear, br.receiptDate, activeFy)
  );
  const fyCommissions = (input.staffCommissions || []).filter((sc) =>
    matchesSelectedFinancialYear(sc.financialYear, sc.entryDate, activeFy)
  );

  // Build LR summary sheet linking each LR to Vehicle No, Lorry Hire Freight, Broker, Received & Paid
  const hireByCnKey = new Map<string, LorryHire>();
  for (const lh of fyHires) {
    const k = String(lh.cnNo || '').trim().toUpperCase();
    if (k) hireByCnKey.set(k, lh);
  }
  const lrSummaryRows = fyCns.map((cn) => {
    const hire = hireByCnKey.get(String(cn.cnNo || '').trim().toUpperCase());
    const hireFreight = Number(hire?.hireAmount ?? 0) || 0;
    const installmentPaid = (hire?.payInstallments || []).reduce(
      (sum, row) => sum + (Number(row.amount) || 0),
      0
    );
    const paidTotal =
      (Number(hire?.advancePaid || 0) || 0) +
      (Number(hire?.extraAdvanceAmt || 0) || 0) +
      (Number(hire?.balancePaidAmt || 0) || 0) +
      installmentPaid;
    const receivedFromParty = fyTxns
      .filter(
        (t) =>
          t.txType === 'Income' &&
          normalizePartyMatchKey(t.partyName) ===
            normalizePartyMatchKey(cn.billingPartyName || cn.consignorName || '') &&
          (!t.referenceNo || String(t.referenceNo).includes(cn.cnNo))
      )
      .reduce((acc, t) => acc + (Number(t.amount) || 0), 0);
    const totalPartyFreight = Number(cn.totalFreight || 0) || 0;
    return {
      cnNo: cn.cnNo,
      cnDate: cn.cnDate,
      partyName: cn.billingPartyName || cn.consignorName || cn.consigneeName,
      vehicleNo: cn.truckNo || hire?.truckNo || '-',
      totalLorryHireFreight: hireFreight,
      brokerName: hire?.brokerName || cn.brokerName || 'Direct / Own',
      totalReceivedFromParty: receivedFromParty || Number(cn.paidAmount || 0) || 0,
      totalPaidForLorry: paidTotal,
      netBalanceHirePayable: Math.max(0, hireFreight - paidTotal),
      partyFreight: totalPartyFreight,
    };
  });

  // Scrub ALL Tax Invoices so Broker Name & Lorry Hire Freight NEVER appear in Tax_Invoice_Bill_File
  const cleanInvoicesForFile = fyInvoices.map((inv) => scrubTaxInvoiceRecordForExport(inv));

  const files: Array<{ folder: string; fileName: string; data: Uint8Array }> = [];
  const pushJson = (folder: string, fileName: string, obj: unknown) => {
    files.push({
      folder,
      fileName,
      data: encoder.encode(JSON.stringify(obj, null, 2)),
    });
  };
  const pushCsv = (folder: string, fileName: string, rows: unknown[], fallbackHeaders?: string[]) => {
    files.push({
      folder,
      fileName,
      data: serializeRecordsToPortableCsv(
        rows.map((r) => (r && typeof r === 'object' ? (r as Record<string, unknown>) : { value: r })),
        fallbackHeaders
      ),
    });
  };

  onProgress?.(`Preparing ${activeFy} separate files (JSON + Excel CSV)...`);
  pushJson('Master_Data', 'company_settings.json', input.company);
  pushJson('Master_Data', `master_data_${fyShort}.json`, {
    financialYear: activeFy,
    exportedAtIso: new Date().toISOString(),
    counts: {
      parties: fyParties.length,
      vehicles: fyVehicles.length,
      drivers: fyDrivers.length,
      owners: fyOwners.length,
      brokers: fyBrokers.length,
    },
    parties: fyParties,
  });
  pushCsv('Master_Data', `parties_master_${fyShort}.csv`, fyParties, ['id', 'name', 'partyType', 'gstin', 'pan', 'phone', 'address']);
  files.push({
    folder: 'Master_Data',
    fileName: 'README_50_YEAR_ARCHIVE.txt',
    data: encoder.encode(
      [
        `DOLPHIN ROAD CARRIER — 50-YEAR FUTURE-PROOF ARCHIVE (${activeFy})`,
        `Exported At (ISO-8601 UTC): ${new Date().toISOString()}`,
        `Formats Included: UTF-8 JSON (RFC 8259) + UTF-8 BOM CSV (RFC 4180 / Excel-Compatible) + PDF (ISO 32000)`,
        `No proprietary database engine required — open any .csv directly in Microsoft Excel, LibreOffice Calc, or Google Sheets, and any .json in any text editor.`,
        `Privacy Rule: Tax_Invoice_Bill_File strictly excludes Broker Name and Lorry Hire Freight.`,
      ].join('\r\n')
    ),
  });
  pushJson('Driver_File', `drivers_${fyShort}.json`, fyDrivers);
  pushCsv('Driver_File', `drivers_${fyShort}.csv`, fyDrivers);
  pushJson('Owner_File', `owners_${fyShort}.json`, fyOwners);
  pushCsv('Owner_File', `owners_${fyShort}.csv`, fyOwners);
  pushJson('Broker_File', `brokers_${fyShort}.json`, fyBrokers);
  pushCsv('Broker_File', `brokers_${fyShort}.csv`, fyBrokers);
  pushJson('Vehicles_File', `vehicles_${fyShort}.json`, fyVehicles);
  pushCsv('Vehicles_File', `vehicles_${fyShort}.csv`, fyVehicles);
  pushJson('Quotation_File', `quotations_${fyShort}.json`, fyQuotes);
  pushCsv('Quotation_File', `quotations_${fyShort}.csv`, fyQuotes);
  pushJson('Declaration_File', `declarations_194c_${fyShort}.json`, fyDecls);
  pushCsv('Declaration_File', `declarations_194c_${fyShort}.csv`, fyDecls);
  pushJson('Ledger_Folder', `ledger_transactions_${fyShort}.json`, fyTxns);
  pushCsv('Ledger_Folder', `ledger_transactions_${fyShort}.csv`, fyTxns);
  if (fyTripExpenses.length > 0) {
    pushJson('Ledger_Folder', `trip_expenses_${fyShort}.json`, fyTripExpenses);
    pushCsv('Ledger_Folder', `trip_expenses_${fyShort}.csv`, fyTripExpenses);
  }
  if (fyBankReceipts.length > 0) {
    pushJson('Ledger_Folder', `bank_receipts_${fyShort}.json`, fyBankReceipts);
    pushCsv('Ledger_Folder', `bank_receipts_${fyShort}.csv`, fyBankReceipts);
  }
  if (fyCommissions.length > 0) {
    pushJson('Ledger_Folder', `staff_commissions_${fyShort}.json`, fyCommissions);
    pushCsv('Ledger_Folder', `staff_commissions_${fyShort}.csv`, fyCommissions);
  }
  pushJson('LR_File', `lr_master_summary_${fyShort}.json`, lrSummaryRows);
  pushCsv('LR_File', `lr_master_summary_${fyShort}.csv`, lrSummaryRows);
  pushCsv('LR_File', `consignments_full_${fyShort}.csv`, fyCns);
  pushJson('Tax_Invoice_Bill_File', `tax_invoices_party_freight_${fyShort}.json`, cleanInvoicesForFile);
  pushCsv('Tax_Invoice_Bill_File', `tax_invoices_party_freight_${fyShort}.csv`, cleanInvoicesForFile);

  let pdfCount = 0;
  const addedPdfKeys = new Set<string>();

  // 1. Include all existing Vault PDFs for this FY into their strict Separate Folders
  const vaultEntries = await listVaultPdfs({ financialYear: activeFy });
  for (const meta of vaultEntries) {
    const entry = await getVaultPdfEntry(meta.id);
    if (!entry) continue;
    const bytes = new Uint8Array(await entry.blob.arrayBuffer());
    let targetFolder = 'Master_Data';
    let targetFileName = meta.fileName;
    if (meta.folder === '1. LR_Copy_PDFs') {
      targetFolder = 'LR_File';
      targetFileName = `${formatReadablePdfName(meta.partyName || 'Party', meta.docNo || meta.fileName, 'Party', 'LR')}.pdf`;
    } else if (meta.folder === '2. Tax_Invoice_PDFs') {
      targetFolder = 'Tax_Invoice_Bill_File';
      targetFileName = `${formatReadablePdfName(meta.partyName || 'Party', meta.docNo || meta.fileName, 'Party', 'Bill')}.pdf`;
    } else if (meta.folder === '3. Quotation_PDFs') {
      targetFolder = 'Quotation_File';
    } else if (meta.folder === '4. Declaration_PDFs') {
      targetFolder = 'Declaration_File';
    } else if (meta.folder === '5. POD_Scans_PDFs') {
      targetFolder = 'LR_File';
    }
    const dedupeKey = `${targetFolder}/${targetFileName.toLowerCase()}`;
    if (!addedPdfKeys.has(dedupeKey)) {
      addedPdfKeys.add(dedupeKey);
      files.push({ folder: targetFolder, fileName: targetFileName, data: bytes });
      pdfCount += 1;
    }
  }

  // 2. Optionally render missing LR & Tax Invoice PDFs cleanly (strict naming: "Party Name - LR Number.pdf" / "Party Name - Bill Number.pdf")
  if (input.includeAllLrAndBillPdfs) {
    const lrSlice = fyCns.slice(0, 60);
    for (let i = 0; i < lrSlice.length; i += 1) {
      const cn = lrSlice[i];
      const strictName = `${formatReadablePdfName(cn.billingPartyName || cn.consignorName || cn.consigneeName || 'Party', cn.cnNo || 'LR', 'Party', 'LR')}.pdf`;
      const key = `LR_File/${strictName.toLowerCase()}`;
      if (addedPdfKeys.has(key)) continue;
      onProgress?.(`Rendering LR PDF (${i + 1}/${lrSlice.length}): ${strictName}`);
      try {
        const pdfRes = await generateLR3CopyPDF(cn, input.company, 'l', undefined, true);
        const bytes = new Uint8Array(await pdfRes.blob.arrayBuffer());
        URL.revokeObjectURL(pdfRes.blobUrl);
        addedPdfKeys.add(key);
        files.push({ folder: 'LR_File', fileName: strictName, data: bytes });
        pdfCount += 1;
      } catch {
        // Continue exporting remaining records
      }
    }

    const invSlice = fyInvoices.slice(0, 60);
    for (let i = 0; i < invSlice.length; i += 1) {
      const inv = invSlice[i];
      const strictName = `${formatReadablePdfName(inv.partyName || 'Party', inv.invoiceNo || 'Bill', 'Party', 'Bill')}.pdf`;
      const key = `Tax_Invoice_Bill_File/${strictName.toLowerCase()}`;
      if (addedPdfKeys.has(key)) continue;
      onProgress?.(`Rendering Bill PDF (${i + 1}/${invSlice.length}): ${strictName}`);
      try {
        const pdfRes = await generateInvoicePDF(inv, input.company, true, 'p', inv.copyCount || 1);
        const bytes = new Uint8Array(await pdfRes.blob.arrayBuffer());
        URL.revokeObjectURL(pdfRes.blobUrl);
        addedPdfKeys.add(key);
        files.push({ folder: 'Tax_Invoice_Bill_File', fileName: strictName, data: bytes });
        pdfCount += 1;
      } catch {
        // Continue exporting remaining records
      }
    }
  }

  // Try native Directory Picker (e.g. selecting D:\DolphinRoadCarrier) when allowed
  const winWithPicker =
    typeof window !== 'undefined'
      ? (window as unknown as {
          showDirectoryPicker?: (opts?: { mode?: 'readwrite' }) => Promise<FsDirectoryHandle>;
        })
      : undefined;

  if (winWithPicker?.showDirectoryPicker) {
    try {
      const pickedDir = await winWithPicker.showDirectoryPicker({ mode: 'readwrite' });
      const fyRoot = await pickedDir.getDirectoryHandle(rootFolderName, { create: true });
      for (let i = 0; i < files.length; i += 1) {
        const f = files[i];
        onProgress?.(`Writing to folder (${i + 1}/${files.length}): ${f.folder}/${f.fileName}`);
        await writeFileToSubfolder(fyRoot, f.folder, f.fileName, f.data);
      }
      return {
        mode: 'directory-picker',
        rootFolderName,
        filesWritten: files.length,
        pdfCount,
      };
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'AbortError') {
        throw new Error('Folder selection cancelled by user.');
      }
      // Fall through cleanly to ZIP download inside restricted iframes / browsers
    }
  }

  onProgress?.(`Packaging ${files.length} files into ${rootFolderName}.zip...`);
  const zipBlob = buildStoreZipBlob(
    files.map((f) => ({
      path: `${rootFolderName}/${f.folder}/${f.fileName}`,
      data: f.data,
    }))
  );
  const url = URL.createObjectURL(zipBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${rootFolderName}_${todayISO()}.zip`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);

  return {
    mode: 'zip-download',
    rootFolderName,
    filesWritten: files.length,
    pdfCount,
  };
}

export function exportPortableCsvPackZip(params: {
  activeFy: string;
  parties: Party[];
  vehicles: Vehicle[];
  drivers: Driver[];
  consignments: ConsignmentNote[];
  invoices: Invoice[];
  lorryHires: LorryHire[];
  transactions: TransactionRecord[];
  quotations: Quotation[];
  declarations: Declaration194C[];
  tripExpenses?: TripExpenseRecord[];
  bankReceipts?: BankReceiptRecord[];
  staffCommissions?: StaffCommissionEntry[];
}): { fileName: string; fileCount: number } {
  const fyShort = getFyShortCode(params.activeFy || getDynamicFinancialYear());
  const cleanInvoices = params.invoices.map((inv) => scrubTaxInvoiceRecordForExport(inv));
  const entries: ZipInputEntry[] = [
    {
      path: `DRC_50Yr_Portable_CSV_${fyShort}/01_parties_master.csv`,
      data: serializeRecordsToPortableCsv(params.parties as unknown as Array<Record<string, unknown>>),
    },
    {
      path: `DRC_50Yr_Portable_CSV_${fyShort}/02_vehicles.csv`,
      data: serializeRecordsToPortableCsv(params.vehicles as unknown as Array<Record<string, unknown>>),
    },
    {
      path: `DRC_50Yr_Portable_CSV_${fyShort}/03_drivers.csv`,
      data: serializeRecordsToPortableCsv(params.drivers as unknown as Array<Record<string, unknown>>),
    },
    {
      path: `DRC_50Yr_Portable_CSV_${fyShort}/04_consignments_lr.csv`,
      data: serializeRecordsToPortableCsv(params.consignments as unknown as Array<Record<string, unknown>>),
    },
    {
      path: `DRC_50Yr_Portable_CSV_${fyShort}/05_lorry_hires_pod.csv`,
      data: serializeRecordsToPortableCsv(params.lorryHires as unknown as Array<Record<string, unknown>>),
    },
    {
      path: `DRC_50Yr_Portable_CSV_${fyShort}/06_tax_invoices_party_freight.csv`,
      data: serializeRecordsToPortableCsv(cleanInvoices),
    },
    {
      path: `DRC_50Yr_Portable_CSV_${fyShort}/07_vouchers_ledgers.csv`,
      data: serializeRecordsToPortableCsv(params.transactions as unknown as Array<Record<string, unknown>>),
    },
    {
      path: `DRC_50Yr_Portable_CSV_${fyShort}/08_quotations.csv`,
      data: serializeRecordsToPortableCsv(params.quotations as unknown as Array<Record<string, unknown>>),
    },
    {
      path: `DRC_50Yr_Portable_CSV_${fyShort}/09_declarations_194c.csv`,
      data: serializeRecordsToPortableCsv(params.declarations as unknown as Array<Record<string, unknown>>),
    },
  ];
  if (params.tripExpenses && params.tripExpenses.length > 0) {
    entries.push({
      path: `DRC_50Yr_Portable_CSV_${fyShort}/10_trip_expenses.csv`,
      data: serializeRecordsToPortableCsv(params.tripExpenses as unknown as Array<Record<string, unknown>>),
    });
  }
  if (params.bankReceipts && params.bankReceipts.length > 0) {
    entries.push({
      path: `DRC_50Yr_Portable_CSV_${fyShort}/11_bank_receipts.csv`,
      data: serializeRecordsToPortableCsv(params.bankReceipts as unknown as Array<Record<string, unknown>>),
    });
  }
  if (params.staffCommissions && params.staffCommissions.length > 0) {
    entries.push({
      path: `DRC_50Yr_Portable_CSV_${fyShort}/12_staff_commissions.csv`,
      data: serializeRecordsToPortableCsv(params.staffCommissions as unknown as Array<Record<string, unknown>>),
    });
  }
  const zipBlob = buildStoreZipBlob(entries);
  const url = URL.createObjectURL(zipBlob);
  const fileName = `Dolphin_ERP_Portable_CSV_${fyShort}_${todayISO()}.zip`;
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return { fileName, fileCount: entries.length };
}
