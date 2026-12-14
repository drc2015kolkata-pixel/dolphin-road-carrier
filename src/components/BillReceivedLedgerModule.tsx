import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  FileSpreadsheet,
  Printer,
  RotateCcw,
  ScanLine,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { AnyDriveFolderName, CompanySettings, Invoice, Party } from '../types/erp';
import { formatDateDDMMYYYY, formatINR, todayISO } from '../lib/formatters';
import { computeBillAcknowledgementMetrics } from '../lib/billReceivedEngine';
import { GeneratedPdfResult, generateTableReportPDF } from '../lib/pdfEngine';
import { upsertDocument } from '../lib/firestoreStore';
import { SearchableSelect } from './SearchableSelect';
import { BillReceivedUploadModal } from './BillReceivedUploadModal';
import { playAlertBeep, playVerifiedBeep } from '../lib/audioFeedback';

type StatusFilter = 'ALL' | 'RECEIVED' | 'PENDING' | 'OVERDUE';

interface BillReceivedLedgerModuleProps {
  invoices: Invoice[];
  parties: Party[];
  company: CompanySettings;
  activeFy: string;
  readOnly?: boolean;
  driveAccessToken: string | null;
  connectedEmail?: string | null;
  onConnectDrive?: () => Promise<void>;
  onPreviewPdf: (pdf: GeneratedPdfResult, folder: AnyDriveFolderName) => void;
  onShowConfirm?: (opts: {
    title: string;
    description: string;
    confirmLabel: string;
    variant?: 'danger' | 'primary';
    onConfirm: () => Promise<void> | void;
  }) => void;
}

export const BillReceivedLedgerModule: React.FC<BillReceivedLedgerModuleProps> = ({
  invoices,
  parties,
  company,
  activeFy,
  readOnly = false,
  driveAccessToken,
  connectedEmail,
  onConnectDrive,
  onPreviewPdf,
  onShowConfirm,
}) => {
  const [searchText, setSearchText] = useState('');
  const [selectedParty, setSelectedParty] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [uploadTargetInv, setUploadTargetInv] = useState<Invoice | null>(null);
  const [viewCopyInv, setViewCopyInv] = useState<Invoice | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  const today = todayISO();

  const taxBillsOnly = useMemo(() => {
    return invoices.filter(
      (inv) => inv.finalized !== false && (inv.docKind || 'Tax Invoice') === 'Tax Invoice'
    );
  }, [invoices]);

  const partyOptions = useMemo(() => {
    const names = new Set<string>();
    taxBillsOnly.forEach((inv) => {
      if (inv.partyName?.trim()) names.add(inv.partyName.trim());
    });
    parties.forEach((p) => {
      if (p.name?.trim()) names.add(p.name.trim());
    });
    return [
      { value: 'ALL', label: 'All Billing Parties (A–Z)' },
      ...Array.from(names)
        .sort((a, b) => a.localeCompare(b))
        .map((n) => ({ value: n, label: n })),
    ];
  }, [taxBillsOnly, parties]);

  const enrichedRows = useMemo(() => {
    return taxBillsOnly
      .map((inv) => ({
        inv,
        metrics: computeBillAcknowledgementMetrics(inv, today),
      }))
      .sort((a, b) => (b.inv.invoiceDate || '').localeCompare(a.inv.invoiceDate || ''));
  }, [taxBillsOnly, today]);

  const summary = useMemo(() => {
    let totalCount = 0;
    let totalAmount = 0;
    let receivedCount = 0;
    let receivedAmount = 0;
    let pendingCount = 0;
    let pendingAmount = 0;
    let overdueCount = 0;
    let overdueBalance = 0;

    enrichedRows.forEach(({ inv, metrics }) => {
      const amt = Number(inv.grandTotal || 0);
      totalCount += 1;
      totalAmount += amt;
      if (metrics.isReceivedSigned) {
        receivedCount += 1;
        receivedAmount += amt;
      } else {
        pendingCount += 1;
        pendingAmount += amt;
      }
      if (metrics.overdueDays > 0 && metrics.pendingBalance > 1) {
        overdueCount += 1;
        overdueBalance += metrics.pendingBalance;
      }
    });

    return {
      totalCount,
      totalAmount,
      receivedCount,
      receivedAmount,
      pendingCount,
      pendingAmount,
      overdueCount,
      overdueBalance,
    };
  }, [enrichedRows]);

  const filteredRows = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    return enrichedRows.filter(({ inv, metrics }) => {
      if (selectedParty !== 'ALL' && (inv.partyName || '').trim() !== selectedParty) {
        return false;
      }
      if (statusFilter === 'RECEIVED' && !metrics.isReceivedSigned) return false;
      if (statusFilter === 'PENDING' && metrics.isReceivedSigned) return false;
      if (statusFilter === 'OVERDUE' && !(metrics.overdueDays > 0 && metrics.pendingBalance > 1)) {
        return false;
      }
      if (!q) return true;
      const stampStr = String(
        inv.billReceivedStampText || inv.extra_data?.billReceivedStampText || ''
      ).toLowerCase();
      return (
        (inv.invoiceNo || '').toLowerCase().includes(q) ||
        (inv.partyName || '').toLowerCase().includes(q) ||
        (inv.billReceivedDate || '').toLowerCase().includes(q) ||
        stampStr.includes(q)
      );
    });
  }, [enrichedRows, selectedParty, statusFilter, searchText]);

  const handlePrintCopySheet = (inv: Invoice) => {
    const extra = (inv.extra_data || {}) as Record<string, unknown>;
    const imgSrc = String(inv.billReceivedImageDataUrl || extra.billReceivedImageDataUrl || '');
    const metrics = computeBillAcknowledgementMetrics(inv, today);
    const stampTxt = String(inv.billReceivedStampText || extra.billReceivedStampText || '');

    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    document.body.appendChild(iframe);

    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc) {
      document.body.removeChild(iframe);
      return;
    }

    doc.open();
    doc.write(`<!doctype html>
<html>
<head>
  <title>Bill Received Copy - ${inv.invoiceNo}</title>
  <style>
    @page { size: A4 portrait; margin: 10mm; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 8px; font-family: Arial, sans-serif; background: #ffffff !important; color: #000000 !important; }
    .hdr { border: 1.5px solid #0f172a; padding: 10px 12px; margin-bottom: 10px; background: #ffffff !important; }
    .hdr h2 { margin: 0 0 4px 0; font-size: 16px; }
    .meta { font-size: 11px; line-height: 1.5; }
    .img-box { border: 1px solid #334155; padding: 6px; text-align: center; background: #ffffff !important; }
    img { max-width: 100%; max-height: 215mm; object-fit: contain; }
  </style>
</head>
<body>
  <div class="hdr">
    <h2>${company.companyName || 'DOLPHIN ROAD CARRIER'} — BILL RECEIVED ACKNOWLEDGEMENT COPY</h2>
    <div class="meta">
      <strong>Bill No:</strong> ${inv.invoiceNo} &nbsp;|&nbsp;
      <strong>Bill Date:</strong> ${formatDateDDMMYYYY(inv.invoiceDate)} &nbsp;|&nbsp;
      <strong>Amount:</strong> Rs. ${formatINR(inv.grandTotal || 0)}<br/>
      <strong>Party:</strong> ${inv.partyName}<br/>
      <strong>Bill Received (Stamped) Date:</strong> ${metrics.receivedDate ? formatDateDDMMYYYY(metrics.receivedDate) : '-'} &nbsp;|&nbsp;
      <strong>Credit (${metrics.creditDays}d) Due Date:</strong> ${metrics.dueDateFromReceipt ? formatDateDDMMYYYY(metrics.dueDateFromReceipt) : '-'}<br/>
      ${stampTxt ? `<strong>Stamp / Sign Note:</strong> ${stampTxt.replace(/</g, '&lt;')}` : ''}
    </div>
  </div>
  <div class="img-box">
    ${imgSrc ? `<img src="${imgSrc}" alt="Signed Bill Copy" />` : '<p>No image attached.</p>'}
  </div>
</body>
</html>`);
    doc.close();
    window.setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
      window.setTimeout(() => {
        iframe.remove();
      }, 1500);
    }, 300);
  };

  const handleDownloadCopyImage = (inv: Invoice) => {
    const extra = (inv.extra_data || {}) as Record<string, unknown>;
    const imgSrc = String(inv.billReceivedImageDataUrl || extra.billReceivedImageDataUrl || '');
    if (!imgSrc) return;
    const a = document.createElement('a');
    a.href = imgSrc;
    a.download =
      inv.billReceivedFileName ||
      `${String(inv.invoiceNo || 'BILL').replace(/[^a-z0-9_-]+/gi, '_')}_RECEIVED.jpg`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const handleClearAcknowledgement = (inv: Invoice) => {
    const performClear = async () => {
      const existingExtra = (inv.extra_data || {}) as Record<string, unknown>;
      const nextExtra = { ...existingExtra };
      delete nextExtra.billReceivedStatus;
      delete nextExtra.billReceivedDate;
      delete nextExtra.billReceivedStampText;
      delete nextExtra.billReceivedSource;
      await upsertDocument(
        'invoices',
        inv.id,
        {
          billReceivedStatus: 'Pending Acknowledgement',
          billReceivedDate: '',
          billReceivedStampText: '',
          billReceivedFileName: '',
          billReceivedImageDataUrl: '',
          billReceivedSource: '',
          billReceivedUpdatedAt: new Date().toISOString(),
          extra_data: nextExtra,
          updatedAt: Date.now(),
        },
        false
      );
      setViewCopyInv(null);
      playAlertBeep();
      setStatusBanner(`Cleared received acknowledgement copy for Bill ${inv.invoiceNo}.`);
    };

    if (onShowConfirm) {
      onShowConfirm({
        title: `Clear Received Copy for Bill ${inv.invoiceNo}?`,
        description:
          'This removes the attached signed/stamped receipt image and resets status to Pending Acknowledgement.',
        confirmLabel: 'Clear Acknowledgement',
        variant: 'danger',
        onConfirm: performClear,
      });
    } else {
      void performClear();
    }
  };

  const handleExportLedgerPdf = async () => {
    const headers = [
      'Bill No',
      'Bill Date',
      'Party Name',
      'Bill Amt (INR)',
      'Received Date',
      'Credit / Due Date',
      'Ageing / Overdue',
      'Status',
    ];
    const rows = filteredRows.map(({ inv, metrics }) => [
      inv.invoiceNo,
      formatDateDDMMYYYY(inv.invoiceDate),
      inv.partyName,
      formatINR(inv.grandTotal || 0),
      metrics.receivedDate ? formatDateDDMMYYYY(metrics.receivedDate) : 'Pending',
      metrics.dueDateFromReceipt
        ? `${metrics.creditDays}d -> ${formatDateDDMMYYYY(metrics.dueDateFromReceipt)}`
        : `${metrics.creditDays}d (From Receipt)`,
      metrics.isPaid
        ? 'Paid'
        : metrics.overdueDays > 0
        ? `Overdue ${metrics.overdueDays}d`
        : metrics.receivedDate
        ? `${metrics.ageingDaysSinceReceipt}d since rcpt`
        : `${metrics.ageingDaysSinceBill}d unacked`,
      metrics.isReceivedSigned ? 'Received (Signed)' : 'Pending Ack',
    ]);
    const pdf = await generateTableReportPDF({
      title: 'BILL RECEIVED ACKNOWLEDGEMENT & CREDIT AGEING LEDGER',
      subtitle: `FY: ${activeFy} | Party: ${selectedParty === 'ALL' ? 'All Parties' : selectedParty} | Credit Days Strictly From Stamped Bill Received Date`,
      headers,
      rows,
      company,
      fileName: `Bill_Received_Ledger_${activeFy.replace(/[^a-z0-9_-]+/gi, '_')}.pdf`,
      orientation: 'l',
    });
    onPreviewPdf(pdf, 'Reports_Ledgers');
  };

  return (
    <div className="space-y-4 drc-sheet-ledger p-3 sm:p-4 rounded-xl border border-slate-200">
      {/* Banner */}
      <div className="bg-gradient-to-r from-[#0D47A1] via-[#1565C0] to-[#0B3B8C] text-white rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 shadow-sm no-print">
        <div>
          <h2 className="text-base sm:text-lg font-extrabold flex items-center gap-2">
            <FileSpreadsheet className="w-5 h-5 text-amber-300" />
            <span>Bill Received Register / Acknowledgement &amp; POD Ledger</span>
          </h2>
          <p className="text-xs text-blue-100 mt-0.5">
            Track stamped &amp; signed party bill acknowledgements. Credit period &amp; due dates start strictly from the{' '}
            <strong>Bill Received Date</strong>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleExportLedgerPdf()}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-extrabold cursor-pointer shadow-sm"
        >
          <Printer className="w-4 h-4" />
          <span>Print / Export Ledger PDF</span>
        </button>
      </div>

      {statusBanner && (
        <div className="px-3.5 py-2 rounded-lg bg-emerald-50 border border-emerald-300 text-emerald-900 text-xs font-bold flex items-center justify-between gap-2 no-print">
          <span>{statusBanner}</span>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="p-0.5 text-emerald-700 hover:text-emerald-950 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => setStatusFilter('ALL')}
          className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer ${
            statusFilter === 'ALL'
              ? 'bg-white border-blue-500 ring-2 ring-blue-200'
              : 'bg-white border-slate-200 hover:border-blue-300'
          }`}
        >
          <div className="text-[11px] font-bold text-slate-500 uppercase">Total Tax Bills</div>
          <div className="text-xl font-extrabold text-slate-900 font-mono-num mt-0.5">
            {summary.totalCount} Bills
          </div>
          <div className="text-xs font-bold text-blue-800 font-mono-num">
            Rs. {formatINR(summary.totalAmount)}
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('RECEIVED')}
          className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer ${
            statusFilter === 'RECEIVED'
              ? 'bg-emerald-50 border-emerald-500 ring-2 ring-emerald-200'
              : 'bg-white border-slate-200 hover:border-emerald-300'
          }`}
        >
          <div className="text-[11px] font-bold text-emerald-700 uppercase flex items-center gap-1">
            <CheckCircle2 className="w-3.5 h-3.5" /> Received (Signed)
          </div>
          <div className="text-xl font-extrabold text-emerald-900 font-mono-num mt-0.5">
            {summary.receivedCount} Bills
          </div>
          <div className="text-xs font-bold text-emerald-800 font-mono-num">
            Rs. {formatINR(summary.receivedAmount)}
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('PENDING')}
          className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer ${
            statusFilter === 'PENDING'
              ? 'bg-red-50 border-red-500 ring-2 ring-red-200'
              : 'bg-white border-slate-200 hover:border-red-300'
          }`}
        >
          <div className="text-[11px] font-bold text-red-700 uppercase flex items-center gap-1">
            <Clock className="w-3.5 h-3.5" /> Pending Acknowledgement
          </div>
          <div className="text-xl font-extrabold text-red-900 font-mono-num mt-0.5">
            {summary.pendingCount} Bills
          </div>
          <div className="text-xs font-bold text-red-800 font-mono-num">
            Rs. {formatINR(summary.pendingAmount)}
          </div>
        </button>

        <button
          type="button"
          onClick={() => setStatusFilter('OVERDUE')}
          className={`text-left p-3.5 rounded-xl border transition-all cursor-pointer ${
            statusFilter === 'OVERDUE'
              ? 'bg-amber-50 border-amber-500 ring-2 ring-amber-200'
              : 'bg-white border-slate-200 hover:border-amber-300'
          }`}
        >
          <div className="text-[11px] font-bold text-amber-800 uppercase flex items-center gap-1">
            <AlertTriangle className="w-3.5 h-3.5" /> Overdue (From Receipt Date)
          </div>
          <div className="text-xl font-extrabold text-amber-950 font-mono-num mt-0.5">
            {summary.overdueCount} Bills
          </div>
          <div className="text-xs font-bold text-amber-900 font-mono-num">
            Due: Rs. {formatINR(summary.overdueBalance)}
          </div>
        </button>
      </div>

      {/* Filters */}
      <div className="bg-white rounded-xl border border-slate-200 p-3 flex flex-wrap items-center gap-2.5 no-print">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" />
          <input
            type="text"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Search Bill No, Party, Stamp text or Date..."
            className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 text-xs bg-white"
          />
        </div>
        <div className="w-64">
          <SearchableSelect
            ariaLabel="Filter by Billing Party"
            value={selectedParty}
            onChange={setSelectedParty}
            options={partyOptions}
            sortAlphabetically={false}
            searchPlaceholder="Search Party..."
          />
        </div>
        <div className="flex flex-wrap items-center gap-1 text-[11px] font-bold">
          {(['ALL', 'RECEIVED', 'PENDING', 'OVERDUE'] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-2.5 py-1.5 rounded-lg border cursor-pointer ${
                statusFilter === st
                  ? 'bg-[#0D47A1] text-white border-[#0D47A1]'
                  : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
              }`}
            >
              {st === 'ALL'
                ? 'All'
                : st === 'RECEIVED'
                ? 'Received (Signed)'
                : st === 'PENDING'
                ? 'Pending Ack'
                : 'Overdue'}
            </button>
          ))}
        </div>
      </div>

      {/* Party-wise Bill Received Ledger Table */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
        <table className="w-full text-xs border-collapse min-w-[920px]">
          <thead>
            <tr className="bg-slate-100 border-b border-slate-300 text-slate-700 text-[11px] uppercase">
              <th className="px-3 py-2.5 text-left font-extrabold">Bill No &amp; Date</th>
              <th className="px-3 py-2.5 text-left font-extrabold">Party Name</th>
              <th className="px-3 py-2.5 text-right font-extrabold">Bill Amount (INR)</th>
              <th className="px-3 py-2.5 text-left font-extrabold">Submission / Received Date</th>
              <th className="px-3 py-2.5 text-left font-extrabold">Credit &amp; Due Date</th>
              <th className="px-3 py-2.5 text-left font-extrabold">Status &amp; Ageing</th>
              <th className="px-3 py-2.5 text-right font-extrabold no-print">Acknowledgement Copy</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {filteredRows.length === 0 ? (
              <tr>
                <td colSpan={7} className="px-4 py-8 text-center text-slate-500 font-semibold">
                  No Bills match the selected filter.
                </td>
              </tr>
            ) : (
              filteredRows.map(({ inv, metrics }) => {
                const extra = (inv.extra_data || {}) as Record<string, unknown>;
                const stampNote = String(
                  inv.billReceivedStampText || extra.billReceivedStampText || ''
                ).trim();
                const hasImg = Boolean(
                  inv.billReceivedImageDataUrl || extra.billReceivedImageDataUrl
                );

                return (
                  <tr key={inv.id} className="hover:bg-slate-50/80">
                    <td className="px-3 py-2.5 align-top whitespace-nowrap">
                      <div className="font-mono-num font-extrabold text-slate-900">
                        {inv.invoiceNo}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono-num">
                        {formatDateDDMMYYYY(inv.invoiceDate)}
                      </div>
                    </td>

                    <td className="px-3 py-2.5 align-top">
                      <div className="font-bold text-slate-900">{inv.partyName}</div>
                      {inv.partyGstin && (
                        <div className="text-[10px] text-slate-500 font-mono-num">
                          GSTIN: {inv.partyGstin}
                        </div>
                      )}
                    </td>

                    <td className="px-3 py-2.5 align-top text-right whitespace-nowrap font-mono-num">
                      <div className="font-extrabold text-slate-900">
                        Rs. {formatINR(inv.grandTotal || 0)}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {metrics.isPaid
                          ? 'Settled'
                          : `Bal: Rs. ${formatINR(metrics.pendingBalance)}`}
                      </div>
                    </td>

                    <td className="px-3 py-2.5 align-top">
                      {metrics.receivedDate ? (
                        <div className="space-y-0.5">
                          <div className="inline-flex items-center gap-1 font-mono-num font-extrabold text-emerald-900">
                            <Calendar className="w-3 h-3 text-emerald-700" />
                            <span>{formatDateDDMMYYYY(metrics.receivedDate)}</span>
                          </div>
                          {stampNote && (
                            <div className="text-[10px] text-slate-600 line-clamp-2 max-w-[220px]">
                              {stampNote}
                            </div>
                          )}
                        </div>
                      ) : (
                        <span className="text-[11px] text-red-700 font-semibold">
                          Not yet stamped / uploaded
                        </span>
                      )}
                    </td>

                    <td className="px-3 py-2.5 align-top whitespace-nowrap font-mono-num">
                      <div className="font-bold text-slate-800">{metrics.creditDays} Days</div>
                      {metrics.dueDateFromReceipt ? (
                        <div className="text-[11px] font-bold text-blue-900">
                          Due: {formatDateDDMMYYYY(metrics.dueDateFromReceipt)}
                        </div>
                      ) : (
                        <div className="text-[10px] text-slate-500">Starts on Bill Receipt</div>
                      )}
                    </td>

                    <td className="px-3 py-2.5 align-top whitespace-nowrap space-y-1">
                      {metrics.isReceivedSigned ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 text-[10px] font-extrabold border border-emerald-300">
                          <CheckCircle2 className="w-3 h-3" />
                          Received (Signed)
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-100 text-red-900 text-[10px] font-extrabold border border-red-300">
                          <Clock className="w-3 h-3" />
                          Pending Acknowledgement
                        </span>
                      )}
                      <div className="text-[10px] font-mono-num font-bold">
                        {metrics.isPaid ? (
                          <span className="text-emerald-700">Payment Received</span>
                        ) : metrics.overdueDays > 0 ? (
                          <span className="text-red-700">
                            Overdue by {metrics.overdueDays} day(s)
                          </span>
                        ) : metrics.receivedDate ? (
                          <span className="text-slate-600">
                            {metrics.ageingDaysSinceReceipt}d since receipt
                          </span>
                        ) : (
                          <span className="text-amber-700">
                            {metrics.ageingDaysSinceBill}d unacknowledged
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="px-3 py-2.5 align-top text-right whitespace-nowrap space-x-1.5 no-print">
                      {hasImg && (
                        <button
                          type="button"
                          onClick={() => setViewCopyInv(inv)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold cursor-pointer"
                          title="View or Print Stamped Bill Copy"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>View/Print Copy</span>
                        </button>
                      )}
                      {!readOnly && (
                        <button
                          type="button"
                          onClick={() => setUploadTargetInv(inv)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 rounded text-[11px] font-extrabold cursor-pointer ${
                            hasImg
                              ? 'bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300'
                              : 'bg-[#0D47A1] hover:bg-[#0A3882] text-white'
                          }`}
                        >
                          {hasImg ? <RotateCcw className="w-3 h-3" /> : <Upload className="w-3 h-3" />}
                          <span>{hasImg ? 'Replace' : 'Upload Received Copy / POD'}</span>
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Multi-Source Upload & OCR Modal */}
      {uploadTargetInv && (
        <BillReceivedUploadModal
          invoice={uploadTargetInv}
          company={company}
          driveAccessToken={driveAccessToken}
          connectedEmail={connectedEmail}
          activeFy={activeFy}
          onConnectDrive={onConnectDrive}
          onClose={() => setUploadTargetInv(null)}
          onSaved={(updated) => {
            playVerifiedBeep();
            setStatusBanner(
              `Saved Received Copy for Bill ${updated.invoiceNo} (Stamped Date: ${formatDateDDMMYYYY(
                updated.billReceivedDate
              )} · Credit Due Date: ${formatDateDDMMYYYY(updated.dueDate)}).`
            );
          }}
        />
      )}

      {/* 1-Click View/Print Copy Modal */}
      {viewCopyInv && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/75 p-2 sm:p-4">
          <div className="w-full max-w-4xl max-h-[94vh] bg-white rounded-xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden">
            <div className="bg-gradient-to-r from-[#0D47A1] to-[#1565C0] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-sm sm:text-base font-extrabold truncate flex items-center gap-2">
                  <ScanLine className="w-4 h-4 text-emerald-300 shrink-0" />
                  <span>Signed Bill Acknowledgement · {viewCopyInv.invoiceNo}</span>
                </h3>
                <p className="text-[11px] text-blue-100 truncate">
                  {viewCopyInv.partyName} · Received Dt:{' '}
                  {formatDateDDMMYYYY(
                    viewCopyInv.billReceivedDate ||
                      String(viewCopyInv.extra_data?.billReceivedDate || '')
                  )}{' '}
                  · Credit Due: {formatDateDDMMYYYY(viewCopyInv.dueDate)}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => handlePrintCopySheet(viewCopyInv)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-white text-[#0D47A1] text-xs font-extrabold cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Copy</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleDownloadCopyImage(viewCopyInv)}
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-extrabold cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download</span>
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => handleClearAcknowledgement(viewCopyInv)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-red-600 hover:bg-red-700 text-white text-xs font-bold cursor-pointer"
                    title="Remove acknowledgement copy"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setViewCopyInv(null)}
                  className="p-1.5 rounded bg-white/15 hover:bg-white/25 text-white cursor-pointer"
                  aria-label="Close Preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto p-4 bg-slate-100 flex flex-col items-center gap-3">
              {(viewCopyInv.billReceivedStampText ||
                String(viewCopyInv.extra_data?.billReceivedStampText || '')) && (
                <div className="w-full max-w-2xl px-3 py-2 rounded-lg bg-white border border-slate-300 text-xs text-slate-800">
                  <strong>Stamp / Receipt Note:</strong>{' '}
                  {viewCopyInv.billReceivedStampText ||
                    String(viewCopyInv.extra_data?.billReceivedStampText || '')}
                </div>
              )}
              <img
                src={String(
                  viewCopyInv.billReceivedImageDataUrl ||
                    viewCopyInv.extra_data?.billReceivedImageDataUrl ||
                    ''
                )}
                alt={`Bill Received Copy ${viewCopyInv.invoiceNo}`}
                className="max-w-full max-h-[72vh] object-contain rounded-lg border border-slate-300 bg-white shadow"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
