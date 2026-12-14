import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Calculator,
  CheckCircle2,
  Download,
  Lock,
  Search,
} from 'lucide-react';
import {
  AutoCollectedOldDataResult,
  CalculationAuditCategory,
  CalculationMismatchSeverity,
} from '../lib/foxproDbfImport';
import {
  buildCalculationMismatchReportCsv,
  buildCalculationMismatchReportModel,
  buildCalculationMismatchReportText,
} from '../lib/foxproCalculationMismatch';
import { formatINR, todayISO } from '../lib/formatters';
import {
  ConsignmentNote,
  Invoice,
  LorryHire,
  Party,
  TransactionRecord,
} from '../types/erp';

export interface FoxProCalculationAuditSectionProps {
  scanResult: AutoCollectedOldDataResult;
  liveErp: {
    parties: Party[];
    consignments: ConsignmentNote[];
    invoices: Invoice[];
    lorryHires: LorryHire[];
    transactions: TransactionRecord[];
  };
  onDownloadText: (content: string, fileName: string, mimeType: string) => void;
}

export function FoxProCalculationAuditSection({
  scanResult,
  liveErp,
  onDownloadText,
}: FoxProCalculationAuditSectionProps) {
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | CalculationAuditCategory>('ALL');
  const [severityFilter, setSeverityFilter] = useState<'ALL' | CalculationMismatchSeverity>('ALL');
  const [search, setSearch] = useState('');
  const [showFormulaSpecs, setShowFormulaSpecs] = useState(false);

  const report = useMemo(
    () =>
      buildCalculationMismatchReportModel({
        scanResult,
        liveErp,
      }),
    [scanResult, liveErp]
  );

  const filteredMismatches = useMemo(() => {
    const q = search.trim().toLowerCase();
    return report.mismatches.filter((m) => {
      if (categoryFilter !== 'ALL' && m.category !== categoryFilter) return false;
      if (severityFilter !== 'ALL' && m.severity !== severityFilter) return false;
      if (!q) return true;
      return (
        m.docNo.toLowerCase().includes(q) ||
        m.partyOrLedger.toLowerCase().includes(q) ||
        m.mismatchKind.toLowerCase().includes(q) ||
        m.sourceTable.toLowerCase().includes(q) ||
        m.evidence.toLowerCase().includes(q)
      );
    });
  }, [report.mismatches, categoryFilter, severityFilter, search]);

  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50/50 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
        <div>
          <h4 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
            <Calculator className="w-4 h-4 text-[#0D47A1]" />
            FoxPro vs ERP Calculation Comparison &amp; Mismatch Report
          </h4>
          <p className="text-xs text-slate-600 mt-0.5">
            Audits Totals, Balances, Debit, Credit, GST, TDS, Freight, Advance, and Outstanding amounts against existing ERP formulas and records without changing anything.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowFormulaSpecs((v) => !v)}
            className="rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-800 px-2.5 py-1.5 text-xs font-bold cursor-pointer"
          >
            {showFormulaSpecs
              ? 'Hide Formula Specs'
              : `Formula Specs (${report.formulaComparisons.length})`}
          </button>
          <button
            type="button"
            onClick={() =>
              onDownloadText(
                buildCalculationMismatchReportCsv(report),
                `foxpro-calculation-mismatch-${todayISO()}.csv`,
                'text/csv;charset=utf-8'
              )
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 px-2.5 py-1.5 text-xs font-bold cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Mismatch CSV
          </button>
          <button
            type="button"
            onClick={() =>
              onDownloadText(
                buildCalculationMismatchReportText(report),
                `foxpro-calculation-mismatch-${todayISO()}.txt`,
                'text/plain;charset=utf-8'
              )
            }
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 px-2.5 py-1.5 text-xs font-bold cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Mismatch TXT
          </button>
          <button
            type="button"
            onClick={() =>
              onDownloadText(
                JSON.stringify(report, null, 2),
                `foxpro-calculation-mismatch-${todayISO()}.json`,
                'application/json;charset=utf-8'
              )
            }
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0D47A1] hover:bg-blue-900 text-white px-2.5 py-1.5 text-xs font-bold cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Mismatch JSON
          </button>
        </div>
      </div>

      {/* Zero-Mutation Guarantee Strip */}
      <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-3 font-semibold">
          <span className="inline-flex items-center gap-1">
            <Lock className="w-3.5 h-3.5 text-emerald-700" />
            Formulas Modified: {report.formulasModified} (Preserved)
          </span>
          <span>Records Modified: {report.recordsModified}</span>
          <span>Saved to DB: {report.savedToDatabase ? 'YES' : 'NO'}</span>
        </div>
        <div className="text-[11px] font-semibold text-emerald-800">
          Checked {report.totalSourceRecordsChecked} FoxPro + {report.totalLiveErpRecordsChecked} Live ERP records
        </div>
      </div>

      {/* 9-Metric Comparison Table */}
      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
        <table className="min-w-full text-xs">
          <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
            <tr>
              <th className="px-3 py-2 text-left font-bold">Audit Metric</th>
              <th className="px-3 py-2 text-right font-bold">Checked</th>
              <th className="px-3 py-2 text-right font-bold">FoxPro Source</th>
              <th className="px-3 py-2 text-right font-bold">ERP Formula</th>
              <th className="px-3 py-2 text-right font-bold">Variance</th>
              <th className="px-3 py-2 text-right font-bold">Mismatches</th>
              <th className="px-3 py-2 text-left font-bold">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {report.metricBreakdown.map((mb) => (
              <tr key={mb.metric} className="hover:bg-slate-50">
                <td className="px-3 py-2">
                  <div className="font-bold text-slate-900">{mb.metric}</div>
                  <div className="text-[11px] text-slate-500">{mb.domainLabel}</div>
                </td>
                <td className="px-3 py-2 text-right tabular-nums text-slate-700">
                  {mb.recordsChecked}
                </td>
                <td className="px-3 py-2 text-right tabular-nums font-semibold text-slate-900">
                  {formatINR(mb.foxproTotal)}
                </td>
                <td className="px-3 py-2 text-right tabular-nums font-semibold text-blue-900">
                  {formatINR(mb.erpTotal)}
                </td>
                <td
                  className={`px-3 py-2 text-right tabular-nums font-bold ${
                    Math.abs(mb.variance) > 1 ? 'text-rose-700' : 'text-emerald-700'
                  }`}
                >
                  {formatINR(mb.variance)}
                </td>
                <td className="px-3 py-2 text-right tabular-nums font-bold">
                  {mb.mismatchCount}
                </td>
                <td className="px-3 py-2">
                  {mb.status === 'MATCHED' ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[11px] font-bold">
                      <CheckCircle2 className="w-3 h-3" />
                      MATCHED
                    </span>
                  ) : mb.status === 'MISMATCH_FOUND' ? (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-rose-100 text-rose-800 text-[11px] font-bold">
                      <AlertTriangle className="w-3 h-3" />
                      MISMATCH
                    </span>
                  ) : (
                    <span className="inline-block px-2 py-0.5 rounded bg-slate-100 text-slate-600 text-[11px] font-bold">
                      NO RECORDS
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Collapsible Formula Comparison Reference */}
      {showFormulaSpecs && (
        <div className="rounded-lg border border-blue-200 bg-white overflow-hidden">
          <div className="bg-blue-50 px-3 py-2 text-xs font-extrabold text-blue-950">
            Side-by-Side Formula Verification Specs (Zero ERP Formula Changes)
          </div>
          <div className="overflow-x-auto">
            <table className="min-w-full text-xs">
              <thead className="bg-slate-50 text-slate-700 border-b border-slate-200">
                <tr>
                  <th className="px-3 py-1.5 text-left font-bold">Category</th>
                  <th className="px-3 py-1.5 text-left font-bold">Existing ERP Formula</th>
                  <th className="px-3 py-1.5 text-left font-bold">FoxPro Source Formula</th>
                  <th className="px-3 py-1.5 text-left font-bold">Compatibility Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {report.formulaComparisons.map((fc) => (
                  <tr key={fc.category} className="hover:bg-slate-50">
                    <td className="px-3 py-2 align-top font-bold text-slate-900">
                      <div>{fc.category}</div>
                      <div className="text-[11px] font-normal text-slate-500">{fc.erpFormulaLocation}</div>
                    </td>
                    <td className="px-3 py-2 align-top font-mono text-[11px] text-blue-900 max-w-xs">
                      {fc.erpFormulaText}
                    </td>
                    <td className="px-3 py-2 align-top font-mono text-[11px] text-slate-800 max-w-xs">
                      {fc.foxproFormulaText}
                    </td>
                    <td className="px-3 py-2 align-top text-slate-600 max-w-xs">
                      {fc.compatibilityNote}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Mismatch Evidence Filter & Table */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
            <AlertCircle className="w-4 h-4 text-rose-700" />
            Calculation Mismatch Evidence ({report.totalMismatchesFound} total · {report.totalCriticalMismatches} critical, {report.totalWarningMismatches} warning)
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter doc no, party, or evidence..."
                className="w-full pl-8 pr-2.5 py-1 rounded-md border border-slate-300 bg-white text-xs"
              />
            </div>
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as 'ALL' | CalculationAuditCategory)}
              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-semibold"
            >
              <option value="ALL">All Categories</option>
              <option value="Freight">Freight</option>
              <option value="GST">GST</option>
              <option value="TDS">TDS</option>
              <option value="Advances">Advances</option>
              <option value="Payments">Payments</option>
              <option value="Balances">Balances / Outstanding</option>
              <option value="Debit-Credit">Debit-Credit</option>
              <option value="Totals">Totals</option>
            </select>
            <select
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value as 'ALL' | CalculationMismatchSeverity)}
              className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-semibold"
            >
              <option value="ALL">All Severities</option>
              <option value="critical">Critical</option>
              <option value="warning">Warning</option>
            </select>
          </div>
        </div>

        {filteredMismatches.length === 0 ? (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-3 text-xs font-semibold text-emerald-900 flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            {report.totalMismatchesFound === 0
              ? '0 calculation mismatches found across Totals, Balances, Debit, Credit, GST, TDS, Freight, Advance, and Outstanding amounts.'
              : 'No calculation mismatches match the selected filter criteria.'}
          </div>
        ) : (
          <div className="overflow-x-auto max-h-80 rounded-lg border border-slate-200 bg-white">
            <table className="min-w-full text-xs">
              <thead className="bg-slate-100 text-slate-700 sticky top-0 border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2 text-left font-bold">Severity</th>
                  <th className="px-3 py-2 text-left font-bold">Category &amp; Issue</th>
                  <th className="px-3 py-2 text-left font-bold">Source &amp; Doc</th>
                  <th className="px-3 py-2 text-right font-bold">FoxPro</th>
                  <th className="px-3 py-2 text-right font-bold">ERP</th>
                  <th className="px-3 py-2 text-right font-bold">Variance</th>
                  <th className="px-3 py-2 text-left font-bold">Evidence</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredMismatches.map((mm, idx) => (
                  <tr key={`${mm.category}_${mm.docNo}_${idx}`} className="hover:bg-slate-50">
                    <td className="px-3 py-1.5 align-top">
                      <span
                        className={`inline-block px-2 py-0.5 rounded text-[11px] font-bold uppercase ${
                          mm.severity === 'critical'
                            ? 'bg-rose-100 text-rose-800'
                            : 'bg-amber-100 text-amber-900'
                        }`}
                      >
                        {mm.severity}
                      </span>
                    </td>
                    <td className="px-3 py-1.5 align-top">
                      <div className="font-bold text-slate-900">{mm.category}</div>
                      <div className="text-[11px] text-slate-600">{mm.mismatchKind}</div>
                    </td>
                    <td className="px-3 py-1.5 align-top">
                      <div className="font-mono font-bold text-slate-900">{mm.docNo}</div>
                      <div className="text-[11px] text-slate-500">
                        {mm.sourceTable} {mm.dbfRowNo > 0 ? `#${mm.dbfRowNo}` : ''}
                      </div>
                      <div className="text-[11px] text-slate-600">{mm.partyOrLedger}</div>
                    </td>
                    <td className="px-3 py-1.5 align-top text-right tabular-nums">
                      <div className="font-semibold text-slate-900">{formatINR(mm.foxproValue)}</div>
                      <div className="text-[11px] text-slate-500 max-w-[160px] truncate" title={mm.foxproFormulaOrSource}>
                        {mm.foxproFormulaOrSource}
                      </div>
                    </td>
                    <td className="px-3 py-1.5 align-top text-right tabular-nums">
                      <div className="font-semibold text-blue-900">{formatINR(mm.erpValue)}</div>
                      <div className="text-[11px] text-slate-500 max-w-[160px] truncate" title={mm.erpFormulaOrTarget}>
                        {mm.erpFormulaOrTarget}
                      </div>
                    </td>
                    <td className="px-3 py-1.5 align-top text-right tabular-nums font-bold text-rose-700">
                      {formatINR(mm.variance)}
                    </td>
                    <td className="px-3 py-1.5 align-top text-slate-700 max-w-xs">
                      {mm.evidence}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
