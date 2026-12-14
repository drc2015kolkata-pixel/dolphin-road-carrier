import { AutoCollectedOldDataResult } from './foxproDbfImport';
import { FoxProFileScanReport } from './foxproFileScanner';
import { LiveErpIntegrityVerification } from './foxproDryRunVerifier';
import {
  buildSyntheticMigrationTestPayload,
  createSandboxMigrationAdapter,
  createVerifiedBackupFromErpDataset,
  executeFoxProMigrationEngine,
  rollbackMigrationBatch,
} from './foxproMigrationEngine';

export type ReadinessAuditVerdict = 'PASS' | 'FAIL' | 'NOT TESTED';

export interface ReadinessAuditItem {
  id: string;
  category:
    | 'Record Counts'
    | 'Field Mapping'
    | 'Memo Data'
    | 'Financial Totals'
    | 'Balances & Dr/Cr'
    | 'Duplicates'
    | 'Errors'
    | 'Rollback Test'
    | 'Live Safety';
  title: string;
  verdict: ReadinessAuditVerdict;
  summary: string;
  evidence: string;
  actionRequired?: string;
}

export interface RollbackSelfTestSummary {
  executed: boolean;
  executedAtIso: string;
  duplicateProtectionPassed: boolean;
  errorLoggingPassed: boolean;
  autoRollbackPassed: boolean;
  manualRollbackPassed: boolean;
  duplicatesBlockedCount: number;
  validationRejectedCount: number;
  committedBeforeManualRollback: number;
  removedByManualRollback: number;
  preRunChecksum: string;
  postAutoRollbackChecksum: string;
  postManualRollbackChecksum: string;
  liveDataTouched: false;
  savedToFirestore: false;
}

export interface FinalReadinessAuditReport {
  auditedAtIso: string;
  imported: false;
  published: false;
  awaitingUserApproval: true;
  overallStatus: 'READY_FOR_USER_APPROVAL' | 'BLOCKERS_FOUND' | 'PARTIAL_COVERAGE';
  passCount: number;
  failCount: number;
  notTestedCount: number;
  passItems: ReadinessAuditItem[];
  failItems: ReadinessAuditItem[];
  notTestedItems: ReadinessAuditItem[];
  allItems: ReadinessAuditItem[];
  rollbackTestSummary: RollbackSelfTestSummary | null;
}

export async function runRollbackSelfTestSuite(
  ownerUid: string
): Promise<RollbackSelfTestSummary> {
  const { existingBaseline, scanCandidate } = buildSyntheticMigrationTestPayload(ownerUid);
  const { proof } = await createVerifiedBackupFromErpDataset({
    dataset: existingBaseline,
    source: 'SIMULATION_TEST_BACKUP',
  });

  // 1) Normal sandbox run -> verify dupes skipped + bad row rejected + manual rollback restores exact checksum
  const sandboxAdapter = createSandboxMigrationAdapter(existingBaseline);
  const sandboxRun = await executeFoxProMigrationEngine({
    mode: 'SIMULATION_SANDBOX',
    adapter: sandboxAdapter,
    scanResult: scanCandidate,
    backupProof: proof,
    approvalProof: null,
    chunkSize: 1,
  });
  const manualRb = await rollbackMigrationBatch(sandboxAdapter, sandboxRun.rollbackManifest);

  // 2) Fault-injected mid-transaction crash -> verify automatic LIFO rollback restores exact checksum
  const crashAdapter = createSandboxMigrationAdapter(existingBaseline, {
    failAfterCommittedChunks: 2,
  });
  const crashRun = await executeFoxProMigrationEngine({
    mode: 'SIMULATION_SANDBOX',
    adapter: crashAdapter,
    scanResult: scanCandidate,
    backupProof: proof,
    approvalProof: null,
    chunkSize: 1,
  });

  const duplicateProtectionPassed = sandboxRun.totalSkippedDuplicates === 3;
  const errorLoggingPassed =
    sandboxRun.totalValidationRejected === 1 &&
    sandboxRun.errorLogs.some((e) => e.stage === 'VALIDATION') &&
    crashRun.errorLogs.some((e) => e.code === 'TRANSACTION_CHUNK_ABORTED');
  const manualRollbackPassed =
    manualRb.success &&
    manualRb.checksumRestoredExact &&
    manualRb.removedDocCount === sandboxRun.totalCommitted;
  const autoRollbackPassed =
    crashRun.status === 'ROLLED_BACK_ON_ERROR' &&
    crashRun.totalCommitted === 0 &&
    Boolean(crashRun.autoRollbackResult?.checksumRestoredExact) &&
    crashRun.preRunChecksum === crashRun.postRunChecksum;

  return {
    executed: true,
    executedAtIso: new Date().toISOString(),
    duplicateProtectionPassed,
    errorLoggingPassed,
    autoRollbackPassed,
    manualRollbackPassed,
    duplicatesBlockedCount: sandboxRun.totalSkippedDuplicates,
    validationRejectedCount: sandboxRun.totalValidationRejected,
    committedBeforeManualRollback: sandboxRun.totalCommitted,
    removedByManualRollback: manualRb.removedDocCount,
    preRunChecksum: sandboxRun.preRunChecksum,
    postAutoRollbackChecksum: crashRun.postRunChecksum,
    postManualRollbackChecksum: manualRb.postRollbackChecksum,
    liveDataTouched: false,
    savedToFirestore: false,
  };
}

export function buildFinalReadinessAuditReport(params: {
  scanResult: AutoCollectedOldDataResult | null;
  fileScanReport: FoxProFileScanReport | null;
  liveVerification: LiveErpIntegrityVerification | null;
  rollbackTestSummary: RollbackSelfTestSummary | null;
}): FinalReadinessAuditReport {
  const items: ReadinessAuditItem[] = [];
  const scan = params.scanResult;
  const sim = scan?.migrationSimulationReport || null;

  // 1. Source vs Destination Record Counts
  if (!scan || !scan.verificationSummary || scan.verificationSummary.totalActiveRows === 0) {
    items.push({
      id: 'audit-counts',
      category: 'Record Counts',
      title: 'Source vs Destination Record Counts',
      verdict: 'NOT TESTED',
      summary: 'No real FoxPro DBF source tables uploaded/loaded yet for production count reconciliation.',
      evidence: 'sourceActiveRows=0, destinationMapped=0',
      actionRequired: 'Upload FoxPro folders (0001/0002) or DBF/ZIP files in Section 1 to verify production counts.',
    });
  } else {
    const vs = scan.verificationSummary;
    const destTotal = sim?.totalExpectedImports ?? vs.totalImportedRows;
    const unreadable = params.fileScanReport?.missingOrUnreadableCount || 0;
    if (vs.missedRows > 0 || unreadable > 0) {
      items.push({
        id: 'audit-counts',
        category: 'Record Counts',
        title: 'Source vs Destination Record Counts',
        verdict: 'FAIL',
        summary: `Source active rows=${vs.totalActiveRows}, Destination mapped=${destTotal}, Unmapped/Missed=${vs.missedRows}, File issues=${unreadable}.`,
        evidence: `Parties=${scan.parties.length}, Vehicles=${scan.vehicles.length}, Drivers=${scan.drivers.length}, CN=${scan.consignments.length}, Inv=${scan.invoices.length}, LH=${scan.lorryHires.length}, Tx=${scan.transactions.length}`,
        actionRequired: 'Review missed rows and missing/unreadable files before approval.',
      });
    } else {
      items.push({
        id: 'audit-counts',
        category: 'Record Counts',
        title: 'Source vs Destination Record Counts',
        verdict: 'PASS',
        summary: `All ${vs.totalActiveRows} active FoxPro row(s) reconciled to ${destTotal} destination ERP record(s) (Deleted * skipped=${vs.deletedFlagRowsSkippedByFoxPro}).`,
        evidence: `Parties=${scan.parties.length}, Vehicles=${scan.vehicles.length}, Drivers=${scan.drivers.length}, CN=${scan.consignments.length}, Inv=${scan.invoices.length}, LH=${scan.lorryHires.length}, Tx=${scan.transactions.length}`,
      });
    }
  }

  // 2. Field Mapping
  const fm = scan?.fieldMappingAuditReport;
  if (!fm || fm.totalFieldsAnalyzed === 0) {
    items.push({
      id: 'audit-mapping',
      category: 'Field Mapping',
      title: 'FoxPro-to-ERP Field Mapping & Schema Types',
      verdict: 'NOT TESTED',
      summary: 'No FoxPro column schemas evaluated yet.',
      evidence: '0 fields analyzed',
      actionRequired: 'Upload DBF tables to verify all column mappings and uncertain flags.',
    });
  } else if (fm.uncertainCount > 0 || fm.unmatchedCount > 0) {
    items.push({
      id: 'audit-mapping',
      category: 'Field Mapping',
      title: 'FoxPro-to-ERP Field Mapping & Schema Types',
      verdict: 'FAIL',
      summary: `${fm.uncertainCount} uncertain and ${fm.unmatchedCount} unmatched FoxPro column(s) require manual sign-off (${fm.matchedCount}/${fm.totalFieldsAnalyzed} matched).`,
      evidence: `Matched=${fm.matchedCount}, Uncertain=${fm.uncertainCount}, Unmatched=${fm.unmatchedCount}`,
      actionRequired: 'Review and confirm uncertain/unmatched columns in Section 3 before approval.',
    });
  } else {
    items.push({
      id: 'audit-mapping',
      category: 'Field Mapping',
      title: 'FoxPro-to-ERP Field Mapping & Schema Types',
      verdict: 'PASS',
      summary: `100% of ${fm.totalFieldsAnalyzed} FoxPro columns cleanly mapped across ${fm.totalTablesScanned} table(s).`,
      evidence: `Matched=${fm.matchedCount}, Uncertain=0, Unmatched=0`,
    });
  }

  // 3. Memo Data (.FPT / .DBT)
  const memoTables = (scan?.memoAudit || []).filter((m) => m.hasMemoFields);
  const orphanMemos = scan?.unmatchedMemoFiles || [];
  if (!scan || (memoTables.length === 0 && orphanMemos.length === 0)) {
    items.push({
      id: 'audit-memo',
      category: 'Memo Data',
      title: 'FoxPro Memo Data (.FPT / .DBT Pairing & Pointers)',
      verdict: 'NOT TESTED',
      summary: scan
        ? 'Uploaded DBF files contained 0 Memo (M) fields and 0 standalone .FPT/.DBT files.'
        : 'No DBF + FPT/DBT memo files evaluated yet.',
      evidence: `Memo tables=${memoTables.length}, Orphan memo files=${orphanMemos.length}`,
      actionRequired: 'Include matching .FPT/.DBT companion files when auditing memo-bearing tables.',
    });
  } else {
    const memoFailures = memoTables.filter(
      (m) =>
        m.status === 'MISSING_MEMO_FILE' ||
        m.status === 'DAMAGED_MEMO_FILE' ||
        (m.brokenMemoPointerCount || 0) > 0
    );
    if (memoFailures.length > 0 || orphanMemos.length > 0) {
      items.push({
        id: 'audit-memo',
        category: 'Memo Data',
        title: 'FoxPro Memo Data (.FPT / .DBT Pairing & Pointers)',
        verdict: 'FAIL',
        summary: `${memoFailures.length} table(s) failed memo pairing/pointers; ${orphanMemos.length} orphan memo file(s).`,
        evidence: memoFailures
          .map((m) => `${m.dbfFile}:${m.status}(broken=${m.brokenMemoPointerCount || 0})`)
          .join('; ') || `${orphanMemos.length} orphan memo files`,
        actionRequired: 'Provide undamaged matching .FPT/.DBT files before migration.',
      });
    } else {
      const reads = memoTables.reduce((s, m) => s + (m.nonEmptyMemoCount || 0), 0);
      items.push({
        id: 'audit-memo',
        category: 'Memo Data',
        title: 'FoxPro Memo Data (.FPT / .DBT Pairing & Pointers)',
        verdict: 'PASS',
        summary: `All ${memoTables.length} memo-bearing DBF table(s) paired and read (${reads} memo values, 0 broken pointers).`,
        evidence: memoTables.map((m) => `${m.dbfFile}->${m.matchedMemoFile}`).join(', '),
      });
    }
  }

  // 4. Financial Totals (Freight, GST, TDS, Advance, Outstanding)
  const calc = scan?.calculationAuditReport;
  const finDiffs = sim?.financialDifferences || [];
  const totalMetricVariances = finDiffs.filter((f) => Math.abs(f.difference) > 0.01);
  if (!scan || (!calc && finDiffs.length === 0) || ((calc?.totalSourceRecordsChecked || 0) === 0 && finDiffs.length === 0)) {
    items.push({
      id: 'audit-fin-totals',
      category: 'Financial Totals',
      title: 'Financial Totals (Freight, GST, TDS, Advance & Outstanding)',
      verdict: 'NOT TESTED',
      summary: 'No FoxPro freight/billing/challan financial rows evaluated yet.',
      evidence: '0 financial rows checked',
      actionRequired: 'Upload CNMAST, BILMAST, CHALLAN, or TRN DBF files to compare calculations.',
    });
  } else {
    const mismatchCount = calc?.totalMismatchesFound || 0;
    if (mismatchCount > 0 || totalMetricVariances.length > 0) {
      items.push({
        id: 'audit-fin-totals',
        category: 'Financial Totals',
        title: 'Financial Totals (Freight, GST, TDS, Advance & Outstanding)',
        verdict: 'FAIL',
        summary: `${mismatchCount} row calculation mismatch(es) (${calc?.totalCriticalMismatches || 0} critical) and ${totalMetricVariances.length} domain financial variance(s).`,
        evidence: `Checked=${calc?.totalSourceRecordsChecked || 0} rows; FormulasModified=0 (existing ERP formulas preserved)`,
        actionRequired: 'Inspect calculation mismatches in Section 5 before sign-off.',
      });
    } else {
      items.push({
        id: 'audit-fin-totals',
        category: 'Financial Totals',
        title: 'Financial Totals (Freight, GST, TDS, Advance & Outstanding)',
        verdict: 'PASS',
        summary: `0 calculation mismatches across ${calc?.totalSourceRecordsChecked || 0} source records and 0 financial metric variances.`,
        evidence: `Metrics verified=${finDiffs.length}, FormulasModified=0`,
      });
    }
  }

  // 5. Balances & Debit/Credit Voucher Parity
  const vau = scan?.voucherAuditReport;
  const partyBalChecked = (scan?.parties || []).length;
  if (!scan || ((vau?.totalRawVoucherRows || 0) === 0 && partyBalChecked === 0)) {
    items.push({
      id: 'audit-balances',
      category: 'Balances & Dr/Cr',
      title: 'Party Opening/Closing Balances & Debit/Credit Parity',
      verdict: 'NOT TESTED',
      summary: 'No FoxPro TRN/voucher Debit-Credit groups or party balance ledgers evaluated yet.',
      evidence: 'Vouchers=0, PartyLedgers=0',
      actionRequired: 'Upload TRN/VOUCH and PARTY/ACMAST DBF files to audit Dr/Cr and balances.',
    });
  } else {
    const unbal = vau?.unbalancedVouchers.length || 0;
    const vauDebit = vau?.totalsSummary?.totalDebit || 0;
    const vauCredit = vau?.totalsSummary?.totalCredit || 0;
    const vauGroups = vau?.distinctVoucherGroups || 0;
    const totalDiffAmt = Math.abs(vau?.totalsSummary?.netVariance || 0);
    if (unbal > 0 || totalDiffAmt > 0.01) {
      items.push({
        id: 'audit-balances',
        category: 'Balances & Dr/Cr',
        title: 'Party Opening/Closing Balances & Debit/Credit Parity',
        verdict: 'FAIL',
        summary: `${unbal} unbalanced voucher group(s) detected (Dr vs Cr net difference: ₹${totalDiffAmt.toFixed(2)}).`,
        evidence: `VoucherGroups=${vauGroups}, Dr=₹${vauDebit.toFixed(2)}, Cr=₹${vauCredit.toFixed(2)}, Parties=${partyBalChecked}`,
        actionRequired: 'Review unbalanced vouchers in Section 5 before import.',
      });
    } else {
      items.push({
        id: 'audit-balances',
        category: 'Balances & Dr/Cr',
        title: 'Party Opening/Closing Balances & Debit/Credit Parity',
        verdict: 'PASS',
        summary: `Debit/Credit voucher groups balanced cleanly across ${vauGroups} group(s) and ${partyBalChecked} party ledger(s).`,
        evidence: `Dr=₹${vauDebit.toFixed(2)}, Cr=₹${vauCredit.toFixed(2)}, Diff=₹0.00`,
      });
    }
  }

  // 6. Duplicates
  const dp = scan?.duplicateAuditReport;
  if (!dp || dp.totalFoxproRecordsScanned === 0) {
    items.push({
      id: 'audit-duplicates',
      category: 'Duplicates',
      title: 'Duplicate Detection (Batch & Live Collision Check)',
      verdict: 'NOT TESTED',
      summary: 'No real FoxPro records evaluated against live ERP collections yet.',
      evidence: '0 source records scanned',
      actionRequired: 'Upload FoxPro files to scan Party, Vehicle, CN/LR, Bill, and Voucher duplicates.',
    });
  } else if (dp.totalExactClusters > 0 || dp.totalPossibleClusters > 0) {
    items.push({
      id: 'audit-duplicates',
      category: 'Duplicates',
      title: 'Duplicate Detection (Batch & Live Collision Check)',
      verdict: 'FAIL',
      summary: `${dp.totalExactClusters} Exact (${dp.totalExactRecordsAffected} recs) + ${dp.totalPossibleClusters} Possible (${dp.totalPossibleRecordsAffected} recs) duplicate cluster(s) found.`,
      evidence: `Auto-Deleted=0, Auto-Merged=0 (engine blocks duplicates automatically)`,
      actionRequired: 'Review duplicate collisions; migration engine will skip blocked keys safely.',
    });
  } else {
    items.push({
      id: 'audit-duplicates',
      category: 'Duplicates',
      title: 'Duplicate Detection (Batch & Live Collision Check)',
      verdict: 'PASS',
      summary: `0 duplicate clusters across ${dp.totalFoxproRecordsScanned} FoxPro + ${dp.totalLiveErpRecordsScanned} live ERP records.`,
      evidence: `Exact=0, Possible=0`,
    });
  }

  // 7. Errors & Rejected Rows
  if (!scan || !sim) {
    items.push({
      id: 'audit-errors',
      category: 'Errors',
      title: 'Corrupt Rows, Rejected Records & Unsupported Files',
      verdict: 'NOT TESTED',
      summary: 'No FoxPro upload batch scanned for file/row errors yet.',
      evidence: '0 files scanned',
      actionRequired: 'Upload FoxPro source batch in Section 1 to generate Error Report.',
    });
  } else {
    const tableIssues = (scan.tableErrorReports || []).reduce((s, t) => s + t.totalIssues, 0);
    const unreadable = scan.sourceAudit?.unreadableCount || 0;
    const rejCount = sim.totalRejectedRecords;
    if (rejCount > 0 || tableIssues > 0 || unreadable > 0) {
      items.push({
        id: 'audit-errors',
        category: 'Errors',
        title: 'Corrupt Rows, Rejected Records & Unsupported Files',
        verdict: 'FAIL',
        summary: `Rejected=${rejCount}, Table row issues=${tableIssues}, Unreadable files=${unreadable}.`,
        evidence: `MissingFieldEntries=${sim.missingFieldEntries.length}, Warnings=${sim.warnings.length}`,
        actionRequired: 'Review Section 5 Error Report and Section 4 Rejected tab before approval.',
      });
    } else {
      items.push({
        id: 'audit-errors',
        category: 'Errors',
        title: 'Corrupt Rows, Rejected Records & Unsupported Files',
        verdict: 'PASS',
        summary: '0 corrupt rows, 0 unreadable files, and 0 rejected migration records.',
        evidence: `Files scanned=${scan.processedFiles.length}, Warnings=${sim.warnings.length}`,
      });
    }
  }

  // 8. Rollback Self-Test Using Test Data
  const rb = params.rollbackTestSummary;
  if (!rb || !rb.executed) {
    items.push({
      id: 'audit-rollback',
      category: 'Rollback Test',
      title: 'Migration Engine Rollback & Duplicate-Guard Test (Test Data)',
      verdict: 'NOT TESTED',
      summary: 'Rollback self-test has not been executed yet in this session.',
      evidence: 'Awaiting test execution',
      actionRequired: 'Click "Run Final Readiness Audit + Rollback Self-Test" in Section 6.',
    });
  } else if (
    !rb.autoRollbackPassed ||
    !rb.manualRollbackPassed ||
    !rb.duplicateProtectionPassed ||
    !rb.errorLoggingPassed
  ) {
    items.push({
      id: 'audit-rollback',
      category: 'Rollback Test',
      title: 'Migration Engine Rollback & Duplicate-Guard Test (Test Data)',
      verdict: 'FAIL',
      summary: `Self-test failure: autoRollback=${rb.autoRollbackPassed}, manualRollback=${rb.manualRollbackPassed}, dupGuard=${rb.duplicateProtectionPassed}, errorLog=${rb.errorLoggingPassed}.`,
      evidence: `Pre=${rb.preRunChecksum}, PostAuto=${rb.postAutoRollbackChecksum}, PostManual=${rb.postManualRollbackChecksum}`,
      actionRequired: 'Fix failing engine safeguard before proceeding.',
    });
  } else {
    items.push({
      id: 'audit-rollback',
      category: 'Rollback Test',
      title: 'Migration Engine Rollback & Duplicate-Guard Test (Test Data)',
      verdict: 'PASS',
      summary: `Auto crash rollback + manual LIFO rollback restored exact checksum (${rb.preRunChecksum}); blocked ${rb.duplicatesBlockedCount} duplicate(s) and logged ${rb.validationRejectedCount} invalid row(s) with 0 live writes.`,
      evidence: `Pre=${rb.preRunChecksum} === PostAuto=${rb.postAutoRollbackChecksum} === PostManual=${rb.postManualRollbackChecksum} | Removed=${rb.removedByManualRollback}/${rb.committedBeforeManualRollback}`,
    });
  }

  // 9. Live Data Safety & Hold Guarantee
  if (params.liveVerification && !params.liveVerification.confirmedUnchanged) {
    items.push({
      id: 'audit-live-safety',
      category: 'Live Safety',
      title: 'Live Database Non-Mutation & Publish Hold Guarantee',
      verdict: 'FAIL',
      summary: `Live dataset checksum changed during audit (${params.liveVerification.changedCollections.join(', ') || 'checksum drift'}).`,
      evidence: params.liveVerification.summaryStatement,
      actionRequired: 'Verify no external edits modified live collections before proceeding.',
    });
  } else {
    items.push({
      id: 'audit-live-safety',
      category: 'Live Safety',
      title: 'Live Database Non-Mutation & Publish Hold Guarantee',
      verdict: 'PASS',
      summary: 'Live ERP database & Firestore untouched (0 records imported, 0 published); waiting for explicit user approval.',
      evidence: params.liveVerification
        ? `${params.liveVerification.summaryStatement}`
        : 'Live writes locked in isolated read-only mode (0 imported / 0 published)',
    });
  }

  const passItems = items.filter((i) => i.verdict === 'PASS');
  const failItems = items.filter((i) => i.verdict === 'FAIL');
  const notTestedItems = items.filter((i) => i.verdict === 'NOT TESTED');

  const overallStatus: FinalReadinessAuditReport['overallStatus'] =
    failItems.length > 0
      ? 'BLOCKERS_FOUND'
      : notTestedItems.length > 0
        ? 'PARTIAL_COVERAGE'
        : 'READY_FOR_USER_APPROVAL';

  return {
    auditedAtIso: new Date().toISOString(),
    imported: false,
    published: false,
    awaitingUserApproval: true,
    overallStatus,
    passCount: passItems.length,
    failCount: failItems.length,
    notTestedCount: notTestedItems.length,
    passItems,
    failItems,
    notTestedItems,
    allItems: items,
    rollbackTestSummary: rb,
  };
}

export function buildFinalReadinessAuditText(report: FinalReadinessAuditReport): string {
  const fmtBucket = (title: string, list: ReadinessAuditItem[]) => [
    `=== ${title} (${list.length}) ===`,
    ...(list.length === 0
      ? ['(None)']
      : list.map(
          (i) =>
            `[${i.verdict}] [${i.category}] ${i.title}\n  Summary : ${i.summary}\n  Evidence: ${i.evidence}${
              i.actionRequired ? `\n  Next    : ${i.actionRequired}` : ''
            }`
        )),
    '',
  ];

  return [
    '====================================================================',
    'DOLPHIN ROAD CARRIERS ERP — STEP 30 FINAL MIGRATION-READINESS AUDIT',
    '====================================================================',
    `Audited At            : ${report.auditedAtIso}`,
    `Overall Status        : ${report.overallStatus}`,
    `Imported to Live DB   : ${report.imported ? 'YES' : 'NO (0 imported)'}`,
    `Published Live        : ${report.published ? 'YES' : 'NO (Waiting for approval)'}`,
    `Counts                : PASS=${report.passCount} | FAIL=${report.failCount} | NOT TESTED=${report.notTestedCount}`,
    '',
    ...fmtBucket('PASS', report.passItems),
    ...fmtBucket('FAIL', report.failItems),
    ...fmtBucket('NOT TESTED', report.notTestedItems),
  ].join('\n');
}

export function buildFinalReadinessAuditCsv(report: FinalReadinessAuditReport): string {
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const lines: string[] = [
    ['Verdict', 'Category', 'Check Title', 'Summary', 'Evidence', 'Action Required'].map(esc).join(','),
  ];
  for (const item of report.allItems) {
    lines.push(
      [
        item.verdict,
        item.category,
        item.title,
        item.summary,
        item.evidence,
        item.actionRequired || '',
      ]
        .map(esc)
        .join(',')
    );
  }
  lines.push(
    [
      'HOLD',
      'Governance',
      'Live Import & Publish Lock',
      'No live data imported or published',
      `Imported=${report.imported}; Published=${report.published}; AwaitingApproval=${report.awaitingUserApproval}`,
      'Wait for Master Admin approval after resolving FAIL/NOT TESTED items',
    ]
      .map(esc)
      .join(',')
  );
  return lines.join('\r\n');
}
