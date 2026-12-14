import {
  doc,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import {
  AutoCollectedOldDataResult,
  extractRealTruckNoFromRow,
  isDeliveryFlagPlaceholder,
  linkAndRepairConsignmentsAndLorryHires,
  loadRawDbfArchiveFromIdb,
  RawDbfTableDump,
  resolveIndianPinCityState,
} from './foxproDbfImport';
import {
  normalizeFyLabel,
  roundPaise,
  tryResolveFinancialYearFromDate,
} from './formatters';
import {
  sealBackupPayloadWithSha256,
  sanitizeAndValidateBackupPayload,
  verifyBackupPayloadSha256,
} from './driveBackup';
import {
  auth,
  db,
  handleFirestoreError,
  MASTER_ADMIN_EMAIL,
  OperationType,
} from './firebase';
import {
  ConsignmentNote,
  Driver,
  Invoice,
  LogisticsDocket,
  LogisticsInvoice,
  LorryAdvanceRow,
  LorryHire,
  Party,
  TransactionRecord,
  Vehicle,
} from '../types/erp';

export const EXPLICIT_MIGRATION_APPROVAL_PHRASE = 'APPROVE FOXPRO MIGRATION';

export type MigrationCollectionName =
  | 'parties'
  | 'vehicles'
  | 'drivers'
  | 'consignments'
  | 'invoices'
  | 'lorry_hires'
  | 'transactions'
  | 'logistics_dockets'
  | 'logistics_invoices';

export const MIGRATION_COLLECTION_ORDER: readonly MigrationCollectionName[] = [
  'parties',
  'vehicles',
  'drivers',
  'consignments',
  'invoices',
  'lorry_hires',
  'transactions',
  'logistics_dockets',
  'logistics_invoices',
] as const;

export interface VerifiedBackupProof {
  backupId: string;
  createdAtIso: string;
  sha256: string;
  source: 'LIVE_SNAPSHOT_SEALED' | 'UPLOADED_BACKUP_BUNDLE' | 'SIMULATION_TEST_BACKUP';
  totalRecordsBackedUp: number;
  collectionCounts: Record<string, number>;
  verified: boolean;
  label: string;
}

export interface ExplicitApprovalProof {
  approvedBy: string;
  isMasterAdmin: boolean;
  auditReviewedChecked: boolean;
  confirmationPhrase: string;
  reviewerNote: string;
  approvedAtIso: string;
}

export interface PreFlightGateEvaluation {
  canRunRealMigration: boolean;
  backupVerified: boolean;
  approvalVerified: boolean;
  scanAndDryRunReady: boolean;
  blockers: string[];
}

export interface MigrationErrorLogEntry {
  id: string;
  timestampIso: string;
  severity: 'INFO' | 'WARN' | 'ERROR' | 'FATAL';
  stage: 'PREFLIGHT' | 'DEDUPE' | 'VALIDATION' | 'TRANSACTION' | 'ROLLBACK';
  collectionName: MigrationCollectionName | 'SYSTEM';
  docId?: string;
  naturalKey?: string;
  code: string;
  message: string;
}

export interface DuplicateSkipEntry {
  collectionName: MigrationCollectionName;
  naturalKey: string;
  reason: 'DUPLICATE_EXISTING' | 'DUPLICATE_IN_BATCH';
  matchedExistingId?: string;
  displayLabel: string;
}

export interface CommittedChunkReceipt {
  chunkIndex: number;
  collectionName: MigrationCollectionName;
  docIds: string[];
  committedAtIso: string;
}

export interface MigrationRollbackManifest {
  batchId: string;
  startedAtIso: string;
  adapterMode: 'SANDBOX_TEST_STORE' | 'LIVE_ERP_FIRESTORE';
  preRunTotalRecords: number;
  preRunChecksum: string;
  committedChunks: CommittedChunkReceipt[];
  totalCreatedDocs: number;
}

export interface RollbackExecutionResult {
  batchId: string;
  executedAtIso: string;
  success: boolean;
  revertedChunks: number;
  removedDocCount: number;
  postRollbackTotalRecords: number;
  postRollbackChecksum: string;
  checksumRestoredExact: boolean;
  logs: MigrationErrorLogEntry[];
}

export interface MigrationExecutionResult {
  batchId: string;
  mode: 'SIMULATION_SANDBOX' | 'REAL_LIVE_IMPORT';
  status: 'COMPLETED' | 'ROLLED_BACK_ON_ERROR' | 'BLOCKED_PREFLIGHT' | 'MANUALLY_ROLLED_BACK';
  executedAtIso: string;
  liveDataTouched: boolean;
  savedToFirestore: boolean;
  preFlightGate: PreFlightGateEvaluation;
  backupProofUsed: VerifiedBackupProof | null;
  totalCandidates: number;
  totalCommitted: number;
  totalSkippedDuplicates: number;
  totalValidationRejected: number;
  committedByCollection: Record<MigrationCollectionName, number>;
  duplicateSkips: DuplicateSkipEntry[];
  errorLogs: MigrationErrorLogEntry[];
  rollbackManifest: MigrationRollbackManifest;
  autoRollbackResult: RollbackExecutionResult | null;
  manualRollbackResult: RollbackExecutionResult | null;
  preRunChecksum: string;
  postRunChecksum: string;
}

export interface MigrationDatasetInput {
  parties?: Party[];
  vehicles?: Vehicle[];
  drivers?: Driver[];
  consignments?: ConsignmentNote[];
  invoices?: Invoice[];
  lorryHires?: LorryHire[];
  transactions?: TransactionRecord[];
  logisticsDockets?: LogisticsDocket[];
  logisticsInvoices?: LogisticsInvoice[];
}

export interface MigrationStorageAdapter {
  readonly adapterMode: 'SANDBOX_TEST_STORE' | 'LIVE_ERP_FIRESTORE';
  readAllCollections(): Promise<Record<MigrationCollectionName, Array<Record<string, unknown> & { id: string }>>>;
  commitChunkTransaction(params: {
    batchId: string;
    collectionName: MigrationCollectionName;
    docs: Array<Record<string, unknown> & { id: string }>;
    chunkIndex: number;
  }): Promise<void>;
  deleteChunkTransaction(params: {
    batchId: string;
    collectionName: MigrationCollectionName;
    ids: string[];
  }): Promise<void>;
}

function normalizeToken(val: unknown): string {
  return String(val ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
}

function normalizeAlnum(val: unknown): string {
  return String(val ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function normalizeFy(val: unknown): string {
  const s = normalizeToken(val).replace(/^FY\s*/, '');
  return s || 'DEFAULT_FY';
}

function safeFirestoreDocId(prefix: string, rawKey: string, seqIndex: number): string {
  const slug = rawKey
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return `${prefix}_${slug || 'REC'}_${seqIndex}`.slice(0, 128);
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0').toUpperCase();
}

export function computeCollectionsChecksum(
  collections: Record<MigrationCollectionName, Array<Record<string, unknown> & { id: string }>>
): { totalRecords: number; checksum: string; counts: Record<MigrationCollectionName, number> } {
  const parts: string[] = [];
  const counts = {} as Record<MigrationCollectionName, number>;
  let totalRecords = 0;

  for (const col of MIGRATION_COLLECTION_ORDER) {
    const rows = [...(collections[col] || [])].sort((a, b) =>
      String(a.id || '').localeCompare(String(b.id || ''))
    );
    counts[col] = rows.length;
    totalRecords += rows.length;
    for (const row of rows) {
      const natural = computeNaturalKey(col, row);
      parts.push(`${col}:${row.id}:${natural}`);
    }
  }
  return {
    totalRecords,
    checksum: `FNV-${fnv1aHex(parts.join('|'))}`,
    counts,
  };
}

export function computeNaturalKey(
  collectionName: MigrationCollectionName,
  row: Record<string, unknown>
): string {
  switch (collectionName) {
    case 'parties':
      return `PARTY|${normalizeToken(row.name)}|${normalizeToken(row.partyType || 'Customer')}`;
    case 'vehicles':
      return `VEH|${normalizeAlnum(row.truckNo)}`;
    case 'drivers': {
      const dl = normalizeAlnum(row.dlNo);
      if (dl && !dl.startsWith('PENDINGDL')) return `DRV_DL|${dl}`;
      return `DRV_NM|${normalizeToken(row.name)}|${normalizeAlnum(row.phone)}`;
    }
    case 'consignments':
      return `CN|${normalizeAlnum(row.cnNo)}|${normalizeFy(row.financialYear)}`;
    case 'invoices':
      return `INV|${normalizeAlnum(row.invoiceNo)}|${normalizeFy(row.financialYear)}`;
    case 'lorry_hires':
      return `LH|${normalizeAlnum(row.cnNo)}|${normalizeAlnum(row.truckNo)}|${normalizeFy(row.financialYear)}`;
    case 'transactions':
      return `TX|${normalizeAlnum(row.txCode)}|${String(row.txDate || '').trim()}|${Number(row.amount || 0).toFixed(2)}`;
    case 'logistics_dockets':
      return `LDKT|${normalizeAlnum(row.docketNo)}|${normalizeToken(row.division || 'PTL')}`;
    case 'logistics_invoices':
      return `LINV|${normalizeAlnum(row.docNo)}|${normalizeToken(row.division || 'PTL')}`;
  }
}

function validateRecordForFirestoreSchema(
  collectionName: MigrationCollectionName,
  row: Record<string, unknown>
): { valid: boolean; reason?: string } {
  if (!row || typeof row !== 'object') {
    return { valid: false, reason: 'Record payload is not an object.' };
  }
  const ownerUid = String(row.ownerUid || '').trim();
  if (ownerUid.length < 6) {
    return { valid: false, reason: 'Missing valid ownerUid (>= 6 chars).' };
  }

  switch (collectionName) {
    case 'parties':
      if (!String(row.name || '').trim()) return { valid: false, reason: 'Party name is required.' };
      if (!String(row.partyType || '').trim()) return { valid: false, reason: 'Party type is required.' };
      return { valid: true };
    case 'vehicles':
      if (normalizeAlnum(row.truckNo).length < 4) {
        return { valid: false, reason: 'Vehicle truckNo must be at least 4 alphanumeric characters.' };
      }
      return { valid: true };
    case 'drivers':
      if (!String(row.name || '').trim()) return { valid: false, reason: 'Driver name is required.' };
      if (String(row.dlNo || '').trim().length < 4) {
        return { valid: false, reason: 'Driver DL number is required (>= 4 chars).' };
      }
      return { valid: true };
    case 'consignments':
      if (String(row.cnNo || '').trim().length < 2) {
        return { valid: false, reason: 'CN number must be >= 2 characters.' };
      }
      if (String(row.cnDate || '').trim().length < 8) {
        return { valid: false, reason: 'CN date is missing or invalid (YYYY-MM-DD required).' };
      }
      if (!Number.isFinite(Number(row.totalFreight))) {
        return { valid: false, reason: 'CN totalFreight must be a finite number.' };
      }
      return { valid: true };
    case 'invoices':
      if (String(row.invoiceNo || '').trim().length < 2) {
        return { valid: false, reason: 'Invoice number must be >= 2 characters.' };
      }
      if (String(row.invoiceDate || '').trim().length < 8) {
        return { valid: false, reason: 'Invoice date is missing or invalid.' };
      }
      if (!String(row.partyName || '').trim()) {
        return { valid: false, reason: 'Invoice partyName is required.' };
      }
      if (!Number.isFinite(Number(row.grandTotal))) {
        return { valid: false, reason: 'Invoice grandTotal must be numeric.' };
      }
      return { valid: true };
    case 'lorry_hires':
      if (String(row.cnNo || '').trim().length < 2) {
        return { valid: false, reason: 'Challan CN number must be >= 2 characters.' };
      }
      if (!String(row.truckNo || '').trim()) {
        return { valid: false, reason: 'Challan truckNo is required.' };
      }
      return { valid: true };
    case 'transactions':
      if (String(row.txCode || '').trim().length < 2) {
        return { valid: false, reason: 'Voucher txCode must be >= 2 characters.' };
      }
      if (String(row.txDate || '').trim().length < 8) {
        return { valid: false, reason: 'Voucher txDate is missing or invalid.' };
      }
      if (!String(row.partyName || '').trim()) {
        return { valid: false, reason: 'Voucher partyName is required.' };
      }
      if (!Number.isFinite(Number(row.amount))) {
        return { valid: false, reason: 'Voucher amount must be numeric.' };
      }
      return { valid: true };
    case 'logistics_dockets':
      if (String(row.docketNo || '').trim().length < 2) {
        return { valid: false, reason: 'Logistics docketNo must be >= 2 chars.' };
      }
      return { valid: true };
    case 'logistics_invoices':
      if (String(row.docNo || '').trim().length < 2) {
        return { valid: false, reason: 'Logistics invoice docNo must be >= 2 chars.' };
      }
      return { valid: true };
  }
}

export async function createVerifiedBackupFromErpDataset(params: {
  dataset: MigrationDatasetInput;
  authorizedEmail?: string;
  source?: VerifiedBackupProof['source'];
}): Promise<{ proof: VerifiedBackupProof; sealedBundleJson: string }> {
  const payload: Record<string, unknown> = {
    schema: 'DRC_PRE_MIGRATION_BACKUP_V1',
    capturedAt: new Date().toISOString(),
    parties: params.dataset.parties || [],
    vehicles: params.dataset.vehicles || [],
    drivers: params.dataset.drivers || [],
    consignments: params.dataset.consignments || [],
    invoices: params.dataset.invoices || [],
    lorry_hires: params.dataset.lorryHires || [],
    transactions: params.dataset.transactions || [],
    logistics_dockets: params.dataset.logisticsDockets || [],
    logistics_invoices: params.dataset.logisticsInvoices || [],
  };

  const sealed = await sealBackupPayloadWithSha256(
    payload,
    params.authorizedEmail || MASTER_ADMIN_EMAIL
  );

  const counts: Record<string, number> = {
    parties: (params.dataset.parties || []).length,
    vehicles: (params.dataset.vehicles || []).length,
    drivers: (params.dataset.drivers || []).length,
    consignments: (params.dataset.consignments || []).length,
    invoices: (params.dataset.invoices || []).length,
    lorry_hires: (params.dataset.lorryHires || []).length,
    transactions: (params.dataset.transactions || []).length,
    logistics_dockets: (params.dataset.logisticsDockets || []).length,
    logistics_invoices: (params.dataset.logisticsInvoices || []).length,
  };

  const backupId = `BKP-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}`;
  const proof: VerifiedBackupProof = {
    backupId,
    createdAtIso: new Date().toISOString(),
    sha256: sealed.sha256,
    source: params.source || 'LIVE_SNAPSHOT_SEALED',
    totalRecordsBackedUp: sealed.recordCount,
    collectionCounts: counts,
    verified: sealed.sha256.length === 64,
    label: `Sealed ERP Backup (${sealed.recordCount} live records · SHA-256 ${sealed.sha256.slice(0, 12)}…)`,
  };

  return {
    proof,
    sealedBundleJson: JSON.stringify(sealed.sealedPayload, null, 2),
  };
}

export async function verifyUploadedBackupFile(rawJsonText: string): Promise<VerifiedBackupProof> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJsonText);
  } catch {
    throw new Error('Backup Verification Failed: File is not valid JSON.');
  }

  const { sanitized, recordCount } = sanitizeAndValidateBackupPayload(parsed, {
    requireNonEmpty: false,
    label: 'Uploaded FoxPro Pre-Migration Backup',
  });

  const shaCheck = await verifyBackupPayloadSha256(sanitized);
  if (!shaCheck.valid) {
    throw new Error(`Backup SHA-256 Tamper Check Failed: ${shaCheck.reason || 'Checksum mismatch.'}`);
  }

  const sealed = shaCheck.hasSeal && shaCheck.actualSha256
    ? { sha256: shaCheck.actualSha256 }
    : await sealBackupPayloadWithSha256(sanitized, MASTER_ADMIN_EMAIL);

  const countOf = (k1: string, k2?: string) => {
    if (Array.isArray(sanitized[k1])) return (sanitized[k1] as unknown[]).length;
    if (k2 && Array.isArray(sanitized[k2])) return (sanitized[k2] as unknown[]).length;
    return 0;
  };

  return {
    backupId: `UPL-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}`,
    createdAtIso: new Date().toISOString(),
    sha256: sealed.sha256,
    source: 'UPLOADED_BACKUP_BUNDLE',
    totalRecordsBackedUp: recordCount,
    collectionCounts: {
      parties: countOf('parties'),
      vehicles: countOf('vehicles'),
      drivers: countOf('drivers'),
      consignments: countOf('consignments'),
      invoices: countOf('invoices'),
      lorry_hires: countOf('lorry_hires', 'lorryHires'),
      transactions: countOf('transactions'),
      logistics_dockets: countOf('logistics_dockets', 'logisticsDockets'),
      logistics_invoices: countOf('logistics_invoices', 'logisticsInvoices'),
    },
    verified: sealed.sha256.length === 64,
    label: shaCheck.hasSeal
      ? `Verified Sealed Backup Bundle (${recordCount} records · SHA-256 Match)`
      : `Verified Unsealed Backup Bundle (${recordCount} records · New SHA-256 Seal Computed)`,
  };
}

export function validateMigrationPreFlightGate(params: {
  scanResult: MigrationDatasetInput | AutoCollectedOldDataResult | null;
  backupProof: VerifiedBackupProof | null;
  approvalProof: ExplicitApprovalProof | null;
}): PreFlightGateEvaluation {
  const blockers: string[] = [];

  const scanAndDryRunReady = Boolean(
    params.scanResult &&
      'migrationSimulationReport' in params.scanResult &&
      params.scanResult.migrationSimulationReport
  );
  if (!scanAndDryRunReady) {
    blockers.push('FoxPro File Scan & Dry Run Simulation must complete before real migration.');
  }

  const backupVerified = Boolean(
    params.backupProof &&
      params.backupProof.verified &&
      /^[a-f0-9]{64}$/i.test(params.backupProof.sha256)
  );
  if (!backupVerified) {
    blockers.push('A SHA-256 verified backup snapshot or uploaded backup bundle is required.');
  }

  const approvalVerified = Boolean(
    params.approvalProof &&
      params.approvalProof.isMasterAdmin &&
      params.approvalProof.auditReviewedChecked &&
      params.approvalProof.confirmationPhrase.trim() === EXPLICIT_MIGRATION_APPROVAL_PHRASE
  );
  if (!approvalVerified) {
    if (!params.approvalProof?.isMasterAdmin) {
      blockers.push('Master Admin authorization is required.');
    } else if (!params.approvalProof?.auditReviewedChecked) {
      blockers.push('Master Admin must explicitly confirm Audit Gate items were reviewed.');
    } else {
      blockers.push(
        `Exact approval confirmation phrase "${EXPLICIT_MIGRATION_APPROVAL_PHRASE}" must be typed.`
      );
    }
  }

  return {
    canRunRealMigration: blockers.length === 0,
    backupVerified,
    approvalVerified,
    scanAndDryRunReady,
    blockers,
  };
}

export function createSandboxMigrationAdapter(
  initialDataset: MigrationDatasetInput = {},
  faultOptions: {
    failOnCollection?: MigrationCollectionName;
    failAfterCommittedChunks?: number;
  } = {}
): MigrationStorageAdapter {
  const store: Record<MigrationCollectionName, Map<string, Record<string, unknown> & { id: string }>> = {
    parties: new Map(),
    vehicles: new Map(),
    drivers: new Map(),
    consignments: new Map(),
    invoices: new Map(),
    lorry_hires: new Map(),
    transactions: new Map(),
    logistics_dockets: new Map(),
    logistics_invoices: new Map(),
  };

  const hydrate = (col: MigrationCollectionName, arr: unknown[] | undefined) => {
    for (const raw of arr || []) {
      if (!raw || typeof raw !== 'object') continue;
      const rec = { ...(raw as Record<string, unknown>) };
      const id = String(rec.id || `${col}_${store[col].size + 1}`);
      store[col].set(id, { ...rec, id });
    }
  };

  hydrate('parties', initialDataset.parties);
  hydrate('vehicles', initialDataset.vehicles);
  hydrate('drivers', initialDataset.drivers);
  hydrate('consignments', initialDataset.consignments);
  hydrate('invoices', initialDataset.invoices);
  hydrate('lorry_hires', initialDataset.lorryHires);
  hydrate('transactions', initialDataset.transactions);
  hydrate('logistics_dockets', initialDataset.logisticsDockets);
  hydrate('logistics_invoices', initialDataset.logisticsInvoices);

  let committedChunkCounter = 0;

  return {
    adapterMode: 'SANDBOX_TEST_STORE',
    async readAllCollections() {
      const out = {} as Record<MigrationCollectionName, Array<Record<string, unknown> & { id: string }>>;
      for (const col of MIGRATION_COLLECTION_ORDER) {
        out[col] = Array.from(store[col].values()).map((r) => ({ ...r }));
      }
      return out;
    },
    async commitChunkTransaction({ collectionName, docs }) {
      if (faultOptions.failOnCollection && faultOptions.failOnCollection === collectionName) {
        throw new Error(
          `SIMULATED_TRANSACTION_FAILURE: Write aborted during atomic chunk commit on ${collectionName}.`
        );
      }
      if (
        typeof faultOptions.failAfterCommittedChunks === 'number' &&
        committedChunkCounter >= faultOptions.failAfterCommittedChunks
      ) {
        throw new Error(
          `SIMULATED_CHUNK_CRASH: Transaction aborted after ${committedChunkCounter} committed chunk(s).`
        );
      }
      // Atomic staging buffer before mutating sandbox store
      const staged = docs.map((d) => ({ ...d }));
      for (const item of staged) {
        store[collectionName].set(item.id, item);
      }
      committedChunkCounter += 1;
    },
    async deleteChunkTransaction({ collectionName, ids }) {
      for (const id of ids) {
        store[collectionName].delete(id);
      }
    },
  };
}

/**
 * Live Firestore chunked writeBatch adapter — NEVER invoked automatically or in test mode;
 * requires PreFlightGate (Verified Backup + Master Admin Explicit Approval) to pass first.
 */
export function createFirestoreErpMigrationAdapter(
  baselineDataset: MigrationDatasetInput
): MigrationStorageAdapter {
  const clone = (arr: unknown[] | undefined) =>
    (arr || []).map((r) => ({ ...(r as Record<string, unknown> & { id: string }) }));

  return {
    adapterMode: 'LIVE_ERP_FIRESTORE',
    async readAllCollections() {
      return {
        parties: clone(baselineDataset.parties),
        vehicles: clone(baselineDataset.vehicles),
        drivers: clone(baselineDataset.drivers),
        consignments: clone(baselineDataset.consignments),
        invoices: clone(baselineDataset.invoices),
        lorry_hires: clone(baselineDataset.lorryHires),
        transactions: clone(baselineDataset.transactions),
        logistics_dockets: clone(baselineDataset.logisticsDockets),
        logistics_invoices: clone(baselineDataset.logisticsInvoices),
      };
    },
    async commitChunkTransaction({ collectionName, docs }) {
      if (!auth.currentUser?.emailVerified) {
        throw new Error('Verified Google Firebase authentication required before Firestore batch commit.');
      }
      const uid = auth.currentUser.uid;
      try {
        const batch = writeBatch(db);
        for (const item of docs) {
          const clean: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(item)) {
            if (v !== undefined && k !== 'createdAt' && k !== 'updatedAt') {
              clean[k] = v;
            }
          }
          const ref = doc(db, collectionName, item.id);
          batch.set(ref, {
            ...clean,
            id: item.id,
            ownerUid: uid,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
        }
        await batch.commit();
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, collectionName);
      }
    },
    async deleteChunkTransaction({ collectionName, ids }) {
      if (!auth.currentUser?.emailVerified) {
        throw new Error('Verified Google Firebase authentication required for Firestore rollback delete.');
      }
      try {
        const batch = writeBatch(db);
        for (const id of ids) {
          batch.delete(doc(db, collectionName, id));
        }
        await batch.commit();
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, collectionName);
      }
    },
  };
}

export async function rollbackMigrationBatch(
  adapter: MigrationStorageAdapter,
  manifest: MigrationRollbackManifest
): Promise<RollbackExecutionResult> {
  const logs: MigrationErrorLogEntry[] = [];
  let revertedChunks = 0;
  let removedDocCount = 0;
  let success = true;

  // Roll back in strict LIFO reverse commit order
  const reversed = [...manifest.committedChunks].reverse();
  for (const chunk of reversed) {
    try {
      await adapter.deleteChunkTransaction({
        batchId: manifest.batchId,
        collectionName: chunk.collectionName,
        ids: chunk.docIds,
      });
      revertedChunks += 1;
      removedDocCount += chunk.docIds.length;
      logs.push({
        id: `RB-${chunk.chunkIndex}`,
        timestampIso: new Date().toISOString(),
        severity: 'INFO',
        stage: 'ROLLBACK',
        collectionName: chunk.collectionName,
        code: 'ROLLBACK_CHUNK_REVERTED',
        message: `Reverted chunk #${chunk.chunkIndex} (${chunk.docIds.length} document(s) deleted from ${chunk.collectionName}).`,
      });
    } catch (err) {
      success = false;
      logs.push({
        id: `RB-ERR-${chunk.chunkIndex}`,
        timestampIso: new Date().toISOString(),
        severity: 'FATAL',
        stage: 'ROLLBACK',
        collectionName: chunk.collectionName,
        code: 'ROLLBACK_CHUNK_FAILED',
        message: err instanceof Error ? err.message : 'Rollback chunk delete failed.',
      });
    }
  }

  const afterCollections = await adapter.readAllCollections();
  const postDigest = computeCollectionsChecksum(afterCollections);

  return {
    batchId: manifest.batchId,
    executedAtIso: new Date().toISOString(),
    success,
    revertedChunks,
    removedDocCount,
    postRollbackTotalRecords: postDigest.totalRecords,
    postRollbackChecksum: postDigest.checksum,
    checksumRestoredExact: postDigest.checksum === manifest.preRunChecksum,
    logs,
  };
}

export async function executeFoxProMigrationEngine(params: {
  mode: 'SIMULATION_SANDBOX' | 'REAL_LIVE_IMPORT';
  adapter: MigrationStorageAdapter;
  scanResult: MigrationDatasetInput | AutoCollectedOldDataResult | null;
  backupProof: VerifiedBackupProof | null;
  approvalProof: ExplicitApprovalProof | null;
  enforcePreFlightGate?: boolean;
  chunkSize?: number;
}): Promise<MigrationExecutionResult> {
  const nowIso = new Date().toISOString();
  const batchId = `MIG-${nowIso.replace(/[-:.TZ]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const preFlightGate = validateMigrationPreFlightGate({
    scanResult: params.scanResult,
    backupProof: params.backupProof,
    approvalProof: params.approvalProof,
  });

  const errorLogs: MigrationErrorLogEntry[] = [];
  const duplicateSkips: DuplicateSkipEntry[] = [];
  const committedByCollection: Record<MigrationCollectionName, number> = {
    parties: 0,
    vehicles: 0,
    drivers: 0,
    consignments: 0,
    invoices: 0,
    lorry_hires: 0,
    transactions: 0,
    logistics_dockets: 0,
    logistics_invoices: 0,
  };

  // Hard Safety Block: REAL_LIVE_IMPORT CANNOT bypass pre-flight gate OR run on sandbox/live mismatch
  const mustEnforceGate =
    params.mode === 'REAL_LIVE_IMPORT' || params.enforcePreFlightGate === true;

  const existingSnapshot = await params.adapter.readAllCollections();
  const preDigest = computeCollectionsChecksum(existingSnapshot);

  const emptyManifest: MigrationRollbackManifest = {
    batchId,
    startedAtIso: nowIso,
    adapterMode: params.adapter.adapterMode,
    preRunTotalRecords: preDigest.totalRecords,
    preRunChecksum: preDigest.checksum,
    committedChunks: [],
    totalCreatedDocs: 0,
  };

  if (mustEnforceGate && !preFlightGate.canRunRealMigration) {
    preFlightGate.blockers.forEach((msg, idx) => {
      errorLogs.push({
        id: `GATE-${idx + 1}`,
        timestampIso: nowIso,
        severity: 'ERROR',
        stage: 'PREFLIGHT',
        collectionName: 'SYSTEM',
        code: 'PREFLIGHT_BLOCKED',
        message: msg,
      });
    });

    return {
      batchId,
      mode: params.mode,
      status: 'BLOCKED_PREFLIGHT',
      executedAtIso: nowIso,
      liveDataTouched: false,
      savedToFirestore: false,
      preFlightGate,
      backupProofUsed: params.backupProof,
      totalCandidates: 0,
      totalCommitted: 0,
      totalSkippedDuplicates: 0,
      totalValidationRejected: 0,
      committedByCollection,
      duplicateSkips,
      errorLogs,
      rollbackManifest: emptyManifest,
      autoRollbackResult: null,
      manualRollbackResult: null,
      preRunChecksum: preDigest.checksum,
      postRunChecksum: preDigest.checksum,
    };
  }

  if (params.mode === 'SIMULATION_SANDBOX' && params.adapter.adapterMode !== 'SANDBOX_TEST_STORE') {
    throw new Error('Safety Violation: SIMULATION_SANDBOX mode must execute only on SANDBOX_TEST_STORE.');
  }

  if (!params.scanResult) {
    throw new Error('No FoxPro scan result provided to migration engine.');
  }

  // 1. Build authoritative duplicate index from existing store snapshot
  const existingKeysByCol = new Map<MigrationCollectionName, Map<string, string>>();
  const seenInBatchByCol = new Map<MigrationCollectionName, Set<string>>();

  for (const col of MIGRATION_COLLECTION_ORDER) {
    const kMap = new Map<string, string>();
    for (const existingRow of existingSnapshot[col]) {
      kMap.set(computeNaturalKey(col, existingRow), existingRow.id);
    }
    existingKeysByCol.set(col, kMap);
    seenInBatchByCol.set(col, new Set<string>());
  }

  // 2. Gather candidate records from scanResult in deterministic dependency order
  const candidatesByCol: Record<MigrationCollectionName, Array<Record<string, unknown>>> = {
    parties: (params.scanResult.parties || []) as unknown as Array<Record<string, unknown>>,
    vehicles: (params.scanResult.vehicles || []) as unknown as Array<Record<string, unknown>>,
    drivers: (params.scanResult.drivers || []) as unknown as Array<Record<string, unknown>>,
    consignments: (params.scanResult.consignments || []) as unknown as Array<Record<string, unknown>>,
    invoices: (params.scanResult.invoices || []) as unknown as Array<Record<string, unknown>>,
    lorry_hires: (params.scanResult.lorryHires || []) as unknown as Array<Record<string, unknown>>,
    transactions: (params.scanResult.transactions || []) as unknown as Array<Record<string, unknown>>,
    logistics_dockets: (params.scanResult.logisticsDockets || []) as unknown as Array<Record<string, unknown>>,
    logistics_invoices: (params.scanResult.logisticsInvoices || []) as unknown as Array<Record<string, unknown>>,
  };

  let totalCandidates = 0;
  let totalValidationRejected = 0;

  const validatedQueue: Record<MigrationCollectionName, Array<Record<string, unknown> & { id: string }>> = {
    parties: [],
    vehicles: [],
    drivers: [],
    consignments: [],
    invoices: [],
    lorry_hires: [],
    transactions: [],
    logistics_dockets: [],
    logistics_invoices: [],
  };

  for (const col of MIGRATION_COLLECTION_ORDER) {
    const rawList = candidatesByCol[col] || [];
    const existingKeyMap = existingKeysByCol.get(col)!;
    const batchSeenSet = seenInBatchByCol.get(col)!;

    rawList.forEach((rawItem, idx) => {
      totalCandidates += 1;
      const item = { ...rawItem };
      const naturalKey = computeNaturalKey(col, item);

      if (existingKeyMap.has(naturalKey)) {
        const matchedId = existingKeyMap.get(naturalKey);
        duplicateSkips.push({
          collectionName: col,
          naturalKey,
          reason: 'DUPLICATE_EXISTING',
          matchedExistingId: matchedId,
          displayLabel: String(
            item.cnNo || item.invoiceNo || item.truckNo || item.txCode || item.docketNo || item.docNo || item.name || naturalKey
          ),
        });
        errorLogs.push({
          id: `DUP-EX-${col}-${idx}`,
          timestampIso: new Date().toISOString(),
          severity: 'WARN',
          stage: 'DEDUPE',
          collectionName: col,
          naturalKey,
          code: 'DUPLICATE_EXISTING_SKIPPED',
          message: `Skipped existing live record (${naturalKey}, matched ID ${matchedId}).`,
        });
        return;
      }

      if (batchSeenSet.has(naturalKey)) {
        duplicateSkips.push({
          collectionName: col,
          naturalKey,
          reason: 'DUPLICATE_IN_BATCH',
          displayLabel: String(
            item.cnNo || item.invoiceNo || item.truckNo || item.txCode || item.docketNo || item.docNo || item.name || naturalKey
          ),
        });
        errorLogs.push({
          id: `DUP-BAT-${col}-${idx}`,
          timestampIso: new Date().toISOString(),
          severity: 'WARN',
          stage: 'DEDUPE',
          collectionName: col,
          naturalKey,
          code: 'DUPLICATE_IN_BATCH_SKIPPED',
          message: `Skipped duplicate within incoming FoxPro batch (${naturalKey}).`,
        });
        return;
      }

      const check = validateRecordForFirestoreSchema(col, item);
      if (!check.valid) {
        totalValidationRejected += 1;
        errorLogs.push({
          id: `VAL-${col}-${idx}`,
          timestampIso: new Date().toISOString(),
          severity: 'ERROR',
          stage: 'VALIDATION',
          collectionName: col,
          naturalKey,
          code: 'SCHEMA_VALIDATION_REJECTED',
          message: check.reason || 'Schema validation failed.',
        });
        return;
      }

      batchSeenSet.add(naturalKey);
      const existingExtra =
        item.extra_data && typeof item.extra_data === 'object' && !Array.isArray(item.extra_data)
          ? (item.extra_data as Record<string, unknown>)
          : {};
      const safeId = safeFirestoreDocId(`fox_${col.slice(0, 4)}`, naturalKey, idx + 1);
      validatedQueue[col].push({
        ...item,
        id: safeId,
        extra_data: {
          ...existingExtra,
          foxproMigrationBatchId: batchId,
        },
      });
    });
  }

  // 3. Execute atomic chunked transactions (batches of 500) with continuous rollback manifest logging & UI yield
  const chunkSize = Math.max(1, Math.min(500, params.chunkSize ?? 500));
  const rollbackManifest: MigrationRollbackManifest = {
    ...emptyManifest,
    committedChunks: [],
  };

  let chunkSeq = 0;
  let totalCommitted = 0;

  try {
    for (const col of MIGRATION_COLLECTION_ORDER) {
      const queue = validatedQueue[col];
      for (let i = 0; i < queue.length; i += chunkSize) {
        chunkSeq += 1;
        const slice = queue.slice(i, i + chunkSize);
        await params.adapter.commitChunkTransaction({
          batchId,
          collectionName: col,
          docs: slice,
          chunkIndex: chunkSeq,
        });
        rollbackManifest.committedChunks.push({
          chunkIndex: chunkSeq,
          collectionName: col,
          docIds: slice.map((d) => d.id),
          committedAtIso: new Date().toISOString(),
        });
        committedByCollection[col] += slice.length;
        totalCommitted += slice.length;
        rollbackManifest.totalCreatedDocs += slice.length;
        if (i + chunkSize < queue.length) {
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
        }
      }
    }
  } catch (err) {
    errorLogs.push({
      id: `TX-FAIL-${chunkSeq}`,
      timestampIso: new Date().toISOString(),
      severity: 'FATAL',
      stage: 'TRANSACTION',
      collectionName: 'SYSTEM',
      code: 'TRANSACTION_CHUNK_ABORTED',
      message: err instanceof Error ? err.message : 'Transaction failed during commit.',
    });

    const autoRollbackResult = await rollbackMigrationBatch(params.adapter, rollbackManifest);
    errorLogs.push(...autoRollbackResult.logs);

    return {
      batchId,
      mode: params.mode,
      status: 'ROLLED_BACK_ON_ERROR',
      executedAtIso: nowIso,
      liveDataTouched: false,
      savedToFirestore: false,
      preFlightGate,
      backupProofUsed: params.backupProof,
      totalCandidates,
      totalCommitted: 0,
      totalSkippedDuplicates: duplicateSkips.length,
      totalValidationRejected,
      committedByCollection: {
        parties: 0,
        vehicles: 0,
        drivers: 0,
        consignments: 0,
        invoices: 0,
        lorry_hires: 0,
        transactions: 0,
        logistics_dockets: 0,
        logistics_invoices: 0,
      },
      duplicateSkips,
      errorLogs,
      rollbackManifest,
      autoRollbackResult,
      manualRollbackResult: null,
      preRunChecksum: preDigest.checksum,
      postRunChecksum: autoRollbackResult.postRollbackChecksum,
    };
  }

  const afterCollections = await params.adapter.readAllCollections();
  const postDigest = computeCollectionsChecksum(afterCollections);
  const isLive = params.adapter.adapterMode === 'LIVE_ERP_FIRESTORE';

  errorLogs.push({
    id: 'TX-COMPLETE',
    timestampIso: new Date().toISOString(),
    severity: 'INFO',
    stage: 'TRANSACTION',
    collectionName: 'SYSTEM',
    code: 'MIGRATION_BATCH_COMMITTED',
    message: `Committed ${totalCommitted} non-duplicate record(s) across ${chunkSeq} atomic chunk(s) to ${params.adapter.adapterMode}.`,
  });

  return {
    batchId,
    mode: params.mode,
    status: 'COMPLETED',
    executedAtIso: nowIso,
    liveDataTouched: isLive,
    savedToFirestore: isLive,
    preFlightGate,
    backupProofUsed: params.backupProof,
    totalCandidates,
    totalCommitted,
    totalSkippedDuplicates: duplicateSkips.length,
    totalValidationRejected,
    committedByCollection,
    duplicateSkips,
    errorLogs,
    rollbackManifest,
    autoRollbackResult: null,
    manualRollbackResult: null,
    preRunChecksum: preDigest.checksum,
    postRunChecksum: postDigest.checksum,
  };
}

/**
 * Deterministic isolated test dataset for STEP 29 Sandbox Migration Engine verification.
 * Includes duplicate rows, valid rows, and an invalid missing-date CN row to exercise every guard.
 */
export function buildSyntheticMigrationTestPayload(ownerUid: string): {
  existingBaseline: MigrationDatasetInput;
  scanCandidate: MigrationDatasetInput;
} {
  const safeUid = ownerUid && ownerUid.length >= 6 ? ownerUid : 'drc_sandbox_test_uid';

  const existingBaseline: MigrationDatasetInput = {
    parties: [
      {
        id: 'existing_p1',
        name: 'TATA STEEL LTD',
        partyType: 'Consignor',
        openingBalance: 0,
        currentBalance: 12000,
        balanceType: 'Dr',
        ownerUid: safeUid,
      },
    ],
    consignments: [
      {
        id: 'existing_cn1',
        cnNo: 'SIM-CN-1001',
        cnDate: '2026-04-02',
        financialYear: 'FY 2026-27',
        consignorName: 'TATA STEEL LTD',
        consigneeName: 'JSW STEEL LTD',
        truckNo: 'WB11C4321',
        fromCity: 'KOLKATA',
        toCity: 'RAIPUR',
        totalFreight: 18500,
        billed: false,
        packages: '10',
        particulars: 'COILS',
        ratePerUnit: 18500,
        nettWeight: 10,
        grossWeight: 10,
        chargedWeight: 10,
        loadingCharge: 0,
        unloadingCharge: 0,
        returnLorryCharge: 0,
        sttCharge: 0,
        otherCharge: 0,
        ownerUid: safeUid,
      } as unknown as ConsignmentNote,
    ],
    vehicles: [],
    drivers: [],
    invoices: [],
    lorryHires: [],
    transactions: [],
    logisticsDockets: [],
    logisticsInvoices: [],
  };

  const scanCandidate: MigrationDatasetInput = {
    parties: [
      // Duplicate of existing baseline
      {
        id: 'cand_p_dup',
        name: 'TATA STEEL LTD',
        partyType: 'Consignor',
        openingBalance: 0,
        currentBalance: 0,
        balanceType: 'Dr',
        ownerUid: safeUid,
      },
      // Net new party
      {
        id: 'cand_p_new',
        name: 'BHARAT ALUMINIUM CO',
        partyType: 'Consignor',
        openingBalance: 5000,
        currentBalance: 5000,
        balanceType: 'Dr',
        ownerUid: safeUid,
      },
    ],
    vehicles: [
      {
        id: 'cand_v1',
        truckNo: 'WB23Z8899',
        ownerName: 'SHARMA LOGISTICS',
        ownerUid: safeUid,
      } as Vehicle,
      // Duplicate within batch
      {
        id: 'cand_v1_dup',
        truckNo: 'WB-23-Z-8899',
        ownerName: 'SHARMA LOGISTICS',
        ownerUid: safeUid,
      } as Vehicle,
    ],
    drivers: [
      {
        id: 'cand_d1',
        name: 'RAMESH YADAV',
        dlNo: 'WB012026000999',
        dlExpiry: '2030-05-01',
        ownerUid: safeUid,
      },
    ],
    consignments: [
      // Duplicate of existing CN
      {
        id: 'cand_cn_dup',
        cnNo: 'SIM-CN-1001',
        cnDate: '2026-04-02',
        financialYear: 'FY 2026-27',
        consignorName: 'TATA STEEL LTD',
        consigneeName: 'JSW STEEL LTD',
        truckNo: 'WB11C4321',
        fromCity: 'KOLKATA',
        toCity: 'RAIPUR',
        totalFreight: 18500,
        billed: false,
        ownerUid: safeUid,
      } as unknown as ConsignmentNote,
      // Net new valid CN
      {
        id: 'cand_cn_new',
        cnNo: 'SIM-CN-1002',
        cnDate: '2026-04-08',
        financialYear: 'FY 2026-27',
        consignorName: 'BHARAT ALUMINIUM CO',
        consigneeName: 'HINDALCO',
        truckNo: 'WB23Z8899',
        fromCity: 'KORBA',
        toCity: 'HOWRAH',
        totalFreight: 24000,
        billed: false,
        ownerUid: safeUid,
      } as unknown as ConsignmentNote,
      // Validation error test row (missing cnDate)
      {
        id: 'cand_cn_bad',
        cnNo: 'SIM-CN-ERR',
        cnDate: '',
        financialYear: 'FY 2026-27',
        consignorName: 'BHARAT ALUMINIUM CO',
        consigneeName: 'HINDALCO',
        truckNo: 'WB23Z8899',
        fromCity: 'KORBA',
        toCity: 'HOWRAH',
        totalFreight: 9000,
        billed: false,
        ownerUid: safeUid,
      } as unknown as ConsignmentNote,
    ],
    invoices: [],
    lorryHires: [],
    transactions: [],
    logisticsDockets: [],
    logisticsInvoices: [],
  };

  return { existingBaseline, scanCandidate };
}

export function buildMigrationEngineReportText(res: MigrationExecutionResult): string {
  const lines: string[] = [
    '====================================================================',
    'DOLPHIN ROAD CARRIERS ERP — FOXPRO MIGRATION ENGINE EXECUTION LOG',
    '====================================================================',
    `Batch ID                : ${res.batchId}`,
    `Execution Mode          : ${res.mode}`,
    `Final Status            : ${res.status}`,
    `Executed At             : ${res.executedAtIso}`,
    `Live Data Touched       : ${res.liveDataTouched ? 'YES' : 'NO (SANDBOX / BLOCKED)'}`,
    `Saved To Firestore      : ${res.savedToFirestore ? 'YES' : 'NO'}`,
    `Pre-Run Checksum        : ${res.preRunChecksum}`,
    `Post-Run Checksum       : ${res.postRunChecksum}`,
    `Pre-Flight Can Run Live : ${res.preFlightGate.canRunRealMigration ? 'READY' : 'LOCKED'}`,
    `Backup Proof            : ${res.backupProofUsed ? `${res.backupProofUsed.backupId} (SHA-256 ${res.backupProofUsed.sha256})` : 'NONE'}`,
    '',
    '--- SUMMARY ---',
    `Candidates Evaluated    : ${res.totalCandidates}`,
    `Atomic Records Committed: ${res.totalCommitted}`,
    `Duplicate Skips         : ${res.totalSkippedDuplicates}`,
    `Validation Rejected     : ${res.totalValidationRejected}`,
    '',
    '--- COLLECTION COMMITS ---',
    ...MIGRATION_COLLECTION_ORDER.map(
      (col) => `• ${col.padEnd(20)}: ${res.committedByCollection[col] || 0}`
    ),
    '',
    '--- DUPLICATE PROTECTIONS ---',
    ...(res.duplicateSkips.length === 0
      ? ['• None']
      : res.duplicateSkips.map(
          (d) => `• [${d.reason}] ${d.collectionName} -> ${d.displayLabel} (${d.naturalKey})`
        )),
    '',
    '--- ERROR & TRANSACTION LOG ---',
    ...res.errorLogs.map(
      (e) => `[${e.severity}] [${e.stage}] ${e.collectionName} (${e.code}): ${e.message}`
    ),
  ];

  if (res.autoRollbackResult) {
    lines.push(
      '',
      '--- AUTOMATIC ROLLBACK ---',
      `Chunks Reverted         : ${res.autoRollbackResult.revertedChunks}`,
      `Docs Removed            : ${res.autoRollbackResult.removedDocCount}`,
      `Checksum Restored Exact : ${res.autoRollbackResult.checksumRestoredExact ? 'YES' : 'NO'}`
    );
  }
  if (res.manualRollbackResult) {
    lines.push(
      '',
      '--- MANUAL ROLLBACK ---',
      `Chunks Reverted         : ${res.manualRollbackResult.revertedChunks}`,
      `Docs Removed            : ${res.manualRollbackResult.removedDocCount}`,
      `Checksum Restored Exact : ${res.manualRollbackResult.checksumRestoredExact ? 'YES' : 'NO'}`
    );
  }
  return lines.join('\n');
}

export interface ResyncRepairOutput {
  changedConsignments: ConsignmentNote[];
  changedLorryHires: LorryHire[];
  totalConsignmentsScanned: number;
  totalLorryHiresScanned: number;
  importedLorryHiresFromCacheCount: number;
  matchedCacheTablesCount: number;
  linkedPairsCount: number;
  weightFreightRepairedCount: number;
  cityPinRepairedCount: number;
  kantaInsuranceEwbRepairedCount: number;
  bankAutoFilledCount: number;
  rawTablesUsedCount: number;
}

function normEngineColKey(k: string): string {
  return String(k || '')
    .trim()
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase();
}

function pickCachedStr(row: Record<string, unknown>, keys: string[]): string {
  const entries = Object.entries(row);
  for (const k of keys) {
    const target = normEngineColKey(k);
    for (const [rk, rv] of entries) {
      if (normEngineColKey(rk) === target && rv !== undefined && rv !== null) {
        const s = String(rv).trim().replace(/\s+/g, ' ');
        if (s !== '') return s;
      }
    }
  }
  for (const k of keys) {
    const target = normEngineColKey(k);
    if (target.length < 4) continue;
    for (const [rk, rv] of entries) {
      const nk = normEngineColKey(rk);
      if ((nk.startsWith(target) || nk.endsWith(target)) && rv !== undefined && rv !== null) {
        const s = String(rv).trim().replace(/\s+/g, ' ');
        if (s !== '') return s;
      }
    }
  }
  return '';
}

function pickCachedNum(row: Record<string, unknown>, keys: string[]): number {
  const raw = pickCachedStr(row, keys);
  if (!raw) return 0;
  const cleaned = raw.replace(/[^0-9.\-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function normCachedOptionalDate(raw: string): string {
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

function normCachedTruck(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function normCachedPartyKey(raw: unknown): string {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function normCachedCnVariants(raw: unknown): string[] {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return [];
  const alnum = s.replace(/[^A-Z0-9]/g, '');
  if (!alnum) return [];
  const out = new Set<string>([alnum]);
  const noZeros = alnum.replace(/^([A-Z]*)0+(\d+)$/, '$1$2');
  if (noZeros) out.add(noZeros);
  const digits = alnum.replace(/^[A-Z]+/, '');
  if (digits.length >= 2) {
    out.add(digits);
    out.add(digits.replace(/^0+/, '') || digits);
  }
  return Array.from(out);
}

function isCachedChallanHireLorryMemoTable(table: RawDbfTableDump): boolean {
  const leaf = (
    String(table.fileName || '')
      .split(/[\\/]/)
      .pop() || ''
  ).toLowerCase();
  const kind = String(table.tableKind || '').toLowerCase();
  if (!leaf && !kind) return false;

  // Exclude unrelated master / voucher / invoice / credit-debit note / booking tables
  if (
    /^(head|marparty|party|cust|group|grpmast|desmast|station|item|opbal|ledger|ledg|trn|trnmast|vouch|voucher|bilmast|billmast|marbill|inv|invoice|taxinv|cnote|dnote|crnote|drnote|creditnote|debitnote|courtran|cnmast|cnnote|cnbook|bilty|lrmast|lrbook|lrtran|ownrmast|owner|drvrmast|driver|brkr|broker|courvhl|vhmain|vehicle).*\.dbf$/i.test(
      leaf
    ) &&
    !/challan|challant|lhire|lorryhire/i.test(leaf)
  ) {
    return false;
  }

  const fieldSet = new Set(
    (table.fields && table.fields.length > 0
      ? table.fields
      : Object.keys((table.rows && table.rows[0]) || {})
    ).map((f) => normEngineColKey(f))
  );

  const hasStrongDispatchOrHireField = [
    'chlnno',
    'challanno',
    'challan',
    'memono',
    'hireno',
    'vhlno',
    'truckno',
    'lorryno',
    'vehicleno',
    'vehno',
    'hireamt',
    'lorryhire',
    'grosshire',
    'hire',
    'advamt',
    'advance',
    'ownrname',
    'ownername',
    'owner',
    'cnno',
    'lrno',
  ].some((k) => fieldSet.has(k));

  if (kind.includes('challan') || /challan|challant|chln|lhire|lorryhire/i.test(leaf)) {
    return (table.rows || []).length > 0;
  }

  if (
    kind.includes('hire') ||
    kind.includes('lorry') ||
    kind.includes('memo') ||
    /(?:hire|lorry|memo)/i.test(leaf)
  ) {
    return (table.rows || []).length > 0 && hasStrongDispatchOrHireField;
  }

  return false;
}

function enrichMastersFromCachedRawTables(params: {
  parties: Party[];
  drivers: Driver[];
  rawTables: RawDbfTableDump[];
}): {
  parties: Party[];
  drivers: Driver[];
  ownerByTruck: Map<string, string>;
} {
  const parties: Party[] = [...params.parties];
  const drivers: Driver[] = [...params.drivers];
  const ownerByTruck = new Map<string, string>();
  const partySeen = new Set(parties.map((p) => `${normCachedPartyKey(p.name)}|${p.bankAccountNo || ''}`));
  const driverSeen = new Set(drivers.map((d) => `${normCachedPartyKey(d.name)}|${d.bankAccountNo || ''}`));

  for (const t of params.rawTables) {
    const leaf = (
      String(t.fileName || '')
        .split(/[\\/]/)
        .pop() || ''
    ).toLowerCase();
    const kind = String(t.tableKind || '').toLowerCase();
    const isMasterTable =
      kind.includes('owner') ||
      kind.includes('party') ||
      kind.includes('broker') ||
      kind.includes('driver') ||
      kind.includes('vehicle') ||
      /(?:head|marparty|party|cust|owner|ownrmast|broker|brkr|driver|drvrmast|vhl|veh|truck)/i.test(leaf);
    if (!isMasterTable) continue;

    for (const row of t.rows || []) {
      if (row.__deleted === true || row.__deleted === '*') continue;
      const trk = normCachedTruck(extractRealTruckNoFromRow(row));
      const ownerFromVhl = pickCachedStr(row, ['ownrname', 'ownername', 'owner', 'oname', 'ownname']);
      if (trk && ownerFromVhl && !ownerByTruck.has(trk)) {
        ownerByTruck.set(trk, ownerFromVhl);
      }

      const bankName = pickCachedStr(row, ['bankname', 'bank', 'ownbank', 'paybank', 'bname']);
      const bankAccountNo = pickCachedStr(row, ['bankac', 'bankacno', 'acno', 'accountno', 'ownacno']);
      const bankIfsc = pickCachedStr(row, ['ifsc', 'ifsccode', 'bankifsc', 'ownifsc']).toUpperCase();
      const name = pickCachedStr(row, ['ownrname', 'ownername', 'name', 'pname', 'hname', 'partyname', 'bname', 'brkrname', 'drvname', 'drvrname', 'drivername']);
      const partyCode = pickCachedStr(row, ['owncd', 'ocode', 'hcode', 'pcode', 'code', 'bcode', 'dcode']).toUpperCase();

      if (name && (bankName || bankAccountNo || bankIfsc || partyCode)) {
        const isOwner = kind.includes('owner') || /own/i.test(leaf) || Boolean(pickCachedStr(row, ['ownrname', 'ownername', 'owncd']));
        const isDriver = kind.includes('driver') || /drv|driver/i.test(leaf);
        if (isDriver) {
          const dKey = `${normCachedPartyKey(name)}|${bankAccountNo}`;
          if (!driverSeen.has(dKey)) {
            driverSeen.add(dKey);
            drivers.push({
              id: `cache_drv_${drivers.length + 1}`,
              name,
              dlNo: pickCachedStr(row, ['dlno', 'drvdl', 'licno']),
              dlExpiry: '',
              phone: pickCachedStr(row, ['mobile', 'mob', 'phone', 'ph', 'drvmob']),
              ownerUid: '',
              ...(bankName ? { bankName } : {}),
              ...(bankAccountNo ? { bankAccountNo } : {}),
              ...(bankIfsc ? { bankIfsc } : {}),
            });
          }
        } else {
          const pKey = `${normCachedPartyKey(name)}|${bankAccountNo}`;
          if (!partySeen.has(pKey)) {
            partySeen.add(pKey);
            parties.push({
              id: `cache_pty_${parties.length + 1}`,
              name,
              partyType: isOwner ? 'TruckOwner' : 'Customer',
              address: '',
              gstin: pickCachedStr(row, ['gstin', 'gstno']),
              pan: pickCachedStr(row, ['pan', 'panno']),
              openingBalance: 0,
              currentBalance: 0,
              balanceType: 'Cr',
              ownerUid: '',
              ...(partyCode ? { partyCode } : {}),
              ...(bankName ? { bankName } : {}),
              ...(bankAccountNo ? { bankAccountNo } : {}),
              ...(bankIfsc ? { bankIfsc } : {}),
            });
          }
        }
      }
    }
  }

  return { parties, drivers, ownerByTruck };
}

function importLorryHiresFromCachedDbfTables(params: {
  existingLorryHires: LorryHire[];
  rawTables: RawDbfTableDump[];
  parties: Party[];
  drivers: Driver[];
  ownerByTruck: Map<string, string>;
  ownerUid?: string;
}): {
  mergedLorryHires: LorryHire[];
  importedIds: string[];
  matchedCacheTablesCount: number;
} {
  const mergedLorryHires: LorryHire[] = [...params.existingLorryHires];
  const importedIds: string[] = [];

  const partyByCode = new Map<string, Party>();
  const partyByNormName = new Map<string, Party>();
  const ownerByNormName = new Map<string, Party>();
  const driverByNormName = new Map<string, Driver>();

  for (const p of params.parties) {
    if (p.partyCode) {
      const uc = String(p.partyCode).trim().toUpperCase();
      if (!partyByCode.has(uc) || (!partyByCode.get(uc)?.bankAccountNo && p.bankAccountNo)) {
        partyByCode.set(uc, p);
      }
    }
    if (p.name) {
      const k = normCachedPartyKey(p.name);
      if (!partyByNormName.has(k) || (!partyByNormName.get(k)?.bankAccountNo && p.bankAccountNo)) {
        partyByNormName.set(k, p);
      }
      if (
        p.partyType === 'TruckOwner' &&
        (!ownerByNormName.has(k) || (!ownerByNormName.get(k)?.bankAccountNo && p.bankAccountNo))
      ) {
        ownerByNormName.set(k, p);
      }
    }
  }
  for (const d of params.drivers) {
    if (d.name) {
      const k = normCachedPartyKey(d.name);
      if (!driverByNormName.has(k) || (!driverByNormName.get(k)?.bankAccountNo && d.bankAccountNo)) {
        driverByNormName.set(k, d);
      }
    }
  }

  const existingIndexById = new Map<string, number>();
  const existingIndexByChallanTruckDate = new Map<string, number>();
  const existingIndexByCnTruck = new Map<string, number>();
  const existingIndexByCnDate = new Map<string, number>();

  const registerExistingKeys = (lh: LorryHire, idx: number) => {
    if (lh.id && !existingIndexById.has(lh.id)) {
      existingIndexById.set(lh.id, idx);
    }
    const ed = (lh.extra_data && typeof lh.extra_data === 'object' ? lh.extra_data : {}) as Record<string, unknown>;
    const challanNo = String(lh.receiptChallanNo || ed.challanNo || ed.chlnno || ed.memono || '').trim().toUpperCase();
    const trk = normCachedTruck(lh.truckNo);
    const dt = String(lh.cnDate || '').trim();
    if (challanNo && !existingIndexByChallanTruckDate.has(`${challanNo}|${trk}|${dt}`)) {
      existingIndexByChallanTruckDate.set(`${challanNo}|${trk}|${dt}`, idx);
    }
    for (const c of [lh.cnNo, ...(lh.linkedCnNos || [])]) {
      if (!c || /^(CHLN|MEMO|HIRE)-/i.test(c)) continue;
      for (const cnVar of normCachedCnVariants(c)) {
        if (trk && !existingIndexByCnTruck.has(`${cnVar}|${trk}`)) {
          existingIndexByCnTruck.set(`${cnVar}|${trk}`, idx);
        }
        if (dt && !existingIndexByCnDate.has(`${cnVar}|${dt}`)) {
          existingIndexByCnDate.set(`${cnVar}|${dt}`, idx);
        }
      }
    }
  };

  mergedLorryHires.forEach((lh, idx) => registerExistingKeys(lh, idx));

  const matchedTables = params.rawTables.filter((t) => isCachedChallanHireLorryMemoTable(t));
  let matchedCacheTablesCount = matchedTables.length;

  for (const table of matchedTables) {
    const tableSlug = String(table.fileName || 'challan').replace(/[^a-zA-Z0-9]+/g, '_').toLowerCase();
    const folderFyHint = normalizeFyLabel(table.detectedFy || '');

    (table.rows || []).forEach((row, idx) => {
      if (row.__deleted === true || row.__deleted === '*') return;

      const rawCnField = pickCachedStr(row, ['cnno', 'lrno', 'biltyno', 'grno', 'cno', 'docno']);
      const rawMultiCnStr = pickCachedStr(row, ['linkedcnnos', 'cnnos', 'lrnos', 'biltynos', 'cns']);
      const splitCns = `${rawCnField}${rawMultiCnStr ? `,${rawMultiCnStr}` : ''}`
        .split(/[,;|]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      const challanNo = pickCachedStr(row, ['chlnno', 'challanno', 'memono', 'hireno', 'recchlno', 'rcptchno', 'advchlno', 'rctno']);
      const extractedTruck = extractRealTruckNoFromRow(row) || pickCachedStr(row, ['vhlno', 'truckno', 'lorryno', 'vehicleno', 'vehno']);
      const truckNo = normCachedTruck(extractedTruck) || '-';
      const cnDate = normCachedOptionalDate(pickCachedStr(row, ['chlndt', 'hiredate', 'memodt', 'cndate', 'date', 'dt']));
      const resolvedFy =
        normalizeFyLabel(pickCachedStr(row, ['fy', 'finyear', 'year']) || String(row.vfp_fy || '')) ||
        tryResolveFinancialYearFromDate(cnDate) ||
        folderFyHint ||
        'FY 2025-26';

      const cnNo = splitCns[0] || (challanNo ? `CHLN-${challanNo}` : `CHLN-${idx + 1}`);
      const linkedCnNos = Array.from(new Set([cnNo, ...splitCns])).slice(0, 50);

      const rawOwner = pickCachedStr(row, ['ownrname', 'owner', 'oname', 'ownername', 'ownname', 'owncd', 'ocode', 'party']);
      const ownerLookup =
        partyByCode.get(rawOwner.trim().toUpperCase()) ||
        ownerByNormName.get(normCachedPartyKey(rawOwner)) ||
        partyByNormName.get(normCachedPartyKey(rawOwner));
      const ownerName =
        ownerLookup?.name ||
        rawOwner ||
        params.ownerByTruck.get(normCachedTruck(truckNo)) ||
        '';
      const ownerParty =
        ownerLookup ||
        ownerByNormName.get(normCachedPartyKey(ownerName)) ||
        partyByNormName.get(normCachedPartyKey(ownerName));

      const rawBroker = pickCachedStr(row, ['bname', 'broker', 'brkrname', 'brokername', 'bcode']);
      const brokerLookup =
        partyByCode.get(rawBroker.trim().toUpperCase()) ||
        partyByNormName.get(normCachedPartyKey(rawBroker));
      const brokerName = brokerLookup?.name || rawBroker || '';

      const driverName = pickCachedStr(row, ['drvrname', 'drvname', 'drivername', 'driver', 'drv']);
      const driverMobile = pickCachedStr(row, ['drvmob', 'drvrph', 'drvphone', 'drivermob', 'driverph', 'dmob']);
      const driverDlNo = pickCachedStr(row, ['dlno', 'drvdl', 'drivdl', 'licno']);
      const driverRec = driverByNormName.get(normCachedPartyKey(driverName));

      const weightMt = pickCachedNum(row, ['nett', 'netwt', 'netwght', 'wt', 'weight', 'wtmt', 'chgwt', 'chargedwt']);
      const ratePerUnit = roundPaise(pickCachedNum(row, ['rate', 'hirerate', 'frtrate', 'rateamt', 'ratemt', 'perton']));
      const rateMode = pickCachedStr(row, ['ratemode', 'ratetype', 'basis']);
      const explicitHireAmt = roundPaise(
        pickCachedNum(row, ['hireamt', 'lorryhire', 'grosshire', 'hire', 'freight', 'frtamt', 'totalamt', 'netamt', 'amount'])
      );
      const hireAmount =
        explicitHireAmt > 0
          ? explicitHireAmt
          : ratePerUnit > 0
            ? roundPaise(/fixed|lump/i.test(rateMode) ? ratePerUnit : (weightMt || 1) * ratePerUnit)
            : 0;

      const commissionAmount = roundPaise(pickCachedNum(row, ['commamt', 'commission', 'brokercomm', 'comm']));
      const loadingCharge = roundPaise(pickCachedNum(row, ['loading', 'ldchg', 'loadchg', 'hamali']));
      const unloadingCharge = roundPaise(pickCachedNum(row, ['unloading', 'ulchg', 'unloadchg', 'ulamt']));
      const parkingCharge = roundPaise(pickCachedNum(row, ['parking', 'parkchg', 'parkamt']));
      const kataCharge = roundPaise(pickCachedNum(row, ['kata', 'katachg', 'kanta', 'kantachg']));
      const detentionCharge = roundPaise(pickCachedNum(row, ['detention', 'detamt', 'detentionchg', 'detn']));
      const haltingCharge = roundPaise(pickCachedNum(row, ['halting', 'haltamt', 'haltchg', 'halt']));
      const shortageCharge = roundPaise(pickCachedNum(row, ['shortage', 'shortamt', 'shortchg']));
      const damageCharge = roundPaise(pickCachedNum(row, ['damage', 'damamt', 'dmgchg']));
      const tdsAmount = roundPaise(pickCachedNum(row, ['tds', 'tdsamt', 'paytdsamt']));

      const directAdvancePaid = roundPaise(pickCachedNum(row, ['advamt', 'advance', 'adv', 'advpaid']));
      const extraAdvanceAmt = roundPaise(pickCachedNum(row, ['extadv', 'extraadv', 'adv2amt', 'addladv', 'secadv']));
      const receiptChallanNo = challanNo;
      const receiptChallanDate = normCachedOptionalDate(pickCachedStr(row, ['recchldt', 'rcptchdt', 'advdt', 'advdate']));
      const balancePaidAmt = roundPaise(pickCachedNum(row, ['balpaid', 'balpaidamt', 'finalpaid', 'finpaid', 'balamtpaid']));

      // Skip blank structural rows with no identifier and no monetary figure
      if (
        (!splitCns.length && !challanNo && truckNo === '-') &&
        hireAmount === 0 &&
        directAdvancePaid === 0
      ) {
        return;
      }

      const rowBankName = pickCachedStr(row, ['bankname', 'bank', 'paybank', 'ownbank']);
      const rowBankAcNo = pickCachedStr(row, ['bankac', 'acno', 'accountno', 'bankacno', 'ownacno']);
      const rowBankIfsc = pickCachedStr(row, ['ifsc', 'ifsccode', 'bankifsc', 'ownifsc']).toUpperCase();

      const buildAdvanceWithBank = (adv: LorryAdvanceRow): LorryAdvanceRow => {
        const meta =
          adv.payeeType === 'Broker'
            ? brokerLookup || ownerParty
            : adv.payeeType === 'Driver'
              ? driverRec || ownerParty
              : ownerParty;
        const bName = meta?.bankName || rowBankName || '';
        const bAc = meta?.bankAccountNo || rowBankAcNo || '';
        const bIfsc = (meta?.bankIfsc || rowBankIfsc || '').toUpperCase();
        return {
          ...adv,
          holderName: adv.holderName || adv.accountName || meta?.name || ownerName || '',
          ...(bName ? { bankName: bName } : {}),
          ...(bAc ? { bankAccountNo: bAc } : {}),
          ...(bIfsc ? { bankIfsc: bIfsc } : {}),
        };
      };

      const advances: LorryAdvanceRow[] = [];
      const ownSplitAmt = roundPaise(pickCachedNum(row, ['ownadv', 'owneradv', 'ownadvamt']));
      if (ownSplitAmt > 0) {
        advances.push(
          buildAdvanceWithBank({
            payeeType: 'Lorry Owner',
            accountName: ownerName || 'Lorry Owner',
            refNo: pickCachedStr(row, ['ownadvref', 'owneradvref']) || receiptChallanNo,
            advanceDate: normCachedOptionalDate(pickCachedStr(row, ['ownadvdt', 'owneradvdt'])) || receiptChallanDate || cnDate,
            mode: pickCachedStr(row, ['ownadvmode', 'owneradvmode']) || 'NEFT',
            amount: ownSplitAmt,
          })
        );
      }
      const brkSplitAmt = roundPaise(pickCachedNum(row, ['brkadv', 'brokeradv', 'brkadvamt']));
      if (brkSplitAmt > 0) {
        advances.push(
          buildAdvanceWithBank({
            payeeType: 'Broker',
            accountName: brokerName || 'Broker',
            refNo: pickCachedStr(row, ['brkadvref', 'brokeradvref']) || receiptChallanNo,
            advanceDate: normCachedOptionalDate(pickCachedStr(row, ['brkadvdt', 'brokeradvdt'])) || receiptChallanDate || cnDate,
            mode: pickCachedStr(row, ['brkadvmode', 'brokeradvmode']) || 'NEFT',
            amount: brkSplitAmt,
          })
        );
      }
      const drvSplitAmt = roundPaise(pickCachedNum(row, ['drvadv', 'driveradv', 'drvadvamt']));
      if (drvSplitAmt > 0) {
        advances.push(
          buildAdvanceWithBank({
            payeeType: 'Driver',
            accountName: driverName || 'Driver',
            refNo: pickCachedStr(row, ['drvadvref', 'driveradvref']) || receiptChallanNo,
            advanceDate: normCachedOptionalDate(pickCachedStr(row, ['drvadvdt', 'driveradvdt'])) || receiptChallanDate || cnDate,
            mode: pickCachedStr(row, ['drvadvmode', 'driveradvmode']) || 'Cash',
            amount: drvSplitAmt,
          })
        );
      }
      const advancePaid = directAdvancePaid > 0 ? directAdvancePaid : roundPaise(advances.reduce((s, a) => s + a.amount, 0));
      if (advances.length === 0 && advancePaid > 0) {
        advances.push(
          buildAdvanceWithBank({
            payeeType: ownerName ? 'Lorry Owner' : brokerName ? 'Broker' : 'Driver',
            accountName: ownerName || brokerName || driverName || 'Lorry Owner',
            refNo: pickCachedStr(row, ['advrefno', 'advutr']) || receiptChallanNo,
            advanceDate: receiptChallanDate || cnDate,
            mode: pickCachedStr(row, ['advmode', 'advpaymode']) || 'NEFT',
            amount: advancePaid,
          })
        );
      }

      const fromPinRaw = pickCachedStr(row, ['frompin', 'origpin', 'opin']);
      const toPinRaw = pickCachedStr(row, ['topin', 'destpin', 'dpin', 'pincode', 'pin']);
      const fromPinInfo = resolveIndianPinCityState(fromPinRaw);
      const toPinInfo = resolveIndianPinCityState(toPinRaw);
      const rawFromCity = pickCachedStr(row, ['fromcity', 'from', 'origin']);
      const rawToCity = pickCachedStr(row, ['tocity', 'destname', 'destination', 'station', 'stnname', 'place', 'dest', 'to']);
      const fromCity = (!isDeliveryFlagPlaceholder(rawFromCity) ? rawFromCity : '') || fromPinInfo.city || 'KOLKATA';
      const toCity = (!isDeliveryFlagPlaceholder(rawToCity) ? rawToCity : '') || toPinInfo.city || '';

      const grossWithDet = roundPaise(hireAmount + detentionCharge + haltingCharge);
      const totalDeductions = roundPaise(
        advancePaid +
          extraAdvanceAmt +
          commissionAmount +
          loadingCharge +
          unloadingCharge +
          parkingCharge +
          kataCharge +
          shortageCharge +
          damageCharge +
          tdsAmount
      );
      const balancePayable = roundPaise(Math.max(0, grossWithDet - totalDeductions - balancePaidAmt));
      const remarks = pickCachedStr(row, ['remarks', 'remark', 'rem', 'narration', 'note']);

      const docId = `dbf_lh_cached_${tableSlug}_${idx}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);

      // Check for an already-existing matching LorryHire record
      let matchedIdx: number | undefined = existingIndexById.get(docId);
      if (matchedIdx === undefined && challanNo) {
        matchedIdx = existingIndexByChallanTruckDate.get(`${challanNo.toUpperCase()}|${normCachedTruck(truckNo)}|${cnDate}`);
      }
      if (matchedIdx === undefined && splitCns.length > 0) {
        for (const c of splitCns) {
          for (const cnVar of normCachedCnVariants(c)) {
            if (truckNo !== '-') {
              const hit = existingIndexByCnTruck.get(`${cnVar}|${normCachedTruck(truckNo)}`);
              if (hit !== undefined) {
                matchedIdx = hit;
                break;
              }
            }
            if (cnDate) {
              const hitDt = existingIndexByCnDate.get(`${cnVar}|${cnDate}`);
              if (hitDt !== undefined) {
                matchedIdx = hitDt;
                break;
              }
            }
          }
          if (matchedIdx !== undefined) break;
        }
      }

      if (matchedIdx !== undefined) {
        const cur = mergedLorryHires[matchedIdx];
        const curEd = (cur.extra_data && typeof cur.extra_data === 'object' ? cur.extra_data : {}) as Record<string, unknown>;
        mergedLorryHires[matchedIdx] = {
          ...cur,
          ...(cur.truckNo === '-' && truckNo !== '-' ? { truckNo } : {}),
          ...(!cur.ownerName && ownerName ? { ownerName } : {}),
          ...(!cur.brokerName && brokerName ? { brokerName } : {}),
          ...(!cur.driverName && driverName ? { driverName } : {}),
          ...(!cur.driverMobile && driverMobile ? { driverMobile } : {}),
          ...(!cur.driverDlNo && driverDlNo ? { driverDlNo } : {}),
          ...(!cur.receiptChallanNo && receiptChallanNo ? { receiptChallanNo } : {}),
          ...(!cur.hireAmount && hireAmount > 0 ? { hireAmount } : {}),
          ...(!cur.advancePaid && advancePaid > 0 ? { advancePaid } : {}),
          ...((!cur.advances || cur.advances.length === 0) && advances.length > 0 ? { advances, hasMultiAdvance: advances.length > 1 } : {}),
          extra_data: {
            ...curEd,
            ...(challanNo && !curEd.challanNo ? { challanNo } : {}),
            ...(ownerParty?.bankName && !curEd.ownerBankName ? { ownerBankName: ownerParty.bankName } : {}),
            ...(ownerParty?.bankAccountNo && !curEd.ownerBankAccountNo ? { ownerBankAccountNo: ownerParty.bankAccountNo } : {}),
            ...(ownerParty?.bankIfsc && !curEd.ownerBankIfsc ? { ownerBankIfsc: ownerParty.bankIfsc } : {}),
          },
        };
        return;
      }

      const podDt = normCachedOptionalDate(pickCachedStr(row, ['poddt', 'poddate', 'recdt']));
      const newLh: LorryHire = {
        id: docId,
        cnNo,
        ...(linkedCnNos.length > 1 ? { linkedCnNos } : {}),
        cnDate,
        financialYear: resolvedFy,
        division: String(row.vfp_division || 'FTL'),
        truckNo,
        ...(ownerName ? { ownerName } : {}),
        ...(brokerName ? { brokerName } : {}),
        ...(driverName ? { driverName } : {}),
        ...(driverMobile ? { driverMobile } : {}),
        ...(driverDlNo ? { driverDlNo } : {}),
        fromCity,
        ...(fromPinInfo.pin || fromPinRaw ? { fromPinCode: fromPinInfo.pin || fromPinRaw } : {}),
        toCity,
        ...(toPinInfo.pin || toPinRaw ? { toPinCode: toPinInfo.pin || toPinRaw } : {}),
        ...(weightMt > 0 ? { weightMt } : {}),
        ...(ratePerUnit > 0 ? { ratePerUnit } : {}),
        ...(rateMode ? { rateMode } : {}),
        hireAmount,
        advancePaid,
        ...(extraAdvanceAmt > 0 ? { extraAdvanceAmt } : {}),
        ...(receiptChallanNo ? { receiptChallanNo } : {}),
        ...(receiptChallanDate ? { receiptChallanDate } : {}),
        ...(advances.length > 0 ? { advances, hasMultiAdvance: advances.length > 1 } : {}),
        commissionAmount,
        loadingCharge,
        unloadingCharge,
        ...(parkingCharge > 0 ? { parkingCharge } : {}),
        ...(kataCharge > 0 ? { kataCharge } : {}),
        detentionCharge,
        haltingCharge,
        ...(shortageCharge > 0 ? { shortageCharge } : {}),
        ...(damageCharge > 0 ? { damageCharge } : {}),
        ...(tdsAmount > 0 ? { tdsAmount, payTdsAmt: tdsAmount } : {}),
        ...(balancePaidAmt > 0 ? { balancePaidAmt } : {}),
        balancePayable,
        paymentDueAmt: balancePayable,
        podReceived: Boolean(podDt),
        ...(podDt ? { podReceiveDate: podDt } : {}),
        balancePaid: balancePayable <= 0 && hireAmount > 0 && (balancePaidAmt > 0 || advancePaid >= hireAmount),
        ...(remarks ? { remarks } : {}),
        ownerUid: params.ownerUid || '',
        extra_data: {
          ...row,
          ...(challanNo ? { challanNo } : {}),
          vfp_table: table.fileName,
          ...(ownerParty?.bankName ? { ownerBankName: ownerParty.bankName } : {}),
          ...(ownerParty?.bankAccountNo ? { ownerBankAccountNo: ownerParty.bankAccountNo } : {}),
          ...(ownerParty?.bankIfsc ? { ownerBankIfsc: ownerParty.bankIfsc } : {}),
        },
      };

      const newIdx = mergedLorryHires.length;
      mergedLorryHires.push(newLh);
      importedIds.push(newLh.id);
      registerExistingKeys(newLh, newIdx);
    });
  }

  return {
    mergedLorryHires,
    importedIds,
    matchedCacheTablesCount,
  };
}

/**
 * Re-applies weights/freight valuation, destination city & 6-digit PIN lookup,
 * E-Way Bill, Kanta/Weighbridge Slip, Insurance & Statutory codes, Owner Bank auto-fill,
 * imports Lorry Hire / Challan rows from cached CHALLAN/HIRE/LORRY/MEMO DBF tables,
 * and links them to Consignments by CN/LR No and Truck No without re-uploading the ZIP.
 */
export async function prepareResyncedMappedBiltyAndLorryHireRecords(params: {
  consignments: ConsignmentNote[];
  lorryHires: LorryHire[];
  parties?: Party[];
  vehicles?: Vehicle[];
  drivers?: Driver[];
  rawTables?: RawDbfTableDump[];
}): Promise<ResyncRepairOutput> {
  let rawTables = params.rawTables && params.rawTables.length > 0 ? params.rawTables : [];
  if (rawTables.length === 0) {
    try {
      rawTables = await loadRawDbfArchiveFromIdb();
    } catch {
      rawTables = [];
    }
  }

  const enrichedMasters = enrichMastersFromCachedRawTables({
    parties: params.parties || [],
    drivers: params.drivers || [],
    rawTables,
  });

  const resolvedOwnerUid =
    params.consignments?.[0]?.ownerUid ||
    params.lorryHires?.[0]?.ownerUid ||
    params.drivers?.[0]?.ownerUid ||
    '';

  const importedFromCache = importLorryHiresFromCachedDbfTables({
    existingLorryHires: params.lorryHires || [],
    rawTables,
    parties: enrichedMasters.parties,
    drivers: enrichedMasters.drivers,
    ownerByTruck: enrichedMasters.ownerByTruck,
    ownerUid: resolvedOwnerUid,
  });

  const repaired = linkAndRepairConsignmentsAndLorryHires({
    consignments: params.consignments || [],
    lorryHires: importedFromCache.mergedLorryHires,
    parties: enrichedMasters.parties,
    vehicles: params.vehicles || [],
    drivers: enrichedMasters.drivers,
    rawTables,
  });

  const changedCnIdSet = new Set(repaired.repairedConsignmentIds);
  const changedLhIdSet = new Set([
    ...repaired.repairedLorryHireIds,
    ...importedFromCache.importedIds,
  ]);

  return {
    changedConsignments: repaired.consignments.filter((c) => changedCnIdSet.has(c.id)),
    changedLorryHires: repaired.lorryHires.filter((l) => changedLhIdSet.has(l.id)),
    totalConsignmentsScanned: repaired.consignments.length,
    totalLorryHiresScanned: repaired.lorryHires.length,
    importedLorryHiresFromCacheCount: importedFromCache.importedIds.length,
    matchedCacheTablesCount: importedFromCache.matchedCacheTablesCount,
    linkedPairsCount: repaired.linkedPairsCount,
    weightFreightRepairedCount: repaired.weightFreightRepairedCount,
    cityPinRepairedCount: repaired.cityPinRepairedCount,
    kantaInsuranceEwbRepairedCount: repaired.kantaInsuranceEwbRepairedCount,
    bankAutoFilledCount: repaired.bankAutoFilledCount,
    rawTablesUsedCount: rawTables.length,
  };
}

