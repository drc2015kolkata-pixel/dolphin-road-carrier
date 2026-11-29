import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Building2,
  CheckCircle2,
  CloudUpload,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  FolderArchive,
  HardDriveDownload,
  RefreshCw,
  Search,
  Truck,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import {
  CompanySettings,
  ConsignmentNote,
  Declaration194C,
  Driver,
  Invoice,
  LorryHire,
  Party,
  Quotation,
  TransactionRecord,
  Vehicle,
} from '../types/erp';
import {
  formatDateDDMMYYYY,
  formatINR,
  formatReadablePdfName,
  getFyShortCode,
  matchesMasterFinancialYear,
  matchesSelectedFinancialYear,
  normalizeFyLabel,
} from '../lib/formatters';
import {
  filterStrictBrokers,
  filterStrictDrivers,
  filterStrictTruckOwners,
  normalizePartyMatchKey,
} from '../lib/partySeparation';
import {
  flushAppsScriptSyncQueue,
  getIndestructibleSyncStats,
  IndestructibleSyncStats,
  saveAllFilesToLocalDrive,
  scrubTaxInvoiceRecordForExport,
} from '../lib/indestructibleStorage';
import { GeneratedPdfResult, generateInvoicePDF, generateLR3CopyPDF } from '../lib/pdfEngine';

type SeparateFolderId =
  | 'LR_File'
  | 'Tax_Invoice_Bill_File'
  | 'Master_Data'
  | 'Driver_File'
  | 'Owner_File'
  | 'Broker_File'
  | 'Vehicles_File'
  | 'Quotation_File'
  | 'Declaration_File'
  | 'Ledger_Folder';

interface SeparateFilesVaultSectionProps {
  activeFy: string;
  company: CompanySettings;
  parties: Party[];
  vehicles: Vehicle[];
  drivers: Driver[];
  consignments: ConsignmentNote[];
  invoices: Invoice[];
  quotations: Quotation[];
  lorryHires: LorryHire[];
  transactions: TransactionRecord[];
  declarations: Declaration194C[];
  onPreviewPdf?: (result: GeneratedPdfResult) => void;
}

export const SeparateFilesVaultSection: React.FC<SeparateFilesVaultSectionProps> = ({
  activeFy,
  company,
  parties,
  vehicles,
  drivers,
  consignments,
  invoices,
  quotations,
  lorryHires,
  transactions,
  declarations,
  onPreviewPdf,
}) => {
  const [selectedFolder, setSelectedFolder] = useState<SeparateFolderId>('LR_File');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedLrCnNo, setSelectedLrCnNo] = useState<string>('');
  const [includePdfsInExport, setIncludePdfsInExport] = useState(true);
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState('');
  const [statusMessage, setStatusMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [syncStats, setSyncStats] = useState<IndestructibleSyncStats>({
    journalCount: 0,
    pendingAppsScriptCount: 0,
    lastSyncedAtIso: null,
  });
  const [isSyncingQueue, setIsSyncingQueue] = useState(false);

  const normalizedFy = useMemo(() => normalizeFyLabel(activeFy), [activeFy]);
  const fyShort = useMemo(() => getFyShortCode(normalizedFy), [normalizedFy]);

  const refreshSyncStats = useCallback(async () => {
    const next = await getIndestructibleSyncStats();
    setSyncStats(next);
  }, []);

  useEffect(() => {
    void refreshSyncStats();
    const onUpdated = () => {
      void refreshSyncStats();
    };
    window.addEventListener('drc-indestructible-sync-updated', onUpdated);
    return () => window.removeEventListener('drc-indestructible-sync-updated', onUpdated);
  }, [refreshSyncStats]);

  // FY-scoped Separate Data Sets
  const fyParties = useMemo(
    () => parties.filter((p) => matchesMasterFinancialYear(p.financialYear, normalizedFy)),
    [parties, normalizedFy]
  );

  const fyDrivers = useMemo(
    () =>
      filterStrictDrivers(
        drivers.filter((d) => matchesMasterFinancialYear(d.financialYear, normalizedFy)),
        fyParties
      ),
    [drivers, fyParties, normalizedFy]
  );

  const fyOwners = useMemo(() => filterStrictTruckOwners(fyParties), [fyParties]);
  const fyBrokers = useMemo(() => filterStrictBrokers(fyParties), [fyParties]);

  const fyVehicles = useMemo(
    () => vehicles.filter((v) => matchesMasterFinancialYear(v.financialYear, normalizedFy)),
    [vehicles, normalizedFy]
  );

  const fyConsignments = useMemo(
    () =>
      consignments
        .filter((cn) => matchesSelectedFinancialYear(cn.financialYear, cn.cnDate, normalizedFy))
        .sort((a, b) => String(b.cnDate || '').localeCompare(String(a.cnDate || ''))),
    [consignments, normalizedFy]
  );

  // Strictly scrubbed Tax Invoices (ZERO Broker Name, ZERO Lorry Hire Freight)
  const fyCleanInvoices = useMemo(
    () =>
      invoices
        .filter((inv) => matchesSelectedFinancialYear(inv.financialYear, inv.invoiceDate, normalizedFy))
        .map((inv) => ({
          raw: inv,
          clean: scrubTaxInvoiceRecordForExport(inv),
        }))
        .sort((a, b) => String(b.raw.invoiceDate || '').localeCompare(String(a.raw.invoiceDate || ''))),
    [invoices, normalizedFy]
  );

  const fyQuotations = useMemo(
    () =>
      quotations
        .filter((q) => matchesSelectedFinancialYear(undefined, q.quotationDate, normalizedFy))
        .sort((a, b) => String(b.quotationDate || '').localeCompare(String(a.quotationDate || ''))),
    [quotations, normalizedFy]
  );

  const fyDeclarations = useMemo(
    () =>
      declarations
        .filter((d) => matchesSelectedFinancialYear(d.financialYear, d.declarationDate, normalizedFy))
        .sort((a, b) => String(b.declarationDate || '').localeCompare(String(a.declarationDate || ''))),
    [declarations, normalizedFy]
  );

  const fyTransactions = useMemo(
    () =>
      transactions
        .filter((t) => matchesSelectedFinancialYear(t.financialYear, t.txDate, normalizedFy))
        .sort((a, b) => String(b.txDate || '').localeCompare(String(a.txDate || ''))),
    [transactions, normalizedFy]
  );

  const fyLorryHires = useMemo(
    () =>
      lorryHires.filter((lh) =>
        matchesSelectedFinancialYear(lh.financialYear, lh.cnDate, normalizedFy)
      ),
    [lorryHires, normalizedFy]
  );

  const hireByCnNo = useMemo(() => {
    const map = new Map<string, LorryHire>();
    for (const lh of fyLorryHires) {
      const k = String(lh.cnNo || '').trim().toUpperCase();
      if (k) map.set(k, lh);
    }
    return map;
  }, [fyLorryHires]);

  const computeLrSummary = useCallback(
    (cn: ConsignmentNote) => {
      const hire = hireByCnNo.get(String(cn.cnNo || '').trim().toUpperCase());
      const lorryHireFreight = Number(hire?.hireAmount ?? 0) || 0;
      const installmentPaid = (hire?.payInstallments || []).reduce(
        (sum, row) => sum + (Number(row.amount) || 0),
        0
      );
      const totalPaid =
        (Number(hire?.advancePaid || 0) || 0) +
        (Number(hire?.extraAdvanceAmt || 0) || 0) +
        (Number(hire?.balancePaidAmt || 0) || 0) +
        installmentPaid;
      const partyNameKey = normalizePartyMatchKey(
        cn.billingPartyName || cn.consignorName || cn.consigneeName || ''
      );
      const matchingReceipts = fyTransactions.filter(
        (t) =>
          t.txType === 'Income' &&
          normalizePartyMatchKey(t.partyName) === partyNameKey &&
          (!t.referenceNo || String(t.referenceNo).toUpperCase().includes(String(cn.cnNo || '').toUpperCase()))
      );
      const totalReceived =
        matchingReceipts.reduce((s, t) => s + (Number(t.amount) || 0), 0) ||
        Number(cn.paidAmount || 0) ||
        0;
      const brokerName = String(hire?.brokerName || cn.brokerName || 'Direct / Own').trim() || 'Direct / Own';
      const vehicleNo = String(cn.truckNo || hire?.truckNo || '-').trim();
      const partyFreight = Number(cn.totalFreight || 0) || 0;
      const netHireBalance = Math.max(0, lorryHireFreight - totalPaid);
      return {
        vehicleNo,
        lorryHireFreight,
        brokerName,
        totalReceived,
        totalPaid,
        netHireBalance,
        partyFreight,
      };
    },
    [hireByCnNo, fyTransactions]
  );

  const selectedLrCn = useMemo(() => {
    if (!selectedLrCnNo) return null;
    const upper = selectedLrCnNo.trim().toUpperCase();
    return fyConsignments.find((c) => String(c.cnNo || '').trim().toUpperCase() === upper) || null;
  }, [fyConsignments, selectedLrCnNo]);

  const folderTabs = useMemo(
    () => [
      { id: 'LR_File' as const, label: 'LR_File', count: fyConsignments.length, icon: FileText, searchHint: 'Search by LR Number, Party Name, or Vehicle No...' },
      { id: 'Tax_Invoice_Bill_File' as const, label: 'Tax_Invoice_Bill_File', count: fyCleanInvoices.length, icon: FileSpreadsheet, searchHint: 'Search by Bill Number or Party Name...' },
      { id: 'Master_Data' as const, label: 'Master_Data', count: fyParties.length, icon: Building2, searchHint: 'Search Master Parties / GSTIN / City...' },
      { id: 'Driver_File' as const, label: 'Driver_File', count: fyDrivers.length, icon: UserCheck, searchHint: 'Search by Driver Name, Mobile, or DL No...' },
      { id: 'Owner_File' as const, label: 'Owner_File', count: fyOwners.length, icon: Users, searchHint: 'Search by Owner Name, Mobile, or PAN...' },
      { id: 'Broker_File' as const, label: 'Broker_File', count: fyBrokers.length, icon: Users, searchHint: 'Search by Broker Name, Mobile, or PAN...' },
      { id: 'Vehicles_File' as const, label: 'Vehicles_File', count: fyVehicles.length, icon: Truck, searchHint: 'Search by Vehicle Number or Owner...' },
      { id: 'Quotation_File' as const, label: 'Quotation_File', count: fyQuotations.length, icon: FileCheck2, searchHint: 'Search by Quotation No or Party Name...' },
      { id: 'Declaration_File' as const, label: 'Declaration_File', count: fyDeclarations.length, icon: FileCheck2, searchHint: 'Search 194C Declarations by Party Name...' },
      { id: 'Ledger_Folder' as const, label: 'Ledger_Folder', count: fyTransactions.length, icon: BookOpen, searchHint: 'Search Ledger Vouchers by Party, Ref No, or Narration...' },
    ],
    [
      fyConsignments.length,
      fyCleanInvoices.length,
      fyParties.length,
      fyDrivers.length,
      fyOwners.length,
      fyBrokers.length,
      fyVehicles.length,
      fyQuotations.length,
      fyDeclarations.length,
      fyTransactions.length,
    ]
  );

  const activeFolderMeta = useMemo(
    () => folderTabs.find((f) => f.id === selectedFolder) || folderTabs[0],
    [folderTabs, selectedFolder]
  );

  const q = searchQuery.trim().toLowerCase();

  const filteredLrs = useMemo(() => {
    if (!q) return fyConsignments.slice(0, 60);
    return fyConsignments
      .filter((cn) =>
        [cn.cnNo, cn.billingPartyName, cn.consignorName, cn.consigneeName, cn.truckNo]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      )
      .slice(0, 80);
  }, [fyConsignments, q]);

  const filteredInvoices = useMemo(() => {
    if (!q) return fyCleanInvoices.slice(0, 60);
    return fyCleanInvoices
      .filter(({ raw }) =>
        [raw.invoiceNo, raw.partyName, raw.partyGstin]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      )
      .slice(0, 80);
  }, [fyCleanInvoices, q]);

  const filteredParties = useMemo(() => {
    if (!q) return fyParties.slice(0, 80);
    return fyParties
      .filter((p) =>
        [p.name, p.partyType, p.gstin, p.city, p.phone]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      )
      .slice(0, 100);
  }, [fyParties, q]);

  const filteredDrivers = useMemo(() => {
    if (!q) return fyDrivers.slice(0, 80);
    return fyDrivers
      .filter((d) =>
        [d.name, d.phone, d.dlNo, d.aadhaarNo]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      )
      .slice(0, 100);
  }, [fyDrivers, q]);

  const filteredOwners = useMemo(() => {
    if (!q) return fyOwners.slice(0, 80);
    return fyOwners
      .filter((o) =>
        [o.name, o.phone, o.pan, o.city]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      )
      .slice(0, 100);
  }, [fyOwners, q]);

  const filteredBrokers = useMemo(() => {
    if (!q) return fyBrokers.slice(0, 80);
    return fyBrokers
      .filter((b) =>
        [b.name, b.phone, b.pan, b.city]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      )
      .slice(0, 100);
  }, [fyBrokers, q]);

  const filteredVehicles = useMemo(() => {
    if (!q) return fyVehicles.slice(0, 80);
    return fyVehicles
      .filter((v) =>
        [v.truckNo, v.ownerName, v.vehicleType, v.vehicleMake]
          .filter(Boolean)
          .some((x) => String(x).toLowerCase().includes(q))
      )
      .slice(0, 100);
  }, [fyVehicles, q]);

  const filteredQuotes = useMemo(() => {
    if (!q) return fyQuotations.slice(0, 60);
    return fyQuotations
      .filter((row) =>
        [row.quotationNo, row.partyName, row.entryPoint, row.destination]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      )
      .slice(0, 80);
  }, [fyQuotations, q]);

  const filteredDecls = useMemo(() => {
    if (!q) return fyDeclarations.slice(0, 60);
    return fyDeclarations
      .filter((row) =>
        [row.partyName, row.partyGstin, row.financialYear]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      )
      .slice(0, 80);
  }, [fyDeclarations, q]);

  const filteredTxns = useMemo(() => {
    if (!q) return fyTransactions.slice(0, 80);
    return fyTransactions
      .filter((t) =>
        [t.partyName, t.txCode, t.referenceNo, t.narration, t.txType]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      )
      .slice(0, 100);
  }, [fyTransactions, q]);

  const handleSaveAllToLocalDrive = async () => {
    setIsExporting(true);
    setStatusMessage(null);
    setExportProgress(`Preparing FY ${fyShort} folders...`);
    try {
      const result = await saveAllFilesToLocalDrive(
        {
          activeFy: normalizedFy,
          company,
          parties,
          vehicles,
          drivers,
          consignments,
          invoices,
          quotations,
          lorryHires,
          transactions,
          declarations,
          includeAllLrAndBillPdfs: includePdfsInExport,
        },
        (msg) => setExportProgress(msg)
      );
      setStatusMessage({
        type: 'ok',
        text:
          result.mode === 'directory-picker'
            ? `Saved ${result.filesWritten} files (${result.pdfCount} PDFs) directly into folder ${result.rootFolderName} across 10 separate subfolders!`
            : `Downloaded ${result.rootFolderName}.zip containing ${result.filesWritten} files (${result.pdfCount} PDFs) organized into 10 separate FY ${fyShort} subfolders (extract straight into D:\\).`,
      });
    } catch (err) {
      setStatusMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to export files to local folder.',
      });
    } finally {
      setIsExporting(false);
      setExportProgress('');
    }
  };

  const handleManualQueueSync = async () => {
    setIsSyncingQueue(true);
    try {
      const count = await flushAppsScriptSyncQueue();
      await refreshSyncStats();
      setStatusMessage({
        type: 'ok',
        text:
          count > 0
            ? `Synced ${count} pending offline update(s) to Google Apps Script cloud backup.`
            : 'All pending IndexedDB changes are already synced with Google Apps Script.',
      });
    } catch {
      setStatusMessage({ type: 'err', text: 'Apps Script sync deferred — will retry automatically online.' });
    } finally {
      setIsSyncingQueue(false);
    }
  };

  const handlePreviewLr = async (cn: ConsignmentNote) => {
    setSelectedLrCnNo(cn.cnNo);
    const pdf = await generateLR3CopyPDF(cn, company, 'l', undefined, true);
    if (onPreviewPdf) {
      onPreviewPdf(pdf);
    }
  };

  const handlePreviewInvoice = async (inv: Invoice) => {
    const pdf = await generateInvoicePDF(inv, company, true, 'p', inv.copyCount || 1);
    if (onPreviewPdf) {
      onPreviewPdf(pdf);
    }
  };

  return (
    <div className="bg-white rounded-xl border border-indigo-200 shadow-sm p-5 space-y-4">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-indigo-50 text-indigo-800 border border-indigo-200 text-xs font-bold">
              <FolderArchive className="w-3.5 h-3.5" />
              FY {fyShort} Separate Files &amp; D: Drive Vault
            </span>
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs font-semibold">
              <CheckCircle2 className="w-3.5 h-3.5" />
              IndexedDB Journal: {syncStats.journalCount} entries
            </span>
            <button
              type="button"
              onClick={handleManualQueueSync}
              disabled={isSyncingQueue}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 text-xs font-semibold transition-colors"
            >
              <CloudUpload className="w-3.5 h-3.5" />
              {isSyncingQueue
                ? 'Syncing...'
                : syncStats.pendingAppsScriptCount > 0
                  ? `Cloud Queue: ${syncStats.pendingAppsScriptCount} Pending (Sync Now)`
                  : 'Apps Script Auto-Sync Active'}
            </button>
          </div>
          <p className="text-xs text-slate-600 mt-1.5">
            Strict FY-wise separate folders: <code className="font-mono text-slate-800">LR_File</code> (<span className="font-semibold">Party Name - LR Number.pdf</span>) &amp;{' '}
            <code className="font-mono text-slate-800">Tax_Invoice_Bill_File</code> (<span className="font-semibold">Party Name - Bill Number.pdf</span> — strictly Party Freight only, zero Broker/Lorry Hire leakage).
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5 shrink-0">
          <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includePdfsInExport}
              onChange={(e) => setIncludePdfsInExport(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            Include A4 LR &amp; Bill PDFs
          </label>
          <button
            type="button"
            onClick={handleSaveAllToLocalDrive}
            disabled={isExporting}
            className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-700 hover:bg-indigo-800 disabled:opacity-60 text-white text-xs font-bold shadow-sm transition-colors"
          >
            {isExporting ? <RefreshCw className="w-4 h-4 animate-spin" /> : <HardDriveDownload className="w-4 h-4" />}
            {isExporting ? exportProgress || 'Exporting...' : 'Save All Files to D: Drive / Folder'}
          </button>
        </div>
      </div>

      {statusMessage && (
        <div
          className={`flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-lg text-xs font-semibold border ${
            statusMessage.type === 'ok'
              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
              : 'bg-rose-50 text-rose-800 border-rose-200'
          }`}
        >
          <span>{statusMessage.text}</span>
          <button type="button" onClick={() => setStatusMessage(null)} className="p-0.5 hover:opacity-70">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 10 Separate Files Folder Switcher */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        {folderTabs.map((tab) => {
          const Icon = tab.icon;
          const active = tab.id === selectedFolder;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setSelectedFolder(tab.id);
                setSearchQuery('');
              }}
              className={`flex items-center justify-between gap-1.5 px-3 py-2 rounded-lg border text-left text-xs font-semibold transition-all ${
                active
                  ? 'bg-indigo-700 text-white border-indigo-700 shadow-sm'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200'
              }`}
            >
              <span className="flex items-center gap-1.5 truncate">
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{tab.label}</span>
              </span>
              <span
                className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                  active ? 'bg-indigo-900 text-indigo-100' : 'bg-white text-slate-600 border border-slate-200'
                }`}
              >
                {tab.count}
              </span>
            </button>
          );
        })}
      </div>

      {/* Search Input */}
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder={activeFolderMeta.searchHint}
          className="w-full pl-9 pr-9 py-2 rounded-lg border border-slate-300 text-xs font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* LR Single-Sheet Summary Breakdown Panel when an LR row is clicked */}
      {selectedFolder === 'LR_File' && selectedLrCn && (() => {
        const sum = computeLrSummary(selectedLrCn);
        const strictName = `${formatReadablePdfName(selectedLrCn.billingPartyName || selectedLrCn.consignorName || selectedLrCn.consigneeName || 'Party', selectedLrCn.cnNo, 'Party', 'LR')}.pdf`;
        return (
          <div className="rounded-lg border-2 border-indigo-300 bg-indigo-50/70 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-xs font-bold text-indigo-900">
                  LR Single-Sheet Summary Breakdown — CN {selectedLrCn.cnNo} ({formatDateDDMMYYYY(selectedLrCn.cnDate)})
                </div>
                <div className="text-[11px] text-indigo-700 font-mono">{strictName}</div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => handlePreviewLr(selectedLrCn)}
                  className="px-3 py-1.5 rounded bg-indigo-700 hover:bg-indigo-800 text-white text-xs font-bold"
                >
                  Open Full A4 LR Preview
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedLrCnNo('')}
                  className="p-1 rounded hover:bg-indigo-200 text-indigo-800"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
              <div className="bg-white rounded border border-indigo-100 p-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-500">Vehicle No</div>
                <div className="font-bold text-slate-900 mt-0.5">{sum.vehicleNo}</div>
              </div>
              <div className="bg-white rounded border border-indigo-100 p-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-500">Total Lorry Hire Freight</div>
                <div className="font-bold text-slate-900 mt-0.5">₹ {formatINR(sum.lorryHireFreight)}</div>
              </div>
              <div className="bg-white rounded border border-indigo-100 p-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-500">Broker Name</div>
                <div className="font-bold text-slate-900 mt-0.5 truncate" title={sum.brokerName}>{sum.brokerName}</div>
              </div>
              <div className="bg-white rounded border border-indigo-100 p-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-500">Total Received</div>
                <div className="font-bold text-emerald-700 mt-0.5">₹ {formatINR(sum.totalReceived)}</div>
              </div>
              <div className="bg-white rounded border border-indigo-100 p-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-500">Total Paid</div>
                <div className="font-bold text-amber-700 mt-0.5">₹ {formatINR(sum.totalPaid)}</div>
              </div>
              <div className="bg-white rounded border border-indigo-100 p-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-500">Net Balance</div>
                <div className="font-bold text-rose-700 mt-0.5">₹ {formatINR(sum.netHireBalance)}</div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Folder Content Table */}
      <div className="border border-slate-200 rounded-lg overflow-x-auto max-h-96">
        {selectedFolder === 'LR_File' && (
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-100 text-slate-700 sticky top-0">
              <tr>
                <th className="px-3 py-2 font-bold">Strict PDF Filename</th>
                <th className="px-3 py-2 font-bold">Date</th>
                <th className="px-3 py-2 font-bold">Vehicle No</th>
                <th className="px-3 py-2 font-bold">Broker</th>
                <th className="px-3 py-2 font-bold text-right">Lorry Hire (₹)</th>
                <th className="px-3 py-2 font-bold text-right">Net Balance (₹)</th>
                <th className="px-3 py-2 font-bold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredLrs.map((cn) => {
                const sum = computeLrSummary(cn);
                const strictFile = `${formatReadablePdfName(cn.billingPartyName || cn.consignorName || cn.consigneeName || 'Party', cn.cnNo, 'Party', 'LR')}.pdf`;
                return (
                  <tr
                    key={cn.id}
                    onClick={() => setSelectedLrCnNo(cn.cnNo)}
                    className={`cursor-pointer hover:bg-indigo-50/50 ${
                      selectedLrCnNo === cn.cnNo ? 'bg-indigo-50' : ''
                    }`}
                  >
                    <td className="px-3 py-2 font-semibold text-slate-900">{strictFile}</td>
                    <td className="px-3 py-2 text-slate-600">{formatDateDDMMYYYY(cn.cnDate)}</td>
                    <td className="px-3 py-2 font-mono text-slate-800">{sum.vehicleNo}</td>
                    <td className="px-3 py-2 text-slate-700">{sum.brokerName}</td>
                    <td className="px-3 py-2 text-right font-semibold">₹ {formatINR(sum.lorryHireFreight)}</td>
                    <td className="px-3 py-2 text-right font-semibold text-rose-700">₹ {formatINR(sum.netHireBalance)}</td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handlePreviewLr(cn);
                        }}
                        className="px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold"
                      >
                        Summary &amp; PDF
                      </button>
                    </td>
                  </tr>
                );
              })}
              {filteredLrs.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-slate-500">No LR records found in {normalizedFy}.</td>
                </tr>
              )}
            </tbody>
          </table>
        )}

        {selectedFolder === 'Tax_Invoice_Bill_File' && (
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-100 text-slate-700 sticky top-0">
              <tr>
                <th className="px-3 py-2 font-bold">Strict PDF Filename (Party Freight Only)</th>
                <th className="px-3 py-2 font-bold">Bill Date</th>
                <th className="px-3 py-2 font-bold">Party GSTIN</th>
                <th className="px-3 py-2 font-bold text-right">Party Freight (₹)</th>
                <th className="px-3 py-2 font-bold text-right">Grand Total (₹)</th>
                <th className="px-3 py-2 font-bold text-right">PDF</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredInvoices.map(({ raw, clean }) => {
                const strictFile = `${formatReadablePdfName(String(clean.partyName || 'Party'), String(clean.invoiceNo || 'Bill'), 'Party', 'Bill')}.pdf`;
                return (
                  <tr key={raw.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-semibold text-slate-900">{strictFile}</td>
                    <td className="px-3 py-2 text-slate-600">{formatDateDDMMYYYY(String(clean.invoiceDate || ''))}</td>
                    <td className="px-3 py-2 font-mono text-slate-700">{String(clean.partyGstin || '-')}</td>
                    <td className="px-3 py-2 text-right font-semibold">₹ {formatINR(Number(clean.freightCharges || 0))}</td>
                    <td className="px-3 py-2 text-right font-bold text-indigo-800">₹ {formatINR(Number(clean.grandTotal || 0))}</td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => void handlePreviewInvoice(raw)}
                        className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold"
                      >
                        Open Bill PDF
                      </button>
                    </td>
                  </tr>
                );
              })}
              {filteredInvoices.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-6 text-center text-slate-500">No Tax Invoices found in {normalizedFy}.</td>
                </tr>
              )}
            </tbody>
          </table>
        )}

        {selectedFolder === 'Master_Data' && (
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-100 text-slate-700 sticky top-0">
              <tr>
                <th className="px-3 py-2 font-bold">Name</th>
                <th className="px-3 py-2 font-bold">Role</th>
                <th className="px-3 py-2 font-bold">GSTIN / PAN</th>
                <th className="px-3 py-2 font-bold">City / PIN</th>
                <th className="px-3 py-2 font-bold">Mobile</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredParties.map((p) => (
                <tr key={p.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-semibold text-slate-900">{p.name}</td>
                  <td className="px-3 py-2">{p.partyType}</td>
                  <td className="px-3 py-2 font-mono">{p.gstin || p.pan || '-'}</td>
                  <td className="px-3 py-2">{[p.city, p.pinCode].filter(Boolean).join(' - ') || '-'}</td>
                  <td className="px-3 py-2">{p.phone || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {selectedFolder === 'Driver_File' && (
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-100 text-slate-700 sticky top-0">
              <tr>
                <th className="px-3 py-2 font-bold">Driver Name</th>
                <th className="px-3 py-2 font-bold">DL No.</th>
                <th className="px-3 py-2 font-bold">DL Expiry</th>
                <th className="px-3 py-2 font-bold">Aadhaar</th>
                <th className="px-3 py-2 font-bold">Mobile</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredDrivers.map((d) => (
                <tr key={d.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-semibold text-slate-900">{d.name}</td>
                  <td className="px-3 py-2 font-mono">{d.dlNo || '-'}</td>
                  <td className="px-3 py-2">{formatDateDDMMYYYY(d.dlExpiry) || '-'}</td>
                  <td className="px-3 py-2 font-mono">{d.aadhaarNo || '-'}</td>
                  <td className="px-3 py-2">{d.phone || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {(selectedFolder === 'Owner_File' || selectedFolder === 'Broker_File') && (
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-100 text-slate-700 sticky top-0">
              <tr>
                <th className="px-3 py-2 font-bold">{selectedFolder === 'Owner_File' ? 'Truck Owner Name' : 'Broker Name'}</th>
                <th className="px-3 py-2 font-bold">PAN</th>
                <th className="px-3 py-2 font-bold">Bank Account / IFSC</th>
                <th className="px-3 py-2 font-bold">City / Address</th>
                <th className="px-3 py-2 font-bold">Mobile</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(selectedFolder === 'Owner_File' ? filteredOwners : filteredBrokers).map((row) => (
                <tr key={row.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-semibold text-slate-900">{row.name}</td>
                  <td className="px-3 py-2 font-mono">{row.pan || '-'}</td>
                  <td className="px-3 py-2 font-mono">
                    {[row.bankName, row.bankAccountNo, row.bankIfsc].filter(Boolean).join(' · ') || '-'}
                  </td>
                  <td className="px-3 py-2">{row.city || row.address || '-'}</td>
                  <td className="px-3 py-2">{row.phone || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {selectedFolder === 'Vehicles_File' && (
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-100 text-slate-700 sticky top-0">
              <tr>
                <th className="px-3 py-2 font-bold">Vehicle Number</th>
                <th className="px-3 py-2 font-bold">Type / Make</th>
                <th className="px-3 py-2 font-bold">Owner Name</th>
                <th className="px-3 py-2 font-bold">Fitness Expiry</th>
                <th className="px-3 py-2 font-bold">Insurance Expiry</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredVehicles.map((v) => (
                <tr key={v.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-mono font-bold text-slate-900">{v.truckNo}</td>
                  <td className="px-3 py-2">{[v.vehicleType, v.vehicleMake].filter(Boolean).join(' · ') || '-'}</td>
                  <td className="px-3 py-2">{v.ownerName || '-'}</td>
                  <td className="px-3 py-2">{formatDateDDMMYYYY(v.fitnessExpiry) || '-'}</td>
                  <td className="px-3 py-2">{formatDateDDMMYYYY(v.insuranceExpiry) || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {selectedFolder === 'Quotation_File' && (
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-100 text-slate-700 sticky top-0">
              <tr>
                <th className="px-3 py-2 font-bold">Quotation No.</th>
                <th className="px-3 py-2 font-bold">Date</th>
                <th className="px-3 py-2 font-bold">Party Name</th>
                <th className="px-3 py-2 font-bold">Route</th>
                <th className="px-3 py-2 font-bold text-right">Quoted Rate (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredQuotes.map((row) => (
                <tr key={row.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-semibold text-slate-900">{row.quotationNo}</td>
                  <td className="px-3 py-2">{formatDateDDMMYYYY(row.quotationDate)}</td>
                  <td className="px-3 py-2">{row.partyName}</td>
                  <td className="px-3 py-2">{[row.entryPoint || 'Kolkata', row.destination].filter(Boolean).join(' → ')}</td>
                  <td className="px-3 py-2 text-right font-semibold">₹ {formatINR(Number(row.freight || 0))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {selectedFolder === 'Declaration_File' && (
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-100 text-slate-700 sticky top-0">
              <tr>
                <th className="px-3 py-2 font-bold">Party Name</th>
                <th className="px-3 py-2 font-bold">Date</th>
                <th className="px-3 py-2 font-bold">Financial Year</th>
                <th className="px-3 py-2 font-bold">Party GSTIN</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredDecls.map((d) => (
                <tr key={d.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2 font-semibold text-slate-900">{d.partyName}</td>
                  <td className="px-3 py-2">{formatDateDDMMYYYY(d.declarationDate)}</td>
                  <td className="px-3 py-2">{d.financialYear}</td>
                  <td className="px-3 py-2 font-mono">{d.partyGstin || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {selectedFolder === 'Ledger_Folder' && (
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-100 text-slate-700 sticky top-0">
              <tr>
                <th className="px-3 py-2 font-bold">Date</th>
                <th className="px-3 py-2 font-bold">Type</th>
                <th className="px-3 py-2 font-bold">Party / Account</th>
                <th className="px-3 py-2 font-bold">Voucher / Ref</th>
                <th className="px-3 py-2 font-bold text-right">Amount (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredTxns.map((t) => (
                <tr key={t.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2">{formatDateDDMMYYYY(t.txDate)}</td>
                  <td className="px-3 py-2 font-semibold">{t.txType}</td>
                  <td className="px-3 py-2">{t.partyName}</td>
                  <td className="px-3 py-2 font-mono">{t.txCode || t.referenceNo || '-'}</td>
                  <td className="px-3 py-2 text-right font-bold">₹ {formatINR(Number(t.amount || 0))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
};
