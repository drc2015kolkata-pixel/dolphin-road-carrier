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
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Upload,
} from 'lucide-react';
import { AutoCollectedOldDataResult } from '../lib/foxproDbfImport';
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
  createSandboxMigrationAdapter,
  createVerifiedBackupFromErpDataset,
  executeFoxProMigrationEngine,
  EXPLICIT_MIGRATION_APPROVAL_PHRASE,
  ExplicitApprovalProof,
  MIGRATION_COLLECTION_ORDER,
  MigrationDatasetInput,
  MigrationExecutionResult,
  MigrationStorageAdapter,
  rollbackMigrationBatch,
  validateMigrationPreFlightGate,
  VerifiedBackupProof,
  verifyUploadedBackupFile,
} from '../lib/foxproMigrationEngine';
import { todayISO } from '../lib/formatters';

export interface FoxProMigrationEngineSectionProps {
  ownerUid: string;
  adminUserId: string;
  isMasterAdmin: boolean;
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
  const [realImportArmOpen, setRealImportArmOpen] = useState(false);
  const [rollbackTestSummary, setRollbackTestSummary] = useState<RollbackSelfTestSummary | null>(null);
  const [runningReadinessAudit, setRunningReadinessAudit] = useState(false);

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
    setRealImportArmOpen(false);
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
            Enforces duplicate protection, chunked transaction safety, structured error logging, and LIFO rollback. Live database remains untouched; execute tests exclusively in isolated Sandbox mode.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-emerald-100 text-emerald-900 border border-emerald-300 text-xs font-extrabold">
          <Lock className="w-3.5 h-3.5" />
          LIVE MIGRATION: NOT EXECUTED (SAFE HOLD)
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

          <button
            type="button"
            disabled={!preFlightGate.canRunRealMigration}
            onClick={() => setRealImportArmOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 disabled:bg-slate-300 disabled:text-slate-600 text-white text-xs font-bold cursor-pointer disabled:cursor-not-allowed"
          >
            <Lock className="w-3.5 h-3.5" />
            Real Live Import {preFlightGate.canRunRealMigration ? '(Armed Hold)' : '(Locked)'}
          </button>
        </div>

        {realImportArmOpen && preFlightGate.canRunRealMigration && (
          <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-2">
            <div>
              <strong>Real Import Pre-Flight Verified:</strong> Backup{' '}
              <code>{backupProof?.backupId}</code> + Master Admin explicit approval confirmed. Live execution remains held until you finalize the cutover window.
            </div>
            <button
              type="button"
              onClick={() => setRealImportArmOpen(false)}
              className="px-2.5 py-1 rounded bg-white border border-emerald-300 font-bold hover:bg-emerald-100 cursor-pointer"
            >
              Keep Held Safely
            </button>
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
              <div className="text-indigo-800 font-semibold">Committed (Sandbox)</div>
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
              Sandbox adapter operates strictly on cloned memory buffers. Existing live Firestore collections and ERP modules were never touched.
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
            Imported: {finalReadinessReport.imported ? 'YES' : 'NO'} · Published:{' '}
            {finalReadinessReport.published ? 'YES' : 'NO'} · Awaiting User Approval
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
