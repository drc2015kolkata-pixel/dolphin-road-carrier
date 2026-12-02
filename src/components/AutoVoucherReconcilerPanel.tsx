import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardPaste,
  Copy,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Landmark,
  Layers,
  MessageSquareText,
  Printer,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Upload,
} from 'lucide-react';
import {
  applySmartDuplicateGuard,
  autoDetect194cTdsForRows,
  buildBankStyleWhatsAppSummary,
  buildCrossYearFifoReconcilePlan,
  exportRowsToExcelOrCsv,
  generateAutoVoucherRegisterPDF,
  generatePartyLedgerPdfForReconciler,
  generatePendingBillStatementPDF,
  generateSingleReceiptVoucherPDF,
  ManualEnteredPaymentRow,
  ParsedBankStatementRow,
  parseBankStatementText,
  parseUniversalBankStatementFile,
} from '../lib/autoVoucherEngine';
import { playAlertBeep, playVerifiedBeep } from '../lib/audioFeedback';
import { bulkUpsertDocuments, logBranchActivity, removeDocument } from '../lib/firestoreStore';
import { formatDateDDMMYYYY, formatINR, todayISO } from '../lib/formatters';
import { PAYMENT_MODE_OPTIONS } from '../lib/dropdownMasterStore';
import {
  downloadPdfDirect,
  GeneratedPdfResult,
  printPdfDirect,
} from '../lib/pdfEngine';
import type { PdfOrientation } from '../lib/autoVoucherEngine';
import { formatReferenceChain } from '../lib/paymentNarration';
import {
  buildWhatsAppShareHref,
  sharePdfDirect,
  triggerExternalShareLink,
} from '../lib/shareUtils';
import {
  BankReceiptRecord,
  CompanySettings,
  ConsignmentNote,
  Driver,
  Invoice,
  LorryHire,
  Party,
  StaffCommissionEntry,
  TransactionRecord,
  Vehicle,
} from '../types/erp';
import { SearchableSelect } from './SearchableSelect';

export interface AutoVoucherReconcilerPanelProps {
  activeFy: string;
  company: CompanySettings;
  allInvoices: Invoice[];
  transactions: TransactionRecord[];
  bankReceipts: BankReceiptRecord[];
  parties: Party[];
  consignments: ConsignmentNote[];
  lorryHires: LorryHire[];
  staffCommissions: StaffCommissionEntry[];
  vehicles?: Vehicle[];
  drivers?: Driver[];
  selectedBankAccount: string;
  onChangeBankAccount?: (name: string) => void;
  bankAccountOptions: string[];
  ownerUid: string;
  currentStaffCode: string;
  currentBranchCode: string;
  readOnly?: boolean;
  onOpenPreview: (pdf: GeneratedPdfResult) => void;
  onStatusMessage?: (msg: string) => void;
}

interface BatchRollbackSnapshot {
  batchId: string;
  createdTxIds: string[];
  voucherCount: number;
  invoiceSnapshots: Array<{
    invoice: Invoice;
    before: { paidAmount: number; tdsAmount: number; status: Invoice['status']; fullPaymentMode?: string };
  }>;
}

export const AutoVoucherReconcilerPanel: React.FC<AutoVoucherReconcilerPanelProps> = ({
  activeFy,
  company,
  allInvoices,
  transactions,
  bankReceipts,
  parties,
  consignments,
  lorryHires,
  staffCommissions,
  vehicles,
  drivers,
  selectedBankAccount,
  onChangeBankAccount,
  bankAccountOptions,
  ownerUid,
  currentStaffCode,
  currentBranchCode,
  readOnly = false,
  onOpenPreview,
  onStatusMessage,
}) => {
  const bankFileRef = useRef<HTMLInputElement | null>(null);
  const manualFileRef = useRef<HTMLInputElement | null>(null);

  const [subView, setSubView] = useState<'import' | 'queue' | 'fifo'>('import');
  const [rawPasteText, setRawPasteText] = useState('');
  const [manualPasteText, setManualPasteText] = useState('');
  const [manualRows, setManualRows] = useState<ManualEnteredPaymentRow[]>([]);
  const [rawImportedRows, setRawImportedRows] = useState<ParsedBankStatementRow[]>([]);

  const [parsing, setParsing] = useState(false);
  const [parseProgress, setParseProgress] = useState('');
  const [posting, setPosting] = useState(false);
  const [localMsg, setLocalMsg] = useState<string | null>(null);
  const [showDuplicatesOnly, setShowDuplicatesOnly] = useState<'all' | 'unique' | 'duplicates' | 'debits'>('all');
  const [fifoPartyFilter, setFifoPartyFilter] = useState<string>('ALL');
  const [pdfOrientation, setPdfOrientation] = useState<PdfOrientation>('l');
  const [whatsappPreview, setWhatsappPreview] = useState<{
    title: string;
    text: string;
  } | null>(null);
  const [lastPostedBatch, setLastPostedBatch] = useState<BatchRollbackSnapshot | null>(null);
  const [committedVouchersHistory, setCommittedVouchersHistory] = useState<TransactionRecord[]>([]);

  const notify = (msg: string) => {
    setLocalMsg(msg);
    onStatusMessage?.(msg);
  };

  // Unique party catalog for inline dropdown correction
  const partyOptions = useMemo(() => {
    const set = new Set<string>();
    parties.forEach((p) => p.name && set.add(p.name.trim()));
    allInvoices.forEach((i) => i.partyName && set.add(i.partyName.trim()));
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [parties, allInvoices]);

  // Run Smart Duplicate Guard dynamically whenever importedRows, manualRows, or ERP DB changes
  const guardedRows = useMemo(() => {
    if (rawImportedRows.length === 0) return [];
    return applySmartDuplicateGuard({
      importedRows: rawImportedRows,
      manualRows,
      existingTransactions: transactions,
      existingBankReceipts: bankReceipts,
    });
  }, [rawImportedRows, manualRows, transactions, bankReceipts]);

  // Build Cross-Year FIFO plan live from guarded unique queue
  const fifoPlan = useMemo(
    () =>
      buildCrossYearFifoReconcilePlan({
        queueRows: guardedRows,
        allInvoices,
        existingTransactions: transactions,
        bankAccountName: selectedBankAccount,
        currentBranchCode,
        currentStaffCode,
        ownerUid,
      }),
    [
      guardedRows,
      allInvoices,
      transactions,
      selectedBankAccount,
      currentBranchCode,
      currentStaffCode,
      ownerUid,
    ]
  );

  const stats = useMemo(() => {
    const total = guardedRows.length;
    const uniqueCredits = guardedRows.filter((r) => r.duplicateStatus === 'UNIQUE' && r.creditAmount > 0).length;
    const duplicates = guardedRows.filter((r) => r.duplicateStatus !== 'UNIQUE').length;
    const debits = guardedRows.filter((r) => r.debitAmount > 0 && r.creditAmount === 0).length;
    return {
      total,
      uniqueCredits,
      duplicates,
      debits,
      vouchersReady: fifoPlan.vouchers.length,
      totalCash: fifoPlan.totalNewCredit,
      totalTds: fifoPlan.totalNewTds,
      billsTouched: fifoPlan.invoicePatches.length,
    };
  }, [guardedRows, fifoPlan]);

  const handleUploadBankStatement = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setParsing(true);
    setParseProgress(`Loading ${file.name}...`);
    try {
      const res = await parseUniversalBankStatementFile({
        file,
        parties,
        allInvoices,
        onProgress: (m) => setParseProgress(m),
      });
      if (res.rows.length === 0) {
        playAlertBeep();
        notify(
          `${file.name}: No transaction rows detected. If it is a protected/complex PDF, try Copy-Paste from statement into the text box below.`
        );
        return;
      }
      const withTds = autoDetect194cTdsForRows({ rows: res.rows, allInvoices });
      setRawImportedRows(withTds);
      setSubView('queue');
      playVerifiedBeep();
      notify(res.note);
    } catch (err) {
      playAlertBeep();
      notify(err instanceof Error ? err.message : 'Failed to parse bank statement file.');
    } finally {
      setParsing(false);
      setParseProgress('');
    }
  };

  const handleParsePastedBankText = () => {
    if (!rawPasteText.trim()) {
      playAlertBeep();
      notify('Paste bank statement rows, CSV/TSV text, or Bank SMS/Email credit alerts first.');
      return;
    }
    const parsed = parseBankStatementText({
      text: rawPasteText,
      sourceKind: 'PASTE',
      sourceFileName: 'Pasted_Bank_Statement',
      parties,
      allInvoices,
    });
    if (parsed.length === 0) {
      playAlertBeep();
      notify('Could not extract amount/date rows from pasted text. Ensure dates & amounts are included.');
      return;
    }
    const withTds = autoDetect194cTdsForRows({ rows: parsed, allInvoices });
    setRawImportedRows(withTds);
    setSubView('queue');
    playVerifiedBeep();
    notify(`Extracted ${withTds.length} row(s) from pasted text. Smart Duplicate Guard applied.`);
  };

  const handleUploadManualSheet = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setParsing(true);
    setParseProgress(`Loading manual payment sheet ${file.name}...`);
    try {
      const res = await parseUniversalBankStatementFile({
        file,
        parties,
        allInvoices,
        onProgress: (m) => setParseProgress(m),
      });
      const converted: ManualEnteredPaymentRow[] = res.rows.map((r) => ({
        id: r.id,
        date: r.date,
        partyName: r.matchedPartyName,
        amount: r.creditAmount > 0 ? r.creditAmount : r.debitAmount,
        referenceNo: r.utrNo || r.upiRefId || r.chequeNo || r.referenceNo,
        narration: r.narration,
        sourceLabel: file.name,
      }));
      setManualRows((prev) => [...prev, ...converted]);
      playVerifiedBeep();
      notify(`Loaded ${converted.length} already-entered/manual payment record(s) from ${file.name} into Duplicate Guard.`);
    } catch (err) {
      playAlertBeep();
      notify(err instanceof Error ? err.message : 'Failed to load manual payments file.');
    } finally {
      setParsing(false);
      setParseProgress('');
    }
  };

  const handleParseManualPaste = () => {
    if (!manualPasteText.trim()) return;
    const parsed = parseBankStatementText({
      text: manualPasteText,
      sourceKind: 'MANUAL_SHEET',
      sourceFileName: 'Pasted_Manual_Payments',
      parties,
      allInvoices,
    });
    if (parsed.length === 0) {
      playAlertBeep();
      notify('No rows recognized in Manual Payments paste.');
      return;
    }
    const converted: ManualEnteredPaymentRow[] = parsed.map((r) => ({
      id: r.id,
      date: r.date,
      partyName: r.matchedPartyName,
      amount: r.creditAmount > 0 ? r.creditAmount : r.debitAmount,
      referenceNo: r.utrNo || r.upiRefId || r.chequeNo || r.referenceNo,
      narration: r.narration,
      sourceLabel: 'Manual Paste',
    }));
    setManualRows((prev) => [...prev, ...converted]);
    setManualPasteText('');
    playVerifiedBeep();
    notify(`Added ${converted.length} manual payment entry(ies) to Duplicate Guard cross-check.`);
  };

  const updateImportedRow = (rowId: string, patch: Partial<ParsedBankStatementRow>) => {
    setRawImportedRows((prev) =>
      prev.map((r) => (r.id === rowId ? { ...r, ...patch } : r))
    );
  };

  const handleCommitAutoVouchersAndFifo = async () => {
    if (readOnly) return;
    if (fifoPlan.vouchers.length === 0) {
      playAlertBeep();
      notify('No unique credit rows selected for voucher generation.');
      return;
    }

    setPosting(true);
    const batchId = `av_batch_${Date.now()}`;
    try {
      const txPayload = fifoPlan.vouchers.map((v) => ({
        id: v.transactionRecord.id,
        data: {
          ...v.transactionRecord,
          extra_data: {
            ...(v.transactionRecord.extra_data || {}),
            autoVoucherBatchId: batchId,
          },
        } as unknown as Record<string, unknown>,
        isNew: true,
      }));

      await bulkUpsertDocuments('transactions', txPayload);

      if (fifoPlan.invoicePatches.length > 0) {
        await bulkUpsertDocuments(
          'invoices',
          fifoPlan.invoicePatches.map((p) => ({
            id: p.invoice.id,
            data: p.invoice as unknown as Record<string, unknown>,
            isNew: false,
          }))
        );
      }

      await logBranchActivity({
        action: 'AUTO_VOUCHER_FIFO_RECONCILE',
        module: 'BANK_IMPORT',
        docRefCode: fifoPlan.vouchers[0].txCode,
        summary: `Auto-generated ${fifoPlan.vouchers.length} sequential Receipt Vouchers (₹${formatINR(
          fifoPlan.totalNewCredit
        )} + TDS ₹${formatINR(fifoPlan.totalNewTds)}), FIFO-adjusted ${fifoPlan.invoicePatches.length} cross-year bills.`,
        staffCode: currentStaffCode,
        branchCode: currentBranchCode,
        ownerUid,
      });

      setLastPostedBatch({
        batchId,
        createdTxIds: fifoPlan.vouchers.map((v) => v.transactionRecord.id),
        voucherCount: fifoPlan.vouchers.length,
        invoiceSnapshots: fifoPlan.invoicePatches.map((p) => ({
          invoice: p.invoice,
          before: p.before,
        })),
      });
      setCommittedVouchersHistory((prev) => [
        ...fifoPlan.vouchers.map((v) => v.transactionRecord),
        ...prev,
      ]);

      playVerifiedBeep();
      notify(
        `Posted ${fifoPlan.vouchers.length} Sequential Receipt Vouchers (₹${formatINR(
          fifoPlan.totalNewCredit
        )}) & FIFO-settled ${fifoPlan.invoicePatches.length} cross-year bills!`
      );
      setSubView('fifo');
    } catch (err) {
      playAlertBeep();
      notify(err instanceof Error ? err.message : 'Failed to save Auto-Receipt Vouchers.');
    } finally {
      setPosting(false);
    }
  };

  const handleUndoLastBatch = async () => {
    if (!lastPostedBatch || readOnly) return;
    setPosting(true);
    try {
      for (const txId of lastPostedBatch.createdTxIds) {
        await removeDocument('transactions', txId);
      }
      if (lastPostedBatch.invoiceSnapshots.length > 0) {
        await bulkUpsertDocuments(
          'invoices',
          lastPostedBatch.invoiceSnapshots.map((s) => ({
            id: s.invoice.id,
            data: {
              ...s.invoice,
              paidAmount: s.before.paidAmount,
              tdsAmount: s.before.tdsAmount,
              status: s.before.status,
              fullPaymentMode: s.before.fullPaymentMode || '',
            } as unknown as Record<string, unknown>,
            isNew: false,
          }))
        );
      }
      const idSet = new Set(lastPostedBatch.createdTxIds);
      setCommittedVouchersHistory((prev) => prev.filter((t) => !idSet.has(t.id)));
      const count = lastPostedBatch.voucherCount;
      setLastPostedBatch(null);
      playVerifiedBeep();
      notify(`Safely reversed last Auto-Voucher batch (${count} voucher(s)) and restored invoice balances.`);
    } catch (err) {
      playAlertBeep();
      notify(err instanceof Error ? err.message : 'Undo failed.');
    } finally {
      setPosting(false);
    }
  };

  // Build voucher list for Register exports (queued if any, otherwise committed/auto-generated receipts in ERP)
  const activeRegisterVouchers = useMemo(() => {
    if (fifoPlan.vouchers.length > 0) {
      return fifoPlan.vouchers.map((v) => ({
        txCode: v.txCode,
        txDate: v.txDate,
        financialYear: v.financialYear,
        partyName: v.partyName,
        bankAccountName: v.bankAccountName,
        amount: v.creditAmount,
        tdsAmount: v.tdsAmount,
        paymentMode: v.paymentMode,
        referenceChain: formatReferenceChain({
          upiRefId: v.upiRefId,
          utrNo: v.utrNo,
          chequeNo: v.chequeNo,
          referenceNo: v.referenceNo,
        }),
        linkedBillsLabel: v.linkedInvoiceNos.join(', '),
        narration: v.narration,
        allocations: v.allocations,
      }));
    }

    const pool = [
      ...committedVouchersHistory,
      ...transactions.filter((t) => t.txType === 'Income' && /^RV-|^BNK-|^SMS-/i.test(t.txCode || '')),
    ];
    const seen = new Set<string>();
    return pool
      .filter((t) => {
        if (seen.has(t.id)) return false;
        seen.add(t.id);
        return true;
      })
      .map((t) => ({
        txCode: t.txCode,
        txDate: t.txDate,
        financialYear: t.financialYear,
        partyName: t.partyName,
        bankAccountName: t.ledgerAccount,
        amount: Number(t.amount || 0),
        tdsAmount: Number(t.tdsAmount || 0),
        paymentMode: t.paymentMode,
        referenceChain: formatReferenceChain({
          upiRefId: t.upiRefId,
          utrNo: t.utrNo,
          chequeNo: t.chequeNo,
          referenceNo: t.referenceNo,
        }),
        linkedBillsLabel: Array.isArray(t.extra_data?.linkedInvoiceNos)
          ? (t.extra_data.linkedInvoiceNos as string[]).join(', ')
          : t.linkedInvoiceNo || 'On Account',
        narration: t.narration || '',
        allocations: [],
      }));
  }, [fifoPlan.vouchers, committedVouchersHistory, transactions]);

  const filteredQueueRows = useMemo(() => {
    return guardedRows.filter((r) => {
      if (showDuplicatesOnly === 'unique') return r.duplicateStatus === 'UNIQUE' && r.creditAmount > 0;
      if (showDuplicatesOnly === 'duplicates') return r.duplicateStatus !== 'UNIQUE';
      if (showDuplicatesOnly === 'debits') return r.debitAmount > 0 && r.creditAmount === 0;
      return true;
    });
  }, [guardedRows, showDuplicatesOnly]);

  const filteredFifoBills = useMemo(() => {
    return fifoPlan.crossYearBills.filter((b) => {
      if (fifoPartyFilter === 'ALL') return true;
      return b.partyName.trim().toLowerCase() === fifoPartyFilter.trim().toLowerCase();
    });
  }, [fifoPlan.crossYearBills, fifoPartyFilter]);

  const handleExportReport = async (
    report: 'party_ledger' | 'pending_bills' | 'auto_voucher_register',
    format: 'pdf_preview' | 'pdf_download' | 'pdf_print' | 'xlsx' | 'csv' | 'whatsapp_text' | 'whatsapp_pdf'
  ) => {
    const targetParty = fifoPartyFilter !== 'ALL' ? fifoPartyFilter : partyOptions[0] || '';

    if (format === 'whatsapp_text') {
      const text = buildBankStyleWhatsAppSummary({
        kind: report,
        companyName: company.companyName,
        partyName: fifoPartyFilter !== 'ALL' ? fifoPartyFilter : targetParty,
        fy: activeFy,
        bills: fifoPlan.crossYearBills,
        vouchers: fifoPlan.vouchers,
        ledgerTransactions: transactions,
        ledgerInvoices: allInvoices,
      });
      setWhatsappPreview({
        title:
          report === 'party_ledger'
            ? `Party Ledger Summary (${targetParty})`
            : report === 'pending_bills'
            ? 'Pending Bill FIFO Summary'
            : 'Auto-Voucher Register Summary',
        text,
      });
      return;
    }

    if (format === 'xlsx' || format === 'csv') {
      if (report === 'pending_bills') {
        exportRowsToExcelOrCsv({
          sheetName: 'Pending_Bills_FIFO',
          fileNameBase: `Pending_Bills_FIFO_${fifoPartyFilter.replace(/[^A-Za-z0-9]/g, '_')}`,
          format,
          rows: filteredFifoBills.map((b) => ({
            'Bill Date': formatDateDDMMYYYY(b.invoiceDate),
            'Financial Year': b.financialYear,
            'Bill No': b.invoiceNo,
            'Party Name': b.partyName,
            'Doc Kind': b.docKind,
            'Bill Amount': b.grandTotal,
            'Prior Paid': b.priorPaid,
            'New Cash Adjusted': b.newlyAdjustedCash,
            'TDS 194C': b.finalTds,
            'Total Paid+TDS': Math.round((b.finalPaid + b.finalTds) * 100) / 100,
            'Pending Balance': b.pendingBalance,
            Status: b.status,
            'Voucher Nos': b.settledByVouchers.join(', '),
          })),
        });
        notify(`Exported ${filteredFifoBills.length} Pending Bill FIFO rows to .${format}.`);
        return;
      }

      if (report === 'auto_voucher_register') {
        exportRowsToExcelOrCsv({
          sheetName: 'Auto_Voucher_Register',
          fileNameBase: `Auto_Voucher_Register_${activeFy.replace(/\s+/g, '_')}`,
          format,
          rows: activeRegisterVouchers.map((v) => ({
            'Voucher No': v.txCode,
            Date: formatDateDDMMYYYY(v.txDate),
            FY: v.financialYear || activeFy,
            'Party Name': v.partyName,
            'Bank Account': v.bankAccountName,
            Mode: v.paymentMode,
            'UTR / Ref': v.referenceChain,
            'FIFO Bills Settled': v.linkedBillsLabel,
            'Receipt Amount': v.amount,
            'TDS Amount': v.tdsAmount,
            Narration: v.narration,
          })),
        });
        notify(`Exported ${activeRegisterVouchers.length} Auto-Voucher Register rows to .${format}.`);
        return;
      }

      // Party Ledger Excel/CSV
      if (!targetParty) {
        playAlertBeep();
        notify('Select a Party Name first to export Party Ledger.');
        return;
      }
      const partyInvs = allInvoices.filter(
        (i) => i.finalized !== false && i.partyName.trim().toLowerCase() === targetParty.trim().toLowerCase()
      );
      const partyTxs = transactions.filter(
        (t) => t.partyName.trim().toLowerCase() === targetParty.trim().toLowerCase()
      );
      const combined = [
        ...partyInvs.map((i) => ({
          Date: i.invoiceDate,
          Type: i.docKind || 'Sales Bill',
          VoucherNo: i.invoiceNo,
          Particulars: `Tax Invoice (${i.financialYear || ''})`,
          Debit: i.docKind === 'Credit Note' ? 0 : Number(i.grandTotal || 0),
          Credit: i.docKind === 'Credit Note' ? Number(i.grandTotal || 0) : 0,
        })),
        ...partyTxs.map((t) => ({
          Date: t.txDate,
          Type: t.txType === 'Income' ? 'Receipt' : 'Payment',
          VoucherNo: t.txCode,
          Particulars: `${t.ledgerAccount} (${t.paymentMode}) ${t.utrNo || t.referenceNo || ''}`.trim(),
          Debit: t.txType === 'Income' ? 0 : Number(t.amount || 0),
          Credit: t.txType === 'Income' ? Number(t.amount || 0) : 0,
        })),
      ].sort((a, b) => a.Date.localeCompare(b.Date));

      exportRowsToExcelOrCsv({
        sheetName: 'Party_Ledger',
        fileNameBase: `Party_Ledger_${targetParty.replace(/[^A-Za-z0-9]/g, '_').slice(0, 25)}`,
        format,
        rows: combined,
      });
      notify(`Exported Party Ledger (${targetParty}) to .${format}.`);
      return;
    }

    // PDF Exports (Preview / Download / Print / WhatsApp PDF)
    let pdf: GeneratedPdfResult;
    if (report === 'party_ledger') {
      if (!targetParty) {
        playAlertBeep();
        notify('Select a Party Name in the filter dropdown to export Party Ledger PDF.');
        return;
      }
      pdf = await generatePartyLedgerPdfForReconciler({
        partyName: targetParty,
        fy: 'ALL FY',
        company,
        parties,
        consignments,
        invoices: allInvoices,
        lorryHires,
        transactions,
        bankReceipts,
        staffCommissions,
        vehicles,
        drivers,
        orientation: pdfOrientation,
      });
    } else if (report === 'pending_bills') {
      pdf = await generatePendingBillStatementPDF({
        bills: filteredFifoBills,
        partyFilterLabel: fifoPartyFilter === 'ALL' ? 'ALL PARTIES (CROSS-YEAR FIFO)' : fifoPartyFilter,
        company,
        orientation: pdfOrientation,
      });
    } else {
      pdf = await generateAutoVoucherRegisterPDF({
        vouchers: activeRegisterVouchers,
        company,
        activeFy,
        orientation: pdfOrientation,
      });
    }

    if (format === 'pdf_preview') onOpenPreview(pdf);
    else if (format === 'pdf_download') downloadPdfDirect(pdf);
    else if (format === 'pdf_print') printPdfDirect(pdf);
    else if (format === 'whatsapp_pdf') {
      const res = await sharePdfDirect({
        pdf,
        channel: 'whatsapp',
        partyName: targetParty || 'Statement',
        docNo: activeFy,
        docLabel: report.replace(/_/g, ' ').toUpperCase(),
        company,
      });
      notify(res.message);
    }
  };

  return (
    <div className="bg-white rounded-2xl border-2 border-indigo-200 shadow-sm overflow-hidden">
      {/* Header Strip */}
      <div className="bg-gradient-to-r from-[#0D47A1] via-[#1565C0] to-[#00695C] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
            <Sparkles className="w-5 h-5 text-amber-300" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base sm:text-lg font-extrabold tracking-tight">
                অটো ভাউচার (Auto Voucher) &amp; Universal Bank Statement Reconciler
              </h2>
              <span className="px-2 py-0.5 rounded bg-amber-400 text-slate-950 text-[10px] font-extrabold uppercase">
                PDF + OCR · Excel · Copy-Paste · Cross-Year FIFO
              </span>
            </div>
            <p className="text-[11px] text-blue-100">
              Auto-extracts Date, Narration/Party, UTR/Cheque &amp; Amounts · Guards Against Double Entry · Generates Sequential RV Vouchers &amp; Settles Oldest Bills First (25-26 → 26-27)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <div className="inline-flex rounded-lg bg-white/10 p-0.5 border border-white/20">
            <button
              type="button"
              onClick={() => setPdfOrientation('p')}
              className={`px-2 py-1 rounded text-[11px] font-bold cursor-pointer ${
                pdfOrientation === 'p' ? 'bg-amber-400 text-slate-950' : 'text-white hover:bg-white/10'
              }`}
            >
              A4 Portrait
            </button>
            <button
              type="button"
              onClick={() => setPdfOrientation('l')}
              className={`px-2 py-1 rounded text-[11px] font-bold cursor-pointer ${
                pdfOrientation === 'l' ? 'bg-amber-400 text-slate-950' : 'text-white hover:bg-white/10'
              }`}
            >
              A4 Landscape
            </button>
          </div>
          {lastPostedBatch && !readOnly && (
            <button
              type="button"
              disabled={posting}
              onClick={() => void handleUndoLastBatch()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Undo Last Batch ({lastPostedBatch.voucherCount})
            </button>
          )}
        </div>
      </div>

      {/* Live Status Banner */}
      {(localMsg || parseProgress) && (
        <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 text-xs font-bold text-amber-950 flex items-center justify-between gap-2">
          <span>{parseProgress || localMsg}</span>
          {!parseProgress && (
            <button
              type="button"
              onClick={() => setLocalMsg(null)}
              className="text-[11px] underline text-amber-800 cursor-pointer"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {/* Sub-Navigation Pills + Bank Selector */}
      <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5 text-xs">
          <button
            type="button"
            onClick={() => setSubView('import')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold cursor-pointer border transition-colors ${
              subView === 'import'
                ? 'bg-[#0D47A1] text-white border-[#0D47A1]'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-blue-50'
            }`}
          >
            <Upload className="w-3.5 h-3.5" />
            1. Universal Import &amp; Manual Sheet
          </button>
          <button
            type="button"
            onClick={() => setSubView('queue')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold cursor-pointer border transition-colors ${
              subView === 'queue'
                ? 'bg-[#0D47A1] text-white border-[#0D47A1]'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-blue-50'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            2. Duplicate Guard &amp; Auto-Voucher Queue ({stats.vouchersReady}/{stats.total})
          </button>
          <button
            type="button"
            onClick={() => setSubView('fifo')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg font-bold cursor-pointer border transition-colors ${
              subView === 'fifo'
                ? 'bg-[#0D47A1] text-white border-[#0D47A1]'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-blue-50'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            3. Cross-Year FIFO Statement &amp; Exports ({allInvoices.length} Bills)
          </button>
        </div>

        <div className="flex items-center gap-2 text-xs">
          <span className="font-bold text-slate-600">Bank Ledger:</span>
          <div className="w-56">
            <SearchableSelect
              ariaLabel="Auto Voucher Bank Account"
              value={selectedBankAccount}
              onChange={(v) => onChangeBankAccount?.(v)}
              options={bankAccountOptions}
              triggerClassName="!py-1 !text-xs !font-bold"
            />
          </div>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 p-4 pb-2 text-xs">
        <div className="p-2.5 rounded-xl bg-blue-50 border border-blue-200">
          <div className="text-[10px] font-bold uppercase text-blue-700">ERP Guard Baseline</div>
          <div className="font-mono-num font-extrabold text-slate-900 text-sm">
            {transactions.length} Vch + {bankReceipts.length} BankRec
          </div>
          <div className="text-[10px] text-slate-600">+ {manualRows.length} Manual Sheet rows</div>
        </div>
        <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200">
          <div className="text-[10px] font-bold uppercase text-emerald-700">Unique New Credits</div>
          <div className="font-mono-num font-extrabold text-emerald-900 text-base">
            {stats.uniqueCredits} Row(s)
          </div>
          <div className="text-[10px] text-emerald-800">₹ {formatINR(stats.totalCash)}</div>
        </div>
        <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200">
          <div className="text-[10px] font-bold uppercase text-amber-800">Duplicates Skipped</div>
          <div className="font-mono-num font-extrabold text-amber-950 text-base">
            {stats.duplicates} Guarded
          </div>
          <div className="text-[10px] text-amber-800">{stats.debits} Debit rows excluded</div>
        </div>
        <div className="p-2.5 rounded-xl bg-purple-50 border border-purple-200">
          <div className="text-[10px] font-bold uppercase text-purple-700">Auto-194C TDS</div>
          <div className="font-mono-num font-extrabold text-purple-950 text-base">
            ₹ {formatINR(stats.totalTds)}
          </div>
          <div className="text-[10px] text-purple-700">Auto-detected 1%–2% TDS</div>
        </div>
        <div className="p-2.5 rounded-xl bg-cyan-50 border border-cyan-200">
          <div className="text-[10px] font-bold uppercase text-cyan-800">Cross-Year FIFO Bills</div>
          <div className="font-mono-num font-extrabold text-cyan-950 text-base">
            {stats.billsTouched} Bills Adjusted
          </div>
          <div className="text-[10px] text-cyan-800">
            Paid: {fifoPlan.billsFullyPaidCount} · Partial: {fifoPlan.billsPartialCount}
          </div>
        </div>
      </div>

      {/* TAB 1: UNIVERSAL FILE & COPY-PASTE IMPORTER */}
      {subView === 'import' && (
        <div className="p-4 pt-2 grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
          {/* LEFT: Raw Bank Statement (PDF / Excel / CSV / Paste) */}
          <div className="p-4 rounded-xl bg-blue-50/60 border border-blue-200 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold text-blue-950 flex items-center gap-1.5">
                  <Landmark className="w-4 h-4 text-blue-700" />
                  A. Load Raw Bank Statement (PDF / Excel / CSV / Paste)
                </h3>
                <p className="text-[11px] text-slate-600 mt-0.5">
                  Accepts digital PDF, scanned PDF (automatic OCR fallback), Excel (.xlsx/.xls), CSV, or direct copy-paste.
                </p>
              </div>
              <input
                ref={bankFileRef}
                type="file"
                accept=".pdf,.xlsx,.xls,.csv,.txt"
                onChange={handleUploadBankStatement}
                className="hidden"
              />
              <button
                type="button"
                disabled={parsing}
                onClick={() => bankFileRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0D47A1] hover:bg-blue-900 text-white font-extrabold cursor-pointer shrink-0 disabled:opacity-60"
              >
                <Upload className="w-4 h-4 text-amber-300" />
                {parsing ? 'Parsing...' : 'Upload PDF / Excel / CSV'}
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="block font-bold text-slate-700">
                Or Direct Copy-Paste Bank Rows / Excel Range / Bank SMS Alerts:
              </label>
              <textarea
                rows={6}
                value={rawPasteText}
                onChange={(e) => setRawPasteText(e.target.value)}
                placeholder={`Paste bank statement lines or Excel table here...\nExample:\n15-10-2026 | NEFT/PUNBR520261015009123/SHREE BALAJI ENTERPRISES | 48,500.00 CR\n18-10-2026 | RTGS UTR HDFC000991122 TATA STEEL LTD | 1,25,000.00 CR`}
                className="w-full p-2.5 rounded-lg border border-blue-300 bg-white font-mono-num text-[11px] focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleParsePastedBankText}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold cursor-pointer"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  Extract &amp; Run Duplicate Guard
                </button>
                {rawPasteText && (
                  <button
                    type="button"
                    onClick={() => setRawPasteText('')}
                    className="text-slate-600 hover:text-slate-900 font-semibold underline cursor-pointer"
                  >
                    Clear Text
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* RIGHT: Already Entered / Manual Payments Data */}
          <div className="p-4 rounded-xl bg-amber-50/60 border border-amber-200 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold text-amber-950 flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-amber-700" />
                  B. Already Entered / Manual Payments Comparison Sheet
                </h3>
                <p className="text-[11px] text-slate-600 mt-0.5">
                  ERP already checks <strong>{transactions.length + bankReceipts.length}</strong> saved records automatically. Optionally upload/paste any external manual Excel/sheet to guard against double entry too.
                </p>
              </div>
              <input
                ref={manualFileRef}
                type="file"
                accept=".pdf,.xlsx,.xls,.csv,.txt"
                onChange={handleUploadManualSheet}
                className="hidden"
              />
              <button
                type="button"
                disabled={parsing}
                onClick={() => manualFileRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-extrabold cursor-pointer shrink-0 disabled:opacity-60"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Load Manual Sheet
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="block font-bold text-slate-700">
                Or Paste Manual Ledger / Cashbook Entries to Guard Against:
              </label>
              <textarea
                rows={4}
                value={manualPasteText}
                onChange={(e) => setManualPasteText(e.target.value)}
                placeholder="Paste Date, Party, UTR/Ref, Amount rows already entered manually..."
                className="w-full p-2.5 rounded-lg border border-amber-300 bg-white font-mono-num text-[11px] focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={handleParseManualPaste}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white font-bold cursor-pointer"
                >
                  Add to Duplicate Guard
                </button>
                {manualRows.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setManualRows([])}
                    className="text-rose-700 font-bold underline cursor-pointer"
                  >
                    Clear {manualRows.length} Manual Rows
                  </button>
                )}
              </div>
            </div>

            {manualRows.length > 0 && (
              <div className="max-h-28 overflow-y-auto bg-white rounded-lg border border-amber-200 p-2 space-y-1 text-[11px]">
                {manualRows.slice(0, 10).map((m) => (
                  <div key={m.id} className="flex items-center justify-between gap-2 border-b border-slate-100 pb-0.5">
                    <span className="truncate font-semibold text-slate-800">
                      {formatDateDDMMYYYY(m.date)} · {m.partyName}
                    </span>
                    <span className="font-mono-num font-bold text-amber-900 shrink-0">
                      ₹{formatINR(m.amount)} {m.referenceNo ? `(${m.referenceNo})` : ''}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: DUPLICATE GUARD & SEQUENTIAL AUTO-VOUCHER QUEUE */}
      {subView === 'queue' && (
        <div className="p-4 pt-2 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'all', label: `All (${guardedRows.length})` },
                  { id: 'unique', label: `Unique Credits (${stats.uniqueCredits})` },
                  { id: 'duplicates', label: `Duplicates Guarded (${stats.duplicates})` },
                  { id: 'debits', label: `Debits Skipped (${stats.debits})` },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setShowDuplicatesOnly(f.id)}
                  className={`px-2.5 py-1 rounded-lg font-bold border cursor-pointer ${
                    showDuplicatesOnly === f.id
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            {!readOnly && (
              <button
                type="button"
                disabled={posting || fifoPlan.vouchers.length === 0}
                onClick={() => void handleCommitAutoVouchersAndFifo()}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-extrabold cursor-pointer shadow-sm disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4 text-amber-300" />
                {posting
                  ? 'Posting Auto-Vouchers & Reconciling...'
                  : `Post ${fifoPlan.vouchers.length} Sequential Auto-Vouchers & Reconcile FIFO Bills`}
              </button>
            )}
          </div>

          {filteredQueueRows.length === 0 ? (
            <div className="p-8 text-center rounded-xl border border-dashed border-slate-300 text-slate-500">
              No bank rows match this filter. Upload a PDF/Excel/CSV bank statement or paste rows in Tab 1.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full border-collapse text-[11px]">
                <thead>
                  <tr className="bg-slate-800 text-white text-left">
                    <th className="p-2">Post?</th>
                    <th className="p-2">Date</th>
                    <th className="p-2">Guard Status</th>
                    <th className="p-2 min-w-[200px]">Matched Party (Editable)</th>
                    <th className="p-2">Mode &amp; UTR / Chq Ref</th>
                    <th className="p-2 text-right">Credit (₹)</th>
                    <th className="p-2 text-right">TDS (₹)</th>
                    <th className="p-2">Auto Voucher &amp; FIFO Bills</th>
                    <th className="p-2 text-center">Print</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {filteredQueueRows.map((r) => {
                    const isDup = r.duplicateStatus !== 'UNIQUE';
                    const isDebitOnly = r.debitAmount > 0 && r.creditAmount === 0;
                    const planned = fifoPlan.vouchers.find((v) => v.sourceRowId === r.id);

                    return (
                      <tr
                        key={r.id}
                        className={
                          isDup
                            ? 'bg-amber-50/70'
                            : isDebitOnly
                            ? 'bg-slate-50 text-slate-500'
                            : r.includeForVoucher
                            ? 'bg-emerald-50/40'
                            : 'bg-white'
                        }
                      >
                        <td className="p-2 align-top">
                          <input
                            type="checkbox"
                            disabled={isDebitOnly || readOnly}
                            checked={r.includeForVoucher}
                            title={isDup ? 'Unchecked automatically by Duplicate Guard' : 'Include in Auto-Voucher batch'}
                            onChange={(e) =>
                              updateImportedRow(r.id, { includeForVoucher: e.target.checked })
                            }
                            className="w-4 h-4 accent-emerald-700 cursor-pointer"
                          />
                        </td>
                        <td className="p-2 align-top font-mono-num whitespace-nowrap">
                          <div>{formatDateDDMMYYYY(r.date)}</div>
                          <div className="text-[10px] text-slate-500">{r.sourceKind}</div>
                        </td>
                        <td className="p-2 align-top max-w-[200px]">
                          {isDup ? (
                            <div className="space-y-0.5">
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-200 text-amber-950 font-extrabold text-[10px]">
                                <AlertTriangle className="w-3 h-3" />
                                DUPLICATE SKIPPED
                              </span>
                              <div className="text-[10px] text-amber-900 leading-tight">{r.duplicateReason}</div>
                            </div>
                          ) : isDebitOnly ? (
                            <span className="inline-block px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 font-bold text-[10px]">
                              DEBIT (₹{formatINR(r.debitAmount)})
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-900 font-extrabold text-[10px]">
                              <CheckCircle2 className="w-3 h-3" />
                              UNIQUE CREDIT
                            </span>
                          )}
                        </td>
                        <td className="p-2 align-top space-y-1">
                          <SearchableSelect
                            ariaLabel={`Party for row ${r.rowNo}`}
                            value={r.matchedPartyName}
                            onChange={(val) => updateImportedRow(r.id, { matchedPartyName: val })}
                            options={
                              r.matchedPartyName && !partyOptions.includes(r.matchedPartyName)
                                ? [r.matchedPartyName, ...partyOptions]
                                : partyOptions
                            }
                            triggerClassName="!py-1 !text-[11px] !font-bold"
                          />
                          <div className="text-[10px] text-slate-500 line-clamp-2" title={r.narration}>
                            {r.narration}
                          </div>
                        </td>
                        <td className="p-2 align-top space-y-1 min-w-[140px]">
                          <SearchableSelect
                            ariaLabel={`Mode row ${r.rowNo}`}
                            value={r.paymentMode}
                            onChange={(val) => updateImportedRow(r.id, { paymentMode: val })}
                            options={PAYMENT_MODE_OPTIONS}
                            triggerClassName="!py-0.5 !text-[11px]"
                          />
                          <input
                            type="text"
                            value={r.utrNo || r.upiRefId || r.chequeNo || r.referenceNo}
                            onChange={(e) =>
                              updateImportedRow(r.id, {
                                referenceNo: e.target.value.toUpperCase(),
                                utrNo: e.target.value.toUpperCase(),
                              })
                            }
                            placeholder="UTR / Ref No"
                            className="w-full px-1.5 py-0.5 rounded border border-slate-300 font-mono-num uppercase text-[10px]"
                          />
                        </td>
                        <td className="p-2 align-top text-right font-mono-num font-extrabold text-emerald-900 whitespace-nowrap">
                          {r.creditAmount > 0 ? `₹ ${formatINR(r.creditAmount)}` : '—'}
                        </td>
                        <td className="p-2 align-top text-right">
                          {r.creditAmount > 0 && (
                            <input
                              type="number"
                              step="1"
                              min="0"
                              value={r.tdsAmount}
                              onChange={(e) =>
                                updateImportedRow(r.id, {
                                  tdsAmount: Math.max(0, Number(e.target.value || 0)),
                                  autoTdsDetected: false,
                                })
                              }
                              className="w-20 px-1.5 py-0.5 rounded border border-slate-300 font-mono-num text-right text-[11px]"
                            />
                          )}
                          {r.autoTdsDetected && (
                            <div className="text-[9px] font-bold text-purple-700">194C Auto</div>
                          )}
                        </td>
                        <td className="p-2 align-top min-w-[190px]">
                          {planned ? (
                            <div className="space-y-1">
                              <div className="font-mono-num font-extrabold text-blue-900">
                                {planned.txCode} ({planned.financialYear})
                              </div>
                              {planned.allocations.length > 0 ? (
                                <div className="flex flex-wrap gap-1">
                                  {planned.allocations.map((a) => (
                                    <span
                                      key={a.invoiceId}
                                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                        a.statusAfter === 'Paid'
                                          ? 'bg-emerald-100 text-emerald-900'
                                          : 'bg-amber-100 text-amber-900'
                                      }`}
                                    >
                                      {a.invoiceNo} ({a.financialYear}): {a.statusAfter}
                                    </span>
                                  ))}
                                </div>
                              ) : (
                                <span className="text-[10px] text-slate-600">On-Account / Advance Receipt</span>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        <td className="p-2 align-top text-center">
                          {planned && (
                            <button
                              type="button"
                              onClick={async () => {
                                const pdf = await generateSingleReceiptVoucherPDF({
                                  voucher: {
                                    txCode: planned.txCode,
                                    txDate: planned.txDate,
                                    financialYear: planned.financialYear,
                                    partyName: planned.partyName,
                                    bankAccountName: planned.bankAccountName,
                                    amount: planned.creditAmount,
                                    tdsAmount: planned.tdsAmount,
                                    paymentMode: planned.paymentMode,
                                    referenceNo: planned.referenceNo,
                                    utrNo: planned.utrNo,
                                    upiRefId: planned.upiRefId,
                                    chequeNo: planned.chequeNo,
                                    narration: planned.narration,
                                    allocations: planned.allocations,
                                  },
                                  company,
                                  orientation: 'p',
                                });
                                onOpenPreview(pdf);
                              }}
                              title="Preview / Print Sequential Receipt Voucher PDF"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#0D47A1] hover:bg-blue-900 text-white text-[10px] font-bold cursor-pointer"
                            >
                              <Eye className="w-3 h-3" />
                              Voucher
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: CROSS-YEAR BILL-BY-BILL FIFO STATEMENT & MULTI-FORMAT EXPORTS */}
      {subView === 'fifo' && (
        <div className="p-4 pt-2 space-y-4 text-xs">
          {/* Party Filter + Multi-Format Export Toolbar */}
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-extrabold text-slate-800">Filter Party (All FYs FIFO):</span>
                <div className="w-72">
                  <SearchableSelect
                    ariaLabel="FIFO Party Filter"
                    value={fifoPartyFilter}
                    onChange={(val) => setFifoPartyFilter(val || 'ALL')}
                    options={['ALL', ...partyOptions]}
                    triggerClassName="!py-1.5 !text-xs !font-bold"
                  />
                </div>
              </div>
              <div className="text-[11px] font-mono-num font-bold text-slate-700">
                Showing {filteredFifoBills.length} cross-year bills · Paid:{' '}
                <span className="text-emerald-700">
                  {filteredFifoBills.filter((b) => b.status === 'Paid').length}
                </span>{' '}
                · Partial:{' '}
                <span className="text-amber-700">
                  {filteredFifoBills.filter((b) => b.status === 'Partial').length}
                </span>{' '}
                · Unpaid:{' '}
                <span className="text-rose-700">
                  {filteredFifoBills.filter((b) => b.status === 'Unpaid').length}
                </span>
              </div>
            </div>

            {/* 3-Report Banking & Accounting Standard Multi-Format Export Grid */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
              {(
                [
                  { id: 'party_ledger', title: '1. Party Ledger', badge: 'Tally + DRC A4' },
                  { id: 'pending_bills', title: '2. Pending Bill Statement', badge: 'Cross-Year FIFO' },
                  { id: 'auto_voucher_register', title: '3. Auto-Voucher Register', badge: `${activeRegisterVouchers.length} Vouchers` },
                ] as const
              ).map((rep) => (
                <div
                  key={rep.id}
                  className="p-2.5 rounded-lg bg-white border border-slate-200 space-y-2"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-extrabold text-slate-900">{rep.title}</span>
                    <span className="px-1.5 py-0.5 rounded bg-blue-100 text-blue-900 text-[10px] font-bold">
                      {rep.badge}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    <button
                      type="button"
                      onClick={() => void handleExportReport(rep.id, 'pdf_preview')}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-[#0D47A1] text-white text-[10px] font-bold cursor-pointer"
                    >
                      <Eye className="w-3 h-3" />
                      A4 PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleExportReport(rep.id, 'pdf_print')}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded border border-slate-300 bg-white text-slate-800 text-[10px] font-bold cursor-pointer"
                    >
                      <Printer className="w-3 h-3" />
                      Print
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleExportReport(rep.id, 'xlsx')}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-emerald-700 text-white text-[10px] font-bold cursor-pointer"
                    >
                      <FileSpreadsheet className="w-3 h-3" />
                      Excel
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleExportReport(rep.id, 'csv')}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-teal-700 text-white text-[10px] font-bold cursor-pointer"
                    >
                      <Download className="w-3 h-3" />
                      CSV
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleExportReport(rep.id, 'whatsapp_text')}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-green-600 text-white text-[10px] font-bold cursor-pointer"
                    >
                      <MessageSquareText className="w-3 h-3" />
                      WA Summary
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleExportReport(rep.id, 'whatsapp_pdf')}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-green-800 text-white text-[10px] font-bold cursor-pointer"
                    >
                      <FileText className="w-3 h-3" />
                      WA PDF
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Bank-Style WhatsApp Summary Preview Box */}
          {whatsappPreview && (
            <div className="p-3.5 rounded-xl bg-green-50 border border-green-300 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-extrabold text-green-950">{whatsappPreview.title} (Bank-Style WhatsApp Summary)</span>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={async () => {
                      await navigator.clipboard?.writeText(whatsappPreview.text);
                      notify('Copied Bank-Style Statement Summary to clipboard.');
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white border border-green-400 text-green-900 font-bold cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    Copy Text
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const href = buildWhatsAppShareHref({ message: whatsappPreview.text });
                      triggerExternalShareLink(href);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-green-700 text-white font-bold cursor-pointer"
                  >
                    <MessageSquareText className="w-3.5 h-3.5" />
                    Open in WhatsApp
                  </button>
                  <button
                    type="button"
                    onClick={() => setWhatsappPreview(null)}
                    className="px-2 py-1 rounded bg-white border border-slate-300 text-slate-700 font-semibold cursor-pointer"
                  >
                    Close
                  </button>
                </div>
              </div>
              <pre className="p-2.5 rounded-lg bg-white border border-green-200 text-[11px] font-mono-num whitespace-pre-wrap text-slate-800 max-h-48 overflow-y-auto">
                {whatsappPreview.text}
              </pre>
            </div>
          )}

          {/* Chronological Oldest-First FIFO Bill Table */}
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full border-collapse text-[11px]">
              <thead>
                <tr className="bg-slate-800 text-white text-left">
                  <th className="p-2">Date</th>
                  <th className="p-2">FY</th>
                  <th className="p-2">Bill No</th>
                  <th className="p-2">Party Name</th>
                  <th className="p-2 text-right">Bill Amt</th>
                  <th className="p-2 text-right">Prior Paid</th>
                  <th className="p-2 text-right">New FIFO Adj.</th>
                  <th className="p-2 text-right">TDS</th>
                  <th className="p-2 text-right">Pending Bal.</th>
                  <th className="p-2">Status &amp; Vouchers</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredFifoBills.slice(0, 150).map((b) => (
                  <tr
                    key={b.invoiceId}
                    className={
                      b.newlyAdjustedCash > 0 || b.newlyAdjustedTds > 0
                        ? 'bg-emerald-50/70'
                        : b.status === 'Unpaid'
                        ? 'bg-rose-50/40'
                        : b.status === 'Partial'
                        ? 'bg-amber-50/40'
                        : 'bg-white'
                    }
                  >
                    <td className="p-2 font-mono-num whitespace-nowrap">
                      {formatDateDDMMYYYY(b.invoiceDate)}
                    </td>
                    <td className="p-2 font-mono-num font-bold text-blue-900">{b.financialYear}</td>
                    <td className="p-2 font-mono-num font-extrabold text-slate-900">{b.invoiceNo}</td>
                    <td className="p-2 font-semibold text-slate-800">{b.partyName}</td>
                    <td className="p-2 text-right font-mono-num">{formatINR(b.grandTotal)}</td>
                    <td className="p-2 text-right font-mono-num text-slate-600">{formatINR(b.priorPaid)}</td>
                    <td className="p-2 text-right font-mono-num font-extrabold text-emerald-800">
                      {b.newlyAdjustedCash > 0 ? `+₹${formatINR(b.newlyAdjustedCash)}` : '—'}
                    </td>
                    <td className="p-2 text-right font-mono-num text-purple-800">
                      {b.finalTds > 0 ? formatINR(b.finalTds) : '—'}
                    </td>
                    <td className="p-2 text-right font-mono-num font-extrabold text-slate-900">
                      {formatINR(b.pendingBalance)}
                    </td>
                    <td className="p-2">
                      <span
                        className={`inline-block px-2 py-0.5 rounded font-extrabold text-[10px] ${
                          b.status === 'Paid'
                            ? 'bg-emerald-100 text-emerald-900'
                            : b.status === 'Partial'
                            ? 'bg-amber-100 text-amber-900'
                            : 'bg-rose-100 text-rose-900'
                        }`}
                      >
                        {b.status}
                      </span>
                      {b.settledByVouchers.length > 0 && (
                        <div className="text-[10px] font-mono-num text-blue-800 mt-0.5">
                          {b.settledByVouchers.join(', ')}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
