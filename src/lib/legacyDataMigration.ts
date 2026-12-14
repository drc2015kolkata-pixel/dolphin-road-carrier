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
  extractTrailingSerialNumber,
  getAvailableFinancialYears,
  getDynamicFinancialYear,
  makeSafeDocId,
  normalizeFyLabel,
  resolveFinancialYearFromDate,
  roundPaise,
  todayISO,
} from './formatters';
import {
  bulkUpsertDocuments,
  getCollectionSnapshot,
  getErpAuthHeaders,
  saveSettingsDocument,
} from './firestoreStore';
import { loadAllCollectionsFromIdb } from './indexedDbStore';
import { loadRawDbfArchiveFromIdb } from './foxproDbfImport';
import {
  clearOfflineSyncQueue,
  flushOfflineSyncQueue,
  markCloudSyncedNow,
  readOfflineSyncQueue,
} from './offlineSyncQueue';
import {
  clearAppsScriptQueueItems,
  flushAppsScriptSyncQueue,
  readAppsScriptQueueItems,
  readIndestructibleJournalEntries,
} from './indestructibleStorage';
import {
  cleanAndDeduplicateDrivers,
  cleanAndDeduplicateVehicles,
  normalizePartyMatchKey,
} from './partySeparation';

export interface LegacyMigrationResult {
  migratedCount: number;
  rescuedQueueCount: number;
  countersUpdated: number;
  balancesUpdated: number;
  resolvedFys: string[];
  countsByCollection: Record<string, number>;
  summaryText: string;
}

const KNOWN_STANDARD_KEYS = new Set([
  'id',
  'ownerUid',
  'createdAt',
  'updatedAt',
  'extra_data',
  'branchCode',
  'createdByStaff',
  'financialYear',
]);

function pickFieldStr(obj: Record<string, unknown>, keys: string[], consumed?: Set<string>): string {
  for (const key of keys) {
    const val = obj[key];
    if (val !== undefined && val !== null) {
      consumed?.add(key);
      const s = String(val).trim();
      if (s) return s;
    }
  }
  const entries = Object.entries(obj);
  for (const key of keys) {
    const target = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    for (const [rk, rv] of entries) {
      if (rk.toLowerCase().replace(/[^a-z0-9]/g, '') === target) {
        consumed?.add(rk);
        if (rv !== undefined && rv !== null) {
          const s = String(rv).trim();
          if (s) return s;
        }
      }
    }
  }
  return '';
}

function pickFieldNum(obj: Record<string, unknown>, keys: string[], consumed?: Set<string>): number {
  for (const key of keys) {
    const val = obj[key];
    if (val !== undefined && val !== null && val !== '') {
      consumed?.add(key);
      const n = Number(String(val).replace(/[^0-9.\-]/g, ''));
      if (Number.isFinite(n)) return n;
    }
  }
  const entries = Object.entries(obj);
  for (const key of keys) {
    const target = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    for (const [rk, rv] of entries) {
      if (rk.toLowerCase().replace(/[^a-z0-9]/g, '') === target && rv !== undefined && rv !== null && rv !== '') {
        consumed?.add(rk);
        const n = Number(String(rv).replace(/[^0-9.\-]/g, ''));
        if (Number.isFinite(n)) return n;
      }
    }
  }
  return 0;
}

function normalizeIsoDate(raw: string): string {
  const s = String(raw || '').trim();
  if (!s || /^(0000|1899|1900)[-\/]/.test(s)) return todayISO();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const ddmmyyyy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (ddmmyyyy) {
    const dd = ddmmyyyy[1].padStart(2, '0');
    const mm = ddmmyyyy[2].padStart(2, '0');
    const yy = ddmmyyyy[3].length === 2 ? `20${ddmmyyyy[3]}` : ddmmyyyy[3];
    return `${yy}-${mm}-${dd}`;
  }
  const dt = new Date(s);
  if (Number.isFinite(dt.getTime()) && dt.getFullYear() >= 1990 && dt.getFullYear() <= 2100) {
    return dt.toISOString().slice(0, 10);
  }
  return todayISO();
}

function extractTs(rec: Record<string, unknown>): number {
  const raw = rec.updatedAt ?? rec.createdAt;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (raw && typeof raw === 'object' && 'toMillis' in raw && typeof (raw as { toMillis?: unknown }).toMillis === 'function') {
    return (raw as { toMillis: () => number }).toMillis() || 0;
  }
  return 0;
}

function collectExtraData(
  raw: Record<string, unknown>,
  consumed: Set<string>,
  baseTypedKeys: Set<string>
): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  if (raw.extra_data && typeof raw.extra_data === 'object' && !Array.isArray(raw.extra_data)) {
    for (const [k, v] of Object.entries(raw.extra_data as Record<string, unknown>)) {
      if (v !== undefined && v !== null && String(v).trim() !== '') {
        out[k] = v;
      }
    }
  }
  let count = Object.keys(out).length;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 120) break;
    if (!k || k === '__dbfRowNo' || KNOWN_STANDARD_KEYS.has(k) || consumed.has(k) || baseTypedKeys.has(k)) {
      continue;
    }
    if (v === undefined || v === null) continue;
    if (typeof v === 'string') {
      const t = v.trim();
      if (!t || /^0+$/.test(t)) continue;
      const safeKey = k.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 48);
      if (safeKey && !(safeKey in out)) {
        out[safeKey] = t.slice(0, 400);
        count += 1;
      }
    } else if (typeof v === 'number' && Number.isFinite(v) && v !== 0) {
      const safeKey = k.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 48);
      if (safeKey && !(safeKey in out)) {
        out[safeKey] = v;
        count += 1;
      }
    } else if (typeof v === 'boolean' && v) {
      const safeKey = k.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 48);
      if (safeKey && !(safeKey in out)) {
        out[safeKey] = true;
        count += 1;
      }
    }
  }
  return count > 0 ? out : undefined;
}

const CONSIGNMENT_TYPED_KEYS = new Set([
  'cnNo', 'cnDate', 'division', 'branchShort', 'lastCnNo', 'refCnNo', 'transportMode', 'bookingBasis',
  'payBasis', 'billedAtBranch', 'hasVehicleNo', 'deliveryOffice', 'stockTransfer', 'billingPartyName',
  'billToPartyFlag', 'creditDays', 'consignorName', 'consignorAddress', 'consignorPinCode',
  'consignorCountry', 'consignorGstin', 'consignorHsn', 'consigneeName', 'consigneeAddress',
  'consigneePinCode', 'consigneeCountry', 'consigneeGstin', 'consigneeHsn', 'deliverAt',
  'deliverAtPinCode', 'deliverAtCountry', 'isChallanAttached', 'packages', 'packageMode',
  'particulars', 'multiGoodsItems', 'rateMode', 'ratePerUnit', 'nettWeight', 'grossWeight',
  'chargedWeight', 'multiWeights', 'loadingCharge', 'unloadingCharge', 'returnLorryCharge',
  'sttCharge', 'otherCharge', 'totalFreight', 'showFreightOnPrint', 'paidAmount', 'toPayAmount',
  'hasTaxInvoice', 'hasMultiEwayBill', 'hasMultiVehicle', 'taxInvNo', 'taxInvDate', 'ewayBillNo',
  'ewayBillDate', 'ewayBillValidUpto', 'ewayPlace', 'ewayPinCode', 'ewbExtensions', 'extraTaxInvoices',
  'extraEwayBills', 'extraVehicles', 'multiVehicleRows', 'valueOfGoods', 'truckNo', 'fromState',
  'fromDistrict', 'fromCity', 'fromPinCode', 'fromCountry', 'toState', 'toDistrict', 'toCity',
  'toPinCode', 'toCountry', 'engineNo', 'chassisNo', 'ownerName', 'ownerMode', 'additionalOwners',
  'ownerTdsPct', 'brokerName', 'brokerMode', 'additionalBrokers', 'brokerTdsPct', 'driverName',
  'driverMode', 'driverTdsPct', 'driverDlNo', 'driverDlExpiry', 'driverMobile', 'driverAadhaarNo',
  'hasMultiDriver', 'extraDrivers', 'hasMultiKanta', 'kantaSlipNo', 'kantaLoadedWt', 'kantaUnloadedWt',
  'kantaShortageWt', 'kantaSlips', 'deliveryModeCode', 'deliveryType', 'freightMode',
  'originGstStateCode', 'destGstStateCode', 'gstPaidBy', 'gstPaidByCode', 'riskTakenBy',
  'insuranceStatus', 'insuranceCo', 'insurancePolicyNo', 'insurancePolicyDate', 'insuranceAmount',
  'extraInsurances', 'multiInsurances', 'billAdjustmentDetails', 'addlDetailsEnabled', 'remarks',
  'scannedLrDataUrl', 'billed', 'invoiceId',
]);

const INVOICE_TYPED_KEYS = new Set([
  'billId', 'invoiceNo', 'invoiceDate', 'dueDate', 'division', 'billedByCode', 'billedAtBranch',
  'poWorkOrderNo', 'creditDays', 'docKind', 'againstInvoiceId', 'againstInvoiceNo', 'finalized',
  'narrationText', 'roundOffAmt', 'partyName', 'partyAddress', 'partyGstin', 'partyStateCode',
  'partyStateName', 'partyPan', 'creditDebitReason', 'billingCountry', 'sac', 'reverseCharge',
  'interstate', 'gstPaidBy', 'gstRate', 'cgstAmt', 'sgstAmt', 'igstAmt', 'totalTax',
  'freightCharges', 'insuranceCharge', 'collCharge', 'loadingCharge', 'detentionCharges',
  'unloadingCharges', 'surchargeAmt', 'stCharges', 'fumigationCharge', 'extraCharge',
  'grossBillAmount', 'advanceReceived', 'advanceMode', 'fullPaymentMode', 'tdsRatePct', 'tdsAmount', 'netReceivableAfterTds', 'grandTotal',
  'manualTotalOverride', 'paidAmount', 'status', 'remarks', 'billFootnote', 'additionalNotes',
  'copyCount', 'consignmentRows', 'annexureLorries', 'selectedBankId', 'branchOfficeId',
]);

const LORRY_HIRE_TYPED_KEYS = new Set([
  'cnNo', 'linkedCnNos', 'cnDate', 'division', 'truckNo', 'ownerName', 'ownerMode', 'additionalOwners',
  'ownerTdsPct', 'brokerName', 'brokerMode', 'additionalBrokers', 'brokerTdsPct', 'fromCity',
  'fromPinCode', 'fromCountry', 'toCity', 'toPinCode', 'toCountry', 'weightMt', 'ratePerUnit',
  'rateMode', 'bookedPkgs', 'deliveredPkgs', 'shortageDamagePkgs', 'hasMultiVehicle',
  'extraVehicles', 'multiVehicleRows', 'driverName', 'driverMode', 'driverTdsPct', 'driverMobile',
  'driverDlNo', 'driverDlExpiry', 'driverAadhaarNo', 'hasMultiDriver', 'extraDrivers', 'hasTaxInvoice',
  'taxInvNo', 'taxInvDate', 'valueOfGoods', 'extraTaxInvoices', 'hasMultiEwayBill', 'ewayBillNo',
  'ewayBillDate', 'ewayBillValidUpto', 'ewbExtensions', 'extraEwayBills', 'hasMultiKanta',
  'kantaSlipNo', 'kantaLoadedWt', 'kantaUnloadedWt', 'kantaShortageWt', 'kantaSlips',
  'hasMultiAdvance', 'advances', 'hireAmount', 'advancePaid', 'extraAdvanceAmt', 'commissionAmount',
  'loadingCharge', 'unloadingCharge', 'parkingCharge', 'kataCharge', 'detentionCharge', 'haltingCharge',
  'detentionDays', 'detentionFromDate', 'detentionToDate', 'unloadingDate', 'shortageCharge', 'damageCharge',
  'tdsRatePct', 'tdsAmount', 'receiptChallanNo', 'receiptChallanDate', 'balancePayable',
  'balancePaidAmt', 'payInstallments', 'paymentDueAmt', 'advExDate', 'payTdsAmt', 'podReceived',
  'podReceiveDate', 'podImageDataUrl', 'podFileName', 'podScanDataUrl', 'podScanFileName',
  'podRemarks', 'balancePaid', 'balancePaidDate', 'paymentMode', 'paymentRef', 'remarks',
]);

const TRANSACTION_TYPED_KEYS = new Set([
  'txCode', 'txDate', 'txType', 'ledgerAccount', 'partyName', 'amount', 'narration', 'paymentMode',
  'referenceNo', 'upiRefId', 'utrNo', 'chequeNo', 'tdsAmount', 'linkedCnNo', 'linkedInvoiceNo',
  'linkedInvoiceNos',
]);

const PARTY_TYPED_KEYS = new Set([
  'name', 'partyCode', 'partyType', 'roleMode', 'tdsRatePct', 'address', 'city', 'pinCode', 'country',
  'stateCode', 'stateName', 'gstStateCode', 'gstStateName', 'contactPerson', 'gstin', 'pan',
  'aadhaarNo', 'tradeLicenseNo', 'bankName', 'bankAccountNo', 'bankIfsc', 'phone', 'email',
  'preferredChannel', 'firstOwnerName', 'secondOwnerName', 'deedNo', 'deedDate',
  'additionalOwners', 'additionalBrokers', 'openingBalance', 'currentBalance', 'balanceType',
]);

function normalizeConsignmentRecord(
  raw: Record<string, unknown>,
  ownerUid: string,
  branchCode: string,
  staffCode: string
): ConsignmentNote | null {
  const consumed = new Set<string>();
  const cnNo = pickFieldStr(raw, ['cnNo', 'CN_No', 'lrNo', 'biltyNo', 'grNo', 'docNo'], consumed);
  if (!cnNo || cnNo.length < 2) return null;
  const cnDate = normalizeIsoDate(pickFieldStr(raw, ['cnDate', 'lrDate', 'biltyDate', 'date', 'dt'], consumed));
  const consignorName =
    pickFieldStr(raw, ['consignorName', 'billingPartyName', 'Party_Name', 'partyName', 'consignor', 'billingParty', 'cnorName'], consumed) ||
    'Cash / General Customer';
  const consigneeName = pickFieldStr(raw, ['consigneeName', 'consignee', 'cneeName'], consumed) || consignorName;
  const billingPartyName = pickFieldStr(raw, ['billingPartyName', 'Party_Name', 'partyName'], consumed) || consignorName;
  const fromCity = pickFieldStr(raw, ['fromCity', 'origin', 'from'], consumed) || 'KOLKATA';
  const toCity = pickFieldStr(raw, ['toCity', 'destination', 'destName', 'to', 'deliveryOffice'], consumed) || 'DELIVERY';
  const truckNo = pickFieldStr(raw, ['truckNo', 'vehicleNo', 'lorryNo', 'vehNo'], consumed) || '-';
  const totalFreight = roundPaise(pickFieldNum(raw, ['totalFreight', 'freight', 'totFrt', 'frtAmt', 'amount'], consumed));
  const paidAmount = roundPaise(pickFieldNum(raw, ['paidAmount', 'paidAmt', 'advance'], consumed));
  const toPayAmount = roundPaise(
    pickFieldNum(raw, ['toPayAmount', 'toPayAmt', 'toPay'], consumed) || Math.max(0, totalFreight - paidAmount)
  );
  const financialYear = normalizeFyLabel(
    pickFieldStr(raw, ['financialYear', 'fy'], consumed) || resolveFinancialYearFromDate(cnDate)
  );
  const id = String(raw.id || makeSafeDocId(`mig_cn_${cnNo}`)).replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  const extraData = collectExtraData(raw, consumed, CONSIGNMENT_TYPED_KEYS);

  return {
    ...(raw as Partial<ConsignmentNote>),
    id,
    cnNo,
    cnDate,
    financialYear,
    billingPartyName,
    consignorName,
    consigneeName,
    fromCity,
    toCity,
    deliveryOffice: pickFieldStr(raw, ['deliveryOffice'], consumed) || toCity,
    truckNo,
    totalFreight,
    paidAmount,
    toPayAmount,
    billed: Boolean(raw.billed ?? raw.taxInvNo ?? raw.invoiceId),
    branchCode: String(raw.branchCode || branchCode || 'KOL-HQ'),
    createdByStaff: String(raw.createdByStaff || staffCode || 'ADMIN'),
    extra_data: extraData,
    ownerUid: String(raw.ownerUid || ownerUid),
  };
}

function normalizeInvoiceRecord(
  raw: Record<string, unknown>,
  ownerUid: string,
  branchCode: string,
  staffCode: string
): Invoice | null {
  const consumed = new Set<string>();
  const invoiceNo = pickFieldStr(raw, ['invoiceNo', 'Bill_No', 'billNo', 'invNo', 'taxInvNo', 'billId'], consumed);
  if (!invoiceNo) return null;
  const invoiceDate = normalizeIsoDate(pickFieldStr(raw, ['invoiceDate', 'billDate', 'invDate', 'date', 'dt'], consumed));
  const partyName =
    pickFieldStr(raw, ['partyName', 'Party_Name', 'billingParty', 'customerName', 'customer', 'party'], consumed) ||
    'Unknown Customer';
  const freightCharges = roundPaise(pickFieldNum(raw, ['freightCharges', 'freight', 'frtAmt', 'taxable', 'amount'], consumed));
  const detentionCharges = roundPaise(pickFieldNum(raw, ['detentionCharges', 'detention'], consumed));
  const unloadingCharges = roundPaise(pickFieldNum(raw, ['unloadingCharges', 'unloading'], consumed));
  const stCharges = roundPaise(pickFieldNum(raw, ['stCharges', 'sttCharge', 'stt'], consumed));
  const cgstAmt = roundPaise(pickFieldNum(raw, ['cgstAmt', 'cgst'], consumed));
  const sgstAmt = roundPaise(pickFieldNum(raw, ['sgstAmt', 'sgst'], consumed));
  const igstAmt = roundPaise(pickFieldNum(raw, ['igstAmt', 'igst'], consumed));
  const totalTax = roundPaise(pickFieldNum(raw, ['totalTax', 'gstAmt', 'taxAmt'], consumed) || cgstAmt + sgstAmt + igstAmt);
  const grandTotal = roundPaise(
    pickFieldNum(raw, ['grandTotal', 'netAmt', 'billAmt', 'totalAmount', 'total'], consumed) ||
      freightCharges + detentionCharges + unloadingCharges + stCharges + totalTax
  );
  const paidAmount = roundPaise(pickFieldNum(raw, ['paidAmount', 'paidAmt', 'received'], consumed));
  const rawStatus = pickFieldStr(raw, ['status'], consumed);
  const status: Invoice['status'] =
    rawStatus === 'Paid' || rawStatus === 'Partial' || rawStatus === 'Unpaid'
      ? rawStatus
      : paidAmount >= grandTotal && grandTotal > 0
      ? 'Paid'
      : paidAmount > 0
      ? 'Partial'
      : 'Unpaid';

  const rawKind = pickFieldStr(raw, ['docKind', 'noteType', 'type'], consumed);
  const docKind: Invoice['docKind'] = /credit|\bcn\b/i.test(rawKind) || /^cn[-\/]/i.test(invoiceNo)
    ? 'Credit Note'
    : /debit|\bdn\b/i.test(rawKind) || /^dn[-\/]/i.test(invoiceNo)
    ? 'Debit Note'
    : 'Tax Invoice';

  const existingRows = Array.isArray(raw.consignmentRows) ? raw.consignmentRows : [];
  const consignmentRows =
    existingRows.length > 0
      ? existingRows
      : [
          {
            cnNo: pickFieldStr(raw, ['cnNo', 'lrNo', 'biltyNo'], consumed) || '-',
            cnDate: invoiceDate,
            vehicle: pickFieldStr(raw, ['truckNo', 'vehicleNo', 'vehicle'], consumed) || '-',
            from: pickFieldStr(raw, ['fromCity', 'from'], consumed) || 'KOLKATA',
            to: pickFieldStr(raw, ['toCity', 'to', 'route'], consumed) || 'DELIVERY',
            weight: pickFieldNum(raw, ['weight', 'wt'], consumed),
            packages: pickFieldStr(raw, ['packages', 'pkgs'], consumed) || '1',
            rateType: 'Fixed',
            ratePerMt: 0,
            freight: freightCharges || grandTotal,
            description: pickFieldStr(raw, ['particulars', 'description', 'remarks'], consumed) || 'Road Freight Charges',
          },
        ];

  const financialYear = normalizeFyLabel(
    pickFieldStr(raw, ['financialYear', 'fy'], consumed) || resolveFinancialYearFromDate(invoiceDate)
  );
  const id = String(raw.id || makeSafeDocId(`mig_inv_${invoiceNo}`)).replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  const extraData = collectExtraData(raw, consumed, INVOICE_TYPED_KEYS);

  return {
    ...(raw as Partial<Invoice>),
    id,
    invoiceNo,
    invoiceDate,
    dueDate: String(raw.dueDate || invoiceDate),
    financialYear,
    docKind,
    partyName,
    partyAddress: pickFieldStr(raw, ['partyAddress', 'address'], consumed),
    partyGstin: pickFieldStr(raw, ['partyGstin', 'gstin', 'gstNo'], consumed).toUpperCase(),
    freightCharges,
    detentionCharges,
    unloadingCharges,
    stCharges,
    cgstAmt,
    sgstAmt,
    igstAmt,
    totalTax,
    grandTotal,
    paidAmount,
    status,
    consignmentRows,
    branchCode: String(raw.branchCode || branchCode || 'KOL-HQ'),
    createdByStaff: String(raw.createdByStaff || staffCode || 'ADMIN'),
    extra_data: extraData,
    ownerUid: String(raw.ownerUid || ownerUid),
  };
}

function normalizeLorryHireRecord(
  raw: Record<string, unknown>,
  ownerUid: string,
  branchCode: string,
  staffCode: string
): LorryHire | null {
  const consumed = new Set<string>();
  const cnNo = pickFieldStr(raw, ['cnNo', 'CN_No', 'lrNo', 'challanNo', 'chlnNo'], consumed);
  if (!cnNo) return null;
  const cnDate = normalizeIsoDate(pickFieldStr(raw, ['cnDate', 'challanDate', 'chlnDt', 'date', 'dt'], consumed));
  const truckNo = pickFieldStr(raw, ['truckNo', 'vehicleNo', 'lorryNo'], consumed) || '-';
  const hireAmount = roundPaise(pickFieldNum(raw, ['hireAmount', 'lorryHire', 'hireAmt', 'freight', 'amount'], consumed));
  const advancePaid = roundPaise(pickFieldNum(raw, ['advancePaid', 'advAmt', 'advance'], consumed));
  const commissionAmount = roundPaise(pickFieldNum(raw, ['commissionAmount', 'commAmt', 'commission', 'brokerComm', 'comm'], consumed));
  const loadingCharge = roundPaise(pickFieldNum(raw, ['loadingCharge', 'loading'], consumed));
  const unloadingCharge = roundPaise(pickFieldNum(raw, ['unloadingCharge', 'unloading'], consumed));
  const detentionCharge = roundPaise(pickFieldNum(raw, ['detentionCharge', 'detention', 'detAmt'], consumed));
  const haltingCharge = roundPaise(pickFieldNum(raw, ['haltingCharge', 'halting', 'haltAmt', 'haltChg'], consumed));
  const balancePayable = roundPaise(
    pickFieldNum(raw, ['balancePayable', 'balAmt', 'balance'], consumed) ||
      Math.max(0, hireAmount + detentionCharge + haltingCharge - advancePaid - commissionAmount - loadingCharge - unloadingCharge)
  );
  const financialYear = normalizeFyLabel(
    pickFieldStr(raw, ['financialYear', 'fy'], consumed) || resolveFinancialYearFromDate(cnDate)
  );
  const id = String(raw.id || makeSafeDocId(`mig_lh_${cnNo}`)).replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  const extraData = collectExtraData(raw, consumed, LORRY_HIRE_TYPED_KEYS);

  return {
    ...(raw as Partial<LorryHire>),
    id,
    cnNo,
    cnDate,
    financialYear,
    truckNo,
    ownerName: pickFieldStr(raw, ['ownerName', 'owner', 'ownrName'], consumed),
    brokerName: pickFieldStr(raw, ['brokerName', 'broker', 'brkrName'], consumed),
    fromCity: pickFieldStr(raw, ['fromCity', 'from', 'origin'], consumed) || 'KOLKATA',
    toCity: pickFieldStr(raw, ['toCity', 'to', 'destination'], consumed) || 'DELIVERY',
    hireAmount,
    advancePaid,
    commissionAmount,
    loadingCharge,
    unloadingCharge,
    detentionCharge,
    haltingCharge,
    balancePayable,
    podReceived: Boolean(raw.podReceived ?? raw.podReceiveDate),
    balancePaid: Boolean(raw.balancePaid ?? balancePayable <= 0),
    branchCode: String(raw.branchCode || branchCode || 'KOL-HQ'),
    createdByStaff: String(raw.createdByStaff || staffCode || 'ADMIN'),
    extra_data: extraData,
    ownerUid: String(raw.ownerUid || ownerUid),
  };
}

function normalizeTransactionRecord(
  raw: Record<string, unknown>,
  ownerUid: string,
  branchCode: string,
  staffCode: string
): TransactionRecord | null {
  const consumed = new Set<string>();
  const txCode = pickFieldStr(raw, ['txCode', 'voucherNo', 'vouchNo', 'vNo', 'docNo'], consumed) || `VCH-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
  const txDate = normalizeIsoDate(pickFieldStr(raw, ['txDate', 'voucherDate', 'vDate', 'date', 'dt'], consumed));
  const partyName = pickFieldStr(raw, ['partyName', 'Party_Name', 'ledgerName', 'accountName', 'party'], consumed);
  const amount = roundPaise(Math.abs(pickFieldNum(raw, ['amount', 'amt', 'netAmt', 'total'], consumed)));
  if (!partyName && amount <= 0) return null;

  const rawType = pickFieldStr(raw, ['txType', 'voucherType', 'vType', 'type', 'drcr'], consumed);
  const txType: TransactionRecord['txType'] =
    rawType === 'Income' || /receipt|income|credit|\bcr\b/i.test(rawType) ? 'Income' : 'Expense';
  const ledgerAccount =
    pickFieldStr(raw, ['ledgerAccount', 'ledger', 'account', 'head'], consumed) ||
    (txType === 'Income' ? 'Party Ledger Receipt (Cr)' : 'Direct / Operating Expense');
  const financialYear = normalizeFyLabel(
    pickFieldStr(raw, ['financialYear', 'fy'], consumed) || resolveFinancialYearFromDate(txDate)
  );
  const id = String(raw.id || makeSafeDocId(`mig_tx_${txCode}`)).replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  const extraData = collectExtraData(raw, consumed, TRANSACTION_TYPED_KEYS);

  return {
    ...(raw as Partial<TransactionRecord>),
    id,
    txCode,
    txDate,
    financialYear,
    txType,
    ledgerAccount,
    partyName: partyName || ledgerAccount,
    amount,
    paymentMode: pickFieldStr(raw, ['paymentMode', 'mode', 'payMode'], consumed) || 'Cash',
    narration: pickFieldStr(raw, ['narration', 'remarks', 'note', 'particulars'], consumed),
    branchCode: String(raw.branchCode || branchCode || 'KOL-HQ'),
    createdByStaff: String(raw.createdByStaff || staffCode || 'ADMIN'),
    extra_data: extraData,
    ownerUid: String(raw.ownerUid || ownerUid),
  };
}

function normalizePartyRecord(raw: Record<string, unknown>, ownerUid: string): Party | null {
  const consumed = new Set<string>();
  const name = pickFieldStr(raw, ['name', 'Party_Name', 'partyName', 'ownerName', 'brokerName', 'hName'], consumed);
  if (!name) return null;
  const rawType = pickFieldStr(raw, ['partyType', 'type', 'role'], consumed);
  const validTypes = new Set(['Customer', 'Consignor', 'Consignee', 'TruckOwner', 'Broker', 'Vendor']);
  const partyType = (validTypes.has(rawType)
    ? rawType
    : /owner/i.test(rawType)
    ? 'TruckOwner'
    : /broker/i.test(rawType)
    ? 'Broker'
    : 'Customer') as Party['partyType'];

  const openingBalance = roundPaise(Math.abs(pickFieldNum(raw, ['openingBalance', 'opBal'], consumed)));
  const currentBalance = roundPaise(
    Math.abs(pickFieldNum(raw, ['currentBalance', 'clBal', 'balance'], consumed) || openingBalance)
  );
  const dcRaw = pickFieldStr(raw, ['balanceType', 'opDc', 'drcr'], consumed).toUpperCase();
  const balanceType: 'Dr' | 'Cr' = dcRaw === 'CR' ? 'Cr' : dcRaw === 'DR' ? 'Dr' : partyType === 'TruckOwner' || partyType === 'Broker' ? 'Cr' : 'Dr';
  const id = String(raw.id || makeSafeDocId(`mig_pty_${name}`)).replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  const extraData = collectExtraData(raw, consumed, PARTY_TYPED_KEYS);

  return {
    ...(raw as Partial<Party>),
    id,
    name,
    partyType,
    address: pickFieldStr(raw, ['address', 'addr'], consumed),
    gstin: pickFieldStr(raw, ['gstin', 'gstNo', 'gst'], consumed).toUpperCase(),
    pan: pickFieldStr(raw, ['pan', 'panNo', 'itpan'], consumed).toUpperCase(),
    phone: pickFieldStr(raw, ['phone', 'mobile', 'mob', 'tel'], consumed),
    openingBalance,
    currentBalance,
    balanceType,
    extra_data: extraData,
    ownerUid: String(raw.ownerUid || ownerUid),
  };
}

function normalizeQuotationRecord(
  raw: Record<string, unknown>,
  ownerUid: string,
  branchCode: string,
  staffCode: string
): Quotation | null {
  const quotationNo = pickFieldStr(raw, ['quotationNo', 'qtnNo', 'quoteNo', 'docNo']);
  if (!quotationNo) return null;
  const quotationDate = normalizeIsoDate(pickFieldStr(raw, ['quotationDate', 'qtnDate', 'date']));
  const partyName = pickFieldStr(raw, ['partyName', 'Party_Name', 'party', 'customerName']) || 'Prospective Party';
  const financialYear = normalizeFyLabel(
    pickFieldStr(raw, ['financialYear', 'fy']) || resolveFinancialYearFromDate(quotationDate)
  );
  const id = String(raw.id || makeSafeDocId(`mig_qtn_${quotationNo}`)).replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  return {
    ...(raw as Partial<Quotation>),
    id,
    quotationNo,
    quotationDate,
    financialYear,
    partyName,
    vehicleType: pickFieldStr(raw, ['vehicleType', 'vehType']) || 'Trailer / 32FT MXL',
    freight: roundPaise(pickFieldNum(raw, ['freight', 'freightRate', 'amount'])),
    destination: pickFieldStr(raw, ['destination', 'toCity', 'to']) || 'All India',
    branchCode: String(raw.branchCode || branchCode || 'KOL-HQ'),
    createdByStaff: String(raw.createdByStaff || staffCode || 'ADMIN'),
    ownerUid: String(raw.ownerUid || ownerUid),
  };
}

function normalizeDeclarationRecord(
  raw: Record<string, unknown>,
  ownerUid: string,
  branchCode: string,
  staffCode: string
): Declaration194C | null {
  const partyName = pickFieldStr(raw, ['partyName', 'Party_Name', 'ownerName', 'name']);
  if (!partyName) return null;
  const declarationDate = normalizeIsoDate(pickFieldStr(raw, ['declarationDate', 'date']));
  const financialYear = normalizeFyLabel(
    pickFieldStr(raw, ['financialYear', 'fy']) || resolveFinancialYearFromDate(declarationDate)
  );
  const id = String(raw.id || makeSafeDocId(`mig_dec_${partyName}`)).replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  return {
    ...(raw as Partial<Declaration194C>),
    id,
    partyName,
    financialYear,
    declarationDate,
    place: pickFieldStr(raw, ['place', 'city']) || 'KOLKATA',
    branchCode: String(raw.branchCode || branchCode || 'KOL-HQ'),
    createdByStaff: String(raw.createdByStaff || staffCode || 'ADMIN'),
    ownerUid: String(raw.ownerUid || ownerUid),
  };
}

function mergeByIdPreferNewest<T extends { id: string }>(
  targetMap: Map<string, T>,
  incoming: T | null
): boolean {
  if (!incoming || !incoming.id) return false;
  const existing = targetMap.get(incoming.id);
  if (!existing) {
    targetMap.set(incoming.id, incoming);
    return true;
  }
  const prevTs = extractTs(existing as unknown as Record<string, unknown>);
  const nextTs = extractTs(incoming as unknown as Record<string, unknown>);
  if (nextTs > prevTs) {
    targetMap.set(incoming.id, { ...existing, ...incoming });
    return true;
  }
  // Fill any missing fields on existing record without overwriting newer data
  let enriched = false;
  const merged = { ...(existing as Record<string, unknown>) };
  for (const [k, v] of Object.entries(incoming as unknown as Record<string, unknown>)) {
    if ((merged[k] === undefined || merged[k] === null || merged[k] === '') && v !== undefined && v !== null && v !== '') {
      merged[k] = v;
      enriched = true;
    }
  }
  if (enriched) {
    targetMap.set(incoming.id, merged as T);
  }
  return false;
}

const LEGACY_COLLECTION_ALIASES: Array<[string, string[]]> = [
  ['consignments', ['consignments', 'bilty', 'bilties', 'biltyRecords', 'cnRecords', 'lrRecords', 'drc_consignments', 'BILTY.DBF', 'CNBOOK.DBF']],
  ['invoices', ['invoices', 'bills', 'taxInvoices', 'billRecords', 'cnDnNotes', 'drc_invoices', 'BILL.DBF', 'CN_DN.DBF']],
  ['lorry_hires', ['lorry_hires', 'lorryHires', 'challans', 'challanRecords', 'drc_lorry_hires', 'CHALLAN.DBF']],
  ['transactions', ['transactions', 'vouchers', 'ledgerVouchers', 'daybook', 'drc_transactions', 'VOUCHER.DBF']],
  ['parties', ['parties', 'customers', 'owners', 'brokers', 'lorryOwners', 'drc_parties', 'PARTY.DBF', 'OWNER.DBF', 'BROKER.DBF']],
  ['vehicles', ['vehicles', 'lorries', 'trucks', 'drc_vehicles', 'VEHICLE.DBF', 'LORRY.DBF']],
  ['drivers', ['drivers', 'driverMasters', 'drc_drivers', 'DRIVER.DBF']],
  ['quotations', ['quotations', 'quotes', 'rateQuotations', 'drc_quotations']],
  ['declarations', ['declarations', 'declarations194C', 'drc_194c_declarations']],
];

function collectLocalStorageLegacyRecords(): Record<string, Array<Record<string, unknown>>> {
  const found: Record<string, Array<Record<string, unknown>>> = {};
  if (typeof localStorage === 'undefined') return found;

  const pushRows = (col: string, rawList: unknown) => {
    if (!Array.isArray(rawList)) return;
    const arr = found[col] || [];
    for (const item of rawList) {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        arr.push(item as Record<string, unknown>);
      }
    }
    found[col] = arr;
  };

  // Scan drc_erp_offline_cache_v1 & standalone keys
  try {
    const cacheRaw = localStorage.getItem('drc_erp_offline_cache_v1');
    if (cacheRaw) {
      const parsed = JSON.parse(cacheRaw) as Record<string, unknown>;
      if (parsed && typeof parsed === 'object') {
        for (const [targetCol, aliases] of LEGACY_COLLECTION_ALIASES) {
          for (const alias of aliases) {
            if (Array.isArray(parsed[alias])) {
              pushRows(targetCol, parsed[alias]);
            }
          }
        }
      }
    }
  } catch {
    // Ignore malformed cache JSON
  }

  for (let i = 0; i < localStorage.length; i += 1) {
    const key = localStorage.key(i);
    if (!key) continue;
    // Skip unsaved multi-tab scratchpad & counter/auth keys
    if (
      key.startsWith('drc_local_counter_') ||
      key.startsWith('drc_bilty_unsaved') ||
      key === 'drc_erp_offline_sync_queue_v1' ||
      key === 'drc_erp_offline_cache_v1' ||
      key.includes('session') ||
      key.includes('creds')
    ) {
      continue;
    }
    const lowerKey = key.toLowerCase();
    for (const [targetCol, aliases] of LEGACY_COLLECTION_ALIASES) {
      if (aliases.some((a) => lowerKey === a.toLowerCase() || lowerKey === `drc_${a.toLowerCase()}`)) {
        try {
          const raw = localStorage.getItem(key);
          if (!raw) continue;
          const parsed = JSON.parse(raw);
          pushRows(targetCol, parsed);
        } catch {
          // Ignore non-JSON value
        }
      }
    }
  }

  return found;
}

export async function runLegacyDataRepairAndMigration(params: {
  ownerUid: string;
  branchCode?: string;
  staffCode?: string;
  activeFy?: string;
}): Promise<LegacyMigrationResult> {
  const ownerUid = params.ownerUid || 'drc_master_workspace';
  const branchCode = params.branchCode || 'KOL-HQ';
  const staffCode = params.staffCode || 'ADMIN';
  const fallbackFy = normalizeFyLabel(params.activeFy || getDynamicFinancialYear());

  const buckets: Record<string, Array<Record<string, unknown>>> = {
    parties: [],
    vehicles: [],
    drivers: [],
    consignments: [],
    lorry_hires: [],
    invoices: [],
    quotations: [],
    transactions: [],
    declarations: [],
  };

  const pushToBucket = (rawCol: string, rows: unknown) => {
    let targetCol = rawCol;
    for (const [canonical, aliases] of LEGACY_COLLECTION_ALIASES) {
      if (aliases.some((a) => a.toLowerCase() === rawCol.toLowerCase())) {
        targetCol = canonical;
        break;
      }
    }
    if (!buckets[targetCol]) return;
    if (Array.isArray(rows)) {
      for (const r of rows) {
        if (r && typeof r === 'object' && !Array.isArray(r)) {
          buckets[targetCol].push(r as Record<string, unknown>);
        }
      }
    } else if (rows && typeof rows === 'object' && !Array.isArray(rows)) {
      buckets[targetCol].push(rows as Record<string, unknown>);
    }
  };

  // 1. Existing live snapshot + IndexedDB + Express Server (if active)
  for (const col of Object.keys(buckets)) {
    pushToBucket(col, getCollectionSnapshot(col));
  }

  const idbAll = await loadAllCollectionsFromIdb().catch(() => ({} as Record<string, unknown[]>));
  for (const [col, items] of Object.entries(idbAll)) {
    pushToBucket(col, items);
  }

  let serverReachable = false;
  try {
    const res = await fetch('/api/erp/state', {
      cache: 'no-store',
      credentials: 'same-origin',
      headers: getErpAuthHeaders(),
    });
    const ct = res.headers.get('content-type') || '';
    if (res.ok && ct.includes('application/json')) {
      serverReachable = true;
      const json = (await res.json()) as { state?: Record<string, unknown> };
      if (json.state) {
        for (const [col, items] of Object.entries(json.state)) {
          if (Array.isArray(items)) pushToBucket(col, items);
        }
      }
    }
  } catch {
    serverReachable = false;
  }

  // 2. Scan legacy localStorage keys
  const lsFound = collectLocalStorageLegacyRecords();
  for (const [col, rows] of Object.entries(lsFound)) {
    pushToBucket(col, rows);
  }

  // 3. Rescue ALL pending offline queue items (e.g. "Syncing (31)") BEFORE touching queue
  const offlineQueue = readOfflineSyncQueue();
  let rescuedQueueCount = 0;
  for (const op of offlineQueue) {
    if (op.opType === 'upsert' && op.payload) {
      pushToBucket(op.collectionName, { ...op.payload, id: op.docId || op.payload.id });
      rescuedQueueCount += 1;
    } else if (op.opType === 'bulk-upsert' && Array.isArray(op.items)) {
      pushToBucket(op.collectionName, op.items);
      rescuedQueueCount += op.items.length;
    }
  }

  // 4. Rescue pending Apps Script queue & recent IndexedDB journal entries
  const appsScriptQueue = await readAppsScriptQueueItems().catch(() => []);
  for (const qItem of appsScriptQueue) {
    if (qItem.action === 'full-snapshot' && qItem.payload && typeof qItem.payload === 'object') {
      for (const [col, val] of Object.entries(qItem.payload as Record<string, unknown>)) {
        if (Array.isArray(val)) pushToBucket(col, val);
      }
    } else if (qItem.payload) {
      pushToBucket(qItem.collectionName, qItem.payload);
    }
  }

  const journalEntries = (await readIndestructibleJournalEntries().catch(() => [])).slice(-500);
  for (const jEntry of journalEntries) {
    if (jEntry.collectionName !== 'settings' && jEntry.payload) {
      pushToBucket(jEntry.collectionName, jEntry.payload);
    }
  }

  // 5. Supplement missing records from Raw DBF Archive if stored in IndexedDB
  const rawDbfTables = await loadRawDbfArchiveFromIdb().catch(() => []);
  if (rawDbfTables.length > 0 && buckets.consignments.length === 0 && buckets.invoices.length === 0) {
    for (const tbl of rawDbfTables) {
      const leaf = tbl.fileName.split(/[\/\\]/).pop()?.toLowerCase() || '';
      if (/^(cnmast|courtran|bilty|lr)/.test(leaf)) pushToBucket('consignments', tbl.rows);
      else if (/^(bilmast|marbill|billmast|invoice|bill)/.test(leaf)) pushToBucket('invoices', tbl.rows);
      else if (/^(challan|chln|lorryhire)/.test(leaf)) pushToBucket('lorry_hires', tbl.rows);
    }
  }

  // 6. Normalize & Deduplicate every FoxPro relational table
  const partyMap = new Map<string, Party>();
  for (const row of buckets.parties) {
    mergeByIdPreferNewest(partyMap, normalizePartyRecord(row, ownerUid));
  }

  const vehicleRawList: Vehicle[] = [];
  const seenVehIds = new Set<string>();
  for (const row of buckets.vehicles) {
    const truckNo = pickFieldStr(row, ['truckNo', 'vehicleNo', 'lorryNo', 'vhlNo', 'regNo']).toUpperCase();
    if (!truckNo) continue;
    const id = String(row.id || makeSafeDocId(`mig_vhl_${truckNo}`)).replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
    if (seenVehIds.has(id)) continue;
    seenVehIds.add(id);
    vehicleRawList.push({
      ...(row as Partial<Vehicle>),
      id,
      truckNo,
      ownerName: pickFieldStr(row, ['ownerName', 'owner']) || 'Market / Fleet Owner',
      ownerUid: String(row.ownerUid || ownerUid),
    });
  }

  const driverRawList: Driver[] = [];
  const seenDrvIds = new Set<string>();
  for (const row of buckets.drivers) {
    const name = pickFieldStr(row, ['name', 'driverName', 'drvrName']);
    if (!name) continue;
    const id = String(row.id || makeSafeDocId(`mig_drv_${name}`)).replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
    if (seenDrvIds.has(id)) continue;
    seenDrvIds.add(id);
    driverRawList.push({
      ...(row as Partial<Driver>),
      id,
      name,
      dlNo: pickFieldStr(row, ['dlNo', 'licenseNo', 'licNo']),
      dlExpiry: pickFieldStr(row, ['dlExpiry', 'expiry']),
      ownerUid: String(row.ownerUid || ownerUid),
    });
  }

  const cnMap = new Map<string, ConsignmentNote>();
  for (const row of buckets.consignments) {
    mergeByIdPreferNewest(cnMap, normalizeConsignmentRecord(row, ownerUid, branchCode, staffCode));
  }

  const lhMap = new Map<string, LorryHire>();
  for (const row of buckets.lorry_hires) {
    mergeByIdPreferNewest(lhMap, normalizeLorryHireRecord(row, ownerUid, branchCode, staffCode));
  }

  const invMap = new Map<string, Invoice>();
  for (const row of buckets.invoices) {
    mergeByIdPreferNewest(invMap, normalizeInvoiceRecord(row, ownerUid, branchCode, staffCode));
  }

  const qtnMap = new Map<string, Quotation>();
  for (const row of buckets.quotations) {
    mergeByIdPreferNewest(qtnMap, normalizeQuotationRecord(row, ownerUid, branchCode, staffCode));
  }

  const txMap = new Map<string, TransactionRecord>();
  for (const row of buckets.transactions) {
    mergeByIdPreferNewest(txMap, normalizeTransactionRecord(row, ownerUid, branchCode, staffCode));
  }

  const decMap = new Map<string, Declaration194C>();
  for (const row of buckets.declarations) {
    mergeByIdPreferNewest(decMap, normalizeDeclarationRecord(row, ownerUid, branchCode, staffCode));
  }

  const consignments = Array.from(cnMap.values());
  const invoices = Array.from(invMap.values());
  const lorryHires = Array.from(lhMap.values());
  const transactions = Array.from(txMap.values());
  const quotations = Array.from(qtnMap.values());
  const declarations = Array.from(decMap.values());

  const cleanDrivers = cleanAndDeduplicateDrivers({
    drivers: driverRawList,
    parties: Array.from(partyMap.values()),
    invoices,
    consignments,
    lorryHires,
  }).cleanDrivers;
  const cleanVehicles = cleanAndDeduplicateVehicles(vehicleRawList).cleanVehicles;

  // 7. Recalculate Party Closing Balances using Ledger formula (zero destructive overrides on OB)
  const settingsDocs = getCollectionSnapshot<CompanySettings>('settings');
  const existingCompany = settingsDocs.find((s) => s.id === 'company');
  const fyOpenings = existingCompany?.fyOpeningBalances?.[fallbackFy] || {};
  const invoiceNoSet = new Set(invoices.map((i) => i.invoiceNo));
  const balanceMap = new Map<string, { dr: number; cr: number }>();

  for (const p of partyMap.values()) {
    const cf = fyOpenings[p.name] || fyOpenings[p.id];
    const ob = cf ? Number(cf.amount || 0) : Number(p.openingBalance || 0);
    const bType = cf ? cf.balanceType : p.balanceType || 'Dr';
    balanceMap.set(normalizePartyMatchKey(p.name), {
      dr: bType === 'Dr' ? ob : 0,
      cr: bType === 'Cr' ? ob : 0,
    });
  }
  for (const inv of invoices) {
    const key = normalizePartyMatchKey(inv.partyName);
    const cur = balanceMap.get(key) || { dr: 0, cr: 0 };
    cur.dr += Number(inv.grandTotal || 0);
    cur.cr += Number(inv.paidAmount || 0);
    balanceMap.set(key, cur);
  }
  for (const lh of lorryHires) {
    const ownerKey = normalizePartyMatchKey(lh.ownerName);
    if (!ownerKey) continue;
    const cur = balanceMap.get(ownerKey) || { dr: 0, cr: 0 };
    cur.cr += Number(lh.hireAmount || 0);
    cur.dr += Number(lh.advancePaid || 0) + (lh.balancePaid ? Number(lh.balancePayable || 0) : 0);
    balanceMap.set(ownerKey, cur);
  }
  for (const tx of transactions) {
    const isLinkedInvReceipt =
      tx.txType === 'Income' && Boolean(tx.linkedInvoiceNo && invoiceNoSet.has(tx.linkedInvoiceNo));
    const isAutoLorryBalanceTx =
      tx.txType === 'Expense' &&
      tx.ledgerAccount === 'Lorry Hire Payable A/c' &&
      (Boolean(tx.linkedCnNo) || /^LH-/i.test(tx.txCode || ''));
    if (isLinkedInvReceipt || isAutoLorryBalanceTx) continue;
    const key = normalizePartyMatchKey(tx.partyName);
    const cur = balanceMap.get(key) || { dr: 0, cr: 0 };
    if (tx.txType === 'Income') cur.cr += Number(tx.amount || 0);
    else cur.dr += Number(tx.amount || 0);
    balanceMap.set(key, cur);
  }

  let balancesUpdated = 0;
  const finalParties: Party[] = [];
  for (const p of partyMap.values()) {
    const entry = balanceMap.get(normalizePartyMatchKey(p.name));
    if (entry) {
      const net = roundPaise(Math.abs(entry.dr - entry.cr));
      const side: 'Dr' | 'Cr' = entry.dr >= entry.cr ? 'Dr' : 'Cr';
      if (Math.abs(net - Number(p.currentBalance || 0)) > 0.01 || side !== p.balanceType) {
        balancesUpdated += 1;
        finalParties.push({ ...p, currentBalance: net, balanceType: side });
        continue;
      }
    }
    finalParties.push(p);
  }

  // 8. Discover all FYs across migrated records & merge into settings.availableFys
  const discoveredFys = new Set<string>(existingCompany?.availableFys || []);
  for (const rec of [...consignments, ...invoices, ...lorryHires, ...transactions, ...quotations, ...declarations]) {
    if (rec.financialYear) discoveredFys.add(normalizeFyLabel(rec.financialYear));
  }
  const resolvedFys = getAvailableFinancialYears(Array.from(discoveredFys));

  // 9. Persist normalized tables into store / IndexedDB / Firestore mirror
  const upsertOps: Array<[string, Array<Record<string, unknown>>]> = [
    ['parties', finalParties as unknown as Array<Record<string, unknown>>],
    ['vehicles', cleanVehicles as unknown as Array<Record<string, unknown>>],
    ['drivers', cleanDrivers as unknown as Array<Record<string, unknown>>],
    ['consignments', consignments as unknown as Array<Record<string, unknown>>],
    ['lorry_hires', lorryHires as unknown as Array<Record<string, unknown>>],
    ['invoices', invoices as unknown as Array<Record<string, unknown>>],
    ['quotations', quotations as unknown as Array<Record<string, unknown>>],
    ['transactions', transactions as unknown as Array<Record<string, unknown>>],
    ['declarations', declarations as unknown as Array<Record<string, unknown>>],
  ];

  let migratedCount = 0;
  const countsByCollection: Record<string, number> = {};
  for (const [col, rows] of upsertOps) {
    countsByCollection[col] = rows.length;
    migratedCount += rows.length;
    if (rows.length > 0) {
      await bulkUpsertDocuments(col, rows);
    }
  }

  if (existingCompany) {
    const mergedFys = Array.from(
      new Set([...(existingCompany.availableFys || []), ...resolvedFys].map((f) => normalizeFyLabel(f)))
    ).sort();
    await saveSettingsDocument(
      'company',
      {
        ...existingCompany,
        availableFys: mergedFys,
        ownerUid,
      },
      true
    );
  }

  // 10. Re-index serial counters per FY so next CN/Bill/Quotation continues cleanly (e.g. 272, 179, 620)
  let countersUpdated = 0;
  if (typeof localStorage !== 'undefined') {
    const maxByTypeFy = {
      cn: new Map<string, number>(),
      invoice: new Map<string, number>(),
      quotation: new Map<string, number>(),
      tx: new Map<string, number>(),
    };
    const bumpMax = (map: Map<string, number>, fy: string | undefined, serial: number) => {
      if (serial <= 0) return;
      const cleanFy = normalizeFyLabel(fy || fallbackFy);
      map.set(cleanFy, Math.max(map.get(cleanFy) || 0, serial));
    };

    for (const c of consignments) {
      bumpMax(maxByTypeFy.cn, c.financialYear, extractTrailingSerialNumber(c.cnNo));
    }
    for (const inv of invoices) {
      bumpMax(maxByTypeFy.invoice, inv.financialYear, extractTrailingSerialNumber(inv.invoiceNo));
    }
    for (const qtn of quotations) {
      bumpMax(maxByTypeFy.quotation, qtn.financialYear, extractTrailingSerialNumber(qtn.quotationNo));
    }
    for (const tx of transactions) {
      bumpMax(maxByTypeFy.tx, tx.financialYear, extractTrailingSerialNumber(tx.txCode));
    }

    const offsets: Record<'cn' | 'invoice' | 'quotation' | 'tx', number> = {
      cn: 146,
      invoice: 104,
      quotation: 18,
      tx: 5,
    };

    for (const type of ['cn', 'invoice', 'quotation', 'tx'] as const) {
      for (const [fy, maxNum] of maxByTypeFy[type].entries()) {
        const key = `drc_local_counter_${type}_${fy}`;
        const neededSeq = Math.max(0, maxNum - offsets[type]);
        const currentSeq = Number(localStorage.getItem(key) || '0') || 0;
        if (neededSeq > currentSeq) {
          localStorage.setItem(key, String(neededSeq));
          countersUpdated += 1;
        }
      }
    }
  }

  // 11. Flush or safely resolve rescued offline queue (clears stuck "Syncing (31)" with zero data loss)
  await flushOfflineSyncQueue().catch(() => ({ flushed: 0, remaining: 0 }));
  await flushAppsScriptSyncQueue().catch(() => 0);
  if (rescuedQueueCount > 0 || !serverReachable) {
    // Every pending payload was already merged and written to local state/IndexedDB/Firestore above
    clearOfflineSyncQueue();
    await clearAppsScriptQueueItems().catch(() => 0);
    markCloudSyncedNow();
  }

  const summaryText = `Repaired ${migratedCount} total records (${consignments.length} CN/Bilty, ${invoices.length} Bills/CN-DN, ${lorryHires.length} Challans, ${finalParties.length} Masters, ${quotations.length} Quotations, ${declarations.length} 194C), rescued ${rescuedQueueCount} pending queue items, updated ${countersUpdated} FY counters & ${balancesUpdated} party ledgers.`;

  return {
    migratedCount,
    rescuedQueueCount,
    countersUpdated,
    balancesUpdated,
    resolvedFys,
    countsByCollection,
    summaryText,
  };
}
