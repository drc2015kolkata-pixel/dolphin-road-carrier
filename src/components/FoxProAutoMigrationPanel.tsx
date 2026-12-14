import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Database,
  Download,
  FileWarning,
  FolderOpen,
  FolderUp,
  GitCompareArrows,
  HardDrive,
  HelpCircle,
  Layers,
  Lock,
  Pause,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Upload,
  XCircle,
} from 'lucide-react';
import {
  AutoCollectedOldDataResult,
  AuditReviewCheckItem,
  AuditReviewGateReport,
  runReadOnlyMigrationSimulationFromIdbArchive,
} from '../lib/foxproDbfImport';
import {
  buildUnsupportedFilesCsv,
  classifyAndMergeFoxProUploads,
  ClassifiedUploadEntry,
  collectDirectoryHandleFiles,
  DirectoryHandleLike,
  extractRawFolderUploadCandidates,
  FolderUploadControlHandle,
  FolderUploadFinalizeResult,
  FolderUploadProgressState,
  FOXPRO_ARCHIVE_MAX_MB,
  FOXPRO_MAX_CHUNK_RETRIES,
  loadSavedFolderUploadResumeState,
  loadSavedZipUploadResumeState,
  readDropDataTransferToFiles,
  saveFolderUploadResumeState,
  saveZipUploadResumeState,
  SavedFolderUploadResumeState,
  SavedZipUploadResumeState,
  UploadBatchClassificationSummary,
  uploadRawFolderInChunks,
  uploadZipArchiveInChunks,
  withRelativePathOnFile,
  ZipUploadProgressState,
} from '../lib/foxproUploadStaging';
import {
  buildCombinedFoxProFullScanMarkdown,
  buildFoxProFileScanReportCsv,
  buildFoxProFileScanReportText,
  FoxProFileScanReport,
} from '../lib/foxproFileScanner';
import {
  computeFileSha256InWorker,
  scanFoxProSourcesInWorker,
  sliceAndHashChunkInWorker,
  terminateFoxproWorker,
} from '../lib/foxproZipWorkerClient';
import { type ZipBatchProgress } from '../lib/zipBatchReader';
import {
  getErpAuthHeaders,
  hasActiveAdminSessionToken,
  loadSavedErpSession,
} from '../lib/firestoreStore';
import {
  captureLiveErpSnapshot,
  LiveErpIntegrityVerification,
  verifyLiveDataUnchanged,
} from '../lib/foxproDryRunVerifier';
import { FoxProFieldMappingScreen } from './FoxProFieldMappingScreen';
import { FoxProDryRunSection } from './FoxProDryRunSection';
import { FoxProCalculationAuditSection } from './FoxProCalculationAuditSection';
import { FoxProMigrationEngineSection } from './FoxProMigrationEngineSection';
import { normalizeFyLabel, todayISO } from '../lib/formatters';
import {
  CompanySettings,
  ConsignmentNote,
  Driver,
  Invoice,
  LorryHire,
  Party,
  TransactionRecord,
  Vehicle,
} from '../types/erp';

type MigrationSectionId =
  | 'upload'
  | 'scan'
  | 'mapping'
  | 'dryrun'
  | 'errors'
  | 'status';

export interface FoxProAutoMigrationPanelProps {
  ownerUid: string;
  isMasterAdmin: boolean;
  adminUserId: string;
  activeFy: string;
  company: CompanySettings;
  allData: {
    parties: Party[];
    vehicles: Vehicle[];
    drivers: Driver[];
    consignments: ConsignmentNote[];
    invoices: Invoice[];
    lorryHires: LorryHire[];
    transactions: TransactionRecord[];
  };
}

const SECTION_TABS: Array<{
  id: MigrationSectionId;
  label: string;
  shortDesc: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'upload', label: '1. File Upload', shortDesc: 'Folder, DBF, FPT/DBT, ZIP', icon: FolderUp },
  { id: 'scan', label: '2. File Scan', shortDesc: 'Inventory, Memos, FY & Div', icon: FolderOpen },
  { id: 'mapping', label: '3. Field Mapping', shortDesc: 'FoxPro -> ERP Schema', icon: GitCompareArrows },
  { id: 'dryrun', label: '4. Dry Run', shortDesc: 'Read-Only Simulation', icon: Play },
  { id: 'errors', label: '5. Error Report', shortDesc: 'Quality, Math & Dupes', icon: FileWarning },
  { id: 'status', label: '6. Migration Status', shortDesc: 'PASS / FAIL / NOT TESTED', icon: ShieldCheck },
];

const INITIAL_NOT_TESTED_ITEMS: AuditReviewCheckItem[] = [
  {
    id: 'init-file-counts',
    domain: 'File Counts',
    checkTitle: 'Source File Inventory & Safety Scan',
    verdict: 'NOT TESTED',
    summary: 'No FoxPro folder, ZIP archive, or browser DBF dump has been scanned yet.',
    evidence: 'Awaiting read-only upload or archive load',
    actionRequired: 'Go to Section 1 (File Upload) to select FoxPro files or load archived DBFs.',
  },
  {
    id: 'init-record-counts',
    domain: 'Record Counts',
    checkTitle: 'Active Row Verification & Row Integrity',
    verdict: 'NOT TESTED',
    summary: 'Active, deleted (*), and damaged DBF row counts have not been inspected yet.',
    evidence: '0 rows scanned',
  },
  {
    id: 'init-memo-links',
    domain: 'Memo Links',
    checkTitle: 'DBF <-> FPT/DBT Memo Pairing & Pointers',
    verdict: 'NOT TESTED',
    summary: 'Memo (.FPT/.DBT) companion files and block pointers have not been scanned yet.',
    evidence: '0 memo tables inspected',
  },
  {
    id: 'init-field-mappings',
    domain: 'Field Mappings',
    checkTitle: 'FoxPro-to-ERP Schema & Column Mapping',
    verdict: 'NOT TESTED',
    summary: 'Column types, destination modules, and uncertain/unmatched fields not yet scanned.',
    evidence: '0 fields mapped',
  },
  {
    id: 'init-fy',
    domain: 'Financial Years',
    checkTitle: 'Transaction Date FY Resolution (FY 2025-26 / FY 2026-27)',
    verdict: 'NOT TESTED',
    summary: 'Actual transaction date FY detection and undated record checks pending scan.',
    evidence: '0 records dated',
  },
  {
    id: 'init-divisions',
    domain: 'Divisions',
    checkTitle: 'Business Division Separation (FTL / LOGISTICS / PTL / COURIER)',
    verdict: 'NOT TESTED',
    summary: 'Division isolation and unmixed boundary checks pending source scan.',
    evidence: '0 division records checked',
  },
  {
    id: 'init-formulas',
    domain: 'Formulas',
    checkTitle: 'FoxPro vs ERP Formulas & Debit-Credit Check',
    verdict: 'NOT TESTED',
    summary: 'Freight, GST, TDS, advance, payment, balance & Dr/Cr checks pending scan.',
    evidence: 'Existing ERP formulas remain 100% untouched',
  },
  {
    id: 'init-duplicates',
    domain: 'Duplicates',
    checkTitle: 'Exact & Possible Duplicate Audit (No Auto-Delete/Merge)',
    verdict: 'NOT TESTED',
    summary: 'Party, Vehicle, CN/LR, Bills & Vouchers duplicate scan not yet executed.',
    evidence: '0 records compared',
  },
];

function triggerTextDownload(content: string, fileName: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function FoxProAutoMigrationPanel({
  ownerUid,
  isMasterAdmin,
  adminUserId,
  activeFy,
  company,
  allData,
}: FoxProAutoMigrationPanelProps) {
  const [activeSection, setActiveSection] = useState<MigrationSectionId>('upload');
  const [showAllSections, setShowAllSections] = useState(false);
  const [targetFyChoice, setTargetFyChoice] = useState<'AUTO' | 'FY 2025-26' | 'FY 2026-27'>('AUTO');
  const [scanning, setScanning] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [scanResult, setScanResult] = useState<AutoCollectedOldDataResult | null>(null);
  const [fileScanReport, setFileScanReport] = useState<FoxProFileScanReport | null>(null);
  const [expandedScanTablePath, setExpandedScanTablePath] = useState<string | null>(null);
  const [selectedSourceLabel, setSelectedSourceLabel] = useState<string>('No files loaded yet');
  const [approvalAcknowledged, setApprovalAcknowledged] = useState(false);
  const [reviewerNote, setReviewerNote] = useState('');
  const [batchProgressText, setBatchProgressText] = useState<string | null>(null);
  const [zipProgressState, setZipProgressState] = useState<{
    stageLabel: string;
    detail: string;
    percent: number;
    batchIndex?: number;
    totalBatches?: number;
    entriesChecked?: number;
    totalEntries?: number;
  } | null>(null);

  // Staging queue for STEP 24 (supports merging Folder 0001 + Folder 0002 + DBF/FPT/DBT/ZIP)
  const [stagedEntries, setStagedEntries] = useState<ClassifiedUploadEntry[]>([]);
  const [isDraggingOver, setIsDraggingOver] = useState(false);

  // Section 3 (Field Mapping Screen) in-memory manual-review flags & notes (never saved to DB)
  const [extraManualFlags, setExtraManualFlags] = useState<Record<string, boolean>>({});
  const [reviewerNotes, setReviewerNotes] = useState<Record<string, string>>({});
  const [liveErpVerification, setLiveErpVerification] =
    useState<LiveErpIntegrityVerification | null>(null);

  const folderInputRef = useRef<HTMLInputElement>(null);
  const folder0001InputRef = useRef<HTMLInputElement>(null);
  const folder0002InputRef = useRef<HTMLInputElement>(null);
  const filesInputRef = useRef<HTMLInputElement>(null);
  const chunkedServerZipInputRef = useRef<HTMLInputElement>(null);

  const [folderUploadProgress, setFolderUploadProgress] =
    useState<FolderUploadProgressState | null>(null);
  const [folderVerificationResult, setFolderVerificationResult] =
    useState<FolderUploadFinalizeResult | null>(null);
  const [savedResumeSession, setSavedResumeSession] =
    useState<SavedFolderUploadResumeState | null>(null);
  const [activeFolderSessionId, setActiveFolderSessionId] = useState<string | null>(null);
  const [folderUploadPaused, setFolderUploadPaused] = useState(false);

  const folderControllerRef = useRef<FolderUploadControlHandle | null>(null);
  const resumeTargetSessionIdRef = useRef<string | undefined>(undefined);

  const [zipUploadProgress, setZipUploadProgress] = useState<ZipUploadProgressState | null>(null);
  const [savedZipResumeSession, setSavedZipResumeSession] =
    useState<SavedZipUploadResumeState | null>(null);
  const [zipUploadPaused, setZipUploadPaused] = useState(false);

  const zipControllerRef = useRef<FolderUploadControlHandle | null>(null);
  const resumeZipSessionIdRef = useRef<string | undefined>(undefined);
  const scanAbortControllerRef = useRef<AbortController | null>(null);
  const activeWorkSignatureRef = useRef<string | null>(null);
  const lastScannedSignatureRef = useRef<string | null>(null);

  const buildFilesSignature = (files: File[], fyChoice: string): string => {
    const items = files
      .map((f) => {
        const rel =
          ((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name || '').toLowerCase();
        return `${rel}:${f.size}:${f.lastModified || 0}`;
      })
      .sort();
    return `${fyChoice}::${items.length}::${items.join('|')}`;
  };

  useEffect(() => {
    const sess = loadSavedErpSession();
    const isAdminSess = Boolean(sess?.isMasterAdmin || hasActiveAdminSessionToken());

    const saved = loadSavedFolderUploadResumeState();
    if (saved) {
      if (!isAdminSess) {
        setSavedResumeSession(saved);
      } else {
        void (async () => {
          try {
            const resp = await fetch(
              `/api/foxpro/folder-status?sessionId=${encodeURIComponent(saved.sessionId)}`,
              { credentials: 'same-origin', headers: getErpAuthHeaders() }
            );
            if (!resp.ok) {
              saveFolderUploadResumeState(null);
              setSavedResumeSession(null);
              return;
            }
            const json = (await resp.json()) as {
              ok?: boolean;
              totalFiles?: number;
              totalBytes?: number;
              uploadedBytes?: number;
              verifiedFiles?: number;
              rootFolderName?: string;
            };
            if (json.ok) {
              const synced: SavedFolderUploadResumeState = {
                sessionId: saved.sessionId,
                rootFolderName: json.rootFolderName || saved.rootFolderName,
                totalFiles: json.totalFiles ?? saved.totalFiles,
                totalBytes: json.totalBytes ?? saved.totalBytes,
                uploadedBytes: json.uploadedBytes ?? saved.uploadedBytes,
                verifiedFiles: json.verifiedFiles ?? saved.verifiedFiles,
                updatedAt: Date.now(),
              };
              saveFolderUploadResumeState(synced);
              setSavedResumeSession(synced);
            }
          } catch {
            setSavedResumeSession(saved);
          }
        })();
      }
    }

    const savedZip = loadSavedZipUploadResumeState();
    if (savedZip) {
      if (!isAdminSess) {
        setSavedZipResumeSession(savedZip);
      } else {
        void (async () => {
          try {
            const resp = await fetch(
              `/api/foxpro/upload-status?sessionId=${encodeURIComponent(savedZip.sessionId)}`,
              { credentials: 'same-origin', headers: getErpAuthHeaders() }
            );
            if (!resp.ok) {
              saveZipUploadResumeState(null);
              setSavedZipResumeSession(null);
              return;
            }
            const json = (await resp.json()) as {
              ok?: boolean;
              fileName?: string;
              totalBytes?: number;
              receivedBytes?: number;
              lastModified?: number;
            };
            if (json.ok) {
              const synced: SavedZipUploadResumeState = {
                sessionId: savedZip.sessionId,
                fileName: json.fileName || savedZip.fileName,
                totalBytes: json.totalBytes ?? savedZip.totalBytes,
                receivedBytes: json.receivedBytes ?? savedZip.receivedBytes,
                lastModified: json.lastModified ?? savedZip.lastModified,
                expectedSha256: savedZip.expectedSha256,
                updatedAt: Date.now(),
              };
              saveZipUploadResumeState(synced);
              setSavedZipResumeSession(synced);
            }
          } catch {
            setSavedZipResumeSession(savedZip);
          }
        })();
      }
    }
  }, []);

  const forcedFyValue = targetFyChoice === 'AUTO' ? undefined : targetFyChoice;

  const stagedSummary: UploadBatchClassificationSummary = useMemo(
    () =>
      classifyAndMergeFoxProUploads({
        incomingFiles: [],
        existingEntries: stagedEntries,
      }),
    [stagedEntries]
  );

  const formatZipBatchLabel = (phaseLabel: string, p: ZipBatchProgress) => {
    const entryHint = p.currentEntry ? ` · ${p.currentEntry}` : '';
    return `${phaseLabel}: ${p.zipName} · Batch ${p.batchIndex}/${p.totalBatches} · Checked ${p.entriesChecked}/${p.totalEntries} entries${entryHint}`;
  };

  const updateZipProgressFromScan = (phaseIndex: 1 | 2, phaseLabel: string, p: ZipBatchProgress) => {
    const basePct = phaseIndex === 1 ? 5 : 52;
    const spanPct = 45;
    const rawRatio = p.totalEntries > 0 ? p.entriesChecked / p.totalEntries : p.batchIndex / Math.max(1, p.totalBatches);
    const percent = Math.min(99, Math.max(basePct, Math.round(basePct + rawRatio * spanPct)));
    const detail = formatZipBatchLabel(phaseLabel, p);
    setBatchProgressText(detail);
    setZipProgressState({
      stageLabel: phaseLabel,
      detail,
      percent,
      batchIndex: p.batchIndex,
      totalBatches: p.totalBatches,
      entriesChecked: p.entriesChecked,
      totalEntries: p.totalEntries,
    });
  };

  const persistCombinedReportBestEffort = async (
    report: FoxProFileScanReport,
    semanticRes: AutoCollectedOldDataResult | null
  ) => {
    try {
      const sess = loadSavedErpSession();
      if (!sess?.isMasterAdmin && !hasActiveAdminSessionToken()) return;
      const markdown = buildCombinedFoxProFullScanMarkdown(report, semanticRes);
      await fetch('/api/foxpro/save-scan-report', {
        method: 'POST',
        credentials: 'same-origin',
        headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ markdown, reportJson: report }),
      });
    } catch {
      // Non-blocking best-effort workspace persistence
    }
  };

  const runReadOnlyScanForSummary = async (
    summary: UploadBatchClassificationSummary,
    options?: { forceRescan?: boolean; zipArchiveVerificationNote?: string }
  ) => {
    const sig = buildFilesSignature(summary.supportedFiles, targetFyChoice);
    if (!options?.forceRescan) {
      if (activeWorkSignatureRef.current === sig) {
        setStatusMessage(
          'Scan/upload is already running for these exact files (duplicate scan prevented).'
        );
        return;
      }
      if (lastScannedSignatureRef.current === sig && scanResult) {
        setStatusMessage(
          'Duplicate scan prevented: these exact FoxPro files are already scanned. Click Re-Scan if you want to run a fresh pass.'
        );
        return;
      }
    }

    activeWorkSignatureRef.current = sig;
    if (scanAbortControllerRef.current) {
      scanAbortControllerRef.current.abort('superseded');
    }
    const scanCtrl = new AbortController();
    scanAbortControllerRef.current = scanCtrl;

    setStagedEntries(summary.allEntries);
    setApprovalAcknowledged(false);
    setExpandedScanTablePath(null);
    setScanning(true);
    setErrorMessage(null);
    setStatusMessage(null);
    setBatchProgressText('Starting non-blocking Web Worker single-pass scanner...');
    setZipProgressState({
      stageLabel: 'Initializing Web Worker Single-Pass Scanner',
      detail: `Preparing ${summary.supportedCount} supported file(s) across folders (0001:${summary.folder0001Count}, 0002:${summary.folder0002Count})...`,
      percent: 4,
    });

    const preRunSnapshot = captureLiveErpSnapshot(allData);

    try {
      if (summary.supportedFiles.length === 0) {
        const emptyResult = await scanFoxProSourcesInWorker({
          files: [],
          preRejectedEntries: summary.preRejectedEntries,
          activeFy,
          forcedTargetFy: forcedFyValue ? normalizeFyLabel(forcedFyValue) : undefined,
          bankAccountName: company.bankName || 'PUNJAB NATIONAL BANK',
          ownerUid,
          branchCode: 'KOL-HQ',
          staffCode: adminUserId || 'ADMIN',
          existingInvoices: [],
          existingParties: [],
          existingVehicles: [],
          existingDrivers: [],
          existingConsignments: [],
          existingLorryHires: [],
          existingTransactions: [],
          signal: scanCtrl.signal,
        });
        setFileScanReport(emptyResult.pureScan);
        setScanResult(null);
        setLiveErpVerification(verifyLiveDataUnchanged(preRunSnapshot, allData));
        setSelectedSourceLabel(
          `${summary.totalSelected} file(s) scanned · 0 supported FoxPro data files`
        );
        setErrorMessage(
          `No supported .DBF, .FPT, .DBT, .ZIP, or spreadsheet files found (${summary.unsupportedOrSkippedCount} unsupported/skipped file(s) recorded in Scan Report). Zero records imported.`
        );
        return;
      }

      const normalizedForcedFy = forcedFyValue ? normalizeFyLabel(forcedFyValue) : undefined;
      const { pureScan, semanticRes: res } = await scanFoxProSourcesInWorker({
        files: summary.supportedFiles,
        preRejectedEntries: summary.preRejectedEntries,
        activeFy,
        forcedTargetFy: normalizedForcedFy,
        bankAccountName: company.bankName || 'PUNJAB NATIONAL BANK',
        ownerUid,
        branchCode: 'KOL-HQ',
        staffCode: adminUserId || 'ADMIN',
        existingInvoices: allData.invoices,
        existingParties: allData.parties,
        existingVehicles: allData.vehicles,
        existingDrivers: allData.drivers,
        existingConsignments: allData.consignments,
        existingLorryHires: allData.lorryHires,
        existingTransactions: allData.transactions,
        signal: scanCtrl.signal,
        onProgress: ({ phaseIndex, phaseLabel, progress }) => {
          updateZipProgressFromScan(phaseIndex, phaseLabel, progress);
        },
      });

      lastScannedSignatureRef.current = sig;
      setFileScanReport(pureScan);
      setScanResult(res);
      setLiveErpVerification(verifyLiveDataUnchanged(preRunSnapshot, allData));
      setExtraManualFlags({});
      setReviewerNotes({});
      setSelectedSourceLabel(
        `${summary.supportedCount} supported file(s) (0001:${summary.folder0001Count}, 0002:${summary.folder0002Count}) · ${summary.unsupportedOrSkippedCount} unsupported/skipped`
      );
      void persistCombinedReportBestEffort(pureScan, res);

      const sim = res.migrationSimulationReport;
      const zipNonDataCount = res.sourceAudit?.nonDataFiles?.length || 0;
      const totalUnsupportedNotice =
        summary.unsupportedOrSkippedCount + zipNonDataCount > 0
          ? ` Checked & logged ${summary.unsupportedOrSkippedCount} upload-stage + ${zipNonDataCount} ZIP-internal non-data/unsupported entries.`
          : '';
      const zipCompletenessNote =
        pureScan.zipEntriesDiscovered > 0
          ? ` ZIP verification: ${pureScan.zipEntriesChecked}/${pureScan.zipEntriesDiscovered} entries checked across ${pureScan.batchesProcessed} batch(es) (${pureScan.allFilesCheckedCompletely ? 'COMPLETE' : 'INCOMPLETE'}).`
          : '';
      const archivePrefix = options?.zipArchiveVerificationNote
        ? `${options.zipArchiveVerificationNote} `
        : '';
      setStatusMessage(
        `${archivePrefix}[READ-ONLY WORKER SCAN COMPLETE · ZERO GUESSING · 0 SAVED TO DB] Evaluated ${pureScan.totalFilesEvaluated} file(s), ${pureScan.totalDbfTables} DBF table(s) (${pureScan.totalActiveRows} active rows, ${pureScan.missingOrUnreadableCount} issues, Expected imports=${sim?.totalExpectedImports ?? 0}).${zipCompletenessNote}${totalUnsupportedNotice}`
      );
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setLiveErpVerification(verifyLiveDataUnchanged(preRunSnapshot, allData));
        setStatusMessage('FoxPro worker scan cancelled cleanly. Zero records imported.');
        return;
      }
      setScanResult(null);
      setLiveErpVerification(verifyLiveDataUnchanged(preRunSnapshot, allData));
      setErrorMessage(err instanceof Error ? err.message : 'FoxPro file scan failed.');
    } finally {
      if (activeWorkSignatureRef.current === sig) {
        activeWorkSignatureRef.current = null;
      }
      if (scanAbortControllerRef.current === scanCtrl) {
        scanAbortControllerRef.current = null;
      }
      setBatchProgressText(null);
      setZipProgressState(null);
      setScanning(false);
    }
  };

  const handleChunkedServerZipUpload = async (
    file: File | null | undefined,
    options?: { resumeSessionId?: string; forceRescan?: boolean }
  ) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.zip')) {
      setErrorMessage('Chunked Server Upload accepts a .ZIP archive.');
      return;
    }

    const zipSig = buildFilesSignature([file], targetFyChoice);
    if (!options?.forceRescan && !options?.resumeSessionId) {
      if (activeWorkSignatureRef.current === zipSig) {
        setStatusMessage(
          `ZIP upload/scan is already running for "${file.name}" (duplicate scan prevented).`
        );
        return;
      }
      if (lastScannedSignatureRef.current === zipSig && scanResult) {
        setStatusMessage(
          `Duplicate scan prevented: "${file.name}" (${(file.size / (1024 * 1024)).toFixed(
            2
          )} MB) is already scanned cleanly. Click Re-Scan to re-run.`
        );
        return;
      }
    }

    const sess = loadSavedErpSession();
    if (!sess?.isMasterAdmin && !hasActiveAdminSessionToken()) {
      setErrorMessage(
        'Server chunked upload requires Master Admin session. Running single-pass Web Worker browser ZIP scan instead...'
      );
      const fallbackSummary = classifyAndMergeFoxProUploads({
        incomingFiles: [file],
        existingEntries: [],
        folderSlotHint: 'AUTO',
        isFolderModeHint: false,
        replaceExisting: true,
      });
      await runReadOnlyScanForSummary(fallbackSummary, { forceRescan: options?.forceRescan });
      return;
    }

    activeWorkSignatureRef.current = zipSig;
    const ctrl = new FolderUploadControlHandle((pausedNow) => {
      setZipUploadPaused(pausedNow);
    });
    zipControllerRef.current = ctrl;
    setZipUploadPaused(false);
    setScanning(true);
    setErrorMessage(null);
    setStatusMessage(null);

    const resumeSid =
      options?.resumeSessionId ||
      resumeZipSessionIdRef.current ||
      (savedZipResumeSession &&
      savedZipResumeSession.fileName === file.name &&
      savedZipResumeSession.totalBytes === file.size
        ? savedZipResumeSession.sessionId
        : undefined);
    resumeZipSessionIdRef.current = undefined;

    let sessionIdToCleanOnSuccess = '';
    let shouldCleanupOnExit = false;

    try {
      const { sessionId, fileSha256, finalizeResult: finJson } = await uploadZipArchiveInChunks({
        file,
        resumeSessionId: resumeSid,
        getAuthHeaders: getErpAuthHeaders,
        controller: ctrl,
        chunkBytes: 8 * 1024 * 1024,
        maxRetries: FOXPRO_MAX_CHUNK_RETRIES,
        sliceAndHashChunk: sliceAndHashChunkInWorker,
        computeFileSha256: computeFileSha256InWorker,
        onProgress: (p) => {
          setZipUploadProgress(p);
          setBatchProgressText(p.detailText);
        },
      });

      sessionIdToCleanOnSuccess = sessionId;
      shouldCleanupOnExit = true;
      setSavedZipResumeSession(null);

      const dataExts = new Set(['.dbf', '.fpt', '.dbt', '.xlsx', '.xls', '.csv']);
      const dataEntries = finJson.entries.filter((e) => dataExts.has(e.ext.toLowerCase()));
      const nonDataPreRejected = finJson.entries
        .filter((e) => !dataExts.has(e.ext.toLowerCase()) && e.kind !== 'nested_zip')
        .map((e) => {
          const folder = e.relativePath.includes('/')
            ? e.relativePath.slice(0, e.relativePath.lastIndexOf('/'))
            : 'ROOT';
          return {
            path: `${file.name} -> ${e.relativePath}`,
            folder,
            sizeBytes: e.sizeBytes || 0,
            reason: `Non-DBF / companion file (${e.ext || 'no ext'}) inside archive`,
            category: 'program_or_index' as const,
          };
        });

      for (const errItem of finJson.errors || []) {
        nonDataPreRejected.push({
          path: `${file.name} -> ${errItem.path}`,
          folder: 'ROOT',
          sizeBytes: 0,
          reason: errItem.reason,
          category: 'program_or_index' as const,
        });
      }

      const fetchedFiles: File[] = [];
      const fetchBatchSize = 8;
      for (let i = 0; i < dataEntries.length; i += fetchBatchSize) {
        await ctrl.waitIfPausedOrThrowIfCancelled();
        const batchSlice = dataEntries.slice(i, i + fetchBatchSize);
        const bNum = Math.floor(i / fetchBatchSize) + 1;
        const bTotal = Math.max(1, Math.ceil(dataEntries.length / fetchBatchSize));
        const pct = Math.min(
          82,
          56 + Math.round(((i + batchSlice.length) / Math.max(1, dataEntries.length)) * 26)
        );
        const detail = `Streaming extracted tables batch ${bNum}/${bTotal} (${
          i + batchSlice.length
        }/${dataEntries.length} tables)...`;
        setZipUploadProgress({
          phase: 'loading_tables',
          sessionId,
          fileName: file.name,
          totalBytes: file.size,
          uploadedBytes: file.size,
          percent: pct,
          currentChunkIndex: bNum,
          totalChunks: bTotal,
          retryAttempt: 0,
          maxRetries: FOXPRO_MAX_CHUNK_RETRIES,
          detailText: detail,
        });
        const loaded = await Promise.all(
          batchSlice.map(async (entry) => {
            const resp = await fetch(
              `/api/foxpro/session-file?sessionId=${encodeURIComponent(
                sessionId
              )}&relPath=${encodeURIComponent(entry.relativePath)}`,
              {
                credentials: 'same-origin',
                signal: ctrl.createRequestSignal(),
                headers: getErpAuthHeaders(),
              }
            );
            if (!resp.ok) {
              throw new Error(`Failed to fetch extracted file ${entry.relativePath}`);
            }
            const blob = await resp.blob();
            const leaf = entry.relativePath.split('/').pop() || entry.relativePath;
            const rawFile = new File([blob], leaf, { type: 'application/octet-stream' });
            return withRelativePathOnFile(rawFile, entry.relativePath);
          })
        );
        fetchedFiles.push(...loaded);
      }

      setZipUploadProgress(null);
      zipControllerRef.current = null;

      const summary = classifyAndMergeFoxProUploads({
        incomingFiles: fetchedFiles,
        existingEntries: [],
        folderSlotHint: 'AUTO',
        isFolderModeHint: true,
        replaceExisting: true,
      });
      summary.preRejectedEntries.push(...nonDataPreRejected);

      const archiveNote = `[ZIP CHUNKED & SHA-256 VERIFIED · ${(
        (finJson.archiveBytes || file.size) /
        (1024 * 1024)
      ).toFixed(2)} MB · ${finJson.totalEntries} entries · SHA ${fileSha256.slice(0, 12)}...]`;

      // Release activeWorkSignatureRef before delegating to worker scanner, then stamp ZIP signature too
      activeWorkSignatureRef.current = null;
      await runReadOnlyScanForSummary(summary, {
        forceRescan: true,
        zipArchiveVerificationNote: archiveNote,
      });
      lastScannedSignatureRef.current = zipSig;
    } catch (err) {
      zipControllerRef.current = null;
      setZipUploadPaused(false);
      setZipUploadProgress(null);
      setBatchProgressText(null);
      setZipProgressState(null);
      setScanning(false);

      if (ctrl.isCancelled || (err instanceof DOMException && err.name === 'AbortError')) {
        shouldCleanupOnExit = Boolean(sessionIdToCleanOnSuccess);
        return;
      }

      setSavedZipResumeSession(loadSavedZipUploadResumeState());
      setErrorMessage(
        err instanceof Error
          ? `${err.message} Saved 8 MB ZIP chunk offset preserved for Resume.`
          : 'Chunked server ZIP upload interrupted. Saved chunk offset preserved for Resume.'
      );
    } finally {
      if (activeWorkSignatureRef.current === zipSig) {
        activeWorkSignatureRef.current = null;
      }
      zipControllerRef.current = null;
      if (shouldCleanupOnExit && sessionIdToCleanOnSuccess) {
        void fetch('/api/foxpro/cleanup-session', {
          method: 'POST',
          credentials: 'same-origin',
          headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ sessionId: sessionIdToCleanOnSuccess }),
        });
      }
    }
  };

  const cleanupServerStagingSession = async (sessionIdToClean: string | null | undefined) => {
    if (!sessionIdToClean) return;
    try {
      await fetch('/api/foxpro/cleanup-session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ sessionId: sessionIdToClean }),
      });
    } catch {
      // Non-fatal cleanup error
    }
  };

  const handlePauseOrResumeFolderUpload = () => {
    const ctrl = folderControllerRef.current;
    if (!ctrl) return;
    if (ctrl.isPaused) {
      ctrl.resume();
      setFolderUploadPaused(false);
      setFolderUploadProgress((prev) =>
        prev
          ? {
              ...prev,
              phase: 'uploading',
              detailText: `Resuming 8 MB chunk transfer from saved offset (${prev.currentFilePath})...`,
            }
          : null
      );
    } else {
      ctrl.pause();
      setFolderUploadPaused(true);
      setFolderUploadProgress((prev) =>
        prev
          ? {
              ...prev,
              phase: 'paused',
              detailText: `Upload paused at ${(prev.uploadedBytes / (1024 * 1024)).toFixed(2)} MB / ${(prev.totalBytes / (1024 * 1024)).toFixed(2)} MB. Click Resume to continue from saved chunk offset.`,
            }
          : null
      );
    }
  };

  const handleCancelFolderUpload = async () => {
    const ctrl = folderControllerRef.current;
    if (ctrl) {
      ctrl.cancel();
    }
    const sid = folderUploadProgress?.sessionId || activeFolderSessionId || savedResumeSession?.sessionId;
    resumeTargetSessionIdRef.current = undefined;
    saveFolderUploadResumeState(null);
    setSavedResumeSession(null);
    setActiveFolderSessionId(null);
    setFolderUploadPaused(false);
    await cleanupServerStagingSession(sid);
    setFolderUploadProgress(null);
    setScanning(false);
    setStatusMessage('Raw folder upload cancelled and server staging directory cleaned up. Zero records imported.');
  };

  const handlePauseOrResumeZipUpload = () => {
    const ctrl = zipControllerRef.current;
    if (!ctrl) return;
    if (ctrl.isPaused) {
      ctrl.resume();
      setZipUploadPaused(false);
      setZipUploadProgress((prev) =>
        prev
          ? {
              ...prev,
              phase: 'uploading',
              detailText: `Resuming 8 MB ZIP chunk upload from ${(
                prev.uploadedBytes /
                (1024 * 1024)
              ).toFixed(2)} MB...`,
            }
          : null
      );
    } else {
      ctrl.pause();
      setZipUploadPaused(true);
      setZipUploadProgress((prev) =>
        prev
          ? {
              ...prev,
              phase: 'paused',
              detailText: `ZIP upload paused at ${(prev.uploadedBytes / (1024 * 1024)).toFixed(
                2
              )} / ${(prev.totalBytes / (1024 * 1024)).toFixed(
                2
              )} MB. Click Resume to continue from saved chunk offset.`,
            }
          : null
      );
    }
  };

  const handleCancelZipUpload = async () => {
    if (zipControllerRef.current) {
      zipControllerRef.current.cancel();
      zipControllerRef.current = null;
    }
    if (scanAbortControllerRef.current) {
      scanAbortControllerRef.current.abort('cancelled');
      scanAbortControllerRef.current = null;
    }
    terminateFoxproWorker();
    activeWorkSignatureRef.current = null;
    const sid = zipUploadProgress?.sessionId || savedZipResumeSession?.sessionId;
    resumeZipSessionIdRef.current = undefined;
    saveZipUploadResumeState(null);
    setSavedZipResumeSession(null);
    setZipUploadPaused(false);
    setZipUploadProgress(null);
    setBatchProgressText(null);
    setZipProgressState(null);
    await cleanupServerStagingSession(sid);
    setScanning(false);
    setStatusMessage('ZIP upload/scan cancelled and staging cleaned up. Zero records imported.');
  };

  const handleFilesSelected = async (
    incoming: FileList | File[] | null,
    options?: { folderSlotHint?: '0001' | '0002' | 'AUTO'; isFolderModeHint?: boolean }
  ) => {
    if (!incoming) return;
    const rawFiles = Array.isArray(incoming) ? incoming : Array.from(incoming);
    if (rawFiles.length === 0) return;

    const isFolderMode =
      Boolean(options?.isFolderModeHint) ||
      options?.folderSlotHint === '0001' ||
      options?.folderSlotHint === '0002' ||
      rawFiles.some((f) =>
        Boolean((f as File & { webkitRelativePath?: string }).webkitRelativePath)
      );

    const sess = loadSavedErpSession();
    const isAdminSess = Boolean(sess?.isMasterAdmin || hasActiveAdminSessionToken());

    if (
      !isFolderMode &&
      rawFiles.length === 1 &&
      rawFiles[0].name.toLowerCase().endsWith('.zip') &&
      isAdminSess
    ) {
      await handleChunkedServerZipUpload(rawFiles[0]);
      return;
    }

    const summary = classifyAndMergeFoxProUploads({
      incomingFiles: rawFiles,
      existingEntries: stagedEntries,
      folderSlotHint: options?.folderSlotHint || 'AUTO',
      isFolderModeHint: isFolderMode,
      replaceExisting: false,
    });

    const canUseServerFolderStaging = Boolean(isFolderMode && isAdminSess);

    if (canUseServerFolderStaging) {
      const { uploadableFiles, blockedOrSkipped, duplicateRelativePaths } =
        extractRawFolderUploadCandidates({
          files: summary.allEntries.map((e) => e.file),
          folderSlotHint: 'AUTO',
        });

      if (uploadableFiles.length > 0) {
        const firstPath = uploadableFiles[0]?.relativePath || 'COURVFP';
        const rootFolderName = firstPath.includes('/') ? firstPath.split('/')[0] : 'FOXPRO_RAW_FOLDER';
        const resumeSid =
          resumeTargetSessionIdRef.current ||
          savedResumeSession?.sessionId ||
          activeFolderSessionId ||
          undefined;
        resumeTargetSessionIdRef.current = undefined;

        const ctrl = new FolderUploadControlHandle((pausedNow) => {
          setFolderUploadPaused(pausedNow);
        });
        folderControllerRef.current = ctrl;
        setFolderUploadPaused(false);
        setScanning(true);
        setErrorMessage(null);
        setStatusMessage(null);
        setFolderVerificationResult(null);

        try {
          const { sessionId, finalizeResult } = await uploadRawFolderInChunks({
            uploadableFiles,
            rootFolderName,
            resumeSessionId: resumeSid,
            getAuthHeaders: getErpAuthHeaders,
            controller: ctrl,
            chunkBytes: 8 * 1024 * 1024,
            maxRetries: FOXPRO_MAX_CHUNK_RETRIES,
            onProgress: (p) => {
              setFolderUploadProgress(p);
              if (p.sessionId) {
                setActiveFolderSessionId(p.sessionId);
              }
            },
          });

          folderControllerRef.current = null;
          setActiveFolderSessionId(sessionId);
          setSavedResumeSession(null);
          setFolderVerificationResult(finalizeResult);

          if (duplicateRelativePaths.length > 0 || blockedOrSkipped.length > 0) {
            setStagedEntries(summary.allEntries);
          }

          await runReadOnlyScanForSummary(summary);
          setStatusMessage((prevMsg) => {
            const verifyNote = `[RAW FOLDER VERIFIED · SHA-256 ${finalizeResult.verifiedFilesCount}/${finalizeResult.totalDeclaredFiles} FILES · ${(finalizeResult.totalVerifiedBytes / (1024 * 1024)).toFixed(2)} MB · ${finalizeResult.protectedMemoPairs.length} DBF/FPT/DBT PAIRS PROTECTED]`;
            return prevMsg ? `${verifyNote} ${prevMsg}` : verifyNote;
          });
          setFolderUploadProgress(null);
          return;
        } catch (err) {
          folderControllerRef.current = null;
          setFolderUploadPaused(false);
          if (ctrl.isCancelled || (err instanceof DOMException && err.name === 'AbortError')) {
            return;
          }
          setSavedResumeSession(loadSavedFolderUploadResumeState());
          setErrorMessage(
            err instanceof Error
              ? `${err.message} Saved chunk offsets have been preserved so you can click Resume without restarting completed chunks.`
              : 'Raw folder upload interrupted. Saved chunk offsets preserved for Resume.'
          );
          setFolderUploadProgress(null);
          setScanning(false);
          return;
        }
      }
    }

    setFolderUploadProgress(null);
    await runReadOnlyScanForSummary(summary);
  };

  const handleSelectFolderSlot = async (slot: '0001' | '0002' | 'AUTO', resumeSessionId?: string) => {
    if (resumeSessionId) {
      resumeTargetSessionIdRef.current = resumeSessionId;
    }

    const canUseShowDirectoryPicker = (() => {
      if (typeof window === 'undefined') return false;
      const hasFn =
        typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker ===
        'function';
      if (!hasFn) return false;
      try {
        return window.self === window.top;
      } catch {
        return false;
      }
    })();

    if (canUseShowDirectoryPicker) {
      try {
        const pickerFn = (
          window as unknown as {
            showDirectoryPicker: (opts?: { mode?: 'read' }) => Promise<DirectoryHandleLike>;
          }
        ).showDirectoryPicker;
        const rootHandle = await pickerFn({ mode: 'read' });
        const rootPrefix =
          slot === '0001' || slot === '0002' ? slot : rootHandle.name || 'FOXPRO_ROOT';

        setFolderUploadProgress({
          phase: 'scanning_folder',
          sessionId: resumeSessionId,
          rootFolderName: rootPrefix,
          totalFiles: 0,
          filesUploaded: 0,
          totalBytes: 0,
          uploadedBytes: 0,
          percent: 0,
          currentFilePath: '',
          currentChunkIndex: 0,
          totalChunksInFile: 0,
          retryAttempt: 0,
          maxRetries: FOXPRO_MAX_CHUNK_RETRIES,
          detailText: `Scanning folder "${rootPrefix}" and subfolders...`,
        });

        const collected = await collectDirectoryHandleFiles(rootHandle, rootPrefix, (tp) => {
          setFolderUploadProgress({
            phase: 'scanning_folder',
            sessionId: resumeSessionId,
            rootFolderName: rootPrefix,
            totalFiles: tp.scannedFiles,
            filesUploaded: 0,
            totalBytes: tp.scannedBytes,
            uploadedBytes: 0,
            percent: 0,
            currentFilePath: tp.currentPath,
            currentChunkIndex: 0,
            totalChunksInFile: 0,
            retryAttempt: 0,
            maxRetries: FOXPRO_MAX_CHUNK_RETRIES,
            detailText: `Scanning folder "${rootPrefix}": ${tp.scannedFiles} file(s) · ${(tp.scannedBytes / (1024 * 1024)).toFixed(2)} MB found...`,
          });
        });

        await handleFilesSelected(collected, {
          folderSlotHint: slot,
          isFolderModeHint: true,
        });
        return;
      } catch (err) {
        setFolderUploadProgress(null);
        // User cancelled directory dialog cleanly
        if (err instanceof DOMException && err.name === 'AbortError') return;
        // Otherwise fall back cleanly below
      }
    }

    if (slot === '0001') folder0001InputRef.current?.click();
    else if (slot === '0002') folder0002InputRef.current?.click();
    else folderInputRef.current?.click();
  };

  const handleDropZoneDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingOver(false);
    if (scanning) return;
    try {
      const dropped = await readDropDataTransferToFiles(e.dataTransfer, (tp) => {
        setFolderUploadProgress({
          phase: 'scanning_folder',
          rootFolderName: 'Dropped Folder',
          totalFiles: tp.scannedFiles,
          filesUploaded: 0,
          totalBytes: tp.scannedBytes,
          uploadedBytes: 0,
          percent: 0,
          currentFilePath: tp.currentPath,
          currentChunkIndex: 0,
          totalChunksInFile: 0,
          retryAttempt: 0,
          maxRetries: FOXPRO_MAX_CHUNK_RETRIES,
          detailText: `Scanning dropped folder: ${tp.scannedFiles} file(s) · ${(tp.scannedBytes / (1024 * 1024)).toFixed(2)} MB found...`,
        });
      });
      if (dropped.files.length === 0) {
        setFolderUploadProgress(null);
        return;
      }
      await handleFilesSelected(dropped.files, {
        folderSlotHint: 'AUTO',
        isFolderModeHint: dropped.hasDirectory,
      });
    } catch (err) {
      setFolderUploadProgress(null);
      setErrorMessage(
        err instanceof Error ? err.message : 'Failed to inspect dropped files or folders.'
      );
    }
  };

  const handleLoadBrowserIdbArchive = async () => {
    setScanning(true);
    setErrorMessage(null);
    setStatusMessage(null);
    setApprovalAcknowledged(false);
    setFileScanReport(null);
    setExpandedScanTablePath(null);
    const preRunSnapshot = captureLiveErpSnapshot(allData);
    try {
      const res = await runReadOnlyMigrationSimulationFromIdbArchive({
        activeFy,
        forcedTargetFy: forcedFyValue ? normalizeFyLabel(forcedFyValue) : undefined,
        bankAccountName: company.bankName || 'PUNJAB NATIONAL BANK',
        ownerUid,
        branchCode: 'KOL-HQ',
        staffCode: adminUserId || 'ADMIN',
        existingInvoices: allData.invoices,
        existingParties: allData.parties,
        existingVehicles: allData.vehicles,
        existingDrivers: allData.drivers,
        existingConsignments: allData.consignments,
        existingLorryHires: allData.lorryHires,
        existingTransactions: allData.transactions,
      });
      if (!res) {
        setLiveErpVerification(verifyLiveDataUnchanged(preRunSnapshot, allData));
        setStatusMessage(
          'No previously archived raw FoxPro DBF tables found in browser IndexedDB. Use Upload Folder or Select Files above.'
        );
        return;
      }
      setScanResult(res);
      setLiveErpVerification(verifyLiveDataUnchanged(preRunSnapshot, allData));
      setExtraManualFlags({});
      setReviewerNotes({});
      setSelectedSourceLabel(`Browser Stored DBF Archive (${res.rawTables.length} tables)`);
      const sim = res.migrationSimulationReport;
      setStatusMessage(
        `[READ-ONLY ARCHIVE SIMULATION · 0 SAVED TO DB] Loaded ${res.rawTables.length} archived table(s), ${res.verificationSummary.totalActiveRows} active rows. Expected=${sim?.totalExpectedImports ?? 0}, Duplicates=${(sim?.totalExactDuplicates ?? 0) + (sim?.totalPossibleDuplicates ?? 0)}.`
      );
      setActiveSection('dryrun');
    } catch (err) {
      setLiveErpVerification(verifyLiveDataUnchanged(preRunSnapshot, allData));
      setErrorMessage(err instanceof Error ? err.message : 'Failed to load archived DBFs.');
    } finally {
      setScanning(false);
    }
  };

  const handleResetWorkspace = () => {
    if (folderControllerRef.current) {
      folderControllerRef.current.cancel();
      folderControllerRef.current = null;
    }
    if (zipControllerRef.current) {
      zipControllerRef.current.cancel();
      zipControllerRef.current = null;
    }
    if (scanAbortControllerRef.current) {
      scanAbortControllerRef.current.abort('reset');
      scanAbortControllerRef.current = null;
    }
    terminateFoxproWorker();
    activeWorkSignatureRef.current = null;
    lastScannedSignatureRef.current = null;

    const sidToClean = activeFolderSessionId || savedResumeSession?.sessionId;
    if (sidToClean) {
      void cleanupServerStagingSession(sidToClean);
    }
    const zipSidToClean = zipUploadProgress?.sessionId || savedZipResumeSession?.sessionId;
    if (zipSidToClean) {
      void cleanupServerStagingSession(zipSidToClean);
    }
    saveFolderUploadResumeState(null);
    saveZipUploadResumeState(null);
    resumeTargetSessionIdRef.current = undefined;
    resumeZipSessionIdRef.current = undefined;
    setSavedResumeSession(null);
    setSavedZipResumeSession(null);
    setActiveFolderSessionId(null);
    setFolderUploadPaused(false);
    setFolderUploadProgress(null);
    setFolderVerificationResult(null);
    setZipUploadPaused(false);
    setZipUploadProgress(null);
    setBatchProgressText(null);
    setZipProgressState(null);
    setStagedEntries([]);
    setScanResult(null);
    setLiveErpVerification(null);
    setFileScanReport(null);
    setExpandedScanTablePath(null);
    setStatusMessage(null);
    setErrorMessage(null);
    setSelectedSourceLabel('No files loaded yet');
    setApprovalAcknowledged(false);
    setReviewerNote('');
    setExtraManualFlags({});
    setReviewerNotes({});
    if (folderInputRef.current) folderInputRef.current.value = '';
    if (folder0001InputRef.current) folder0001InputRef.current.value = '';
    if (folder0002InputRef.current) folder0002InputRef.current.value = '';
    if (filesInputRef.current) filesInputRef.current.value = '';
    if (chunkedServerZipInputRef.current) chunkedServerZipInputRef.current.value = '';
  };

  const handleToggleExtraManualFlag = (rowKey: string) => {
    setExtraManualFlags((prev) => ({ ...prev, [rowKey]: !prev[rowKey] }));
  };

  const handleUpdateReviewerNote = (rowKey: string, note: string) => {
    setReviewerNotes((prev) => ({ ...prev, [rowKey]: note }));
  };

  const fieldMappingReport = scanResult?.fieldMappingAuditReport;
  const simulationReport = scanResult?.migrationSimulationReport;
  const auditGateReport: AuditReviewGateReport = useMemo(() => {
    if (scanResult?.auditReviewReport) return scanResult.auditReviewReport;
    return {
      reviewedAtIso: new Date().toISOString(),
      overallStatus: 'INCOMPLETE_COVERAGE',
      awaitingApproval: true,
      imported: false,
      published: false,
      recordsImported: 0,
      passCount: 0,
      failCount: 0,
      notTestedCount: INITIAL_NOT_TESTED_ITEMS.length,
      passItems: [],
      failItems: [],
      notTestedItems: INITIAL_NOT_TESTED_ITEMS,
      allItems: INITIAL_NOT_TESTED_ITEMS,
      reviewNote:
        'Awaiting FoxPro source files or archived DBFs. No existing module, record, or formula has been changed.',
    };
  }, [scanResult]);

  const showSection = (id: MigrationSectionId) => showAllSections || activeSection === id;

  const totalErrorIndicators = useMemo(() => {
    if (!scanResult) return 0;
    const unreadable = scanResult.sourceAudit?.unreadableCount || 0;
    const blocked = scanResult.sourceAudit?.blockedOrUnsupportedCount || 0;
    const tableIssues = (scanResult.tableErrorReports || []).reduce((s, t) => s + t.totalIssues, 0);
    const memoErrs =
      (scanResult.memoAudit || []).filter((m) => m.status === 'MISSING_MEMO_FILE' || m.status === 'DAMAGED_MEMO_FILE').length +
      (scanResult.unmatchedMemoFiles?.length || 0);
    const calcMismatches = scanResult.calculationAuditReport?.totalMismatchesFound || 0;
    const unbalVouchers = scanResult.voucherAuditReport?.unbalancedVouchers.length || 0;
    const dupClusters =
      (scanResult.duplicateAuditReport?.totalExactClusters || 0) +
      (scanResult.duplicateAuditReport?.totalPossibleClusters || 0);
    return unreadable + blocked + tableIssues + memoErrs + calcMismatches + unbalVouchers + dupClusters;
  }, [scanResult]);

  return (
    <div className="space-y-4 pb-8">
      {/* Top Hero Banner — Read-Only Staging Guarantee */}
      <div className="rounded-xl border border-slate-300 bg-gradient-to-r from-[#0F172A] via-[#1E293B] to-[#0D47A1] text-white p-4 sm:p-5 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-2 px-2.5 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 text-xs font-bold mb-2">
              <Lock className="w-3.5 h-3.5" />
              ISOLATED READ-ONLY STAGING PANEL · 0 LIVE MODULES / FORMULAS / RECORDS ALTERED
            </div>
            <h2 className="text-xl sm:text-2xl font-extrabold tracking-tight flex items-center gap-2">
              <Database className="w-6 h-6 text-sky-300" />
              FoxPro Auto Migration Console
            </h2>
            <p className="text-xs sm:text-sm text-slate-200 mt-1">
              Inspect FoxPro folders, DBF/FPT/DBT schemas, field mappings, read-only dry-run projections, errors, and audit readiness gates before approving any migration.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="px-3 py-1.5 rounded-lg bg-slate-900/60 border border-slate-600/60 text-xs">
              <span className="text-slate-300">Live DB Writes:</span>{' '}
              <strong className="text-emerald-300">0 (Locked)</strong>
            </div>
            <div className="px-3 py-1.5 rounded-lg bg-slate-900/60 border border-slate-600/60 text-xs">
              <span className="text-slate-300">Published:</span>{' '}
              <strong className="text-amber-300">{auditGateReport.published ? 'YES' : 'NO (Waiting)'}</strong>
            </div>
            <button
              type="button"
              onClick={() => setShowAllSections((v) => !v)}
              className="px-3 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 border border-white/25 text-xs font-bold transition cursor-pointer"
            >
              {showAllSections ? 'View Active Tab Only' : 'Expand All 6 Sections'}
            </button>
          </div>
        </div>
      </div>

      {/* 6-Section Navigation Bar */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        {SECTION_TABS.map((tab) => {
          const Icon = tab.icon;
          const isSelected = !showAllSections && activeSection === tab.id;
          let badgeText = '';
          if (tab.id === 'scan' && scanResult) {
            badgeText = `${scanResult.processedFiles.length} files`;
          } else if (tab.id === 'mapping' && fieldMappingReport) {
            badgeText = `${fieldMappingReport.totalFieldsAnalyzed} cols`;
          } else if (tab.id === 'dryrun' && simulationReport) {
            badgeText = `${simulationReport.totalExpectedImports} rows`;
          } else if (tab.id === 'errors' && scanResult) {
            badgeText = `${totalErrorIndicators} flags`;
          } else if (tab.id === 'status') {
            badgeText = `${auditGateReport.passCount}P · ${auditGateReport.failCount}F · ${auditGateReport.notTestedCount}NT`;
          }

          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setShowAllSections(false);
                setActiveSection(tab.id);
              }}
              className={`text-left p-2.5 rounded-lg border transition cursor-pointer ${
                isSelected
                  ? 'bg-[#0D47A1] text-white border-[#0D47A1] shadow-sm'
                  : 'bg-white text-slate-800 border-slate-200 hover:border-blue-400 hover:bg-blue-50/40'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="inline-flex items-center gap-1.5 text-xs font-extrabold">
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{tab.label}</span>
                </span>
              </div>
              <div className={`text-[11px] mt-0.5 truncate ${isSelected ? 'text-blue-100' : 'text-slate-500'}`}>
                {badgeText || tab.shortDesc}
              </div>
            </button>
          );
        })}
      </div>

      {/* Live Resumable 8 MB Raw Folder Upload Progress & Controls */}
      {folderUploadProgress && (
        <div
          className={`rounded-xl border p-3.5 shadow-xs space-y-2.5 ${
            folderUploadProgress.phase === 'paused'
              ? 'border-amber-300 bg-amber-50/90 text-amber-950'
              : 'border-indigo-300 bg-indigo-50/90 text-indigo-950'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
            <span className="inline-flex items-center gap-2">
              {folderUploadProgress.phase === 'paused' ? (
                <Pause className="w-4 h-4 text-amber-700 shrink-0" />
              ) : (
                <RefreshCw className="w-4 h-4 text-indigo-700 animate-spin shrink-0" />
              )}
              <span>
                {folderUploadProgress.phase === 'scanning_folder'
                  ? `Scanning Folder: ${folderUploadProgress.rootFolderName}`
                  : folderUploadProgress.phase === 'hashing'
                  ? `SHA-256 Checksum: ${folderUploadProgress.rootFolderName}`
                  : folderUploadProgress.phase === 'paused'
                  ? `Paused Raw Folder Transfer: ${folderUploadProgress.rootFolderName}`
                  : folderUploadProgress.phase === 'verifying'
                  ? `Verifying SHA-256 & DBF/FPT/DBT Pairs: ${folderUploadProgress.rootFolderName}`
                  : `8 MB Chunked Raw Folder Upload: ${folderUploadProgress.rootFolderName}`}
              </span>
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <span className="tabular-nums font-extrabold">
                {folderUploadProgress.percent}% · {folderUploadProgress.filesUploaded}/
                {folderUploadProgress.totalFiles} files ·{' '}
                {(folderUploadProgress.uploadedBytes / (1024 * 1024)).toFixed(2)} /{' '}
                {(folderUploadProgress.totalBytes / (1024 * 1024)).toFixed(2)} MB
              </span>
              {folderUploadProgress.phase !== 'scanning_folder' &&
                folderUploadProgress.phase !== 'verifying' &&
                folderUploadProgress.phase !== 'complete' && (
                  <>
                    <button
                      type="button"
                      onClick={handlePauseOrResumeFolderUpload}
                      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-bold cursor-pointer ${
                        folderUploadPaused || folderUploadProgress.phase === 'paused'
                          ? 'bg-emerald-700 hover:bg-emerald-800 text-white'
                          : 'bg-amber-600 hover:bg-amber-700 text-white'
                      }`}
                    >
                      {folderUploadPaused || folderUploadProgress.phase === 'paused' ? (
                        <>
                          <Play className="w-3 h-3" />
                          Resume
                        </>
                      ) : (
                        <>
                          <Pause className="w-3 h-3" />
                          Pause
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        void handleCancelFolderUpload();
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold cursor-pointer"
                    >
                      <XCircle className="w-3 h-3" />
                      Cancel
                    </button>
                  </>
                )}
            </div>
          </div>

          <div className="w-full h-2.5 rounded-full bg-indigo-200 overflow-hidden">
            <div
              className={`h-full transition-all duration-150 ${
                folderUploadProgress.phase === 'paused' ? 'bg-amber-500' : 'bg-indigo-700'
              }`}
              style={{ width: `${folderUploadProgress.percent}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="truncate font-mono">{folderUploadProgress.detailText}</span>
            {folderUploadProgress.totalChunksInFile > 0 && (
              <span className="tabular-nums font-semibold">
                Chunk {folderUploadProgress.currentChunkIndex}/
                {folderUploadProgress.totalChunksInFile} · Retries:{' '}
                {folderUploadProgress.retryAttempt}/{folderUploadProgress.maxRetries}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Interrupted Folder Upload Resume Prompt (saved session + chunk offsets preserved) */}
      {!folderUploadProgress && savedResumeSession && (
        <div className="rounded-xl border border-amber-300 bg-amber-50/90 text-amber-950 p-3.5 shadow-xs flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5 text-xs">
            <div className="font-extrabold flex items-center gap-1.5">
              <RefreshCw className="w-3.5 h-3.5 text-amber-700" />
              Interrupted Folder Upload Saved ({savedResumeSession.rootFolderName})
            </div>
            <div className="text-amber-900">
              Completed {savedResumeSession.verifiedFiles}/{savedResumeSession.totalFiles} files ·{' '}
              {(savedResumeSession.uploadedBytes / (1024 * 1024)).toFixed(2)} /{' '}
              {(savedResumeSession.totalBytes / (1024 * 1024)).toFixed(2)} MB uploaded. Re-select the
              same folder to resume without restarting completed chunks.
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={scanning}
              onClick={() => {
                void handleSelectFolderSlot('AUTO', savedResumeSession.sessionId);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-amber-700 hover:bg-amber-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              Resume Upload
            </button>
            <button
              type="button"
              disabled={scanning}
              onClick={() => {
                void handleCancelFolderUpload();
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-white hover:bg-amber-100 text-amber-950 border border-amber-300 text-xs font-bold disabled:opacity-50 cursor-pointer"
            >
              <XCircle className="w-3.5 h-3.5" />
              Discard Session
            </button>
          </div>
        </div>
      )}

      {/* Live Resumable 8 MB ZIP Upload Progress & Controls (Web Worker) */}
      {zipUploadProgress && (
        <div
          className={`rounded-xl border p-3.5 shadow-xs space-y-2.5 ${
            zipUploadProgress.phase === 'paused'
              ? 'border-amber-300 bg-amber-50/90 text-amber-950'
              : 'border-sky-300 bg-sky-50/90 text-sky-950'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
            <span className="inline-flex items-center gap-2">
              {zipUploadProgress.phase === 'paused' ? (
                <Pause className="w-4 h-4 text-amber-700 shrink-0" />
              ) : (
                <RefreshCw className="w-4 h-4 text-sky-700 animate-spin shrink-0" />
              )}
              <span>
                {zipUploadProgress.phase === 'hashing'
                  ? `Worker SHA-256 Checksum: ${zipUploadProgress.fileName}`
                  : zipUploadProgress.phase === 'paused'
                  ? `Paused 8 MB ZIP Upload: ${zipUploadProgress.fileName}`
                  : zipUploadProgress.phase === 'extracting'
                  ? `Server ZIP Extraction: ${zipUploadProgress.fileName}`
                  : zipUploadProgress.phase === 'loading_tables'
                  ? `Streaming Tables to Worker: ${zipUploadProgress.fileName}`
                  : `8 MB Chunked ZIP Upload: ${zipUploadProgress.fileName}`}
              </span>
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <span className="tabular-nums font-extrabold">
                {zipUploadProgress.percent}% · Chunk {zipUploadProgress.currentChunkIndex}/
                {zipUploadProgress.totalChunks} ·{' '}
                {(zipUploadProgress.uploadedBytes / (1024 * 1024)).toFixed(2)} /{' '}
                {(zipUploadProgress.totalBytes / (1024 * 1024)).toFixed(2)} MB
              </span>
              {zipUploadProgress.phase !== 'extracting' && zipUploadProgress.phase !== 'complete' && (
                <button
                  type="button"
                  onClick={handlePauseOrResumeZipUpload}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-xs font-bold cursor-pointer ${
                    zipUploadPaused || zipUploadProgress.phase === 'paused'
                      ? 'bg-emerald-700 hover:bg-emerald-800 text-white'
                      : 'bg-amber-600 hover:bg-amber-700 text-white'
                  }`}
                >
                  {zipUploadPaused || zipUploadProgress.phase === 'paused' ? (
                    <>
                      <Play className="w-3 h-3" />
                      Resume
                    </>
                  ) : (
                    <>
                      <Pause className="w-3 h-3" />
                      Pause
                    </>
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  void handleCancelZipUpload();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold cursor-pointer"
              >
                <XCircle className="w-3 h-3" />
                Cancel
              </button>
            </div>
          </div>

          <div className="w-full h-2.5 rounded-full bg-sky-200 overflow-hidden">
            <div
              className={`h-full transition-all duration-150 ${
                zipUploadProgress.phase === 'paused' ? 'bg-amber-500' : 'bg-sky-700'
              }`}
              style={{ width: `${zipUploadProgress.percent}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="truncate font-mono">{zipUploadProgress.detailText}</span>
            <span className="tabular-nums font-semibold">
              Retries: {zipUploadProgress.retryAttempt}/{zipUploadProgress.maxRetries}
            </span>
          </div>
        </div>
      )}

      {/* Interrupted ZIP Upload Resume Prompt */}
      {!zipUploadProgress && savedZipResumeSession && (
        <div className="rounded-xl border border-amber-300 bg-amber-50/90 text-amber-950 p-3.5 shadow-xs flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5 text-xs">
            <div className="font-extrabold flex items-center gap-1.5">
              <RefreshCw className="w-3.5 h-3.5 text-amber-700" />
              Interrupted ZIP Upload Saved ({savedZipResumeSession.fileName})
            </div>
            <div className="text-amber-900">
              {(savedZipResumeSession.receivedBytes / (1024 * 1024)).toFixed(2)} /{' '}
              {(savedZipResumeSession.totalBytes / (1024 * 1024)).toFixed(2)} MB uploaded on server.
              Re-select the same ZIP archive to resume from the saved 8 MB chunk offset.
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={scanning}
              onClick={() => {
                resumeZipSessionIdRef.current = savedZipResumeSession.sessionId;
                chunkedServerZipInputRef.current?.click();
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-amber-700 hover:bg-amber-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
            >
              <Play className="w-3.5 h-3.5" />
              Resume ZIP Upload
            </button>
            <button
              type="button"
              disabled={scanning}
              onClick={() => {
                void handleCancelZipUpload();
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-white hover:bg-amber-100 text-amber-950 border border-amber-300 text-xs font-bold disabled:opacity-50 cursor-pointer"
            >
              <XCircle className="w-3.5 h-3.5" />
              Discard Session
            </button>
          </div>
        </div>
      )}

      {/* Live Web Worker Single-Pass Batch Extraction Progress Bar & Cancellation */}
      {!zipUploadProgress && (zipProgressState || batchProgressText) && (
        <div className="rounded-xl border border-blue-300 bg-blue-50/90 text-blue-950 p-3.5 shadow-xs space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
            <span className="inline-flex items-center gap-2">
              <RefreshCw className="w-4 h-4 text-[#0D47A1] animate-spin shrink-0" />
              <span>{zipProgressState?.stageLabel || 'Processing Archive Batches in Web Worker'}</span>
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <span className="tabular-nums text-[#0D47A1]">
                {zipProgressState ? `${zipProgressState.percent}%` : ''}
                {zipProgressState?.totalEntries
                  ? ` · ${zipProgressState.entriesChecked ?? 0}/${zipProgressState.totalEntries} entries`
                  : ''}
                {zipProgressState?.totalBatches
                  ? ` · Batch ${zipProgressState.batchIndex ?? 1}/${zipProgressState.totalBatches}`
                  : ''}
              </span>
              <button
                type="button"
                onClick={() => {
                  void handleCancelZipUpload();
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-700 hover:bg-rose-800 text-white text-xs font-bold cursor-pointer"
              >
                <XCircle className="w-3 h-3" />
                Cancel Scan
              </button>
            </div>
          </div>
          {zipProgressState && (
            <div className="w-full h-2 rounded-full bg-blue-200 overflow-hidden">
              <div
                className="h-full bg-[#0D47A1] transition-all duration-150"
                style={{ width: `${zipProgressState.percent}%` }}
              />
            </div>
          )}
          <div className="text-xs text-blue-900 truncate">
            {zipProgressState?.detail || batchProgressText}
          </div>
        </div>
      )}

      {/* Status / Error Alerts */}
      {statusMessage && (
        <div className="rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-900 px-3.5 py-2.5 text-xs sm:text-sm font-medium flex items-start gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
          <span>{statusMessage}</span>
        </div>
      )}
      {errorMessage && (
        <div className="rounded-lg border border-rose-300 bg-rose-50 text-rose-900 px-3.5 py-2.5 text-xs sm:text-sm font-medium flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* ===================================================================
          SECTION 1: FILE UPLOAD (STEP 24: DBF/FPT/DBT/ZIP + 0001/0002 + UNSUPPORTED REPORT)
         =================================================================== */}
      {showSection('upload') && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div>
              <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                <FolderUp className="w-4 h-4 text-[#0D47A1]" />
                Section 1 · File Upload (Read-Only Staging — Do Not Import)
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Supports FoxPro <code>.DBF</code>, <code>.FPT</code>, <code>.DBT</code> files and <code>.ZIP</code> archives, plus selecting or dropping folders <code>0001</code> &amp; <code>0002</code>. Unsupported files are reported clearly without importing data.
              </p>
            </div>
            <div className="text-xs text-slate-600 font-semibold bg-slate-100 px-2.5 py-1 rounded border border-slate-200">
              Source: {selectedSourceLabel}
            </div>
          </div>

          {/* Drag-and-Drop Multi-Folder (0001 + 0002) & File Dropzone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              e.stopPropagation();
              if (!isDraggingOver) setIsDraggingOver(true);
            }}
            onDragLeave={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setIsDraggingOver(false);
            }}
            onDrop={(e) => {
              void handleDropZoneDrop(e);
            }}
            className={`rounded-xl border-2 border-dashed p-4 transition text-center ${
              isDraggingOver
                ? 'border-[#0D47A1] bg-blue-50'
                : 'border-slate-300 bg-slate-50/70 hover:border-blue-400'
            }`}
          >
            <div className="text-xs sm:text-sm font-bold text-slate-800">
              Drag &amp; drop FoxPro folders (<code>0001</code> and <code>0002</code> together), <code>.DBF</code>, <code>.FPT</code>, <code>.DBT</code>, or <code>.ZIP</code> archives here
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              Folder uploads can be combined step-by-step: add Folder <code>0001</code>, then add Folder <code>0002</code>, then add extra <code>.FPT/.DBT/.ZIP</code> files before reviewing. Zero records written to Firestore.
            </div>
          </div>

          {/* Hidden Inputs for Folder / 0001 / 0002 / Files */}
          <input
            ref={folderInputRef}
            type="file"
            className="hidden"
            multiple
            {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
            onChange={(e) => {
              void handleFilesSelected(e.target.files, { folderSlotHint: 'AUTO', isFolderModeHint: true });
              e.target.value = '';
            }}
          />
          <input
            ref={folder0001InputRef}
            type="file"
            className="hidden"
            multiple
            {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
            onChange={(e) => {
              void handleFilesSelected(e.target.files, { folderSlotHint: '0001', isFolderModeHint: true });
              e.target.value = '';
            }}
          />
          <input
            ref={folder0002InputRef}
            type="file"
            className="hidden"
            multiple
            {...({ webkitdirectory: '', directory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
            onChange={(e) => {
              void handleFilesSelected(e.target.files, { folderSlotHint: '0002', isFolderModeHint: true });
              e.target.value = '';
            }}
          />
          <input
            ref={filesInputRef}
            data-testid="foxpro-files-input"
            type="file"
            className="hidden"
            multiple
            accept=".zip,.dbf,.fpt,.dbt,.ZIP,.DBF,.FPT,.DBT,.xlsx,.xls,.csv,application/zip,application/x-zip-compressed,application/x-zip,multipart/x-zip,application/x-dbf,application/dbf,application/octet-stream,*/*"
            onChange={(e) => {
              void handleFilesSelected(e.target.files, { folderSlotHint: 'AUTO', isFolderModeHint: false });
              e.target.value = '';
            }}
          />

          <input
            ref={chunkedServerZipInputRef}
            data-testid="foxpro-chunked-zip-input"
            type="file"
            className="hidden"
            accept=".zip,.ZIP,application/zip,application/x-zip-compressed,application/x-zip,multipart/x-zip,application/octet-stream,*/*"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = '';
              void handleChunkedServerZipUpload(f);
            }}
          />

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            {/* Folder 0001 / 0002 / Parent Folder Picker */}
            <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-3 space-y-2.5">
              <div>
                <div className="text-xs font-extrabold text-[#0D47A1]">
                  Select Folders (0001, 0002, or Parent Folder)
                </div>
                <p className="text-[11px] text-slate-600 mt-0.5">
                  Where supported by your browser, pick <code>0001</code> and <code>0002</code> separately or select the parent folder holding both.
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => {
                    void handleSelectFolderSlot('0001');
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#0D47A1] hover:bg-blue-900 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  Select Folder 0001
                </button>
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => {
                    void handleSelectFolderSlot('0002');
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  Select Folder 0002
                </button>
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => {
                    void handleSelectFolderSlot('AUTO');
                  }}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  <FolderUp className="w-3.5 h-3.5" />
                  Parent Folder
                </button>
              </div>
              <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                <div className="rounded bg-white border border-blue-200 px-2 py-1 flex items-center justify-between">
                  <span className="font-bold text-slate-700">Folder 0001:</span>
                  <span className={stagedSummary.folder0001Count > 0 ? 'font-extrabold text-emerald-700' : 'text-slate-400'}>
                    {stagedSummary.folder0001Count > 0 ? `${stagedSummary.folder0001Count} files` : 'Not added'}
                  </span>
                </div>
                <div className="rounded bg-white border border-indigo-200 px-2 py-1 flex items-center justify-between">
                  <span className="font-bold text-slate-700">Folder 0002:</span>
                  <span className={stagedSummary.folder0002Count > 0 ? 'font-extrabold text-emerald-700' : 'text-slate-400'}>
                    {stagedSummary.folder0002Count > 0 ? `${stagedSummary.folder0002Count} files` : 'Not added'}
                  </span>
                </div>
              </div>
            </div>

            {/* Direct .DBF, .FPT, .DBT & Complete Large .ZIP File Picker */}
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex flex-col justify-between gap-2">
              <div>
                <div className="text-xs font-extrabold text-slate-900">
                  Upload Complete .ZIP (Up to {FOXPRO_ARCHIVE_MAX_MB} MB) or .DBF/.FPT/.DBT
                </div>
                <p className="text-[11px] text-slate-600 mt-0.5">
                  Automatically extracts complete 450–500+ MB FoxPro <code>.ZIP</code> archives in internal batches (covering all folders incl. <code>0001</code> &amp; <code>0002</code>). No manual splitting needed.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => filesInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {scanning ? 'Scanning Batches...' : 'Select Complete .ZIP / .DBF'}
                </button>
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => chunkedServerZipInputRef.current?.click()}
                  title="Alternative upload method: streams huge 450-500+ MB ZIP archives in 8 MB batches to read-only server staging"
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border border-indigo-300 text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5" />
                  Chunked Server ZIP (8 MB)
                </button>
                {stagedSummary.supportedCount > 0 && (
                  <button
                    type="button"
                    disabled={scanning}
                    onClick={() => {
                      void runReadOnlyScanForSummary(stagedSummary, { forceRescan: true });
                    }}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-blue-50 hover:bg-blue-100 text-[#0D47A1] border border-blue-300 text-xs font-bold cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Re-Scan ({stagedSummary.supportedCount})
                  </button>
                )}
              </div>
            </div>

            {/* FY Mode + Archived Browser Cache + Clear */}
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 flex flex-col justify-between gap-2">
              <div className="space-y-1.5">
                <label className="block text-xs font-bold text-slate-700">
                  FY Mode &amp; Staging Controls
                </label>
                <select
                  value={targetFyChoice}
                  onChange={(e) => setTargetFyChoice(e.target.value as 'AUTO' | 'FY 2025-26' | 'FY 2026-27')}
                  disabled={scanning}
                  className="w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-800"
                >
                  <option value="AUTO">Auto-Detect FY from TX Dates (No Folder Guess)</option>
                  <option value="FY 2025-26">Override Context: FY 2025-26</option>
                  <option value="FY 2026-27">Override Context: FY 2026-27</option>
                </select>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => {
                    void handleLoadBrowserIdbArchive();
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  <HardDrive className="w-3.5 h-3.5" />
                  Load Archived DBFs
                </button>
                <button
                  type="button"
                  disabled={scanning}
                  onClick={handleResetWorkspace}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 text-xs font-bold disabled:opacity-50 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Clear / Reset
                </button>
              </div>
            </div>
          </div>

          {/* SHA-256 Raw Folder Transfer & DBF/FPT/DBT Integrity Summary */}
          {folderVerificationResult && (
            <div
              className={`rounded-lg border p-3.5 space-y-2 text-xs ${
                folderVerificationResult.complete
                  ? 'border-emerald-300 bg-emerald-50/70 text-emerald-950'
                  : 'border-rose-300 bg-rose-50/70 text-rose-950'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-extrabold flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                  Raw Folder SHA-256 Transfer Verification ({folderVerificationResult.rootFolderName})
                </div>
                <span className="font-mono font-bold">
                  {folderVerificationResult.verifiedFilesCount}/
                  {folderVerificationResult.totalDeclaredFiles} verified ·{' '}
                  {(folderVerificationResult.totalVerifiedBytes / (1024 * 1024)).toFixed(2)} MB ·
                  0 source bytes altered
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                <div className="rounded bg-white border border-emerald-200 p-2">
                  <div className="text-slate-500">SHA-256 Verified</div>
                  <div className="text-sm font-extrabold text-emerald-800 tabular-nums">
                    {folderVerificationResult.verifiedFilesCount}
                  </div>
                </div>
                <div className="rounded bg-white border border-blue-200 p-2">
                  <div className="text-slate-500">Protected DBF/Memo Pairs</div>
                  <div className="text-sm font-extrabold text-blue-900 tabular-nums">
                    {folderVerificationResult.protectedMemoPairs.length}
                  </div>
                </div>
                <div className="rounded bg-white border border-amber-200 p-2">
                  <div className="text-slate-500">Missing / Incomplete</div>
                  <div className="text-sm font-extrabold text-amber-900 tabular-nums">
                    {folderVerificationResult.missingFiles.length +
                      folderVerificationResult.incompleteFiles.length}
                  </div>
                </div>
                <div className="rounded bg-white border border-purple-200 p-2">
                  <div className="text-slate-500">Duplicates Detected</div>
                  <div className="text-sm font-extrabold text-purple-900 tabular-nums">
                    {folderVerificationResult.duplicateRelativePaths.length +
                      folderVerificationResult.contentDuplicates.length}
                  </div>
                </div>
                <div className="rounded bg-white border border-rose-200 p-2">
                  <div className="text-slate-500">Memo Pairing Issues</div>
                  <div className="text-sm font-extrabold text-rose-900 tabular-nums">
                    {folderVerificationResult.memoPairingIssues.length}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Staged Format Inventory Strip */}
          {stagedSummary.totalSelected > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-xs">
              <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-2">
                <div className="text-blue-700 font-semibold">.DBF Tables</div>
                <div className="text-base font-extrabold text-blue-950 tabular-nums">{stagedSummary.dbfCount}</div>
              </div>
              <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 p-2">
                <div className="text-indigo-700 font-semibold">.FPT Memos</div>
                <div className="text-base font-extrabold text-indigo-950 tabular-nums">{stagedSummary.fptCount}</div>
              </div>
              <div className="rounded-lg border border-purple-200 bg-purple-50/70 p-2">
                <div className="text-purple-700 font-semibold">.DBT Memos</div>
                <div className="text-base font-extrabold text-purple-950 tabular-nums">{stagedSummary.dbtCount}</div>
              </div>
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-2">
                <div className="text-emerald-700 font-semibold">.ZIP Archives</div>
                <div className="text-base font-extrabold text-emerald-950 tabular-nums">{stagedSummary.zipCount}</div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2">
                <div className="text-slate-600 font-semibold">Excel / CSV</div>
                <div className="text-base font-extrabold text-slate-900 tabular-nums">{stagedSummary.spreadsheetCount}</div>
              </div>
              <div className="rounded-lg border border-rose-200 bg-rose-50/70 p-2">
                <div className="text-rose-700 font-semibold">Unsupported / Skipped</div>
                <div className="text-base font-extrabold text-rose-950 tabular-nums">
                  {stagedSummary.unsupportedOrSkippedCount + (scanResult?.sourceAudit?.nonDataFiles?.length || 0)}
                </div>
              </div>
            </div>
          )}

          {/* Clear Unsupported & Skipped Files Report */}
          {(stagedSummary.unsupportedAndSkipped.length > 0 ||
            (scanResult?.sourceAudit?.nonDataFiles?.length || 0) > 0 ||
            (scanResult?.sourceAudit?.unreadableFiles?.length || 0) > 0) && (
            <div className="rounded-lg border border-amber-300 bg-amber-50/50 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-extrabold text-amber-950 flex items-center gap-1.5">
                    <FileWarning className="w-4 h-4 text-amber-700" />
                    Unsupported, Blocked &amp; Skipped Files Report (
                    {stagedSummary.unsupportedAndSkipped.length +
                      (scanResult?.sourceAudit?.nonDataFiles?.length || 0) +
                      (scanResult?.sourceAudit?.unreadableFiles?.length || 0)}
                    )
                  </div>
                  <p className="text-[11px] text-amber-900">
                    Valid .DBF/.FPT/.DBT/.ZIP files are staged read-only above; unsupported, unsafe, or non-data entries are excluded and reported here.
                  </p>
                </div>
                {stagedSummary.unsupportedAndSkipped.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      triggerTextDownload(
                        buildUnsupportedFilesCsv(stagedSummary.unsupportedAndSkipped),
                        `foxpro-unsupported-files-${todayISO()}.csv`,
                        'text/csv;charset=utf-8'
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-white hover:bg-amber-100 text-amber-950 border border-amber-300 text-xs font-bold cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export Unsupported CSV
                  </button>
                )}
              </div>

              <div className="overflow-x-auto max-h-60 rounded border border-amber-200 bg-white">
                <table className="min-w-full text-xs">
                  <thead className="bg-amber-100/70 text-amber-950 sticky top-0">
                    <tr>
                      <th className="px-2.5 py-1.5 text-left font-bold">Source File / Path</th>
                      <th className="px-2.5 py-1.5 text-left font-bold">Ext</th>
                      <th className="px-2.5 py-1.5 text-left font-bold">Folder</th>
                      <th className="px-2.5 py-1.5 text-left font-bold">Classification</th>
                      <th className="px-2.5 py-1.5 text-left font-bold">Reason</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-amber-100">
                    {stagedSummary.unsupportedAndSkipped.map((item) => (
                      <tr key={item.key} className="hover:bg-amber-50/40">
                        <td className="px-2.5 py-1.5 font-mono text-slate-900">{item.relativePath}</td>
                        <td className="px-2.5 py-1.5 font-mono font-bold text-slate-700">{item.ext}</td>
                        <td className="px-2.5 py-1.5 text-slate-600">{item.folder}</td>
                        <td className="px-2.5 py-1.5">
                          <span
                            className={`inline-block px-2 py-0.5 rounded text-[11px] font-bold ${
                              item.category === 'BLOCKED_UNSAFE' || item.category === 'UNSUPPORTED_FORMAT' || item.category === 'OVERSIZED'
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-amber-100 text-amber-900'
                            }`}
                          >
                            {item.category.replace(/_/g, ' ')}
                          </span>
                        </td>
                        <td className="px-2.5 py-1.5 text-slate-700">{item.reason}</td>
                      </tr>
                    ))}
                    {(scanResult?.sourceAudit?.nonDataFiles || []).map((nd, i) => (
                      <tr key={`zip_nd_${nd.path}_${i}`} className="hover:bg-amber-50/40">
                        <td className="px-2.5 py-1.5 font-mono text-slate-900">{nd.path}</td>
                        <td className="px-2.5 py-1.5 font-mono font-bold text-slate-700">{nd.ext}</td>
                        <td className="px-2.5 py-1.5 text-slate-600">{nd.folder}</td>
                        <td className="px-2.5 py-1.5">
                          <span className="inline-block px-2 py-0.5 rounded text-[11px] font-bold bg-rose-100 text-rose-800">
                            {nd.category.replace(/_/g, ' ').toUpperCase()}
                          </span>
                        </td>
                        <td className="px-2.5 py-1.5 text-slate-700">{nd.reason}</td>
                      </tr>
                    ))}
                    {(scanResult?.sourceAudit?.unreadableFiles || []).map((uf, i) => (
                      <tr key={`uf_${uf.path}_${i}`} className="hover:bg-rose-50/40">
                        <td className="px-2.5 py-1.5 font-mono text-slate-900">{uf.path}</td>
                        <td className="px-2.5 py-1.5 font-mono font-bold text-slate-700">{uf.ext}</td>
                        <td className="px-2.5 py-1.5 text-slate-600">{uf.folder}</td>
                        <td className="px-2.5 py-1.5">
                          <span className="inline-block px-2 py-0.5 rounded text-[11px] font-bold bg-rose-100 text-rose-800">
                            UNREADABLE
                          </span>
                        </td>
                        <td className="px-2.5 py-1.5 text-slate-700">{uf.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Live Database Baseline Counts (Unchanged) */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="rounded-lg border border-slate-200 p-2.5 bg-slate-50/70">
              <div className="text-slate-500">Live Parties</div>
              <div className="text-base font-extrabold text-slate-900 tabular-nums">{allData.parties.length}</div>
            </div>
            <div className="rounded-lg border border-slate-200 p-2.5 bg-slate-50/70">
              <div className="text-slate-500">Live Consignments</div>
              <div className="text-base font-extrabold text-slate-900 tabular-nums">{allData.consignments.length}</div>
            </div>
            <div className="rounded-lg border border-slate-200 p-2.5 bg-slate-50/70">
              <div className="text-slate-500">Live Invoices</div>
              <div className="text-base font-extrabold text-slate-900 tabular-nums">{allData.invoices.length}</div>
            </div>
            <div className="rounded-lg border border-slate-200 p-2.5 bg-slate-50/70">
              <div className="text-slate-500">Live Lorry Hires / Vouchers</div>
              <div className="text-base font-extrabold text-slate-900 tabular-nums">
                {allData.lorryHires.length} / {allData.transactions.length}
              </div>
            </div>
          </div>
        </section>
      )}

      {/* ===================================================================
          SECTION 2: FILE SCAN (AUTOMATIC SCANNER — STEP 25)
         =================================================================== */}
      {showSection('scan') && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div>
              <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                <FolderOpen className="w-4 h-4 text-[#0D47A1]" />
                Section 2 · Automatic FoxPro File Scanner (Types, Folders, Records, Fields &amp; Memos)
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Read-only structural scanner. Detects file types, folders, DBF record counts, exact field schemas, .FPT/.DBT memo links, and missing or unreadable files without guessing or modifying data.
              </p>
            </div>
            {fileScanReport && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    triggerTextDownload(
                      buildCombinedFoxProFullScanMarkdown(fileScanReport, scanResult),
                      `FOXPRO_FULL_SCAN_REPORT-${todayISO()}.md`,
                      'text/markdown;charset=utf-8'
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white px-3 py-1.5 text-xs font-bold cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  FOXPRO_FULL_SCAN_REPORT.md
                </button>
                <button
                  type="button"
                  onClick={() =>
                    triggerTextDownload(
                      buildFoxProFileScanReportCsv(fileScanReport),
                      `foxpro-scan-report-${todayISO()}.csv`,
                      'text/csv;charset=utf-8'
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 px-3 py-1.5 text-xs font-bold cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Scan CSV
                </button>
                <button
                  type="button"
                  onClick={() =>
                    triggerTextDownload(
                      buildFoxProFileScanReportText(fileScanReport),
                      `foxpro-scan-report-${todayISO()}.txt`,
                      'text/plain;charset=utf-8'
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 px-3 py-1.5 text-xs font-bold cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Scan TXT
                </button>
                <button
                  type="button"
                  onClick={() =>
                    triggerTextDownload(
                      JSON.stringify(fileScanReport, null, 2),
                      `foxpro-scan-report-${todayISO()}.json`,
                      'application/json;charset=utf-8'
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#0D47A1] hover:bg-blue-900 text-white px-3 py-1.5 text-xs font-bold cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  Scan JSON
                </button>
              </div>
            )}
          </div>

          {!fileScanReport && !scanResult ? (
            <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs text-slate-600">
              Upload FoxPro files, folders (0001 / 0002), or complete 450–500 MB ZIP archives in Section 1 to generate the automatic File Scan report.
            </div>
          ) : (
            <div className="space-y-4">
              {fileScanReport && (
                <>
                  {/* Zero-Guessing / Read-Only Scanner Guarantee Strip */}
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-3 font-semibold">
                      <span className="inline-flex items-center gap-1">
                        <Lock className="w-3.5 h-3.5 text-emerald-700" />
                        Data Modified: {fileScanReport.dataModified ? 'YES' : 'NO'}
                      </span>
                      <span>Guessed Values: {fileScanReport.guessedValuesCount}</span>
                      <span>Records Imported: {fileScanReport.recordsImported}</span>
                      {fileScanReport.zipEntriesDiscovered > 0 && (
                        <span
                          className={
                            fileScanReport.allFilesCheckedCompletely
                              ? 'text-emerald-800 font-bold'
                              : 'text-rose-800 font-bold'
                          }
                        >
                          ZIP Entries Checked: {fileScanReport.zipEntriesChecked}/
                          {fileScanReport.zipEntriesDiscovered} ({fileScanReport.batchesProcessed}{' '}
                          batches)
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-emerald-800">
                      Scanned at {fileScanReport.scannedAtIso}
                    </div>
                  </div>

                  {/* Scanner KPI Cards */}
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
                    <div className="rounded-lg border border-slate-200 p-2.5 bg-slate-50">
                      <div className="text-slate-500">Total Files</div>
                      <div className="text-lg font-extrabold text-slate-900 tabular-nums">
                        {fileScanReport.totalFilesEvaluated}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Folders: {fileScanReport.folders.length}
                      </div>
                    </div>
                    <div className="rounded-lg border border-blue-200 p-2.5 bg-blue-50/70">
                      <div className="text-blue-700 font-semibold">DBF Tables</div>
                      <div className="text-lg font-extrabold text-blue-950 tabular-nums">
                        {fileScanReport.readableDbfTables} / {fileScanReport.totalDbfTables}
                      </div>
                      <div className="text-[11px] text-blue-700">
                        Corrupt: {fileScanReport.corruptDbfTables}
                      </div>
                    </div>
                    <div className="rounded-lg border border-emerald-200 p-2.5 bg-emerald-50/70">
                      <div className="text-emerald-700 font-semibold">Active / Deleted (*)</div>
                      <div className="text-lg font-extrabold text-emerald-950 tabular-nums">
                        {fileScanReport.totalActiveRows} / {fileScanReport.totalDeletedRows}
                      </div>
                      <div className="text-[11px] text-emerald-700">
                        Truncated: {fileScanReport.totalTruncatedRows}
                      </div>
                    </div>
                    <div className="rounded-lg border border-indigo-200 p-2.5 bg-indigo-50/70">
                      <div className="text-indigo-700 font-semibold">Fields Detected</div>
                      <div className="text-lg font-extrabold text-indigo-950 tabular-nums">
                        {fileScanReport.totalFieldsDetected}
                      </div>
                      <div className="text-[11px] text-indigo-700">Across DBF headers</div>
                    </div>
                    <div className="rounded-lg border border-cyan-200 p-2.5 bg-cyan-50/70">
                      <div className="text-cyan-800 font-semibold">Memo Links</div>
                      <div className="text-lg font-extrabold text-cyan-950 tabular-nums">
                        {fileScanReport.pairedMemoTables} / {fileScanReport.totalMemoTables}
                      </div>
                      <div className="text-[11px] text-cyan-800">
                        Missing/Broken: {fileScanReport.missingOrBrokenMemoCount}
                      </div>
                    </div>
                    <div
                      className={`rounded-lg border p-2.5 ${
                        fileScanReport.missingOrUnreadableCount > 0
                          ? 'border-rose-200 bg-rose-50/80'
                          : 'border-emerald-200 bg-emerald-50/70'
                      }`}
                    >
                      <div
                        className={`font-semibold ${
                          fileScanReport.missingOrUnreadableCount > 0
                            ? 'text-rose-800'
                            : 'text-emerald-800'
                        }`}
                      >
                        Missing / Unreadable
                      </div>
                      <div
                        className={`text-lg font-extrabold tabular-nums ${
                          fileScanReport.missingOrUnreadableCount > 0
                            ? 'text-rose-950'
                            : 'text-emerald-950'
                        }`}
                      >
                        {fileScanReport.missingOrUnreadableCount}
                      </div>
                      <div className="text-[11px] text-slate-600">
                        ZIPs: {fileScanReport.zipArchives.length}
                      </div>
                    </div>
                  </div>

                  {/* Detected File Types & Detected Folders */}
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    <div className="rounded-lg border border-slate-200 overflow-hidden">
                      <div className="bg-slate-100 px-3 py-2 text-xs font-extrabold text-slate-900">
                        Detected File Types ({fileScanReport.fileTypes.length})
                      </div>
                      <div className="overflow-x-auto max-h-60 overflow-y-auto">
                        <table className="min-w-full text-xs">
                          <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                            <tr>
                              <th className="px-3 py-1.5 text-left font-bold">Ext</th>
                              <th className="px-3 py-1.5 text-left font-bold">Detected Type</th>
                              <th className="px-3 py-1.5 text-right font-bold">Count</th>
                              <th className="px-3 py-1.5 text-right font-bold">Size</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200">
                            {fileScanReport.fileTypes.map((ft, idx) => (
                              <tr key={`${ft.ext}_${idx}`}>
                                <td className="px-3 py-1.5 font-mono font-bold text-slate-900">
                                  {ft.ext}
                                </td>
                                <td className="px-3 py-1.5 text-slate-700">{ft.categoryLabel}</td>
                                <td className="px-3 py-1.5 text-right tabular-nums font-semibold">
                                  {ft.count}
                                </td>
                                <td className="px-3 py-1.5 text-right tabular-nums text-slate-500">
                                  {(ft.totalBytes / 1024).toFixed(1)} KB
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <div className="rounded-lg border border-slate-200 overflow-hidden">
                      <div className="bg-slate-100 px-3 py-2 text-xs font-extrabold text-slate-900">
                        Detected Folders ({fileScanReport.folders.length})
                      </div>
                      <div className="overflow-x-auto max-h-60 overflow-y-auto">
                        <table className="min-w-full text-xs">
                          <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                            <tr>
                              <th className="px-3 py-1.5 text-left font-bold">Folder</th>
                              <th className="px-3 py-1.5 text-right font-bold">Files</th>
                              <th className="px-3 py-1.5 text-right font-bold">DBF</th>
                              <th className="px-3 py-1.5 text-right font-bold">FPT/DBT</th>
                              <th className="px-3 py-1.5 text-right font-bold">Active Rows</th>
                              <th className="px-3 py-1.5 text-right font-bold">Issues</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200">
                            {fileScanReport.folders.map((fl) => (
                              <tr key={fl.folder}>
                                <td className="px-3 py-1.5 font-mono font-bold text-slate-900">
                                  {fl.folder}
                                </td>
                                <td className="px-3 py-1.5 text-right tabular-nums">{fl.totalFiles}</td>
                                <td className="px-3 py-1.5 text-right tabular-nums font-semibold text-blue-800">
                                  {fl.dbfCount}
                                </td>
                                <td className="px-3 py-1.5 text-right tabular-nums text-cyan-800">
                                  {fl.fptCount + fl.dbtCount}
                                </td>
                                <td className="px-3 py-1.5 text-right tabular-nums font-semibold">
                                  {fl.totalActiveRows}
                                </td>
                                <td
                                  className={`px-3 py-1.5 text-right tabular-nums font-bold ${
                                    fl.missingOrUnreadableCount > 0
                                      ? 'text-rose-700'
                                      : 'text-emerald-700'
                                  }`}
                                >
                                  {fl.missingOrUnreadableCount}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </div>

                  {/* ZIP Archive Inspection */}
                  {fileScanReport.zipArchives.length > 0 && (
                    <div className="rounded-lg border border-slate-200 overflow-hidden">
                      <div className="bg-slate-100 px-3 py-2 text-xs font-extrabold text-slate-900">
                        ZIP Archives Inspected ({fileScanReport.zipArchives.length})
                      </div>
                      <div className="overflow-x-auto">
                        <table className="min-w-full text-xs">
                          <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                            <tr>
                              <th className="px-3 py-1.5 text-left font-bold">ZIP Path</th>
                              <th className="px-3 py-1.5 text-left font-bold">Status</th>
                              <th className="px-3 py-1.5 text-right font-bold">Entries</th>
                              <th className="px-3 py-1.5 text-right font-bold">Extracted Data</th>
                              <th className="px-3 py-1.5 text-left font-bold">Notes</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200">
                            {fileScanReport.zipArchives.map((z, idx) => (
                              <tr key={`${z.zipPath}_${idx}`}>
                                <td className="px-3 py-1.5 font-mono font-semibold text-slate-900">
                                  {z.zipPath}
                                </td>
                                <td className="px-3 py-1.5">
                                  {z.status === 'OK' ? (
                                    <span className="text-emerald-700 font-bold">OK</span>
                                  ) : (
                                    <span className="text-rose-700 font-bold">CORRUPT / UNREADABLE</span>
                                  )}
                                </td>
                                <td className="px-3 py-1.5 text-right tabular-nums">{z.totalEntries}</td>
                                <td className="px-3 py-1.5 text-right tabular-nums font-semibold">
                                  {z.extractedDataFiles}
                                </td>
                                <td className="px-3 py-1.5 text-slate-600">{z.error || 'Read-only unpack'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Scanned DBF Tables: Record Counts, Binary Format, Memo Links & Expandable Field Schemas */}
                  {fileScanReport.dbfTables.length > 0 && (
                    <div className="rounded-lg border border-slate-200 overflow-hidden">
                      <div className="bg-slate-100 px-3 py-2 text-xs font-extrabold text-slate-900 flex flex-wrap items-center justify-between gap-2">
                        <span>
                          DBF Tables · Record Counts, Fields &amp; Memo Links ({fileScanReport.dbfTables.length})
                        </span>
                        <span className="text-[11px] font-normal text-slate-600">
                          Click &quot;View Fields&quot; on any DBF row to inspect column types &amp; lengths
                        </span>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="min-w-full text-xs">
                          <thead className="bg-slate-50 text-slate-700 border-b border-slate-200">
                            <tr>
                              <th className="px-3 py-2 text-left font-bold">DBF Path</th>
                              <th className="px-3 py-2 text-left font-bold">Format</th>
                              <th className="px-3 py-2 text-right font-bold">Header</th>
                              <th className="px-3 py-2 text-right font-bold">Active</th>
                              <th className="px-3 py-2 text-right font-bold">Del (*)</th>
                              <th className="px-3 py-2 text-right font-bold">Trunc</th>
                              <th className="px-3 py-2 text-left font-bold">Memo Link</th>
                              <th className="px-3 py-2 text-right font-bold">Fields</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200">
                            {fileScanReport.dbfTables.map((t) => {
                              const isExpanded = expandedScanTablePath === t.relativePath;
                              return (
                                <React.Fragment key={t.relativePath}>
                                  <tr className="hover:bg-slate-50">
                                    <td className="px-3 py-1.5 font-mono font-semibold text-slate-900">
                                      <div>{t.relativePath}</div>
                                      {t.headerError && (
                                        <div className="text-[11px] font-sans text-rose-700">
                                          {t.headerError}
                                        </div>
                                      )}
                                    </td>
                                    <td className="px-3 py-1.5 text-slate-700">
                                      <span className="font-mono text-[11px] bg-slate-100 px-1.5 py-0.5 rounded border border-slate-200 mr-1">
                                        {t.dbfVersionHex}
                                      </span>
                                      {t.dbfFormatLabel}
                                    </td>
                                    <td className="px-3 py-1.5 text-right tabular-nums text-slate-600">
                                      {t.headerRecordCount}
                                    </td>
                                    <td className="px-3 py-1.5 text-right tabular-nums font-bold text-slate-900">
                                      {t.activeRows}
                                    </td>
                                    <td className="px-3 py-1.5 text-right tabular-nums text-slate-500">
                                      {t.deletedRows}
                                    </td>
                                    <td
                                      className={`px-3 py-1.5 text-right tabular-nums font-bold ${
                                        t.truncatedRows > 0 ? 'text-rose-700' : 'text-slate-400'
                                      }`}
                                    >
                                      {t.truncatedRows}
                                    </td>
                                    <td className="px-3 py-1.5">
                                      {t.memoLinkStatus === 'NO_MEMO_FIELDS' ? (
                                        <span className="text-slate-400">No Memo Cols</span>
                                      ) : t.memoLinkStatus === 'OK_PAIRED' ? (
                                        <span className="text-emerald-700 font-semibold">
                                          Paired ({t.matchedMemoFile}) · {t.nonEmptyMemoCount} non-empty
                                        </span>
                                      ) : (
                                        <span className="text-rose-700 font-bold">
                                          {t.memoLinkStatus}
                                        </span>
                                      )}
                                    </td>
                                    <td className="px-3 py-1.5 text-right">
                                      {t.fieldCount > 0 ? (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setExpandedScanTablePath(isExpanded ? null : t.relativePath)
                                          }
                                          className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 hover:bg-blue-100 text-blue-900 px-2 py-0.5 text-[11px] font-bold"
                                        >
                                          {isExpanded ? 'Hide' : 'View'} ({t.fieldCount})
                                        </button>
                                      ) : (
                                        <span className="text-rose-600 font-bold">0</span>
                                      )}
                                    </td>
                                  </tr>
                                  {isExpanded && t.fields.length > 0 && (
                                    <tr className="bg-slate-50/90">
                                      <td colSpan={8} className="px-4 py-2.5">
                                        <div className="text-[11px] font-bold text-slate-700 mb-1.5">
                                          Exact Field Schema for {t.relativePath} ({t.fields.length} columns):
                                        </div>
                                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5">
                                          {t.fields.map((col) => (
                                            <div
                                              key={`${t.relativePath}_${col.name}`}
                                              className="flex items-center justify-between rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px]"
                                            >
                                              <span className="font-mono font-bold text-slate-900">
                                                {col.name}
                                              </span>
                                              <span className="text-slate-600">
                                                {col.typeCode} ({col.length}
                                                {col.decimalCount > 0 ? `.${col.decimalCount}` : ''}) · {col.typeLabel}
                                              </span>
                                            </div>
                                          ))}
                                        </div>
                                      </td>
                                    </tr>
                                  )}
                                </React.Fragment>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Companion Memo Files (.FPT / .DBT) */}
                  {fileScanReport.memoFiles.length > 0 && (
                    <div className="rounded-lg border border-slate-200 overflow-hidden">
                      <div className="bg-slate-100 px-3 py-2 text-xs font-extrabold text-slate-900">
                        Companion Memo Files (.FPT / .DBT) ({fileScanReport.memoFiles.length})
                      </div>
                      <div className="overflow-x-auto">
                        <table className="min-w-full text-xs">
                          <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                            <tr>
                              <th className="px-3 py-1.5 text-left font-bold">Memo Path</th>
                              <th className="px-3 py-1.5 text-left font-bold">Kind</th>
                              <th className="px-3 py-1.5 text-left font-bold">Pairing Status</th>
                              <th className="px-3 py-1.5 text-left font-bold">Paired DBF</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-200">
                            {fileScanReport.memoFiles.map((m) => (
                              <tr key={m.relativePath}>
                                <td className="px-3 py-1.5 font-mono font-semibold text-slate-900">
                                  {m.relativePath}
                                </td>
                                <td className="px-3 py-1.5 uppercase font-bold text-slate-700">
                                  .{m.kind}
                                </td>
                                <td className="px-3 py-1.5">
                                  {m.status === 'PAIRED' ? (
                                    <span className="text-emerald-700 font-bold">PAIRED</span>
                                  ) : (
                                    <span className="text-rose-700 font-bold">{m.status}</span>
                                  )}
                                </td>
                                <td className="px-3 py-1.5 font-mono text-slate-600">
                                  {m.pairedDbfPath || '—'}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Missing & Unreadable Files Diagnostics */}
                  {fileScanReport.missingOrUnreadableFiles.length === 0 ? (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs font-semibold text-emerald-900 flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                      0 missing companion memo files, 0 corrupt DBFs/ZIPs, and 0 unreadable entries detected.
                    </div>
                  ) : (
                    <div className="rounded-lg border border-rose-200 bg-rose-50/40 overflow-hidden">
                      <div className="bg-rose-100/80 px-3 py-2 text-xs font-extrabold text-rose-950 flex items-center gap-2">
                        <AlertTriangle className="w-4 h-4 text-rose-700" />
                        Missing &amp; Unreadable Files Detected ({fileScanReport.missingOrUnreadableFiles.length})
                      </div>
                      <div className="overflow-x-auto max-h-64 overflow-y-auto">
                        <table className="min-w-full text-xs">
                          <thead className="bg-rose-50 text-rose-900 border-b border-rose-200">
                            <tr>
                              <th className="px-3 py-1.5 text-left font-bold">Issue Kind</th>
                              <th className="px-3 py-1.5 text-left font-bold">Folder</th>
                              <th className="px-3 py-1.5 text-left font-bold">File Path</th>
                              <th className="px-3 py-1.5 text-left font-bold">Details</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-rose-200/70">
                            {fileScanReport.missingOrUnreadableFiles.map((iss, idx) => (
                              <tr key={`${iss.kind}_${iss.filePath}_${idx}`}>
                                <td className="px-3 py-1.5 font-mono font-bold text-rose-800">
                                  {iss.kind}
                                </td>
                                <td className="px-3 py-1.5 text-slate-700">{iss.folder}</td>
                                <td className="px-3 py-1.5 font-mono text-slate-900">{iss.filePath}</td>
                                <td className="px-3 py-1.5 text-rose-900">{iss.reason}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* Financial Year & Division Summary Side-by-Side (when structured ERP records parsed) */}
              {scanResult && (
                <>
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                    <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                      <div className="text-xs font-extrabold text-slate-900 flex items-center justify-between">
                        <span>Financial Year Evidence (TX Dates — No Folder Guess)</span>
                        <span className="text-[11px] font-semibold text-blue-700">
                          Blocked Folder Assumptions: {scanResult.financialYearAuditReport?.numericFolderAssumptionsBlockedCount ?? 0}
                        </span>
                      </div>
                      <div className="grid grid-cols-3 gap-2 text-xs">
                        <div className="rounded bg-blue-50 border border-blue-200 p-2">
                          <div className="text-blue-700 font-semibold">FY 2025-26</div>
                          <div className="text-base font-extrabold text-blue-950 tabular-nums">
                            {scanResult.financialYearAuditReport?.fy2025_26.totalRecords ?? 0}
                          </div>
                          <div className="text-[11px] text-blue-700">
                            Dated: {scanResult.financialYearAuditReport?.fy2025_26.datedByTxCount ?? 0}
                          </div>
                        </div>
                        <div className="rounded bg-indigo-50 border border-indigo-200 p-2">
                          <div className="text-indigo-700 font-semibold">FY 2026-27</div>
                          <div className="text-base font-extrabold text-indigo-950 tabular-nums">
                            {scanResult.financialYearAuditReport?.fy2026_27.totalRecords ?? 0}
                          </div>
                          <div className="text-[11px] text-indigo-700">
                            Dated: {scanResult.financialYearAuditReport?.fy2026_27.datedByTxCount ?? 0}
                          </div>
                        </div>
                        <div className="rounded bg-amber-50 border border-amber-200 p-2">
                          <div className="text-amber-800 font-semibold">Undated TX Rows</div>
                          <div className="text-base font-extrabold text-amber-950 tabular-nums">
                            {scanResult.financialYearAuditReport?.totalUndatedTransactionalRows ?? 0}
                          </div>
                          <div className="text-[11px] text-amber-800">
                            Invalid Dates: {scanResult.financialYearAuditReport?.totalInvalidDateRows ?? 0}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                      <div className="text-xs font-extrabold text-slate-900 flex items-center justify-between">
                        <span>Business Division Separation (Zero Mixing)</span>
                        <span className="text-[11px] font-semibold text-emerald-700">
                          Mix Alerts: {scanResult.divisionAuditReport?.crossDivisionMixAlerts.length ?? 0}
                        </span>
                      </div>
                      <div className="grid grid-cols-5 gap-1.5 text-xs">
                        {(['FTL', 'LOGISTICS', 'PTL', 'COURIER'] as const).map((div) => (
                          <div key={div} className="rounded bg-slate-50 border border-slate-200 p-2">
                            <div className="text-[11px] font-bold text-slate-600">{div}</div>
                            <div className="text-sm font-extrabold text-slate-900 tabular-nums">
                              {scanResult.divisionAuditReport?.divisions[div].totalRecords ?? 0}
                            </div>
                          </div>
                        ))}
                        <div className="rounded bg-amber-50 border border-amber-200 p-2">
                          <div className="text-[11px] font-bold text-amber-800">Uncertain</div>
                          <div className="text-sm font-extrabold text-amber-950 tabular-nums">
                            {scanResult.divisionAuditReport?.totalUncertainTransactionalRows ?? 0}
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Per-File Table Classification (ERP Importer View) */}
                  <div className="overflow-x-auto rounded-lg border border-slate-200">
                    <table className="min-w-full text-xs">
                      <thead className="bg-slate-100 text-slate-700">
                        <tr>
                          <th className="px-3 py-2 text-left font-bold">DBF File</th>
                          <th className="px-3 py-2 text-left font-bold">Folder</th>
                          <th className="px-3 py-2 text-left font-bold">ERP Table Classification</th>
                          <th className="px-3 py-2 text-right font-bold">Active Rows</th>
                          <th className="px-3 py-2 text-right font-bold">Deleted (*)</th>
                          <th className="px-3 py-2 text-right font-bold">Ready Rows</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {scanResult.verificationSummary.perFileStats.map((stat, i) => (
                          <tr key={`${stat.fileName}_${i}`} className="hover:bg-slate-50">
                            <td className="px-3 py-1.5 font-mono font-semibold text-slate-900">{stat.fileName}</td>
                            <td className="px-3 py-1.5 text-slate-600">{stat.folderPath || 'ROOT'}</td>
                            <td className="px-3 py-1.5 text-slate-700">{stat.tableKind}</td>
                            <td className="px-3 py-1.5 text-right tabular-nums">{stat.activeRows}</td>
                            <td className="px-3 py-1.5 text-right tabular-nums text-slate-500">{stat.deletedFlagRows}</td>
                            <td className="px-3 py-1.5 text-right tabular-nums font-bold text-emerald-700">
                              {stat.importedRows}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}
        </section>
      )}

      {/* ===================================================================
          SECTION 3: FIELD MAPPING SCREEN (STEP 26)
         =================================================================== */}
      {showSection('mapping') && (
        <FoxProFieldMappingScreen
          fieldMappingReport={fieldMappingReport}
          fileScanReport={fileScanReport}
          extraManualFlags={extraManualFlags}
          reviewerNotes={reviewerNotes}
          onToggleExtraManualFlag={handleToggleExtraManualFlag}
          onUpdateReviewerNote={handleUpdateReviewerNote}
          onDownloadText={triggerTextDownload}
        />
      )}

      {/* ===================================================================
          SECTION 4: DRY RUN
         =================================================================== */}
      {showSection('dryrun') && (
        <FoxProDryRunSection
          scanResult={scanResult}
          liveVerification={liveErpVerification}
          onDownloadText={triggerTextDownload}
        />
      )}

      {/* ===================================================================
          SECTION 5: ERROR REPORT
         =================================================================== */}
      {showSection('errors') && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div>
              <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                <FileWarning className="w-4 h-4 text-rose-700" />
                Section 5 · Error Report (Corrupt Rows, Missing Memos, Math Mismatches & Duplicates)
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Inspect every blocked file, damaged row, invalid date, broken memo link, calculation discrepancy, unbalanced voucher, and duplicate cluster without deleting or merging any data.
              </p>
            </div>
          </div>

          {!scanResult ? (
            <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs text-slate-600">
              Scan FoxPro files or load archived DBFs in Section 1 to view diagnostics and error samples.
            </div>
          ) : (
            <div className="space-y-4">
              {/* Diagnostics Summary Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
                <div className="rounded-lg border border-slate-200 p-2.5 bg-slate-50">
                  <div className="text-slate-500">Unreadable / Blocked</div>
                  <div className="text-lg font-extrabold text-rose-700 tabular-nums">
                    {(scanResult.sourceAudit?.unreadableCount || 0) +
                      (scanResult.sourceAudit?.blockedOrUnsupportedCount || 0)}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 p-2.5 bg-slate-50">
                  <div className="text-slate-500">Memo Failures</div>
                  <div className="text-lg font-extrabold text-amber-800 tabular-nums">
                    {(scanResult.memoAudit || []).filter(
                      (m) => m.status === 'MISSING_MEMO_FILE' || m.status === 'DAMAGED_MEMO_FILE'
                    ).length + (scanResult.unmatchedMemoFiles?.length || 0)}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 p-2.5 bg-slate-50">
                  <div className="text-slate-500">Row Quality Issues</div>
                  <div className="text-lg font-extrabold text-slate-900 tabular-nums">
                    {(scanResult.tableErrorReports || []).reduce((s, t) => s + t.totalIssues, 0)}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 p-2.5 bg-slate-50">
                  <div className="text-slate-500">Formula Mismatches</div>
                  <div className="text-lg font-extrabold text-rose-700 tabular-nums">
                    {scanResult.calculationAuditReport?.totalMismatchesFound ?? 0}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 p-2.5 bg-slate-50">
                  <div className="text-slate-500">Unbalanced Vouchers</div>
                  <div className="text-lg font-extrabold text-amber-800 tabular-nums">
                    {scanResult.voucherAuditReport?.unbalancedVouchers.length ?? 0}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-200 p-2.5 bg-slate-50">
                  <div className="text-slate-500">Duplicate Clusters</div>
                  <div className="text-lg font-extrabold text-purple-800 tabular-nums">
                    {(scanResult.duplicateAuditReport?.totalExactClusters || 0) +
                      (scanResult.duplicateAuditReport?.totalPossibleClusters || 0)}
                  </div>
                </div>
              </div>

              {/* STEP 27: Calculation Comparison & Mismatch Report */}
              <FoxProCalculationAuditSection
                scanResult={scanResult}
                liveErp={{
                  parties: allData.parties,
                  consignments: allData.consignments,
                  invoices: allData.invoices,
                  lorryHires: allData.lorryHires,
                  transactions: allData.transactions,
                }}
                onDownloadText={triggerTextDownload}
              />

              {/* Per-Table Data Quality Table */}
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="min-w-full text-xs">
                  <thead className="bg-slate-100 text-slate-700">
                    <tr>
                      <th className="px-3 py-2 text-left font-bold">DBF Table</th>
                      <th className="px-3 py-2 text-left font-bold">Status</th>
                      <th className="px-3 py-2 text-right font-bold">Damaged / Trunc</th>
                      <th className="px-3 py-2 text-right font-bold">Invalid Dates</th>
                      <th className="px-3 py-2 text-right font-bold">Missing Values</th>
                      <th className="px-3 py-2 text-right font-bold">Unusual Amts</th>
                      <th className="px-3 py-2 text-left font-bold">First Diagnostic Sample</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {scanResult.tableErrorReports.map((te, idx) => (
                      <tr key={`${te.displayName}_${idx}`} className="hover:bg-slate-50">
                        <td className="px-3 py-1.5 font-mono font-semibold text-slate-900">{te.displayName}</td>
                        <td className="px-3 py-1.5">
                          <span
                            className={`inline-block px-2 py-0.5 rounded text-[11px] font-bold ${
                              te.status === 'CLEAN'
                                ? 'bg-emerald-100 text-emerald-800'
                                : te.status === 'WARNINGS'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-rose-100 text-rose-800'
                            }`}
                          >
                            {te.status}
                          </span>
                        </td>
                        <td className="px-3 py-1.5 text-right tabular-nums">
                          {te.damagedRecordCount + te.truncatedMissingRows + te.invalidDeleteFlagRows}
                        </td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{te.invalidDateCount}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{te.missingValueCount}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{te.unusualAmountCount}</td>
                        <td className="px-3 py-1.5 text-slate-600 max-w-xs truncate">
                          {te.issueSamples[0]
                            ? `Row ${te.issueSamples[0].dbfRowNo} (${te.issueSamples[0].fieldName}): ${te.issueSamples[0].message}`
                            : 'Clean'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Warnings Feed */}
              {scanResult.warnings.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 space-y-1.5">
                  <div className="text-xs font-extrabold text-amber-900">
                    Parser & Audit Warnings ({scanResult.warnings.length})
                  </div>
                  <ul className="max-h-40 overflow-y-auto space-y-1 text-xs text-amber-950 list-disc pl-4">
                    {scanResult.warnings.slice(0, 50).map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* ===================================================================
          SECTION 6: MIGRATION STATUS (STEP 22 PASS / FAIL / NOT TESTED GATE)
         =================================================================== */}
      {showSection('status') && (
        <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
            <div>
              <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#0D47A1]" />
                Section 6 · Migration Status & Pre-Approval Audit Gate (STEP 22)
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Reviews all audit dimensions (File Counts, Record Counts, Memo Links, Field Mappings, Financial Years, Divisions, Formulas, Duplicates) — listing PASS, FAIL, and NOT TESTED separately.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                triggerTextDownload(
                  JSON.stringify(auditGateReport, null, 2),
                  `foxpro-audit-gate-status-${todayISO()}.json`,
                  'application/json;charset=utf-8'
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Export Gate JSON
            </button>
          </div>

          {/* Gate Status Header */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
              <div className="text-emerald-700 font-bold">PASS</div>
              <div className="text-xl font-extrabold text-emerald-950 tabular-nums">
                {auditGateReport.passCount}
              </div>
            </div>
            <div className="rounded-lg border border-rose-200 bg-rose-50 p-3">
              <div className="text-rose-700 font-bold">FAIL</div>
              <div className="text-xl font-extrabold text-rose-950 tabular-nums">
                {auditGateReport.failCount}
              </div>
            </div>
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
              <div className="text-amber-800 font-bold">NOT TESTED</div>
              <div className="text-xl font-extrabold text-amber-950 tabular-nums">
                {auditGateReport.notTestedCount}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
              <div className="text-slate-600 font-bold">Imported / Published</div>
              <div className="text-sm font-extrabold text-slate-900 mt-1">
                {auditGateReport.imported ? 'IMPORTED' : 'NO'} / {auditGateReport.published ? 'YES' : 'NO'}
              </div>
            </div>
            <div className="rounded-lg border border-blue-200 bg-blue-50 p-3">
              <div className="text-blue-700 font-bold">Gate Status</div>
              <div className="text-xs font-extrabold text-blue-950 mt-1">
                {auditGateReport.overallStatus.replace(/_/g, ' ')}
              </div>
            </div>
          </div>

          {/* 3 Separate Buckets: PASS | FAIL | NOT TESTED */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
            {/* PASS LIST */}
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-3 space-y-2">
              <div className="text-xs font-extrabold text-emerald-900 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                PASS ({auditGateReport.passItems.length})
              </div>
              {auditGateReport.passItems.length === 0 ? (
                <div className="text-xs text-slate-500 italic py-2">No PASS checks yet.</div>
              ) : (
                <div className="space-y-2">
                  {auditGateReport.passItems.map((item) => (
                    <div key={item.id} className="rounded border border-emerald-200 bg-white p-2.5 text-xs space-y-1">
                      <div className="font-bold text-emerald-900">
                        [{item.domain}] {item.checkTitle}
                      </div>
                      <div className="text-slate-700">{item.summary}</div>
                      <div className="text-[11px] text-slate-500 font-mono">{item.evidence}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* FAIL LIST */}
            <div className="rounded-lg border border-rose-200 bg-rose-50/40 p-3 space-y-2">
              <div className="text-xs font-extrabold text-rose-900 flex items-center gap-1.5">
                <ShieldAlert className="w-4 h-4 text-rose-700" />
                FAIL ({auditGateReport.failItems.length})
              </div>
              {auditGateReport.failItems.length === 0 ? (
                <div className="text-xs text-slate-500 italic py-2">0 failed audit checks.</div>
              ) : (
                <div className="space-y-2">
                  {auditGateReport.failItems.map((item) => (
                    <div key={item.id} className="rounded border border-rose-200 bg-white p-2.5 text-xs space-y-1">
                      <div className="font-bold text-rose-900">
                        [{item.domain}] {item.checkTitle}
                      </div>
                      <div className="text-slate-700">{item.summary}</div>
                      <div className="text-[11px] text-slate-500 font-mono">{item.evidence}</div>
                      {item.actionRequired && (
                        <div className="text-[11px] font-semibold text-rose-700">
                          Action: {item.actionRequired}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* NOT TESTED LIST */}
            <div className="rounded-lg border border-amber-200 bg-amber-50/40 p-3 space-y-2">
              <div className="text-xs font-extrabold text-amber-900 flex items-center gap-1.5">
                <HelpCircle className="w-4 h-4 text-amber-700" />
                NOT TESTED ({auditGateReport.notTestedItems.length})
              </div>
              {auditGateReport.notTestedItems.length === 0 ? (
                <div className="text-xs text-slate-500 italic py-2">All domains evaluated in current scan.</div>
              ) : (
                <div className="space-y-2">
                  {auditGateReport.notTestedItems.map((item) => (
                    <div key={item.id} className="rounded border border-amber-200 bg-white p-2.5 text-xs space-y-1">
                      <div className="font-bold text-amber-900">
                        [{item.domain}] {item.checkTitle}
                      </div>
                      <div className="text-slate-700">{item.summary}</div>
                      <div className="text-[11px] text-slate-500 font-mono">{item.evidence}</div>
                      {item.actionRequired && (
                        <div className="text-[11px] font-semibold text-amber-800">
                          Next: {item.actionRequired}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Wait-For-Approval Hold Banner */}
          <div className="rounded-lg border border-slate-300 bg-slate-50 p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-[#0D47A1]" />
                Migration Approval Hold (No Import / No Publish Without Approval)
              </div>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-100 text-amber-900 text-[11px] font-bold">
                <AlertCircle className="w-3 h-3" />
                Waiting for Approval
              </span>
            </div>
            <p className="text-xs text-slate-600">
              This FoxPro Auto Migration panel runs in strictly isolated read-only mode. Existing ERP modules, live Firestore records, and calculation formulas have not been modified.
            </p>
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-1">
              <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={approvalAcknowledged}
                  disabled={!isMasterAdmin || !scanResult}
                  onChange={(e) => setApprovalAcknowledged(e.target.checked)}
                />
                {isMasterAdmin
                  ? 'Mark PASS / FAIL / NOT TESTED items reviewed by Master Admin'
                  : 'Master Admin access required for review sign-off'}
              </label>
              <input
                type="text"
                value={reviewerNote}
                onChange={(e) => setReviewerNote(e.target.value)}
                placeholder="Optional reviewer note before approval..."
                className="flex-1 rounded-md border border-slate-300 px-2.5 py-1 text-xs bg-white"
              />
            </div>
          </div>

          <FoxProMigrationEngineSection
            ownerUid={ownerUid}
            adminUserId={adminUserId}
            isMasterAdmin={isMasterAdmin}
            scanResult={scanResult}
            fileScanReport={fileScanReport}
            liveVerification={liveErpVerification}
            liveDataset={allData}
            approvalAcknowledged={approvalAcknowledged}
            reviewerNote={reviewerNote}
            onDownloadText={triggerTextDownload}
          />
        </section>
      )}
    </div>
  );
}
