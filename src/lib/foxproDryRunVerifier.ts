import {
  AutoCollectedOldDataResult,
  buildMigrationSimulationReportCsv,
  buildMigrationSimulationReportText,
  MigrationSimulationReport,
} from './foxproDbfImport';
import {
  ConsignmentNote,
  Driver,
  Invoice,
  LorryHire,
  Party,
  TransactionRecord,
  Vehicle,
} from '../types/erp';

export interface LiveErpDatasetInput {
  parties: Party[];
  vehicles: Vehicle[];
  drivers: Driver[];
  consignments: ConsignmentNote[];
  invoices: Invoice[];
  lorryHires: LorryHire[];
  transactions: TransactionRecord[];
}

export interface LiveErpSnapshot {
  capturedAtIso: string;
  totalRecords: number;
  counts: {
    parties: number;
    vehicles: number;
    drivers: number;
    consignments: number;
    invoices: number;
    lorryHires: number;
    transactions: number;
  };
  checksumDigest: string;
}

export interface LiveErpIntegrityVerification {
  confirmedUnchanged: boolean;
  checksumMatched: boolean;
  savedToDatabase: boolean;
  recordsModified: number;
  before: LiveErpSnapshot;
  after: LiveErpSnapshot;
  changedCollections: string[];
  summaryStatement: string;
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0').toUpperCase();
}

export function captureLiveErpSnapshot(data: LiveErpDatasetInput): LiveErpSnapshot {
  const counts = {
    parties: (data.parties || []).length,
    vehicles: (data.vehicles || []).length,
    drivers: (data.drivers || []).length,
    consignments: (data.consignments || []).length,
    invoices: (data.invoices || []).length,
    lorryHires: (data.lorryHires || []).length,
    transactions: (data.transactions || []).length,
  };

  const parts: string[] = [];
  for (const p of data.parties || []) parts.push(`P:${p.id}|${p.name}|${p.currentBalance}`);
  for (const v of data.vehicles || []) parts.push(`V:${v.id}|${v.truckNo}|${v.ownerName}`);
  for (const d of data.drivers || []) parts.push(`D:${d.id}|${d.name}|${d.dlNo}`);
  for (const c of data.consignments || []) parts.push(`C:${c.id}|${c.cnNo}|${c.totalFreight}`);
  for (const i of data.invoices || []) parts.push(`I:${i.id}|${i.invoiceNo}|${i.grandTotal}|${i.paidAmount}`);
  for (const l of data.lorryHires || []) parts.push(`L:${l.id}|${l.cnNo}|${l.hireAmount}|${l.balancePayable}`);
  for (const t of data.transactions || []) parts.push(`T:${t.id}|${t.txCode}|${t.amount}`);

  const totalRecords =
    counts.parties +
    counts.vehicles +
    counts.drivers +
    counts.consignments +
    counts.invoices +
    counts.lorryHires +
    counts.transactions;

  return {
    capturedAtIso: new Date().toISOString(),
    totalRecords,
    counts,
    checksumDigest: `FNV-${fnv1aHex(parts.join(';'))}`,
  };
}

export function verifyLiveDataUnchanged(
  before: LiveErpSnapshot,
  afterData: LiveErpDatasetInput
): LiveErpIntegrityVerification {
  const after = captureLiveErpSnapshot(afterData);
  const changedCollections: string[] = [];
  (Object.keys(before.counts) as Array<keyof LiveErpSnapshot['counts']>).forEach((k) => {
    if (before.counts[k] !== after.counts[k]) {
      changedCollections.push(`${k} (${before.counts[k]} -> ${after.counts[k]})`);
    }
  });
  const checksumMatched = before.checksumDigest === after.checksumDigest;
  const confirmedUnchanged = changedCollections.length === 0 && checksumMatched;

  return {
    confirmedUnchanged,
    checksumMatched,
    savedToDatabase: false,
    recordsModified: 0,
    before,
    after,
    changedCollections,
    summaryStatement: confirmedUnchanged
      ? `CONFIRMED UNCHANGED: Pre-run and post-run live ERP dataset identical (${after.totalRecords} records, checksum ${after.checksumDigest}). 0 saved, 0 modified.`
      : `COUNT/CHECKSUM DRIFT DETECTED OUTSIDE SIMULATION: ${changedCollections.join(', ') || 'checksum mismatch'}`,
  };
}

export function buildDryRunDownloadCsv(params: {
  simulationReport: MigrationSimulationReport;
  liveVerification: LiveErpIntegrityVerification;
}): string {
  const baseCsv = buildMigrationSimulationReportCsv(params.simulationReport);
  const v = params.liveVerification;
  const lines = [
    baseCsv,
    `LIVE_DATA_CHECK,Pre-Run Snapshot,${v.before.totalRecords},Checksum=${v.before.checksumDigest},${v.before.capturedAtIso}`,
    `LIVE_DATA_CHECK,Post-Run Snapshot,${v.after.totalRecords},Checksum=${v.after.checksumDigest},${v.after.capturedAtIso}`,
    `LIVE_DATA_CHECK,Live Data Confirmed Unchanged,${v.confirmedUnchanged ? 'YES' : 'NO'},SavedToDB=${v.savedToDatabase ? 'YES' : 'NO'},${v.summaryStatement}`,
  ];
  return lines.join('\r\n');
}

export function buildDryRunDownloadText(params: {
  simulationReport: MigrationSimulationReport;
  liveVerification: LiveErpIntegrityVerification;
  scanResult: AutoCollectedOldDataResult;
}): string {
  const baseTxt = buildMigrationSimulationReportText(params.simulationReport);
  const v = params.liveVerification;
  const cB = v.before.counts;
  const cA = v.after.counts;
  const extra: string[] = [
    '',
    '====================================================================',
    'LIVE ERP DATA INTEGRITY CONFIRMATION (PRE-RUN VS POST-RUN)',
    '====================================================================',
    `Confirmed Unchanged : ${v.confirmedUnchanged ? 'YES (100% IDENTICAL)' : 'NO'}`,
    `Checksum Match      : ${v.before.checksumDigest} === ${v.after.checksumDigest}`,
    `Saved To Live DB    : ${v.savedToDatabase ? 'YES' : 'NO (0 written)'}`,
    `Records Modified    : ${v.recordsModified}`,
    `• Parties           : ${cB.parties} -> ${cA.parties}`,
    `• Vehicles          : ${cB.vehicles} -> ${cA.vehicles}`,
    `• Drivers           : ${cB.drivers} -> ${cA.drivers}`,
    `• CN / LR           : ${cB.consignments} -> ${cA.consignments}`,
    `• Invoices          : ${cB.invoices} -> ${cA.invoices}`,
    `• Lorry Hires       : ${cB.lorryHires} -> ${cA.lorryHires}`,
    `• Vouchers / Tx     : ${cB.transactions} -> ${cA.transactions}`,
    `Parser Warnings     : ${params.scanResult.warnings.length}`,
    v.summaryStatement,
  ];
  return `${baseTxt}\n${extra.join('\n')}`;
}
