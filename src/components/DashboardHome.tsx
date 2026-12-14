import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Banknote,
  BookOpen,
  Camera,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  DatabaseBackup,
  Download,
  Edit3,
  Eraser,
  Eye,
  FileBarChart2,
  FileSpreadsheet,
  Landmark,
  Layers,
  Lock,
  Mail,
  MessageSquare,
  Printer,
  Save,
  ScanLine,
  Search,
  Settings,
  ShieldCheck,
  Star,
  Trash2,
  Truck,
  Users,
  Wallet,
} from 'lucide-react';
import {
  CompanySettings,
  ConsignmentNote,
  Driver,
  Invoice,
  LorryHire,
  Party,
  SheetTabId,
  TransactionRecord,
  Vehicle,
} from '../types/erp';
import {
  formatDateDDMMYYYY,
  formatINR,
  isAllFinancialYears,
  makeSafeDocId,
  normalizeFyLabel,
  resolveSaveFinancialYear,
  roundPaise,
  todayISO,
} from '../lib/formatters';
import {
  COMMON_EXPENSE_HEAD_OPTIONS,
  PAYMENT_MODE_OPTIONS,
  addDropdownItem,
  deleteDropdownItem,
  editDropdownItem,
  getEffectiveDropdownList,
  sortAlphaList,
} from '../lib/dropdownMasterStore';
import {
  logBranchActivity,
  removeDocument,
  reserveNextSerialNumber,
  seedSampleDataset,
  upsertDocument,
} from '../lib/firestoreStore';
import { buildAutomaticNarration, formatReferenceChain } from '../lib/paymentNarration';
import {
  downloadPdfDirect,
  generateTableReportPDF,
  GeneratedPdfResult,
  printPdfDirect,
} from '../lib/pdfEngine';
import { sharePdfDirect } from '../lib/shareUtils';
import { useDebouncedValue } from '../hooks/useDebounce';
import { PaginatedDataTable, TableColumn } from './PaginatedDataTable';
import {
  EntityQuickPreviewCard,
  formatPartyDetailsLine,
  RichEntityPicker,
} from './RichEntityPicker';
import { SearchableSelect } from './SearchableSelect';
import { EditableSearchSelect } from './EditableSearchSelect';
import { ExpiryAlertBadge } from './ExpiryAlertBadge';
import { CameraPodQrScannerModal } from './CameraPodQrScannerModal';
import { OrientationToggle } from './OrientationToggle';
import { PrintOrientation } from '../lib/printOrientation';
import { SmartPendingAlertsPanel } from './SmartPendingAlertsPanel';
import { PendingPodAlertItem } from '../lib/pendingAlertsEngine';
import {
  FoxProVoucherFormBody,
  FoxProVoucherKind,
  VoucherGridRow,
} from './FoxProVoucherFormBody';

export interface DashboardLastSavedNos {
  cnNo: string;
  cnParty: string;
  billNo: string;
  billParty: string;
  quoteNo: string;
  quoteParty: string;
  declDate: string;
  declParty: string;
  podRef: string;
  podPartyTruck: string;
}

interface DashboardHomeProps {
  ownerUid: string;
  activeStaffCode: string;
  activeStaffName: string;
  activeBranchCode: string;
  activeFy: string;
  isMasterAdmin: boolean;
  shipmentsCount: number;
  customersCount: number;
  transactions: TransactionRecord[];
  parties: Party[];
  invoices?: Invoice[];
  vehicles?: Vehicle[];
  drivers?: Driver[];
  consignments?: ConsignmentNote[];
  lorryHires?: LorryHire[];
  company: CompanySettings;
  lastSavedNos?: DashboardLastSavedNos;
  focusTransactionsNonce?: number;
  onOpenTab: (tab: SheetTabId) => void;
  onOpenPodScanner?: () => void;
  onOpenMasterVehicles?: () => void;
  onOpenMasterDrivers?: () => void;
  onCreateChallanForCn?: (cn: ConsignmentNote) => void;
  onOpenPodForItem?: (item: PendingPodAlertItem) => void;
  onGenerateBillForCn?: (cn: ConsignmentNote) => void;
  onPreviewPdf: (pdf: GeneratedPdfResult, folder: 'Reports_Ledgers') => void;
  onShowConfirm: (opts: {
    title: string;
    description: string;
    confirmLabel: string;
    variant?: 'danger' | 'primary';
    onConfirm: () => Promise<void> | void;
  }) => void;
}

const DashboardHomeInner: React.FC<DashboardHomeProps> = ({
  ownerUid,
  activeStaffCode,
  activeStaffName,
  activeBranchCode,
  activeFy,
  isMasterAdmin,
  shipmentsCount,
  customersCount,
  transactions,
  parties,
  invoices = [],
  vehicles = [],
  drivers = [],
  consignments = [],
  lorryHires = [],
  company,
  lastSavedNos,
  focusTransactionsNonce = 0,
  onOpenTab,
  onOpenPodScanner,
  onOpenMasterVehicles,
  onOpenMasterDrivers,
  onCreateChallanForCn,
  onOpenPodForItem,
  onGenerateBillForCn,
  onPreviewPdf,
  onShowConfirm,
}) => {
  const [txType, setTxType] = useState<'Income' | 'Expense'>('Income');
  const [ledgerAccount, setLedgerAccount] = useState('Customer A/c');
  const [partyName, setPartyName] = useState('');
  const [selectedPartyId, setSelectedPartyId] = useState('');
  const [amount, setAmount] = useState('');
  const [txDate, setTxDate] = useState(todayISO());
  const [narration, setNarration] = useState('');
  const [narrationManual, setNarrationManual] = useState(false);
  const [paymentMode, setPaymentMode] = useState('UPI');
  const [upiRefId, setUpiRefId] = useState('');
  const [utrNo, setUtrNo] = useState('');
  const [chequeNo, setChequeNo] = useState('');
  const [referenceNo, setReferenceNo] = useState('');
  const [tdsAmount, setTdsAmount] = useState('');
  const [linkedCnNo, setLinkedCnNo] = useState('');
  const [selectedInvoiceIds, setSelectedInvoiceIds] = useState<string[]>([]);
  const [editingTxId, setEditingTxId] = useState<string | null>(null);
  const [editingTxCode, setEditingTxCode] = useState<string>('');
  const [voucherNoOverride, setVoucherNoOverride] = useState<string>('');
  const [voucherMsg, setVoucherMsg] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [seeding, setSeeding] = useState(false);
  const [voucherCamOpen, setVoucherCamOpen] = useState(false);
  const [voucherOrientation, setVoucherOrientation] = useState<PrintOrientation>('l');

  const [searchQuery, setSearchQuery] = useState('');
  const [voucherCategoryFilter, setVoucherCategoryFilter] = useState<
    'ALL' | 'PARTY_RECEIPT' | 'LORRY_PAY' | 'OFFICE_EXP'
  >('ALL');
  const debouncedSearch = useDebouncedValue(searchQuery, 200);
  const [selectedTxId, setSelectedTxId] = useState<string | null>(null);
  const [quickActionsOpen, setQuickActionsOpen] = useState(true);
  const [txSectionOpen, setTxSectionOpen] = useState(false);
  const [voucherKind, setVoucherKind] = useState<FoxProVoucherKind>('Payment');
  const [voucherRows, setVoucherRows] = useState<VoucherGridRow[]>([
    { toBy: 'By', accountDescription: '', debit: '', credit: '' },
    { toBy: 'To', accountDescription: '', debit: '', credit: '' },
  ]);
  const [saveVoucherYn, setSaveVoucherYn] = useState<'Y' | 'N'>('Y');
  const [printAfterSaveYn, setPrintAfterSaveYn] = useState<'Y' | 'N'>('N');
  const [voucherMultiSelections, setVoucherMultiSelections] = useState<Record<string, string[]>>({});
  const txSectionRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (focusTransactionsNonce > 0) {
      setTxSectionOpen(true);
      window.setTimeout(() => {
        txSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    }
  }, [focusTransactionsNonce]);

  const partyUnpaidInvoices = useMemo(() => {
    const cleanParty = partyName.trim().toLowerCase();
    return invoices
      .filter((inv) => {
        if (inv.finalized === false || inv.docKind === 'Credit Note' || inv.status === 'Paid') {
          return false;
        }
        const due = Math.round((Number(inv.grandTotal || 0) - Number(inv.paidAmount || 0) - Number(inv.tdsAmount || 0)) * 100) / 100;
        if (due <= 0.5) return false;
        if (!cleanParty) return true;
        return String(inv.partyName || '').trim().toLowerCase() === cleanParty;
      })
      .sort((a, b) => (b.invoiceDate || '').localeCompare(a.invoiceDate || ''));
  }, [invoices, partyName]);

  const selectedInvoicesList = useMemo(
    () => partyUnpaidInvoices.filter((inv) => selectedInvoiceIds.includes(inv.id)),
    [partyUnpaidInvoices, selectedInvoiceIds]
  );

  const toggleBillCheckbox = (inv: Invoice) => {
    const exists = selectedInvoiceIds.includes(inv.id);
    const nextIds = exists
      ? selectedInvoiceIds.filter((id) => id !== inv.id)
      : [...selectedInvoiceIds, inv.id];
    setSelectedInvoiceIds(nextIds);
    const nextBills = partyUnpaidInvoices.filter((i) => nextIds.includes(i.id));
    if (nextBills.length > 0) {
      const dueSum = roundPaise(
        nextBills.reduce(
          (s, i) => s + Math.max(0, roundPaise(Number(i.grandTotal || 0) - Number(i.paidAmount || 0) - Number(i.tdsAmount || 0))),
          0
        )
      );
      setAmount(String(dueSum));
      if (!partyName.trim() && nextBills[0].partyName) {
        setPartyName(nextBills[0].partyName);
      }
    }
  };

  const ledgerHeadOptions = useMemo(
    () =>
      sortAlphaList(
        Array.from(
          new Set([
            'Customer A/c',
            'Lorry Hire Payable A/c',
            ...COMMON_EXPENSE_HEAD_OPTIONS,
            ...getEffectiveDropdownList(company, 'driverExpenses'),
            ...getEffectiveDropdownList(company, 'invoiceExpenses'),
            'Office & Admin A/c',
          ])
        )
      ),
    [company]
  );

  const voucherAccountOptions = useMemo(
    () =>
      sortAlphaList(
        Array.from(
          new Set([
            ...ledgerHeadOptions,
            ...parties.map((p) => p.name).filter(Boolean),
            ...PAYMENT_MODE_OPTIONS,
            'Cash-in-Hand',
            ...(company.bankAccounts || []).map((b) => b.bankName).filter(Boolean),
          ])
        )
      ),
    [ledgerHeadOptions, parties, company.bankAccounts]
  );

  const voucherNoOptions = useMemo(
    () => Array.from(new Set(transactions.map((t) => t.txCode).filter(Boolean))),
    [transactions]
  );

  const voucherChequeOptions = useMemo(
    () => Array.from(new Set(transactions.map((t) => t.chequeNo).filter(Boolean) as string[])),
    [transactions]
  );

  const voucherNarrationOptions = useMemo(
    () =>
      Array.from(
        new Set([
          ...transactions.map((t) => t.narration).filter(Boolean) as string[],
          'Being payment made towards Lorry Hire / Freight Advance',
          'Being payment received against Freight Bill',
          'Being Cash/Bank Contra Entry',
          'Being Journal adjustment entry passed',
        ])
      ),
    [transactions]
  );

  const nextSequentialVoucherNo = useMemo(() => {
    let maxNum = 5;
    transactions.forEach((t) => {
      const m = String(t.txCode || '').match(/(\d+)\s*$/);
      if (m) {
        const n = Number(m[1]);
        if (Number.isFinite(n) && n > maxNum) maxNum = n;
      }
    });
    return `TRN${String(maxNum + 1).padStart(3, '0')}`;
  }, [transactions]);

  const activeVoucherNoDisplay = editingTxId
    ? editingTxCode || nextSequentialVoucherNo
    : voucherNoOverride || nextSequentialVoucherNo;

  const autoGeneratedNarration = useMemo(
    () =>
      buildAutomaticNarration({
        txType,
        partyName: partyName || 'Account Party',
        amount: Number(amount || 0),
        txDate,
        ledgerAccount,
        paymentMode,
        upiRefId,
        utrNo,
        chequeNo,
        referenceNo,
        tdsAmount: Number(tdsAmount || 0) || undefined,
        linkedInvoiceNo:
          selectedInvoicesList.length > 0
            ? selectedInvoicesList.map((i) => i.invoiceNo).join(', ')
            : linkedCnNo.trim()
              ? `CN ${linkedCnNo.trim()}`
              : undefined,
      }),
    [
      txType,
      partyName,
      amount,
      txDate,
      ledgerAccount,
      paymentMode,
      upiRefId,
      utrNo,
      chequeNo,
      referenceNo,
      tdsAmount,
      linkedCnNo,
      selectedInvoicesList,
    ]
  );

  const { totalIncome, totalExpense, cashBalance, bankBalance } = useMemo(() => {
    const fyKeys = isAllFinancialYears(activeFy)
      ? Object.keys(company.fyOpeningBalances || {}).sort((a, b) => a.localeCompare(b))
      : [normalizeFyLabel(activeFy)];
    const firstKey = fyKeys[0];
    const fyOpenings = (firstKey ? company.fyOpeningBalances?.[firstKey] : undefined) || {};
    let cash = Number(fyOpenings['__CASH__']?.amount || 0);
    if (fyOpenings['__CASH__']?.balanceType === 'Cr') cash = -cash;
    let bank = Number(fyOpenings['__BANK__']?.amount || 0);
    if (fyOpenings['__BANK__']?.balanceType === 'Cr') bank = -bank;

    let inc = 0;
    let exp = 0;
    transactions.forEach((t) => {
      const amt = roundPaise(Number(t.amount || 0));
      if (amt <= 0) return;
      const vKind = String((t.extra_data as Record<string, unknown> | undefined)?.voucherKind || '');
      const isCash = String(t.paymentMode || '').toLowerCase().includes('cash');

      if (vKind === 'Contra') {
        // Contra is an internal Cash <-> Bank transfer; never affects Income or Expense
        const vRows = Array.isArray((t.extra_data as Record<string, unknown> | undefined)?.voucherRows)
          ? ((t.extra_data as Record<string, unknown>).voucherRows as Array<{
              toBy?: string;
              accountDescription?: string;
              debit?: string | number;
              credit?: string | number;
            }>)
          : [];
        const drAcc = vRows
          .filter((r) => r.toBy === 'By' || Number(r.debit || 0) > 0)
          .map((r) => String(r.accountDescription || '').toLowerCase())
          .join(' ');
        const crAcc = vRows
          .filter((r) => r.toBy === 'To' || Number(r.credit || 0) > 0)
          .map((r) => String(r.accountDescription || '').toLowerCase())
          .join(' ');
        if (drAcc.includes('cash') && !drAcc.includes('bank')) {
          cash = roundPaise(cash + amt);
          bank = roundPaise(bank - amt);
        } else if (drAcc.includes('bank') || crAcc.includes('cash')) {
          bank = roundPaise(bank + amt);
          cash = roundPaise(cash - amt);
        } else if (isCash) {
          cash = roundPaise(cash + amt);
          bank = roundPaise(bank - amt);
        } else {
          bank = roundPaise(bank + amt);
          cash = roundPaise(cash - amt);
        }
        return;
      }

      if (vKind === 'Journal') {
        // Non-cash Journal adjustments must not alter Cash/Bank balances
        return;
      }

      if (t.txType === 'Income') {
        inc = roundPaise(inc + amt);
        if (isCash) cash = roundPaise(cash + amt);
        else bank = roundPaise(bank + amt);
      } else {
        exp = roundPaise(exp + amt);
        if (isCash) cash = roundPaise(cash - amt);
        else bank = roundPaise(bank - amt);
      }
    });
    return {
      totalIncome: roundPaise(inc),
      totalExpense: roundPaise(exp),
      cashBalance: roundPaise(cash),
      bankBalance: roundPaise(bank),
    };
  }, [transactions, company.fyOpeningBalances, activeFy]);

  const cnVoucherOptions = useMemo(() => {
    const seen = new Set<string>();
    const opts: Array<{ value: string; label: string }> = [{ value: '', label: 'None / General Voucher' }];
    lorryHires.forEach((lh) => {
      const cn = String(lh.cnNo || '').trim();
      if (!cn || seen.has(cn.toUpperCase())) return;
      seen.add(cn.toUpperCase());
      opts.push({
        value: cn,
        label: `${cn} · ${lh.truckNo || '-'} (${lh.ownerName || lh.brokerName || 'Fleet'})`,
      });
    });
    consignments.forEach((cnRec) => {
      const cn = String(cnRec.cnNo || '').trim();
      if (!cn || seen.has(cn.toUpperCase())) return;
      seen.add(cn.toUpperCase());
      opts.push({
        value: cn,
        label: `${cn} · ${cnRec.truckNo || '-'} (${cnRec.consignorName || 'Party'})`,
      });
    });
    return opts;
  }, [lorryHires, consignments]);

  const classifyVoucherBucket = (t: TransactionRecord): 'PARTY_RECEIPT' | 'LORRY_PAY' | 'OFFICE_EXP' => {
    if (t.txType === 'Income') return 'PARTY_RECEIPT';
    const head = `${t.ledgerAccount || ''} ${t.narration || ''}`.toLowerCase();
    if (
      /lorry|hire|challan|truck|broker|owner|halting|detention|advance/.test(head) ||
      Boolean(t.linkedCnNo)
    ) {
      return 'LORRY_PAY';
    }
    return 'OFFICE_EXP';
  };

  // Pre-indexed search index + descending date sort
  const indexedTransactions = useMemo(() => {
    const sorted = [...transactions].sort((a, b) => (b.txDate || '').localeCompare(a.txDate || ''));
    return sorted.map((t) => ({
      item: t,
      bucket: classifyVoucherBucket(t),
      searchHaystack: `${t.txCode || ''} ${t.partyName || ''} ${t.ledgerAccount || ''} ${t.linkedCnNo || ''} ${t.linkedInvoiceNo || ''} ${t.narration || ''} ${t.paymentMode || ''} ${t.txType || ''} ${t.branchCode || ''}`.toLowerCase(),
    }));
  }, [transactions]);

  const filteredTransactions = useMemo(() => {
    const q = debouncedSearch.trim().toLowerCase();
    return indexedTransactions
      .filter((x) => {
        if (voucherCategoryFilter !== 'ALL' && x.bucket !== voucherCategoryFilter) return false;
        if (q && !x.searchHaystack.includes(q)) return false;
        return true;
      })
      .map((x) => x.item);
  }, [indexedTransactions, debouncedSearch, voucherCategoryFilter]);

  const handleSaveTransaction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saveVoucherYn === 'N') {
      setVoucherMsg('Save (Y/N) is set to [N]. Set Save (Y/N) = Y to save this voucher.');
      return;
    }
    const populatedGridRows = voucherRows.filter(
      (r) => r.toBy || r.accountDescription.trim() || Number(r.debit) > 0 || Number(r.credit) > 0
    );
    const gridDrTotal = roundPaise(
      populatedGridRows.reduce((s, r) => s + Math.max(0, Number(r.debit) || 0), 0)
    );
    const gridCrTotal = roundPaise(
      populatedGridRows.reduce((s, r) => s + Math.max(0, Number(r.credit) || 0), 0)
    );
    const derivedGridAmount = roundPaise(Math.max(gridDrTotal, gridCrTotal));
    const numAmt = roundPaise(Number(amount) > 0 ? Number(amount) : derivedGridAmount);
    const primaryGridAccount =
      populatedGridRows.find((r) => r.accountDescription.trim())?.accountDescription.trim() || '';
    const resolvedParty = partyName.trim() || primaryGridAccount;
    const resolvedLedger = primaryGridAccount || ledgerAccount;
    const resolvedTxType: 'Income' | 'Expense' =
      voucherKind === 'Receipt'
        ? 'Income'
        : voucherKind === 'Payment'
          ? 'Expense'
          : txType;
    if (!resolvedParty || !Number.isFinite(numAmt) || numAmt <= 0) {
      setVoucherMsg('Enter Account Description / Party Name and Debit or Credit amount.');
      return;
    }

    setSaving(true);
    setVoucherMsg(null);
    try {
      const txCode =
        editingTxId && editingTxCode
          ? editingTxCode
          : voucherNoOverride.trim()
            ? voucherNoOverride.trim().toUpperCase()
            : (
                await reserveNextSerialNumber({
                  type: 'tx',
                  fy: activeFy,
                  branchCode: activeBranchCode,
                  staffCode: activeStaffCode,
                  ownerUid,
                })
              ).formattedNo;

      const primaryRef = (upiRefId || utrNo || chequeNo || referenceNo).trim();
      const tdsNum = Math.max(0, Math.round((Number(tdsAmount) || 0) * 100) / 100);
      const linkedNos = selectedInvoicesList.map((i) => i.invoiceNo);
      const finalNarration = (
        narrationManual && narration.trim() ? narration.trim() : autoGeneratedNarration
      ).slice(0, 300);

      const id = editingTxId || makeSafeDocId('tx');
      const linkedCsv = linkedNos.join(', ');
      const linkedInvoiceNoSafe =
        linkedCsv.length <= 40 ? linkedCsv : linkedNos[0]?.slice(0, 40) || '';
      await upsertDocument(
        'transactions',
        id,
        {
          txCode: txCode.slice(0, 32),
          txDate,
          financialYear: resolveSaveFinancialYear(activeFy, txDate),
          txType: resolvedTxType,
          ledgerAccount: resolvedLedger.slice(0, 100),
          partyName: resolvedParty.slice(0, 180),
          amount: numAmt,
          tdsAmount: tdsNum,
          narration: finalNarration,
          paymentMode: paymentMode.slice(0, 60),
          referenceNo: primaryRef.slice(0, 80),
          upiRefId: upiRefId.trim().slice(0, 80),
          utrNo: utrNo.trim().slice(0, 80),
          chequeNo: chequeNo.trim().slice(0, 40),
          linkedCnNo: linkedCnNo.trim().slice(0, 40),
          ...(linkedInvoiceNoSafe ? { linkedInvoiceNo: linkedInvoiceNoSafe } : {}),
          extra_data: {
            ...(linkedNos.length > 0 ? { linkedInvoiceNos: linkedNos } : {}),
            voucherKind,
            voucherRows: populatedGridRows,
            voucherMultiSelections,
          },
          branchCode: activeBranchCode.slice(0, 32),
          createdByStaff: activeStaffCode.slice(0, 64),
          ownerUid,
        },
        !editingTxId
      );
      if (printAfterSaveYn === 'Y') {
        void buildTransactionsPdf().then((pdf) => printPdfDirect(pdf));
      }

      // Multi-bill settlement: allocate cash + TDS across checked Tax Invoices (Receipt vouchers only)
      if (
        resolvedTxType === 'Income' &&
        voucherKind !== 'Contra' &&
        voucherKind !== 'Journal' &&
        selectedInvoicesList.length > 0 &&
        !editingTxId
      ) {
        let remainingCash = roundPaise(numAmt);
        let remainingTds = tdsNum;
        for (const inv of selectedInvoicesList) {
          if (remainingCash <= 0 && remainingTds <= 0) break;
          const total = roundPaise(Number(inv.grandTotal || 0));
          const alreadyPaid = roundPaise(Number(inv.paidAmount || 0));
          const alreadyTds = roundPaise(Number(inv.tdsAmount || 0));
          const dueBefore = Math.max(0, roundPaise(total - alreadyPaid - alreadyTds));
          const allocTds = Math.min(dueBefore > 0 ? dueBefore : remainingTds, remainingTds);
          const dueAfterTds = Math.max(0, roundPaise(dueBefore - allocTds));
          const allocCash = Math.min(dueAfterTds > 0 ? dueAfterTds : remainingCash, remainingCash);
          if (allocCash <= 0 && allocTds <= 0) continue;
          const nextPaid = Math.min(total, roundPaise(alreadyPaid + allocCash));
          const nextTds = Math.min(total, roundPaise(alreadyTds + allocTds));
          const nextStatus: Invoice['status'] =
            nextPaid + nextTds >= total - 1 ? 'Paid' : nextPaid + nextTds > 0.5 ? 'Partial' : 'Unpaid';
          await upsertDocument(
            'invoices',
            inv.id,
            {
              paidAmount: nextPaid,
              tdsAmount: nextTds,
              status: nextStatus,
            },
            false
          );
          remainingCash = Math.max(0, roundPaise(remainingCash - allocCash));
          remainingTds = Math.max(0, roundPaise(remainingTds - allocTds));
        }
      }

      await logBranchActivity({
        action: editingTxId ? `Rectified ${voucherKind} (${resolvedTxType})` : `Recorded ${voucherKind} (${resolvedTxType})`,
        module: 'Accounts',
        docRefCode: txCode,
        summary: `${voucherKind} (${resolvedTxType}) ₹${formatINR(numAmt)}${tdsNum > 0 ? ` (TDS ₹${formatINR(tdsNum)})` : ''} · ${resolvedParty} (${paymentMode}${primaryRef ? ` · ${primaryRef}` : ''})${linkedNos.length ? ` · Bills: ${linkedNos.join(', ')}` : ''}${linkedCnNo.trim() ? ` · CN: ${linkedCnNo.trim()}` : ''}`,
        staffCode: activeStaffCode,
        staffName: activeStaffName,
        branchCode: activeBranchCode,
        ownerUid,
      });

      setVoucherMsg(
        `${editingTxId ? 'Rectified' : 'Saved'} Voucher ${txCode} (₹${formatINR(numAmt)}${tdsNum > 0 ? ` + TDS ₹${formatINR(tdsNum)}` : ''})${linkedNos.length ? ` · Settled Bills: ${linkedNos.join(', ')}` : ''}${linkedCnNo.trim() ? ` · CN ${linkedCnNo.trim()}` : ''}.`
      );
      setPartyName('');
      setSelectedPartyId('');
      setAmount('');
      setTdsAmount('');
      setLinkedCnNo('');
      setNarration('');
      setNarrationManual(false);
      setUpiRefId('');
      setUtrNo('');
      setChequeNo('');
      setReferenceNo('');
      setSelectedInvoiceIds([]);
      setEditingTxId(null);
      setEditingTxCode('');
      setVoucherNoOverride('');
      setVoucherRows([
        { toBy: 'By', accountDescription: '', debit: '', credit: '' },
        { toBy: 'To', accountDescription: '', debit: '', credit: '' },
      ]);
      setSaveVoucherYn('Y');
      setPrintAfterSaveYn('N');
      setVoucherMultiSelections({});
    } finally {
      setSaving(false);
    }
  };

  const handleClear = () => {
    setTxType('Expense');
    setVoucherKind('Payment');
    setLedgerAccount('Customer A/c');
    setPartyName('');
    setSelectedPartyId('');
    setAmount('');
    setTdsAmount('');
    setLinkedCnNo('');
    setTxDate(todayISO());
    setNarration('');
    setNarrationManual(false);
    setPaymentMode('UPI');
    setUpiRefId('');
    setUtrNo('');
    setChequeNo('');
    setReferenceNo('');
    setSelectedInvoiceIds([]);
    setEditingTxId(null);
    setEditingTxCode('');
    setVoucherNoOverride('');
    setSelectedTxId(null);
    setVoucherMsg(null);
    setVoucherRows([
      { toBy: 'By', accountDescription: '', debit: '', credit: '' },
      { toBy: 'To', accountDescription: '', debit: '', credit: '' },
    ]);
    setSaveVoucherYn('Y');
    setPrintAfterSaveYn('N');
    setVoucherMultiSelections({});
  };

  const handleRectifyVoucher = (explicitTx?: TransactionRecord) => {
    const target =
      explicitTx ||
      (selectedTxId ? transactions.find((t) => t.id === selectedTxId) : undefined) ||
      filteredTransactions[0] ||
      transactions[0];
    if (!target) return;
    setSelectedTxId(target.id);
    setEditingTxId(target.id);
    setEditingTxCode(target.txCode || '');
    setVoucherNoOverride(target.txCode || '');
    setTxType(target.txType);
    setLedgerAccount(target.ledgerAccount || 'Customer A/c');
    const cleanParty = (target.partyName || '').trim().toLowerCase();
    const matchedPartyObj = parties.find(
      (p) => p.name.trim().toLowerCase() === cleanParty
    );
    setPartyName(target.partyName || '');
    setSelectedPartyId(matchedPartyObj?.id || '');
    setAmount(String(target.amount || ''));
    setTxDate(target.txDate || todayISO());
    setNarration(target.narration || '');
    setNarrationManual(Boolean(target.narration));
    setPaymentMode(target.paymentMode || 'UPI');
    setUpiRefId(target.upiRefId || '');
    setUtrNo(target.utrNo || '');
    setChequeNo(target.chequeNo || '');
    setReferenceNo(target.referenceNo || '');
    setTdsAmount(target.tdsAmount ? String(target.tdsAmount) : '');
    setLinkedCnNo(target.linkedCnNo || '');

    const ed = (target.extra_data || {}) as Record<string, unknown>;
    const savedKind = ed.voucherKind;
    setVoucherKind(
      savedKind === 'Receipt' || savedKind === 'Journal' || savedKind === 'Contra' || savedKind === 'Payment'
        ? savedKind
        : target.txType === 'Income'
          ? 'Receipt'
          : 'Payment'
    );
    if (Array.isArray(ed.voucherRows) && ed.voucherRows.length > 0) {
      setVoucherRows(ed.voucherRows as VoucherGridRow[]);
    } else {
      const amtStr = Number(target.amount || 0).toFixed(2);
      setVoucherRows([
        {
          toBy: target.txType === 'Income' ? 'By' : 'Dr',
          accountDescription: target.partyName || target.ledgerAccount || '',
          debit: target.txType === 'Expense' ? amtStr : '',
          credit: target.txType === 'Income' ? amtStr : '',
        },
        {
          toBy: target.txType === 'Income' ? 'To' : 'Cr',
          accountDescription: target.paymentMode || 'Cash',
          debit: target.txType === 'Income' ? amtStr : '',
          credit: target.txType === 'Expense' ? amtStr : '',
        },
      ]);
    }
    if (ed.voucherMultiSelections && typeof ed.voucherMultiSelections === 'object') {
      setVoucherMultiSelections(ed.voucherMultiSelections as Record<string, string[]>);
    }

    const targetBillNos = new Set<string>(
      [
        ...(target.linkedInvoiceNos || []),
        ...String(target.linkedInvoiceNo || '')
          .split(',')
          .map((s) => s.trim()),
      ]
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
    );
    const restoredInvIds = invoices
      .filter((inv) => targetBillNos.has(String(inv.invoiceNo || '').trim().toUpperCase()))
      .map((inv) => inv.id);
    setSelectedInvoiceIds(restoredInvIds);

    setTxSectionOpen(true);
    setVoucherMsg(
      `Loaded Voucher ${target.txCode} (${target.partyName}) for rectification. Edit fields and click Update Save.`
    );
    window.setTimeout(() => {
      txSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 50);
  };

  const buildTransactionsPdf = async () =>
    generateTableReportPDF({
      title: 'Transaction Records Register',
      subtitle: `Printed on ${formatDateDDMMYYYY(todayISO())}`,
      headers: ['ID', 'Date', 'Type', 'Party Name', 'Amount (Rs)', 'Mode', 'Narration'],
      rows: filteredTransactions.slice(0, 1000).map((t) => [
        t.txCode,
        formatDateDDMMYYYY(t.txDate),
        t.txType,
        t.partyName,
        formatINR(t.amount),
        t.paymentMode,
        t.narration || '-',
      ]),
      company,
      fileName: `Transaction_Records_${todayISO()}.pdf`,
      orientation: voucherOrientation,
    });

  const handlePrintTransactions = async () => {
    const pdf = await buildTransactionsPdf();
    onPreviewPdf(pdf, 'Reports_Ledgers');
  };

  const handleSeedDemo = async () => {
    setSeeding(true);
    try {
      await seedSampleDataset(ownerUid);
    } finally {
      setSeeding(false);
    }
  };

  const txColumns = useMemo<Array<TableColumn<TransactionRecord>>>(
    () => [
      {
        key: 'txCode',
        header: 'ID',
        cellClassName: 'font-mono-num font-semibold whitespace-nowrap',
        render: (tx) => tx.txCode,
      },
      {
        key: 'txDate',
        header: 'Date',
        cellClassName: 'font-mono-num whitespace-nowrap',
        render: (tx) => formatDateDDMMYYYY(tx.txDate),
      },
      {
        key: 'txType',
        header: 'Type',
        cellClassName: 'whitespace-nowrap font-medium',
        render: (tx, _i, isSelected) => (
          <span
            className={
              isSelected
                ? 'text-white'
                : tx.txType === 'Income'
                ? 'text-emerald-700'
                : 'text-orange-700'
            }
          >
            {tx.txType}
          </span>
        ),
      },
      {
        key: 'partyName',
        header: 'Party / Account',
        cellClassName: 'font-medium',
        render: (tx) => (
          <div>
            <span>{tx.partyName}</span>
            {tx.branchCode && (
              <span className="ml-1.5 text-[10px] font-mono-num opacity-75">
                [{tx.branchCode}]
              </span>
            )}
            <div className="text-[10px] opacity-75">
              {tx.ledgerAccount}
              {tx.linkedCnNo ? ` · CN ${tx.linkedCnNo}` : ''}
              {tx.linkedInvoiceNo ? ` · Bill ${tx.linkedInvoiceNo}` : ''}
            </div>
          </div>
        ),
      },
      {
        key: 'amount',
        header: 'Amount (₹)',
        align: 'right',
        cellClassName: 'font-mono-num font-semibold whitespace-nowrap',
        render: (tx) => (
          <div>
            <div>{formatINR(tx.amount)}</div>
            {Number(tx.tdsAmount || 0) > 0 && (
              <div className="text-[10px] text-indigo-700 font-semibold">
                TDS {formatINR(tx.tdsAmount)}
              </div>
            )}
          </div>
        ),
      },
      {
        key: 'paymentMode',
        header: 'Mode / Ref',
        cellClassName: 'whitespace-nowrap',
        render: (tx) => {
          const refChain = formatReferenceChain({
            upiRefId: tx.upiRefId,
            utrNo: tx.utrNo,
            chequeNo: tx.chequeNo,
            referenceNo: tx.referenceNo,
          });
          return (
            <div>
              <span className="font-semibold">{tx.paymentMode}</span>
              {refChain && <div className="text-[10px] font-mono-num opacity-80">{refChain}</div>}
            </div>
          );
        },
      },
      {
        key: 'narration',
        header: 'Narration',
        cellClassName: 'truncate max-w-[240px]',
        render: (tx) =>
          tx.narration ||
          buildAutomaticNarration({
            txType: tx.txType,
            partyName: tx.partyName,
            amount: tx.amount,
            ledgerAccount: tx.ledgerAccount,
            paymentMode: tx.paymentMode,
            upiRefId: tx.upiRefId,
            utrNo: tx.utrNo,
            chequeNo: tx.chequeNo,
            referenceNo: tx.referenceNo,
            linkedInvoiceNo: tx.linkedInvoiceNo,
            linkedCnNo: tx.linkedCnNo,
          }),
      },
      {
        key: 'action',
        header: 'Action',
        align: 'right',
        cellClassName: 'whitespace-nowrap',
        render: (tx, _i, isSelected) => (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onShowConfirm({
                title: `Delete Transaction ${tx.txCode}?`,
                description: `This will permanently remove ${tx.txCode} (${tx.partyName} · ₹${formatINR(tx.amount)}) from Firestore.`,
                confirmLabel: 'Delete',
                variant: 'danger',
                onConfirm: () => removeDocument('transactions', tx.id),
              });
            }}
            className={`p-1 rounded transition-colors ${
              isSelected
                ? 'hover:bg-white/20 text-white'
                : 'hover:bg-red-50 text-slate-500 hover:text-red-600'
            }`}
            title="Delete transaction"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        ),
      },
    ],
    [onShowConfirm]
  );

  return (
    <div className="space-y-4">
      {/* 4 KPI Cards (Royal Blue, Emerald Green, Orange, Purple) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="rounded-xl bg-gradient-to-br from-[#2563EB] to-[#1D4ED8] text-white p-4 shadow-sm flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-lg bg-white/15 flex items-center justify-center shrink-0">
            <Truck className="w-7 h-7 text-white" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-medium text-blue-100">Total Shipments</p>
            <p className="text-2xl font-extrabold font-mono-num tracking-tight">
              {shipmentsCount}
            </p>
          </div>
        </div>

        <div className="rounded-xl bg-gradient-to-br from-[#22C55E] to-[#15803D] text-white p-4 shadow-sm flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-lg bg-white/15 flex items-center justify-center shrink-0">
            <Wallet className="w-6 h-6 text-white" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-medium text-emerald-100">
              {isMasterAdmin ? `FY Income (${activeFy})` : 'Cash Ledger Balance'}
            </p>
            <p className="text-xl sm:text-2xl font-extrabold font-mono-num tracking-tight truncate">
              {isMasterAdmin
                ? `₹ ${formatINR(totalIncome)}`
                : `₹ ${formatINR(cashBalance)}`}
            </p>
          </div>
        </div>

        <div className="rounded-xl bg-gradient-to-br from-[#FB923C] to-[#EA580C] text-white p-4 shadow-sm flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-lg bg-white/15 flex items-center justify-center shrink-0">
            {isMasterAdmin ? <Landmark className="w-6 h-6 text-white" /> : <Lock className="w-6 h-6 text-white" />}
          </div>
          <div className="min-w-0">
            <p className="text-xs font-medium text-orange-100">
              {isMasterAdmin ? 'PNB Bank / Expenses' : 'Bank & Company P&L'}
            </p>
            {isMasterAdmin ? (
              <>
                <p className="text-base sm:text-lg font-extrabold font-mono-num tracking-tight truncate">
                  Bank ₹ {formatINR(bankBalance)}
                </p>
                <p className="text-[11px] font-mono-num text-orange-100 truncate">
                  Exp: ₹ {formatINR(totalExpense)} · Cash: ₹ {formatINR(cashBalance)}
                </p>
              </>
            ) : (
              <p className="text-sm font-bold text-white/95 mt-0.5">Locked (Admin Only)</p>
            )}
          </div>
        </div>

        <div className="rounded-xl bg-gradient-to-br from-[#9333EA] to-[#6D28D9] text-white p-4 shadow-sm flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-lg bg-white/15 flex items-center justify-center shrink-0">
            <Users className="w-7 h-7 text-white" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-medium text-purple-100">Total Customers</p>
            <p className="text-2xl font-extrabold font-mono-num tracking-tight">
              {customersCount}
            </p>
          </div>
        </div>
      </div>

      {/* Clean Last Saved No Status Cards + Essential Primary Actions */}
      <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-3.5 sm:p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm sm:text-base font-extrabold text-slate-900 flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#0D47A1]" />
              Live Sequential Number Tracker &amp; Primary Actions ({activeFy})
            </h2>
            <p className="text-[11px] text-slate-500">
              Clean full-screen dashboard · Open [ ☰ Menu ] top-left anytime for all Operations, 6 Role Ledgers &amp; Masters.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <ExpiryAlertBadge
              vehicles={vehicles}
              drivers={drivers}
              consignments={consignments}
              lorryHires={lorryHires}
              compact
              onOpenMasterVehicles={onOpenMasterVehicles || (() => onOpenTab('master'))}
              onOpenMasterDrivers={onOpenMasterDrivers || (() => onOpenTab('master'))}
              onOpenLrScreen={() => onOpenTab('lr')}
            />
            <button
              type="button"
              onClick={() => setTxSectionOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border transition-colors cursor-pointer ${
                txSectionOpen
                  ? 'bg-[#0D47A1] text-white border-[#0D47A1]'
                  : 'bg-slate-50 hover:bg-blue-50 text-slate-800 border-slate-300'
              }`}
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              <span>
                {txSectionOpen
                  ? `Hide Quick Voucher & Records (${filteredTransactions.length})`
                  : `Quick Voucher & Transaction Records (${filteredTransactions.length})`}
              </span>
              {txSectionOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {/* Last Saved No Status Cards */}
        {lastSavedNos && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 text-xs">
            <button
              type="button"
              onClick={() => onOpenTab('lr')}
              className="p-2.5 rounded-lg border border-blue-200 bg-blue-50/70 hover:bg-blue-100/70 text-left cursor-pointer transition-colors"
            >
              <div className="text-[10px] font-bold text-blue-700 uppercase">Last CN / LR No</div>
              <div className="font-mono-num font-extrabold text-slate-900 text-sm truncate">
                {lastSavedNos.cnNo || '—'}
              </div>
              <div className="text-[11px] text-slate-600 truncate">{lastSavedNos.cnParty || 'No CN saved yet'}</div>
            </button>

            <button
              type="button"
              onClick={() => onOpenTab('billing')}
              className="p-2.5 rounded-lg border border-emerald-200 bg-emerald-50/70 hover:bg-emerald-100/70 text-left cursor-pointer transition-colors"
            >
              <div className="text-[10px] font-bold text-emerald-700 uppercase">Last Bill / Tax Invoice</div>
              <div className="font-mono-num font-extrabold text-slate-900 text-sm truncate">
                {lastSavedNos.billNo || '—'}
              </div>
              <div className="text-[11px] text-slate-600 truncate">{lastSavedNos.billParty || 'No Bill saved yet'}</div>
            </button>

            <button
              type="button"
              onClick={() => onOpenTab('billing')}
              className="p-2.5 rounded-lg border border-amber-200 bg-amber-50/70 hover:bg-amber-100/70 text-left cursor-pointer transition-colors"
            >
              <div className="text-[10px] font-bold text-amber-800 uppercase">Last Quotation No</div>
              <div className="font-mono-num font-extrabold text-slate-900 text-sm truncate">
                {lastSavedNos.quoteNo || '—'}
              </div>
              <div className="text-[11px] text-slate-600 truncate">{lastSavedNos.quoteParty || 'No Quote saved yet'}</div>
            </button>

            <button
              type="button"
              onClick={() => onOpenTab('billing')}
              className="p-2.5 rounded-lg border border-purple-200 bg-purple-50/70 hover:bg-purple-100/70 text-left cursor-pointer transition-colors"
            >
              <div className="text-[10px] font-bold text-purple-700 uppercase">Last 194C Declaration</div>
              <div className="font-mono-num font-extrabold text-slate-900 text-sm truncate">
                {lastSavedNos.declDate || '—'}
              </div>
              <div className="text-[11px] text-slate-600 truncate">{lastSavedNos.declParty || 'No 194C saved yet'}</div>
            </button>

            <button
              type="button"
              onClick={() => onOpenTab('podScanner')}
              className="p-2.5 rounded-lg border border-cyan-200 bg-cyan-50/70 hover:bg-cyan-100/70 text-left cursor-pointer transition-colors"
            >
              <div className="text-[10px] font-bold text-cyan-800 uppercase">Last POD / Voucher</div>
              <div className="font-mono-num font-extrabold text-slate-900 text-sm truncate">
                {lastSavedNos.podRef || '—'}
              </div>
              <div className="text-[11px] text-slate-600 truncate">{lastSavedNos.podPartyTruck || 'No POD/Voucher yet'}</div>
            </button>
          </div>
        )}

        {/* Essential Primary Actions Only (4 Clean Buttons) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs pt-1">
          <button
            type="button"
            onClick={() => onOpenTab('lr')}
            className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border border-blue-300 bg-[#0D47A1] hover:bg-[#0A3882] text-white font-bold text-left transition-colors cursor-pointer"
          >
            <ClipboardList className="w-4 h-4 text-amber-300 shrink-0" />
            <span>New Consignment (LR/CN)</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenTab('billing')}
            className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border border-emerald-300 bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-left transition-colors cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4 text-amber-200 shrink-0" />
            <span>Tax Invoice &amp; Quote</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenTab('podScanner')}
            className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border border-cyan-300 bg-cyan-700 hover:bg-cyan-800 text-white font-bold text-left transition-colors cursor-pointer"
          >
            <Camera className="w-4 h-4 text-amber-200 shrink-0" />
            <span>POD &amp; Low-KB Scanner</span>
          </button>

          <button
            type="button"
            onClick={() => onOpenTab('roleLedgers')}
            className="flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border border-slate-300 bg-slate-900 hover:bg-slate-800 text-white font-bold text-left transition-colors cursor-pointer"
          >
            <BookOpen className="w-4 h-4 text-amber-300 shrink-0" />
            <span>A–Z Role Tally Ledgers</span>
          </button>
        </div>
      </div>

      {/* Phase 2 Smart Pending Operations Alerts (Pending Challan / Pending POD / Pending Billing) */}
      <SmartPendingAlertsPanel
        consignments={consignments}
        lorryHires={lorryHires}
        invoices={invoices}
        onCreateChallanForCn={onCreateChallanForCn}
        onOpenPodForItem={onOpenPodForItem}
        onGenerateBillForCn={onGenerateBillForCn}
      />

      {/* Full-Width New / Rectify Voucher Card (Truck Banner removed for clean full-screen workflow) */}
      {txSectionOpen && (
      <div ref={txSectionRef} className="space-y-4 scroll-mt-20">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
        {/* New Transaction Card */}
        <form
          onSubmit={handleSaveTransaction}
          className="lg:col-span-12 rounded-xl overflow-hidden flex flex-col"
        >
          <FoxProVoucherFormBody
            voucherKind={voucherKind}
            onChangeVoucherKind={(kind) => {
              setVoucherKind(kind);
              if (kind === 'Receipt') {
                setTxType('Income');
                if (!partyName.trim()) setLedgerAccount('Customer A/c');
              } else if (kind === 'Payment') {
                setTxType('Expense');
                if (ledgerAccount === 'Customer A/c') setLedgerAccount('Office & Admin A/c');
              } else {
                setTxType('Expense');
              }
            }}
            txDate={txDate}
            onChangeTxDate={setTxDate}
            voucherNoDisplay={activeVoucherNoDisplay}
            editingTxId={editingTxId}
            editingTxCode={editingTxCode}
            voucherNoOverride={voucherNoOverride}
            onChangeVoucherNo={(v) =>
              editingTxId ? setEditingTxCode(v) : setVoucherNoOverride(v)
            }
            voucherNoOptions={voucherNoOptions}
            onRecallVoucherByNo={(vNo) => {
              const matched = transactions.find(
                (t) => t.txCode.trim().toUpperCase() === vNo.trim().toUpperCase()
              );
              if (matched) handleRectifyVoucher(matched);
            }}
            voucherRows={voucherRows}
            setVoucherRows={setVoucherRows}
            accountOptions={voucherAccountOptions}
            chequeNo={chequeNo}
            setChequeNo={setChequeNo}
            chequeNoOptions={voucherChequeOptions}
            narrationText={narrationManual ? narration : autoGeneratedNarration}
            onChangeNarration={(val) => {
              setNarrationManual(true);
              setNarration(val);
            }}
            narrationOptions={voucherNarrationOptions}
            saveVoucherYn={saveVoucherYn}
            setSaveVoucherYn={setSaveVoucherYn}
            printAfterSaveYn={printAfterSaveYn}
            setPrintAfterSaveYn={setPrintAfterSaveYn}
            multiFieldValues={voucherMultiSelections}
            onChangeMultiFieldValues={(k, vals) =>
              setVoucherMultiSelections((prev) => ({ ...prev, [k]: vals }))
            }
            onCreateNewLedger={async (name) => {
              await addDropdownItem(ownerUid, company, 'driverExpenses', name);
              setLedgerAccount(name);
              setVoucherMsg(`Created new Ledger "${name}" (saved to Masters).`);
            }}
            onPressF2Edit={() => handleRectifyVoucher()}
            onPressCtrlHomePrint={async () => {
              const pdf = await buildTransactionsPdf();
              printPdfDirect(pdf);
            }}
            activeBranchCode={activeBranchCode}
            txType={txType}
            setTxType={setTxType}
            ledgerAccount={ledgerAccount}
            setLedgerAccount={setLedgerAccount}
            ledgerHeadOptions={ledgerHeadOptions}
            paymentMode={paymentMode}
            setPaymentMode={setPaymentMode}
            paymentModeOptions={PAYMENT_MODE_OPTIONS}
            partyName={partyName}
            setPartyName={setPartyName}
            selectedPartyId={selectedPartyId}
            setSelectedPartyId={setSelectedPartyId}
            parties={parties}
            upiRefId={upiRefId}
            setUpiRefId={setUpiRefId}
            utrNo={utrNo}
            setUtrNo={setUtrNo}
            referenceNo={referenceNo}
            setReferenceNo={setReferenceNo}
            amount={amount}
            setAmount={setAmount}
            tdsAmount={tdsAmount}
            setTdsAmount={setTdsAmount}
            linkedCnNo={linkedCnNo}
            onChangeLinkedCnNo={(nextCn) => {
              setLinkedCnNo(nextCn);
              if (nextCn && !partyName.trim()) {
                const lhMatch = lorryHires.find((h) => h.cnNo === nextCn);
                const cnMatch = consignments.find((c) => c.cnNo === nextCn);
                const autoParty =
                  txType === 'Expense'
                    ? lhMatch?.brokerName || lhMatch?.ownerName || cnMatch?.brokerName || cnMatch?.ownerName
                    : cnMatch?.billingPartyName || cnMatch?.consignorName;
                if (autoParty) setPartyName(autoParty);
              }
            }}
            cnVoucherOptions={cnVoucherOptions}
            partyUnpaidInvoices={partyUnpaidInvoices}
            selectedInvoiceIds={selectedInvoiceIds}
            onToggleBillCheckbox={toggleBillCheckbox}
            onClearSelectedInvoices={() => setSelectedInvoiceIds([])}
            voucherMsg={voucherMsg}
            saving={saving}
            hasTransactions={transactions.length > 0}
            seeding={seeding}
            onSeedDemo={handleSeedDemo}
            onOpenBankImport={() => onOpenTab('bankImport')}
            voucherOrientation={voucherOrientation}
            onChangeVoucherOrientation={setVoucherOrientation}
            onPreviewTransactions={() => void handlePrintTransactions()}
            onOpenScanStudio={() => setVoucherCamOpen(true)}
            onDownloadPdf={async () => {
              const pdf = await buildTransactionsPdf();
              downloadPdfDirect(pdf);
            }}
            onWhatsAppPdf={async () => {
              const pdf = await buildTransactionsPdf();
              const res = await sharePdfDirect({
                pdf,
                channel: 'whatsapp',
                partyName: partyName || 'Accounts Register',
                docNo: activeVoucherNoDisplay,
                docLabel: 'Voucher Register',
                company,
              });
              setVoucherMsg(res.message);
            }}
            onEmailPdf={async () => {
              const pdf = await buildTransactionsPdf();
              const res = await sharePdfDirect({
                pdf,
                channel: 'email',
                partyName: partyName || 'Accounts Register',
                docNo: activeVoucherNoDisplay,
                docLabel: 'Voucher Register',
                company,
              });
              setVoucherMsg(res.message);
            }}
            onClearForm={handleClear}
            company={company}
          />
        </form>
      </div>

      {/* Bottom Split: Paginated Transaction Records + Collapsible Quick Actions */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        <div
          className={`${
            quickActionsOpen ? 'lg:col-span-9' : 'lg:col-span-12'
          } bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden`}
        >
          <div className="bg-gradient-to-r from-[#0D47A1] to-[#1976D2] text-white px-4 py-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-sm font-bold">
              <Search className="w-4 h-4" />
              <span>Transaction Records ({filteredTransactions.length})</span>
              <div className="flex flex-wrap items-center gap-1 ml-1">
                {(
                  [
                    { id: 'ALL', label: 'All Vouchers' },
                    { id: 'PARTY_RECEIPT', label: 'Party Receipts' },
                    { id: 'LORRY_PAY', label: 'Lorry Adv/Bal' },
                    { id: 'OFFICE_EXP', label: 'Office/Trip Exp' },
                  ] as const
                ).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setVoucherCategoryFilter(cat.id)}
                    className={`px-2 py-0.5 rounded text-[11px] font-bold cursor-pointer transition-colors ${
                      voucherCategoryFilter === cat.id
                        ? 'bg-amber-400 text-slate-950'
                        : 'bg-white/15 hover:bg-white/25 text-white'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <label className="text-xs text-blue-100 font-medium">Search:</label>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Party, ID, mode..."
                className="px-2.5 py-1 rounded bg-white text-slate-900 text-xs w-44 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setVoucherCategoryFilter('ALL');
                }}
                className="px-3 py-1 rounded bg-white text-slate-800 hover:bg-blue-50 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
              >
                Show All
              </button>
              {!quickActionsOpen && (
                <button
                  type="button"
                  onClick={() => setQuickActionsOpen(true)}
                  className="px-2.5 py-1 rounded bg-white/15 hover:bg-white/25 text-white text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                >
                  Show Quick Actions
                </button>
              )}
            </div>
          </div>

          <PaginatedDataTable
            data={filteredTransactions}
            columns={txColumns}
            getRowId={(tx) => tx.id}
            defaultPageSize={50}
            selectedRowId={selectedTxId}
            onRowClick={(tx) => {
              if (selectedTxId === tx.id) {
                handleRectifyVoucher(tx);
              } else {
                setSelectedTxId(tx.id);
              }
            }}
            onRowDoubleClick={(tx) => handleRectifyVoucher(tx)}
            maxHeightClass="max-h-[340px]"
            stickyHeader
            emptyMessage="No transactions recorded yet. Use the New Transaction form above or load sample DRC data."
          />
        </div>

        {/* Collapsible Quick Actions Panel */}
        {quickActionsOpen && (
          <div className="lg:col-span-3 bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <button
              type="button"
              onClick={() => setQuickActionsOpen(false)}
              className="w-full bg-gradient-to-r from-[#0D47A1] to-[#1976D2] text-white px-4 py-2.5 flex items-center justify-between text-sm font-bold cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <Star className="w-4 h-4 text-amber-300 fill-amber-300" />
                <span>Quick Actions</span>
              </span>
              <ChevronUp className="w-4 h-4" />
            </button>
            <div className="p-2.5 space-y-1.5 text-xs">
              <button
                type="button"
                onClick={() => onOpenTab('allInOne')}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-slate-900 font-extrabold transition-colors cursor-pointer"
              >
                <ClipboardList className="w-4 h-4 text-amber-600 shrink-0" />
                <span>Bilty</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenTab('billing')}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg border border-blue-200 bg-blue-50/70 hover:bg-blue-100 text-slate-900 font-bold transition-colors cursor-pointer"
              >
                <FileSpreadsheet className="w-4 h-4 text-blue-600 shrink-0" />
                <span>B. Party Tax Invoice (Billing)</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenTab('master')}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-indigo-50 hover:border-indigo-300 text-slate-800 font-semibold transition-colors cursor-pointer"
              >
                <Users className="w-4 h-4 text-indigo-600 shrink-0" />
                <span>C. Masters &amp; Party Ledgers</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenTab('reports')}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-emerald-50 hover:border-emerald-300 text-slate-800 font-semibold transition-colors cursor-pointer"
              >
                <FileBarChart2 className="w-4 h-4 text-emerald-600 shrink-0" />
                <span>D. GST Hub, ITR &amp; KYC Vault</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenTab('bankImport')}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-cyan-50 hover:border-cyan-300 text-slate-800 font-semibold transition-colors cursor-pointer"
              >
                <Banknote className="w-4 h-4 text-cyan-700 shrink-0" />
                <span>অটো ভাউচার · Auto Voucher &amp; Bank Reconciler</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenTab('backup')}
                className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 text-slate-800 font-semibold transition-colors cursor-pointer"
              >
                <DatabaseBackup className="w-4 h-4 text-sky-600 shrink-0" />
                <span>Backup / Restore &amp; Clean</span>
              </button>
              {isMasterAdmin && (
                <button
                  type="button"
                  onClick={() => onOpenTab('settings')}
                  className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg border border-slate-200 bg-slate-50 hover:bg-rose-50 hover:border-rose-300 text-slate-800 font-semibold transition-colors cursor-pointer"
                >
                  <Settings className="w-4 h-4 text-rose-600 shrink-0" />
                  <span>Admin Settings &amp; API Key</span>
                </button>
              )}
            </div>
          </div>
        )}

        {!quickActionsOpen && (
          <div className="lg:col-span-12 flex justify-end">
            <button
              type="button"
              onClick={() => setQuickActionsOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-700 text-white text-xs font-semibold cursor-pointer"
            >
              <ChevronDown className="w-3.5 h-3.5" />
              Expand Quick Actions
            </button>
          </div>
        )}
      </div>
      </div>
      )}

      <CameraPodQrScannerModal
        open={voucherCamOpen}
        mode="both"
        title="Voucher Receipt / Cheque / QR Scan Studio"
        onClose={() => setVoucherCamOpen(false)}
        onCapturePodImage={(_, fileName) => {
          setVoucherMsg(`Scanned voucher attachment (${fileName}).`);
          if (onOpenPodScanner) {
            onOpenPodScanner();
          }
        }}
        onQrDecoded={(parsed) => {
          if (parsed.ewbNo || parsed.raw) {
            setReferenceNo(parsed.ewbNo || parsed.raw.slice(0, 60));
          }
          setVoucherMsg('Decoded reference QR into Voucher Reference No.');
        }}
      />
    </div>
  );
};

export const DashboardHome = React.memo(DashboardHomeInner);
