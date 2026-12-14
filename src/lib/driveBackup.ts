import { AnyDriveFolderName, BusinessMode, DriveFolderName, LogisticsDriveFolderName, PdfVaultFolder } from '../types/erp';
import { isAuthorizedBackupDriveEmail, MASTER_ADMIN_EMAIL } from './firebase';
import { isBlockedDangerousFileName } from './gstinValidator';

const ROOT_FOLDER_NAME = 'DOLPHIN_ROAD_CARRIERS_MASTER';
const LOGISTICS_ROOT_FOLDER_NAME = 'DOLPHIN_LOGISTICS_DIVISION_BACKUP';

export interface BackupIntegritySeal {
  algorithm: 'SHA-256';
  sha256: string;
  sealedAt: string;
  authorizedEmail: string;
  recordCount: number;
  schemaVersion: 'DRC_VAULT_SEAL_V1';
}

export function getDailySnapshotFileName(dateInput?: string | Date): string {
  if (typeof dateInput === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateInput.trim())) {
    return `DRC_VAULT_SNAPSHOT_${dateInput.trim()}.json`;
  }
  const d = dateInput instanceof Date ? dateInput : new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `DRC_VAULT_SNAPSHOT_${yyyy}-${mm}-${dd}.json`;
}

export function assertAuthorizedBackupAccount(connectedEmail?: string | null): void {
  if (connectedEmail !== undefined && connectedEmail !== null && String(connectedEmail).trim() !== '') {
    if (!isAuthorizedBackupDriveEmail(connectedEmail)) {
      throw new Error(
        `Drive Security Lock: Sync & Restore restricted strictly to ${MASTER_ADMIN_EMAIL} (current: ${connectedEmail}).`
      );
    }
  }
}

export function assertSafeDriveFileName(fileName: string): void {
  const clean = String(fileName || '').trim();
  if (!clean || isBlockedDangerousFileName(clean)) {
    throw new Error(
      `Security Blocker: Rejected unsafe filename "${clean}". Executables/scripts (.exe, .bat, .vbs, .js, etc.) are strictly blocked.`
    );
  }
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      const val = obj[key];
      if (val !== undefined) {
        sorted[key] = canonicalizeValue(val);
      }
    }
    return sorted;
  }
  return value;
}

function sha256FallbackHex(ascii: string): string {
  const rightRotate = (value: number, amount: number) => (value >>> amount) | (value << (32 - amount));
  const mathPow = Math.pow;
  const maxWord = mathPow(2, 32);
  let result = '';
  const words: number[] = [];
  const asciiBitLength = ascii.length * 8;
  const hash: number[] = [];
  const k: number[] = [];
  let primeCounter = 0;

  const isComposite: Record<number, number> = {};
  for (let candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (let i = 0; i < 313; i += candidate) isComposite[i] = candidate;
      hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
      k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
    }
  }

  let padded = ascii + '\x80';
  while ((padded.length % 64) - 56) padded += '\x00';
  for (let i = 0; i < padded.length; i++) {
    const j = padded.charCodeAt(i);
    words[i >> 2] |= j << (((3 - i) % 4) * 8);
  }
  words[words.length] = (asciiBitLength / maxWord) | 0;
  words[words.length] = asciiBitLength;

  for (let j = 0; j < words.length; ) {
    const w = words.slice(j, (j += 16));
    const oldHash = hash.slice(0);
    for (let i = 0; i < 64; i++) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const a = hash[0];
      const e = hash[4];
      const temp1 =
        hash[7] +
        (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
        ((e & hash[5]) ^ (~e & hash[6])) +
        k[i] +
        (w[i] =
          i < 16
            ? w[i]
            : (w[i - 16] +
                (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                w[i - 7] +
                (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
              0);
      const temp2 =
        (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
        ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
      hash[7] = hash[6];
      hash[6] = hash[5];
      hash[5] = hash[4];
      hash[4] = (hash[3] + temp1) | 0;
      hash[3] = hash[2];
      hash[2] = hash[1];
      hash[1] = hash[0];
      hash[0] = (temp1 + temp2) | 0;
    }
    for (let i = 0; i < 8; i++) hash[i] = (hash[i] + oldHash[i]) | 0;
  }

  for (let i = 0; i < 8; i++) {
    for (let j = 3; j + 1; j--) {
      const b = (hash[i] >> (j * 8)) & 255;
      result += (b < 16 ? '0' : '') + b.toString(16);
    }
  }
  return result;
}

export async function computeSha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    try {
      const digest = await crypto.subtle.digest('SHA-256', bytes);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      // Fallback to pure JS SHA-256 below
    }
  }
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return sha256FallbackHex(binary);
}

export function countBackupRecords(payload: Record<string, unknown>): number {
  let count = 0;
  for (const val of Object.values(payload)) {
    if (Array.isArray(val)) count += val.length;
  }
  return count;
}

export function sanitizeAndValidateBackupPayload(
  rawPayload: unknown,
  options: { requireNonEmpty?: boolean; label?: string } = {}
): { sanitized: Record<string, unknown>; recordCount: number } {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    throw new Error(`Backup Integrity Guard (${options.label || 'Vault'}): Payload must be a valid JSON object.`);
  }
  const source = rawPayload as Record<string, unknown>;
  const cleaned: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(source)) {
    if (val === undefined) continue;
    if (Array.isArray(val)) {
      cleaned[key] = val.filter((item) => item !== null && item !== undefined);
    } else {
      cleaned[key] = val;
    }
  }
  // Verify clean JSON serialization round-trip without NaN/circular issues
  const serialized = JSON.stringify(cleaned);
  const parsed = JSON.parse(serialized) as Record<string, unknown>;
  const recordCount = countBackupRecords(parsed);
  if (options.requireNonEmpty && recordCount === 0) {
    throw new Error(
      `Backup Integrity Guard (${options.label || 'Vault'}): Aborted Drive overwrite because snapshot contains 0 records.`
    );
  }
  return { sanitized: parsed, recordCount };
}

function serializePayloadBodyWithoutIntegrity(payload: Record<string, unknown>): string {
  const copy: Record<string, unknown> = { ...payload };
  delete copy.integrity;
  return JSON.stringify(canonicalizeValue(copy));
}

export async function sealBackupPayloadWithSha256(
  payload: Record<string, unknown>,
  authorizedEmail = MASTER_ADMIN_EMAIL
): Promise<{
  sealedPayload: Record<string, unknown>;
  sha256: string;
  recordCount: number;
  integrity: BackupIntegritySeal;
}> {
  const cleanBodyText = serializePayloadBodyWithoutIntegrity(payload);
  const sha256 = await computeSha256Hex(cleanBodyText);
  const recordCount = countBackupRecords(payload);
  const integrity: BackupIntegritySeal = {
    algorithm: 'SHA-256',
    sha256,
    sealedAt: new Date().toISOString(),
    authorizedEmail: authorizedEmail || MASTER_ADMIN_EMAIL,
    recordCount,
    schemaVersion: 'DRC_VAULT_SEAL_V1',
  };
  return {
    sealedPayload: {
      ...payload,
      integrity,
    },
    sha256,
    recordCount,
    integrity,
  };
}

export async function verifyBackupPayloadSha256(payload: Record<string, unknown>): Promise<{
  valid: boolean;
  hasSeal: boolean;
  expectedSha256?: string;
  actualSha256?: string;
  reason?: string;
}> {
  const rawIntegrity = payload?.integrity as Partial<BackupIntegritySeal> | undefined;
  if (!rawIntegrity || !rawIntegrity.sha256) {
    return {
      valid: true,
      hasSeal: false,
      reason: 'Legacy unsealed backup payload (no SHA-256 header present).',
    };
  }
  const expectedSha256 = String(rawIntegrity.sha256).trim().toLowerCase();
  const actualSha256 = await computeSha256Hex(serializePayloadBodyWithoutIntegrity(payload));
  if (expectedSha256 !== actualSha256) {
    return {
      valid: false,
      hasSeal: true,
      expectedSha256,
      actualSha256,
      reason: `SHA-256 integrity mismatch! Expected ${expectedSha256.slice(0, 12)}…, computed ${actualSha256.slice(0, 12)}…. Possible tampering or file corruption.`,
    };
  }
  return {
    valid: true,
    hasSeal: true,
    expectedSha256,
    actualSha256,
  };
}

function extractRecordTs(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const parsed = Date.parse(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  if (val && typeof val === 'object') {
    const obj = val as { seconds?: unknown; toMillis?: unknown };
    if (typeof obj.toMillis === 'function') return (obj.toMillis as () => number)();
    if (typeof obj.seconds === 'number') return obj.seconds * 1000;
  }
  return 0;
}

function unionMergeArrayRecords(localArr: unknown[], remoteArr: unknown[]): unknown[] {
  const map = new Map<string, Record<string, unknown>>();
  const upsertItem = (raw: unknown, idx: number, source: 'remote' | 'local') => {
    if (!raw || typeof raw !== 'object') return;
    const rec = raw as Record<string, unknown>;
    const key =
      String(
        rec.id ||
          rec.cnNo ||
          rec.invoiceNo ||
          rec.challanNo ||
          rec.quotationNo ||
          rec.docketNo ||
          rec.manifestNo ||
          rec.txCode ||
          rec.receiptNo ||
          rec.docNo ||
          rec.staffCode ||
          rec.vehicleNo ||
          rec.truckNo ||
          rec.panNo ||
          rec.name ||
          `${source}_${idx}`
      ).trim() || `${source}_${idx}`;
    const existing = map.get(key);
    if (!existing) {
      map.set(key, rec);
      return;
    }
    const existingTs = extractRecordTs(existing.updatedAt) || extractRecordTs(existing.createdAt);
    const incomingTs = extractRecordTs(rec.updatedAt) || extractRecordTs(rec.createdAt);
    if (incomingTs >= existingTs) {
      map.set(key, { ...existing, ...rec });
    } else {
      map.set(key, { ...rec, ...existing });
    }
  };

  remoteArr.forEach((item, idx) => upsertItem(item, idx, 'remote'));
  localArr.forEach((item, idx) => upsertItem(item, idx, 'local'));
  return Array.from(map.values());
}

/**
 * Append-Only Union Merge (`local + Drive`): combines records from both local state and Drive
 * without ever deleting local or remote entries.
 */
export function unionMergeBackupBundles(
  localBundle: Record<string, unknown>,
  remoteBundle: Record<string, unknown> | null
): Record<string, unknown> {
  if (!remoteBundle || typeof remoteBundle !== 'object') {
    return { ...localBundle };
  }

  const keyGroups: Array<[string, string[]]> = [
    ['parties', ['parties']],
    ['vehicles', ['vehicles']],
    ['drivers', ['drivers']],
    ['consignments', ['consignments']],
    ['invoices', ['invoices']],
    ['quotations', ['quotations']],
    ['lorryHires', ['lorryHires', 'lorry_hires']],
    ['transactions', ['transactions']],
    ['declarations', ['declarations']],
    ['tripExpenses', ['tripExpenses', 'trip_expenses']],
    ['bankReceipts', ['bankReceipts', 'bank_receipts']],
    ['staffCommissions', ['staffCommissions', 'staff_commissions']],
    ['staffAccounts', ['staffAccounts', 'staff_accounts']],
    ['counters', ['counters']],
    ['logisticsParties', ['logisticsParties', 'logistics_parties']],
    ['logisticsVehicles', ['logisticsVehicles', 'logistics_vehicles']],
    ['logisticsDrivers', ['logisticsDrivers', 'logistics_drivers']],
    ['logisticsDockets', ['logisticsDockets', 'logistics_dockets']],
    ['logisticsManifests', ['logisticsManifests', 'logistics_manifests']],
    ['logisticsInvoices', ['logisticsInvoices', 'logistics_invoices']],
    ['logisticsLedgers', ['logisticsLedgers', 'logistics_ledgers']],
  ];

  const extractGroupArray = (obj: Record<string, unknown>, aliases: string[]): unknown[] => {
    for (const k of aliases) {
      if (Array.isArray(obj[k])) return obj[k] as unknown[];
    }
    return [];
  };

  const merged: Record<string, unknown> = {
    ...remoteBundle,
    ...localBundle,
    mergedMode: 'APPEND_ONLY_UNION_LOCAL_PLUS_DRIVE',
    exportedAt: new Date().toISOString(),
  };

  const handledKeys = new Set<string>();
  for (const [primaryKey, aliases] of keyGroups) {
    aliases.forEach((k) => handledKeys.add(k));
    const localArr = extractGroupArray(localBundle, aliases);
    const remoteArr = extractGroupArray(remoteBundle, aliases);
    if (localArr.length > 0 || remoteArr.length > 0 || aliases.some((k) => k in localBundle || k in remoteBundle)) {
      merged[primaryKey] = unionMergeArrayRecords(localArr, remoteArr);
      for (const alias of aliases) {
        if (alias !== primaryKey && alias in merged) {
          delete merged[alias];
        }
      }
    }
  }

  for (const key of new Set([...Object.keys(remoteBundle), ...Object.keys(localBundle)])) {
    if (handledKeys.has(key) || key === 'integrity') continue;
    const localVal = localBundle[key];
    const remoteVal = remoteBundle[key];
    if (Array.isArray(localVal) || Array.isArray(remoteVal)) {
      merged[key] = unionMergeArrayRecords(
        Array.isArray(localVal) ? localVal : [],
        Array.isArray(remoteVal) ? remoteVal : []
      );
    }
  }

  if (remoteBundle.company && typeof remoteBundle.company === 'object') {
    const localCompany =
      localBundle.company && typeof localBundle.company === 'object'
        ? (localBundle.company as Record<string, unknown>)
        : {};
    merged.company = {
      ...(remoteBundle.company as Record<string, unknown>),
      ...localCompany,
    };
  }

  delete merged.integrity;
  return merged;
}

const FOLDER_LIST: DriveFolderName[] = [
  'LR Copy',
  'Bills_Invoices',
  'Quotations',
  'POD_Scans',
  'Declarations',
  'Reports_Ledgers',
  'Bank_Statements',
];

export const LOGISTICS_DRIVE_FOLDERS: LogisticsDriveFolderName[] = [
  'Docket_LR',
  'LineHaul_Manifests',
  'Logistics_Invoices_CN_DN',
  'Godown_POD_Scans',
  'Logistics_Ledgers',
];

const LOGISTICS_FOLDER_SET = new Set<string>(LOGISTICS_DRIVE_FOLDERS);

export function isLogisticsDriveFolder(folder: AnyDriveFolderName): folder is LogisticsDriveFolderName {
  return LOGISTICS_FOLDER_SET.has(folder);
}

export const PDF_VAULT_DRIVE_FOLDERS: PdfVaultFolder[] = [
  '1. LR_Copy_PDFs',
  '2. Tax_Invoice_PDFs',
  '3. Quotation_PDFs',
  '4. Declaration_PDFs',
  '5. POD_Scans_PDFs',
];

const PDF_VAULT_FOLDER_SET = new Set<string>(PDF_VAULT_DRIVE_FOLDERS);

export function isPdfVaultFolder(folder: AnyDriveFolderName): folder is PdfVaultFolder {
  return PDF_VAULT_FOLDER_SET.has(folder);
}

export const ESSENTIAL_DRIVE_MASTER_FILES = [
  'Master_Backup_DRC.json.gz',
  'Master_Backup_DRC.json',
  'DRC_Company_Parameters.json',
  'DRC_Parties_Master.json',
  'DRC_Consignments_Register.json',
  'DRC_Invoices_Register.json',
  'DRC_LorryHire_POD.json',
  'DRC_Staff_Commission_Ledger.json',
  'DRC_Bank_Receipts_TDS.json',
  'DRC_GST_RETURNS.pdf',
  'DRC_IT_RETURN_AUDIT.pdf',
  'DRC_TRADE_LICENSE_PTAX.pdf',
  'DRC_KYC_VAULT.pdf',
] as const;

export interface DriveFileSummary {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
  folderName?: string;
}

async function compressCompactJsonGzip(payload: unknown): Promise<{
  bytes: Uint8Array;
  compressed: boolean;
  rawBytes: number;
  compressedBytes: number;
}> {
  const compactJson = JSON.stringify(payload);
  const rawBytesArr = new TextEncoder().encode(compactJson);
  const rawBytes = rawBytesArr.byteLength;

  if (typeof CompressionStream !== 'undefined') {
    try {
      const stream = new Blob([rawBytesArr]).stream().pipeThrough(new CompressionStream('gzip'));
      const buf = await new Response(stream).arrayBuffer();
      const gzBytes = new Uint8Array(buf);
      return {
        bytes: gzBytes,
        compressed: true,
        rawBytes,
        compressedBytes: gzBytes.byteLength,
      };
    } catch {
      // Fallback to compact JSON if browser refuses gzip stream
    }
  }
  return {
    bytes: rawBytesArr,
    compressed: false,
    rawBytes,
    compressedBytes: rawBytes,
  };
}

async function decompressGzipOrJsonBuffer(buf: ArrayBuffer): Promise<Record<string, unknown>> {
  const bytes = new Uint8Array(buf);
  const isGzipMagic = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (isGzipMagic && typeof DecompressionStream !== 'undefined') {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const text = await new Response(stream).text();
    return JSON.parse(text) as Record<string, unknown>;
  }
  const text = new TextDecoder().decode(bytes);
  return JSON.parse(text) as Record<string, unknown>;
}

function uint8ArrayToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode(...slice));
  }
  return btoa(parts.join(''));
}

async function driveFetch(url: string, accessToken: string, init?: RequestInit) {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.headers || {}),
    },
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => res.statusText);
    throw new Error(`Google Drive API (${res.status}): ${errText}`);
  }
  return res;
}

async function findOrCreateFolder(
  name: string,
  accessToken: string,
  parentId?: string
): Promise<string> {
  const escaped = name.replace(/'/g, "\\'");
  const qParts = [
    `name = '${escaped}'`,
    `mimeType = 'application/vnd.google-apps.folder'`,
    `trashed = false`,
  ];
  if (parentId) {
    qParts.push(`'${parentId}' in parents`);
  }
  const q = encodeURIComponent(qParts.join(' and '));
  const searchRes = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&spaces=drive`,
    accessToken
  );
  const searchJson = (await searchRes.json()) as { files?: Array<{ id: string; name: string }> };
  if (searchJson.files && searchJson.files.length > 0) {
    return searchJson.files[0].id;
  }

  const metadata: Record<string, unknown> = {
    name,
    mimeType: 'application/vnd.google-apps.folder',
  };
  if (parentId) {
    metadata.parents = [parentId];
  }

  const createRes = await driveFetch('https://www.googleapis.com/drive/v3/files?fields=id', accessToken, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(metadata),
  });
  const created = (await createRes.json()) as { id: string };
  return created.id;
}

export async function ensureDriveBackupHierarchy(
  accessToken: string
): Promise<{ rootId: string; folders: Record<DriveFolderName, string> }> {
  const rootId = await findOrCreateFolder(ROOT_FOLDER_NAME, accessToken);
  const folders = {} as Record<DriveFolderName, string>;
  for (const folderName of FOLDER_LIST) {
    folders[folderName] = await findOrCreateFolder(folderName, accessToken, rootId);
  }
  return { rootId, folders };
}

async function findFileInFolder(
  fileName: string,
  folderId: string,
  accessToken: string
): Promise<string | null> {
  const escaped = fileName.replace(/'/g, "\\'");
  const q = encodeURIComponent(
    `name = '${escaped}' and '${folderId}' in parents and trashed = false`
  );
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)`,
    accessToken
  );
  const json = (await res.json()) as { files?: Array<{ id: string }> };
  return json.files && json.files.length > 0 ? json.files[0].id : null;
}

export async function uploadBlobToDriveFolder(params: {
  accessToken: string;
  folderName: DriveFolderName;
  fileName: string;
  blob: Blob;
  mimeType: string;
  overwriteIfExists?: boolean;
  connectedEmail?: string | null;
}): Promise<{ id: string; name: string; webViewLink?: string }> {
  const { accessToken, folderName, fileName, blob, mimeType, overwriteIfExists = true, connectedEmail } = params;
  assertAuthorizedBackupAccount(connectedEmail);
  assertSafeDriveFileName(fileName);
  const { folders } = await ensureDriveBackupHierarchy(accessToken);
  const folderId = folders[folderName];

  const existingId = overwriteIfExists
    ? await findFileInFolder(fileName, folderId, accessToken)
    : null;

  const boundary = 'drc_multipart_boundary_' + Date.now();
  const metadata = existingId
    ? { name: fileName, mimeType }
    : { name: fileName, mimeType, parents: [folderId] };

  const arrayBuffer = await blob.arrayBuffer();
  const base64Body = uint8ArrayToBase64(new Uint8Array(arrayBuffer));

  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    `${base64Body}\r\n` +
    `--${boundary}--`;

  const url = existingId
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart&fields=id,name,webViewLink`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink`;

  const res = await driveFetch(url, accessToken, {
    method: existingId ? 'PATCH' : 'POST',
    headers: {
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body: multipartBody,
  });

  return (await res.json()) as { id: string; name: string; webViewLink?: string };
}

export async function uploadMasterBackupToDrive(
  accessToken: string,
  backupPayload: unknown,
  connectedEmail?: string | null
): Promise<{
  id: string;
  name: string;
  webViewLink?: string;
  rawBytes: number;
  compressedBytes: number;
  compressed: boolean;
  sha256: string;
  recordCount: number;
}> {
  assertAuthorizedBackupAccount(connectedEmail);
  const { rootId } = await ensureDriveBackupHierarchy(accessToken);
  const rawObj =
    backupPayload && typeof backupPayload === 'object'
      ? (backupPayload as Record<string, unknown>)
      : { data: backupPayload };
  const { sanitized: payloadObj } = sanitizeAndValidateBackupPayload(rawObj, {
    requireNonEmpty: true,
    label: 'Master Backup',
  });
  const sealed = await sealBackupPayloadWithSha256(
    payloadObj,
    connectedEmail || MASTER_ADMIN_EMAIL
  );
  const pack = await compressCompactJsonGzip(sealed.sealedPayload);
  const fileName = pack.compressed ? 'Master_Backup_DRC.json.gz' : 'Master_Backup_DRC.json';
  const mimeType = pack.compressed ? 'application/gzip' : 'application/json';
  const existingId = await findFileInFolder(fileName, rootId, accessToken);

  const boundary = 'drc_master_backup_' + Date.now();
  const metadata = existingId
    ? { name: fileName, mimeType }
    : { name: fileName, mimeType, parents: [rootId] };

  const base64Body = uint8ArrayToBase64(pack.bytes);
  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    `${base64Body}\r\n` +
    `--${boundary}--`;

  const url = existingId
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart&fields=id,name,webViewLink`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink`;

  const res = await driveFetch(url, accessToken, {
    method: existingId ? 'PATCH' : 'POST',
    headers: {
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body: multipartBody,
  });

  const uploaded = (await res.json()) as { id: string; name: string; webViewLink?: string };
  return {
    ...uploaded,
    rawBytes: pack.rawBytes,
    compressedBytes: pack.compressedBytes,
    compressed: pack.compressed,
    sha256: sealed.sha256,
    recordCount: sealed.recordCount,
  };
}

export async function listDriveBackupFiles(accessToken: string): Promise<DriveFileSummary[]> {
  const { rootId, folders } = await ensureDriveBackupHierarchy(accessToken);
  const allFiles: DriveFileSummary[] = [];

  const folderEntries: Array<[string, string]> = [
    ['Master Root', rootId],
    ...Object.entries(folders),
  ];

  // Also include PART 3 structured folders + FY subfolders (newest-first) + App Installer Vault
  for (const sFolder of STRUCTURED_DRIVE_FOLDERS) {
    try {
      const fId = await findOrCreateFolder(sFolder, accessToken, rootId);
      folderEntries.push([sFolder, fId]);
      if (sFolder === 'Data_Files') {
        const subQ = encodeURIComponent(
          `'${fId}' in parents and trashed = false and mimeType = 'application/vnd.google-apps.folder'`
        );
        const subRes = await driveFetch(
          `https://www.googleapis.com/drive/v3/files?q=${subQ}&fields=files(id,name)&pageSize=50`,
          accessToken
        );
        const subJson = (await subRes.json()) as { files?: Array<{ id: string; name: string }> };
        const sortedSubs = [...(subJson.files || [])].sort((a, b) => {
          const order = sortShortFyCodesNewestFirst([a.name, b.name]);
          return order.indexOf(a.name) - order.indexOf(b.name);
        });
        for (const sf of sortedSubs) {
          folderEntries.push([`Data_Files/${sf.name}`, sf.id]);
        }
      }
    } catch {
      // Ignore individual structured folder check
    }
  }

  try {
    const installerId = await findOrCreateFolder(INSTALLER_VAULT_FOLDER, accessToken, rootId);
    folderEntries.push([INSTALLER_VAULT_FOLDER, installerId]);
    for (const appDir of ['DRC_Windows_App', 'DRC_Android_App']) {
      const subId = await findOrCreateFolder(appDir, accessToken, installerId);
      folderEntries.push([`${INSTALLER_VAULT_FOLDER}/${appDir}`, subId]);
    }
  } catch {
    // Ignore optional installer vault scan error
  }

  for (const [label, folderId] of folderEntries) {
    const q = encodeURIComponent(`'${folderId}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`);
    const res = await driveFetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,mimeType,size,modifiedTime,webViewLink)&orderBy=modifiedTime desc&pageSize=30`,
      accessToken
    );
    const json = (await res.json()) as { files?: DriveFileSummary[] };
    for (const f of json.files || []) {
      allFiles.push({ ...f, folderName: label });
    }
  }

  return allFiles;
}

export async function downloadMasterBackupFromDrive(
  accessToken: string,
  connectedEmail?: string | null
): Promise<Record<string, unknown> | null> {
  assertAuthorizedBackupAccount(connectedEmail);
  const { rootId } = await ensureDriveBackupHierarchy(accessToken);
  const gzId = await findFileInFolder('Master_Backup_DRC.json.gz', rootId, accessToken);
  const legacyId = gzId || (await findFileInFolder('Master_Backup_DRC.json', rootId, accessToken));
  if (!legacyId) return null;

  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${legacyId}?alt=media`,
    accessToken
  );
  const buf = await res.arrayBuffer();
  const parsed = await decompressGzipOrJsonBuffer(buf);
  const check = await verifyBackupPayloadSha256(parsed);
  if (check.hasSeal && !check.valid) {
    throw new Error(check.reason || 'Master Drive backup SHA-256 checksum verification failed.');
  }
  return parsed;
}

export async function uploadBankStatementMirrorToDrive(params: {
  accessToken: string;
  financialYear: string;
  fileName: string;
  fileContent: Blob;
  mimeType: string;
  connectedEmail?: string | null;
}): Promise<{ id: string; name: string; webViewLink?: string }> {
  assertAuthorizedBackupAccount(params.connectedEmail);
  assertSafeDriveFileName(params.fileName);
  const { folders } = await ensureDriveBackupHierarchy(params.accessToken);
  const bankRootId = folders.Bank_Statements;
  const cleanFyFolder = `Bank_Statements_${params.financialYear.replace(/[^a-zA-Z0-9]+/g, '_')}`;
  const fyFolderId = await findOrCreateFolder(cleanFyFolder, params.accessToken, bankRootId);

  const existingId = await findFileInFolder(params.fileName, fyFolderId, params.accessToken);
  const boundary = 'drc_bank_stmt_' + Date.now();
  const metadata = existingId
    ? { name: params.fileName, mimeType: params.mimeType }
    : { name: params.fileName, mimeType: params.mimeType, parents: [fyFolderId] };

  const arrayBuffer = await params.fileContent.arrayBuffer();
  const base64Body = uint8ArrayToBase64(new Uint8Array(arrayBuffer));

  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${params.mimeType}\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    `${base64Body}\r\n` +
    `--${boundary}--`;

  const url = existingId
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart&fields=id,name,webViewLink`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink`;

  const res = await driveFetch(url, params.accessToken, {
    method: existingId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: multipartBody,
  });

  return (await res.json()) as { id: string; name: string; webViewLink?: string };
}

export async function runDailyDrive8FileCleanup(accessToken: string): Promise<{
  keptCount: number;
  trashedCount: number;
}> {
  const { rootId, folders } = await ensureDriveBackupHierarchy(accessToken);
  const q = encodeURIComponent(
    `'${rootId}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`
  );
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=100`,
    accessToken
  );
  const json = (await res.json()) as { files?: Array<{ id: string; name: string }> };
  const files = json.files || [];

  const essentialSet = new Set<string>(ESSENTIAL_DRIVE_MASTER_FILES);
  const seenEssentials = new Set<string>();
  const seenSnapshots = new Set<string>();
  const toKeep: Array<{ id: string; name: string }> = [];
  const toTrash: Array<{ id: string; name: string }> = [];

  for (const f of files) {
    const isDailySnapshot = /^DRC_VAULT_SNAPSHOT_\d{4}-\d{2}-\d{2}\.json$/i.test(f.name);
    if (isDailySnapshot && !seenSnapshots.has(f.name) && seenSnapshots.size < 30) {
      seenSnapshots.add(f.name);
      toKeep.push(f);
    } else if (essentialSet.has(f.name) && !seenEssentials.has(f.name)) {
      seenEssentials.add(f.name);
      toKeep.push(f);
    } else if (/tmp|temp|scratch|copy|duplicate|scrap/i.test(f.name) || toKeep.length >= 38) {
      toTrash.push(f);
    } else {
      toKeep.push(f);
    }
  }

  // Also scan all 7 subfolders for temp/scratch/copy/scrap junk so 15GB lasts 50+ years
  for (const folderId of Object.values(folders)) {
    try {
      const subQ = encodeURIComponent(
        `'${folderId}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`
      );
      const subRes = await driveFetch(
        `https://www.googleapis.com/drive/v3/files?q=${subQ}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=100`,
        accessToken
      );
      const subJson = (await subRes.json()) as { files?: Array<{ id: string; name: string }> };
      const seenSubNames = new Set<string>();
      for (const sf of subJson.files || []) {
        if (/tmp|temp|scratch|copy|duplicate|scrap/i.test(sf.name) || seenSubNames.has(sf.name)) {
          toTrash.push(sf);
        } else {
          seenSubNames.add(sf.name);
          toKeep.push(sf);
        }
      }
    } catch {
      // Ignore individual subfolder scan errors
    }
  }

  for (const stale of toTrash) {
    try {
      await driveFetch(`https://www.googleapis.com/drive/v3/files/${stale.id}`, accessToken, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trashed: true }),
      });
    } catch {
      // Ignore individual cleanup failures
    }
  }

  return { keptCount: toKeep.length, trashedCount: toTrash.length };
}

// ============================================================================
// ISOLATED LOGISTICS DIVISION GOOGLE DRIVE BACKUP (DOLPHIN_LOGISTICS_DIVISION_BACKUP)
// ============================================================================

export async function ensureLogisticsDriveHierarchy(
  accessToken: string
): Promise<{ rootId: string; folders: Record<LogisticsDriveFolderName, string> }> {
  const rootId = await findOrCreateFolder(LOGISTICS_ROOT_FOLDER_NAME, accessToken);
  const folders = {} as Record<LogisticsDriveFolderName, string>;
  for (const folderName of LOGISTICS_DRIVE_FOLDERS) {
    folders[folderName] = await findOrCreateFolder(folderName, accessToken, rootId);
  }
  return { rootId, folders };
}

export async function uploadLogisticsBlobToDriveFolder(params: {
  accessToken: string;
  folderName: LogisticsDriveFolderName;
  fileName: string;
  blob: Blob;
  mimeType: string;
  overwriteIfExists?: boolean;
  connectedEmail?: string | null;
}): Promise<{ id: string; name: string; webViewLink?: string }> {
  const { accessToken, folderName, fileName, blob, mimeType, overwriteIfExists = true, connectedEmail } = params;
  assertAuthorizedBackupAccount(connectedEmail);
  assertSafeDriveFileName(fileName);
  const { folders } = await ensureLogisticsDriveHierarchy(accessToken);
  const folderId = folders[folderName];

  const existingId = overwriteIfExists
    ? await findFileInFolder(fileName, folderId, accessToken)
    : null;

  const boundary = 'drc_logi_multipart_' + Date.now();
  const metadata = existingId
    ? { name: fileName, mimeType }
    : { name: fileName, mimeType, parents: [folderId] };

  const arrayBuffer = await blob.arrayBuffer();
  const base64Body = uint8ArrayToBase64(new Uint8Array(arrayBuffer));

  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    `${base64Body}\r\n` +
    `--${boundary}--`;

  const url = existingId
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart&fields=id,name,webViewLink`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink`;

  const res = await driveFetch(url, accessToken, {
    method: existingId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: multipartBody,
  });

  return (await res.json()) as { id: string; name: string; webViewLink?: string };
}

export async function uploadLogisticsMasterBackupToDrive(
  accessToken: string,
  backupPayload: unknown,
  connectedEmail?: string | null
): Promise<{
  id: string;
  name: string;
  webViewLink?: string;
  rawBytes: number;
  compressedBytes: number;
  compressed: boolean;
  sha256: string;
}> {
  assertAuthorizedBackupAccount(connectedEmail);
  const { rootId } = await ensureLogisticsDriveHierarchy(accessToken);
  const payloadObj =
    backupPayload && typeof backupPayload === 'object'
      ? (backupPayload as Record<string, unknown>)
      : { data: backupPayload };
  const sealed = await sealBackupPayloadWithSha256(
    payloadObj,
    connectedEmail || MASTER_ADMIN_EMAIL
  );
  const pack = await compressCompactJsonGzip(sealed.sealedPayload);
  const fileName = pack.compressed ? 'Master_Backup_Logistics.json.gz' : 'Master_Backup_Logistics.json';
  const mimeType = pack.compressed ? 'application/gzip' : 'application/json';
  const existingId = await findFileInFolder(fileName, rootId, accessToken);

  const boundary = 'drc_logi_backup_' + Date.now();
  const metadata = existingId
    ? { name: fileName, mimeType }
    : { name: fileName, mimeType, parents: [rootId] };

  const base64Body = uint8ArrayToBase64(pack.bytes);
  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    `${base64Body}\r\n` +
    `--${boundary}--`;

  const url = existingId
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart&fields=id,name,webViewLink`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink`;

  const res = await driveFetch(url, accessToken, {
    method: existingId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: multipartBody,
  });

  const uploaded = (await res.json()) as { id: string; name: string; webViewLink?: string };
  return {
    ...uploaded,
    rawBytes: pack.rawBytes,
    compressedBytes: pack.compressedBytes,
    compressed: pack.compressed,
    sha256: sealed.sha256,
  };
}

export async function downloadLogisticsMasterBackupFromDrive(
  accessToken: string,
  connectedEmail?: string | null
): Promise<Record<string, unknown> | null> {
  assertAuthorizedBackupAccount(connectedEmail);
  const { rootId } = await ensureLogisticsDriveHierarchy(accessToken);
  const gzId = await findFileInFolder('Master_Backup_Logistics.json.gz', rootId, accessToken);
  const legacyId = gzId || (await findFileInFolder('Master_Backup_Logistics.json', rootId, accessToken));
  if (!legacyId) return null;

  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${legacyId}?alt=media`,
    accessToken
  );
  const buf = await res.arrayBuffer();
  const parsed = await decompressGzipOrJsonBuffer(buf);
  const check = await verifyBackupPayloadSha256(parsed);
  if (check.hasSeal && !check.valid) {
    throw new Error(check.reason || 'Logistics Drive backup SHA-256 verification failed.');
  }
  return parsed;
}

export async function listLogisticsDriveBackupFiles(accessToken: string): Promise<DriveFileSummary[]> {
  const { rootId, folders } = await ensureLogisticsDriveHierarchy(accessToken);
  const allFiles: DriveFileSummary[] = [];

  const folderEntries: Array<[string, string]> = [
    ['Logistics Backup Root', rootId],
    ...Object.entries(folders),
  ];

  for (const [label, folderId] of folderEntries) {
    const q = encodeURIComponent(
      `'${folderId}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`
    );
    const res = await driveFetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,mimeType,size,modifiedTime,webViewLink)&orderBy=modifiedTime desc&pageSize=25`,
      accessToken
    );
    const json = (await res.json()) as { files?: DriveFileSummary[] };
    for (const f of json.files || []) {
      allFiles.push({ ...f, folderName: label });
    }
  }

  return allFiles;
}

// ============================================================================
// ISOLATED APP-ONLY SANDBOX GOOGLE DRIVE BACKUP (5 CLEARLY NAMED JSON FILES)
// + INACTIVE DRC_APP_INSTALLER_VAULT FOLDER
// Uses strictly app-only `drive.file` OAuth scope (zero access to device photos/personal files)
// ============================================================================

export const INSTALLER_VAULT_FOLDER = 'DRC_APP_INSTALLER_VAULT';

export function formatDriveYearCode(fy: string): string {
  const clean = String(fy || 'FY 2026-27')
    .trim()
    .replace(/^FY\s*/i, '')
    .replace(/[^a-zA-Z0-9_-]/g, '-');
  return clean || '2026-27';
}

export interface IsolatedDriveFileNames {
  yearCode: string;
  ftl: string;
  logistics: string;
  ptl: string;
  courier: string;
  mastersVault: string;
  all: string[];
}

export function getIsolatedDriveFileNames(fy: string): IsolatedDriveFileNames {
  const yearCode = formatDriveYearCode(fy);
  const ftl = `DRC_FTL_BUSINESS_${yearCode}.json`;
  const logistics = `DRC_LOGISTICS_BUSINESS_${yearCode}.json`;
  const ptl = `DRC_PTL_BUSINESS_${yearCode}.json`;
  const courier = `DRC_COURIER_PARCEL_${yearCode}.json`;
  const mastersVault = 'DRC_MASTERS_AND_KYC_VAULT.json';
  return {
    yearCode,
    ftl,
    logistics,
    ptl,
    courier,
    mastersVault,
    all: [ftl, logistics, ptl, courier, mastersVault],
  };
}

export async function ensureInstallerVaultFolder(accessToken: string): Promise<string> {
  const rootId = await findOrCreateFolder(ROOT_FOLDER_NAME, accessToken);
  return findOrCreateFolder(INSTALLER_VAULT_FOLDER, accessToken, rootId);
}

async function uploadPlainJsonFileToFolder(
  accessToken: string,
  folderId: string,
  fileName: string,
  payload: unknown
): Promise<{ id: string; name: string; webViewLink?: string }> {
  assertSafeDriveFileName(fileName);
  const mimeType = 'application/json';
  const jsonText = JSON.stringify(payload, null, 2);
  const bytes = new TextEncoder().encode(jsonText);
  const existingId = await findFileInFolder(fileName, folderId, accessToken);
  const boundary = 'drc_iso_json_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const metadata = existingId
    ? { name: fileName, mimeType }
    : { name: fileName, mimeType, parents: [folderId] };

  const base64Body = uint8ArrayToBase64(bytes);
  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    `${base64Body}\r\n` +
    `--${boundary}--`;

  const url = existingId
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart&fields=id,name,webViewLink`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink`;

  const res = await driveFetch(url, accessToken, {
    method: existingId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: multipartBody,
  });

  return (await res.json()) as { id: string; name: string; webViewLink?: string };
}

export async function uploadIsolatedBusinessBackupsToDrive(params: {
  accessToken: string;
  activeFy: string;
  ftlPayload: Record<string, unknown>;
  logisticsPayload: Record<string, unknown>;
  ptlPayload: Record<string, unknown>;
  courierPayload: Record<string, unknown>;
  mastersVaultPayload: Record<string, unknown>;
  connectedEmail?: string | null;
}): Promise<{
  names: IsolatedDriveFileNames;
  uploadedFiles: Array<{ id: string; name: string; sha256: string }>;
  installerVaultFolderId: string;
}> {
  assertAuthorizedBackupAccount(params.connectedEmail);
  const { rootId } = await ensureDriveBackupHierarchy(params.accessToken);
  const installerVaultFolderId = await findOrCreateFolder(
    INSTALLER_VAULT_FOLDER,
    params.accessToken,
    rootId
  );
  const names = getIsolatedDriveFileNames(params.activeFy);

  const pairs: Array<[string, Record<string, unknown>]> = [
    [names.ftl, params.ftlPayload],
    [names.logistics, params.logisticsPayload],
    [names.ptl, params.ptlPayload],
    [names.courier, params.courierPayload],
    [names.mastersVault, params.mastersVaultPayload],
  ];

  const uploadedFiles: Array<{ id: string; name: string; sha256: string }> = [];
  for (const [fileName, payload] of pairs) {
    const sealed = await sealBackupPayloadWithSha256(
      {
        ...payload,
        backupSchema: 'DRC_ISOLATED_V1',
        sandboxScope: 'drive.file',
        exportedAt: new Date().toISOString(),
      },
      params.connectedEmail || MASTER_ADMIN_EMAIL
    );
    const res = await uploadPlainJsonFileToFolder(
      params.accessToken,
      rootId,
      fileName,
      sealed.sealedPayload
    );
    uploadedFiles.push({ id: res.id, name: res.name, sha256: sealed.sha256 });
  }

  return { names, uploadedFiles, installerVaultFolderId };
}

export async function downloadIsolatedBusinessFileFromDrive(
  accessToken: string,
  fileName: string,
  connectedEmail?: string | null
): Promise<Record<string, unknown> | null> {
  assertAuthorizedBackupAccount(connectedEmail);
  assertSafeDriveFileName(fileName);
  const { rootId } = await ensureDriveBackupHierarchy(accessToken);
  const fileId = await findFileInFolder(fileName, rootId, accessToken);
  if (!fileId) return null;

  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
    accessToken
  );
  const buf = await res.arrayBuffer();
  const parsed = await decompressGzipOrJsonBuffer(buf);
  const check = await verifyBackupPayloadSha256(parsed);
  if (check.hasSeal && !check.valid) {
    throw new Error(check.reason || `Integrity verification failed for ${fileName}.`);
  }
  return parsed;
}

export async function uploadNamedPdfToDrive(params: {
  accessToken: string;
  folderName: 'Reports_Ledgers' | 'Declarations';
  fileName: string;
  blob: Blob;
  connectedEmail?: string | null;
}): Promise<{ id: string; name: string; webViewLink?: string }> {
  return uploadBlobToDriveFolder({
    accessToken: params.accessToken,
    folderName: params.folderName,
    fileName: params.fileName,
    blob: params.blob,
    mimeType: params.blob.type || 'application/pdf',
    overwriteIfExists: true,
    connectedEmail: params.connectedEmail,
  });
}

// ============================================================================
// GOOGLE DRIVE HIDDEN SANDBOX (appDataFolder) & APP BLUEPRINT PDF UPLOAD
// ============================================================================

async function findFileInAppDataFolder(
  fileName: string,
  accessToken: string
): Promise<string | null> {
  const escaped = fileName.replace(/'/g, "\\'");
  const q = encodeURIComponent(`name = '${escaped}' and trashed = false`);
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&q=${q}&fields=files(id,name)`,
    accessToken
  );
  const json = (await res.json()) as { files?: Array<{ id: string }> };
  return json.files && json.files.length > 0 ? json.files[0].id : null;
}

export async function uploadBlobToAppDataFolder(params: {
  accessToken: string;
  fileName: string;
  blob: Blob;
  mimeType: string;
}): Promise<{ id: string; name: string }> {
  const { accessToken, fileName, blob, mimeType } = params;
  assertSafeDriveFileName(fileName);
  const existingId = await findFileInAppDataFolder(fileName, accessToken);
  const boundary = 'drc_appdata_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const metadata = existingId
    ? { name: fileName, mimeType }
    : { name: fileName, mimeType, parents: ['appDataFolder'] };

  const arrayBuffer = await blob.arrayBuffer();
  const base64Body = uint8ArrayToBase64(new Uint8Array(arrayBuffer));

  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    `${base64Body}\r\n` +
    `--${boundary}--`;

  const url = existingId
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart&fields=id,name`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name`;

  const res = await driveFetch(url, accessToken, {
    method: existingId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: multipartBody,
  });
  return (await res.json()) as { id: string; name: string };
}

export async function listAppDataBackupFiles(accessToken: string): Promise<DriveFileSummary[]> {
  try {
    const res = await driveFetch(
      `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&fields=files(id,name,mimeType,size,modifiedTime)&orderBy=modifiedTime desc&pageSize=30`,
      accessToken
    );
    const json = (await res.json()) as { files?: DriveFileSummary[] };
    return (json.files || []).map((f) => ({
      ...f,
      folderName: 'appDataFolder (Hidden Sandbox)',
    }));
  } catch {
    return [];
  }
}

export async function uploadAppDataJsonSnapshot(params: {
  accessToken: string;
  fileName: string;
  payload: unknown;
  connectedEmail?: string | null;
}): Promise<{ id: string; name: string }> {
  assertAuthorizedBackupAccount(params.connectedEmail);
  assertSafeDriveFileName(params.fileName);
  const jsonText = JSON.stringify(params.payload);
  const blob = new Blob([jsonText], { type: 'application/json' });
  return uploadBlobToAppDataFolder({
    accessToken: params.accessToken,
    fileName: params.fileName,
    blob,
    mimeType: 'application/json',
  });
}

export async function uploadBlueprintPdfToDrive(
  accessToken: string,
  blob: Blob
): Promise<{
  visibleFile: { id: string; name: string; webViewLink?: string };
  appDataFileId?: string;
}> {
  const fileName = 'DRC_APP_FORMAT_BLUEPRINT.pdf';
  const visibleFile = await uploadNamedPdfToDrive({
    accessToken,
    folderName: 'Reports_Ledgers',
    fileName,
    blob,
  });
  let appDataFileId: string | undefined;
  try {
    const hiddenRes = await uploadBlobToAppDataFolder({
      accessToken,
      fileName,
      blob,
      mimeType: 'application/pdf',
    });
    appDataFileId = hiddenRes.id;
  } catch {
    // Non-fatal if user granted drive.file prior to re-consenting drive.appdata
  }
  return { visibleFile, appDataFileId };
}

// ============================================================================
// PART B: DAILY VAULT SNAPSHOT (DRC_VAULT_SNAPSHOT_YYYY-MM-DD.json) + 3-SEC SYNC
// ============================================================================

let sessionRemoteDriveBundle: Record<string, unknown> | null = null;
let sessionRemoteDriveFetched = false;

export function resetDriveSyncSessionCache(): void {
  sessionRemoteDriveBundle = null;
  sessionRemoteDriveFetched = false;
}

export async function uploadDailyVaultSnapshotToDrive(params: {
  accessToken: string;
  payload: Record<string, unknown>;
  connectedEmail?: string | null;
  dateStr?: string;
}): Promise<{
  id: string;
  name: string;
  webViewLink?: string;
  sha256: string;
  recordCount: number;
  bytes: number;
}> {
  assertAuthorizedBackupAccount(params.connectedEmail);
  const fileName = getDailySnapshotFileName(params.dateStr);
  assertSafeDriveFileName(fileName);
  const { sanitized: safePayload } = sanitizeAndValidateBackupPayload(params.payload, {
    requireNonEmpty: true,
    label: fileName,
  });
  const { rootId } = await ensureDriveBackupHierarchy(params.accessToken);
  const sealed = await sealBackupPayloadWithSha256(
    {
      ...safePayload,
      snapshotType: 'DAILY_VAULT_SNAPSHOT',
      snapshotFile: fileName,
      exportedAt: new Date().toISOString(),
    },
    params.connectedEmail || MASTER_ADMIN_EMAIL
  );
  const uploaded = await uploadPlainJsonFileToFolder(
    params.accessToken,
    rootId,
    fileName,
    sealed.sealedPayload
  );
  const approxBytes = new TextEncoder().encode(JSON.stringify(sealed.sealedPayload)).byteLength;

  try {
    await uploadAppDataJsonSnapshot({
      accessToken: params.accessToken,
      fileName: 'DRC_VAULT_LATEST_SEAL.json',
      payload: {
        snapshotFile: fileName,
        integrity: sealed.integrity,
        authorizedEmail: MASTER_ADMIN_EMAIL,
      },
      connectedEmail: params.connectedEmail,
    });
  } catch {
    // Hidden appData mirror is optional if consent predates appdata scope
  }

  return {
    id: uploaded.id,
    name: uploaded.name || fileName,
    webViewLink: uploaded.webViewLink,
    sha256: sealed.sha256,
    recordCount: sealed.recordCount,
    bytes: approxBytes,
  };
}

export async function downloadDailyVaultSnapshotFromDrive(params: {
  accessToken: string;
  fileName?: string;
  connectedEmail?: string | null;
}): Promise<{ fileName: string; payload: Record<string, unknown> } | null> {
  assertAuthorizedBackupAccount(params.connectedEmail);
  const { rootId } = await ensureDriveBackupHierarchy(params.accessToken);
  let targetFileName = params.fileName || getDailySnapshotFileName();
  assertSafeDriveFileName(targetFileName);

  let fileId = await findFileInFolder(targetFileName, rootId, params.accessToken);
  if (!fileId && !params.fileName) {
    // Fallback to latest available DRC_VAULT_SNAPSHOT_*.json file in root folder
    const q = encodeURIComponent(
      `'${rootId}' in parents and name contains 'DRC_VAULT_SNAPSHOT_' and trashed = false`
    );
    const searchRes = await driveFetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=10`,
      params.accessToken
    );
    const searchJson = (await searchRes.json()) as {
      files?: Array<{ id: string; name: string }>;
    };
    const match = (searchJson.files || []).find((f) =>
      /^DRC_VAULT_SNAPSHOT_\d{4}-\d{2}-\d{2}\.json$/i.test(f.name)
    );
    if (match) {
      fileId = match.id;
      targetFileName = match.name;
    }
  }
  if (!fileId) return null;

  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
    params.accessToken
  );
  const buf = await res.arrayBuffer();
  const parsed = await decompressGzipOrJsonBuffer(buf);
  const check = await verifyBackupPayloadSha256(parsed);
  if (check.hasSeal && !check.valid) {
    throw new Error(check.reason || `SHA-256 verification failed for ${targetFileName}.`);
  }
  return { fileName: targetFileName, payload: parsed };
}

export async function syncAutoBackupBundleToDrive(params: {
  accessToken: string;
  connectedEmail?: string | null;
  localBundle: Record<string, unknown>;
  includeDailySnapshot?: boolean;
  forceRemotePull?: boolean;
}): Promise<{
  masterFileName: string;
  snapshotFileName?: string;
  sha256: string;
  recordCount: number;
  compressedBytes: number;
  mergedWithRemote: boolean;
  syncedAt: string;
}> {
  assertAuthorizedBackupAccount(params.connectedEmail);

  let mergedWithRemote = false;
  if (!sessionRemoteDriveFetched || params.forceRemotePull) {
    try {
      const existingRemote = await downloadMasterBackupFromDrive(
        params.accessToken,
        params.connectedEmail
      );
      sessionRemoteDriveBundle = existingRemote;
      sessionRemoteDriveFetched = true;
      if (existingRemote) mergedWithRemote = true;
    } catch {
      sessionRemoteDriveFetched = true;
    }
  } else if (sessionRemoteDriveBundle) {
    mergedWithRemote = true;
  }

  const { sanitized: safeLocalBundle } = sanitizeAndValidateBackupPayload(params.localBundle, {
    requireNonEmpty: false,
    label: 'Auto-Sync Local Bundle',
  });
  const unionMerged = unionMergeBackupBundles(safeLocalBundle, sessionRemoteDriveBundle);
  const { sanitized: verifiedMerged, recordCount: mergedCount } = sanitizeAndValidateBackupPayload(
    unionMerged,
    {
      requireNonEmpty: true,
      label: 'Auto-Sync Union Bundle',
    }
  );
  if (sessionRemoteDriveBundle) {
    const remoteCount = countBackupRecords(sessionRemoteDriveBundle);
    if (remoteCount > 0 && mergedCount < Math.floor(remoteCount * 0.5)) {
      throw new Error(
        `Drive Auto-Sync Guard: Blocked suspicious snapshot shrink (${mergedCount} < 50% of remote ${remoteCount}).`
      );
    }
  }
  const masterUpload = await uploadMasterBackupToDrive(
    params.accessToken,
    verifiedMerged,
    params.connectedEmail
  );
  sessionRemoteDriveBundle = verifiedMerged;

  let snapshotFileName: string | undefined;
  if (params.includeDailySnapshot !== false) {
    const snap = await uploadDailyVaultSnapshotToDrive({
      accessToken: params.accessToken,
      payload: unionMerged,
      connectedEmail: params.connectedEmail,
    });
    snapshotFileName = snap.name;
  }

  return {
    masterFileName: masterUpload.name,
    snapshotFileName,
    sha256: masterUpload.sha256,
    recordCount: masterUpload.recordCount,
    compressedBytes: masterUpload.compressedBytes,
    mergedWithRemote,
    syncedAt: new Date().toISOString(),
  };
}

export async function uploadPdfToDivisionVaultFolder(params: {
  accessToken: string;
  division: BusinessMode;
  folderName: PdfVaultFolder;
  fileName: string;
  blob: Blob;
  overwriteIfExists?: boolean;
  connectedEmail?: string | null;
}): Promise<{ id: string; name: string; webViewLink?: string }> {
  const {
    accessToken,
    division,
    folderName,
    fileName,
    blob,
    overwriteIfExists = true,
    connectedEmail,
  } = params;
  assertAuthorizedBackupAccount(connectedEmail);
  assertSafeDriveFileName(fileName);

  const rootId = await findOrCreateFolder(ROOT_FOLDER_NAME, accessToken);
  const divisionFolderId = await findOrCreateFolder(`${division}_PDF_VAULT`, accessToken, rootId);
  const targetFolderId = await findOrCreateFolder(folderName, accessToken, divisionFolderId);

  const existingId = overwriteIfExists
    ? await findFileInFolder(fileName, targetFolderId, accessToken)
    : null;

  const boundary = 'drc_vault_pdf_' + Date.now();
  const mimeType = 'application/pdf';
  const metadata = existingId
    ? { name: fileName, mimeType }
    : { name: fileName, mimeType, parents: [targetFolderId] };

  const arrayBuffer = await blob.arrayBuffer();
  const base64Body = uint8ArrayToBase64(new Uint8Array(arrayBuffer));

  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    `${base64Body}\r\n` +
    `--${boundary}--`;

  const url = existingId
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart&fields=id,name,webViewLink`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink`;

  const res = await driveFetch(url, accessToken, {
    method: existingId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: multipartBody,
  });

  return (await res.json()) as { id: string; name: string; webViewLink?: string };
}

// ============================================================================
// YEAR-WISE AUTO-GENERATED DRIVE FOLDERS (FY_YYYY-YY / ROLE / PDF)
// + AUTO-CLEAN SCRATCH COPIES ON SAVE/RECTIFY
// ============================================================================

export type DriveRoleCategory =
  | 'POD'
  | 'BROKER'
  | 'OWNER'
  | 'DRIVER'
  | 'VEHICLES'
  | 'PARTY'
  | 'STAFF'
  | 'LR_Copy'
  | 'Bills_Invoices'
  | 'Quotations'
  | 'Declarations'
  | 'Bank_Statements';

export function getDriveFyFolderName(fy?: string): string {
  const code = formatDriveYearCode(fy || 'FY 2026-27');
  return `FY_${code}`;
}

function sanitizeDriveSubFolder(raw?: string): string {
  return String(raw || '')
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, ' ')
    .slice(0, 64);
}

export async function cleanupScratchFilesInFolder(
  folderId: string,
  accessToken: string,
  preserveFileName?: string
): Promise<number> {
  try {
    const q = encodeURIComponent(
      `'${folderId}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`
    );
    const res = await driveFetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&pageSize=50`,
      accessToken
    );
    const json = (await res.json()) as { files?: Array<{ id: string; name: string }> };
    let cleaned = 0;
    const preserveLower = String(preserveFileName || '').toLowerCase();
    for (const file of json.files || []) {
      const lower = String(file.name || '').toLowerCase();
      if (preserveLower && lower === preserveLower) continue;
      const isScratch =
        /(^|_|-|\s)(scratch|tmp|temp|draft_copy|unlinked_copy)(\.|_|-|\s|$)/i.test(lower) ||
        /^copy of /i.test(lower);
      if (isScratch) {
        await driveFetch(`https://www.googleapis.com/drive/v3/files/${file.id}`, accessToken, {
          method: 'DELETE',
        });
        cleaned += 1;
      }
    }
    return cleaned;
  } catch {
    return 0;
  }
}

export async function uploadRoleOrganizedPdfToDrive(params: {
  accessToken: string;
  fy?: string;
  rootFolderName?: string;
  category: DriveRoleCategory;
  entitySubFolder?: string;
  fileName: string;
  blob: Blob;
  connectedEmail?: string | null;
  cleanScratch?: boolean;
}): Promise<{ id: string; name: string; webViewLink?: string; folderPath: string; cleanedScratchCount: number }> {
  const {
    accessToken,
    fy,
    rootFolderName,
    category,
    entitySubFolder,
    fileName,
    blob,
    connectedEmail,
    cleanScratch = true,
  } = params;
  assertAuthorizedBackupAccount(connectedEmail);
  assertSafeDriveFileName(fileName);

  const rootName = sanitizeDriveSubFolder(rootFolderName) || ROOT_FOLDER_NAME;
  const fyFolderName = getDriveFyFolderName(fy);
  const rootId = await findOrCreateFolder(rootName, accessToken);
  const fyId = await findOrCreateFolder(fyFolderName, accessToken, rootId);
  const catId = await findOrCreateFolder(category, accessToken, fyId);

  const safeSub = sanitizeDriveSubFolder(entitySubFolder);
  const targetFolderId = safeSub ? await findOrCreateFolder(safeSub, accessToken, catId) : catId;

  const folderPath = safeSub
    ? `${rootName}/${fyFolderName}/${category}/${safeSub}`
    : `${rootName}/${fyFolderName}/${category}`;

  const existingId = await findFileInFolder(fileName, targetFolderId, accessToken);
  const boundary = 'drc_fy_pdf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const mimeType = blob.type || 'application/pdf';
  const metadata = existingId
    ? { name: fileName, mimeType }
    : { name: fileName, mimeType, parents: [targetFolderId] };

  const arrayBuffer = await blob.arrayBuffer();
  const base64Body = uint8ArrayToBase64(new Uint8Array(arrayBuffer));
  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    `${base64Body}\r\n` +
    `--${boundary}--`;

  const url = existingId
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart&fields=id,name,webViewLink`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink`;

  const res = await driveFetch(url, accessToken, {
    method: existingId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: multipartBody,
  });
  const uploaded = (await res.json()) as { id: string; name: string; webViewLink?: string };

  const cleanedScratchCount = cleanScratch
    ? await cleanupScratchFilesInFolder(targetFolderId, accessToken, fileName)
    : 0;

  return {
    ...uploaded,
    folderPath,
    cleanedScratchCount,
  };
}

// ============================================================================
// PART 3: STRUCTURED DRIVE FOLDERS (Data_Files/<FY>, Driver, Owner, Broker,
// Vehicle_Numbers), ONE-CLICK OLD/JUNK DATA CLEANER & WINDOWS/ANDROID PACKAGES
// ============================================================================

export const STRUCTURED_DRIVE_FOLDERS = [
  'Data_Files',
  'Driver',
  'Owner',
  'Broker',
  'Vehicle_Numbers',
] as const;

export type StructuredDriveFolderName = (typeof STRUCTURED_DRIVE_FOLDERS)[number];

export function formatShortFyCode(rawFy?: string): string {
  const clean = String(rawFy || '').trim();
  const fullMatch = clean.match(/(?:19|20)(\d{2})\s*[-/]\s*(?:19|20)?(\d{2})/);
  if (fullMatch) {
    return `${fullMatch[1]}-${fullMatch[2]}`;
  }
  const shortMatch = clean.match(/\b(\d{2})\s*[-/]\s*(\d{2})\b/);
  if (shortMatch) {
    return `${shortMatch[1]}-${shortMatch[2]}`;
  }
  return '26-27';
}

function parseShortFyStartYear(code: string): number {
  const m = String(code || '').match(/^(\d{2})-(\d{2})$/);
  if (!m) return 0;
  const yr = Number(m[1]);
  return yr >= 70 ? 1900 + yr : 2000 + yr;
}

export function sortShortFyCodesNewestFirst(codes: string[]): string[] {
  const unique = Array.from(new Set(codes.map((c) => c.trim()).filter(Boolean)));
  return unique.sort((a, b) => {
    const ya = parseShortFyStartYear(a);
    const yb = parseShortFyStartYear(b);
    if (yb !== ya) return yb - ya;
    return b.localeCompare(a);
  });
}

function deriveShortFyFromIsoDate(rawDate?: unknown): string | null {
  const txt = String(rawDate || '').trim();
  if (!txt) return null;
  const iso = txt.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const startYear = month >= 4 ? year : year - 1;
    const yy1 = String(startYear).slice(-2);
    const yy2 = String(startYear + 1).slice(-2);
    return `${yy1}-${yy2}`;
  }
  const dmy = txt.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmy) {
    const year = Number(dmy[3]);
    const month = Number(dmy[2]);
    const startYear = month >= 4 ? year : year - 1;
    const yy1 = String(startYear).slice(-2);
    const yy2 = String(startYear + 1).slice(-2);
    return `${yy1}-${yy2}`;
  }
  return null;
}

function resolveRecordShortFy(rec: Record<string, unknown>, fallbackShortFy: string): string {
  const fyField = rec.financialYear || rec.fy || rec.FY;
  if (typeof fyField === 'string' && fyField.trim()) {
    return formatShortFyCode(fyField);
  }
  const dateDerived =
    deriveShortFyFromIsoDate(rec.lrDate) ||
    deriveShortFyFromIsoDate(rec.cnDate) ||
    deriveShortFyFromIsoDate(rec.invoiceDate) ||
    deriveShortFyFromIsoDate(rec.quotationDate) ||
    deriveShortFyFromIsoDate(rec.challanDate) ||
    deriveShortFyFromIsoDate(rec.hireDate) ||
    deriveShortFyFromIsoDate(rec.txDate) ||
    deriveShortFyFromIsoDate(rec.receiptDate) ||
    deriveShortFyFromIsoDate(rec.docketDate) ||
    deriveShortFyFromIsoDate(rec.manifestDate) ||
    deriveShortFyFromIsoDate(rec.docDate) ||
    deriveShortFyFromIsoDate(rec.voucherDate) ||
    deriveShortFyFromIsoDate(rec.date) ||
    deriveShortFyFromIsoDate(rec.declarationDate);
  return dateDerived || fallbackShortFy;
}

async function uploadTextFileToFolder(params: {
  accessToken: string;
  folderId: string;
  fileName: string;
  content: string;
  mimeType: string;
}): Promise<{ id: string; name: string; webViewLink?: string }> {
  const { accessToken, folderId, fileName, content, mimeType } = params;
  assertSafeDriveFileName(fileName);
  const bytes = new TextEncoder().encode(content);
  const existingId = await findFileInFolder(fileName, folderId, accessToken);
  const boundary = 'drc_txt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const metadata = existingId
    ? { name: fileName, mimeType }
    : { name: fileName, mimeType, parents: [folderId] };

  const base64Body = uint8ArrayToBase64(bytes);
  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    `${base64Body}\r\n` +
    `--${boundary}--`;

  const url = existingId
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart&fields=id,name,webViewLink`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink`;

  const res = await driveFetch(url, accessToken, {
    method: existingId ? 'PATCH' : 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body: multipartBody,
  });

  return (await res.json()) as { id: string; name: string; webViewLink?: string };
}

export interface StructuredDriveSyncResult {
  fyFolders: string[];
  uploadedFiles: Array<{ folder: string; id: string; name: string }>;
  totalMasters: {
    drivers: number;
    owners: number;
    brokers: number;
    vehicles: number;
  };
  syncedAt: string;
}

export async function syncStructuredDriveHierarchyBackup(params: {
  accessToken: string;
  connectedEmail?: string | null;
  bundle: Record<string, unknown>;
  activeFy?: string;
}): Promise<StructuredDriveSyncResult> {
  const { accessToken, connectedEmail, bundle, activeFy = 'FY 2026-27' } = params;
  assertAuthorizedBackupAccount(connectedEmail);

  const rootId = await findOrCreateFolder(ROOT_FOLDER_NAME, accessToken);
  const dataFilesRootId = await findOrCreateFolder('Data_Files', accessToken, rootId);
  const driverFolderId = await findOrCreateFolder('Driver', accessToken, rootId);
  const ownerFolderId = await findOrCreateFolder('Owner', accessToken, rootId);
  const brokerFolderId = await findOrCreateFolder('Broker', accessToken, rootId);
  const vehicleFolderId = await findOrCreateFolder('Vehicle_Numbers', accessToken, rootId);

  const uploadedFiles: Array<{ folder: string; id: string; name: string }> = [];
  const sealOwner = connectedEmail || MASTER_ADMIN_EMAIL;
  const fallbackShortFy = formatShortFyCode(activeFy);

  const parties = Array.isArray(bundle.parties)
    ? (bundle.parties as Array<Record<string, unknown>>)
    : [];
  const drivers = Array.isArray(bundle.drivers)
    ? (bundle.drivers as Array<Record<string, unknown>>)
    : [];
  const vehicles = Array.isArray(bundle.vehicles)
    ? (bundle.vehicles as Array<Record<string, unknown>>)
    : [];

  const owners = parties.filter((p) => String(p.partyType || '') === 'TruckOwner');
  const brokers = parties.filter((p) => String(p.partyType || '') === 'Broker');

  // 1) Driver/
  const driverSeal = await sealBackupPayloadWithSha256(
    {
      schema: 'DRC_STRUCTURED_DRIVER_V1',
      folder: 'Driver',
      count: drivers.length,
      drivers,
      exportedAt: new Date().toISOString(),
    },
    sealOwner
  );
  const drvRes = await uploadPlainJsonFileToFolder(
    accessToken,
    driverFolderId,
    'DRC_Drivers_Master.json',
    driverSeal.sealedPayload
  );
  uploadedFiles.push({ folder: 'Driver', id: drvRes.id, name: drvRes.name });

  // 2) Owner/
  const ownerSeal = await sealBackupPayloadWithSha256(
    {
      schema: 'DRC_STRUCTURED_OWNER_V1',
      folder: 'Owner',
      count: owners.length,
      owners,
      exportedAt: new Date().toISOString(),
    },
    sealOwner
  );
  const ownRes = await uploadPlainJsonFileToFolder(
    accessToken,
    ownerFolderId,
    'DRC_Owners_Master.json',
    ownerSeal.sealedPayload
  );
  uploadedFiles.push({ folder: 'Owner', id: ownRes.id, name: ownRes.name });

  // 3) Broker/
  const brokerSeal = await sealBackupPayloadWithSha256(
    {
      schema: 'DRC_STRUCTURED_BROKER_V1',
      folder: 'Broker',
      count: brokers.length,
      brokers,
      exportedAt: new Date().toISOString(),
    },
    sealOwner
  );
  const brkRes = await uploadPlainJsonFileToFolder(
    accessToken,
    brokerFolderId,
    'DRC_Brokers_Master.json',
    brokerSeal.sealedPayload
  );
  uploadedFiles.push({ folder: 'Broker', id: brkRes.id, name: brkRes.name });

  // 4) Vehicle_Numbers/
  const vehicleSeal = await sealBackupPayloadWithSha256(
    {
      schema: 'DRC_STRUCTURED_VEHICLE_V1',
      folder: 'Vehicle_Numbers',
      count: vehicles.length,
      vehicles,
      exportedAt: new Date().toISOString(),
    },
    sealOwner
  );
  const vehRes = await uploadPlainJsonFileToFolder(
    accessToken,
    vehicleFolderId,
    'DRC_Vehicles_Master.json',
    vehicleSeal.sealedPayload
  );
  uploadedFiles.push({ folder: 'Vehicle_Numbers', id: vehRes.id, name: vehRes.name });

  // 5) Data_Files/<FY sorted newest-first>/ (27-28, 26-27, 25-26, 24-25...)
  const fyCollectionKeys = [
    'consignments',
    'invoices',
    'quotations',
    'lorryHires',
    'transactions',
    'declarations',
    'tripExpenses',
    'bankReceipts',
    'staffCommissions',
    'logisticsDockets',
    'logisticsManifests',
    'logisticsInvoices',
    'logisticsLedgers',
  ] as const;

  const fyBuckets = new Map<string, Record<string, Array<Record<string, unknown>>>>();
  const ensureFyBucket = (shortFy: string) => {
    let bucket = fyBuckets.get(shortFy);
    if (!bucket) {
      bucket = {};
      for (const k of fyCollectionKeys) bucket[k] = [];
      fyBuckets.set(shortFy, bucket);
    }
    return bucket;
  };

  ensureFyBucket(fallbackShortFy);
  const companyObj =
    bundle.company && typeof bundle.company === 'object'
      ? (bundle.company as Record<string, unknown>)
      : null;
  if (companyObj && Array.isArray(companyObj.availableFys)) {
    for (const fyVal of companyObj.availableFys) {
      ensureFyBucket(formatShortFyCode(String(fyVal || '')));
    }
  }

  for (const key of fyCollectionKeys) {
    const arr = Array.isArray(bundle[key])
      ? (bundle[key] as Array<Record<string, unknown>>)
      : [];
    for (const rec of arr) {
      const shortFy = resolveRecordShortFy(rec, fallbackShortFy);
      ensureFyBucket(shortFy)[key].push(rec);
    }
  }

  const sortedFysNewestFirst = sortShortFyCodesNewestFirst(Array.from(fyBuckets.keys()));
  const fyIndexSummaries: Array<{
    shortFy: string;
    counts: Record<string, number>;
    totalRecords: number;
  }> = [];

  for (const shortFy of sortedFysNewestFirst) {
    const bucket = fyBuckets.get(shortFy)!;
    const totalInFy = Object.values(bucket).reduce((sum, list) => sum + list.length, 0);
    // Create current/known FY folders even if 0 records so hierarchy stays predictable,
    // and always upload FY payload cleanly
    const fySubFolderId = await findOrCreateFolder(shortFy, accessToken, dataFilesRootId);
    const fyPayload = {
      schema: 'DRC_STRUCTURED_FY_DATA_V1',
      financialYearCode: shortFy,
      financialYearLabel: `FY 20${shortFy}`,
      sortPriority: 'NEWEST_FIRST',
      parties_count: parties.length,
      ...bucket,
      parties: shortFy === sortedFysNewestFirst[0] ? parties : undefined,
      company: shortFy === sortedFysNewestFirst[0] ? companyObj : undefined,
      exportedAt: new Date().toISOString(),
    };
    const sealedFy = await sealBackupPayloadWithSha256(fyPayload, sealOwner);
    const fyFileName = `DRC_Data_${shortFy}.json`;
    const fyUpload = await uploadPlainJsonFileToFolder(
      accessToken,
      fySubFolderId,
      fyFileName,
      sealedFy.sealedPayload
    );
    uploadedFiles.push({
      folder: `Data_Files/${shortFy}`,
      id: fyUpload.id,
      name: fyUpload.name,
    });
    const counts: Record<string, number> = {};
    for (const k of fyCollectionKeys) counts[k] = bucket[k].length;
    fyIndexSummaries.push({
      shortFy,
      counts,
      totalRecords: totalInFy,
    });
  }

  const mastersVaultPayload = {
    schema: 'DRC_STRUCTURED_MASTERS_VAULT_V1',
    parties,
    company: companyObj,
    staffAccounts: Array.isArray(bundle.staffAccounts) ? bundle.staffAccounts : [],
    logisticsParties: Array.isArray(bundle.logisticsParties) ? bundle.logisticsParties : [],
    logisticsVehicles: Array.isArray(bundle.logisticsVehicles) ? bundle.logisticsVehicles : [],
    logisticsDrivers: Array.isArray(bundle.logisticsDrivers) ? bundle.logisticsDrivers : [],
    counters: Array.isArray(bundle.counters) ? bundle.counters : [],
    exportedAt: new Date().toISOString(),
  };
  const sealedMastersVault = await sealBackupPayloadWithSha256(mastersVaultPayload, sealOwner);
  const mastersVaultRes = await uploadPlainJsonFileToFolder(
    accessToken,
    dataFilesRootId,
    'DRC_Masters_Vault.json',
    sealedMastersVault.sealedPayload
  );
  uploadedFiles.push({ folder: 'Data_Files', id: mastersVaultRes.id, name: mastersVaultRes.name });

  const indexRes = await uploadPlainJsonFileToFolder(
    accessToken,
    dataFilesRootId,
    'DRC_Data_Files_Index.json',
    {
      schema: 'DRC_DATA_FILES_INDEX_V1',
      sortedOrder: 'NEWEST_FIRST',
      financialYears: fyIndexSummaries,
      masters: {
        drivers: drivers.length,
        owners: owners.length,
        brokers: brokers.length,
        vehicles: vehicles.length,
      },
      updatedAt: new Date().toISOString(),
    }
  );
  uploadedFiles.push({ folder: 'Data_Files', id: indexRes.id, name: indexRes.name });

  return {
    fyFolders: sortedFysNewestFirst,
    uploadedFiles,
    totalMasters: {
      drivers: drivers.length,
      owners: owners.length,
      brokers: brokers.length,
      vehicles: vehicles.length,
    },
    syncedAt: new Date().toISOString(),
  };
}

export async function restoreStructuredDriveHierarchyBackup(params: {
  accessToken: string;
  connectedEmail?: string | null;
}): Promise<{
  bundle: Record<string, unknown>;
  restoredFyFolders: string[];
  restoredCounts: {
    drivers: number;
    owners: number;
    brokers: number;
    vehicles: number;
    transactionsAndDocs: number;
  };
} | null> {
  const { accessToken, connectedEmail } = params;
  assertAuthorizedBackupAccount(connectedEmail);

  const rootId = await findOrCreateFolder(ROOT_FOLDER_NAME, accessToken);
  const downloadJsonFromFolder = async (
    folderId: string,
    fileName: string
  ): Promise<Record<string, unknown> | null> => {
    const fileId = await findFileInFolder(fileName, folderId, accessToken);
    if (!fileId) return null;
    const res = await driveFetch(
      `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
      accessToken
    );
    const buf = await res.arrayBuffer();
    const parsed = await decompressGzipOrJsonBuffer(buf);
    const check = await verifyBackupPayloadSha256(parsed);
    if (check.hasSeal && !check.valid) {
      throw new Error(check.reason || `Integrity check failed for ${fileName}.`);
    }
    return parsed;
  };

  const driverFolderId = await findOrCreateFolder('Driver', accessToken, rootId);
  const ownerFolderId = await findOrCreateFolder('Owner', accessToken, rootId);
  const brokerFolderId = await findOrCreateFolder('Broker', accessToken, rootId);
  const vehicleFolderId = await findOrCreateFolder('Vehicle_Numbers', accessToken, rootId);
  const dataFilesRootId = await findOrCreateFolder('Data_Files', accessToken, rootId);

  const driverDoc = await downloadJsonFromFolder(driverFolderId, 'DRC_Drivers_Master.json');
  const ownerDoc = await downloadJsonFromFolder(ownerFolderId, 'DRC_Owners_Master.json');
  const brokerDoc = await downloadJsonFromFolder(brokerFolderId, 'DRC_Brokers_Master.json');
  const vehicleDoc = await downloadJsonFromFolder(vehicleFolderId, 'DRC_Vehicles_Master.json');

  const drivers = Array.isArray(driverDoc?.drivers) ? (driverDoc!.drivers as Array<Record<string, unknown>>) : [];
  const owners = Array.isArray(ownerDoc?.owners) ? (ownerDoc!.owners as Array<Record<string, unknown>>) : [];
  const brokers = Array.isArray(brokerDoc?.brokers) ? (brokerDoc!.brokers as Array<Record<string, unknown>>) : [];
  const vehicles = Array.isArray(vehicleDoc?.vehicles) ? (vehicleDoc!.vehicles as Array<Record<string, unknown>>) : [];

  const subQ = encodeURIComponent(
    `'${dataFilesRootId}' in parents and trashed = false and mimeType = 'application/vnd.google-apps.folder'`
  );
  const subRes = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${subQ}&fields=files(id,name)&pageSize=50`,
    accessToken
  );
  const subJson = (await subRes.json()) as { files?: Array<{ id: string; name: string }> };
  const sortedFySubfolders = [...(subJson.files || [])].sort((a, b) => {
    const order = sortShortFyCodesNewestFirst([a.name, b.name]);
    return order.indexOf(a.name) - order.indexOf(b.name);
  });

  let mergedBundle: Record<string, unknown> = {
    drivers,
    vehicles,
    parties: unionMergeArrayRecords(owners, brokers),
  };
  const mastersVaultDoc = await downloadJsonFromFolder(dataFilesRootId, 'DRC_Masters_Vault.json').catch(
    () => null
  );
  if (mastersVaultDoc) {
    mergedBundle = unionMergeBackupBundles(mergedBundle, mastersVaultDoc);
  }
  const restoredFyFolders: string[] = [];

  for (const sf of sortedFySubfolders) {
    const fyDoc = await downloadJsonFromFolder(sf.id, `DRC_Data_${sf.name}.json`);
    if (fyDoc) {
      mergedBundle = unionMergeBackupBundles(mergedBundle, fyDoc);
      restoredFyFolders.push(sf.name);
    }
  }

  const totalTxDocs =
    (Array.isArray(mergedBundle.consignments) ? mergedBundle.consignments.length : 0) +
    (Array.isArray(mergedBundle.invoices) ? mergedBundle.invoices.length : 0) +
    (Array.isArray(mergedBundle.quotations) ? mergedBundle.quotations.length : 0) +
    (Array.isArray(mergedBundle.lorryHires) ? mergedBundle.lorryHires.length : 0) +
    (Array.isArray(mergedBundle.transactions) ? mergedBundle.transactions.length : 0) +
    (Array.isArray(mergedBundle.declarations) ? mergedBundle.declarations.length : 0) +
    (Array.isArray(mergedBundle.tripExpenses) ? mergedBundle.tripExpenses.length : 0) +
    (Array.isArray(mergedBundle.bankReceipts) ? mergedBundle.bankReceipts.length : 0) +
    (Array.isArray(mergedBundle.staffCommissions) ? mergedBundle.staffCommissions.length : 0) +
    (Array.isArray(mergedBundle.logisticsDockets) ? mergedBundle.logisticsDockets.length : 0) +
    (Array.isArray(mergedBundle.logisticsManifests) ? mergedBundle.logisticsManifests.length : 0) +
    (Array.isArray(mergedBundle.logisticsInvoices) ? mergedBundle.logisticsInvoices.length : 0) +
    (Array.isArray(mergedBundle.logisticsLedgers) ? mergedBundle.logisticsLedgers.length : 0);

  if (
    drivers.length === 0 &&
    owners.length === 0 &&
    brokers.length === 0 &&
    vehicles.length === 0 &&
    totalTxDocs === 0 &&
    !(Array.isArray(mergedBundle.parties) && mergedBundle.parties.length > 0)
  ) {
    return null;
  }

  return {
    bundle: mergedBundle,
    restoredFyFolders,
    restoredCounts: {
      drivers: drivers.length,
      owners: owners.length,
      brokers: brokers.length,
      vehicles: vehicles.length,
      transactionsAndDocs: totalTxDocs,
    },
  };
}

export async function cleanOldAndJunkDriveFiles(params: {
  accessToken: string;
  connectedEmail?: string | null;
  mode: 'junk_only' | 'wipe_backups_clean_slate';
}): Promise<{
  trashedCount: number;
  keptCount: number;
  cleanedFolders: string[];
}> {
  const { accessToken, connectedEmail, mode } = params;
  assertAuthorizedBackupAccount(connectedEmail);
  const { rootId, folders } = await ensureDriveBackupHierarchy(accessToken);

  const targetFolders: Array<[string, string]> = [
    ['Master Root', rootId],
    ...Object.entries(folders),
  ];

  for (const sName of STRUCTURED_DRIVE_FOLDERS) {
    const sId = await findOrCreateFolder(sName, accessToken, rootId);
    targetFolders.push([sName, sId]);
    if (sName === 'Data_Files') {
      const subQ = encodeURIComponent(
        `'${sId}' in parents and trashed = false and mimeType = 'application/vnd.google-apps.folder'`
      );
      const subRes = await driveFetch(
        `https://www.googleapis.com/drive/v3/files?q=${subQ}&fields=files(id,name)&pageSize=50`,
        accessToken
      );
      const subJson = (await subRes.json()) as { files?: Array<{ id: string; name: string }> };
      for (const sf of subJson.files || []) {
        targetFolders.push([`Data_Files/${sf.name}`, sf.id]);
      }
    }
  }

  const trashFile = async (fileId: string) => {
    await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, accessToken, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
  };

  let trashedCount = 0;
  let keptCount = 0;
  const cleanedFolders: string[] = [];

  for (const [label, folderId] of targetFolders) {
    const q = encodeURIComponent(
      `'${folderId}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'`
    );
    const res = await driveFetch(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime desc&pageSize=100`,
      accessToken
    );
    const json = (await res.json()) as { files?: Array<{ id: string; name: string }> };
    const seen = new Set<string>();
    let folderTrashed = 0;
    for (const f of json.files || []) {
      const lower = String(f.name || '').toLowerCase();
      const isJunk =
        /(tmp|temp|scratch|duplicate|scrap|\btest\b|old_backup|^copy of )/i.test(lower) ||
        seen.has(lower);
      if (mode === 'wipe_backups_clean_slate' || isJunk) {
        try {
          await trashFile(f.id);
          trashedCount += 1;
          folderTrashed += 1;
        } catch {
          // Skip individual file error
        }
      } else {
        seen.add(lower);
        keptCount += 1;
      }
    }
    if (folderTrashed > 0) cleanedFolders.push(label);
  }

  if (mode === 'wipe_backups_clean_slate') {
    sessionRemoteDriveBundle = null;
    sessionRemoteDriveFetched = false;
    try {
      const appDataRes = await driveFetch(
        `https://www.googleapis.com/drive/v3/files?spaces=appDataFolder&fields=files(id,name)&pageSize=50`,
        accessToken
      );
      const appDataJson = (await appDataRes.json()) as { files?: Array<{ id: string; name: string }> };
      for (const af of appDataJson.files || []) {
        await driveFetch(`https://www.googleapis.com/drive/v3/files/${af.id}`, accessToken, {
          method: 'DELETE',
        });
        trashedCount += 1;
      }
      cleanedFolders.push('appDataFolder');
    } catch {
      // Optional appDataFolder cleanup
    }
  }

  return { trashedCount, keptCount, cleanedFolders };
}

export async function exportWindowsAndAndroidAppPackagesToDrive(params: {
  accessToken: string;
  connectedEmail?: string | null;
  appOrigin: string;
  companyName?: string;
}): Promise<{
  vaultFolderId: string;
  windowsFiles: Array<{ id: string; name: string }>;
  androidFiles: Array<{ id: string; name: string }>;
}> {
  const { accessToken, connectedEmail, appOrigin, companyName = 'DOLPHIN ROAD CARRIER' } = params;
  assertAuthorizedBackupAccount(connectedEmail);

  const cleanOrigin = String(appOrigin || '').replace(/\/+$/, '') || 'https://dolphin-road-carrier.vercel.app';
  const vaultFolderId = await ensureInstallerVaultFolder(accessToken);
  const windowsFolderId = await findOrCreateFolder('DRC_Windows_App', accessToken, vaultFolderId);
  const androidFolderId = await findOrCreateFolder('DRC_Android_App', accessToken, vaultFolderId);

  const sharedWebManifest = {
    id: '/',
    name: `${companyName} — Visual FoxPro Modern ERP`,
    short_name: 'DRC ERP',
    description: 'Transport Management System, LR/Bilty, Lorry Hire, GST Billing & FoxPro ERP',
    start_url: `${cleanOrigin}/`,
    scope: `${cleanOrigin}/`,
    display: 'standalone',
    orientation: 'any',
    theme_color: '#0D47A1',
    background_color: '#F1F5F9',
    icons: [
      { src: `${cleanOrigin}/pwa-192x192.png`, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: `${cleanOrigin}/pwa-512x512.png`, sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: `${cleanOrigin}/pwa-maskable-512x512.png`, sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };

  const windowsPackageConfig = {
    appPackage: 'DRC_Windows_App',
    platform: 'Windows 10 / Windows 11 Desktop (Edge / Chrome PWA + PWABuilder MSIX)',
    companyName,
    liveAppUrl: cleanOrigin,
    pwabuilderEndpoint: `https://www.pwabuilder.com/reportcard?site=${encodeURIComponent(cleanOrigin)}`,
    recommendedPackaging: {
      instantDesktopInstall: 'Open liveAppUrl in Edge or Chrome and click Install DRC ERP in the address bar.',
      signedMsixInstaller: 'Submit liveAppUrl to PWABuilder.com -> Windows Package -> Download MSIX/EXE sideload bundle.',
    },
    exportedAt: new Date().toISOString(),
  };

  const androidPackageConfig = {
    appPackage: 'DRC_Android_App',
    platform: 'Android Mobile & Tablet (Chrome PWA + PWABuilder Signed TWA .APK)',
    androidApplicationId: 'in.dolphinroadcarrier.erp',
    companyName,
    liveAppUrl: cleanOrigin,
    pwabuilderEndpoint: `https://www.pwabuilder.com/reportcard?site=${encodeURIComponent(cleanOrigin)}`,
    recommendedPackaging: {
      instantMobileInstall: 'Open liveAppUrl in Android Chrome -> Menu (⋮) -> Install App (adds DRC icon to Home Screen).',
      signedApkBuild: 'Submit liveAppUrl to PWABuilder.com -> Android Package -> Download signed .APK & assetlinks.json.',
    },
    exportedAt: new Date().toISOString(),
  };

  const windowsGuideText = [
    `DOLPHIN ROAD CARRIER — WINDOWS DESKTOP APP (DRC_Windows_App)`,
    `Live App URL: ${cleanOrigin}`,
    ``,
    `OPTION 1 (Instant 5-Second Windows Desktop & Start Menu Install):`,
    `1. Open Microsoft Edge or Google Chrome on Windows PC.`,
    `2. Visit: ${cleanOrigin}`,
    `3. Click the "Install" button in the DRC ERP header (or the Install App icon in the browser address bar).`,
    `4. Pin DRC ERP to Windows Taskbar and Desktop — runs offline & auto-updates cleanly.`,
    ``,
    `OPTION 2 (Offline Windows Installer Bundle via PWABuilder):`,
    `1. Open: https://www.pwabuilder.com/reportcard?site=${encodeURIComponent(cleanOrigin)}`,
    `2. Choose Windows -> Generate Store / Sideload MSIX Package.`,
  ].join('\n');

  const androidGuideText = [
    `DOLPHIN ROAD CARRIER — ANDROID MOBILE APP (DRC_Android_App)`,
    `Live App URL: ${cleanOrigin}`,
    ``,
    `OPTION 1 (Instant Android Home Screen App with Offline Cache & Camera Scanner):`,
    `1. Open Google Chrome on your Android phone or tablet.`,
    `2. Visit: ${cleanOrigin}`,
    `3. Tap the green "Install" button in the DRC ERP top bar (or Chrome Menu -> Install App).`,
    `4. Launch DRC ERP with the Twin-Dolphin icon in fullscreen standalone mode.`,
    ``,
    `OPTION 2 (Signed Android .APK Package via PWABuilder):`,
    `1. Open: https://www.pwabuilder.com/reportcard?site=${encodeURIComponent(cleanOrigin)}`,
    `2. Choose Android -> Package For Stores / Sideload -> Download signed .APK.`,
  ].join('\n');

  const winPkg = await uploadPlainJsonFileToFolder(
    accessToken,
    windowsFolderId,
    'DRC_Windows_App_Package.json',
    windowsPackageConfig
  );
  const winManifest = await uploadTextFileToFolder({
    accessToken,
    folderId: windowsFolderId,
    fileName: 'DRC_Windows_App_Manifest.webmanifest',
    content: JSON.stringify(sharedWebManifest, null, 2),
    mimeType: 'application/manifest+json',
  });
  const winSteps = await uploadTextFileToFolder({
    accessToken,
    folderId: windowsFolderId,
    fileName: 'DRC_Windows_Install_Steps.txt',
    content: windowsGuideText,
    mimeType: 'text/plain',
  });

  const andPkg = await uploadPlainJsonFileToFolder(
    accessToken,
    androidFolderId,
    'DRC_Android_App_Package.json',
    androidPackageConfig
  );
  const andManifest = await uploadTextFileToFolder({
    accessToken,
    folderId: androidFolderId,
    fileName: 'DRC_Android_App_Manifest.webmanifest',
    content: JSON.stringify(sharedWebManifest, null, 2),
    mimeType: 'application/manifest+json',
  });
  const andSteps = await uploadTextFileToFolder({
    accessToken,
    folderId: androidFolderId,
    fileName: 'DRC_Android_Install_Steps.txt',
    content: androidGuideText,
    mimeType: 'text/plain',
  });

  return {
    vaultFolderId,
    windowsFiles: [winPkg, winManifest, winSteps].map((f) => ({ id: f.id, name: f.name })),
    androidFiles: [andPkg, andManifest, andSteps].map((f) => ({ id: f.id, name: f.name })),
  };
}

export interface DriveCloudMediaItem {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  size?: string;
  thumbnailLink?: string;
  webViewLink?: string;
}

export async function listDriveCloudMediaFiles(
  accessToken: string,
  searchQuery = ''
): Promise<DriveCloudMediaItem[]> {
  const cleanSearch = searchQuery.trim().replace(/'/g, "\\'");
  const qParts = [
    `(mimeType contains 'image/' or mimeType = 'application/pdf')`,
    `trashed = false`,
  ];
  if (cleanSearch) {
    qParts.push(`name contains '${cleanSearch}'`);
  }
  const q = encodeURIComponent(qParts.join(' and '));
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&orderBy=modifiedTime desc&pageSize=40&fields=files(id,name,mimeType,modifiedTime,size,thumbnailLink,webViewLink)`,
    accessToken
  );
  const json = (await res.json()) as { files?: DriveCloudMediaItem[] };
  return json.files || [];
}

export async function downloadDriveMediaBlob(
  accessToken: string,
  fileId: string
): Promise<Blob> {
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    accessToken
  );
  return await res.blob();
}

export async function uploadBillReceivedCopyToDrive(params: {
  accessToken: string;
  fy: string;
  partyName: string;
  invoiceNo: string;
  dataUrl: string;
  fileName: string;
  connectedEmail?: string | null;
}): Promise<{ id: string; name: string; webViewLink?: string }> {
  const { accessToken, invoiceNo, dataUrl, fileName, connectedEmail } = params;
  const res = await fetch(dataUrl);
  const blob = await res.blob();
  const safeName =
    fileName && /\.(jpe?g|png|webp|pdf)$/i.test(fileName)
      ? fileName
      : `${String(invoiceNo || 'BILL').replace(/[^a-z0-9_-]+/gi, '_')}_RECEIVED.jpg`;
  return uploadBlobToDriveFolder({
    accessToken,
    folderName: 'POD_Scans',
    fileName: safeName,
    blob,
    mimeType: blob.type || 'image/jpeg',
    overwriteIfExists: true,
    connectedEmail,
  });
}

export const PROJECT_REPORT_DRIVE_FOLDER = 'Dolphin_Road_Carrier_Backup';
export const PROJECT_REPORT_DRIVE_FILENAME = 'Project Report.pdf';

/**
 * Overwrites Dolphin_Road_Carrier_Backup/Project Report.pdf (and optional Project Report.md)
 * cleanly in-place on Google Drive whenever a new build/version is detected or synced manually.
 */
export async function overwriteProjectReportInDrive(params: {
  accessToken: string;
  pdfBlob: Blob;
  markdownContent?: string;
  connectedEmail?: string | null;
}): Promise<{
  folderId: string;
  pdfFileId: string;
  pdfFileName: string;
  markdownFileId?: string;
  webViewLink?: string;
  overwrittenAt: string;
}> {
  const { accessToken, pdfBlob, markdownContent, connectedEmail } = params;
  assertAuthorizedBackupAccount(connectedEmail);

  const folderId = await findOrCreateFolder(PROJECT_REPORT_DRIVE_FOLDER, accessToken);

  const uploadOrOverwriteInFolder = async (
    fileName: string,
    blob: Blob,
    mimeType: string
  ): Promise<{ id: string; name: string; webViewLink?: string }> => {
    assertSafeDriveFileName(fileName);
    const existingId = await findFileInFolder(fileName, folderId, accessToken);
    const boundary = 'drc_proj_rep_' + Date.now();
    const metadata = existingId
      ? { name: fileName, mimeType }
      : { name: fileName, mimeType, parents: [folderId] };
    const arrayBuffer = await blob.arrayBuffer();
    const base64Body = uint8ArrayToBase64(new Uint8Array(arrayBuffer));
    const multipartBody =
      `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${JSON.stringify(metadata)}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: ${mimeType}\r\n` +
      `Content-Transfer-Encoding: base64\r\n\r\n` +
      `${base64Body}\r\n` +
      `--${boundary}--`;
    const url = existingId
      ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart&fields=id,name,webViewLink`
      : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink`;
    const res = await driveFetch(url, accessToken, {
      method: existingId ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBody,
    });
    return (await res.json()) as { id: string; name: string; webViewLink?: string };
  };

  const pdfRes = await uploadOrOverwriteInFolder(
    PROJECT_REPORT_DRIVE_FILENAME,
    pdfBlob,
    'application/pdf'
  );

  let markdownFileId: string | undefined;
  if (markdownContent && markdownContent.trim()) {
    const mdBlob = new Blob([markdownContent], { type: 'text/markdown;charset=utf-8' });
    const mdRes = await uploadOrOverwriteInFolder(
      'Project Report.md',
      mdBlob,
      'text/markdown'
    );
    markdownFileId = mdRes.id;
  }

  return {
    folderId,
    pdfFileId: pdfRes.id,
    pdfFileName: pdfRes.name || PROJECT_REPORT_DRIVE_FILENAME,
    markdownFileId,
    webViewLink: pdfRes.webViewLink,
    overwrittenAt: new Date().toISOString(),
  };
}





