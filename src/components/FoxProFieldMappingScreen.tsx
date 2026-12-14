import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  Download,
  Flag,
  GitCompareArrows,
  Lock,
  MessageSquare,
  Search,
  ShieldAlert,
} from 'lucide-react';
import {
  CompleteFieldMappingReport,
  ErpTargetModule,
  FieldMappingStatus,
} from '../lib/foxproDbfImport';
import {
  buildFieldMappingScreenCsv,
  buildFieldMappingScreenModel,
  buildFieldMappingScreenText,
  EXISTING_ERP_FIELD_CATALOG,
  FieldMappingScreenModel,
  FieldMappingScreenRow,
} from '../lib/foxproFieldMapping';
import { FoxProFileScanReport } from '../lib/foxproFileScanner';
import { todayISO } from '../lib/formatters';

export interface FoxProFieldMappingScreenProps {
  fieldMappingReport?: CompleteFieldMappingReport | null;
  fileScanReport?: FoxProFileScanReport | null;
  extraManualFlags: Record<string, boolean>;
  reviewerNotes: Record<string, string>;
  onToggleExtraManualFlag: (rowKey: string) => void;
  onUpdateReviewerNote: (rowKey: string, note: string) => void;
  onDownloadText: (content: string, fileName: string, mimeType: string) => void;
}

export function FoxProFieldMappingScreen({
  fieldMappingReport,
  fileScanReport,
  extraManualFlags,
  reviewerNotes,
  onToggleExtraManualFlag,
  onUpdateReviewerNote,
  onDownloadText,
}: FoxProFieldMappingScreenProps) {
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | FieldMappingStatus>('ALL');
  const [tableFilter, setTableFilter] = useState('ALL');
  const [moduleFilter, setModuleFilter] = useState<'ALL' | ErpTargetModule>('ALL');
  const [manualReviewOnly, setManualReviewOnly] = useState(false);
  const [showErpCatalog, setShowErpCatalog] = useState(false);
  const [catalogModuleFilter, setCatalogModuleFilter] = useState<string>('ALL');
  const [editingNoteKey, setEditingNoteKey] = useState<string | null>(null);

  const model: FieldMappingScreenModel = useMemo(
    () =>
      buildFieldMappingScreenModel({
        fieldMappingReport,
        fileScanReport,
        extraManualFlags,
        reviewerNotes,
      }),
    [fieldMappingReport, fileScanReport, extraManualFlags, reviewerNotes]
  );

  const filteredRows: FieldMappingScreenRow[] = useMemo(() => {
    const q = search.trim().toLowerCase();
    return model.rows.filter((row) => {
      if (statusFilter !== 'ALL' && row.mappingStatus !== statusFilter) return false;
      if (tableFilter !== 'ALL' && row.sourceTable !== tableFilter) return false;
      if (moduleFilter !== 'ALL' && row.destinationModule !== moduleFilter) return false;
      if (manualReviewOnly && !row.markedForManualReview) return false;
      if (!q) return true;
      return (
        row.sourceTable.toLowerCase().includes(q) ||
        row.sourceField.toLowerCase().includes(q) ||
        row.destinationModule.toLowerCase().includes(q) ||
        row.destinationField.toLowerCase().includes(q) ||
        row.foxproDataType.toLowerCase().includes(q) ||
        row.erpDataType.toLowerCase().includes(q) ||
        row.manualReviewReason.toLowerCase().includes(q)
      );
    });
  }, [model.rows, search, statusFilter, tableFilter, moduleFilter, manualReviewOnly]);

  const filteredErpCatalog = useMemo(() => {
    if (catalogModuleFilter === 'ALL') return EXISTING_ERP_FIELD_CATALOG;
    return EXISTING_ERP_FIELD_CATALOG.filter((c) => c.module === catalogModuleFilter);
  }, [catalogModuleFilter]);

  const distinctCatalogModules = useMemo(
    () => Array.from(new Set(EXISTING_ERP_FIELD_CATALOG.map((c) => c.module))),
    []
  );

  const hasData = model.totalFields > 0;

  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
        <div>
          <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
            <GitCompareArrows className="w-4 h-4 text-[#0D47A1]" />
            Section 3 · FoxPro-to-ERP Field Mapping Screen (Manual Review &amp; Type Audit)
          </h3>
          <p className="text-xs text-slate-600 mt-0.5">
            Side-by-side column mapping between FoxPro source fields and existing ERP fields. Uncertain columns are automatically marked for manual review—never guessed or imported.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setShowErpCatalog((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold cursor-pointer ${
              showErpCatalog
                ? 'border-[#0D47A1] bg-blue-50 text-[#0D47A1]'
                : 'border-slate-300 bg-white hover:bg-slate-50 text-slate-800'
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            {showErpCatalog ? 'Hide Existing ERP Fields' : 'Browse Existing ERP Fields'}
          </button>

          {hasData && (
            <>
              <button
                type="button"
                onClick={() =>
                  onDownloadText(
                    buildFieldMappingScreenCsv(model),
                    `foxpro-field-mapping-${todayISO()}.csv`,
                    'text/csv;charset=utf-8'
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 px-2.5 py-1.5 text-xs font-bold cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Mapping CSV
              </button>
              <button
                type="button"
                onClick={() =>
                  onDownloadText(
                    buildFieldMappingScreenText(model),
                    `foxpro-field-mapping-${todayISO()}.txt`,
                    'text/plain;charset=utf-8'
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 px-2.5 py-1.5 text-xs font-bold cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Mapping TXT
              </button>
              <button
                type="button"
                onClick={() =>
                  onDownloadText(
                    JSON.stringify(model, null, 2),
                    `foxpro-field-mapping-${todayISO()}.json`,
                    'application/json;charset=utf-8'
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0D47A1] hover:bg-blue-900 text-white px-2.5 py-1.5 text-xs font-bold cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Mapping JSON
              </button>
            </>
          )}
        </div>
      </div>

      {/* Collapsible Existing ERP Destination Field Reference Catalog */}
      {showErpCatalog && (
        <div className="rounded-lg border border-blue-200 bg-blue-50/40 p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-extrabold text-blue-950">
                Existing ERP Target Fields Reference ({filteredErpCatalog.length} documented fields)
              </h4>
              <p className="text-[11px] text-blue-800">
                Use this read-only schema reference to inspect valid ERP destinations when verifying Uncertain FoxPro fields.
              </p>
            </div>
            <select
              value={catalogModuleFilter}
              onChange={(e) => setCatalogModuleFilter(e.target.value)}
              className="rounded-md border border-blue-200 bg-white px-2.5 py-1 text-xs font-bold text-slate-800"
            >
              <option value="ALL">All ERP Modules ({EXISTING_ERP_FIELD_CATALOG.length})</option>
              {distinctCatalogModules.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </div>
          <div className="overflow-x-auto max-h-56 overflow-y-auto rounded border border-blue-200 bg-white">
            <table className="min-w-full text-xs">
              <thead className="bg-blue-50 text-blue-950 sticky top-0 border-b border-blue-200">
                <tr>
                  <th className="px-2.5 py-1.5 text-left font-bold">ERP Module</th>
                  <th className="px-2.5 py-1.5 text-left font-bold">Existing ERP Field</th>
                  <th className="px-2.5 py-1.5 text-left font-bold">ERP Data Type</th>
                  <th className="px-2.5 py-1.5 text-left font-bold">Purpose</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredErpCatalog.map((item) => (
                  <tr key={`${item.module}_${item.field}`} className="hover:bg-slate-50">
                    <td className="px-2.5 py-1 font-semibold text-slate-800">{item.module}</td>
                    <td className="px-2.5 py-1 font-mono text-blue-900 font-bold">{item.field}</td>
                    <td className="px-2.5 py-1 font-mono text-[11px] text-slate-600">{item.dataType}</td>
                    <td className="px-2.5 py-1 text-slate-700">{item.description}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {!hasData ? (
        <div className="rounded-lg border border-dashed border-slate-300 bg-slate-50 p-6 text-center text-xs text-slate-600">
          Upload FoxPro folders / DBF files or load archived DBFs in Section 1 to populate the FoxPro-to-ERP Field Mapping screen.
        </div>
      ) : (
        <div className="space-y-4">
          {/* Strict Read-Only Guarantee Bar */}
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs text-emerald-950 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3 font-semibold">
              <span className="inline-flex items-center gap-1">
                <Lock className="w-3.5 h-3.5 text-emerald-700" />
                Data Modified: {model.dataModified ? 'YES' : 'NO'}
              </span>
              <span>Guessed Mappings: {model.guessedValuesCount}</span>
              <span>Records Imported: {model.recordsImported}</span>
              <span>Saved to DB: {model.savedToDatabase ? 'YES' : 'NO'}</span>
            </div>
            <div className="text-[11px] font-semibold text-emerald-800">
              Uncertain fields require human sign-off before migration
            </div>
          </div>

          {/* Summary KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
            <div className="rounded-lg border border-slate-200 p-2.5 bg-slate-50">
              <div className="text-slate-500">Tables Covered</div>
              <div className="text-lg font-extrabold text-slate-900 tabular-nums">
                {model.totalTables}
              </div>
            </div>
            <div className="rounded-lg border border-slate-200 p-2.5 bg-slate-50">
              <div className="text-slate-500">Source Fields</div>
              <div className="text-lg font-extrabold text-slate-900 tabular-nums">
                {model.totalFields}
              </div>
            </div>
            <div className="rounded-lg border border-emerald-200 p-2.5 bg-emerald-50/70">
              <div className="text-emerald-700 font-semibold">Matched</div>
              <div className="text-lg font-extrabold text-emerald-900 tabular-nums">
                {model.matchedCount}
              </div>
            </div>
            <div className="rounded-lg border border-amber-200 p-2.5 bg-amber-50/80">
              <div className="text-amber-800 font-semibold">Uncertain</div>
              <div className="text-lg font-extrabold text-amber-950 tabular-nums">
                {model.uncertainCount}
              </div>
            </div>
            <div className="rounded-lg border border-rose-200 p-2.5 bg-rose-50/70">
              <div className="text-rose-700 font-semibold">Unmatched</div>
              <div className="text-lg font-extrabold text-rose-950 tabular-nums">
                {model.unmatchedCount}
              </div>
            </div>
            <div
              className={`rounded-lg border p-2.5 ${
                model.manualReviewCount > 0
                  ? 'border-amber-300 bg-amber-100/70'
                  : 'border-emerald-200 bg-emerald-50/70'
              }`}
            >
              <div
                className={`font-semibold ${
                  model.manualReviewCount > 0 ? 'text-amber-900' : 'text-emerald-800'
                }`}
              >
                Marked Manual Review
              </div>
              <div
                className={`text-lg font-extrabold tabular-nums ${
                  model.manualReviewCount > 0 ? 'text-amber-950' : 'text-emerald-950'
                }`}
              >
                {model.manualReviewCount}
              </div>
            </div>
          </div>

          {/* Callout banner whenever Uncertain / Manual Review fields exist */}
          {model.manualReviewCount > 0 ? (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <strong>{model.manualReviewCount} field(s) marked for manual review</strong> ({model.uncertainCount} automatically flagged as Uncertain). Review source types and sample DBF values against existing ERP fields—no guesses or auto-imports are performed.
                </div>
              </div>
              <button
                type="button"
                onClick={() => setManualReviewOnly((v) => !v)}
                className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-bold cursor-pointer border ${
                  manualReviewOnly
                    ? 'bg-amber-700 text-white border-amber-800'
                    : 'bg-white text-amber-900 border-amber-300 hover:bg-amber-100'
                }`}
              >
                <Flag className="w-3.5 h-3.5" />
                {manualReviewOnly
                  ? `Showing Review Queue (${model.manualReviewCount})`
                  : `Filter Manual Review Only (${model.manualReviewCount})`}
              </button>
            </div>
          ) : (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs font-semibold text-emerald-900 flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
              0 uncertain columns detected; you can still flag any specific row below for extra manual review.
            </div>
          )}

          {/* Search & Filter Toolbar */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search source field, destination field, table, data type, or review note..."
                className="w-full pl-8 pr-3 py-1.5 rounded-md border border-slate-300 text-xs"
              />
            </div>

            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'ALL' | FieldMappingStatus)}
              className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-semibold"
            >
              <option value="ALL">All Statuses ({model.totalFields})</option>
              <option value="Matched">Matched ({model.matchedCount})</option>
              <option value="Uncertain">Uncertain ({model.uncertainCount})</option>
              <option value="Unmatched">Unmatched ({model.unmatchedCount})</option>
            </select>

            <select
              value={moduleFilter}
              onChange={(e) => setModuleFilter(e.target.value as 'ALL' | ErpTargetModule)}
              className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-semibold"
            >
              <option value="ALL">All ERP Modules</option>
              {model.distinctModules.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>

            <select
              value={tableFilter}
              onChange={(e) => setTableFilter(e.target.value)}
              className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-semibold max-w-[220px]"
            >
              <option value="ALL">All Tables ({model.distinctTables.length})</option>
              {model.distinctTables.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>

          {/* Main Field Mapping Table */}
          <div className="overflow-x-auto max-h-[520px] rounded-lg border border-slate-200">
            <table className="min-w-full text-xs">
              <thead className="bg-slate-100 text-slate-700 sticky top-0 z-10 border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2 text-left font-bold">Source Table</th>
                  <th className="px-3 py-2 text-left font-bold">Source Field &amp; Samples</th>
                  <th className="px-3 py-2 text-left font-bold">Data Type (FoxPro -&gt; ERP)</th>
                  <th className="px-3 py-2 text-left font-bold">Destination Field (ERP)</th>
                  <th className="px-3 py-2 text-left font-bold">Mapping Status</th>
                  <th className="px-3 py-2 text-left font-bold">Manual Review</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredRows.slice(0, 350).map((row) => {
                  const isUncertainOrTableReview =
                    row.mappingStatus === 'Uncertain' ||
                    (row.markedForManualReview && !row.userFlaggedForReview);
                  const isEditingNote = editingNoteKey === row.rowKey;

                  return (
                    <tr
                      key={row.rowKey}
                      className={
                        row.markedForManualReview
                          ? 'bg-amber-50/40 hover:bg-amber-50/80'
                          : 'hover:bg-slate-50'
                      }
                    >
                      <td className="px-3 py-2 align-top">
                        <div className="font-mono font-semibold text-slate-900">{row.sourceTable}</div>
                        <div className="text-[11px] text-slate-500">Folder: {row.folderPath}</div>
                      </td>

                      <td className="px-3 py-2 align-top">
                        <div className="font-mono font-bold text-slate-950">{row.sourceField}</div>
                        <div className="text-[11px] text-slate-500">
                          Populated: {row.nonEmptyRows}/{row.totalRows} rows
                        </div>
                        {row.sampleValues.length > 0 && (
                          <div className="text-[11px] text-slate-600 mt-0.5 truncate max-w-[200px]" title={row.sampleValues.join(' | ')}>
                            Samples: {row.sampleValues.join(' · ')}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-2 align-top">
                        <div className="font-mono text-slate-800">{row.foxproDataType}</div>
                        <div className="text-[11px] text-blue-800 font-semibold">
                          ERP: {row.erpDataType}
                        </div>
                      </td>

                      <td className="px-3 py-2 align-top">
                        <div className="font-bold text-slate-800">{row.destinationModule}</div>
                        <div className="font-mono text-slate-700 break-all">{row.destinationField}</div>
                      </td>

                      <td className="px-3 py-2 align-top">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold ${
                            row.mappingStatus === 'Matched'
                              ? 'bg-emerald-100 text-emerald-800'
                              : row.mappingStatus === 'Uncertain'
                              ? 'bg-amber-100 text-amber-900 border border-amber-300'
                              : 'bg-rose-100 text-rose-800'
                          }`}
                        >
                          {row.mappingStatus === 'Uncertain' && (
                            <AlertTriangle className="w-3 h-3" />
                          )}
                          {row.mappingStatus}
                        </span>
                        {row.manualReviewReason && (
                          <div className="text-[11px] text-slate-600 mt-1 max-w-[240px]">
                            {row.manualReviewReason}
                          </div>
                        )}
                      </td>

                      <td className="px-3 py-2 align-top space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {isUncertainOrTableReview ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-200/80 text-amber-950 text-[11px] font-extrabold">
                              <Flag className="w-3 h-3" />
                              MANUAL REVIEW REQUIRED
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onToggleExtraManualFlag(row.rowKey)}
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold border cursor-pointer ${
                                row.userFlaggedForReview
                                  ? 'bg-amber-600 text-white border-amber-700'
                                  : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                              }`}
                            >
                              <Flag className="w-3 h-3" />
                              {row.userFlaggedForReview ? 'Flagged for Review' : 'Flag Review'}
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() =>
                              setEditingNoteKey(isEditingNote ? null : row.rowKey)
                            }
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-[11px] font-semibold cursor-pointer"
                          >
                            <MessageSquare className="w-3 h-3" />
                            {row.reviewerNote ? 'Edit Note' : 'Note'}
                          </button>
                        </div>

                        {row.reviewerNote && !isEditingNote && (
                          <div className="text-[11px] text-blue-900 bg-blue-50 border border-blue-200 rounded px-2 py-1 max-w-[220px]">
                            {row.reviewerNote}
                          </div>
                        )}

                        {isEditingNote && (
                          <div className="flex items-center gap-1 mt-1">
                            <input
                              type="text"
                              value={row.reviewerNote}
                              onChange={(e) => onUpdateReviewerNote(row.rowKey, e.target.value)}
                              placeholder="Local review note (not saved to DB)..."
                              className="w-44 rounded border border-slate-300 px-2 py-1 text-[11px] bg-white"
                            />
                            <button
                              type="button"
                              onClick={() => setEditingNoteKey(null)}
                              className="px-2 py-1 rounded bg-slate-800 text-white text-[11px] font-bold cursor-pointer"
                            >
                              Done
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {filteredRows.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-3 py-5 text-center text-slate-500">
                      No fields match the current filters.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {filteredRows.length > 350 && (
            <p className="text-[11px] text-slate-500">
              Showing first 350 of {filteredRows.length} matching columns. Use the table, status, or manual-review filter to inspect specific fields.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
