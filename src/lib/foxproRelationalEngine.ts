import {
  ConsignmentNote,
  EwbExtensionLog,
  ExtraEwayBill,
  ExtraInsuranceItem,
  ExtraTaxInvoice,
  KantaSlipRow,
  LorryAdvanceRow,
  MultiDriverRow,
  MultiGoodsItem,
  MultiRoleEntityRow,
  MultiVehicleDetailRow,
  MultiWeightRow,
} from '../types/erp';
import { loadIdbObject, saveIdbObject } from './indexedDbStore';

/**
 * Original FoxPro Relational .DBF Architecture Registry
 * Strictly locks each record type to its designated table and primary/foreign key
 * so zero data mixes across Bilty, Challan, Bill, Voucher, CN/DN, and Master sheets.
 */
export const FOXPRO_DBF_TABLES = {
  BILTY: {
    dbfName: 'BILTY.DBF',
    collection: 'consignments',
    primaryKey: 'cnNo',
    feedsOnly: ['Pending Challan', 'Pending Bill', 'Daily/Master Trip', 'CN Expenses'],
  },
  CHALLAN: {
    dbfName: 'CHALLAN.DBF',
    collection: 'lorry_hires',
    primaryKey: 'cnNo',
    feedsOnly: ['Owner Ledger', 'Broker Ledger', 'Driver Ledger', 'Vehicle Ledger', 'Lorry P/L'],
  },
  BILL: {
    dbfName: 'BILL.DBF',
    collection: 'invoices',
    primaryKey: 'invoiceNo',
    feedsOnly: ['Party Ledger', 'Bill Register', 'GST Vault', 'CN/DN Reference'],
  },
  CN_DN: {
    dbfName: 'CN_DN.DBF',
    collection: 'invoices',
    primaryKey: 'invoiceNo',
    feedsOnly: ['Party Ledger', 'Daybook', 'Trial Balance', 'Balance Sheet', 'GST Credit/Debit'],
  },
  VOUCHER: {
    dbfName: 'VOUCHER.DBF',
    collection: 'transactions',
    primaryKey: 'txCode',
    feedsOnly: ['Party Ledger', 'Cash/Bank Daybook', 'Trial Balance', 'Balance Sheet'],
  },
  OWNER: {
    dbfName: 'OWNER.DBF',
    collection: 'parties:TruckOwner',
    primaryKey: 'name',
    feedsOnly: ['Owner Details Sheet', 'Owner Tally Ledger', '194C Exemptions'],
  },
  DRIVER: {
    dbfName: 'DRIVER.DBF',
    collection: 'drivers',
    primaryKey: 'dlNo',
    feedsOnly: ['Drivers Details Sheet', 'Driver Tally Ledger'],
  },
  BROKER: {
    dbfName: 'BROKER.DBF',
    collection: 'parties:Broker',
    primaryKey: 'name',
    feedsOnly: ['Brokers Details Sheet', 'Broker Tally Ledger'],
  },
  VEHICLE: {
    dbfName: 'VEHICLE.DBF',
    collection: 'vehicles',
    primaryKey: 'truckNo',
    feedsOnly: ['Vehicle Details Sheet', 'Vehicle Tally Ledger', 'Compliance Expiry'],
  },
  PARTY: {
    dbfName: 'PARTY.DBF',
    collection: 'parties:Customer',
    primaryKey: 'name',
    feedsOnly: ['Party Master Sheet', 'Party Tally Ledger', 'Tax Invoice'],
  },
} as const;

export const MAX_UNSAVED_CN_TABS = 100;
export const BILTY_UNSAVED_TABS_IDB_KEY = 'drc_bilty_unsaved_tabs_v1';

export interface BiltyDraftTabSnapshot {
  cnNo: string;
  cnDate: string;
  division: 'FTL' | 'LOGISTICS';
  billedAtBranch: string;
  deliveryOffice: string;
  deliveryType: string;
  freightMode: string;
  originGstStateCode: string;
  destGstStateCode: string;
  stockTransfer: boolean;
  billingPartyName: string;
  creditDaysOption: string;
  customCreditDays: string;
  consignorName: string;
  consignorAddress: string;
  consignorPinCode: string;
  consignorCountry: string;
  consignorGstin: string;
  consigneeName: string;
  consigneeAddress: string;
  consigneePinCode: string;
  consigneeCountry: string;
  consigneeGstin: string;
  packages: string;
  packageMode: string;
  particulars: string;
  multiGoodsItems: MultiGoodsItem[];
  hasMultiWeight: boolean;
  multiWeights: MultiWeightRow[];
  rateMode: string;
  ratePerUnit: string;
  nettWeight: string;
  grossWeight: string;
  chargedWeight: string;
  loadingCharge: string;
  unloadingCharge: string;
  returnLorryCharge: string;
  sttCharge: string;
  otherCharge: string;
  totalFreight: string;
  paidAmount: string;
  toPayAmount: string;
  hasVehicleNo: boolean;
  hasTaxInvoice: boolean;
  hasMultiTaxInv: boolean;
  hasMultiEwayBill: boolean;
  hasMultiVehicle: boolean;
  taxInvNo: string;
  taxInvDate: string;
  ewayBillNo: string;
  ewayBillDate: string;
  ewayBillValidUpto: string;
  ewbExtensions: EwbExtensionLog[];
  extraTaxInvoices: ExtraTaxInvoice[];
  extraEwayBills: ExtraEwayBill[];
  extraVehicles: string[];
  multiVehicleRows: MultiVehicleDetailRow[];
  valueOfGoods: string;
  truckNo: string;
  fromState: string;
  fromDistrict: string;
  fromCity: string;
  fromPinCode: string;
  fromCountry: string;
  toState: string;
  toDistrict: string;
  toCity: string;
  toPinCode: string;
  toCountry: string;
  ewayPlace: string;
  ewayPinCode: string;
  engineNo: string;
  chassisNo: string;
  ownerName: string;
  ownerMode?: 'S' | 'M';
  additionalOwners?: MultiRoleEntityRow[];
  brokerName: string;
  brokerMode?: 'S' | 'M';
  additionalBrokers?: MultiRoleEntityRow[];
  driverName: string;
  driverMode?: 'S' | 'M';
  driverDlNo: string;
  driverDlExpiry: string;
  driverMobile: string;
  driverAadhaarNo: string;
  hasMultiDriver: boolean;
  extraDrivers: MultiDriverRow[];
  hasMultiKanta: boolean;
  kantaSlipNo: string;
  kantaLoadedWt: string;
  kantaUnloadedWt: string;
  kantaSlips: KantaSlipRow[];
  cnHireGross: string;
  hasMultiAdvance: boolean;
  hireAdvances: LorryAdvanceRow[];
  deliveryModeCode: 'P' | 'G' | 'D';
  gstPaidByCode: 'R' | 'E' | 'T';
  gstPaidBy: string;
  riskTakenBy: 'O' | 'C' | 'I';
  billToPartyFlag: boolean;
  insurancePolicyNo: string;
  insurancePolicyDate: string;
  insuranceAmount: string;
  hasMultiInsurance: boolean;
  extraInsurances: ExtraInsuranceItem[];
  insuranceStatus: string;
  remarks: string;
  scannedLrDataUrl: string;
}

export interface BiltyUnsavedTab {
  tabId: string;
  tabLabel: string;
  cnNoPreview: string;
  partyPreview: string;
  truckPreview: string;
  createdAt: number;
  updatedAt: number;
  snapshot: Partial<BiltyDraftTabSnapshot>;
}

/**
 * Loads up to 100 unsaved CN draft tabs from strictly isolated IndexedDB temp memory.
 * NEVER touches main BILTY.DBF (`consignments`) or Firestore collections.
 */
export async function loadIsolatedBiltyDraftTabs(): Promise<BiltyUnsavedTab[]> {
  try {
    const raw = await loadIdbObject<BiltyUnsavedTab[]>(BILTY_UNSAVED_TABS_IDB_KEY);
    if (!Array.isArray(raw)) return [];
    return raw.slice(0, MAX_UNSAVED_CN_TABS);
  } catch {
    return [];
  }
}

/**
 * Persists up to 100 unsaved CN tabs strictly in isolated local temp memory (`drc_bilty_unsaved_tabs_v1`).
 */
export async function saveIsolatedBiltyDraftTabs(tabs: BiltyUnsavedTab[]): Promise<void> {
  try {
    const capped = (tabs || []).slice(0, MAX_UNSAVED_CN_TABS);
    await saveIdbObject(BILTY_UNSAVED_TABS_IDB_KEY, capped);
  } catch {
    // Graceful no-op if IDB unavailable
  }
}

/**
 * Formats Credit Note (`/CR/`) or Debit Note (`/DR/`) numbers consistently per FoxPro `CN_DN.DBF`.
 */
export function formatFoxProCreditDebitNo(
  seqNum: number,
  docKind: 'Credit Note' | 'Debit Note',
  fyShort: string
): string {
  const tag = docKind === 'Credit Note' ? 'CR' : 'DR';
  const padded = String(Math.max(1, seqNum)).padStart(3, '0');
  const cleanFy = fyShort.replace(/^FY\s+/i, '').trim() || '26-27';
  return `DRC/${tag}/${padded}/${cleanFy}`;
}

/**
 * Returns a deduplicated list of all Bilty/CN numbers linked to a LorryHire Challan
 * (supports both primary `cnNo` and multi-Bilty `linkedCnNos`).
 */
export function getChallanLinkedCnList(lh: {
  cnNo?: string;
  linkedCnNos?: string[];
}): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const candidates = [lh.cnNo, ...(Array.isArray(lh.linkedCnNos) ? lh.linkedCnNos : [])];
  for (const raw of candidates) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    const key = trimmed.toUpperCase().replace(/\s+/g, '');
    if (!seen.has(key)) {
      seen.add(key);
      out.push(trimmed);
    }
  }
  return out;
}

/**
 * Validates that a CHALLAN.DBF (`lorryHires`) or BILL.DBF (`invoices`) record links cleanly to a BILTY.DBF `cnNo`.
 */
export function hasValidCnForeignKey(cnNo: string, consignments: ConsignmentNote[]): boolean {
  const key = String(cnNo || '').trim().toUpperCase().replace(/\s+/g, '');
  if (!key) return false;
  return consignments.some(
    (c) => String(c.cnNo || '').trim().toUpperCase().replace(/\s+/g, '') === key
  );
}
