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
        if (inv.status === 'Paid') return false;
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
      const dueSum = nextBills.reduce(
        (s, i) => s + Math.max(0, Number(i.grandTotal || 0) - Number(i.paidAmount || 0) - Number(i.tdsAmount || 0)),
        0
      );
      setAmount(String(Math.round(dueSum * 100) / 100));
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
      const amt = Number(t.amount || 0);
      const isCash = t.paymentMode === 'Cash';
      if (t.txType === 'Income') {
        inc += amt;
        if (isCash) cash += amt;
        else bank += amt;
      } else {
        exp += amt;
        if (isCash) cash -= amt;
        else bank -= amt;
      }
    });
    return { totalIncome: inc, totalExpense: exp, cashBalance: cash, bankBalance: bank };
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
    const numAmt = Number(amount);
    if (!partyName.trim() || !Number.isFinite(numAmt) || numAmt <= 0) return;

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
      await upsertDocument(
        'transactions',
        id,
        {
          txCode,
          txDate,
          financialYear: resolveSaveFinancialYear(activeFy, txDate),
          txType,
          ledgerAccount: ledgerAccount.slice(0, 100),
          partyName: partyName.trim().slice(0, 180),
          amount: numAmt,
          tdsAmount: tdsNum,
          narration: finalNarration,
          paymentMode: paymentMode.slice(0, 60),
          referenceNo: primaryRef.slice(0, 80),
          upiRefId: upiRefId.trim().slice(0, 80),
          utrNo: utrNo.trim().slice(0, 80),
          chequeNo: chequeNo.trim().slice(0, 40),
          linkedCnNo: linkedCnNo.trim().slice(0, 40),
          linkedInvoiceNo: linkedNos.join(', '),
          linkedInvoiceNos: linkedNos,
          branchCode: activeBranchCode,
          createdByStaff: activeStaffCode,
          ownerUid,
        },
        !editingTxId
      );

      // Multi-bill settlement: allocate cash + TDS across checked Tax Invoices
      if (txType === 'Income' && selectedInvoicesList.length > 0 && !editingTxId) {
        let remainingToApply = Math.round(numAmt * 100) / 100;
        for (const inv of selectedInvoicesList) {
          if (remainingToApply <= 0) break;
          const total = Number(inv.grandTotal || 0);
          const alreadyPaid = Number(inv.paidAmount || 0);
          const invTds = Number(inv.tdsAmount || 0);
          const due = Math.max(0, Math.round((total - alreadyPaid - invTds) * 100) / 100);
          const applyHere = Math.min(due > 0 ? due : remainingToApply, remainingToApply);
          const nextPaid = Math.min(total, Math.round((alreadyPaid + applyHere) * 100) / 100);
          const nextStatus: Invoice['status'] =
            nextPaid + invTds + tdsNum >= total - 1 ? 'Paid' : 'Partial';
          await upsertDocument(
            'invoices',
            inv.id,
            {
              paidAmount: nextPaid,
              status: nextStatus,
            },
            false
          );
          remainingToApply = Math.max(0, Math.round((remainingToApply - applyHere) * 100) / 100);
        }
      }

      await logBranchActivity({
        action: editingTxId ? `Rectified ${txType}` : `Recorded ${txType}`,
        module: 'Accounts',
        docRefCode: txCode,
        summary: `${txType} ₹${formatINR(numAmt)}${tdsNum > 0 ? ` (TDS ₹${formatINR(tdsNum)})` : ''} · ${partyName.trim()} (${paymentMode}${primaryRef ? ` · ${primaryRef}` : ''})${linkedNos.length ? ` · Bills: ${linkedNos.join(', ')}` : ''}${linkedCnNo.trim() ? ` · CN: ${linkedCnNo.trim()}` : ''}`,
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
    } finally {
      setSaving(false);
    }
  };

  const handleClear = () => {
    setTxType('Income');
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
    setNarrationManual(false);
    setPaymentMode(target.paymentMode || 'UPI');
    setUpiRefId(target.upiRefId || '');
    setUtrNo(target.utrNo || '');
    setChequeNo(target.chequeNo || '');
    setReferenceNo(target.referenceNo || '');
    setTdsAmount(target.tdsAmount ? String(target.tdsAmount) : '');
    setLinkedCnNo(target.linkedCnNo || '');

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
          className="lg:col-span-12 bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden flex flex-col"
        >
          <div className="bg-gradient-to-r from-[#0D47A1] to-[#1976D2] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-sm font-bold">
              <ArrowLeftRight className="w-4 h-4" />
              <span>
                {editingTxId
                  ? `Rectify Voucher ${editingTxCode} · ${txType}`
                  : `New ${txType} Voucher (${activeBranchCode})`}
              </span>
              <span className="px-2 py-0.5 rounded bg-white/15 font-mono-num text-xs">
                Voucher No: {activeVoucherNoDisplay}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setTxType('Income');
                  setLedgerAccount('Customer A/c');
                }}
                className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer transition-colors ${
                  txType === 'Income'
                    ? 'bg-emerald-400 text-slate-950'
                    : 'bg-white/15 hover:bg-white/25 text-white'
                }`}
              >
                Party Payment Receipt
              </button>
              <button
                type="button"
                onClick={() => {
                  setTxType('Expense');
                  setLedgerAccount('Lorry Hire Payable A/c');
                }}
                className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer transition-colors ${
                  txType === 'Expense' && /lorry|hire|broker|owner/i.test(ledgerAccount)
                    ? 'bg-amber-400 text-slate-950'
                    : 'bg-white/15 hover:bg-white/25 text-white'
                }`}
              >
                Lorry Advance / Balance
              </button>
              <button
                type="button"
                onClick={() => {
                  setTxType('Expense');
                  setLedgerAccount('Office & Admin A/c');
                }}
                className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer transition-colors ${
                  txType === 'Expense' && !/lorry|hire|broker|owner/i.test(ledgerAccount)
                    ? 'bg-rose-300 text-slate-950'
                    : 'bg-white/15 hover:bg-white/25 text-white'
                }`}
              >
                Office / Trip Expense
              </button>
              <button
                type="button"
                onClick={() => onOpenTab('bankImport')}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-cyan-300 hover:bg-cyan-200 text-slate-950 text-[11px] font-extrabold transition-colors cursor-pointer"
              >
                <Landmark className="w-3.5 h-3.5" />
                Auto Voucher (PDF / Excel)
              </button>
              {transactions.length === 0 && (
                <button
                  type="button"
                  disabled={seeding}
                  onClick={handleSeedDemo}
                  className="px-2.5 py-1 rounded bg-white/15 hover:bg-white/25 text-xs font-semibold text-white transition-colors cursor-pointer"
                >
                  {seeding ? 'Loading Sample Data...' : 'Load Sample DRC Data'}
                </button>
              )}
            </div>
          </div>

          <div className="p-4 grid grid-cols-1 md:grid-cols-3 gap-x-5 gap-y-3 text-xs">
            <div className="flex items-center gap-2">
              <label className="w-28 text-slate-700 font-medium shrink-0">Voucher No :</label>
              <input
                type="text"
                value={editingTxId ? editingTxCode : voucherNoOverride}
                onChange={(e) =>
                  editingTxId
                    ? setEditingTxCode(e.target.value.toUpperCase())
                    : setVoucherNoOverride(e.target.value.toUpperCase())
                }
                placeholder={`Auto (${nextSequentialVoucherNo})`}
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded border border-slate-300 bg-white text-slate-900 font-mono-num uppercase focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="flex items-center gap-2">
              <label className="w-28 text-slate-700 font-medium shrink-0">Income / Expense :</label>
              <SearchableSelect
                ariaLabel="Income or Expense Type"
                value={txType}
                onChange={(val) => setTxType(val as 'Income' | 'Expense')}
                options={['Income', 'Expense']}
                className="flex-1 min-w-0"
              />
            </div>

            <div className="flex items-center gap-2">
              <label className="w-24 text-slate-700 font-medium shrink-0">Narration (Auto) :</label>
              <input
                type="text"
                value={narrationManual ? narration : autoGeneratedNarration}
                onChange={(e) => {
                  setNarrationManual(true);
                  setNarration(e.target.value);
                }}
                placeholder="100% Automatic Accounting Narration"
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="flex items-center gap-2">
              <label className="w-28 text-slate-700 font-medium shrink-0">Expense / Account :</label>
              <EditableSearchSelect
                ariaLabel="Expense Head or Ledger Account"
                value={ledgerAccount}
                onChange={setLedgerAccount}
                options={ledgerHeadOptions}
                onAddOption={(val) => addDropdownItem(ownerUid, company, 'driverExpenses', val)}
                onEditOption={(oldVal, newVal) =>
                  editDropdownItem(ownerUid, company, 'driverExpenses', oldVal, newVal)
                }
                onDeleteOption={(val) => deleteDropdownItem(ownerUid, company, 'driverExpenses', val)}
                placeholder="Search or +Add Expense Head / Ledger A/c..."
                className="flex-1 min-w-0"
              />
            </div>

            <div className="flex items-center gap-2">
              <label className="w-24 text-slate-700 font-medium shrink-0">Payment Mode :</label>
              <SearchableSelect
                ariaLabel="Payment Mode"
                value={paymentMode}
                onChange={setPaymentMode}
                options={PAYMENT_MODE_OPTIONS}
                className="flex-1 min-w-0"
              />
            </div>

            <div className="flex items-start gap-2">
              <label className="w-28 text-slate-700 font-medium shrink-0 pt-1.5">Party Name :</label>
              <div className="flex-1 min-w-0">
                <RichEntityPicker<Party>
                  ariaLabel="Voucher Party Name"
                  value={partyName}
                  selectedId={selectedPartyId}
                  onChangeText={(nextText) => {
                    setPartyName(nextText);
                    const matches = parties.filter(
                      (p) => p.name.trim().toLowerCase() === nextText.trim().toLowerCase()
                    );
                    setSelectedPartyId(matches.length === 1 ? matches[0].id : '');
                  }}
                  onSelectEntity={(p) => {
                    setPartyName(p.name);
                    setSelectedPartyId(p.id);
                  }}
                  items={parties}
                  getId={(p) => p.id}
                  getValue={(p) => p.name}
                  getSearchText={(p) =>
                    `${p.name} ${p.gstin || ''} ${p.pan || ''} ${p.address || ''} ${p.phone || ''} ${p.partyType}`
                  }
                  renderTitle={(p) => p.name}
                  renderBadge={(p) => p.partyType}
                  renderDetails={(p) => formatPartyDetailsLine(p)}
                  placeholder="Search Party by Name, GSTIN, PAN, City or Mobile..."
                  required
                  quickPreview={(() => {
                    const clean = partyName.trim().toLowerCase();
                    if (!clean) return null;
                    const nameMatches = parties.filter(
                      (p) => p.name.trim().toLowerCase() === clean
                    );
                    const resolved =
                      (selectedPartyId ? parties.find((p) => p.id === selectedPartyId) : undefined) ||
                      (nameMatches.length === 1 ? nameMatches[0] : undefined) ||
                      nameMatches[0];
                    return (
                      <EntityQuickPreviewCard
                        kind="party"
                        party={resolved}
                        duplicateCount={nameMatches.length}
                        ambiguousSelected={nameMatches.length > 1 && !selectedPartyId}
                        compact
                      />
                    );
                  })()}
                />
              </div>
            </div>

            <div className="flex items-center gap-2">
              <label className="w-24 text-slate-700 font-medium shrink-0">UPI Ref ID :</label>
              <input
                type="text"
                value={upiRefId}
                onChange={(e) => setUpiRefId(e.target.value)}
                placeholder="e.g. 429811234567"
                className="flex-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white text-slate-900 font-mono-num focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="flex items-center gap-2">
              <label className="w-28 text-slate-700 font-medium shrink-0">UTR No. :</label>
              <input
                type="text"
                value={utrNo}
                onChange={(e) => setUtrNo(e.target.value.toUpperCase())}
                placeholder="e.g. PUNBH2611223344"
                className="flex-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white text-slate-900 font-mono-num focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="flex items-center gap-2">
              <label className="w-24 text-slate-700 font-medium shrink-0">Cheque No. :</label>
              <input
                type="text"
                value={chequeNo}
                onChange={(e) => setChequeNo(e.target.value)}
                placeholder="e.g. 004512"
                className="flex-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white text-slate-900 font-mono-num focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="flex items-center gap-2">
              <label className="w-28 text-slate-700 font-medium shrink-0">Amount :</label>
              <input
                type="number"
                step="0.01"
                min="1"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="50000"
                required
                className="flex-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white text-slate-900 font-mono-num focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="flex items-center gap-2">
              <label className="w-24 text-slate-700 font-medium shrink-0">Date :</label>
              <input
                type="date"
                value={txDate}
                onChange={(e) => setTxDate(e.target.value)}
                required
                className="flex-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white text-slate-900 font-mono-num focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="flex items-center gap-2">
              <label className="w-28 text-slate-700 font-medium shrink-0">TDS Deducted (₹) :</label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={tdsAmount}
                onChange={(e) => setTdsAmount(e.target.value)}
                placeholder="0.00 (194C TDS)"
                className="flex-1 px-2.5 py-1.5 rounded border border-slate-300 bg-white text-slate-900 font-mono-num focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>

            <div className="flex items-center gap-2 md:col-span-2">
              <label className="w-24 text-slate-700 font-medium shrink-0">Link CN / Truck :</label>
              <SearchableSelect
                ariaLabel="Link Voucher to CN or Truck"
                value={linkedCnNo}
                onChange={(nextCn) => {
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
                options={cnVoucherOptions}
                searchPlaceholder="Optional CN / Truck link..."
                className="flex-1 min-w-0"
              />
            </div>
          </div>

          {/* Multi-Bill Voucher Checkboxes (Unpaid / Partial Tax Invoices) */}
          {txType === 'Income' && partyUnpaidInvoices.length > 0 && (
            <div className="mx-4 mb-3 p-2.5 rounded-lg bg-blue-50/70 border border-blue-200 text-xs">
              <div className="flex items-center justify-between mb-1.5">
                <span className="font-extrabold text-blue-950">
                  Multi-Bill Settlement Checkboxes ({selectedInvoiceIds.length} Selected · {partyUnpaidInvoices.length} Pending)
                </span>
                {selectedInvoiceIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSelectedInvoiceIds([])}
                    className="text-[11px] font-bold text-blue-700 hover:underline cursor-pointer"
                  >
                    Clear Bills
                  </button>
                )}
              </div>
              <div className="max-h-28 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {partyUnpaidInvoices.slice(0, 20).map((inv) => {
                  const checked = selectedInvoiceIds.includes(inv.id);
                  const due = Math.max(0, Number(inv.grandTotal || 0) - Number(inv.paidAmount || 0) - Number(inv.tdsAmount || 0));
                  return (
                    <label
                      key={inv.id}
                      className={`flex items-center justify-between gap-2 px-2 py-1 rounded border cursor-pointer text-[11px] ${
                        checked
                          ? 'bg-emerald-50 border-emerald-400 text-emerald-950 font-bold'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 truncate">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleBillCheckbox(inv)}
                        />
                        <span className="font-mono-num font-bold">{inv.invoiceNo}</span>
                        <span className="truncate text-[10px] opacity-75">{inv.partyName}</span>
                      </span>
                      <span className="font-mono-num font-bold text-rose-700 shrink-0">
                        Due ₹{formatINR(due)}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {voucherMsg && (
            <div className="mx-4 mb-2 px-3 py-1.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-900 text-[11px] font-bold">
              {voucherMsg}
            </div>
          )}

          <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-end gap-1.5 mt-auto">
            <OrientationToggle
              value={voucherOrientation}
              onChange={setVoucherOrientation}
              compact
            />
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-gradient-to-b from-[#1976D2] to-[#0D47A1] hover:from-[#1565C0] hover:to-[#0A367A] text-white text-xs font-bold shadow-sm transition-colors cursor-pointer disabled:opacity-60"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving...' : editingTxId ? 'Update Save' : 'Save'}</span>
            </button>
            <button
              type="button"
              onClick={() => handleRectifyVoucher()}
              disabled={transactions.length === 0}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-amber-50 border border-amber-300 hover:bg-amber-100 text-amber-900 text-xs font-bold transition-colors cursor-pointer disabled:opacity-50"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>Saved List / Rectify</span>
            </button>
            <button
              type="button"
              onClick={() => void handlePrintTransactions()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-white border border-slate-300 hover:bg-slate-100 text-[#0D47A1] text-xs font-bold transition-colors cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Preview</span>
            </button>
            <button
              type="button"
              onClick={() => setVoucherCamOpen(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-amber-500 hover:bg-amber-400 text-slate-950 text-xs font-extrabold transition-colors cursor-pointer"
            >
              <ScanLine className="w-3.5 h-3.5" />
              <span>Interactive Scan Studio</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                const pdf = await buildTransactionsPdf();
                downloadPdfDirect(pdf);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Low-KB PDF</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                const pdf = await buildTransactionsPdf();
                printPdfDirect(pdf);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5 text-slate-700" />
              <span>Manual Print</span>
            </button>
            <button
              type="button"
              onClick={async () => {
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
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-green-600 hover:bg-green-700 text-white text-xs font-bold transition-colors cursor-pointer"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>WhatsApp PDF</span>
            </button>
            <button
              type="button"
              onClick={async () => {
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
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold transition-colors cursor-pointer"
            >
              <Mail className="w-3.5 h-3.5" />
              <span>Email PDF</span>
            </button>
            <button
              type="button"
              onClick={handleClear}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 text-xs font-semibold transition-colors cursor-pointer"
            >
              <Eraser className="w-3.5 h-3.5 text-amber-600" />
              <span>Clear</span>
            </button>
          </div>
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
