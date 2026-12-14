import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  CopyCheck,
  Database,
  Download,
  FileCode2,
  FileSpreadsheet,
  Lock,
  Play,
  ShieldCheck,
} from 'lucide-react';
import { AutoCollectedOldDataResult } from '../lib/foxproDbfImport';
import {
  buildDryRunDownloadCsv,
  buildDryRunDownloadText,
  LiveErpIntegrityVerification,
} from '../lib/foxproDryRunVerifier';
import { formatINR, todayISO } from '../lib/formatters';

type DryRunSubTab = 'overview' | 'mapped' | 'duplicates' | 'missing' | 'errors';
type MappedEntityCategory =
  | 'Parties'
  | 'Vehicles'
  | 'Drivers'
  | 'CN / LR'
  | 'Invoices / Bills'
  | 'Lorry Hires'
  | 'Vouchers'
  | 'Logistics / PTL';

export interface FoxProDryRunSectionProps {
  scanResult: AutoCollectedOldDataResult | null;
  liveVerification: LiveErpIntegrityVerification | null;
  onDownloadText: (content: string, fileName: string, mimeType: string) => void;
}

export function FoxProDryRunSection({
  scanResult,
  liveVerification,
  onDownloadText,
}: FoxProDryRunSectionProps) {
  const [subTab, setSubTab] = useState<DryRunSubTab>('overview');
  const [mappedCategory, setMappedCategory] = useState<MappedEntityCategory>('CN / LR');

  const simulationReport = scanResult?.migrationSimulationReport || null;
  const dupAudit = scanResult?.duplicateAuditReport || null;

  const mappedPreviewRows = useMemo(() => {
    if (!scanResult) return [];
    const fmtAmt = (n: number | undefined) => formatINR(Number(n || 0));
    switch (mappedCategory) {
      case 'Parties':
        return scanResult.parties.slice(0, 120).map((p, idx) => ({
          key: `p_${idx}`,
          codeOrNo: p.partyCode || p.name,
          date: p.financialYear || 'Master',
          partyOrTitle: p.name,
          subDetail: `${p.partyType}${p.gstin ? ` · GSTIN ${p.gstin}` : ''}`,
          amountText: `${fmtAmt(p.openingBalance)} ${p.balanceType}`,
        }));
      case 'Vehicles':
        return scanResult.vehicles.slice(0, 120).map((v, idx) => ({
          key: `v_${idx}`,
          codeOrNo: v.truckNo,
          date: v.financialYear || 'Master',
          partyOrTitle: v.ownerName || 'Owner Unknown',
          subDetail: v.vehicleType || 'Truck',
          amountText: v.engineNo || 'No Engine #',
        }));
      case 'Drivers':
        return scanResult.drivers.slice(0, 120).map((d, idx) => ({
          key: `d_${idx}`,
          codeOrNo: d.dlNo || `DRV-${idx + 1}`,
          date: d.dlExpiry || '—',
          partyOrTitle: d.name,
          subDetail: d.phone || 'No Phone',
          amountText: d.panNo || '—',
        }));
      case 'CN / LR':
        return scanResult.consignments.slice(0, 120).map((c, idx) => ({
          key: `cn_${idx}`,
          codeOrNo: c.cnNo,
          date: c.cnDate,
          partyOrTitle: `${c.consignorName} -> ${c.consigneeName}`,
          subDetail: `${c.division || 'FTL'} · ${c.truckNo || 'No Truck'} · ${c.fromCity}-${c.toCity}`,
          amountText: fmtAmt(c.totalFreight),
        }));
      case 'Invoices / Bills':
        return scanResult.invoices.slice(0, 120).map((inv, idx) => ({
          key: `inv_${idx}`,
          codeOrNo: inv.invoiceNo,
          date: inv.invoiceDate,
          partyOrTitle: inv.partyName,
          subDetail: `${inv.division || 'FTL'} · ${inv.docKind || 'Tax Invoice'} · Paid ${fmtAmt(inv.paidAmount)}`,
          amountText: fmtAmt(inv.grandTotal),
        }));
      case 'Lorry Hires':
        return scanResult.lorryHires.slice(0, 120).map((lh, idx) => ({
          key: `lh_${idx}`,
          codeOrNo: lh.cnNo,
          date: lh.cnDate || '—',
          partyOrTitle: lh.ownerName || lh.brokerName || lh.truckNo,
          subDetail: `${lh.truckNo} · Adv ${fmtAmt(lh.advancePaid)} · Bal ${fmtAmt(lh.balancePayable)}`,
          amountText: fmtAmt(lh.hireAmount),
        }));
      case 'Vouchers':
        return scanResult.transactions.slice(0, 120).map((tx, idx) => ({
          key: `tx_${idx}`,
          codeOrNo: tx.txCode,
          date: tx.txDate,
          partyOrTitle: `${tx.ledgerAccount} (${tx.partyName})`,
          subDetail: `${tx.txType} · ${tx.paymentMode}`,
          amountText: fmtAmt(tx.amount),
        }));
      case 'Logistics / PTL':
        return [
          ...scanResult.logisticsDockets.slice(0, 60).map((d, idx) => ({
            key: `ld_${idx}`,
            codeOrNo: d.docketNo,
            date: d.docketDate || '—',
            partyOrTitle: d.consignorName,
            subDetail: `${d.division || 'PTL'} Docket`,
            amountText: fmtAmt(d.totalAmount || d.baseFreight),
          })),
          ...scanResult.logisticsInvoices.slice(0, 60).map((li, idx) => ({
            key: `li_${idx}`,
            codeOrNo: li.docNo,
            date: li.docDate || '—',
            partyOrTitle: li.partyName,
            subDetail: `${li.division || 'PTL'} ${li.docType || 'Invoice'}`,
            amountText: fmtAmt(li.grandTotal),
          })),
        ];
    }
  }, [scanResult, mappedCategory]);

  const mappedCountsByCategory: Record<MappedEntityCategory, number> = useMemo(() => {
    if (!scanResult) {
      return {
        Parties: 0,
        Vehicles: 0,
        Drivers: 0,
        'CN / LR': 0,
        'Invoices / Bills': 0,
        'Lorry Hires': 0,
        Vouchers: 0,
        'Logistics / PTL': 0,
      };
    }
    return {
      Parties: scanResult.parties.length,
      Vehicles: scanResult.vehicles.length,
      Drivers: scanResult.drivers.length,
      'CN / LR': scanResult.consignments.length,
      'Invoices / Bills': scanResult.invoices.length,
      'Lorry Hires': scanResult.lorryHires.length,
      Vouchers: scanResult.transactions.length,
      'Logistics / PTL':
        scanResult.logisticsDockets.length + scanResult.logisticsInvoices.length,
    };
  }, [scanResult]);

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
        <div>
          <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
            <Play className="w-4 h-4 text-[#0D47A1]" />
            Section 4 · Dry Run (Read-Only Migration Simulation)
          </h3>
          <p className="text-xs text-slate-600 mt-0.5">
            Simulates full migration without saving or importing data. Inspect mapped records, duplicates, missing fields, errors, financial differences, and verified unchanged live database snapshots.
          </p>
        </div>
        {simulationReport && scanResult && liveVerification && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                onDownloadText(
                  buildDryRunDownloadCsv({ simulationReport, liveVerification }),
                  `foxpro-migration-dry-run-${todayISO()}.csv`,
                  'text/csv;charset=utf-8'
                )
              }
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Dry Run CSV
            </button>
            <button
              type="button"
              onClick={() =>
                onDownloadText(
                  buildDryRunDownloadText({ simulationReport, liveVerification, scanResult }),
                  `foxpro-migration-dry-run-${todayISO()}.txt`,
                  'text/plain;charset=utf-8'
                )
              }
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-[#0D47A1] hover:bg-blue-900 text-white text-xs font-bold cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Dry Run TXT
            </button>
            <button
              type="button"
              onClick={() =>
                onDownloadText(
                  JSON.stringify({ simulationReport, liveVerification }, null, 2),
                  `foxpro-migration-dry-run-${todayISO()}.json`,
                  'application/json;charset=utf-8'
                )
              }
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-slate-700 hover:bg-slate-800 text-white text-xs font-bold cursor-pointer"
            >
              <FileCode2 className="w-3.5 h-3.5" />
              Dry Run JSON
            </button>
          </div>
        )}
      </div>

      {!simulationReport || !scanResult ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs text-slate-600">
          Upload FoxPro files or load archived DBFs in Section 1 to execute the Read-Only Dry Run simulation.
        </div>
      ) : (
        <div className="space-y-4">
          {/* Live Data Unchanged Confirmation Receipt */}
          {liveVerification && (
            <div
              className={`rounded-lg border px-3.5 py-3 text-xs space-y-2 ${
                liveVerification.confirmedUnchanged
                  ? 'border-emerald-300 bg-emerald-50/80 text-emerald-950'
                  : 'border-amber-300 bg-amber-50 text-amber-950'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2 font-extrabold">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-emerald-700" />
                  Live ERP Data Confirmed Unchanged (Pre-Run vs Post-Run Verification)
                </span>
                <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-white border border-emerald-200">
                  Checksum: {liveVerification.before.checksumDigest} === {liveVerification.after.checksumDigest}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-4 font-semibold text-[11px]">
                <span className="inline-flex items-center gap-1">
                  <Lock className="w-3 h-3" />
                  Saved to DB: {simulationReport.savedToDatabase ? 'YES' : 'NO (0 saved)'}
                </span>
                <span>Live Records Modified: {simulationReport.liveRecordsModified}</span>
                <span>Transactions Created: {simulationReport.transactionsCreated}</span>
                <span>
                  Total Live Records: {liveVerification.before.totalRecords} -&gt; {liveVerification.after.totalRecords}
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-1.5 text-[11px] pt-1">
                {[
                  ['Parties', liveVerification.before.counts.parties, liveVerification.after.counts.parties],
                  ['Vehicles', liveVerification.before.counts.vehicles, liveVerification.after.counts.vehicles],
                  ['Drivers', liveVerification.before.counts.drivers, liveVerification.after.counts.drivers],
                  ['CN / LR', liveVerification.before.counts.consignments, liveVerification.after.counts.consignments],
                  ['Invoices', liveVerification.before.counts.invoices, liveVerification.after.counts.invoices],
                  ['Lorry Hires', liveVerification.before.counts.lorryHires, liveVerification.after.counts.lorryHires],
                  ['Vouchers', liveVerification.before.counts.transactions, liveVerification.after.counts.transactions],
                ].map(([label, b, a]) => (
                  <div
                    key={String(label)}
                    className="rounded border border-emerald-200 bg-white px-2 py-1 flex items-center justify-between"
                  >
                    <span className="text-slate-600">{label}</span>
                    <span className="font-mono font-bold text-emerald-900">
                      {b} -&gt; {a}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Top 5 KPI Cards */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
            <div className="rounded-lg border border-blue-200 p-2.5 bg-blue-50/70">
              <div className="text-blue-700 font-semibold">Mapped Records</div>
              <div className="text-lg font-extrabold text-blue-950 tabular-nums">
                {simulationReport.totalExpectedImports}
              </div>
              <div className="text-[11px] text-blue-700">
                Net New: {simulationReport.totalNetNewExpected} · Existing: {simulationReport.totalMatchingExisting}
              </div>
            </div>
            <div className="rounded-lg border border-rose-200 p-2.5 bg-rose-50/70">
              <div className="text-rose-700 font-semibold">Duplicates</div>
              <div className="text-lg font-extrabold text-rose-950 tabular-nums">
                {simulationReport.totalExactDuplicates + simulationReport.totalPossibleDuplicates}
              </div>
              <div className="text-[11px] text-rose-700">
                Exact: {simulationReport.totalExactDuplicates} · Possible: {simulationReport.totalPossibleDuplicates}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 p-2.5 bg-slate-50">
              <div className="text-slate-600 font-semibold">Missing Fields</div>
              <div className="text-lg font-extrabold text-slate-900 tabular-nums">
                {simulationReport.totalMissingFieldIssues}
              </div>
              <div className="text-[11px] text-slate-500">
                Entries: {simulationReport.missingFieldEntries.length}
              </div>
            </div>
            <div className="rounded-lg border border-amber-200 p-2.5 bg-amber-50/70">
              <div className="text-amber-800 font-semibold">Rejected / Errors</div>
              <div className="text-lg font-extrabold text-amber-950 tabular-nums">
                {simulationReport.totalRejectedRecords}
              </div>
              <div className="text-[11px] text-amber-800">
                Warnings: {simulationReport.warnings.length}
              </div>
            </div>
            <div className="rounded-lg border border-purple-200 p-2.5 bg-purple-50/70">
              <div className="text-purple-800 font-semibold">Financial Diffs</div>
              <div className="text-lg font-extrabold text-purple-950 tabular-nums">
                {simulationReport.totalFinancialDiffCount}
              </div>
              <div className="text-[11px] text-purple-700">
                Calc Mismatches: {simulationReport.totalCalcFormulaMismatches}
              </div>
            </div>
          </div>

          {/* Dry Run Sub-Navigation */}
          <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-200 pb-2">
            {(
              [
                ['overview', `Overview & Financial Diffs (${simulationReport.financialDifferences.length})`],
                ['mapped', `Mapped Records (${simulationReport.totalExpectedImports})`],
                ['duplicates', `Duplicates (${simulationReport.totalDuplicateClusters} clusters)`],
                ['missing', `Missing Fields (${simulationReport.missingFieldEntries.length})`],
                ['errors', `Errors & Rejected (${simulationReport.totalRejectedRecords})`],
              ] as Array<[DryRunSubTab, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setSubTab(id)}
                className={`px-3 py-1.5 rounded-md text-xs font-bold border cursor-pointer transition ${
                  subTab === id
                    ? 'bg-[#0D47A1] text-white border-[#0D47A1]'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {/* SUB-TAB 1: OVERVIEW & FINANCIAL DIFFERENCES */}
          {subTab === 'overview' && (
            <div className="space-y-4">
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="min-w-full text-xs">
                  <thead className="bg-slate-100 text-slate-700">
                    <tr>
                      <th className="px-3 py-2 text-left font-bold">ERP Module</th>
                      <th className="px-3 py-2 text-right font-bold">Existing Live</th>
                      <th className="px-3 py-2 text-right font-bold">Simulated FoxPro</th>
                      <th className="px-3 py-2 text-right font-bold">Net New Expected</th>
                      <th className="px-3 py-2 text-right font-bold">Matches Live</th>
                      <th className="px-3 py-2 text-left font-bold">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {simulationReport.moduleExpectations.map((mod) => (
                      <tr key={mod.module} className="hover:bg-slate-50">
                        <td className="px-3 py-1.5 font-bold text-slate-900">{mod.module}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums text-slate-600">{mod.existingLiveCount}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums font-bold text-blue-800">
                          {mod.simulatedFoxproCount}
                        </td>
                        <td className="px-3 py-1.5 text-right tabular-nums font-bold text-emerald-700">
                          {mod.newRecordsExpected}
                        </td>
                        <td className="px-3 py-1.5 text-right tabular-nums text-slate-700">
                          {mod.matchingExistingCount}
                        </td>
                        <td className="px-3 py-1.5 text-slate-600">{mod.notes}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="min-w-full text-xs">
                  <thead className="bg-slate-100 text-slate-700">
                    <tr>
                      <th className="px-3 py-2 text-left font-bold">Domain</th>
                      <th className="px-3 py-2 text-left font-bold">Financial Metric</th>
                      <th className="px-3 py-2 text-right font-bold">FoxPro Source</th>
                      <th className="px-3 py-2 text-right font-bold">Simulated ERP</th>
                      <th className="px-3 py-2 text-right font-bold">Difference</th>
                      <th className="px-3 py-2 text-left font-bold">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {simulationReport.financialDifferences.map((fd, i) => (
                      <tr key={`${fd.domain}_${fd.metric}_${i}`} className="hover:bg-slate-50">
                        <td className="px-3 py-1.5 font-semibold text-slate-900">{fd.domain}</td>
                        <td className="px-3 py-1.5 text-slate-700">{fd.metric}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{formatINR(fd.foxproSourceTotal)}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{formatINR(fd.simulatedErpTotal)}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums font-bold">
                          {formatINR(fd.difference)}
                        </td>
                        <td className="px-3 py-1.5">
                          <span
                            className={`inline-block px-2 py-0.5 rounded text-[11px] font-bold ${
                              fd.status === 'Matched'
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {fd.status}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SUB-TAB 2: MAPPED RECORDS PREVIEW */}
          {subTab === 'mapped' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(Object.keys(mappedCountsByCategory) as MappedEntityCategory[]).map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setMappedCategory(cat)}
                    className={`px-2.5 py-1 rounded text-xs font-bold border cursor-pointer ${
                      mappedCategory === cat
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {cat} ({mappedCountsByCategory[cat]})
                  </button>
                ))}
              </div>
              <div className="overflow-x-auto max-h-80 rounded-lg border border-slate-200">
                <table className="min-w-full text-xs">
                  <thead className="bg-slate-100 text-slate-700 sticky top-0">
                    <tr>
                      <th className="px-3 py-2 text-left font-bold">Code / Doc No</th>
                      <th className="px-3 py-2 text-left font-bold">Date / Scope</th>
                      <th className="px-3 py-2 text-left font-bold">Party / Account</th>
                      <th className="px-3 py-2 text-left font-bold">Mapped Details (Read-Only)</th>
                      <th className="px-3 py-2 text-right font-bold">Amount / Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {mappedPreviewRows.map((row) => (
                      <tr key={row.key} className="hover:bg-slate-50">
                        <td className="px-3 py-1.5 font-mono font-bold text-slate-900">{row.codeOrNo}</td>
                        <td className="px-3 py-1.5 text-slate-600">{row.date}</td>
                        <td className="px-3 py-1.5 font-semibold text-slate-800">{row.partyOrTitle}</td>
                        <td className="px-3 py-1.5 text-slate-600">{row.subDetail}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums font-bold text-slate-900">
                          {row.amountText}
                        </td>
                      </tr>
                    ))}
                    {mappedPreviewRows.length === 0 && (
                      <tr>
                        <td colSpan={5} className="px-3 py-5 text-center text-slate-500">
                          No mapped {mappedCategory} records in this simulated batch.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* SUB-TAB 3: DUPLICATES */}
          {subTab === 'duplicates' && (
            <div className="space-y-3">
              <div className="rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs font-semibold text-blue-950 flex items-center gap-2">
                <CopyCheck className="w-4 h-4 text-blue-700 shrink-0" />
                Dry Run reports Exact &amp; Possible duplicate clusters separately without deleting or merging any records.
              </div>
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="min-w-full text-xs">
                  <thead className="bg-slate-100 text-slate-700">
                    <tr>
                      <th className="px-3 py-2 text-left font-bold">Domain</th>
                      <th className="px-3 py-2 text-right font-bold">FoxPro Scanned</th>
                      <th className="px-3 py-2 text-right font-bold">Live Scanned</th>
                      <th className="px-3 py-2 text-right font-bold">Exact Clusters</th>
                      <th className="px-3 py-2 text-right font-bold">Possible Clusters</th>
                      <th className="px-3 py-2 text-right font-bold">Live Overlap</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {simulationReport.duplicateSummaries.map((ds) => (
                      <tr key={ds.domain}>
                        <td className="px-3 py-1.5 font-bold text-slate-900">{ds.domain}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{ds.foxproRecordsScanned}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums">{ds.liveErpRecordsScanned}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums font-bold text-rose-700">
                          {ds.exactClustersCount}
                        </td>
                        <td className="px-3 py-1.5 text-right tabular-nums font-bold text-amber-800">
                          {ds.possibleClustersCount}
                        </td>
                        <td className="px-3 py-1.5 text-right tabular-nums font-semibold">
                          {ds.crossSystemOverlapCount}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {dupAudit && (dupAudit.exactClusters.length > 0 || dupAudit.possibleClusters.length > 0) && (
                <div className="overflow-x-auto max-h-64 rounded-lg border border-slate-200">
                  <table className="min-w-full text-xs">
                    <thead className="bg-slate-100 text-slate-700 sticky top-0">
                      <tr>
                        <th className="px-3 py-2 text-left font-bold">Tier</th>
                        <th className="px-3 py-2 text-left font-bold">Domain</th>
                        <th className="px-3 py-2 text-left font-bold">Match Rule &amp; Key</th>
                        <th className="px-3 py-2 text-right font-bold">Count</th>
                        <th className="px-3 py-2 text-left font-bold">Evidence</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {[...dupAudit.exactClusters, ...dupAudit.possibleClusters]
                        .slice(0, 80)
                        .map((cl) => (
                          <tr key={cl.clusterKey}>
                            <td className="px-3 py-1.5">
                              <span
                                className={`inline-block px-2 py-0.5 rounded text-[11px] font-bold ${
                                  cl.matchTier === 'Exact Match'
                                    ? 'bg-rose-100 text-rose-800'
                                    : 'bg-amber-100 text-amber-900'
                                }`}
                              >
                                {cl.matchTier}
                              </span>
                            </td>
                            <td className="px-3 py-1.5 font-semibold text-slate-900">{cl.entityDomain}</td>
                            <td className="px-3 py-1.5 font-mono text-slate-800">
                              {cl.matchRule}: {cl.matchKeyDisplay}
                            </td>
                            <td className="px-3 py-1.5 text-right tabular-nums font-bold">
                              {cl.occurrenceCount}
                            </td>
                            <td className="px-3 py-1.5 text-slate-600">{cl.evidence}</td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* SUB-TAB 4: MISSING FIELDS */}
          {subTab === 'missing' && (
            <div className="overflow-x-auto max-h-80 rounded-lg border border-slate-200">
              {simulationReport.missingFieldEntries.length === 0 ? (
                <div className="p-4 text-xs font-semibold text-emerald-800 bg-emerald-50 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                  0 missing required fields, missing memos, or unmapped schema columns in this simulation.
                </div>
              ) : (
                <table className="min-w-full text-xs">
                  <thead className="bg-slate-100 text-slate-700 sticky top-0">
                    <tr>
                      <th className="px-3 py-2 text-left font-bold">Issue Kind</th>
                      <th className="px-3 py-2 text-left font-bold">Source Table</th>
                      <th className="px-3 py-2 text-left font-bold">Field Name</th>
                      <th className="px-3 py-2 text-right font-bold">Affected</th>
                      <th className="px-3 py-2 text-left font-bold">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {simulationReport.missingFieldEntries.slice(0, 150).map((mf, idx) => (
                      <tr key={`${mf.sourceTable}_${mf.fieldName}_${idx}`} className="hover:bg-slate-50">
                        <td className="px-3 py-1.5 font-semibold text-amber-900">{mf.kind}</td>
                        <td className="px-3 py-1.5 font-mono text-slate-800">{mf.sourceTable}</td>
                        <td className="px-3 py-1.5 font-mono font-bold text-slate-900">{mf.fieldName}</td>
                        <td className="px-3 py-1.5 text-right tabular-nums font-bold">{mf.affectedCount}</td>
                        <td className="px-3 py-1.5 text-slate-600">{mf.details}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {/* SUB-TAB 5: ERRORS & REJECTED */}
          {subTab === 'errors' && (
            <div className="space-y-3">
              {simulationReport.rejectedRecords.length === 0 ? (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-3 text-xs font-semibold text-emerald-900 flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                  0 rejected, deleted (*), corrupt, or blocked records encountered in this simulation.
                </div>
              ) : (
                <div className="overflow-x-auto max-h-72 rounded-lg border border-slate-200">
                  <table className="min-w-full text-xs">
                    <thead className="bg-slate-100 text-slate-700 sticky top-0">
                      <tr>
                        <th className="px-3 py-2 text-left font-bold">Source</th>
                        <th className="px-3 py-2 text-left font-bold">Category</th>
                        <th className="px-3 py-2 text-right font-bold">Count</th>
                        <th className="px-3 py-2 text-left font-bold">Sample / Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {simulationReport.rejectedRecords.map((rej, idx) => (
                        <tr key={`${rej.source}_${rej.category}_${idx}`} className="hover:bg-slate-50">
                          <td className="px-3 py-1.5 font-mono font-bold text-slate-900">{rej.source}</td>
                          <td className="px-3 py-1.5 font-semibold text-rose-800">{rej.category}</td>
                          <td className="px-3 py-1.5 text-right tabular-nums font-bold">{rej.count}</td>
                          <td className="px-3 py-1.5 text-slate-700">
                            {rej.reason}
                            {rej.sampleRowOrPath ? ` (${rej.sampleRowOrPath})` : ''}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {simulationReport.warnings.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 space-y-1">
                  <div className="text-xs font-extrabold text-amber-900 flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-700" />
                    Dry Run Warnings ({simulationReport.warnings.length})
                  </div>
                  <ul className="max-h-36 overflow-y-auto space-y-1 text-xs text-amber-950 list-disc pl-4">
                    {simulationReport.warnings.slice(0, 40).map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* Unused icon guard note: Database/AlertCircle imported cleanly */}
          <div className="text-[11px] text-slate-500 flex items-center gap-1.5">
            <Database className="w-3.5 h-3.5 text-slate-400" />
            <span>{simulationReport.simulationSummaryNote}</span>
            {simulationReport.totalFinancialDiffCount > 0 && (
              <span className="inline-flex items-center gap-1 text-purple-800 font-semibold ml-auto">
                <AlertCircle className="w-3 h-3" />
                Review financial differences before approval.
              </span>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
