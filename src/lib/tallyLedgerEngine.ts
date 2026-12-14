import {
  BankReceiptRecord,
  CompanySettings,
  ConsignmentNote,
  Driver,
  Invoice,
  LorryHire,
  Party,
  StaffAccount,
  StaffCommissionEntry,
  TransactionRecord,
  Vehicle,
} from '../types/erp';
import {
  ALL_FY_VALUE,
  formatDateDDMMYYYY,
  formatINR,
  getDynamicFinancialYear,
  isAllFinancialYears,
  normalizeFyLabel,
  roundPaise,
  todayISO,
} from './formatters';

export type LedgerRoleType = 'party' | 'broker' | 'owner' | 'driver' | 'vehicle' | 'staff';

export type TallyVoucherType =
  | 'Opening Balance'
  | 'Sales'
  | 'Receipt'
  | 'Payment'
  | 'Journal'
  | 'Credit Note'
  | 'Debit Note';

export type LedgerQuickPeriod =
  | '1D'
  | '2D'
  | '10D'
  | '20D'
  | '1M'
  | '2M'
  | '3M'
  | '6M'
  | '1Y'
  | '10Y'
  | 'FY'
  | 'CUSTOM';

export interface TallyLedgerRow {
  id: string;
  date: string;
  particulars: string;
  narration: string;
  voucherType: TallyVoucherType;
  voucherNo: string;
  debit: number;
  credit: number;
  runningBalance: number;
  runningSide: 'Dr' | 'Cr';
}

export interface TallyLedgerStatement {
  role: LedgerRoleType;
  accountName: string;
  entityId?: string;
  accountAddress?: string;
  accountGstin?: string;
  accountStateCode?: string;
  accountPan?: string;
  fy: string;
  dateFrom: string;
  dateTo: string;
  openingAmount: number;
  openingSide: 'Dr' | 'Cr';
  openingDr: number;
  openingCr: number;
  rows: TallyLedgerRow[];
  totalDr: number;
  totalCr: number;
  closingBalance: number;
  closingSide: 'Dr' | 'Cr';
  auditDifference: number;
  auditBalanced: boolean;
  tripCount: number;
  totalGrossAmount: number;
  totalAdvanceOrPaid: number;
  totalTds: number;
}

export interface RoleTripSummaryItem {
  key: string;
  name: string;
  entityId?: string;
  tripCount: number;
  grossAmount: number;
  paidOrAdvance: number;
  tdsAmount: number;
  closingBalance: number;
  closingSide: 'Dr' | 'Cr';
  phone?: string;
  gstin?: string;
  subLabel?: string;
}

export interface StaffMonthlySummaryRow {
  monthKey: string;
  monthLabel: string;
  staffName: string;
  tripCount: number;
  commissionTotal: number;
  advanceTaken: number;
  paidAmount: number;
  netBalance: number;
  netSide: 'Dr' | 'Cr';
}

function normKey(v?: string | null): string {
  return String(v || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function matchesEntityName(a?: string | null, b?: string | null): boolean {
  const na = normKey(a);
  const nb = normKey(b);
  if (!na || !nb) return false;
  return na === nb;
}

function resolveOpeningBalance(
  company: CompanySettings,
  fy: string,
  accountName: string,
  entityId?: string,
  partyObj?: Party | null,
  defaultSide: 'Dr' | 'Cr' = 'Dr'
): { amount: number; side: 'Dr' | 'Cr' } {
  const targetLower = normKey(accountName);

  if (isAllFinancialYears(fy)) {
    if (partyObj && Number(partyObj.openingBalance || 0) > 0) {
      return {
        amount: roundPaise(Math.abs(Number(partyObj.openingBalance) || 0)),
        side: partyObj.balanceType === 'Cr' ? 'Cr' : 'Dr',
      };
    }
    const allFyKeys = Object.keys(company.fyOpeningBalances || {}).sort((a, b) => {
      const ay = Number(a.match(/(\d{4})/)?.[1] || 9999);
      const by = Number(b.match(/(\d{4})/)?.[1] || 9999);
      return ay !== by ? ay - by : a.localeCompare(b);
    });
    for (const fyKey of allFyKeys) {
      const fyOpenings = company.fyOpeningBalances?.[fyKey] || {};
      const match =
        (entityId ? fyOpenings[entityId] : undefined) ||
        fyOpenings[accountName] ||
        Object.entries(fyOpenings).find(([k]) => normKey(k) === targetLower)?.[1];
      if (match && Number(match.amount || 0) > 0) {
        return {
          amount: roundPaise(Math.max(0, Number(match.amount) || 0)),
          side: match.balanceType === 'Cr' ? 'Cr' : 'Dr',
        };
      }
    }
    return { amount: 0, side: defaultSide };
  }

  const normFy = normalizeFyLabel(fy);
  const fyOpenings = company.fyOpeningBalances?.[normFy] || {};

  const exactByKey =
    (entityId ? fyOpenings[entityId] : undefined) ||
    fyOpenings[accountName] ||
    Object.entries(fyOpenings).find(([k]) => normKey(k) === targetLower)?.[1];

  if (exactByKey) {
    return {
      amount: roundPaise(Math.max(0, Number(exactByKey.amount) || 0)),
      side: exactByKey.balanceType === 'Cr' ? 'Cr' : 'Dr',
    };
  }

  if (partyObj && Number(partyObj.openingBalance || 0) > 0) {
    return {
      amount: roundPaise(Math.abs(Number(partyObj.openingBalance) || 0)),
      side: partyObj.balanceType === 'Cr' ? 'Cr' : 'Dr',
    };
  }

  return { amount: 0, side: defaultSide };
}

export function getFyDateBounds(fy: string): { from: string; to: string } {
  if (isAllFinancialYears(fy) || fy === ALL_FY_VALUE) {
    return { from: '2000-04-01', to: '2099-03-31' };
  }
  const clean = normalizeFyLabel(fy);
  const m = clean.match(/(\d{4})-(\d{2})/);
  if (m) {
    const y1 = Number(m[1]);
    return { from: `${y1}-04-01`, to: `${y1 + 1}-03-31` };
  }
  const currentFy = getDynamicFinancialYear(todayISO());
  const cm = currentFy.match(/(\d{4})-(\d{2})/);
  if (cm) {
    const y1 = Number(cm[1]);
    return { from: `${y1}-04-01`, to: `${y1 + 1}-03-31` };
  }
  const now = new Date();
  const y = now.getFullYear();
  return { from: `${y}-04-01`, to: `${y + 1}-03-31` };
}

export function resolveQuickPeriodDates(
  period: LedgerQuickPeriod,
  fy: string,
  customFrom?: string,
  customTo?: string
): { dateFrom: string; dateTo: string } {
  const fyBounds = getFyDateBounds(fy);
  if (period === 'FY') return { dateFrom: fyBounds.from, dateTo: fyBounds.to };
  if (period === 'CUSTOM') {
    return {
      dateFrom: customFrom || fyBounds.from,
      dateTo: customTo || fyBounds.to,
    };
  }
  const endDt = new Date(todayISO() + 'T00:00:00');
  const startDt = new Date(endDt);
  if (period === '1D') startDt.setDate(startDt.getDate() - 1);
  else if (period === '2D') startDt.setDate(startDt.getDate() - 2);
  else if (period === '10D') startDt.setDate(startDt.getDate() - 10);
  else if (period === '20D') startDt.setDate(startDt.getDate() - 20);
  else if (period === '1M') startDt.setMonth(startDt.getMonth() - 1);
  else if (period === '2M') startDt.setMonth(startDt.getMonth() - 2);
  else if (period === '3M') startDt.setMonth(startDt.getMonth() - 3);
  else if (period === '6M') startDt.setMonth(startDt.getMonth() - 6);
  else if (period === '1Y') startDt.setFullYear(startDt.getFullYear() - 1);
  else if (period === '10Y') startDt.setFullYear(startDt.getFullYear() - 10);

  return {
    dateFrom: startDt.toISOString().slice(0, 10),
    dateTo: endDt.toISOString().slice(0, 10),
  };
}

interface RawLedgerItem {
  id: string;
  date: string;
  particulars: string;
  narration: string;
  voucherType: TallyVoucherType;
  voucherNo: string;
  debit: number;
  credit: number;
  tds?: number;
}

function normTruckKey(v?: string | null): string {
  return String(v || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

interface PayeeAdvanceBucketItem {
  lh: LorryHire;
  adv: NonNullable<LorryHire['advances']>[number];
  idx: number;
}

interface LedgerDatasetIndex {
  partiesRef: Party[];
  vehiclesRef?: Vehicle[];
  driversRef?: Driver[];
  consignmentsRef: ConsignmentNote[];
  invoicesRef: Invoice[];
  lorryHiresRef: LorryHire[];
  transactionsRef: TransactionRecord[];
  bankReceiptsRef: BankReceiptRecord[];
  staffCommissionsRef: StaffCommissionEntry[];
  partyByKey: Map<string, Party>;
  partyById: Map<string, Party>;
  vehicleByKey: Map<string, Vehicle>;
  vehicleById: Map<string, Vehicle>;
  driverByKey: Map<string, Driver>;
  driverById: Map<string, Driver>;
  cnByBillingParty: Map<string, ConsignmentNote[]>;
  cnByBroker: Map<string, ConsignmentNote[]>;
  cnByOwner: Map<string, ConsignmentNote[]>;
  cnByDriver: Map<string, ConsignmentNote[]>;
  cnByTruck: Map<string, ConsignmentNote[]>;
  invByParty: Map<string, Invoice[]>;
  brByParty: Map<string, BankReceiptRecord[]>;
  brMatchedInvSet: Set<string>;
  brTdsInvSet: Set<string>;
  txByParty: Map<string, TransactionRecord[]>;
  txLinkedInvSet: Set<string>;
  txTdsInvSet: Set<string>;
  lhByCnNo: Map<string, LorryHire[]>;
  lhByBroker: Map<string, LorryHire[]>;
  lhByOwner: Map<string, LorryHire[]>;
  lhByTruck: Map<string, LorryHire[]>;
  ownerAdvancesByKey: Map<string, PayeeAdvanceBucketItem[]>;
  brokerAdvancesByKey: Map<string, PayeeAdvanceBucketItem[]>;
  driverAdvancesByKey: Map<string, PayeeAdvanceBucketItem[]>;
  scByStaff: Map<string, StaffCommissionEntry[]>;
  dirCache: Map<string, RoleTripSummaryItem[]>;
}

let cachedDatasetIndex: LedgerDatasetIndex | null = null;

function pushBucket<T>(map: Map<string, T[]>, key: string, item: T): void {
  if (!key) return;
  const arr = map.get(key);
  if (arr) arr.push(item);
  else map.set(key, [item]);
}

function getLedgerDatasetIndex(params: {
  parties: Party[];
  vehicles?: Vehicle[];
  drivers?: Driver[];
  consignments: ConsignmentNote[];
  invoices: Invoice[];
  lorryHires: LorryHire[];
  transactions: TransactionRecord[];
  bankReceipts: BankReceiptRecord[];
  staffCommissions: StaffCommissionEntry[];
}): LedgerDatasetIndex {
  if (
    cachedDatasetIndex &&
    cachedDatasetIndex.partiesRef === params.parties &&
    cachedDatasetIndex.vehiclesRef === params.vehicles &&
    cachedDatasetIndex.driversRef === params.drivers &&
    cachedDatasetIndex.consignmentsRef === params.consignments &&
    cachedDatasetIndex.invoicesRef === params.invoices &&
    cachedDatasetIndex.lorryHiresRef === params.lorryHires &&
    cachedDatasetIndex.transactionsRef === params.transactions &&
    cachedDatasetIndex.bankReceiptsRef === params.bankReceipts &&
    cachedDatasetIndex.staffCommissionsRef === params.staffCommissions
  ) {
    return cachedDatasetIndex;
  }

  const partyByKey = new Map<string, Party>();
  const partyById = new Map<string, Party>();
  for (const p of params.parties || []) {
    if (p.id) partyById.set(p.id, p);
    const k = normKey(p.name);
    if (k && !partyByKey.has(k)) partyByKey.set(k, p);
  }

  const vehicleByKey = new Map<string, Vehicle>();
  const vehicleById = new Map<string, Vehicle>();
  for (const v of params.vehicles || []) {
    if (v.id) vehicleById.set(v.id, v);
    const k = normKey(v.truckNo);
    if (k && !vehicleByKey.has(k)) vehicleByKey.set(k, v);
  }

  const driverByKey = new Map<string, Driver>();
  const driverById = new Map<string, Driver>();
  for (const d of params.drivers || []) {
    if (d.id) driverById.set(d.id, d);
    const k = normKey(d.name);
    if (k && !driverByKey.has(k)) driverByKey.set(k, d);
  }

  const cnByBillingParty = new Map<string, ConsignmentNote[]>();
  const cnByBroker = new Map<string, ConsignmentNote[]>();
  const cnByOwner = new Map<string, ConsignmentNote[]>();
  const cnByDriver = new Map<string, ConsignmentNote[]>();
  const cnByTruck = new Map<string, ConsignmentNote[]>();
  for (const cn of params.consignments || []) {
    pushBucket(cnByBillingParty, normKey(cn.billingPartyName || cn.consignorName), cn);
    pushBucket(cnByBroker, normKey(cn.brokerName), cn);
    (cn.additionalBrokers || []).forEach((ab) => pushBucket(cnByBroker, normKey(ab.name), cn));
    pushBucket(cnByOwner, normKey(cn.ownerName), cn);
    (cn.additionalOwners || []).forEach((ao) => pushBucket(cnByOwner, normKey(ao.name), cn));
    pushBucket(cnByDriver, normKey(cn.driverName), cn);
    (cn.extraDrivers || []).forEach((ed) => pushBucket(cnByDriver, normKey(ed.name), cn));
    pushBucket(cnByTruck, normTruckKey(cn.truckNo), cn);
  }

  const invByParty = new Map<string, Invoice[]>();
  for (const inv of params.invoices || []) {
    pushBucket(invByParty, normKey(inv.partyName), inv);
  }

  const brByParty = new Map<string, BankReceiptRecord[]>();
  const brMatchedInvSet = new Set<string>();
  const brTdsInvSet = new Set<string>();
  for (const br of params.bankReceipts || []) {
    // Only reconciled/applied bank receipts post to Tally ledger; unapplied drafts stay in staging
    if (!br.appliedToInvoice) continue;
    pushBucket(brByParty, normKey(br.partyName), br);
    const brRefs = new Set<string>();
    if (br.matchedInvoiceNo) {
      br.matchedInvoiceNo
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
        .forEach((invNo) => brRefs.add(invNo));
    }
    const extraBrNos = (br as unknown as { matchedInvoiceNos?: unknown }).matchedInvoiceNos;
    if (Array.isArray(extraBrNos)) {
      extraBrNos.forEach((s) => {
        const clean = String(s || '').trim().toUpperCase();
        if (clean) brRefs.add(clean);
      });
    }
    brRefs.forEach((invNo) => {
      brMatchedInvSet.add(invNo);
      if (Number(br.tdsAmount || 0) > 0) {
        brTdsInvSet.add(invNo);
      }
    });
  }

  const txByParty = new Map<string, TransactionRecord[]>();
  const txLinkedInvSet = new Set<string>();
  const txTdsInvSet = new Set<string>();
  for (const tx of params.transactions || []) {
    pushBucket(txByParty, normKey(tx.partyName), tx);
    const invRefs = new Set<string>();
    if (tx.linkedInvoiceNo) {
      tx.linkedInvoiceNo
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
        .forEach((invNo) => invRefs.add(invNo));
    }
    const extraNos = tx.extra_data?.linkedInvoiceNos ?? (tx as unknown as { linkedInvoiceNos?: unknown }).linkedInvoiceNos;
    if (Array.isArray(extraNos)) {
      extraNos.forEach((s) => {
        const clean = String(s || '').trim().toUpperCase();
        if (clean) invRefs.add(clean);
      });
    } else if (typeof extraNos === 'string' && extraNos.trim()) {
      extraNos
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean)
        .forEach((invNo) => invRefs.add(invNo));
    }
    invRefs.forEach((invNo) => {
      txLinkedInvSet.add(invNo);
      if (Number(tx.tdsAmount || 0) > 0) {
        txTdsInvSet.add(invNo);
      }
    });
  }

  const lhByCnNo = new Map<string, LorryHire[]>();
  const lhByBroker = new Map<string, LorryHire[]>();
  const lhByOwner = new Map<string, LorryHire[]>();
  const lhByTruck = new Map<string, LorryHire[]>();
  const ownerAdvancesByKey = new Map<string, PayeeAdvanceBucketItem[]>();
  const brokerAdvancesByKey = new Map<string, PayeeAdvanceBucketItem[]>();
  const driverAdvancesByKey = new Map<string, PayeeAdvanceBucketItem[]>();

  for (const lh of params.lorryHires || []) {
    pushBucket(lhByCnNo, String(lh.cnNo || '').trim().toUpperCase(), lh);
    pushBucket(lhByBroker, normKey(lh.brokerName), lh);
    (lh.additionalBrokers || []).forEach((ab) => pushBucket(lhByBroker, normKey(ab.name), lh));
    pushBucket(lhByOwner, normKey(lh.ownerName), lh);
    (lh.additionalOwners || []).forEach((ao) => pushBucket(lhByOwner, normKey(ao.name), lh));
    pushBucket(lhByTruck, normTruckKey(lh.truckNo), lh);
    if (Array.isArray(lh.advances)) {
      lh.advances.forEach((adv, idx) => {
        const payeeNorm = String(adv.payeeType || '').trim().toLowerCase();
        const targetKey = normKey(adv.holderName || adv.accountName);
        if (!targetKey) return;
        const entry: PayeeAdvanceBucketItem = { lh, adv, idx };
        if (payeeNorm.includes('driver')) {
          pushBucket(driverAdvancesByKey, targetKey, entry);
        } else if (payeeNorm.includes('broker')) {
          pushBucket(brokerAdvancesByKey, targetKey, entry);
        } else if (payeeNorm.includes('owner')) {
          pushBucket(ownerAdvancesByKey, targetKey, entry);
        }
      });
    }
  }

  const scByStaff = new Map<string, StaffCommissionEntry[]>();
  for (const sc of params.staffCommissions || []) {
    pushBucket(scByStaff, normKey(sc.staffName), sc);
  }

  cachedDatasetIndex = {
    partiesRef: params.parties,
    vehiclesRef: params.vehicles,
    driversRef: params.drivers,
    consignmentsRef: params.consignments,
    invoicesRef: params.invoices,
    lorryHiresRef: params.lorryHires,
    transactionsRef: params.transactions,
    bankReceiptsRef: params.bankReceipts,
    staffCommissionsRef: params.staffCommissions,
    partyByKey,
    partyById,
    vehicleByKey,
    vehicleById,
    driverByKey,
    driverById,
    cnByBillingParty,
    cnByBroker,
    cnByOwner,
    cnByDriver,
    cnByTruck,
    invByParty,
    brByParty,
    brMatchedInvSet,
    brTdsInvSet,
    txByParty,
    txLinkedInvSet,
    txTdsInvSet,
    lhByCnNo,
    lhByBroker,
    lhByOwner,
    lhByTruck,
    ownerAdvancesByKey,
    brokerAdvancesByKey,
    driverAdvancesByKey,
    scByStaff,
    dirCache: new Map(),
  };

  return cachedDatasetIndex;
}

export function computeTallyRoleLedger(params: {
  role: LedgerRoleType;
  accountName: string;
  entityId?: string;
  fy: string;
  dateFrom?: string;
  dateTo?: string;
  company: CompanySettings;
  parties: Party[];
  consignments: ConsignmentNote[];
  invoices: Invoice[];
  lorryHires: LorryHire[];
  transactions: TransactionRecord[];
  bankReceipts: BankReceiptRecord[];
  staffCommissions: StaffCommissionEntry[];
  vehicles?: Vehicle[];
  drivers?: Driver[];
}): TallyLedgerStatement {
  const {
    role,
    accountName,
    entityId,
    fy,
    company,
    parties,
    consignments,
    invoices,
    lorryHires,
    transactions,
    bankReceipts,
    staffCommissions,
  } = params;

  const idx = getLedgerDatasetIndex({
    parties,
    vehicles: params.vehicles,
    drivers: params.drivers,
    consignments,
    invoices,
    lorryHires,
    transactions,
    bankReceipts,
    staffCommissions,
  });

  const bounds = getFyDateBounds(fy);
  const dateFrom = params.dateFrom || bounds.from;
  const dateTo = params.dateTo || bounds.to;

  const accountKey = normKey(accountName);
  const truckKey = normTruckKey(accountName);

  const matchedParty =
    (entityId ? idx.partyById.get(entityId) : undefined) || idx.partyByKey.get(accountKey) || null;
  const matchedVehicle =
    (entityId ? idx.vehicleById.get(entityId) : undefined) || idx.vehicleByKey.get(accountKey) || null;
  const matchedDriver =
    (entityId ? idx.driverById.get(entityId) : undefined) || idx.driverByKey.get(accountKey) || null;

  const accountAddress =
    matchedParty?.address ||
    matchedParty?.city ||
    matchedDriver?.address ||
    (matchedVehicle ? `Owner: ${matchedVehicle.ownerName}` : undefined);
  const accountGstin = matchedParty?.gstin || undefined;
  const accountStateCode =
    matchedParty?.stateCode || (matchedParty?.gstin ? matchedParty.gstin.slice(0, 2) : undefined);
  const accountPan = matchedParty?.pan || undefined;

  const defaultSide: 'Dr' | 'Cr' = role === 'party' ? 'Dr' : 'Cr';
  const baseOpening = resolveOpeningBalance(
    company,
    fy,
    accountName,
    entityId,
    matchedParty,
    defaultSide
  );

  const rawItems: RawLedgerItem[] = [];
  let tripCount = 0;
  let totalGrossAmount = 0;
  let totalAdvanceOrPaid = 0;
  let totalTds = 0;

  if (role === 'party') {
    const seenCnTrips = new Set<string>();
    const partyCns = idx.cnByBillingParty.get(accountKey) || [];
    partyCns.forEach((cn) => {
      seenCnTrips.add(cn.cnNo || cn.id);
    });

    const partyInvoices = idx.invByParty.get(accountKey) || [];
    partyInvoices.forEach((inv) => {
      if (inv.finalized === false) return;
      const grand = roundPaise(Number(inv.grandTotal || 0));
      const kind = inv.docKind || 'Tax Invoice';
      if (kind === 'Credit Note') {
        rawItems.push({
          id: `inv_${inv.id}`,
          date: inv.invoiceDate || todayISO(),
          particulars: `Freight & GST Credit Note${inv.againstInvoiceNo ? ` (Ref: ${inv.againstInvoiceNo})` : ''}`,
          narration:
            inv.narrationText ||
            inv.creditDebitReason ||
            inv.remarks ||
            `Being Credit Note ${inv.invoiceNo} of Rs.${formatINR(grand)} issued to ${accountName}${inv.againstInvoiceNo ? ` against Bill ${inv.againstInvoiceNo}` : ''}.`,
          voucherType: 'Credit Note',
          voucherNo: inv.invoiceNo,
          debit: 0,
          credit: grand,
        });
      } else {
        const vType: TallyVoucherType = kind === 'Debit Note' ? 'Debit Note' : 'Sales';
        rawItems.push({
          id: `inv_${inv.id}`,
          date: inv.invoiceDate || todayISO(),
          particulars:
            kind === 'Debit Note'
              ? `Supplementary Debit Note${inv.againstInvoiceNo ? ` (Ref: ${inv.againstInvoiceNo})` : ''}`
              : `Freight Sales Bill (${inv.consignmentRows?.length || 0} CN)`,
          narration:
            inv.narrationText ||
            inv.creditDebitReason ||
            inv.remarks ||
            (kind === 'Debit Note'
              ? `Being Debit Note ${inv.invoiceNo} of Rs.${formatINR(grand)} debited to ${accountName}${inv.againstInvoiceNo ? ` against Bill ${inv.againstInvoiceNo}` : ''}.`
              : `Being freight Sales Bill ${inv.invoiceNo} of Rs.${formatINR(grand)} raised to ${accountName} (${inv.consignmentRows?.length || 0} CN) dated ${formatDateDDMMYYYY(inv.invoiceDate || todayISO())}.`),
          voucherType: vType,
          voucherNo: inv.invoiceNo,
          debit: grand,
          credit: 0,
        });
        totalGrossAmount = roundPaise(totalGrossAmount + grand);
      }

      const invKey = String(inv.invoiceNo || '').trim().toUpperCase();
      const advAmt = roundPaise(Number(inv.advanceReceived || 0));
      const paidAmt = roundPaise(Number(inv.paidAmount || 0));
      const invTdsAmt = roundPaise(Number(inv.tdsAmount || 0));
      const directRecAmt = paidAmt > 0 ? paidAmt : advAmt;
      if (directRecAmt > 0 && !idx.txLinkedInvSet.has(invKey)) {
        const coveredByBr = idx.brMatchedInvSet.has(invKey);
        if (!coveredByBr) {
          rawItems.push({
            id: `inv_pay_${inv.id}`,
            date: inv.invoiceDate || todayISO(),
            particulars: `${inv.fullPaymentMode || inv.advanceMode || 'NEFT'} Bill Receipt (${inv.invoiceNo})`,
            narration: `Being ${inv.fullPaymentMode || inv.advanceMode || 'NEFT'} receipt of Rs.${formatINR(directRecAmt)} recorded against Bill ${inv.invoiceNo}.`,
            voucherType: 'Receipt',
            voucherNo: `REC-${inv.invoiceNo}`,
            debit: 0,
            credit: directRecAmt,
          });
          totalAdvanceOrPaid = roundPaise(totalAdvanceOrPaid + directRecAmt);
        }
      }
      if (
        invTdsAmt > 0 &&
        !idx.brTdsInvSet.has(invKey) &&
        !idx.txTdsInvSet.has(invKey)
      ) {
        rawItems.push({
          id: `inv_tds_${inv.id}`,
          date: inv.invoiceDate || todayISO(),
          particulars: `TDS u/s 194C Deducted (${inv.tdsRatePct || 0}%) · ${inv.invoiceNo}`,
          narration: `Being TDS u/s 194C of Rs.${formatINR(invTdsAmt)} tracked on Bill ${inv.invoiceNo} for ${accountName}.`,
          voucherType: 'Journal',
          voucherNo: `TDS-${inv.invoiceNo}`,
          debit: 0,
          credit: invTdsAmt,
          tds: invTdsAmt,
        });
        totalTds = roundPaise(totalTds + invTdsAmt);
      }
    });

    tripCount = Math.max(seenCnTrips.size, partyInvoices.length);

    const partyIncomeTxs = (idx.txByParty.get(accountKey) || []).filter((t) => t.txType === 'Income');
    const normRefVal = (s?: string) => String(s || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    const isCoveredByIncomeTx = (br: BankReceiptRecord): boolean => {
      const brCr = roundPaise(Number(br.creditAmount || 0));
      const brRefs = [br.utrNo, br.upiRefId, br.chequeNo, br.referenceNo]
        .map(normRefVal)
        .filter((r) => r.length >= 4);
      const brInvTokens = new Set(
        String(br.matchedInvoiceNo || '')
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean)
      );
      return partyIncomeTxs.some((tx) => {
        const txAmt = roundPaise(Number(tx.amount || 0));
        if (Math.abs(txAmt - brCr) > 0.5) return false;
        const txRefs = [tx.utrNo, tx.upiRefId, tx.chequeNo, tx.referenceNo]
          .map(normRefVal)
          .filter((r) => r.length >= 4);
        if (brRefs.length > 0 && txRefs.some((r) => brRefs.includes(r))) return true;
        if ((br.receiptDate || '') === (tx.txDate || '')) {
          const txInvTokens = String(tx.linkedInvoiceNo || '')
            .split(',')
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean);
          if (txInvTokens.some((invNo) => brInvTokens.has(invNo)) || brInvTokens.size === 0) {
            return true;
          }
        }
        return false;
      });
    };

    (idx.brByParty.get(accountKey) || []).forEach((br) => {
      // Skip BankReceipt row if a matching Income voucher already exists in transactions (prevents 2x credit & 2x TDS)
      if (isCoveredByIncomeTx(br)) return;
      const cr = roundPaise(Number(br.creditAmount || 0));
      const tds = roundPaise(Number(br.tdsAmount || 0));
      if (cr > 0) {
        rawItems.push({
          id: `br_${br.id}`,
          date: br.receiptDate || todayISO(),
          particulars: `Bank Receipt (${br.bankAccountName || 'Bank'}) · ${br.paymentMode || 'NEFT'}`,
          narration:
            br.narration ||
            br.description ||
            `Being ${br.paymentMode || 'NEFT'} receipt of Rs.${formatINR(cr)} from ${accountName} (Ref: ${br.utrNo || br.referenceNo || '-'}) in ${br.bankAccountName || 'Bank'}.`,
          voucherType: 'Receipt',
          voucherNo: br.utrNo || br.referenceNo || `BR-${br.id.slice(-5)}`,
          debit: 0,
          credit: cr,
        });
        totalAdvanceOrPaid = roundPaise(totalAdvanceOrPaid + cr);
      }
      if (tds > 0) {
        rawItems.push({
          id: `br_tds_${br.id}`,
          date: br.receiptDate || todayISO(),
          particulars: `TDS u/s 194C Deducted (${br.tdsRatePct || 0}%)`,
          narration: `Being Sec 194C TDS of Rs.${formatINR(tds)} deducted on ${br.matchedInvoiceNo || br.referenceNo || br.partyName}.`,
          voucherType: 'Journal',
          voucherNo: `TDS-${br.referenceNo || br.id.slice(-5)}`,
          debit: 0,
          credit: tds,
          tds,
        });
        totalTds = roundPaise(totalTds + tds);
      }
    });

    (idx.txByParty.get(accountKey) || []).forEach((tx) => {
      if (String((tx.extra_data as Record<string, unknown> | undefined)?.voucherKind || '') === 'Contra') return;
      const amt = roundPaise(Number(tx.amount || 0));
      const tds = roundPaise(Number(tx.tdsAmount || 0));
      if (amt <= 0 && tds <= 0) return;
      const isReceipt = tx.txType === 'Income';
      rawItems.push({
        id: `tx_${tx.id}`,
        date: tx.txDate || todayISO(),
        particulars: `${tx.ledgerAccount || tx.txType} (${tx.paymentMode || 'Cash'})`,
        narration:
          tx.narration ||
          (isReceipt
            ? `Being amount Rs.${formatINR(amt)} received from ${accountName} via ${tx.paymentMode || 'Cash'}${tx.referenceNo ? ` (Ref: ${tx.referenceNo})` : ''}.`
            : `Being payment Rs.${formatINR(amt)} paid to ${accountName} via ${tx.paymentMode || 'Cash'}${tx.referenceNo ? ` (Ref: ${tx.referenceNo})` : ''}.`),
        voucherType: isReceipt ? 'Receipt' : 'Payment',
        voucherNo: tx.txCode || `VCH-${tx.id.slice(-5)}`,
        debit: isReceipt ? 0 : amt,
        credit: isReceipt ? amt : 0,
        tds,
      });
      if (isReceipt) totalAdvanceOrPaid = roundPaise(totalAdvanceOrPaid + amt);
      if (tds > 0) {
        rawItems.push({
          id: `tx_tds_${tx.id}`,
          date: tx.txDate || todayISO(),
          particulars: 'TDS Deduction Journal',
          narration: `Being TDS Rs.${formatINR(tds)} accounted on ${tx.txCode}.`,
          voucherType: 'Journal',
          voucherNo: `TDS-${tx.txCode}`,
          debit: isReceipt ? 0 : tds,
          credit: isReceipt ? tds : 0,
        });
        totalTds = roundPaise(totalTds + tds);
      }
    });
  } else if (role === 'broker' || role === 'owner' || role === 'vehicle') {
    const matchedHires =
      role === 'broker'
        ? idx.lhByBroker.get(accountKey) || []
        : role === 'owner'
        ? idx.lhByOwner.get(accountKey) || []
        : idx.lhByTruck.get(truckKey) || [];

    const relatedCns =
      role === 'broker'
        ? idx.cnByBroker.get(accountKey) || []
        : role === 'owner'
        ? idx.cnByOwner.get(accountKey) || []
        : idx.cnByTruck.get(truckKey) || [];

    const lhCnSet = new Set(matchedHires.map((lh) => (lh.cnNo || '').trim().toUpperCase()));
    const extraCnCount = relatedCns.filter(
      (cn) => !lhCnSet.has((cn.cnNo || '').trim().toUpperCase())
    ).length;
    tripCount = matchedHires.length + extraCnCount;

    const postedAdvKeys = new Set<string>();

    matchedHires.forEach((lh) => {
      const hireBase = roundPaise(
        Number(lh.hireAmount || 0) +
          Number(lh.detentionCharge || 0) +
          Number(lh.haltingCharge || 0)
      );
      const deductions = roundPaise(
        Number(lh.loadingCharge || 0) +
          Number(lh.unloadingCharge || 0) +
          Number(lh.parkingCharge || 0) +
          Number(lh.kataCharge || 0) +
          Number(lh.shortageCharge || 0) +
          Number(lh.damageCharge || 0) +
          Number(lh.commissionAmount || 0)
      );
      const tds = roundPaise(Number(lh.tdsAmount || lh.payTdsAmt || 0));

      rawItems.push({
        id: `lh_hire_${lh.id}`,
        date: lh.cnDate || todayISO(),
        particulars: `Lorry Hire Payable · ${lh.truckNo} (${lh.fromCity || ''} → ${lh.toCity || ''})`,
        narration: `Being lorry hire payable Rs.${formatINR(hireBase)} for CN ${lh.cnNo} (${lh.truckNo})${lh.ownerName ? ` · Owner: ${lh.ownerName}` : ''}${lh.brokerName ? ` · Broker: ${lh.brokerName}` : ''}.`,
        voucherType: 'Journal',
        voucherNo: lh.receiptChallanNo || `LH-${lh.cnNo}`,
        debit: 0,
        credit: hireBase,
      });
      totalGrossAmount = roundPaise(totalGrossAmount + hireBase);

      if (deductions > 0) {
        rawItems.push({
          id: `lh_ded_${lh.id}`,
          date: lh.unloadingDate || lh.cnDate || todayISO(),
          particulars: `Trip / Shortage / Damage Deductions (${lh.cnNo})`,
          narration: `Being trip & shortage/damage deductions of Rs.${formatINR(deductions)} recovered on CN ${lh.cnNo}.`,
          voucherType: 'Debit Note',
          voucherNo: `SHD-${lh.cnNo}`,
          debit: deductions,
          credit: 0,
        });
      }

      if (tds > 0) {
        rawItems.push({
          id: `lh_tds_${lh.id}`,
          date: lh.cnDate || todayISO(),
          particulars: `TDS Deducted (${lh.tdsRatePct || 0}%)`,
          narration: `Being TDS Rs.${formatINR(tds)} deducted against Lorry Hire ${lh.cnNo}.`,
          voucherType: 'Journal',
          voucherNo: `TDS-${lh.cnNo}`,
          debit: tds,
          credit: 0,
          tds,
        });
        totalTds = roundPaise(totalTds + tds);
      }

      const multiAdvs = Array.isArray(lh.advances) ? lh.advances : [];
      if (multiAdvs.length > 0) {
        multiAdvs.forEach((adv, advIdx) => {
          const amt = roundPaise(Number(adv.amount || 0));
          if (amt <= 0) return;
          const pTypeLower = String(adv.payeeType || '').toLowerCase();
          const advTargetName = String(adv.holderName || adv.accountName || '').trim();
          const targetsOtherNamedPerson =
            Boolean(advTargetName) && !matchesEntityName(advTargetName, accountName);

          if (role === 'owner' && (pTypeLower.includes('driver') || pTypeLower.includes('broker') || targetsOtherNamedPerson)) {
            return;
          }
          if (role === 'broker' && (pTypeLower.includes('driver') || pTypeLower.includes('owner') || targetsOtherNamedPerson)) {
            return;
          }

          const advKey = `lh_adv_${lh.id}_${advIdx}`;
          postedAdvKeys.add(advKey);
          const bankSummary = [adv.bankName, adv.bankAccountNo ? `A/c ${adv.bankAccountNo}` : '', adv.bankIfsc]
            .filter(Boolean)
            .join(' · ');
          rawItems.push({
            id: advKey,
            date: adv.advanceDate || lh.cnDate || todayISO(),
            particulars: `Lorry Advance Paid to ${adv.payeeType || role} (${adv.mode || 'Bank'}) · ${lh.truckNo}`,
            narration: `Being advance Rs.${formatINR(amt)} paid to ${advTargetName || accountName} via ${adv.mode || 'Bank'} against CN ${lh.cnNo}${bankSummary ? ` [${bankSummary}]` : ''}${adv.refNo ? ` · UPI/UTR Ref: ${adv.refNo}` : ''}.`,
            voucherType: 'Payment',
            voucherNo: adv.refNo || `ADV-${lh.cnNo}-${advIdx + 1}`,
            debit: amt,
            credit: 0,
          });
          totalAdvanceOrPaid = roundPaise(totalAdvanceOrPaid + amt);
        });
        const extraAdv = roundPaise(Number(lh.extraAdvanceAmt || 0));
        if (extraAdv > 0) {
          rawItems.push({
            id: `lh_adv_extra_${lh.id}`,
            date: lh.advExDate || lh.cnDate || todayISO(),
            particulars: `Extra Lorry Advance Paid · ${lh.truckNo}`,
            narration: `Being extra advance Rs.${formatINR(extraAdv)} paid against CN ${lh.cnNo}.`,
            voucherType: 'Payment',
            voucherNo: `EADV-${lh.cnNo}`,
            debit: extraAdv,
            credit: 0,
          });
          totalAdvanceOrPaid = roundPaise(totalAdvanceOrPaid + extraAdv);
        }
      } else {
        const advTotal = roundPaise(
          Number(lh.advancePaid || 0) + Number(lh.extraAdvanceAmt || 0)
        );
        if (advTotal > 0) {
          rawItems.push({
            id: `lh_adv_flat_${lh.id}`,
            date: lh.advExDate || lh.cnDate || todayISO(),
            particulars: `Lorry Advance Paid · ${lh.truckNo}`,
            narration: `Being lorry advance Rs.${formatINR(advTotal)} paid against CN ${lh.cnNo}.`,
            voucherType: 'Payment',
            voucherNo: `ADV-${lh.cnNo}`,
            debit: advTotal,
            credit: 0,
          });
          totalAdvanceOrPaid = roundPaise(totalAdvanceOrPaid + advTotal);
        }
      }

      const balPaid = roundPaise(Number(lh.balancePaidAmt || 0));
      const installments = Array.isArray(lh.payInstallments) ? lh.payInstallments : [];
      if (installments.length > 0) {
        installments.forEach((inst, instIdx) => {
          const amt = roundPaise(Number(inst.amount || 0));
          if (amt <= 0) return;
          const modeLabel = inst.bankMode || lh.paymentMode || 'NEFT';
          rawItems.push({
            id: `lh_inst_${lh.id}_${instIdx}`,
            date: inst.date || lh.balancePaidDate || lh.cnDate || todayISO(),
            particulars: `Balance Hire Paid (${modeLabel})`,
            narration: `Being ${modeLabel} installment #${inst.slot || instIdx + 1} of Rs.${formatINR(amt)} paid against CN ${lh.cnNo}${inst.refNo ? ` (Ref: ${inst.refNo})` : ''}.`,
            voucherType: 'Payment',
            voucherNo: inst.refNo || `BAL-${lh.cnNo}-${instIdx + 1}`,
            debit: amt,
            credit: 0,
          });
          totalAdvanceOrPaid = roundPaise(totalAdvanceOrPaid + amt);
        });
      } else if (lh.balancePaid || balPaid > 0) {
        const finalBalAmt = balPaid > 0 ? balPaid : roundPaise(Number(lh.balancePayable || 0));
        if (finalBalAmt > 0) {
          rawItems.push({
            id: `lh_bal_${lh.id}`,
            date: lh.balancePaidDate || lh.podReceiveDate || lh.cnDate || todayISO(),
            particulars: `Final Balance Settled (${lh.paymentMode || 'NEFT'})`,
            narration: `Being POD balance Rs.${formatINR(finalBalAmt)} settled for CN ${lh.cnNo}${lh.paymentRef ? ` (Ref: ${lh.paymentRef})` : ''}.`,
            voucherType: 'Payment',
            voucherNo: lh.paymentRef || `FIN-${lh.cnNo}`,
            debit: finalBalAmt,
            credit: 0,
          });
          totalAdvanceOrPaid = roundPaise(totalAdvanceOrPaid + finalBalAmt);
        }
      }
    });

    // Also include explicit payee-targeted multi-advance rows from any LorryHire (even if hire owner/broker header differs)
    if (role === 'owner' || role === 'broker') {
      const targetedRows =
        role === 'owner'
          ? idx.ownerAdvancesByKey.get(accountKey) || []
          : idx.brokerAdvancesByKey.get(accountKey) || [];
      targetedRows.forEach(({ lh, adv, idx: advIdx }) => {
        const advKey = `lh_adv_${lh.id}_${advIdx}`;
        if (postedAdvKeys.has(advKey)) return;
        const amt = roundPaise(Number(adv.amount || 0));
        if (amt <= 0) return;
        postedAdvKeys.add(advKey);
        const bankSummary = [adv.bankName, adv.bankAccountNo ? `A/c ${adv.bankAccountNo}` : '', adv.bankIfsc]
          .filter(Boolean)
          .join(' · ');
        rawItems.push({
          id: advKey,
          date: adv.advanceDate || lh.cnDate || todayISO(),
          particulars: `Direct Advance Paid to ${adv.payeeType || role} (${adv.mode || 'Bank'}) · ${lh.truckNo}`,
          narration: `Being direct advance Rs.${formatINR(amt)} paid to ${adv.holderName || adv.accountName || accountName} via ${adv.mode || 'Bank'} against CN ${lh.cnNo}${bankSummary ? ` [${bankSummary}]` : ''}${adv.refNo ? ` · UPI/UTR Ref: ${adv.refNo}` : ''}.`,
          voucherType: 'Payment',
          voucherNo: adv.refNo || `ADV-${lh.cnNo}-${advIdx + 1}`,
          debit: amt,
          credit: 0,
        });
        totalAdvanceOrPaid = roundPaise(totalAdvanceOrPaid + amt);
      });
    }

    const settledCnSet = new Set(
      matchedHires
        .filter(
          (lh) =>
            Boolean(lh.balancePaid) ||
            roundPaise(Number(lh.balancePaidAmt || 0)) > 0 ||
            (Array.isArray(lh.payInstallments) && lh.payInstallments.length > 0)
        )
        .map((lh) => String(lh.cnNo || '').trim().toUpperCase())
        .filter(Boolean)
    );

    (idx.txByParty.get(accountKey) || []).forEach((tx) => {
      const amt = roundPaise(Number(tx.amount || 0));
      if (amt <= 0) return;
      const isAutoReleaseTx =
        tx.txType === 'Expense' &&
        tx.ledgerAccount === 'Lorry Hire Payable A/c' &&
        (Boolean(tx.linkedCnNo) || /^LH-/i.test(tx.txCode || ''));
      const txCnKey = String(tx.linkedCnNo || '').trim().toUpperCase();
      if (isAutoReleaseTx && txCnKey && settledCnSet.has(txCnKey)) return;
      const isReceipt = tx.txType === 'Income';
      rawItems.push({
        id: `tx_rel_${tx.id}`,
        date: tx.txDate || todayISO(),
        particulars: `${tx.ledgerAccount || tx.txType} (${tx.paymentMode})`,
        narration:
          tx.narration ||
          `Being ${isReceipt ? 'receipt' : 'payment'} Rs.${formatINR(amt)} for ${accountName} via ${tx.paymentMode}${tx.referenceNo ? ` (Ref: ${tx.referenceNo})` : ''}.`,
        voucherType: isReceipt ? 'Receipt' : 'Payment',
        voucherNo: tx.txCode || `VCH-${tx.id.slice(-5)}`,
        debit: isReceipt ? 0 : amt,
        credit: isReceipt ? amt : 0,
      });
      if (!isReceipt) totalAdvanceOrPaid = roundPaise(totalAdvanceOrPaid + amt);
    });
  } else if (role === 'driver') {
    const matchedCns = idx.cnByDriver.get(accountKey) || [];
    const seenDriverTripCns = new Set<string>();
    const postedDriverAdvIds = new Set<string>();

    // First post all explicitly Paid-To Driver advances across all Lorry Hires
    (idx.driverAdvancesByKey.get(accountKey) || []).forEach(({ lh, adv, idx: advIdx }) => {
      const amt = roundPaise(Number(adv.amount || 0));
      if (amt <= 0) return;
      const advKey = `drv_lh_adv_${lh.id}_${advIdx}`;
      postedDriverAdvIds.add(advKey);
      if (lh.cnNo) seenDriverTripCns.add(lh.cnNo.trim().toUpperCase());
      const bankSummary = [adv.bankName, adv.bankAccountNo ? `A/c ${adv.bankAccountNo}` : '', adv.bankIfsc]
        .filter(Boolean)
        .join(' · ');
      rawItems.push({
        id: advKey,
        date: adv.advanceDate || lh.cnDate || todayISO(),
        particulars: `Driver Trip Advance (${adv.mode || 'Cash'}) · ${lh.truckNo}`,
        narration: `Being driver advance Rs.${formatINR(amt)} paid to ${adv.holderName || adv.accountName || accountName} via ${adv.mode || 'Cash'} for CN ${lh.cnNo} (${lh.fromCity || ''} → ${lh.toCity || ''})${bankSummary ? ` [${bankSummary}]` : ''}${adv.refNo ? ` · UPI/UTR Ref: ${adv.refNo}` : ''}.`,
        voucherType: 'Payment',
        voucherNo: adv.refNo || `DRV-${lh.cnNo}-${advIdx + 1}`,
        debit: amt,
        credit: 0,
      });
      totalAdvanceOrPaid = roundPaise(totalAdvanceOrPaid + amt);
    });

    matchedCns.forEach((cn) => {
      const cnKey = String(cn.cnNo || '').trim().toUpperCase();
      seenDriverTripCns.add(cnKey || cn.id);
      const linkedHires = cnKey ? idx.lhByCnNo.get(cnKey) || [] : [];
      const lh = linkedHires[0];
      const driverAdvs = (lh?.advances || []).filter(
        (a) =>
          String(a.payeeType || '').toLowerCase().includes('driver') ||
          matchesEntityName(a.holderName || a.accountName, accountName)
      );
      if (driverAdvs.length > 0 && lh) {
        driverAdvs.forEach((adv, advIdx) => {
          const globalKey = `drv_lh_adv_${lh.id}_${(lh.advances || []).indexOf(adv)}`;
          if (postedDriverAdvIds.has(globalKey)) return;
          postedDriverAdvIds.add(globalKey);
          const amt = roundPaise(Number(adv.amount || 0));
          if (amt <= 0) return;
          rawItems.push({
            id: `drv_adv_${cn.id}_${advIdx}`,
            date: adv.advanceDate || cn.cnDate || todayISO(),
            particulars: `Driver Trip Kharcha / Advance (${cn.truckNo})`,
            narration: `Being driver advance Rs.${formatINR(amt)} paid via ${adv.mode || 'Cash'} for CN ${cn.cnNo} (${cn.fromCity} → ${cn.toCity})${adv.refNo ? ` · UPI/UTR Ref: ${adv.refNo}` : ''}.`,
            voucherType: 'Payment',
            voucherNo: adv.refNo || `DRV-${cn.cnNo}`,
            debit: amt,
            credit: 0,
          });
          totalAdvanceOrPaid = roundPaise(totalAdvanceOrPaid + amt);
        });
      } else if (!lh || !lh.advances?.some((_, advIdx) => postedDriverAdvIds.has(`drv_lh_adv_${lh.id}_${advIdx}`))) {
        rawItems.push({
          id: `drv_trip_${cn.id}`,
          date: cn.cnDate || todayISO(),
          particulars: `Trip Assignment · ${cn.truckNo} (${cn.fromCity} → ${cn.toCity})`,
          narration: `Being trip CN ${cn.cnNo} assigned on ${cn.truckNo} for ${cn.consignorName}.`,
          voucherType: 'Journal',
          voucherNo: cn.cnNo,
          debit: 0,
          credit: 0,
        });
      }
      totalGrossAmount = roundPaise(totalGrossAmount + Number(cn.totalFreight || 0));
    });

    tripCount = seenDriverTripCns.size;

    (idx.txByParty.get(accountKey) || []).forEach((tx) => {
      const amt = roundPaise(Number(tx.amount || 0));
      if (amt <= 0) return;
      const isIncome = tx.txType === 'Income';
      rawItems.push({
        id: `drv_tx_${tx.id}`,
        date: tx.txDate || todayISO(),
        particulars: `${tx.ledgerAccount} (${tx.paymentMode})`,
        narration:
          tx.narration ||
          `Being driver ${isIncome ? 'recovery' : 'kharcha/advance'} Rs.${formatINR(amt)} via ${tx.paymentMode}${tx.upiRefId || tx.referenceNo ? ` · Ref: ${tx.upiRefId || tx.referenceNo}` : ''}.`,
        voucherType: isIncome ? 'Receipt' : 'Payment',
        voucherNo: tx.txCode || `VCH-${tx.id.slice(-5)}`,
        debit: isIncome ? 0 : amt,
        credit: isIncome ? amt : 0,
      });
      if (!isIncome) totalAdvanceOrPaid = roundPaise(totalAdvanceOrPaid + amt);
    });
  } else if (role === 'staff') {
    const matchedEntries = idx.scByStaff.get(accountKey) || [];
    const challanTrips = new Set<string>();
    matchedEntries.forEach((sc) => {
      if (sc.challanNo) challanTrips.add(sc.challanNo);
      const amt = roundPaise(Number(sc.amount || 0));
      const misc = roundPaise(Number(sc.travellingAmt || 0) + Number(sc.miscAmt || 0));
      const advExtra = roundPaise(Number(sc.advanceAmount || 0));
      const monthlyPaidExtra = roundPaise(Number(sc.monthlyPaidAmount || 0));
      const payCat = sc.payCategory === 'Salary' ? 'Salary' : 'Commission';
      const upiRefText = sc.upiRefId ? ` · UPI/UTR Ref: ${sc.upiRefId}` : '';

      if (sc.entryType === 'Commission') {
        const commCredit = roundPaise(amt + misc);
        if (commCredit > 0) {
          rawItems.push({
            id: `sc_${sc.id}`,
            date: sc.entryDate || todayISO(),
            particulars: `Booking ${payCat} Earned (${sc.wheelType || 'Truck'}) · ${sc.truckNo || ''}`,
            narration: `Being ${payCat.toLowerCase()} Rs.${formatINR(commCredit)} earned on Challan ${sc.challanNo || '-'} (${sc.truckNo || 'Truck'})${upiRefText}${sc.remarks ? ` · ${sc.remarks}` : ''}.`,
            voucherType: 'Journal',
            voucherNo: sc.challanNo || `COM-${sc.id.slice(-5)}`,
            debit: 0,
            credit: commCredit,
          });
          totalGrossAmount = roundPaise(totalGrossAmount + commCredit);
        }
        if (advExtra > 0) {
          rawItems.push({
            id: `sc_adv_${sc.id}`,
            date: sc.advanceDate || sc.entryDate || todayISO(),
            particulars: `Staff Advance Paid (${sc.paymentMode || 'Cash'})`,
            narration: `Being staff advance Rs.${formatINR(advExtra)} paid to ${sc.staffName} against Challan ${sc.challanNo || '-'}${upiRefText}.`,
            voucherType: 'Payment',
            voucherNo: sc.upiRefId || (sc.challanNo ? `ADV-${sc.challanNo}` : `SADV-${sc.id.slice(-5)}`),
            debit: advExtra,
            credit: 0,
          });
          totalAdvanceOrPaid = roundPaise(totalAdvanceOrPaid + advExtra);
        }
        if (monthlyPaidExtra > 0) {
          rawItems.push({
            id: `sc_mpay_${sc.id}`,
            date: sc.monthlyPaidDate || sc.entryDate || todayISO(),
            particulars: `Monthly ${payCat} Settled (${sc.paymentMode || 'Bank'})`,
            narration: `Being monthly ${payCat.toLowerCase()} Rs.${formatINR(monthlyPaidExtra)} settled to ${sc.staffName}${sc.challanNo ? ` (Ref: ${sc.challanNo})` : ''}${upiRefText}.`,
            voucherType: 'Payment',
            voucherNo: sc.upiRefId || (sc.challanNo ? `PAY-${sc.challanNo}` : `SPAY-${sc.id.slice(-5)}`),
            debit: monthlyPaidExtra,
            credit: 0,
          });
          totalAdvanceOrPaid = roundPaise(totalAdvanceOrPaid + monthlyPaidExtra);
        }
      } else {
        const effAmt =
          amt > 0
            ? amt
            : sc.entryType === 'Advance Taken'
              ? advExtra
              : monthlyPaidExtra;
        if (effAmt > 0) {
          rawItems.push({
            id: `sc_${sc.id}`,
            date: sc.entryType === 'Advance Taken' ? sc.advanceDate || sc.entryDate || todayISO() : sc.monthlyPaidDate || sc.entryDate || todayISO(),
            particulars: `${sc.entryType} (${payCat} · ${sc.paymentMode || 'Cash'})`,
            narration: `Being ${sc.entryType.toLowerCase()} (${payCat}) Rs.${formatINR(effAmt)} for ${sc.staffName}${sc.challanNo ? ` against Challan ${sc.challanNo}` : ''}${upiRefText}${sc.remarks ? ` · ${sc.remarks}` : ''}.`,
            voucherType: 'Payment',
            voucherNo: sc.upiRefId || sc.challanNo || `STF-${sc.id.slice(-5)}`,
            debit: effAmt,
            credit: 0,
          });
          totalAdvanceOrPaid = roundPaise(totalAdvanceOrPaid + effAmt);
        }
      }
    });
    tripCount = Math.max(
      challanTrips.size,
      matchedEntries.filter((x) => x.entryType === 'Commission').length
    );

    (idx.txByParty.get(accountKey) || []).forEach((tx) => {
      if (String((tx.extra_data as Record<string, unknown> | undefined)?.voucherKind || '') === 'Contra') return;
      const amt = roundPaise(Number(tx.amount || 0));
      if (amt <= 0) return;
      const isReceipt = tx.txType === 'Income';
      rawItems.push({
        id: `stf_tx_${tx.id}`,
        date: tx.txDate || todayISO(),
        particulars: `${tx.ledgerAccount} (${tx.paymentMode})`,
        narration:
          tx.narration ||
          `Being staff ${isReceipt ? 'recovery' : 'payment'} Rs.${formatINR(amt)} via ${tx.paymentMode}${tx.upiRefId || tx.referenceNo ? ` · Ref: ${tx.upiRefId || tx.referenceNo}` : ''}.`,
        voucherType: isReceipt ? 'Receipt' : 'Payment',
        voucherNo: tx.txCode || `VCH-${tx.id.slice(-5)}`,
        debit: isReceipt ? 0 : amt,
        credit: isReceipt ? amt : 0,
      });
      if (!isReceipt) totalAdvanceOrPaid = roundPaise(totalAdvanceOrPaid + amt);
    });
  }

  // Sort chronologically
  rawItems.sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.voucherNo.localeCompare(b.voucherNo));

  // Items strictly before dateFrom roll into effective period Opening Balance so Closing math is exact
  let periodOpeningSigned =
    baseOpening.side === 'Dr' ? roundPaise(baseOpening.amount) : roundPaise(-baseOpening.amount);

  const visibleRaw: RawLedgerItem[] = [];
  for (const item of rawItems) {
    if (dateFrom && item.date && item.date < dateFrom) {
      periodOpeningSigned = roundPaise(periodOpeningSigned + item.debit - item.credit);
    } else if (dateTo && item.date && item.date > dateTo) {
      continue;
    } else {
      visibleRaw.push(item);
    }
  }

  const openingSide: 'Dr' | 'Cr' = periodOpeningSigned >= 0 ? 'Dr' : 'Cr';
  const openingAmount = roundPaise(Math.abs(periodOpeningSigned));
  const openingDr = openingSide === 'Dr' ? openingAmount : 0;
  const openingCr = openingSide === 'Cr' ? openingAmount : 0;

  let runningSigned = periodOpeningSigned;
  let totalDr = 0;
  let totalCr = 0;
  const rows: TallyLedgerRow[] = [];

  for (const item of visibleRaw) {
    const dr = roundPaise(item.debit);
    const cr = roundPaise(item.credit);
    totalDr = roundPaise(totalDr + dr);
    totalCr = roundPaise(totalCr + cr);
    runningSigned = roundPaise(runningSigned + dr - cr);
    rows.push({
      id: item.id,
      date: item.date,
      particulars: item.particulars,
      narration: item.narration,
      voucherType: item.voucherType,
      voucherNo: item.voucherNo,
      debit: dr,
      credit: cr,
      runningBalance: roundPaise(Math.abs(runningSigned)),
      runningSide: runningSigned >= 0 ? 'Dr' : 'Cr',
    });
  }

  const closingBalance = roundPaise(Math.abs(runningSigned));
  const closingSide: 'Dr' | 'Cr' = runningSigned >= 0 ? 'Dr' : 'Cr';

  // Tally mathematical identity audit: OpeningSigned + TotalDr - TotalCr === ClosingSigned
  const expectedClosingSigned = roundPaise(periodOpeningSigned + totalDr - totalCr);
  const auditDifference = roundPaise(Math.abs(expectedClosingSigned - runningSigned));

  return {
    role,
    accountName,
    entityId,
    accountAddress,
    accountGstin,
    accountStateCode,
    accountPan,
    fy,
    dateFrom,
    dateTo,
    openingAmount,
    openingSide,
    openingDr,
    openingCr,
    rows,
    totalDr,
    totalCr,
    closingBalance,
    closingSide,
    auditDifference,
    auditBalanced: auditDifference === 0,
    tripCount,
    totalGrossAmount,
    totalAdvanceOrPaid,
    totalTds,
  };
}

export function buildRoleTripDirectory(params: {
  role: LedgerRoleType;
  fy: string;
  company: CompanySettings;
  parties: Party[];
  vehicles: Vehicle[];
  drivers: Driver[];
  consignments: ConsignmentNote[];
  invoices: Invoice[];
  lorryHires: LorryHire[];
  transactions: TransactionRecord[];
  bankReceipts: BankReceiptRecord[];
  staffAccounts: StaffAccount[];
  staffCommissions: StaffCommissionEntry[];
}): RoleTripSummaryItem[] {
  const { role, parties, vehicles, drivers, consignments, invoices, lorryHires, bankReceipts, staffAccounts, staffCommissions } =
    params;

  const idx = getLedgerDatasetIndex({
    parties,
    vehicles,
    drivers,
    consignments,
    invoices,
    lorryHires,
    transactions: params.transactions,
    bankReceipts,
    staffCommissions,
  });

  const dirCacheKey = `${role}::${normalizeFyLabel(params.fy)}::${JSON.stringify(params.company.fyOpeningBalances?.[normalizeFyLabel(params.fy)] || {})}`;
  const cachedDir = idx.dirCache.get(dirCacheKey);
  if (cachedDir && role !== 'staff') {
    return cachedDir;
  }

  const candidates = new Map<
    string,
    { name: string; entityId?: string; phone?: string; gstin?: string; subLabel?: string }
  >();

  const registerName = (
    name?: string,
    entityId?: string,
    phone?: string,
    gstin?: string,
    subLabel?: string
  ) => {
    const clean = String(name || '').trim();
    const k = normKey(clean);
    if (!k) return;
    if (!candidates.has(k)) {
      candidates.set(k, { name: clean, entityId, phone, gstin, subLabel });
    } else {
      const prev = candidates.get(k)!;
      if (!prev.entityId && entityId) prev.entityId = entityId;
      if (!prev.phone && phone) prev.phone = phone;
      if (!prev.gstin && gstin) prev.gstin = gstin;
      if (!prev.subLabel && subLabel) prev.subLabel = subLabel;
    }
  };

  if (role === 'party') {
    parties
      .filter((p) => p.partyType !== 'Broker' && p.partyType !== 'TruckOwner')
      .forEach((p) =>
        registerName(p.name, p.id, p.phone, p.gstin, p.city || p.address || p.partyType)
      );
    invoices.forEach((inv) => registerName(inv.partyName, undefined, undefined, inv.partyGstin));
    consignments.forEach((cn) => registerName(cn.billingPartyName || cn.consignorName));
    bankReceipts.forEach((br) => registerName(br.partyName));
  } else if (role === 'broker') {
    parties
      .filter((p) => p.partyType === 'Broker')
      .forEach((b) => {
        registerName(b.name, b.id, b.phone, b.gstin, b.tradeLicenseNo || b.pan);
        (b.additionalBrokers || []).forEach((ab) =>
          registerName(ab.name, b.id, ab.mobile, undefined, ab.pan || 'Multi Broker')
        );
      });
    lorryHires.forEach((lh) => {
      registerName(lh.brokerName);
      (lh.additionalBrokers || []).forEach((ab) =>
        registerName(ab.name, undefined, ab.mobile, undefined, ab.pan || 'Multi Broker')
      );
      (lh.advances || []).forEach((adv) => {
        if (String(adv.payeeType || '').toLowerCase().includes('broker')) {
          registerName(adv.holderName || adv.accountName);
        }
      });
    });
    consignments.forEach((cn) => {
      registerName(cn.brokerName);
      (cn.additionalBrokers || []).forEach((ab) =>
        registerName(ab.name, undefined, ab.mobile, undefined, ab.pan || 'Multi Broker')
      );
    });
  } else if (role === 'owner') {
    parties
      .filter((p) => p.partyType === 'TruckOwner')
      .forEach((o) => {
        registerName(o.name, o.id, o.phone, o.gstin, o.pan || o.bankAccountNo);
        (o.additionalOwners || []).forEach((ao) =>
          registerName(ao.ownerName, o.id, ao.phone, undefined, ao.pan || 'Co-Owner')
        );
      });
    vehicles.forEach((v) => registerName(v.ownerName, undefined, v.ownerPhone));
    lorryHires.forEach((lh) => {
      registerName(lh.ownerName);
      (lh.additionalOwners || []).forEach((ao) =>
        registerName(ao.name, undefined, ao.mobile, undefined, ao.pan || 'Multi Owner')
      );
      (lh.advances || []).forEach((adv) => {
        if (String(adv.payeeType || '').toLowerCase().includes('owner')) {
          registerName(adv.holderName || adv.accountName);
        }
      });
    });
    consignments.forEach((cn) => {
      registerName(cn.ownerName);
      (cn.additionalOwners || []).forEach((ao) =>
        registerName(ao.name, undefined, ao.mobile, undefined, ao.pan || 'Multi Owner')
      );
    });
  } else if (role === 'driver') {
    drivers.forEach((d) => {
      registerName(d.name, d.id, d.phone, undefined, `D/L: ${d.dlNo}`);
      (d.additionalDrivers || []).forEach((ad) =>
        registerName(ad.name, d.id, ad.mobile, undefined, `D/L: ${ad.dlNo || '-'}`)
      );
    });
    consignments.forEach((cn) => {
      registerName(cn.driverName, undefined, cn.driverMobile, undefined, cn.driverDlNo);
      (cn.extraDrivers || []).forEach((ed) =>
        registerName(ed.name, undefined, ed.mobile, undefined, ed.dlNo)
      );
    });
    lorryHires.forEach((lh) => {
      (lh.extraDrivers || []).forEach((ed) =>
        registerName(ed.name, undefined, ed.mobile, undefined, ed.dlNo)
      );
      (lh.advances || []).forEach((adv) => {
        if (String(adv.payeeType || '').toLowerCase().includes('driver')) {
          registerName(adv.holderName || adv.accountName);
        }
      });
    });
  } else if (role === 'vehicle') {
    vehicles.forEach((v) =>
      registerName(
        v.truckNo.toUpperCase(),
        v.id,
        v.ownerPhone,
        undefined,
        `${v.ownerName}${v.vehicleType ? ` · ${v.vehicleType}` : ''}`
      )
    );
    lorryHires.forEach((lh) => registerName(lh.truckNo?.toUpperCase()));
    consignments.forEach((cn) => registerName(cn.truckNo?.toUpperCase()));
  } else if (role === 'staff') {
    staffAccounts.forEach((s) =>
      registerName(s.displayName, s.id, undefined, undefined, `${s.role} (${s.staffCode})`)
    );
    staffCommissions.forEach((sc) => registerName(sc.staffName, undefined, undefined, undefined, sc.wheelType));
  }

  const list: RoleTripSummaryItem[] = [];
  candidates.forEach((c, key) => {
    const ledger = computeTallyRoleLedger({
      role,
      accountName: c.name,
      entityId: c.entityId,
      fy: params.fy,
      company: params.company,
      parties: params.parties,
      consignments: params.consignments,
      invoices: params.invoices,
      lorryHires: params.lorryHires,
      transactions: params.transactions,
      bankReceipts: params.bankReceipts,
      staffCommissions: params.staffCommissions,
      vehicles: params.vehicles,
      drivers: params.drivers,
    });
    list.push({
      key,
      name: c.name,
      entityId: c.entityId,
      tripCount: ledger.tripCount,
      grossAmount: ledger.totalGrossAmount,
      paidOrAdvance: ledger.totalAdvanceOrPaid,
      tdsAmount: ledger.totalTds,
      closingBalance: ledger.closingBalance,
      closingSide: ledger.closingSide,
      phone: c.phone,
      gstin: c.gstin,
      subLabel: c.subLabel,
    });
  });

  const sorted = list.sort(
    (a, b) =>
      b.tripCount - a.tripCount ||
      b.closingBalance - a.closingBalance ||
      a.name.localeCompare(b.name)
  );
  if (role !== 'staff') {
    idx.dirCache.set(dirCacheKey, sorted);
  }
  return sorted;
}

export function computeStaffMonthlySummary(
  staffName: string,
  fy: string,
  staffCommissions: StaffCommissionEntry[]
): {
  monthlyRows: StaffMonthlySummaryRow[];
  yearlyCommission: number;
  yearlyAdvance: number;
  yearlyPaid: number;
  yearlyBalance: number;
  yearlySide: 'Dr' | 'Cr';
  totalTrips: number;
} {
  const normTarget = normKey(staffName);
  const { from, to } = getFyDateBounds(fy);
  const map = new Map<
    string,
    {
      trips: Set<string>;
      commission: number;
      advance: number;
      paid: number;
    }
  >();

  let yearlyCommission = 0;
  let yearlyAdvance = 0;
  let yearlyPaid = 0;
  const allTrips = new Set<string>();

  staffCommissions.forEach((sc) => {
    if (normTarget && normKey(sc.staffName) !== normTarget) return;
    const dt = sc.entryDate || todayISO();
    if (dt < from || dt > to) return;
    const monthKey = dt.slice(0, 7);
    const bucket = map.get(monthKey) || {
      trips: new Set<string>(),
      commission: 0,
      advance: 0,
      paid: 0,
    };
    if (sc.challanNo) {
      bucket.trips.add(sc.challanNo);
      allTrips.add(sc.challanNo);
    }
    const amt = roundPaise(Number(sc.amount || 0));
    const misc = roundPaise(Number(sc.travellingAmt || 0) + Number(sc.miscAmt || 0));
    const advExtra = roundPaise(Number(sc.advanceAmount || 0));
    const monthlyPaidExtra = roundPaise(Number(sc.monthlyPaidAmount || 0));
    if (sc.entryType === 'Commission') {
      const addAmt = roundPaise(amt + misc);
      bucket.commission = roundPaise(bucket.commission + addAmt);
      yearlyCommission = roundPaise(yearlyCommission + addAmt);
      if (advExtra > 0) {
        bucket.advance = roundPaise(bucket.advance + advExtra);
        yearlyAdvance = roundPaise(yearlyAdvance + advExtra);
      }
      if (monthlyPaidExtra > 0) {
        bucket.paid = roundPaise(bucket.paid + monthlyPaidExtra);
        yearlyPaid = roundPaise(yearlyPaid + monthlyPaidExtra);
      }
    } else if (sc.entryType === 'Advance Taken') {
      const effAdv = amt > 0 ? amt : advExtra;
      bucket.advance = roundPaise(bucket.advance + effAdv);
      yearlyAdvance = roundPaise(yearlyAdvance + effAdv);
    } else {
      const effPaid = amt > 0 ? amt : monthlyPaidExtra;
      bucket.paid = roundPaise(bucket.paid + effPaid);
      yearlyPaid = roundPaise(yearlyPaid + effPaid);
    }
    map.set(monthKey, bucket);
  });

  const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthlyRows: StaffMonthlySummaryRow[] = Array.from(map.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([monthKey, b]) => {
      const [yr, mo] = monthKey.split('-');
      const mIdx = Math.max(0, Math.min(11, Number(mo) - 1));
      const netSigned = roundPaise(b.commission - b.advance - b.paid);
      return {
        monthKey,
        monthLabel: `${MONTH_NAMES[mIdx]} ${yr}`,
        staffName: staffName || 'All Staff',
        tripCount: b.trips.size,
        commissionTotal: b.commission,
        advanceTaken: b.advance,
        paidAmount: b.paid,
        netBalance: roundPaise(Math.abs(netSigned)),
        netSide: netSigned >= 0 ? 'Cr' : 'Dr',
      };
    });

  const yearlySigned = roundPaise(yearlyCommission - yearlyAdvance - yearlyPaid);
  return {
    monthlyRows,
    yearlyCommission,
    yearlyAdvance,
    yearlyPaid,
    yearlyBalance: roundPaise(Math.abs(yearlySigned)),
    yearlySide: yearlySigned >= 0 ? 'Cr' : 'Dr',
    totalTrips: allTrips.size,
  };
}

export interface StaffDualLedgerResult {
  staffName: string;
  advanceSalaryStatement: TallyLedgerStatement;
  commissionRows: Array<{
    id: string;
    date: string;
    challanNo: string;
    truckNo: string;
    wheelType: string;
    earned: number;
    paidSettled: number;
    balanceDue: number;
    remarks: string;
  }>;
  periodTotals: {
    m1: { earned: number; paid: number; balanceDue: number; trips: number };
    m6: { earned: number; paid: number; balanceDue: number; trips: number };
    y1: { earned: number; paid: number; balanceDue: number; trips: number };
  };
}

export function computeStaffDualLedgers(params: {
  staffName: string;
  entityId?: string;
  fy: string;
  dateFrom?: string;
  dateTo?: string;
  company: CompanySettings;
  staffCommissions: StaffCommissionEntry[];
  transactions: TransactionRecord[];
  staffAccounts?: StaffAccount[];
}): StaffDualLedgerResult {
  const { staffName, entityId, fy, company, staffCommissions, transactions, staffAccounts } = params;
  const bounds = getFyDateBounds(fy);
  const dateFrom = params.dateFrom || bounds.from;
  const dateTo = params.dateTo || bounds.to;
  const staffAcc = (staffAccounts || []).find(
    (s) => (entityId && s.id === entityId) || matchesEntityName(s.displayName, staffName)
  );

  // (a) Combined Advance & Salary Paid Ledger: Advance Given (Dr) vs Salary / Paid Settlement (Cr)
  const advRaw: RawLedgerItem[] = [];
  let totalGrossAdvance = 0;
  let totalPaidSettled = 0;

  staffCommissions
    .filter((sc) => matchesEntityName(sc.staffName, staffName))
    .forEach((sc) => {
      const amt = roundPaise(Number(sc.amount || 0));
      const advExtra = roundPaise(Number(sc.advanceAmount || 0));
      const monthlyPaidExtra = roundPaise(Number(sc.monthlyPaidAmount || 0));
      const isSalary = sc.payCategory === 'Salary';
      if (sc.entryType === 'Commission') {
        if (advExtra > 0) {
          advRaw.push({
            id: `${sc.id}_adv`,
            date: sc.advanceDate || sc.entryDate || todayISO(),
            particulars: `Advance Given (${sc.paymentMode || 'Cash'})`,
            narration: `${sc.challanNo ? `Ref ${sc.challanNo} · ` : ''}${sc.remarks || 'Staff Advance'}`.trim(),
            voucherType: 'Payment',
            voucherNo: sc.challanNo ? `ADV-${sc.challanNo}` : `SADV-${sc.id.slice(-5)}`,
            debit: advExtra,
            credit: 0,
          });
        }
        if (monthlyPaidExtra > 0 && isSalary) {
          advRaw.push({
            id: `${sc.id}_sal`,
            date: sc.monthlyPaidDate || sc.entryDate || todayISO(),
            particulars: `Monthly Salary Settled (${sc.paymentMode || 'Bank'})`,
            narration: `${sc.challanNo ? `Ref ${sc.challanNo} · ` : ''}${sc.remarks || 'Salary Paid'}`.trim(),
            voucherType: 'Receipt',
            voucherNo: sc.challanNo ? `SAL-${sc.challanNo}` : `SAL-${sc.id.slice(-5)}`,
            debit: 0,
            credit: monthlyPaidExtra,
          });
        }
      } else {
        const isAdvance = sc.entryType === 'Advance Taken';
        const effAmt = amt > 0 ? amt : isAdvance ? advExtra : monthlyPaidExtra;
        if (effAmt <= 0) return;
        advRaw.push({
          id: sc.id,
          date: isAdvance ? sc.advanceDate || sc.entryDate || todayISO() : sc.monthlyPaidDate || sc.entryDate || todayISO(),
          particulars: isAdvance ? `Advance Given (${sc.paymentMode || 'Cash'})` : `${isSalary ? 'Salary' : 'Commission'} / Advance Settled (${sc.paymentMode || 'Bank'})`,
          narration: `${sc.challanNo ? `Ref ${sc.challanNo} · ` : ''}${sc.remarks || sc.entryType}`.trim(),
          voucherType: isAdvance ? 'Payment' : 'Receipt',
          voucherNo: sc.challanNo || `STF-${sc.id.slice(-5)}`,
          debit: isAdvance ? effAmt : 0,
          credit: isAdvance ? 0 : effAmt,
        });
      }
    });

  transactions.forEach((tx) => {
    if (!matchesEntityName(tx.partyName, staffName)) return;
    const amt = roundPaise(Number(tx.amount || 0));
    if (amt <= 0) return;
    const isReceipt = tx.txType === 'Income';
    advRaw.push({
      id: `stf_tx_${tx.id}`,
      date: tx.txDate || todayISO(),
      particulars: `${tx.ledgerAccount} (${tx.paymentMode})`,
      narration: tx.narration || tx.txCode,
      voucherType: isReceipt ? 'Receipt' : 'Payment',
      voucherNo: tx.txCode || `VCH-${tx.id.slice(-5)}`,
      debit: isReceipt ? 0 : amt,
      credit: isReceipt ? amt : 0,
    });
  });

  advRaw.sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.voucherNo.localeCompare(b.voucherNo));
  let openSigned = 0;
  const visibleAdv: RawLedgerItem[] = [];
  for (const item of advRaw) {
    if (dateFrom && item.date && item.date < dateFrom) {
      openSigned = roundPaise(openSigned + item.debit - item.credit);
    } else if (dateTo && item.date && item.date > dateTo) {
      continue;
    } else {
      visibleAdv.push(item);
    }
  }
  const openSide: 'Dr' | 'Cr' = openSigned >= 0 ? 'Dr' : 'Cr';
  const openAmt = roundPaise(Math.abs(openSigned));
  let runAdv = openSigned;
  let advDr = 0;
  let advCr = 0;
  const advRows: TallyLedgerRow[] = visibleAdv.map((it) => {
    advDr = roundPaise(advDr + it.debit);
    advCr = roundPaise(advCr + it.credit);
    totalGrossAdvance = roundPaise(totalGrossAdvance + it.debit);
    totalPaidSettled = roundPaise(totalPaidSettled + it.credit);
    runAdv = roundPaise(runAdv + it.debit - it.credit);
    return {
      ...it,
      runningBalance: roundPaise(Math.abs(runAdv)),
      runningSide: runAdv >= 0 ? 'Dr' : 'Cr',
    };
  });
  const advExpected = roundPaise(openSigned + advDr - advCr);
  const advDiff = roundPaise(Math.abs(advExpected - runAdv));

  const advanceSalaryStatement: TallyLedgerStatement = {
    role: 'staff',
    accountName: `${staffName} — Advance & Salary Paid`,
    entityId,
    accountAddress: staffAcc ? `${staffAcc.role} · Code ${staffAcc.staffCode}` : undefined,
    fy,
    dateFrom,
    dateTo,
    openingAmount: openAmt,
    openingSide: openSide,
    openingDr: openSide === 'Dr' ? openAmt : 0,
    openingCr: openSide === 'Cr' ? openAmt : 0,
    rows: advRows,
    totalDr: advDr,
    totalCr: advCr,
    closingBalance: roundPaise(Math.abs(runAdv)),
    closingSide: runAdv >= 0 ? 'Dr' : 'Cr',
    auditDifference: advDiff,
    auditBalanced: advDiff === 0,
    tripCount: advRows.length,
    totalGrossAmount: totalGrossAdvance,
    totalAdvanceOrPaid: totalPaidSettled,
    totalTds: 0,
  };

  // (b) Separate Staff Commission Ledger + 1M / 6M / 1Y Commission Totals
  const allStaffComm = staffCommissions
    .filter((sc) => matchesEntityName(sc.staffName, staffName) && (sc.entryType === 'Commission' || sc.entryType === 'Paid'))
    .sort((a, b) => (a.entryDate || '').localeCompare(b.entryDate || ''));

  const calcCommEarnedPaid = (sc: StaffCommissionEntry) => {
    const earned =
      sc.entryType === 'Commission'
        ? roundPaise(Number(sc.amount || 0) + Number(sc.travellingAmt || 0) + Number(sc.miscAmt || 0))
        : 0;
    const paidSettled =
      sc.entryType === 'Paid'
        ? roundPaise(Number(sc.amount || 0) > 0 ? Number(sc.amount || 0) : Number(sc.monthlyPaidAmount || 0))
        : sc.payCategory !== 'Salary'
          ? roundPaise(Number(sc.monthlyPaidAmount || 0))
          : 0;
    return { earned, paidSettled };
  };

  let runningCommBal = 0;
  const visibleStaffComm: StaffCommissionEntry[] = [];
  for (const sc of allStaffComm) {
    const d = sc.entryDate || '';
    if (dateFrom && d && d < dateFrom) {
      const { earned, paidSettled } = calcCommEarnedPaid(sc);
      runningCommBal = roundPaise(runningCommBal + earned - paidSettled);
    } else if (dateTo && d && d > dateTo) {
      continue;
    } else {
      visibleStaffComm.push(sc);
    }
  }

  const commissionRows = visibleStaffComm.map((sc) => {
    const { earned, paidSettled } = calcCommEarnedPaid(sc);
    runningCommBal = roundPaise(runningCommBal + earned - paidSettled);
    return {
      id: sc.id,
      date: sc.entryDate || todayISO(),
      challanNo: sc.challanNo || '-',
      truckNo: sc.truckNo || '-',
      wheelType: sc.wheelType || '-',
      earned,
      paidSettled,
      balanceDue: runningCommBal,
      remarks: sc.remarks || sc.payCategory || sc.entryType,
    };
  });

  const calcSpan = (months: number) => {
    const end = new Date(todayISO() + 'T00:00:00');
    const start = new Date(end);
    start.setMonth(start.getMonth() - months);
    const sIso = start.toISOString().slice(0, 10);
    const eIso = end.toISOString().slice(0, 10);
    let earned = 0;
    let paid = 0;
    const trips = new Set<string>();
    allStaffComm.forEach((sc) => {
      const d = sc.entryDate || '';
      if (d < sIso || d > eIso) return;
      if (sc.entryType === 'Commission') {
        earned = roundPaise(earned + Number(sc.amount || 0) + Number(sc.travellingAmt || 0) + Number(sc.miscAmt || 0));
        if (sc.payCategory !== 'Salary' && Number(sc.monthlyPaidAmount || 0) > 0) {
          paid = roundPaise(paid + Number(sc.monthlyPaidAmount || 0));
        }
        if (sc.challanNo) trips.add(sc.challanNo);
      } else if (sc.entryType === 'Paid') {
        paid = roundPaise(paid + (Number(sc.amount || 0) > 0 ? Number(sc.amount || 0) : Number(sc.monthlyPaidAmount || 0)));
      }
    });
    return { earned, paid, balanceDue: roundPaise(earned - paid), trips: trips.size };
  };

  return {
    staffName,
    advanceSalaryStatement,
    commissionRows,
    periodTotals: {
      m1: calcSpan(1),
      m6: calcSpan(6),
      y1: calcSpan(12),
    },
  };
}

export interface BrokerTripSheetRow {
  id: string;
  cnNo: string;
  date: string;
  brokerName: string;
  truckNo: string;
  route: string;
  hireAmount: number;
  advancePaid: number;
  detentionExtra: number;
  tdsAmount: number;
  balancePayable: number;
  podReceived: boolean;
  balancePaid: boolean;
  isPaidLocked: boolean;
  paymentMode?: string;
  paymentRef?: string;
  balancePaidDate?: string;
  hireRecord: LorryHire;
}

export interface BrokerDateVehicleSummary {
  date: string;
  vehicleCount: number;
  trucks: string[];
  tripCount: number;
  hireTotal: number;
  paidTotal: number;
  pendingTotal: number;
  allPaidLocked: boolean;
}

export function computeBrokerTripSheet(params: {
  brokerName: string | 'ALL';
  dateFrom?: string;
  dateTo?: string;
  lorryHires: LorryHire[];
}): {
  rows: BrokerTripSheetRow[];
  dateWiseSummary: BrokerDateVehicleSummary[];
  totalTrips: number;
  totalHire: number;
  totalAdvance: number;
  totalTds: number;
  totalNetPayable: number;
  totalPaidOut: number;
  totalPendingBalance: number;
  paidLockedCount: number;
} {
  const { brokerName, dateFrom, dateTo, lorryHires } = params;
  const isAll = !brokerName || brokerName === 'ALL';

  const rows: BrokerTripSheetRow[] = [];
  const dateMap = new Map<
    string,
    {
      trucks: Set<string>;
      tripCount: number;
      hireTotal: number;
      paidTotal: number;
      pendingTotal: number;
      unlockedCount: number;
    }
  >();
  let totalHire = 0;
  let totalAdvance = 0;
  let totalTds = 0;
  let totalNetPayable = 0;
  let totalPaidOut = 0;
  let totalPendingBalance = 0;
  let paidLockedCount = 0;

  lorryHires.forEach((lh) => {
    const bName = String(lh.brokerName || '').trim();
    if (!bName) return;
    if (!isAll && !matchesEntityName(bName, brokerName)) return;
    const dt = lh.cnDate || todayISO();
    if (dateFrom && dt < dateFrom) return;
    if (dateTo && dt > dateTo) return;

    const hireAmount = roundPaise(Number(lh.hireAmount || 0));
    const advancePaid = roundPaise(Number(lh.advancePaid || 0) + Number(lh.extraAdvanceAmt || 0));
    const detentionExtra = roundPaise(
      Number(lh.detentionCharge || 0) + Number(lh.haltingCharge || 0)
    );
    const tdsAmount = roundPaise(Number(lh.tdsAmount || lh.payTdsAmt || 0));
    const deductions = roundPaise(
      Number(lh.loadingCharge || 0) +
        Number(lh.unloadingCharge || 0) +
        Number(lh.parkingCharge || 0) +
        Number(lh.kataCharge || 0) +
        Number(lh.shortageCharge || 0) +
        Number(lh.damageCharge || 0) +
        Number(lh.commissionAmount || 0)
    );
    const computedBal = roundPaise(
      Math.max(0, hireAmount + detentionExtra - advancePaid - tdsAmount - deductions)
    );
    const paidSettled = roundPaise(Number(lh.balancePaidAmt || 0));
    const rowPendingFromRaw = Math.max(0, roundPaise(computedBal - paidSettled));
    const storedBal = lh.balancePayable != null ? roundPaise(Math.max(0, Number(lh.balancePayable))) : null;
    const balancePayable = storedBal != null && paidSettled > 0 && Math.abs(storedBal - rowPendingFromRaw) <= 1
      ? storedBal
      : rowPendingFromRaw;
    const isPaidLocked = Boolean(lh.balancePaid || (balancePayable <= 0 && hireAmount > 0));

    totalHire = roundPaise(totalHire + hireAmount);
    totalAdvance = roundPaise(totalAdvance + advancePaid);
    totalTds = roundPaise(totalTds + tdsAmount);
    totalNetPayable = roundPaise(totalNetPayable + computedBal);
    const rowPaidOut = isPaidLocked
      ? paidSettled > 0
        ? paidSettled
        : computedBal
      : paidSettled;
    const rowPending = isPaidLocked ? 0 : balancePayable;
    if (isPaidLocked) {
      paidLockedCount += 1;
      totalPaidOut = roundPaise(totalPaidOut + rowPaidOut);
    } else {
      totalPaidOut = roundPaise(totalPaidOut + rowPaidOut);
      totalPendingBalance = roundPaise(totalPendingBalance + rowPending);
    }

    const bucket = dateMap.get(dt) || {
      trucks: new Set<string>(),
      tripCount: 0,
      hireTotal: 0,
      paidTotal: 0,
      pendingTotal: 0,
      unlockedCount: 0,
    };
    const normTruck = String(lh.truckNo || '').trim().toUpperCase();
    if (normTruck && normTruck !== '-') bucket.trucks.add(normTruck);
    bucket.tripCount += 1;
    bucket.hireTotal = roundPaise(bucket.hireTotal + hireAmount);
    bucket.paidTotal = roundPaise(bucket.paidTotal + advancePaid + rowPaidOut);
    bucket.pendingTotal = roundPaise(bucket.pendingTotal + rowPending);
    if (!isPaidLocked) bucket.unlockedCount += 1;
    dateMap.set(dt, bucket);

    rows.push({
      id: lh.id,
      cnNo: lh.cnNo,
      date: dt,
      brokerName: bName,
      truckNo: lh.truckNo || '-',
      route: `${lh.fromCity || '-'} → ${lh.toCity || '-'}`,
      hireAmount,
      advancePaid,
      detentionExtra,
      tdsAmount,
      balancePayable,
      podReceived: Boolean(lh.podReceived),
      balancePaid: Boolean(lh.balancePaid),
      isPaidLocked,
      paymentMode: lh.paymentMode,
      paymentRef: lh.paymentRef,
      balancePaidDate: lh.balancePaidDate,
      hireRecord: lh,
    });
  });

  rows.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.cnNo.localeCompare(a.cnNo));
  const dateWiseSummary: BrokerDateVehicleSummary[] = Array.from(dateMap.entries())
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([date, b]) => {
      const trucks = Array.from(b.trucks).sort();
      return {
        date,
        vehicleCount: trucks.length > 0 ? trucks.length : b.tripCount,
        trucks,
        tripCount: b.tripCount,
        hireTotal: b.hireTotal,
        paidTotal: b.paidTotal,
        pendingTotal: b.pendingTotal,
        allPaidLocked: b.unlockedCount === 0 && b.tripCount > 0,
      };
    });

  return {
    rows,
    dateWiseSummary,
    totalTrips: rows.length,
    totalHire,
    totalAdvance,
    totalTds,
    totalNetPayable,
    totalPaidOut,
    totalPendingBalance,
    paidLockedCount,
  };
}

