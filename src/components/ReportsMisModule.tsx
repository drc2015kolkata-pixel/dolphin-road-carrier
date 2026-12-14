import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BrainCircuit,
  Calculator,
  Download,
  Eye,
  FileSpreadsheet,
  FileText,
  Layers,
  Lock,
  Mail,
  MessageCircle,
  MessageSquare,
  PhoneCall,
  Printer,
  RefreshCw,
  ScanLine,
  Search,
  Send,
  ShieldAlert,
} from 'lucide-react';
import {
  BankReceiptRecord,
  CompanySettings,
  ConsignmentNote,
  Driver,
  DriveFolderName,
  Invoice,
  LogisticsInvoice,
  LorryHire,
  Party,
  StaffCommissionEntry,
  TransactionRecord,
  TripExpenseRecord,
  Vehicle,
} from '../types/erp';
import {
  computeInvoiceExtrasTotal,
  daysSinceDate,
  formatDateDDMMYYYY,
  formatINR,
  getDynamicFinancialYear,
  isAllFinancialYears,
  matchesSelectedFinancialYear,
  normalizeFyLabel,
  roundPaise,
  todayISO,
  tryResolveFinancialYearFromDate,
} from '../lib/formatters';
import { compareDocNumbersNaturally, dedupeAndSortConsignments } from '../lib/dedupeAndSort';
import { computeLorryNetPayable } from './LorryHirePodModule';
import {
  buildAutomaticNarration,
  extractPaymentMetadata,
  formatReferenceChain,
} from '../lib/paymentNarration';
import { getErpAuthHeaders, upsertDocument } from '../lib/firestoreStore';
import {
  downloadPdfDirect,
  generateBatchInvoicesPDF,
  GeneratedPdfResult,
  generateFoxproStatementPDF,
  generateGstRegisterPDF,
  generateTableReportPDF,
  printPdfDirect,
} from '../lib/pdfEngine';
import { FoxproStatementSpec } from '../lib/pdfBuilders';
import { PrintOrientation } from '../lib/printOrientation';
import {
  PRIORITY_CORRIDOR_REGIONS,
  buildEmailShareHref,
  buildOverdueBillMessage,
  buildPartyLoadFollowUpMessage,
  buildWhatsAppShareHref,
  getInvoicePendingDays,
  sharePdfDirect,
  triggerExternalShareLink,
} from '../lib/shareUtils';
import { useDebouncedValue } from '../hooks/useDebounce';
import { CameraPodQrScannerModal } from './CameraPodQrScannerModal';
import { OrientationToggle } from './OrientationToggle';
import { PaginatedDataTable, TableColumn } from './PaginatedDataTable';
import { GstFilingHubModule } from './GstFilingHubModule';
import { PdfStoreVaultPanel } from './PdfStoreVaultPanel';
import { EntityQuickPreviewCard, formatPartyDetailsLine } from './RichEntityPicker';
import { SearchableSelect } from './SearchableSelect';
import { TripProfitCalculatorPanel } from './TripProfitCalculatorPanel';

interface ReportsMisModuleProps {
  ownerUid: string;
  activeFy: string;
  isMasterAdmin: boolean;
  readOnly?: boolean;
  invoices: Invoice[];
  logisticsInvoices?: LogisticsInvoice[];
  lorryHires: LorryHire[];
  consignments: ConsignmentNote[];
  transactions: TransactionRecord[];
  bankReceipts?: BankReceiptRecord[];
  parties: Party[];
  drivers?: Driver[];
  vehicles?: Vehicle[];
  staffCommissions?: StaffCommissionEntry[];
  tripExpenses?: TripExpenseRecord[];
  company: CompanySettings;
  driveAccessToken?: string | null;
  onConnectDrive?: () => Promise<void>;
  initialSubTab?: ReportTab;
  onPreviewPdf: (pdf: GeneratedPdfResult, folder: DriveFolderName) => void;
  onShowConfirm: (opts: {
    title: string;
    description: string;
    confirmLabel: string;
    variant?: 'danger' | 'primary';
    onConfirm: () => Promise<void> | void;
  }) => void;
}

export type ReportTab =
  | 'gstRegister'
  | 'gstFilingHub'
  | 'pdfVault'
  | 'foxproStatements'
  | 'masterTripStatus'
  | 'invoiceRegister'
  | 'purchaseRegister'
  | 'partyOutstanding'
  | 'truckBrokerPayable'
  | 'cnWise'
  | 'lorryWise'
  | 'tripProfit'
  | 'aging'
  | 'partyFollowUp'
  | 'accountBook'
  | 'finalResults'
  | 'aiAdvisor';

type FoxproStatementKind =
  | 'party'
  | 'driver'
  | 'broker'
  | 'owner'
  | 'dailyTrip'
  | 'logisticsBill';

const downloadCsvRows = (fileName: string, headers: string[], rows: Array<Array<string | number>>) => {
  const esc = (v: string | number) => {
    const s = String(v ?? '');
    const safe = /^[=+@\t\r]/.test(s) ? `'${s}` : s;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const csv = `\uFEFF${[headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n')}`;
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
};

const ReportsMisModuleInner: React.FC<ReportsMisModuleProps> = ({
  ownerUid,
  activeFy,
  isMasterAdmin,
  readOnly = false,
  invoices,
  logisticsInvoices = [],
  lorryHires,
  consignments,
  transactions,
  bankReceipts = [],
  parties,
  drivers = [],
  vehicles = [],
  staffCommissions = [],
  tripExpenses = [],
  company,
  driveAccessToken = null,
  onConnectDrive,
  initialSubTab = 'gstRegister',
  onPreviewPdf,
  onShowConfirm,
}) => {
  const [tab, setTab] = useState<ReportTab>(initialSubTab);
  const [reportOrientation, setReportOrientation] = useState<PrintOrientation>('l');
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannedDocInfo, setScannedDocInfo] = useState<{ fileName: string; dataUrl: string } | null>(null);
  const [corridorFilter, setCorridorFilter] = useState<string>('ALL');
  const [statementKind, setStatementKind] = useState<FoxproStatementKind>('party');
  const [statementFilter, setStatementFilter] = useState('');
  const [tripDateFilter, setTripDateFilter] = useState('');
  const [tripDateFrom, setTripDateFrom] = useState('');
  const [tripDateTo, setTripDateTo] = useState('');
  const [dailyPodFilter, setDailyPodFilter] = useState<'ALL' | 'WITH_POD' | 'WITHOUT_POD'>('ALL');

  // Master Trip Status filters
  const [mtsFromDate, setMtsFromDate] = useState('');
  const [mtsToDate, setMtsToDate] = useState('');
  const [mtsPartyFilter, setMtsPartyFilter] = useState('');
  const [mtsBrokerFilter, setMtsBrokerFilter] = useState('');
  const [mtsDriverFilter, setMtsDriverFilter] = useState('');
  const [mtsPodFilter, setMtsPodFilter] = useState<'ALL' | 'WITH_POD' | 'WITHOUT_POD'>('ALL');

  // Invoice Register batch print state
  const [batchRange, setBatchRange] = useState<'1d' | '6m' | '1y' | 'custom'>('1y');
  const [batchFrom, setBatchFrom] = useState('');
  const [batchTo, setBatchTo] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);

  // Account Book & Final Results sub-tabs
  const [accountBookSubTab, setAccountBookSubTab] = useState<'partyLedger' | 'cashBankBook' | 'journalBook'>('partyLedger');
  const [finalResultsView, setFinalResultsView] = useState<'trialBalance' | 'incomeExp' | 'balanceSheet'>('trialBalance');

  useEffect(() => {
    const onReportsNavigate = (evt: Event) => {
      const detail = (evt as CustomEvent<{
        tab?: ReportTab;
        finalResultsView?: 'trialBalance' | 'incomeExp' | 'balanceSheet';
      }>).detail;
      if (!detail) return;
      if (detail.tab) setTab(detail.tab);
      if (detail.finalResultsView) setFinalResultsView(detail.finalResultsView);
    };
    window.addEventListener('drc:reports-navigate', onReportsNavigate);
    return () => window.removeEventListener('drc:reports-navigate', onReportsNavigate);
  }, []);

  // Unified Party Outstanding & Truck/Broker Payable controls
  const [outstandingFilterMode, setOutstandingFilterMode] = useState<'pending' | 'all' | 'overdue30'>('pending');
  const [truckBrokerView, setTruckBrokerView] = useState<'broker' | 'truck' | 'trip'>('broker');
  const [truckBrokerOnlyPending, setTruckBrokerOnlyPending] = useState<boolean>(true);

  const [selectedPartyLedger, setSelectedPartyLedger] = useState<string>('ALL');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 200);

  // AI MIS Advisor
  const [aiQuery, setAiQuery] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiAnswer, setAiAnswer] = useState<string | null>(null);

  const resolvedFyOpenings = useMemo(() => {
    const allMap = company.fyOpeningBalances || {};
    if (!isAllFinancialYears(activeFy)) {
      const key = normalizeFyLabel(activeFy);
      return { label: key, map: allMap[key] || {} };
    }
    const keys = Object.keys(allMap).sort((a, b) => {
      const ay = Number(a.match(/(\d{4})/)?.[1] || 9999);
      const by = Number(b.match(/(\d{4})/)?.[1] || 9999);
      return ay !== by ? ay - by : a.localeCompare(b);
    });
    const earliest = keys[0];
    return {
      label: earliest ? `Combined (Opening ${earliest})` : 'ALL FYs Combined',
      map: earliest ? allMap[earliest] || {} : {},
    };
  }, [company.fyOpeningBalances, activeFy]);

  // CN-Wise Income/Expense
  const cnWiseRows = useMemo(() => {
    const normCn = (s?: string) => String(s || '').trim().toUpperCase();
    const hireByCn = new Map<string, LorryHire>();
    lorryHires.forEach((h) => {
      const k = normCn(h.cnNo);
      if (k) hireByCn.set(k, h);
      (h.linkedCnNos || []).forEach((lcn) => {
        const lk = normCn(lcn);
        if (lk && !hireByCn.has(lk)) hireByCn.set(lk, h);
      });
    });

    const expenseByCn = new Map<string, number>();
    transactions.forEach((t) => {
      const isAutoLorryBalanceTx =
        t.ledgerAccount === 'Lorry Hire Payable A/c' &&
        (Boolean(t.linkedCnNo) || /^LH-/i.test(t.txCode || ''));
      const cnKey = normCn(t.linkedCnNo);
      if (t.txType === 'Expense' && cnKey && !isAutoLorryBalanceTx) {
        expenseByCn.set(cnKey, (expenseByCn.get(cnKey) || 0) + Number(t.amount || 0));
      }
    });

    return consignments.map((cn) => {
      const cnKey = normCn(cn.cnNo);
      const hire = cnKey ? hireByCn.get(cnKey) : undefined;
      const txExpenses = cnKey ? expenseByCn.get(cnKey) || 0 : 0;
      const hireExpense = hire
        ? Number(hire.hireAmount || 0) + Number(hire.detentionCharge || 0) + Number(hire.haltingCharge || 0)
        : 0;
      const expense = roundPaise(hireExpense + txExpenses);
      const income = Number(cn.totalFreight || 0);
      return {
        cnNo: cn.cnNo,
        cnDate: cn.cnDate,
        party: cn.consignorName,
        truckNo: cn.truckNo,
        route: `${cn.fromCity} → ${cn.toCity}`,
        income,
        expense,
        netMargin: roundPaise(income - expense),
        podStatus: hire ? (hire.podReceived ? 'POD Received' : 'POD Pending') : 'No Hire Entry',
      };
    });
  }, [consignments, lorryHires, transactions]);

  // Lorry-Wise Income/Expense
  const lorryWiseRows = useMemo(() => {
    const map = new Map<
      string,
      { truckNo: string; trips: number; freightIncome: number; hireExpense: number }
    >();
    const normTruckKey = (s?: string) => String(s || '').trim().toUpperCase().replace(/\s+/g, '') || 'UNKNOWN';
    consignments.forEach((cn) => {
      const k = normTruckKey(cn.truckNo);
      const label = String(cn.truckNo || '').trim().toUpperCase() || 'UNKNOWN';
      const cur = map.get(k) || { truckNo: label, trips: 0, freightIncome: 0, hireExpense: 0 };
      cur.trips += 1;
      cur.freightIncome = roundPaise(cur.freightIncome + Number(cn.totalFreight || 0));
      map.set(k, cur);
    });
    lorryHires.forEach((h) => {
      const k = normTruckKey(h.truckNo);
      const label = String(h.truckNo || '').trim().toUpperCase() || 'UNKNOWN';
      const cur = map.get(k) || { truckNo: label, trips: 0, freightIncome: 0, hireExpense: 0 };
      cur.hireExpense = roundPaise(
        cur.hireExpense + Number(h.hireAmount || 0) + Number(h.detentionCharge || 0) + Number(h.haltingCharge || 0)
      );
      map.set(k, cur);
    });
    return Array.from(map.values());
  }, [consignments, lorryHires]);

  // Party Payment Aging Report
  const agingRows = useMemo(() => {
    return invoices
      .filter((i) => i.finalized !== false && i.docKind !== 'Credit Note' && i.status !== 'Paid')
      .map((i) => {
        const outstanding = Math.max(
          0,
          roundPaise(Number(i.grandTotal || 0) - Number(i.paidAmount || 0) - Number(i.tdsAmount || 0))
        );
        const ageDays = daysSinceDate(i.invoiceDate);
        const bucket =
          ageDays <= 7
            ? '0–7 Days (Current)'
            : ageDays <= 30
            ? '8–30 Days'
            : ageDays <= 60
            ? '31–60 Days'
            : '60+ Days Critical';
        return {
          invoiceNo: i.invoiceNo,
          invoiceDate: i.invoiceDate,
          partyName: i.partyName,
          grandTotal: i.grandTotal,
          outstanding,
          ageDays,
          bucket,
        };
      })
      .filter((r) => r.outstanding > 0.5)
      .sort((a, b) => b.ageDays - a.ageDays);
  }, [invoices]);

  // Account Book (Ledger Summary with Carried-Forward FY Opening Balances)
  const accountBookRows = useMemo(() => {
    const fyOpenings = resolvedFyOpenings.map;
    const map = new Map<string, { party: string; debit: number; credit: number }>();
    const invoiceNoSet = new Set(
      invoices.map((i) => String(i.invoiceNo || '').trim().toUpperCase()).filter(Boolean)
    );
    parties.forEach((p) => {
      const cf = fyOpenings[p.name] || fyOpenings[p.id];
      const ob = cf ? Number(cf.amount || 0) : Number(p.openingBalance || 0);
      const bType = cf ? cf.balanceType : p.balanceType;
      map.set(p.name, {
        party: p.name,
        debit: bType === 'Dr' ? ob : 0,
        credit: bType === 'Cr' ? ob : 0,
      });
    });
    invoices.forEach((inv) => {
      if (inv.finalized === false) return;
      const cur = map.get(inv.partyName) || { party: inv.partyName, debit: 0, credit: 0 };
      if (inv.docKind === 'Credit Note') {
        cur.credit = roundPaise(cur.credit + Number(inv.grandTotal || 0));
      } else {
        cur.debit = roundPaise(cur.debit + Number(inv.grandTotal || 0));
        cur.credit = roundPaise(cur.credit + Number(inv.paidAmount || 0) + Number(inv.tdsAmount || 0));
      }
      map.set(inv.partyName, cur);
    });
    lorryHires.forEach((h) => {
      const ownerKey = (h.ownerName || '').trim();
      if (!ownerKey) return;
      const calc = computeLorryNetPayable({
        hireAmount: Number(h.hireAmount || 0),
        advancePaid: Number(h.advancePaid || 0),
        extraAdvanceAmt: Number(h.extraAdvanceAmt || 0),
        commissionAmount: Number(h.commissionAmount || 0),
        loadingCharge: Number(h.loadingCharge || 0),
        unloadingCharge: Number(h.unloadingCharge || 0),
        parkingCharge: Number(h.parkingCharge || 0),
        kataCharge: Number(h.kataCharge || 0),
        detentionCharge: Number(h.detentionCharge || 0),
        haltingCharge: Number(h.haltingCharge || 0),
        shortageCharge: Number(h.shortageCharge || 0),
        damageCharge: Number(h.damageCharge || 0),
        tdsAmount: Number(h.tdsAmount || 0),
      });
      const baseRem = Math.max(0, calc.balancePayable);
      const settledPaid = h.balancePaid
        ? Number(h.balancePaidAmt || baseRem)
        : Math.min(baseRem, Number(h.balancePaidAmt || 0));
      const paidAndDed = roundPaise(calc.totalDeductions + settledPaid);
      const cur = map.get(ownerKey) || { party: ownerKey, debit: 0, credit: 0 };
      cur.credit = roundPaise(cur.credit + calc.grossWithDetention);
      cur.debit = roundPaise(cur.debit + paidAndDed);
      map.set(ownerKey, cur);
    });
    transactions.forEach((tx) => {
      if (String((tx.extra_data as Record<string, unknown> | undefined)?.voucherKind || '') === 'Contra') return;
      const txInvTokens = [
        ...String(tx.linkedInvoiceNo || '')
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean),
        ...(Array.isArray(tx.extra_data?.linkedInvoiceNos)
          ? (tx.extra_data.linkedInvoiceNos as unknown[]).map((s) => String(s || '').trim().toUpperCase())
          : []),
      ];
      const isLinkedInvReceipt =
        tx.txType === 'Income' && txInvTokens.some((invNo) => invoiceNoSet.has(invNo));
      const isAutoLorryBalanceTx =
        tx.txType === 'Expense' &&
        tx.ledgerAccount === 'Lorry Hire Payable A/c' &&
        (Boolean(tx.linkedCnNo) || /^LH-/i.test(tx.txCode || ''));
      if (isLinkedInvReceipt || isAutoLorryBalanceTx) return;
      const cur = map.get(tx.partyName) || { party: tx.partyName, debit: 0, credit: 0 };
      if (tx.txType === 'Income') {
        cur.credit = roundPaise(cur.credit + Number(tx.amount || 0) + Number(tx.tdsAmount || 0));
      } else {
        cur.debit = roundPaise(cur.debit + Number(tx.amount || 0));
      }
      map.set(tx.partyName, cur);
    });
    return Array.from(map.values()).map((r) => ({
      ...r,
      netBalance: Math.round(Math.abs(r.debit - r.credit) * 100) / 100,
      side: r.debit >= r.credit ? ('Dr' as const) : ('Cr' as const),
    }));
  }, [parties, invoices, lorryHires, transactions, resolvedFyOpenings]);

  // Debounced search filters per tab
  const q = debouncedSearch.trim().toLowerCase();

  const filteredInvoices = useMemo(
    () =>
      q
        ? invoices.filter((i) =>
            `${i.invoiceNo} ${i.partyName} ${i.partyGstin || ''} ${i.status} ${i.branchCode || ''}`
              .toLowerCase()
              .includes(q)
          )
        : invoices,
    [invoices, q]
  );

  // G-S-T R-E-G-I-S-T-E-R Totals
  const gstRegisterTotals = useMemo(() => {
    return filteredInvoices.reduce(
      (acc, inv) => {
        if (inv.finalized === false) return acc;
        const sign = inv.docKind === 'Credit Note' ? -1 : 1;
        const freight = Number(inv.freightCharges || 0);
        const extras = computeInvoiceExtrasTotal(inv);
        const taxable = roundPaise(freight + extras);
        acc.freight = roundPaise(acc.freight + sign * freight);
        acc.taxable = roundPaise(acc.taxable + sign * taxable);
        acc.sgst = roundPaise(acc.sgst + sign * Number(inv.sgstAmt || 0));
        acc.cgst = roundPaise(acc.cgst + sign * Number(inv.cgstAmt || 0));
        acc.igst = roundPaise(acc.igst + sign * Number(inv.igstAmt || 0));
        acc.totGst = roundPaise(acc.totGst + sign * Number(inv.totalTax || 0));
        acc.grandTotal = roundPaise(acc.grandTotal + sign * Number(inv.grandTotal || 0));
        return acc;
      },
      { freight: 0, taxable: 0, sgst: 0, cgst: 0, igst: 0, totGst: 0, grandTotal: 0 }
    );
  }, [filteredInvoices]);

  const filteredHires = useMemo(
    () =>
      q
        ? lorryHires.filter((h) =>
            `${h.cnNo} ${h.truckNo} ${h.ownerName || ''} ${h.brokerName || ''} ${h.branchCode || ''}`
              .toLowerCase()
              .includes(q)
          )
        : lorryHires,
    [lorryHires, q]
  );

  const filteredCnWise = useMemo(
    () =>
      q
        ? cnWiseRows.filter((r) =>
            `${r.cnNo} ${r.party} ${r.truckNo} ${r.route}`.toLowerCase().includes(q)
          )
        : cnWiseRows,
    [cnWiseRows, q]
  );

  const filteredLorryWise = useMemo(
    () => (q ? lorryWiseRows.filter((l) => l.truckNo.toLowerCase().includes(q)) : lorryWiseRows),
    [lorryWiseRows, q]
  );

  const filteredAging = useMemo(
    () =>
      q
        ? agingRows.filter((a) =>
            `${a.invoiceNo} ${a.partyName} ${a.bucket}`.toLowerCase().includes(q)
          )
        : agingRows,
    [agingRows, q]
  );

  const filteredAccountBook = useMemo(
    () => (q ? accountBookRows.filter((r) => r.party.toLowerCase().includes(q)) : accountBookRows),
    [accountBookRows, q]
  );

  // Unified Party-wise Outstanding Report (Total Billed vs TDS vs Paid vs Pending across 0001/0002/selected FYs)
  const partyOutstandingAllRows = useMemo(() => {
    const fyOpenings = resolvedFyOpenings.map;
    const partyMetaByNorm = new Map<string, Party>();
    parties.forEach((p) => {
      const k = (p.name || '').trim().toLowerCase();
      if (k && !partyMetaByNorm.has(k)) partyMetaByNorm.set(k, p);
    });

    interface PartyAgg {
      key: string;
      partyName: string;
      gstin: string;
      phone: string;
      email: string;
      openingDr: number;
      openingCr: number;
      billCount: number;
      totalBilled: number;
      creditNotes: number;
      totalTds: number;
      totalPaid: number;
      oldestPendingDays: number;
      fySet: Set<string>;
      partyObj?: Party;
    }

    const aggMap = new Map<string, PartyAgg>();
    const ensureAgg = (rawName: string): PartyAgg => {
      const trimmed = (rawName || 'Unknown Party').trim();
      const key = trimmed.toLowerCase();
      const existing = aggMap.get(key);
      if (existing) return existing;
      const meta = partyMetaByNorm.get(key);
      const created: PartyAgg = {
        key,
        partyName: meta?.name || trimmed,
        gstin: meta?.gstin || '',
        phone: meta?.phone || '',
        email: meta?.email || '',
        openingDr: 0,
        openingCr: 0,
        billCount: 0,
        totalBilled: 0,
        creditNotes: 0,
        totalTds: 0,
        totalPaid: 0,
        oldestPendingDays: 0,
        fySet: new Set<string>(),
        partyObj: meta,
      };
      aggMap.set(key, created);
      return created;
    };

    parties.forEach((p) => {
      if (
        p.partyType === 'Broker' ||
        p.partyType === 'TruckOwner' ||
        p.partyType === 'Vendor'
      ) {
        return;
      }
      const agg = ensureAgg(p.name);
      const cf = fyOpenings[p.name] || fyOpenings[p.id];
      const ob = cf ? Number(cf.amount || 0) : Number(p.openingBalance || 0);
      const bType = cf ? cf.balanceType : p.balanceType;
      if (ob > 0) {
        if (bType === 'Dr') agg.openingDr += ob;
        else agg.openingCr += ob;
      }
    });

    const brTdsByInv = new Map<string, number>();
    bankReceipts
      .filter((r) => r.appliedToInvoice && r.matchedInvoiceNo && Number(r.tdsAmount || 0) > 0)
      .forEach((r) => {
        String(r.matchedInvoiceNo || '')
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
          .forEach((k) => {
            brTdsByInv.set(k, (brTdsByInv.get(k) || 0) + Number(r.tdsAmount || 0));
          });
      });

    const txTdsByInv = new Map<string, number>();
    transactions
      .filter((t) => t.txType === 'Income' && t.linkedInvoiceNo && Number(t.tdsAmount || 0) > 0)
      .forEach((t) => {
        const tokens = [
          ...String(t.linkedInvoiceNo || '')
            .split(',')
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean),
          ...(Array.isArray(t.extra_data?.linkedInvoiceNos)
            ? (t.extra_data.linkedInvoiceNos as unknown[]).map((s) => String(s || '').trim().toUpperCase())
            : []),
        ];
        tokens.forEach((k) => {
          txTdsByInv.set(k, (txTdsByInv.get(k) || 0) + Number(t.tdsAmount || 0) / Math.max(1, tokens.length));
        });
      });

    const invoiceNoSet = new Set<string>();
    invoices.forEach((inv) => {
      if (inv.finalized === false) return;
      const invKey = String(inv.invoiceNo || '').trim().toUpperCase();
      if (invKey) invoiceNoSet.add(invKey);
      const agg = ensureAgg(inv.partyName || 'Unknown Party');
      if (inv.partyGstin && !agg.gstin) agg.gstin = inv.partyGstin;
      const fyTag = inv.financialYear
        ? normalizeFyLabel(inv.financialYear)
        : tryResolveFinancialYearFromDate(inv.invoiceDate);
      if (fyTag && !isAllFinancialYears(fyTag)) agg.fySet.add(fyTag);

      const grand = Number(inv.grandTotal || 0);
      if (inv.docKind === 'Credit Note') {
        agg.creditNotes += grand;
        return;
      }

      agg.billCount += 1;
      agg.totalBilled += grand;

      const invExplicitTds = Number(inv.tdsAmount || 0);
      const linkedReceiptTds =
        invExplicitTds > 0 ? 0 : (txTdsByInv.get(invKey) || brTdsByInv.get(invKey) || 0);
      const effectiveTds = invExplicitTds > 0 ? invExplicitTds : linkedReceiptTds;
      const rawPaid = Number(inv.paidAmount || 0);
      // Legacy BankReceiptImport stored (cash + tds) in paidAmount when inv.tdsAmount was 0
      const cashPaid =
        invExplicitTds > 0 ? rawPaid : Math.max(0, roundPaise(rawPaid - linkedReceiptTds));

      agg.totalTds += effectiveTds;
      agg.totalPaid += cashPaid;

      const invPending =
        inv.status === 'Paid'
          ? 0
          : Math.max(0, roundPaise(grand - cashPaid - effectiveTds));
      if (invPending > 1) {
        const age = daysSinceDate(inv.invoiceDate);
        if (age > agg.oldestPendingDays) agg.oldestPendingDays = age;
      }
    });

    transactions.forEach((tx) => {
      if (String((tx.extra_data as Record<string, unknown> | undefined)?.voucherKind || '') === 'Contra') return;
      const txTokens = [
        ...String(tx.linkedInvoiceNo || '')
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean),
        ...(Array.isArray(tx.extra_data?.linkedInvoiceNos)
          ? (tx.extra_data.linkedInvoiceNos as unknown[]).map((s) => String(s || '').trim().toUpperCase())
          : []),
      ];
      const isLinkedInvReceipt =
        tx.txType === 'Income' && txTokens.some((k) => invoiceNoSet.has(k));
      const isAutoLorryBalanceTx =
        tx.txType === 'Expense' &&
        tx.ledgerAccount === 'Lorry Hire Payable A/c' &&
        (Boolean(tx.linkedCnNo) || /^LH-/i.test(tx.txCode || ''));
      if (isLinkedInvReceipt || isAutoLorryBalanceTx) return;
      if (!tx.partyName) return;
      // Only include standalone vouchers for customers/billing parties already tracked or Income receipts
      const key = tx.partyName.trim().toLowerCase();
      if (!aggMap.has(key) && tx.txType !== 'Income') return;
      const agg = ensureAgg(tx.partyName);
      if (tx.txType === 'Income') {
        agg.totalPaid += Number(tx.amount || 0);
        agg.totalTds += Number(tx.tdsAmount || 0);
      } else if (tx.txType === 'Expense') {
        agg.totalBilled += Number(tx.amount || 0);
      }
    });

    return Array.from(aggMap.values())
      .map((a) => {
        const netOpeningDr = roundPaise(a.openingDr - a.openingCr);
        const netPending = roundPaise(
          netOpeningDr + a.totalBilled - a.creditNotes - a.totalTds - a.totalPaid
        );
        return {
          key: a.key,
          partyName: a.partyName,
          gstin: a.gstin,
          phone: a.phone,
          email: a.email,
          billCount: a.billCount,
          fySummary: Array.from(a.fySet).sort().join(', ') || resolvedFyOpenings.label,
          openingDr: a.openingDr,
          openingCr: a.openingCr,
          totalBilled: roundPaise(a.totalBilled),
          creditNotes: roundPaise(a.creditNotes),
          totalTds: roundPaise(a.totalTds),
          totalPaid: roundPaise(a.totalPaid),
          netPending,
          oldestPendingDays: netPending > 1 ? a.oldestPendingDays : 0,
          partyObj: a.partyObj,
        };
      })
      .filter(
        (r) =>
          r.billCount > 0 ||
          r.openingDr > 0 ||
          r.openingCr > 0 ||
          r.totalPaid > 0 ||
          r.totalTds > 0 ||
          Math.abs(r.netPending) > 0.01
      )
      .sort((a, b) => b.netPending - a.netPending || b.totalBilled - a.totalBilled);
  }, [parties, invoices, bankReceipts, transactions, resolvedFyOpenings]);

  const filteredPartyOutstanding = useMemo(() => {
    return partyOutstandingAllRows.filter((r) => {
      if (outstandingFilterMode === 'pending' && r.netPending <= 1) return false;
      if (outstandingFilterMode === 'overdue30' && (r.netPending <= 1 || r.oldestPendingDays < 30)) {
        return false;
      }
      if (q) {
        return `${r.partyName} ${r.gstin} ${r.phone} ${r.fySummary}`.toLowerCase().includes(q);
      }
      return true;
    });
  }, [partyOutstandingAllRows, outstandingFilterMode, q]);

  const partyOutstandingTotals = useMemo(() => {
    return filteredPartyOutstanding.reduce(
      (acc, r) => {
        acc.bills += r.billCount;
        acc.billed = roundPaise(acc.billed + r.totalBilled);
        acc.tds = roundPaise(acc.tds + r.totalTds);
        acc.paid = roundPaise(acc.paid + r.totalPaid);
        acc.pending = roundPaise(acc.pending + Math.max(0, r.netPending));
        return acc;
      },
      { bills: 0, billed: 0, tds: 0, paid: 0, pending: 0 }
    );
  }, [filteredPartyOutstanding]);

  // Unified Truck / Broker Balance Payable Report
  const truckBrokerPayableSummary = useMemo(() => {
    const manualVoucherPaidByCn = new Map<string, number>();
    transactions.forEach((tx) => {
      if (
        tx.txType === 'Expense' &&
        tx.ledgerAccount === 'Lorry Hire Payable A/c' &&
        tx.linkedCnNo &&
        !/^LH-/i.test(tx.txCode || '')
      ) {
        const cnKey = tx.linkedCnNo.trim().toUpperCase();
        manualVoucherPaidByCn.set(
          cnKey,
          (manualVoucherPaidByCn.get(cnKey) || 0) + Number(tx.amount || 0)
        );
      }
    });

    const tripRows = lorryHires.map((h) => {
      const calc = computeLorryNetPayable({
        hireAmount: Number(h.hireAmount || 0),
        advancePaid: Number(h.advancePaid || 0),
        extraAdvanceAmt: Number(h.extraAdvanceAmt || 0),
        commissionAmount: Number(h.commissionAmount || 0),
        loadingCharge: Number(h.loadingCharge || 0),
        unloadingCharge: Number(h.unloadingCharge || 0),
        parkingCharge: Number(h.parkingCharge || 0),
        kataCharge: Number(h.kataCharge || 0),
        detentionCharge: Number(h.detentionCharge || 0),
        haltingCharge: Number(h.haltingCharge || 0),
        shortageCharge: Number(h.shortageCharge || 0),
        damageCharge: Number(h.damageCharge || 0),
        tdsAmount: Number(h.tdsAmount || 0),
      });
      const cnKey = String(h.cnNo || '').trim().toUpperCase();
      const manualPaid = manualVoucherPaidByCn.get(cnKey) || 0;
      const baseBalance = Math.max(0, calc.balancePayable);
      const partialPaid = roundPaise(manualPaid + Number(h.balancePaidAmt || 0));
      const balancePaidOut = h.balancePaid
        ? Number(h.balancePaidAmt || baseBalance)
        : Math.min(baseBalance, partialPaid);
      const netBalancePayable = h.balancePaid
        ? 0
        : Math.max(0, roundPaise(baseBalance - partialPaid));
      const partyLabel = (h.brokerName || h.ownerName || 'Direct Lorry Owner').trim();
      return {
        id: h.id,
        cnNo: h.cnNo,
        cnDate: h.cnDate || '',
        fy: h.financialYear
          ? normalizeFyLabel(h.financialYear)
          : tryResolveFinancialYearFromDate(h.cnDate),
        truckNo: (h.truckNo || 'UNKNOWN').trim().toUpperCase(),
        brokerOrOwner: partyLabel,
        ownerName: h.ownerName || '-',
        brokerName: h.brokerName || '-',
        route: `${h.fromCity || '-'} → ${h.toCity || '-'}`,
        grossHire: calc.grossWithDetention,
        advancesAndDed: calc.totalDeductions,
        tdsAmount: Number(h.tdsAmount || 0),
        balancePaidOut: roundPaise(balancePaidOut),
        netBalancePayable,
        podReceived: Boolean(h.podReceived),
        balancePaid: Boolean(h.balancePaid) || netBalancePayable <= 1,
      };
    });

    interface GroupAgg {
      key: string;
      name: string;
      secondary: string;
      trips: number;
      grossHire: number;
      advancesAndDed: number;
      balancePaidOut: number;
      netBalancePayable: number;
      podPendingCount: number;
      podReadyCount: number;
    }

    const brokerMap = new Map<string, GroupAgg>();
    const truckMap = new Map<string, GroupAgg>();

    tripRows.forEach((tr) => {
      const bKey = tr.brokerOrOwner.toLowerCase();
      const bCur = brokerMap.get(bKey) || {
        key: bKey,
        name: tr.brokerOrOwner,
        secondary: tr.truckNo,
        trips: 0,
        grossHire: 0,
        advancesAndDed: 0,
        balancePaidOut: 0,
        netBalancePayable: 0,
        podPendingCount: 0,
        podReadyCount: 0,
      };
      bCur.trips += 1;
      bCur.grossHire = roundPaise(bCur.grossHire + tr.grossHire);
      bCur.advancesAndDed = roundPaise(bCur.advancesAndDed + tr.advancesAndDed);
      bCur.balancePaidOut = roundPaise(bCur.balancePaidOut + tr.balancePaidOut);
      bCur.netBalancePayable = roundPaise(bCur.netBalancePayable + tr.netBalancePayable);
      if (tr.podReceived) bCur.podReadyCount += 1;
      else bCur.podPendingCount += 1;
      if (!bCur.secondary.includes(tr.truckNo) && bCur.trips <= 3) {
        bCur.secondary = `${bCur.secondary}, ${tr.truckNo}`;
      }
      brokerMap.set(bKey, bCur);

      const tKey = tr.truckNo.toLowerCase();
      const tCur = truckMap.get(tKey) || {
        key: tKey,
        name: tr.truckNo,
        secondary: tr.brokerOrOwner,
        trips: 0,
        grossHire: 0,
        advancesAndDed: 0,
        balancePaidOut: 0,
        netBalancePayable: 0,
        podPendingCount: 0,
        podReadyCount: 0,
      };
      tCur.trips += 1;
      tCur.grossHire = roundPaise(tCur.grossHire + tr.grossHire);
      tCur.advancesAndDed = roundPaise(tCur.advancesAndDed + tr.advancesAndDed);
      tCur.balancePaidOut = roundPaise(tCur.balancePaidOut + tr.balancePaidOut);
      tCur.netBalancePayable = roundPaise(tCur.netBalancePayable + tr.netBalancePayable);
      if (tr.podReceived) tCur.podReadyCount += 1;
      else tCur.podPendingCount += 1;
      truckMap.set(tKey, tCur);
    });

    const filterGroup = (list: GroupAgg[]) =>
      list
        .filter((r) => (!truckBrokerOnlyPending || r.netBalancePayable > 1))
        .filter((r) => (q ? `${r.name} ${r.secondary}`.toLowerCase().includes(q) : true))
        .sort((a, b) => b.netBalancePayable - a.netBalancePayable || b.grossHire - a.grossHire);

    const byBroker = filterGroup(Array.from(brokerMap.values()));
    const byTruck = filterGroup(Array.from(truckMap.values()));
    const byTrip = tripRows
      .filter((r) => (!truckBrokerOnlyPending || r.netBalancePayable > 1))
      .filter((r) =>
        q ? `${r.cnNo} ${r.truckNo} ${r.brokerOrOwner} ${r.route}`.toLowerCase().includes(q) : true
      )
      .sort((a, b) => b.netBalancePayable - a.netBalancePayable || (b.cnDate || '').localeCompare(a.cnDate || ''));

    const totals = byTrip.reduce(
      (acc, r) => {
        acc.trips += 1;
        acc.grossHire = roundPaise(acc.grossHire + r.grossHire);
        acc.advancesAndDed = roundPaise(acc.advancesAndDed + r.advancesAndDed);
        acc.balancePaidOut = roundPaise(acc.balancePaidOut + r.balancePaidOut);
        acc.netBalancePayable = roundPaise(acc.netBalancePayable + r.netBalancePayable);
        if (!r.podReceived && r.netBalancePayable > 1) acc.podLocked += 1;
        return acc;
      },
      { trips: 0, grossHire: 0, advancesAndDed: 0, balancePaidOut: 0, netBalancePayable: 0, podLocked: 0 }
    );

    return { byBroker, byTruck, byTrip, totals };
  }, [lorryHires, transactions, truckBrokerOnlyPending, q]);

  // Next-Gen Party Ledger Dropdown Options & Detailed Chronological Entries
  const partyLedgerOptions = useMemo(() => {
    const names = new Set<string>();
    parties.forEach((p) => p.name && names.add(p.name.trim()));
    invoices.forEach((i) => i.partyName && names.add(i.partyName.trim()));
    transactions.forEach((t) => t.partyName && names.add(t.partyName.trim()));
    lorryHires.forEach((h) => h.ownerName && names.add(h.ownerName.trim()));
    bankReceipts.forEach((b) => b.partyName && names.add(b.partyName.trim()));
    return Array.from(names).filter(Boolean).sort((a, b) => a.localeCompare(b));
  }, [parties, invoices, transactions, lorryHires, bankReceipts]);

  const partyLedgerSummary = useMemo(() => {
    const fyOpenings = resolvedFyOpenings.map;
    const target = selectedPartyLedger !== 'ALL' ? selectedPartyLedger.trim().toLowerCase() : null;
    const matchParty = (name?: string) => !target || (name || '').trim().toLowerCase() === target;

    const entries: Array<{
      id: string;
      date: string;
      voucherNo: string;
      partyName: string;
      type: 'Opening' | 'Bill' | 'Credit Note' | 'Debit Note' | 'Receipt' | 'LorryHire' | 'Voucher';
      paymentMode: string;
      upiRefId: string;
      utrNo: string;
      chequeNo: string;
      referenceChain: string;
      narration: string;
      debit: number;
      credit: number;
      tdsAmount: number;
      runningBalance: number;
      balanceSide: 'Dr' | 'Cr';
    }> = [];

    // 1. Opening balances
    if (target) {
      const p = parties.find((x) => x.name.trim().toLowerCase() === target);
      if (p) {
        const cf = fyOpenings[p.name] || fyOpenings[p.id];
        const ob = cf ? Number(cf.amount || 0) : Number(p.openingBalance || 0);
        const bType = cf ? cf.balanceType : p.balanceType;
        if (ob > 0) {
          entries.push({
            id: `ob_${p.id}`,
            date: '',
            voucherNo: 'OPENING',
            partyName: p.name,
            type: 'Opening',
            paymentMode: '-',
            upiRefId: '',
            utrNo: '',
            chequeNo: '',
            referenceChain: 'Carried Forward Opening Balance',
            narration: `Opening Balance b/f (${resolvedFyOpenings.label}) for ${p.name}`,
            debit: bType === 'Dr' ? ob : 0,
            credit: bType === 'Cr' ? ob : 0,
            tdsAmount: 0,
            runningBalance: 0,
            balanceSide: bType,
          });
        }
      }
    }

    // Track applied bank receipts & invoice-linked transactions so receipts aren't double-counted
    const receiptByInv = new Map<string, BankReceiptRecord[]>();
    bankReceipts
      .filter((r) => r.appliedToInvoice && matchParty(r.partyName))
      .forEach((r) => {
        String(r.matchedInvoiceNo || '')
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
          .forEach((k) => {
            const list = receiptByInv.get(k) || [];
            list.push(r);
            receiptByInv.set(k, list);
          });
      });

    const txByInv = new Map<string, TransactionRecord[]>();
    transactions
      .filter((t) => t.txType === 'Income' && matchParty(t.partyName))
      .forEach((t) => {
        const refs = new Set<string>([
          ...String(t.linkedInvoiceNo || '')
            .split(',')
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean),
          ...(Array.isArray(t.extra_data?.linkedInvoiceNos)
            ? (t.extra_data.linkedInvoiceNos as unknown[]).map((s) => String(s || '').trim().toUpperCase())
            : []),
        ]);
        refs.forEach((k) => {
          const list = txByInv.get(k) || [];
          list.push(t);
          txByInv.set(k, list);
        });
      });

    const postedTxIds = new Set<string>();
    const postedBrIds = new Set<string>();
    let totalBilled = 0;
    let totalReceived = 0;
    let totalTds = 0;

    // 2. Invoices / Debit Notes (Debit), Credit Notes (Credit), & Invoice Receipts (Credit)
    invoices
      .filter((inv) => inv.finalized !== false && matchParty(inv.partyName))
      .forEach((inv) => {
        const billAmt = Number(inv.grandTotal || 0);
        const isCreditNote = inv.docKind === 'Credit Note';
        if (!isCreditNote) totalBilled += billAmt;
        const cns = (inv.consignmentRows || []).map((c) => c.cnNo).filter(Boolean).slice(0, 3).join(', ');
        entries.push({
          id: `inv_${inv.id}`,
          date: inv.invoiceDate,
          voucherNo: inv.invoiceNo,
          partyName: inv.partyName,
          type: isCreditNote ? 'Credit Note' : inv.docKind === 'Debit Note' ? 'Debit Note' : 'Bill',
          paymentMode: isCreditNote ? 'Credit Note' : 'Credit Bill',
          upiRefId: '',
          utrNo: '',
          chequeNo: '',
          referenceChain: inv.invoiceNo,
          narration: isCreditNote
            ? `Credit Note ${inv.invoiceNo} issued to ${inv.partyName}${inv.againstInvoiceNo ? ` against ${inv.againstInvoiceNo}` : ''}`
            : buildAutomaticNarration({
                txType: 'Bill',
                partyName: inv.partyName,
                amount: billAmt,
                linkedInvoiceNo: inv.invoiceNo,
                linkedCnNo: cns || undefined,
              }),
          debit: isCreditNote ? 0 : billAmt,
          credit: isCreditNote ? billAmt : 0,
          tdsAmount: 0,
          runningBalance: 0,
          balanceSide: isCreditNote ? 'Cr' : 'Dr',
        });

        const invKey = String(inv.invoiceNo || '').trim().toUpperCase();
        const matchedTxs = txByInv.get(invKey) || [];
        const matchedBrs = receiptByInv.get(invKey) || [];
        let coveredCredit = 0;

        if (matchedTxs.length > 0) {
          matchedTxs.forEach((tx, idx) => {
            const br = matchedBrs[idx];
            const netAmt = Number(tx.amount || 0);
            const tdsAmt = Number(tx.tdsAmount ?? br?.tdsAmount ?? 0);
            coveredCredit += netAmt + tdsAmt;
            if (postedTxIds.has(tx.id)) return;
            postedTxIds.add(tx.id);
            const meta = extractPaymentMetadata({
              description: tx.narration || br?.narration || '',
              referenceNo: tx.utrNo || tx.upiRefId || tx.chequeNo || tx.referenceNo || br?.referenceNo || '',
              rawMode: tx.paymentMode || br?.paymentMode,
            });
            const mode = tx.paymentMode || br?.paymentMode || meta.paymentMode;
            const upiRefId = tx.upiRefId || br?.upiRefId || meta.upiRefId || '';
            const utrNo = tx.utrNo || br?.utrNo || meta.utrNo || '';
            const chequeNo = tx.chequeNo || br?.chequeNo || meta.chequeNo || '';
            const linkedLabel =
              Array.isArray(tx.extra_data?.linkedInvoiceNos)
                ? (tx.extra_data.linkedInvoiceNos as string[]).join(', ')
                : tx.linkedInvoiceNo || inv.invoiceNo;
            const chain = formatReferenceChain({
              upiRefId,
              utrNo,
              chequeNo,
              referenceNo: tx.referenceNo || br?.referenceNo,
            });
            totalReceived += netAmt;
            totalTds += tdsAmt;
            entries.push({
              id: `tx_${tx.id}`,
              date: tx.txDate,
              voucherNo: tx.txCode || inv.invoiceNo,
              partyName: tx.partyName,
              type: 'Receipt',
              paymentMode: mode,
              upiRefId,
              utrNo,
              chequeNo,
              referenceChain: chain,
              narration:
                tx.narration ||
                buildAutomaticNarration({
                  txType: 'Income',
                  partyName: tx.partyName,
                  amount: netAmt,
                  tdsAmount: tdsAmt,
                  paymentMode: mode,
                  upiRefId,
                  utrNo,
                  chequeNo,
                  linkedInvoiceNo: linkedLabel,
                }),
              debit: 0,
              credit: roundPaise(netAmt + tdsAmt),
              tdsAmount: tdsAmt,
              runningBalance: 0,
              balanceSide: 'Cr',
            });
          });
        } else if (matchedBrs.length > 0) {
          matchedBrs.forEach((br) => {
            const netAmt = Number(br.creditAmount || 0);
            const tdsAmt = Number(br.tdsAmount || 0);
            coveredCredit += netAmt + tdsAmt;
            if (postedBrIds.has(br.id)) return;
            postedBrIds.add(br.id);
            const meta = extractPaymentMetadata({
              description: br.narration || br.description,
              referenceNo: br.referenceNo,
              rawMode: br.paymentMode,
            });
            const mode = br.paymentMode || meta.paymentMode;
            const upiRefId = br.upiRefId || meta.upiRefId || '';
            const utrNo = br.utrNo || meta.utrNo || '';
            const chequeNo = br.chequeNo || meta.chequeNo || '';
            totalReceived += netAmt;
            totalTds += tdsAmt;
            entries.push({
              id: `br_${br.id}`,
              date: br.receiptDate,
              voucherNo: utrNo || upiRefId || chequeNo || br.referenceNo || inv.invoiceNo,
              partyName: inv.partyName,
              type: 'Receipt',
              paymentMode: mode,
              upiRefId,
              utrNo,
              chequeNo,
              referenceChain: formatReferenceChain({
                upiRefId,
                utrNo,
                chequeNo,
                referenceNo: br.referenceNo,
              }),
              narration: buildAutomaticNarration({
                txType: 'Income',
                partyName: inv.partyName,
                amount: netAmt,
                tdsAmount: tdsAmt,
                paymentMode: mode,
                upiRefId,
                utrNo,
                chequeNo,
                linkedInvoiceNo: inv.invoiceNo,
              }),
              debit: 0,
              credit: roundPaise(netAmt + tdsAmt),
              tdsAmount: tdsAmt,
              runningBalance: 0,
              balanceSide: 'Cr',
            });
          });
        }

        const remainderPaid = roundPaise(Math.max(0, Number(inv.paidAmount || 0) - coveredCredit));
        if (remainderPaid > 0.01) {
          totalReceived = roundPaise(totalReceived + remainderPaid);
          entries.push({
            id: `inv_paid_${inv.id}`,
            date: inv.invoiceDate,
            voucherNo: inv.invoiceNo,
            partyName: inv.partyName,
            type: 'Receipt',
            paymentMode: 'Bank Transfer',
            upiRefId: '',
            utrNo: '',
            chequeNo: '',
            referenceChain: `Against ${inv.invoiceNo}`,
            narration: buildAutomaticNarration({
              txType: 'Income',
              partyName: inv.partyName,
              amount: remainderPaid,
              paymentMode: 'Bank Transfer',
              linkedInvoiceNo: inv.invoiceNo,
            }),
            debit: 0,
            credit: remainderPaid,
            tdsAmount: 0,
            runningBalance: 0,
            balanceSide: 'Cr',
          });
        }

        const invTds = Number(inv.tdsAmount || 0);
        const receiptAlreadyPostedTds =
          matchedTxs.some((t) => Number(t.tdsAmount || 0) > 0) ||
          matchedBrs.some((b) => Number(b.tdsAmount || 0) > 0);
        if (invTds > 0.01 && !receiptAlreadyPostedTds) {
          totalTds += invTds;
          entries.push({
            id: `inv_tds_${inv.id}`,
            date: inv.invoiceDate,
            voucherNo: `TDS/${inv.invoiceNo}`,
            partyName: inv.partyName,
            type: 'Voucher',
            paymentMode: 'Sec 194C TDS',
            upiRefId: '',
            utrNo: '',
            chequeNo: '',
            referenceChain: `TDS @ ${inv.tdsRatePct || 2}% on ${inv.invoiceNo}`,
            narration: `Sec 194C TDS Deducted by ${inv.partyName} against Bill ${inv.invoiceNo}`,
            debit: 0,
            credit: invTds,
            tdsAmount: invTds,
            runningBalance: 0,
            balanceSide: 'Cr',
          });
        }
      });

    // 3. Unlinked / standalone / cross-year transactions
    const invoiceNoSet = new Set(
      invoices.map((i) => String(i.invoiceNo || '').trim().toUpperCase()).filter(Boolean)
    );
    transactions
      .filter((tx) => matchParty(tx.partyName))
      .forEach((tx) => {
        if (postedTxIds.has(tx.id)) return;
        const txInvTokens = [
          ...String(tx.linkedInvoiceNo || '')
            .split(',')
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean),
          ...(Array.isArray(tx.extra_data?.linkedInvoiceNos)
            ? (tx.extra_data.linkedInvoiceNos as unknown[]).map((s) => String(s || '').trim().toUpperCase())
            : []),
        ];
        const isLinkedInvReceipt =
          tx.txType === 'Income' && txInvTokens.some((invNo) => invoiceNoSet.has(invNo));
        const isAutoLorryBalanceTx =
          tx.txType === 'Expense' &&
          tx.ledgerAccount === 'Lorry Hire Payable A/c' &&
          (Boolean(tx.linkedCnNo) || /^LH-/i.test(tx.txCode || ''));
        if (isLinkedInvReceipt || isAutoLorryBalanceTx) return;

        const amt = Number(tx.amount || 0);
        const tdsAmt = Number(tx.tdsAmount || 0);
        const meta = extractPaymentMetadata({
          description: tx.narration || '',
          referenceNo: tx.utrNo || tx.upiRefId || tx.chequeNo || tx.referenceNo || '',
          rawMode: tx.paymentMode,
        });
        const mode = tx.paymentMode || meta.paymentMode;
        const upiRefId = tx.upiRefId || meta.upiRefId || '';
        const utrNo = tx.utrNo || meta.utrNo || '';
        const chequeNo = tx.chequeNo || meta.chequeNo || '';
        if (tx.txType === 'Income') {
          totalReceived += amt;
          totalTds += tdsAmt;
        }
        entries.push({
          id: `vch_${tx.id}`,
          date: tx.txDate,
          voucherNo: tx.txCode || '-',
          partyName: tx.partyName,
          type: 'Voucher',
          paymentMode: mode,
          upiRefId,
          utrNo,
          chequeNo,
          referenceChain: formatReferenceChain({
            upiRefId,
            utrNo,
            chequeNo,
            referenceNo: tx.referenceNo,
          }),
          narration:
            tx.narration ||
            buildAutomaticNarration({
              txType: tx.txType,
              partyName: tx.partyName,
              amount: amt,
              tdsAmount: tdsAmt,
              paymentMode: mode,
              upiRefId,
              utrNo,
              chequeNo,
              linkedInvoiceNo: tx.linkedInvoiceNo,
              linkedCnNo: tx.linkedCnNo,
              ledgerAccount: tx.ledgerAccount,
            }),
          debit: tx.txType === 'Expense' ? amt : 0,
          credit: tx.txType === 'Income' ? roundPaise(amt + tdsAmt) : 0,
          tdsAmount: tdsAmt,
          runningBalance: 0,
          balanceSide: tx.txType === 'Expense' ? 'Dr' : 'Cr',
        });
      });

    // 4. Lorry Hire entries (when viewing a Truck Owner or ALL)
    lorryHires
      .filter((h) => matchParty(h.ownerName))
      .forEach((h) => {
        if (!h.ownerName) return;
        const calc = computeLorryNetPayable({
          hireAmount: Number(h.hireAmount || 0),
          advancePaid: Number(h.advancePaid || 0),
          extraAdvanceAmt: Number(h.extraAdvanceAmt || 0),
          commissionAmount: Number(h.commissionAmount || 0),
          loadingCharge: Number(h.loadingCharge || 0),
          unloadingCharge: Number(h.unloadingCharge || 0),
          parkingCharge: Number(h.parkingCharge || 0),
          kataCharge: Number(h.kataCharge || 0),
          detentionCharge: Number(h.detentionCharge || 0),
          haltingCharge: Number(h.haltingCharge || 0),
          shortageCharge: Number(h.shortageCharge || 0),
          damageCharge: Number(h.damageCharge || 0),
          tdsAmount: Number(h.tdsAmount || 0),
        });
        const baseRem = Math.max(0, calc.balancePayable);
        const settledPaid = h.balancePaid
          ? Number(h.balancePaidAmt || baseRem)
          : Math.min(baseRem, Number(h.balancePaidAmt || 0));
        const paidTotal = roundPaise(calc.totalDeductions + settledPaid);
        entries.push({
          id: `lh_${h.id}`,
          date: h.cnDate || '',
          voucherNo: h.cnNo,
          partyName: h.ownerName,
          type: 'LorryHire',
          paymentMode: h.paymentMode || 'NEFT',
          upiRefId: '',
          utrNo: h.paymentRef || '',
          chequeNo: '',
          referenceChain: formatReferenceChain({
            utrNo: h.paymentRef,
            referenceNo: h.truckNo,
          }),
          narration: buildAutomaticNarration({
            txType: 'LorryHire',
            partyName: h.ownerName,
            amount: calc.grossWithDetention,
            paymentMode: h.paymentMode || 'NEFT',
            utrNo: h.paymentRef,
            linkedCnNo: h.cnNo,
          }),
          debit: paidTotal,
          credit: calc.grossWithDetention,
          tdsAmount: Number(h.tdsAmount || 0),
          runningBalance: 0,
          balanceSide: 'Cr',
        });
      });

    entries.sort((a, b) => {
      if (a.type === 'Opening' && b.type !== 'Opening') return -1;
      if (b.type === 'Opening' && a.type !== 'Opening') return 1;
      return (a.date || '').localeCompare(b.date || '');
    });

    let signedBal = 0;
    const withRunning = entries.map((e) => {
      signedBal = roundPaise(signedBal + e.debit - e.credit);
      return {
        ...e,
        runningBalance: roundPaise(Math.abs(signedBal)),
        balanceSide: (signedBal >= 0 ? 'Dr' : 'Cr') as 'Dr' | 'Cr',
      };
    });

    // When ALL parties are viewed, mirror accountBookRows totals if party opening balances exist
    const bookAgg = accountBookRows.reduce(
      (acc, r) => ({
        dr: roundPaise(acc.dr + r.debit),
        cr: roundPaise(acc.cr + r.credit),
      }),
      { dr: 0, cr: 0 }
    );
    const finalNet = target
      ? Math.round(Math.abs(signedBal) * 100) / 100
      : Math.round(Math.abs(bookAgg.dr - bookAgg.cr) * 100) / 100;
    const finalSide: 'Dr' | 'Cr' = target
      ? signedBal >= 0
        ? 'Dr'
        : 'Cr'
      : bookAgg.dr >= bookAgg.cr
      ? 'Dr'
      : 'Cr';

    return {
      entries: withRunning,
      totalBilled: Math.round(totalBilled * 100) / 100,
      totalReceived: Math.round(totalReceived * 100) / 100,
      totalTds: Math.round(totalTds * 100) / 100,
      netBalance: finalNet,
      netSide: finalSide,
    };
  }, [
    selectedPartyLedger,
    parties,
    invoices,
    transactions,
    bankReceipts,
    lorryHires,
    company.fyOpeningBalances,
    activeFy,
    accountBookRows,
  ]);

  // Build FoxPro Statement Specification dynamically for the 6 Statements
  const activeStatementSpec = useMemo<FoxproStatementSpec>(() => {
    const f = (statementFilter || search).trim().toLowerCase();

    if (statementKind === 'party') {
      const list = invoices.filter((inv) =>
        inv.finalized !== false &&
        (f ? `${inv.partyName} ${inv.invoiceNo} ${inv.partyGstin || ''}`.toLowerCase().includes(f) : true)
      );
      const totBill = roundPaise(
        list.reduce((s, i) => s + (i.docKind === 'Credit Note' ? -Number(i.grandTotal || 0) : Number(i.grandTotal || 0)), 0)
      );
      const totPaid = roundPaise(list.reduce((s, i) => s + Number(i.paidAmount || 0), 0));
      const invExplicitTdsSum = roundPaise(list.reduce((s, i) => s + Number(i.tdsAmount || 0), 0));
      const brTdsSum = bankReceipts
        .filter((r) =>
          f ? `${r.partyName || ''} ${r.matchedInvoiceNo || ''}`.toLowerCase().includes(f) : true
        )
        .reduce((s, r) => s + Number(r.tdsAmount || 0), 0);
      const totTds = invExplicitTdsSum > 0 ? invExplicitTdsSum : roundPaise(brTdsSum);
      const totBal = Math.max(
        0,
        roundPaise(
          list.reduce((s, i) => {
            if (i.docKind === 'Credit Note') return s - Number(i.grandTotal || 0);
            if (i.status === 'Paid') return s;
            return s + Math.max(0, roundPaise(Number(i.grandTotal || 0) - Number(i.paidAmount || 0) - Number(i.tdsAmount || 0)));
          }, 0)
        )
      );
      return {
        title: 'P-A-R-T-Y   S-T-A-T-E-M-E-N-T   /   B-I-L-L   L-E-D-G-E-R',
        subtitle: `FY: ${activeFy} · Filter: ${statementFilter || 'All Parties'} · Bills: ${list.length}`,
        fileName: `Party_Statement_${todayISO()}.pdf`,
        orientation: 'l',
        summaryLines: [
          { label: 'Total Billed', value: `Rs. ${formatINR(totBill)}` },
          { label: 'Total Received', value: `Rs. ${formatINR(invExplicitTdsSum > 0 ? totPaid : Math.max(0, totPaid - totTds))}` },
          { label: 'Total TDS Deducted', value: `Rs. ${formatINR(totTds)}` },
          { label: 'Net Balance Due', value: `Rs. ${formatINR(totBal)}` },
        ],
        columns: [
          { label: 'S.NO', widthPct: 6, align: 'center' },
          { label: 'BILL NO / DATE', widthPct: 16, align: 'left' },
          { label: 'PARTY NAME / AUTO NARRATION & REF', widthPct: 34, align: 'left' },
          { label: 'BILL AMOUNT', widthPct: 15, align: 'right' },
          { label: 'PAID + TDS', widthPct: 15, align: 'right' },
          { label: 'BALANCE DUE', widthPct: 14, align: 'right' },
        ],
        rows: list.map((inv, idx) => {
          const isCredit = inv.docKind === 'Credit Note';
          const invTds = Number(inv.tdsAmount || 0);
          const bal = isCredit
            ? 0
            : inv.status === 'Paid'
            ? 0
            : Math.max(0, roundPaise(Number(inv.grandTotal || 0) - Number(inv.paidAmount || 0) - invTds));
          const normInvNo = String(inv.invoiceNo || '').trim().toUpperCase();
          const linkedTx = transactions.find((t) => {
            if (String(t.linkedInvoiceNo || '').trim().toUpperCase() === normInvNo) return true;
            return Array.isArray(t.extra_data?.linkedInvoiceNos)
              ? (t.extra_data.linkedInvoiceNos as unknown[]).some(
                  (x) => String(x || '').trim().toUpperCase() === normInvNo
                )
              : false;
          });
          const linkedBr = bankReceipts.find(
            (b) => String(b.matchedInvoiceNo || '').trim().toUpperCase() === normInvNo
          );
          const refChain = linkedTx || linkedBr
            ? formatReferenceChain({
                upiRefId: linkedTx?.upiRefId || linkedBr?.upiRefId,
                utrNo: linkedTx?.utrNo || linkedBr?.utrNo,
                chequeNo: linkedTx?.chequeNo || linkedBr?.chequeNo,
                referenceNo: linkedTx?.referenceNo || linkedBr?.referenceNo,
              })
            : inv.partyGstin || (inv.billingCountry || 'India');
          const shownTds = invTds > 0 ? invTds : Number(linkedBr?.tdsAmount || 0);
          return {
            line1: [
              String(idx + 1),
              inv.invoiceNo,
              inv.partyName,
              formatINR(inv.grandTotal),
              formatINR(Number(inv.paidAmount || 0) + invTds),
              formatINR(bal),
            ],
            line2: [
              '',
              formatDateDDMMYYYY(inv.invoiceDate),
              refChain,
              `Tax: ${formatINR(inv.totalTax || 0)}`,
              shownTds > 0 ? `TDS: ${formatINR(shownTds)} · ${inv.status}` : inv.status,
              inv.dueDate ? `Due ${formatDateDDMMYYYY(inv.dueDate)}` : '-',
            ],
          };
        }),
        totalsLabel: 'TOTAL IN RUPEES :',
        totalsLine1: ['', '', '', formatINR(totBill), formatINR(totPaid + invExplicitTdsSum), formatINR(totBal)],
        totalAmountForWords: totBal > 0 ? totBal : totBill,
      };
    }

    if (statementKind === 'driver') {
      const driverTrips = consignments.filter((cn) =>
        f
          ? `${cn.driverName || ''} ${cn.driverDlNo || ''} ${cn.truckNo} ${cn.cnNo}`.toLowerCase().includes(f)
          : Boolean(cn.driverName || cn.driverDlNo)
      );
      const totFrt = driverTrips.reduce((s, c) => s + Number(c.totalFreight || 0), 0);
      const drvFallback = drivers.filter((d) =>
        f ? `${d.name} ${d.dlNo} ${d.phone || ''}`.toLowerCase().includes(f) : true
      );
      const useDriverTrips = driverTrips.length > 0;
      return {
        title: 'D-R-I-V-E-R   S-T-A-T-E-M-E-N-T   &   T-R-I-P   S-U-M-M-A-R-Y',
        subtitle: `FY: ${activeFy} · Driver: ${statementFilter || 'All Drivers'}`,
        fileName: `Driver_Statement_${todayISO()}.pdf`,
        orientation: 'l',
        columns: useDriverTrips
          ? [
              { label: 'S.NO', widthPct: 6, align: 'center' },
              { label: 'C/N NO / DATE', widthPct: 16, align: 'left' },
              { label: 'DRIVER NAME / D/L NO', widthPct: 26, align: 'left' },
              { label: 'TRUCK / ROUTE', widthPct: 30, align: 'left' },
              { label: 'WT (MT) / PKGS', widthPct: 11, align: 'right' },
              { label: 'FREIGHT (INR)', widthPct: 11, align: 'right' },
            ]
          : [
              { label: 'S.NO', widthPct: 7, align: 'center' },
              { label: 'DRIVER NAME / PHONE', widthPct: 28, align: 'left' },
              { label: 'D/L NO / EXPIRY', widthPct: 24, align: 'left' },
              { label: 'AADHAAR / PAN', widthPct: 20, align: 'left' },
              { label: 'BANK ACCOUNT / IFSC', widthPct: 21, align: 'left' },
            ],
        rows: useDriverTrips
          ? driverTrips.map((cn, idx) => ({
              line1: [
                String(idx + 1),
                cn.cnNo,
                cn.driverName || '-',
                cn.truckNo,
                `${Number(cn.nettWeight || 0).toFixed(2)} MT`,
                formatINR(cn.totalFreight),
              ],
              line2: [
                '',
                formatDateDDMMYYYY(cn.cnDate),
                `D/L: ${cn.driverDlNo || '-'}`,
                `${cn.fromCity} -> ${cn.toCity}`,
                cn.packages || '-',
                cn.ownerName || '',
              ],
            }))
          : drvFallback.map((d, idx) => ({
              line1: [
                String(idx + 1),
                d.name,
                d.dlNo,
                `UID: ${d.aadhaarNo || '-'}`,
                `${d.bankName || '-'} · ${d.bankAccountNo || '-'}`,
              ],
              line2: [
                '',
                d.phone || '-',
                `Exp: ${formatDateDDMMYYYY(d.dlExpiry)}`,
                `PAN: ${d.panNo || '-'}`,
                d.bankIfsc || '-',
              ],
            })),
        ...(useDriverTrips
          ? {
              totalsLabel: 'TOTAL IN RUPEES :',
              totalsLine1: ['', '', '', '', '', formatINR(totFrt)],
              totalAmountForWords: totFrt,
            }
          : {}),
      };
    }

    if (statementKind === 'broker') {
      const list = lorryHires.filter((h) => {
        const hasBroker = Boolean(h.brokerName) || (h.advances || []).some((a) => a.payeeType === 'Broker');
        if (!f) return hasBroker || lorryHires.length > 0;
        return `${h.brokerName || ''} ${h.cnNo} ${h.truckNo}`.toLowerCase().includes(f);
      });
      const brokerCalcs = list.map((h) => {
        const calc = computeLorryNetPayable({
          hireAmount: Number(h.hireAmount || 0),
          advancePaid: Number(h.advancePaid || 0),
          extraAdvanceAmt: Number(h.extraAdvanceAmt || 0),
          commissionAmount: Number(h.commissionAmount || 0),
          loadingCharge: Number(h.loadingCharge || 0),
          unloadingCharge: Number(h.unloadingCharge || 0),
          parkingCharge: Number(h.parkingCharge || 0),
          kataCharge: Number(h.kataCharge || 0),
          detentionCharge: Number(h.detentionCharge || 0),
          haltingCharge: Number(h.haltingCharge || 0),
          shortageCharge: Number(h.shortageCharge || 0),
          damageCharge: Number(h.damageCharge || 0),
          tdsAmount: Number(h.tdsAmount || h.payTdsAmt || 0),
        });
        const netRem = h.balancePaid
          ? 0
          : Math.max(0, roundPaise(calc.balancePayable - Number(h.balancePaidAmt || 0)));
        return { h, calc, netRem };
      });
      const sumHire = roundPaise(brokerCalcs.reduce((s, r) => s + r.calc.grossWithDetention, 0));
      const sumAdvAndDed = roundPaise(brokerCalcs.reduce((s, r) => s + r.calc.totalDeductions, 0));
      const sumBal = roundPaise(brokerCalcs.reduce((s, r) => s + r.netRem, 0));
      return {
        title: 'B-R-O-K-E-R   S-T-A-T-E-M-E-N-T   &   H-I-R-E   L-E-D-G-E-R',
        subtitle: `FY: ${activeFy} · Broker: ${statementFilter || 'All Brokers'} · Trips: ${list.length}`,
        fileName: `Broker_Statement_${todayISO()}.pdf`,
        orientation: 'l',
        columns: [
          { label: 'S.NO', widthPct: 6, align: 'center' },
          { label: 'CN NO / DATE', widthPct: 15, align: 'left' },
          { label: 'BROKER / TRUCK NO', widthPct: 27, align: 'left' },
          { label: 'GROSS HIRE', widthPct: 14, align: 'right' },
          { label: 'ADVANCE + DED.', widthPct: 19, align: 'right' },
          { label: 'NET PAYABLE', widthPct: 19, align: 'right' },
        ],
        rows: brokerCalcs.map(({ h, calc, netRem }, idx) => {
          const tripDed = roundPaise(
            calc.totalDeductions - Number(h.advancePaid || 0) - Number(h.extraAdvanceAmt || 0)
          );
          return {
            line1: [
              String(idx + 1),
              h.cnNo,
              h.brokerName || h.ownerName || '-',
              formatINR(calc.grossWithDetention),
              formatINR(calc.totalDeductions),
              formatINR(netRem),
            ],
            line2: [
              '',
              formatDateDDMMYYYY(h.cnDate),
              `${h.truckNo} · ${h.fromCity || ''} -> ${h.toCity || ''}`,
              h.bookedPkgs ? `${h.bookedPkgs} Pkgs` : '-',
              `Adv:${formatINR(Number(h.advancePaid || 0) + Number(h.extraAdvanceAmt || 0))} | Ded:${formatINR(tripDed)}`,
              h.balancePaid ? 'PAID' : h.podReceived ? 'POD UNLOCKED' : 'POD LOCKED',
            ],
          };
        }),
        totalsLabel: 'TOTAL IN RUPEES :',
        totalsLine1: ['', '', '', formatINR(sumHire), formatINR(sumAdvAndDed), formatINR(sumBal)],
        totalAmountForWords: sumBal,
      };
    }

    if (statementKind === 'owner') {
      const list = lorryHires.filter((h) =>
        f ? `${h.ownerName || ''} ${h.truckNo} ${h.cnNo}`.toLowerCase().includes(f) : true
      );
      const ownerCalcs = list.map((h) => {
        const calc = computeLorryNetPayable({
          hireAmount: Number(h.hireAmount || 0),
          advancePaid: Number(h.advancePaid || 0),
          extraAdvanceAmt: Number(h.extraAdvanceAmt || 0),
          commissionAmount: Number(h.commissionAmount || 0),
          loadingCharge: Number(h.loadingCharge || 0),
          unloadingCharge: Number(h.unloadingCharge || 0),
          parkingCharge: Number(h.parkingCharge || 0),
          kataCharge: Number(h.kataCharge || 0),
          detentionCharge: Number(h.detentionCharge || 0),
          haltingCharge: Number(h.haltingCharge || 0),
          shortageCharge: Number(h.shortageCharge || 0),
          damageCharge: Number(h.damageCharge || 0),
          tdsAmount: Number(h.tdsAmount || h.payTdsAmt || 0),
        });
        const totalAdv = roundPaise(Number(h.advancePaid || 0) + Number(h.extraAdvanceAmt || 0));
        const tripDed = roundPaise(calc.totalDeductions - totalAdv);
        const netRem = h.balancePaid
          ? 0
          : Math.max(0, roundPaise(calc.balancePayable - Number(h.balancePaidAmt || 0)));
        return { h, calc, totalAdv, tripDed, netRem };
      });
      const sumHire = roundPaise(ownerCalcs.reduce((s, r) => s + r.calc.grossWithDetention, 0));
      const sumAdv = roundPaise(ownerCalcs.reduce((s, r) => s + r.totalAdv, 0));
      const sumDed = roundPaise(ownerCalcs.reduce((s, r) => s + r.tripDed, 0));
      const sumBal = roundPaise(ownerCalcs.reduce((s, r) => s + r.netRem, 0));
      return {
        title: 'L-O-R-R-Y   O-W-N-E-R   S-T-A-T-E-M-E-N-T',
        subtitle: `FY: ${activeFy} · Owner: ${statementFilter || 'All Owners'} · Trips: ${list.length}`,
        fileName: `Owner_Statement_${todayISO()}.pdf`,
        orientation: 'l',
        columns: [
          { label: 'S.NO', widthPct: 6, align: 'center' },
          { label: 'CN NO / DATE', widthPct: 14, align: 'left' },
          { label: 'OWNER NAME / TRUCK', widthPct: 26, align: 'left' },
          { label: 'GROSS HIRE', widthPct: 13, align: 'right' },
          { label: 'ADVANCES PAID', widthPct: 13, align: 'right' },
          { label: 'TRIP DEDUCTIONS', widthPct: 14, align: 'right' },
          { label: 'NET PAYABLE', widthPct: 14, align: 'right' },
        ],
        rows: ownerCalcs.map(({ h, calc, totalAdv, tripDed, netRem }, idx) => ({
          line1: [
            String(idx + 1),
            h.cnNo,
            h.ownerName || '-',
            formatINR(calc.grossWithDetention),
            formatINR(totalAdv),
            formatINR(tripDed),
            formatINR(netRem),
          ],
          line2: [
            '',
            formatDateDDMMYYYY(h.cnDate),
            `${h.truckNo} · ${h.fromCity || ''} -> ${h.toCity || ''}`,
            h.bookedPkgs ? `Bkd:${h.bookedPkgs} Del:${h.deliveredPkgs ?? h.bookedPkgs}` : '-',
            `${(h.advances || []).length || 1} Adv`,
            `Short/Dmg:${formatINR(Number(h.shortageCharge || 0) + Number(h.damageCharge || 0))}`,
            h.balancePaid ? 'PAID' : 'PENDING',
          ],
        })),
        totalsLabel: 'TOTAL IN RUPEES :',
        totalsLine1: [
          '',
          '',
          '',
          formatINR(sumHire),
          formatINR(sumAdv),
          formatINR(sumDed),
          formatINR(sumBal),
        ],
        totalAmountForWords: sumBal,
      };
    }

    if (statementKind === 'dailyTrip') {
      const normCn = (s?: string) => String(s || '').trim().toUpperCase();
      const hireByCn = new Map<string, LorryHire>();
      lorryHires.forEach((h) => {
        const k = normCn(h.cnNo);
        if (k) hireByCn.set(k, h);
        (h.linkedCnNos || []).forEach((lcn) => {
          const lk = normCn(lcn);
          if (lk && !hireByCn.has(lk)) hireByCn.set(lk, h);
        });
      });
      const list = consignments.filter((cn) => {
        if (tripDateFilter && cn.cnDate !== tripDateFilter) return false;
        if (tripDateFrom && cn.cnDate && cn.cnDate < tripDateFrom) return false;
        if (tripDateTo && cn.cnDate && cn.cnDate > tripDateTo) return false;
        const hire = hireByCn.get(normCn(cn.cnNo));
        const hasPod = Boolean(hire?.podReceived);
        if (dailyPodFilter === 'WITH_POD' && !hasPod) return false;
        if (dailyPodFilter === 'WITHOUT_POD' && hasPod) return false;
        if (!f) return true;
        return `${cn.cnNo} ${cn.truckNo} ${cn.consignorName} ${cn.consigneeName} ${cn.toCity}`.toLowerCase().includes(f);
      });
      const sumFreight = roundPaise(list.reduce((s, c) => s + Number(c.totalFreight || 0), 0));
      const sumHire = roundPaise(list.reduce((s, c) => s + Number(hireByCn.get(normCn(c.cnNo))?.hireAmount || 0), 0));
      const dateLabel = tripDateFilter
        ? formatDateDDMMYYYY(tripDateFilter)
        : tripDateFrom || tripDateTo
          ? `${tripDateFrom ? formatDateDDMMYYYY(tripDateFrom) : 'Start'} to ${tripDateTo ? formatDateDDMMYYYY(tripDateTo) : 'End'}`
          : 'All Dates';
      return {
        title: 'D-A-I-L-Y   T-R-I-P   R-E-P-O-R-T',
        subtitle: `FY: ${activeFy} · Date: ${dateLabel} · POD: ${dailyPodFilter} · Trips: ${list.length}`,
        fileName: `Daily_Trip_Report_${tripDateFilter || tripDateFrom || todayISO()}.pdf`,
        orientation: reportOrientation,
        columns: [
          { label: 'S.NO', widthPct: 6, align: 'center' },
          { label: 'CN NO / DATE', widthPct: 15, align: 'left' },
          { label: 'TRUCK / ROUTE', widthPct: 24, align: 'left' },
          { label: 'CONSIGNOR / CONSIGNEE', widthPct: 25, align: 'left' },
          { label: 'WT / PKGS', widthPct: 10, align: 'right' },
          { label: 'FREIGHT (INR)', widthPct: 10, align: 'right' },
          { label: 'LORRY HIRE', widthPct: 10, align: 'right' },
        ],
        rows: list.map((cn, idx) => {
          const hire = hireByCn.get(normCn(cn.cnNo));
          return {
            line1: [
              String(idx + 1),
              cn.cnNo,
              cn.truckNo,
              cn.consignorName,
              `${Number(cn.nettWeight || 0).toFixed(2)} MT`,
              formatINR(cn.totalFreight),
              formatINR(hire?.hireAmount || 0),
            ],
            line2: [
              '',
              formatDateDDMMYYYY(cn.cnDate),
              `${cn.fromCity} -> ${cn.toCity}`,
              `To: ${cn.consigneeName}`,
              cn.packages || '-',
              cn.billed ? 'BILLED' : 'UNBILLED',
              hire ? (hire.podReceived ? 'POD OK' : 'POD LOCK') : 'NO POD',
            ],
          };
        }),
        totalsLabel: 'TOTAL IN RUPEES :',
        totalsLine1: ['', '', '', '', '', formatINR(sumFreight), formatINR(sumHire)],
        totalAmountForWords: sumFreight,
      };
    }

    // logisticsBill
    const list = invoices.filter((inv) =>
      f ? `${inv.invoiceNo} ${inv.partyName} ${inv.partyGstin || ''}`.toLowerCase().includes(f) : true
    );
    const sumFreight = roundPaise(
      list.reduce((s, i) => s + Number(i.freightCharges || 0) + computeInvoiceExtrasTotal(i), 0)
    );
    const sumTax = roundPaise(list.reduce((s, i) => s + Number(i.totalTax || 0), 0));
    const sumTotal = roundPaise(list.reduce((s, i) => s + Number(i.grandTotal || 0), 0));
    const sumPaid = roundPaise(list.reduce((s, i) => s + Number(i.paidAmount || 0), 0));
    return {
      title: 'L-O-G-I-S-T-I-C-S   B-I-L-L   R-E-G-I-S-T-E-R',
      subtitle: `FY: ${activeFy} · Total Bills: ${list.length}`,
      fileName: `Logistics_Bill_Register_${todayISO()}.pdf`,
      orientation: 'l',
      columns: [
        { label: 'S.NO', widthPct: 5, align: 'center' },
        { label: 'BILL NO / DATE', widthPct: 14, align: 'left' },
        { label: 'PARTY NAME / COUNTRY', widthPct: 27, align: 'left' },
        { label: 'CNs / VEHICLES', widthPct: 14, align: 'left' },
        { label: 'FREIGHT + EXT', widthPct: 13, align: 'right' },
        { label: 'GST & PAID BY', widthPct: 13, align: 'right' },
        { label: 'TOTAL / PAID', widthPct: 14, align: 'right' },
      ],
      rows: list.map((inv, idx) => {
        const extras = computeInvoiceExtrasTotal(inv);
        const firstVeh = inv.consignmentRows?.[0]?.vehicle || '-';
        return {
          line1: [
            String(idx + 1),
            inv.invoiceNo,
            inv.partyName,
            `${inv.consignmentRows?.length || 0} CN(s)`,
            formatINR(roundPaise(Number(inv.freightCharges || 0) + extras)),
            formatINR(inv.totalTax || 0),
            formatINR(inv.grandTotal),
          ],
          line2: [
            '',
            formatDateDDMMYYYY(inv.invoiceDate),
            inv.billingCountry && inv.billingCountry !== 'India'
              ? `${inv.billingCountry} (Export)`
              : inv.partyGstin || '-',
            firstVeh,
            extras > 0 ? `Ext: ${formatINR(extras)}` : '-',
            inv.gstPaidBy || (inv.reverseCharge ? 'Consignee' : 'Transporter'),
            `Paid: ${formatINR(inv.paidAmount)} (${inv.status})`,
          ],
        };
      }),
      totalsLabel: 'TOTAL IN RUPEES :',
      totalsLine1: ['', '', '', '', formatINR(sumFreight), formatINR(sumTax), formatINR(sumTotal)],
      totalsLine2: ['', '', '', '', '', '', `Paid: ${formatINR(sumPaid)}`],
      totalAmountForWords: sumTotal,
    };
  }, [
    statementKind,
    statementFilter,
    tripDateFilter,
    tripDateFrom,
    tripDateTo,
    dailyPodFilter,
    reportOrientation,
    search,
    invoices,
    consignments,
    lorryHires,
    drivers,
    transactions,
    bankReceipts,
    activeFy,
  ]);

  // Unified Master Trip Status Rows
  const masterTripStatusRows = useMemo(() => {
    const normCn = (s?: string) => String(s || '').trim().toUpperCase();
    const hireByCn = new Map<string, LorryHire>();
    lorryHires.forEach((h) => {
      const k = normCn(h.cnNo);
      if (k) hireByCn.set(k, h);
      (h.linkedCnNos || []).forEach((lcn) => {
        const lk = normCn(lcn);
        if (lk && !hireByCn.has(lk)) hireByCn.set(lk, h);
      });
    });
    const invByCn = new Map<string, Invoice>();
    invoices.forEach((inv) => {
      if (inv.finalized === false || inv.docKind === 'Credit Note') return;
      (inv.consignmentRows || []).forEach((r) => {
        const k = normCn(r.cnNo);
        if (k) invByCn.set(k, inv);
      });
    });

    const pQ = mtsPartyFilter.trim().toLowerCase();
    const bQ = mtsBrokerFilter.trim().toLowerCase();
    const dQ = mtsDriverFilter.trim().toLowerCase();

    return consignments
      .map((cn) => {
        const cnKey = normCn(cn.cnNo);
        const hire = cnKey ? hireByCn.get(cnKey) : undefined;
        const inv = cnKey ? invByCn.get(cnKey) : undefined;
        const party = cn.billingPartyName || cn.consignorName || '-';
        const broker = hire?.brokerName || cn.brokerName || '-';
        const driver = cn.driverName || hire?.driverName || '-';
        const truck = cn.truckNo || hire?.truckNo || '-';
        const route = `${cn.fromCity || '-'} → ${cn.toCity || '-'}`;
        const freight = Number(cn.totalFreight || 0);
        const hireAmt = Number(hire?.hireAmount || 0);
        const hasPod = Boolean(hire?.podReceived);
        const podStatus = hire ? (hire.podReceived ? 'POD Received' : 'Without POD') : 'Without POD';
        const billStatus = inv
          ? `${inv.invoiceNo} (${inv.status})`
          : cn.billed
            ? 'Billed'
            : 'Unbilled';
        const dueAmt = inv
          ? inv.status === 'Paid'
            ? 0
            : Math.max(0, roundPaise(Number(inv.grandTotal || 0) - Number(inv.paidAmount || 0) - Number(inv.tdsAmount || 0)))
          : freight;
        const netRemBal = hire
          ? hire.balancePaid
            ? 0
            : Math.max(
                0,
                roundPaise(
                  computeLorryNetPayable({
                    hireAmount: Number(hire.hireAmount || 0),
                    advancePaid: Number(hire.advancePaid || 0),
                    extraAdvanceAmt: Number(hire.extraAdvanceAmt || 0),
                    commissionAmount: Number(hire.commissionAmount || 0),
                    loadingCharge: Number(hire.loadingCharge || 0),
                    unloadingCharge: Number(hire.unloadingCharge || 0),
                    parkingCharge: Number(hire.parkingCharge || 0),
                    kataCharge: Number(hire.kataCharge || 0),
                    detentionCharge: Number(hire.detentionCharge || 0),
                    haltingCharge: Number(hire.haltingCharge || 0),
                    shortageCharge: Number(hire.shortageCharge || 0),
                    damageCharge: Number(hire.damageCharge || 0),
                    tdsAmount: Number(hire.tdsAmount || hire.payTdsAmt || 0),
                  }).balancePayable - Number(hire.balancePaidAmt || 0)
                )
              )
          : 0;
        return {
          id: cn.id,
          cnDate: cn.cnDate,
          cnNo: cn.cnNo,
          party,
          broker,
          driver,
          truck,
          route,
          freight,
          hireAmt,
          hasPod,
          podStatus,
          billStatus,
          dueAmt,
          invStatus: inv?.status || (cn.billed ? 'Billed' : 'Unbilled'),
          ownerName: hire?.ownerName || cn.ownerName || '-',
          advAmt: Number(hire?.advancePaid || 0) + Number(hire?.extraAdvanceAmt || 0),
          balPayable: netRemBal,
        };
      })
      .filter((row) => {
        if (mtsFromDate && row.cnDate && row.cnDate < mtsFromDate) return false;
        if (mtsToDate && row.cnDate && row.cnDate > mtsToDate) return false;
        if (pQ && !row.party.toLowerCase().includes(pQ)) return false;
        if (bQ && !row.broker.toLowerCase().includes(bQ)) return false;
        if (dQ && !row.driver.toLowerCase().includes(dQ)) return false;
        if (mtsPodFilter === 'WITH_POD' && !row.hasPod) return false;
        if (mtsPodFilter === 'WITHOUT_POD' && row.hasPod) return false;
        if (q) {
          return `${row.cnNo} ${row.party} ${row.broker} ${row.driver} ${row.truck} ${row.route} ${row.billStatus}`
            .toLowerCase()
            .includes(q);
        }
        return true;
      });
  }, [
    consignments,
    lorryHires,
    invoices,
    mtsFromDate,
    mtsToDate,
    mtsPartyFilter,
    mtsBrokerFilter,
    mtsDriverFilter,
    mtsPodFilter,
    q,
  ]);

  // Cash / Bank Book & Journal Book Computations
  const cashBankBookRows = useMemo(() => {
    const fyOpenings = resolvedFyOpenings.map;
    const cashOb = fyOpenings['__CASH__'];
    const bankOb = fyOpenings['__BANK__'];
    const rows: Array<{
      id: string;
      date: string;
      voucherNo: string;
      book: 'Cash' | 'Bank';
      particulars: string;
      mode: string;
      receipt: number;
      payment: number;
      runningBalance: number;
    }> = [];

    if (cashOb && Number(cashOb.amount || 0) > 0) {
      rows.push({
        id: 'ob_cash',
        date: '',
        voucherNo: 'OPENING',
        book: 'Cash',
        particulars: `Cash Opening Balance (${resolvedFyOpenings.label})`,
        mode: 'Cash',
        receipt: cashOb.balanceType === 'Dr' ? Number(cashOb.amount) : 0,
        payment: cashOb.balanceType === 'Cr' ? Number(cashOb.amount) : 0,
        runningBalance: 0,
      });
    }
    if (bankOb && Number(bankOb.amount || 0) > 0) {
      rows.push({
        id: 'ob_bank',
        date: '',
        voucherNo: 'OPENING',
        book: 'Bank',
        particulars: `Bank Opening Balance (${resolvedFyOpenings.label})`,
        mode: 'Bank',
        receipt: bankOb.balanceType === 'Dr' ? Number(bankOb.amount) : 0,
        payment: bankOb.balanceType === 'Cr' ? Number(bankOb.amount) : 0,
        runningBalance: 0,
      });
    }

    transactions.forEach((tx) => {
      const vKind = String((tx.extra_data as Record<string, unknown> | undefined)?.voucherKind || '');
      if (vKind === 'Journal') return;
      const modeStr = String(tx.paymentMode || 'Cash');
      const isCash = modeStr.toLowerCase().includes('cash');
      const amt = roundPaise(Number(tx.amount || 0));
      if (amt <= 0) return;
      const refSuffix = tx.utrNo || tx.upiRefId || tx.chequeNo ? ` (${tx.utrNo || tx.upiRefId || tx.chequeNo})` : '';
      if (vKind === 'Contra') {
        const vRows = Array.isArray((tx.extra_data as Record<string, unknown> | undefined)?.voucherRows)
          ? ((tx.extra_data as Record<string, unknown>).voucherRows as Array<{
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
        const toCash = drAcc.includes('cash') && !drAcc.includes('bank') ? true : drAcc.includes('bank') || crAcc.includes('cash') ? false : isCash;
        const destBook: 'Cash' | 'Bank' = toCash ? 'Cash' : 'Bank';
        const srcBook: 'Cash' | 'Bank' = toCash ? 'Bank' : 'Cash';
        rows.push({
          id: `cb_${tx.id}_in`,
          date: tx.txDate,
          voucherNo: tx.txCode || '-',
          book: destBook,
          particulars: `Contra Transfer (${srcBook} → ${destBook}) — ${tx.narration || tx.partyName}`,
          mode: `${modeStr}${refSuffix}`,
          receipt: amt,
          payment: 0,
          runningBalance: 0,
        });
        rows.push({
          id: `cb_${tx.id}_out`,
          date: tx.txDate,
          voucherNo: tx.txCode || '-',
          book: srcBook,
          particulars: `Contra Transfer (${srcBook} → ${destBook}) — ${tx.narration || tx.partyName}`,
          mode: `${modeStr}${refSuffix}`,
          receipt: 0,
          payment: amt,
          runningBalance: 0,
        });
        return;
      }
      rows.push({
        id: `cb_${tx.id}`,
        date: tx.txDate,
        voucherNo: tx.txCode || '-',
        book: isCash ? 'Cash' : 'Bank',
        particulars: `${tx.partyName || tx.ledgerAccount} — ${tx.narration || tx.ledgerAccount}`,
        mode: `${modeStr}${refSuffix}`,
        receipt: tx.txType === 'Income' ? amt : 0,
        payment: tx.txType === 'Expense' ? amt : 0,
        runningBalance: 0,
      });
    });

    rows.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    let run = 0;
    return rows.map((r) => {
      run += r.receipt - r.payment;
      return { ...r, runningBalance: Math.round(run * 100) / 100 };
    });
  }, [transactions, company.fyOpeningBalances, activeFy]);

  const journalBookRows = useMemo(() => {
    const out: Array<{
      id: string;
      date: string;
      voucherNo: string;
      voucherType: string;
      drAccount: string;
      crAccount: string;
      narration: string;
      amount: number;
    }> = [];

    invoices.forEach((inv) => {
      if (inv.finalized === false) return;
      const isCredit = inv.docKind === 'Credit Note';
      out.push({
        id: `j_inv_${inv.id}`,
        date: inv.invoiceDate,
        voucherNo: inv.invoiceNo,
        voucherType: inv.docKind || 'Sales Journal',
        drAccount: isCredit ? 'Freight / Sales Returns A/c' : `${inv.partyName} (Debtor)`,
        crAccount: isCredit ? `${inv.partyName} (Debtor)` : 'Freight Income & GST A/c',
        narration: `Against ${(inv.consignmentRows || []).map((c) => c.cnNo).filter(Boolean).join(', ') || inv.invoiceNo}`,
        amount: Number(inv.grandTotal || 0),
      });
    });

    lorryHires.forEach((h) => {
      out.push({
        id: `j_lh_${h.id}`,
        date: h.cnDate || '',
        voucherNo: h.cnNo,
        voucherType: 'Lorry Hire Journal',
        drAccount: 'Lorry Hire Expense A/c',
        crAccount: `${h.ownerName || h.brokerName || h.truckNo} (Creditor)`,
        narration: `${h.truckNo} · ${h.fromCity || '-'} → ${h.toCity || '-'}`,
        amount: roundPaise(
          Number(h.hireAmount || 0) + Number(h.detentionCharge || 0) + Number(h.haltingCharge || 0)
        ),
      });
    });

    transactions
      .filter((tx) => /adj|write|journal|tds|contra/i.test(`${tx.txCode} ${tx.ledgerAccount} ${tx.narration || ''}`))
      .forEach((tx) => {
        out.push({
          id: `j_tx_${tx.id}`,
          date: tx.txDate,
          voucherNo: tx.txCode || '-',
          voucherType: 'Journal / Adj',
          drAccount: tx.txType === 'Expense' ? tx.ledgerAccount : tx.partyName,
          crAccount: tx.txType === 'Expense' ? tx.partyName : tx.ledgerAccount,
          narration: tx.narration || tx.ledgerAccount,
          amount: Number(tx.amount || 0),
        });
      });

    return out
      .filter((r) =>
        q ? `${r.voucherNo} ${r.voucherType} ${r.drAccount} ${r.crAccount} ${r.narration}`.toLowerCase().includes(q) : true
      )
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  }, [invoices, lorryHires, transactions, q]);

  // Final Results (P&L + Balance Sheet)
  const financials = useMemo(() => {
    const billedFreight = roundPaise(
      invoices.reduce((s, i) => {
        if (i.finalized === false) return s;
        return s + (i.docKind === 'Credit Note' ? -Number(i.grandTotal || 0) : Number(i.grandTotal || 0));
      }, 0)
    );
    const cashIncome = roundPaise(
      transactions
        .filter((t) => {
          if (t.txType !== 'Income') return false;
          const vk = String((t.extra_data as Record<string, unknown> | undefined)?.voucherKind || '');
          return vk !== 'Contra' && vk !== 'Journal';
        })
        .reduce((s, t) => s + Number(t.amount || 0), 0)
    );
    const totalRevenue = Math.max(billedFreight, cashIncome);

    const lorryHireCost = roundPaise(
      lorryHires.reduce(
        (s, h) => s + Number(h.hireAmount || 0) + Number(h.detentionCharge || 0) + Number(h.haltingCharge || 0),
        0
      )
    );
    const directExpenses = roundPaise(
      transactions
        .filter((t) => {
          if (t.txType !== 'Expense') return false;
          const vk = String((t.extra_data as Record<string, unknown> | undefined)?.voucherKind || '');
          if (vk === 'Contra') return false;
          const isAutoLorryBalanceTx =
            t.ledgerAccount === 'Lorry Hire Payable A/c' &&
            (Boolean(t.linkedCnNo) || /^LH-/i.test(t.txCode || ''));
          const isFoxproPartyReceivableDr = t.ledgerAccount === 'Party Ledger Receivable (Dr)';
          return !isAutoLorryBalanceTx && !isFoxproPartyReceivableDr;
        })
        .reduce((s, t) => s + Number(t.amount || 0), 0)
    );
    const totalExpense = roundPaise(lorryHireCost + directExpenses);
    const netProfit = roundPaise(totalRevenue - totalExpense);

    const receivables = Math.max(
      0,
      roundPaise(
        invoices.reduce((s, i) => {
          if (i.finalized === false) return s;
          if (i.docKind === 'Credit Note') return s - Number(i.grandTotal || 0);
          if (i.status === 'Paid') return s;
          return s + Math.max(0, roundPaise(Number(i.grandTotal || 0) - Number(i.paidAmount || 0) - Number(i.tdsAmount || 0)));
        }, 0)
      )
    );
    const payables = truckBrokerPayableSummary.totals.netBalancePayable;
    return { totalRevenue, lorryHireCost, directExpenses, totalExpense, netProfit, receivables, payables };
  }, [invoices, transactions, lorryHires, truckBrokerPayableSummary]);

  const handleRecalculateBalances = async () => {
    if (readOnly) return;
    let updated = 0;
    for (const p of parties) {
      const row = accountBookRows.find((r) => r.party === p.name);
      if (row) {
        await upsertDocument(
          'parties',
          p.id,
          {
            currentBalance: Number(row.netBalance.toFixed(2)),
            balanceType: row.side,
          },
          false
        );
        updated += 1;
      }
    }
    setStatusMsg(`Recalculated closing balances for ${updated} master parties.`);
  };

  const handleAutoTransferBalances = () => {
    if (readOnly) return;
    onShowConfirm({
      title: 'Auto Transfer Closing Balances to Opening Balance?',
      description:
        'This carries forward every party’s current net closing balance into Opening Balance for the new Financial Year.',
      confirmLabel: 'Transfer Balances',
      onConfirm: async () => {
        for (const p of parties) {
          const row = accountBookRows.find((r) => r.party === p.name);
          const nextBal = row ? Number(row.netBalance.toFixed(2)) : p.currentBalance;
          const nextSide = row ? row.side : p.balanceType;
          await upsertDocument(
            'parties',
            p.id,
            {
              openingBalance: nextBal,
              currentBalance: nextBal,
              balanceType: nextSide,
            },
            false
          );
        }
        setStatusMsg('Year-end balances transferred cleanly to Opening Balances.');
      },
    });
  };

  const executeAskAi = async () => {
    setAiLoading(true);
    setAiAnswer(null);
    const buildOfflineMisFallback = () => {
      const podLockedCount = lorryHires.filter((h) => !h.podReceived).length;
      const topDebtor = agingRows[0];
      return [
        `[Offline CA MIS Summary — All billing & ledger calculations running locally]`,
        `• Total Revenue (${activeFy}): ₹${Number(financials.totalRevenue || 0).toLocaleString('en-IN')} | Net Profit: ₹${Number(financials.netProfit || 0).toLocaleString('en-IN')}`,
        `• Receivables Outstanding: ₹${Number(financials.receivables || 0).toLocaleString('en-IN')} | Lorry Payables: ₹${Number(financials.payables || 0).toLocaleString('en-IN')}`,
        `• POD-Locked Trips Pending: ${podLockedCount} lorry hire(s)`,
        topDebtor
          ? `• Oldest Pending Party Bill: ${topDebtor.partyName} (₹${Number(topDebtor.outstanding || 0).toLocaleString('en-IN')} · ${topDebtor.ageDays}d)`
          : `• Aging Ledgers: ${agingRows.length} pending invoice(s) tracked`,
      ].join('\n');
    };

    try {
      const res = await fetch('/api/gemini/mis-advice', {
        method: 'POST',
        credentials: 'same-origin',
        headers: getErpAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          query: aiQuery,
          summaryData: {
            financials,
            agingRows: agingRows.slice(0, 100),
            lorryWiseRows: lorryWiseRows.slice(0, 100),
            podLockedCount: lorryHires.filter((h) => !h.podReceived).length,
          },
        }),
      });
      const json = (await res.json()) as {
        answer?: string;
        error?: string;
        offlineFallback?: boolean;
        provider?: string;
        model?: string;
      };
      if (!res.ok || json.offlineFallback || !json.answer) {
        setAiAnswer(buildOfflineMisFallback());
      } else {
        const tag = json.provider && json.provider !== 'gemini' ? ` [${json.provider.toUpperCase()} Fallback: ${json.model}]` : '';
        setAiAnswer(`${json.answer}${tag}`);
      }
    } catch {
      setAiAnswer(buildOfflineMisFallback());
    } finally {
      setAiLoading(false);
    }
  };

  const handleAskAI = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!aiQuery.trim()) return;
    if (!company.backgroundAiEnabled) {
      onShowConfirm({
        title: 'Run Online Gemini AI Advisor?',
        description:
          'Background Online AI is currently OFF by default (0 API Quota). Select Yes to connect online Gemini AI for this MIS query, or No/Cancel to keep Online AI OFF.',
        confirmLabel: 'Yes, Run Online AI',
        variant: 'primary',
        onConfirm: async () => {
          await executeAskAi();
        },
      });
      return;
    }
    await executeAskAi();
  };

  // Master Trip Status: 5 Dedicated 1-Click PDF Exports
  const buildMasterTripSpecPdf = async (
    kind: 'PARTY' | 'BROKER' | 'STAFF' | 'MONTHLY' | 'DUE_PARTY'
  ): Promise<GeneratedPdfResult> => {
    const rows = masterTripStatusRows;
    if (kind === 'PARTY') {
      const totFrt = rows.reduce((s, r) => s + r.freight, 0);
      return generateFoxproStatementPDF(
        {
          title: 'M-A-S-T-E-R   T-R-I-P   S-T-A-T-U-S   —   P-A-R-T-Y   W-I-S-E',
          subtitle: `FY: ${activeFy} · Trips: ${rows.length} · Filter: ${mtsPartyFilter || 'All Parties'}`,
          fileName: `Master_Trip_PARTY_${todayISO()}.pdf`,
          orientation: reportOrientation,
          columns: [
            { label: 'CN NO / DATE', widthPct: 14, align: 'left' },
            { label: 'PARTY NAME', widthPct: 24, align: 'left' },
            { label: 'TRUCK / ROUTE', widthPct: 24, align: 'left' },
            { label: 'FREIGHT (INR)', widthPct: 12, align: 'right' },
            { label: 'POD STATUS', widthPct: 13, align: 'center' },
            { label: 'BILL STATUS', widthPct: 13, align: 'right' },
          ],
          rows: rows.map((r) => ({
            line1: [r.cnNo, r.party, r.truck, formatINR(r.freight), r.podStatus, r.billStatus],
            line2: [formatDateDDMMYYYY(r.cnDate), '', r.route, '', '', `Due: ${formatINR(r.dueAmt)}`],
          })),
          totalsLabel: 'TOTAL PARTY FREIGHT :',
          totalsLine1: ['', '', '', formatINR(totFrt), '', ''],
          totalAmountForWords: totFrt,
        },
        company,
        reportOrientation
      );
    }
    if (kind === 'BROKER') {
      const totHire = rows.reduce((s, r) => s + r.hireAmt, 0);
      const totBal = rows.reduce((s, r) => s + r.balPayable, 0);
      return generateFoxproStatementPDF(
        {
          title: 'M-A-S-T-E-R   T-R-I-P   S-T-A-T-U-S   —   B-R-O-K-E-R   W-I-S-E',
          subtitle: `FY: ${activeFy} · Trips: ${rows.length} · Filter: ${mtsBrokerFilter || 'All Brokers'}`,
          fileName: `Master_Trip_BROKER_${todayISO()}.pdf`,
          orientation: reportOrientation,
          columns: [
            { label: 'CN NO / DATE', widthPct: 14, align: 'left' },
            { label: 'BROKER / OWNER', widthPct: 24, align: 'left' },
            { label: 'TRUCK / ROUTE', widthPct: 24, align: 'left' },
            { label: 'HIRE (INR)', widthPct: 12, align: 'right' },
            { label: 'ADV / BAL', widthPct: 14, align: 'right' },
            { label: 'POD STATUS', widthPct: 12, align: 'center' },
          ],
          rows: rows.map((r) => ({
            line1: [r.cnNo, r.broker, r.truck, formatINR(r.hireAmt), formatINR(r.balPayable), r.podStatus],
            line2: [formatDateDDMMYYYY(r.cnDate), r.ownerName, r.route, '', `Adv: ${formatINR(r.advAmt)}`, r.billStatus],
          })),
          totalsLabel: 'TOTAL BROKER HIRE :',
          totalsLine1: ['', '', '', formatINR(totHire), formatINR(totBal), ''],
          totalAmountForWords: totHire,
        },
        company,
        reportOrientation
      );
    }
    if (kind === 'STAFF') {
      const scRows = staffCommissions.filter((sc) => {
        if (mtsFromDate && sc.entryDate && sc.entryDate < mtsFromDate) return false;
        if (mtsToDate && sc.entryDate && sc.entryDate > mtsToDate) return false;
        return true;
      });
      const totStaff = scRows.reduce((s, c) => s + Number(c.amount || 0), 0);
      return generateFoxproStatementPDF(
        {
          title: 'M-A-S-T-E-R   T-R-I-P   S-T-A-T-U-S   —   S-T-A-F-F   C-O-M-M-I-S-S-I-O-N',
          subtitle: `FY: ${activeFy} · Staff Entries: ${scRows.length} · Active Trips: ${rows.length}`,
          fileName: `Master_Trip_STAFF_${todayISO()}.pdf`,
          orientation: reportOrientation,
          columns: [
            { label: 'DATE / CHALLAN', widthPct: 16, align: 'left' },
            { label: 'STAFF NAME', widthPct: 24, align: 'left' },
            { label: 'TRUCK / WHEEL', widthPct: 20, align: 'left' },
            { label: 'ENTRY TYPE', widthPct: 14, align: 'center' },
            { label: 'PAYMENT MODE', widthPct: 12, align: 'left' },
            { label: 'AMOUNT (INR)', widthPct: 14, align: 'right' },
          ],
          rows: (scRows.length > 0
            ? scRows.map((sc) => ({
                line1: [
                  formatDateDDMMYYYY(sc.entryDate),
                  sc.staffName,
                  sc.truckNo || '-',
                  sc.entryType,
                  sc.paymentMode || 'Cash',
                  formatINR(sc.amount),
                ],
                line2: [sc.challanNo, sc.staffUpiId || '', sc.wheelType || '', '', sc.upiRefId || '', ''],
              }))
            : rows.map((r) => ({
                line1: [formatDateDDMMYYYY(r.cnDate), r.driver, r.truck, 'Trip Duty', r.podStatus, formatINR(r.freight)],
                line2: [r.cnNo, r.party, r.route, '', '', ''],
              }))),
          totalsLabel: 'TOTAL STAFF / TRIP VALUE :',
          totalsLine1: ['', '', '', '', '', formatINR(scRows.length > 0 ? totStaff : rows.reduce((s, r) => s + r.freight, 0))],
          totalAmountForWords: scRows.length > 0 ? totStaff : rows.reduce((s, r) => s + r.freight, 0),
        },
        company,
        reportOrientation
      );
    }
    if (kind === 'MONTHLY') {
      const monthMap = new Map<string, { month: string; trips: number; freight: number; hire: number; podOk: number }>();
      rows.forEach((r) => {
        const m = (r.cnDate || todayISO()).slice(0, 7);
        const cur = monthMap.get(m) || { month: m, trips: 0, freight: 0, hire: 0, podOk: 0 };
        cur.trips += 1;
        cur.freight += r.freight;
        cur.hire += r.hireAmt;
        if (r.hasPod) cur.podOk += 1;
        monthMap.set(m, cur);
      });
      const mList = Array.from(monthMap.values()).sort((a, b) => a.month.localeCompare(b.month));
      const totFrt = mList.reduce((s, m) => s + m.freight, 0);
      const totHire = mList.reduce((s, m) => s + m.hire, 0);
      return generateFoxproStatementPDF(
        {
          title: 'M-O-N-T-H-L-Y   T-R-I-P   &   P-O-D   S-U-M-M-A-R-Y',
          subtitle: `FY: ${activeFy} · Months: ${mList.length} · Total Trips: ${rows.length}`,
          fileName: `Master_Trip_MONTHLY_${todayISO()}.pdf`,
          orientation: reportOrientation,
          columns: [
            { label: 'MONTH (YYYY-MM)', widthPct: 18, align: 'left' },
            { label: 'TOTAL TRIPS', widthPct: 14, align: 'right' },
            { label: 'POD OK / PENDING', widthPct: 18, align: 'center' },
            { label: 'FREIGHT (INR)', widthPct: 18, align: 'right' },
            { label: 'LORRY HIRE (INR)', widthPct: 16, align: 'right' },
            { label: 'GROSS MARGIN', widthPct: 16, align: 'right' },
          ],
          rows: mList.map((m) => ({
            line1: [
              m.month,
              String(m.trips),
              `${m.podOk} OK / ${m.trips - m.podOk} Pend`,
              formatINR(m.freight),
              formatINR(m.hire),
              formatINR(m.freight - m.hire),
            ],
          })),
          totalsLabel: 'MONTHLY TOTALS :',
          totalsLine1: ['', String(rows.length), '', formatINR(totFrt), formatINR(totHire), formatINR(totFrt - totHire)],
          totalAmountForWords: totFrt,
        },
        company,
        reportOrientation
      );
    }
    // DUE_PARTY
    const dueRows = rows.filter((r) => r.invStatus !== 'Paid');
    const totDue = dueRows.reduce((s, r) => s + r.dueAmt, 0);
    return generateFoxproStatementPDF(
      {
        title: 'D-U-E   P-A-R-T-Y   T-R-I-P   &   B-I-L-L-I-N-G   S-T-A-T-U-S',
        subtitle: `FY: ${activeFy} · Unpaid/Unbilled Trips: ${dueRows.length}`,
        fileName: `Master_Trip_DUE_PARTY_${todayISO()}.pdf`,
        orientation: reportOrientation,
        columns: [
          { label: 'CN NO / DATE', widthPct: 14, align: 'left' },
          { label: 'PARTY NAME', widthPct: 24, align: 'left' },
          { label: 'TRUCK / ROUTE', widthPct: 24, align: 'left' },
          { label: 'POD STATUS', widthPct: 12, align: 'center' },
          { label: 'BILL STATUS', widthPct: 14, align: 'left' },
          { label: 'DUE AMOUNT', widthPct: 12, align: 'right' },
        ],
        rows: dueRows.map((r) => ({
          line1: [r.cnNo, r.party, r.truck, r.podStatus, r.billStatus, formatINR(r.dueAmt)],
          line2: [formatDateDDMMYYYY(r.cnDate), '', r.route, '', '', ''],
        })),
        totalsLabel: 'TOTAL DUE AMOUNT :',
        totalsLine1: ['', '', '', '', '', formatINR(totDue)],
        totalAmountForWords: totDue,
      },
      company,
      reportOrientation
    );
  };

  const handleMasterTripQuickPdf = async (
    kind: 'PARTY' | 'BROKER' | 'STAFF' | 'MONTHLY' | 'DUE_PARTY'
  ) => {
    const pdf = await buildMasterTripSpecPdf(kind);
    onPreviewPdf(pdf, 'Reports_Ledgers');
  };

  const handleBatchInvoiceRegisterPdf = async (mode: 'preview' | 'print' | 'download') => {
    const todayStr = todayISO();
    const sixMonthsAgoDate = new Date();
    sixMonthsAgoDate.setMonth(sixMonthsAgoDate.getMonth() - 6);
    const sixMonthsAgo = sixMonthsAgoDate.toISOString().slice(0, 10);
    const activeFyNorm = normalizeFyLabel(activeFy);

    const matched = filteredInvoices.filter((inv) => {
      const d = String(inv.invoiceDate || '').slice(0, 10);
      if (batchRange === '1d') return d === todayStr;
      if (batchRange === '6m') return Boolean(d && d >= sixMonthsAgo && d <= todayStr);
      if (batchRange === '1y') {
        return matchesSelectedFinancialYear(inv.financialYear, inv.invoiceDate, activeFy);
      }
      if (batchFrom && d && d < batchFrom) return false;
      if (batchTo && d && d > batchTo) return false;
      return true;
    });

    if (matched.length === 0) {
      setStatusMsg('No invoices matched the selected Batch Print date range.');
      return;
    }

    const periodLabel =
      batchRange === '1d'
        ? `1_Day_${todayStr}`
        : batchRange === '6m'
          ? `6_Months_${sixMonthsAgo}_to_${todayStr}`
          : batchRange === '1y'
            ? isAllFinancialYears(activeFy)
              ? 'All_FYs_Combined'
              : `Full_FY_${activeFyNorm}`
            : `Custom_${batchFrom || 'start'}_to_${batchTo || 'end'}`;

    setBatchBusy(true);
    try {
      const pdf = await generateBatchInvoicesPDF({
        invoices: matched,
        periodLabel,
        company,
        includeAnnexure: false,
        orientation: reportOrientation,
        copyCount: 1,
      });
      if (mode === 'preview') onPreviewPdf(pdf, 'Bills_Invoices');
      else if (mode === 'print') printPdfDirect(pdf);
      else downloadPdfDirect(pdf);
      setStatusMsg(`Combined Batch PDF ready for ${matched.length} Invoice(s) (${periodLabel.replace(/_/g, ' ')}).`);
    } finally {
      setBatchBusy(false);
    }
  };

  const buildCurrentPdf = async (): Promise<GeneratedPdfResult> => {
    if (tab === 'gstRegister') {
      return generateGstRegisterPDF({
        invoices: filteredInvoices,
        subtitle: `Financial Year: ${activeFy} · As of ${formatDateDDMMYYYY(todayISO())} · Total Bills: ${filteredInvoices.length}`,
        company,
        fileName: `GST_Register_${activeFy.replace(/\s+/g, '_')}_${todayISO()}.pdf`,
        orientation: reportOrientation,
      });
    }
    if (tab === 'foxproStatements') {
      return generateFoxproStatementPDF(activeStatementSpec, company, reportOrientation);
    }
    if (tab === 'masterTripStatus') {
      return generateTableReportPDF({
        title: `Master Trip Status Report (${activeFy})`,
        subtitle: `Trips: ${masterTripStatusRows.length} · POD Filter: ${mtsPodFilter}`,
        headers: ['CN Date', 'CN No', 'Party', 'Broker', 'Driver', 'Truck', 'Route', 'Freight / Hire', 'POD Status', 'Bill Status'],
        rows: masterTripStatusRows.map((r) => [
          formatDateDDMMYYYY(r.cnDate),
          r.cnNo,
          r.party,
          r.broker,
          r.driver,
          r.truck,
          r.route,
          `${formatINR(r.freight)} / ${formatINR(r.hireAmt)}`,
          r.podStatus,
          r.billStatus,
        ]),
        company,
        fileName: `Master_Trip_Status_${todayISO()}.pdf`,
        orientation: reportOrientation,
      });
    }
    if (tab === 'invoiceRegister') {
      return generateTableReportPDF({
        title: 'Invoice Register',
        subtitle: `As of ${formatDateDDMMYYYY(todayISO())}`,
        headers: ['Invoice No', 'Date', 'Party Name', 'Freight', 'Total', 'Paid', 'Status'],
        rows: filteredInvoices.map((i) => [
          i.invoiceNo,
          formatDateDDMMYYYY(i.invoiceDate),
          i.partyName,
          formatINR(i.freightCharges),
          formatINR(i.grandTotal),
          formatINR(i.paidAmount),
          i.status,
        ]),
        company,
        fileName: `Invoice_Register_${todayISO()}.pdf`,
        orientation: reportOrientation,
      });
    }
    if (tab === 'partyOutstanding') {
      return generateFoxproStatementPDF(
        {
          title: 'P-A-R-T-Y - W-I-S-E   O-U-T-S-T-A-N-D-I-N-G   R-E-P-O-R-T',
          subtitle: `FY Scope: ${activeFy} · Parties: ${filteredPartyOutstanding.length} · Filter: ${outstandingFilterMode.toUpperCase()}`,
          fileName: `Party_Wise_Outstanding_${todayISO()}.pdf`,
          orientation: reportOrientation,
          summaryLines: [
            { label: 'Total Billed', value: `Rs. ${formatINR(partyOutstandingTotals.billed)}` },
            { label: 'Total TDS', value: `Rs. ${formatINR(partyOutstandingTotals.tds)}` },
            { label: 'Total Paid', value: `Rs. ${formatINR(partyOutstandingTotals.paid)}` },
            { label: 'Net Pending Due', value: `Rs. ${formatINR(partyOutstandingTotals.pending)}` },
          ],
          columns: [
            { label: 'S.NO', widthPct: 5, align: 'center' },
            { label: 'PARTY NAME / GSTIN', widthPct: 31, align: 'left' },
            { label: 'BILLS / FYs', widthPct: 12, align: 'left' },
            { label: 'BILLED (INR)', widthPct: 13, align: 'right' },
            { label: 'TDS + PAID (INR)', widthPct: 19, align: 'right' },
            { label: 'NET PENDING (INR)', widthPct: 20, align: 'right' },
          ],
          rows: filteredPartyOutstanding.map((r, idx) => ({
            line1: [
              String(idx + 1),
              r.partyName,
              `${r.billCount} Bills`,
              formatINR(r.totalBilled),
              formatINR(r.totalPaid + r.totalTds),
              `${formatINR(Math.abs(r.netPending))} ${r.netPending >= 0 ? 'Dr' : 'Cr'}`,
            ],
            line2: [
              '',
              r.gstin || r.phone || '-',
              r.fySummary,
              r.openingDr > 0 ? `Op Dr: ${formatINR(r.openingDr)}` : r.openingCr > 0 ? `Op Cr: ${formatINR(r.openingCr)}` : '',
              `Paid: ${formatINR(r.totalPaid)} | TDS: ${formatINR(r.totalTds)}`,
              r.oldestPendingDays > 0 ? `Oldest Due: ${r.oldestPendingDays}d` : 'Settled / Credit',
            ],
          })),
          totalsLabel: 'TOTAL OUTSTANDING :',
          totalsLine1: [
            '',
            `${filteredPartyOutstanding.length} Parties`,
            `${partyOutstandingTotals.bills} Bills`,
            formatINR(partyOutstandingTotals.billed),
            formatINR(partyOutstandingTotals.paid + partyOutstandingTotals.tds),
            formatINR(partyOutstandingTotals.pending),
          ],
          totalAmountForWords: partyOutstandingTotals.pending,
        },
        company,
        reportOrientation
      );
    }
    if (tab === 'truckBrokerPayable') {
      if (truckBrokerView === 'trip') {
        return generateTableReportPDF({
          title: `Trip-Wise Truck / Broker Balance Payable (${activeFy})`,
          subtitle: `Trips: ${truckBrokerPayableSummary.byTrip.length} · Net Payable: Rs. ${formatINR(truckBrokerPayableSummary.totals.netBalancePayable)}`,
          headers: ['CN No / Date', 'Truck No', 'Broker / Owner', 'Route', 'Gross Hire', 'Adv/Ded/TDS', 'Paid Out', 'Net Payable', 'POD'],
          rows: truckBrokerPayableSummary.byTrip.map((r) => [
            `${r.cnNo} (${formatDateDDMMYYYY(r.cnDate)})`,
            r.truckNo,
            r.brokerOrOwner,
            r.route,
            formatINR(r.grossHire),
            formatINR(r.advancesAndDed),
            formatINR(r.balancePaidOut),
            formatINR(r.netBalancePayable),
            r.podReceived ? 'POD Ready' : 'POD Locked',
          ]),
          company,
          fileName: `Trip_Wise_Payable_${todayISO()}.pdf`,
          orientation: reportOrientation,
        });
      }
      const grpList =
        truckBrokerView === 'broker'
          ? truckBrokerPayableSummary.byBroker
          : truckBrokerPayableSummary.byTruck;
      return generateFoxproStatementPDF(
        {
          title:
            truckBrokerView === 'broker'
              ? 'B-R-O-K-E-R / O-W-N-E-R   B-A-L-A-N-C-E   P-A-Y-A-B-L-E'
              : 'T-R-U-C-K - W-I-S-E   B-A-L-A-N-C-E   P-A-Y-A-B-L-E',
          subtitle: `FY Scope: ${activeFy} · Entries: ${grpList.length}`,
          fileName: `${truckBrokerView === 'broker' ? 'Broker' : 'Truck'}_Balance_Payable_${todayISO()}.pdf`,
          orientation: reportOrientation,
          summaryLines: [
            { label: 'Total Trips', value: String(truckBrokerPayableSummary.totals.trips) },
            { label: 'Gross Hire', value: `Rs. ${formatINR(truckBrokerPayableSummary.totals.grossHire)}` },
            { label: 'Adv + Ded + Paid', value: `Rs. ${formatINR(truckBrokerPayableSummary.totals.advancesAndDed + truckBrokerPayableSummary.totals.balancePaidOut)}` },
            { label: 'Net Balance Payable', value: `Rs. ${formatINR(truckBrokerPayableSummary.totals.netBalancePayable)}` },
          ],
          columns: [
            { label: 'S.NO', widthPct: 6, align: 'center' },
            { label: truckBrokerView === 'broker' ? 'BROKER / OWNER' : 'TRUCK NO / OWNER', widthPct: 30, align: 'left' },
            { label: 'TRIPS / POD', widthPct: 14, align: 'left' },
            { label: 'GROSS HIRE', widthPct: 16, align: 'right' },
            { label: 'ADV + DED + PAID', widthPct: 17, align: 'right' },
            { label: 'NET PAYABLE', widthPct: 17, align: 'right' },
          ],
          rows: grpList.map((r, idx) => ({
            line1: [
              String(idx + 1),
              r.name,
              `${r.trips} Trips`,
              formatINR(r.grossHire),
              formatINR(r.advancesAndDed + r.balancePaidOut),
              formatINR(r.netBalancePayable),
            ],
            line2: [
              '',
              r.secondary,
              `POD Ready: ${r.podReadyCount} | Pending: ${r.podPendingCount}`,
              '',
              `Adv/Ded: ${formatINR(r.advancesAndDed)} | Paid: ${formatINR(r.balancePaidOut)}`,
              r.netBalancePayable > 0 ? 'PAYABLE' : 'SETTLED',
            ],
          })),
          totalsLabel: 'TOTAL PAYABLE :',
          totalsLine1: [
            '',
            `${grpList.length} Accounts`,
            `${truckBrokerPayableSummary.totals.trips} Trips`,
            formatINR(truckBrokerPayableSummary.totals.grossHire),
            formatINR(truckBrokerPayableSummary.totals.advancesAndDed + truckBrokerPayableSummary.totals.balancePaidOut),
            formatINR(truckBrokerPayableSummary.totals.netBalancePayable),
          ],
          totalAmountForWords: truckBrokerPayableSummary.totals.netBalancePayable,
        },
        company,
        reportOrientation
      );
    }
    if (tab === 'purchaseRegister') {
      return generateTableReportPDF({
        title: 'Purchase / Lorry Hire Register',
        subtitle: `As of ${formatDateDDMMYYYY(todayISO())}`,
        headers: ['CN No', 'Truck No', 'Owner', 'Hire (Rs)', 'Advance', 'Balance', 'POD'],
        rows: filteredHires.map((h) => [
          h.cnNo,
          h.truckNo,
          h.ownerName || '-',
          formatINR(h.hireAmount),
          formatINR(h.advancePaid),
          formatINR(h.balancePayable),
          h.podReceived ? `Recd ${formatDateDDMMYYYY(h.podReceiveDate)}` : 'LOCKED',
        ]),
        company,
        fileName: `Lorry_Hire_Register_${todayISO()}.pdf`,
        orientation: reportOrientation,
      });
    }
    if (tab === 'cnWise') {
      return generateTableReportPDF({
        title: 'CN-Wise Income & Expense Report',
        subtitle: `As of ${formatDateDDMMYYYY(todayISO())}`,
        headers: ['CN No', 'Party', 'Truck', 'Route', 'Income', 'Expense', 'Net Margin'],
        rows: filteredCnWise.map((r) => [
          r.cnNo,
          r.party,
          r.truckNo,
          r.route,
          formatINR(r.income),
          formatINR(r.expense),
          formatINR(r.netMargin),
        ]),
        company,
        fileName: `CN_Wise_Profitability_${todayISO()}.pdf`,
        orientation: reportOrientation,
      });
    }
    if (tab === 'lorryWise') {
      return generateTableReportPDF({
        title: 'Lorry-Wise Income & Profitability',
        subtitle: `As of ${formatDateDDMMYYYY(todayISO())}`,
        headers: ['Truck No', 'Trips', 'Freight Revenue', 'Lorry Hire Cost', 'Net Fleet Margin'],
        rows: filteredLorryWise.map((l) => [
          l.truckNo,
          String(l.trips),
          formatINR(l.freightIncome),
          formatINR(l.hireExpense),
          formatINR(l.freightIncome - l.hireExpense),
        ]),
        company,
        fileName: `Lorry_Wise_Profitability_${todayISO()}.pdf`,
        orientation: reportOrientation,
      });
    }
    if (tab === 'aging') {
      return generateTableReportPDF({
        title: 'Party Payment Aging Report',
        subtitle: `As of ${formatDateDDMMYYYY(todayISO())}`,
        headers: ['Invoice No', 'Date', 'Party', 'Total', 'Outstanding', 'Age (Days)', 'Bucket'],
        rows: filteredAging.map((a) => [
          a.invoiceNo,
          formatDateDDMMYYYY(a.invoiceDate),
          a.partyName,
          formatINR(a.grandTotal),
          formatINR(a.outstanding),
          String(a.ageDays),
          a.bucket,
        ]),
        company,
        fileName: `Party_Aging_Report_${todayISO()}.pdf`,
        orientation: reportOrientation,
      });
    }
    if (tab === 'finalResults' && isMasterAdmin) {
      if (finalResultsView === 'trialBalance') {
        const tbRows = [
          ...accountBookRows.map((r) => [
            r.party,
            r.side === 'Dr' ? formatINR(r.netBalance) : '-',
            r.side === 'Cr' ? formatINR(r.netBalance) : '-',
          ]),
          ['Freight & Billing Revenue', '-', formatINR(financials.totalRevenue)],
          ['Lorry Hire Expense', formatINR(financials.lorryHireCost), '-'],
          ['Direct Fleet & Operational Expenses', formatINR(financials.directExpenses), '-'],
        ];
        return generateTableReportPDF({
          title: `Trial Balance (${activeFy})`,
          subtitle: `As of ${formatDateDDMMYYYY(todayISO())} · Accounts: ${tbRows.length}`,
          headers: ['Ledger / Account Head', 'Debit Balance (Rs)', 'Credit Balance (Rs)'],
          rows: tbRows,
          company,
          fileName: `Trial_Balance_${todayISO()}.pdf`,
          orientation: reportOrientation,
        });
      }
      if (finalResultsView === 'incomeExp') {
        return generateTableReportPDF({
          title: `Income & Expenditure Statement (${activeFy})`,
          subtitle: `As of ${formatDateDDMMYYYY(todayISO())}`,
          headers: ['Particulars', 'Category', 'Amount (Rs)'],
          rows: [
            ['Gross Freight & Billing Revenue', 'Income', formatINR(financials.totalRevenue)],
            ['Lorry Hire Payable / Cost', 'Direct Cost', formatINR(financials.lorryHireCost)],
            ['Direct Fleet & Operational Expenses', 'Operating Expense', formatINR(financials.directExpenses)],
            ['Total Expenditure', 'Total Cost', formatINR(financials.totalExpense)],
            ['Net Operating Profit / Surplus', 'Net Result', formatINR(financials.netProfit)],
          ],
          company,
          fileName: `Income_Expenditure_${todayISO()}.pdf`,
          orientation: reportOrientation,
        });
      }
      return generateTableReportPDF({
        title: `Balance Sheet (${activeFy})`,
        subtitle: `As of ${formatDateDDMMYYYY(todayISO())}`,
        headers: ['Side', 'Account Head', 'Amount (Rs)'],
        rows: [
          ['Asset', 'Sundry Debtors (Unpaid Invoices)', formatINR(financials.receivables)],
          ['Liability', 'Sundry Creditors (Pending Lorry Hire)', formatINR(financials.payables)],
          ['Capital / Reserve', 'Current Year Net Operating Profit', formatINR(financials.netProfit)],
          ['Position', 'Net Working Position', formatINR(financials.receivables - financials.payables + financials.netProfit)],
        ],
        company,
        fileName: `Balance_Sheet_${todayISO()}.pdf`,
        orientation: reportOrientation,
      });
    }
    if (tab === 'accountBook' && accountBookSubTab === 'cashBankBook') {
      return generateTableReportPDF({
        title: `Cash / Bank Book (${activeFy})`,
        subtitle: `As of ${formatDateDDMMYYYY(todayISO())} · Entries: ${cashBankBookRows.length}`,
        headers: ['Date', 'Vch No', 'Book', 'Particulars', 'Mode / Ref', 'Receipt (Rs)', 'Payment (Rs)', 'Balance (Rs)'],
        rows: cashBankBookRows.map((r) => [
          r.date ? formatDateDDMMYYYY(r.date) : 'OPENING',
          r.voucherNo,
          r.book,
          r.particulars,
          r.mode,
          r.receipt > 0 ? formatINR(r.receipt) : '-',
          r.payment > 0 ? formatINR(r.payment) : '-',
          formatINR(r.runningBalance),
        ]),
        company,
        fileName: `Cash_Bank_Book_${todayISO()}.pdf`,
        orientation: reportOrientation,
      });
    }
    if (tab === 'accountBook' && accountBookSubTab === 'journalBook') {
      return generateTableReportPDF({
        title: `Journal Book (${activeFy})`,
        subtitle: `As of ${formatDateDDMMYYYY(todayISO())} · Entries: ${journalBookRows.length}`,
        headers: ['Date', 'Vch No', 'Type', 'Debit A/c', 'Credit A/c', 'Narration', 'Amount (Rs)'],
        rows: journalBookRows.map((r) => [
          r.date ? formatDateDDMMYYYY(r.date) : '-',
          r.voucherNo,
          r.voucherType,
          r.drAccount,
          r.crAccount,
          r.narration,
          formatINR(r.amount),
        ]),
        company,
        fileName: `Journal_Book_${todayISO()}.pdf`,
        orientation: reportOrientation,
      });
    }
    if (tab === 'accountBook' && selectedPartyLedger !== 'ALL') {
      const entries = partyLedgerSummary.entries;
      const totDr = entries.reduce((s, r) => s + r.debit, 0);
      const totCr = entries.reduce((s, r) => s + r.credit, 0);
      return generateFoxproStatementPDF(
        {
          title: 'N-E-X-T - G-E-N   P-A-R-T-Y   L-E-D-G-E-R   S-T-A-T-E-M-E-N-T',
          subtitle: `Party: ${selectedPartyLedger} · FY: ${activeFy} · As of ${formatDateDDMMYYYY(todayISO())}`,
          fileName: `Party_Ledger_${selectedPartyLedger.replace(/[^a-zA-Z0-9_-]/g, '_')}_${todayISO()}.pdf`,
          orientation: reportOrientation,
          summaryLines: [
            { label: 'Total Billed', value: `Rs. ${formatINR(partyLedgerSummary.totalBilled)}` },
            { label: 'Total Received', value: `Rs. ${formatINR(partyLedgerSummary.totalReceived)}` },
            { label: 'Total TDS Deducted', value: `Rs. ${formatINR(partyLedgerSummary.totalTds)}` },
            {
              label: 'Net Balance',
              value: `Rs. ${formatINR(partyLedgerSummary.netBalance)} ${partyLedgerSummary.netSide}`,
            },
          ],
          columns: [
            { label: 'DATE / VOUCHER', widthPct: 13, align: 'left' },
            { label: 'PARTICULARS & AUTO NARRATION', widthPct: 36, align: 'left' },
            { label: 'MODE / UPI REF / UTR / CHEQUE', widthPct: 21, align: 'left' },
            { label: 'DEBIT (INR)', widthPct: 10, align: 'right' },
            { label: 'CREDIT (INR)', widthPct: 10, align: 'right' },
            { label: 'BALANCE', widthPct: 10, align: 'right' },
          ],
          rows: entries.map((e) => ({
            line1: [
              e.date ? formatDateDDMMYYYY(e.date) : 'OPENING',
              e.narration,
              e.referenceChain,
              e.debit > 0 ? formatINR(e.debit) : '-',
              e.credit > 0 ? formatINR(e.credit) : '-',
              `${formatINR(e.runningBalance)} ${e.balanceSide}`,
            ],
            line2: [
              e.voucherNo,
              `Type: ${e.type}${e.tdsAmount > 0 ? ` · Sec 194C TDS: Rs. ${formatINR(e.tdsAmount)}` : ''}`,
              [
                e.upiRefId ? `UPI:${e.upiRefId}` : '',
                e.utrNo ? `UTR:${e.utrNo}` : '',
                e.chequeNo ? `CHQ:${e.chequeNo}` : '',
              ]
                .filter(Boolean)
                .join(' | ') || e.paymentMode,
              '',
              e.tdsAmount > 0 ? `TDS ${formatINR(e.tdsAmount)}` : '',
              '',
            ],
          })),
          totalsLabel: 'CLOSING LEDGER TOTALS :',
          totalsLine1: [
            '',
            `TDS Deducted: Rs. ${formatINR(partyLedgerSummary.totalTds)}`,
            '',
            formatINR(totDr),
            formatINR(totCr),
            `${formatINR(partyLedgerSummary.netBalance)} ${partyLedgerSummary.netSide}`,
          ],
          totalAmountForWords: partyLedgerSummary.netBalance,
        },
        company,
        reportOrientation
      );
    }

    return generateFoxproStatementPDF(
      {
        title: 'A-C-C-O-U-N-T   B-O-O-K   &   P-A-R-T-Y   L-E-D-G-E-R   S-U-M-M-A-R-Y',
        subtitle: `FY: ${activeFy} · As of ${formatDateDDMMYYYY(todayISO())} · Accounts: ${filteredAccountBook.length}`,
        fileName: `Account_Book_${todayISO()}.pdf`,
        orientation: reportOrientation,
        summaryLines: [
          { label: 'Total Billed', value: `Rs. ${formatINR(partyLedgerSummary.totalBilled)}` },
          { label: 'Total Received', value: `Rs. ${formatINR(partyLedgerSummary.totalReceived)}` },
          { label: 'Total TDS Deducted', value: `Rs. ${formatINR(partyLedgerSummary.totalTds)}` },
          {
            label: 'Net Balance',
            value: `Rs. ${formatINR(partyLedgerSummary.netBalance)} ${partyLedgerSummary.netSide}`,
          },
        ],
        columns: [
          { label: 'S.NO', widthPct: 6, align: 'center' },
          { label: 'PARTY / ACCOUNT NAME', widthPct: 40, align: 'left' },
          { label: 'TOTAL DEBIT (INR)', widthPct: 18, align: 'right' },
          { label: 'TOTAL CREDIT (INR)', widthPct: 18, align: 'right' },
          { label: 'NET BALANCE', widthPct: 18, align: 'right' },
        ],
        rows: filteredAccountBook.map((r, idx) => ({
          line1: [
            String(idx + 1),
            r.party,
            formatINR(r.debit),
            formatINR(r.credit),
            `${formatINR(r.netBalance)} ${r.side}`,
          ],
        })),
        totalsLabel: 'TOTAL IN RUPEES :',
        totalsLine1: [
          '',
          '',
          formatINR(filteredAccountBook.reduce((s, r) => s + r.debit, 0)),
          formatINR(filteredAccountBook.reduce((s, r) => s + r.credit, 0)),
          `${formatINR(partyLedgerSummary.netBalance)} ${partyLedgerSummary.netSide}`,
        ],
        totalAmountForWords: partyLedgerSummary.netBalance,
      },
      company,
      reportOrientation
    );
  };

  const handleReportPdfAction = async (mode: 'preview' | 'print' | 'download' | 'whatsapp' | 'email') => {
    const pdf = await buildCurrentPdf();
    if (mode === 'preview') onPreviewPdf(pdf, 'Reports_Ledgers');
    else if (mode === 'print') printPdfDirect(pdf);
    else if (mode === 'download') downloadPdfDirect(pdf);
    else {
      const matchedParty =
        selectedPartyLedger !== 'ALL'
          ? parties.find((p) => p.name.trim().toLowerCase() === selectedPartyLedger.trim().toLowerCase())
          : undefined;
      const res = await sharePdfDirect({
        pdf,
        channel: mode,
        phone: matchedParty?.phone,
        email: matchedParty?.email,
        partyName: selectedPartyLedger !== 'ALL' ? selectedPartyLedger : company.companyName || 'Dolphin Road Carrier',
        docNo: pdf.fileName.replace(/\.pdf$/i, ''),
        docLabel: `ERP Report (${activeFy})`,
        company,
      });
      setStatusMsg(res.message);
    }
  };

  // Column definitions
  const invCols: TableColumn<Invoice>[] = useMemo(
    () => [
      { key: 'no', header: 'Invoice No', cellClassName: 'font-mono-num font-bold text-blue-800', render: (i) => i.invoiceNo },
      { key: 'date', header: 'Date', cellClassName: 'font-mono-num', render: (i) => formatDateDDMMYYYY(i.invoiceDate) },
      { key: 'party', header: 'Party Name', render: (i) => i.partyName },
      { key: 'freight', header: 'Freight (₹)', headerClassName: 'text-right', cellClassName: 'text-right font-mono-num', render: (i) => formatINR(i.freightCharges) },
      {
        key: 'gst',
        header: 'GST (RCM/FCM)',
        headerClassName: 'text-right',
        cellClassName: 'text-right font-mono-num',
        render: (i) => `${formatINR(i.totalTax)} (${i.reverseCharge ? 'RCM' : 'FCM'})`,
      },
      { key: 'total', header: 'Grand Total (₹)', headerClassName: 'text-right', cellClassName: 'text-right font-mono-num font-bold', render: (i) => formatINR(i.grandTotal) },
      { key: 'status', header: 'Status', cellClassName: 'font-semibold', render: (i) => i.status },
    ],
    []
  );

  const hireCols: TableColumn<LorryHire>[] = useMemo(
    () => [
      { key: 'cnNo', header: 'CN No', cellClassName: 'font-mono-num font-bold text-blue-800', render: (h) => h.cnNo },
      { key: 'truck', header: 'Truck No', cellClassName: 'font-mono-num', render: (h) => h.truckNo },
      { key: 'owner', header: 'Owner / Broker', render: (h) => h.ownerName || h.brokerName || '-' },
      { key: 'hire', header: 'Hire (₹)', headerClassName: 'text-right', cellClassName: 'text-right font-mono-num', render: (h) => formatINR(h.hireAmount) },
      { key: 'adv', header: 'Advance (₹)', headerClassName: 'text-right', cellClassName: 'text-right font-mono-num', render: (h) => formatINR(h.advancePaid) },
      { key: 'bal', header: 'Net Payable (₹)', headerClassName: 'text-right', cellClassName: 'text-right font-mono-num font-bold', render: (h) => formatINR(h.balancePayable) },
      { key: 'pod', header: 'POD Status', render: (h) => (h.podReceived ? 'Received' : 'Locked') },
    ],
    []
  );

  const cnWiseCols: TableColumn<(typeof cnWiseRows)[number]>[] = useMemo(
    () => [
      { key: 'cnNo', header: 'CN No', cellClassName: 'font-mono-num font-bold text-blue-800', render: (r) => r.cnNo },
      { key: 'party', header: 'Consignor', render: (r) => r.party },
      { key: 'truck', header: 'Truck', cellClassName: 'font-mono-num', render: (r) => r.truckNo },
      { key: 'route', header: 'Route', render: (r) => r.route },
      { key: 'inc', header: 'Freight Income (₹)', headerClassName: 'text-right', cellClassName: 'text-right font-mono-num text-emerald-700 font-semibold', render: (r) => formatINR(r.income) },
      { key: 'exp', header: 'Hire + Expense (₹)', headerClassName: 'text-right', cellClassName: 'text-right font-mono-num text-orange-700', render: (r) => formatINR(r.expense) },
      {
        key: 'net',
        header: 'Net Margin (₹)',
        headerClassName: 'text-right',
        cellClassName: 'text-right font-mono-num font-bold',
        render: (r) => (
          <span className={r.netMargin >= 0 ? 'text-emerald-700' : 'text-red-700'}>
            {formatINR(r.netMargin)}
          </span>
        ),
      },
    ],
    []
  );

  const lorryWiseCols: TableColumn<(typeof lorryWiseRows)[number]>[] = useMemo(
    () => [
      { key: 'truck', header: 'Truck No', cellClassName: 'font-mono-num font-bold text-blue-800', render: (l) => l.truckNo },
      { key: 'trips', header: 'Trips', headerClassName: 'text-right', cellClassName: 'text-right font-mono-num', render: (l) => l.trips },
      { key: 'rev', header: 'Freight Revenue (₹)', headerClassName: 'text-right', cellClassName: 'text-right font-mono-num text-emerald-700', render: (l) => formatINR(l.freightIncome) },
      { key: 'cost', header: 'Lorry Hire Cost (₹)', headerClassName: 'text-right', cellClassName: 'text-right font-mono-num text-orange-700', render: (l) => formatINR(l.hireExpense) },
      { key: 'net', header: 'Net Fleet Margin (₹)', headerClassName: 'text-right', cellClassName: 'text-right font-mono-num font-bold', render: (l) => formatINR(l.freightIncome - l.hireExpense) },
    ],
    []
  );

  const agingCols: TableColumn<(typeof agingRows)[number]>[] = useMemo(
    () => [
      { key: 'no', header: 'Invoice No', cellClassName: 'font-mono-num font-bold text-blue-800', render: (a) => a.invoiceNo },
      { key: 'date', header: 'Bill Date', cellClassName: 'font-mono-num', render: (a) => formatDateDDMMYYYY(a.invoiceDate) },
      { key: 'party', header: 'Party Name', render: (a) => a.partyName },
      { key: 'out', header: 'Outstanding (₹)', headerClassName: 'text-right', cellClassName: 'text-right font-mono-num font-bold text-red-700', render: (a) => formatINR(a.outstanding) },
      { key: 'age', header: 'Age (Days)', headerClassName: 'text-right', cellClassName: 'text-right font-mono-num', render: (a) => `${a.ageDays}d` },
      { key: 'bucket', header: 'Aging Bucket', cellClassName: 'font-semibold', render: (a) => a.bucket },
    ],
    []
  );

  const accountBookCols: TableColumn<(typeof accountBookRows)[number]>[] = useMemo(
    () => [
      { key: 'party', header: 'Account / Party Name', cellClassName: 'font-semibold', render: (r) => r.party },
      { key: 'dr', header: 'Total Debit (₹)', headerClassName: 'text-right', cellClassName: 'text-right font-mono-num', render: (r) => formatINR(r.debit) },
      { key: 'cr', header: 'Total Credit (₹)', headerClassName: 'text-right', cellClassName: 'text-right font-mono-num', render: (r) => formatINR(r.credit) },
      {
        key: 'bal',
        header: 'Closing Balance (₹)',
        headerClassName: 'text-right',
        cellClassName: 'text-right font-mono-num font-bold',
        render: (r) => `₹ ${formatINR(r.netBalance)} ${r.side}`,
      },
      {
        key: 'ledger',
        header: 'Next-Gen Ledger',
        headerClassName: 'text-right',
        cellClassName: 'text-right whitespace-nowrap',
        render: (r) => (
          <button
            type="button"
            onClick={() => setSelectedPartyLedger(r.party)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-50 hover:bg-blue-100 text-blue-800 text-[11px] font-bold cursor-pointer"
          >
            <Eye className="w-3 h-3" />
            View Ledger
          </button>
        ),
      },
    ],
    []
  );

  const overdue15And30List = useMemo(
    () =>
      invoices
        .filter((inv) => {
          if (inv.finalized === false || inv.docKind === 'Credit Note' || inv.status === 'Paid') return false;
          const due = roundPaise(Number(inv.grandTotal || 0) - Number(inv.paidAmount || 0) - Number(inv.tdsAmount || 0));
          return due > 1 && getInvoicePendingDays(inv) >= 15;
        })
        .map((inv) => {
          const days = getInvoicePendingDays(inv);
          const p = parties.find(
            (x) => x.name.trim().toLowerCase() === (inv.partyName || '').trim().toLowerCase()
          );
          return { inv, days, party: p };
        })
        .sort((a, b) => b.days - a.days),
    [invoices, parties]
  );

  const followUpParties = useMemo(() => {
    const baseParties = parties.filter(
      (p) => p.partyType === 'Customer' || p.partyType === 'Consignor' || p.partyType === 'Consignee'
    );
    return baseParties
      .map((p) => {
        const partyCns = dedupeAndSortConsignments(
          consignments.filter(
            (cn) =>
              cn.billingPartyName?.toLowerCase() === p.name.toLowerCase() ||
              cn.consignorName?.toLowerCase() === p.name.toLowerCase()
          ),
          'desc'
        );
        const lastCn = partyCns[0];
        const daysSinceLast = lastCn?.cnDate ? daysSinceDate(lastCn.cnDate) : 99;
        const routeText = `${p.address || ''} ${lastCn?.toState || ''} ${lastCn?.toCity || ''} ${lastCn?.fromCity || ''}`;
        return {
          party: p,
          lastCn,
          daysSinceLast,
          routeText,
          dueForFollowUp: daysSinceLast >= 3,
        };
      })
      .filter((row) => {
        if (corridorFilter !== 'ALL') {
          if (!row.routeText.toLowerCase().includes(corridorFilter.toLowerCase())) {
            return false;
          }
        }
        const q = debouncedSearch.trim().toLowerCase();
        if (q) {
          return `${row.party.name} ${row.routeText} ${row.party.phone || ''}`
            .toLowerCase()
            .includes(q);
        }
        return true;
      })
      .sort((a, b) => b.daysSinceLast - a.daysSinceLast);
  }, [parties, consignments, corridorFilter, debouncedSearch]);

  const tabs: Array<{ id: ReportTab; label: string; adminOnly?: boolean }> = [
    { id: 'gstRegister', label: 'G-S-T R-E-G-I-S-T-E-R' },
    { id: 'gstFilingHub', label: 'GST & RCM Filing Hub' },
    { id: 'pdfVault', label: 'PDF Store Vault (5 Folders)' },
    { id: 'foxproStatements', label: 'FoxPro Statements (6)' },
    { id: 'masterTripStatus', label: 'Master Trip Status' },
    { id: 'invoiceRegister', label: 'Invoice Register' },
    { id: 'partyOutstanding', label: 'Party Outstanding' },
    { id: 'truckBrokerPayable', label: 'Truck / Broker Payable' },
    { id: 'purchaseRegister', label: 'Purchase / Lorry Hire' },
    { id: 'cnWise', label: 'CN-Wise P&L' },
    { id: 'lorryWise', label: 'Lorry-Wise P&L' },
    { id: 'tripProfit', label: 'Trip Expense & Net Profit' },
    { id: 'aging', label: 'Payment Aging' },
    { id: 'partyFollowUp', label: '15/30d Alerts & Party Load' },
    { id: 'accountBook', label: 'Account Book' },
    { id: 'finalResults', label: 'Final Results (P&L / BS)', adminOnly: true },
    { id: 'aiAdvisor', label: 'AI MIS Advisor', adminOnly: true },
  ];

  const visibleTabs = tabs.filter((t) => isMasterAdmin || !t.adminOnly);

  const isTableTab =
    tab !== 'finalResults' &&
    tab !== 'aiAdvisor' &&
    tab !== 'partyFollowUp' &&
    tab !== 'gstFilingHub' &&
    tab !== 'pdfVault' &&
    tab !== 'tripProfit';

  return (
    <div className="space-y-4 drc-sheet-ledger rounded-xl p-2 sm:p-3">
      <div className="bg-white p-2 rounded-xl border border-slate-200 shadow-sm flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {visibleTabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors cursor-pointer whitespace-nowrap ${
                tab === t.id
                  ? 'bg-[#0D47A1] text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {isTableTab && (
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter current register..."
                className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 text-xs w-44 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
            </div>
          )}

          {tab !== 'aiAdvisor' && tab !== 'gstFilingHub' && tab !== 'pdfVault' && tab !== 'tripProfit' && (
            <>
              <OrientationToggle value={reportOrientation} onChange={setReportOrientation} compact />
              <button
                type="button"
                onClick={() => void handleReportPdfAction('preview')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <Eye className="w-3.5 h-3.5" />
                Print Preview
              </button>
              <button
                type="button"
                onClick={() => void handleReportPdfAction('print')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <Printer className="w-3.5 h-3.5" />
                Print Out
              </button>
              <button
                type="button"
                onClick={() => void handleReportPdfAction('download')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Download PDF
              </button>
              <button
                type="button"
                onClick={() => void handleReportPdfAction('whatsapp')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-green-600 hover:bg-green-700 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <MessageCircle className="w-3.5 h-3.5" />
                WhatsApp
              </button>
              <button
                type="button"
                onClick={() => void handleReportPdfAction('email')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <Mail className="w-3.5 h-3.5" />
                Email
              </button>
              <button
                type="button"
                onClick={() => setScannerOpen(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-amber-300 text-xs font-bold cursor-pointer whitespace-nowrap"
              >
                <ScanLine className="w-3.5 h-3.5" />
                Scan Doc
              </button>
            </>
          )}
        </div>
      </div>

      {scannedDocInfo && (
        <div className="px-4 py-2 rounded-lg bg-blue-50 border border-blue-200 text-blue-900 text-xs flex items-center justify-between gap-2">
          <span>
            Attached Scanned Document: <strong>{scannedDocInfo.fileName}</strong>
          </span>
          <div className="flex items-center gap-2">
            <a
              href={scannedDocInfo.dataUrl}
              download={scannedDocInfo.fileName}
              className="px-2 py-0.5 rounded bg-blue-700 text-white font-bold"
            >
              Download Scan
            </a>
            <button
              type="button"
              onClick={() => setScannedDocInfo(null)}
              className="text-red-700 font-bold cursor-pointer"
            >
              Clear
            </button>
          </div>
        </div>
      )}

      {statusMsg && (
        <div className="px-4 py-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold">
          {statusMsg}
        </div>
      )}

      {/* TAB: FOXPRO-STYLE "G-S-T R-E-G-I-S-T-E-R" (TWO-LINE ROWS + TOTAL IN RUPEES) */}
      {tab === 'gstRegister' && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="bg-gradient-to-r from-[#0D47A1] to-[#1976D2] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-bold tracking-wider">
              <FileSpreadsheet className="w-4 h-4" />
              <span>G-S-T R-E-G-I-S-T-E-R ({filteredInvoices.length} Bills)</span>
            </div>
            <span className="text-xs text-blue-100">
              FoxPro Two-Line Format · Use Print Preview / Download PDF for Landscape A4
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs border-collapse font-mono-num">
              <thead className="bg-slate-100 text-slate-800 border-b border-slate-300">
                <tr>
                  <th className="p-2 text-center">S.NO</th>
                  <th className="p-2 text-left">
                    <div>BILL NO</div>
                    <div className="text-[10px] text-slate-500">BL. DATE</div>
                  </th>
                  <th className="p-2 text-left">
                    <div>PARTY NAME</div>
                    <div className="text-[10px] text-slate-500">GSTIN / COUNTRY</div>
                  </th>
                  <th className="p-2 text-right">FREIGHT CHARGES</th>
                  <th className="p-2 text-right">TAXABLE VALUE</th>
                  <th className="p-2 text-right">
                    <div>SGST AMT</div>
                    <div className="text-[10px] text-slate-500">CGST AMT</div>
                  </th>
                  <th className="p-2 text-right">
                    <div>IGST AMT</div>
                    <div className="text-[10px] text-slate-500">TOT GST</div>
                  </th>
                  <th className="p-2 text-right">TOTAL AMOUNT</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {filteredInvoices.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="p-8 text-center text-slate-500 font-sans">
                      No invoices recorded in {activeFy}.
                    </td>
                  </tr>
                ) : (
                  filteredInvoices.map((inv, idx) => {
                    const freight = Number(inv.freightCharges || 0);
                    const extras = computeInvoiceExtrasTotal(inv);
                    const taxable = roundPaise(freight + extras);
                    return (
                      <tr key={inv.id} className="hover:bg-blue-50/40">
                        <td className="p-2 text-center font-bold text-slate-600">{idx + 1}</td>
                        <td className="p-2">
                          <div className="font-bold text-blue-800">{inv.invoiceNo}</div>
                          <div className="text-[10px] text-slate-500">{formatDateDDMMYYYY(inv.invoiceDate)}</div>
                        </td>
                        <td className="p-2 font-sans">
                          <div className="font-bold text-slate-900">{inv.partyName}</div>
                          <div className="text-[10px] font-mono-num text-slate-500">
                            {inv.billingCountry && inv.billingCountry !== 'India'
                              ? `${inv.billingCountry.toUpperCase()} (EXPORT 0%) · PAN: ${inv.partyPan || '-'}`
                              : `${inv.partyGstin || 'UNREGISTERED'} · ${inv.gstPaidBy || (inv.reverseCharge ? 'Consignee' : 'Transporter')}`}
                          </div>
                        </td>
                        <td className="p-2 text-right">{formatINR(freight)}</td>
                        <td className="p-2 text-right">{formatINR(taxable)}</td>
                        <td className="p-2 text-right">
                          <div>{formatINR(inv.sgstAmt || 0)}</div>
                          <div className="text-[10px] text-slate-500">{formatINR(inv.cgstAmt || 0)}</div>
                        </td>
                        <td className="p-2 text-right">
                          <div>{formatINR(inv.igstAmt || 0)}</div>
                          <div className="text-[10px] font-bold text-slate-700">{formatINR(inv.totalTax || 0)}</div>
                        </td>
                        <td className="p-2 text-right font-bold text-blue-900">
                          <div>{formatINR(inv.grandTotal)}</div>
                          <div className="text-[10px] font-normal text-slate-500">{inv.status}</div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
              <tfoot className="bg-slate-100 border-t-2 border-slate-400 font-bold text-slate-900">
                <tr>
                  <td colSpan={3} className="p-2.5 text-right text-blue-900">
                    TOTAL IN RUPEES :
                  </td>
                  <td className="p-2.5 text-right">{formatINR(gstRegisterTotals.freight)}</td>
                  <td className="p-2.5 text-right">{formatINR(gstRegisterTotals.taxable)}</td>
                  <td className="p-2.5 text-right">
                    <div>S: {formatINR(gstRegisterTotals.sgst)}</div>
                    <div className="text-[10px]">C: {formatINR(gstRegisterTotals.cgst)}</div>
                  </td>
                  <td className="p-2.5 text-right">
                    <div>I: {formatINR(gstRegisterTotals.igst)}</div>
                    <div className="text-[10px]">T: {formatINR(gstRegisterTotals.totGst)}</div>
                  </td>
                  <td className="p-2.5 text-right text-blue-900 text-sm">
                    ₹ {formatINR(gstRegisterTotals.grandTotal)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {/* TAB: GST & RCM REPORT & ONLINE FILING HUB */}
      {tab === 'gstFilingHub' && (
        <GstFilingHubModule
          invoices={invoices}
          logisticsInvoices={logisticsInvoices}
          consignments={consignments}
          transactions={transactions}
          company={company}
          activeFy={activeFy}
          ownerUid={ownerUid}
          driveAccessToken={driveAccessToken}
          onConnectDrive={onConnectDrive}
          onPreviewPdf={onPreviewPdf}
        />
      )}

      {/* TAB: 5-FOLDER DATE-GROUPED PDF STORE VAULT */}
      {tab === 'pdfVault' && (
        <PdfStoreVaultPanel
          company={company}
          parties={parties}
          driveAccessToken={driveAccessToken}
          onConnectDrive={onConnectDrive}
          onPreviewPdf={(pdf, folder) => onPreviewPdf(pdf, folder as DriveFolderName)}
        />
      )}

      {/* TAB: FOXPRO STATEMENTS CENTER (PARTY, DRIVER, BROKER, OWNER, DAILY TRIP, LOGISTICS BILL) */}
      {tab === 'foxproStatements' && (
        <div className="space-y-3">
          <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              {(
                [
                  ['party', 'Party Statement'],
                  ['driver', 'Driver Statement'],
                  ['broker', 'Broker Statement'],
                  ['owner', 'Owner Statement'],
                  ['dailyTrip', 'Daily Trip Report'],
                  ['logisticsBill', 'Logistics Bill Register'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setStatementKind(id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold cursor-pointer ${
                    statementKind === id
                      ? 'bg-[#0D47A1] text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs">
              <div className="flex-1 min-w-[200px]">
                <input
                  type="text"
                  value={statementFilter}
                  onChange={(e) => setStatementFilter(e.target.value)}
                  placeholder={`Filter ${statementKind} statement (name, CN, truck, bill)...`}
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300"
                />
              </div>
              {statementKind === 'dailyTrip' && (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex rounded-lg border border-slate-300 bg-slate-100 p-0.5">
                    {(
                      [
                        ['ALL', 'All CNs'],
                        ['WITH_POD', 'With POD'],
                        ['WITHOUT_POD', 'Without POD'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setDailyPodFilter(id)}
                        className={`px-2 py-1 rounded-md text-[11px] font-bold cursor-pointer ${
                          dailyPodFilter === id
                            ? 'bg-slate-900 text-white'
                            : 'text-slate-700 hover:bg-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <label className="font-semibold text-slate-700">Exact:</label>
                    <input
                      type="date"
                      value={tripDateFilter}
                      onChange={(e) => {
                        setTripDateFilter(e.target.value);
                        if (e.target.value) {
                          setTripDateFrom('');
                          setTripDateTo('');
                        }
                      }}
                      className="px-2 py-1 rounded-lg border border-slate-300 font-mono-num"
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <label className="font-semibold text-slate-700">From:</label>
                    <input
                      type="date"
                      value={tripDateFrom}
                      onChange={(e) => {
                        setTripDateFrom(e.target.value);
                        if (e.target.value) setTripDateFilter('');
                      }}
                      className="px-2 py-1 rounded-lg border border-slate-300 font-mono-num"
                    />
                    <label className="font-semibold text-slate-700">To:</label>
                    <input
                      type="date"
                      value={tripDateTo}
                      onChange={(e) => {
                        setTripDateTo(e.target.value);
                        if (e.target.value) setTripDateFilter('');
                      }}
                      className="px-2 py-1 rounded-lg border border-slate-300 font-mono-num"
                    />
                  </div>
                  {(tripDateFilter || tripDateFrom || tripDateTo || dailyPodFilter !== 'ALL') && (
                    <button
                      type="button"
                      onClick={() => {
                        setTripDateFilter('');
                        setTripDateFrom('');
                        setTripDateTo('');
                        setDailyPodFilter('ALL');
                      }}
                      className="text-blue-700 font-semibold hover:underline cursor-pointer"
                    >
                      Reset
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="bg-slate-800 text-white px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
              <span className="font-mono-num">{activeStatementSpec.title}</span>
              <span>{activeStatementSpec.subtitle}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse font-mono-num">
                <thead className="bg-slate-100 text-slate-800 border-b border-slate-300">
                  <tr>
                    {activeStatementSpec.columns.map((col, idx) => (
                      <th
                        key={idx}
                        className={`p-2 ${
                          col.align === 'right'
                            ? 'text-right'
                            : col.align === 'center'
                              ? 'text-center'
                              : 'text-left'
                        }`}
                      >
                        {col.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {activeStatementSpec.rows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={activeStatementSpec.columns.length}
                        className="p-8 text-center text-slate-500 font-sans"
                      >
                        No matching entries found for this statement.
                      </td>
                    </tr>
                  ) : (
                    activeStatementSpec.rows.map((row, rIdx) => (
                      <tr key={rIdx} className="hover:bg-blue-50/40">
                        {activeStatementSpec.columns.map((col, cIdx) => (
                          <td
                            key={cIdx}
                            className={`p-2 ${
                              col.align === 'right'
                                ? 'text-right'
                                : col.align === 'center'
                                  ? 'text-center'
                                  : 'text-left'
                            }`}
                          >
                            <div className={cIdx === 0 || col.align === 'right' ? 'font-bold' : 'font-semibold'}>
                              {row.line1[cIdx] || '-'}
                            </div>
                            {row.line2?.[cIdx] && (
                              <div className="text-[10px] text-slate-500">{row.line2[cIdx]}</div>
                            )}
                          </td>
                        ))}
                      </tr>
                    ))
                  )}
                </tbody>
                {activeStatementSpec.totalsLine1 && (
                  <tfoot className="bg-slate-100 border-t-2 border-slate-400 font-bold text-slate-900">
                    <tr>
                      {activeStatementSpec.columns.map((col, cIdx) => (
                        <td
                          key={cIdx}
                          className={`p-2.5 ${
                            col.align === 'right'
                              ? 'text-right'
                              : col.align === 'center'
                                ? 'text-center'
                                : 'text-left'
                          }`}
                        >
                          {cIdx === 1 && !activeStatementSpec.totalsLine1?.[1] ? (
                            <span className="text-blue-900">{activeStatementSpec.totalsLabel || 'TOTAL IN RUPEES :'}</span>
                          ) : (
                            activeStatementSpec.totalsLine1?.[cIdx] || ''
                          )}
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        </div>
      )}

      {tab === 'masterTripStatus' && (
        <div className="space-y-3">
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-3 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">
                  Master Trip Status Register ({masterTripStatusRows.length} Trips)
                </h3>
                <p className="text-[11px] text-slate-500">
                  Complete CN Date, Party, Broker, Driver, Truck, Route, Freight/Hire, POD Status &amp; Bill Status with 5 Dedicated 1-Click PDFs
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['PARTY', 'PARTY PDF', 'bg-blue-700 hover:bg-blue-800'],
                    ['BROKER', 'BROKER PDF', 'bg-amber-600 hover:bg-amber-700'],
                    ['STAFF', 'STAFF PDF', 'bg-indigo-700 hover:bg-indigo-800'],
                    ['MONTHLY', 'MONTHLY PDF', 'bg-emerald-700 hover:bg-emerald-800'],
                    ['DUE_PARTY', 'DUE PARTY PDF', 'bg-rose-700 hover:bg-rose-800'],
                  ] as const
                ).map(([kind, label, cls]) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => void handleMasterTripQuickPdf(kind)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-white text-xs font-extrabold cursor-pointer ${cls}`}
                  >
                    <FileText className="w-3.5 h-3.5" />
                    {label}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    downloadCsvRows(
                      `Master_Trip_Status_${todayISO()}.csv`,
                      ['CN Date', 'CN No', 'Party', 'Broker', 'Driver', 'Truck', 'Route', 'Freight', 'Hire', 'POD Status', 'Bill Status'],
                      masterTripStatusRows.map((r) => [
                        formatDateDDMMYYYY(r.cnDate),
                        r.cnNo,
                        r.party,
                        r.broker,
                        r.driver,
                        r.truck,
                        r.route,
                        r.freight,
                        r.hireAmt,
                        r.podStatus,
                        r.billStatus,
                      ])
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  CSV
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 text-xs">
              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">From Date</label>
                <input
                  type="date"
                  value={mtsFromDate}
                  onChange={(e) => setMtsFromDate(e.target.value)}
                  className="w-full px-2 py-1.5 rounded-lg border border-slate-300 font-mono-num"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">To Date</label>
                <input
                  type="date"
                  value={mtsToDate}
                  onChange={(e) => setMtsToDate(e.target.value)}
                  className="w-full px-2 py-1.5 rounded-lg border border-slate-300 font-mono-num"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">Party Filter</label>
                <input
                  type="text"
                  value={mtsPartyFilter}
                  onChange={(e) => setMtsPartyFilter(e.target.value)}
                  placeholder="Party name..."
                  className="w-full px-2 py-1.5 rounded-lg border border-slate-300"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">Broker Filter</label>
                <input
                  type="text"
                  value={mtsBrokerFilter}
                  onChange={(e) => setMtsBrokerFilter(e.target.value)}
                  placeholder="Broker name..."
                  className="w-full px-2 py-1.5 rounded-lg border border-slate-300"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">Driver Filter</label>
                <input
                  type="text"
                  value={mtsDriverFilter}
                  onChange={(e) => setMtsDriverFilter(e.target.value)}
                  placeholder="Driver name..."
                  className="w-full px-2 py-1.5 rounded-lg border border-slate-300"
                />
              </div>
              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">POD Status</label>
                <select
                  value={mtsPodFilter}
                  onChange={(e) => setMtsPodFilter(e.target.value as 'ALL' | 'WITH_POD' | 'WITHOUT_POD')}
                  className="w-full px-2 py-1.5 rounded-lg border border-slate-300 bg-white font-semibold"
                >
                  <option value="ALL">All POD Status</option>
                  <option value="WITH_POD">With POD</option>
                  <option value="WITHOUT_POD">Without POD</option>
                </select>
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                <tr>
                  <th className="p-2 text-left">CN Date</th>
                  <th className="p-2 text-left">CN No</th>
                  <th className="p-2 text-left">Party</th>
                  <th className="p-2 text-left">Broker</th>
                  <th className="p-2 text-left">Driver</th>
                  <th className="p-2 text-left">Truck</th>
                  <th className="p-2 text-left">Route</th>
                  <th className="p-2 text-right">Freight / Hire (₹)</th>
                  <th className="p-2 text-center">POD Status</th>
                  <th className="p-2 text-left">Bill Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {masterTripStatusRows.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="p-8 text-center text-slate-500">
                      No trips match the selected filters.
                    </td>
                  </tr>
                ) : (
                  masterTripStatusRows.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="p-2 font-mono-num whitespace-nowrap">{formatDateDDMMYYYY(r.cnDate)}</td>
                      <td className="p-2 font-mono-num font-bold text-blue-800 whitespace-nowrap">{r.cnNo}</td>
                      <td className="p-2 font-semibold text-slate-900">{r.party}</td>
                      <td className="p-2 text-slate-700">{r.broker}</td>
                      <td className="p-2 text-slate-700">{r.driver}</td>
                      <td className="p-2 font-mono-num font-semibold">{r.truck}</td>
                      <td className="p-2 text-slate-700">{r.route}</td>
                      <td className="p-2 text-right font-mono-num whitespace-nowrap">
                        <span className="text-emerald-700 font-bold">{formatINR(r.freight)}</span>
                        <span className="text-slate-400"> / </span>
                        <span className="text-orange-700">{formatINR(r.hireAmt)}</span>
                      </td>
                      <td className="p-2 text-center">
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            r.hasPod ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {r.podStatus}
                        </span>
                      </td>
                      <td className="p-2 font-mono-num text-[11px] font-semibold">{r.billStatus}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'invoiceRegister' && (
        <div className="space-y-3">
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 font-extrabold text-slate-800">
                <Layers className="w-4 h-4 text-blue-700" />
                Batch Invoice PDF (All Selected Invoices in 1 File):
              </span>
              {(
                [
                  ['1d', '1 Day'],
                  ['6m', '6 Months'],
                  ['1y', 'Full Year'],
                  ['custom', 'Custom Dates'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setBatchRange(id)}
                  className={`px-2.5 py-1 rounded-lg font-bold cursor-pointer ${
                    batchRange === id
                      ? 'bg-[#0D47A1] text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
              {batchRange === 'custom' && (
                <div className="flex items-center gap-1.5">
                  <input
                    type="date"
                    value={batchFrom}
                    onChange={(e) => setBatchFrom(e.target.value)}
                    className="px-2 py-1 rounded border border-slate-300 font-mono-num"
                  />
                  <span>to</span>
                  <input
                    type="date"
                    value={batchTo}
                    onChange={(e) => setBatchTo(e.target.value)}
                    className="px-2 py-1 rounded border border-slate-300 font-mono-num"
                  />
                </div>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={batchBusy}
                onClick={() => void handleBatchInvoiceRegisterPdf('preview')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-bold cursor-pointer disabled:opacity-50"
              >
                <Eye className="w-3.5 h-3.5" />
                Preview Batch
              </button>
              <button
                type="button"
                disabled={batchBusy}
                onClick={() => void handleBatchInvoiceRegisterPdf('download')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5" />
                Combined PDF
              </button>
              <button
                type="button"
                disabled={batchBusy}
                onClick={() => void handleBatchInvoiceRegisterPdf('print')}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 text-white font-bold cursor-pointer disabled:opacity-50"
              >
                <Printer className="w-3.5 h-3.5" />
                Print All
              </button>
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <PaginatedDataTable
              data={filteredInvoices}
              columns={invCols}
              getRowId={(i) => i.id}
              defaultPageSize={50}
              emptyMessage="No invoices in register."
            />
          </div>
        </div>
      )}

      {tab === 'purchaseRegister' && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <PaginatedDataTable
            data={filteredHires}
            columns={hireCols}
            getRowId={(h) => h.id}
            defaultPageSize={50}
            emptyMessage="No lorry hire entries recorded."
          />
        </div>
      )}

      {tab === 'cnWise' && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <PaginatedDataTable
            data={filteredCnWise}
            columns={cnWiseCols}
            getRowId={(r) => r.cnNo}
            defaultPageSize={50}
            emptyMessage="No CN-wise records found."
          />
        </div>
      )}

      {tab === 'lorryWise' && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <PaginatedDataTable
            data={filteredLorryWise}
            columns={lorryWiseCols}
            getRowId={(l) => l.truckNo}
            defaultPageSize={50}
            emptyMessage="No truck-wise statistics yet."
          />
        </div>
      )}

      {tab === 'aging' && (
        <div className="space-y-3">
          {overdue15And30List.length > 0 && (
            <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 font-bold text-amber-950">
                <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
                <span>
                  {overdue15And30List.length} Unpaid Invoice(s) Reached 15d / 30d+ Alert Threshold
                </span>
              </div>
              <button
                type="button"
                onClick={() => setTab('partyFollowUp')}
                className="px-3 py-1.5 rounded-lg bg-[#0D47A1] hover:bg-[#0A3882] text-white font-bold cursor-pointer"
              >
                Open 15/30d Alert &amp; WhatsApp/Email Desk
              </button>
            </div>
          )}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <PaginatedDataTable
              data={filteredAging}
              columns={agingCols}
              getRowId={(a) => a.invoiceNo}
              defaultPageSize={50}
              emptyMessage="No outstanding invoices."
            />
          </div>
        </div>
      )}

      {tab === 'partyFollowUp' && (
        <div className="space-y-4">
          {/* 15 & 30-Day Due Payment Alerts (Manual User Trigger Only) */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="bg-gradient-to-r from-red-700 to-amber-700 text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-bold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4" />
                15-Day &amp; 30-Day Pending Bill Payment Alerts ({overdue15And30List.length})
              </span>
              <span className="text-[11px] text-amber-100">
                Manual 1-click WhatsApp or Email reminder — never sends automatically
              </span>
            </div>
            <div className="divide-y divide-slate-200">
              {overdue15And30List.length === 0 ? (
                <p className="p-5 text-center text-xs text-slate-500">
                  No pending bills have crossed 15 or 30 days.
                </p>
              ) : (
                overdue15And30List.map(({ inv, days, party }) => {
                  const balance =
                    inv.status === 'Paid'
                      ? 0
                      : Math.max(0, roundPaise(Number(inv.grandTotal || 0) - Number(inv.paidAmount || 0) - Number(inv.tdsAmount || 0)));
                  const msg = buildOverdueBillMessage({
                    invoice: inv,
                    companyName: company.companyName,
                    pendingDays: days,
                  });
                  return (
                    <div
                      key={inv.id}
                      className="p-3 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-slate-50"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono-num font-extrabold text-blue-900">
                            {inv.invoiceNo}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-extrabold text-white ${
                              days >= 30 ? 'bg-red-600' : 'bg-amber-600'
                            }`}
                          >
                            {days >= 30 ? `30d+ OVERDUE (${days}d)` : `15d+ ALERT (${days}d)`}
                          </span>
                        </div>
                        <p className="font-bold text-slate-900 mt-0.5">{inv.partyName}</p>
                        <p className="text-[11px] text-slate-600 font-mono-num">
                          Balance: ₹{formatINR(balance)} · Bill Date: {formatDateDDMMYYYY(inv.invoiceDate)} ·
                          Prefers: {party?.preferredChannel || 'WhatsApp Only'}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            triggerExternalShareLink(
                              buildWhatsAppShareHref({ phone: party?.phone || '', message: msg })
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold cursor-pointer"
                        >
                          <MessageSquare className="w-3.5 h-3.5" />
                          WhatsApp Alert
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            triggerExternalShareLink(
                              buildEmailShareHref({
                                email: party?.email || '',
                                subject: `Payment Reminder: Bill ${inv.invoiceNo} (${days} Days)`,
                                body: msg,
                              })
                            )
                          }
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-700 hover:bg-indigo-800 text-white font-bold cursor-pointer"
                        >
                          <Mail className="w-3.5 h-3.5" />
                          Email Alert
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* 3-4 Day User-Selected Priority Corridor Party Load Follow-Up */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="bg-gradient-to-r from-[#0D47A1] to-[#1976D2] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-bold flex items-center gap-2">
                <PhoneCall className="w-4 h-4 text-amber-300" />
                3–4 Day Party Load Inquiry &amp; Corridor Follow-Up ({followUpParties.length} parties)
              </span>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search party, city, phone..."
                  className="pl-8 pr-3 py-1 rounded bg-white text-slate-900 text-xs w-52 focus:outline-none"
                />
              </div>
            </div>
            <div className="p-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => setCorridorFilter('ALL')}
                className={`px-2.5 py-1 rounded font-bold cursor-pointer ${
                  corridorFilter === 'ALL'
                    ? 'bg-[#0D47A1] text-white'
                    : 'bg-white border border-slate-300 text-slate-700'
                }`}
              >
                All Regions
              </button>
              {PRIORITY_CORRIDOR_REGIONS.map((region) => (
                <button
                  key={region}
                  type="button"
                  onClick={() => setCorridorFilter(region)}
                  className={`px-2.5 py-1 rounded font-bold cursor-pointer ${
                    corridorFilter === region
                      ? 'bg-[#0D47A1] text-white'
                      : 'bg-white border border-slate-300 text-slate-700 hover:bg-blue-50'
                  }`}
                >
                  {region}
                </button>
              ))}
            </div>
            <div className="divide-y divide-slate-200 max-h-[420px] overflow-y-auto">
              {followUpParties.length === 0 ? (
                <p className="p-6 text-center text-xs text-slate-500">
                  No parties match this corridor filter.
                </p>
              ) : (
                followUpParties.slice(0, 80).map(({ party, lastCn, daysSinceLast, dueForFollowUp }) => {
                  const regionLabel = corridorFilter !== 'ALL' ? corridorFilter : (lastCn?.toCity || party.address || 'All-India');
                  const followMsg = buildPartyLoadFollowUpMessage({
                    party,
                    companyName: company.companyName,
                    corridorHint: regionLabel,
                    phones: company.phones,
                  });
                  const pref = party.preferredChannel || 'WhatsApp Only';
                  return (
                    <div
                      key={party.id}
                      className="p-3 flex flex-wrap items-center justify-between gap-3 text-xs hover:bg-slate-50"
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-slate-900">{party.name}</span>
                          {dueForFollowUp && (
                            <span className="px-2 py-0.5 rounded bg-blue-100 text-blue-900 text-[10px] font-extrabold">
                              {lastCn ? `${daysSinceLast}d since last load` : '3-4d Follow-Up Ready'}
                            </span>
                          )}
                          <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold">
                            Channel: {pref}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-600 mt-0.5">
                          {party.phone ? `Tel: ${party.phone}` : 'No phone'} ·{' '}
                          {party.email ? party.email : 'No email'} ·{' '}
                          {lastCn ? `Last Dispatch: ${lastCn.cnNo} (${lastCn.fromCity} → ${lastCn.toCity})` : party.address || 'Registered Party'}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {(pref === 'WhatsApp Only' || pref === 'Both' || !party.email) && (
                          <button
                            type="button"
                            onClick={() =>
                              triggerExternalShareLink(
                                buildWhatsAppShareHref({ phone: party.phone || '', message: followMsg })
                              )
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-emerald-700 hover:bg-emerald-800 text-white font-bold cursor-pointer"
                          >
                            <MessageSquare className="w-3.5 h-3.5" />
                            WhatsApp Load Check
                          </button>
                        )}
                        {(pref === 'Email Only' || pref === 'Both' || Boolean(party.email)) && (
                          <button
                            type="button"
                            onClick={() =>
                              triggerExternalShareLink(
                                buildEmailShareHref({
                                  email: party.email || '',
                                  subject: 'Vehicle Requirement Check — Dolphin Road Carriers',
                                  body: followMsg,
                                })
                              )
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded bg-indigo-700 hover:bg-indigo-800 text-white font-bold cursor-pointer"
                          >
                            <Mail className="w-3.5 h-3.5" />
                            Email Load Check
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB: PARTY-WISE OUTSTANDING REPORT */}
      {tab === 'partyOutstanding' && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5">
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-3">
              <div className="text-[11px] font-bold uppercase text-slate-500">Parties Shown ({activeFy})</div>
              <div className="text-lg font-extrabold font-mono-num text-slate-900 mt-0.5">
                {filteredPartyOutstanding.length} <span className="text-xs font-semibold text-slate-500">({partyOutstandingTotals.bills} Bills)</span>
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-3">
              <div className="text-[11px] font-bold uppercase text-slate-500">Total Billed</div>
              <div className="text-lg font-extrabold font-mono-num text-blue-900 mt-0.5">
                ₹ {formatINR(partyOutstandingTotals.billed)}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-3">
              <div className="text-[11px] font-bold uppercase text-slate-500">Total Sec 194C TDS</div>
              <div className="text-lg font-extrabold font-mono-num text-amber-700 mt-0.5">
                ₹ {formatINR(partyOutstandingTotals.tds)}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-3">
              <div className="text-[11px] font-bold uppercase text-slate-500">Total Paid / Recd</div>
              <div className="text-lg font-extrabold font-mono-num text-emerald-700 mt-0.5">
                ₹ {formatINR(partyOutstandingTotals.paid)}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-red-200 shadow-sm p-3 bg-red-50/40">
              <div className="text-[11px] font-bold uppercase text-red-700">Total Pending Receivable</div>
              <div className="text-lg font-extrabold font-mono-num text-red-700 mt-0.5">
                ₹ {formatINR(partyOutstandingTotals.pending)}
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['pending', 'Pending > ₹1 Only'],
                  ['all', 'All Active Parties'],
                  ['overdue30', 'Overdue 30d+'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setOutstandingFilterMode(id)}
                  className={`px-3 py-1.5 rounded-lg font-bold cursor-pointer ${
                    outstandingFilterMode === id
                      ? 'bg-[#0D47A1] text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() =>
                downloadCsvRows(
                  `Party_Outstanding_${activeFy.replace(/\s+/g, '_')}_${todayISO()}.csv`,
                  ['Party Name', 'GSTIN', 'Bills', 'FYs', 'Opening Dr', 'Opening Cr', 'Total Billed', 'TDS Deducted', 'Total Paid', 'Net Pending', 'Oldest Due Days'],
                  filteredPartyOutstanding.map((r) => [
                    r.partyName,
                    r.gstin,
                    r.billCount,
                    r.fySummary,
                    r.openingDr,
                    r.openingCr,
                    r.totalBilled,
                    r.totalTds,
                    r.totalPaid,
                    r.netPending,
                    r.oldestPendingDays,
                  ])
                )
              }
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Export CSV
            </button>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
            <table className="w-full text-xs border-collapse">
              <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                <tr>
                  <th className="p-2.5 text-center">S.No</th>
                  <th className="p-2.5 text-left">Party Name / GSTIN</th>
                  <th className="p-2.5 text-left">Bills / FY Scope</th>
                  <th className="p-2.5 text-right">Opening (Dr/Cr)</th>
                  <th className="p-2.5 text-right">Total Billed (₹)</th>
                  <th className="p-2.5 text-right">TDS (₹)</th>
                  <th className="p-2.5 text-right">Paid / Recd (₹)</th>
                  <th className="p-2.5 text-right">Net Pending (₹)</th>
                  <th className="p-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredPartyOutstanding.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="p-8 text-center text-slate-500">
                      No parties match the selected outstanding filter.
                    </td>
                  </tr>
                ) : (
                  filteredPartyOutstanding.map((r, idx) => {
                    const obNet = roundPaise(r.openingDr - r.openingCr);
                    const waMsg = `Dear ${r.partyName}, gentle reminder from ${company.companyName}: Total Pending Receivable is Rs. ${formatINR(Math.max(0, r.netPending))} across ${r.billCount} bill(s). Kindly arrange payment & share UTR. Thank you.`;
                    return (
                      <tr key={r.key} className="hover:bg-blue-50/40">
                        <td className="p-2.5 text-center font-mono-num text-slate-500">{idx + 1}</td>
                        <td className="p-2.5">
                          <div className="font-bold text-slate-900">{r.partyName}</div>
                          <div className="text-[10px] font-mono-num text-slate-500">
                            {[r.gstin, r.phone].filter(Boolean).join(' · ') || 'Registered Party'}
                          </div>
                        </td>
                        <td className="p-2.5">
                          <div className="font-bold text-blue-900 font-mono-num">{r.billCount} Bill(s)</div>
                          <div className="text-[10px] text-slate-500">{r.fySummary}</div>
                        </td>
                        <td className="p-2.5 text-right font-mono-num text-slate-600">
                          {obNet === 0 ? '-' : `${formatINR(Math.abs(obNet))} ${obNet >= 0 ? 'Dr' : 'Cr'}`}
                        </td>
                        <td className="p-2.5 text-right font-mono-num font-semibold text-blue-900">
                          {formatINR(r.totalBilled)}
                        </td>
                        <td className="p-2.5 text-right font-mono-num text-amber-700">
                          {r.totalTds > 0 ? formatINR(r.totalTds) : '-'}
                        </td>
                        <td className="p-2.5 text-right font-mono-num font-semibold text-emerald-700">
                          {formatINR(r.totalPaid)}
                        </td>
                        <td className="p-2.5 text-right font-mono-num">
                          <div
                            className={`font-extrabold ${
                              r.netPending > 1
                                ? 'text-red-700'
                                : r.netPending < -1
                                ? 'text-emerald-700'
                                : 'text-slate-600'
                            }`}
                          >
                            ₹ {formatINR(Math.abs(r.netPending))} {r.netPending >= 0 ? 'Dr' : 'Cr'}
                          </div>
                          {r.oldestPendingDays > 0 && (
                            <div className="text-[10px] text-amber-700 font-semibold">
                              Oldest: {r.oldestPendingDays}d
                            </div>
                          )}
                        </td>
                        <td className="p-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedPartyLedger(r.partyName);
                                setAccountBookSubTab('partyLedger');
                                setTab('accountBook');
                              }}
                              className="inline-flex items-center gap-1 px-2 py-1 rounded bg-blue-50 hover:bg-blue-100 text-blue-800 text-[11px] font-bold cursor-pointer"
                            >
                              <Eye className="w-3 h-3" />
                              Ledger
                            </button>
                            {r.netPending > 1 && (
                              <>
                                <button
                                  type="button"
                                  title="WhatsApp Payment Reminder"
                                  onClick={() =>
                                    triggerExternalShareLink(
                                      buildWhatsAppShareHref({ phone: r.phone || '', message: waMsg })
                                    )
                                  }
                                  className="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
                                >
                                  WA
                                </button>
                                <button
                                  type="button"
                                  title="Email Payment Reminder"
                                  onClick={() =>
                                    triggerExternalShareLink(
                                      buildEmailShareHref({
                                        email: r.email || '',
                                        subject: `Outstanding Statement — ${r.partyName}`,
                                        body: waMsg,
                                      })
                                    )
                                  }
                                  className="px-2 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold cursor-pointer"
                                >
                                  Mail
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB: TRUCK / BROKER BALANCE PAYABLE REPORT */}
      {tab === 'truckBrokerPayable' && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-2.5">
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-3">
              <div className="text-[11px] font-bold uppercase text-slate-500">Trips ({activeFy})</div>
              <div className="text-lg font-extrabold font-mono-num text-slate-900 mt-0.5">
                {truckBrokerPayableSummary.totals.trips}
                <span className="text-xs font-semibold text-amber-700 ml-1.5">
                  ({truckBrokerPayableSummary.totals.podLocked} POD Locked)
                </span>
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-3">
              <div className="text-[11px] font-bold uppercase text-slate-500">Gross Hire + Det/Halt</div>
              <div className="text-lg font-extrabold font-mono-num text-blue-900 mt-0.5">
                ₹ {formatINR(truckBrokerPayableSummary.totals.grossHire)}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-3">
              <div className="text-[11px] font-bold uppercase text-slate-500">Adv / Comm / TDS / Ded</div>
              <div className="text-lg font-extrabold font-mono-num text-amber-700 mt-0.5">
                ₹ {formatINR(truckBrokerPayableSummary.totals.advancesAndDed)}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-3">
              <div className="text-[11px] font-bold uppercase text-slate-500">Balance Paid Out</div>
              <div className="text-lg font-extrabold font-mono-num text-emerald-700 mt-0.5">
                ₹ {formatINR(truckBrokerPayableSummary.totals.balancePaidOut)}
              </div>
            </div>
            <div className="bg-white rounded-xl border border-orange-200 shadow-sm p-3 bg-orange-50/40">
              <div className="text-[11px] font-bold uppercase text-orange-800">Net Balance Payable</div>
              <div className="text-lg font-extrabold font-mono-num text-orange-700 mt-0.5">
                ₹ {formatINR(truckBrokerPayableSummary.totals.netBalancePayable)}
              </div>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['broker', 'By Broker / Owner'],
                  ['truck', 'By Truck No'],
                  ['trip', 'Trip-Wise Breakup'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setTruckBrokerView(id)}
                  className={`px-3 py-1.5 rounded-lg font-bold cursor-pointer ${
                    truckBrokerView === id
                      ? 'bg-[#0D47A1] text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
              <label className="ml-2 inline-flex items-center gap-1.5 font-semibold text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={truckBrokerOnlyPending}
                  onChange={(e) => setTruckBrokerOnlyPending(e.target.checked)}
                />
                <span>Show Balance Payable &gt; ₹1 Only</span>
              </label>
            </div>
            <button
              type="button"
              onClick={() => {
                if (truckBrokerView === 'trip') {
                  downloadCsvRows(
                    `Trip_Payable_${todayISO()}.csv`,
                    ['CN No', 'Date', 'Truck No', 'Broker / Owner', 'Route', 'Gross Hire', 'Adv/Ded/TDS', 'Balance Paid', 'Net Payable', 'POD Status'],
                    truckBrokerPayableSummary.byTrip.map((r) => [
                      r.cnNo,
                      r.cnDate,
                      r.truckNo,
                      r.brokerOrOwner,
                      r.route,
                      r.grossHire,
                      r.advancesAndDed,
                      r.balancePaidOut,
                      r.netBalancePayable,
                      r.podReceived ? 'POD Ready' : 'POD Locked',
                    ])
                  );
                } else {
                  const grp =
                    truckBrokerView === 'broker'
                      ? truckBrokerPayableSummary.byBroker
                      : truckBrokerPayableSummary.byTruck;
                  downloadCsvRows(
                    `${truckBrokerView}_Payable_${todayISO()}.csv`,
                    [truckBrokerView === 'broker' ? 'Broker / Owner' : 'Truck No', 'Details', 'Trips', 'Gross Hire', 'Adv / Ded / TDS', 'Balance Paid Out', 'Net Payable', 'POD Pending', 'POD Ready'],
                    grp.map((r) => [
                      r.name,
                      r.secondary,
                      r.trips,
                      r.grossHire,
                      r.advancesAndDed,
                      r.balancePaidOut,
                      r.netBalancePayable,
                      r.podPendingCount,
                      r.podReadyCount,
                    ])
                  );
                }
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Export CSV
            </button>
          </div>

          {truckBrokerView === 'trip' ? (
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="p-2.5 text-left">CN No / Date</th>
                    <th className="p-2.5 text-left">Truck No</th>
                    <th className="p-2.5 text-left">Broker / Owner</th>
                    <th className="p-2.5 text-left">Route</th>
                    <th className="p-2.5 text-right">Gross Hire (₹)</th>
                    <th className="p-2.5 text-right">Adv/Ded/TDS (₹)</th>
                    <th className="p-2.5 text-right">Paid Out (₹)</th>
                    <th className="p-2.5 text-right">Net Payable (₹)</th>
                    <th className="p-2.5 text-left">POD</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {truckBrokerPayableSummary.byTrip.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="p-8 text-center text-slate-500">
                        No lorry hire payable entries match the current filter.
                      </td>
                    </tr>
                  ) : (
                    truckBrokerPayableSummary.byTrip.map((r) => (
                      <tr key={r.id} className="hover:bg-slate-50">
                        <td className="p-2.5 font-mono-num">
                          <div className="font-bold text-blue-800">{r.cnNo}</div>
                          <div className="text-[10px] text-slate-500">{formatDateDDMMYYYY(r.cnDate)}</div>
                        </td>
                        <td className="p-2.5 font-mono-num font-bold text-slate-900">{r.truckNo}</td>
                        <td className="p-2.5 font-semibold text-slate-800">{r.brokerOrOwner}</td>
                        <td className="p-2.5 text-slate-600">{r.route}</td>
                        <td className="p-2.5 text-right font-mono-num font-semibold">{formatINR(r.grossHire)}</td>
                        <td className="p-2.5 text-right font-mono-num text-amber-700">{formatINR(r.advancesAndDed)}</td>
                        <td className="p-2.5 text-right font-mono-num text-emerald-700">{formatINR(r.balancePaidOut)}</td>
                        <td className="p-2.5 text-right font-mono-num font-extrabold text-orange-700">
                          ₹ {formatINR(r.netBalancePayable)}
                        </td>
                        <td className="p-2.5">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              r.podReceived
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {r.podReceived ? 'POD Ready' : 'POD Locked'}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
              {(() => {
                const grpRows =
                  truckBrokerView === 'broker'
                    ? truckBrokerPayableSummary.byBroker
                    : truckBrokerPayableSummary.byTruck;
                return (
                  <table className="w-full text-xs border-collapse">
                    <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                      <tr>
                        <th className="p-2.5 text-center">S.No</th>
                        <th className="p-2.5 text-left">
                          {truckBrokerView === 'broker' ? 'Broker / Owner Name' : 'Truck No'}
                        </th>
                        <th className="p-2.5 text-center">Trips</th>
                        <th className="p-2.5 text-right">Gross Hire (₹)</th>
                        <th className="p-2.5 text-right">Adv / Ded / TDS (₹)</th>
                        <th className="p-2.5 text-right">Paid Out (₹)</th>
                        <th className="p-2.5 text-right">Net Balance Payable (₹)</th>
                        <th className="p-2.5 text-left">POD Readiness</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {grpRows.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="p-8 text-center text-slate-500">
                            No {truckBrokerView === 'broker' ? 'broker / owner' : 'truck'} balances payable.
                          </td>
                        </tr>
                      ) : (
                        grpRows.map((r, idx) => (
                          <tr key={r.key} className="hover:bg-slate-50">
                            <td className="p-2.5 text-center font-mono-num text-slate-500">{idx + 1}</td>
                            <td className="p-2.5">
                              <div className="font-bold text-slate-900">{r.name}</div>
                              <div className="text-[10px] font-mono-num text-slate-500">{r.secondary}</div>
                            </td>
                            <td className="p-2.5 text-center font-mono-num font-bold text-blue-900">{r.trips}</td>
                            <td className="p-2.5 text-right font-mono-num font-semibold">{formatINR(r.grossHire)}</td>
                            <td className="p-2.5 text-right font-mono-num text-amber-700">{formatINR(r.advancesAndDed)}</td>
                            <td className="p-2.5 text-right font-mono-num text-emerald-700">{formatINR(r.balancePaidOut)}</td>
                            <td className="p-2.5 text-right font-mono-num font-extrabold text-orange-700">
                              ₹ {formatINR(r.netBalancePayable)}
                            </td>
                            <td className="p-2.5 text-[11px] font-mono-num">
                              <span className="text-emerald-700 font-bold">{r.podReadyCount} Ready</span>
                              {r.podPendingCount > 0 && (
                                <span className="text-amber-700 font-bold ml-1.5">
                                  · {r.podPendingCount} Pending
                                </span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                );
              })()}
            </div>
          )}
        </div>
      )}

      {tab === 'accountBook' && (
        <div className="space-y-3">
          {/* Account Book Mode Selector: Party Ledger | Cash / Bank Book | Journal Book */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['partyLedger', 'Party Ledger (Account Book)'],
                  ['cashBankBook', 'Cash / Bank Book'],
                  ['journalBook', 'Journal Book'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setAccountBookSubTab(id)}
                  className={`px-3 py-1.5 rounded-lg font-bold cursor-pointer ${
                    accountBookSubTab === id
                      ? 'bg-[#0D47A1] text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                if (accountBookSubTab === 'cashBankBook') {
                  downloadCsvRows(
                    `Cash_Bank_Book_${todayISO()}.csv`,
                    ['Date', 'Voucher No', 'Book', 'Particulars', 'Mode/Ref', 'Receipt', 'Payment', 'Running Balance'],
                    cashBankBookRows.map((r) => [
                      r.date ? formatDateDDMMYYYY(r.date) : 'OPENING',
                      r.voucherNo,
                      r.book,
                      r.particulars,
                      r.mode,
                      r.receipt,
                      r.payment,
                      r.runningBalance,
                    ])
                  );
                } else if (accountBookSubTab === 'journalBook') {
                  downloadCsvRows(
                    `Journal_Book_${todayISO()}.csv`,
                    ['Date', 'Voucher No', 'Voucher Type', 'Debit Account', 'Credit Account', 'Narration', 'Amount'],
                    journalBookRows.map((r) => [
                      r.date ? formatDateDDMMYYYY(r.date) : '-',
                      r.voucherNo,
                      r.voucherType,
                      r.drAccount,
                      r.crAccount,
                      r.narration,
                      r.amount,
                    ])
                  );
                } else {
                  downloadCsvRows(
                    `Account_Book_${todayISO()}.csv`,
                    ['Party / Account', 'Total Debit', 'Total Credit', 'Net Balance', 'Dr/Cr'],
                    filteredAccountBook.map((r) => [r.party, r.debit, r.credit, r.netBalance, r.side])
                  );
                }
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Export CSV
            </button>
          </div>

          {accountBookSubTab === 'cashBankBook' && (
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
              <div className="bg-slate-800 text-white px-4 py-2 flex items-center justify-between text-xs font-bold">
                <span>Cash &amp; Bank Book ({cashBankBookRows.length} Entries)</span>
                <span className="font-mono-num">
                  Closing Cash/Bank: ₹ {formatINR(cashBankBookRows[cashBankBookRows.length - 1]?.runningBalance || 0)}
                </span>
              </div>
              <table className="w-full text-xs border-collapse">
                <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="p-2 text-left">Date</th>
                    <th className="p-2 text-left">Vch No</th>
                    <th className="p-2 text-left">Book</th>
                    <th className="p-2 text-left">Particulars</th>
                    <th className="p-2 text-left">Mode / Ref</th>
                    <th className="p-2 text-right">Receipt (₹)</th>
                    <th className="p-2 text-right">Payment (₹)</th>
                    <th className="p-2 text-right">Balance (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {cashBankBookRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="p-6 text-center text-slate-500">
                        No Cash/Bank entries recorded.
                      </td>
                    </tr>
                  ) : (
                    cashBankBookRows.map((r) => (
                      <tr key={r.id} className="hover:bg-slate-50">
                        <td className="p-2 font-mono-num whitespace-nowrap">
                          {r.date ? formatDateDDMMYYYY(r.date) : 'OPENING'}
                        </td>
                        <td className="p-2 font-mono-num font-bold text-blue-800">{r.voucherNo}</td>
                        <td className="p-2 font-bold">{r.book}</td>
                        <td className="p-2">{r.particulars}</td>
                        <td className="p-2 font-mono-num text-[11px]">{r.mode}</td>
                        <td className="p-2 text-right font-mono-num text-emerald-700 font-semibold">
                          {r.receipt > 0 ? formatINR(r.receipt) : '-'}
                        </td>
                        <td className="p-2 text-right font-mono-num text-orange-700 font-semibold">
                          {r.payment > 0 ? formatINR(r.payment) : '-'}
                        </td>
                        <td className="p-2 text-right font-mono-num font-extrabold">
                          ₹ {formatINR(r.runningBalance)}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {accountBookSubTab === 'journalBook' && (
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
              <div className="bg-slate-800 text-white px-4 py-2 flex items-center justify-between text-xs font-bold">
                <span>Journal Book ({journalBookRows.length} Vouchers)</span>
                <span className="font-mono-num">
                  Total Journal Value: ₹ {formatINR(journalBookRows.reduce((s, r) => s + r.amount, 0))}
                </span>
              </div>
              <table className="w-full text-xs border-collapse">
                <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="p-2 text-left">Date</th>
                    <th className="p-2 text-left">Vch No</th>
                    <th className="p-2 text-left">Type</th>
                    <th className="p-2 text-left">Debit Account</th>
                    <th className="p-2 text-left">Credit Account</th>
                    <th className="p-2 text-left">Narration</th>
                    <th className="p-2 text-right">Amount (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {journalBookRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="p-6 text-center text-slate-500">
                        No Journal entries recorded.
                      </td>
                    </tr>
                  ) : (
                    journalBookRows.map((r) => (
                      <tr key={r.id} className="hover:bg-slate-50">
                        <td className="p-2 font-mono-num whitespace-nowrap">
                          {r.date ? formatDateDDMMYYYY(r.date) : '-'}
                        </td>
                        <td className="p-2 font-mono-num font-bold text-blue-800">{r.voucherNo}</td>
                        <td className="p-2 font-semibold">{r.voucherType}</td>
                        <td className="p-2 font-semibold text-blue-900">{r.drAccount}</td>
                        <td className="p-2 font-semibold text-emerald-800">{r.crAccount}</td>
                        <td className="p-2 text-slate-600">{r.narration}</td>
                        <td className="p-2 text-right font-mono-num font-extrabold">₹ {formatINR(r.amount)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}

          {accountBookSubTab === 'partyLedger' && (
            <>
              {/* Next-Gen Party Ledger Top Summary KPI Cards */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-3.5">
                  <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                    Total Billed
                  </div>
                  <div className="text-lg font-extrabold font-mono-num text-blue-900 mt-0.5">
                    ₹ {formatINR(partyLedgerSummary.totalBilled)}
                  </div>
                </div>
                <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-3.5">
                  <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                    Total Received
                  </div>
                  <div className="text-lg font-extrabold font-mono-num text-emerald-700 mt-0.5">
                    ₹ {formatINR(partyLedgerSummary.totalReceived)}
                  </div>
                </div>
                <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-3.5">
                  <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                    Total TDS Deducted
                  </div>
                  <div className="text-lg font-extrabold font-mono-num text-amber-700 mt-0.5">
                    ₹ {formatINR(partyLedgerSummary.totalTds)}
                  </div>
                </div>
                <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-3.5">
                  <div className="text-[11px] font-bold uppercase tracking-wide text-slate-500">
                    Net Balance ({partyLedgerSummary.netSide})
                  </div>
                  <div className="text-lg font-extrabold font-mono-num text-slate-900 mt-0.5">
                    ₹ {formatINR(partyLedgerSummary.netBalance)} {partyLedgerSummary.netSide}
                  </div>
                </div>
              </div>

              <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-3 flex flex-wrap items-center justify-between gap-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="font-bold text-slate-800">Next-Gen Party Ledger:</label>
                  <div className="min-w-[260px] max-w-md flex-1">
                    <SearchableSelect
                      ariaLabel="Select Party Ledger"
                      value={selectedPartyLedger}
                      onChange={setSelectedPartyLedger}
                      options={[
                        {
                          value: 'ALL',
                          label: `All Parties Account Summary (${filteredAccountBook.length})`,
                          pinFirst: true,
                        },
                        ...partyLedgerOptions.map((pName) => {
                          const matches = parties.filter(
                            (p) => p.name.trim().toLowerCase() === pName.trim().toLowerCase()
                          );
                          let optionLabel = pName;
                          if (matches.length === 1) {
                            optionLabel = `${pName} [${matches[0].partyType}] | ${formatPartyDetailsLine(matches[0])}`;
                          } else if (matches.length > 1) {
                            optionLabel = `${pName} (${matches.length} records: ${matches
                              .map((m) => m.gstin || m.pan || m.phone || m.address || m.partyType)
                              .filter(Boolean)
                              .join(' / ')})`;
                          }
                          return { value: pName, label: optionLabel };
                        }),
                      ]}
                      triggerClassName="!py-1.5 !font-bold"
                      searchPlaceholder="Search party ledger A-Z..."
                    />
                  </div>
                  {selectedPartyLedger !== 'ALL' && (
                    <button
                      type="button"
                      onClick={() => setSelectedPartyLedger('ALL')}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 font-semibold text-slate-700 cursor-pointer"
                    >
                      Back to All Parties
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={handleRecalculateBalances}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    <Calculator className="w-3.5 h-3.5" />
                    Recalculate Balances
                  </button>
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={handleAutoTransferBalances}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-purple-700 hover:bg-purple-800 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    FY Carry Forward
                  </button>
                </div>
              </div>

              {selectedPartyLedger !== 'ALL' && (() => {
                const matchedParties = parties.filter(
                  (p) => p.name.trim().toLowerCase() === selectedPartyLedger.trim().toLowerCase()
                );
                if (matchedParties.length === 0) return null;
                return (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    {matchedParties.map((mp) => (
                      <EntityQuickPreviewCard
                        key={mp.id}
                        kind="party"
                        party={mp}
                        duplicateCount={matchedParties.length}
                        compact
                      />
                    ))}
                  </div>
                );
              })()}

              {selectedPartyLedger === 'ALL' ? (
                <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
                  <PaginatedDataTable
                    data={filteredAccountBook}
                    columns={accountBookCols}
                    getRowId={(r) => r.party}
                    defaultPageSize={50}
                    emptyMessage="No ledger entries."
                  />
                </div>
              ) : (
                <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
                  <div className="bg-slate-800 text-white px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
                    <span>
                      Party Statement: {selectedPartyLedger} ({partyLedgerSummary.entries.length} entries)
                    </span>
                    <span className="font-mono-num">
                      Closing: ₹ {formatINR(partyLedgerSummary.netBalance)} {partyLedgerSummary.netSide}
                    </span>
                  </div>
                  <table className="w-full text-xs text-left border-collapse">
                    <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                      <tr>
                        <th className="py-2 px-3">Date / Ref</th>
                        <th className="py-2 px-3">Type</th>
                        <th className="py-2 px-3">Automatic Accounting Narration</th>
                        <th className="py-2 px-3">Mode / UPI Ref / UTR / Cheque</th>
                        <th className="py-2 px-3 text-right">Debit (₹)</th>
                        <th className="py-2 px-3 text-right">Credit (₹)</th>
                        <th className="py-2 px-3 text-right">TDS (₹)</th>
                        <th className="py-2 px-3 text-right">Running Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {partyLedgerSummary.entries.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="p-8 text-center text-slate-500">
                            No ledger transactions recorded for {selectedPartyLedger}.
                          </td>
                        </tr>
                      ) : (
                        partyLedgerSummary.entries.map((e) => (
                          <tr key={e.id} className="hover:bg-slate-50">
                            <td className="py-2 px-3 font-mono-num whitespace-nowrap">
                              <div className="font-semibold text-slate-900">
                                {e.date ? formatDateDDMMYYYY(e.date) : 'OPENING'}
                              </div>
                              <div className="text-[10px] text-blue-700 font-bold">{e.voucherNo}</div>
                            </td>
                            <td className="py-2 px-3 whitespace-nowrap">
                              <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-800 text-[10px] font-bold">
                                {e.type}
                              </span>
                            </td>
                            <td className="py-2 px-3 text-slate-800 max-w-md">{e.narration}</td>
                            <td className="py-2 px-3 font-mono-num text-[11px] text-slate-700">
                              <div className="font-bold text-slate-900">{e.paymentMode}</div>
                              <div className="text-[10px] text-slate-600">{e.referenceChain}</div>
                            </td>
                            <td className="py-2 px-3 text-right font-mono-num font-semibold text-blue-900">
                              {e.debit > 0 ? formatINR(e.debit) : '-'}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-num font-semibold text-emerald-700">
                              {e.credit > 0 ? formatINR(e.credit) : '-'}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-num text-amber-700">
                              {e.tdsAmount > 0 ? formatINR(e.tdsAmount) : '-'}
                            </td>
                            <td className="py-2 px-3 text-right font-mono-num font-extrabold text-slate-900 whitespace-nowrap">
                              ₹ {formatINR(e.runningBalance)} {e.balanceSide}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Final Results (P&L / Balance Sheet) — Strictly Master Admin Only */}
      {tab === 'finalResults' && !isMasterAdmin && (
        <div className="bg-white rounded-xl border border-red-200 shadow-sm p-8 text-center space-y-2">
          <div className="w-12 h-12 rounded-full bg-red-50 text-red-600 flex items-center justify-center mx-auto">
            <Lock className="w-6 h-6" />
          </div>
          <h3 className="text-sm font-extrabold text-slate-900 flex items-center justify-center gap-1.5">
            <ShieldAlert className="w-4 h-4 text-red-600" />
            <span>Master Admin Restricted — Company Profit &amp; Loss</span>
          </h3>
          <p className="text-xs text-slate-600 max-w-md mx-auto">
            Company Profit &amp; Loss, Balance Sheet figures, and Bank Totals are strictly locked for Staff operators. Sign in as Master Admin to view confidential financial results.
          </p>
        </div>
      )}

      {tab === 'finalResults' && isMasterAdmin && (
        <div className="space-y-3">
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm p-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ['trialBalance', 'Trial Balance'],
                  ['incomeExp', 'Income & Expenditure'],
                  ['balanceSheet', 'Balance Sheet'],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setFinalResultsView(id)}
                  className={`px-3 py-1.5 rounded-lg font-bold cursor-pointer ${
                    finalResultsView === id
                      ? 'bg-[#0D47A1] text-white'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => {
                if (finalResultsView === 'trialBalance') {
                  downloadCsvRows(
                    `Trial_Balance_${todayISO()}.csv`,
                    ['Ledger / Account Head', 'Debit (Rs)', 'Credit (Rs)'],
                    [
                      ...accountBookRows.map((r) => [
                        r.party,
                        r.side === 'Dr' ? r.netBalance : 0,
                        r.side === 'Cr' ? r.netBalance : 0,
                      ]),
                      ['Freight & Billing Revenue', 0, financials.totalRevenue],
                      ['Lorry Hire Expense', financials.lorryHireCost, 0],
                      ['Direct Operational Expenses', financials.directExpenses, 0],
                    ]
                  );
                } else if (finalResultsView === 'incomeExp') {
                  downloadCsvRows(
                    `Income_Expenditure_${todayISO()}.csv`,
                    ['Particulars', 'Category', 'Amount (Rs)'],
                    [
                      ['Gross Freight & Billing Revenue', 'Income', financials.totalRevenue],
                      ['Lorry Hire Cost', 'Expense', financials.lorryHireCost],
                      ['Direct Operational Expenses', 'Expense', financials.directExpenses],
                      ['Net Operating Profit', 'Net Result', financials.netProfit],
                    ]
                  );
                } else {
                  downloadCsvRows(
                    `Balance_Sheet_${todayISO()}.csv`,
                    ['Side', 'Account Head', 'Amount (Rs)'],
                    [
                      ['Asset', 'Sundry Debtors (Unpaid Invoices)', financials.receivables],
                      ['Liability', 'Sundry Creditors (Pending Lorry Hire)', financials.payables],
                      ['Capital / Reserve', 'Current Year Net Profit', financials.netProfit],
                    ]
                  );
                }
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
            >
              <FileSpreadsheet className="w-3.5 h-3.5" />
              Export CSV
            </button>
          </div>

          {finalResultsView === 'trialBalance' && (
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-x-auto">
              <div className="bg-[#0D47A1] text-white px-4 py-2.5 text-sm font-bold">
                Trial Balance ({activeFy})
              </div>
              <table className="w-full text-xs border-collapse">
                <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                  <tr>
                    <th className="p-2.5 text-left">Ledger / Account Head</th>
                    <th className="p-2.5 text-right">Debit Balance (₹)</th>
                    <th className="p-2.5 text-right">Credit Balance (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono-num">
                  {accountBookRows.map((r) => (
                    <tr key={r.party} className="hover:bg-slate-50">
                      <td className="p-2.5 font-sans font-semibold text-slate-900">{r.party}</td>
                      <td className="p-2.5 text-right text-amber-800">{r.side === 'Dr' ? formatINR(r.netBalance) : '-'}</td>
                      <td className="p-2.5 text-right text-emerald-700">{r.side === 'Cr' ? formatINR(r.netBalance) : '-'}</td>
                    </tr>
                  ))}
                  <tr className="bg-slate-50">
                    <td className="p-2.5 font-sans font-bold">Freight &amp; Billing Revenue</td>
                    <td className="p-2.5 text-right">-</td>
                    <td className="p-2.5 text-right text-emerald-700 font-bold">{formatINR(financials.totalRevenue)}</td>
                  </tr>
                  <tr className="bg-slate-50">
                    <td className="p-2.5 font-sans font-bold">Lorry Hire Cost</td>
                    <td className="p-2.5 text-right text-orange-700 font-bold">{formatINR(financials.lorryHireCost)}</td>
                    <td className="p-2.5 text-right">-</td>
                  </tr>
                  <tr className="bg-slate-50">
                    <td className="p-2.5 font-sans font-bold">Direct Fleet &amp; Operational Expenses</td>
                    <td className="p-2.5 text-right text-orange-700 font-bold">{formatINR(financials.directExpenses)}</td>
                    <td className="p-2.5 text-right">-</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}

          {(finalResultsView === 'incomeExp' || finalResultsView === 'balanceSheet') && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
                <div className="bg-[#0D47A1] text-white px-4 py-2.5 text-sm font-bold">
                  Income &amp; Expenditure / P&amp;L ({activeFy})
                </div>
                <div className="p-4 space-y-2.5 text-xs">
                  <div className="flex justify-between py-1.5 border-b border-slate-100">
                    <span className="font-medium text-slate-700">Gross Freight &amp; Billing Revenue</span>
                    <span className="font-mono-num font-bold text-emerald-700">
                      ₹ {formatINR(financials.totalRevenue)}
                    </span>
                  </div>
                  <div className="flex justify-between py-1.5 border-b border-slate-100">
                    <span className="font-medium text-slate-700">Lorry Hire Payable / Cost</span>
                    <span className="font-mono-num text-orange-700">
                      ₹ {formatINR(financials.lorryHireCost)}
                    </span>
                  </div>
                  <div className="flex justify-between py-1.5 border-b border-slate-100">
                    <span className="font-medium text-slate-700">Direct Fleet &amp; Operational Expenses</span>
                    <span className="font-mono-num text-orange-700">
                      ₹ {formatINR(financials.directExpenses)}
                    </span>
                  </div>
                  <div className="flex justify-between pt-2 text-sm font-extrabold">
                    <span>Net Operating Profit</span>
                    <span
                      className={`font-mono-num ${
                        financials.netProfit >= 0 ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      ₹ {formatINR(financials.netProfit)}
                    </span>
                  </div>
                </div>
              </div>

              <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
                <div className="bg-slate-800 text-white px-4 py-2.5 text-sm font-bold">
                  Balance Sheet Snapshot ({activeFy})
                </div>
                <div className="p-4 space-y-2.5 text-xs">
                  <div className="flex justify-between py-1.5 border-b border-slate-100">
                    <span className="font-medium text-slate-700">Sundry Debtors (Unpaid Invoices)</span>
                    <span className="font-mono-num font-bold text-blue-800">
                      ₹ {formatINR(financials.receivables)}
                    </span>
                  </div>
                  <div className="flex justify-between py-1.5 border-b border-slate-100">
                    <span className="font-medium text-slate-700">Sundry Creditors (Locked/Pending Lorry Hire)</span>
                    <span className="font-mono-num font-bold text-orange-700">
                      ₹ {formatINR(financials.payables)}
                    </span>
                  </div>
                  <div className="flex justify-between pt-2 text-sm font-extrabold">
                    <span>Net Working Position</span>
                    <span className="font-mono-num text-slate-900">
                      ₹ {formatINR(financials.receivables - financials.payables + financials.netProfit)}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* AI MIS Advisor */}
      {tab === 'aiAdvisor' && (
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="bg-gradient-to-r from-[#0D47A1] to-[#6D28D9] text-white px-4 py-2.5 flex items-center gap-2 text-sm font-bold">
            <BrainCircuit className="w-4 h-4" />
            <span>AI MIS &amp; GST Compliance Advisor (High-Thinking Analysis)</span>
          </div>
          <form onSubmit={handleAskAI} className="p-4 space-y-3 text-xs">
            <p className="text-slate-600">
              Ask complex questions about overdue receivables, GST 5% RCM vs 12% FCM, Section 194C
              TDS compliance, or truck-wise profitability based on your live workspace figures.
            </p>
            <div className="flex gap-2">
              <input
                type="text"
                value={aiQuery}
                onChange={(e) => setAiQuery(e.target.value)}
                placeholder="e.g. Which parties are overdue >7 days and what is our net margin after locked POD hires?"
                className="flex-1 px-3 py-2 rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <button
                type="submit"
                disabled={aiLoading}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-blue-700 hover:bg-blue-800 text-white font-bold cursor-pointer disabled:opacity-60 whitespace-nowrap"
              >
                <Send className="w-3.5 h-3.5" />
                {aiLoading ? 'Analyzing...' : 'Analyze MIS'}
              </button>
            </div>
            {aiAnswer && (
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-slate-800 whitespace-pre-wrap leading-relaxed">
                {aiAnswer}
              </div>
            )}
          </form>
        </div>
      )}
      {/* TAB: TRIP EXPENSE & NET PROFIT CALCULATOR */}
      {tab === 'tripProfit' && (
        <TripProfitCalculatorPanel
          ownerUid={ownerUid}
          activeFy={activeFy}
          company={company}
          consignments={consignments}
          lorryHires={lorryHires}
          invoices={invoices}
          transactions={transactions}
          tripExpenses={tripExpenses}
          vehicles={vehicles}
          readOnly={readOnly}
          onPreviewPdf={onPreviewPdf}
        />
      )}

      <CameraPodQrScannerModal
        open={scannerOpen}
        mode="pod"
        title="Scan Supporting Document / Slip / POD"
        onClose={() => setScannerOpen(false)}
        onCapturePodImage={(dataUrl, fileName) => {
          setScannedDocInfo({ dataUrl, fileName });
          setStatusMsg(`Scanned document attached: ${fileName}`);
        }}
      />
    </div>
  );
};

export const ReportsMisModule = React.memo(ReportsMisModuleInner);
