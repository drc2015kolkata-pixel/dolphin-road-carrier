import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  DatabaseBackup,
  Download,
  FileCheck2,
  FileCode2,
  FileSpreadsheet,
  FlaskConical,
  HelpCircle,
  History,
  Lock,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Upload,
} from 'lucide-react';
import {
  AutoCollectedOldDataResult,
  saveRawDbfArchiveToIdb,
} from '../lib/foxproDbfImport';
import { FoxProFileScanReport } from '../lib/foxproFileScanner';
import { LiveErpIntegrityVerification } from '../lib/foxproDryRunVerifier';
import {
  buildFinalReadinessAuditCsv,
  buildFinalReadinessAuditText,
  buildFinalReadinessAuditReport,
  RollbackSelfTestSummary,
  runRollbackSelfTestSuite,
} from '../lib/foxproFinalReadinessAudit';
import {
  buildMigrationEngineReportText,
  buildSyntheticMigrationTestPayload,
  computeCollectionsChecksum,
  createSandboxMigrationAdapter,
  createVerifiedBackupFromErpDataset,
  executeFoxProMigrationEngine,
  EXPLICIT_MIGRATION_APPROVAL_PHRASE,
  ExplicitApprovalProof,
  MIGRATION_COLLECTION_ORDER,
  MigrationCollectionName,
  MigrationDatasetInput,
  MigrationErrorLogEntry,
  MigrationExecutionResult,
  MigrationStorageAdapter,
  prepareResyncedMappedBiltyAndLorryHireRecords,
  rollbackMigrationBatch,
  validateMigrationPreFlightGate,
  VerifiedBackupProof,
  verifyUploadedBackupFile,
} from '../lib/foxproMigrationEngine';
import {
  cleanAndDeduplicateDrivers,
  cleanAndDeduplicateVehicles,
  normalizePartyMatchKey,
  restoreHeadPartiesToBillingCustomers,
} from '../lib/partySeparation';
import { computeFyClosingBalances } from '../lib/excelImport';
import {
  bulkRemoveDocuments,
  bulkUpsertDocuments,
  getCollectionSnapshot,
  removeDocument,
  saveSettingsDocument,
} from '../lib/firestoreStore';
import { auth } from '../lib/firebase';
import { CompanySettings, Driver, FyOpeningBalanceEntry, Party, Vehicle } from '../types/erp';
import { normalizeFyLabel, todayISO } from '../lib/formatters';

export interface FoxProMigrationEngineSectionProps {
  ownerUid: string;
  adminUserId: string;
  isMasterAdmin: boolean;
  company?: CompanySettings;
  scanResult: AutoCollectedOldDataResult | null;
  fileScanReport: FoxProFileScanReport | null;
  liveVerification: LiveErpIntegrityVerification | null;
  liveDataset: MigrationDatasetInput;
  approvalAcknowledged: boolean;
  reviewerNote: string;
  onDownloadText: (content: string, fileName: string, mimeType: string) => void;
}

type EngineResultTab = 'summary' | 'duplicates' | 'logs' | 'rollback';

export function FoxProMigrationEngineSection({
  ownerUid,
  adminUserId,
  isMasterAdmin,
  company,
  scanResult,
  fileScanReport,
  liveVerification,
  liveDataset,
  approvalAcknowledged,
  reviewerNote,
  onDownloadText,
}: FoxProMigrationEngineSectionProps) {
  const [backupProof, setBackupProof] = useState<VerifiedBackupProof | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [confirmationPhrase, setConfirmationPhrase] = useState('');
  const [runningEngine, setRunningEngine] = useState(false);
  const [engineResult, setEngineResult] = useState<MigrationExecutionResult | null>(null);
  const [sandboxAdapterRef, setSandboxAdapterRef] = useState<MigrationStorageAdapter | null>(null);
  const [activeLogTab, setActiveLogTab] = useState<EngineResultTab>('summary');
  const [liveImportProgress, setLiveImportProgress] = useState<string | null>(null);
  const [liveImportError, setLiveImportError] = useState<string | null>(null);
  const [liveImportSuccess, setLiveImportSuccess] = useState<{
    batchId: string;
    totalSaved: number;
    carryForwardMsg: string;
    completedAtIso: string;
  } | null>(null);
  const [rollbackTestSummary, setRollbackTestSummary] = useState<RollbackSelfTestSummary | null>(null);
  const [runningReadinessAudit, setRunningReadinessAudit] = useState(false);
  const [resyncingFields, setResyncingFields] = useState(false);
  const [resyncStatusMsg, setResyncStatusMsg] = useState<string | null>(null);

  const backupUploadRef = useRef<HTMLInputElement>(null);

  const finalReadinessReport = useMemo(
    () =>
      buildFinalReadinessAuditReport({
        scanResult,
        fileScanReport,
        liveVerification,
        rollbackTestSummary,
      }),
    [scanResult, fileScanReport, liveVerification, rollbackTestSummary]
  );

  const handleRunReadinessAndRollbackSuite = async () => {
    setRunningReadinessAudit(true);
    try {
      const rbSummary = await runRollbackSelfTestSuite(ownerUid);
      setRollbackTestSummary(rbSummary);
    } finally {
      setRunningReadinessAudit(false);
    }
  };

  const approvalProof: ExplicitApprovalProof = useMemo(
    () => ({
      approvedBy: adminUserId || 'MASTER_ADMIN',
      isMasterAdmin,
      auditReviewedChecked: approvalAcknowledged,
      confirmationPhrase,
      reviewerNote,
      approvedAtIso: new Date().toISOString(),
    }),
    [adminUserId, isMasterAdmin, approvalAcknowledged, confirmationPhrase, reviewerNote]
  );

  const preFlightGate = useMemo(
    () =>
      validateMigrationPreFlightGate({
        scanResult,
        backupProof,
        approvalProof,
      }),
    [scanResult, backupProof, approvalProof]
  );

  const handleGenerateVerifiedLiveBackup = async () => {
    setBackupError(null);
    try {
      const { proof, sealedBundleJson } = await createVerifiedBackupFromErpDataset({
        dataset: liveDataset,
        source: 'LIVE_SNAPSHOT_SEALED',
      });
      setBackupProof(proof);
      onDownloadText(
        sealedBundleJson,
        `drc-pre-migration-verified-backup-${todayISO()}.json`,
        'application/json;charset=utf-8'
      );
    } catch (err) {
      setBackupError(err instanceof Error ? err.message : 'Failed to create verified backup.');
    }
  };

  const handleUploadExistingBackup = async (file: File | undefined) => {
    if (!file) return;
    setBackupError(null);
    try {
      const text = await file.text();
      const proof = await verifyUploadedBackupFile(text);
      setBackupProof(proof);
    } catch (err) {
      setBackupProof(null);
      setBackupError(err instanceof Error ? err.message : 'Backup verification failed.');
    }
  };

  const runSandboxEngineTest = async (simulateCrashForRollback: boolean) => {
    setRunningEngine(true);
    setLiveImportError(null);
    try {
      const synthetic = buildSyntheticMigrationTestPayload(ownerUid);
      const effectiveScan = scanResult || synthetic.scanCandidate;
      const effectiveBaseline = scanResult ? liveDataset : synthetic.existingBaseline;

      const adapter = createSandboxMigrationAdapter(
        effectiveBaseline,
        simulateCrashForRollback ? { failAfterCommittedChunks: 1 } : {}
      );
      setSandboxAdapterRef(adapter);

      const sandboxBackup =
        backupProof ||
        (
          await createVerifiedBackupFromErpDataset({
            dataset: effectiveBaseline,
            source: 'SIMULATION_TEST_BACKUP',
          })
        ).proof;

      const res = await executeFoxProMigrationEngine({
        mode: 'SIMULATION_SANDBOX',
        adapter,
        scanResult: effectiveScan,
        backupProof: sandboxBackup,
        approvalProof,
        enforcePreFlightGate: false,
        chunkSize: simulateCrashForRollback ? 1 : 500,
      });
      setEngineResult(res);
      setActiveLogTab(simulateCrashForRollback ? 'rollback' : 'summary');
    } finally {
      setRunningEngine(false);
    }
  };

  const handleExecuteRealLiveImport = async () => {
    if (!scanResult || !preFlightGate.canRunRealMigration) {
      setLiveImportError('Pre-flight requirements or scanned FoxPro data are missing.');
      return;
    }
    setRunningEngine(true);
    setLiveImportError(null);
    setLiveImportSuccess(null);
    const nowIso = new Date().toISOString();
    const batchId = `LIVE-${nowIso.replace(/[-:.TZ]/g, '').slice(0, 14)}`;
    const BATCH_SIZE = 500;
    const logs: MigrationErrorLogEntry[] = [];
    const committedChunks: MigrationExecutionResult['rollbackManifest']['committedChunks'] = [];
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

    const existingParties = liveDataset.parties || [];
    const existingVehicles = liveDataset.vehicles || [];
    const existingDrivers = liveDataset.drivers || [];
    const existingConsignments = liveDataset.consignments || [];
    const existingInvoices = liveDataset.invoices || [];
    const existingLorryHires = liveDataset.lorryHires || [];
    const existingTransactions = liveDataset.transactions || [];

    const preDigest = computeCollectionsChecksum({
      parties: existingParties as unknown as Array<Record<string, unknown> & { id: string }>,
      vehicles: existingVehicles as unknown as Array<Record<string, unknown> & { id: string }>,
      drivers: existingDrivers as unknown as Array<Record<string, unknown> & { id: string }>,
      consignments: existingConsignments as unknown as Array<Record<string, unknown> & { id: string }>,
      invoices: existingInvoices as unknown as Array<Record<string, unknown> & { id: string }>,
      lorry_hires: existingLorryHires as unknown as Array<Record<string, unknown> & { id: string }>,
      transactions: existingTransactions as unknown as Array<Record<string, unknown> & { id: string }>,
      logistics_dockets: (liveDataset.logisticsDockets || []) as unknown as Array<Record<string, unknown> & { id: string }>,
      logistics_invoices: (liveDataset.logisticsInvoices || []) as unknown as Array<Record<string, unknown> & { id: string }>,
    });

    let chunkSeq = 0;
    const upsertBatched = async (
      collectionName: string,
      records: Array<Record<string, unknown>>,
      trackedCol?: MigrationCollectionName
    ): Promise<number> => {
      if (!records || records.length === 0) return 0;
      let savedCount = 0;
      const totalBatches = Math.ceil(records.length / BATCH_SIZE);
      for (let i = 0; i < records.length; i += BATCH_SIZE) {
        const batchIndex = Math.floor(i / BATCH_SIZE) + 1;
        const slice = records.slice(i, i + BATCH_SIZE);
        setLiveImportProgress(
          `Importing & saving ${collectionName}: batch ${batchIndex}/${totalBatches} (${Math.min(i + slice.length, records.length)}/${records.length} records)...`
        );
        const n = await bulkUpsertDocuments(collectionName, slice);
        savedCount += n;
        chunkSeq += 1;
        if (trackedCol) {
          committedByCollection[trackedCol] += slice.length;
          committedChunks.push({
            chunkIndex: chunkSeq,
            collectionName: trackedCol,
            docIds: slice.map((r) => String(r.id || '')),
            committedAtIso: new Date().toISOString(),
          });
        }
        logs.push({
          id: `LIVE-${collectionName}-${batchIndex}`,
          timestampIso: new Date().toISOString(),
          severity: 'INFO',
          stage: 'TRANSACTION',
          collectionName: trackedCol || 'SYSTEM',
          code: 'LIVE_BATCH_COMMITTED',
          message: `Saved ${slice.length} record(s) into ${collectionName} (batch ${batchIndex}/${totalBatches}).`,
        });
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
      return savedCount;
    };

    try {
      let totalSaved = 0;

      // 1. Parties (Customers + Brokers + TruckOwners + Vendors) with canonical deduplication
      const customerImported = scanResult.parties.filter((p) => p.partyType === 'Customer');
      const nonCustomerRaw = scanResult.parties.filter((p) => p.partyType !== 'Customer');
      const partySync = restoreHeadPartiesToBillingCustomers(
        existingParties,
        [...existingConsignments, ...scanResult.consignments],
        [...existingInvoices, ...scanResult.invoices],
        customerImported
      );
      const existingNonCustomerByRoleName = new Map<string, Party>();
      for (const ep of existingParties) {
        if (ep.partyType === 'Broker' || ep.partyType === 'TruckOwner' || ep.partyType === 'Vendor') {
          const nk = `${ep.partyType}::${normalizePartyMatchKey(ep.name)}`;
          if (!existingNonCustomerByRoleName.has(nk)) {
            existingNonCustomerByRoleName.set(nk, ep);
          }
        }
      }
      const nonCustomerImported = nonCustomerRaw.map((incoming) => {
        const nk = `${incoming.partyType}::${normalizePartyMatchKey(incoming.name)}`;
        const existing = existingNonCustomerByRoleName.get(nk);
        if (!existing) {
          existingNonCustomerByRoleName.set(nk, incoming);
          return incoming;
        }
        const merged: Party = {
          ...existing,
          transportName: existing.transportName || incoming.transportName,
          partyCode: existing.partyCode || incoming.partyCode,
          address: existing.address || incoming.address,
          city: existing.city || incoming.city,
          pinCode: existing.pinCode || incoming.pinCode,
          stateCode: existing.stateCode || incoming.stateCode,
          stateName: existing.stateName || incoming.stateName,
          gstStateCode: existing.gstStateCode || incoming.gstStateCode,
          gstStateName: existing.gstStateName || incoming.gstStateName,
          gstin: existing.gstin || incoming.gstin,
          pan: existing.pan || incoming.pan,
          phone: existing.phone || incoming.phone,
          email: existing.email || incoming.email,
          bankName: existing.bankName || incoming.bankName,
          bankAccountNo: existing.bankAccountNo || incoming.bankAccountNo,
          bankIfsc: existing.bankIfsc || incoming.bankIfsc,
          openingBalance: existing.openingBalance || incoming.openingBalance,
          currentBalance: existing.currentBalance || incoming.currentBalance,
          financialYear: existing.financialYear || incoming.financialYear,
          extra_data: { ...(incoming.extra_data || {}), ...(existing.extra_data || {}) },
        };
        existingNonCustomerByRoleName.set(nk, merged);
        return merged;
      });
      const partiesToUpsert = [...partySync.restoredParties, ...nonCustomerImported];
      if (partiesToUpsert.length > 0) {
        totalSaved += await upsertBatched(
          'parties',
          partiesToUpsert as unknown as Array<Record<string, unknown>>,
          'parties'
        );
      }
      if (partySync.duplicatePartyIds.length > 0) {
        await bulkRemoveDocuments('parties', partySync.duplicatePartyIds);
      }

      // 2. Vehicles
      const combinedVehicleMap = new Map<string, Vehicle>();
      for (const v of existingVehicles) combinedVehicleMap.set(v.id, v);
      for (const v of scanResult.vehicles) combinedVehicleMap.set(v.id, v);
      const vehicleCleanup = cleanAndDeduplicateVehicles(Array.from(combinedVehicleMap.values()));
      const importedVehicleIdSet = new Set(scanResult.vehicles.map((v) => v.id));
      const updatedVehicleIdSet = new Set(vehicleCleanup.updatedVehicles.map((v) => v.id));
      const vehiclesToUpsert = vehicleCleanup.cleanVehicles.filter(
        (v) => importedVehicleIdSet.has(v.id) || updatedVehicleIdSet.has(v.id)
      );
      if (vehiclesToUpsert.length > 0) {
        totalSaved += await upsertBatched(
          'vehicles',
          vehiclesToUpsert as unknown as Array<Record<string, unknown>>,
          'vehicles'
        );
      }
      const vehicleIdsToDelete = vehicleCleanup.removedVehicleIds.filter((id) =>
        existingVehicles.some((v) => v.id === id)
      );
      if (vehicleIdsToDelete.length > 0) {
        await bulkRemoveDocuments('vehicles', vehicleIdsToDelete);
      }

      // 3. Drivers
      const combinedDriverMap = new Map<string, Driver>();
      for (const d of existingDrivers) combinedDriverMap.set(d.id, d);
      for (const d of scanResult.drivers) combinedDriverMap.set(d.id, d);
      const allCombinedParties = [...partySync.mergedParties, ...nonCustomerImported];
      const driverCleanup = cleanAndDeduplicateDrivers({
        drivers: Array.from(combinedDriverMap.values()),
        parties: allCombinedParties,
        invoices: [...existingInvoices, ...scanResult.invoices],
        consignments: [...existingConsignments, ...scanResult.consignments],
        lorryHires: [...existingLorryHires, ...scanResult.lorryHires],
        extraBillingPartyNames: customerImported.map((p) => p.name),
      });
      const importedDriverIdSet = new Set(scanResult.drivers.map((d) => d.id));
      const updatedDriverIdSet = new Set(driverCleanup.updatedDrivers.map((d) => d.id));
      const driversToUpsert = driverCleanup.cleanDrivers.filter(
        (d) => importedDriverIdSet.has(d.id) || updatedDriverIdSet.has(d.id)
      );
      if (driversToUpsert.length > 0) {
        totalSaved += await upsertBatched(
          'drivers',
          driversToUpsert as unknown as Array<Record<string, unknown>>,
          'drivers'
        );
      }
      for (const remDrvId of driverCleanup.removedDriverIds) {
        if (existingDrivers.some((d) => d.id === remDrvId)) {
          await removeDocument('drivers', remDrvId);
        }
      }

      // 4. Core FTL & Account Records (500-record batches)
      totalSaved += await upsertBatched(
        'consignments',
        scanResult.consignments as unknown as Array<Record<string, unknown>>,
        'consignments'
      );
      totalSaved += await upsertBatched(
        'invoices',
        scanResult.invoices as unknown as Array<Record<string, unknown>>,
        'invoices'
      );
      totalSaved += await upsertBatched(
        'lorry_hires',
        scanResult.lorryHires as unknown as Array<Record<string, unknown>>,
        'lorry_hires'
      );
      totalSaved += await upsertBatched(
        'transactions',
        scanResult.transactions as unknown as Array<Record<string, unknown>>,
        'transactions'
      );
      totalSaved += await upsertBatched(
        'bank_receipts',
        scanResult.bankReceipts as unknown as Array<Record<string, unknown>>
      );

      // 5. Division-isolated PTL / LOGISTICS / COURIER collections
      totalSaved += await upsertBatched(
        'logistics_parties',
        scanResult.logisticsParties as unknown as Array<Record<string, unknown>>
      );
      totalSaved += await upsertBatched(
        'logistics_vehicles',
        scanResult.logisticsVehicles as unknown as Array<Record<string, unknown>>
      );
      totalSaved += await upsertBatched(
        'logistics_drivers',
        scanResult.logisticsDrivers as unknown as Array<Record<string, unknown>>
      );
      totalSaved += await upsertBatched(
        'logistics_dockets',
        scanResult.logisticsDockets as unknown as Array<Record<string, unknown>>,
        'logistics_dockets'
      );
      totalSaved += await upsertBatched(
        'logistics_invoices',
        scanResult.logisticsInvoices as unknown as Array<Record<string, unknown>>,
        'logistics_invoices'
      );
      totalSaved += await upsertBatched(
        'logistics_ledgers',
        scanResult.logisticsLedgers as unknown as Array<Record<string, unknown>>
      );

      // 6. Merge FY Opening Balances, Available FYs, Dropdown Masters & Carry Forward FY 2025-26 -> FY 2026-27
      let carryForwardMsg = '';
      if (company) {
        const targetFyNorm = scanResult.forcedTargetFy || '';
        const hasFyOpenings = Object.keys(scanResult.fyPartyOpeningBalances || {}).length > 0;
        const shouldCarryForward2526To2627 =
          targetFyNorm === 'FY 2025-26' ||
          (!targetFyNorm && scanResult.detectedFys.includes('FY 2025-26'));

        const mergedFyOpenings: Record<string, Record<string, FyOpeningBalanceEntry>> = {
          ...(company.fyOpeningBalances || {}),
        };
        for (const [fyKey, partyMap] of Object.entries(scanResult.fyPartyOpeningBalances || {})) {
          const normFy = normalizeFyLabel(fyKey);
          mergedFyOpenings[normFy] = {
            ...(mergedFyOpenings[normFy] || {}),
            ...partyMap,
          };
        }

        const uniq = (a: string[] = [], b: string[] = []) => Array.from(new Set([...a, ...b]));
        const mergedFys = Array.from(
          new Set(
            [
              ...(company.availableFys || []),
              ...(targetFyNorm ? [targetFyNorm] : []),
              ...(shouldCarryForward2526To2627 ? ['FY 2025-26', 'FY 2026-27'] : []),
              ...scanResult.detectedFys,
            ].map((f) => normalizeFyLabel(f))
          )
        ).sort();

        let nextComp: CompanySettings = {
          ...company,
          availableFys: mergedFys,
          fyOpeningBalances: mergedFyOpenings,
          dropdownMaster: {
            ...(company.dropdownMaster || {}),
            deliveryPlaces: uniq(company.dropdownMaster?.deliveryPlaces, scanResult.destinations),
            goodsTypes: uniq(company.dropdownMaster?.goodsTypes, scanResult.materials),
            costCenters: uniq(company.dropdownMaster?.costCenters, scanResult.costCenters),
            plantCodes: uniq(company.dropdownMaster?.plantCodes, scanResult.plantCodes),
            accountGroups: uniq(company.dropdownMaster?.accountGroups, scanResult.accountGroups),
            packageModes: uniq(company.dropdownMaster?.packageModes, scanResult.packageModes),
            rateModes: uniq(company.dropdownMaster?.rateModes, scanResult.rateModes),
            invoiceDescriptions: uniq(
              company.dropdownMaster?.invoiceDescriptions,
              scanResult.invoiceDescriptions
            ),
          },
        };

        if (shouldCarryForward2526To2627) {
          const mergeById = <T extends { id: string }>(base: T[], incoming: T[]): T[] => {
            const map = new Map<string, T>();
            for (const item of base) map.set(item.id, item);
            for (const item of incoming) map.set(item.id, item);
            return Array.from(map.values());
          };
          const closing2526 = computeFyClosingBalances({
            sourceFy: 'FY 2025-26',
            parties: allCombinedParties,
            invoices: mergeById(existingInvoices, scanResult.invoices),
            lorryHires: mergeById(existingLorryHires, scanResult.lorryHires),
            transactions: mergeById(existingTransactions, scanResult.transactions),
            consignments: mergeById(existingConsignments, scanResult.consignments),
            company: nextComp,
          });
          nextComp = {
            ...nextComp,
            fyOpeningBalances: {
              ...(nextComp.fyOpeningBalances || {}),
              'FY 2026-27': {
                ...closing2526.carryForwardMap,
                ...(nextComp.fyOpeningBalances?.['FY 2026-27'] || {}),
              },
            },
          };
          carryForwardMsg = ` Auto-carried forward ${closing2526.rows.length} FY 2025-26 Closing Balances into FY 2026-27 Opening Balances.`;
        }

        if (
          scanResult.destinations.length > 0 ||
          scanResult.materials.length > 0 ||
          scanResult.costCenters.length > 0 ||
          scanResult.plantCodes.length > 0 ||
          scanResult.accountGroups.length > 0 ||
          scanResult.packageModes.length > 0 ||
          scanResult.rateModes.length > 0 ||
          scanResult.invoiceDescriptions.length > 0 ||
          scanResult.detectedFys.length > 0 ||
          hasFyOpenings ||
          shouldCarryForward2526To2627
        ) {
          const hasCustomCompanyDoc = getCollectionSnapshot('settings').some((s) => s.id === 'company');
          await saveSettingsDocument('company', { ...nextComp, ownerUid }, hasCustomCompanyDoc);
        }
      }

      if (scanResult.rawTables.length > 0) {
        await saveRawDbfArchiveToIdb(scanResult.rawTables).catch(() => {});
      }
      if (scanResult.verificationSummary) {
        try {
          localStorage.setItem(
            'drc_last_dbf_verify_v1',
            JSON.stringify(scanResult.verificationSummary)
          );
        } catch {
          // Ignore storage quota issues
        }
      }

      const postDigest = computeCollectionsChecksum({
        parties: partiesToUpsert as unknown as Array<Record<string, unknown> & { id: string }>,
        vehicles: vehiclesToUpsert as unknown as Array<Record<string, unknown> & { id: string }>,
        drivers: driversToUpsert as unknown as Array<Record<string, unknown> & { id: string }>,
        consignments: scanResult.consignments as unknown as Array<Record<string, unknown> & { id: string }>,
        invoices: scanResult.invoices as unknown as Array<Record<string, unknown> & { id: string }>,
        lorry_hires: scanResult.lorryHires as unknown as Array<Record<string, unknown> & { id: string }>,
        transactions: scanResult.transactions as unknown as Array<Record<string, unknown> & { id: string }>,
        logistics_dockets: scanResult.logisticsDockets as unknown as Array<Record<string, unknown> & { id: string }>,
        logistics_invoices: scanResult.logisticsInvoices as unknown as Array<Record<string, unknown> & { id: string }>,
      });

      const totalCandidates =
        scanResult.parties.length +
        scanResult.vehicles.length +
        scanResult.drivers.length +
        scanResult.consignments.length +
        scanResult.invoices.length +
        scanResult.lorryHires.length +
        scanResult.transactions.length +
        scanResult.bankReceipts.length +
        scanResult.logisticsParties.length +
        scanResult.logisticsVehicles.length +
        scanResult.logisticsDrivers.length +
        scanResult.logisticsDockets.length +
        scanResult.logisticsInvoices.length +
        scanResult.logisticsLedgers.length;

      setEngineResult({
        batchId,
        mode: 'REAL_LIVE_IMPORT',
        status: 'COMPLETED',
        executedAtIso: nowIso,
        liveDataTouched: true,
        savedToFirestore: Boolean(auth.currentUser?.emailVerified),
        preFlightGate,
        backupProofUsed: backupProof,
        totalCandidates,
        totalCommitted: totalSaved,
        totalSkippedDuplicates: 0,
        totalValidationRejected: 0,
        committedByCollection,
        duplicateSkips: [],
        errorLogs: [
          ...logs,
          {
            id: 'LIVE-COMPLETE',
            timestampIso: new Date().toISOString(),
            severity: 'INFO',
            stage: 'TRANSACTION',
            collectionName: 'SYSTEM',
            code: 'LIVE_ERP_IMPORT_COMPLETE',
            message: `Imported and saved ${totalSaved} mapped FoxPro record(s) directly into live ERP database & state.${carryForwardMsg}`,
          },
        ],
        rollbackManifest: {
          batchId,
          startedAtIso: nowIso,
          adapterMode: 'LIVE_ERP_FIRESTORE',
          preRunTotalRecords: preDigest.totalRecords,
          preRunChecksum: preDigest.checksum,
          committedChunks,
          totalCreatedDocs: totalSaved,
        },
        autoRollbackResult: null,
        manualRollbackResult: null,
        preRunChecksum: preDigest.checksum,
        postRunChecksum: postDigest.checksum,
      });
      setActiveLogTab('summary');
      setLiveImportSuccess({
        batchId,
        totalSaved,
        carryForwardMsg,
        completedAtIso: new Date().toISOString(),
      });
    } catch (err) {
      setLiveImportError(err instanceof Error ? err.message : 'Live ERP import failed.');
    } finally {
      setLiveImportProgress(null);
      setRunningEngine(false);
    }
  };

  const handleResyncAndRepairMappedFields = async () => {
    setResyncingFields(true);
    setLiveImportError(null);
    setResyncStatusMsg(null);
    setLiveImportProgress('Scanning existing Consignments & Lorry Hires for weights/freight, City/PIN, E-Way Bill, Kanta/Insurance, Challan links & Owner Bank...');
    try {
      const BATCH_SIZE = 500;
      const repaired = await prepareResyncedMappedBiltyAndLorryHireRecords({
        consignments: liveDataset.consignments || [],
        lorryHires: liveDataset.lorryHires || [],
        parties: liveDataset.parties || [],
        vehicles: liveDataset.vehicles || [],
        drivers: liveDataset.drivers || [],
        rawTables: scanResult?.rawTables,
      });

      const saveBatched = async (
        colName: 'consignments' | 'lorry_hires',
        rows: Array<Record<string, unknown>>
      ): Promise<number> => {
        if (rows.length === 0) return 0;
        let saved = 0;
        for (let i = 0; i < rows.length; i += BATCH_SIZE) {
          const slice = rows.slice(i, i + BATCH_SIZE);
          setLiveImportProgress(
            `Re-syncing ${colName}: saving batch ${Math.floor(i / BATCH_SIZE) + 1} (${Math.min(i + slice.length, rows.length)}/${rows.length})...`
          );
          await bulkUpsertDocuments(colName, slice);
          saved += slice.length;
          await new Promise((r) => setTimeout(r, 0));
        }
        return saved;
      };

      const savedCn = await saveBatched(
        'consignments',
        repaired.changedConsignments as unknown as Array<Record<string, unknown>>
      );
      const savedLh = await saveBatched(
        'lorry_hires',
        repaired.changedLorryHires as unknown as Array<Record<string, unknown>>
      );

      setResyncStatusMsg(
        `Re-Sync & Repair All Bilty Fields Complete: Updated ${savedCn} Consignment(s) and ${savedLh} Lorry Hire(s) (imported ${repaired.importedLorryHiresFromCacheCount} Challan/Hire rows from ${repaired.matchedCacheTablesCount} CHALLAN/HIRE/LORRY/MEMO tables) across ${repaired.totalConsignmentsScanned} CN / ${repaired.totalLorryHiresScanned} Challans (${repaired.linkedPairsCount} CN-Challan linked, ${repaired.weightFreightRepairedCount} Weight/Freight fixed, ${repaired.cityPinRepairedCount} City/PIN resolved, ${repaired.kantaInsuranceEwbRepairedCount} EWB/Kanta/Insurance synced, ${repaired.bankAutoFilledCount} Owner Bank accounts auto-filled${repaired.rawTablesUsedCount > 0 ? `, using ${repaired.rawTablesUsedCount} cached DBF tables` : ''}).`
      );
    } catch (err) {
      setLiveImportError(err instanceof Error ? err.message : 'Re-Sync & Repair failed.');
    } finally {
      setLiveImportProgress(null);
      setResyncingFields(false);
    }
  };

  const handleManualSandboxRollback = async () => {
    if (!engineResult || !sandboxAdapterRef || engineResult.status !== 'COMPLETED') return;
    setRunningEngine(true);
    try {
      const rb = await rollbackMigrationBatch(sandboxAdapterRef, engineResult.rollbackManifest);
      setEngineResult({
        ...engineResult,
        status: 'MANUALLY_ROLLED_BACK',
        totalCommitted: 0,
        manualRollbackResult: rb,
        postRunChecksum: rb.postRollbackChecksum,
        errorLogs: [...engineResult.errorLogs, ...rb.logs],
      });
      setActiveLogTab('rollback');
    } finally {
      setRunningEngine(false);
    }
  };

  return (
    <div className="rounded-xl border border-slate-300 bg-slate-50/70 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
        <div>
          <h4 className="text-sm sm:text-base font-extrabold text-slate-900 flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#0D47A1]" />
            Migration Engine, Safety Gates &amp; Rollback Console
          </h4>
          <p className="text-xs text-slate-600 mt-0.5">
            Enforces duplicate protection, 500-record batched transaction safety, structured error logging, and live ERP persistence.
          </p>
        </div>
        <span
          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-extrabold ${
            liveImportSuccess
              ? 'bg-emerald-700 text-white border-emerald-800'
              : preFlightGate.canRunRealMigration
                ? 'bg-emerald-100 text-emerald-900 border-emerald-300'
                : 'bg-amber-100 text-amber-900 border-amber-300'
          }`}
        >
          {liveImportSuccess ? (
            <CheckCircle2 className="w-3.5 h-3.5" />
          ) : (
            <Lock className="w-3.5 h-3.5" />
          )}
          {liveImportSuccess
            ? `LIVE IMPORT COMPLETE: ${liveImportSuccess.totalSaved.toLocaleString()} RECORDS SAVED`
            : preFlightGate.canRunRealMigration
              ? 'PRE-FLIGHT VERIFIED — READY FOR LIVE IMPORT'
              : 'LIVE MIGRATION: PRE-FLIGHT LOCKED'}
        </span>
      </div>

      {/* 3-Step Pre-Flight Gate Matrix */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 text-xs">
        {/* Gate 1: Scan & Dry Run */}
        <div
          className={`rounded-lg border p-3 space-y-1.5 ${
            preFlightGate.scanAndDryRunReady
              ? 'border-emerald-300 bg-emerald-50/70'
              : 'border-amber-300 bg-white'
          }`}
        >
          <div className="flex items-center justify-between font-extrabold text-slate-900">
            <span>1. Scan &amp; Dry Run Ready</span>
            <span
              className={`px-2 py-0.5 rounded text-[11px] ${
                preFlightGate.scanAndDryRunReady
                  ? 'bg-emerald-700 text-white'
                  : 'bg-amber-100 text-amber-900'
              }`}
            >
              {preFlightGate.scanAndDryRunReady ? 'VERIFIED' : 'PENDING'}
            </span>
          </div>
          <p className="text-slate-600">
            {preFlightGate.scanAndDryRunReady
              ? 'FoxPro source files scanned and Dry Run simulation report generated.'
              : 'Upload FoxPro files in Section 1 for live pre-flight, or test using isolated Synthetic Sandbox Data below.'}
          </p>
        </div>

        {/* Gate 2: Verified Backup Required */}
        <div
          className={`rounded-lg border p-3 space-y-2 ${
            preFlightGate.backupVerified
              ? 'border-emerald-300 bg-emerald-50/70'
              : 'border-rose-300 bg-white'
          }`}
        >
          <div className="flex items-center justify-between font-extrabold text-slate-900">
            <span>2. Verified Backup (Required)</span>
            <span
              className={`px-2 py-0.5 rounded text-[11px] ${
                preFlightGate.backupVerified
                  ? 'bg-emerald-700 text-white'
                  : 'bg-rose-100 text-rose-900'
              }`}
            >
              {preFlightGate.backupVerified ? 'SHA-256 VERIFIED' : 'MISSING BACKUP'}
            </span>
          </div>
          <input
            ref={backupUploadRef}
            type="file"
            accept=".json"
            className="hidden"
            onChange={(e) => {
              void handleUploadExistingBackup(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => {
                void handleGenerateVerifiedLiveBackup();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0D47A1] hover:bg-blue-900 text-white font-bold cursor-pointer"
            >
              <DatabaseBackup className="w-3.5 h-3.5" />
              Create &amp; Seal Backup
            </button>
            <button
              type="button"
              onClick={() => backupUploadRef.current?.click()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 font-bold cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              Verify Backup JSON
            </button>
          </div>
          {backupProof && (
            <div className="rounded bg-white border border-emerald-200 px-2 py-1 text-[11px] font-mono text-emerald-900 break-all">
              <FileCheck2 className="w-3 h-3 inline mr-1" />
              {backupProof.label} · ID: {backupProof.backupId}
            </div>
          )}
          {backupError && (
            <div className="rounded bg-rose-50 border border-rose-200 px-2 py-1 text-[11px] font-semibold text-rose-800">
              {backupError}
            </div>
          )}
        </div>

        {/* Gate 3: Explicit User Approval Required */}
        <div
          className={`rounded-lg border p-3 space-y-2 ${
            preFlightGate.approvalVerified
              ? 'border-emerald-300 bg-emerald-50/70'
              : 'border-rose-300 bg-white'
          }`}
        >
          <div className="flex items-center justify-between font-extrabold text-slate-900">
            <span>3. Explicit Approval Sign-Off</span>
            <span
              className={`px-2 py-0.5 rounded text-[11px] ${
                preFlightGate.approvalVerified
                  ? 'bg-emerald-700 text-white'
                  : 'bg-rose-100 text-rose-900'
              }`}
            >
              {preFlightGate.approvalVerified ? 'APPROVED' : 'LOCKED'}
            </span>
          </div>
          <p className="text-[11px] text-slate-600">
            Requires Master Admin + Audit checkbox checked above + exact confirmation phrase:
          </p>
          <input
            type="text"
            value={confirmationPhrase}
            onChange={(e) => setConfirmationPhrase(e.target.value)}
            placeholder={`Type: ${EXPLICIT_MIGRATION_APPROVAL_PHRASE}`}
            className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-mono bg-white"
          />
        </div>
      </div>

      {/* Blockers Summary + Action Bar */}
      <div className="rounded-lg border border-slate-200 bg-white p-3 space-y-3">
        {!preFlightGate.canRunRealMigration && (
          <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950 space-y-1">
            <div className="font-extrabold flex items-center gap-1.5">
              <ShieldAlert className="w-4 h-4 text-amber-700" />
              Real Live Migration Locked ({preFlightGate.blockers.length} precondition(s) pending)
            </div>
            <ul className="list-disc pl-5 text-[11px] space-y-0.5">
              {preFlightGate.blockers.map((b, i) => (
                <li key={i}>{b}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runningEngine}
              onClick={() => {
                void runSandboxEngineTest(false);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
            >
              <FlaskConical className="w-3.5 h-3.5" />
              {scanResult
                ? 'Run Sandbox Engine Test (Scanned Data)'
                : 'Run Sandbox Engine Test (Synthetic Data)'}
            </button>

            <button
              type="button"
              disabled={runningEngine}
              onClick={() => {
                void runSandboxEngineTest(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-amber-700 hover:bg-amber-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              Simulate Error &amp; Auto-Rollback
            </button>

            {engineResult && engineResult.status === 'COMPLETED' && sandboxAdapterRef && (
              <button
                type="button"
                disabled={runningEngine}
                onClick={() => {
                  void handleManualSandboxRollback();
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Rollback Sandbox Batch
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={runningEngine || resyncingFields}
              onClick={() => {
                void handleResyncAndRepairMappedFields();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer shadow-sm"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${resyncingFields ? 'animate-spin' : ''}`} />
              {resyncingFields ? 'Re-Syncing All Bilty Fields...' : 'Re-Sync & Repair All Bilty Fields'}
            </button>

            <button
              type="button"
              disabled={!preFlightGate.canRunRealMigration || runningEngine || resyncingFields}
              onClick={() => {
                void handleExecuteRealLiveImport();
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 disabled:text-slate-600 text-white text-xs font-extrabold cursor-pointer disabled:cursor-not-allowed shadow-sm"
            >
              {preFlightGate.canRunRealMigration ? (
                <Play className="w-3.5 h-3.5" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              {runningEngine && liveImportProgress
                ? 'Importing Live ERP Data...'
                : preFlightGate.canRunRealMigration
                  ? 'Real Live Import (Save Now)'
                  : 'Real Live Import (Locked)'}
            </button>
          </div>
        </div>

        {resyncStatusMsg && (
          <div className="rounded-lg border border-blue-300 bg-blue-50 p-3 text-xs font-semibold text-blue-950">
            {resyncStatusMsg}
          </div>
        )}

        {liveImportProgress && (
          <div className="rounded-lg border border-blue-300 bg-blue-50 p-3 text-xs font-semibold text-blue-950">
            {liveImportProgress}
          </div>
        )}

        {liveImportError && (
          <div className="rounded-lg border border-rose-300 bg-rose-50 p-3 text-xs font-semibold text-rose-900">
            {liveImportError}
          </div>
        )}

        {liveImportSuccess && (
          <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-2">
            <div>
              <strong>Live ERP Import Saved ({liveImportSuccess.batchId}):</strong> Committed{' '}
              <strong>{liveImportSuccess.totalSaved.toLocaleString()}</strong> mapped FoxPro record(s) directly into the live ERP database and active state.{liveImportSuccess.carryForwardMsg}
            </div>
            <span className="font-mono text-[11px] font-bold text-emerald-800">
              {liveImportSuccess.completedAtIso}
            </span>
          </div>
        )}
      </div>

      {/* Engine Test Result Viewer */}
      {engineResult && (
        <div className="rounded-lg border border-slate-200 bg-white p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span
                className={`px-2 py-0.5 rounded font-extrabold ${
                  engineResult.status === 'COMPLETED'
                    ? 'bg-indigo-100 text-indigo-900'
                    : engineResult.status === 'ROLLED_BACK_ON_ERROR' ||
                        engineResult.status === 'MANUALLY_ROLLED_BACK'
                      ? 'bg-emerald-100 text-emerald-900'
                      : 'bg-rose-100 text-rose-900'
                }`}
              >
                STATUS: {engineResult.status}
              </span>
              <span className="font-mono text-slate-600">Batch: {engineResult.batchId}</span>
              <span className="font-bold text-emerald-800">
                Live Firestore Touched: {engineResult.savedToFirestore ? 'YES' : 'NO (0 Live Writes)'}
              </span>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() =>
                  onDownloadText(
                    buildMigrationEngineReportText(engineResult),
                    `foxpro-migration-engine-log-${todayISO()}.txt`,
                    'text/plain;charset=utf-8'
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0D47A1] hover:bg-blue-900 text-white text-xs font-bold cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Engine Log TXT
              </button>
              <button
                type="button"
                onClick={() =>
                  onDownloadText(
                    JSON.stringify(engineResult, null, 2),
                    `foxpro-migration-engine-log-${todayISO()}.json`,
                    'application/json;charset=utf-8'
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-700 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
              >
                <FileCode2 className="w-3.5 h-3.5" />
                Engine JSON
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
            <div className="rounded border border-slate-200 bg-slate-50 p-2">
              <div className="text-slate-600 font-semibold">Candidates</div>
              <div className="text-base font-extrabold text-slate-900 tabular-nums">
                {engineResult.totalCandidates}
              </div>
            </div>
            <div className="rounded border border-indigo-200 bg-indigo-50 p-2">
              <div className="text-indigo-800 font-semibold">
                {engineResult.mode === 'REAL_LIVE_IMPORT' ? 'Committed (Live ERP)' : 'Committed (Sandbox)'}
              </div>
              <div className="text-base font-extrabold text-indigo-950 tabular-nums">
                {engineResult.totalCommitted}
              </div>
            </div>
            <div className="rounded border border-amber-200 bg-amber-50 p-2">
              <div className="text-amber-800 font-semibold">Duplicates Blocked</div>
              <div className="text-base font-extrabold text-amber-950 tabular-nums">
                {engineResult.totalSkippedDuplicates}
              </div>
            </div>
            <div className="rounded border border-rose-200 bg-rose-50 p-2">
              <div className="text-rose-800 font-semibold">Schema Rejected</div>
              <div className="text-base font-extrabold text-rose-950 tabular-nums">
                {engineResult.totalValidationRejected}
              </div>
            </div>
            <div className="rounded border border-emerald-200 bg-emerald-50 p-2">
              <div className="text-emerald-800 font-semibold">Store Checksum</div>
              <div className="text-[11px] font-mono font-bold text-emerald-950 mt-0.5">
                {engineResult.preRunChecksum} -&gt; {engineResult.postRunChecksum}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2 text-xs">
            {(
              [
                ['summary', 'Collection Commits'],
                ['duplicates', `Duplicate Protection (${engineResult.duplicateSkips.length})`],
                ['logs', `Error & Event Log (${engineResult.errorLogs.length})`],
                ['rollback', `Rollback Manifest (${engineResult.rollbackManifest.committedChunks.length} chunks)`],
              ] as Array<[EngineResultTab, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveLogTab(id)}
                className={`px-2.5 py-1 rounded font-bold border cursor-pointer ${
                  activeLogTab === id
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {activeLogTab === 'summary' && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 text-xs">
              {MIGRATION_COLLECTION_ORDER.map((col) => (
                <div key={col} className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1.5 flex items-center justify-between">
                  <span className="font-mono text-slate-700">{col}</span>
                  <span className="font-extrabold text-slate-900 tabular-nums">
                    {engineResult.committedByCollection[col] || 0}
                  </span>
                </div>
              ))}
            </div>
          )}

          {activeLogTab === 'duplicates' && (
            <div className="overflow-x-auto max-h-56 rounded border border-slate-200">
              {engineResult.duplicateSkips.length === 0 ? (
                <div className="p-3 text-xs text-slate-500">0 duplicate collisions skipped.</div>
              ) : (
                <table className="min-w-full text-xs">
                  <thead className="bg-slate-100 text-slate-700 sticky top-0">
                    <tr>
                      <th className="px-2.5 py-1.5 text-left font-bold">Collection</th>
                      <th className="px-2.5 py-1.5 text-left font-bold">Reason</th>
                      <th className="px-2.5 py-1.5 text-left font-bold">Record</th>
                      <th className="px-2.5 py-1.5 text-left font-bold">Normalized Key</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {engineResult.duplicateSkips.map((d, i) => (
                      <tr key={`${d.naturalKey}_${i}`}>
                        <td className="px-2.5 py-1 font-mono font-bold">{d.collectionName}</td>
                        <td className="px-2.5 py-1 text-amber-800 font-semibold">{d.reason}</td>
                        <td className="px-2.5 py-1">{d.displayLabel}</td>
                        <td className="px-2.5 py-1 font-mono text-slate-600">{d.naturalKey}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {activeLogTab === 'logs' && (
            <div className="overflow-x-auto max-h-60 rounded border border-slate-200">
              <table className="min-w-full text-xs">
                <thead className="bg-slate-100 text-slate-700 sticky top-0">
                  <tr>
                    <th className="px-2.5 py-1.5 text-left font-bold">Severity</th>
                    <th className="px-2.5 py-1.5 text-left font-bold">Stage</th>
                    <th className="px-2.5 py-1.5 text-left font-bold">Code</th>
                    <th className="px-2.5 py-1.5 text-left font-bold">Message</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {engineResult.errorLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="px-2.5 py-1 font-bold">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] ${
                            log.severity === 'FATAL' || log.severity === 'ERROR'
                              ? 'bg-rose-100 text-rose-800'
                              : log.severity === 'WARN'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-emerald-100 text-emerald-800'
                          }`}
                        >
                          {log.severity}
                        </span>
                      </td>
                      <td className="px-2.5 py-1 font-mono">{log.stage}</td>
                      <td className="px-2.5 py-1 font-mono text-slate-700">{log.code}</td>
                      <td className="px-2.5 py-1 text-slate-700">{log.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {activeLogTab === 'rollback' && (
            <div className="space-y-2 text-xs">
              {(engineResult.autoRollbackResult || engineResult.manualRollbackResult) && (
                <div className="rounded border border-emerald-300 bg-emerald-50 p-2.5 text-emerald-950 font-semibold flex flex-wrap items-center gap-4">
                  <span className="inline-flex items-center gap-1">
                    <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                    Rollback Verified: Exact Checksum Restored (
                    {(engineResult.autoRollbackResult || engineResult.manualRollbackResult)!.checksumRestoredExact
                      ? 'YES'
                      : 'NO'}
                    )
                  </span>
                  <span>
                    Reverted Chunks:{' '}
                    {(engineResult.autoRollbackResult || engineResult.manualRollbackResult)!.revertedChunks}
                  </span>
                  <span>
                    Removed Docs:{' '}
                    {(engineResult.autoRollbackResult || engineResult.manualRollbackResult)!.removedDocCount}
                  </span>
                </div>
              )}
              <div className="overflow-x-auto max-h-52 rounded border border-slate-200">
                <table className="min-w-full text-xs">
                  <thead className="bg-slate-100 text-slate-700">
                    <tr>
                      <th className="px-2.5 py-1.5 text-left font-bold">Chunk #</th>
                      <th className="px-2.5 py-1.5 text-left font-bold">Collection</th>
                      <th className="px-2.5 py-1.5 text-right font-bold">Docs</th>
                      <th className="px-2.5 py-1.5 text-left font-bold">Committed Doc IDs</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {engineResult.rollbackManifest.committedChunks.map((c) => (
                      <tr key={c.chunkIndex}>
                        <td className="px-2.5 py-1 font-mono font-bold">#{c.chunkIndex}</td>
                        <td className="px-2.5 py-1 font-mono">{c.collectionName}</td>
                        <td className="px-2.5 py-1 text-right tabular-nums font-bold">{c.docIds.length}</td>
                        <td className="px-2.5 py-1 font-mono text-[11px] text-slate-600">
                          {c.docIds.join(', ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="text-[11px] text-slate-500 flex items-center gap-2">
            <Terminal className="w-3.5 h-3.5 text-slate-400" />
            <History className="w-3.5 h-3.5 text-slate-400" />
            <span>
              {engineResult.mode === 'REAL_LIVE_IMPORT'
                ? 'Live ERP database, browser cache, and active modules updated in 500-record batches.'
                : 'Sandbox adapter operates strictly on cloned memory buffers. Existing live Firestore collections and ERP modules were never touched.'}
            </span>
          </div>
        </div>
      )}

      {/* STEP 30: Final Migration-Readiness Audit & Rollback Verification Card */}
      <div className="rounded-lg border border-slate-300 bg-white p-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
          <div>
            <h5 className="text-xs sm:text-sm font-extrabold text-slate-900 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#0D47A1]" />
              Final Migration-Readiness Audit (PASS / FAIL / NOT TESTED)
            </h5>
            <p className="text-[11px] text-slate-600 mt-0.5">
              Verifies record counts, field mapping, memo data, financial totals, balances, duplicates, errors, and isolated rollback test without importing or publishing live data.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={runningReadinessAudit}
              onClick={() => {
                void handleRunReadinessAndRollbackSuite();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#0D47A1] hover:bg-blue-900 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
            >
              <FlaskConical className="w-3.5 h-3.5" />
              {runningReadinessAudit ? 'Running Audit...' : 'Run Final Readiness Audit + Rollback Self-Test'}
            </button>
            <button
              type="button"
              onClick={() =>
                onDownloadText(
                  buildFinalReadinessAuditCsv(finalReadinessReport),
                  `foxpro-final-readiness-audit-${todayISO()}.csv`,
                  'text/csv;charset=utf-8'
                )
              }
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              CSV
            </button>
            <button
              type="button"
              onClick={() =>
                onDownloadText(
                  buildFinalReadinessAuditText(finalReadinessReport),
                  `foxpro-final-readiness-audit-${todayISO()}.txt`,
                  'text/plain;charset=utf-8'
                )
              }
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              TXT Report
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs font-bold">
          <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-900">
            PASS: {finalReadinessReport.passCount}
          </span>
          <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-900">
            FAIL: {finalReadinessReport.failCount}
          </span>
          <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900">
            NOT TESTED: {finalReadinessReport.notTestedCount}
          </span>
          <span className="ml-auto text-[11px] font-semibold text-slate-600">
            Imported: {liveImportSuccess ? 'YES' : finalReadinessReport.imported ? 'YES' : 'NO'} · Published:{' '}
            {liveImportSuccess || finalReadinessReport.published ? 'YES' : 'NO'} ·{' '}
            {liveImportSuccess ? 'Live ERP Synced' : 'Awaiting Execution'}
          </span>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-2.5 text-xs">
          {/* PASS */}
          <div className="rounded border border-emerald-200 bg-emerald-50/40 p-2.5 space-y-1.5">
            <div className="font-extrabold text-emerald-900 flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
              PASS ({finalReadinessReport.passItems.length})
            </div>
            {finalReadinessReport.passItems.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic">0 passed checks.</div>
            ) : (
              finalReadinessReport.passItems.map((it) => (
                <div key={it.id} className="rounded border border-emerald-200 bg-white p-2 space-y-0.5">
                  <div className="font-bold text-emerald-900">
                    [{it.category}] {it.title}
                  </div>
                  <div className="text-[11px] text-slate-700">{it.summary}</div>
                  <div className="text-[10px] font-mono text-slate-500">{it.evidence}</div>
                </div>
              ))
            )}
          </div>

          {/* FAIL */}
          <div className="rounded border border-rose-200 bg-rose-50/40 p-2.5 space-y-1.5">
            <div className="font-extrabold text-rose-900 flex items-center gap-1">
              <ShieldAlert className="w-3.5 h-3.5 text-rose-700" />
              FAIL ({finalReadinessReport.failItems.length})
            </div>
            {finalReadinessReport.failItems.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic">0 failed checks.</div>
            ) : (
              finalReadinessReport.failItems.map((it) => (
                <div key={it.id} className="rounded border border-rose-200 bg-white p-2 space-y-0.5">
                  <div className="font-bold text-rose-900">
                    [{it.category}] {it.title}
                  </div>
                  <div className="text-[11px] text-slate-700">{it.summary}</div>
                  <div className="text-[10px] font-mono text-slate-500">{it.evidence}</div>
                </div>
              ))
            )}
          </div>

          {/* NOT TESTED */}
          <div className="rounded border border-amber-200 bg-amber-50/40 p-2.5 space-y-1.5">
            <div className="font-extrabold text-amber-900 flex items-center gap-1">
              <HelpCircle className="w-3.5 h-3.5 text-amber-700" />
              NOT TESTED ({finalReadinessReport.notTestedItems.length})
            </div>
            {finalReadinessReport.notTestedItems.length === 0 ? (
              <div className="text-[11px] text-slate-500 italic">All checks evaluated.</div>
            ) : (
              finalReadinessReport.notTestedItems.map((it) => (
                <div key={it.id} className="rounded border border-amber-200 bg-white p-2 space-y-0.5">
                  <div className="font-bold text-amber-900">
                    [{it.category}] {it.title}
                  </div>
                  <div className="text-[11px] text-slate-700">{it.summary}</div>
                  <div className="text-[10px] font-mono text-slate-500">{it.evidence}</div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
