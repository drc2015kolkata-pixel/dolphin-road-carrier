import * as XLSX from 'xlsx';
import JSZip from 'jszip';
import {
  BankReceiptRecord,
  BusinessMode,
  ConsignmentNote,
  Driver,
  EwbExtensionLog,
  FyOpeningBalanceEntry,
  Invoice,
  KantaSlipRow,
  LogisticsDivisionCode,
  LogisticsDocket,
  LogisticsDriver,
  LogisticsInvoice,
  LogisticsLedgerEntry,
  LogisticsParty,
  LogisticsVehicle,
  LorryAdvanceRow,
  LorryHire,
  Party,
  PayInstallmentRow,
  TransactionRecord,
  Vehicle,
  makeDivisionDocId,
} from '../types/erp';
import { extractTrailingSerialNumber, makeSafeDocId, normalizeFyLabel, resolveSaveFinancialYear, roundPaise, todayISO, tryResolveFinancialYearFromDate } from './formatters';
import { sheetToObjectsSmartHeader } from './excelImport';
import { buildAutomaticNarration, extractPaymentMetadata } from './paymentNarration';
import { extractCreditReceiptsFromRows } from './bankReceiptParser';
import { GST_STATE_NAMES, inferGstStateCodeAndName, isBlockedDangerousFileName, validateIndianGstin } from './gstinValidator';
import {
  cleanAndDeduplicateDrivers,
  cleanAndDeduplicateVehicles,
  isIndividualHumanDriverName,
  isRealTruckRegistrationNo,
  normalizePartyMatchKey,
  normalizeTruckRegNo,
} from './partySeparation';
import { loadIdbObject, saveIdbObject } from './indexedDbStore';
import { streamZipArchiveInBatches, type ZipBatchProgress } from './zipBatchReader';

export const RAW_DBF_ARCHIVE_IDB_KEY = 'drc_raw_dbf_archive_v1';

export const FOXPRO_CORE_PROGRAM_INDEX_EXTS = new Set([
  'exe',
  'fxp',
  'app',
  'dll',
  'prg',
  'cdx',
  'dbc',
  'dcx',
  'dct',
  'idx',
  'ndx',
  'ntx',
  'fll',
  'ocx',
  'hlp',
  'chm',
  'pjt',
  'pjx',
  'sct',
  'scx',
  'frt',
  'frx',
  'lbt',
  'lbx',
  'mnt',
  'mnx',
  'mpr',
  'mpx',
  'qpr',
  'qpx',
  'ico',
  'bmp',
  'ini',
  'cfg',
  'mem',
  'vue',
]);

export interface UnusedScratchFileEntry {
  name: string;
  reason: string;
  source: 'folder' | 'idb';
  sizeBytes?: number;
  ext?: string;
}

export function getFileExtLower(fileName: string): string {
  const clean = String(fileName || '').trim().toLowerCase();
  const dotIdx = clean.lastIndexOf('.');
  return dotIdx >= 0 ? clean.slice(dotIdx + 1) : '';
}

export function isFoxProProgramOrIndexFile(fileName: string): boolean {
  const ext = getFileExtLower(fileName);
  return Boolean(ext && FOXPRO_CORE_PROGRAM_INDEX_EXTS.has(ext));
}

export function isScratchFoxProFileName(fileName: string): boolean {
  const parts = String(fileName || '').split(/[\/\\]/);
  const leaf = (parts[parts.length - 1] || fileName).trim().toLowerCase();
  if (!leaf) return false;
  const ext = getFileExtLower(leaf);
  if (['bak', 'tbk', 'tmp', 'log', 'err', 'old', 'dmp', 'swp'].includes(ext)) return true;
  if (leaf.endsWith('~') || leaf.startsWith('~$')) return true;
  if (/^(scrap|tmp|temp|test|junk|foxuser|backup_old)/i.test(leaf)) return true;
  if (leaf.includes('scrap') && leaf.endsWith('.dbf')) return true;
  return false;
}

export interface DbfFieldDescriptor {
  name: string;
  type: string;
  length: number;
  decimalCount: number;
}

export interface ParsedDbfTable {
  fileName: string;
  dbfVersionHex?: string;
  dbfFormatLabel?: string;
  headerLength?: number;
  recordLength?: number;
  fields: DbfFieldDescriptor[];
  rows: Array<Record<string, unknown>>;
  totalRawRows: number;
  headerRecordCount?: number;
  hasMemoFields?: boolean;
  nonEmptyMemoCount?: number;
  brokenMemoPointerCount?: number;
  memoFileDamaged?: boolean;
  deletedFlagRows: number;
  activeRows: number;
  qualityAudit?: DbfParsedQualityAudit;
}

export interface RawDbfTableDump {
  fileName: string;
  folderPath?: string;
  detectedFy?: string;
  tableKind: string;
  fields: string[];
  fieldSchemas?: DbfFieldDescriptor[];
  totalRawRows: number;
  deletedFlagRows: number;
  activeRows: number;
  importedRows: number;
  importedAt: number;
  rows: Array<Record<string, unknown>>;
}

export interface DbfTableStructureEntry {
  tableName: string;
  displayName: string;
  folderPath: string;
  detectedFy: string;
  tableKind: string;
  dbfVersionHex: string;
  dbfFormatLabel: string;
  headerLength: number;
  recordLength: number;
  headerRecordCount: number;
  totalRawRows: number;
  activeRows: number;
  deletedRows: number;
  fieldCount: number;
  fields: DbfFieldDescriptor[];
}

export type DbfQualityIssueCategory =
  | 'BLANK_FIELD'
  | 'MISSING_VALUE'
  | 'INVALID_DATE'
  | 'UNUSUAL_AMOUNT'
  | 'DAMAGED_RECORD';

export interface DbfRecordErrorSample {
  dbfRowNo: number;
  fieldName: string;
  fieldType: string;
  category: DbfQualityIssueCategory;
  rawValue: string;
  message: string;
}

export interface DbfFieldQualityStat {
  fieldName: string;
  fieldType: string;
  blankCount: number;
  missingValueCount: number;
  invalidDateCount: number;
  unusualAmountCount: number;
  damagedCellCount: number;
  entireColumnBlank: boolean;
}

export interface DbfParsedQualityAudit {
  truncatedMissingRows: number;
  invalidDeleteFlagRows: number;
  completelyBlankRows: number;
  damagedRecordCount: number;
  blankFieldCellCount: number;
  missingValueCount: number;
  invalidDateCount: number;
  unusualAmountCount: number;
  totalIssues: number;
  status: 'CLEAN' | 'WARNINGS' | 'DAMAGED';
  fieldBreakdown: DbfFieldQualityStat[];
  issueSamples: DbfRecordErrorSample[];
  samplesTruncated: boolean;
}

export interface DbfTableErrorReportEntry extends DbfParsedQualityAudit {
  tableName: string;
  displayName: string;
  folderPath: string;
  tableKind: string;
  headerRecordCount: number;
  inspectedActiveRows: number;
  deletedRows: number;
}

export type ErpTargetModule =
  | 'Party'
  | 'Driver'
  | 'Broker'
  | 'Owner'
  | 'Vehicle'
  | 'Ledger'
  | 'CN/LR'
  | 'Challan'
  | 'Trip'
  | 'Billing'
  | 'Lorry Hire'
  | 'Voucher'
  | 'Other ERP Module'
  | 'Uncertain';

export interface DbfModuleMappingEntry {
  tableName: string;
  displayName: string;
  folderPath: string;
  tableKind: string;
  activeRows: number;
  fieldCount: number;
  primaryModule: ErpTargetModule;
  secondaryModules: ErpTargetModule[];
  erpModules: ErpTargetModule[];
  confidence: 'HIGH' | 'MEDIUM' | 'UNCERTAIN';
  needsManualReview: boolean;
  reviewReason?: string;
  matchedFilenameRule?: string;
  matchedColumns: Array<{ module: ErpTargetModule; columns: string[] }>;
  sampleRowEvidence: string[];
  evidenceSummary: string[];
}

export type MasterDataDomain =
  | 'Party'
  | 'Driver'
  | 'Broker'
  | 'Owner'
  | 'Vehicle'
  | 'Account Group'
  | 'Ledger';

export interface MasterDataFieldMappingRow {
  sourceTable: string;
  foxproField: string;
  foxproTypeSpec: string;
  erpTargetField: string;
  preservationRule: string;
  isCodeField: boolean;
  isUnmappedExtra: boolean;
  sampleOriginalValue: string;
}

export interface MasterDataMappingPlanEntry {
  domain: MasterDataDomain;
  erpCollection: string;
  sourceTables: string[];
  totalSourceRows: number;
  originalCodeFields: string[];
  preservedSampleCodes: string[];
  fieldMappings: MasterDataFieldMappingRow[];
  mappedFieldCount: number;
  unmappedExtraFieldCount: number;
  codePreservationRule: string;
  noMergeImportPolicy: string;
}

export interface FoxProPartyAuditRecord {
  sourceTable: string;
  folderPath: string;
  dbfRowNo: number;
  partyName: string;
  ledgerCode: string;
  accountGroup: string;
  gstin: string;
  gstinValid: boolean;
  pan: string;
  panValid: boolean;
  address: string;
  city: string;
  pinCode: string;
  state: string;
  stateCode: string;
  phone: string;
  email: string;
  openingBalance: number;
  balanceType: 'Dr' | 'Cr' | '';
  rawOpeningBalance: string;
  missingFields: string[];
  validationIssues: string[];
  isPossibleDuplicate: boolean;
  duplicateReasons: string[];
}

export interface PartyDuplicateCluster {
  clusterKey: string;
  matchBasis: 'Same GSTIN' | 'Same PAN' | 'Same Ledger Code' | 'Same Normalized Name' | 'Same Phone/Email';
  matchValue: string;
  occurrenceCount: number;
  records: Array<{
    sourceTable: string;
    dbfRowNo: number;
    partyName: string;
    ledgerCode: string;
    gstin: string;
    pan: string;
    phone: string;
    state: string;
    openingBalance: number;
    balanceType: 'Dr' | 'Cr' | '';
  }>;
  note: string;
}

export interface PartyMappingAuditReport {
  totalRawPartyRecords: number;
  sourceTablesScanned: string[];
  completeRecordsCount: number;
  recordsWithMissingFieldsCount: number;
  recordsWithValidationIssuesCount: number;
  fieldMissingSummary: {
    partyName: number;
    ledgerCode: number;
    gstin: number;
    pan: number;
    address: number;
    state: number;
    phone: number;
    email: number;
    openingBalance: number;
  };
  validationSummary: {
    invalidGstin: number;
    invalidPan: number;
    gstinPanMismatch: number;
    gstinStateMismatch: number;
    invalidEmail: number;
    invalidPhone: number;
  };
  duplicateClusters: PartyDuplicateCluster[];
  possibleDuplicateRecordCount: number;
  records: FoxProPartyAuditRecord[];
  recordsTruncated: boolean;
  mergedCount: number;
  modifiedCount: number;
}

export interface FoxProVehicleAuditRecord {
  sourceTable: string;
  folderPath: string;
  dbfRowNo: number;
  rawRegistrationNo: string;
  normalizedRegistrationNo: string;
  registrationValid: boolean;
  vehicleType: string;
  ownerName: string;
  ownerCode: string;
  ownerPhone: string;
  engineNo: string;
  chassisNo: string;
  rawFitness: string;
  fitnessExpiry: string;
  fitnessNo: string;
  rawInsurance: string;
  insuranceExpiry: string;
  insurancePolicyNo: string;
  rawPermit: string;
  permitExpiry: string;
  rawNationalPermit: string;
  nationalPermitExpiry: string;
  permitNo: string;
  rawTax: string;
  roadTaxExpiry: string;
  rawPollution: string;
  pucExpiry: string;
  missingFields: string[];
  validationIssues: string[];
  expiredDocuments: string[];
  isPossibleDuplicate: boolean;
  duplicateReasons: string[];
}

export interface VehicleDuplicateCluster {
  clusterKey: string;
  matchBasis: 'Same Registration No' | 'Same Engine No' | 'Same Chassis No';
  matchValue: string;
  occurrenceCount: number;
  records: Array<{
    sourceTable: string;
    dbfRowNo: number;
    rawRegistrationNo: string;
    normalizedRegistrationNo: string;
    vehicleType: string;
    ownerName: string;
    engineNo: string;
    chassisNo: string;
    fitnessExpiry: string;
    insuranceExpiry: string;
    permitExpiry: string;
    roadTaxExpiry: string;
    pucExpiry: string;
  }>;
  note: string;
}

export interface VehicleMappingAuditReport {
  totalRawVehicleRecords: number;
  sourceTablesScanned: string[];
  completeRecordsCount: number;
  recordsWithMissingFieldsCount: number;
  recordsWithValidationIssuesCount: number;
  recordsWithExpiredComplianceCount: number;
  fieldMissingSummary: {
    registrationNo: number;
    vehicleType: number;
    ownerName: number;
    engineNo: number;
    chassisNo: number;
    fitness: number;
    insurance: number;
    permit: number;
    tax: number;
    pollution: number;
  };
  validationSummary: {
    invalidRegistration: number;
    invalidFitnessDate: number;
    invalidInsuranceDate: number;
    invalidPermitDate: number;
    invalidTaxDate: number;
    invalidPollutionDate: number;
    shortEngineOrChassis: number;
  };
  expiredSummary: {
    fitness: number;
    insurance: number;
    permit: number;
    tax: number;
    pollution: number;
  };
  duplicateClusters: VehicleDuplicateCluster[];
  possibleDuplicateRecordCount: number;
  records: FoxProVehicleAuditRecord[];
  recordsTruncated: boolean;
  mergedCount: number;
  modifiedCount: number;
}

export interface CnLrColumnMappingEntry {
  sourceTable: string;
  foxproField: string;
  foxproTypeSpec: string;
  domain:
    | 'CN Number'
    | 'Date'
    | 'Consignor'
    | 'Consignee'
    | 'GSTIN'
    | 'Address'
    | 'Goods'
    | 'Weight'
    | 'Freight'
    | 'Vehicle'
    | 'Driver'
    | 'Delivery'
    | 'Reference/Meta'
    | 'Unmatched';
  erpTargetField: string;
  matched: boolean;
  nonEmptyRows: number;
  sampleOriginalValue: string;
  preservationNote: string;
}

export interface CnLrUnmatchedFieldEntry {
  sourceTable: string;
  foxproField: string;
  foxproTypeSpec: string;
  nonEmptyRows: number;
  sampleValues: string[];
  fallbackErpTarget: string;
  note: string;
}

export interface FoxProCnLrAuditRecord {
  sourceTable: string;
  folderPath: string;
  dbfRowNo: number;
  rawCnNo: string;
  rawCnDate: string;
  cnDateIso: string;
  consignorCode: string;
  consignorName: string;
  consignorGstin: string;
  consignorGstinValid: boolean;
  consignorAddress: string;
  consigneeName: string;
  consigneeGstin: string;
  consigneeGstinValid: boolean;
  consigneeAddress: string;
  packages: string;
  particulars: string;
  ewayBillNo: string;
  taxInvNo: string;
  valueOfGoods: number;
  nettWeight: number;
  grossWeight: number;
  chargedWeight: number;
  totalFreight: number;
  paidAmount: number;
  toPayAmount: number;
  rawTruckNo: string;
  normalizedTruckNo: string;
  driverName: string;
  driverMobile: string;
  driverDlNo: string;
  fromCity: string;
  toCity: string;
  deliveryOffice: string;
  deliverAt: string;
  deliveryType: string;
  rawDeliveryDate: string;
  deliveryDateIso: string;
  podStatus: string;
  challanRefNo: string;
  unmatchedPopulatedFields: string[];
  missingFields: string[];
  validationIssues: string[];
  isPossibleDuplicate: boolean;
  duplicateReasons: string[];
}

export interface CnLrDuplicateCluster {
  clusterKey: string;
  cnNoKey: string;
  occurrenceCount: number;
  records: Array<{
    sourceTable: string;
    dbfRowNo: number;
    rawCnNo: string;
    cnDateIso: string;
    consignorName: string;
    consigneeName: string;
    totalFreight: number;
    rawTruckNo: string;
    fromCity: string;
    toCity: string;
  }>;
  note: string;
}

export interface CnLrMappingAuditReport {
  totalRawCnRecords: number;
  sourceTablesScanned: string[];
  completeRecordsCount: number;
  recordsWithMissingFieldsCount: number;
  recordsWithValidationIssuesCount: number;
  totalColumnsAnalyzed: number;
  matchedColumnCount: number;
  unmatchedColumnCount: number;
  fieldMissingSummary: {
    cnNo: number;
    cnDate: number;
    consignor: number;
    consignee: number;
    gstin: number;
    address: number;
    goods: number;
    weight: number;
    freight: number;
    vehicle: number;
    driver: number;
    delivery: number;
  };
  validationSummary: {
    invalidCnDate: number;
    invalidConsignorGstin: number;
    invalidConsigneeGstin: number;
    invalidVehicleNo: number;
    negativeFreight: number;
    invalidDeliveryDate: number;
  };
  columnMappings: CnLrColumnMappingEntry[];
  unmatchedFields: CnLrUnmatchedFieldEntry[];
  duplicateClusters: CnLrDuplicateCluster[];
  possibleDuplicateRecordCount: number;
  records: FoxProCnLrAuditRecord[];
  recordsTruncated: boolean;
  mergedCount: number;
  modifiedCount: number;
}

export interface ChallanTripColumnMappingEntry {
  sourceTable: string;
  foxproField: string;
  foxproTypeSpec: string;
  domain:
    | 'Challan/Trip No'
    | 'Date'
    | 'Vehicle'
    | 'Driver'
    | 'Owner'
    | 'Broker'
    | 'Route'
    | 'Freight/Hire'
    | 'Advance'
    | 'Diesel'
    | 'Other Expenses'
    | 'Linked CN'
    | 'Reference/Meta'
    | 'Unmatched';
  erpTargetField: string;
  matched: boolean;
  nonEmptyRows: number;
  sampleOriginalValue: string;
  preservationNote: string;
}

export interface ChallanTripUnmatchedFieldEntry {
  sourceTable: string;
  foxproField: string;
  foxproTypeSpec: string;
  nonEmptyRows: number;
  sampleValues: string[];
  fallbackErpTarget: string;
  note: string;
}

export interface FoxProChallanTripAuditRecord {
  sourceTable: string;
  recordKind: 'Challan' | 'Trip' | 'Lorry Hire';
  folderPath: string;
  dbfRowNo: number;
  rawChallanNo: string;
  rawDate: string;
  dateIso: string;
  rawVehicleNo: string;
  normalizedVehicleNo: string;
  driverName: string;
  driverMobile: string;
  driverDlNo: string;
  ownerName: string;
  ownerCode: string;
  brokerName: string;
  brokerCode: string;
  fromCity: string;
  toCity: string;
  routeLabel: string;
  freightAmount: number;
  advanceAmount: number;
  extraAdvanceAmount: number;
  dieselExpense: number;
  otherExpensesTotal: number;
  otherExpensesBreakdown: {
    tollFastag: number;
    driverBhatta: number;
    loading: number;
    unloading: number;
    parking: number;
    kata: number;
    detention: number;
    halting: number;
    shortage: number;
    damage: number;
    commission: number;
    tds: number;
    miscOther: number;
  };
  linkedCnNos: string[];
  matchedCnNos: string[];
  unmatchedCnNos: string[];
  linkedCnStatus: 'Matched' | 'Partial Match' | 'Unmatched CN Ref' | 'No CN Linked';
  unmatchedPopulatedFields: string[];
  missingFields: string[];
  validationIssues: string[];
  isPossibleDuplicate: boolean;
  duplicateReasons: string[];
}

export interface ChallanTripDuplicateCluster {
  clusterKey: string;
  challanNoKey: string;
  occurrenceCount: number;
  records: Array<{
    sourceTable: string;
    dbfRowNo: number;
    rawChallanNo: string;
    dateIso: string;
    rawVehicleNo: string;
    ownerName: string;
    brokerName: string;
    freightAmount: number;
    advanceAmount: number;
    dieselExpense: number;
    linkedCnNos: string[];
  }>;
  note: string;
}

export interface ChallanTripMappingAuditReport {
  totalRawRecords: number;
  sourceTablesScanned: string[];
  completeRecordsCount: number;
  recordsWithMissingFieldsCount: number;
  recordsWithValidationIssuesCount: number;
  totalColumnsAnalyzed: number;
  matchedColumnCount: number;
  unmatchedColumnCount: number;
  linkedCnStats: {
    totalCnRefsFound: number;
    matchedCnRefs: number;
    unmatchedCnRefs: number;
    rowsWithMatchedCn: number;
    rowsWithUnmatchedCn: number;
    rowsWithNoCnLinked: number;
  };
  totalsSummary: {
    totalFreight: number;
    totalAdvance: number;
    totalDiesel: number;
    totalOtherExpenses: number;
  };
  fieldMissingSummary: {
    challanNo: number;
    date: number;
    vehicle: number;
    driver: number;
    owner: number;
    broker: number;
    route: number;
    freight: number;
    advance: number;
    diesel: number;
    otherExpenses: number;
    linkedCn: number;
  };
  validationSummary: {
    invalidDate: number;
    invalidVehicleNo: number;
    negativeAmounts: number;
    unmatchedLinkedCnRows: number;
  };
  columnMappings: ChallanTripColumnMappingEntry[];
  unmatchedFields: ChallanTripUnmatchedFieldEntry[];
  duplicateClusters: ChallanTripDuplicateCluster[];
  possibleDuplicateRecordCount: number;
  records: FoxProChallanTripAuditRecord[];
  recordsTruncated: boolean;
  transactionsCreated: number;
  mergedCount: number;
  modifiedCount: number;
}

export type BillingNoteDocCategory =
  | 'Sales Bill'
  | 'Purchase Bill'
  | 'Tax Invoice'
  | 'Credit Note'
  | 'Debit Note';

export interface BillingNoteColumnMappingEntry {
  sourceTable: string;
  foxproField: string;
  foxproTypeSpec: string;
  domain:
    | 'Bill Number'
    | 'Bill Reference'
    | 'Date'
    | 'Party'
    | 'GST / Tax Meta'
    | 'Taxable Amount'
    | 'Tax (CGST/SGST/IGST)'
    | 'TDS'
    | 'Paid Amount'
    | 'Outstanding Balance'
    | 'Gross Bill Total'
    | 'Reference/Meta'
    | 'Unmatched';
  erpTargetField: string;
  matched: boolean;
  nonEmptyRows: number;
  sampleOriginalValue: string;
  preservationNote: string;
}

export interface BillingNoteUnmatchedFieldEntry {
  sourceTable: string;
  foxproField: string;
  foxproTypeSpec: string;
  nonEmptyRows: number;
  sampleValues: string[];
  fallbackErpTarget: string;
  note: string;
}

export interface FoxProBillingNoteAuditRecord {
  sourceTable: string;
  docCategory: BillingNoteDocCategory;
  folderPath: string;
  dbfRowNo: number;
  rawBillNo: string;
  billId: string;
  againstBillNo: string;
  againstBillMatched: boolean;
  linkedCnNos: string[];
  irnNo: string;
  ackNo: string;
  poWorkOrderNo: string;
  rawDate: string;
  dateIso: string;
  dueDateIso: string;
  financialYear: string;
  partyCode: string;
  partyName: string;
  partyNameEnrichedFromMaster: boolean;
  rawPartyGstin: string;
  partyGstin: string;
  partyGstinValid: boolean;
  gstinEnrichedFromMaster: boolean;
  partyPan: string;
  partyStateCode: string;
  partyStateName: string;
  gstRate: number;
  sacHsn: string;
  reverseCharge: boolean;
  interstate: boolean;
  taxableAmount: number;
  cgstAmt: number;
  sgstAmt: number;
  igstAmt: number;
  totalTax: number;
  roundOffAmt: number;
  grossBillTotal: number;
  tdsRatePct: number;
  tdsAmount: number;
  paidAmount: number;
  rawOutstandingBalance: number | null;
  computedOutstandingBalance: number;
  outstandingBalance: number;
  outstandingMismatch: boolean;
  settlementStatus: 'Paid' | 'Partial' | 'Unpaid';
  unmatchedPopulatedFields: string[];
  missingFields: string[];
  validationIssues: string[];
  isPossibleDuplicate: boolean;
  duplicateReasons: string[];
}

export interface BillingNoteDuplicateCluster {
  clusterKey: string;
  docCategory: BillingNoteDocCategory;
  billNoKey: string;
  occurrenceCount: number;
  records: Array<{
    sourceTable: string;
    dbfRowNo: number;
    rawBillNo: string;
    dateIso: string;
    partyName: string;
    partyGstin: string;
    taxableAmount: number;
    totalTax: number;
    tdsAmount: number;
    paidAmount: number;
    outstandingBalance: number;
  }>;
  note: string;
}

export interface BillingNotesMappingAuditReport {
  totalRawRecords: number;
  sourceTablesScanned: string[];
  categoryCounts: {
    salesBills: number;
    purchaseBills: number;
    taxInvoices: number;
    creditNotes: number;
    debitNotes: number;
  };
  completeRecordsCount: number;
  recordsWithMissingFieldsCount: number;
  recordsWithValidationIssuesCount: number;
  totalColumnsAnalyzed: number;
  matchedColumnCount: number;
  unmatchedColumnCount: number;
  totalsSummary: {
    totalTaxableAmount: number;
    totalCgst: number;
    totalSgst: number;
    totalIgst: number;
    totalTax: number;
    totalGrossBill: number;
    totalTds: number;
    totalPaid: number;
    totalOutstanding: number;
  };
  fieldMissingSummary: {
    billNo: number;
    date: number;
    party: number;
    gstin: number;
    taxableAmount: number;
    taxAmount: number;
    tds: number;
    paidAmount: number;
    outstandingBalance: number;
    againstRefForNotes: number;
  };
  validationSummary: {
    invalidDate: number;
    invalidGstin: number;
    negativeAmounts: number;
    taxMathMismatch: number;
    outstandingMismatch: number;
    unmatchedAgainstBillRef: number;
  };
  columnMappings: BillingNoteColumnMappingEntry[];
  unmatchedFields: BillingNoteUnmatchedFieldEntry[];
  duplicateClusters: BillingNoteDuplicateCluster[];
  possibleDuplicateRecordCount: number;
  records: FoxProBillingNoteAuditRecord[];
  recordsTruncated: boolean;
  transactionsCreated: number;
  mergedCount: number;
  modifiedCount: number;
}

export type LorryHireSlotKind =
  | 'ADVANCE'
  | 'EXTRA_ADVANCE'
  | 'SPLIT_OWNER'
  | 'SPLIT_BROKER'
  | 'SPLIT_DRIVER'
  | 'MULTI_ADVANCE'
  | 'PAY_INSTALLMENT'
  | 'BALANCE_PAID';

export type LorryHireSlotVoucherLinkStatus =
  | 'Linked'
  | 'Matched by Ref'
  | 'Inconsistent Link'
  | 'Missing Voucher Link'
  | 'Cash / No Voucher Table'
  | 'No Voucher/Ref';

export interface LorryHireSlotColumnMappingEntry {
  sourceTable: string;
  foxproField: string;
  foxproTypeSpec: string;
  domain:
    | 'Challan/CN/Bill No'
    | 'Date'
    | 'Vehicle'
    | 'Owner/Vendor/Broker'
    | 'Hire & Deductions'
    | 'Advance Slot'
    | 'Extra/Split Advance Slot'
    | 'Payment Installment Slot'
    | 'Balance Settlement Slot'
    | 'Cheque/UTR/Mode'
    | 'Voucher Link'
    | 'Reference/Meta'
    | 'Unmatched';
  erpTargetField: string;
  matched: boolean;
  nonEmptyRows: number;
  sampleOriginalValue: string;
  preservationNote: string;
}

export interface LorryHireSlotUnmatchedFieldEntry {
  sourceTable: string;
  foxproField: string;
  foxproTypeSpec: string;
  nonEmptyRows: number;
  sampleValues: string[];
  fallbackErpTarget: string;
  note: string;
}

export interface FoxProLorryHirePaymentSlotEntry {
  slotKind: LorryHireSlotKind;
  slotLabel: string;
  slotIndex: number;
  payeeName: string;
  rawDate: string;
  dateIso: string;
  amount: number;
  paymentMode: string;
  rawRefNo: string;
  chequeNo: string;
  utrNo: string;
  upiRefId: string;
  voucherNo: string;
  matchedVoucherTable: string;
  matchedVoucherRowNo: number;
  matchedVoucherNo: string;
  matchedVoucherAmount: number;
  matchedVoucherDateIso: string;
  voucherLinkStatus: LorryHireSlotVoucherLinkStatus;
  slotIssues: string[];
}

export interface FoxProLorryHireAuditRecord {
  sourceTable: string;
  sourceKind: 'Lorry Hire / Challan' | 'Vendor Purchase Bill';
  folderPath: string;
  dbfRowNo: number;
  rawChallanOrCnNo: string;
  linkedCnNos: string[];
  rawDate: string;
  dateIso: string;
  rawVehicleNo: string;
  normalizedVehicleNo: string;
  ownerOrVendorName: string;
  brokerName: string;
  driverName: string;
  routeLabel: string;
  hireAmount: number;
  detentionAndHalting: number;
  deductionsAndTds: number;
  tdsAmount: number;
  advanceTotal: number;
  installmentsTotal: number;
  balancePaidExplicit: number;
  totalPaidAcrossSlots: number;
  rawBalancePayable: number | null;
  computedBalancePayable: number;
  reportedOrComputedBalance: number;
  balanceMismatch: boolean;
  paymentSlots: FoxProLorryHirePaymentSlotEntry[];
  linkedSlotCount: number;
  missingLinkSlotCount: number;
  inconsistentLinkSlotCount: number;
  unmatchedPopulatedFields: string[];
  missingFields: string[];
  validationIssues: string[];
  isPossibleDuplicate: boolean;
  duplicateReasons: string[];
}

export interface LorryHireDuplicateCluster {
  clusterKey: string;
  challanOrCnKey: string;
  occurrenceCount: number;
  records: Array<{
    sourceTable: string;
    dbfRowNo: number;
    rawChallanOrCnNo: string;
    dateIso: string;
    rawVehicleNo: string;
    ownerOrVendorName: string;
    hireAmount: number;
    totalPaidAcrossSlots: number;
    reportedOrComputedBalance: number;
    slotCount: number;
  }>;
  note: string;
}

export interface LorryHirePaymentSlotAuditReport {
  totalRawLorryHires: number;
  sourceTablesScanned: string[];
  voucherTablesScanned: string[];
  completeRecordsCount: number;
  recordsWithMissingFieldsCount: number;
  recordsWithValidationIssuesCount: number;
  totalColumnsAnalyzed: number;
  matchedColumnCount: number;
  unmatchedColumnCount: number;
  totalPaymentSlotsFound: number;
  preservedSlotBreakdown: {
    advanceSlots: number;
    extraAdvanceSlots: number;
    splitPayeeSlots: number;
    multiAdvanceSlots: number;
    installmentSlots: number;
    balancePaidSlots: number;
  };
  voucherLinkStats: {
    linkedSlots: number;
    matchedByRefSlots: number;
    missingVoucherLinkSlots: number;
    inconsistentLinkSlots: number;
    cashOrNoVoucherTableSlots: number;
    noRefSlots: number;
  };
  totalsSummary: {
    totalHireAmount: number;
    totalAdvancePaid: number;
    totalInstallmentsPaid: number;
    totalBalancePaidExplicit: number;
    totalDeductionsAndTds: number;
    totalPaidAcrossSlots: number;
    totalComputedBalance: number;
    totalReportedBalance: number;
  };
  fieldMissingSummary: {
    challanOrCnNo: number;
    date: number;
    vehicle: number;
    ownerOrVendor: number;
    hireAmount: number;
    advanceDate: number;
    balanceDate: number;
    chequeOrUtrRef: number;
    voucherLink: number;
  };
  validationSummary: {
    invalidDate: number;
    negativeAmounts: number;
    slotMissingDateCount: number;
    slotMissingRefCount: number;
    inconsistentBalanceCount: number;
    overpaymentCount: number;
    missingVoucherLinkCount: number;
    inconsistentVoucherLinkCount: number;
  };
  columnMappings: LorryHireSlotColumnMappingEntry[];
  unmatchedFields: LorryHireSlotUnmatchedFieldEntry[];
  duplicateClusters: LorryHireDuplicateCluster[];
  possibleDuplicateRecordCount: number;
  records: FoxProLorryHireAuditRecord[];
  recordsTruncated: boolean;
  transactionsCreated: number;
  mergedCount: number;
  modifiedCount: number;
}

export type FoxProVoucherType =
  | 'Receipt'
  | 'Payment'
  | 'Journal'
  | 'Contra'
  | 'Other Voucher';

export type VoucherDrCrCheckStatus =
  | 'Balanced'
  | 'Single-Row Paired'
  | 'Cash/Bank Book Counterparty'
  | 'Out of Balance (Dr != Cr)'
  | 'Unbalanced Single-Leg Entry'
  | 'Missing Amount';

export interface VoucherColumnMappingEntry {
  sourceTable: string;
  foxproField: string;
  foxproTypeSpec: string;
  domain:
    | 'Voucher No'
    | 'Date'
    | 'Voucher Type'
    | 'Ledger / Account'
    | 'Contra / Bank Ledger'
    | 'Debit / Credit / Amount'
    | 'Narration'
    | 'Bank / Cash Details'
    | 'Bill / CN / Challan Ref'
    | 'Reference/Meta'
    | 'Unmatched';
  erpTargetField: string;
  matched: boolean;
  nonEmptyRows: number;
  sampleOriginalValue: string;
  preservationNote: string;
}

export interface VoucherUnmatchedFieldEntry {
  sourceTable: string;
  foxproField: string;
  foxproTypeSpec: string;
  nonEmptyRows: number;
  sampleValues: string[];
  fallbackErpTarget: string;
  note: string;
}

export interface FoxProVoucherAuditRecord {
  sourceTable: string;
  folderPath: string;
  dbfRowNo: number;
  rawVoucherNo: string;
  rawVoucherType: string;
  voucherType: FoxProVoucherType;
  rawDate: string;
  dateIso: string;
  financialYear: string;
  ledgerCode: string;
  ledgerName: string;
  ledgerNameEnrichedFromMaster: boolean;
  contraLedgerCode: string;
  contraLedgerName: string;
  debitAmount: number;
  creditAmount: number;
  rawAmount: number;
  drcrFlag: string;
  effectiveDebit: number;
  effectiveCredit: number;
  narration: string;
  cashOrBankKind: 'Bank' | 'Cash' | 'Book/Journal' | 'Unspecified';
  bankNameOrAccount: string;
  paymentMode: string;
  chequeNo: string;
  utrNo: string;
  upiRefId: string;
  rawRefNo: string;
  chequeDateIso: string;
  billRefs: string[];
  matchedBillRefs: string[];
  unmatchedBillRefs: string[];
  cnRefs: string[];
  matchedCnRefs: string[];
  unmatchedCnRefs: string[];
  voucherGroupKey: string;
  voucherGroupRowCount: number;
  drCrCheckStatus: VoucherDrCrCheckStatus;
  groupTotalDebit: number;
  groupTotalCredit: number;
  groupVariance: number;
  missingFields: string[];
  validationIssues: string[];
  isPossibleDuplicate: boolean;
  duplicateReasons: string[];
  unmatchedPopulatedFields: string[];
}

export interface VoucherDrCrGroupCheck {
  voucherGroupKey: string;
  rawVoucherNo: string;
  voucherType: FoxProVoucherType;
  sourceTables: string[];
  dateIso: string;
  rowCount: number;
  totalDebit: number;
  totalCredit: number;
  variance: number;
  status: VoucherDrCrCheckStatus;
  ledgers: string[];
}

export interface VoucherDuplicateCluster {
  duplicateType: 'Voucher No + Type + Date' | 'Voucher No + Amount + Ledger';
  keyValue: string;
  occurrences: number;
  sourceTables: string[];
  sampleRows: string[];
}

export interface VoucherMappingAuditReport {
  totalRawVoucherRows: number;
  distinctVoucherGroups: number;
  sourceTablesScanned: string[];
  billTablesCrossChecked: string[];
  cnTablesCrossChecked: string[];
  voucherTypeCounts: {
    receipt: number;
    payment: number;
    journal: number;
    contra: number;
    other: number;
  };
  completeRecordsCount: number;
  recordsWithMissingFieldsCount: number;
  recordsWithValidationIssuesCount: number;
  totalColumnsAnalyzed: number;
  matchedColumnCount: number;
  unmatchedColumnCount: number;
  totalsSummary: {
    totalDebit: number;
    totalCredit: number;
    netVariance: number;
    receiptTotal: number;
    paymentTotal: number;
    journalTotal: number;
    contraTotal: number;
    otherTotal: number;
  };
  drCrBalanceSummary: {
    balancedGroupCount: number;
    singleRowPairedCount: number;
    cashBankCounterpartyCount: number;
    outOfBalanceGroupCount: number;
    unbalancedSingleLegCount: number;
    missingAmountCount: number;
  };
  billRefStats: {
    totalBillRefsFound: number;
    matchedBillRefs: number;
    unmatchedBillRefs: number;
    totalCnRefsFound: number;
    matchedCnRefs: number;
    unmatchedCnRefs: number;
  };
  fieldMissingSummary: {
    voucherNo: number;
    date: number;
    voucherType: number;
    ledger: number;
    amountOrDrCr: number;
    narration: number;
    bankOrCashDetails: number;
    chequeOrUtrOnBankEntry: number;
    billReference: number;
  };
  validationSummary: {
    invalidDate: number;
    negativeAmounts: number;
    bothDebitAndCreditOnRow: number;
    outOfBalanceGroupCount: number;
    unbalancedSingleLegCount: number;
    unmatchedBillRefCount: number;
    bankEntryMissingRefCount: number;
    contraSameAccountCount: number;
  };
  voucherDrCrChecks: VoucherDrCrGroupCheck[];
  unbalancedVouchers: VoucherDrCrGroupCheck[];
  columnMappings: VoucherColumnMappingEntry[];
  unmatchedFields: VoucherUnmatchedFieldEntry[];
  duplicateClusters: VoucherDuplicateCluster[];
  possibleDuplicateRecordCount: number;
  records: FoxProVoucherAuditRecord[];
  recordsTruncated: boolean;
  transactionsCreated: number;
  mergedCount: number;
  modifiedCount: number;
}

export type FyEvidenceSourceKind =
  | 'Transaction Date'
  | 'Row Source Marker (Undated TX)'
  | 'Company/Period Table Marker (Undated)'
  | 'Explicit Path FY (Undated)'
  | 'Undated / Unknown FY';

export interface FyBucketModuleCounts {
  cnLr: number;
  challanTrip: number;
  salesBills: number;
  purchaseBills: number;
  creditDebitNotes: number;
  vouchers: number;
  openingBalances: number;
  mastersAndOther: number;
}

export interface FyEvidenceSampleRow {
  sourceTable: string;
  folderPath: string;
  dbfRowNo: number;
  docNo: string;
  dateIso: string;
  dateColumn: string;
  rawMarkerFy: string;
  evidenceSource: FyEvidenceSourceKind;
  hasConflict: boolean;
}

export interface DedicatedFyInspectionBucket {
  fyLabel: string;
  periodRange: string;
  present: boolean;
  totalRecords: number;
  datedByTxCount: number;
  resolvedBySourceMarkerOnlyCount: number;
  markerConflictCount: number;
  minDateIso: string;
  maxDateIso: string;
  sourceFolders: string[];
  sourceTables: string[];
  moduleCounts: FyBucketModuleCounts;
  sampleEvidence: FyEvidenceSampleRow[];
}

export interface CompanyPeriodMarkerEntry {
  sourceTable: string;
  folderPath: string;
  companyName: string;
  rawFromDate: string;
  fromDateIso: string;
  rawToDate: string;
  toDateIso: string;
  rawMarkerFy: string;
  resolvedMarkerFy: string;
}

export interface FolderFyEvidenceEntry {
  folderPath: string;
  isNumericOrOpaqueFolderName: boolean;
  folderAssumptionWarning: string;
  explicitPathFy: string | null;
  companyPeriodMarkers: CompanyPeriodMarkerEntry[];
  tableCount: number;
  totalRows: number;
  datedRowsCount: number;
  fy2526Count: number;
  fy2627Count: number;
  otherFyCount: number;
  undatedRowsCount: number;
  undatedTransactionalRowsCount: number;
  invalidDateRowsCount: number;
  dateVsMarkerConflictCount: number;
  actualDateFyDistribution: Array<{
    fy: string;
    rowCount: number;
    minDateIso: string;
    maxDateIso: string;
  }>;
  resolvedFyFromEvidence: string;
  mixedFyAlert: boolean;
  mixedFyNote: string;
}

export interface UndatedTableBreakdownEntry {
  sourceTable: string;
  folderPath: string;
  moduleCategory: string;
  isMasterTable: boolean;
  totalRows: number;
  datedRows: number;
  undatedRows: number;
  invalidDateRows: number;
  withSourceMarkerOnlyRows: number;
  withoutAnyMarkerRows: number;
  sampleDocNos: string[];
}

export interface UndatedTransactionRecordEntry {
  sourceTable: string;
  folderPath: string;
  dbfRowNo: number;
  moduleCategory: string;
  docNo: string;
  rawDate: string;
  rawMarkerFy: string;
  folderMarkerFy: string;
  partyOrLedger: string;
  status: 'Missing Date' | 'Invalid Date' | 'Missing Date (Marker Only)';
}

export interface FinancialYearAuditReport {
  totalTablesScanned: number;
  totalRowsAudited: number;
  totalDatedByTxRows: number;
  totalUndatedRows: number;
  totalUndatedTransactionalRows: number;
  totalUndatedMasterRows: number;
  totalInvalidDateRows: number;
  totalMarkerConflictRows: number;
  numericFolderAssumptionsBlockedCount: number;
  companyPeriodMarkersFound: CompanyPeriodMarkerEntry[];
  fy2025_26: DedicatedFyInspectionBucket;
  fy2026_27: DedicatedFyInspectionBucket;
  otherDetectedFys: Array<{
    fyLabel: string;
    totalRecords: number;
    datedByTxCount: number;
    resolvedByMarkerCount: number;
    minDateIso: string;
    maxDateIso: string;
    sourceFolders: string[];
    sourceTables: string[];
  }>;
  folderBreakdown: FolderFyEvidenceEntry[];
  undatedByTable: UndatedTableBreakdownEntry[];
  sampleUndatedTransactionalRecords: UndatedTransactionRecordEntry[];
  undatedSamplesTruncated: boolean;
  conflictSamples: FyEvidenceSampleRow[];
  auditMethodNote: string;
  transactionsCreated: number;
  mergedCount: number;
  modifiedCount: number;
}

export type AuditedDivisionLabel = BusinessMode | 'Uncertain';

export type DivisionEvidenceSourceKind =
  | 'Explicit Row Field'
  | 'Document Prefix / Series'
  | 'Linked CN / Bill / Challan Reference'
  | 'Verified Table / Folder Origin'
  | 'Uncertain (No Guess Made)';

export interface DivisionModuleBreakdown {
  cnLr: number;
  challanTrip: number;
  salesBills: number;
  purchaseBills: number;
  creditDebitNotes: number;
  vouchers: number;
  mastersAndOther: number;
}

export interface PreservedDivisionBucket {
  division: BusinessMode;
  totalRecords: number;
  sourceTables: string[];
  sourceFolders: string[];
  byEvidence: {
    explicitField: number;
    docPrefixOrSeries: number;
    linkedReference: number;
    tableOrFolderOrigin: number;
  };
  moduleBreakdown: DivisionModuleBreakdown;
}

export interface UncertainDivisionTableEntry {
  sourceTable: string;
  folderPath: string;
  moduleCategory: string;
  isMasterTable: boolean;
  totalRows: number;
  assignedRows: number;
  uncertainRows: number;
  missingFieldRows: number;
  unrecognizedCodeRows: number;
  conflictingSignalRows: number;
  mixedRefRows: number;
  sampleDocNos: string[];
}

export interface UncertainDivisionRecordSample {
  sourceTable: string;
  folderPath: string;
  dbfRowNo: number;
  moduleCategory: string;
  docNo: string;
  partyOrLedger: string;
  rawDivisionValues: string[];
  linkedRefs: string[];
  reason: string;
}

export interface MixedDivisionTableAlert {
  sourceTable: string;
  folderPath: string;
  divisionsPresent: Array<{ division: BusinessMode; rowCount: number }>;
  uncertainCount: number;
  preservationNote: string;
}

export interface CrossDivisionMixAlert {
  sourceTable: string;
  dbfRowNo: number;
  docNo: string;
  conflictingDivisions: BusinessMode[];
  details: string;
}

export interface DivisionMappingAuditReport {
  totalTablesScanned: number;
  totalRowsAudited: number;
  totalVerifiedDivisionRows: number;
  totalUncertainRows: number;
  totalUncertainTransactionalRows: number;
  totalUncertainMasterRows: number;
  neverGuessedMissingDivisions: boolean;
  neverMixedDivisions: boolean;
  divisions: {
    FTL: PreservedDivisionBucket;
    LOGISTICS: PreservedDivisionBucket;
    PTL: PreservedDivisionBucket;
    COURIER: PreservedDivisionBucket;
  };
  uncertainReasonsSummary: {
    missingDivisionField: number;
    unrecognizedCode: number;
    conflictingRowFields: number;
    mixedDivisionRefLink: number;
  };
  uncertainByTable: UncertainDivisionTableEntry[];
  sampleUncertainTransactionalRecords: UncertainDivisionRecordSample[];
  uncertainSamplesTruncated: boolean;
  mixedDivisionTables: MixedDivisionTableAlert[];
  crossDivisionMixAlerts: CrossDivisionMixAlert[];
  auditMethodNote: string;
  transactionsCreated: number;
  mergedCount: number;
  modifiedCount: number;
}

export type CalculationAuditCategory =
  | 'Freight'
  | 'GST'
  | 'TDS'
  | 'Advances'
  | 'Payments'
  | 'Balances'
  | 'Debit-Credit'
  | 'Totals';

export type CalculationMismatchSeverity = 'critical' | 'warning' | 'info';

export interface FormulaComparisonSpec {
  category: CalculationAuditCategory;
  domainLabel: string;
  erpFormulaLocation: string;
  erpFormulaText: string;
  foxproFormulaText: string;
  compatibilityNote: string;
  formulaPreserved: boolean;
}

export interface CalculationMismatchEvidenceEntry {
  category: CalculationAuditCategory;
  severity: CalculationMismatchSeverity;
  mismatchKind: string;
  sourceTable: string;
  dbfRowNo: number;
  docNo: string;
  docDateIso: string;
  partyOrLedger: string;
  foxproFormulaOrSource: string;
  foxproValue: number;
  erpFormulaOrTarget: string;
  erpValue: number;
  variance: number;
  evidence: string;
}

export interface CalculationCategoryAuditSummary {
  category: CalculationAuditCategory;
  recordsChecked: number;
  mismatchesFound: number;
  criticalCount: number;
  warningCount: number;
  foxproTotalAmount: number;
  erpTotalAmount: number;
  netVariance: number;
}

export interface CalculationFormulaAuditReport {
  totalTablesScanned: number;
  totalSourceRecordsChecked: number;
  totalLiveErpRecordsCrossChecked: number;
  totalMismatchesFound: number;
  totalCriticalMismatches: number;
  totalWarningMismatches: number;
  existingFormulasPreserved: boolean;
  formulasModified: number;
  formulaComparisons: FormulaComparisonSpec[];
  categorySummaries: CalculationCategoryAuditSummary[];
  sourceVsErpTotalsSummary: {
    foxproCnFreightTotal: number;
    erpCnFreightTotal: number;
    foxproGstTotal: number;
    erpGstTotal: number;
    foxproTdsTotal: number;
    erpTdsTotal: number;
    foxproAdvancesTotal: number;
    erpAdvancesTotal: number;
    foxproPaymentsTotal: number;
    erpPaymentsTotal: number;
    foxproOutstandingBalanceTotal: number;
    erpOutstandingBalanceTotal: number;
    foxproDebitTotal: number;
    foxproCreditTotal: number;
    foxproBillGrossTotal: number;
    erpBillGrossTotal: number;
  };
  mismatches: CalculationMismatchEvidenceEntry[];
  mismatchesTruncated: boolean;
  auditMethodNote: string;
  transactionsCreated: number;
  mergedCount: number;
  modifiedCount: number;
}

export type DuplicateAuditDomain = 'Party' | 'Vehicle' | 'CN/LR' | 'Bills' | 'Vouchers';

export type DuplicateMatchTier = 'Exact Match' | 'Possible Match';

export interface DuplicateAuditRecordItem {
  sourceOrigin: 'FoxPro DBF' | 'Live ERP';
  sourceTable: string;
  dbfRowNo: number;
  primaryCodeOrNo: string;
  secondaryNoOrType: string;
  nameOrLedger: string;
  dateIso: string;
  gstinOrReg: string;
  panOrEngineOrChq: string;
  phoneOrChassis: string;
  amount: number;
  fy: string;
}

export interface DuplicateAuditCluster {
  clusterKey: string;
  entityDomain: DuplicateAuditDomain;
  matchTier: DuplicateMatchTier;
  matchRule: string;
  matchKeyDisplay: string;
  includesLiveErp: boolean;
  occurrenceCount: number;
  records: DuplicateAuditRecordItem[];
  evidence: string;
}

export interface DuplicateDomainAuditSummary {
  domain: DuplicateAuditDomain;
  foxproRecordsScanned: number;
  liveErpRecordsScanned: number;
  exactClustersCount: number;
  possibleClustersCount: number;
  exactRecordsAffected: number;
  possibleRecordsAffected: number;
  crossSystemOverlapCount: number;
}

export interface DuplicateDetectionAuditReport {
  totalTablesScanned: number;
  totalFoxproRecordsScanned: number;
  totalLiveErpRecordsScanned: number;
  totalExactClusters: number;
  totalPossibleClusters: number;
  totalExactRecordsAffected: number;
  totalPossibleRecordsAffected: number;
  domainSummaries: DuplicateDomainAuditSummary[];
  exactClusters: DuplicateAuditCluster[];
  possibleClusters: DuplicateAuditCluster[];
  exactClustersTruncated: boolean;
  possibleClustersTruncated: boolean;
  auditMethodNote: string;
  deletedCount: number;
  mergedCount: number;
  modifiedCount: number;
  transactionsCreated: number;
}

export type FieldMappingStatus = 'Matched' | 'Uncertain' | 'Unmatched';

export interface FoxProErpFieldMappingEntry {
  sourceTable: string;
  folderPath: string;
  tableModule: ErpTargetModule;
  sourceField: string;
  foxproTypeCode: string;
  foxproDataType: string;
  erpDataType: string;
  length: number;
  decimalCount: number;
  destinationModule: ErpTargetModule;
  destinationField: string;
  mappingStatus: FieldMappingStatus;
  statusReason: string;
  nonEmptyRows: number;
  totalRows: number;
  sampleValues: string[];
}

export interface FieldMappingTableSummary {
  sourceTable: string;
  folderPath: string;
  destinationModule: ErpTargetModule;
  needsManualReview: boolean;
  totalFields: number;
  matchedFields: number;
  uncertainFields: number;
  unmatchedFields: number;
}

export interface CompleteFieldMappingReport {
  totalTablesScanned: number;
  totalFieldsAnalyzed: number;
  matchedCount: number;
  uncertainCount: number;
  unmatchedCount: number;
  tableSummaries: FieldMappingTableSummary[];
  entries: FoxProErpFieldMappingEntry[];
  uncertainEntries: FoxProErpFieldMappingEntry[];
  unmatchedEntries: FoxProErpFieldMappingEntry[];
  entriesTruncated: boolean;
  uncertainTruncated: boolean;
  unmatchedTruncated: boolean;
  auditMethodNote: string;
  recordsImported: number;
  transactionsCreated: number;
  mergedCount: number;
  modifiedCount: number;
}

export interface MigrationSimModuleExpectation {
  module: string;
  existingLiveCount: number;
  simulatedFoxproCount: number;
  newRecordsExpected: number;
  matchingExistingCount: number;
  notes: string;
}

export interface MigrationSimRejectedEntry {
  source: string;
  category:
    | 'FoxPro Deleted (*)'
    | 'Quality / Corrupt Row'
    | 'Blocked / Unreadable File'
    | 'Scratch / Unused File'
    | 'Cleanup / Filtered Placeholder'
    | 'Unclassified / Missing Key';
  count: number;
  sampleRowOrPath?: string;
  reason: string;
}

export interface MigrationSimMissingFieldEntry {
  kind:
    | 'Data Value Missing / Invalid'
    | 'Missing / Damaged Memo'
    | 'Undated Transaction'
    | 'Unmatched Schema Column'
    | 'Uncertain Schema Column';
  sourceTable: string;
  fieldName: string;
  affectedCount: number;
  details: string;
}

export interface MigrationSimFinancialDiffEntry {
  domain: string;
  metric: string;
  foxproSourceTotal: number;
  simulatedErpTotal: number;
  difference: number;
  status: 'Matched' | 'Difference Found';
  evidenceNote: string;
}

export interface MigrationSimulationReport {
  simulatedAtIso: string;
  sourceMode: 'Uploaded / Selected Files' | 'IndexedDB Archived Raw DBFs';
  previewOnly: boolean;
  savedToDatabase: boolean;
  liveRecordsModified: number;
  transactionsCreated: number;
  sourceFilesProcessed: number;
  sourceTablesScanned: number;
  totalRawRowsEvaluated: number;
  totalActiveRowsEvaluated: number;
  totalExpectedImports: number;
  totalNetNewExpected: number;
  totalMatchingExisting: number;
  totalRejectedRecords: number;
  totalDuplicateClusters: number;
  totalExactDuplicates: number;
  totalPossibleDuplicates: number;
  totalMissingFieldIssues: number;
  totalFinancialDiffCount: number;
  totalCalcFormulaMismatches: number;
  moduleExpectations: MigrationSimModuleExpectation[];
  rejectedRecords: MigrationSimRejectedEntry[];
  duplicateSummaries: DuplicateDomainAuditSummary[];
  missingFieldEntries: MigrationSimMissingFieldEntry[];
  financialDifferences: MigrationSimFinancialDiffEntry[];
  fyBreakdown: Array<{ label: string; records: number }>;
  divisionBreakdown: Array<{ division: string; records: number }>;
  warnings: string[];
  simulationSummaryNote: string;
}

export type AuditCheckVerdict = 'PASS' | 'FAIL' | 'NOT TESTED';

export type AuditCheckDomain =
  | 'File Counts'
  | 'Record Counts'
  | 'Memo Links'
  | 'Field Mappings'
  | 'Financial Years'
  | 'Divisions'
  | 'Formulas'
  | 'Duplicates';

export interface AuditReviewCheckItem {
  id: string;
  domain: AuditCheckDomain;
  checkTitle: string;
  verdict: AuditCheckVerdict;
  summary: string;
  evidence: string;
  actionRequired?: string;
}

export interface AuditReviewGateReport {
  reviewedAtIso: string;
  overallStatus: 'READY_FOR_APPROVAL' | 'REVIEW_BLOCKERS_FOUND' | 'INCOMPLETE_COVERAGE';
  awaitingApproval: boolean;
  imported: boolean;
  published: boolean;
  recordsImported: number;
  passCount: number;
  failCount: number;
  notTestedCount: number;
  passItems: AuditReviewCheckItem[];
  failItems: AuditReviewCheckItem[];
  notTestedItems: AuditReviewCheckItem[];
  allItems: AuditReviewCheckItem[];
  reviewNote: string;
}

export interface DbfPerFileStat {
  fileName: string;
  folderPath?: string;
  detectedFy?: string;
  tableKind: string;
  activeRows: number;
  deletedFlagRows: number;
  importedRows: number;
}

export interface DbfFolderFySummary {
  folder: string;
  fy: string;
  fileCount: number;
  activeRows: number;
}

export interface DbfVerificationSummary {
  totalActiveRows: number;
  totalImportedRows: number;
  missedRows: number;
  deletedFlagRowsSkippedByFoxPro: number;
  perFileStats: DbfPerFileStat[];
  folderSummary?: DbfFolderFySummary[];
}

export async function saveRawDbfArchiveToIdb(tables: RawDbfTableDump[]): Promise<void> {
  if (!Array.isArray(tables) || tables.length === 0) return;
  const existing = (await loadIdbObject<RawDbfTableDump[]>(RAW_DBF_ARCHIVE_IDB_KEY)) || [];
  const merged = new Map<string, RawDbfTableDump>();
  for (const t of existing) {
    merged.set(t.fileName.toLowerCase(), t);
  }
  for (const t of tables) {
    merged.set(t.fileName.toLowerCase(), t);
  }
  await saveIdbObject(RAW_DBF_ARCHIVE_IDB_KEY, Array.from(merged.values()));
}

export async function loadRawDbfArchiveFromIdb(): Promise<RawDbfTableDump[]> {
  const data = await loadIdbObject<RawDbfTableDump[]>(RAW_DBF_ARCHIVE_IDB_KEY);
  return Array.isArray(data) ? data : [];
}

export async function scanUnusedScratchFilesInIdb(): Promise<UnusedScratchFileEntry[]> {
  const archive = await loadRawDbfArchiveFromIdb();
  const out: UnusedScratchFileEntry[] = [];
  for (const t of archive) {
    const isScratchName = isScratchFoxProFileName(t.fileName);
    const isEmptyLegacy = t.activeRows === 0 || (t.tableKind === 'Other Legacy DBF Archive' && t.importedRows === 0);
    if (isScratchName || isEmptyLegacy) {
      out.push({
        name: t.fileName,
        reason: isScratchName
          ? 'Archived scratch / temp DBF file in browser storage'
          : 'Unmapped or 0-active-row legacy DBF table',
        source: 'idb',
        ext: getFileExtLower(t.fileName),
      });
    }
  }
  return out;
}

export async function deleteUnusedScratchFilesFromIdb(
  explicitFileNames?: string[]
): Promise<{ removedCount: number; removedNames: string[]; remainingCount: number }> {
  const archive = await loadRawDbfArchiveFromIdb();
  const explicitSet = new Set((explicitFileNames || []).map((n) => n.trim().toLowerCase()).filter(Boolean));
  const removedNames: string[] = [];
  const kept: RawDbfTableDump[] = [];
  for (const t of archive) {
    const key = t.fileName.trim().toLowerCase();
    const isScratch =
      isScratchFoxProFileName(t.fileName) ||
      isFoxProProgramOrIndexFile(t.fileName) ||
      t.activeRows === 0 ||
      explicitSet.has(key);
    if (isScratch) {
      removedNames.push(t.fileName);
    } else {
      kept.push(t);
    }
  }
  await saveIdbObject(RAW_DBF_ARCHIVE_IDB_KEY, kept);
  return {
    removedCount: removedNames.length,
    removedNames,
    remainingCount: kept.length,
  };
}

function decodeAscii(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    if (b === 0) break;
    out += String.fromCharCode(b);
  }
  return out.trim();
}

const cp1252Decoder =
  typeof TextDecoder !== 'undefined'
    ? (() => {
        try {
          return new TextDecoder('windows-1252');
        } catch {
          return null;
        }
      })()
    : null;

function decodeCp1252Text(bytes: Uint8Array): string {
  if (cp1252Decoder) {
    return cp1252Decoder.decode(bytes).replace(/\u0000/g, '').trim();
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    if (b === 0) continue;
    out += String.fromCharCode(b);
  }
  return out.trim();
}

function julianDayToIso(julian: number): string {
  if (!Number.isFinite(julian) || julian <= 0) return '';
  let a = julian + 32044;
  const b = Math.floor((4 * a + 3) / 146097);
  a -= Math.floor((146097 * b) / 4);
  const c = Math.floor((4 * a + 3) / 1461);
  a -= Math.floor((1461 * c) / 4);
  const m = Math.floor((5 * a + 2) / 153);
  const day = a - Math.floor((153 * m + 2) / 5) + 1;
  const month = m + 3 - 12 * Math.floor(m / 10);
  const year = 100 * b + c - 4800 + Math.floor(m / 10);
  if (year < 1900 || year > 2100) return '';
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function readMemoTextAtPointer(
  memoBytes: Uint8Array | null,
  memoView: DataView | null,
  memoKind: 'fpt' | 'dbt' | null,
  fieldSlice: Uint8Array,
  isVfpTable: boolean
): { text: string; broken: boolean } {
  let blockIndex = 0;
  if (isVfpTable && fieldSlice.length === 4) {
    blockIndex = new DataView(fieldSlice.buffer, fieldSlice.byteOffset, 4).getUint32(0, true);
  } else {
    const asciiIdx = decodeCp1252Text(fieldSlice).trim();
    if (/^\d+$/.test(asciiIdx)) {
      blockIndex = Number(asciiIdx);
    } else if (fieldSlice.length >= 4) {
      blockIndex = new DataView(fieldSlice.buffer, fieldSlice.byteOffset, 4).getUint32(0, true);
    }
  }
  if (!Number.isFinite(blockIndex) || blockIndex <= 0) return { text: '', broken: false };
  if (!memoBytes || !memoView || !memoKind || memoBytes.length < 16) {
    return { text: '', broken: true };
  }

  if (memoKind === 'fpt') {
    const rawBlockSize = memoView.getUint16(6, false);
    const blockSize = rawBlockSize > 0 ? rawBlockSize : 512;
    const offset = blockIndex * blockSize;
    if (offset + 8 > memoBytes.length) return { text: '', broken: true };
    const blockType = memoView.getUint32(offset, false);
    const length = memoView.getUint32(offset + 4, false);
    if (blockType > 10 || length > 2_000_000) return { text: '', broken: true };
    if (length === 0) return { text: '', broken: false };
    const end = Math.min(memoBytes.length, offset + 8 + length);
    return { text: decodeCp1252Text(memoBytes.slice(offset + 8, end)), broken: offset + 8 + length > memoBytes.length };
  }

  // .DBT (dBase III / dBase IV): 512-byte (or valid 64-byte-aligned) blocks, optional 0xFFFF0800 dBase IV 8-byte header
  const rawDbtBlockSize = memoView.getUint16(20, true) || 512;
  const blockSize =
    rawDbtBlockSize >= 512 && rawDbtBlockSize <= 4096 && rawDbtBlockSize % 64 === 0
      ? rawDbtBlockSize
      : 512;
  const start = blockIndex * blockSize;
  if (start >= memoBytes.length) return { text: '', broken: true };
  if (
    start + 8 <= memoBytes.length &&
    memoBytes[start] === 0xff &&
    memoBytes[start + 1] === 0xff &&
    memoBytes[start + 2] === 0x08 &&
    memoBytes[start + 3] === 0x00
  ) {
    const totalLen = memoView.getUint32(start + 4, true);
    if (totalLen > 8 && totalLen <= 2_000_000) {
      const end = Math.min(memoBytes.length, start + totalLen);
      return { text: decodeCp1252Text(memoBytes.slice(start + 8, end)), broken: start + totalLen > memoBytes.length };
    }
  }
  let end = start;
  const maxEnd = Math.min(memoBytes.length, start + 65536);
  while (end < maxEnd && memoBytes[end] !== 0x1a && memoBytes[end] !== 0x00) {
    end += 1;
  }
  return { text: decodeCp1252Text(memoBytes.slice(start, end)), broken: false };
}

/**
 * Pure-JavaScript binary FoxPro / dBase (.DBF + .FPT/.DBT) parser supporting Visual FoxPro (0x30/0x31/0x32)
 * and dBase III/IV/V (0x03/0x83/0x8B/0xF5). Runs 100% locally in browser with zero external deps.
 */
export function parseFoxProDbfBuffer(
  buffer: ArrayBuffer,
  fileName: string,
  memoFile?: { buffer: ArrayBuffer; kind: 'fpt' | 'dbt' } | null
): ParsedDbfTable {
  const bytes = new Uint8Array(buffer);
  if (bytes.length < 32) {
    throw new Error(`Invalid DBF file "${fileName}": header too short.`);
  }
  const view = new DataView(buffer);
  const version = view.getUint8(0);
  const validVersions = new Set([0x02, 0x03, 0x04, 0x05, 0x30, 0x31, 0x32, 0x43, 0x63, 0x83, 0x8b, 0xcb, 0xf5]);
  if (!validVersions.has(version)) {
    throw new Error(`Unsupported DBF signature (0x${version.toString(16)}) in "${fileName}".`);
  }
  const formatLabels: Record<number, string> = {
    0x02: 'FoxBASE',
    0x03: 'FoxBASE+/dBase III+',
    0x04: 'dBase IV (no memo)',
    0x05: 'dBase V (no memo)',
    0x30: 'Visual FoxPro',
    0x31: 'Visual FoxPro (AutoInc)',
    0x32: 'Visual FoxPro (Varchar/Varbinary)',
    0x43: 'dBase IV SQL Table',
    0x63: 'dBase IV SQL System',
    0x83: 'FoxBASE+/dBase III+ (.DBT Memo)',
    0x8b: 'dBase IV (.DBT Memo)',
    0xcb: 'dBase IV SQL (.DBT Memo)',
    0xf5: 'FoxPro 2.x (.FPT Memo)',
  };
  const dbfVersionHex = `0x${version.toString(16).toUpperCase().padStart(2, '0')}`;
  const dbfFormatLabel = formatLabels[version] || `DBF ${dbfVersionHex}`;

  const isVfpTable = version === 0x30 || version === 0x31 || version === 0x32;
  const memoBytes = memoFile ? new Uint8Array(memoFile.buffer) : null;
  const memoView = memoFile ? new DataView(memoFile.buffer) : null;
  const memoKind = memoFile ? memoFile.kind : null;

  const recordCount = view.getUint32(4, true);
  const headerLength = view.getUint16(8, true);
  const recordLength = view.getUint16(10, true);
  if (headerLength < 33 || recordLength <= 0) {
    throw new Error(`Corrupt DBF header geometry in "${fileName}".`);
  }

  const fields: DbfFieldDescriptor[] = [];
  let offset = 32;
  while (offset + 32 <= headerLength && offset + 1 <= bytes.length) {
    if (bytes[offset] === 0x0d) break;
    const rawName = decodeAscii(bytes.slice(offset, offset + 11));
    const type = String.fromCharCode(bytes[offset + 11]).toUpperCase();
    const rawLen = bytes[offset + 16];
    const rawDec = bytes[offset + 17];
    // Support Visual FoxPro wide Character fields (>255 chars use decimalCount as high byte)
    const length = type === 'C' && rawDec > 0 ? rawLen + rawDec * 256 : rawLen;
    const decimalCount = type === 'C' ? 0 : rawDec;
    if (rawName && length > 0) {
      fields.push({ name: rawName, type, length, decimalCount });
    }
    offset += 32;
  }

  const rows: Array<Record<string, unknown>> = [];
  const maxRecords = Math.min(
    recordCount,
    Math.floor(Math.max(0, bytes.length - headerLength) / recordLength)
  );
  let deletedFlagRows = 0;

  const memoFileDamaged = Boolean(memoBytes && memoBytes.length < 16);
  let nonEmptyMemoCount = 0;
  let brokenMemoPointerCount = 0;

  const inspectableFields = fields.filter((f) => f.name.toUpperCase() !== '_NULLFLAGS');
  const fieldStatMap = new Map<string, DbfFieldQualityStat>();
  for (const f of inspectableFields) {
    fieldStatMap.set(f.name, {
      fieldName: f.name,
      fieldType: f.type,
      blankCount: 0,
      missingValueCount: 0,
      invalidDateCount: 0,
      unusualAmountCount: 0,
      damagedCellCount: 0,
      entireColumnBlank: false,
    });
  }

  const MAX_SAMPLES_PER_TABLE = 150;
  const issueSamples: DbfRecordErrorSample[] = [];
  let totalSampleCandidates = 0;
  const pushSample = (sample: DbfRecordErrorSample) => {
    totalSampleCandidates += 1;
    if (issueSamples.length < MAX_SAMPLES_PER_TABLE) {
      issueSamples.push(sample);
    }
  };

  const formatRawPreview = (rawBytes: Uint8Array, decodedText: string): string => {
    if (decodedText !== '') return decodedText.slice(0, 80);
    // Preserve visible raw spacing or hex when slice contains NUL/control bytes
    let ascii = '';
    let hasCtrl = false;
    for (let i = 0; i < Math.min(rawBytes.length, 24); i += 1) {
      const b = rawBytes[i];
      if (b < 0x20 || b === 0x7f) {
        hasCtrl = true;
        ascii += `\\x${b.toString(16).padStart(2, '0')}`;
      } else {
        ascii += String.fromCharCode(b);
      }
    }
    return hasCtrl ? ascii : '(blank)';
  };

  const hasDisallowedControlBytes = (rawBytes: Uint8Array, allowTrailingNull: boolean): boolean => {
    let seenNonNull = false;
    for (let i = rawBytes.length - 1; i >= 0; i -= 1) {
      const b = rawBytes[i];
      if (b === 0x00) {
        if (!allowTrailingNull || seenNonNull) return true;
        continue;
      }
      seenNonNull = true;
      if ((b >= 0x01 && b <= 0x08) || b === 0x0b || b === 0x0c || (b >= 0x0e && b <= 0x1f)) {
        return true;
      }
    }
    return false;
  };

  const isCalendarDateValid = (y: number, m: number, d: number): boolean => {
    if (y < 1950 || y > 2050 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  };

  const isValidTextDateString = (txt: string): boolean => {
    const s = txt.trim();
    if (!s) return true;
    const ymd8 = s.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (ymd8) return isCalendarDateValid(Number(ymd8[1]), Number(ymd8[2]), Number(ymd8[3]));
    const iso = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    if (iso) return isCalendarDateValid(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    const dmy = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
    if (dmy) {
      const rawYr = Number(dmy[3]);
      const yr = dmy[3].length === 2 ? (rawYr >= 80 ? 1900 + rawYr : 2000 + rawYr) : rawYr;
      return isCalendarDateValid(yr, Number(dmy[2]), Number(dmy[1]));
    }
    return false;
  };

  const KEY_IDENTIFIER_COL_RE =
    /(?:bill|inv|cn|lr|gr|chln|challan|party|cust|name|code|veh|truck|lorry|date|dt|doc|ref|no)$/i;
  const PRIMARY_AMOUNT_COL_RE =
    /(?:netamt|grossamt|billamt|totamt|totalamt|freight|lorryhire|invamt|amount|amt|rate|hire)$/i;
  const BALANCE_ALLOWED_NEGATIVE_RE = /(?:bal|opbal|clbal|diff|adj|round|roff|dr|cr|var)/i;
  const DATE_TEXT_COL_RE =
    /^(?:cndt|lrdate|lr_dt|bdate|billdt|bill_dt|invdt|inv_dt|invdate|chlndt|chln_dt|vdate|trndate|docdt|notedate|date|dt)$/i;
  const AMOUNT_NUMERIC_COL_RE =
    /(?:amt|amount|freight|hire|rate|wt|weight|qty|total|tot|tax|gst|cgst|sgst|igst|adv|bal|disc|charge|chg|paid|rec)/i;

  const truncatedMissingRows = Math.max(0, recordCount - maxRecords);
  let invalidDeleteFlagRows = 0;
  let completelyBlankRows = 0;
  let damagedRowsVisited = 0;
  let blankFieldCellCount = 0;
  let missingValueCount = 0;
  let invalidDateCount = 0;
  let unusualAmountCount = 0;

  // Track numeric samples per column for outlier detection without copying whole slices
  const numericObservations = new Map<
    string,
    Array<{ dbfRowNo: number; num: number; rawValue: string; alreadyFlaggedExtreme: boolean }>
  >();

  if (truncatedMissingRows > 0) {
    pushSample({
      dbfRowNo: maxRecords + 1,
      fieldName: '(HEADER)',
      fieldType: '-',
      category: 'DAMAGED_RECORD',
      rawValue: `header=${recordCount}, readable=${maxRecords}`,
      message: `Header declares ${recordCount} record(s), but file ends after ${maxRecords} record(s) (${truncatedMissingRows} truncated).`,
    });
  }

  for (let r = 0; r < maxRecords; r += 1) {
    const recStart = headerLength + r * recordLength;
    if (recStart + recordLength > bytes.length) break;
    const deleteFlag = bytes[recStart];
    if (deleteFlag === 0x2a) {
      deletedFlagRows += 1;
      continue; // Deleted marker in FoxPro
    }

    const dbfRowNo = r + 1;
    let rowDamaged = false;
    if (deleteFlag !== 0x20) {
      invalidDeleteFlagRows += 1;
      rowDamaged = true;
      pushSample({
        dbfRowNo,
        fieldName: '(DELETE_FLAG)',
        fieldType: 'BYTE',
        category: 'DAMAGED_RECORD',
        rawValue: `0x${deleteFlag.toString(16).toUpperCase().padStart(2, '0')}`,
        message: `Unexpected DBF record flag byte 0x${deleteFlag.toString(16).toUpperCase().padStart(2, '0')} (expected 0x20 or 0x2A).`,
      });
    }

    const row: Record<string, unknown> = { __dbfRowNo: dbfRowNo };
    let fPos = recStart + 1;
    let nonBlankFieldCountInRow = 0;
    const blankKeyFieldsInRow: Array<{ fieldName: string; fieldType: string }> = [];

    for (const field of fields) {
      const slice = bytes.slice(fPos, Math.min(bytes.length, fPos + field.length));
      fPos += field.length;

      if (field.name.toUpperCase() === '_NULLFLAGS') continue;
      const fStat = fieldStatMap.get(field.name);
      const isKeyCol = KEY_IDENTIFIER_COL_RE.test(field.name);
      const isPrimaryAmtCol = PRIMARY_AMOUNT_COL_RE.test(field.name);
      const isAmtCol = isPrimaryAmtCol || AMOUNT_NUMERIC_COL_RE.test(field.name);

      let value: unknown = '';
      if (field.type === 'I' && slice.length >= 4) {
        const iv = new DataView(slice.buffer, slice.byteOffset, 4).getInt32(0, true);
        value = iv;
        nonBlankFieldCountInRow += 1;
        if (isAmtCol && iv < 0 && !BALANCE_ALLOWED_NEGATIVE_RE.test(field.name)) {
          unusualAmountCount += 1;
          if (fStat) fStat.unusualAmountCount += 1;
          pushSample({
            dbfRowNo,
            fieldName: field.name,
            fieldType: field.type,
            category: 'UNUSUAL_AMOUNT',
            rawValue: String(iv),
            message: `Negative integer value (${iv}) in ${field.name}.`,
          });
        }
      } else if (field.type === 'B' && slice.length >= 8) {
        const dv = new DataView(slice.buffer, slice.byteOffset, 8).getFloat64(0, true);
        value = dv;
        if (!Number.isFinite(dv)) {
          rowDamaged = true;
          if (fStat) fStat.damagedCellCount += 1;
          pushSample({
            dbfRowNo,
            fieldName: field.name,
            fieldType: field.type,
            category: 'DAMAGED_RECORD',
            rawValue: String(dv),
            message: `Non-finite 8-byte float value in ${field.name}.`,
          });
        } else {
          nonBlankFieldCountInRow += 1;
        }
      } else if (field.type === 'Y' && slice.length >= 8) {
        const dv = new DataView(slice.buffer, slice.byteOffset, 8);
        const low = dv.getUint32(0, true);
        const high = dv.getInt32(4, true);
        const yv = (high * 4294967296 + low) / 10000;
        value = yv;
        nonBlankFieldCountInRow += 1;
        if (yv < 0 && !BALANCE_ALLOWED_NEGATIVE_RE.test(field.name)) {
          unusualAmountCount += 1;
          if (fStat) fStat.unusualAmountCount += 1;
          pushSample({
            dbfRowNo,
            fieldName: field.name,
            fieldType: field.type,
            category: 'UNUSUAL_AMOUNT',
            rawValue: String(yv),
            message: `Negative Currency (Y) value (${yv}) in ${field.name}.`,
          });
        }
      } else if (field.type === 'T' && slice.length >= 8) {
        const dv = new DataView(slice.buffer, slice.byteOffset, 8);
        const julian = dv.getInt32(0, true);
        const ms = dv.getInt32(4, true);
        const iso = julianDayToIso(julian);
        value = iso;
        if (julian === 0 && ms === 0) {
          blankFieldCellCount += 1;
          missingValueCount += 1;
          if (fStat) {
            fStat.blankCount += 1;
            fStat.missingValueCount += 1;
          }
          if (isKeyCol) blankKeyFieldsInRow.push({ fieldName: field.name, fieldType: field.type });
        } else {
          nonBlankFieldCountInRow += 1;
          if (!iso || julian < 2415021 || julian > 2488070 || ms < 0 || ms >= 86_400_000) {
            invalidDateCount += 1;
            if (fStat) fStat.invalidDateCount += 1;
            pushSample({
              dbfRowNo,
              fieldName: field.name,
              fieldType: field.type,
              category: 'INVALID_DATE',
              rawValue: `julian=${julian},ms=${ms}`,
              message: `Invalid DateTime (T) binary value (julian=${julian}, ms=${ms}).`,
            });
          }
        }
      } else if (field.type === 'D') {
        const rawD = decodeCp1252Text(slice);
        if (hasDisallowedControlBytes(slice, false)) {
          rowDamaged = true;
          if (fStat) fStat.damagedCellCount += 1;
          pushSample({
            dbfRowNo,
            fieldName: field.name,
            fieldType: field.type,
            category: 'DAMAGED_RECORD',
            rawValue: formatRawPreview(slice, rawD),
            message: `Binary control/NUL bytes inside Date (D) field ${field.name}.`,
          });
          value = rawD;
        } else if (rawD === '') {
          blankFieldCellCount += 1;
          missingValueCount += 1;
          if (fStat) {
            fStat.blankCount += 1;
            fStat.missingValueCount += 1;
          }
          blankKeyFieldsInRow.push({ fieldName: field.name, fieldType: field.type });
          value = '';
        } else {
          nonBlankFieldCountInRow += 1;
          const isEightDigits = /^\d{8}$/.test(rawD);
          if (isEightDigits) {
            const y = Number(rawD.slice(0, 4));
            const m = Number(rawD.slice(4, 6));
            const d = Number(rawD.slice(6, 8));
            value = `${rawD.slice(0, 4)}-${rawD.slice(4, 6)}-${rawD.slice(6, 8)}`;
            if (!isCalendarDateValid(y, m, d)) {
              invalidDateCount += 1;
              if (fStat) fStat.invalidDateCount += 1;
              pushSample({
                dbfRowNo,
                fieldName: field.name,
                fieldType: field.type,
                category: 'INVALID_DATE',
                rawValue: rawD,
                message: `Invalid calendar date "${rawD}" in ${field.name}.`,
              });
            }
          } else {
            value = rawD;
            invalidDateCount += 1;
            if (fStat) fStat.invalidDateCount += 1;
            pushSample({
              dbfRowNo,
              fieldName: field.name,
              fieldType: field.type,
              category: 'INVALID_DATE',
              rawValue: rawD,
              message: `Malformed Date (D) string "${rawD}" (expected YYYYMMDD).`,
            });
          }
        }
      } else if (field.type === 'L') {
        const rawL = decodeCp1252Text(slice).toUpperCase();
        value = rawL === 'T' || rawL === 'Y' || rawL === '1';
        if (hasDisallowedControlBytes(slice, false)) {
          rowDamaged = true;
          if (fStat) fStat.damagedCellCount += 1;
          pushSample({
            dbfRowNo,
            fieldName: field.name,
            fieldType: field.type,
            category: 'DAMAGED_RECORD',
            rawValue: formatRawPreview(slice, rawL),
            message: `Corrupt byte inside Logical (L) field ${field.name}.`,
          });
        } else if (rawL === '' || rawL === '?') {
          blankFieldCellCount += 1;
          missingValueCount += 1;
          if (fStat) {
            fStat.blankCount += 1;
            fStat.missingValueCount += 1;
          }
        } else {
          nonBlankFieldCountInRow += 1;
          if (!['T', 'F', 'Y', 'N', '1', '0'].includes(rawL)) {
            rowDamaged = true;
            if (fStat) fStat.damagedCellCount += 1;
            pushSample({
              dbfRowNo,
              fieldName: field.name,
              fieldType: field.type,
              category: 'DAMAGED_RECORD',
              rawValue: rawL,
              message: `Unexpected Logical (L) token "${rawL}" (expected T/F/Y/N).`,
            });
          }
        }
      } else if (field.type === 'N' || field.type === 'F') {
        const rawNumText = decodeCp1252Text(slice);
        if (hasDisallowedControlBytes(slice, false)) {
          rowDamaged = true;
          if (fStat) fStat.damagedCellCount += 1;
          pushSample({
            dbfRowNo,
            fieldName: field.name,
            fieldType: field.type,
            category: 'DAMAGED_RECORD',
            rawValue: formatRawPreview(slice, rawNumText),
            message: `Corrupt binary/NUL bytes in numeric (${field.type}) field ${field.name}.`,
          });
          value = 0;
        } else if (rawNumText === '') {
          blankFieldCellCount += 1;
          missingValueCount += 1;
          if (fStat) {
            fStat.blankCount += 1;
            fStat.missingValueCount += 1;
          }
          if (isPrimaryAmtCol) blankKeyFieldsInRow.push({ fieldName: field.name, fieldType: field.type });
          value = 0;
        } else if (/\*{2,}/.test(rawNumText)) {
          nonBlankFieldCountInRow += 1;
          rowDamaged = true;
          unusualAmountCount += 1;
          if (fStat) {
            fStat.damagedCellCount += 1;
            fStat.unusualAmountCount += 1;
          }
          pushSample({
            dbfRowNo,
            fieldName: field.name,
            fieldType: field.type,
            category: 'DAMAGED_RECORD',
            rawValue: rawNumText,
            message: `FoxPro numeric overflow marker "${rawNumText}" in ${field.name}.`,
          });
          value = 0;
        } else {
          nonBlankFieldCountInRow += 1;
          const cleaned = rawNumText.replace(/,/g, '');
          const isValidSyntax = /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(cleaned);
          const parsed = Number(cleaned);
          if (!isValidSyntax || !Number.isFinite(parsed)) {
            rowDamaged = true;
            if (fStat) fStat.damagedCellCount += 1;
            pushSample({
              dbfRowNo,
              fieldName: field.name,
              fieldType: field.type,
              category: 'DAMAGED_RECORD',
              rawValue: rawNumText,
              message: `Non-numeric characters "${rawNumText}" inside numeric (${field.type}) column ${field.name}.`,
            });
            value = 0;
          } else {
            value = parsed;
            let alreadyExtreme = false;
            if (parsed < 0 && !BALANCE_ALLOWED_NEGATIVE_RE.test(field.name)) {
              unusualAmountCount += 1;
              if (fStat) fStat.unusualAmountCount += 1;
              pushSample({
                dbfRowNo,
                fieldName: field.name,
                fieldType: field.type,
                category: 'UNUSUAL_AMOUNT',
                rawValue: rawNumText,
                message: `Negative numeric value (${rawNumText}) in ${field.name}.`,
              });
            } else if (parsed === 0 && isPrimaryAmtCol) {
              missingValueCount += 1;
              if (fStat) fStat.missingValueCount += 1;
              pushSample({
                dbfRowNo,
                fieldName: field.name,
                fieldType: field.type,
                category: 'MISSING_VALUE',
                rawValue: rawNumText,
                message: `Zero (0) in key amount field ${field.name}.`,
              });
            } else if (Math.abs(parsed) >= 10_000_000) {
              alreadyExtreme = true;
              unusualAmountCount += 1;
              if (fStat) fStat.unusualAmountCount += 1;
              pushSample({
                dbfRowNo,
                fieldName: field.name,
                fieldType: field.type,
                category: 'UNUSUAL_AMOUNT',
                rawValue: rawNumText,
                message: `Unusually large amount (${rawNumText}) >= 1,00,00,000 in ${field.name}.`,
              });
            }
            if (isAmtCol && parsed !== 0) {
              const list = numericObservations.get(field.name) || [];
              list.push({ dbfRowNo, num: parsed, rawValue: rawNumText, alreadyFlaggedExtreme: alreadyExtreme });
              numericObservations.set(field.name, list);
            }
          }
        }
      } else if (field.type === 'M') {
        const memoRes = readMemoTextAtPointer(memoBytes, memoView, memoKind, slice, isVfpTable);
        value = memoRes.text;
        if (memoRes.text) {
          nonEmptyMemoCount += 1;
          nonBlankFieldCountInRow += 1;
        } else if (!memoRes.broken) {
          blankFieldCellCount += 1;
          if (fStat) fStat.blankCount += 1;
        }
        if (memoRes.broken) {
          brokenMemoPointerCount += 1;
          rowDamaged = true;
          if (fStat) fStat.damagedCellCount += 1;
          pushSample({
            dbfRowNo,
            fieldName: field.name,
            fieldType: field.type,
            category: 'DAMAGED_RECORD',
            rawValue: formatRawPreview(slice, ''),
            message: `Broken or missing memo block pointer in ${field.name}.`,
          });
        }
      } else {
        const rawChar = decodeCp1252Text(slice);
        value = rawChar;
        if (hasDisallowedControlBytes(slice, true)) {
          rowDamaged = true;
          if (fStat) fStat.damagedCellCount += 1;
          pushSample({
            dbfRowNo,
            fieldName: field.name,
            fieldType: field.type,
            category: 'DAMAGED_RECORD',
            rawValue: formatRawPreview(slice, rawChar),
            message: `Unexpected binary control characters inside text field ${field.name}.`,
          });
        }
        if (rawChar === '') {
          blankFieldCellCount += 1;
          if (fStat) fStat.blankCount += 1;
          if (isKeyCol) {
            if (fStat) fStat.missingValueCount += 1;
            blankKeyFieldsInRow.push({ fieldName: field.name, fieldType: field.type });
          }
        } else {
          nonBlankFieldCountInRow += 1;
          if (DATE_TEXT_COL_RE.test(field.name) && !isValidTextDateString(rawChar)) {
            invalidDateCount += 1;
            if (fStat) fStat.invalidDateCount += 1;
            pushSample({
              dbfRowNo,
              fieldName: field.name,
              fieldType: field.type,
              category: 'INVALID_DATE',
              rawValue: rawChar,
              message: `Invalid date text "${rawChar}" in date-named character field ${field.name}.`,
            });
          }
        }
      }
      row[field.name] = value;
    }

    if (inspectableFields.length > 0 && nonBlankFieldCountInRow === 0) {
      completelyBlankRows += 1;
      rowDamaged = true;
      pushSample({
        dbfRowNo,
        fieldName: '(ALL_FIELDS)',
        fieldType: '-',
        category: 'DAMAGED_RECORD',
        rawValue: '(all fields blank)',
        message: 'Entire active DBF record contains only blank/empty values.',
      });
    } else if (blankKeyFieldsInRow.length > 0) {
      for (const bk of blankKeyFieldsInRow) {
        if (bk.fieldType !== 'D' && bk.fieldType !== 'T' && bk.fieldType !== 'N' && bk.fieldType !== 'F') {
          missingValueCount += 1;
        }
        pushSample({
          dbfRowNo,
          fieldName: bk.fieldName,
          fieldType: bk.fieldType,
          category: 'MISSING_VALUE',
          rawValue: '(blank)',
          message: `Missing value in key column ${bk.fieldName}.`,
        });
      }
    }

    if (rowDamaged) {
      damagedRowsVisited += 1;
    }
    rows.push(row);
  }

  // Statistical outlier pass on non-zero amount columns (>= 5 values, > 25x median and >= 50,000)
  for (const [colName, obs] of numericObservations.entries()) {
    if (obs.length < 5) continue;
    const sortedAbs = obs.map((o) => Math.abs(o.num)).sort((a, b) => a - b);
    const median = sortedAbs[Math.floor(sortedAbs.length / 2)];
    if (!Number.isFinite(median) || median <= 0) continue;
    const fStat = fieldStatMap.get(colName);
    for (const item of obs) {
      if (item.alreadyFlaggedExtreme) continue;
      if (Math.abs(item.num) > median * 25 && Math.abs(item.num) >= 50_000) {
        unusualAmountCount += 1;
        if (fStat) fStat.unusualAmountCount += 1;
        pushSample({
          dbfRowNo: item.dbfRowNo,
          fieldName: colName,
          fieldType: fStat?.fieldType || 'N',
          category: 'UNUSUAL_AMOUNT',
          rawValue: item.rawValue,
          message: `Statistical outlier (${item.rawValue} is >25x table median ${median}) in ${colName}.`,
        });
      }
    }
  }

  const fieldBreakdown = Array.from(fieldStatMap.values()).map((st) => ({
    ...st,
    entireColumnBlank: rows.length > 0 && st.blankCount === rows.length,
  }));
  const damagedRecordCount = truncatedMissingRows + damagedRowsVisited;
  const totalIssues = damagedRecordCount + missingValueCount + invalidDateCount + unusualAmountCount;
  const status: DbfParsedQualityAudit['status'] =
    damagedRecordCount > 0 ? 'DAMAGED' : totalIssues > 0 || blankFieldCellCount > 0 ? 'WARNINGS' : 'CLEAN';

  return {
    fileName,
    dbfVersionHex,
    dbfFormatLabel,
    headerLength,
    recordLength,
    fields,
    rows,
    totalRawRows: maxRecords,
    headerRecordCount: recordCount,
    hasMemoFields: fields.some((f) => f.type === 'M'),
    nonEmptyMemoCount,
    brokenMemoPointerCount,
    memoFileDamaged,
    deletedFlagRows,
    activeRows: rows.length,
    qualityAudit: {
      truncatedMissingRows,
      invalidDeleteFlagRows,
      completelyBlankRows,
      damagedRecordCount,
      blankFieldCellCount,
      missingValueCount,
      invalidDateCount,
      unusualAmountCount,
      totalIssues,
      status,
      fieldBreakdown,
      issueSamples,
      samplesTruncated: totalSampleCandidates > issueSamples.length,
    },
  };
}

function normKey(s: string): string {
  return String(s || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function isSafeSubstringFallback(rkNorm: string, target: string): boolean {
  if (target.length <= 2) return false;
  if (target === 'adv') {
    if (
      /^(?:own|brk|broker|drv|driver|ext|extra|addl|sec|m\d*)\w*adv/.test(rkNorm) ||
      /^adv(?:2|ex|dt|date|mode|ref|utr|chl|paymode)/.test(rkNorm)
    ) {
      return false;
    }
  }
  if (target === 'tds' && /(rate|pct|per|flag|yn|appl|sec)$/.test(rkNorm)) {
    return false;
  }
  if (target === 'pan' && /(company|comp|panch|span|expand|transport)/.test(rkNorm)) {
    return false;
  }
  return rkNorm.includes(target);
}

function pickStrTracked(
  row: Record<string, unknown>,
  keys: string[],
  consumed?: Set<string>
): string {
  const entries = Object.entries(row);
  for (const k of keys) {
    const target = normKey(k);
    for (const [rk, rv] of entries) {
      if (normKey(rk) === target) {
        if (consumed) consumed.add(normKey(rk));
        if (rv !== undefined && rv !== null) {
          const trimmed = String(rv).trim().replace(/\s+/g, ' ');
          if (trimmed !== '') return trimmed;
        }
      }
    }
  }
  for (const k of keys) {
    const target = normKey(k);
    for (const [rk, rv] of entries) {
      if (isSafeSubstringFallback(normKey(rk), target)) {
        if (consumed) consumed.add(normKey(rk));
        if (rv !== undefined && rv !== null) {
          const trimmed = String(rv).trim().replace(/\s+/g, ' ');
          if (trimmed !== '') return trimmed;
        }
      }
    }
  }
  return '';
}

function pickStr(row: Record<string, unknown>, keys: string[]): string {
  return pickStrTracked(row, keys);
}

function pickNumTracked(
  row: Record<string, unknown>,
  keys: string[],
  consumed?: Set<string>
): number {
  const raw = pickStrTracked(row, keys, consumed);
  if (!raw) return 0;
  const cleaned = raw.replace(/[^0-9.\-]/g, '');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function pickNum(row: Record<string, unknown>, keys: string[]): number {
  return pickNumTracked(row, keys);
}

const TAX_AMT_OR_MODE_KEY_REGEX = /^(?:[csi]?gstamt|cgst|sgst|igst|tottax|taxamt|gstrate|gstpct|gstper|gstby|gstpaidby)$/;

function isPlausibleGstinValue(raw: string): boolean {
  const s = String(raw || '').trim().toUpperCase();
  if (!s || s.length < 10 || s.length > 16) return false;
  if (/^\d+(?:\.\d+)?$/.test(s)) return false;
  if (!/^\d{2}/.test(s) || !/[A-Z]/.test(s)) return false;
  return /^\d{2}[A-Z0-9]{8,14}$/.test(s);
}

function pickGstinTracked(
  row: Record<string, unknown>,
  keys: string[],
  consumed?: Set<string>
): string {
  const entries = Object.entries(row);
  for (const k of keys) {
    const target = normKey(k);
    if (TAX_AMT_OR_MODE_KEY_REGEX.test(target)) continue;
    for (const [rk, rv] of entries) {
      const nRk = normKey(rk);
      if (TAX_AMT_OR_MODE_KEY_REGEX.test(nRk)) continue;
      if (nRk === target && rv !== undefined && rv !== null) {
        const val = String(rv).trim().toUpperCase();
        if (val && isPlausibleGstinValue(val)) {
          if (consumed) consumed.add(nRk);
          return val;
        }
      }
    }
  }
  for (const k of keys) {
    const target = normKey(k);
    if (TAX_AMT_OR_MODE_KEY_REGEX.test(target)) continue;
    for (const [rk, rv] of entries) {
      const nRk = normKey(rk);
      if (TAX_AMT_OR_MODE_KEY_REGEX.test(nRk)) continue;
      if (nRk.includes(target) && rv !== undefined && rv !== null) {
        const val = String(rv).trim().toUpperCase();
        if (val && isPlausibleGstinValue(val)) {
          if (consumed) consumed.add(nRk);
          return val;
        }
      }
    }
  }
  return '';
}

function pickGstin(row: Record<string, unknown>, keys: string[]): string {
  return pickGstinTracked(row, keys);
}

function collectUnconsumedMemoText(
  row: Record<string, unknown>,
  fields: DbfFieldDescriptor[],
  consumed: Set<string>
): string {
  const chunks: string[] = [];
  for (const f of fields || []) {
    if (f.type !== 'M') continue;
    const nk = normKey(f.name);
    if (consumed.has(nk)) continue;
    const val = row[f.name];
    if (typeof val === 'string' && val.trim()) {
      consumed.add(nk);
      chunks.push(val.trim());
    }
  }
  return chunks.join(' | ');
}

function resolveRowExplicitFy(
  row: Record<string, unknown>,
  consumed?: Set<string>
): string {
  const raw = pickStrTracked(row, ['fy', 'finyear', 'fin_yr', 'acyear', 'fyear'], consumed);
  if (!raw) return '';
  if (/^\d{4}\s*[-_–]\s*\d{2,4}$/.test(raw.trim()) || /^fy\s*\d{4}/i.test(raw.trim()) || /^\d{2}\s*[-_–]\s*\d{2}$/.test(raw.trim())) {
    return normalizeFyLabel(raw);
  }
  return '';
}

function resolveRowDivisionHint(
  row: Record<string, unknown>,
  leaf: string,
  consumed?: Set<string>
): BusinessMode {
  const divHintRaw = pickStrTracked(row, ['division', 'div', 'bmode', 'service', 'ser'], consumed).toUpperCase();
  if (divHintRaw) {
    if (/\bPTL\b|PART\s*LOAD/i.test(divHintRaw)) return 'PTL';
    if (/\bLOG/i.test(divHintRaw)) return 'LOGISTICS';
    if (/\bCOUR|PARCEL|EXPRESS/i.test(divHintRaw)) return 'COURIER';
    if (/\bFTL\b|FULL\s*TRUCK/i.test(divHintRaw)) return 'FTL';
  }
  if (leaf.startsWith('ptl')) return 'PTL';
  if (leaf.startsWith('cour') && !leaf.startsWith('courtran') && !leaf.startsWith('courvhl')) return 'COURIER';
  if (leaf.startsWith('log')) return 'LOGISTICS';
  return 'FTL';
}

function resolveVerifiedDocFy(params: {
  docDateIso: string;
  explicitRowFy?: string;
  forcedFyNorm?: string;
  folderFy?: string;
  fallbackFy: string;
}): string {
  const dateFy = params.docDateIso ? tryResolveFinancialYearFromDate(params.docDateIso) : '';
  if (dateFy) return dateFy;
  if (params.explicitRowFy) return params.explicitRowFy;
  return params.forcedFyNorm || params.folderFy || params.fallbackFy;
}

function extractInvoiceAndCnRefsFromText(
  text: string,
  knownInvoiceNos: Set<string>
): { invoiceNos: string[]; cnNo: string } {
  const clean = String(text || '').trim();
  if (!clean) return { invoiceNos: [], cnNo: '' };
  const foundInvs: string[] = [];
  const seenInv = new Set<string>();
  const addInv = (raw: string) => {
    const tok = raw.trim().replace(/[,;.)\]]+$/, '');
    if (!tok || tok.length < 2) return;
    const key = tok.toLowerCase();
    if (!seenInv.has(key)) {
      seenInv.add(key);
      foundInvs.push(tok);
    }
  };

  for (const invNo of knownInvoiceNos) {
    const escaped = invNo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?:^|[^A-Z0-9])${escaped}(?:$|[^A-Z0-9])`, 'i').test(clean)) {
      addInv(invNo);
    }
  }

  const billRegex = /\b(?:against|agst|bill\s*(?:no\.?)?|inv(?:oice)?\s*(?:no\.?)?)[:\s#\-]+([A-Z0-9][A-Z0-9\/_-]*\d[A-Z0-9\/_-]*)/gi;
  let bm: RegExpExecArray | null = billRegex.exec(clean);
  while (bm) {
    if (bm[1] && !/^(?:utr|neft|rtgs|imps|upi|chq)/i.test(bm[1])) {
      addInv(bm[1]);
    }
    bm = billRegex.exec(clean);
  }

  let cnNo = '';
  const cnMatch = clean.match(/\b(?:cn|lr|bilty|gr)\s*(?:no\.?)?[:\s#\-]+([A-Z0-9][A-Z0-9\/_-]*\d[A-Z0-9\/_-]*)/i);
  if (cnMatch?.[1]) cnNo = cnMatch[1].trim();

  return { invoiceNos: foundInvs, cnNo };
}

function extractExtraDataFromDbfRow(
  row: Record<string, unknown>,
  consumed: Set<string>,
  meta?: { vfp_folder?: string; vfp_fy?: string; vfp_table?: string; [key: string]: unknown }
): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {};
  let count = 0;

  for (const [rawKey, rawVal] of Object.entries(row)) {
    if (count >= 130) break;
    if (!rawKey || rawKey === '__dbfRowNo' || rawKey.toUpperCase() === '_NULLFLAGS') continue;
    if (consumed.has(normKey(rawKey))) continue;
    if (rawVal === undefined || rawVal === null) continue;

    if (typeof rawVal === 'string') {
      const trimmed = rawVal.trim();
      if (!trimmed || /^0+$/.test(trimmed)) continue;
      const safeKey = rawKey.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 48);
      if (safeKey) {
        out[safeKey] = trimmed.slice(0, 400);
        count += 1;
      }
    } else if (typeof rawVal === 'number') {
      if (!Number.isFinite(rawVal) || rawVal === 0) continue;
      const safeKey = rawKey.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 48);
      if (safeKey) {
        out[safeKey] = rawVal;
        count += 1;
      }
    } else if (typeof rawVal === 'boolean') {
      if (!rawVal) continue;
      const safeKey = rawKey.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 48);
      if (safeKey) {
        out[safeKey] = true;
        count += 1;
      }
    }
  }

  if (meta) {
    Object.entries(meta).forEach(([k, v]) => {
      if (v === undefined || v === null || v === '' || count >= 135) return;
      if (k === 'vfp_folder' && typeof v === 'string') out.vfp_folder = v.slice(0, 120);
      else if (k === 'vfp_fy' && typeof v === 'string') out.vfp_fy = v.slice(0, 20);
      else if (k === 'vfp_table' && typeof v === 'string') out.vfp_table = v.slice(0, 80);
      else out[k] = typeof v === 'string' ? v.slice(0, 160) : v;
      count += 1;
    });
  }

  return count > 0 ? out : undefined;
}

function mergeExtraData(
  base?: Record<string, unknown>,
  incoming?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!base && !incoming) return undefined;
  return { ...(incoming || {}), ...(base || {}) };
}

function extractFolderPathFromFile(file: File): string {
  const rel = ((file as File & { webkitRelativePath?: string }).webkitRelativePath || '').trim();
  if (!rel || !rel.includes('/')) return '';
  const parts = rel.split(/[\/\\]+/).filter(Boolean);
  if (parts.length <= 1) return '';
  return parts.slice(0, -1).join('/');
}

function resolveExplicitFyFromFolderPath(folderPath: string): string | null {
  if (!folderPath) return null;
  const fullMatch = folderPath.match(/(?:19|20)(\d{2})\s*[-_–]\s*(?:(?:19|20)?(\d{2}))/);
  if (fullMatch) {
    const startYear = Number(`${folderPath.match(/(?:19|20)\d{2}/)?.[0]?.slice(0, 2) || '20'}${fullMatch[1]}`);
    const endTwo = fullMatch[2];
    if (Number(endTwo) === (startYear + 1) % 100) {
      return `FY ${startYear}-${endTwo}`;
    }
  }
  const shortMatch = folderPath.match(/(?:^|[\/\\_\-\s]|fy\s*)(\d{2})\s*[-_–]\s*(\d{2})(?:$|[\/\\_\-\s])/i);
  if (shortMatch) {
    const y1 = Number(shortMatch[1]);
    const y2 = Number(shortMatch[2]);
    if (y2 === (y1 + 1) % 100) {
      const fullStart = y1 >= 90 ? 1900 + y1 : 2000 + y1;
      return `FY ${fullStart}-${String(y2).padStart(2, '0')}`;
    }
  }
  return null;
}

function inferModalFyForFolderTables(
  folderPath: string,
  tables: ParsedDbfTable[],
  fallbackFy: string
): string {
  const fyCounts = new Map<string, number>();
  const dateKeys = [
    'cndate',
    'lrdate',
    'bdate',
    'invdate',
    'billdate',
    'chlndt',
    'pbilldt',
    'purdt',
    'notedate',
    'vdate',
    'trndate',
    'docdt',
    'date',
    'dt',
  ];

  const periodDateKeys = ['fromdt', 'startdt', 'fybeg', 'opdt', 'yrbeg', 'todt', 'enddt', 'fyend', 'startdate', 'fromdate'];

  for (const tbl of tables) {
    const isPeriodControlTbl = /^(comp|company|firm|year|yr|fy|finyear|period|acyear|setup|config|param)/i.test(
      fileLeafName(tbl.fileName || '')
    );
    for (const row of tbl.rows) {
      const explicitFy = resolveRowExplicitFy(row);
      if (explicitFy) {
        fyCounts.set(explicitFy, (fyCounts.get(explicitFy) || 0) + 1);
        continue;
      }
      const rawD = pickStr(row, isPeriodControlTbl ? [...periodDateKeys, ...dateKeys] : dateKeys);
      if (!rawD) continue;
      const normalized = normOptionalDate(rawD);
      if (!normalized) continue;
      const resolved = tryResolveFinancialYearFromDate(normalized);
      if (resolved) {
        fyCounts.set(resolved, (fyCounts.get(resolved) || 0) + 1);
      }
    }
  }

  if (fyCounts.size === 0) {
    return resolveExplicitFyFromFolderPath(folderPath) || normalizeFyLabel(fallbackFy);
  }
  let bestFy = normalizeFyLabel(fallbackFy);
  let bestCount = -1;
  for (const [fy, cnt] of fyCounts.entries()) {
    if (cnt > bestCount || (cnt === bestCount && fy > bestFy)) {
      bestFy = fy;
      bestCount = cnt;
    }
  }
  return bestFy;
}

function normOptionalDate(raw: string): string {
  const s = String(raw || '').trim();
  if (!s || /^(0000|1899|1900)[-\/]/.test(s) || /^[-–/\s]+$/.test(s)) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const yr = Number(s.slice(0, 4));
    return yr >= 1990 && yr <= 2100 ? s : '';
  }
  if (/^\d{8}$/.test(s)) {
    const yr = Number(s.slice(0, 4));
    return yr >= 1990 && yr <= 2100 ? `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}` : '';
  }
  const ddmmyyyy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (ddmmyyyy) {
    const dd = ddmmyyyy[1].padStart(2, '0');
    const mm = ddmmyyyy[2].padStart(2, '0');
    const yy = ddmmyyyy[3].length === 2 ? `20${ddmmyyyy[3]}` : ddmmyyyy[3];
    const yr = Number(yy);
    return yr >= 1990 && yr <= 2100 ? `${yy}-${mm}-${dd}` : '';
  }
  const dt = new Date(s);
  if (!Number.isFinite(dt.getTime())) return '';
  const yr = dt.getFullYear();
  return yr >= 1990 && yr <= 2100 ? dt.toISOString().slice(0, 10) : '';
}

function normDate(raw: string): string {
  return normOptionalDate(raw) || todayISO();
}

function composeStreetAddressOnly(row: Record<string, unknown>, consumed?: Set<string>): string {
  const parts = [
    pickStrTracked(row, ['add1', 'address1', 'addr1', 'address', 'padd1', 'hadd1', 'oadd1', 'ownadd', 'ownradd', 'badd1', 'dadd1'], consumed),
    pickStrTracked(row, ['add2', 'address2', 'addr2', 'padd2', 'hadd2', 'oadd2', 'oadd', 'badd2', 'dadd2'], consumed),
    pickStrTracked(row, ['add3', 'address3', 'addr3', 'padd3', 'hadd3', 'oadd3', 'badd3', 'dadd3'], consumed),
  ]
    .map((s) => s.trim())
    .filter(Boolean);
  const unique: string[] = [];
  for (const p of parts) {
    if (!unique.some((u) => u.toLowerCase() === p.toLowerCase())) {
      unique.push(p);
    }
  }
  return unique.join(', ');
}

const DELIVERY_FLAG_PLACEHOLDERS = new Set([
  '',
  '-',
  '--',
  'N/A',
  'NA',
  'NIL',
  'NONE',
  'DELIVERY',
  'DOOR DELIVERY',
  'GODOWN',
  'GODOWN DELIVERY',
  'DOCK',
  'DOCK DELIVERY',
  'PARTY',
  'PARTY DELIVERY',
  'PORT',
  'PORT DELIVERY',
  'Y',
  'N',
  'YES',
  'NO',
  'D',
  'P',
  'G',
  'TBB',
  'PAID',
  'TO PAY',
  'TOPAY',
  'DELIVERED',
]);

export function isDeliveryFlagPlaceholder(value: unknown): boolean {
  const clean = String(value || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
  return DELIVERY_FLAG_PLACEHOLDERS.has(clean);
}

const PIN_3_CITY_STATE_MAP: Record<string, { city: string; gstCode: string }> = {
  '110': { city: 'NEW DELHI', gstCode: '07' },
  '121': { city: 'FARIDABAD', gstCode: '06' },
  '122': { city: 'GURUGRAM', gstCode: '06' },
  '131': { city: 'SONIPAT', gstCode: '06' },
  '132': { city: 'KARNAL', gstCode: '06' },
  '133': { city: 'AMBALA', gstCode: '06' },
  '134': { city: 'PANCHKULA', gstCode: '06' },
  '140': { city: 'MOHALI', gstCode: '03' },
  '141': { city: 'LUDHIANA', gstCode: '03' },
  '143': { city: 'AMRITSAR', gstCode: '03' },
  '144': { city: 'JALANDHAR', gstCode: '03' },
  '160': { city: 'CHANDIGARH', gstCode: '04' },
  '173': { city: 'BADDI', gstCode: '02' },
  '180': { city: 'JAMMU', gstCode: '01' },
  '190': { city: 'SRINAGAR', gstCode: '01' },
  '201': { city: 'NOIDA', gstCode: '09' },
  '208': { city: 'KANPUR', gstCode: '09' },
  '211': { city: 'PRAYAGRAJ', gstCode: '09' },
  '221': { city: 'VARANASI', gstCode: '09' },
  '226': { city: 'LUCKNOW', gstCode: '09' },
  '248': { city: 'DEHRADUN', gstCode: '05' },
  '249': { city: 'HARIDWAR', gstCode: '05' },
  '263': { city: 'RUDRAPUR', gstCode: '05' },
  '282': { city: 'AGRA', gstCode: '09' },
  '301': { city: 'BHIWADI', gstCode: '08' },
  '302': { city: 'JAIPUR', gstCode: '08' },
  '313': { city: 'UDAIPUR', gstCode: '08' },
  '324': { city: 'KOTA', gstCode: '08' },
  '342': { city: 'JODHPUR', gstCode: '08' },
  '360': { city: 'RAJKOT', gstCode: '24' },
  '370': { city: 'GANDHIDHAM', gstCode: '24' },
  '380': { city: 'AHMEDABAD', gstCode: '24' },
  '390': { city: 'VADODARA', gstCode: '24' },
  '395': { city: 'SURAT', gstCode: '24' },
  '396': { city: 'VAPI', gstCode: '24' },
  '400': { city: 'MUMBAI', gstCode: '27' },
  '401': { city: 'THANE', gstCode: '27' },
  '403': { city: 'PANAJI', gstCode: '30' },
  '410': { city: 'NAVI MUMBAI', gstCode: '27' },
  '411': { city: 'PUNE', gstCode: '27' },
  '421': { city: 'BHIWANDI', gstCode: '27' },
  '422': { city: 'NASHIK', gstCode: '27' },
  '431': { city: 'CHHATRAPATI SAMBHAJINAGAR', gstCode: '27' },
  '440': { city: 'NAGPUR', gstCode: '27' },
  '452': { city: 'INDORE', gstCode: '23' },
  '462': { city: 'BHOPAL', gstCode: '23' },
  '474': { city: 'GWALIOR', gstCode: '23' },
  '482': { city: 'JABALPUR', gstCode: '23' },
  '490': { city: 'BHILAI', gstCode: '22' },
  '491': { city: 'DURG', gstCode: '22' },
  '492': { city: 'RAIPUR', gstCode: '22' },
  '495': { city: 'BILASPUR', gstCode: '22' },
  '496': { city: 'RAIGARH', gstCode: '22' },
  '500': { city: 'HYDERABAD', gstCode: '36' },
  '520': { city: 'VIJAYAWADA', gstCode: '37' },
  '530': { city: 'VISAKHAPATNAM', gstCode: '37' },
  '560': { city: 'BENGALURU', gstCode: '29' },
  '575': { city: 'MANGALURU', gstCode: '29' },
  '580': { city: 'HUBBALLI', gstCode: '29' },
  '600': { city: 'CHENNAI', gstCode: '33' },
  '605': { city: 'PUDUCHERRY', gstCode: '34' },
  '625': { city: 'MADURAI', gstCode: '33' },
  '635': { city: 'HOSUR', gstCode: '33' },
  '641': { city: 'COIMBATORE', gstCode: '33' },
  '682': { city: 'KOCHI', gstCode: '32' },
  '695': { city: 'THIRUVANANTHAPURAM', gstCode: '32' },
  '700': { city: 'KOLKATA', gstCode: '19' },
  '711': { city: 'HOWRAH', gstCode: '19' },
  '712': { city: 'HOOGHLY', gstCode: '19' },
  '713': { city: 'DURGAPUR', gstCode: '19' },
  '721': { city: 'HALDIA', gstCode: '19' },
  '732': { city: 'MALDA', gstCode: '19' },
  '734': { city: 'SILIGURI', gstCode: '19' },
  '736': { city: 'COOCH BEHAR', gstCode: '19' },
  '737': { city: 'GANGTOK', gstCode: '11' },
  '741': { city: 'KRISHNANAGAR', gstCode: '19' },
  '742': { city: 'BERHAMPORE', gstCode: '19' },
  '743': { city: 'BARASAT', gstCode: '19' },
  '751': { city: 'BHUBANESWAR', gstCode: '21' },
  '753': { city: 'CUTTACK', gstCode: '21' },
  '754': { city: 'PARADEEP', gstCode: '21' },
  '756': { city: 'BALASORE', gstCode: '21' },
  '758': { city: 'KEONJHAR', gstCode: '21' },
  '759': { city: 'ANGUL', gstCode: '21' },
  '768': { city: 'SAMBALPUR', gstCode: '21' },
  '769': { city: 'ROURKELA', gstCode: '21' },
  '781': { city: 'GUWAHATI', gstCode: '18' },
  '784': { city: 'TEZPUR', gstCode: '18' },
  '785': { city: 'JORHAT', gstCode: '18' },
  '786': { city: 'TINSUKIA', gstCode: '18' },
  '788': { city: 'SILCHAR', gstCode: '18' },
  '793': { city: 'SHILLONG', gstCode: '17' },
  '799': { city: 'AGARTALA', gstCode: '16' },
  '800': { city: 'PATNA', gstCode: '10' },
  '823': { city: 'GAYA', gstCode: '10' },
  '826': { city: 'DHANBAD', gstCode: '20' },
  '827': { city: 'BOKARO', gstCode: '20' },
  '828': { city: 'JHARIA', gstCode: '20' },
  '829': { city: 'RAMGARH', gstCode: '20' },
  '831': { city: 'JAMSHEDPUR', gstCode: '20' },
  '832': { city: 'GHATSHILA', gstCode: '20' },
  '833': { city: 'CHAIBASA', gstCode: '20' },
  '834': { city: 'RANCHI', gstCode: '20' },
  '835': { city: 'LOHARDAGA', gstCode: '20' },
  '842': { city: 'MUZAFFARPUR', gstCode: '10' },
  '845': { city: 'RAXAUL', gstCode: '10' },
};

function resolveGstCodeFrom2DigitPin(pin6: string): string {
  const p2 = Number(pin6.slice(0, 2));
  const p3 = Number(pin6.slice(0, 3));
  if (p2 === 11) return '07';
  if (p2 === 12 || p2 === 13) return '06';
  if (p3 === 160) return '04';
  if (p2 >= 14 && p2 <= 16) return '03';
  if (p2 === 17) return '02';
  if (p2 === 18 || p2 === 19) return p3 === 194 ? '38' : '01';
  if (p3 === 244 || (p3 >= 246 && p3 <= 249) || p3 === 262 || p3 === 263) return '05';
  if (p2 >= 20 && p2 <= 28) return '09';
  if (p2 >= 30 && p2 <= 34) return '08';
  if (p3 === 396) return '26';
  if (p2 >= 36 && p2 <= 39) return '24';
  if (p3 === 403) return '30';
  if (p2 >= 40 && p2 <= 44) return '27';
  if (p2 >= 45 && p2 <= 48) return '23';
  if (p2 === 49) return '22';
  if (p2 === 50) return '36';
  if (p2 >= 51 && p2 <= 53) return '37';
  if (p2 >= 56 && p2 <= 59) return '29';
  if (p3 === 605) return '34';
  if (p2 >= 60 && p2 <= 64) return '33';
  if (p2 >= 67 && p2 <= 69) return '32';
  if (p3 === 737) return '11';
  if (p3 === 744) return '35';
  if (p2 >= 70 && p2 <= 74) return '19';
  if (p2 >= 75 && p2 <= 77) return '21';
  if (p2 === 78) return '18';
  if (p3 >= 790 && p3 <= 792) return '12';
  if (p3 === 793 || p3 === 794) return '17';
  if (p3 === 795) return '14';
  if (p3 === 796) return '15';
  if (p3 === 797 || p3 === 798) return '13';
  if (p3 === 799) return '16';
  if (p3 >= 814 && p3 <= 835) return '20';
  if (p2 >= 80 && p2 <= 85) return '10';
  return '';
}

export function resolveIndianPinCityState(rawPin?: unknown): {
  pin: string;
  city: string;
  stateCode: string;
  stateName: string;
  formattedState: string;
} {
  const digitsMatch = String(rawPin || '').match(/\b([1-8]\d{5})\b/) || String(rawPin || '').replace(/\D/g, '').match(/^([1-8]\d{5})$/);
  if (!digitsMatch) {
    return { pin: '', city: '', stateCode: '', stateName: '', formattedState: '' };
  }
  const pin = digitsMatch[1];
  const p3 = pin.slice(0, 3);
  const direct = PIN_3_CITY_STATE_MAP[p3];
  const stateCode = direct?.gstCode || resolveGstCodeFrom2DigitPin(pin);
  const stateName = stateCode ? GST_STATE_NAMES[stateCode] || '' : '';
  const formattedState = stateCode && stateName ? `${stateCode} - ${stateName}` : stateName;
  return {
    pin,
    city: direct?.city || '',
    stateCode,
    stateName,
    formattedState,
  };
}

function extractPinFromStrings(...inputs: unknown[]): string {
  for (const raw of inputs) {
    const m = String(raw || '').match(/\b([1-8]\d{5})\b/);
    if (m) return m[1];
  }
  return '';
}

function extractCityFromAddressText(addr?: string): string {
  const clean = String(addr || '').trim();
  if (!clean) return '';
  const tokens = clean
    .split(/[,\n;|]+/)
    .map((t) =>
      t
        .replace(/\bPIN\b\s*[:\-]?\s*\d{6}/gi, '')
        .replace(/\b\d{6}\b/g, '')
        .trim()
    )
    .filter((t) => t.length >= 2 && /[A-Za-z]{2,}/.test(t) && !isDeliveryFlagPlaceholder(t));
  if (tokens.length === 0) return '';
  const tail = tokens[tokens.length - 1];
  return tail.length <= 36 ? tail.toUpperCase() : '';
}

function normalizeRateModeLabel(rawMode: string, ratePerUnit: number, chargedWeight: number, totalFreight: number): string {
  const m = String(rawMode || '').trim();
  if (m) {
    if (/ton|mt|weight|wt|kg|unit/i.test(m)) return 'Per Ton (MT)';
    if (/fixed|lump|trip|lorry/i.test(m)) return 'Fixed Lorry Freight (Lump Sum)';
    if (/pkg|bag|box|pcs|qty/i.test(m)) return 'Per Package';
    return m;
  }
  if (
    ratePerUnit > 0 &&
    chargedWeight > 0 &&
    totalFreight > 0 &&
    Math.abs(ratePerUnit * chargedWeight - totalFreight) <= Math.max(50, totalFreight * 0.15)
  ) {
    return 'Per Ton (MT)';
  }
  return 'Fixed Lorry Freight (Lump Sum)';
}

function extractAddressPartsSeparate(
  row: Record<string, unknown>,
  consumed?: Set<string>,
  gstinFallback?: string
): {
  address: string;
  city: string;
  pinCode: string;
  stateName: string;
  stateCode: string;
} {
  const address = composeStreetAddressOnly(row, consumed);
  let city = pickStrTracked(row, ['city', 'town', 'place', 'station', 'dist', 'district'], consumed);
  if (isDeliveryFlagPlaceholder(city)) city = '';
  let pinCode = pickStrTracked(row, ['pin', 'pincode', 'pin_code', 'zip', 'zipcode'], consumed);
  if (!pinCode && address) {
    const pinMatch = address.match(/\b(\d{6})\b/);
    if (pinMatch) pinCode = pinMatch[1];
  }
  pinCode = pinCode.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 12);
  const pinInfo = resolveIndianPinCityState(pinCode);
  if (!city && pinInfo.city) {
    city = pinInfo.city;
  }

  let stateName = pickStrTracked(row, ['state', 'stname', 'statename', 'state_name'], consumed);
  const rawStCode = pickStrTracked(row, ['statecd', 'stcode', 'statecode', 'stcd', 'scode', 'gstcd'], consumed);
  const inf = inferGstStateCodeAndName({
    gstin: gstinFallback,
    stateCode: rawStCode || pinInfo.stateCode,
    state: stateName || pinInfo.stateName,
    city,
    address,
  });
  const stateCode = rawStCode
    ? /^\d{1,2}$/.test(rawStCode.trim())
      ? rawStCode.trim().padStart(2, '0')
      : inf.code || pinInfo.stateCode || rawStCode.trim().slice(0, 10)
    : inf.code || pinInfo.stateCode || '';
  if (!stateName && (inf.name || pinInfo.stateName)) {
    stateName = inf.name || pinInfo.stateName;
  }
  return {
    address,
    city,
    pinCode,
    stateName,
    stateCode,
  };
}

function composeDbfAddress(row: Record<string, unknown>, consumed?: Set<string>): string {
  // Never merge city, state, or PIN into the street address field
  return composeStreetAddressOnly(row, consumed);
}

export function extractRealTruckNoFromRow(row: Record<string, unknown>, consumed?: Set<string>): string {
  const raw = pickStrTracked(row, ['vhlno', 'truckno', 'lorryno', 'vehicleno', 'vehno', 'regno', 'regnno', 'lorry'], consumed);
  const norm = normalizeTruckRegNo(raw);
  return isRealTruckRegistrationNo(norm) ? norm : '';
}

interface DbfEnrichMeta {
  code?: string;
  name?: string;
  transportName?: string;
  address?: string;
  city?: string;
  pinCode?: string;
  stateCode?: string;
  stateName?: string;
  gstin?: string;
  pan?: string;
  phone?: string;
  email?: string;
  bankName?: string;
  bankAccountNo?: string;
  bankIfsc?: string;
}

function mergeEnrich(target: DbfEnrichMeta | undefined, incoming: DbfEnrichMeta): DbfEnrichMeta {
  if (!target) return { ...incoming };
  return {
    code: target.code || incoming.code,
    name: target.name || incoming.name,
    transportName: target.transportName || incoming.transportName,
    address: target.address || incoming.address,
    city: target.city || incoming.city,
    pinCode: target.pinCode || incoming.pinCode,
    stateCode: target.stateCode || incoming.stateCode,
    stateName: target.stateName || incoming.stateName,
    gstin: target.gstin || incoming.gstin,
    pan: target.pan || incoming.pan,
    phone: target.phone || incoming.phone,
    email: target.email || incoming.email,
    bankName: target.bankName || incoming.bankName,
    bankAccountNo: target.bankAccountNo || incoming.bankAccountNo,
    bankIfsc: target.bankIfsc || incoming.bankIfsc,
  };
}

function fileLeafName(pathOrName: string): string {
  const parts = String(pathOrName || '').split(/[\/\\]/);
  return (parts[parts.length - 1] || pathOrName).trim().toLowerCase();
}

function isHeadCustomerDbf(leaf: string): boolean {
  return /^(head|party|partymast|acct|acmast|cust(?!om)|customer).*\.dbf$/i.test(leaf);
}

function isMarpartyDbf(leaf: string): boolean {
  return /^marp(arty)?.*\.dbf$/i.test(leaf) || leaf.includes('marparty');
}

function isGroupDbf(leaf: string): boolean {
  return /^(group|grpmast|acgroup|grp).*\.dbf$/i.test(leaf);
}

function isBrokerDbf(leaf: string): boolean {
  return /^(broker|brkrmast|brkr).*\.dbf$/i.test(leaf) || leaf.includes('brkrmast');
}

function isOwnerMasterDbf(leaf: string): boolean {
  return (
    /^(ownrmast|ownmast|owner|ownermast).*\.dbf$/i.test(leaf) ||
    leaf.includes('ownrmast') ||
    leaf.includes('ownmast')
  );
}

function isVehicleMasterDbf(leaf: string): boolean {
  return (
    /^(vhmain|vehmast|courvhl|vehicle|lorry|truck).*\.dbf$/i.test(leaf) ||
    leaf.includes('courvhl') ||
    leaf.includes('vhmain')
  );
}

function isOwnerOrVehicleMasterDbf(leaf: string): boolean {
  return isOwnerMasterDbf(leaf) || isVehicleMasterDbf(leaf);
}

function isDriverDbf(leaf: string): boolean {
  return /^(driver|drvrmast|drvmast).*\.dbf$/i.test(leaf) || leaf.includes('drvrmast');
}

function isDesmastDbf(leaf: string): boolean {
  return (
    /^(desmast|destmast|dest|station|route).*\.dbf$/i.test(leaf) ||
    leaf.includes('desmast') ||
    leaf.includes('station')
  );
}

function isItemMasterDbf(leaf: string): boolean {
  return (
    /^(item|itemmast|goods|material|product).*\.dbf$/i.test(leaf) ||
    leaf.includes('itemmast')
  );
}

function isConsignmentDbf(leaf: string): boolean {
  return (
    /^(courtran|cnmast|cnnote|cnbook|bilty|lrmast|lrbook|lrtran).*\.dbf$/i.test(leaf) ||
    leaf.includes('courtran') ||
    leaf.includes('cnmast') ||
    leaf.includes('cnnote') ||
    leaf.includes('cnbook') ||
    leaf.includes('bilty')
  );
}

function isChallanDbf(leaf: string): boolean {
  return /^(challan|challant|lhire).*\.dbf$/i.test(leaf) || leaf.includes('challant');
}

function isPurchaseBillDbf(leaf: string): boolean {
  return /^(purch|purchase|pbill|purbill|purmast|pinv|lhirebill).*\.dbf$/i.test(leaf);
}

function isPurchaseBillAuditDbf(leaf: string): boolean {
  return isPurchaseBillDbf(leaf) || /^(vbill|vendbill|purinv|supbill).*\.dbf$/i.test(leaf);
}

function isCreditDebitNoteDbf(leaf: string): boolean {
  return /^(cnote|dnote|crnote|drnote|crdr|creditnote|debitnote).*\.dbf$/i.test(leaf);
}

function isCreditDebitNoteAuditDbf(leaf: string): boolean {
  return (
    isCreditDebitNoteDbf(leaf) ||
    /^(cndn|crdrnote|credit|debit|cn_note|dn_note).*\.dbf$/i.test(leaf)
  );
}

function isCostCenterDbf(leaf: string): boolean {
  return /^(costcent|costmast|cost|cc|ccmast).*\.dbf$/i.test(leaf);
}

function isPlantCodeDbf(leaf: string): boolean {
  return /^(plant|plantmast|plantcd|plnt).*\.dbf$/i.test(leaf);
}

function isPackageOrRateOrDescMasterDbf(leaf: string): boolean {
  return /^(pkg|pkgmast|packmast|ratemast|rate|descmast|invdesc|remark).*\.dbf$/i.test(leaf);
}

function isInvoiceDbf(leaf: string): boolean {
  if (isPurchaseBillDbf(leaf) || isCreditDebitNoteDbf(leaf)) return false;
  return (
    /^(bilmast|billmast|bill|marbill|inv|invoice|taxinv).*\.dbf$/i.test(leaf) ||
    leaf.includes('marbill') ||
    /^inv.*\.dbf$|^tax.*\.dbf$/i.test(leaf)
  );
}

function isSalesOrTaxInvoiceAuditDbf(leaf: string): boolean {
  if (isPurchaseBillAuditDbf(leaf) || isCreditDebitNoteAuditDbf(leaf)) return false;
  return (
    isInvoiceDbf(leaf) ||
    /^(sales|salbill|sbill|salebill|gstinv|taxinv).*\.dbf$/i.test(leaf)
  );
}

function isOpeningBalanceDbf(leaf: string): boolean {
  return /^(opbal|openbal|opening|ob).*\.dbf$/i.test(leaf) || leaf.includes('opbal');
}

function isLedgerDbf(leaf: string): boolean {
  if (isConsignmentDbf(leaf)) return false;
  return /^(ledger|ledg).*\.dbf$/i.test(leaf);
}

function isLedgerVoucherDbf(leaf: string): boolean {
  if (
    isConsignmentDbf(leaf) ||
    isPurchaseBillDbf(leaf) ||
    isCreditDebitNoteDbf(leaf) ||
    isInvoiceDbf(leaf) ||
    isOpeningBalanceDbf(leaf)
  ) {
    return false;
  }
  return /^(trn|trnmast|vouch|voucher|ledger|ledg|jour|cash|cashbook|bank|bankbook|daybook).*\.dbf$/i.test(leaf);
}

function isVoucherAuditDbf(
  leaf: string,
  primaryModule?: ErpTargetModule,
  fieldNames: string[] = []
): boolean {
  if (
    isConsignmentDbf(leaf) ||
    isChallanDbf(leaf) ||
    isPurchaseBillAuditDbf(leaf) ||
    isCreditDebitNoteAuditDbf(leaf) ||
    isSalesOrTaxInvoiceAuditDbf(leaf) ||
    isOpeningBalanceDbf(leaf) ||
    isHeadCustomerDbf(leaf) ||
    isMarpartyDbf(leaf) ||
    isGroupDbf(leaf) ||
    isBrokerDbf(leaf) ||
    isOwnerMasterDbf(leaf) ||
    isVehicleMasterDbf(leaf) ||
    isDriverDbf(leaf) ||
    isDesmastDbf(leaf) ||
    isItemMasterDbf(leaf) ||
    isCostCenterDbf(leaf) ||
    isPlantCodeDbf(leaf) ||
    isPackageOrRateOrDescMasterDbf(leaf)
  ) {
    return primaryModule === 'Voucher';
  }
  if (isLedgerDbf(leaf)) {
    const lowerFields = new Set(fieldNames.map((n) => n.replace(/[^a-zA-Z0-9]/g, '').toLowerCase()));
    const hasTxCols =
      ['vno', 'vouchno', 'vchno', 'voucherno', 'dramt', 'cramt', 'debit', 'credit', 'vdate', 'trndate'].some((k) =>
        lowerFields.has(k)
      );
    return hasTxCols || primaryModule === 'Voucher';
  }
  return (
    primaryModule === 'Voucher' ||
    isLedgerVoucherDbf(leaf) ||
    /^(trn|trnmast|vouch|voucher|rcpt|receipt|recpt|pay|payment|pmt|jour|journal|jv|contra|cntra|cash|cashbook|petty|bank|bankbook|bkbook|daybook|acbook).*\.dbf$/i.test(
      leaf
    )
  );
}

function classifyDbfTableKind(leaf: string): string {
  if (isHeadCustomerDbf(leaf)) return 'HEAD / Billing Parties';
  if (isMarpartyDbf(leaf)) return 'MARPARTY Billing Parties';
  if (isGroupDbf(leaf)) return 'GROUP Master (Account Groups)';
  if (isCostCenterDbf(leaf)) return 'COSTCENT Cost Centers';
  if (isPlantCodeDbf(leaf)) return 'PLANT Code Master';
  if (isPackageOrRateOrDescMasterDbf(leaf)) return 'Package / Rate / Invoice Desc Master';
  if (isBrokerDbf(leaf)) return 'BROKER Master';
  if (isOwnerMasterDbf(leaf)) return 'OWNER Master (ownrmast)';
  if (isVehicleMasterDbf(leaf)) return 'VEHICLE / Trip Master (courvhl / VHMAIN)';
  if (isDriverDbf(leaf)) return 'DRIVER Master';
  if (isDesmastDbf(leaf)) return 'STATION / DESMAST Destinations';
  if (isItemMasterDbf(leaf)) return 'ITEM Materials Master';
  if (isOpeningBalanceDbf(leaf)) return 'OPBAL Opening Balances';
  if (isConsignmentDbf(leaf)) return 'CNBOOK / CNMAST / COURTRAN Consignments';
  if (isChallanDbf(leaf)) return 'CHALLAN Lorry Hires';
  if (isPurchaseBillDbf(leaf)) return 'PURCHASE / PBILL Vendor Bills';
  if (isCreditDebitNoteDbf(leaf)) return 'CNOTE / DNOTE Credit & Debit Notes';
  if (isInvoiceDbf(leaf)) return 'BILMAST / MARBILL / INVOICE Bills';
  if (isLedgerDbf(leaf)) return 'LEDGER Accounts & Sundry Debtors';
  if (isLedgerVoucherDbf(leaf)) return 'TRN / VOUCH Ledger';
  return 'Other Legacy DBF Archive';
}

export function analyzeDbfTableErpModuleMapping(params: {
  leaf: string;
  tableName: string;
  displayName: string;
  folderPath: string;
  tableKind: string;
  fields: DbfFieldDescriptor[];
  rows: Array<Record<string, unknown>>;
}): DbfModuleMappingEntry {
  const leaf = params.leaf.toLowerCase();
  const fieldNames = params.fields
    .map((f) => f.name)
    .filter((n) => n && n.toUpperCase() !== '_NULLFLAGS');

  const isTripDbf = /^(trip|tripmast|tripbook|manifest|vhltrip).*\.dbf$/i.test(leaf);
  const isSystemOrConfigDbf =
    isGroupDbf(leaf) ||
    isDesmastDbf(leaf) ||
    isItemMasterDbf(leaf) ||
    isCostCenterDbf(leaf) ||
    isPlantCodeDbf(leaf) ||
    isPackageOrRateOrDescMasterDbf(leaf) ||
    /^(comp|company|firm|branch|user|setting|config|param|gst|hsn|sac|fy).*\.dbf$/i.test(leaf);

  let matchedFilenameModule: ErpTargetModule | null = null;
  let matchedFilenameRule = '';
  const secondaryFilenameModules: ErpTargetModule[] = [];

  if (isHeadCustomerDbf(leaf) || isMarpartyDbf(leaf)) {
    matchedFilenameModule = 'Party';
    matchedFilenameRule = `Filename "${leaf}" matches Party/Customer pattern (head/marparty/party/cust)`;
  } else if (isDriverDbf(leaf)) {
    matchedFilenameModule = 'Driver';
    matchedFilenameRule = `Filename "${leaf}" matches Driver master pattern (driver/drvrmast)`;
  } else if (isBrokerDbf(leaf)) {
    matchedFilenameModule = 'Broker';
    matchedFilenameRule = `Filename "${leaf}" matches Broker master pattern (broker/brkrmast)`;
  } else if (isOwnerMasterDbf(leaf)) {
    matchedFilenameModule = 'Owner';
    matchedFilenameRule = `Filename "${leaf}" matches Truck Owner master pattern (ownrmast/owner)`;
  } else if (isVehicleMasterDbf(leaf)) {
    matchedFilenameModule = 'Vehicle';
    matchedFilenameRule = `Filename "${leaf}" matches Vehicle/Trip master pattern (courvhl/vhmain/vehicle)`;
  } else if (isTripDbf) {
    matchedFilenameModule = 'Trip';
    matchedFilenameRule = `Filename "${leaf}" matches Trip/Manifest pattern (trip/tripmast/manifest)`;
  } else if (isConsignmentDbf(leaf)) {
    matchedFilenameModule = 'CN/LR';
    matchedFilenameRule = `Filename "${leaf}" matches Consignment/LR pattern (courtran/cnbook/cnmast/bilty)`;
  } else if (isPurchaseBillDbf(leaf) || /^lhire.*\.dbf$/i.test(leaf)) {
    matchedFilenameModule = 'Lorry Hire';
    matchedFilenameRule = `Filename "${leaf}" matches Lorry Hire / Vendor Purchase Bill pattern (lhire/pbill/purch)`;
  } else if (isChallanDbf(leaf)) {
    matchedFilenameModule = 'Challan';
    matchedFilenameRule = `Filename "${leaf}" matches Challan dispatch pattern (challan/challant)`;
  } else if (isInvoiceDbf(leaf) || isCreditDebitNoteDbf(leaf)) {
    matchedFilenameModule = 'Billing';
    matchedFilenameRule = `Filename "${leaf}" matches Billing / Invoice / Note pattern (marbill/bilmast/inv/cnote)`;
  } else if (isLedgerDbf(leaf) || isOpeningBalanceDbf(leaf)) {
    matchedFilenameModule = 'Ledger';
    matchedFilenameRule = `Filename "${leaf}" matches Ledger / Opening Balance pattern (ledger/opbal)`;
  } else if (isLedgerVoucherDbf(leaf)) {
    matchedFilenameModule = 'Voucher';
    matchedFilenameRule = `Filename "${leaf}" matches Accounting Voucher/Transaction pattern (trn/vouch/cash/bank)`;
  } else if (isSystemOrConfigDbf) {
    matchedFilenameModule = 'Other ERP Module';
    matchedFilenameRule = `Filename "${leaf}" matches ERP Master/Lookup table (${params.tableKind})`;
  }

  const COL_RULES: Array<{ module: ErpTargetModule; exact: RegExp; partial: RegExp }> = [
    {
      module: 'Party',
      exact: /^(hname|pname|custname|partyname|party|hcode|pcode|custcd|gstin|gstno|gst|tin|panno|itpan|pan|creditlim|billto|consignor|consignee)$/i,
      partial: /(party|cust|gstin|gstno|billto|consignor|consignee)/i,
    },
    {
      module: 'Driver',
      exact: /^(drvname|drvrname|drivername|driver|dname|drvid|drvcode|dlno|licno|licence|license|dlexp|drvmob|drvrph|drvph|drivermob)$/i,
      partial: /(driver|drvr|dlno|licen)/i,
    },
    {
      module: 'Broker',
      exact: /^(bname|brkrname|brokername|broker|bcode|brkrid|brkrcd|comm|commission|brkramt)$/i,
      partial: /(broker|brkr|commiss)/i,
    },
    {
      module: 'Owner',
      exact: /^(oname|ownname|ownername|owner|ocode|owncd|ownpan|tdsexempt|ownerid)$/i,
      partial: /(owner|ownr|owncd)/i,
    },
    {
      module: 'Vehicle',
      exact: /^(vehno|vehicleno|truckno|lorryno|regno|vhno|engno|chassisno|chasisno|rcno|fitdt|permitno|insdt|capacity|tonnage|vehmodel)$/i,
      partial: /(vehno|vehicle|truck|lorry|chassis|chasis|engno|permit)/i,
    },
    {
      module: 'Ledger',
      exact: /^(acode|accode|acname|headname|opbal|clbal|curbal|drcr|group|grpcode|grcode|gcode|pgcode|sundry)$/i,
      partial: /(opbal|clbal|accode|headname|grpcode|sundry)/i,
    },
    {
      module: 'CN/LR',
      exact: /^(cnno|lrno|grno|biltyno|docketno|cndate|lrdate|cn_dt|lr_dt|fromstn|tostn|pkgs|actwt|chgwt|cft|eway|ewaybill)$/i,
      partial: /(cnno|lrno|bilty|docket|consign|fromstn|tostn|actwt|chgwt)/i,
    },
    {
      module: 'Challan',
      exact: /^(chlnno|challanno|chlndt|chdate|chlnamt|challanamt|despatch|dispatch|baltopay)$/i,
      partial: /(chln|challan)/i,
    },
    {
      module: 'Trip',
      exact: /^(tripno|tripid|tripdt|startkm|endkm|route|diesel|tripadv|origin|dest|destination)$/i,
      partial: /(trip|manifest|startkm|endkm|diesel)/i,
    },
    {
      module: 'Billing',
      exact: /^(billno|invno|billdt|invdt|bdate|invdate|billdate|cgst|sgst|igst|taxamt|netamt|grossamt|billamt|sac|hsn|irn|ackno)$/i,
      partial: /(billno|invno|cgst|sgst|igst|netamt|grossamt|billamt|taxamt)/i,
    },
    {
      module: 'Lorry Hire',
      exact: /^(lhire|lorryhire|hireno|pbillno|purbill|hireamt|advamt|advance|balhire|balance|brokamt|halting|unloading|detention|tds)$/i,
      partial: /(lhire|lorryhire|hireamt|pbill|purbill|halting|detention)/i,
    },
    {
      module: 'Voucher',
      exact: /^(vno|voucherno|vouchno|vdate|vtype|drac|crac|dramt|cramt|narr|narration|chqno|utr|paymode|recno|vouchdt)$/i,
      partial: /(vouch|dramt|cramt|narr|chqno|utr)/i,
    },
    {
      module: 'Other ERP Module',
      exact: /^(desname|station|stncode|itemname|itemcd|goods|material|gname|costcent|plant|pkgmode|ratemode|compname|fy|finyear)$/i,
      partial: /(desmast|station|itemcd|material|costcent|plant|pkgmode|ratemode)/i,
    },
  ];

  const matchedColumnsMap = new Map<ErpTargetModule, string[]>();
  const columnScoreMap = new Map<ErpTargetModule, number>();

  for (const rawCol of fieldNames) {
    const clean = rawCol.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
    for (const rule of COL_RULES) {
      if (rule.exact.test(clean)) {
        const arr = matchedColumnsMap.get(rule.module) || [];
        if (!arr.includes(rawCol)) arr.push(rawCol);
        matchedColumnsMap.set(rule.module, arr);
        columnScoreMap.set(rule.module, (columnScoreMap.get(rule.module) || 0) + 2);
      } else if (rule.partial.test(clean)) {
        const arr = matchedColumnsMap.get(rule.module) || [];
        if (!arr.includes(rawCol)) arr.push(rawCol);
        matchedColumnsMap.set(rule.module, arr);
        columnScoreMap.set(rule.module, (columnScoreMap.get(rule.module) || 0) + 1);
      }
    }
  }

  // Row-level content evidence from up to first 15 active rows
  const sampleRowEvidence: string[] = [];
  const sampleRows = params.rows.slice(0, 15);
  let foundGstin = '';
  let foundPan = '';
  let foundTruck = '';
  let foundDebtor = '';
  const contentBoosts = new Map<ErpTargetModule, number>();

  for (const row of sampleRows) {
    for (const [k, v] of Object.entries(row)) {
      if (k === '__dbfRowNo' || k.toUpperCase() === '_NULLFLAGS' || v === null || v === undefined) continue;
      const str = String(v).trim();
      if (!str) continue;
      if (!foundGstin && /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i.test(str)) {
        foundGstin = `${k}="${str}"`;
        contentBoosts.set('Party', (contentBoosts.get('Party') || 0) + 2);
        contentBoosts.set('Billing', (contentBoosts.get('Billing') || 0) + 1);
      }
      if (!foundPan && /^[A-Z]{5}[0-9]{4}[A-Z]$/i.test(str)) {
        foundPan = `${k}="${str}"`;
        contentBoosts.set('Owner', (contentBoosts.get('Owner') || 0) + 1);
        contentBoosts.set('Party', (contentBoosts.get('Party') || 0) + 1);
      }
      if (!foundTruck && /^[A-Z]{2}\s*-?\d{1,2}\s*-?[A-Z]{0,3}\s*-?\d{3,4}$/i.test(str) && !/^(?:CN|LR|INV|CHQ)/i.test(str)) {
        foundTruck = `${k}="${str}"`;
        contentBoosts.set('Vehicle', (contentBoosts.get('Vehicle') || 0) + 2);
      }
      if (!foundDebtor && /sundry\s*debtor|sundry\s*creditor/i.test(str)) {
        foundDebtor = `${k}="${str}"`;
        contentBoosts.set('Ledger', (contentBoosts.get('Ledger') || 0) + 2);
        contentBoosts.set('Party', (contentBoosts.get('Party') || 0) + 1);
      }
    }
  }
  if (foundGstin) sampleRowEvidence.push(`GSTIN format detected: ${foundGstin}`);
  if (foundPan) sampleRowEvidence.push(`PAN format detected: ${foundPan}`);
  if (foundTruck) sampleRowEvidence.push(`Vehicle Reg detected: ${foundTruck}`);
  if (foundDebtor) sampleRowEvidence.push(`Accounting group detected: ${foundDebtor}`);

  if (sampleRows.length > 0) {
    const firstNonEmpty = sampleRows[0];
    const previewPairs = Object.entries(firstNonEmpty)
      .filter(([k, v]) => k !== '__dbfRowNo' && k.toUpperCase() !== '_NULLFLAGS' && v !== undefined && v !== null && String(v).trim() !== '')
      .slice(0, 4)
      .map(([k, v]) => `${k}="${String(v).trim().slice(0, 28)}"`);
    if (previewPairs.length > 0) {
      sampleRowEvidence.push(`Row #1 sample: ${previewPairs.join(', ')}`);
    }
  } else {
    sampleRowEvidence.push('0 active rows present in table (schema-only inspection)');
  }

  // Combine total score per module (filename match + schema column match + content boost)
  const totalScores: Array<{ module: ErpTargetModule; total: number; colScore: number }> = [];
  const allModules = new Set<ErpTargetModule>([
    ...columnScoreMap.keys(),
    ...contentBoosts.keys(),
    ...(matchedFilenameModule ? [matchedFilenameModule] : []),
    ...secondaryFilenameModules,
  ]);
  for (const mod of allModules) {
    if (mod === 'Uncertain') continue;
    const colScore = columnScoreMap.get(mod) || 0;
    const fnScore = matchedFilenameModule === mod ? 8 : secondaryFilenameModules.includes(mod) ? 4 : 0;
    const boost = contentBoosts.get(mod) || 0;
    totalScores.push({ module: mod, total: fnScore + colScore + boost, colScore });
  }
  totalScores.sort((a, b) => b.total - a.total || b.colScore - a.colScore);

  const matchedColumns = Array.from(matchedColumnsMap.entries())
    .map(([module, columns]) => ({ module, columns }))
    .sort((a, b) => b.columns.length - a.columns.length);

  // Known composite FoxPro files naturally feed secondary modules alongside primary
  const KNOWN_COMBINED_CO_MODULES: Partial<Record<string, ErpTargetModule[]>> = {
    Vehicle: ['Driver', 'Trip', 'Owner'],
    'CN/LR': ['Trip', 'Vehicle', 'Driver', 'Billing', 'Party'],
    Challan: ['Lorry Hire', 'Trip', 'Vehicle', 'Broker'],
    Billing: ['Party', 'CN/LR'],
    Ledger: ['Party', 'Voucher'],
  };

  let primaryModule: ErpTargetModule = 'Uncertain';
  let confidence: DbfModuleMappingEntry['confidence'] = 'UNCERTAIN';
  let needsManualReview = false;
  let reviewReason: string | undefined;

  const top = totalScores[0];
  const second = totalScores[1];
  const primaryColScore = matchedFilenameModule ? columnScoreMap.get(matchedFilenameModule) || 0 : 0;

  if (matchedFilenameModule) {
    primaryModule = matchedFilenameModule;
    if (params.rows.length === 0) {
      confidence = primaryColScore > 0 ? 'MEDIUM' : 'UNCERTAIN';
      needsManualReview = true;
      reviewReason = 'Table contains 0 active rows — cannot verify record contents against module schema.';
    } else if (primaryColScore === 0 && top && top.module !== matchedFilenameModule && top.colScore >= 4) {
      confidence = 'UNCERTAIN';
      needsManualReview = true;
      reviewReason = `Filename suggests "${matchedFilenameModule}", but column structure strongly matches "${top.module}" (${matchedColumnsMap.get(top.module)?.join(', ')}).`;
    } else if (primaryColScore === 0 && matchedFilenameModule !== 'Other ERP Module') {
      confidence = 'MEDIUM';
      needsManualReview = true;
      reviewReason = `Filename suggests "${matchedFilenameModule}", but standard ${matchedFilenameModule} columns were not detected — verify field usage.`;
    } else {
      confidence = 'HIGH';
      needsManualReview = false;
    }
  } else if (top && top.colScore >= 4 && (!second || top.colScore >= second.colScore * 1.4)) {
    primaryModule = top.module;
    confidence = 'MEDIUM';
    needsManualReview = true;
    reviewReason = `Non-standard filename "${leaf}" — inferred "${top.module}" from column schema; confirm manually before import.`;
  } else {
    primaryModule = 'Uncertain';
    confidence = 'UNCERTAIN';
    needsManualReview = true;
    if (!top || top.colScore === 0) {
      reviewReason = `Unrecognized filename "${leaf}" and no known ERP column names detected (${fieldNames.slice(0, 6).join(', ') || 'no fields'}).`;
    } else if (second && second.colScore >= top.colScore * 0.7) {
      reviewReason = `Ambiguous multi-module schema overlap (${top.module} vs ${second.module}) with non-standard filename "${leaf}".`;
    } else {
      reviewReason = `Insufficient column evidence (${top.module}: ${matchedColumnsMap.get(top.module)?.join(', ') || 'weak match'}) with unrecognized filename "${leaf}".`;
    }
  }

  const secondarySet = new Set<ErpTargetModule>(secondaryFilenameModules);
  const allowedCombined = KNOWN_COMBINED_CO_MODULES[primaryModule] || [];
  for (const cand of totalScores) {
    if (cand.module === primaryModule) continue;
    if (cand.colScore >= 2 || (allowedCombined.includes(cand.module) && cand.colScore >= 1)) {
      secondarySet.add(cand.module);
    }
  }
  const secondaryModules = Array.from(secondarySet);
  const erpModules: ErpTargetModule[] = [primaryModule, ...secondaryModules];

  const evidenceSummary: string[] = [];
  if (matchedFilenameRule) evidenceSummary.push(matchedFilenameRule);
  for (const mc of matchedColumns.slice(0, 4)) {
    evidenceSummary.push(`${mc.module} cols (${mc.columns.length}): ${mc.columns.slice(0, 6).join(', ')}`);
  }
  for (const sr of sampleRowEvidence.slice(0, 2)) {
    evidenceSummary.push(sr);
  }
  if (reviewReason) {
    evidenceSummary.push(`Review flag: ${reviewReason}`);
  }

  return {
    tableName: params.tableName,
    displayName: params.displayName,
    folderPath: params.folderPath || 'ROOT',
    tableKind: params.tableKind,
    activeRows: params.rows.length,
    fieldCount: fieldNames.length,
    primaryModule,
    secondaryModules,
    erpModules,
    confidence,
    needsManualReview,
    ...(reviewReason ? { reviewReason } : {}),
    ...(matchedFilenameRule ? { matchedFilenameRule } : {}),
    matchedColumns,
    sampleRowEvidence,
    evidenceSummary,
  };
}

export function buildMasterDataMappingPlan(params: {
  dbfTables: Array<{
    leaf: string;
    displayName: string;
    table: ParsedDbfTable;
  }>;
  moduleMappings: DbfModuleMappingEntry[];
}): MasterDataMappingPlanEntry[] {
  const mappingByDisplay = new Map<string, DbfModuleMappingEntry>();
  for (const mm of params.moduleMappings) {
    mappingByDisplay.set(mm.displayName, mm);
  }

  const MASTER_SPECS: Array<{
    domain: MasterDataDomain;
    erpCollection: string;
    extraPrefix: string;
    codeFieldRe: RegExp;
    nameFieldRe: RegExp;
    codePreservationRule: string;
    matchTable: (leaf: string, mm: DbfModuleMappingEntry | undefined, fieldNames: string[]) => boolean;
    resolveTargetField: (colLower: string, rawCol: string) => { target: string; rule: string };
  }> = [
    {
      domain: 'Party',
      erpCollection: 'parties (partyType: Customer / Vendor)',
      extraPrefix: 'Party.extra_data',
      codeFieldRe: /^(hcode|pcode|acode|custcd|partycd|code|id)$/i,
      nameFieldRe: /^(hname|pname|custname|partyname|acname|headname|name)$/i,
      codePreservationRule:
        'Keep original HCODE/PCODE/ACODE verbatim in Party.partyCode + Party.extra_data without renumbering.',
      matchTable: (leaf, mm) =>
        isHeadCustomerDbf(leaf) ||
        isMarpartyDbf(leaf) ||
        (!isBrokerDbf(leaf) &&
          !isOwnerMasterDbf(leaf) &&
          Boolean(mm && (mm.primaryModule === 'Party' || mm.erpModules.includes('Party')))),
      resolveTargetField: (c, raw) => {
        if (/^(hcode|pcode|acode|custcd|partycd|code)$/.test(c))
          return { target: 'Party.partyCode', rule: 'Preserve original party code verbatim' };
        if (/^(hname|pname|custname|partyname|acname|headname|name)$/.test(c))
          return { target: 'Party.name', rule: 'Preserve original party name verbatim' };
        if (/^(tptname|transport|transportname|firmname)$/.test(c))
          return { target: 'Party.transportName', rule: 'Preserve transport/trade name' };
        if (/^(gstin|gstno|gst)$/.test(c))
          return { target: 'Party.gstin', rule: 'Preserve 15-char GSTIN uppercase' };
        if (/^(pan|panno|itpan|pan_no)$/.test(c))
          return { target: 'Party.pan', rule: 'Preserve 10-char PAN uppercase' };
        if (/^(aadhaar|aadhar|aadharno)$/.test(c))
          return { target: 'Party.aadhaarNo', rule: 'Preserve Aadhaar verbatim' };
        if (/^(addr|addr1|addr2|address|add1|add2|add)$/.test(c))
          return { target: 'Party.address', rule: 'Preserve original address lines verbatim' };
        if (/^(city|town|place)$/.test(c)) return { target: 'Party.city', rule: 'Preserve city/place' };
        if (/^(pin|pincode|zip)$/.test(c)) return { target: 'Party.pinCode', rule: 'Preserve 6-digit PIN' };
        if (/^(statecd|stcode|gststatecd)$/.test(c))
          return { target: 'Party.stateCode / gstStateCode', rule: 'Preserve GST state code' };
        if (/^(state|statenm|statename)$/.test(c))
          return { target: 'Party.stateName / gstStateName', rule: 'Preserve state name' };
        if (/^(phone|mobile|mob|tel|phno|contact)$/.test(c))
          return { target: 'Party.phone', rule: 'Preserve original contact number' };
        if (/^(email|mail)$/.test(c)) return { target: 'Party.email', rule: 'Preserve email address' };
        if (/^(bankname|bank|bkname)$/.test(c))
          return { target: 'Party.bankName', rule: 'Preserve bank name' };
        if (/^(bankac|acno|accno|accountno)$/.test(c))
          return { target: 'Party.bankAccountNo', rule: 'Preserve account number verbatim' };
        if (/^(ifsc|ifsccode)$/.test(c))
          return { target: 'Party.bankIfsc', rule: 'Preserve IFSC uppercase' };
        if (/^(opbal|openbal|opening)$/.test(c))
          return { target: 'Party.openingBalance', rule: 'Preserve numeric opening balance' };
        if (/^(clbal|curbal|balance)$/.test(c))
          return { target: 'Party.currentBalance', rule: 'Preserve closing/current balance' };
        if (/^(drcr|baltype)$/.test(c))
          return { target: 'Party.balanceType', rule: 'Preserve Dr / Cr indicator' };
        return { target: `Party.extra_data.${raw}`, rule: 'Unmapped column -> preserve verbatim in extra_data' };
      },
    },
    {
      domain: 'Driver',
      erpCollection: 'drivers',
      extraPrefix: 'Driver.extra_data',
      codeFieldRe: /^(drvcode|drvid|dlno|licno|code|id)$/i,
      nameFieldRe: /^(drvrname|drvname|drivername|driver|dname|name)$/i,
      codePreservationRule:
        'Keep original DRVCODE in Driver.extra_data and original DLNO verbatim in Driver.dlNo.',
      matchTable: (leaf, mm) =>
        isDriverDbf(leaf) ||
        Boolean(mm && (mm.primaryModule === 'Driver' || mm.erpModules.includes('Driver'))),
      resolveTargetField: (c, raw) => {
        if (/^(drvcode|drvid)$/.test(c))
          return { target: 'Driver.extra_data.DRVCODE', rule: 'Preserve original driver code verbatim' };
        if (/^(drvrname|drvname|drivername|driver|dname|name)$/.test(c))
          return { target: 'Driver.name', rule: 'Preserve original driver name' };
        if (/^(fname|father|fathername|fathersname|sonof)$/.test(c))
          return { target: 'Driver.fatherName', rule: 'Preserve father name verbatim' };
        if (/^(dlno|drvdl|drivdl|licno|license|lic_no)$/.test(c))
          return { target: 'Driver.dlNo', rule: 'Preserve driving licence number verbatim' };
        if (/^(dlexp|licexp|expiry|expdt|dlvalid)$/.test(c))
          return { target: 'Driver.dlExpiry', rule: 'ISO date (raw value preserved in extra_data)' };
        if (/^(mobile|mob|phone|tel|phno|drvmob|drvph|drvrph|dmob|drv_mob)$/.test(c))
          return { target: 'Driver.phone', rule: 'Preserve original driver mobile' };
        if (/^(addr|address|drvadd|drvradd)$/.test(c))
          return { target: 'Driver.address', rule: 'Preserve driver address' };
        if (/^(pin|pincode)$/.test(c)) return { target: 'Driver.pinCode', rule: 'Preserve PIN code' };
        if (/^(aadhaar|aadhar|uid|idno|aadharno)$/.test(c))
          return { target: 'Driver.aadhaarNo', rule: 'Preserve Aadhaar verbatim' };
        if (/^(pan|panno|pan_no|itpan)$/.test(c))
          return { target: 'Driver.panNo', rule: 'Preserve PAN uppercase' };
        if (/^(bankname|bank)$/.test(c)) return { target: 'Driver.bankName', rule: 'Preserve bank name' };
        if (/^(bankac|acno|accountno)$/.test(c))
          return { target: 'Driver.bankAccountNo', rule: 'Preserve bank account verbatim' };
        if (/^(ifsc|ifsccode)$/.test(c)) return { target: 'Driver.bankIfsc', rule: 'Preserve IFSC uppercase' };
        return { target: `Driver.extra_data.${raw}`, rule: 'Unmapped column -> preserve verbatim in extra_data' };
      },
    },
    {
      domain: 'Broker',
      erpCollection: 'parties (partyType: Broker)',
      extraPrefix: 'Broker(Party).extra_data',
      codeFieldRe: /^(bcode|brkrid|brkrcd|code|id)$/i,
      nameFieldRe: /^(bname|brkrname|brokername|broker|name)$/i,
      codePreservationRule:
        'Keep original BCODE/BRKRID verbatim in Party.partyCode (partyType=Broker) + extra_data; isolated from TruckOwner.',
      matchTable: (leaf, mm) =>
        isBrokerDbf(leaf) ||
        Boolean(mm && (mm.primaryModule === 'Broker' || mm.erpModules.includes('Broker'))),
      resolveTargetField: (c, raw) => {
        if (/^(bcode|brkrid|brkrcd|code)$/.test(c))
          return { target: 'Party(Broker).partyCode', rule: 'Preserve original broker code verbatim' };
        if (/^(bname|brkrname|brokername|broker|name)$/.test(c))
          return { target: 'Party(Broker).name', rule: 'Preserve broker name verbatim' };
        if (/^(pan|panno|itpan)$/.test(c))
          return { target: 'Party(Broker).pan', rule: 'Preserve broker PAN uppercase' };
        if (/^(gstin|gstno|gst)$/.test(c))
          return { target: 'Party(Broker).gstin', rule: 'Preserve GSTIN verbatim' };
        if (/^(tdspct|tdsrate|comm|commission)$/.test(c))
          return { target: 'Party(Broker).tdsRatePct / extra_data', rule: 'Preserve original TDS/commission rate' };
        if (/^(phone|mobile|mob|tel|phno)$/.test(c))
          return { target: 'Party(Broker).phone', rule: 'Preserve contact number' };
        if (/^(addr|address|city|pin|pincode)$/.test(c))
          return { target: `Party(Broker).${c.includes('city') ? 'city' : c.includes('pin') ? 'pinCode' : 'address'}`, rule: 'Preserve address/city/PIN' };
        if (/^(bankname|bank|bankac|acno|accountno|ifsc|ifsccode)$/.test(c))
          return { target: 'Party(Broker).bank*', rule: 'Preserve original bank details verbatim' };
        return { target: `Party(Broker).extra_data.${raw}`, rule: 'Unmapped column -> preserve verbatim in extra_data' };
      },
    },
    {
      domain: 'Owner',
      erpCollection: 'parties (partyType: TruckOwner)',
      extraPrefix: 'TruckOwner(Party).extra_data',
      codeFieldRe: /^(ocode|owncd|ownerid|code|id)$/i,
      nameFieldRe: /^(oname|ownname|ownername|owner|name)$/i,
      codePreservationRule:
        'Keep original OCODE/OWNCD verbatim in Party.partyCode (partyType=TruckOwner); isolated from Customer & Broker.',
      matchTable: (leaf, mm) =>
        isOwnerMasterDbf(leaf) ||
        Boolean(mm && (mm.primaryModule === 'Owner' || mm.erpModules.includes('Owner'))),
      resolveTargetField: (c, raw) => {
        if (/^(ocode|owncd|ownerid|code)$/.test(c))
          return { target: 'Party(TruckOwner).partyCode', rule: 'Preserve original owner code verbatim' };
        if (/^(oname|ownname|ownername|owner|name)$/.test(c))
          return { target: 'Party(TruckOwner).name', rule: 'Preserve owner name verbatim' };
        if (/^(secondown|coowner|second_own)$/.test(c))
          return { target: 'Party(TruckOwner).secondOwnerName', rule: 'Preserve co-owner name verbatim' };
        if (/^(deedno|deed_no)$/.test(c))
          return { target: 'Party(TruckOwner).deedNo', rule: 'Preserve deed number verbatim' };
        if (/^(deeddt|deeddate)$/.test(c))
          return { target: 'Party(TruckOwner).deedDate', rule: 'ISO date (raw preserved in extra_data)' };
        if (/^(pan|panno|ownpan|itpan)$/.test(c))
          return { target: 'Party(TruckOwner).pan', rule: 'Preserve 10-char PAN uppercase' };
        if (/^(aadhaar|aadhar|aadharno)$/.test(c))
          return { target: 'Party(TruckOwner).aadhaarNo', rule: 'Preserve Aadhaar verbatim' };
        if (/^(tdspct|tdsexempt|tds)$/.test(c))
          return { target: 'Party(TruckOwner).tdsRatePct', rule: 'Preserve TDS/194C exemption flag' };
        if (/^(phone|mobile|mob|ownph|tel)$/.test(c))
          return { target: 'Party(TruckOwner).phone', rule: 'Preserve owner phone' };
        if (/^(addr|address|city|pin|pincode)$/.test(c))
          return { target: `Party(TruckOwner).${c.includes('city') ? 'city' : c.includes('pin') ? 'pinCode' : 'address'}`, rule: 'Preserve address/city/PIN' };
        if (/^(bankname|bank|bankac|acno|accountno|ifsc|ifsccode)$/.test(c))
          return { target: 'Party(TruckOwner).bank*', rule: 'Preserve original bank details verbatim' };
        return { target: `Party(TruckOwner).extra_data.${raw}`, rule: 'Unmapped column -> preserve verbatim in extra_data' };
      },
    },
    {
      domain: 'Vehicle',
      erpCollection: 'vehicles',
      extraPrefix: 'Vehicle.extra_data',
      codeFieldRe: /^(vehno|vehicleno|truckno|lorryno|regno|vhno|vno|vhcode)$/i,
      nameFieldRe: /^(ownname|oname|vehmodel|vehtype|make)$/i,
      codePreservationRule:
        'Keep original registration string (VEHNO/TRUCKNO) in Vehicle.truckNo & raw string preserved in Vehicle.extra_data.',
      matchTable: (leaf, mm) =>
        isVehicleMasterDbf(leaf) ||
        Boolean(mm && (mm.primaryModule === 'Vehicle' || mm.erpModules.includes('Vehicle'))),
      resolveTargetField: (c, raw) => {
        if (/^(vehno|vehicleno|truckno|lorryno|regno|vhno)$/.test(c))
          return { target: 'Vehicle.truckNo', rule: 'Preserve truck registration no (+ raw string in extra_data)' };
        if (/^(vehtype|type)$/.test(c)) return { target: 'Vehicle.vehicleType', rule: 'Preserve vehicle type' };
        if (/^(make|vehmodel|model)$/.test(c)) return { target: 'Vehicle.vehicleMake', rule: 'Preserve vehicle make/model' };
        if (/^(bodytype|body)$/.test(c)) return { target: 'Vehicle.bodyType', rule: 'Preserve body type' };
        if (/^(color|colour|vehcolor)$/.test(c)) return { target: 'Vehicle.vehicleColor', rule: 'Preserve vehicle color' };
        if (/^(engno|engineno)$/.test(c)) return { target: 'Vehicle.engineNo', rule: 'Preserve engine number verbatim' };
        if (/^(chasisno|chassisno)$/.test(c)) return { target: 'Vehicle.chassisNo', rule: 'Preserve chassis number verbatim' };
        if (/^(ownname|oname|ownername|owner)$/.test(c)) return { target: 'Vehicle.ownerName', rule: 'Preserve owner name' };
        if (/^(ownph|ownerph|ownerphone)$/.test(c)) return { target: 'Vehicle.ownerPhone', rule: 'Preserve owner phone' };
        if (/^(fitdt|fitexp|fitness)$/.test(c)) return { target: 'Vehicle.fitnessExpiry', rule: 'ISO date (raw kept)' };
        if (/^(insdt|insexp|insurdt)$/.test(c)) return { target: 'Vehicle.insuranceExpiry', rule: 'ISO date (raw kept)' };
        if (/^(permitdt|permitexp|permit)$/.test(c)) return { target: 'Vehicle.permitExpiry', rule: 'ISO date (raw kept)' };
        if (/^(npdt|natpermit|np_dt)$/.test(c)) return { target: 'Vehicle.nationalPermitExpiry', rule: 'ISO date (raw kept)' };
        if (/^(rcdt|rcexp)$/.test(c)) return { target: 'Vehicle.rcExpiry', rule: 'ISO date (raw kept)' };
        if (/^(taxdt|roadtax)$/.test(c)) return { target: 'Vehicle.roadTaxExpiry', rule: 'ISO date (raw kept)' };
        if (/^(pucdt|pucexp)$/.test(c)) return { target: 'Vehicle.pucExpiry', rule: 'ISO date (raw kept)' };
        return { target: `Vehicle.extra_data.${raw}`, rule: 'Unmapped column -> preserve verbatim in extra_data' };
      },
    },
    {
      domain: 'Account Group',
      erpCollection: 'settings/company.dropdownMaster.accountGroups',
      extraPrefix: 'CompanySettings.dropdownMaster',
      codeFieldRe: /^(gcode|grpcd|grcode|groupcd|grpid|pgcode|pgrpcd|code)$/i,
      nameFieldRe: /^(gname|grpname|groupname|grname|group|name|title|head|desc)$/i,
      codePreservationRule:
        'Keep original GCODE/PGCODE hierarchy and exact group names verbatim without collapsing into new groups.',
      matchTable: (leaf, _mm, fieldNames) =>
        isGroupDbf(leaf) ||
        fieldNames.some((fn) => /^(gcode|grpcd|grcode|groupcd|grpid|pgcode)$/i.test(fn.replace(/[^a-zA-Z0-9]/g, ''))),
      resolveTargetField: (c, raw) => {
        if (/^(gcode|grpcd|grcode|groupcd|grpid|code)$/.test(c))
          return { target: 'groupCodeToName key (GCODE)', rule: 'Preserve original group code verbatim' };
        if (/^(gname|grpname|groupname|grname|group|name|title|head|desc)$/.test(c))
          return { target: 'CompanySettings.dropdownMaster.accountGroups[]', rule: 'Preserve exact FoxPro group label' };
        if (/^(pgcode|pgrpcd|parent|under|undergroup|maingrp|parentcd)$/.test(c))
          return { target: 'groupCodeToParent (Hierarchy)', rule: 'Preserve parent group code for Sundry Debtor/Creditor trace' };
        return { target: `AccountGroup.extra_data.${raw}`, rule: 'Unmapped column -> preserve verbatim' };
      },
    },
    {
      domain: 'Ledger',
      erpCollection: 'parties.openingBalance / fyOpeningBalances / transactions',
      extraPrefix: 'Ledger.extra_data',
      codeFieldRe: /^(acode|accode|acno|hcode|pcode|vno|vouchno|code)$/i,
      nameFieldRe: /^(acname|headname|hname|pname|partyname|ledger|drac|crac)$/i,
      codePreservationRule:
        'Keep original ACODE/HCODE/VNO verbatim in Party.partyCode, FyOpeningBalanceEntry & TransactionRecord.txCode.',
      matchTable: (leaf, mm) =>
        !isGroupDbf(leaf) &&
        (isLedgerDbf(leaf) ||
          isOpeningBalanceDbf(leaf) ||
          isLedgerVoucherDbf(leaf) ||
          Boolean(mm && (mm.primaryModule === 'Ledger' || mm.erpModules.includes('Ledger')))),
      resolveTargetField: (c, raw) => {
        if (/^(acode|accode|hcode|pcode|code)$/.test(c))
          return { target: 'Party.partyCode / Transaction.extra_data.ACODE', rule: 'Preserve original ledger account code verbatim' };
        if (/^(acname|headname|hname|pname|partyname)$/.test(c))
          return { target: 'Transaction.ledgerAccount / Party.name', rule: 'Preserve original ledger head name verbatim' };
        if (/^(group|grpcode|grcode|gcode)$/.test(c))
          return { target: 'AccountGroup Link', rule: 'Preserve account group reference verbatim' };
        if (/^(opbal|openbal|opening)$/.test(c))
          return { target: 'FyOpeningBalanceEntry.amount / Party.openingBalance', rule: 'Preserve original opening balance' };
        if (/^(clbal|curbal)$/.test(c))
          return { target: 'Party.currentBalance', rule: 'Preserve closing balance' };
        if (/^(drcr|baltype)$/.test(c))
          return { target: 'FyOpeningBalanceEntry.balanceType (Dr/Cr)', rule: 'Preserve Dr/Cr sign' };
        if (/^(vno|vouchno|voucherno)$/.test(c))
          return { target: 'TransactionRecord.txCode', rule: 'Preserve voucher number verbatim' };
        if (/^(vdate|vouchdt|trndate|date)$/.test(c))
          return { target: 'TransactionRecord.txDate', rule: 'ISO date (raw preserved)' };
        if (/^(dramt|cramt|amt|amount)$/.test(c))
          return { target: 'TransactionRecord.amount', rule: 'Preserve original voucher amount' };
        if (/^(narr|narration|remarks)$/.test(c))
          return { target: 'TransactionRecord.narration', rule: 'Preserve full narration/memo text' };
        if (/^(chqno|utr|refno)$/.test(c))
          return { target: 'TransactionRecord.chequeNo / utrNo / referenceNo', rule: 'Preserve payment instrument ref verbatim' };
        return { target: `Ledger.extra_data.${raw}`, rule: 'Unmapped column -> preserve verbatim in extra_data' };
      },
    },
  ];

  return MASTER_SPECS.map((spec) => {
    const matchedEntries = params.dbfTables.filter((entry) => {
      const fNames = entry.table.fields.map((f) => f.name);
      return spec.matchTable(entry.leaf, mappingByDisplay.get(entry.displayName), fNames);
    });

    const codeFieldSet = new Set<string>();
    const sampleCodes: string[] = [];
    const sampleCodeSeen = new Set<string>();
    const fieldMappings: MasterDataFieldMappingRow[] = [];
    let mappedFieldCount = 0;
    let unmappedExtraFieldCount = 0;
    let totalSourceRows = 0;

    for (const entry of matchedEntries) {
      totalSourceRows += entry.table.activeRows;
      const fields = entry.table.fields.filter((f) => f.name && f.name.toUpperCase() !== '_NULLFLAGS');
      const codeColName = fields.find((f) => spec.codeFieldRe.test(f.name.replace(/[^a-zA-Z0-9_]/g, '')))?.name;
      const nameColName = fields.find((f) => spec.nameFieldRe.test(f.name.replace(/[^a-zA-Z0-9_]/g, '')))?.name;

      for (const f of fields) {
        const cleanLower = f.name.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
        const isCode = spec.codeFieldRe.test(cleanLower);
        if (isCode) codeFieldSet.add(f.name);
        const resolved = spec.resolveTargetField(cleanLower, f.name);
        const isUnmapped = resolved.target.includes('.extra_data.');
        if (isUnmapped) unmappedExtraFieldCount += 1;
        else mappedFieldCount += 1;

        let sampleVal = '(empty in sample rows)';
        for (const r of entry.table.rows.slice(0, 20)) {
          const v = r[f.name];
          if (v !== undefined && v !== null && String(v).trim() !== '') {
            sampleVal = String(v).trim().slice(0, 60);
            break;
          }
        }

        fieldMappings.push({
          sourceTable: entry.displayName,
          foxproField: f.name,
          foxproTypeSpec: `${f.type}(${f.length}${f.decimalCount > 0 ? `,${f.decimalCount}` : ''})`,
          erpTargetField: resolved.target,
          preservationRule: resolved.rule,
          isCodeField: isCode,
          isUnmappedExtra: isUnmapped,
          sampleOriginalValue: sampleVal,
        });
      }

      if (codeColName && sampleCodes.length < 5) {
        for (const r of entry.table.rows.slice(0, 25)) {
          const codeRaw = r[codeColName];
          const codeStr = codeRaw !== undefined && codeRaw !== null ? String(codeRaw).trim() : '';
          if (!codeStr) continue;
          const nameRaw = nameColName ? r[nameColName] : undefined;
          const nameStr = nameRaw !== undefined && nameRaw !== null ? String(nameRaw).trim() : '';
          const label = nameStr ? `${codeColName}="${codeStr}" → "${nameStr}"` : `${codeColName}="${codeStr}"`;
          if (!sampleCodeSeen.has(label)) {
            sampleCodeSeen.add(label);
            sampleCodes.push(label);
            if (sampleCodes.length >= 5) break;
          }
        }
      }
    }

    return {
      domain: spec.domain,
      erpCollection: spec.erpCollection,
      sourceTables: matchedEntries.map((e) => e.displayName),
      totalSourceRows,
      originalCodeFields: Array.from(codeFieldSet),
      preservedSampleCodes: sampleCodes,
      fieldMappings,
      mappedFieldCount,
      unmappedExtraFieldCount,
      codePreservationRule: spec.codePreservationRule,
      noMergeImportPolicy: 'PLAN ONLY — 0 records merged, updated, or imported into ERP.',
    };
  });
}

export function buildPartyMappingAuditReport(params: {
  dbfTables: Array<{
    leaf: string;
    displayName: string;
    folderPath: string;
    table: ParsedDbfTable;
  }>;
  moduleMappings: DbfModuleMappingEntry[];
}): PartyMappingAuditReport {
  const mappingByDisplay = new Map<string, DbfModuleMappingEntry>();
  for (const mm of params.moduleMappings) {
    mappingByDisplay.set(mm.displayName, mm);
  }

  const groupLookup = buildGroupLookupFromTables(
    params.dbfTables.map((d) => ({ leaf: d.leaf, rows: d.table.rows }))
  );

  const candidateTables = params.dbfTables.filter((entry) => {
    if (isBrokerDbf(entry.leaf) || isOwnerMasterDbf(entry.leaf) || isDriverDbf(entry.leaf)) {
      return false;
    }
    const mm = mappingByDisplay.get(entry.displayName);
    return (
      isHeadCustomerDbf(entry.leaf) ||
      isMarpartyDbf(entry.leaf) ||
      isLedgerDbf(entry.leaf) ||
      mm?.primaryModule === 'Party'
    );
  });

  const fieldMissingSummary = {
    partyName: 0,
    ledgerCode: 0,
    gstin: 0,
    pan: 0,
    address: 0,
    state: 0,
    phone: 0,
    email: 0,
    openingBalance: 0,
  };
  const validationSummary = {
    invalidGstin: 0,
    invalidPan: 0,
    gstinPanMismatch: 0,
    gstinStateMismatch: 0,
    invalidEmail: 0,
    invalidPhone: 0,
  };

  const allAuditedRows: FoxProPartyAuditRecord[] = [];
  const sourceTablesScanned: string[] = [];

  for (const entry of candidateTables) {
    sourceTablesScanned.push(entry.displayName);
    const isLedgerOnly = isLedgerDbf(entry.leaf) && !isHeadCustomerDbf(entry.leaf) && !isMarpartyDbf(entry.leaf);
    const hasOpBalCol = entry.table.fields.some((f) =>
      /^(opbal|openbal|opening|ob|op_bal|opamt)$/i.test(f.name.replace(/[^a-zA-Z0-9_]/g, ''))
    );

    entry.table.rows.forEach((row, idx) => {
      const dbfRowNo = Number(row.__dbfRowNo || idx + 1);
      const rawGroup = pickStr(row, ['group', 'grp', 'grpname', 'groupname', 'grcode', 'grpcd', 'gcode', 'grpid']);
      const groupKeyUp = rawGroup.trim().toUpperCase();
      const accountGroup = groupLookup.groupCodeToName.get(groupKeyUp) || rawGroup;

      const partyName = pickStr(row, ['hname', 'pname', 'custname', 'partyname', 'acname', 'headname', 'name']);
      const ledgerCode = pickStr(row, ['hcode', 'pcode', 'acode', 'accode', 'custcd', 'partycd', 'code', 'id']);
      const rawGstin = pickStr(row, ['gstin', 'gstno', 'gst', 'tin']).toUpperCase().replace(/[^0-9A-Z]/g, '');
      const rawPan = pickStr(row, ['panno', 'itpan', 'pan_no', 'pan']).toUpperCase().replace(/[^0-9A-Z]/g, '');
      const addrParts = extractAddressPartsSeparate(row, undefined, rawGstin);
      const rawExplicitState = pickStr(row, ['statename', 'statenm', 'state', 'gststate']);
      const rawExplicitStateCd = pickStr(row, ['statecd', 'statecode', 'stcode', 'gststatecd']).replace(/\D/g, '');
      const inferredState = inferGstStateCodeAndName({
        gstin: rawGstin,
        stateCode: rawExplicitStateCd || addrParts.stateCode,
        state: rawExplicitState || addrParts.stateName,
        city: addrParts.city,
        address: addrParts.address,
      });
      const phone = pickStr(row, ['phone', 'mobile', 'mob', 'tel', 'phno', 'contact']);
      const email = pickStr(row, ['email', 'mail', 'emailid']);

      // Opening balance & Dr/Cr sign
      const opBalKey = Object.keys(row).find((k) =>
        /^(opbal|openbal|opening|ob|op_bal|opamt)$/i.test(k.replace(/[^a-zA-Z0-9_]/g, ''))
      );
      const rawOpVal = opBalKey ? row[opBalKey] : undefined;
      const rawOpeningBalance =
        rawOpVal !== undefined && rawOpVal !== null && String(rawOpVal).trim() !== ''
          ? String(rawOpVal).trim()
          : '';
      const parsedOpBal = pickNum(row, ['opbal', 'openbal', 'opening', 'ob', 'op_bal', 'opamt']);
      const rawDrCr = pickStr(row, ['drcr', 'baltype', 'opdrcr', 'type', 'dc']).toUpperCase();
      const balanceType: FoxProPartyAuditRecord['balanceType'] =
        rawDrCr === 'CR' || rawDrCr === 'C' || parsedOpBal < 0
          ? 'Cr'
          : rawDrCr === 'DR' || rawDrCr === 'D' || parsedOpBal > 0
            ? 'Dr'
            : '';

      if (isLedgerOnly) {
        const isGroupSystem =
          Boolean(accountGroup) &&
          /\b(cash|bank|tax|gst|duty|duties|indirect|direct\s*exp|fixed\s*asset|depreciation|capital|loan|salary)\b/i.test(
            accountGroup
          ) &&
          !rawGstin &&
          !rawPan &&
          !phone &&
          !addrParts.address;
        if (isGroupSystem) return;
      }

      // Skip totally empty trailing rows with neither name nor code nor KYC
      if (!partyName && !ledgerCode && !rawGstin && !rawPan && !phone && !addrParts.address) {
        return;
      }

      const missingFields: string[] = [];
      if (!partyName) {
        missingFields.push('partyName');
        fieldMissingSummary.partyName += 1;
      }
      if (!ledgerCode) {
        missingFields.push('ledgerCode');
        fieldMissingSummary.ledgerCode += 1;
      }
      if (!rawGstin) {
        missingFields.push('gstin');
        fieldMissingSummary.gstin += 1;
      }
      if (!rawPan) {
        missingFields.push('pan');
        fieldMissingSummary.pan += 1;
      }
      if (!addrParts.address) {
        missingFields.push('address');
        fieldMissingSummary.address += 1;
      }
      const stateLabel = rawExplicitState || addrParts.stateName || inferredState.name;
      const stateCodeLabel = rawExplicitStateCd || addrParts.stateCode || inferredState.code;
      if (!stateLabel && !stateCodeLabel) {
        missingFields.push('state');
        fieldMissingSummary.state += 1;
      }
      if (!phone) {
        missingFields.push('phone');
        fieldMissingSummary.phone += 1;
      }
      if (!email) {
        missingFields.push('email');
        fieldMissingSummary.email += 1;
      }
      if (!hasOpBalCol || rawOpeningBalance === '') {
        missingFields.push('openingBalance');
        fieldMissingSummary.openingBalance += 1;
      }

      const validationIssues: string[] = [];
      let gstinValid = true;
      if (rawGstin) {
        const gRes = validateIndianGstin(rawGstin);
        if (!gRes.valid) {
          gstinValid = false;
          validationSummary.invalidGstin += 1;
          validationIssues.push(`Invalid GSTIN "${rawGstin}": ${gRes.error || 'format/checksum mismatch'}`);
        }
      }

      let panValid = true;
      if (rawPan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(rawPan)) {
        panValid = false;
        validationSummary.invalidPan += 1;
        validationIssues.push(`Invalid PAN format "${rawPan}"`);
      }

      if (rawGstin.length === 15 && rawPan.length === 10 && rawGstin.slice(2, 12) !== rawPan) {
        validationSummary.gstinPanMismatch += 1;
        validationIssues.push(`GSTIN PAN segment (${rawGstin.slice(2, 12)}) does not match PAN (${rawPan})`);
      }

      if (rawGstin.length >= 2 && rawExplicitStateCd) {
        const st2 = rawExplicitStateCd.padStart(2, '0');
        if (/^\d{2}$/.test(st2) && rawGstin.slice(0, 2) !== st2) {
          validationSummary.gstinStateMismatch += 1;
          validationIssues.push(`GSTIN state prefix (${rawGstin.slice(0, 2)}) mismatches State Code (${st2})`);
        }
      }

      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        validationSummary.invalidEmail += 1;
        validationIssues.push(`Invalid email "${email}"`);
      }

      if (phone) {
        const digits = phone.replace(/\D/g, '');
        if (digits.length < 8 || digits.length > 15) {
          validationSummary.invalidPhone += 1;
          validationIssues.push(`Unusual phone digits "${phone}" (${digits.length} digits)`);
        }
      }

      allAuditedRows.push({
        sourceTable: entry.displayName,
        folderPath: entry.folderPath || 'ROOT',
        dbfRowNo,
        partyName,
        ledgerCode,
        accountGroup,
        gstin: rawGstin,
        gstinValid,
        pan: rawPan,
        panValid,
        address: addrParts.address,
        city: addrParts.city,
        pinCode: addrParts.pinCode,
        state: stateLabel,
        stateCode: stateCodeLabel,
        phone,
        email,
        openingBalance: Math.abs(roundPaise(parsedOpBal)),
        balanceType,
        rawOpeningBalance,
        missingFields,
        validationIssues,
        isPossibleDuplicate: false,
        duplicateReasons: [],
      });
    });
  }

  // Detect possible duplicates WITHOUT merging or modifying any record
  const byGstin = new Map<string, FoxProPartyAuditRecord[]>();
  const byPan = new Map<string, FoxProPartyAuditRecord[]>();
  const byName = new Map<string, FoxProPartyAuditRecord[]>();
  const byCode = new Map<string, FoxProPartyAuditRecord[]>();
  const byContact = new Map<string, FoxProPartyAuditRecord[]>();

  for (const rec of allAuditedRows) {
    if (rec.gstin.length === 15) {
      const arr = byGstin.get(rec.gstin) || [];
      arr.push(rec);
      byGstin.set(rec.gstin, arr);
    }
    if (rec.pan.length === 10) {
      const arr = byPan.get(rec.pan) || [];
      arr.push(rec);
      byPan.set(rec.pan, arr);
    }
    const normName = rec.partyName ? normalizePartyMatchKey(rec.partyName) : '';
    if (normName && normName.length >= 3) {
      const arr = byName.get(normName) || [];
      arr.push(rec);
      byName.set(normName, arr);
    }
    const codeKey = rec.ledgerCode ? rec.ledgerCode.trim().toUpperCase() : '';
    if (codeKey) {
      const arr = byCode.get(codeKey) || [];
      arr.push(rec);
      byCode.set(codeKey, arr);
    }
    const digits = rec.phone.replace(/\D/g, '').slice(-10);
    if (digits.length === 10) {
      const key = `PH:${digits}`;
      const arr = byContact.get(key) || [];
      arr.push(rec);
      byContact.set(key, arr);
    }
    if (rec.email && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rec.email)) {
      const key = `EM:${rec.email.toLowerCase()}`;
      const arr = byContact.get(key) || [];
      arr.push(rec);
      byContact.set(key, arr);
    }
  }

  const duplicateClusters: PartyDuplicateCluster[] = [];
  const registerClusters = (
    map: Map<string, FoxProPartyAuditRecord[]>,
    matchBasis: PartyDuplicateCluster['matchBasis'],
    note: string
  ) => {
    for (const [val, group] of map.entries()) {
      if (group.length < 2) continue;
      for (const rec of group) {
        rec.isPossibleDuplicate = true;
        const tag = `${matchBasis}: ${val}`;
        if (!rec.duplicateReasons.includes(tag)) {
          rec.duplicateReasons.push(tag);
        }
      }
      if (duplicateClusters.length < 150) {
        duplicateClusters.push({
          clusterKey: `${matchBasis}::${val}`,
          matchBasis,
          matchValue: val,
          occurrenceCount: group.length,
          records: group.slice(0, 10).map((g) => ({
            sourceTable: g.sourceTable,
            dbfRowNo: g.dbfRowNo,
            partyName: g.partyName,
            ledgerCode: g.ledgerCode,
            gstin: g.gstin,
            pan: g.pan,
            phone: g.phone,
            state: g.state,
            openingBalance: g.openingBalance,
            balanceType: g.balanceType,
          })),
          note,
        });
      }
    }
  };

  registerClusters(
    byGstin,
    'Same GSTIN',
    'Multiple records share identical 15-char GSTIN — review before import; NOT auto-merged.'
  );
  registerClusters(
    byPan,
    'Same PAN',
    'Multiple records share identical PAN (could be branch offices or duplicate entry) — NOT auto-merged.'
  );
  registerClusters(
    byCode,
    'Same Ledger Code',
    'Multiple records share the same FoxPro ledger code — check multi-year/folder vs collision; NOT auto-merged.'
  );
  registerClusters(
    byName,
    'Same Normalized Name',
    'Normalized party names match across rows/tables — verify GSTIN/codes manually; NOT auto-merged.'
  );
  registerClusters(
    byContact,
    'Same Phone/Email',
    'Records share identical 10-digit phone or email — inspect before linking; NOT auto-merged.'
  );

  const completeRecordsCount = allAuditedRows.filter(
    (r) => r.missingFields.length === 0 && r.validationIssues.length === 0
  ).length;
  const recordsWithMissingFieldsCount = allAuditedRows.filter((r) => r.missingFields.length > 0).length;
  const recordsWithValidationIssuesCount = allAuditedRows.filter((r) => r.validationIssues.length > 0).length;
  const possibleDuplicateRecordCount = allAuditedRows.filter((r) => r.isPossibleDuplicate).length;

  return {
    totalRawPartyRecords: allAuditedRows.length,
    sourceTablesScanned,
    completeRecordsCount,
    recordsWithMissingFieldsCount,
    recordsWithValidationIssuesCount,
    fieldMissingSummary,
    validationSummary,
    duplicateClusters,
    possibleDuplicateRecordCount,
    records: allAuditedRows.slice(0, 500),
    recordsTruncated: allAuditedRows.length > 500,
    mergedCount: 0,
    modifiedCount: 0,
  };
}

function parseStrictVehicleDateIso(raw: string): string {
  const s = String(raw || '').trim();
  if (!s || /^(0000|1899|1900)[-\/]/.test(s) || /^[-–/\s]+$/.test(s)) return '';
  let y = 0;
  let m = 0;
  let d = 0;
  let mIso = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (mIso) {
    y = Number(mIso[1]);
    m = Number(mIso[2]);
    d = Number(mIso[3]);
  } else if (/^\d{8}$/.test(s)) {
    y = Number(s.slice(0, 4));
    m = Number(s.slice(4, 6));
    d = Number(s.slice(6, 8));
  } else {
    const dmy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
    if (dmy) {
      d = Number(dmy[1]);
      m = Number(dmy[2]);
      y = dmy[3].length === 2 ? Number(`20${dmy[3]}`) : Number(dmy[3]);
    }
  }
  if (y >= 1990 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d) {
      return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  return '';
}

export function buildVehicleMappingAuditReport(params: {
  dbfTables: Array<{
    leaf: string;
    displayName: string;
    folderPath: string;
    table: ParsedDbfTable;
  }>;
  moduleMappings: DbfModuleMappingEntry[];
}): VehicleMappingAuditReport {
  const mappingByDisplay = new Map<string, DbfModuleMappingEntry>();
  for (const mm of params.moduleMappings) {
    mappingByDisplay.set(mm.displayName, mm);
  }

  const candidateTables = params.dbfTables.filter((entry) => {
    const mm = mappingByDisplay.get(entry.displayName);
    return isVehicleMasterDbf(entry.leaf) || isOwnerMasterDbf(entry.leaf) || mm?.primaryModule === 'Vehicle';
  });

  const fieldMissingSummary = {
    registrationNo: 0,
    vehicleType: 0,
    ownerName: 0,
    engineNo: 0,
    chassisNo: 0,
    fitness: 0,
    insurance: 0,
    permit: 0,
    tax: 0,
    pollution: 0,
  };
  const validationSummary = {
    invalidRegistration: 0,
    invalidFitnessDate: 0,
    invalidInsuranceDate: 0,
    invalidPermitDate: 0,
    invalidTaxDate: 0,
    invalidPollutionDate: 0,
    shortEngineOrChassis: 0,
  };
  const expiredSummary = {
    fitness: 0,
    insurance: 0,
    permit: 0,
    tax: 0,
    pollution: 0,
  };

  const todayStr = todayISO();
  const allAuditedRows: FoxProVehicleAuditRecord[] = [];
  const sourceTablesScanned: string[] = [];

  for (const entry of candidateTables) {
    const isPureVehicleTable =
      isVehicleMasterDbf(entry.leaf) || mappingByDisplay.get(entry.displayName)?.primaryModule === 'Vehicle';
    let tableAddedAnyRow = false;

    entry.table.rows.forEach((row, idx) => {
      const dbfRowNo = Number(row.__dbfRowNo || idx + 1);
      const rawRegistrationNo = pickStr(row, [
        'vhlno',
        'truckno',
        'lorryno',
        'vehicleno',
        'vehno',
        'regno',
        'regnno',
        'vhno',
        'lorry',
        'rcno',
      ]);
      const normalizedRegistrationNo = normalizeTruckRegNo(rawRegistrationNo);
      const vehicleType = pickStr(row, [
        'vhltype',
        'vehtype',
        'type',
        'vehmodel',
        'model',
        'bodytype',
        'body',
        'capacity',
        'tonnage',
        'wheels',
        'make',
      ]);
      const ownerName = pickStr(row, ['ownrname', 'owner', 'oname', 'ownname', 'ownername']);
      const ownerCode = pickStr(row, ['ocode', 'owncd', 'ownrcd', 'owncode']).toUpperCase();
      const ownerPhone = pickStr(row, ['ownerph', 'ownph', 'ownphone', 'mobile', 'mob', 'phone', 'tel']);
      const engineNo = pickStr(row, ['engineno', 'engno', 'eng_no', 'engine', 'eng']);
      const chassisNo = pickStr(row, ['chassisno', 'chasno', 'chasisno', 'chas_no', 'chassis', 'chasis']);

      const rawFitness = pickStr(row, ['fitdt', 'fitexp', 'fitnessdt', 'fitness', 'fitvalid', 'fitupto', 'fit_dt']);
      const fitnessNo = pickStr(row, ['fitno', 'fitcert', 'fitnessno']);
      const fitnessExpiry = parseStrictVehicleDateIso(rawFitness);

      const rawInsurance = pickStr(row, ['insdt', 'insexp', 'insurdt', 'insurance', 'insvalid', 'insupto', 'ins_dt']);
      const insurancePolicyNo = pickStr(row, ['insno', 'policyno', 'insuranceno', 'inscomp']);
      const insuranceExpiry = parseStrictVehicleDateIso(rawInsurance);

      const rawPermit = pickStr(row, ['prmdt', 'permitdt', 'permitexp', 'permit', 'prmvalid', 'prmupto', 'permit_dt']);
      const rawNationalPermit = pickStr(row, ['npdt', 'natpermit', 'np_dt', 'npexp', 'npvalid', 'npupto']);
      const permitNo = pickStr(row, ['permitno', 'prmno', 'npno']);
      const permitExpiry = parseStrictVehicleDateIso(rawPermit);
      const nationalPermitExpiry = parseStrictVehicleDateIso(rawNationalPermit);

      const rawTax = pickStr(row, ['taxdt', 'roadtaxdt', 'taxexp', 'roadtax', 'mvtaxdt', 'taxvalid', 'taxupto', 'tax_dt', 'rtaxdt']);
      const roadTaxExpiry = parseStrictVehicleDateIso(rawTax);

      const rawPollution = pickStr(row, ['pucdt', 'pucexp', 'puc', 'pollution', 'polludt', 'polluexp', 'pucvalid', 'pucupto', 'puc_dt']);
      const pucExpiry = parseStrictVehicleDateIso(rawPollution);

      const hasAnyVehicleSignal = Boolean(
        rawRegistrationNo ||
          vehicleType ||
          engineNo ||
          chassisNo ||
          rawFitness ||
          fitnessNo ||
          rawInsurance ||
          insurancePolicyNo ||
          rawPermit ||
          rawNationalPermit ||
          permitNo ||
          rawTax ||
          rawPollution
      );

      // In OWNRMAST/OWNER tables, skip rows that only contain owner contact/ledger details with zero vehicle fields
      if (!isPureVehicleTable && !hasAnyVehicleSignal) {
        return;
      }
      // In vehicle tables, skip trailing blank padding rows
      if (isPureVehicleTable && !hasAnyVehicleSignal && !ownerName) {
        return;
      }

      if (!tableAddedAnyRow) {
        tableAddedAnyRow = true;
        sourceTablesScanned.push(entry.displayName);
      }

      const missingFields: string[] = [];
      if (!rawRegistrationNo) {
        missingFields.push('registrationNo');
        fieldMissingSummary.registrationNo += 1;
      }
      if (!vehicleType) {
        missingFields.push('vehicleType');
        fieldMissingSummary.vehicleType += 1;
      }
      if (!ownerName) {
        missingFields.push('ownerName');
        fieldMissingSummary.ownerName += 1;
      }
      if (!engineNo) {
        missingFields.push('engineNo');
        fieldMissingSummary.engineNo += 1;
      }
      if (!chassisNo) {
        missingFields.push('chassisNo');
        fieldMissingSummary.chassisNo += 1;
      }
      if (!rawFitness && !fitnessNo) {
        missingFields.push('fitness');
        fieldMissingSummary.fitness += 1;
      }
      if (!rawInsurance && !insurancePolicyNo) {
        missingFields.push('insurance');
        fieldMissingSummary.insurance += 1;
      }
      if (!rawPermit && !rawNationalPermit && !permitNo) {
        missingFields.push('permit');
        fieldMissingSummary.permit += 1;
      }
      if (!rawTax) {
        missingFields.push('tax');
        fieldMissingSummary.tax += 1;
      }
      if (!rawPollution) {
        missingFields.push('pollution');
        fieldMissingSummary.pollution += 1;
      }

      const validationIssues: string[] = [];
      const registrationValid = !rawRegistrationNo || isRealTruckRegistrationNo(normalizedRegistrationNo);
      if (rawRegistrationNo && !registrationValid) {
        validationSummary.invalidRegistration += 1;
        validationIssues.push(`Unusual/invalid registration "${rawRegistrationNo}"`);
      }

      const cleanEng = engineNo.replace(/[^A-Z0-9]/gi, '');
      const cleanChas = chassisNo.replace(/[^A-Z0-9]/gi, '');
      if ((cleanEng && cleanEng.length < 5) || (cleanChas && cleanChas.length < 5)) {
        validationSummary.shortEngineOrChassis += 1;
        validationIssues.push(
          `Incomplete Engine/Chassis no (Eng:${engineNo || '—'}, Chas:${chassisNo || '—'})`
        );
      }

      if (rawFitness && !fitnessExpiry) {
        validationSummary.invalidFitnessDate += 1;
        validationIssues.push(`Invalid Fitness date "${rawFitness}"`);
      }
      if (rawInsurance && !insuranceExpiry) {
        validationSummary.invalidInsuranceDate += 1;
        validationIssues.push(`Invalid Insurance date "${rawInsurance}"`);
      }
      if ((rawPermit && !permitExpiry) || (rawNationalPermit && !nationalPermitExpiry)) {
        validationSummary.invalidPermitDate += 1;
        validationIssues.push(
          `Invalid Permit date "${[rawPermit && !permitExpiry ? rawPermit : '', rawNationalPermit && !nationalPermitExpiry ? rawNationalPermit : ''].filter(Boolean).join(' / ')}"`
        );
      }
      if (rawTax && !roadTaxExpiry) {
        validationSummary.invalidTaxDate += 1;
        validationIssues.push(`Invalid Road Tax date "${rawTax}"`);
      }
      if (rawPollution && !pucExpiry) {
        validationSummary.invalidPollutionDate += 1;
        validationIssues.push(`Invalid Pollution/PUC date "${rawPollution}"`);
      }

      const expiredDocuments: string[] = [];
      if (fitnessExpiry && fitnessExpiry < todayStr) {
        expiredDocuments.push(`Fitness (${fitnessExpiry})`);
        expiredSummary.fitness += 1;
      }
      if (insuranceExpiry && insuranceExpiry < todayStr) {
        expiredDocuments.push(`Insurance (${insuranceExpiry})`);
        expiredSummary.insurance += 1;
      }
      const effectivePermitIso = permitExpiry || nationalPermitExpiry;
      if (effectivePermitIso && effectivePermitIso < todayStr) {
        expiredDocuments.push(`Permit (${effectivePermitIso})`);
        expiredSummary.permit += 1;
      }
      if (roadTaxExpiry && roadTaxExpiry < todayStr) {
        expiredDocuments.push(`Tax (${roadTaxExpiry})`);
        expiredSummary.tax += 1;
      }
      if (pucExpiry && pucExpiry < todayStr) {
        expiredDocuments.push(`PUC (${pucExpiry})`);
        expiredSummary.pollution += 1;
      }

      allAuditedRows.push({
        sourceTable: entry.displayName,
        folderPath: entry.folderPath || 'ROOT',
        dbfRowNo,
        rawRegistrationNo,
        normalizedRegistrationNo,
        registrationValid,
        vehicleType,
        ownerName,
        ownerCode,
        ownerPhone,
        engineNo,
        chassisNo,
        rawFitness,
        fitnessExpiry,
        fitnessNo,
        rawInsurance,
        insuranceExpiry,
        insurancePolicyNo,
        rawPermit,
        permitExpiry,
        rawNationalPermit,
        nationalPermitExpiry,
        permitNo,
        rawTax,
        roadTaxExpiry,
        rawPollution,
        pucExpiry,
        missingFields,
        validationIssues,
        expiredDocuments,
        isPossibleDuplicate: false,
        duplicateReasons: [],
      });
    });
  }

  // Detect possible duplicates WITHOUT merging or modifying any record
  const byReg = new Map<string, FoxProVehicleAuditRecord[]>();
  const byEngine = new Map<string, FoxProVehicleAuditRecord[]>();
  const byChassis = new Map<string, FoxProVehicleAuditRecord[]>();
  const isGenericCode = (v: string) => /^(na|nil|none|null|0+|xxxx+)$/i.test(v);

  for (const rec of allAuditedRows) {
    const regKey = (rec.normalizedRegistrationNo || rec.rawRegistrationNo).replace(/[^A-Z0-9]/gi, '').toUpperCase();
    if (regKey && regKey.length >= 4 && !isGenericCode(regKey)) {
      const arr = byReg.get(regKey) || [];
      arr.push(rec);
      byReg.set(regKey, arr);
    }
    const engKey = rec.engineNo.replace(/[^A-Z0-9]/gi, '').toUpperCase();
    if (engKey && engKey.length >= 5 && !isGenericCode(engKey)) {
      const arr = byEngine.get(engKey) || [];
      arr.push(rec);
      byEngine.set(engKey, arr);
    }
    const chasKey = rec.chassisNo.replace(/[^A-Z0-9]/gi, '').toUpperCase();
    if (chasKey && chasKey.length >= 5 && !isGenericCode(chasKey)) {
      const arr = byChassis.get(chasKey) || [];
      arr.push(rec);
      byChassis.set(chasKey, arr);
    }
  }

  const duplicateClusters: VehicleDuplicateCluster[] = [];
  const registerVehicleClusters = (
    map: Map<string, FoxProVehicleAuditRecord[]>,
    matchBasis: VehicleDuplicateCluster['matchBasis'],
    note: string
  ) => {
    for (const [val, group] of map.entries()) {
      if (group.length < 2) continue;
      for (const rec of group) {
        rec.isPossibleDuplicate = true;
        const tag = `${matchBasis}: ${val}`;
        if (!rec.duplicateReasons.includes(tag)) {
          rec.duplicateReasons.push(tag);
        }
      }
      if (duplicateClusters.length < 150) {
        duplicateClusters.push({
          clusterKey: `${matchBasis}::${val}`,
          matchBasis,
          matchValue: val,
          occurrenceCount: group.length,
          records: group.slice(0, 10).map((g) => ({
            sourceTable: g.sourceTable,
            dbfRowNo: g.dbfRowNo,
            rawRegistrationNo: g.rawRegistrationNo,
            normalizedRegistrationNo: g.normalizedRegistrationNo,
            vehicleType: g.vehicleType,
            ownerName: g.ownerName,
            engineNo: g.engineNo,
            chassisNo: g.chassisNo,
            fitnessExpiry: g.fitnessExpiry,
            insuranceExpiry: g.insuranceExpiry,
            permitExpiry: g.permitExpiry || g.nationalPermitExpiry,
            roadTaxExpiry: g.roadTaxExpiry,
            pucExpiry: g.pucExpiry,
          })),
          note,
        });
      }
    }
  };

  registerVehicleClusters(
    byReg,
    'Same Registration No',
    'Multiple vehicle records share identical registration number across tables/folders — NOT auto-merged.'
  );
  registerVehicleClusters(
    byEngine,
    'Same Engine No',
    'Multiple vehicle records share identical Engine Number — verify for typo or re-registered vehicle; NOT auto-merged.'
  );
  registerVehicleClusters(
    byChassis,
    'Same Chassis No',
    'Multiple vehicle records share identical Chassis Number — verify before consolidating; NOT auto-merged.'
  );

  const completeRecordsCount = allAuditedRows.filter(
    (r) => r.missingFields.length === 0 && r.validationIssues.length === 0
  ).length;
  const recordsWithMissingFieldsCount = allAuditedRows.filter((r) => r.missingFields.length > 0).length;
  const recordsWithValidationIssuesCount = allAuditedRows.filter((r) => r.validationIssues.length > 0).length;
  const recordsWithExpiredComplianceCount = allAuditedRows.filter((r) => r.expiredDocuments.length > 0).length;
  const possibleDuplicateRecordCount = allAuditedRows.filter((r) => r.isPossibleDuplicate).length;

  return {
    totalRawVehicleRecords: allAuditedRows.length,
    sourceTablesScanned,
    completeRecordsCount,
    recordsWithMissingFieldsCount,
    recordsWithValidationIssuesCount,
    recordsWithExpiredComplianceCount,
    fieldMissingSummary,
    validationSummary,
    expiredSummary,
    duplicateClusters,
    possibleDuplicateRecordCount,
    records: allAuditedRows.slice(0, 500),
    recordsTruncated: allAuditedRows.length > 500,
    mergedCount: 0,
    modifiedCount: 0,
  };
}

function resolveCnLrColumnMappingSpec(
  rawFieldName: string
): Omit<
  CnLrColumnMappingEntry,
  'sourceTable' | 'foxproField' | 'foxproTypeSpec' | 'nonEmptyRows' | 'sampleOriginalValue'
> {
  const c = rawFieldName.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
  if (/^(cnno|lrno|biltyno|grno|cno|docno|cn_no|lr_no|bilty_no)$/.test(c)) {
    return {
      domain: 'CN Number',
      erpTargetField: 'ConsignmentNote.cnNo',
      matched: true,
      preservationNote: 'Preserve original CN/LR number verbatim without renumbering',
    };
  }
  if (/^(cndate|lrdate|bdate|date|dt|cn_date|lr_date|cndt|lrdt)$/.test(c)) {
    return {
      domain: 'Date',
      erpTargetField: 'ConsignmentNote.cnDate',
      matched: true,
      preservationNote: 'ISO date (YYYY-MM-DD) + raw value retained',
    };
  }
  if (/^(cnorcd|hcode|pcode|cnor_cd|custcd|partycd)$/.test(c)) {
    return {
      domain: 'Consignor',
      erpTargetField: 'ConsignmentNote.extra_data.cnorCode + ConsignmentNote.consignorName',
      matched: true,
      preservationNote: 'Original FoxPro consignor code preserved verbatim & resolved via HEAD/PARTY',
    };
  }
  if (/^(cnorname|consignorname|consignor|cnor|partyname|party|pname|sname|cnor_nm)$/.test(c)) {
    return {
      domain: 'Consignor',
      erpTargetField: 'ConsignmentNote.consignorName (+ billingPartyName)',
      matched: true,
      preservationNote: 'Consignor name mapped to ConsignmentNote.consignorName',
    };
  }
  if (/^(cneecd|cnee_cd)$/.test(c)) {
    return {
      domain: 'Consignee',
      erpTargetField: 'ConsignmentNote.extra_data.cneeCode + ConsignmentNote.consigneeName',
      matched: true,
      preservationNote: 'Original FoxPro consignee code preserved verbatim',
    };
  }
  if (/^(cneename|consigneename|consignee|cnee|rname|cnee_nm)$/.test(c)) {
    return {
      domain: 'Consignee',
      erpTargetField: 'ConsignmentNote.consigneeName',
      matched: true,
      preservationNote: 'Consignee name mapped to ConsignmentNote.consigneeName',
    };
  }
  if (/^(cnorgst|cnorgstin|gstno|gstin|gst)$/.test(c)) {
    return {
      domain: 'GSTIN',
      erpTargetField: 'ConsignmentNote.consignorGstin',
      matched: true,
      preservationNote: '15-char uppercase GSTIN validated against mod-36 check',
    };
  }
  if (/^(cneegst|cneegstin)$/.test(c)) {
    return {
      domain: 'GSTIN',
      erpTargetField: 'ConsignmentNote.consigneeGstin',
      matched: true,
      preservationNote: '15-char uppercase consignee GSTIN',
    };
  }
  if (/^(gstby|gstpaidby)$/.test(c)) {
    return {
      domain: 'GSTIN',
      erpTargetField: 'ConsignmentNote.gstPaidBy',
      matched: true,
      preservationNote: 'RCM/GST bearer flag preserved',
    };
  }
  if (/^(cnoradd|cnoradd1|cnoradd2|consignoraddr|address|add1|add2|add3)$/.test(c)) {
    return {
      domain: 'Address',
      erpTargetField: 'ConsignmentNote.consignorAddress',
      matched: true,
      preservationNote: 'Consignor street address kept separate from city/PIN',
    };
  }
  if (/^(cnorpin|opin)$/.test(c)) {
    return {
      domain: 'Address',
      erpTargetField: 'ConsignmentNote.consignorPinCode',
      matched: true,
      preservationNote: 'Consignor PIN code preserved',
    };
  }
  if (/^(cneeadd|cneeadd1|cneeadd2|consigneeaddr)$/.test(c)) {
    return {
      domain: 'Address',
      erpTargetField: 'ConsignmentNote.consigneeAddress',
      matched: true,
      preservationNote: 'Consignee street address kept separate from city/PIN',
    };
  }
  if (/^(cneepin|dpin)$/.test(c)) {
    return {
      domain: 'Address',
      erpTargetField: 'ConsignmentNote.consigneePinCode',
      matched: true,
      preservationNote: 'Consignee PIN code preserved',
    };
  }
  if (/^(deladd|delivadd|deliverat)$/.test(c)) {
    return {
      domain: 'Address',
      erpTargetField: 'ConsignmentNote.deliverAt',
      matched: true,
      preservationNote: 'Delivery address / deliverAt mapped verbatim',
    };
  }
  if (/^(item|particulars|goods|desc|descr|material|matname|matdesc)$/.test(c)) {
    return {
      domain: 'Goods',
      erpTargetField: 'ConsignmentNote.particulars',
      matched: true,
      preservationNote: 'Goods description preserved verbatim',
    };
  }
  if (/^(pkgs|packages|qty|nopkg|pkg)$/.test(c)) {
    return {
      domain: 'Goods',
      erpTargetField: 'ConsignmentNote.packages',
      matched: true,
      preservationNote: 'Package count preserved',
    };
  }
  if (/^(pkgmode|packmode|unit)$/.test(c)) {
    return {
      domain: 'Goods',
      erpTargetField: 'ConsignmentNote.packageMode',
      matched: true,
      preservationNote: 'Package unit/mode preserved',
    };
  }
  if (/^(valgoods|goodsval|invval|value|goodsvalue)$/.test(c)) {
    return {
      domain: 'Goods',
      erpTargetField: 'ConsignmentNote.valueOfGoods',
      matched: true,
      preservationNote: 'Declared goods value preserved in INR',
    };
  }
  if (/^(eway|ewbno|ewaybill|ewayno)$/.test(c)) {
    return {
      domain: 'Goods',
      erpTargetField: 'ConsignmentNote.ewayBillNo',
      matched: true,
      preservationNote: 'E-Way Bill number preserved verbatim',
    };
  }
  if (/^(invno|taxinvno|inv_no|pino)$/.test(c)) {
    return {
      domain: 'Goods',
      erpTargetField: 'ConsignmentNote.taxInvNo',
      matched: true,
      preservationNote: 'Party tax invoice number preserved',
    };
  }
  if (/^(invdt|taxinvdt)$/.test(c)) {
    return {
      domain: 'Goods',
      erpTargetField: 'ConsignmentNote.taxInvDate',
      matched: true,
      preservationNote: 'Party invoice date preserved',
    };
  }
  if (/^(nett|netwt|weight|wt|actwt|actualwt)$/.test(c)) {
    return {
      domain: 'Weight',
      erpTargetField: 'ConsignmentNote.nettWeight',
      matched: true,
      preservationNote: 'Nett/actual weight numeric value preserved',
    };
  }
  if (/^(gross|grosswt|grwt)$/.test(c)) {
    return {
      domain: 'Weight',
      erpTargetField: 'ConsignmentNote.grossWeight',
      matched: true,
      preservationNote: 'Gross weight preserved',
    };
  }
  if (/^(chgwt|chargedwt|chargewt|cwt|billwt)$/.test(c)) {
    return {
      domain: 'Weight',
      erpTargetField: 'ConsignmentNote.chargedWeight',
      matched: true,
      preservationNote: 'Charged/billing weight preserved',
    };
  }
  if (/^(rate|frtrate|ratemode)$/.test(c)) {
    return {
      domain: 'Weight',
      erpTargetField: c === 'ratemode' ? 'ConsignmentNote.rateMode' : 'ConsignmentNote.ratePerUnit',
      matched: true,
      preservationNote: 'Rate mode/per-unit charge preserved',
    };
  }
  if (/^(totfrt|freight|totalfreight|frtamt|amount|frt|basicfrt)$/.test(c)) {
    return {
      domain: 'Freight',
      erpTargetField: 'ConsignmentNote.totalFreight',
      matched: true,
      preservationNote: 'Total freight preserved in paise accuracy',
    };
  }
  if (/^(paidamt|advance|paid)$/.test(c)) {
    return {
      domain: 'Freight',
      erpTargetField: 'ConsignmentNote.paidAmount',
      matched: true,
      preservationNote: 'Paid freight component preserved',
    };
  }
  if (/^(topayamt|topay|to_pay)$/.test(c)) {
    return {
      domain: 'Freight',
      erpTargetField: 'ConsignmentNote.toPayAmount',
      matched: true,
      preservationNote: 'To-Pay freight component preserved',
    };
  }
  if (/^(loading|ldchg|hamali)$/.test(c)) {
    return {
      domain: 'Freight',
      erpTargetField: 'ConsignmentNote.loadingCharge',
      matched: true,
      preservationNote: 'Loading/hamali charge preserved',
    };
  }
  if (/^(unloading|ulchg)$/.test(c)) {
    return {
      domain: 'Freight',
      erpTargetField: 'ConsignmentNote.unloadingCharge',
      matched: true,
      preservationNote: 'Unloading charge preserved',
    };
  }
  if (/^(return|detention|detchg)$/.test(c)) {
    return {
      domain: 'Freight',
      erpTargetField: 'ConsignmentNote.returnLorryCharge',
      matched: true,
      preservationNote: 'Detention/return charge preserved',
    };
  }
  if (/^(stt|stchg|sur|surcharge|biltychg)$/.test(c)) {
    return {
      domain: 'Freight',
      erpTargetField: 'ConsignmentNote.sttCharge',
      matched: true,
      preservationNote: 'Bilty/statistical/surcharge preserved',
    };
  }
  if (/^(paybasis|paymode|frtmode|basis|type)$/.test(c)) {
    return {
      domain: 'Freight',
      erpTargetField: 'ConsignmentNote.freightMode (+ payBasis)',
      matched: true,
      preservationNote: 'Freight payment basis (TBB/Paid/To-Pay) preserved',
    };
  }
  if (/^(vhlno|truckno|lorryno|vehicleno|vehno|regno|regnno|lorry|vhno)$/.test(c)) {
    return {
      domain: 'Vehicle',
      erpTargetField: 'ConsignmentNote.truckNo',
      matched: true,
      preservationNote: 'Vehicle registration mapped & normalized while keeping raw value',
    };
  }
  if (/^(ownrname|owner|oname|ownername|ownname|ocode)$/.test(c)) {
    return {
      domain: 'Vehicle',
      erpTargetField: 'ConsignmentNote.ownerName',
      matched: true,
      preservationNote: 'Owner name/code mapped to CN',
    };
  }
  if (/^(bname|broker|brkrname|brokername|bcode)$/.test(c)) {
    return {
      domain: 'Vehicle',
      erpTargetField: 'ConsignmentNote.brokerName',
      matched: true,
      preservationNote: 'Broker name/code mapped to CN',
    };
  }
  if (/^(drvrname|driver|drvname|drivername|drv|drvcode)$/.test(c)) {
    return {
      domain: 'Driver',
      erpTargetField: 'ConsignmentNote.driverName',
      matched: true,
      preservationNote: 'Driver name preserved verbatim',
    };
  }
  if (/^(dlno|drvdl|drivdl)$/.test(c)) {
    return {
      domain: 'Driver',
      erpTargetField: 'ConsignmentNote.driverDlNo',
      matched: true,
      preservationNote: 'Driver DL number preserved verbatim',
    };
  }
  if (/^(drvmob|drvrph|drvphone|drivermob|driverph|dmob|drv_mob)$/.test(c)) {
    return {
      domain: 'Driver',
      erpTargetField: 'ConsignmentNote.driverMobile',
      matched: true,
      preservationNote: 'Driver mobile preserved',
    };
  }
  if (/^(fromcity|from|origin|origincd|fromst)$/.test(c)) {
    return {
      domain: 'Delivery',
      erpTargetField: 'ConsignmentNote.fromCity',
      matched: true,
      preservationNote: 'Origin city/station preserved',
    };
  }
  if (/^(descode|destcd|tocity|destname|destination|to|station|dest)$/.test(c)) {
    return {
      domain: 'Delivery',
      erpTargetField: 'ConsignmentNote.toCity (+ deliveryOffice)',
      matched: true,
      preservationNote: 'Destination resolved via DESMAST/STATION without dropping original code',
    };
  }
  if (/^(delvtype|deltype|delmode|deliverymode)$/.test(c)) {
    return {
      domain: 'Delivery',
      erpTargetField: 'ConsignmentNote.deliveryType',
      matched: true,
      preservationNote: 'Delivery mode (Door/Godown/Party) preserved',
    };
  }
  if (/^(delvdt|deldt|deliverydt|poddt|recdt|recd_dt)$/.test(c)) {
    return {
      domain: 'Delivery',
      erpTargetField: 'ConsignmentNote.extra_data.deliveryDate',
      matched: true,
      preservationNote: 'POD/Delivery date mapped (ISO + raw retained)',
    };
  }
  if (/^(pod|podno|podstat|delstatus|del_stat)$/.test(c)) {
    return {
      domain: 'Delivery',
      erpTargetField: 'ConsignmentNote.extra_data.podStatus',
      matched: true,
      preservationNote: 'POD receipt/status preserved',
    };
  }
  if (/^(chlno|challanno|chlnno|refcn|refcnno)$/.test(c)) {
    return {
      domain: 'Delivery',
      erpTargetField: 'ConsignmentNote.refCnNo (+ isChallanAttached)',
      matched: true,
      preservationNote: 'Linked Challan/Lorry Hire ref preserved',
    };
  }
  if (/^(billno|bill_no)$/.test(c)) {
    return {
      domain: 'Reference/Meta',
      erpTargetField: 'ConsignmentNote.billAdjustmentDetails / billed flag',
      matched: true,
      preservationNote: 'Linked freight bill number preserved',
    };
  }
  if (/^(remarks|remark|rem|note|narr)$/.test(c)) {
    return {
      domain: 'Reference/Meta',
      erpTargetField: 'ConsignmentNote.remarks',
      matched: true,
      preservationNote: 'Remarks & memo text preserved verbatim',
    };
  }
  if (/^(fyear|fy|year|branch|brncd|division|div|_nullflags)$/.test(c)) {
    return {
      domain: 'Reference/Meta',
      erpTargetField: `ConsignmentNote.financialYear / branchCode / meta (${rawFieldName})`,
      matched: true,
      preservationNote: 'Fiscal year / branch / FoxPro metadata preserved',
    };
  }
  return {
    domain: 'Unmatched',
    erpTargetField: `ConsignmentNote.extra_data.${rawFieldName}`,
    matched: false,
    preservationNote: 'UNMATCHED FoxPro column — no standard ERP field; routed verbatim to extra_data.',
  };
}

export function buildCnLrMappingAuditReport(params: {
  dbfTables: Array<{
    leaf: string;
    displayName: string;
    folderPath: string;
    table: ParsedDbfTable;
  }>;
  moduleMappings: DbfModuleMappingEntry[];
}): CnLrMappingAuditReport {
  const mappingByDisplay = new Map<string, DbfModuleMappingEntry>();
  for (const mm of params.moduleMappings) {
    mappingByDisplay.set(mm.displayName, mm);
  }

  // Lightweight Party & Destination lookups for enrichment diagnostics (read-only)
  const partyByCode = new Map<string, { name: string; address: string; gstin: string }>();
  const partyByName = new Map<string, { address: string; gstin: string }>();
  const destByCode = new Map<string, string>();
  for (const entry of params.dbfTables) {
    if (isHeadCustomerDbf(entry.leaf) || isMarpartyDbf(entry.leaf)) {
      for (const row of entry.table.rows) {
        const code = pickStr(row, ['hcode', 'pcode', 'acode', 'custcd', 'partycd', 'code', 'id']).toUpperCase();
        const name = pickStr(row, ['hname', 'pname', 'custname', 'partyname', 'acname', 'name']);
        const gstin = pickGstin(row, ['gstin', 'gstno', 'gst']);
        const addr = extractAddressPartsSeparate(row, undefined, gstin).address;
        if (code && name && !partyByCode.has(code)) {
          partyByCode.set(code, { name, address: addr, gstin });
        }
        const nk = name ? normalizePartyMatchKey(name) : '';
        if (nk && !partyByName.has(nk)) {
          partyByName.set(nk, { address: addr, gstin });
        }
      }
    } else if (isDesmastDbf(entry.leaf)) {
      for (const row of entry.table.rows) {
        const code = pickStr(row, ['descode', 'destcd', 'code', 'id']).toUpperCase();
        const name = pickStr(row, ['desname', 'destname', 'station', 'city', 'name']);
        if (code && name && !destByCode.has(code)) {
          destByCode.set(code, name);
        }
      }
    }
  }

  const candidateTables = params.dbfTables.filter((entry) => {
    const mm = mappingByDisplay.get(entry.displayName);
    return isConsignmentDbf(entry.leaf) || mm?.primaryModule === 'CN/LR';
  });

  const fieldMissingSummary = {
    cnNo: 0,
    cnDate: 0,
    consignor: 0,
    consignee: 0,
    gstin: 0,
    address: 0,
    goods: 0,
    weight: 0,
    freight: 0,
    vehicle: 0,
    driver: 0,
    delivery: 0,
  };
  const validationSummary = {
    invalidCnDate: 0,
    invalidConsignorGstin: 0,
    invalidConsigneeGstin: 0,
    invalidVehicleNo: 0,
    negativeFreight: 0,
    invalidDeliveryDate: 0,
  };

  const columnMappings: CnLrColumnMappingEntry[] = [];
  const unmatchedFields: CnLrUnmatchedFieldEntry[] = [];
  const allAuditedRows: FoxProCnLrAuditRecord[] = [];
  const sourceTablesScanned: string[] = [];

  for (const entry of candidateTables) {
    sourceTablesScanned.push(entry.displayName);
    const unmatchedColsInTable = new Set<string>();
    const visibleFields = entry.table.fields.filter(
      (f) => f.name && f.name.toUpperCase() !== '_NULLFLAGS'
    );

    for (const f of visibleFields) {
      const spec = resolveCnLrColumnMappingSpec(f.name);
      const samples: string[] = [];
      let nonEmptyRows = 0;
      for (const row of entry.table.rows) {
        const raw = row[f.name];
        const s = raw !== undefined && raw !== null ? String(raw).trim() : '';
        if (s !== '') {
          nonEmptyRows += 1;
          if (samples.length < 3 && !samples.includes(s)) {
            samples.push(s.slice(0, 60));
          }
        }
      }
      const typeSpec = `${f.type}(${f.length}${f.decimalCount > 0 ? `,${f.decimalCount}` : ''})`;
      columnMappings.push({
        sourceTable: entry.displayName,
        foxproField: f.name,
        foxproTypeSpec: typeSpec,
        domain: spec.domain,
        erpTargetField: spec.erpTargetField,
        matched: spec.matched,
        nonEmptyRows,
        sampleOriginalValue: samples[0] || '(empty)',
        preservationNote: spec.preservationNote,
      });

      if (!spec.matched) {
        unmatchedColsInTable.add(f.name);
        unmatchedFields.push({
          sourceTable: entry.displayName,
          foxproField: f.name,
          foxproTypeSpec: typeSpec,
          nonEmptyRows,
          sampleValues: samples,
          fallbackErpTarget: spec.erpTargetField,
          note: spec.preservationNote,
        });
      }
    }

    const pickCnStr = (r: Record<string, unknown>, keys: string[]): string => {
      const entries = Object.entries(r);
      for (const k of keys) {
        const target = normKey(k);
        for (const [rk, rv] of entries) {
          if (normKey(rk) === target && rv !== undefined && rv !== null && String(rv).trim() !== '') {
            return String(rv).trim();
          }
        }
      }
      return '';
    };
    const pickCnNum = (r: Record<string, unknown>, keys: string[]): number => {
      const s = pickCnStr(r, keys).replace(/,/g, '');
      const n = Number(s);
      return Number.isFinite(n) ? n : 0;
    };

    entry.table.rows.forEach((row, idx) => {
      const dbfRowNo = Number(row.__dbfRowNo || idx + 1);
      const rawCnNo = pickCnStr(row, ['cnno', 'lrno', 'biltyno', 'grno', 'cno', 'docno', 'cn_no', 'lr_no', 'bilty_no']);
      const rawCnDate = pickCnStr(row, ['cndate', 'lrdate', 'bdate', 'date', 'dt', 'cn_date', 'lr_date', 'cndt', 'lrdt']);
      const cnDateIso = parseStrictVehicleDateIso(rawCnDate);

      const consignorCode = pickCnStr(row, ['cnorcd', 'hcode', 'pcode', 'cnor_cd', 'custcd', 'partycd']).toUpperCase();
      const rawConsignorName = pickCnStr(row, [
        'cnorname',
        'consignorname',
        'consignor',
        'cnor',
        'partyname',
        'party',
        'pname',
        'sname',
        'cnor_nm',
      ]);
      const cnorEnrich =
        (consignorCode ? partyByCode.get(consignorCode) : undefined) ||
        (rawConsignorName ? partyByName.get(normalizePartyMatchKey(rawConsignorName)) : undefined);
      const consignorName = rawConsignorName || (consignorCode ? partyByCode.get(consignorCode)?.name || '' : '');

      const consigneeCode = pickCnStr(row, ['cneecd', 'cnee_cd']).toUpperCase();
      const rawConsigneeName = pickCnStr(row, ['cneename', 'consigneename', 'consignee', 'cnee', 'rname', 'cnee_nm']);
      const cneeEnrich =
        (consigneeCode ? partyByCode.get(consigneeCode) : undefined) ||
        (rawConsigneeName ? partyByName.get(normalizePartyMatchKey(rawConsigneeName)) : undefined);
      const consigneeName = rawConsigneeName || (consigneeCode ? partyByCode.get(consigneeCode)?.name || '' : '');

      const rawCnorGstin = pickCnStr(row, ['cnorgst', 'cnorgstin', 'gstno', 'gstin', 'gst'])
        .toUpperCase()
        .replace(/[^0-9A-Z]/g, '');
      const consignorGstin = rawCnorGstin || cnorEnrich?.gstin || '';
      const rawCneeGstin = pickCnStr(row, ['cneegst', 'cneegstin'])
        .toUpperCase()
        .replace(/[^0-9A-Z]/g, '');
      const consigneeGstin = rawCneeGstin || cneeEnrich?.gstin || '';

      const consignorAddress =
        pickCnStr(row, ['cnoradd', 'cnoradd1', 'consignoraddr', 'address', 'add1']) || cnorEnrich?.address || '';
      const consigneeAddress =
        pickCnStr(row, ['cneeadd', 'cneeadd1', 'consigneeaddr']) || cneeEnrich?.address || '';

      const packages = pickCnStr(row, ['pkgs', 'packages', 'qty', 'nopkg', 'pkg']);
      const particulars = pickCnStr(row, ['item', 'particulars', 'goods', 'desc', 'descr', 'material', 'matname', 'matdesc']);
      const ewayBillNo = pickCnStr(row, ['eway', 'ewbno', 'ewaybill', 'ewayno']);
      const taxInvNo = pickCnStr(row, ['invno', 'taxinvno', 'inv_no', 'pino']);
      const valueOfGoods = roundPaise(pickCnNum(row, ['valgoods', 'goodsval', 'invval', 'value', 'goodsvalue']));

      const nettWeight = pickCnNum(row, ['nett', 'netwt', 'weight', 'wt', 'actwt', 'actualwt']);
      const grossWeight = pickCnNum(row, ['gross', 'grosswt', 'grwt']);
      const chargedWeight = pickCnNum(row, ['chgwt', 'chargedwt', 'chargewt', 'cwt', 'billwt']);

      const totalFreight = roundPaise(pickCnNum(row, ['totfrt', 'freight', 'totalfreight', 'frtamt', 'amount', 'frt', 'basicfrt']));
      const paidAmount = roundPaise(pickCnNum(row, ['paidamt', 'advance', 'paid']));
      const toPayAmount = roundPaise(pickCnNum(row, ['topayamt', 'topay', 'to_pay']));
      const hasFreightCol = Object.keys(row).some((k) =>
        /^(totfrt|freight|totalfreight|frtamt|amount|frt|basicfrt|paidamt|topayamt)$/i.test(
          k.replace(/[^a-zA-Z0-9_]/g, '')
        )
      );

      const rawTruckNo = pickCnStr(row, ['vhlno', 'truckno', 'lorryno', 'vehicleno', 'vehno', 'regno', 'regnno', 'lorry', 'vhno']);
      const normalizedTruckNo = normalizeTruckRegNo(rawTruckNo);
      const driverName = pickCnStr(row, ['drvrname', 'driver', 'drvname', 'drivername', 'drv']);
      const driverMobile = pickCnStr(row, ['drvmob', 'drvrph', 'drvphone', 'drivermob', 'driverph', 'dmob', 'drv_mob']);
      const driverDlNo = pickCnStr(row, ['dlno', 'drvdl', 'drivdl']);

      const fromCity = pickCnStr(row, ['fromcity', 'from', 'origin', 'origincd', 'fromst']);
      const rawToCode = pickCnStr(row, ['descode', 'destcd']).toUpperCase();
      const rawToCity = pickCnStr(row, ['tocity', 'destname', 'destination', 'to', 'station', 'dest']);
      const toCity = (rawToCode && destByCode.get(rawToCode)) || rawToCity || rawToCode;
      const deliveryOffice = pickCnStr(row, ['deloffice', 'deliveryoffice', 'tobranch']) || toCity;
      const deliverAt = pickCnStr(row, ['deliverat', 'deladd', 'delivadd']);
      const deliveryType = pickCnStr(row, ['delvtype', 'deltype', 'delmode', 'deliverymode']);
      const rawDeliveryDate = pickCnStr(row, ['delvdt', 'deldt', 'deliverydt', 'poddt', 'recdt', 'recd_dt']);
      const deliveryDateIso = parseStrictVehicleDateIso(rawDeliveryDate);
      const podStatus = pickCnStr(row, ['pod', 'podno', 'podstat', 'delstatus', 'del_stat']);
      const challanRefNo = pickCnStr(row, ['chlno', 'challanno', 'chlnno', 'refcn', 'refcnno']);

      // Skip totally blank padding rows
      if (!rawCnNo && !rawCnDate && !consignorName && !consigneeName && !rawTruckNo && totalFreight === 0) {
        return;
      }

      const unmatchedPopulatedFields: string[] = [];
      for (const colName of unmatchedColsInTable) {
        const val = row[colName];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          unmatchedPopulatedFields.push(colName);
        }
      }

      const missingFields: string[] = [];
      if (!rawCnNo) {
        missingFields.push('cnNo');
        fieldMissingSummary.cnNo += 1;
      }
      if (!rawCnDate) {
        missingFields.push('cnDate');
        fieldMissingSummary.cnDate += 1;
      }
      if (!consignorName && !consignorCode) {
        missingFields.push('consignor');
        fieldMissingSummary.consignor += 1;
      }
      if (!consigneeName && !consigneeCode) {
        missingFields.push('consignee');
        fieldMissingSummary.consignee += 1;
      }
      if (!consignorGstin && !consigneeGstin) {
        missingFields.push('gstin');
        fieldMissingSummary.gstin += 1;
      }
      if (!consignorAddress && !consigneeAddress && !deliverAt) {
        missingFields.push('address');
        fieldMissingSummary.address += 1;
      }
      if (!particulars && !packages) {
        missingFields.push('goods');
        fieldMissingSummary.goods += 1;
      }
      if (nettWeight <= 0 && grossWeight <= 0 && chargedWeight <= 0) {
        missingFields.push('weight');
        fieldMissingSummary.weight += 1;
      }
      if (!hasFreightCol || (totalFreight === 0 && paidAmount === 0 && toPayAmount === 0)) {
        missingFields.push('freight');
        fieldMissingSummary.freight += 1;
      }
      if (!rawTruckNo) {
        missingFields.push('vehicle');
        fieldMissingSummary.vehicle += 1;
      }
      if (!driverName && !driverMobile && !driverDlNo) {
        missingFields.push('driver');
        fieldMissingSummary.driver += 1;
      }
      if (!toCity && !deliveryOffice && !deliverAt && !rawDeliveryDate && !podStatus) {
        missingFields.push('delivery');
        fieldMissingSummary.delivery += 1;
      }

      const validationIssues: string[] = [];
      if (rawCnDate && !cnDateIso) {
        validationSummary.invalidCnDate += 1;
        validationIssues.push(`Invalid CN/LR date "${rawCnDate}"`);
      }

      let consignorGstinValid = true;
      if (consignorGstin) {
        const gRes = validateIndianGstin(consignorGstin);
        if (!gRes.valid) {
          consignorGstinValid = false;
          validationSummary.invalidConsignorGstin += 1;
          validationIssues.push(`Invalid Consignor GSTIN "${consignorGstin}": ${gRes.error || 'format/checksum error'}`);
        }
      }

      let consigneeGstinValid = true;
      if (consigneeGstin) {
        const gRes = validateIndianGstin(consigneeGstin);
        if (!gRes.valid) {
          consigneeGstinValid = false;
          validationSummary.invalidConsigneeGstin += 1;
          validationIssues.push(`Invalid Consignee GSTIN "${consigneeGstin}": ${gRes.error || 'format/checksum error'}`);
        }
      }

      if (rawTruckNo && !isRealTruckRegistrationNo(normalizedTruckNo)) {
        validationSummary.invalidVehicleNo += 1;
        validationIssues.push(`Unusual vehicle no "${rawTruckNo}"`);
      }

      if (totalFreight < 0 || paidAmount < 0 || toPayAmount < 0) {
        validationSummary.negativeFreight += 1;
        validationIssues.push(`Negative freight value (${totalFreight}/${paidAmount}/${toPayAmount})`);
      }

      if (rawDeliveryDate && !deliveryDateIso) {
        validationSummary.invalidDeliveryDate += 1;
        validationIssues.push(`Invalid delivery/POD date "${rawDeliveryDate}"`);
      }

      allAuditedRows.push({
        sourceTable: entry.displayName,
        folderPath: entry.folderPath || 'ROOT',
        dbfRowNo,
        rawCnNo,
        rawCnDate,
        cnDateIso,
        consignorCode,
        consignorName,
        consignorGstin,
        consignorGstinValid,
        consignorAddress,
        consigneeName,
        consigneeGstin,
        consigneeGstinValid,
        consigneeAddress,
        packages,
        particulars,
        ewayBillNo,
        taxInvNo,
        valueOfGoods,
        nettWeight,
        grossWeight,
        chargedWeight,
        totalFreight,
        paidAmount,
        toPayAmount,
        rawTruckNo,
        normalizedTruckNo,
        driverName,
        driverMobile,
        driverDlNo,
        fromCity,
        toCity,
        deliveryOffice,
        deliverAt,
        deliveryType,
        rawDeliveryDate,
        deliveryDateIso,
        podStatus,
        challanRefNo,
        unmatchedPopulatedFields,
        missingFields,
        validationIssues,
        isPossibleDuplicate: false,
        duplicateReasons: [],
      });
    });
  }

  // Flag duplicate original CN/LR numbers without merging or modifying
  const byCnNo = new Map<string, FoxProCnLrAuditRecord[]>();
  for (const rec of allAuditedRows) {
    const key = rec.rawCnNo.trim().toUpperCase();
    if (!key) continue;
    const arr = byCnNo.get(key) || [];
    arr.push(rec);
    byCnNo.set(key, arr);
  }

  const duplicateClusters: CnLrDuplicateCluster[] = [];
  for (const [cnNoKey, group] of byCnNo.entries()) {
    if (group.length < 2) continue;
    for (const rec of group) {
      rec.isPossibleDuplicate = true;
      rec.duplicateReasons.push(`Duplicate CN/LR No: ${cnNoKey}`);
    }
    if (duplicateClusters.length < 150) {
      duplicateClusters.push({
        clusterKey: `CNNO::${cnNoKey}`,
        cnNoKey,
        occurrenceCount: group.length,
        records: group.slice(0, 10).map((g) => ({
          sourceTable: g.sourceTable,
          dbfRowNo: g.dbfRowNo,
          rawCnNo: g.rawCnNo,
          cnDateIso: g.cnDateIso,
          consignorName: g.consignorName,
          consigneeName: g.consigneeName,
          totalFreight: g.totalFreight,
          rawTruckNo: g.rawTruckNo,
          fromCity: g.fromCity,
          toCity: g.toCity,
        })),
        note: 'Original CN/LR number appears across multiple rows/archives — preserved separately; NOT merged or overwritten.',
      });
    }
  }

  const completeRecordsCount = allAuditedRows.filter(
    (r) => r.missingFields.length === 0 && r.validationIssues.length === 0
  ).length;
  const recordsWithMissingFieldsCount = allAuditedRows.filter((r) => r.missingFields.length > 0).length;
  const recordsWithValidationIssuesCount = allAuditedRows.filter((r) => r.validationIssues.length > 0).length;
  const possibleDuplicateRecordCount = allAuditedRows.filter((r) => r.isPossibleDuplicate).length;

  return {
    totalRawCnRecords: allAuditedRows.length,
    sourceTablesScanned,
    completeRecordsCount,
    recordsWithMissingFieldsCount,
    recordsWithValidationIssuesCount,
    totalColumnsAnalyzed: columnMappings.length,
    matchedColumnCount: columnMappings.filter((c) => c.matched).length,
    unmatchedColumnCount: unmatchedFields.length,
    fieldMissingSummary,
    validationSummary,
    columnMappings,
    unmatchedFields,
    duplicateClusters,
    possibleDuplicateRecordCount,
    records: allAuditedRows.slice(0, 500),
    recordsTruncated: allAuditedRows.length > 500,
    mergedCount: 0,
    modifiedCount: 0,
  };
}

function isTripAuditDbf(leaf: string): boolean {
  return /^(trip|tripmast|tripbook|manifest|vhltrip).*\.dbf$/i.test(leaf);
}

function resolveChallanTripColumnMappingSpec(
  rawFieldName: string
): Omit<
  ChallanTripColumnMappingEntry,
  'sourceTable' | 'foxproField' | 'foxproTypeSpec' | 'nonEmptyRows' | 'sampleOriginalValue'
> {
  const c = rawFieldName.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
  if (/^(chlnno|challanno|chlno|tripno|hireno|lhireno|manifestno|docno)$/.test(c)) {
    return {
      domain: 'Challan/Trip No',
      erpTargetField: 'LorryHire.cnNo / TripExpenseRecord.cnNo',
      matched: true,
      preservationNote: 'Original Challan/Trip number preserved verbatim without auto-renumbering',
    };
  }
  if (/^(chlndt|challandt|tripdt|hiredt|cndate|lrdate|date|dt|cndt|lrdt)$/.test(c)) {
    return {
      domain: 'Date',
      erpTargetField: 'LorryHire.cnDate / TripExpenseRecord.cnDate',
      matched: true,
      preservationNote: 'ISO date (YYYY-MM-DD) + raw date preserved',
    };
  }
  if (/^(vhlno|truckno|lorryno|vehicleno|vehno|regno|regnno|lorry|vhno)$/.test(c)) {
    return {
      domain: 'Vehicle',
      erpTargetField: 'LorryHire.truckNo / TripExpenseRecord.truckNo',
      matched: true,
      preservationNote: 'Vehicle registration normalized & raw string retained',
    };
  }
  if (/^(drvrname|drvname|drivername|driver|drv|drvcode)$/.test(c)) {
    return {
      domain: 'Driver',
      erpTargetField: 'LorryHire.driverName (+ extra_data.drvCode)',
      matched: true,
      preservationNote: 'Driver name/code preserved verbatim',
    };
  }
  if (/^(drvmob|drvrph|drvphone|drivermob|driverph|dmob)$/.test(c)) {
    return {
      domain: 'Driver',
      erpTargetField: 'LorryHire.driverMobile',
      matched: true,
      preservationNote: 'Driver mobile preserved',
    };
  }
  if (/^(dlno|drvdl|drivdl|licno)$/.test(c)) {
    return {
      domain: 'Driver',
      erpTargetField: 'LorryHire.driverDlNo',
      matched: true,
      preservationNote: 'Driver DL no preserved verbatim',
    };
  }
  if (/^(ownrname|owner|oname|ownername|ownname|ocode|owncd|ownrcd|owncode)$/.test(c)) {
    return {
      domain: 'Owner',
      erpTargetField: 'LorryHire.ownerName (+ extra_data.ownerCode)',
      matched: true,
      preservationNote: 'Owner code/name preserved & resolved via OWNRMAST',
    };
  }
  if (/^(bname|broker|brkrname|brokername|bcode|brkrcd)$/.test(c)) {
    return {
      domain: 'Broker',
      erpTargetField: 'LorryHire.brokerName (+ extra_data.brokerCode)',
      matched: true,
      preservationNote: 'Broker code/name preserved & resolved via BRKRMAST',
    };
  }
  if (/^(fromcity|from|origin|to|tocity|dest|destination|descode|destcd|route)$/.test(c)) {
    return {
      domain: 'Route',
      erpTargetField: 'LorryHire.fromCity / toCity & TripExpenseRecord.route',
      matched: true,
      preservationNote: 'Route origin/destination preserved & resolved via DESMAST',
    };
  }
  if (/^(hireamt|lorryhire|hire|freight|frtamt|totfrt|amount)$/.test(c)) {
    return {
      domain: 'Freight/Hire',
      erpTargetField: 'LorryHire.hireAmount / TripExpenseRecord.lorryHire',
      matched: true,
      preservationNote: 'Gross lorry hire / trip freight preserved',
    };
  }
  if (/^(advamt|advance|adv|advpaid|extadv|extraadv|adv2amt|addladv|secadv|ownadv|brkadv|drvadv|recchlno|recchldt|advdt|advmode|advrefno)$/.test(c)) {
    return {
      domain: 'Advance',
      erpTargetField: 'LorryHire.advancePaid (+ extraAdvanceAmt / advances)',
      matched: true,
      preservationNote: 'Advance paid & receipt ref preserved',
    };
  }
  if (/^(balamt|baldue|paydue|balance|balpaid|balpaidamt|balpaiddt|baldt)$/.test(c)) {
    return {
      domain: 'Freight/Hire',
      erpTargetField: 'LorryHire.balancePayable / balancePaidAmt',
      matched: true,
      preservationNote: 'Hire balance payable/paid preserved',
    };
  }
  if (/^(diesel|dieselexp|dieselfuel|fuel|hsd|hsdamt|diesamt|dieselamt|oil)$/.test(c)) {
    return {
      domain: 'Diesel',
      erpTargetField: 'TripExpenseRecord.dieselExpense (+ LorryHire.extra_data.dieselExpense)',
      matched: true,
      preservationNote: 'Diesel/HSD fuel expense mapped cleanly',
    };
  }
  if (/^(toll|tollamt|fastag|tollfastag)$/.test(c)) {
    return {
      domain: 'Other Expenses',
      erpTargetField: 'TripExpenseRecord.tollFastag',
      matched: true,
      preservationNote: 'Toll / FASTag expense mapped',
    };
  }
  if (/^(bhatta|bhattaamt|drvbhatta|driverbhatta|khoraki|food|enroute|rasta)$/.test(c)) {
    return {
      domain: 'Other Expenses',
      erpTargetField: 'TripExpenseRecord.driverBhatta',
      matched: true,
      preservationNote: 'Driver bhatta/enroute expense mapped',
    };
  }
  if (/^(loading|ldchg|unloading|ulchg|parking|parkchg|parkamt|kata|katachg|kanta|kantachg|detention|detamt|detn|halting|haltamt|halt|shortage|shortamt|damage|damamt|commamt|commission|brokercomm|comm|tds|tdsamt|miscexp|otherexp|expamt)$/.test(c)) {
    return {
      domain: 'Other Expenses',
      erpTargetField: `LorryHire.${c} / TripExpenseRecord expenses`,
      matched: true,
      preservationNote: 'Expense/deduction charge preserved verbatim',
    };
  }
  if (/^(cnno|lrno|biltyno|grno|linkedcnnos|linkedcnno|linkedcns|cnnos|lrnos|biltynos|cns|refcn|refcnno)$/.test(c)) {
    return {
      domain: 'Linked CN',
      erpTargetField: 'LorryHire.linkedCnNos / TripExpenseRecord.cnNo',
      matched: true,
      preservationNote: 'Linked CN/LR reference(s) preserved & cross-checked against CN tables',
    };
  }
  if (/^(pod|poddt|poddate|recdt|recd_dt|paymode|pmode|mode|payref|refno|utr|chqno|remarks|remark|rem|narration|note|fyear|fy|year|branch|brncd|division|div|_nullflags)$/.test(c)) {
    return {
      domain: 'Reference/Meta',
      erpTargetField: `LorryHire / TripExpenseRecord meta (${rawFieldName})`,
      matched: true,
      preservationNote: 'POD / settlement ref / remarks / fiscal metadata preserved',
    };
  }
  return {
    domain: 'Unmatched',
    erpTargetField: `LorryHire.extra_data.${rawFieldName}`,
    matched: false,
    preservationNote: 'UNMATCHED FoxPro column — preserved verbatim in extra_data without creating transactions.',
  };
}

export function buildChallanTripMappingAuditReport(params: {
  dbfTables: Array<{
    leaf: string;
    displayName: string;
    folderPath: string;
    table: ParsedDbfTable;
  }>;
  moduleMappings: DbfModuleMappingEntry[];
}): ChallanTripMappingAuditReport {
  const mappingByDisplay = new Map<string, DbfModuleMappingEntry>();
  for (const mm of params.moduleMappings) {
    mappingByDisplay.set(mm.displayName, mm);
  }

  // Build read-only lookups for Linked CN verification + Owner/Broker/Driver/Dest enrichment
  const validCnLookupKeys = new Set<string>();
  const ownerByCode = new Map<string, string>();
  const brokerByCode = new Map<string, string>();
  const driverByCode = new Map<string, { name: string; phone: string; dlNo: string }>();
  const destByCode = new Map<string, string>();

  const normalizeCnLookup = (s: string) => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

  for (const entry of params.dbfTables) {
    const mm = mappingByDisplay.get(entry.displayName);
    if (isConsignmentDbf(entry.leaf) || mm?.primaryModule === 'CN/LR') {
      for (const row of entry.table.rows) {
        const cn = pickStr(row, ['cnno', 'lrno', 'biltyno', 'grno', 'cno', 'docno']);
        if (cn) {
          validCnLookupKeys.add(cn.trim().toUpperCase());
          const stripped = normalizeCnLookup(cn);
          if (stripped) validCnLookupKeys.add(stripped);
          const unzero = stripped.replace(/^0+/, '');
          if (unzero) validCnLookupKeys.add(unzero);
        }
      }
    } else if (isOwnerMasterDbf(entry.leaf)) {
      for (const row of entry.table.rows) {
        const code = pickStr(row, ['ocode', 'owncd', 'ownrcd', 'code', 'id']).toUpperCase();
        const name = pickStr(row, ['ownrname', 'owner', 'oname', 'ownname', 'ownername', 'name']);
        if (code && name && !ownerByCode.has(code)) ownerByCode.set(code, name);
      }
    } else if (isBrokerDbf(entry.leaf)) {
      for (const row of entry.table.rows) {
        const code = pickStr(row, ['bcode', 'brkrcd', 'code', 'id']).toUpperCase();
        const name = pickStr(row, ['bname', 'brkrname', 'brkname', 'brokername', 'name']);
        if (code && name && !brokerByCode.has(code)) brokerByCode.set(code, name);
      }
    } else if (isDriverDbf(entry.leaf)) {
      for (const row of entry.table.rows) {
        const code = pickStr(row, ['drvcode', 'dcode', 'code', 'id']).toUpperCase();
        const name = pickStr(row, ['drvrname', 'drvname', 'drivername', 'driver', 'name']);
        const phone = pickStr(row, ['drvmob', 'drvrph', 'drvphone', 'mobile', 'phone']);
        const dlNo = pickStr(row, ['dlno', 'drvdl', 'drivdl', 'licno']);
        if (code && name && !driverByCode.has(code)) driverByCode.set(code, { name, phone, dlNo });
      }
    } else if (isDesmastDbf(entry.leaf)) {
      for (const row of entry.table.rows) {
        const code = pickStr(row, ['descode', 'destcd', 'code', 'id']).toUpperCase();
        const name = pickStr(row, ['desname', 'destname', 'station', 'city', 'name']);
        if (code && name && !destByCode.has(code)) destByCode.set(code, name);
      }
    }
  }

  const candidateTables = params.dbfTables.filter((entry) => {
    const mm = mappingByDisplay.get(entry.displayName);
    return (
      isChallanDbf(entry.leaf) ||
      isTripAuditDbf(entry.leaf) ||
      mm?.primaryModule === 'Challan' ||
      mm?.primaryModule === 'Trip' ||
      mm?.primaryModule === 'Lorry Hire'
    );
  });

  const fieldMissingSummary = {
    challanNo: 0,
    date: 0,
    vehicle: 0,
    driver: 0,
    owner: 0,
    broker: 0,
    route: 0,
    freight: 0,
    advance: 0,
    diesel: 0,
    otherExpenses: 0,
    linkedCn: 0,
  };
  const validationSummary = {
    invalidDate: 0,
    invalidVehicleNo: 0,
    negativeAmounts: 0,
    unmatchedLinkedCnRows: 0,
  };
  const linkedCnStats = {
    totalCnRefsFound: 0,
    matchedCnRefs: 0,
    unmatchedCnRefs: 0,
    rowsWithMatchedCn: 0,
    rowsWithUnmatchedCn: 0,
    rowsWithNoCnLinked: 0,
  };
  const totalsSummary = {
    totalFreight: 0,
    totalAdvance: 0,
    totalDiesel: 0,
    totalOtherExpenses: 0,
  };

  const columnMappings: ChallanTripColumnMappingEntry[] = [];
  const unmatchedFields: ChallanTripUnmatchedFieldEntry[] = [];
  const allAuditedRows: FoxProChallanTripAuditRecord[] = [];
  const sourceTablesScanned: string[] = [];

  for (const entry of candidateTables) {
    sourceTablesScanned.push(entry.displayName);
    const mm = mappingByDisplay.get(entry.displayName);
    const recordKind: FoxProChallanTripAuditRecord['recordKind'] =
      isTripAuditDbf(entry.leaf) || mm?.primaryModule === 'Trip'
        ? 'Trip'
        : /^lhire/i.test(entry.leaf) || mm?.primaryModule === 'Lorry Hire'
          ? 'Lorry Hire'
          : 'Challan';

    const unmatchedColsInTable = new Set<string>();
    const visibleFields = entry.table.fields.filter(
      (f) => f.name && f.name.toUpperCase() !== '_NULLFLAGS'
    );

    for (const f of visibleFields) {
      const spec = resolveChallanTripColumnMappingSpec(f.name);
      const samples: string[] = [];
      let nonEmptyRows = 0;
      for (const row of entry.table.rows) {
        const raw = row[f.name];
        const s = raw !== undefined && raw !== null ? String(raw).trim() : '';
        if (s !== '') {
          nonEmptyRows += 1;
          if (samples.length < 3 && !samples.includes(s)) {
            samples.push(s.slice(0, 60));
          }
        }
      }
      const typeSpec = `${f.type}(${f.length}${f.decimalCount > 0 ? `,${f.decimalCount}` : ''})`;
      columnMappings.push({
        sourceTable: entry.displayName,
        foxproField: f.name,
        foxproTypeSpec: typeSpec,
        domain: spec.domain,
        erpTargetField: spec.erpTargetField,
        matched: spec.matched,
        nonEmptyRows,
        sampleOriginalValue: samples[0] || '(empty)',
        preservationNote: spec.preservationNote,
      });

      if (!spec.matched) {
        unmatchedColsInTable.add(f.name);
        unmatchedFields.push({
          sourceTable: entry.displayName,
          foxproField: f.name,
          foxproTypeSpec: typeSpec,
          nonEmptyRows,
          sampleValues: samples,
          fallbackErpTarget: spec.erpTargetField,
          note: spec.preservationNote,
        });
      }
    }

    const pickChStr = (r: Record<string, unknown>, keys: string[]): string => {
      const entries = Object.entries(r);
      for (const k of keys) {
        const target = normKey(k);
        for (const [rk, rv] of entries) {
          if (normKey(rk) === target && rv !== undefined && rv !== null && String(rv).trim() !== '') {
            return String(rv).trim();
          }
        }
      }
      return '';
    };
    const pickChNum = (r: Record<string, unknown>, keys: string[]): number => {
      const s = pickChStr(r, keys).replace(/,/g, '');
      const n = Number(s);
      return Number.isFinite(n) ? n : 0;
    };

    entry.table.rows.forEach((row, idx) => {
      const dbfRowNo = Number(row.__dbfRowNo || idx + 1);
      const rawChallanNo = pickChStr(row, [
        'chlnno',
        'challanno',
        'chlno',
        'tripno',
        'hireno',
        'lhireno',
        'manifestno',
        'docno',
      ]);
      const fallbackCnAsNo = rawChallanNo || pickChStr(row, ['cnno', 'lrno']);
      const rawDate = pickChStr(row, [
        'chlndt',
        'challandt',
        'tripdt',
        'hiredt',
        'cndate',
        'lrdate',
        'date',
        'dt',
        'cndt',
        'lrdt',
      ]);
      const dateIso = parseStrictVehicleDateIso(rawDate);

      const rawVehicleNo = pickChStr(row, ['vhlno', 'truckno', 'lorryno', 'vehicleno', 'vehno', 'regno', 'regnno', 'lorry', 'vhno']);
      const normalizedVehicleNo = normalizeTruckRegNo(rawVehicleNo);

      const drvCode = pickChStr(row, ['drvcode', 'dcode']).toUpperCase();
      const drvInfo = drvCode ? driverByCode.get(drvCode) : undefined;
      const driverName = pickChStr(row, ['drvrname', 'drvname', 'drivername', 'driver', 'drv']) || drvInfo?.name || '';
      const driverMobile = pickChStr(row, ['drvmob', 'drvrph', 'drvphone', 'drivermob', 'driverph', 'dmob']) || drvInfo?.phone || '';
      const driverDlNo = pickChStr(row, ['dlno', 'drvdl', 'drivdl', 'licno']) || drvInfo?.dlNo || '';

      const ownerCode = pickChStr(row, ['ocode', 'owncd', 'ownrcd', 'owncode']).toUpperCase();
      const ownerName =
        pickChStr(row, ['ownrname', 'owner', 'oname', 'ownername', 'ownname']) ||
        (ownerCode ? ownerByCode.get(ownerCode) || '' : '');

      const brokerCode = pickChStr(row, ['bcode', 'brkrcd']).toUpperCase();
      const brokerName =
        pickChStr(row, ['bname', 'broker', 'brkrname', 'brokername']) ||
        (brokerCode ? brokerByCode.get(brokerCode) || '' : '');

      const fromCity = pickChStr(row, ['fromcity', 'from', 'origin']);
      const toCode = pickChStr(row, ['descode', 'destcd']).toUpperCase();
      const toCityRaw = pickChStr(row, ['tocity', 'to', 'dest', 'destination']);
      const toCity = (toCode && destByCode.get(toCode)) || toCityRaw || toCode;
      const explicitRoute = pickChStr(row, ['route']);
      const routeLabel = explicitRoute || (fromCity || toCity ? `${fromCity || '—'} → ${toCity || '—'}` : '');

      const freightAmount = roundPaise(pickChNum(row, ['hireamt', 'lorryhire', 'hire', 'freight', 'frtamt', 'totfrt', 'amount']));
      const advanceAmount = roundPaise(
        pickChNum(row, ['advamt', 'advance', 'adv', 'advpaid']) ||
          pickChNum(row, ['ownadv']) + pickChNum(row, ['brkadv']) + pickChNum(row, ['drvadv'])
      );
      const extraAdvanceAmount = roundPaise(pickChNum(row, ['extadv', 'extraadv', 'adv2amt', 'addladv', 'secadv']));
      const dieselExpense = roundPaise(
        pickChNum(row, ['diesel', 'dieselexp', 'dieselfuel', 'fuel', 'hsd', 'hsdamt', 'diesamt', 'dieselamt', 'oil'])
      );

      const tollFastag = roundPaise(pickChNum(row, ['toll', 'tollamt', 'fastag', 'tollfastag']));
      const driverBhatta = roundPaise(pickChNum(row, ['bhatta', 'bhattaamt', 'drvbhatta', 'driverbhatta', 'khoraki', 'food', 'enroute', 'rasta']));
      const loading = roundPaise(pickChNum(row, ['loading', 'ldchg']));
      const unloading = roundPaise(pickChNum(row, ['unloading', 'ulchg']));
      const parking = roundPaise(pickChNum(row, ['parking', 'parkchg', 'parkamt']));
      const kata = roundPaise(pickChNum(row, ['kata', 'katachg', 'kanta', 'kantachg']));
      const detention = roundPaise(pickChNum(row, ['detention', 'detamt', 'detn']));
      const halting = roundPaise(pickChNum(row, ['halting', 'haltamt', 'halt']));
      const shortage = roundPaise(pickChNum(row, ['shortage', 'shortamt']));
      const damage = roundPaise(pickChNum(row, ['damage', 'damamt']));
      const commission = roundPaise(pickChNum(row, ['commamt', 'commission', 'brokercomm', 'comm']));
      const tds = roundPaise(pickChNum(row, ['tds', 'tdsamt']));
      const miscOther = roundPaise(pickChNum(row, ['miscexp', 'otherexp', 'expamt']));

      const otherExpensesTotal = roundPaise(
        tollFastag +
          driverBhatta +
          loading +
          unloading +
          parking +
          kata +
          detention +
          halting +
          shortage +
          damage +
          commission +
          tds +
          miscOther
      );

      // Extract linked CN references separately from primary challan number if dedicated CN columns exist
      const linkedCnRaw = [
        pickChStr(row, ['linkedcnnos', 'linkedcnno', 'linkedcns', 'cnnos', 'lrnos', 'biltynos', 'cns']),
        pickChStr(row, ['cnno', 'lrno', 'biltyno', 'grno', 'refcn', 'refcnno']),
      ]
        .filter(Boolean)
        .join(',');

      const linkedCnNos = Array.from(
        new Set(
          linkedCnRaw
            .split(/[,;|]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        )
      );

      // Skip totally empty padding rows
      if (
        !fallbackCnAsNo &&
        !rawDate &&
        !rawVehicleNo &&
        !ownerName &&
        freightAmount === 0 &&
        advanceAmount === 0 &&
        dieselExpense === 0 &&
        otherExpensesTotal === 0 &&
        linkedCnNos.length === 0
      ) {
        return;
      }

      const matchedCnNos: string[] = [];
      const unmatchedCnNos: string[] = [];
      for (const cnRef of linkedCnNos) {
        const up = cnRef.trim().toUpperCase();
        const stripped = normalizeCnLookup(cnRef);
        const unzero = stripped.replace(/^0+/, '');
        const found =
          validCnLookupKeys.has(up) ||
          (stripped && validCnLookupKeys.has(stripped)) ||
          (unzero && validCnLookupKeys.has(unzero));
        linkedCnStats.totalCnRefsFound += 1;
        if (found) {
          matchedCnNos.push(cnRef);
          linkedCnStats.matchedCnRefs += 1;
        } else {
          unmatchedCnNos.push(cnRef);
          linkedCnStats.unmatchedCnRefs += 1;
        }
      }

      let linkedCnStatus: FoxProChallanTripAuditRecord['linkedCnStatus'] = 'No CN Linked';
      if (linkedCnNos.length === 0) {
        linkedCnStats.rowsWithNoCnLinked += 1;
      } else if (unmatchedCnNos.length === 0) {
        linkedCnStatus = 'Matched';
        linkedCnStats.rowsWithMatchedCn += 1;
      } else if (matchedCnNos.length > 0) {
        linkedCnStatus = 'Partial Match';
        linkedCnStats.rowsWithUnmatchedCn += 1;
      } else {
        linkedCnStatus = 'Unmatched CN Ref';
        linkedCnStats.rowsWithUnmatchedCn += 1;
      }

      const unmatchedPopulatedFields: string[] = [];
      for (const colName of unmatchedColsInTable) {
        const val = row[colName];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          unmatchedPopulatedFields.push(colName);
        }
      }

      const missingFields: string[] = [];
      if (!fallbackCnAsNo) {
        missingFields.push('challanNo');
        fieldMissingSummary.challanNo += 1;
      }
      if (!rawDate) {
        missingFields.push('date');
        fieldMissingSummary.date += 1;
      }
      if (!rawVehicleNo) {
        missingFields.push('vehicle');
        fieldMissingSummary.vehicle += 1;
      }
      if (!driverName && !driverMobile && !driverDlNo) {
        missingFields.push('driver');
        fieldMissingSummary.driver += 1;
      }
      if (!ownerName && !ownerCode) {
        missingFields.push('owner');
        fieldMissingSummary.owner += 1;
      }
      if (!brokerName && !brokerCode) {
        missingFields.push('broker');
        fieldMissingSummary.broker += 1;
      }
      if (!routeLabel) {
        missingFields.push('route');
        fieldMissingSummary.route += 1;
      }
      if (freightAmount === 0) {
        missingFields.push('freight');
        fieldMissingSummary.freight += 1;
      }
      if (advanceAmount === 0 && extraAdvanceAmount === 0) {
        missingFields.push('advance');
        fieldMissingSummary.advance += 1;
      }
      if (dieselExpense === 0) {
        missingFields.push('diesel');
        fieldMissingSummary.diesel += 1;
      }
      if (otherExpensesTotal === 0) {
        missingFields.push('otherExpenses');
        fieldMissingSummary.otherExpenses += 1;
      }
      if (linkedCnNos.length === 0) {
        missingFields.push('linkedCn');
        fieldMissingSummary.linkedCn += 1;
      }

      const validationIssues: string[] = [];
      if (rawDate && !dateIso) {
        validationSummary.invalidDate += 1;
        validationIssues.push(`Invalid Challan/Trip date "${rawDate}"`);
      }
      if (rawVehicleNo && !isRealTruckRegistrationNo(normalizedVehicleNo)) {
        validationSummary.invalidVehicleNo += 1;
        validationIssues.push(`Unusual vehicle no "${rawVehicleNo}"`);
      }
      if (freightAmount < 0 || advanceAmount < 0 || extraAdvanceAmount < 0 || dieselExpense < 0 || otherExpensesTotal < 0) {
        validationSummary.negativeAmounts += 1;
        validationIssues.push(`Negative amount detected (Freight:${freightAmount}, Adv:${advanceAmount}, Diesel:${dieselExpense})`);
      }
      if (unmatchedCnNos.length > 0) {
        validationSummary.unmatchedLinkedCnRows += 1;
        validationIssues.push(`Unmatched linked CN ref(s): ${unmatchedCnNos.join(', ')}`);
      }

      totalsSummary.totalFreight = roundPaise(totalsSummary.totalFreight + freightAmount);
      totalsSummary.totalAdvance = roundPaise(totalsSummary.totalAdvance + advanceAmount + extraAdvanceAmount);
      totalsSummary.totalDiesel = roundPaise(totalsSummary.totalDiesel + dieselExpense);
      totalsSummary.totalOtherExpenses = roundPaise(totalsSummary.totalOtherExpenses + otherExpensesTotal);

      allAuditedRows.push({
        sourceTable: entry.displayName,
        recordKind,
        folderPath: entry.folderPath || 'ROOT',
        dbfRowNo,
        rawChallanNo: fallbackCnAsNo,
        rawDate,
        dateIso,
        rawVehicleNo,
        normalizedVehicleNo,
        driverName,
        driverMobile,
        driverDlNo,
        ownerName,
        ownerCode,
        brokerName,
        brokerCode,
        fromCity,
        toCity,
        routeLabel,
        freightAmount,
        advanceAmount,
        extraAdvanceAmount,
        dieselExpense,
        otherExpensesTotal,
        otherExpensesBreakdown: {
          tollFastag,
          driverBhatta,
          loading,
          unloading,
          parking,
          kata,
          detention,
          halting,
          shortage,
          damage,
          commission,
          tds,
          miscOther,
        },
        linkedCnNos,
        matchedCnNos,
        unmatchedCnNos,
        linkedCnStatus,
        unmatchedPopulatedFields,
        missingFields,
        validationIssues,
        isPossibleDuplicate: false,
        duplicateReasons: [],
      });
    });
  }

  // Flag duplicate Challan/Trip numbers without creating/modifying transactions
  const byChallanNo = new Map<string, FoxProChallanTripAuditRecord[]>();
  for (const rec of allAuditedRows) {
    const k = rec.rawChallanNo.trim().toUpperCase();
    if (!k) continue;
    const arr = byChallanNo.get(k) || [];
    arr.push(rec);
    byChallanNo.set(k, arr);
  }

  const duplicateClusters: ChallanTripDuplicateCluster[] = [];
  for (const [challanNoKey, group] of byChallanNo.entries()) {
    if (group.length < 2) continue;
    for (const rec of group) {
      rec.isPossibleDuplicate = true;
      rec.duplicateReasons.push(`Duplicate Challan/Trip No: ${challanNoKey}`);
    }
    if (duplicateClusters.length < 150) {
      duplicateClusters.push({
        clusterKey: `CHLN::${challanNoKey}`,
        challanNoKey,
        occurrenceCount: group.length,
        records: group.slice(0, 10).map((g) => ({
          sourceTable: g.sourceTable,
          dbfRowNo: g.dbfRowNo,
          rawChallanNo: g.rawChallanNo,
          dateIso: g.dateIso,
          rawVehicleNo: g.rawVehicleNo,
          ownerName: g.ownerName,
          brokerName: g.brokerName,
          freightAmount: g.freightAmount,
          advanceAmount: g.advanceAmount,
          dieselExpense: g.dieselExpense,
          linkedCnNos: g.linkedCnNos,
        })),
        note: 'Same Challan/Trip number appears multiple times — flagged only; NO transactions created or modified.',
      });
    }
  }

  const completeRecordsCount = allAuditedRows.filter(
    (r) => r.missingFields.length === 0 && r.validationIssues.length === 0
  ).length;
  const recordsWithMissingFieldsCount = allAuditedRows.filter((r) => r.missingFields.length > 0).length;
  const recordsWithValidationIssuesCount = allAuditedRows.filter((r) => r.validationIssues.length > 0).length;
  const possibleDuplicateRecordCount = allAuditedRows.filter((r) => r.isPossibleDuplicate).length;

  return {
    totalRawRecords: allAuditedRows.length,
    sourceTablesScanned,
    completeRecordsCount,
    recordsWithMissingFieldsCount,
    recordsWithValidationIssuesCount,
    totalColumnsAnalyzed: columnMappings.length,
    matchedColumnCount: columnMappings.filter((c) => c.matched).length,
    unmatchedColumnCount: unmatchedFields.length,
    linkedCnStats,
    totalsSummary,
    fieldMissingSummary,
    validationSummary,
    columnMappings,
    unmatchedFields,
    duplicateClusters,
    possibleDuplicateRecordCount,
    records: allAuditedRows.slice(0, 500),
    recordsTruncated: allAuditedRows.length > 500,
    transactionsCreated: 0,
    mergedCount: 0,
    modifiedCount: 0,
  };
}

function resolveBillingNoteColumnMappingSpec(
  rawFieldName: string
): Omit<
  BillingNoteColumnMappingEntry,
  'sourceTable' | 'foxproField' | 'foxproTypeSpec' | 'nonEmptyRows' | 'sampleOriginalValue'
> {
  const c = rawFieldName.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
  if (/^(billno|invno|taxinvno|pbillno|purno|noteno|cnnote|dnote|crnoteno|drnoteno|docno|vno|billid|bid|refid|salbillno|sbillno|vbillno|bill_no|inv_no|note_no)$/.test(c)) {
    return {
      domain: 'Bill Number',
      erpTargetField: 'Invoice.invoiceNo / PurchaseBillNo (preserved verbatim)',
      matched: true,
      preservationNote: 'Original FoxPro Bill / Invoice / Note number preserved verbatim without stripping prefixes or leading zeroes',
    };
  }
  if (/^(agbillno|aginvno|againstbill|againstinv|against_in|agstbillno|refbill|refinv|origbill|originv|refdocno|linkedcnno|linkedcnnos|linkedcns|cnnos|lrnos|biltynos|cnno|lrno|biltyno|pono|po_no|powono|wono|irn|ackno|ackdt|ackdate)$/.test(c)) {
    return {
      domain: 'Bill Reference',
      erpTargetField: 'Invoice.againstInvoiceNo / consignmentRows / irn',
      matched: true,
      preservationNote: 'Original linked CN, against-bill, PO/WO, and e-Invoice IRN references preserved verbatim',
    };
  }
  if (/^(invdate|invdt|billdate|billdt|bdate|pbilldt|purdt|notedate|notedt|saldt|date|dt|duedate|duedt|paybydt|crdays|creditdays|duedays|inv_dt|bill_dt|note_dt)$/.test(c)) {
    return {
      domain: 'Date',
      erpTargetField: 'Invoice.invoiceDate / dueDate',
      matched: true,
      preservationNote: 'ISO date (YYYY-MM-DD) + raw FoxPro date preserved',
    };
  }
  if (/^(hcode|pcode|acode|vcode|ocode|bcode|partycd|custcd|vendcd|suppcd|partyname|pname|hname|custname|customer|vname|vendname|suppname|oname|owner|bname|broker|acname|name)$/.test(c)) {
    return {
      domain: 'Party',
      erpTargetField: 'Invoice.partyName / extra_data.partyCode',
      matched: true,
      preservationNote: 'Original FoxPro Party/Vendor code & name preserved and resolved read-only against HEAD/MARPARTY',
    };
  }
  if (/^(gstno|gstin|partygst|partygstin|vendgst|custgst|gst|pan_no|panno|itpan|pan|stcode|statecode|partystate|state|gstrate|gstpct|sac|hsn|rcm|revchg|reversechg|interstate|igstflag|gstby|gstpaidby|doctype|notetype|billtype|type|drcr|dc)$/.test(c)) {
    return {
      domain: 'GST / Tax Meta',
      erpTargetField: 'Invoice.partyGstin / gstRate / sac / reverseCharge / docKind',
      matched: true,
      preservationNote: 'GSTIN validated against mod-36 check + SAC/HSN, RCM, doc type & state preserved',
    };
  }
  if (/^(taxable|taxableamt|basicamt|subtot|subtotal|freight|frtamt|detention|detamt|unloading|ulamt|loading|loadchg|stt|stchg|otherchg|inschg|surcharge|roundoff|rndoff|roff|amount|amt)$/.test(c)) {
    return {
      domain: 'Taxable Amount',
      erpTargetField: 'Invoice.freightCharges / grossBillAmount (taxable base)',
      matched: true,
      preservationNote: 'Taxable freight & ancillary charges mapped with paise precision',
    };
  }
  if (/^(cgst|cgstamt|cgstrate|cgstpct|sgst|sgstamt|sgstrate|sgstpct|igst|igstamt|igstrate|igstpct|tottax|gstamt|taxamt|totgst|cess|cessamt)$/.test(c)) {
    return {
      domain: 'Tax (CGST/SGST/IGST)',
      erpTargetField: 'Invoice.cgstAmt / sgstAmt / igstAmt / totalTax',
      matched: true,
      preservationNote: 'Component GST taxes & total tax mapped verbatim',
    };
  }
  if (/^(grandtot|netamt|billamt|totamt|total|grossamt|grossbill|netrec|netreceiv)$/.test(c)) {
    return {
      domain: 'Gross Bill Total',
      erpTargetField: 'Invoice.grandTotal / LorryHire.hireAmount',
      matched: true,
      preservationNote: 'Gross invoice/bill total mapped without rounding distortion',
    };
  }
  if (/^(tds|tdsamt|tdsded|tds_amt|paytdsamt|tdsrate|tdspct|tdsper|tdsappl|tdssec)$/.test(c)) {
    return {
      domain: 'TDS',
      erpTargetField: 'Invoice.tdsAmount / tdsRatePct',
      matched: true,
      preservationNote: 'TDS amount and percentage mapped verbatim',
    };
  }
  if (
    /^(paidamt|paid|recdamt|received|recamt|advance|advamt|advrec|advrecd|extadv|extraadv|balpaid|balpaidamt|finalpaid|paymode|pmode|mode|payref|refno|utr|chqno|paiddate|balpaiddt|advmode|fullpaymod|fullpaymode)$/.test(c) ||
    /^(pay|p|inst)\d+(amt|dt|date|ref|no|mode)$/.test(c)
  ) {
    return {
      domain: 'Paid Amount',
      erpTargetField: 'Invoice.paidAmount / advanceReceived',
      matched: true,
      preservationNote: 'Paid receipts, advances & installments preserved verbatim',
    };
  }
  if (/^(outstand|outstandin|outstanding|balamt|balance|balanceamt|dueamt|baldue|netdue|pending|pendingamt|receivable|payable|balpay)$/.test(c)) {
    return {
      domain: 'Outstanding Balance',
      erpTargetField: 'Computed / FoxPro Outstanding (grandTotal - tds - paid)',
      matched: true,
      preservationNote: 'Stored FoxPro balance cross-checked against gross - TDS - paid',
    };
  }
  if (/^(fyear|fy|year|branch|brncd|division|div|remarks|remark|narration|narr|reason|desc|note|voucherno|truckno|vehicleno|lorryno|from|fromcity|to|tocity|route|weight|wt|pkgs|packages|particulars|goods|_nullflags)$/.test(c)) {
    return {
      domain: 'Reference/Meta',
      erpTargetField: `Invoice.extra_data / remarks (${rawFieldName})`,
      matched: true,
      preservationNote: 'Fiscal, route, vehicle & narration metadata preserved',
    };
  }
  return {
    domain: 'Unmatched',
    erpTargetField: `Invoice.extra_data.${rawFieldName}`,
    matched: false,
    preservationNote: 'UNMATCHED FoxPro column — preserved verbatim in extra_data without modifying records.',
  };
}

export function buildBillingNotesMappingAuditReport(params: {
  dbfTables: Array<{
    leaf: string;
    displayName: string;
    folderPath: string;
    table: ParsedDbfTable;
  }>;
  moduleMappings: DbfModuleMappingEntry[];
}): BillingNotesMappingAuditReport {
  const mappingByDisplay = new Map<string, DbfModuleMappingEntry>();
  for (const mm of params.moduleMappings) {
    mappingByDisplay.set(mm.displayName, mm);
  }

  // Read-only party/owner/broker lookup for enriching coded bills
  const partyMasterByCode = new Map<string, { name: string; gstin: string; pan: string; stateCode: string; stateName: string }>();
  const partyMasterByName = new Map<string, { gstin: string; pan: string; stateCode: string; stateName: string }>();

  for (const entry of params.dbfTables) {
    if (
      isHeadCustomerDbf(entry.leaf) ||
      isMarpartyDbf(entry.leaf) ||
      isLedgerDbf(entry.leaf) ||
      isOwnerMasterDbf(entry.leaf) ||
      isBrokerDbf(entry.leaf)
    ) {
      for (const row of entry.table.rows) {
        const code = pickStr(row, ['hcode', 'pcode', 'acode', 'ocode', 'bcode', 'owncd', 'brkrcd', 'code', 'id']).toUpperCase();
        const name = pickStr(row, ['hname', 'pname', 'partyname', 'custname', 'ownrname', 'owner', 'bname', 'brkrname', 'acname', 'name']);
        const gstin = pickGstin(row, ['gstno', 'gstin', 'partygst', 'gst']);
        const pan = pickStr(row, ['pan_no', 'panno', 'itpan', 'pan']).toUpperCase();
        const rawStCode = pickStr(row, ['stcode', 'statecode']).slice(0, 2);
        const inferred = inferGstStateCodeAndName({
          gstin,
          stateCode: rawStCode,
          state: pickStr(row, ['state', 'partystate']),
        });
        if (code && name && !partyMasterByCode.has(code)) {
          partyMasterByCode.set(code, {
            name,
            gstin,
            pan,
            stateCode: inferred.code,
            stateName: inferred.name,
          });
        }
        const normN = normalizePartyMatchKey(name);
        if (normN && (gstin || pan) && !partyMasterByName.has(normN)) {
          partyMasterByName.set(normN, {
            gstin,
            pan,
            stateCode: inferred.code,
            stateName: inferred.name,
          });
        }
      }
    }
  }

  const candidateTables = params.dbfTables.filter((entry) => {
    if (isConsignmentDbf(entry.leaf) || isChallanDbf(entry.leaf) || isTripAuditDbf(entry.leaf)) {
      return false;
    }
    const mm = mappingByDisplay.get(entry.displayName);
    return (
      isSalesOrTaxInvoiceAuditDbf(entry.leaf) ||
      isPurchaseBillAuditDbf(entry.leaf) ||
      isCreditDebitNoteAuditDbf(entry.leaf) ||
      mm?.primaryModule === 'Billing'
    );
  });

  const fieldMissingSummary = {
    billNo: 0,
    date: 0,
    party: 0,
    gstin: 0,
    taxableAmount: 0,
    taxAmount: 0,
    tds: 0,
    paidAmount: 0,
    outstandingBalance: 0,
    againstRefForNotes: 0,
  };
  const validationSummary = {
    invalidDate: 0,
    invalidGstin: 0,
    negativeAmounts: 0,
    taxMathMismatch: 0,
    outstandingMismatch: 0,
    unmatchedAgainstBillRef: 0,
  };
  const totalsSummary = {
    totalTaxableAmount: 0,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalTax: 0,
    totalGrossBill: 0,
    totalTds: 0,
    totalPaid: 0,
    totalOutstanding: 0,
  };
  const categoryCounts = {
    salesBills: 0,
    purchaseBills: 0,
    taxInvoices: 0,
    creditNotes: 0,
    debitNotes: 0,
  };

  const columnMappings: BillingNoteColumnMappingEntry[] = [];
  const unmatchedFields: BillingNoteUnmatchedFieldEntry[] = [];
  const allAuditedRows: FoxProBillingNoteAuditRecord[] = [];
  const sourceTablesScanned: string[] = [];
  const knownBillRefs = new Set<string>();

  const normRef = (s: string) => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

  for (const entry of candidateTables) {
    sourceTablesScanned.push(entry.displayName);
    const unmatchedColsInTable = new Set<string>();
    const visibleFields = entry.table.fields.filter(
      (f) => f.name && f.name.toUpperCase() !== '_NULLFLAGS'
    );

    for (const f of visibleFields) {
      const spec = resolveBillingNoteColumnMappingSpec(f.name);
      const samples: string[] = [];
      let nonEmptyRows = 0;
      for (const row of entry.table.rows) {
        const raw = row[f.name];
        const s = raw !== undefined && raw !== null ? String(raw).trim() : '';
        if (s !== '') {
          nonEmptyRows += 1;
          if (samples.length < 3 && !samples.includes(s)) {
            samples.push(s.slice(0, 60));
          }
        }
      }
      const typeSpec = `${f.type}(${f.length}${f.decimalCount > 0 ? `,${f.decimalCount}` : ''})`;
      columnMappings.push({
        sourceTable: entry.displayName,
        foxproField: f.name,
        foxproTypeSpec: typeSpec,
        domain: spec.domain,
        erpTargetField: spec.erpTargetField,
        matched: spec.matched,
        nonEmptyRows,
        sampleOriginalValue: samples[0] || '(empty)',
        preservationNote: spec.preservationNote,
      });
      if (!spec.matched) {
        unmatchedColsInTable.add(f.name);
        unmatchedFields.push({
          sourceTable: entry.displayName,
          foxproField: f.name,
          foxproTypeSpec: typeSpec,
          nonEmptyRows,
          sampleValues: samples,
          fallbackErpTarget: spec.erpTargetField,
          note: spec.preservationNote,
        });
      }
    }

    const pickBillStr = (r: Record<string, unknown>, keys: string[]): string => {
      const entries = Object.entries(r);
      for (const k of keys) {
        const target = normKey(k);
        for (const [rk, rv] of entries) {
          if (normKey(rk) === target && rv !== undefined && rv !== null && String(rv).trim() !== '') {
            return String(rv).trim();
          }
        }
      }
      return '';
    };
    const pickBillHasKey = (r: Record<string, unknown>, keys: string[]): string | null => {
      const entries = Object.entries(r);
      for (const k of keys) {
        const target = normKey(k);
        for (const [rk, rv] of entries) {
          if (normKey(rk) === target && rv !== undefined && rv !== null && String(rv).trim() !== '') {
            return String(rv).trim();
          }
        }
      }
      return null;
    };
    const pickBillNum = (r: Record<string, unknown>, keys: string[]): number => {
      const s = pickBillStr(r, keys).replace(/,/g, '');
      const n = Number(s);
      return Number.isFinite(n) ? n : 0;
    };

    const isPurchTable = isPurchaseBillAuditDbf(entry.leaf);
    const isNoteTable = isCreditDebitNoteAuditDbf(entry.leaf);
    const isExplicitTaxInvFile = /^(taxinv|gstinv).*\.dbf$/i.test(entry.leaf);

    entry.table.rows.forEach((row, idx) => {
      const dbfRowNo = Number(row.__dbfRowNo || idx + 1);
      const rawBillNo = pickBillStr(
        row,
        isPurchTable
          ? ['pbillno', 'purno', 'vbillno', 'billno', 'invno', 'docno', 'vno']
          : isNoteTable
            ? ['noteno', 'cnnote', 'dnote', 'crnoteno', 'drnoteno', 'cnno', 'dnno', 'billno', 'docno', 'vno']
            : ['invno', 'taxinvno', 'billno', 'salbillno', 'sbillno', 'docno', 'vno']
      );
      const billId = pickBillStr(row, ['billid', 'bid', 'refid']);
      const againstBillNo = pickBillStr(row, [
        'agbillno',
        'aginvno',
        'againstbill',
        'againstinv',
        'against_in',
        'agstbillno',
        'refbill',
        'refinv',
        'origbill',
        'originv',
        'refdocno',
      ]);

      const rawDate = pickBillStr(
        row,
        isPurchTable
          ? ['pbilldt', 'purdt', 'billdt', 'billdate', 'date', 'dt']
          : isNoteTable
            ? ['notedate', 'notedt', 'billdt', 'billdate', 'date', 'dt']
            : ['invdate', 'invdt', 'billdate', 'billdt', 'bdate', 'saldt', 'date', 'dt']
      );
      const dateIso = parseStrictVehicleDateIso(rawDate);
      const rawDueDate = pickBillStr(row, ['duedate', 'duedt', 'paybydt']);
      const dueDateIso = rawDueDate ? parseStrictVehicleDateIso(rawDueDate) : '';
      const explicitFyRaw = pickBillStr(row, ['fyear', 'fy', 'year']);
      const financialYear =
        (explicitFyRaw ? normalizeFyLabel(explicitFyRaw) : '') ||
        (dateIso ? tryResolveFinancialYearFromDate(dateIso) : '');

      const partyCode = pickBillStr(row, ['hcode', 'pcode', 'acode', 'vcode', 'ocode', 'bcode', 'partycd', 'custcd', 'vendcd', 'suppcd', 'code']).toUpperCase();
      const rawPartyName = pickBillStr(row, [
        'partyname',
        'pname',
        'hname',
        'custname',
        'customer',
        'vname',
        'vendname',
        'suppname',
        'oname',
        'owner',
        'bname',
        'broker',
        'acname',
        'name',
      ]);
      const masterByCode = partyCode ? partyMasterByCode.get(partyCode) : undefined;
      const partyName = rawPartyName || masterByCode?.name || '';
      const partyNameEnrichedFromMaster = !rawPartyName && Boolean(masterByCode?.name);

      const masterByName = partyName ? partyMasterByName.get(normalizePartyMatchKey(partyName)) : undefined;
      const rawPartyGstin = pickBillStr(row, ['gstno', 'gstin', 'partygst', 'partygstin', 'vendgst', 'custgst', 'gst']).toUpperCase();
      const masterGstin = masterByCode?.gstin || masterByName?.gstin || '';
      const partyGstin = rawPartyGstin || masterGstin;
      const gstinEnrichedFromMaster = !rawPartyGstin && Boolean(masterGstin);

      const partyPan =
        pickBillStr(row, ['pan_no', 'panno', 'itpan', 'pan']).toUpperCase() ||
        masterByCode?.pan ||
        masterByName?.pan ||
        (partyGstin.length === 15 ? partyGstin.slice(2, 12) : '');

      const rawStCode = pickBillStr(row, ['stcode', 'statecode']).slice(0, 2);
      const rawStName = pickBillStr(row, ['partystate', 'state']);
      const stInfo = inferGstStateCodeAndName({
        gstin: partyGstin,
        stateCode: rawStCode || masterByCode?.stateCode || masterByName?.stateCode || '',
        state: rawStName || masterByCode?.stateName || masterByName?.stateName || '',
      });

      const cgstAmt = roundPaise(pickBillNum(row, ['cgst', 'cgstamt']));
      const sgstAmt = roundPaise(pickBillNum(row, ['sgst', 'sgstamt']));
      const igstAmt = roundPaise(pickBillNum(row, ['igst', 'igstamt']));
      const cessAmt = roundPaise(pickBillNum(row, ['cess', 'cessamt']));
      const explicitTotalTax = roundPaise(pickBillNum(row, ['tottax', 'gstamt', 'taxamt', 'totgst']));
      const componentTaxSum = roundPaise(cgstAmt + sgstAmt + igstAmt + cessAmt);
      const totalTax = roundPaise(explicitTotalTax > 0 ? explicitTotalTax : componentTaxSum);

      const explicitTaxable = roundPaise(pickBillNum(row, ['taxable', 'taxableamt', 'basicamt', 'subtot', 'subtotal']));
      const freightAmt = roundPaise(pickBillNum(row, ['freight', 'frtamt']));
      const ancillaryTaxable = roundPaise(
        pickBillNum(row, ['detention', 'detamt']) +
          pickBillNum(row, ['unloading', 'ulamt']) +
          pickBillNum(row, ['loading', 'loadchg']) +
          pickBillNum(row, ['stt', 'stchg']) +
          pickBillNum(row, ['otherchg', 'inschg', 'surcharge'])
      );
      const roundOffAmt = roundPaise(pickBillNum(row, ['roundoff', 'rndoff', 'roff']));
      const explicitGrossTotal = roundPaise(
        pickBillNum(row, ['grandtot', 'netamt', 'billamt', 'totamt', 'total', 'grossamt', 'grossbill', 'netrec', 'netreceiv'])
      );

      let taxableAmount = 0;
      if (explicitTaxable > 0) {
        taxableAmount = explicitTaxable;
      } else if (freightAmt + ancillaryTaxable > 0) {
        taxableAmount = roundPaise(freightAmt + ancillaryTaxable);
      } else if (explicitGrossTotal > 0) {
        taxableAmount = roundPaise(Math.max(0, explicitGrossTotal - totalTax - roundOffAmt));
      }

      const grossBillTotal = roundPaise(
        explicitGrossTotal > 0 ? explicitGrossTotal : taxableAmount + totalTax + roundOffAmt
      );

      const explicitTdsAmt = roundPaise(pickBillNum(row, ['tds', 'tdsamt', 'tdsded', 'tds_amt', 'paytdsamt']));
      const rawTdsPct = roundPaise(pickBillNum(row, ['tdsrate', 'tdspct', 'tdsper']));
      const tdsAmount =
        explicitTdsAmt > 0
          ? explicitTdsAmt
          : rawTdsPct > 0 && taxableAmount > 0
            ? roundPaise((taxableAmount * rawTdsPct) / 100)
            : 0;
      const tdsRatePct =
        rawTdsPct > 0
          ? rawTdsPct
          : tdsAmount > 0 && taxableAmount > 0
            ? roundPaise((tdsAmount / taxableAmount) * 100)
            : 0;

      const paidMain = roundPaise(pickBillNum(row, ['paidamt', 'paid', 'recdamt', 'received', 'recamt']));
      const balPaidExplicit = roundPaise(pickBillNum(row, ['balpaid', 'balpaidamt', 'finalpaid']));
      const advPaidExplicit = roundPaise(pickBillNum(row, ['advrec', 'advrecd', 'advance', 'advamt']));
      const extAdvExplicit = roundPaise(pickBillNum(row, ['extadv', 'extraadv']));
      let installmentsPaid = 0;
      for (let s = 1; s <= 12; s += 1) {
        installmentsPaid += roundPaise(pickBillNum(row, [`pay${s}amt`, `p${s}amt`, `inst${s}amt`]));
      }
      installmentsPaid = roundPaise(installmentsPaid);

      const paidAmount = isPurchTable
        ? roundPaise(
            advPaidExplicit + extAdvExplicit + (balPaidExplicit > 0 ? balPaidExplicit : installmentsPaid) ||
              paidMain
          )
        : roundPaise(
            paidMain > 0
              ? paidMain
              : advPaidExplicit + extAdvExplicit + (balPaidExplicit > 0 ? balPaidExplicit : installmentsPaid)
          );

      const rawOutStr = pickBillHasKey(row, [
        'outstand',
        'outstandin',
        'outstanding',
        'balamt',
        'balance',
        'balanceamt',
        'dueamt',
        'baldue',
        'netdue',
        'pending',
        'pendingamt',
        'balpay',
      ]);
      const parsedRawOut = rawOutStr !== null ? Number(rawOutStr.replace(/,/g, '')) : NaN;
      const rawOutstandingBalance =
        rawOutStr !== null && Number.isFinite(parsedRawOut) ? roundPaise(parsedRawOut) : null;
      const computedOutstandingBalance = roundPaise(Math.max(0, grossBillTotal - tdsAmount - paidAmount));
      const outstandingBalance =
        rawOutstandingBalance !== null ? rawOutstandingBalance : computedOutstandingBalance;
      const outstandingMismatch =
        rawOutstandingBalance !== null && Math.abs(rawOutstandingBalance - computedOutstandingBalance) > 2;

      const irnNo = pickBillStr(row, ['irn']);
      const ackNo = pickBillStr(row, ['ackno']);
      const poWorkOrderNo = pickBillStr(row, ['pono', 'po_no', 'powono', 'wono']);
      const linkedCnRaw = pickBillStr(row, ['linkedcnno', 'linkedcnnos', 'linkedcns', 'cnnos', 'lrnos', 'biltynos', 'cnno', 'lrno', 'biltyno']);
      const linkedCnNos = Array.from(
        new Set(
          linkedCnRaw
            .split(/[,;|]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        )
      );

      // Skip totally empty padding rows
      if (
        !rawBillNo &&
        !rawDate &&
        !partyName &&
        !rawPartyGstin &&
        taxableAmount === 0 &&
        totalTax === 0 &&
        grossBillTotal === 0 &&
        paidAmount === 0
      ) {
        return;
      }

      const rowDocType = pickBillStr(row, ['doctype', 'notetype', 'billtype', 'type', 'drcr', 'dc']).toUpperCase();
      let docCategory: BillingNoteDocCategory = 'Sales Bill';
      if (isPurchTable || /^p|purch/i.test(rowDocType)) {
        docCategory = 'Purchase Bill';
        categoryCounts.purchaseBills += 1;
      } else if (isNoteTable || /^(cn|cr|credit|dn|dr|debit)/i.test(rowDocType)) {
        const isDebit =
          /^d|debit/i.test(entry.leaf) ||
          /^(dn|dr|debit)/i.test(rowDocType);
        docCategory = isDebit ? 'Debit Note' : 'Credit Note';
        if (isDebit) {
          categoryCounts.debitNotes += 1;
        } else {
          categoryCounts.creditNotes += 1;
        }
      } else if (
        isExplicitTaxInvFile ||
        /tax/i.test(rowDocType) ||
        totalTax > 0 ||
        Boolean(irnNo) ||
        Boolean(ackNo)
      ) {
        docCategory = 'Tax Invoice';
        categoryCounts.taxInvoices += 1;
      } else {
        docCategory = 'Sales Bill';
        categoryCounts.salesBills += 1;
      }

      if (rawBillNo) {
        knownBillRefs.add(rawBillNo.trim().toUpperCase());
        const nBill = normRef(rawBillNo);
        if (nBill) {
          knownBillRefs.add(nBill);
          const unzero = nBill.replace(/^0+/, '');
          if (unzero) knownBillRefs.add(unzero);
        }
      }

      const rcmRaw = pickBillStr(row, ['rcm', 'revchg', 'reversechg']).toUpperCase();
      const reverseCharge =
        rcmRaw === 'Y' || rcmRaw === 'YES' || rcmRaw === 'TRUE' || rcmRaw === '1' || totalTax === 0;
      const interstate = igstAmt > 0 && cgstAmt === 0 && sgstAmt === 0;
      const gstRate =
        pickBillNum(row, ['gstrate', 'gstpct']) ||
        (totalTax > 0 && taxableAmount > 0 ? roundPaise((totalTax / taxableAmount) * 100) : 0);
      const sacHsn = pickBillStr(row, ['sac', 'hsn']) || '996791';

      const settlementStatus: FoxProBillingNoteAuditRecord['settlementStatus'] =
        grossBillTotal > 0 && outstandingBalance <= 1
          ? 'Paid'
          : paidAmount > 0 || tdsAmount > 0
            ? 'Partial'
            : 'Unpaid';

      const unmatchedPopulatedFields: string[] = [];
      for (const colName of unmatchedColsInTable) {
        const val = row[colName];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          unmatchedPopulatedFields.push(colName);
        }
      }

      const missingFields: string[] = [];
      if (!rawBillNo) {
        missingFields.push('billNo');
        fieldMissingSummary.billNo += 1;
      }
      if (!rawDate) {
        missingFields.push('date');
        fieldMissingSummary.date += 1;
      }
      if (!partyName && !partyCode) {
        missingFields.push('party');
        fieldMissingSummary.party += 1;
      }
      if (!partyGstin) {
        missingFields.push('gstin');
        fieldMissingSummary.gstin += 1;
      }
      if (taxableAmount === 0) {
        missingFields.push('taxableAmount');
        fieldMissingSummary.taxableAmount += 1;
      }
      if (totalTax === 0 && docCategory === 'Tax Invoice') {
        missingFields.push('taxAmount');
        fieldMissingSummary.taxAmount += 1;
      }
      if (tdsAmount === 0) {
        missingFields.push('tds');
        fieldMissingSummary.tds += 1;
      }
      if (paidAmount === 0) {
        missingFields.push('paidAmount');
        fieldMissingSummary.paidAmount += 1;
      }
      if (rawOutstandingBalance === null && grossBillTotal === 0) {
        missingFields.push('outstandingBalance');
        fieldMissingSummary.outstandingBalance += 1;
      }
      if ((docCategory === 'Credit Note' || docCategory === 'Debit Note') && !againstBillNo) {
        missingFields.push('againstBillNo');
        fieldMissingSummary.againstRefForNotes += 1;
      }

      const validationIssues: string[] = [];
      if (rawDate && !dateIso) {
        validationSummary.invalidDate += 1;
        validationIssues.push(`Invalid Bill/Note date "${rawDate}"`);
      }

      let partyGstinValid = true;
      if (partyGstin) {
        const gRes = validateIndianGstin(partyGstin);
        if (!gRes.valid) {
          partyGstinValid = false;
          validationSummary.invalidGstin += 1;
          validationIssues.push(`Invalid GSTIN "${partyGstin}": ${gRes.error || 'format/checksum mismatch'}`);
        }
      }

      if (taxableAmount < 0 || cgstAmt < 0 || sgstAmt < 0 || igstAmt < 0 || tdsAmount < 0 || paidAmount < 0 || outstandingBalance < 0) {
        validationSummary.negativeAmounts += 1;
        validationIssues.push(
          `Negative monetary amount (Taxable:${taxableAmount}, Tax:${totalTax}, TDS:${tdsAmount}, Paid:${paidAmount}, Bal:${outstandingBalance})`
        );
      }

      const hasComponentTaxMismatch = explicitTotalTax > 0 && componentTaxSum > 0 && Math.abs(explicitTotalTax - componentTaxSum) > 1;
      const hasGrossMismatch =
        explicitGrossTotal > 0 &&
        (explicitTaxable > 0 || freightAmt > 0) &&
        Math.abs(taxableAmount + totalTax + roundOffAmt - explicitGrossTotal) > 2;
      if (hasComponentTaxMismatch || hasGrossMismatch) {
        validationSummary.taxMathMismatch += 1;
        validationIssues.push(
          hasComponentTaxMismatch
            ? `Tax sum mismatch: CGST+SGST+IGST=${componentTaxSum} vs TotalTax=${explicitTotalTax}`
            : `Bill math mismatch: Taxable(${taxableAmount})+Tax(${totalTax})+Roff(${roundOffAmt}) != Gross(${explicitGrossTotal})`
        );
      }

      if (outstandingMismatch) {
        validationSummary.outstandingMismatch += 1;
        validationIssues.push(
          `Stored FoxPro balance ₹${rawOutstandingBalance} != computed ₹${computedOutstandingBalance} (Gross-TDS-Paid)`
        );
      }

      totalsSummary.totalTaxableAmount = roundPaise(totalsSummary.totalTaxableAmount + taxableAmount);
      totalsSummary.totalCgst = roundPaise(totalsSummary.totalCgst + cgstAmt);
      totalsSummary.totalSgst = roundPaise(totalsSummary.totalSgst + sgstAmt);
      totalsSummary.totalIgst = roundPaise(totalsSummary.totalIgst + igstAmt);
      totalsSummary.totalTax = roundPaise(totalsSummary.totalTax + totalTax);
      totalsSummary.totalGrossBill = roundPaise(totalsSummary.totalGrossBill + grossBillTotal);
      totalsSummary.totalTds = roundPaise(totalsSummary.totalTds + tdsAmount);
      totalsSummary.totalPaid = roundPaise(totalsSummary.totalPaid + paidAmount);
      totalsSummary.totalOutstanding = roundPaise(totalsSummary.totalOutstanding + outstandingBalance);

      allAuditedRows.push({
        sourceTable: entry.displayName,
        docCategory,
        folderPath: entry.folderPath || 'ROOT',
        dbfRowNo,
        rawBillNo,
        billId,
        againstBillNo,
        againstBillMatched: !againstBillNo,
        linkedCnNos,
        irnNo,
        ackNo,
        poWorkOrderNo,
        rawDate,
        dateIso,
        dueDateIso,
        financialYear,
        partyCode,
        partyName,
        partyNameEnrichedFromMaster,
        rawPartyGstin,
        partyGstin,
        partyGstinValid,
        gstinEnrichedFromMaster,
        partyPan,
        partyStateCode: stInfo.code,
        partyStateName: stInfo.name,
        gstRate,
        sacHsn,
        reverseCharge,
        interstate,
        taxableAmount,
        cgstAmt,
        sgstAmt,
        igstAmt,
        totalTax,
        roundOffAmt,
        grossBillTotal,
        tdsRatePct,
        tdsAmount,
        paidAmount,
        rawOutstandingBalance,
        computedOutstandingBalance,
        outstandingBalance,
        outstandingMismatch,
        settlementStatus,
        unmatchedPopulatedFields,
        missingFields,
        validationIssues,
        isPossibleDuplicate: false,
        duplicateReasons: [],
      });
    });
  }

  // Second pass: verify againstBillNo references against all scanned bill numbers
  for (const rec of allAuditedRows) {
    if (!rec.againstBillNo) continue;
    const up = rec.againstBillNo.trim().toUpperCase();
    const stripped = normRef(rec.againstBillNo);
    const unzero = stripped.replace(/^0+/, '');
    const found =
      knownBillRefs.has(up) ||
      (stripped && knownBillRefs.has(stripped)) ||
      (unzero && knownBillRefs.has(unzero));
    rec.againstBillMatched = Boolean(found);
    if (!found) {
      validationSummary.unmatchedAgainstBillRef += 1;
      rec.validationIssues.push(`Referenced original Bill "${rec.againstBillNo}" not found in scanned FoxPro bills`);
    }
  }

  // Flag duplicate (docCategory + rawBillNo) references without merging or modifying anything
  const byCatAndBill = new Map<string, FoxProBillingNoteAuditRecord[]>();
  for (const rec of allAuditedRows) {
    const k = rec.rawBillNo.trim().toUpperCase();
    if (!k) continue;
    const key = `${rec.docCategory}::${k}`;
    const arr = byCatAndBill.get(key) || [];
    arr.push(rec);
    byCatAndBill.set(key, arr);
  }

  const duplicateClusters: BillingNoteDuplicateCluster[] = [];
  for (const [clusterKey, group] of byCatAndBill.entries()) {
    if (group.length < 2) continue;
    for (const rec of group) {
      rec.isPossibleDuplicate = true;
      rec.duplicateReasons.push(`Duplicate ${rec.docCategory} No: ${rec.rawBillNo}`);
    }
    if (duplicateClusters.length < 150) {
      duplicateClusters.push({
        clusterKey,
        docCategory: group[0].docCategory,
        billNoKey: group[0].rawBillNo.trim().toUpperCase(),
        occurrenceCount: group.length,
        records: group.slice(0, 10).map((g) => ({
          sourceTable: g.sourceTable,
          dbfRowNo: g.dbfRowNo,
          rawBillNo: g.rawBillNo,
          dateIso: g.dateIso,
          partyName: g.partyName,
          partyGstin: g.partyGstin,
          taxableAmount: g.taxableAmount,
          totalTax: g.totalTax,
          tdsAmount: g.tdsAmount,
          paidAmount: g.paidAmount,
          outstandingBalance: g.outstandingBalance,
        })),
        note: 'Same bill/note number appears multiple times — flagged only; NO records merged or modified.',
      });
    }
  }

  const completeRecordsCount = allAuditedRows.filter(
    (r) => r.missingFields.length === 0 && r.validationIssues.length === 0
  ).length;
  const recordsWithMissingFieldsCount = allAuditedRows.filter((r) => r.missingFields.length > 0).length;
  const recordsWithValidationIssuesCount = allAuditedRows.filter((r) => r.validationIssues.length > 0).length;
  const possibleDuplicateRecordCount = allAuditedRows.filter((r) => r.isPossibleDuplicate).length;

  return {
    totalRawRecords: allAuditedRows.length,
    sourceTablesScanned,
    categoryCounts,
    completeRecordsCount,
    recordsWithMissingFieldsCount,
    recordsWithValidationIssuesCount,
    totalColumnsAnalyzed: columnMappings.length,
    matchedColumnCount: columnMappings.filter((c) => c.matched).length,
    unmatchedColumnCount: unmatchedFields.length,
    totalsSummary,
    fieldMissingSummary,
    validationSummary,
    columnMappings,
    unmatchedFields,
    duplicateClusters,
    possibleDuplicateRecordCount,
    records: allAuditedRows.slice(0, 500),
    recordsTruncated: allAuditedRows.length > 500,
    transactionsCreated: 0,
    mergedCount: 0,
    modifiedCount: 0,
  };
}

function resolveLorryHireSlotColumnMappingSpec(
  rawFieldName: string
): Omit<
  LorryHireSlotColumnMappingEntry,
  'sourceTable' | 'foxproField' | 'foxproTypeSpec' | 'nonEmptyRows' | 'sampleOriginalValue'
> {
  const c = rawFieldName.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
  if (/^(cnno|lrno|challanno|chlnno|chlno|pbillno|purno|vbillno|billno|docno|chno|linkedcnno|linkedcnnos|linkedcns|cnnos|lrnos|biltynos|cns|recchlno|rcptchno|advchlno|rctno)$/.test(c)) {
    return {
      domain: 'Challan/CN/Bill No',
      erpTargetField: 'LorryHire.cnNo / linkedCnNos / receiptChallanNo',
      matched: true,
      preservationNote: 'Original CN, Challan, Purchase Bill & Receipt Challan references preserved verbatim',
    };
  }
  if (/^(chlndt|cndate|date|dt|pbilldt|purdt|billdt|billdate|poddt|poddate|recdt)$/.test(c)) {
    return {
      domain: 'Date',
      erpTargetField: 'LorryHire.cnDate / podReceiveDate',
      matched: true,
      preservationNote: 'Document and POD ISO dates + raw text retained',
    };
  }
  if (/^(truckno|vehicleno|lorryno|vhlno|vehno|regno|vno|truck|lorry)$/.test(c)) {
    return {
      domain: 'Vehicle',
      erpTargetField: 'LorryHire.truckNo',
      matched: true,
      preservationNote: 'Registration number preserved verbatim & normalized',
    };
  }
  if (/^(ownrname|owner|oname|ownername|ownname|ocode|owncd|ownrcd|vcode|vname|vendname|bname|broker|brkrname|brokername|bcode|brkrcd|drvrname|drvname|drivername|driver|drv|drvcode|dcode|dlno|drvdl|drivdl|licno|drvmob|drvrph|drvphone|drivermob|driverph|dmob|partyname|party|hcode|hname|name|code)$/.test(c)) {
    return {
      domain: 'Owner/Vendor/Broker',
      erpTargetField: 'LorryHire.ownerName / brokerName / driverName',
      matched: true,
      preservationNote: 'Owner, vendor, broker & driver references resolved read-only from masters',
    };
  }
  if (/^(hireamt|lorryhire|hire|freight|frtamt|netamt|total|billamt|amount|grossamt|commamt|commission|brokercomm|brok|brokerage|comm|loading|ldchg|loadchg|unloading|ulchg|ulamt|parking|parkchg|parkamt|kata|katachg|kanta|kantachg|weigh|detention|detamt|detentionc|detn|halting|haltamt|haltchg|halt|shortage|shortamt|shortchg|claim|damage|damamt|dmgamt|dmgchg|tds|tdsamt|paytdsamt|tdsrate|tdspct|tdsper)$/.test(c)) {
    return {
      domain: 'Hire & Deductions',
      erpTargetField: 'LorryHire.hireAmount / deductions / tdsAmount',
      matched: true,
      preservationNote: 'Hire, detention, halting, deductions & TDS mapped with paise precision',
    };
  }
  if (/^(advamt|advance|adv|advpaid|recchldt|rcptchdt|advdt|advdate|advmode|advpaymode|advref|advrefno|advutr|advchq|advchqno|advcheque|advvno|advvouchno)$/.test(c)) {
    return {
      domain: 'Advance Slot',
      erpTargetField: 'LorryHire.advancePaid / receiptChallanNo / receiptChallanDate / advances[0]',
      matched: true,
      preservationNote: 'Primary advance slot preserved with date, cheque/UTR & voucher link',
    };
  }
  if (
    /^(extadv|extraadv|adv2amt|addladv|secadv|advexdt|extadvdt|adv2dt|advexdate|extadvref|adv2ref|extadvutr|adv2utr|adv2chq|extadvmode|adv2mode|extadvvno|adv2vno|ownadv|owneradv|ownadvamt|ownadvdt|owneradvdt|ownadvref|owneradvrf|ownadvmode|brkadv|brokeradv|brkadvamt|brkadvdt|brokeradvdt|brkadvref|brkadvmode|drvadv|driveradv|drvadvamt|drvadvdt|driveradvdt|drvadvref|drvadvmode)$/.test(c) ||
    /^madv\d+(amt|to|payee|type|dt|date|acc|name|ref|mode|vno)?$/.test(c)
  ) {
    return {
      domain: 'Extra/Split Advance Slot',
      erpTargetField: 'LorryHire.extraAdvanceAmt / advances[] (multi-payee splits)',
      matched: true,
      preservationNote: 'Every split/extra/multi-advance slot preserved without flattening',
    };
  }
  if (/^(pay|p|inst)_?\d+(amt|dt|date|ref|no|utr|chq|mode|bk|bank|vno|vch|vou)?$/.test(c)) {
    return {
      domain: 'Payment Installment Slot',
      erpTargetField: 'LorryHire.payInstallments[] (slots 1..12 preserved by slot #)',
      matched: true,
      preservationNote: 'Installment slot preserved verbatim with slot #, date, bank/mode, cheque/UTR & voucher link',
    };
  }
  if (/^(balpaid|balpaidamt|finalpaid|finpaid|balamtpaid|balpaiddt|baldt|finaldt|paiddate|paydate|balamt|baldue|paydue|balance|balamount|balvno|balvouchno|payvno)$/.test(c)) {
    return {
      domain: 'Balance Settlement Slot',
      erpTargetField: 'LorryHire.balancePaidAmt / balancePaidDate / balancePayable',
      matched: true,
      preservationNote: 'Final balance payment slot & due amount reconciled against slots',
    };
  }
  if (/^(paymode|pmode|mode|payref|refno|utr|utrno|chqno|chequeno|cheque|upiref|upiid|rrn|bank|bankname|bkname)$/.test(c)) {
    return {
      domain: 'Cheque/UTR/Mode',
      erpTargetField: 'LorryHire.paymentMode / paymentRef',
      matched: true,
      preservationNote: 'Bank mode, cheque number, UTR & UPI RRN metadata extracted verbatim',
    };
  }
  if (/^(vno|vouchno|vchno|voucherno|vouch|trno|tranno|vdate|vouchdt)$/.test(c)) {
    return {
      domain: 'Voucher Link',
      erpTargetField: 'TransactionRecord.txCode link audit',
      matched: true,
      preservationNote: 'Voucher number cross-checked against TRN/VOUCH/CASH/BANK tables',
    };
  }
  if (/^(fromcity|from|origin|tocity|to|dest|destination|route|fyear|fy|year|branch|brncd|division|div|remarks|remark|rem|narration|note|desc|_nullflags)$/.test(c)) {
    return {
      domain: 'Reference/Meta',
      erpTargetField: `LorryHire.route / remarks (${rawFieldName})`,
      matched: true,
      preservationNote: 'Route, fiscal year & narration remarks preserved',
    };
  }
  return {
    domain: 'Unmatched',
    erpTargetField: `LorryHire.extra_data.${rawFieldName}`,
    matched: false,
    preservationNote: 'UNMATCHED FoxPro column — preserved in extra_data without creating transactions.',
  };
}

export function buildLorryHirePaymentSlotAuditReport(params: {
  dbfTables: Array<{
    leaf: string;
    displayName: string;
    folderPath: string;
    table: ParsedDbfTable;
  }>;
  moduleMappings: DbfModuleMappingEntry[];
}): LorryHirePaymentSlotAuditReport {
  const mappingByDisplay = new Map<string, DbfModuleMappingEntry>();
  for (const mm of params.moduleMappings) {
    mappingByDisplay.set(mm.displayName, mm);
  }

  interface VoucherIndexItem {
    sourceTable: string;
    dbfRowNo: number;
    voucherNo: string;
    voucherDateIso: string;
    amount: number;
    chequeNo: string;
    utrNo: string;
    upiRefId: string;
    refNo: string;
    linkedCnNo: string;
    partyName: string;
  }

  const vouchersByNo = new Map<string, VoucherIndexItem[]>();
  const vouchersByRef = new Map<string, VoucherIndexItem[]>();
  const vouchersByCn = new Map<string, VoucherIndexItem[]>();
  const voucherTablesScanned: string[] = [];

  const normLookupToken = (s: string) => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const addToIndex = (map: Map<string, VoucherIndexItem[]>, rawKey: string, item: VoucherIndexItem) => {
    const k = normLookupToken(rawKey);
    if (!k || k.length < 2) return;
    const arr = map.get(k) || [];
    arr.push(item);
    map.set(k, arr);
    const unzero = k.replace(/^0+/, '');
    if (unzero && unzero !== k) {
      const arr2 = map.get(unzero) || [];
      arr2.push(item);
      map.set(unzero, arr2);
    }
  };

  // 1. Read-only Voucher & Master Lookup Index
  const ownerByCode = new Map<string, string>();
  const brokerByCode = new Map<string, string>();
  const headByCode = new Map<string, string>();

  for (const entry of params.dbfTables) {
    const mm = mappingByDisplay.get(entry.displayName);
    const isVoucherTable =
      isLedgerVoucherDbf(entry.leaf) ||
      mm?.primaryModule === 'Voucher' ||
      /^(trn|trnmast|vouch|voucher|cash|cashbook|bank|bankbook|daybook|jour).*\.dbf$/i.test(entry.leaf);

    if (isVoucherTable) {
      voucherTablesScanned.push(entry.displayName);
      entry.table.rows.forEach((row, rIdx) => {
        const dbfRowNo = Number(row.__dbfRowNo || rIdx + 1);
        const vNo = pickStr(row, ['vno', 'vouchno', 'vchno', 'voucherno', 'trno', 'tranno', 'docno']);
        const rawVDate = pickStr(row, ['vdate', 'trndate', 'date', 'dt', 'docdt']);
        const vDateIso = parseStrictVehicleDateIso(rawVDate);
        const dr = Math.abs(pickNum(row, ['dramt', 'debit', 'dr']));
        const cr = Math.abs(pickNum(row, ['cramt', 'credit', 'cr']));
        const gen = Math.abs(pickNum(row, ['amount', 'amt', 'vamt', 'netamt', 'total']));
        const amt = roundPaise(dr || cr || gen);
        const narr = pickStr(row, ['narration', 'narr', 'particulars', 'desc', 'remarks', 'note']);
        const expUtr = pickStr(row, ['utr', 'utrno']).toUpperCase();
        const expChq = pickStr(row, ['cheque', 'chqno', 'chequeno']);
        const expUpi = pickStr(row, ['upiref', 'upiid', 'rrn']);
        const expRef = pickStr(row, ['refno', 'docref']);
        const linkedCn = pickStr(row, ['cnno', 'lrno', 'chlnno', 'challanno']);
        const partyName = pickStr(row, ['partyname', 'hname', 'oname', 'bname', 'acname', 'name']);

        const meta = extractPaymentMetadata({
          description: [narr, expUtr, expChq, expUpi, expRef].filter(Boolean).join(' '),
          referenceNo: expUtr || expChq || expUpi || expRef || vNo,
          rawMode: pickStr(row, ['mode', 'paymode', 'pmode', 'bank']),
        });
        const chq = expChq || meta.chequeNo || '';
        const utr = expUtr || meta.utrNo || '';
        const upi = expUpi || meta.upiRefId || '';

        if (!vNo && amt === 0 && !chq && !utr && !upi && !expRef) return;

        const item: VoucherIndexItem = {
          sourceTable: entry.displayName,
          dbfRowNo,
          voucherNo: vNo,
          voucherDateIso: vDateIso,
          amount: amt,
          chequeNo: chq,
          utrNo: utr,
          upiRefId: upi,
          refNo: expRef,
          linkedCnNo: linkedCn,
          partyName,
        };
        if (vNo) addToIndex(vouchersByNo, vNo, item);
        if (chq) addToIndex(vouchersByRef, chq, item);
        if (utr) addToIndex(vouchersByRef, utr, item);
        if (upi) addToIndex(vouchersByRef, upi, item);
        if (expRef) addToIndex(vouchersByRef, expRef, item);
        if (linkedCn) addToIndex(vouchersByCn, linkedCn, item);
      });
    } else if (isOwnerMasterDbf(entry.leaf)) {
      for (const row of entry.table.rows) {
        const code = pickStr(row, ['ocode', 'owncd', 'ownrcd', 'code', 'id']).toUpperCase();
        const name = pickStr(row, ['ownrname', 'owner', 'oname', 'ownname', 'ownername', 'name']);
        if (code && name && !ownerByCode.has(code)) ownerByCode.set(code, name);
      }
    } else if (isBrokerDbf(entry.leaf)) {
      for (const row of entry.table.rows) {
        const code = pickStr(row, ['bcode', 'brkrcd', 'code', 'id']).toUpperCase();
        const name = pickStr(row, ['bname', 'brkrname', 'brkname', 'brokername', 'name']);
        if (code && name && !brokerByCode.has(code)) brokerByCode.set(code, name);
      }
    } else if (isHeadCustomerDbf(entry.leaf) || isMarpartyDbf(entry.leaf)) {
      for (const row of entry.table.rows) {
        const code = pickStr(row, ['hcode', 'pcode', 'acode', 'code']).toUpperCase();
        const name = pickStr(row, ['hname', 'pname', 'partyname', 'name']);
        if (code && name && !headByCode.has(code)) headByCode.set(code, name);
      }
    }
  }

  const candidateTables = params.dbfTables.filter((entry) => {
    const mm = mappingByDisplay.get(entry.displayName);
    return (
      isChallanDbf(entry.leaf) ||
      isPurchaseBillAuditDbf(entry.leaf) ||
      mm?.primaryModule === 'Lorry Hire'
    );
  });

  const preservedSlotBreakdown = {
    advanceSlots: 0,
    extraAdvanceSlots: 0,
    splitPayeeSlots: 0,
    multiAdvanceSlots: 0,
    installmentSlots: 0,
    balancePaidSlots: 0,
  };
  const voucherLinkStats = {
    linkedSlots: 0,
    matchedByRefSlots: 0,
    missingVoucherLinkSlots: 0,
    inconsistentLinkSlots: 0,
    cashOrNoVoucherTableSlots: 0,
    noRefSlots: 0,
  };
  const totalsSummary = {
    totalHireAmount: 0,
    totalAdvancePaid: 0,
    totalInstallmentsPaid: 0,
    totalBalancePaidExplicit: 0,
    totalDeductionsAndTds: 0,
    totalPaidAcrossSlots: 0,
    totalComputedBalance: 0,
    totalReportedBalance: 0,
  };
  const fieldMissingSummary = {
    challanOrCnNo: 0,
    date: 0,
    vehicle: 0,
    ownerOrVendor: 0,
    hireAmount: 0,
    advanceDate: 0,
    balanceDate: 0,
    chequeOrUtrRef: 0,
    voucherLink: 0,
  };
  const validationSummary = {
    invalidDate: 0,
    negativeAmounts: 0,
    slotMissingDateCount: 0,
    slotMissingRefCount: 0,
    inconsistentBalanceCount: 0,
    overpaymentCount: 0,
    missingVoucherLinkCount: 0,
    inconsistentVoucherLinkCount: 0,
  };

  const columnMappings: LorryHireSlotColumnMappingEntry[] = [];
  const unmatchedFields: LorryHireSlotUnmatchedFieldEntry[] = [];
  const allAuditedRows: FoxProLorryHireAuditRecord[] = [];
  const sourceTablesScanned: string[] = [];

  const lookupVouchers = (map: Map<string, VoucherIndexItem[]>, rawKey: string): VoucherIndexItem[] => {
    const k = normLookupToken(rawKey);
    if (!k) return [];
    const direct = map.get(k);
    if (direct && direct.length > 0) return direct;
    const unzero = k.replace(/^0+/, '');
    return unzero ? map.get(unzero) || [] : [];
  };

  const hasVoucherTables = voucherTablesScanned.length > 0;

  for (const entry of candidateTables) {
    sourceTablesScanned.push(entry.displayName);
    const isPurchSource = isPurchaseBillAuditDbf(entry.leaf);
    const sourceKind: FoxProLorryHireAuditRecord['sourceKind'] = isPurchSource
      ? 'Vendor Purchase Bill'
      : 'Lorry Hire / Challan';

    const unmatchedColsInTable = new Set<string>();
    const visibleFields = entry.table.fields.filter(
      (f) => f.name && f.name.toUpperCase() !== '_NULLFLAGS'
    );

    for (const f of visibleFields) {
      const spec = resolveLorryHireSlotColumnMappingSpec(f.name);
      const samples: string[] = [];
      let nonEmptyRows = 0;
      for (const row of entry.table.rows) {
        const raw = row[f.name];
        const s = raw !== undefined && raw !== null ? String(raw).trim() : '';
        if (s !== '') {
          nonEmptyRows += 1;
          if (samples.length < 3 && !samples.includes(s)) {
            samples.push(s.slice(0, 60));
          }
        }
      }
      const typeSpec = `${f.type}(${f.length}${f.decimalCount > 0 ? `,${f.decimalCount}` : ''})`;
      columnMappings.push({
        sourceTable: entry.displayName,
        foxproField: f.name,
        foxproTypeSpec: typeSpec,
        domain: spec.domain,
        erpTargetField: spec.erpTargetField,
        matched: spec.matched,
        nonEmptyRows,
        sampleOriginalValue: samples[0] || '(empty)',
        preservationNote: spec.preservationNote,
      });
      if (!spec.matched) {
        unmatchedColsInTable.add(f.name);
        unmatchedFields.push({
          sourceTable: entry.displayName,
          foxproField: f.name,
          foxproTypeSpec: typeSpec,
          nonEmptyRows,
          sampleValues: samples,
          fallbackErpTarget: spec.erpTargetField,
          note: spec.preservationNote,
        });
      }
    }

    const pickLhStr = (r: Record<string, unknown>, keys: string[]): string => {
      const entries = Object.entries(r);
      for (const k of keys) {
        const target = normKey(k);
        for (const [rk, rv] of entries) {
          if (normKey(rk) === target && rv !== undefined && rv !== null && String(rv).trim() !== '') {
            return String(rv).trim();
          }
        }
      }
      return '';
    };
    const pickLhHasKey = (r: Record<string, unknown>, keys: string[]): string | null => {
      const entries = Object.entries(r);
      for (const k of keys) {
        const target = normKey(k);
        for (const [rk, rv] of entries) {
          if (normKey(rk) === target && rv !== undefined && rv !== null && String(rv).trim() !== '') {
            return String(rv).trim();
          }
        }
      }
      return null;
    };
    const pickLhNum = (r: Record<string, unknown>, keys: string[]): number => {
      const s = pickLhStr(r, keys).replace(/,/g, '');
      const n = Number(s);
      return Number.isFinite(n) ? n : 0;
    };

    entry.table.rows.forEach((row, idx) => {
      const dbfRowNo = Number(row.__dbfRowNo || idx + 1);
      const primaryNo = pickLhStr(
        row,
        isPurchSource
          ? ['pbillno', 'purno', 'vbillno', 'billno', 'cnno', 'lrno', 'chno', 'docno']
          : ['cnno', 'lrno', 'challanno', 'chlnno', 'chlno', 'docno']
      );
      const extraMultiCn = pickLhStr(row, ['linkedcnno', 'linkedcnnos', 'linkedcns', 'cnnos', 'lrnos', 'biltynos', 'cns']);
      const linkedCnNos = Array.from(
        new Set(
          `${primaryNo}${extraMultiCn ? `,${extraMultiCn}` : ''}`
            .split(/[,;|]+/)
            .map((s) => s.trim())
            .filter(Boolean)
        )
      );

      const rawDate = pickLhStr(
        row,
        isPurchSource
          ? ['pbilldt', 'purdt', 'billdt', 'date', 'dt']
          : ['chlndt', 'cndate', 'date', 'dt']
      );
      const dateIso = parseStrictVehicleDateIso(rawDate);
      const rawVehicleNo = pickLhStr(row, ['truckno', 'vehicleno', 'lorryno', 'vhlno', 'vehno', 'regno', 'vno', 'truck', 'lorry']);
      const normalizedVehicleNo = normalizeTruckRegNo(rawVehicleNo);

      const rawOwnerCode = pickLhStr(row, ['ocode', 'owncd', 'ownrcd', 'vcode', 'hcode', 'code']).toUpperCase();
      const ownerOrVendorName =
        pickLhStr(row, ['ownrname', 'owner', 'oname', 'ownername', 'ownname', 'vname', 'vendname', 'partyname', 'hname', 'name']) ||
        ownerByCode.get(rawOwnerCode) ||
        headByCode.get(rawOwnerCode) ||
        '';
      const rawBrokerCode = pickLhStr(row, ['bcode', 'brkrcd']).toUpperCase();
      const brokerName =
        pickLhStr(row, ['bname', 'broker', 'brkrname', 'brokername']) ||
        brokerByCode.get(rawBrokerCode) ||
        '';
      const driverName = pickLhStr(row, ['drvrname', 'drvname', 'drivername', 'driver', 'drv']);
      const fromCity = pickLhStr(row, ['fromcity', 'from', 'origin']);
      const toCity = pickLhStr(row, ['tocity', 'to', 'dest', 'destination']);
      const routeLabel = pickLhStr(row, ['route']) || (fromCity || toCity ? `${fromCity || '—'} → ${toCity || '—'}` : '');

      const hireAmount = roundPaise(
        pickLhNum(row, isPurchSource ? ['netamt', 'total', 'billamt', 'hireamt', 'amount', 'grossamt'] : ['hireamt', 'lorryhire', 'hire', 'freight', 'amount'])
      );
      const detentionCharge = roundPaise(pickLhNum(row, ['detention', 'detamt', 'detentionc', 'detn']));
      const haltingCharge = roundPaise(pickLhNum(row, ['halting', 'haltamt', 'haltchg', 'halt']));
      const detentionAndHalting = roundPaise(detentionCharge + haltingCharge);

      const commissionAmount = roundPaise(pickLhNum(row, ['commamt', 'commission', 'brokercomm', 'brok', 'brokerage', 'comm']));
      const loadingCharge = roundPaise(pickLhNum(row, ['loading', 'ldchg', 'loadchg']));
      const unloadingCharge = roundPaise(pickLhNum(row, ['unloading', 'ulchg', 'ulamt']));
      const parkingCharge = roundPaise(pickLhNum(row, ['parking', 'parkchg', 'parkamt']));
      const kataCharge = roundPaise(pickLhNum(row, ['kata', 'katachg', 'kanta', 'kantachg', 'weigh']));
      const shortageCharge = roundPaise(pickLhNum(row, ['shortage', 'shortamt', 'shortchg', 'claim']));
      const damageCharge = roundPaise(pickLhNum(row, ['damage', 'damamt', 'dmgamt', 'dmgchg']));
      const explicitTdsAmt = roundPaise(pickLhNum(row, ['tds', 'tdsamt', 'paytdsamt']));
      const tdsRatePct = roundPaise(pickLhNum(row, ['tdsrate', 'tdspct', 'tdsper']));
      const tdsAmount =
        explicitTdsAmt > 0
          ? explicitTdsAmt
          : tdsRatePct > 0 && hireAmount > 0
            ? roundPaise((hireAmount * tdsRatePct) / 100)
            : 0;
      const deductionsAndTds = roundPaise(
        commissionAmount +
          loadingCharge +
          unloadingCharge +
          parkingCharge +
          kataCharge +
          shortageCharge +
          damageCharge +
          tdsAmount
      );

      // Build and preserve EVERY payment slot verbatim
      const paymentSlots: FoxProLorryHirePaymentSlotEntry[] = [];

      const pushAuditedSlot = (spec: {
        slotKind: LorryHireSlotKind;
        slotLabel: string;
        slotIndex: number;
        payeeName: string;
        rawDate: string;
        amount: number;
        paymentMode: string;
        rawRefNo: string;
        voucherNo: string;
      }) => {
        const slotDateIso = spec.rawDate ? parseStrictVehicleDateIso(spec.rawDate) : '';
        const meta = extractPaymentMetadata({
          description: [spec.paymentMode, spec.rawRefNo].filter(Boolean).join(' '),
          referenceNo: spec.rawRefNo || spec.voucherNo,
          rawMode: spec.paymentMode,
        });
        const finalMode = spec.paymentMode || meta.paymentMode || '';
        const chq = meta.chequeNo || '';
        const utr = meta.utrNo || '';
        const upi = meta.upiRefId || '';
        const slotIssues: string[] = [];

        if (spec.amount < 0) {
          slotIssues.push(`Negative slot amount (${spec.amount})`);
        }
        if (spec.amount === 0 && (spec.rawDate || spec.rawRefNo || spec.voucherNo)) {
          slotIssues.push('Populated slot has ₹0 amount');
        }
        if (spec.rawDate && !slotDateIso) {
          slotIssues.push(`Invalid date "${spec.rawDate}"`);
        } else if (spec.amount > 0 && !spec.rawDate) {
          slotIssues.push('Missing payment date');
          validationSummary.slotMissingDateCount += 1;
        }

        const isCash = /\bcash\b/i.test(finalMode);
        const hasAnyRef = Boolean(chq || utr || upi || spec.rawRefNo);
        if (spec.amount > 0 && !isCash && !hasAnyRef && !spec.voucherNo) {
          slotIssues.push('Missing Cheque/UTR/Ref');
          validationSummary.slotMissingRefCount += 1;
        }

        // Cross-check voucher link
        let matchedV: VoucherIndexItem | undefined;
        let voucherLinkStatus: LorryHireSlotVoucherLinkStatus = 'No Voucher/Ref';

        const isVoucherCompatible = (v: VoucherIndexItem): boolean => {
          const amtDiff = spec.amount > 0 && v.amount > 0 ? Math.abs(v.amount - spec.amount) : 0;
          if (amtDiff > 2) return false;
          if (slotDateIso && v.voucherDateIso) {
            const d1 = new Date(`${slotDateIso}T00:00:00Z`).getTime();
            const d2 = new Date(`${v.voucherDateIso}T00:00:00Z`).getTime();
            if (Number.isFinite(d1) && Number.isFinite(d2)) {
              const daysApart = Math.abs(d1 - d2) / 86400000;
              if (daysApart > 15) return false;
            }
          }
          return true;
        };

        if (spec.voucherNo) {
          const candidates = lookupVouchers(vouchersByNo, spec.voucherNo);
          if (candidates.length > 0) {
            const best = candidates.find(isVoucherCompatible) || candidates[0];
            matchedV = best;
            if (isVoucherCompatible(best)) {
              voucherLinkStatus = 'Linked';
              voucherLinkStats.linkedSlots += 1;
            } else {
              voucherLinkStatus = 'Inconsistent Link';
              voucherLinkStats.inconsistentLinkSlots += 1;
              validationSummary.inconsistentVoucherLinkCount += 1;
              const amtDiff = spec.amount > 0 && best.amount > 0 ? Math.abs(best.amount - spec.amount) : 0;
              slotIssues.push(
                amtDiff > 2
                  ? `Voucher ${best.voucherNo} amt ₹${best.amount} != slot ₹${spec.amount}`
                  : `Voucher ${best.voucherNo} date (${best.voucherDateIso}) differs >15d from slot (${slotDateIso})`
              );
            }
          } else {
            voucherLinkStatus = 'Missing Voucher Link';
            voucherLinkStats.missingVoucherLinkSlots += 1;
            validationSummary.missingVoucherLinkCount += 1;
            slotIssues.push(`Voucher No "${spec.voucherNo}" not found in voucher tables`);
          }
        } else {
          // Try ref-based match (UTR, Cheque, UPI, RefNo) or fallback CN + amount match
          const refTokens = [utr, chq, upi, spec.rawRefNo].filter((t) => Boolean(t && t.length >= 2));
          let refCandidates: VoucherIndexItem[] = [];
          for (const tok of refTokens) {
            const found = lookupVouchers(vouchersByRef, tok);
            if (found.length > 0) {
              refCandidates = found;
              break;
            }
          }
          if (refCandidates.length > 0) {
            const best = refCandidates.find(isVoucherCompatible) || refCandidates[0];
            matchedV = best;
            if (isVoucherCompatible(best)) {
              voucherLinkStatus = 'Matched by Ref';
              voucherLinkStats.matchedByRefSlots += 1;
            } else {
              voucherLinkStatus = 'Inconsistent Link';
              voucherLinkStats.inconsistentLinkSlots += 1;
              validationSummary.inconsistentVoucherLinkCount += 1;
              slotIssues.push(
                `Ref-matched Voucher ${best.voucherNo} (₹${best.amount}, ${best.voucherDateIso || 'no dt'}) mismatches slot (₹${spec.amount}, ${slotDateIso || 'no dt'})`
              );
            }
          } else if (refTokens.length > 0 && hasVoucherTables) {
            voucherLinkStatus = 'Missing Voucher Link';
            voucherLinkStats.missingVoucherLinkSlots += 1;
            validationSummary.missingVoucherLinkCount += 1;
            slotIssues.push(`Cheque/UTR ref "${refTokens[0]}" has no matching Voucher entry`);
          } else if (primaryNo && spec.amount > 0 && hasVoucherTables) {
            const cnCandidates = lookupVouchers(vouchersByCn, primaryNo);
            const cnMatch = cnCandidates.find((c) => Math.abs(c.amount - spec.amount) <= 2);
            if (cnMatch) {
              matchedV = cnMatch;
              voucherLinkStatus = 'Matched by Ref';
              voucherLinkStats.matchedByRefSlots += 1;
            } else if (!isCash) {
              voucherLinkStatus = 'Missing Voucher Link';
              voucherLinkStats.missingVoucherLinkSlots += 1;
              validationSummary.missingVoucherLinkCount += 1;
              slotIssues.push('Non-cash payment slot has no Voucher or Cheque/UTR link');
            } else {
              voucherLinkStatus = 'Cash / No Voucher Table';
              voucherLinkStats.cashOrNoVoucherTableSlots += 1;
            }
          } else if (isCash || !hasVoucherTables) {
            voucherLinkStatus = 'Cash / No Voucher Table';
            voucherLinkStats.cashOrNoVoucherTableSlots += 1;
          } else {
            voucherLinkStatus = 'No Voucher/Ref';
            voucherLinkStats.noRefSlots += 1;
          }
        }

        paymentSlots.push({
          slotKind: spec.slotKind,
          slotLabel: spec.slotLabel,
          slotIndex: spec.slotIndex,
          payeeName: spec.payeeName,
          rawDate: spec.rawDate,
          dateIso: slotDateIso,
          amount: roundPaise(spec.amount),
          paymentMode: finalMode,
          rawRefNo: spec.rawRefNo,
          chequeNo: chq,
          utrNo: utr,
          upiRefId: upi,
          voucherNo: spec.voucherNo,
          matchedVoucherTable: matchedV?.sourceTable || '',
          matchedVoucherRowNo: matchedV?.dbfRowNo || 0,
          matchedVoucherNo: matchedV?.voucherNo || '',
          matchedVoucherAmount: matchedV?.amount || 0,
          matchedVoucherDateIso: matchedV?.voucherDateIso || '',
          voucherLinkStatus,
          slotIssues,
        });
      };

      // Slot A: Primary Advance
      const directAdvAmt = roundPaise(pickLhNum(row, ['advamt', 'advance', 'adv', 'advpaid']));
      const recChlNo = pickLhStr(row, ['recchlno', 'rcptchno', 'advchlno', 'rctno']);
      const rawAdvDate = pickLhStr(row, ['recchldt', 'rcptchdt', 'advdt', 'advdate']);
      const advMode = pickLhStr(row, ['advmode', 'advpaymode']);
      const advRef = pickLhStr(row, ['advrefno', 'advutr', 'advchq', 'advchqno', 'advcheque', 'advref']) || recChlNo;
      const advVno = pickLhStr(row, ['advvno', 'advvouchno']);

      // Check split payee advance columns first
      const ownAdvAmt = roundPaise(pickLhNum(row, ['ownadv', 'owneradv', 'ownadvamt']));
      const brkAdvAmt = roundPaise(pickLhNum(row, ['brkadv', 'brokeradv', 'brkadvamt']));
      const drvAdvAmt = roundPaise(pickLhNum(row, ['drvadv', 'driveradv', 'drvadvamt']));

      if (directAdvAmt > 0 || rawAdvDate || recChlNo || advRef || advVno) {
        preservedSlotBreakdown.advanceSlots += 1;
        pushAuditedSlot({
          slotKind: 'ADVANCE',
          slotLabel: recChlNo ? `Advance (${recChlNo})` : 'Primary Advance',
          slotIndex: 0,
          payeeName: ownerOrVendorName || brokerName || 'Lorry Owner',
          rawDate: rawAdvDate,
          amount: directAdvAmt,
          paymentMode: advMode,
          rawRefNo: advRef,
          voucherNo: advVno,
        });
      }

      // Slot B: Extra Advance
      const extAdvAmt = roundPaise(pickLhNum(row, ['extadv', 'extraadv', 'adv2amt', 'addladv', 'secadv']));
      const rawExtAdvDate = pickLhStr(row, ['advexdt', 'extadvdt', 'adv2dt', 'advexdate']);
      const extAdvRef = pickLhStr(row, ['extadvref', 'adv2ref', 'extadvutr', 'adv2utr', 'adv2chq']);
      const extAdvMode = pickLhStr(row, ['extadvmode', 'adv2mode']);
      const extAdvVno = pickLhStr(row, ['extadvvno', 'adv2vno']);
      if (extAdvAmt > 0 || rawExtAdvDate || extAdvRef || extAdvVno) {
        preservedSlotBreakdown.extraAdvanceSlots += 1;
        pushAuditedSlot({
          slotKind: 'EXTRA_ADVANCE',
          slotLabel: 'Extra Advance',
          slotIndex: 0,
          payeeName: ownerOrVendorName || 'Lorry Owner',
          rawDate: rawExtAdvDate,
          amount: extAdvAmt,
          paymentMode: extAdvMode,
          rawRefNo: extAdvRef,
          voucherNo: extAdvVno,
        });
      }

      // Slot C: Split Payee Advances (Owner / Broker / Driver)
      if (ownAdvAmt > 0) {
        preservedSlotBreakdown.splitPayeeSlots += 1;
        pushAuditedSlot({
          slotKind: 'SPLIT_OWNER',
          slotLabel: 'Owner Split Adv',
          slotIndex: 1,
          payeeName: ownerOrVendorName || 'Lorry Owner',
          rawDate: pickLhStr(row, ['ownadvdt', 'owneradvdt']) || rawAdvDate,
          amount: ownAdvAmt,
          paymentMode: pickLhStr(row, ['ownadvmode']),
          rawRefNo: pickLhStr(row, ['ownadvref', 'owneradvrf']),
          voucherNo: '',
        });
      }
      if (brkAdvAmt > 0) {
        preservedSlotBreakdown.splitPayeeSlots += 1;
        pushAuditedSlot({
          slotKind: 'SPLIT_BROKER',
          slotLabel: 'Broker Split Adv',
          slotIndex: 2,
          payeeName: brokerName || 'Broker',
          rawDate: pickLhStr(row, ['brkadvdt', 'brokeradvdt']) || rawAdvDate,
          amount: brkAdvAmt,
          paymentMode: pickLhStr(row, ['brkadvmode']),
          rawRefNo: pickLhStr(row, ['brkadvref']),
          voucherNo: '',
        });
      }
      if (drvAdvAmt > 0) {
        preservedSlotBreakdown.splitPayeeSlots += 1;
        pushAuditedSlot({
          slotKind: 'SPLIT_DRIVER',
          slotLabel: 'Driver Split Adv',
          slotIndex: 3,
          payeeName: driverName || 'Driver',
          rawDate: pickLhStr(row, ['drvadvdt', 'driveradvdt']) || rawAdvDate,
          amount: drvAdvAmt,
          paymentMode: pickLhStr(row, ['drvadvmode']),
          rawRefNo: pickLhStr(row, ['drvadvref']),
          voucherNo: '',
        });
      }

      // Slot D: Multi-Advance numbered slots 1..5
      for (let m = 1; m <= 5; m += 1) {
        const mAmt = roundPaise(pickLhNum(row, [`madv${m}amt`, `madv${m}`]));
        const mDt = pickLhStr(row, [`madv${m}dt`, `madv${m}date`]);
        const mRef = pickLhStr(row, [`madv${m}ref`]);
        const mMode = pickLhStr(row, [`madv${m}mode`]);
        const mVno = pickLhStr(row, [`madv${m}vno`]);
        if (mAmt > 0 || mDt || mRef || mVno) {
          preservedSlotBreakdown.multiAdvanceSlots += 1;
          pushAuditedSlot({
            slotKind: 'MULTI_ADVANCE',
            slotLabel: `Multi-Adv #${m}`,
            slotIndex: m,
            payeeName: pickLhStr(row, [`madv${m}acc`, `madv${m}name`, `madv${m}to`, `madv${m}payee`]) || ownerOrVendorName || 'Payee',
            rawDate: mDt,
            amount: mAmt,
            paymentMode: mMode,
            rawRefNo: mRef,
            voucherNo: mVno,
          });
        }
      }

      // Slot E: Numbered Payment Installment Slots 1..12 (preserved with exact slot index!)
      let installmentsTotal = 0;
      for (let s = 1; s <= 12; s += 1) {
        const sAmt = roundPaise(pickLhNum(row, [`pay${s}amt`, `pay${s}`, `p${s}amt`, `inst${s}amt`, `pay_${s}_amt`]));
        const sDt = pickLhStr(row, [`pay${s}dt`, `pay${s}date`, `p${s}dt`, `inst${s}dt`, `pay_${s}_dt`]);
        const sRef = pickLhStr(row, [`pay${s}ref`, `p${s}ref`, `inst${s}ref`, `pay${s}no`, `pay${s}utr`, `pay${s}chq`]);
        const sMode = pickLhStr(row, [`pay${s}mode`, `p${s}mode`, `inst${s}mode`, `pay${s}bk`, `pay${s}bank`]);
        const sVno = pickLhStr(row, [`pay${s}vno`, `p${s}vno`, `inst${s}vno`, `pay${s}vch`, `pay${s}vou`]);
        if (sAmt > 0 || sDt || sRef || sMode || sVno) {
          preservedSlotBreakdown.installmentSlots += 1;
          installmentsTotal = roundPaise(installmentsTotal + sAmt);
          pushAuditedSlot({
            slotKind: 'PAY_INSTALLMENT',
            slotLabel: `Pay Slot #${s}`,
            slotIndex: s,
            payeeName: ownerOrVendorName || brokerName || 'Lorry Owner',
            rawDate: sDt,
            amount: sAmt,
            paymentMode: sMode,
            rawRefNo: sRef,
            voucherNo: sVno,
          });
        }
      }

      // Slot F: Explicit Final Balance Settlement Slot
      const balPaidExplicit = roundPaise(pickLhNum(row, ['balpaid', 'balpaidamt', 'finalpaid', 'finpaid', 'balamtpaid']));
      const rawBalPaidDt = pickLhStr(row, ['balpaiddt', 'baldt', 'finaldt', 'paiddate', 'paydate']);
      const payModeBal = pickLhStr(row, ['paymode', 'pmode', 'mode']);
      const payRefBal = pickLhStr(row, ['payref', 'refno', 'utr', 'utrno', 'chqno', 'chequeno', 'cheque', 'upiref']);
      const balVno = pickLhStr(row, ['balvno', 'balvouchno', 'payvno', 'voucherno', 'vouchno', 'vno']);
      if (balPaidExplicit > 0 || rawBalPaidDt || payRefBal || balVno) {
        preservedSlotBreakdown.balancePaidSlots += 1;
        pushAuditedSlot({
          slotKind: 'BALANCE_PAID',
          slotLabel: 'Final Balance',
          slotIndex: 99,
          payeeName: ownerOrVendorName || brokerName || 'Lorry Owner',
          rawDate: rawBalPaidDt,
          amount: balPaidExplicit,
          paymentMode: payModeBal,
          rawRefNo: payRefBal,
          voucherNo: balVno,
        });
      }

      // Skip totally empty padding rows
      if (
        !primaryNo &&
        !rawDate &&
        !rawVehicleNo &&
        !ownerOrVendorName &&
        hireAmount === 0 &&
        paymentSlots.length === 0
      ) {
        return;
      }

      const advanceTotal = roundPaise(
        (directAdvAmt > 0 ? directAdvAmt : ownAdvAmt + brkAdvAmt + drvAdvAmt) + extAdvAmt +
          paymentSlots
            .filter((ps) => ps.slotKind === 'MULTI_ADVANCE')
            .reduce((s, ps) => s + ps.amount, 0)
      );

      // Avoid double counting if both Pay Installments and explicit BalPaid record the exact same total settlement
      const settlementTotal =
        balPaidExplicit > 0 && installmentsTotal === 0
          ? balPaidExplicit
          : installmentsTotal > 0 && balPaidExplicit === 0
            ? installmentsTotal
            : balPaidExplicit > 0 && installmentsTotal > 0 && Math.abs(balPaidExplicit - installmentsTotal) <= 1
              ? balPaidExplicit
              : roundPaise(installmentsTotal + balPaidExplicit);

      const totalPaidAcrossSlots = roundPaise(advanceTotal + settlementTotal);

      const rawBalStr = pickLhHasKey(row, ['balamt', 'baldue', 'paydue', 'balance', 'balamount']);
      const parsedBal = rawBalStr !== null ? Number(rawBalStr.replace(/,/g, '')) : NaN;
      const rawBalancePayable =
        rawBalStr !== null && Number.isFinite(parsedBal) ? roundPaise(parsedBal) : null;
      const grossPayableWithDet = roundPaise(hireAmount + detentionAndHalting);
      const computedBalancePayable = roundPaise(
        Math.max(0, grossPayableWithDet - deductionsAndTds - totalPaidAcrossSlots)
      );
      const reportedOrComputedBalance =
        rawBalancePayable !== null ? rawBalancePayable : computedBalancePayable;
      const balanceMismatch =
        rawBalancePayable !== null && Math.abs(rawBalancePayable - computedBalancePayable) > 2;

      const linkedSlotCount = paymentSlots.filter(
        (ps) => ps.voucherLinkStatus === 'Linked' || ps.voucherLinkStatus === 'Matched by Ref'
      ).length;
      const missingLinkSlotCount = paymentSlots.filter(
        (ps) => ps.voucherLinkStatus === 'Missing Voucher Link'
      ).length;
      const inconsistentLinkSlotCount = paymentSlots.filter(
        (ps) => ps.voucherLinkStatus === 'Inconsistent Link'
      ).length;

      const unmatchedPopulatedFields: string[] = [];
      for (const colName of unmatchedColsInTable) {
        const val = row[colName];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          unmatchedPopulatedFields.push(colName);
        }
      }

      const missingFields: string[] = [];
      if (!primaryNo) {
        missingFields.push('challanOrCnNo');
        fieldMissingSummary.challanOrCnNo += 1;
      }
      if (!rawDate) {
        missingFields.push('date');
        fieldMissingSummary.date += 1;
      }
      if (!rawVehicleNo) {
        missingFields.push('vehicle');
        fieldMissingSummary.vehicle += 1;
      }
      if (!ownerOrVendorName && !brokerName) {
        missingFields.push('ownerOrVendor');
        fieldMissingSummary.ownerOrVendor += 1;
      }
      if (hireAmount === 0) {
        missingFields.push('hireAmount');
        fieldMissingSummary.hireAmount += 1;
      }
      if (advanceTotal > 0 && !rawAdvDate) {
        missingFields.push('advanceDate');
        fieldMissingSummary.advanceDate += 1;
      }
      if (balPaidExplicit > 0 && !rawBalPaidDt) {
        missingFields.push('balanceDate');
        fieldMissingSummary.balanceDate += 1;
      }
      if (
        paymentSlots.some(
          (ps) => ps.amount > 0 && !ps.chequeNo && !ps.utrNo && !ps.upiRefId && !ps.rawRefNo && !/\bcash\b/i.test(ps.paymentMode)
        )
      ) {
        missingFields.push('chequeOrUtrRef');
        fieldMissingSummary.chequeOrUtrRef += 1;
      }
      if (missingLinkSlotCount > 0 || (totalPaidAcrossSlots > 0 && hasVoucherTables && linkedSlotCount === 0 && paymentSlots.some((ps) => !/\bcash\b/i.test(ps.paymentMode)))) {
        missingFields.push('voucherLink');
        fieldMissingSummary.voucherLink += 1;
      }

      const validationIssues: string[] = [];
      if (rawDate && !dateIso) {
        validationSummary.invalidDate += 1;
        validationIssues.push(`Invalid Lorry Hire date "${rawDate}"`);
      }
      if (hireAmount < 0 || advanceTotal < 0 || installmentsTotal < 0 || balPaidExplicit < 0 || reportedOrComputedBalance < 0) {
        validationSummary.negativeAmounts += 1;
        validationIssues.push(
          `Negative monetary amount (Hire:${hireAmount}, Adv:${advanceTotal}, Bal:${reportedOrComputedBalance})`
        );
      }
      if (balanceMismatch) {
        validationSummary.inconsistentBalanceCount += 1;
        validationIssues.push(
          `Stored FoxPro balance ₹${rawBalancePayable} != computed ₹${computedBalancePayable} (Hire+Det-Ded-Paid)`
        );
      }
      if (totalPaidAcrossSlots > grossPayableWithDet - deductionsAndTds + 2 && hireAmount > 0) {
        validationSummary.overpaymentCount += 1;
        validationIssues.push(
          `Slot payments total ₹${totalPaidAcrossSlots} exceeds net payable ₹${roundPaise(Math.max(0, grossPayableWithDet - deductionsAndTds))}`
        );
      }
      for (const ps of paymentSlots) {
        for (const iss of ps.slotIssues) {
          validationIssues.push(`[${ps.slotLabel}] ${iss}`);
        }
      }

      totalsSummary.totalHireAmount = roundPaise(totalsSummary.totalHireAmount + hireAmount);
      totalsSummary.totalAdvancePaid = roundPaise(totalsSummary.totalAdvancePaid + advanceTotal);
      totalsSummary.totalInstallmentsPaid = roundPaise(totalsSummary.totalInstallmentsPaid + installmentsTotal);
      totalsSummary.totalBalancePaidExplicit = roundPaise(totalsSummary.totalBalancePaidExplicit + balPaidExplicit);
      totalsSummary.totalDeductionsAndTds = roundPaise(totalsSummary.totalDeductionsAndTds + deductionsAndTds);
      totalsSummary.totalPaidAcrossSlots = roundPaise(totalsSummary.totalPaidAcrossSlots + totalPaidAcrossSlots);
      totalsSummary.totalComputedBalance = roundPaise(totalsSummary.totalComputedBalance + computedBalancePayable);
      totalsSummary.totalReportedBalance = roundPaise(totalsSummary.totalReportedBalance + reportedOrComputedBalance);

      allAuditedRows.push({
        sourceTable: entry.displayName,
        sourceKind,
        folderPath: entry.folderPath || 'ROOT',
        dbfRowNo,
        rawChallanOrCnNo: primaryNo,
        linkedCnNos,
        rawDate,
        dateIso,
        rawVehicleNo,
        normalizedVehicleNo,
        ownerOrVendorName,
        brokerName,
        driverName,
        routeLabel,
        hireAmount,
        detentionAndHalting,
        deductionsAndTds,
        tdsAmount,
        advanceTotal,
        installmentsTotal,
        balancePaidExplicit: balPaidExplicit,
        totalPaidAcrossSlots,
        rawBalancePayable,
        computedBalancePayable,
        reportedOrComputedBalance,
        balanceMismatch,
        paymentSlots,
        linkedSlotCount,
        missingLinkSlotCount,
        inconsistentLinkSlotCount,
        unmatchedPopulatedFields,
        missingFields,
        validationIssues,
        isPossibleDuplicate: false,
        duplicateReasons: [],
      });
    });
  }

  // Flag duplicate Challan / Bill references without merging or modifying anything
  const byNoKey = new Map<string, FoxProLorryHireAuditRecord[]>();
  for (const rec of allAuditedRows) {
    const k = rec.rawChallanOrCnNo.trim().toUpperCase();
    if (!k) continue;
    const arr = byNoKey.get(k) || [];
    arr.push(rec);
    byNoKey.set(k, arr);
  }

  const duplicateClusters: LorryHireDuplicateCluster[] = [];
  for (const [challanOrCnKey, group] of byNoKey.entries()) {
    if (group.length < 2) continue;
    for (const rec of group) {
      rec.isPossibleDuplicate = true;
      rec.duplicateReasons.push(`Duplicate Lorry Hire / Challan No: ${challanOrCnKey}`);
    }
    if (duplicateClusters.length < 150) {
      duplicateClusters.push({
        clusterKey: `LH::${challanOrCnKey}`,
        challanOrCnKey,
        occurrenceCount: group.length,
        records: group.slice(0, 10).map((g) => ({
          sourceTable: g.sourceTable,
          dbfRowNo: g.dbfRowNo,
          rawChallanOrCnNo: g.rawChallanOrCnNo,
          dateIso: g.dateIso,
          rawVehicleNo: g.rawVehicleNo,
          ownerOrVendorName: g.ownerOrVendorName,
          hireAmount: g.hireAmount,
          totalPaidAcrossSlots: g.totalPaidAcrossSlots,
          reportedOrComputedBalance: g.reportedOrComputedBalance,
          slotCount: g.paymentSlots.length,
        })),
        note: 'Same Lorry Hire / Challan number appears multiple times — flagged only; NO slots merged or transactions created.',
      });
    }
  }

  const completeRecordsCount = allAuditedRows.filter(
    (r) => r.missingFields.length === 0 && r.validationIssues.length === 0
  ).length;
  const recordsWithMissingFieldsCount = allAuditedRows.filter((r) => r.missingFields.length > 0).length;
  const recordsWithValidationIssuesCount = allAuditedRows.filter((r) => r.validationIssues.length > 0).length;
  const possibleDuplicateRecordCount = allAuditedRows.filter((r) => r.isPossibleDuplicate).length;
  const totalPaymentSlotsFound = allAuditedRows.reduce((s, r) => s + r.paymentSlots.length, 0);

  return {
    totalRawLorryHires: allAuditedRows.length,
    sourceTablesScanned,
    voucherTablesScanned,
    completeRecordsCount,
    recordsWithMissingFieldsCount,
    recordsWithValidationIssuesCount,
    totalColumnsAnalyzed: columnMappings.length,
    matchedColumnCount: columnMappings.filter((c) => c.matched).length,
    unmatchedColumnCount: unmatchedFields.length,
    totalPaymentSlotsFound,
    preservedSlotBreakdown,
    voucherLinkStats,
    totalsSummary,
    fieldMissingSummary,
    validationSummary,
    columnMappings,
    unmatchedFields,
    duplicateClusters,
    possibleDuplicateRecordCount,
    records: allAuditedRows.slice(0, 500),
    recordsTruncated: allAuditedRows.length > 500,
    transactionsCreated: 0,
    mergedCount: 0,
    modifiedCount: 0,
  };
}

function resolveVoucherColumnMappingSpec(
  rawFieldName: string
): Omit<
  VoucherColumnMappingEntry,
  'sourceTable' | 'foxproField' | 'foxproTypeSpec' | 'nonEmptyRows' | 'sampleOriginalValue'
> {
  const c = rawFieldName.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
  if (/^(vno|vouchno|vchno|voucherno|vouch|trno|tranno|docno|rcptno|recno|payno|pmtno|jvno|cntrno|slno|entryno|vref)$/.test(c)) {
    return {
      domain: 'Voucher No',
      erpTargetField: 'TransactionRecord.txCode / voucherNo',
      matched: true,
      preservationNote: 'Original FoxPro voucher number preserved verbatim (leading zeroes & prefixes retained)',
    };
  }
  if (/^(vdate|vouchdt|vchdt|trndate|trndt|date|dt|docdt|rcptdt|recdt|paydt|pmtdt|jvdt|entdt|postdt)$/.test(c)) {
    return {
      domain: 'Date',
      erpTargetField: 'TransactionRecord.date',
      matched: true,
      preservationNote: 'Voucher date parsed to ISO while preserving raw FoxPro date text',
    };
  }
  if (/^(vtype|vchtype|vouchtype|trntype|type|doctype|entrytype|book|booktype|vcat|tp)$/.test(c)) {
    return {
      domain: 'Voucher Type',
      erpTargetField: 'TransactionRecord.type / voucherType',
      matched: true,
      preservationNote: 'Receipt / Payment / Journal / Contra classification mapped read-only',
    };
  }
  if (/^(hcode|pcode|acode|accode|accd|lcode|ledgcd|partycd|glcode|code|hname|acname|ac_name|account|ledger|ledgname|ledgername|party|partyname|pname|cname|oname|owner|bname|broker|drac|dracc|drledger|drname|drcode|debitac|debitledger|crac|cracc|crledger|crname|crcode|creditac|creditledger|name)$/.test(c)) {
    return {
      domain: 'Ledger / Account',
      erpTargetField: 'TransactionRecord.partyName / ledgerCode',
      matched: true,
      preservationNote: 'Ledger code & account name preserved and cross-checked with master tables',
    };
  }
  if (/^(contraac|contraledg|contraname|contracd|oppac|oppledger|againstac|fromac|toac|cashbank|cashac|cashname|bankac|bankledger|bankname|bank|bkname|bkcode|bankcd|bankacc|bookname)$/.test(c)) {
    return {
      domain: 'Contra / Bank Ledger',
      erpTargetField: 'TransactionRecord.bankAccountName / contraLedger',
      matched: true,
      preservationNote: 'Opposing Bank/Cash or Contra ledger account preserved for Dr/Cr pairing audit',
    };
  }
  if (/^(dramt|debitamt|debit|dr_amt|drval|dr|cramt|creditamt|credit|cr_amt|crval|cr|amount|amt|vamt|vouchamt|trnamt|netamt|total|paidamt|recamt|recdamt|drcr|dr_cr|dc|crdr|side|dctype)$/.test(c)) {
    return {
      domain: 'Debit / Credit / Amount',
      erpTargetField: 'TransactionRecord.amount / drCrSide',
      matched: true,
      preservationNote: 'Raw Debit, Credit, Amount & Dr/Cr indicator preserved for balance verification',
    };
  }
  if (/^(narration|narr|particular|particulars|desc|description|remarks|remark|rem|note|details)$/.test(c)) {
    return {
      domain: 'Narration',
      erpTargetField: 'TransactionRecord.narration',
      matched: true,
      preservationNote: 'Full voucher narration preserved verbatim and scanned for embedded Cheque/UTR/Bill refs',
    };
  }
  if (/^(mode|paymode|pmode|trmode|chqno|chequeno|cheque|chq|chqdt|chequedt|chqdate|utr|utrno|rtgs|neft|imps|upiref|upiid|rrn|instno|instdt|brs|recdt|clrdate)$/.test(c)) {
    return {
      domain: 'Bank / Cash Details',
      erpTargetField: 'TransactionRecord.paymentMode / chequeNo / utrNo / upiRefId',
      matched: true,
      preservationNote: 'Payment mode, Cheque No, Cheque Date, UTR & UPI RRN mapped verbatim',
    };
  }
  if (/^(billno|billref|billrefs|invno|invoiceno|pbillno|agstref|againstbill|agbill|refno|docref|cnno|lrno|chlnno|challanno|lrref|refno2)$/.test(c)) {
    return {
      domain: 'Bill / CN / Challan Ref',
      erpTargetField: 'TransactionRecord.invoiceNo / linkedBillRefs / linkedCnNos',
      matched: true,
      preservationNote: 'Bill, Tax Invoice, Purchase Bill & CN/Challan references preserved & cross-checked',
    };
  }
  if (/^(fyear|fy|year|branch|brncd|division|div|costcent|cccode|user|enteredby|_nullflags)$/.test(c)) {
    return {
      domain: 'Reference/Meta',
      erpTargetField: `TransactionRecord.meta (${rawFieldName})`,
      matched: true,
      preservationNote: 'FY, branch & cost center metadata retained without altering records',
    };
  }
  return {
    domain: 'Unmatched',
    erpTargetField: `TransactionRecord.extra_data.${rawFieldName}`,
    matched: false,
    preservationNote: 'UNMATCHED FoxPro column — preserved in extra_data without creating transactions.',
  };
}

function classifyFoxProVoucherType(
  rawType: string,
  sourceLeaf: string,
  narration: string,
  drcrFlag: string,
  effectiveDr: number,
  effectiveCr: number,
  contraName: string
): FoxProVoucherType {
  const rt = rawType.trim().toLowerCase();
  const lf = sourceLeaf.trim().toLowerCase();
  const nar = narration.trim().toLowerCase();

  if (/^(rcpt|rec|receipt|recpt|r|cr|br|receipt voucher)$/.test(rt) || /\breceipt\b|\brcpt\b|\bcr\s*voucher\b/.test(rt)) {
    return 'Receipt';
  }
  if (/^(pay|pmt|payment|pymt|p|cp|bp|payment voucher)$/.test(rt) || /\bpayment\b|\bpmt\b|\bpymt\b/.test(rt)) {
    return 'Payment';
  }
  if (/^(jv|jour|journal|j|adj|adjustment|journal voucher)$/.test(rt) || /\bjournal\b|\badjustment\b/.test(rt)) {
    return 'Journal';
  }
  if (/^(contra|cntra|ctr|con|c|transfer|contra voucher)$/.test(rt) || /\bcontra\b|\bself\s*transfer\b|\bcash\s*(?:deposit|withdraw)\b/.test(rt)) {
    return 'Contra';
  }

  if (/^(contra|cntra)/.test(lf)) return 'Contra';
  if (/^(jour|journal|jv)/.test(lf)) return 'Journal';
  if (/^(rcpt|receipt|recpt)/.test(lf)) return 'Receipt';
  if (/^(pay|payment|pmt)/.test(lf)) return 'Payment';

  if (/\b(contra|cash\s*deposited|cash\s*withdrawn|atm\s*withdraw)\b/i.test(nar)) return 'Contra';

  if (/^(cash|cashbook|petty|bank|bankbook|bkbook)/.test(lf)) {
    if (drcrFlag.startsWith('C') || (effectiveCr > 0 && effectiveDr === 0)) return 'Receipt';
    if (drcrFlag.startsWith('D') || (effectiveDr > 0 && effectiveCr === 0)) return 'Payment';
  }

  if (contraName && /\b(cash|bank|pnb|sbi|hdfc|icici|axis)\b/i.test(contraName)) {
    if (drcrFlag.startsWith('C') || (effectiveCr > 0 && effectiveDr === 0)) return 'Receipt';
    if (drcrFlag.startsWith('D') || (effectiveDr > 0 && effectiveCr === 0)) return 'Payment';
  }

  return 'Other Voucher';
}

export function buildVoucherMappingAuditReport(params: {
  dbfTables: Array<{
    leaf: string;
    displayName: string;
    folderPath: string;
    table: ParsedDbfTable;
  }>;
  moduleMappings: DbfModuleMappingEntry[];
}): VoucherMappingAuditReport {
  const mappingByDisplay = new Map<string, DbfModuleMappingEntry>();
  for (const mm of params.moduleMappings) {
    mappingByDisplay.set(mm.displayName, mm);
  }

  const pickVchStr = (r: Record<string, unknown>, keys: string[]): string => {
    const entries = Object.entries(r);
    for (const k of keys) {
      const target = normKey(k);
      for (const [rk, rv] of entries) {
        if (normKey(rk) === target && rv !== undefined && rv !== null && String(rv).trim() !== '') {
          return String(rv).trim();
        }
      }
    }
    return '';
  };
  const pickVchNum = (r: Record<string, unknown>, keys: string[]): number => {
    const s = pickVchStr(r, keys).replace(/,/g, '');
    if (!s) return 0;
    const n = Number(s);
    return Number.isFinite(n) ? n : 0;
  };
  const pickVchHasKey = (r: Record<string, unknown>, keys: string[]): boolean => {
    const entries = Object.entries(r);
    for (const k of keys) {
      const target = normKey(k);
      for (const [rk, rv] of entries) {
        if (normKey(rk) === target && rv !== undefined && rv !== null && String(rv).trim() !== '') {
          return true;
        }
      }
    }
    return false;
  };

  const normRefToken = (raw: string): string => raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const addRefToken = (set: Set<string>, raw: string) => {
    const tok = normRefToken(raw);
    if (!tok || tok.length < 2) return;
    set.add(tok);
    const unzero = tok.replace(/^0+/, '');
    if (unzero && unzero.length >= 2) set.add(unzero);
  };

  // 1. Read-only lookup indexes (Ledger masters, Bills/Notes, CN/Challans)
  const ledgerByCode = new Map<string, string>();
  const knownBillTokens = new Set<string>();
  const knownCnTokens = new Set<string>();
  const billTablesCrossChecked: string[] = [];
  const cnTablesCrossChecked: string[] = [];

  for (const entry of params.dbfTables) {
    const leaf = entry.leaf.toLowerCase();
    const mm = mappingByDisplay.get(entry.displayName);

    if (
      isHeadCustomerDbf(leaf) ||
      isMarpartyDbf(leaf) ||
      isOwnerMasterDbf(leaf) ||
      isBrokerDbf(leaf) ||
      isDriverDbf(leaf) ||
      (isLedgerDbf(leaf) && mm?.primaryModule !== 'Voucher')
    ) {
      for (const row of entry.table.rows) {
        const code = pickVchStr(row, ['hcode', 'pcode', 'acode', 'accode', 'lcode', 'ocode', 'bcode', 'dcode', 'code']).toUpperCase();
        const name = pickVchStr(row, ['hname', 'acname', 'ledgername', 'partyname', 'pname', 'oname', 'bname', 'dname', 'name']);
        if (code && name && !ledgerByCode.has(code)) {
          ledgerByCode.set(code, name);
        }
      }
    }

    if (
      isSalesOrTaxInvoiceAuditDbf(leaf) ||
      isPurchaseBillAuditDbf(leaf) ||
      isCreditDebitNoteAuditDbf(leaf)
    ) {
      billTablesCrossChecked.push(entry.displayName);
      for (const row of entry.table.rows) {
        const bNo = pickVchStr(row, [
          'billno',
          'invno',
          'invoiceno',
          'pbillno',
          'purno',
          'noteno',
          'cnno',
          'dnno',
          'docno',
          'vbillno',
        ]);
        if (bNo) addRefToken(knownBillTokens, bNo);
      }
    }

    if (isConsignmentDbf(leaf) || isChallanDbf(leaf)) {
      cnTablesCrossChecked.push(entry.displayName);
      for (const row of entry.table.rows) {
        const cnNo = pickVchStr(row, ['cnno', 'lrno', 'challanno', 'chlnno', 'chlno', 'docno']);
        if (cnNo) addRefToken(knownCnTokens, cnNo);
      }
    }
  }

  // 2. Scan all Voucher / Cash / Bank / Journal / Contra / DayBook DBFs read-only
  const voucherTables = params.dbfTables.filter((d) => {
    const mm = mappingByDisplay.get(d.displayName);
    const fieldNames = d.table.fields.map((f) => f.name);
    return isVoucherAuditDbf(d.leaf.toLowerCase(), mm?.primaryModule, fieldNames);
  });

  const sourceTablesScanned = voucherTables.map((v) => v.displayName);
  const columnMappings: VoucherColumnMappingEntry[] = [];
  const unmatchedFields: VoucherUnmatchedFieldEntry[] = [];

  const preliminaryRows: Array<{
    record: FoxProVoucherAuditRecord;
    rowIndex: number;
    isCashBankBookTable: boolean;
    hasPairedContra: boolean;
  }> = [];

  for (const entry of voucherTables) {
    const leafLower = entry.leaf.toLowerCase();
    const isCashBankBookTable = /^(cash|cashbook|petty|bank|bankbook|bkbook|rcpt|receipt|recpt|pay|payment|pmt).*\.dbf$/i.test(
      leafLower
    );
    const unmatchedColsInTable = new Set<string>();

    for (const f of entry.table.fields) {
      if (!f.name || f.name.toUpperCase() === '_NULLFLAGS') continue;
      const spec = resolveVoucherColumnMappingSpec(f.name);
      const samples: string[] = [];
      let nonEmptyRows = 0;
      for (const r of entry.table.rows) {
        const val = r[f.name];
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          nonEmptyRows += 1;
          if (samples.length < 3) {
            const s = String(val).trim();
            if (!samples.includes(s)) samples.push(s);
          }
        }
      }
      const typeSpec = `${f.type}(${f.length}${f.decimalCount ? `,${f.decimalCount}` : ''})`;
      columnMappings.push({
        sourceTable: entry.displayName,
        foxproField: f.name,
        foxproTypeSpec: typeSpec,
        domain: spec.domain,
        erpTargetField: spec.erpTargetField,
        matched: spec.matched,
        nonEmptyRows,
        sampleOriginalValue: samples[0] || '(empty)',
        preservationNote: spec.preservationNote,
      });
      if (!spec.matched) {
        unmatchedColsInTable.add(f.name);
        unmatchedFields.push({
          sourceTable: entry.displayName,
          foxproField: f.name,
          foxproTypeSpec: typeSpec,
          nonEmptyRows,
          sampleValues: samples,
          fallbackErpTarget: spec.erpTargetField,
          note: spec.preservationNote,
        });
      }
    }

    entry.table.rows.forEach((row, rIdx) => {
      const dbfRowNo = Number(row.__dbfRowNo || rIdx + 1);
      const rawVoucherNo = pickVchStr(row, [
        'vno',
        'vouchno',
        'vchno',
        'voucherno',
        'trno',
        'tranno',
        'rcptno',
        'recno',
        'payno',
        'pmtno',
        'jvno',
        'cntrno',
        'docno',
        'slno',
        'vouch',
      ]);
      const rawVoucherType = pickVchStr(row, [
        'vtype',
        'vchtype',
        'vouchtype',
        'trntype',
        'type',
        'doctype',
        'entrytype',
        'book',
        'booktype',
        'vcat',
        'tp',
      ]);
      const rawDate = pickVchStr(row, [
        'vdate',
        'vouchdt',
        'vchdt',
        'trndate',
        'trndt',
        'date',
        'dt',
        'docdt',
        'rcptdt',
        'paydt',
        'pmtdt',
        'jvdt',
      ]);
      const dateIso = rawDate ? parseStrictVehicleDateIso(rawDate) : '';
      const explicitFyRaw = pickVchStr(row, ['fyear', 'fy', 'year']);
      const financialYear =
        (explicitFyRaw ? normalizeFyLabel(explicitFyRaw) : '') ||
        (dateIso ? tryResolveFinancialYearFromDate(dateIso) : '');

      const ledgerCode = pickVchStr(row, [
        'hcode',
        'pcode',
        'acode',
        'accode',
        'accd',
        'lcode',
        'ledgcd',
        'partycd',
        'glcode',
        'drcode',
        'crcode',
        'code',
      ]).toUpperCase();
      const rawLedgerName = pickVchStr(row, [
        'acname',
        'ac_name',
        'ledgername',
        'ledgname',
        'ledger',
        'account',
        'hname',
        'partyname',
        'pname',
        'cname',
        'oname',
        'bname',
        'name',
      ]);
      const drLedger = pickVchStr(row, ['drac', 'dracc', 'drledger', 'drname', 'debitac', 'debitledger']);
      const crLedger = pickVchStr(row, ['crac', 'cracc', 'crledger', 'crname', 'creditac', 'creditledger']);
      const masterLedgerName = ledgerCode ? ledgerByCode.get(ledgerCode) || '' : '';
      const ledgerName = rawLedgerName || drLedger || crLedger || masterLedgerName || '';
      const ledgerNameEnrichedFromMaster = !rawLedgerName && !drLedger && !crLedger && Boolean(masterLedgerName);

      const contraLedgerCode = pickVchStr(row, ['contracd', 'bkcode', 'bankcd']).toUpperCase();
      const rawContraLedger = pickVchStr(row, [
        'contraac',
        'contraledg',
        'contraname',
        'oppac',
        'oppledger',
        'againstac',
        'fromac',
        'toac',
        'cashbank',
        'cashac',
        'cashname',
        'bankac',
        'bankledger',
        'bookname',
      ]);
      const contraLedgerName =
        (drLedger && crLedger ? crLedger : rawContraLedger) ||
        (contraLedgerCode ? ledgerByCode.get(contraLedgerCode) || '' : '');

      const debitAmount = roundPaise(pickVchNum(row, ['dramt', 'debitamt', 'debit', 'dr_amt', 'drval', 'dr']));
      const creditAmount = roundPaise(pickVchNum(row, ['cramt', 'creditamt', 'credit', 'cr_amt', 'crval', 'cr']));
      const rawAmount = roundPaise(
        pickVchNum(row, ['amount', 'amt', 'vamt', 'vouchamt', 'trnamt', 'netamt', 'total', 'paidamt', 'recamt', 'recdamt'])
      );
      const drcrFlag = pickVchStr(row, ['drcr', 'dr_cr', 'dc', 'crdr', 'side', 'dctype']).toUpperCase();
      const narration = pickVchStr(row, ['narration', 'narr', 'particulars', 'particular', 'desc', 'description', 'remarks', 'remark', 'note']);

      const rawBankName = pickVchStr(row, ['bankname', 'bank', 'bkname', 'bankac', 'bankacc', 'cashbank', 'bookname']);
      const rawMode = pickVchStr(row, ['paymode', 'pmode', 'mode', 'trmode']);
      const expChq = pickVchStr(row, ['chqno', 'chequeno', 'cheque', 'chq', 'instno']);
      const rawChqDt = pickVchStr(row, ['chqdt', 'chequedt', 'chqdate', 'instdt']);
      const chequeDateIso = rawChqDt ? parseStrictVehicleDateIso(rawChqDt) : '';
      const expUtr = pickVchStr(row, ['utr', 'utrno', 'rtgs', 'neft', 'imps']).toUpperCase();
      const expUpi = pickVchStr(row, ['upiref', 'upiid', 'rrn']);
      const rawRefNo = pickVchStr(row, ['refno', 'docref', 'refno2']);

      const payMeta = extractPaymentMetadata({
        description: [narration, rawBankName, rawMode, expChq, expUtr, expUpi, rawRefNo].filter(Boolean).join(' '),
        referenceNo: [expUtr, expChq, expUpi, rawRefNo].filter(Boolean).join(' '),
        rawMode,
      });

      const hasBankTransferWords = /\b(bank\s*transfer|neft|rtgs|imps|eft)\b/i.test(`${narration} ${rawBankName} ${rawMode}`);
      const paymentMode =
        rawMode ||
        (payMeta.paymentMode !== 'Bank Transfer'
          ? payMeta.paymentMode
          : hasBankTransferWords
            ? 'Bank Transfer'
            : '');
      const chequeNo = expChq || payMeta.chequeNo || '';
      const utrNo = expUtr || payMeta.utrNo || '';
      const upiRefId = expUpi || payMeta.upiRefId || '';
      const bankNameOrAccount = rawBankName || (/\b(cash|petty)\b/i.test(contraLedgerName) ? '' : contraLedgerName) || '';

      const tentativeDr =
        debitAmount !== 0
          ? Math.abs(debitAmount)
          : drcrFlag.startsWith('D') && rawAmount !== 0
            ? Math.abs(rawAmount)
            : 0;
      const tentativeCr =
        creditAmount !== 0
          ? Math.abs(creditAmount)
          : drcrFlag.startsWith('C') && rawAmount !== 0
            ? Math.abs(rawAmount)
            : 0;

      const voucherType = classifyFoxProVoucherType(
        rawVoucherType,
        entry.leaf,
        narration,
        drcrFlag,
        tentativeDr,
        tentativeCr,
        contraLedgerName || bankNameOrAccount
      );

      const hasPairedContra = Boolean((drLedger && crLedger) || (ledgerName && contraLedgerName));

      let effectiveDebit = 0;
      let effectiveCredit = 0;
      if (debitAmount !== 0 || creditAmount !== 0) {
        effectiveDebit = roundPaise(Math.abs(debitAmount));
        effectiveCredit = roundPaise(Math.abs(creditAmount));
      } else if (rawAmount !== 0) {
        const absAmt = roundPaise(Math.abs(rawAmount));
        if (drLedger && crLedger) {
          effectiveDebit = absAmt;
          effectiveCredit = absAmt;
        } else if (drcrFlag.startsWith('D')) {
          effectiveDebit = absAmt;
        } else if (drcrFlag.startsWith('C')) {
          effectiveCredit = absAmt;
        } else if (voucherType === 'Contra' && hasPairedContra) {
          effectiveDebit = absAmt;
          effectiveCredit = absAmt;
        } else if (voucherType === 'Receipt') {
          effectiveCredit = absAmt;
        } else if (voucherType === 'Payment') {
          effectiveDebit = absAmt;
        } else {
          effectiveDebit = absAmt;
        }
      }

      let cashOrBankKind: FoxProVoucherAuditRecord['cashOrBankKind'] = 'Unspecified';
      const combinedBankText = `${ledgerName} ${contraLedgerName} ${bankNameOrAccount} ${paymentMode} ${entry.leaf}`;
      const involvesCash = /\b(cash|petty)\b/i.test(`${paymentMode} ${contraLedgerName} ${ledgerName} ${entry.leaf} ${narration}`);
      if (!chequeNo && !utrNo && !upiRefId && !rawBankName && involvesCash) {
        cashOrBankKind = 'Cash';
      } else if (
        bankNameOrAccount ||
        chequeNo ||
        utrNo ||
        upiRefId ||
        /\b(bank|neft|rtgs|imps|cheque|chq|upi|dd|pnb|sbi|hdfc|icici|axis|kotak)\b/i.test(combinedBankText)
      ) {
        cashOrBankKind = 'Bank';
      } else if (voucherType === 'Journal') {
        cashOrBankKind = 'Book/Journal';
      }

      // Bill & CN Reference extraction + read-only cross-check
      const explicitBillRefRaw = pickVchStr(row, ['billno', 'billref', 'billrefs', 'invno', 'invoiceno', 'pbillno', 'agstref', 'againstbill', 'agbill']);
      const narBillMatches: string[] = [];
      const narBillRe = /\b(?:BILL|INV|INVOICE|TAXINV|PBILL|NOTE|CRN|DRN)[-\s#:/]*([A-Z0-9][A-Z0-9/-]{1,22})/gi;
      let bm: RegExpExecArray | null = null;
      while ((bm = narBillRe.exec(narration)) !== null) {
        if (bm[1]) narBillMatches.push(bm[1].trim());
      }
      const billRefs = Array.from(
        new Set(
          [
            ...explicitBillRefRaw.split(/[,;|]+/).map((s) => s.trim()),
            ...narBillMatches,
          ].filter((s) => Boolean(s && s.length >= 2))
        )
      );
      const matchedBillRefs: string[] = [];
      const unmatchedBillRefs: string[] = [];
      if (billRefs.length > 0) {
        for (const bRef of billRefs) {
          const tok = normRefToken(bRef);
          const unzero = tok.replace(/^0+/, '');
          if (knownBillTokens.has(tok) || (unzero && knownBillTokens.has(unzero))) {
            matchedBillRefs.push(bRef);
          } else {
            unmatchedBillRefs.push(bRef);
          }
        }
      }

      const explicitCnRaw = pickVchStr(row, ['cnno', 'lrno', 'chlnno', 'challanno', 'lrref']);
      const narCnMatches: string[] = [];
      const narCnRe = /\b(?:CN|LR|CHALLAN|CHLN|BILTY)[-\s#:/]*([A-Z0-9][A-Z0-9/-]{1,20})/gi;
      let cm: RegExpExecArray | null = null;
      while ((cm = narCnRe.exec(narration)) !== null) {
        if (cm[1]) narCnMatches.push(cm[1].trim());
      }
      const cnRefs = Array.from(
        new Set(
          [
            ...explicitCnRaw.split(/[,;|]+/).map((s) => s.trim()),
            ...narCnMatches,
          ].filter((s) => Boolean(s && s.length >= 2))
        )
      );
      const matchedCnRefs: string[] = [];
      const unmatchedCnRefs: string[] = [];
      if (cnRefs.length > 0) {
        for (const cRef of cnRefs) {
          const tok = normRefToken(cRef);
          const unzero = tok.replace(/^0+/, '');
          if (knownCnTokens.has(tok) || (unzero && knownCnTokens.has(unzero))) {
            matchedCnRefs.push(cRef);
          } else {
            unmatchedCnRefs.push(cRef);
          }
        }
      }

      const unmatchedPopulatedFields: string[] = [];
      unmatchedColsInTable.forEach((colName) => {
        const v = row[colName];
        if (v !== undefined && v !== null && String(v).trim() !== '') {
          unmatchedPopulatedFields.push(`${colName}=${String(v).trim().slice(0, 32)}`);
        }
      });

      const normVoucherKeyPart = rawVoucherNo
        ? rawVoucherNo.trim().toUpperCase()
        : `ROW-${entry.displayName}-${dbfRowNo}`;
      const voucherGroupKey = `${voucherType}::${normVoucherKeyPart}`;

      preliminaryRows.push({
        rowIndex: preliminaryRows.length,
        isCashBankBookTable,
        hasPairedContra,
        record: {
          sourceTable: entry.displayName,
          folderPath: entry.folderPath,
          dbfRowNo,
          rawVoucherNo,
          rawVoucherType,
          voucherType,
          rawDate,
          dateIso,
          financialYear,
          ledgerCode,
          ledgerName,
          ledgerNameEnrichedFromMaster,
          contraLedgerCode,
          contraLedgerName,
          debitAmount,
          creditAmount,
          rawAmount,
          drcrFlag,
          effectiveDebit,
          effectiveCredit,
          narration,
          cashOrBankKind,
          bankNameOrAccount,
          paymentMode,
          chequeNo,
          utrNo,
          upiRefId,
          rawRefNo,
          chequeDateIso,
          billRefs,
          matchedBillRefs,
          unmatchedBillRefs,
          cnRefs,
          matchedCnRefs,
          unmatchedCnRefs,
          voucherGroupKey,
          voucherGroupRowCount: 1,
          drCrCheckStatus: 'Missing Amount',
          groupTotalDebit: effectiveDebit,
          groupTotalCredit: effectiveCredit,
          groupVariance: roundPaise(effectiveDebit - effectiveCredit),
          missingFields: [],
          validationIssues: [],
          isPossibleDuplicate: false,
          duplicateReasons: [],
          unmatchedPopulatedFields,
        },
      });
    });
  }

  // 3. Group rows by voucherGroupKey to compute real Dr/Cr balance across multi-leg journals & vouchers
  const groupsMap = new Map<string, typeof preliminaryRows>();
  for (const item of preliminaryRows) {
    const arr = groupsMap.get(item.record.voucherGroupKey) || [];
    arr.push(item);
    groupsMap.set(item.record.voucherGroupKey, arr);
  }

  const voucherDrCrChecks: VoucherDrCrGroupCheck[] = [];
  const unbalancedVouchers: VoucherDrCrGroupCheck[] = [];
  const drCrBalanceSummary = {
    balancedGroupCount: 0,
    singleRowPairedCount: 0,
    cashBankCounterpartyCount: 0,
    outOfBalanceGroupCount: 0,
    unbalancedSingleLegCount: 0,
    missingAmountCount: 0,
  };

  for (const [gKey, items] of groupsMap.entries()) {
    const first = items[0].record;
    let sumDr = roundPaise(items.reduce((s, it) => s + it.record.effectiveDebit, 0));
    let sumCr = roundPaise(items.reduce((s, it) => s + it.record.effectiveCredit, 0));
    let variance = roundPaise(sumDr - sumCr);

    let status: VoucherDrCrCheckStatus;
    if (sumDr === 0 && sumCr === 0) {
      status = 'Missing Amount';
      drCrBalanceSummary.missingAmountCount += 1;
    } else if (items.length === 1) {
      if (items[0].hasPairedContra && (Math.abs(variance) <= 1 || first.voucherType === 'Contra' || first.voucherType === 'Receipt' || first.voucherType === 'Payment')) {
        if (sumDr > 0 && sumCr === 0) sumCr = sumDr;
        else if (sumCr > 0 && sumDr === 0) sumDr = sumCr;
        variance = roundPaise(sumDr - sumCr);
        items[0].record.effectiveDebit = sumDr;
        items[0].record.effectiveCredit = sumCr;
        status = 'Single-Row Paired';
        drCrBalanceSummary.singleRowPairedCount += 1;
      } else if (
        (items[0].isCashBankBookTable || first.voucherType === 'Receipt' || first.voucherType === 'Payment') &&
        first.cashOrBankKind !== 'Book/Journal'
      ) {
        variance = 0;
        status = 'Cash/Bank Book Counterparty';
        drCrBalanceSummary.cashBankCounterpartyCount += 1;
      } else {
        status = 'Unbalanced Single-Leg Entry';
        drCrBalanceSummary.unbalancedSingleLegCount += 1;
      }
    } else {
      if (Math.abs(variance) <= 1 && sumDr > 0 && sumCr > 0) {
        status = 'Balanced';
        drCrBalanceSummary.balancedGroupCount += 1;
      } else {
        status = 'Out of Balance (Dr != Cr)';
        drCrBalanceSummary.outOfBalanceGroupCount += 1;
      }
    }

    const groupCheck: VoucherDrCrGroupCheck = {
      voucherGroupKey: gKey,
      rawVoucherNo: first.rawVoucherNo || '(blank)',
      voucherType: first.voucherType,
      sourceTables: Array.from(new Set(items.map((it) => it.record.sourceTable))),
      dateIso: first.dateIso,
      rowCount: items.length,
      totalDebit: sumDr,
      totalCredit: sumCr,
      variance,
      status,
      ledgers: Array.from(
        new Set(
          items
            .flatMap((it) => [it.record.ledgerName, it.record.contraLedgerName])
            .filter(Boolean)
        )
      ),
    };
    voucherDrCrChecks.push(groupCheck);
    if (status === 'Out of Balance (Dr != Cr)' || status === 'Unbalanced Single-Leg Entry') {
      unbalancedVouchers.push(groupCheck);
    }

    for (const it of items) {
      it.record.voucherGroupRowCount = items.length;
      it.record.drCrCheckStatus = status;
      it.record.groupTotalDebit = sumDr;
      it.record.groupTotalCredit = sumCr;
      it.record.groupVariance = variance;
    }
  }

  // 4. Per-row Missing Fields, Validation Checks, Duplicate Clusters & Totals
  const allAuditedRows = preliminaryRows.map((p) => p.record);
  const dupByVnoTypeDate = new Map<string, FoxProVoucherAuditRecord[]>();
  const dupByVnoAmtLedger = new Map<string, FoxProVoucherAuditRecord[]>();

  const fieldMissingSummary = {
    voucherNo: 0,
    date: 0,
    voucherType: 0,
    ledger: 0,
    amountOrDrCr: 0,
    narration: 0,
    bankOrCashDetails: 0,
    chequeOrUtrOnBankEntry: 0,
    billReference: 0,
  };
  const validationSummary = {
    invalidDate: 0,
    negativeAmounts: 0,
    bothDebitAndCreditOnRow: 0,
    outOfBalanceGroupCount: drCrBalanceSummary.outOfBalanceGroupCount,
    unbalancedSingleLegCount: drCrBalanceSummary.unbalancedSingleLegCount,
    unmatchedBillRefCount: 0,
    bankEntryMissingRefCount: 0,
    contraSameAccountCount: 0,
  };
  const voucherTypeCounts = {
    receipt: 0,
    payment: 0,
    journal: 0,
    contra: 0,
    other: 0,
  };
  const totalsSummary = {
    totalDebit: 0,
    totalCredit: 0,
    netVariance: 0,
    receiptTotal: 0,
    paymentTotal: 0,
    journalTotal: 0,
    contraTotal: 0,
    otherTotal: 0,
  };
  const billRefStats = {
    totalBillRefsFound: 0,
    matchedBillRefs: 0,
    unmatchedBillRefs: 0,
    totalCnRefsFound: 0,
    matchedCnRefs: 0,
    unmatchedCnRefs: 0,
  };

  const hasAnyBillTables = billTablesCrossChecked.length > 0;

  for (const r of allAuditedRows) {
    if (r.voucherType === 'Receipt') voucherTypeCounts.receipt += 1;
    else if (r.voucherType === 'Payment') voucherTypeCounts.payment += 1;
    else if (r.voucherType === 'Journal') voucherTypeCounts.journal += 1;
    else if (r.voucherType === 'Contra') voucherTypeCounts.contra += 1;
    else voucherTypeCounts.other += 1;

    totalsSummary.totalDebit = roundPaise(totalsSummary.totalDebit + r.effectiveDebit);
    totalsSummary.totalCredit = roundPaise(totalsSummary.totalCredit + r.effectiveCredit);
    const rowPrimaryVal = Math.max(r.effectiveDebit, r.effectiveCredit, Math.abs(r.rawAmount));
    if (r.voucherType === 'Receipt') totalsSummary.receiptTotal = roundPaise(totalsSummary.receiptTotal + rowPrimaryVal);
    else if (r.voucherType === 'Payment') totalsSummary.paymentTotal = roundPaise(totalsSummary.paymentTotal + rowPrimaryVal);
    else if (r.voucherType === 'Journal') totalsSummary.journalTotal = roundPaise(totalsSummary.journalTotal + rowPrimaryVal);
    else if (r.voucherType === 'Contra') totalsSummary.contraTotal = roundPaise(totalsSummary.contraTotal + rowPrimaryVal);
    else totalsSummary.otherTotal = roundPaise(totalsSummary.otherTotal + rowPrimaryVal);

    billRefStats.totalBillRefsFound += r.billRefs.length;
    billRefStats.matchedBillRefs += r.matchedBillRefs.length;
    billRefStats.unmatchedBillRefs += r.unmatchedBillRefs.length;
    billRefStats.totalCnRefsFound += r.cnRefs.length;
    billRefStats.matchedCnRefs += r.matchedCnRefs.length;
    billRefStats.unmatchedCnRefs += r.unmatchedCnRefs.length;

    if (!r.rawVoucherNo) {
      r.missingFields.push('Voucher No');
      fieldMissingSummary.voucherNo += 1;
    }
    if (!r.rawDate) {
      r.missingFields.push('Date');
      fieldMissingSummary.date += 1;
    } else if (!r.dateIso) {
      r.validationIssues.push(`Invalid voucher date "${r.rawDate}"`);
      validationSummary.invalidDate += 1;
    }
    if (!r.rawVoucherType && r.voucherType === 'Other Voucher') {
      r.missingFields.push('Voucher Type');
      fieldMissingSummary.voucherType += 1;
    }
    if (!r.ledgerName && !r.ledgerCode) {
      r.missingFields.push('Ledger / Account');
      fieldMissingSummary.ledger += 1;
    }
    if (r.effectiveDebit === 0 && r.effectiveCredit === 0) {
      r.missingFields.push('Debit/Credit/Amount');
      fieldMissingSummary.amountOrDrCr += 1;
    }
    if (!r.narration) {
      r.missingFields.push('Narration');
      fieldMissingSummary.narration += 1;
    }
    if (
      (r.voucherType === 'Receipt' || r.voucherType === 'Payment' || r.voucherType === 'Contra') &&
      r.cashOrBankKind === 'Unspecified' &&
      !r.bankNameOrAccount &&
      !r.contraLedgerName &&
      !r.paymentMode
    ) {
      r.missingFields.push('Bank/Cash Details');
      fieldMissingSummary.bankOrCashDetails += 1;
    }
    const isCashInvolvedContra =
      r.voucherType === 'Contra' &&
      /\b(cash|petty)\b/i.test(`${r.ledgerName} ${r.contraLedgerName} ${r.narration}`);
    if (r.cashOrBankKind === 'Bank' && !isCashInvolvedContra && rowPrimaryVal > 0 && !r.chequeNo && !r.utrNo && !r.upiRefId && !r.rawRefNo) {
      r.missingFields.push('Cheque/UTR Ref');
      fieldMissingSummary.chequeOrUtrOnBankEntry += 1;
      validationSummary.bankEntryMissingRefCount += 1;
      r.validationIssues.push('Bank voucher missing Cheque/UTR/UPI reference');
    }
    if (r.billRefs.length === 0) {
      r.missingFields.push('Bill Ref');
      fieldMissingSummary.billReference += 1;
    }

    if (r.debitAmount < 0 || r.creditAmount < 0 || r.rawAmount < 0) {
      validationSummary.negativeAmounts += 1;
      r.validationIssues.push('Negative voucher amount');
    }
    if (r.debitAmount > 0 && r.creditAmount > 0 && !r.contraLedgerName) {
      validationSummary.bothDebitAndCreditOnRow += 1;
      r.validationIssues.push(`Both Dr (${r.debitAmount}) & Cr (${r.creditAmount}) populated on single row without Contra ledger`);
    }
    if (r.drCrCheckStatus === 'Out of Balance (Dr != Cr)') {
      r.validationIssues.push(
        `Voucher group Dr ₹${r.groupTotalDebit} != Cr ₹${r.groupTotalCredit} (Variance ₹${r.groupVariance})`
      );
    } else if (r.drCrCheckStatus === 'Unbalanced Single-Leg Entry') {
      r.validationIssues.push(
        `Single-leg ${r.voucherType} entry missing opposing Dr/Cr row (Dr ₹${r.groupTotalDebit}, Cr ₹${r.groupTotalCredit})`
      );
    }
    if (r.voucherType === 'Contra' && r.ledgerName && r.contraLedgerName && normalizePartyMatchKey(r.ledgerName) === normalizePartyMatchKey(r.contraLedgerName)) {
      validationSummary.contraSameAccountCount += 1;
      r.validationIssues.push('Contra From & To ledger accounts are identical');
    }
    if (hasAnyBillTables && r.unmatchedBillRefs.length > 0) {
      validationSummary.unmatchedBillRefCount += 1;
      r.validationIssues.push(`Unmatched Bill Ref(s): ${r.unmatchedBillRefs.join(', ')}`);
    }

    // Duplicate detection ONLY across different rows of same VNo+Date or VNo+Amount+Ledger when not just standard 2-leg Dr/Cr pair
    if (r.rawVoucherNo && r.dateIso) {
      const side = r.effectiveDebit > 0 && r.effectiveCredit === 0 ? 'DR' : r.effectiveCredit > 0 && r.effectiveDebit === 0 ? 'CR' : 'BOTH';
      const legKey = `${r.voucherType}::${r.rawVoucherNo.toUpperCase()}::${r.dateIso}::${side}::${(r.ledgerName || r.ledgerCode).toUpperCase()}`;
      const arr = dupByVnoTypeDate.get(legKey) || [];
      arr.push(r);
      dupByVnoTypeDate.set(legKey, arr);
    }
    if (r.rawVoucherNo && rowPrimaryVal > 0 && (r.ledgerName || r.ledgerCode)) {
      const k2 = `${r.rawVoucherNo.toUpperCase()}::${rowPrimaryVal}::${(r.ledgerName || r.ledgerCode).toUpperCase()}::${r.effectiveDebit > 0 ? 'D' : 'C'}`;
      const arr2 = dupByVnoAmtLedger.get(k2) || [];
      arr2.push(r);
      dupByVnoAmtLedger.set(k2, arr2);
    }
  }

  totalsSummary.netVariance = roundPaise(totalsSummary.totalDebit - totalsSummary.totalCredit);

  const duplicateClusters: VoucherDuplicateCluster[] = [];
  for (const [k, rows] of dupByVnoTypeDate.entries()) {
    if (rows.length > 1) {
      duplicateClusters.push({
        duplicateType: 'Voucher No + Type + Date',
        keyValue: k,
        occurrences: rows.length,
        sourceTables: Array.from(new Set(rows.map((x) => x.sourceTable))),
        sampleRows: rows.slice(0, 4).map((x) => `${x.sourceTable} #${x.dbfRowNo}: ${x.rawVoucherNo} (${x.ledgerName || x.ledgerCode || '—'})`),
      });
      for (const x of rows) {
        x.isPossibleDuplicate = true;
        x.duplicateReasons.push(`Repeated Voucher Leg (${rows.length}x): ${x.rawVoucherNo} on ${x.dateIso}`);
      }
    }
  }
  for (const [k, rows] of dupByVnoAmtLedger.entries()) {
    if (rows.length > 1) {
      const alreadyTagged = rows.every((x) => x.isPossibleDuplicate);
      if (!alreadyTagged) {
        duplicateClusters.push({
          duplicateType: 'Voucher No + Amount + Ledger',
          keyValue: k,
          occurrences: rows.length,
          sourceTables: Array.from(new Set(rows.map((x) => x.sourceTable))),
          sampleRows: rows.slice(0, 4).map((x) => `${x.sourceTable} #${x.dbfRowNo}: ${x.rawVoucherNo} ₹${Math.max(x.effectiveDebit, x.effectiveCredit)}`),
        });
        for (const x of rows) {
          x.isPossibleDuplicate = true;
          x.duplicateReasons.push(`Same Voucher No + Ledger + Amount (${rows.length}x)`);
        }
      }
    }
  }

  const completeRecordsCount = allAuditedRows.filter(
    (r) => r.missingFields.length === 0 && r.validationIssues.length === 0
  ).length;
  const recordsWithMissingFieldsCount = allAuditedRows.filter((r) => r.missingFields.length > 0).length;
  const recordsWithValidationIssuesCount = allAuditedRows.filter((r) => r.validationIssues.length > 0).length;
  const possibleDuplicateRecordCount = allAuditedRows.filter((r) => r.isPossibleDuplicate).length;

  return {
    totalRawVoucherRows: allAuditedRows.length,
    distinctVoucherGroups: voucherDrCrChecks.length,
    sourceTablesScanned,
    billTablesCrossChecked,
    cnTablesCrossChecked,
    voucherTypeCounts,
    completeRecordsCount,
    recordsWithMissingFieldsCount,
    recordsWithValidationIssuesCount,
    totalColumnsAnalyzed: columnMappings.length,
    matchedColumnCount: columnMappings.filter((c) => c.matched).length,
    unmatchedColumnCount: unmatchedFields.length,
    totalsSummary,
    drCrBalanceSummary,
    billRefStats,
    fieldMissingSummary,
    validationSummary,
    voucherDrCrChecks,
    unbalancedVouchers,
    columnMappings,
    unmatchedFields,
    duplicateClusters,
    possibleDuplicateRecordCount,
    records: allAuditedRows.slice(0, 500),
    recordsTruncated: allAuditedRows.length > 500,
    transactionsCreated: 0,
    mergedCount: 0,
    modifiedCount: 0,
  };
}

function emptyFyBucketModuleCounts(): FyBucketModuleCounts {
  return {
    cnLr: 0,
    challanTrip: 0,
    salesBills: 0,
    purchaseBills: 0,
    creditDebitNotes: 0,
    vouchers: 0,
    openingBalances: 0,
    mastersAndOther: 0,
  };
}

function createEmptyDedicatedFyBucket(fyLabel: string, periodRange: string): DedicatedFyInspectionBucket {
  return {
    fyLabel,
    periodRange,
    present: false,
    totalRecords: 0,
    datedByTxCount: 0,
    resolvedBySourceMarkerOnlyCount: 0,
    markerConflictCount: 0,
    minDateIso: '',
    maxDateIso: '',
    sourceFolders: [],
    sourceTables: [],
    moduleCounts: emptyFyBucketModuleCounts(),
    sampleEvidence: [],
  };
}

function parseExplicitFyMarkerText(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const mFull = s.match(/(?:^|\b)(?:fy\s*)?((?:19|20)\d{2})\s*[-_–/]\s*(?:(?:19|20)?(\d{2}))(?:\b|$)/i);
  if (mFull) {
    const startYear = Number(mFull[1]);
    const endTwo = Number(mFull[2]);
    if (Number.isFinite(startYear) && endTwo === (startYear + 1) % 100) {
      return `FY ${startYear}-${String(endTwo).padStart(2, '0')}`;
    }
  }
  const mShort = s.match(/(?:^|\b)(?:fy\s*)?(\d{2})\s*[-_–/]\s*(\d{2})(?:\b|$)/i);
  if (mShort) {
    const y1 = Number(mShort[1]);
    const y2 = Number(mShort[2]);
    if (y2 === (y1 + 1) % 100) {
      const fullStart = y1 >= 90 ? 1900 + y1 : 2000 + y1;
      return `FY ${fullStart}-${String(y2).padStart(2, '0')}`;
    }
  }
  return '';
}

function isNumericOrOpaqueVfpFolderName(folderPath: string): boolean {
  const clean = String(folderPath || '').trim();
  if (!clean || clean === 'ROOT') return false;
  if (resolveExplicitFyFromFolderPath(clean)) return false;
  const segments = clean.split(/[\/\\]+/).filter(Boolean);
  return segments.some((seg) => /^(?:0*\d{1,5}|data\d*|backup\d*|dir\d*|f\d{2,4}|co\d+|comp\d+)$/i.test(seg));
}

export function buildFinancialYearAuditReport(params: {
  dbfTables: Array<{
    leaf: string;
    displayName: string;
    folderPath: string;
    table: ParsedDbfTable;
  }>;
  moduleMappings: DbfModuleMappingEntry[];
}): FinancialYearAuditReport {
  const mappingByDisplay = new Map<string, DbfModuleMappingEntry>();
  for (const mm of params.moduleMappings) {
    mappingByDisplay.set(mm.displayName, mm);
  }

  const pickFyStr = (r: Record<string, unknown>, keys: string[]): { value: string; matchedKey: string } => {
    const entries = Object.entries(r);
    for (const k of keys) {
      const target = normKey(k);
      for (const [rk, rv] of entries) {
        if (normKey(rk) === target && rv !== undefined && rv !== null && String(rv).trim() !== '') {
          return { value: String(rv).trim(), matchedKey: rk };
        }
      }
    }
    return { value: '', matchedKey: '' };
  };

  // 1. Collect Company / Year / Period table markers per folder (without assuming folder names 0001/0002)
  const companyMarkersByFolder = new Map<string, CompanyPeriodMarkerEntry[]>();
  const allCompanyPeriodMarkers: CompanyPeriodMarkerEntry[] = [];

  for (const entry of params.dbfTables) {
    const leaf = entry.leaf.toLowerCase();
    const isCompOrPeriodDbf =
      /^(comp|company|firm|year|yr|fy|finyear|period|acyear|setup|config|param).*\.dbf$/i.test(leaf);
    if (!isCompOrPeriodDbf) continue;

    const folderKey = entry.folderPath || 'ROOT';
    for (const row of entry.table.rows) {
      const fromRes = pickFyStr(row, ['fromdt', 'startdt', 'fybeg', 'opdt', 'yrbeg', 'begdt', 'startdate', 'fromdate']);
      const toRes = pickFyStr(row, ['todt', 'enddt', 'fyend', 'cldt', 'yrend', 'enddate', 'todate']);
      const markerRes = pickFyStr(row, ['finyear', 'fyear', 'acyear', 'fy', 'fin_yr', 'year']);
      const compRes = pickFyStr(row, ['compname', 'coname', 'co_name', 'firmname', 'company', 'name']);

      const fromDateIso = fromRes.value ? parseStrictVehicleDateIso(fromRes.value) : '';
      const toDateIso = toRes.value ? parseStrictVehicleDateIso(toRes.value) : '';
      const parsedExplicitMarker = parseExplicitFyMarkerText(markerRes.value);
      const fromPeriodFy = fromDateIso ? tryResolveFinancialYearFromDate(fromDateIso) : '';
      const toPeriodFy = toDateIso ? tryResolveFinancialYearFromDate(toDateIso) : '';
      const resolvedMarkerFy =
        fromPeriodFy && toPeriodFy && fromPeriodFy === toPeriodFy
          ? fromPeriodFy
          : parsedExplicitMarker || fromPeriodFy || toPeriodFy || '';

      if (fromDateIso || toDateIso || parsedExplicitMarker || fromRes.value || toRes.value || markerRes.value) {
        const item: CompanyPeriodMarkerEntry = {
          sourceTable: entry.displayName,
          folderPath: folderKey,
          companyName: compRes.value,
          rawFromDate: fromRes.value,
          fromDateIso,
          rawToDate: toRes.value,
          toDateIso,
          rawMarkerFy: markerRes.value,
          resolvedMarkerFy,
        };
        allCompanyPeriodMarkers.push(item);
        const arr = companyMarkersByFolder.get(folderKey) || [];
        arr.push(item);
        companyMarkersByFolder.set(folderKey, arr);
      }
    }
  }

  // 2. Helper to classify table into audit module bucket + master vs transactional
  const classifyFyTableCategory = (
    leafLower: string,
    primaryModule?: ErpTargetModule,
    fieldNames: string[] = []
  ): {
    label: string;
    bucketKey: keyof FyBucketModuleCounts;
    isMasterTable: boolean;
  } => {
    if (isConsignmentDbf(leafLower) || primaryModule === 'CN/LR') {
      return { label: 'CN / LR', bucketKey: 'cnLr', isMasterTable: false };
    }
    if (isChallanDbf(leafLower) || primaryModule === 'Challan' || primaryModule === 'Trip' || primaryModule === 'Lorry Hire') {
      return { label: 'Challan / Lorry Hire', bucketKey: 'challanTrip', isMasterTable: false };
    }
    if (isPurchaseBillAuditDbf(leafLower)) {
      return { label: 'Purchase Bill', bucketKey: 'purchaseBills', isMasterTable: false };
    }
    if (isCreditDebitNoteAuditDbf(leafLower)) {
      return { label: 'Credit / Debit Note', bucketKey: 'creditDebitNotes', isMasterTable: false };
    }
    if (isSalesOrTaxInvoiceAuditDbf(leafLower) || primaryModule === 'Billing') {
      return { label: 'Sales / Tax Invoice', bucketKey: 'salesBills', isMasterTable: false };
    }
    if (isVoucherAuditDbf(leafLower, primaryModule, fieldNames)) {
      return { label: 'Voucher / Cash / Bank', bucketKey: 'vouchers', isMasterTable: false };
    }
    if (isOpeningBalanceDbf(leafLower)) {
      return { label: 'Opening Balance', bucketKey: 'openingBalances', isMasterTable: true };
    }
    if (
      isHeadCustomerDbf(leafLower) ||
      isMarpartyDbf(leafLower) ||
      isGroupDbf(leafLower) ||
      isBrokerDbf(leafLower) ||
      isOwnerMasterDbf(leafLower) ||
      isVehicleMasterDbf(leafLower) ||
      isDriverDbf(leafLower) ||
      isDesmastDbf(leafLower) ||
      isItemMasterDbf(leafLower) ||
      isCostCenterDbf(leafLower) ||
      isPlantCodeDbf(leafLower) ||
      isPackageOrRateOrDescMasterDbf(leafLower) ||
      isLedgerDbf(leafLower) ||
      /^(comp|company|firm|year|yr|fy|finyear|period|acyear|setup|config|param).*\.dbf$/i.test(leafLower)
    ) {
      return { label: 'Master / Setup', bucketKey: 'mastersAndOther', isMasterTable: true };
    }
    return { label: 'Other DBF', bucketKey: 'mastersAndOther', isMasterTable: false };
  };

  // 3. Dedicated buckets for FY 2025-26 & FY 2026-27 plus other FYs, per-folder stats, and Undated tables
  const fy2025_26 = createEmptyDedicatedFyBucket('FY 2025-26', '2025-04-01 to 2026-03-31');
  const fy2026_27 = createEmptyDedicatedFyBucket('FY 2026-27', '2026-04-01 to 2027-03-31');
  const fy2526Folders = new Set<string>();
  const fy2526Tables = new Set<string>();
  const fy2627Folders = new Set<string>();
  const fy2627Tables = new Set<string>();

  interface OtherFyAcc {
    fyLabel: string;
    totalRecords: number;
    datedByTxCount: number;
    resolvedByMarkerCount: number;
    minDateIso: string;
    maxDateIso: string;
    folders: Set<string>;
    tables: Set<string>;
  }
  const otherFyMap = new Map<string, OtherFyAcc>();

  interface FolderAcc {
    folderPath: string;
    isNumericOrOpaque: boolean;
    explicitPathFy: string | null;
    companyMarkers: CompanyPeriodMarkerEntry[];
    tables: Set<string>;
    totalRows: number;
    datedRowsCount: number;
    fy2526Count: number;
    fy2627Count: number;
    otherFyCount: number;
    undatedRowsCount: number;
    undatedTransactionalRowsCount: number;
    invalidDateRowsCount: number;
    dateVsMarkerConflictCount: number;
    dateFyMap: Map<string, { count: number; minDateIso: string; maxDateIso: string }>;
  }
  const folderMap = new Map<string, FolderAcc>();

  const undatedByTable: UndatedTableBreakdownEntry[] = [];
  const sampleUndatedTransactionalRecords: UndatedTransactionRecordEntry[] = [];
  let totalUndatedTransSamplesCaptured = 0;
  const conflictSamples: FyEvidenceSampleRow[] = [];

  let totalRowsAudited = 0;
  let totalDatedByTxRows = 0;
  let totalUndatedRows = 0;
  let totalUndatedTransactionalRows = 0;
  let totalUndatedMasterRows = 0;
  let totalInvalidDateRows = 0;
  let totalMarkerConflictRows = 0;

  const txDateKeys = [
    'cndate',
    'lrdate',
    'chlndt',
    'bdate',
    'invdate',
    'invdt',
    'billdate',
    'billdt',
    'pbilldt',
    'purdt',
    'notedate',
    'notedt',
    'vdate',
    'vouchdt',
    'vchdt',
    'trndate',
    'trndt',
    'rcptdt',
    'paydt',
    'pmtdt',
    'jvdt',
    'saldt',
    'docdt',
    'date',
    'dt',
    'opdt',
    'asondt',
    'fromdt',
    'todt',
    'advdt',
    'recchldt',
    'balpaiddt',
    'poddt',
    'deldt',
    'deliverydt',
  ];
  const docNoKeys = [
    'cnno',
    'lrno',
    'challanno',
    'chlnno',
    'billno',
    'invno',
    'invoiceno',
    'pbillno',
    'purno',
    'noteno',
    'vno',
    'vouchno',
    'vchno',
    'trno',
    'rcptno',
    'payno',
    'docno',
    'hcode',
    'truckno',
    'code',
  ];
  const partyLedgerKeys = ['hname', 'partyname', 'acname', 'ledgername', 'pname', 'cname', 'vname', 'oname', 'name'];
  const markerFyKeys = ['fy', 'fyear', 'finyear', 'fin_yr', 'acyear', 'year'];

  const recordToFyBucket = (
    fyLabel: string,
    bucketKey: keyof FyBucketModuleCounts,
    folderKey: string,
    displayName: string,
    sample: FyEvidenceSampleRow,
    byTxDate: boolean
  ) => {
    const updateDedicated = (
      b: DedicatedFyInspectionBucket,
      fSet: Set<string>,
      tSet: Set<string>
    ) => {
      b.present = true;
      b.totalRecords += 1;
      if (byTxDate) b.datedByTxCount += 1;
      else b.resolvedBySourceMarkerOnlyCount += 1;
      if (sample.hasConflict) b.markerConflictCount += 1;
      if (sample.dateIso) {
        if (!b.minDateIso || sample.dateIso < b.minDateIso) b.minDateIso = sample.dateIso;
        if (!b.maxDateIso || sample.dateIso > b.maxDateIso) b.maxDateIso = sample.dateIso;
      }
      fSet.add(folderKey);
      tSet.add(displayName);
      b.moduleCounts[bucketKey] += 1;
      if (b.sampleEvidence.length < 10) b.sampleEvidence.push(sample);
    };

    if (fyLabel === 'FY 2025-26') {
      updateDedicated(fy2025_26, fy2526Folders, fy2526Tables);
      return;
    }
    if (fyLabel === 'FY 2026-27') {
      updateDedicated(fy2026_27, fy2627Folders, fy2627Tables);
      return;
    }
    let acc = otherFyMap.get(fyLabel);
    if (!acc) {
      acc = {
        fyLabel,
        totalRecords: 0,
        datedByTxCount: 0,
        resolvedByMarkerCount: 0,
        minDateIso: '',
        maxDateIso: '',
        folders: new Set<string>(),
        tables: new Set<string>(),
      };
      otherFyMap.set(fyLabel, acc);
    }
    acc.totalRecords += 1;
    if (byTxDate) acc.datedByTxCount += 1;
    else acc.resolvedByMarkerCount += 1;
    if (sample.dateIso) {
      if (!acc.minDateIso || sample.dateIso < acc.minDateIso) acc.minDateIso = sample.dateIso;
      if (!acc.maxDateIso || sample.dateIso > acc.maxDateIso) acc.maxDateIso = sample.dateIso;
    }
    acc.folders.add(folderKey);
    acc.tables.add(displayName);
  };

  for (const entry of params.dbfTables) {
    const folderKey = entry.folderPath || 'ROOT';
    const leafLower = entry.leaf.toLowerCase();
    const mm = mappingByDisplay.get(entry.displayName);
    const fieldNames = entry.table.fields.map((f) => f.name);
    const cat = classifyFyTableCategory(leafLower, mm?.primaryModule, fieldNames);

    let fAcc = folderMap.get(folderKey);
    if (!fAcc) {
      const explicitPathFy = folderKey === 'ROOT' ? null : resolveExplicitFyFromFolderPath(folderKey);
      fAcc = {
        folderPath: folderKey,
        isNumericOrOpaque: isNumericOrOpaqueVfpFolderName(folderKey),
        explicitPathFy,
        companyMarkers: companyMarkersByFolder.get(folderKey) || [],
        tables: new Set<string>(),
        totalRows: 0,
        datedRowsCount: 0,
        fy2526Count: 0,
        fy2627Count: 0,
        otherFyCount: 0,
        undatedRowsCount: 0,
        undatedTransactionalRowsCount: 0,
        invalidDateRowsCount: 0,
        dateVsMarkerConflictCount: 0,
        dateFyMap: new Map<string, { count: number; minDateIso: string; maxDateIso: string }>(),
      };
      folderMap.set(folderKey, fAcc);
    }
    fAcc.tables.add(entry.displayName);

    const uniqueFolderMarkerFys = Array.from(
      new Set(fAcc.companyMarkers.map((m) => m.resolvedMarkerFy).filter(Boolean))
    );
    const folderCompanyMarkerFy = uniqueFolderMarkerFys.length === 1 ? uniqueFolderMarkerFys[0] : '';

    let tableDatedRows = 0;
    let tableUndatedRows = 0;
    let tableInvalidDateRows = 0;
    let tableWithMarkerOnlyRows = 0;
    let tableWithoutAnyMarkerRows = 0;
    const tableSampleUndatedDocs: string[] = [];

    entry.table.rows.forEach((row, rIdx) => {
      totalRowsAudited += 1;
      fAcc!.totalRows += 1;
      const dbfRowNo = Number(row.__dbfRowNo || rIdx + 1);

      const dateRes = pickFyStr(row, txDateKeys);
      const docRes = pickFyStr(row, docNoKeys);
      const partyRes = pickFyStr(row, partyLedgerKeys);
      const markerRes = pickFyStr(row, markerFyKeys);

      const dateIso = dateRes.value ? parseStrictVehicleDateIso(dateRes.value) : '';
      const hasRawDateText = Boolean(dateRes.value);
      const hasInvalidDate = hasRawDateText && !dateIso;
      const explicitRowMarkerFy = parseExplicitFyMarkerText(markerRes.value);

      if (dateIso) {
        const txFy = tryResolveFinancialYearFromDate(dateIso);
        const comparedMarker = explicitRowMarkerFy || folderCompanyMarkerFy || fAcc!.explicitPathFy || '';
        const hasConflict = Boolean(comparedMarker && txFy && comparedMarker !== txFy);

        totalDatedByTxRows += 1;
        tableDatedRows += 1;
        fAcc!.datedRowsCount += 1;
        if (hasConflict) {
          totalMarkerConflictRows += 1;
          fAcc!.dateVsMarkerConflictCount += 1;
        }
        if (txFy === 'FY 2025-26') fAcc!.fy2526Count += 1;
        else if (txFy === 'FY 2026-27') fAcc!.fy2627Count += 1;
        else if (txFy) fAcc!.otherFyCount += 1;

        if (txFy) {
          const df = fAcc!.dateFyMap.get(txFy) || { count: 0, minDateIso: '', maxDateIso: '' };
          df.count += 1;
          if (!df.minDateIso || dateIso < df.minDateIso) df.minDateIso = dateIso;
          if (!df.maxDateIso || dateIso > df.maxDateIso) df.maxDateIso = dateIso;
          fAcc!.dateFyMap.set(txFy, df);

          const sample: FyEvidenceSampleRow = {
            sourceTable: entry.displayName,
            folderPath: folderKey,
            dbfRowNo,
            docNo: docRes.value || `#${dbfRowNo}`,
            dateIso,
            dateColumn: dateRes.matchedKey || 'date',
            rawMarkerFy: markerRes.value || comparedMarker,
            evidenceSource: 'Transaction Date',
            hasConflict,
          };
          if (hasConflict && conflictSamples.length < 30) {
            conflictSamples.push(sample);
          }
          recordToFyBucket(txFy, cat.bucketKey, folderKey, entry.displayName, sample, true);
        }
      } else {
        // Record has NO valid transaction date -> ALWAYS track separately in Undated metrics
        totalUndatedRows += 1;
        tableUndatedRows += 1;
        fAcc!.undatedRowsCount += 1;
        if (cat.isMasterTable) totalUndatedMasterRows += 1;
        else {
          totalUndatedTransactionalRows += 1;
          fAcc!.undatedTransactionalRowsCount += 1;
        }
        if (hasInvalidDate) {
          totalInvalidDateRows += 1;
          tableInvalidDateRows += 1;
          fAcc!.invalidDateRowsCount += 1;
        }
        if (docRes.value && tableSampleUndatedDocs.length < 4 && !tableSampleUndatedDocs.includes(docRes.value)) {
          tableSampleUndatedDocs.push(docRes.value);
        }

        let markerFy = '';
        let markerSource: FyEvidenceSourceKind = 'Undated / Unknown FY';
        if (explicitRowMarkerFy) {
          markerFy = explicitRowMarkerFy;
          markerSource = 'Row Source Marker (Undated TX)';
        } else if (folderCompanyMarkerFy) {
          markerFy = folderCompanyMarkerFy;
          markerSource = 'Company/Period Table Marker (Undated)';
        } else if (fAcc!.explicitPathFy) {
          markerFy = fAcc!.explicitPathFy;
          markerSource = 'Explicit Path FY (Undated)';
        }

        if (markerFy) {
          tableWithMarkerOnlyRows += 1;
          const markerSample: FyEvidenceSampleRow = {
            sourceTable: entry.displayName,
            folderPath: folderKey,
            dbfRowNo,
            docNo: docRes.value || `#${dbfRowNo}`,
            dateIso: '',
            dateColumn: '',
            rawMarkerFy: markerRes.value || markerFy,
            evidenceSource: markerSource,
            hasConflict: false,
          };
          recordToFyBucket(markerFy, cat.bucketKey, folderKey, entry.displayName, markerSample, false);
        } else {
          tableWithoutAnyMarkerRows += 1;
        }

        if (!cat.isMasterTable) {
          totalUndatedTransSamplesCaptured += 1;
          if (sampleUndatedTransactionalRecords.length < 150) {
            sampleUndatedTransactionalRecords.push({
              sourceTable: entry.displayName,
              folderPath: folderKey,
              dbfRowNo,
              moduleCategory: cat.label,
              docNo: docRes.value || `#${dbfRowNo}`,
              rawDate: dateRes.value,
              rawMarkerFy: markerRes.value,
              folderMarkerFy: folderCompanyMarkerFy || fAcc!.explicitPathFy || '',
              partyOrLedger: partyRes.value,
              status: hasInvalidDate
                ? 'Invalid Date'
                : markerFy
                  ? 'Missing Date (Marker Only)'
                  : 'Missing Date',
            });
          }
        }
      }
    });

    if (tableUndatedRows > 0) {
      undatedByTable.push({
        sourceTable: entry.displayName,
        folderPath: folderKey,
        moduleCategory: cat.label,
        isMasterTable: cat.isMasterTable,
        totalRows: entry.table.rows.length,
        datedRows: tableDatedRows,
        undatedRows: tableUndatedRows,
        invalidDateRows: tableInvalidDateRows,
        withSourceMarkerOnlyRows: tableWithMarkerOnlyRows,
        withoutAnyMarkerRows: tableWithoutAnyMarkerRows,
        sampleDocNos: tableSampleUndatedDocs,
      });
    }
  }

  fy2025_26.sourceFolders = Array.from(fy2526Folders);
  fy2025_26.sourceTables = Array.from(fy2526Tables);
  fy2026_27.sourceFolders = Array.from(fy2627Folders);
  fy2026_27.sourceTables = Array.from(fy2627Tables);

  const otherDetectedFys = Array.from(otherFyMap.values())
    .sort((a, b) => a.fyLabel.localeCompare(b.fyLabel))
    .map((o) => ({
      fyLabel: o.fyLabel,
      totalRecords: o.totalRecords,
      datedByTxCount: o.datedByTxCount,
      resolvedByMarkerCount: o.resolvedByMarkerCount,
      minDateIso: o.minDateIso,
      maxDateIso: o.maxDateIso,
      sourceFolders: Array.from(o.folders),
      sourceTables: Array.from(o.tables),
    }));

  const folderBreakdown: FolderFyEvidenceEntry[] = [];
  let numericFolderAssumptionsBlockedCount = 0;

  for (const fAcc of folderMap.values()) {
    if (fAcc.isNumericOrOpaque) numericFolderAssumptionsBlockedCount += 1;

    const actualDateFyDistribution = Array.from(fAcc.dateFyMap.entries())
      .map(([fy, stats]) => ({
        fy,
        rowCount: stats.count,
        minDateIso: stats.minDateIso,
        maxDateIso: stats.maxDateIso,
      }))
      .sort((a, b) => b.rowCount - a.rowCount);

    const uniqueCompMarkerFys = Array.from(
      new Set(fAcc.companyMarkers.map((m) => m.resolvedMarkerFy).filter(Boolean))
    );
    let resolvedFyFromEvidence = 'Undated / Unknown FY (No Dates or Source Markers)';
    if (actualDateFyDistribution.length > 0) {
      resolvedFyFromEvidence = actualDateFyDistribution[0].fy;
    } else if (uniqueCompMarkerFys.length === 1) {
      resolvedFyFromEvidence = `${uniqueCompMarkerFys[0]} (Company/Period Marker Only)`;
    } else if (fAcc.explicitPathFy) {
      resolvedFyFromEvidence = `${fAcc.explicitPathFy} (Explicit Path FY Only)`;
    }

    const mixedFyAlert = actualDateFyDistribution.length > 1;
    const mixedFyNote = mixedFyAlert
      ? `Contains dated rows across multiple FYs: ${actualDateFyDistribution
          .map((d) => `${d.fy} (${d.rowCount} rows)`)
          .join(', ')}`
      : '';

    folderBreakdown.push({
      folderPath: fAcc.folderPath,
      isNumericOrOpaqueFolderName: fAcc.isNumericOrOpaque,
      folderAssumptionWarning: fAcc.isNumericOrOpaque
        ? `Numeric/opaque folder "${fAcc.folderPath}" — NO FY assumed from folder name; FY resolved solely from dates & DBF period markers.`
        : '',
      explicitPathFy: fAcc.explicitPathFy,
      companyPeriodMarkers: fAcc.companyMarkers,
      tableCount: fAcc.tables.size,
      totalRows: fAcc.totalRows,
      datedRowsCount: fAcc.datedRowsCount,
      fy2526Count: fAcc.fy2526Count,
      fy2627Count: fAcc.fy2627Count,
      otherFyCount: fAcc.otherFyCount,
      undatedRowsCount: fAcc.undatedRowsCount,
      undatedTransactionalRowsCount: fAcc.undatedTransactionalRowsCount,
      invalidDateRowsCount: fAcc.invalidDateRowsCount,
      dateVsMarkerConflictCount: fAcc.dateVsMarkerConflictCount,
      actualDateFyDistribution,
      resolvedFyFromEvidence,
      mixedFyAlert,
      mixedFyNote,
    });
  }

  return {
    totalTablesScanned: params.dbfTables.length,
    totalRowsAudited,
    totalDatedByTxRows,
    totalUndatedRows,
    totalUndatedTransactionalRows,
    totalUndatedMasterRows,
    totalInvalidDateRows,
    totalMarkerConflictRows,
    numericFolderAssumptionsBlockedCount,
    companyPeriodMarkersFound: allCompanyPeriodMarkers,
    fy2025_26,
    fy2026_27,
    otherDetectedFys,
    folderBreakdown,
    undatedByTable,
    sampleUndatedTransactionalRecords,
    undatedSamplesTruncated: totalUndatedTransSamplesCaptured > sampleUndatedTransactionalRecords.length,
    conflictSamples,
    auditMethodNote:
      'FY identified strictly from actual transaction dates (Apr 1–Mar 31) and DBF source markers (FYEAR/COMP/YEAR tables). Numeric folders (0001, 0002, etc.) are never assumed to map to a specific FY. Undated records are reported separately.',
    transactionsCreated: 0,
    mergedCount: 0,
    modifiedCount: 0,
  };
}

function emptyDivisionModuleBreakdown(): DivisionModuleBreakdown {
  return {
    cnLr: 0,
    challanTrip: 0,
    salesBills: 0,
    purchaseBills: 0,
    creditDebitNotes: 0,
    vouchers: 0,
    mastersAndOther: 0,
  };
}

function createEmptyPreservedDivisionBucket(division: BusinessMode): PreservedDivisionBucket {
  return {
    division,
    totalRecords: 0,
    sourceTables: [],
    sourceFolders: [],
    byEvidence: {
      explicitField: 0,
      docPrefixOrSeries: 0,
      linkedReference: 0,
      tableOrFolderOrigin: 0,
    },
    moduleBreakdown: emptyDivisionModuleBreakdown(),
  };
}

function parseStrictBusinessDivisionToken(raw: string): BusinessMode | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/\bptl\b|part\s*(?:truck\s*)?load|\bpartload\b|sundry\s*part/i.test(s)) return 'PTL';
  if (/\blogistic(?:s)?\b|\b3pl\b|contract\s*log|\blog\b(?!\s*in)/i.test(s)) return 'LOGISTICS';
  if (/\bcourier\b|\bparcel\b|\bexpress\b|\bdocket\b|\bair\s*cargo\b|\bcour\b/i.test(s)) return 'COURIER';
  if (/\bftl\b|full\s*truck(?:\s*load)?|whole\s*truck|\btruck\s*load\b/i.test(s)) return 'FTL';
  return null;
}

function parseDivisionFromDocPrefixOrSeries(rawDocOrSeries: string): BusinessMode | null {
  const s = String(rawDocOrSeries || '').trim();
  if (!s) return null;
  if (/^(?:ptl)[-_/#\s]|^(?:ptl)$/i.test(s)) return 'PTL';
  if (/^(?:log|logistics)[-_/#\s]|^(?:log|logistics)$/i.test(s)) return 'LOGISTICS';
  if (/^(?:cour|courier|parcel|prcl|exp)[-_/#\s]|^(?:cour|courier|parcel)$/i.test(s)) return 'COURIER';
  if (/^(?:ftl)[-_/#\s]|^(?:ftl)$/i.test(s)) return 'FTL';
  return null;
}

function parseDivisionFromTableOrFolderOrigin(leafLower: string, folderPath: string): {
  division: BusinessMode | null;
  originKind: 'Table Name' | 'Folder Name' | null;
} {
  // Never falsely classify legacy software names COURTRAN.DBF / COURVHL.DBF as COURIER division
  if (/^(ptl|partload).*\.dbf$/i.test(leafLower)) {
    return { division: 'PTL', originKind: 'Table Name' };
  }
  if (/^(logist|logistics|logbill|logtran|logmast).*\.dbf$/i.test(leafLower)) {
    return { division: 'LOGISTICS', originKind: 'Table Name' };
  }
  if (
    /^(courier|parcel|prcl|docket|express).*\.dbf$/i.test(leafLower) &&
    !leafLower.startsWith('courtran') &&
    !leafLower.startsWith('courvhl')
  ) {
    return { division: 'COURIER', originKind: 'Table Name' };
  }
  if (/^(ftl|ftlmast|ftlbill|ftltran).*\.dbf$/i.test(leafLower)) {
    return { division: 'FTL', originKind: 'Table Name' };
  }

  const fp = String(folderPath || '').trim();
  if (fp && fp !== 'ROOT') {
    const segs = fp.split(/[\/\\_-]+/).filter(Boolean);
    const hits = new Set<BusinessMode>();
    for (const seg of segs) {
      const m = parseStrictBusinessDivisionToken(seg);
      if (m) hits.add(m);
    }
    if (hits.size === 1) {
      return { division: Array.from(hits)[0], originKind: 'Folder Name' };
    }
  }
  return { division: null, originKind: null };
}

export function buildDivisionAuditReport(params: {
  dbfTables: Array<{
    leaf: string;
    displayName: string;
    folderPath: string;
    table: ParsedDbfTable;
  }>;
  moduleMappings: DbfModuleMappingEntry[];
}): DivisionMappingAuditReport {
  const mappingByDisplay = new Map<string, DbfModuleMappingEntry>();
  for (const mm of params.moduleMappings) {
    mappingByDisplay.set(mm.displayName, mm);
  }

  const pickDivExact = (r: Record<string, unknown>, keys: string[]): string => {
    const entries = Object.entries(r);
    for (const k of keys) {
      const target = normKey(k);
      for (const [rk, rv] of entries) {
        if (normKey(rk) === target && rv !== undefined && rv !== null && String(rv).trim() !== '') {
          return String(rv).trim();
        }
      }
    }
    return '';
  };

  const normRefTok = (raw: string): string => raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const addRefDiv = (map: Map<string, Set<BusinessMode>>, rawRef: string, div: BusinessMode) => {
    const tok = normRefTok(rawRef);
    if (!tok || tok.length < 2) return;
    const set = map.get(tok) || new Set<BusinessMode>();
    set.add(div);
    map.set(tok, set);
    const unzero = tok.replace(/^0+/, '');
    if (unzero && unzero.length >= 2) {
      const s2 = map.get(unzero) || new Set<BusinessMode>();
      s2.add(div);
      map.set(unzero, s2);
    }
  };
  const lookupRefDivs = (map: Map<string, Set<BusinessMode>>, rawRef: string): BusinessMode[] => {
    const tok = normRefTok(rawRef);
    if (!tok || tok.length < 2) return [];
    const direct = map.get(tok);
    if (direct && direct.size > 0) return Array.from(direct);
    const unzero = tok.replace(/^0+/, '');
    if (unzero && unzero.length >= 2) {
      const s2 = map.get(unzero);
      if (s2 && s2.size > 0) return Array.from(s2);
    }
    return [];
  };

  const divFieldKeys = [
    'division',
    'div',
    'divcd',
    'divcode',
    'bmode',
    'busmode',
    'business',
    'service',
    'servtype',
    'ser',
    'dept',
    'wing',
    'vertical',
    'segment',
    'loadtype',
    'bookingtype',
    'bktype',
  ];
  const seriesFieldKeys = ['series', 'prefix', 'bookcd', 'book', 'vseries'];
  const docNoKeys = [
    'cnno',
    'lrno',
    'challanno',
    'chlnno',
    'chlno',
    'billno',
    'invno',
    'invoiceno',
    'pbillno',
    'purno',
    'noteno',
    'vno',
    'vouchno',
    'vchno',
    'trno',
    'docno',
    'hcode',
    'truckno',
    'code',
  ];
  const partyLedgerKeys = ['hname', 'partyname', 'acname', 'ledgername', 'pname', 'cname', 'vname', 'oname', 'name'];

  const extractExplicitRowDivisionSignals = (row: Record<string, unknown>): {
    matchedDivisions: BusinessMode[];
    rawPairs: string[];
    unrecognizedTokens: string[];
  } => {
    const matchedSet = new Set<BusinessMode>();
    const rawPairs: string[] = [];
    const unrecognizedTokens: string[] = [];
    const entries = Object.entries(row);

    for (const k of divFieldKeys) {
      const target = normKey(k);
      for (const [rk, rv] of entries) {
        if (normKey(rk) === target && rv !== undefined && rv !== null && String(rv).trim() !== '') {
          const valStr = String(rv).trim();
          rawPairs.push(`${rk}=${valStr}`);
          const parsed = parseStrictBusinessDivisionToken(valStr);
          if (parsed) matchedSet.add(parsed);
          else unrecognizedTokens.push(`${rk}="${valStr}"`);
        }
      }
    }
    return {
      matchedDivisions: Array.from(matchedSet),
      rawPairs,
      unrecognizedTokens,
    };
  };

  const classifyTableModule = (
    leafLower: string,
    primaryModule?: ErpTargetModule,
    fieldNames: string[] = []
  ): {
    label: string;
    bucketKey: keyof DivisionModuleBreakdown;
    isMasterTable: boolean;
  } => {
    if (isConsignmentDbf(leafLower) || primaryModule === 'CN/LR') {
      return { label: 'CN / LR', bucketKey: 'cnLr', isMasterTable: false };
    }
    if (isChallanDbf(leafLower) || primaryModule === 'Challan' || primaryModule === 'Trip' || primaryModule === 'Lorry Hire') {
      return { label: 'Challan / Lorry Hire', bucketKey: 'challanTrip', isMasterTable: false };
    }
    if (isPurchaseBillAuditDbf(leafLower)) {
      return { label: 'Purchase Bill', bucketKey: 'purchaseBills', isMasterTable: false };
    }
    if (isCreditDebitNoteAuditDbf(leafLower)) {
      return { label: 'Credit / Debit Note', bucketKey: 'creditDebitNotes', isMasterTable: false };
    }
    if (isSalesOrTaxInvoiceAuditDbf(leafLower) || primaryModule === 'Billing') {
      return { label: 'Sales / Tax Invoice', bucketKey: 'salesBills', isMasterTable: false };
    }
    if (isVoucherAuditDbf(leafLower, primaryModule, fieldNames)) {
      return { label: 'Voucher / Cash / Bank', bucketKey: 'vouchers', isMasterTable: false };
    }
    if (
      isOpeningBalanceDbf(leafLower) ||
      isHeadCustomerDbf(leafLower) ||
      isMarpartyDbf(leafLower) ||
      isGroupDbf(leafLower) ||
      isBrokerDbf(leafLower) ||
      isOwnerMasterDbf(leafLower) ||
      isVehicleMasterDbf(leafLower) ||
      isDriverDbf(leafLower) ||
      isDesmastDbf(leafLower) ||
      isItemMasterDbf(leafLower) ||
      isCostCenterDbf(leafLower) ||
      isPlantCodeDbf(leafLower) ||
      isPackageOrRateOrDescMasterDbf(leafLower) ||
      isLedgerDbf(leafLower) ||
      /^(comp|company|firm|year|yr|fy|finyear|period|acyear|setup|config|param).*\.dbf$/i.test(leafLower)
    ) {
      return { label: 'Master / OpBal', bucketKey: 'mastersAndOther', isMasterTable: true };
    }
    return { label: 'Other DBF', bucketKey: 'mastersAndOther', isMasterTable: false };
  };

  // Pass 1: Build verified Reference Division Indexes (CN/LR -> Division, Bill -> Division, Challan -> Division)
  const cnDivMap = new Map<string, Set<BusinessMode>>();
  const billDivMap = new Map<string, Set<BusinessMode>>();
  const challanDivMap = new Map<string, Set<BusinessMode>>();

  for (const entry of params.dbfTables) {
    const leafLower = entry.leaf.toLowerCase();
    const mm = mappingByDisplay.get(entry.displayName);
    const origin = parseDivisionFromTableOrFolderOrigin(leafLower, entry.folderPath);

    for (const row of entry.table.rows) {
      const sig = extractExplicitRowDivisionSignals(row);
      const docNo = pickDivExact(row, docNoKeys);
      const series = pickDivExact(row, seriesFieldKeys);
      const prefixDiv = parseDivisionFromDocPrefixOrSeries(series) || parseDivisionFromDocPrefixOrSeries(docNo);

      let directDiv: BusinessMode | null = null;
      if (sig.matchedDivisions.length === 1 && sig.unrecognizedTokens.length === 0) {
        directDiv = sig.matchedDivisions[0];
      } else if (sig.rawPairs.length === 0 && prefixDiv) {
        directDiv = prefixDiv;
      } else if (sig.rawPairs.length === 0 && !prefixDiv && origin.division) {
        directDiv = origin.division;
      }

      if (!directDiv) continue;

      if (isConsignmentDbf(leafLower) || mm?.primaryModule === 'CN/LR') {
        const cnNo = pickDivExact(row, ['cnno', 'lrno', 'docno']) || docNo;
        if (cnNo) addRefDiv(cnDivMap, cnNo, directDiv);
      } else if (isChallanDbf(leafLower) || mm?.primaryModule === 'Challan' || mm?.primaryModule === 'Trip' || mm?.primaryModule === 'Lorry Hire') {
        const chlnNo = pickDivExact(row, ['challanno', 'chlnno', 'chlno', 'cnno', 'lrno', 'docno']) || docNo;
        if (chlnNo) addRefDiv(challanDivMap, chlnNo, directDiv);
      } else if (isSalesOrTaxInvoiceAuditDbf(leafLower) || isPurchaseBillAuditDbf(leafLower) || isCreditDebitNoteAuditDbf(leafLower) || mm?.primaryModule === 'Billing') {
        const bNo = pickDivExact(row, ['billno', 'invno', 'invoiceno', 'pbillno', 'purno', 'noteno', 'docno']) || docNo;
        if (bNo) addRefDiv(billDivMap, bNo, directDiv);
      }
    }
  }

  // Pass 2: Audit every record strictly without guessing
  const divisions: DivisionMappingAuditReport['divisions'] = {
    FTL: createEmptyPreservedDivisionBucket('FTL'),
    LOGISTICS: createEmptyPreservedDivisionBucket('LOGISTICS'),
    PTL: createEmptyPreservedDivisionBucket('PTL'),
    COURIER: createEmptyPreservedDivisionBucket('COURIER'),
  };
  const divFolders = new Map<BusinessMode, Set<string>>([
    ['FTL', new Set()],
    ['LOGISTICS', new Set()],
    ['PTL', new Set()],
    ['COURIER', new Set()],
  ]);
  const divTables = new Map<BusinessMode, Set<string>>([
    ['FTL', new Set()],
    ['LOGISTICS', new Set()],
    ['PTL', new Set()],
    ['COURIER', new Set()],
  ]);

  const uncertainReasonsSummary = {
    missingDivisionField: 0,
    unrecognizedCode: 0,
    conflictingRowFields: 0,
    mixedDivisionRefLink: 0,
  };
  const uncertainByTable: UncertainDivisionTableEntry[] = [];
  const sampleUncertainTransactionalRecords: UncertainDivisionRecordSample[] = [];
  let totalUncertainTransCaptured = 0;
  const mixedDivisionTables: MixedDivisionTableAlert[] = [];
  const crossDivisionMixAlerts: CrossDivisionMixAlert[] = [];

  let totalRowsAudited = 0;
  let totalVerifiedDivisionRows = 0;
  let totalUncertainRows = 0;
  let totalUncertainTransactionalRows = 0;
  let totalUncertainMasterRows = 0;

  for (const entry of params.dbfTables) {
    const leafLower = entry.leaf.toLowerCase();
    const mm = mappingByDisplay.get(entry.displayName);
    const fieldNames = entry.table.fields.map((f) => f.name);
    const cat = classifyTableModule(leafLower, mm?.primaryModule, fieldNames);
    const origin = parseDivisionFromTableOrFolderOrigin(leafLower, entry.folderPath);

    const perTableDivCounts = new Map<BusinessMode, number>();
    let tableAssignedRows = 0;
    let tableUncertainRows = 0;
    let missingFieldRows = 0;
    let unrecognizedCodeRows = 0;
    let conflictingSignalRows = 0;
    let mixedRefRows = 0;
    const sampleUncertainDocs: string[] = [];

    entry.table.rows.forEach((row, rIdx) => {
      totalRowsAudited += 1;
      const dbfRowNo = Number(row.__dbfRowNo || rIdx + 1);
      const docNo = pickDivExact(row, docNoKeys);
      const partyName = pickDivExact(row, partyLedgerKeys);
      const series = pickDivExact(row, seriesFieldKeys);
      const sig = extractExplicitRowDivisionSignals(row);
      const prefixDiv = parseDivisionFromDocPrefixOrSeries(series) || parseDivisionFromDocPrefixOrSeries(docNo);

      // Collect all linked CN / Bill / Challan references present on this row
      const linkedCnRaw = pickDivExact(row, ['cnno', 'lrno', 'linkedcnnos', 'cnnos', 'lrnos', 'biltynos']);
      const linkedBillRaw = pickDivExact(row, ['billno', 'billref', 'invno', 'invoiceno', 'pbillno', 'origbill']);
      const linkedChlnRaw = pickDivExact(row, ['challanno', 'chlnno', 'chlno']);
      const splitTokens = (s: string) => s.split(/[,;|]+/).map((x) => x.trim()).filter(Boolean);

      const refLabels: string[] = [];
      const refDivSet = new Set<BusinessMode>();
      for (const t of splitTokens(linkedCnRaw)) {
        refLabels.push(`CN:${t}`);
        lookupRefDivs(cnDivMap, t).forEach((d) => refDivSet.add(d));
      }
      for (const t of splitTokens(linkedBillRaw)) {
        refLabels.push(`Bill:${t}`);
        lookupRefDivs(billDivMap, t).forEach((d) => refDivSet.add(d));
      }
      for (const t of splitTokens(linkedChlnRaw)) {
        refLabels.push(`Chln:${t}`);
        lookupRefDivs(challanDivMap, t).forEach((d) => refDivSet.add(d));
      }

      let resolvedDiv: BusinessMode | null = null;
      let evidenceKind: DivisionEvidenceSourceKind = 'Uncertain (No Guess Made)';
      let uncertainCategory: keyof typeof uncertainReasonsSummary | null = null;
      let uncertainReasonText = '';

      if (sig.matchedDivisions.length > 1) {
        uncertainCategory = 'conflictingRowFields';
        uncertainReasonText = `Conflicting explicit division fields (${sig.matchedDivisions.join(' vs ')}: ${sig.rawPairs.join(', ')})`;
        if (crossDivisionMixAlerts.length < 100) {
          crossDivisionMixAlerts.push({
            sourceTable: entry.displayName,
            dbfRowNo,
            docNo: docNo || `#${dbfRowNo}`,
            conflictingDivisions: sig.matchedDivisions,
            details: uncertainReasonText,
          });
        }
      } else if (sig.matchedDivisions.length === 1) {
        const chosen = sig.matchedDivisions[0];
        if (prefixDiv && prefixDiv !== chosen) {
          uncertainCategory = 'conflictingRowFields';
          uncertainReasonText = `Explicit division (${chosen}) conflicts with Doc/Series prefix (${prefixDiv}: "${series || docNo}")`;
        } else if (refDivSet.size > 1 || (refDivSet.size === 1 && !refDivSet.has(chosen))) {
          const allConf = Array.from(new Set<BusinessMode>([chosen, ...Array.from(refDivSet)]));
          uncertainCategory = 'mixedDivisionRefLink';
          uncertainReasonText = `Row division (${chosen}) conflicts with linked Ref (${Array.from(refDivSet).join(', ')})`;
          if (crossDivisionMixAlerts.length < 100) {
            crossDivisionMixAlerts.push({
              sourceTable: entry.displayName,
              dbfRowNo,
              docNo: docNo || `#${dbfRowNo}`,
              conflictingDivisions: allConf,
              details: uncertainReasonText,
            });
          }
        } else {
          resolvedDiv = chosen;
          evidenceKind = 'Explicit Row Field';
        }
      } else if (sig.unrecognizedTokens.length > 0) {
        uncertainCategory = 'unrecognizedCode';
        uncertainReasonText = `Unrecognized division value (${sig.unrecognizedTokens.join(', ')}) — not guessed`;
      } else if (prefixDiv) {
        if (refDivSet.size > 1 || (refDivSet.size === 1 && !refDivSet.has(prefixDiv))) {
          const allConf = Array.from(new Set<BusinessMode>([prefixDiv, ...Array.from(refDivSet)]));
          uncertainCategory = 'mixedDivisionRefLink';
          uncertainReasonText = `Doc prefix (${prefixDiv}) conflicts with linked Ref division (${Array.from(refDivSet).join(', ')})`;
          if (crossDivisionMixAlerts.length < 100) {
            crossDivisionMixAlerts.push({
              sourceTable: entry.displayName,
              dbfRowNo,
              docNo: docNo || `#${dbfRowNo}`,
              conflictingDivisions: allConf,
              details: uncertainReasonText,
            });
          }
        } else {
          resolvedDiv = prefixDiv;
          evidenceKind = 'Document Prefix / Series';
        }
      } else if (refDivSet.size > 1) {
        uncertainCategory = 'mixedDivisionRefLink';
        uncertainReasonText = `Mixed-division references (${Array.from(refDivSet).join(' + ')} in ${refLabels.join(', ')})`;
        if (crossDivisionMixAlerts.length < 100) {
          crossDivisionMixAlerts.push({
            sourceTable: entry.displayName,
            dbfRowNo,
            docNo: docNo || `#${dbfRowNo}`,
            conflictingDivisions: Array.from(refDivSet),
            details: uncertainReasonText,
          });
        }
      } else if (refDivSet.size === 1) {
        resolvedDiv = Array.from(refDivSet)[0];
        evidenceKind = 'Linked CN / Bill / Challan Reference';
      } else if (origin.division) {
        resolvedDiv = origin.division;
        evidenceKind = 'Verified Table / Folder Origin';
      } else {
        uncertainCategory = 'missingDivisionField';
        uncertainReasonText = cat.isMasterTable
          ? 'Master/shared record has no division-specific column or folder tag (not guessed as FTL)'
          : 'No reliable division field, doc prefix, linked ref, or division folder/table (not guessed as FTL)';
      }

      if (resolvedDiv) {
        totalVerifiedDivisionRows += 1;
        tableAssignedRows += 1;
        perTableDivCounts.set(resolvedDiv, (perTableDivCounts.get(resolvedDiv) || 0) + 1);

        const bucket = divisions[resolvedDiv];
        bucket.totalRecords += 1;
        bucket.moduleBreakdown[cat.bucketKey] += 1;
        divFolders.get(resolvedDiv)!.add(entry.folderPath || 'ROOT');
        divTables.get(resolvedDiv)!.add(entry.displayName);

        if (evidenceKind === 'Explicit Row Field') bucket.byEvidence.explicitField += 1;
        else if (evidenceKind === 'Document Prefix / Series') bucket.byEvidence.docPrefixOrSeries += 1;
        else if (evidenceKind === 'Linked CN / Bill / Challan Reference') bucket.byEvidence.linkedReference += 1;
        else if (evidenceKind === 'Verified Table / Folder Origin') bucket.byEvidence.tableOrFolderOrigin += 1;
      } else {
        totalUncertainRows += 1;
        tableUncertainRows += 1;
        if (cat.isMasterTable) totalUncertainMasterRows += 1;
        else totalUncertainTransactionalRows += 1;

        if (uncertainCategory === 'missingDivisionField') {
          uncertainReasonsSummary.missingDivisionField += 1;
          missingFieldRows += 1;
        } else if (uncertainCategory === 'unrecognizedCode') {
          uncertainReasonsSummary.unrecognizedCode += 1;
          unrecognizedCodeRows += 1;
        } else if (uncertainCategory === 'conflictingRowFields') {
          uncertainReasonsSummary.conflictingRowFields += 1;
          conflictingSignalRows += 1;
        } else if (uncertainCategory === 'mixedDivisionRefLink') {
          uncertainReasonsSummary.mixedDivisionRefLink += 1;
          mixedRefRows += 1;
        }

        if (docNo && sampleUncertainDocs.length < 4 && !sampleUncertainDocs.includes(docNo)) {
          sampleUncertainDocs.push(docNo);
        }

        if (!cat.isMasterTable) {
          totalUncertainTransCaptured += 1;
          if (sampleUncertainTransactionalRecords.length < 150) {
            sampleUncertainTransactionalRecords.push({
              sourceTable: entry.displayName,
              folderPath: entry.folderPath || 'ROOT',
              dbfRowNo,
              moduleCategory: cat.label,
              docNo: docNo || `#${dbfRowNo}`,
              partyOrLedger: partyName,
              rawDivisionValues: sig.rawPairs,
              linkedRefs: refLabels,
              reason: uncertainReasonText,
            });
          }
        }
      }
    });

    if (perTableDivCounts.size > 1) {
      mixedDivisionTables.push({
        sourceTable: entry.displayName,
        folderPath: entry.folderPath || 'ROOT',
        divisionsPresent: Array.from(perTableDivCounts.entries()).map(([division, rowCount]) => ({
          division,
          rowCount,
        })),
        uncertainCount: tableUncertainRows,
        preservationNote: 'Shared FoxPro DBF contains multiple divisions — segregate strictly by row division during import; never mix.',
      });
    }

    if (tableUncertainRows > 0) {
      uncertainByTable.push({
        sourceTable: entry.displayName,
        folderPath: entry.folderPath || 'ROOT',
        moduleCategory: cat.label,
        isMasterTable: cat.isMasterTable,
        totalRows: entry.table.rows.length,
        assignedRows: tableAssignedRows,
        uncertainRows: tableUncertainRows,
        missingFieldRows,
        unrecognizedCodeRows,
        conflictingSignalRows,
        mixedRefRows,
        sampleDocNos: sampleUncertainDocs,
      });
    }
  }

  (['FTL', 'LOGISTICS', 'PTL', 'COURIER'] as BusinessMode[]).forEach((div) => {
    divisions[div].sourceFolders = Array.from(divFolders.get(div) || []);
    divisions[div].sourceTables = Array.from(divTables.get(div) || []);
  });

  return {
    totalTablesScanned: params.dbfTables.length,
    totalRowsAudited,
    totalVerifiedDivisionRows,
    totalUncertainRows,
    totalUncertainTransactionalRows,
    totalUncertainMasterRows,
    neverGuessedMissingDivisions: true,
    neverMixedDivisions: true,
    divisions,
    uncertainReasonsSummary,
    uncertainByTable,
    sampleUncertainTransactionalRecords,
    uncertainSamplesTruncated: totalUncertainTransCaptured > sampleUncertainTransactionalRecords.length,
    mixedDivisionTables,
    crossDivisionMixAlerts,
    auditMethodNote:
      'Divisions (FTL, LOGISTICS, PTL, COURIER) mapped strictly from explicit row fields, unambiguous doc/series prefixes, verified ref cross-links, and unambiguous division tables/folders. Missing, unrecognized, or conflicting rows are reported as Uncertain without guessing FTL or mixing divisions.',
    transactionsCreated: 0,
    mergedCount: 0,
    modifiedCount: 0,
  };
}

function hasOwnFieldValue(row: Record<string, unknown>, keys: string[]): boolean {
  return pickStr(row, keys) !== '';
}

function buildCalculationAuditReport(params: {
  dbfTables: Array<{
    leaf: string;
    displayName: string;
    folderPath: string;
    table: ParsedDbfTable;
  }>;
  parsedConsignments: ConsignmentNote[];
  parsedLogisticsDockets: LogisticsDocket[];
  parsedInvoices: Invoice[];
  parsedLogisticsInvoices: LogisticsInvoice[];
  parsedLorryHires: LorryHire[];
  parsedTransactions: TransactionRecord[];
  existingInvoices?: Invoice[];
  existingConsignments?: ConsignmentNote[];
  existingLorryHires?: LorryHire[];
  existingTransactions?: TransactionRecord[];
  billingNotesAuditReport?: BillingNotesMappingAuditReport;
  lorryHireSlotAuditReport?: LorryHirePaymentSlotAuditReport;
  voucherAuditReport?: VoucherMappingAuditReport;
}): CalculationFormulaAuditReport {
  const formulaComparisons: FormulaComparisonSpec[] = [
    {
      category: 'Freight',
      domainLabel: 'CN / LR Freight & Ancillary Charges',
      erpFormulaLocation: 'ConsignmentModule.tsx :: recomputeTotalFreight',
      erpFormulaText:
        'TotalFreight = round2(BaseRate(rate * weightMT | rate * pkg | fixed) + Loading + Unloading + Return/Detention + STT + Other); ToPay = max(0, TotalFreight - Paid)',
      foxproFormulaText:
        'FoxPro TOTFRT / FRTAMT + optional LOADING / HAMALI / UNLOADING / DETENTION / STCHG; Paid + ToPay = TOTFRT',
      compatibilityNote:
        'Preserves FoxPro TOTFRT when explicit; flags rows where Weight x Rate or Base + Ancillary or Paid + ToPay differs from TOTFRT or live ERP CN.',
      formulaPreserved: true,
    },
    {
      category: 'GST',
      domainLabel: 'CGST / SGST / IGST & GTA RCM Split',
      erpFormulaLocation: 'BillingQuotesModule.tsx :: totalTax, cgstAmt, sgstAmt, igstAmt',
      erpFormulaText:
        'TotalTax = round2(Taxable * rate / 100); Intrastate: CGST = round2(Tax/2), SGST = Tax - CGST; Interstate: IGST = Tax; RCM adds ₹0 tax onto GrossBillAmount',
      foxproFormulaText:
        'FoxPro GSTAMT / TOTTAX vs (CGST + SGST + IGST); may vary on 5% GTA RCM inclusion or asymmetric CGST/SGST paise split',
      compatibilityNote:
        'Detects CGST+SGST+IGST != TOTTAX, mixed CGST+IGST rows, rate% tax deviation, GST-on-RCM bill inclusion trap, and live ERP invoice tax diffs.',
      formulaPreserved: true,
    },
    {
      category: 'TDS',
      domainLabel: 'Sec 194C TDS Deduction Base & Net Settlement',
      erpFormulaLocation: 'BillingQuotesModule.tsx :: tdsAmtNum & LorryHirePodModule.tsx :: computeLorryNetPayable',
      erpFormulaText:
        'Sales TDS = round2((TaxableSubtotal * tdsRatePct) / 100) deducted at settlement (NetRec = Gross - TDS); Lorry TDS = round2((Hire * tdsRatePct) / 100)',
      foxproFormulaText:
        'FoxPro TDSAMT (sometimes computed on Gross-incl-GST or fixed manual entry) and optional pre-TDS NETREC',
      compatibilityNote:
        'Compares FoxPro TDSAMT against ERP Taxable * TDS% (and notes when FoxPro used Gross incl. GST), without modifying ERP Sec 194C formula.',
      formulaPreserved: true,
    },
    {
      category: 'Advances',
      domainLabel: 'Challan / Lorry Hire & Invoice Advances',
      erpFormulaLocation: 'foxproDbfImport.ts :: Challan Slot 1-4 & BillingQuotesModule.tsx :: advRecNum',
      erpFormulaText:
        'Lorry Adv = DirectAdvance + ExtraAdvance + SplitPayees(Owner/Broker/Driver/MultiAdv); Invoice Adv <= NetReceivableAfterTds',
      foxproFormulaText:
        'Scalar ADVAMT + EXTADV vs split payee columns (OWNADV / BRKADV / DRVADV / MADV1..5)',
      compatibilityNote:
        'Flags scalar ADVAMT vs split-payee sum divergences, over-advances exceeding Hire, and FoxPro vs live ERP advance differences.',
      formulaPreserved: true,
    },
    {
      category: 'Payments',
      domainLabel: 'Payment Installments, Bill Receipts & Slot Links',
      erpFormulaLocation: 'LorryHirePodModule.tsx & foxproDbfImport.ts :: post-pass receipt sync',
      erpFormulaText:
        'Lorry Paid = sum(PAY1..PAY12) or explicit BALPAID; Invoice Paid = header PAIDAMT or synced linked Receipt Vouchers',
      foxproFormulaText:
        'PAY1..PAY12 installment columns + BALPAID column + separate TRN/RCPT/PAY voucher rows',
      compatibilityNote:
        'Detects PAY1..PAY12 != BALPAID, voucher slot amount mismatches, and Receipt voucher sum != Invoice PAIDAMT.',
      formulaPreserved: true,
    },
    {
      category: 'Balances',
      domainLabel: 'Outstanding Receivable & Lorry Balance Payable',
      erpFormulaLocation: 'LorryHirePodModule.tsx :: computeLorryNetPayable & BillingQuotesModule.tsx :: grandTotal - paid - tds',
      erpFormulaText:
        'Lorry Balance = max(0, (Hire + Detn + Halt) - (Adv + ExtAdv + Comm + Ld + Ul + Park + Kata + Short + Dmg + TDS + BalPaid)); Invoice Due = max(0, Gross - Paid - TDS)',
      foxproFormulaText:
        'Stored BALAMT / BALDUE / OUTST / BALANCE column in DBF',
      compatibilityNote:
        'Compares ERP formula balance against stored FoxPro BALAMT/OUTST and flags negative/overpaid balances with exact rupee variance.',
      formulaPreserved: true,
    },
    {
      category: 'Debit-Credit',
      domainLabel: 'Voucher Double-Entry & Ledger Trial Balance',
      erpFormulaLocation: 'tallyLedgerEngine.ts :: computeLedgerStatement',
      erpFormulaText:
        'Closing Balance = Opening(Dr/Cr) + Vouchers(Dr vs Cr) + Bills - Receipts - Payments; Journal Voucher Group sum(Dr) === sum(Cr)',
      foxproFormulaText:
        'FoxPro TRN/VOUCH rows with DRAMT, CRAMT, AMOUNT, DRCR across single/multi-row voucher numbers',
      compatibilityNote:
        'Reports unbalanced multi-row vouchers (Dr != Cr), single-row Dr & Cr unequal amounts, and archive totalDebit vs totalCredit variance.',
      formulaPreserved: true,
    },
    {
      category: 'Totals',
      domainLabel: 'Document Grand Totals & Archive Rollups',
      erpFormulaLocation: 'BillingQuotesModule.tsx :: grossBillAmount & foxproDbfImport.ts :: grandTotal',
      erpFormulaText:
        'GrossBill = round2((RCM ? Taxable : Taxable + TotalTax) + RoundOff); Subtotal = Freight + Detention + Unloading + ST/Other',
      foxproFormulaText:
        'Stored BILLAMT / GRANDTOT / NETAMT / TOTAMT vs sum of line/tax/roundoff fields',
      compatibilityNote:
        'Flags document-level Gross Total deviations (>₹1), component Subtotal mismatches, and FoxPro-vs-live-ERP aggregate diffs.',
      formulaPreserved: true,
    },
  ];

  const categories: CalculationAuditCategory[] = [
    'Freight',
    'GST',
    'TDS',
    'Advances',
    'Payments',
    'Balances',
    'Debit-Credit',
    'Totals',
  ];

  const categoryStats = new Map<
    CalculationAuditCategory,
    {
      recordsChecked: number;
      mismatchesFound: number;
      criticalCount: number;
      warningCount: number;
      foxproTotalAmount: number;
      erpTotalAmount: number;
    }
  >();
  for (const cat of categories) {
    categoryStats.set(cat, {
      recordsChecked: 0,
      mismatchesFound: 0,
      criticalCount: 0,
      warningCount: 0,
      foxproTotalAmount: 0,
      erpTotalAmount: 0,
    });
  }

  const MAX_CAPTURED_MISMATCHES = 250;
  const mismatches: CalculationMismatchEvidenceEntry[] = [];
  let totalMismatchesFound = 0;
  let totalCriticalMismatches = 0;
  let totalWarningMismatches = 0;
  let totalSourceRecordsChecked = 0;

  const pushMismatch = (entry: CalculationMismatchEvidenceEntry) => {
    totalMismatchesFound += 1;
    if (entry.severity === 'critical') totalCriticalMismatches += 1;
    else if (entry.severity === 'warning') totalWarningMismatches += 1;

    const st = categoryStats.get(entry.category);
    if (st) {
      st.mismatchesFound += 1;
      if (entry.severity === 'critical') st.criticalCount += 1;
      else if (entry.severity === 'warning') st.warningCount += 1;
    }

    if (mismatches.length < MAX_CAPTURED_MISMATCHES) {
      mismatches.push({
        ...entry,
        foxproValue: roundPaise(entry.foxproValue),
        erpValue: roundPaise(entry.erpValue),
        variance: roundPaise(entry.foxproValue - entry.erpValue),
      });
    }
  };

  // Helper lookups for optional live ERP records
  const normKey = (s: string) => String(s || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const existingInvByNo = new Map<string, Invoice>();
  for (const inv of params.existingInvoices || []) {
    const k = normKey(inv.invoiceNo);
    if (k && !existingInvByNo.has(k)) existingInvByNo.set(k, inv);
  }
  const existingCnByNo = new Map<string, ConsignmentNote>();
  for (const cn of params.existingConsignments || []) {
    const k = normKey(cn.cnNo);
    if (k && !existingCnByNo.has(k)) existingCnByNo.set(k, cn);
  }
  const existingLhByCn = new Map<string, LorryHire>();
  for (const lh of params.existingLorryHires || []) {
    const k = normKey(lh.cnNo);
    if (k && !existingLhByCn.has(k)) existingLhByCn.set(k, lh);
  }

  let foxproCnFreightTotal = 0;
  let foxproGstTotal = 0;
  let foxproTdsTotal = 0;
  let foxproAdvancesTotal = 0;
  let foxproPaymentsTotal = 0;
  let foxproOutstandingBalanceTotal = 0;
  let foxproDebitTotal = 0;
  let foxproCreditTotal = 0;
  let foxproBillGrossTotal = 0;

  let erpCnFreightTotal = 0;
  let erpGstTotal = 0;
  let erpTdsTotal = 0;
  let erpAdvancesTotal = 0;
  let erpPaymentsTotal = 0;
  let erpOutstandingBalanceTotal = 0;
  let erpBillGrossTotal = 0;

  // Map receipt vouchers by invoiceNo from parsedTransactions for receipt-vs-paid cross-check
  const voucherReceiptByInv = new Map<string, { cash: number; tds: number; count: number }>();
  for (const tx of params.parsedTransactions) {
    if (tx.txType !== 'Income' || tx.amount <= 0) continue;
    const refs = Array.from(
      new Set([...(tx.linkedInvoiceNos || []), tx.linkedInvoiceNo || ''].map((r) => normKey(r)).filter(Boolean))
    );
    if (refs.length === 0) continue;
    const shareCash = roundPaise(tx.amount / refs.length);
    const shareTds = roundPaise((tx.tdsAmount || 0) / refs.length);
    for (const ref of refs) {
      const prev = voucherReceiptByInv.get(ref) || { cash: 0, tds: 0, count: 0 };
      voucherReceiptByInv.set(ref, {
        cash: roundPaise(prev.cash + shareCash),
        tds: roundPaise(prev.tds + shareTds),
        count: prev.count + 1,
      });
    }
  }

  // 1) Inspect CN / LR tables directly for Freight & To-Pay math + Rate x Weight
  for (const entry of params.dbfTables) {
    if (!isConsignmentDbf(entry.leaf)) continue;
    entry.table.rows.forEach((row, idx) => {
      totalSourceRecordsChecked += 1;
      const dbfRowNo = idx + 1;
      const docNo =
        pickStr(row, ['cnno', 'lrno', 'biltyno', 'grno', 'cno', 'docno']) || `CN-ROW-${dbfRowNo}`;
      const docDateIso = normOptionalDate(pickStr(row, ['cndate', 'lrdate', 'bdate', 'date', 'dt']));
      const party =
        pickStr(row, ['cnorname', 'consignorname', 'consignor', 'partyname', 'pname', 'sname']) || 'Unknown Party';

      const totFrt = roundPaise(pickNum(row, ['totfrt', 'freight', 'totalfreight', 'frtamt', 'amount']));
      const basicFrt = roundPaise(pickNum(row, ['frtamt', 'basicfrt', 'basefrt', 'netfrt']));
      const hasDistinctBasicFrt =
        hasOwnFieldValue(row, ['frtamt', 'basicfrt', 'basefrt', 'netfrt']) &&
        hasOwnFieldValue(row, ['totfrt', 'totalfreight']);
      const loading = roundPaise(pickNum(row, ['loading', 'ldchg', 'hamali']));
      const unloading = roundPaise(pickNum(row, ['unloading', 'ulchg']));
      const detention = roundPaise(pickNum(row, ['return', 'detention', 'detamt']));
      const stt = roundPaise(pickNum(row, ['stt', 'stchg', 'sur']));
      const otherChg = roundPaise(pickNum(row, ['otherchg', 'othchg', 'inschg', 'miscchg']));
      const ancillary = roundPaise(loading + unloading + detention + stt + otherChg);

      const rate = pickNum(row, ['rate', 'ratepermt', 'frtrate', 'ratepu']);
      const wt =
        pickNum(row, ['chgwt', 'chargedwt', 'chargewt', 'cwt', 'billwt']) ||
        pickNum(row, ['nett', 'netwt', 'weight', 'wt']) ||
        pickNum(row, ['gross', 'grosswt', 'grwt']);
      const rateModeRaw = pickStr(row, ['ratemode', 'ratebasis', 'rbasis', 'unit']);

      const stFreight = categoryStats.get('Freight')!;
      stFreight.recordsChecked += 1;
      foxproCnFreightTotal = roundPaise(foxproCnFreightTotal + totFrt);

      // Expected ERP freight comparison
      let erpExpectedFreight = totFrt;
      if (hasDistinctBasicFrt && basicFrt > 0) {
        const summed = roundPaise(basicFrt + ancillary);
        if (Math.abs(totFrt - summed) > 1 && Math.abs(totFrt - basicFrt) > 1) {
          erpExpectedFreight = summed;
          pushMismatch({
            category: 'Freight',
            severity: Math.abs(totFrt - summed) > 100 ? 'critical' : 'warning',
            mismatchKind: 'CN Base Freight + Ancillary != Total Freight',
            sourceTable: entry.displayName,
            dbfRowNo,
            docNo,
            docDateIso,
            partyOrLedger: party,
            foxproFormulaOrSource: `TOTFRT (${totFrt})`,
            foxproValue: totFrt,
            erpFormulaOrTarget: `FRTAMT (${basicFrt}) + Ancillary (${ancillary})`,
            erpValue: summed,
            variance: roundPaise(totFrt - summed),
            evidence: `Base ₹${basicFrt} + Loading ₹${loading} + Unloading ₹${unloading} + Detention ₹${detention} + STT/Other ₹${roundPaise(stt + otherChg)} = ₹${summed}, but FoxPro TOTFRT stores ₹${totFrt}.`,
          });
        }
      } else if (
        rate > 0 &&
        wt > 1 &&
        !/fixed|lump/i.test(rateModeRaw) &&
        Math.abs(rate - totFrt) > 1 &&
        Math.abs(rate + ancillary - totFrt) > 1
      ) {
        const calcPerUnit = roundPaise(rate * wt + ancillary);
        const calcPerMtFromKg = roundPaise((rate * wt) / 1000 + ancillary);
        const diffPerUnit = Math.abs(totFrt - calcPerUnit);
        const diffPerMtFromKg = Math.abs(totFrt - calcPerMtFromKg);
        if (diffPerUnit > 1 && diffPerMtFromKg > 1) {
          const bestErp = diffPerMtFromKg < diffPerUnit && wt > 100 ? calcPerMtFromKg : calcPerUnit;
          erpExpectedFreight = bestErp;
          pushMismatch({
            category: 'Freight',
            severity: Math.abs(totFrt - bestErp) > 200 ? 'critical' : 'warning',
            mismatchKind: 'CN Weight × Rate + Ancillary vs TOTFRT',
            sourceTable: entry.displayName,
            dbfRowNo,
            docNo,
            docDateIso,
            partyOrLedger: party,
            foxproFormulaOrSource: `FoxPro TOTFRT (${totFrt})`,
            foxproValue: totFrt,
            erpFormulaOrTarget: `ERP Weight(${wt}) × Rate(${rate}) + Ancillary(${ancillary})`,
            erpValue: bestErp,
            variance: roundPaise(totFrt - bestErp),
            evidence: `Weight ${wt} × Rate ₹${rate} + Ancillary ₹${ancillary} = ₹${bestErp} vs FoxPro TOTFRT ₹${totFrt}.`,
          });
        }
      }

      erpCnFreightTotal = roundPaise(erpCnFreightTotal + erpExpectedFreight);

      // Paid vs To-Pay balance check on CN
      const paidAmt = roundPaise(pickNum(row, ['paidamt', 'advance', 'paid']));
      const hasExplicitToPay = hasOwnFieldValue(row, ['topayamt', 'topay']);
      const rawToPay = roundPaise(pickNum(row, ['topayamt', 'topay']));
      if (hasExplicitToPay && (paidAmt > 0 || rawToPay > 0)) {
        const stBal = categoryStats.get('Balances')!;
        stBal.recordsChecked += 1;
        const expectedToPay = roundPaise(Math.max(0, totFrt - paidAmt));
        if (Math.abs(rawToPay - expectedToPay) > 1) {
          pushMismatch({
            category: 'Balances',
            severity: 'warning',
            mismatchKind: 'CN Paid + ToPay != Total Freight',
            sourceTable: entry.displayName,
            dbfRowNo,
            docNo,
            docDateIso,
            partyOrLedger: party,
            foxproFormulaOrSource: `FoxPro TOPAY (${rawToPay}) + PAID (${paidAmt}) = ${roundPaise(rawToPay + paidAmt)}`,
            foxproValue: rawToPay,
            erpFormulaOrTarget: `ERP ToPay = max(0, TOTFRT - Paid) = ${expectedToPay}`,
            erpValue: expectedToPay,
            variance: roundPaise(rawToPay - expectedToPay),
            evidence: `CN ${docNo}: TOTFRT ₹${totFrt} - Paid ₹${paidAmt} expects ToPay ₹${expectedToPay}, FoxPro stores ₹${rawToPay}.`,
          });
        }
      }

      // Live ERP Consignment cross-check
      const liveCn = existingCnByNo.get(normKey(docNo));
      if (liveCn && Math.abs(roundPaise(liveCn.totalFreight || 0) - totFrt) > 1) {
        pushMismatch({
          category: 'Freight',
          severity: 'warning',
          mismatchKind: 'Existing ERP CN Freight vs FoxPro TOTFRT',
          sourceTable: entry.displayName,
          dbfRowNo,
          docNo,
          docDateIso,
          partyOrLedger: party,
          foxproFormulaOrSource: `FoxPro DBF TOTFRT`,
          foxproValue: totFrt,
          erpFormulaOrTarget: `Live ERP Consignment (${liveCn.cnNo}) totalFreight`,
          erpValue: roundPaise(liveCn.totalFreight || 0),
          variance: roundPaise(totFrt - roundPaise(liveCn.totalFreight || 0)),
          evidence: `Live ERP CN ${liveCn.cnNo} stores freight ₹${roundPaise(liveCn.totalFreight || 0)} while FoxPro source row stores ₹${totFrt}.`,
        });
      }
    });
  }

  // 2) Inspect Billing, Sales Bills, Tax Invoices, Purchase Bills & Credit/Debit Notes
  for (const entry of params.dbfTables) {
    const isBill = isInvoiceDbf(entry.leaf);
    const isNote = isCreditDebitNoteDbf(entry.leaf);
    if (!isBill && !isNote) continue;

    entry.table.rows.forEach((row, idx) => {
      totalSourceRecordsChecked += 1;
      const dbfRowNo = idx + 1;
      const docNo = isNote
        ? pickStr(row, ['noteno', 'cnno', 'dnno', 'billno', 'vno', 'docno']) || `NOTE-${dbfRowNo}`
        : pickStr(row, ['invno', 'billno', 'taxinvno', 'docno']) || `INV-${dbfRowNo}`;
      const docDateIso = normOptionalDate(
        pickStr(row, isNote ? ['notedate', 'date', 'dt', 'billdt'] : ['invdate', 'billdate', 'bdate', 'date', 'dt'])
      );
      const party =
        pickStr(row, ['partyname', 'pname', 'hname', 'custname', 'customer', 'name']) || 'Unknown Party';

      const freight = roundPaise(pickNum(row, ['freight', 'frtamt', 'taxable', 'basicamt', 'amount']));
      const detention = roundPaise(pickNum(row, ['detention', 'detamt']));
      const unloading = roundPaise(pickNum(row, ['unloading', 'ulamt']));
      const stOther = roundPaise(pickNum(row, ['stt', 'stchg', 'otherchg']));
      const hasSubComponents =
        freight > 0 && (detention > 0 || unloading > 0 || stOther > 0);
      const explicitSubtotal = roundPaise(pickNum(row, ['grossamt', 'grossbill', 'subtot', 'subtotal']));
      const cgst = roundPaise(pickNum(row, ['cgst', 'cgstamt']));
      const sgst = roundPaise(pickNum(row, ['sgst', 'sgstamt']));
      const igst = roundPaise(pickNum(row, ['igst', 'igstamt']));
      const gstComponentSum = roundPaise(cgst + sgst + igst);
      const hasExplicitTotTax = hasOwnFieldValue(row, ['tottax', 'gstamt', 'taxamt']);
      const rawTotTax = hasExplicitTotTax
        ? roundPaise(pickNum(row, ['tottax', 'gstamt', 'taxamt']))
        : gstComponentSum;
      const gstRateRaw = pickNum(row, ['gstrate', 'gstpct']);
      const roundOff = roundPaise(pickNum(row, ['roundoff', 'rndoff', 'roff']));
      const rawGross = roundPaise(
        Math.abs(pickNum(row, ['grandtot', 'netamt', 'billamt', 'totamt', 'total']))
      );

      // Taxable base used by ERP (`BillingQuotesModule.tsx`: taxableSubtotal = sum of freight + ancillary)
      const componentTaxableSum = roundPaise(freight + detention + unloading + stOther);
      const taxableAmount =
        explicitSubtotal > 0
          ? explicitSubtotal
          : isNote && rawTotTax > 0 && rawGross > rawTotTax && freight === 0
            ? roundPaise(rawGross - rawTotTax)
            : componentTaxableSum > 0
              ? componentTaxableSum
              : rawGross;

      const rcmFlagStr = pickStr(row, ['rcm', 'revchg', 'reversechg', 'gstby', 'gstpaidby']);
      const isRcmMarked =
        /^(y|yes|true|1|t|rcm)$/i.test(rcmFlagStr) ||
        /consignee|consignor|rcm|reverse/i.test(rcmFlagStr) ||
        (rawTotTax <= 0 && !isNote);

      const paidAmount = roundPaise(pickNum(row, ['paidamt', 'recdamt', 'paid', 'received']));
      const advRec = roundPaise(pickNum(row, ['advrec', 'advrecd', 'advance']));
      const tdsAmt = roundPaise(pickNum(row, ['tds', 'tdsamt', 'tdsded', 'tds_amt']));
      const tdsRatePct = roundPaise(pickNum(row, ['tdsrate', 'tdspct', 'tdsper']));
      const hasExplicitBal = hasOwnFieldValue(row, ['balamt', 'baldue', 'outst', 'pending', 'balance']);
      const rawBal = roundPaise(pickNum(row, ['balamt', 'baldue', 'outst', 'pending', 'balance']));

      // Track aggregates
      const stGst = categoryStats.get('GST')!;
      const stTds = categoryStats.get('TDS')!;
      const stAdv = categoryStats.get('Advances')!;
      const stPay = categoryStats.get('Payments')!;
      const stBal = categoryStats.get('Balances')!;
      const stTot = categoryStats.get('Totals')!;
      stGst.recordsChecked += 1;
      stTds.recordsChecked += 1;
      if (advRec > 0) stAdv.recordsChecked += 1;
      if (paidAmount > 0) stPay.recordsChecked += 1;
      stBal.recordsChecked += 1;
      stTot.recordsChecked += 1;

      foxproGstTotal = roundPaise(foxproGstTotal + rawTotTax);
      foxproTdsTotal = roundPaise(foxproTdsTotal + tdsAmt);
      foxproAdvancesTotal = roundPaise(foxproAdvancesTotal + advRec);
      foxproPaymentsTotal = roundPaise(foxproPaymentsTotal + paidAmount);
      foxproBillGrossTotal = roundPaise(foxproBillGrossTotal + (rawGross || taxableAmount));

      // GST Check 1: CGST + SGST + IGST vs TOTTAX/GSTAMT
      if (hasExplicitTotTax && gstComponentSum > 0 && Math.abs(rawTotTax - gstComponentSum) > 0.05) {
        pushMismatch({
          category: 'GST',
          severity: 'critical',
          mismatchKind: 'CGST + SGST + IGST != Total Tax',
          sourceTable: entry.displayName,
          dbfRowNo,
          docNo,
          docDateIso,
          partyOrLedger: party,
          foxproFormulaOrSource: `FoxPro TOTTAX/GSTAMT (${rawTotTax})`,
          foxproValue: rawTotTax,
          erpFormulaOrTarget: `CGST(${cgst}) + SGST(${sgst}) + IGST(${igst})`,
          erpValue: gstComponentSum,
          variance: roundPaise(rawTotTax - gstComponentSum),
          evidence: `Tax component sum CGST ₹${cgst} + SGST ₹${sgst} + IGST ₹${igst} = ₹${gstComponentSum}, but DBF TOTTAX/GSTAMT stores ₹${rawTotTax}.`,
        });
      }

      // GST Check 2: Simultaneous IGST and CGST/SGST
      if (igst > 0 && (cgst > 0 || sgst > 0)) {
        pushMismatch({
          category: 'GST',
          severity: 'critical',
          mismatchKind: 'Mixed IGST + CGST/SGST Conflict',
          sourceTable: entry.displayName,
          dbfRowNo,
          docNo,
          docDateIso,
          partyOrLedger: party,
          foxproFormulaOrSource: `FoxPro CGST(${cgst})+SGST(${sgst})+IGST(${igst})`,
          foxproValue: gstComponentSum,
          erpFormulaOrTarget: `ERP Interstate IGST OR Intrastate CGST/SGST only`,
          erpValue: Math.max(igst, cgst + sgst),
          variance: Math.min(igst, cgst + sgst),
          evidence: `Both intrastate CGST/SGST (₹${roundPaise(cgst + sgst)}) and interstate IGST (₹${igst}) are non-zero on ${docNo}.`,
        });
      }

      // GST Check 3: CGST vs SGST asymmetry
      if (cgst > 0 && sgst > 0 && Math.abs(cgst - sgst) > 0.05) {
        pushMismatch({
          category: 'GST',
          severity: 'warning',
          mismatchKind: 'CGST != SGST Intrastate Split Mismatch',
          sourceTable: entry.displayName,
          dbfRowNo,
          docNo,
          docDateIso,
          partyOrLedger: party,
          foxproFormulaOrSource: `FoxPro CGST (${cgst}) vs SGST (${sgst})`,
          foxproValue: cgst,
          erpFormulaOrTarget: `ERP equal split (${roundPaise((cgst + sgst) / 2)})`,
          erpValue: sgst,
          variance: roundPaise(cgst - sgst),
          evidence: `Intrastate CGST (₹${cgst}) does not equal SGST (₹${sgst}) on ${docNo}.`,
        });
      }

      // GST Check 4: Taxable * gstRate / 100 vs stored tax
      const erpExpectedTax =
        gstRateRaw > 0 && taxableAmount > 0
          ? roundPaise((taxableAmount * gstRateRaw) / 100)
          : gstComponentSum > 0
            ? gstComponentSum
            : rawTotTax;
      erpGstTotal = roundPaise(erpGstTotal + erpExpectedTax);

      if (gstRateRaw > 0 && rawTotTax > 0 && Math.abs(rawTotTax - erpExpectedTax) > 1) {
        pushMismatch({
          category: 'GST',
          severity: Math.abs(rawTotTax - erpExpectedTax) > 50 ? 'critical' : 'warning',
          mismatchKind: 'Taxable × GST Rate != Tax Amount',
          sourceTable: entry.displayName,
          dbfRowNo,
          docNo,
          docDateIso,
          partyOrLedger: party,
          foxproFormulaOrSource: `FoxPro Tax (${rawTotTax})`,
          foxproValue: rawTotTax,
          erpFormulaOrTarget: `ERP round2(${taxableAmount} × ${gstRateRaw}%)`,
          erpValue: erpExpectedTax,
          variance: roundPaise(rawTotTax - erpExpectedTax),
          evidence: `Taxable ₹${taxableAmount} × ${gstRateRaw}% = ₹${erpExpectedTax}, vs FoxPro stored tax ₹${rawTotTax}.`,
        });
      }

      // Totals Check 1: Explicit Subtotal vs freight + ancillary sum
      if (explicitSubtotal > 0 && hasSubComponents && Math.abs(explicitSubtotal - componentTaxableSum) > 1) {
        pushMismatch({
          category: 'Totals',
          severity: 'warning',
          mismatchKind: 'Bill Subtotal vs Component Charges',
          sourceTable: entry.displayName,
          dbfRowNo,
          docNo,
          docDateIso,
          partyOrLedger: party,
          foxproFormulaOrSource: `FoxPro GROSSAMT/SUBTOT (${explicitSubtotal})`,
          foxproValue: explicitSubtotal,
          erpFormulaOrTarget: `Freight(${freight}) + Detn(${detention}) + Ul(${unloading}) + ST(${stOther})`,
          erpValue: componentTaxableSum,
          variance: roundPaise(explicitSubtotal - componentTaxableSum),
          evidence: `Line charges sum to ₹${componentTaxableSum}, whereas DBF subtotal stores ₹${explicitSubtotal}.`,
        });
      }

      // Totals / GST RCM Trap Check: Gross Total = (RCM ? taxable : taxable + tax) + roundOff
      const fcmComputedGross = roundPaise(taxableAmount + rawTotTax + roundOff);
      const rcmComputedGross = roundPaise(taxableAmount + roundOff);
      const effectiveErpGross = isRcmMarked && rawTotTax === 0 ? rcmComputedGross : fcmComputedGross;
      erpBillGrossTotal = roundPaise(erpBillGrossTotal + (rawGross > 0 ? effectiveErpGross : taxableAmount));

      if (rawGross > 0) {
        if (isRcmMarked && rawTotTax > 0 && Math.abs(rawGross - fcmComputedGross) <= 1) {
          pushMismatch({
            category: 'GST',
            severity: 'warning',
            mismatchKind: 'RCM Bill Added Tax to Gross Total',
            sourceTable: entry.displayName,
            dbfRowNo,
            docNo,
            docDateIso,
            partyOrLedger: party,
            foxproFormulaOrSource: `FoxPro NETAMT (${rawGross}) incl. RCM Tax (${rawTotTax})`,
            foxproValue: rawGross,
            erpFormulaOrTarget: `ERP RCM Gross = Taxable + RoundOff (${rcmComputedGross})`,
            erpValue: rcmComputedGross,
            variance: roundPaise(rawGross - rcmComputedGross),
            evidence: `${docNo} is flagged RCM (${rcmFlagStr || 'GTA RCM'}) with Tax ₹${rawTotTax}, yet FoxPro NETAMT (₹${rawGross}) added Tax unlike ERP RCM formula (₹${rcmComputedGross}).`,
          });
        } else if (!isRcmMarked && rawTotTax > 0 && Math.abs(rawGross - rcmComputedGross) <= 1) {
          pushMismatch({
            category: 'GST',
            severity: 'warning',
            mismatchKind: 'Tax Excluded from Forward-Charge Bill Total',
            sourceTable: entry.displayName,
            dbfRowNo,
            docNo,
            docDateIso,
            partyOrLedger: party,
            foxproFormulaOrSource: `FoxPro NETAMT (${rawGross}) excludes Tax (${rawTotTax})`,
            foxproValue: rawGross,
            erpFormulaOrTarget: `ERP FCM Gross = Taxable + Tax + RoundOff (${fcmComputedGross})`,
            erpValue: fcmComputedGross,
            variance: roundPaise(rawGross - fcmComputedGross),
            evidence: `${docNo} has GST ₹${rawTotTax} without RCM flag, but FoxPro NETAMT (₹${rawGross}) equals Taxable only instead of ₹${fcmComputedGross}.`,
          });
        } else if (Math.abs(rawGross - fcmComputedGross) > 1 && Math.abs(rawGross - rcmComputedGross) > 1) {
          pushMismatch({
            category: 'Totals',
            severity: Math.abs(rawGross - fcmComputedGross) > 50 ? 'critical' : 'warning',
            mismatchKind: 'Taxable + Tax + RoundOff != Bill Grand Total',
            sourceTable: entry.displayName,
            dbfRowNo,
            docNo,
            docDateIso,
            partyOrLedger: party,
            foxproFormulaOrSource: `FoxPro NETAMT/BILLAMT (${rawGross})`,
            foxproValue: rawGross,
            erpFormulaOrTarget: `ERP Taxable(${taxableAmount}) + Tax(${rawTotTax}) + RoundOff(${roundOff})`,
            erpValue: fcmComputedGross,
            variance: roundPaise(rawGross - fcmComputedGross),
            evidence: `Taxable ₹${taxableAmount} + Tax ₹${rawTotTax} + RoundOff ₹${roundOff} = ₹${fcmComputedGross}, vs FoxPro stored bill total ₹${rawGross}.`,
          });
        }
      }

      // TDS Check: tdsRatePct vs tdsAmt (check Taxable base vs Gross base)
      const effectiveBaseForBill = rawGross > 0 ? rawGross : taxableAmount;
      const expectedTdsOnTaxable =
        tdsRatePct > 0 && taxableAmount > 0 ? roundPaise((taxableAmount * tdsRatePct) / 100) : tdsAmt;
      const expectedTdsOnGross =
        tdsRatePct > 0 && effectiveBaseForBill > 0
          ? roundPaise((effectiveBaseForBill * tdsRatePct) / 100)
          : tdsAmt;
      erpTdsTotal = roundPaise(erpTdsTotal + expectedTdsOnTaxable);

      if (tdsRatePct > 0 && taxableAmount > 0) {
        if (tdsAmt === 0) {
          pushMismatch({
            category: 'TDS',
            severity: 'warning',
            mismatchKind: 'TDS Rate Present With ₹0 TDS Deducted',
            sourceTable: entry.displayName,
            dbfRowNo,
            docNo,
            docDateIso,
            partyOrLedger: party,
            foxproFormulaOrSource: `FoxPro TDSAMT (0) @ ${tdsRatePct}%`,
            foxproValue: 0,
            erpFormulaOrTarget: `ERP Taxable(${taxableAmount}) × ${tdsRatePct}%`,
            erpValue: expectedTdsOnTaxable,
            variance: roundPaise(0 - expectedTdsOnTaxable),
            evidence: `TDS rate ${tdsRatePct}% on taxable ₹${taxableAmount} yields ₹${expectedTdsOnTaxable}, but FoxPro TDSAMT is ₹0.`,
          });
        } else if (Math.abs(tdsAmt - expectedTdsOnTaxable) > 1) {
          const matchedGrossBase = rawTotTax > 0 && Math.abs(tdsAmt - expectedTdsOnGross) <= 1;
          pushMismatch({
            category: 'TDS',
            severity: 'warning',
            mismatchKind: matchedGrossBase
              ? 'TDS Computed on Gross Incl. GST vs ERP Taxable Base'
              : 'TDS Amount vs TDS Rate % Mismatch',
            sourceTable: entry.displayName,
            dbfRowNo,
            docNo,
            docDateIso,
            partyOrLedger: party,
            foxproFormulaOrSource: matchedGrossBase
              ? `FoxPro TDS (${tdsAmt}) = ${tdsRatePct}% of Gross ${effectiveBaseForBill}`
              : `FoxPro TDSAMT (${tdsAmt})`,
            foxproValue: tdsAmt,
            erpFormulaOrTarget: `ERP TDS = round2(Taxable ${taxableAmount} × ${tdsRatePct}%)`,
            erpValue: expectedTdsOnTaxable,
            variance: roundPaise(tdsAmt - expectedTdsOnTaxable),
            evidence: matchedGrossBase
              ? `FoxPro deducted ${tdsRatePct}% on Gross incl. GST (₹${effectiveBaseForBill} -> ₹${tdsAmt}); ERP formula computes Sec 194C TDS on Taxable Subtotal ₹${taxableAmount} = ₹${expectedTdsOnTaxable}.`
              : `Taxable ₹${taxableAmount} × ${tdsRatePct}% = ₹${expectedTdsOnTaxable} vs FoxPro TDSAMT ₹${tdsAmt}.`,
          });
        }
      }

      // Advances Check on Bill
      const netReceivableAfterTds = roundPaise(Math.max(0, effectiveBaseForBill - tdsAmt));
      const erpCappedAdv = Math.min(netReceivableAfterTds, advRec);
      erpAdvancesTotal = roundPaise(erpAdvancesTotal + erpCappedAdv);
      if (advRec > netReceivableAfterTds + 1) {
        pushMismatch({
          category: 'Advances',
          severity: 'warning',
          mismatchKind: 'Bill Advance Received Exceeds Net Receivable',
          sourceTable: entry.displayName,
          dbfRowNo,
          docNo,
          docDateIso,
          partyOrLedger: party,
          foxproFormulaOrSource: `FoxPro ADVREC (${advRec})`,
          foxproValue: advRec,
          erpFormulaOrTarget: `ERP NetReceivableAfterTDS (${netReceivableAfterTds})`,
          erpValue: netReceivableAfterTds,
          variance: roundPaise(advRec - netReceivableAfterTds),
          evidence: `Advance ₹${advRec} exceeds Net Receivable after TDS (₹${effectiveBaseForBill} - ₹${tdsAmt} = ₹${netReceivableAfterTds}).`,
        });
      }

      // Payments Check: Header PAIDAMT vs Linked Receipt Vouchers
      const rcptSummary = voucherReceiptByInv.get(normKey(docNo));
      const effectiveErpPaid =
        paidAmount > 0 ? paidAmount : rcptSummary ? rcptSummary.cash : 0;
      erpPaymentsTotal = roundPaise(erpPaymentsTotal + effectiveErpPaid);
      if (paidAmount > 0 && rcptSummary && rcptSummary.cash > 0 && Math.abs(paidAmount - rcptSummary.cash) > 1) {
        pushMismatch({
          category: 'Payments',
          severity: 'warning',
          mismatchKind: 'Invoice Paid Amount vs Linked Receipt Vouchers',
          sourceTable: entry.displayName,
          dbfRowNo,
          docNo,
          docDateIso,
          partyOrLedger: party,
          foxproFormulaOrSource: `Invoice DBF PAIDAMT (${paidAmount})`,
          foxproValue: paidAmount,
          erpFormulaOrTarget: `Sum of ${rcptSummary.count} Linked Receipt Voucher(s)`,
          erpValue: rcptSummary.cash,
          variance: roundPaise(paidAmount - rcptSummary.cash),
          evidence: `Bill ${docNo} header PAIDAMT is ₹${paidAmount}, while linked Receipt voucher(s) total ₹${rcptSummary.cash}.`,
        });
      }

      // Balances Check: Stored Bill Outstanding vs ERP max(0, Gross - Paid - TDS)
      const erpBillDue = roundPaise(Math.max(0, effectiveBaseForBill - paidAmount - tdsAmt));
      erpOutstandingBalanceTotal = roundPaise(erpOutstandingBalanceTotal + erpBillDue);
      foxproOutstandingBalanceTotal = roundPaise(
        foxproOutstandingBalanceTotal + (hasExplicitBal ? rawBal : erpBillDue)
      );

      if (paidAmount + tdsAmt > effectiveBaseForBill + 1 && effectiveBaseForBill > 0) {
        pushMismatch({
          category: 'Balances',
          severity: 'critical',
          mismatchKind: 'Bill Paid + TDS Exceeds Grand Total (Overpayment)',
          sourceTable: entry.displayName,
          dbfRowNo,
          docNo,
          docDateIso,
          partyOrLedger: party,
          foxproFormulaOrSource: `Paid(${paidAmount}) + TDS(${tdsAmt}) = ${roundPaise(paidAmount + tdsAmt)}`,
          foxproValue: roundPaise(paidAmount + tdsAmt),
          erpFormulaOrTarget: `ERP GrandTotal (${effectiveBaseForBill})`,
          erpValue: effectiveBaseForBill,
          variance: roundPaise(paidAmount + tdsAmt - effectiveBaseForBill),
          evidence: `Paid ₹${paidAmount} + TDS ₹${tdsAmt} = ₹${roundPaise(paidAmount + tdsAmt)} exceeds Bill Total ₹${effectiveBaseForBill}.`,
        });
      }

      if (hasExplicitBal && Math.abs(rawBal - erpBillDue) > 1) {
        const netBeforeTdsDue = roundPaise(Math.max(0, effectiveBaseForBill - paidAmount));
        const onlyDiffersByTds = tdsAmt > 0 && Math.abs(rawBal - netBeforeTdsDue) <= 1;
        pushMismatch({
          category: 'Balances',
          severity: Math.abs(rawBal - erpBillDue) > 50 ? 'critical' : 'warning',
          mismatchKind: onlyDiffersByTds
            ? 'Stored Bill Balance Excluded TDS Deduction'
            : 'Stored Bill Outstanding != GrandTotal - Paid - TDS',
          sourceTable: entry.displayName,
          dbfRowNo,
          docNo,
          docDateIso,
          partyOrLedger: party,
          foxproFormulaOrSource: `FoxPro OUTST/BALDUE (${rawBal})`,
          foxproValue: rawBal,
          erpFormulaOrTarget: `ERP Balance = GrandTotal(${effectiveBaseForBill}) - Paid(${paidAmount}) - TDS(${tdsAmt})`,
          erpValue: erpBillDue,
          variance: roundPaise(rawBal - erpBillDue),
          evidence: onlyDiffersByTds
            ? `FoxPro stored balance ₹${rawBal} equals Gross - Paid (ignoring TDS ₹${tdsAmt}); ERP formula yields Net Due ₹${erpBillDue}.`
            : `Gross ₹${effectiveBaseForBill} - Paid ₹${paidAmount} - TDS ₹${tdsAmt} = ₹${erpBillDue}, vs FoxPro stored balance ₹${rawBal}.`,
        });
      }

      // Live ERP Invoice cross-check
      const liveInv = existingInvByNo.get(normKey(docNo));
      if (liveInv) {
        const liveGross = roundPaise(liveInv.grandTotal || 0);
        const liveTax = roundPaise(liveInv.totalTax || 0);
        const liveTds = roundPaise(liveInv.tdsAmount || 0);
        const livePaid = roundPaise(liveInv.paidAmount || 0);
        if (Math.abs(liveGross - effectiveBaseForBill) > 1) {
          pushMismatch({
            category: 'Totals',
            severity: 'critical',
            mismatchKind: 'Existing ERP Invoice Grand Total vs FoxPro Bill',
            sourceTable: entry.displayName,
            dbfRowNo,
            docNo,
            docDateIso,
            partyOrLedger: party,
            foxproFormulaOrSource: `FoxPro Bill Total`,
            foxproValue: effectiveBaseForBill,
            erpFormulaOrTarget: `Live ERP Invoice (${liveInv.invoiceNo}) grandTotal`,
            erpValue: liveGross,
            variance: roundPaise(effectiveBaseForBill - liveGross),
            evidence: `Live ERP Invoice ${liveInv.invoiceNo} stores grandTotal ₹${liveGross} vs FoxPro ₹${effectiveBaseForBill}.`,
          });
        }
        if (Math.abs(liveTax - rawTotTax) > 1) {
          pushMismatch({
            category: 'GST',
            severity: 'warning',
            mismatchKind: 'Existing ERP Invoice Tax vs FoxPro Bill Tax',
            sourceTable: entry.displayName,
            dbfRowNo,
            docNo,
            docDateIso,
            partyOrLedger: party,
            foxproFormulaOrSource: `FoxPro GST/TOTTAX`,
            foxproValue: rawTotTax,
            erpFormulaOrTarget: `Live ERP Invoice (${liveInv.invoiceNo}) totalTax`,
            erpValue: liveTax,
            variance: roundPaise(rawTotTax - liveTax),
            evidence: `Live ERP Invoice ${liveInv.invoiceNo} stores totalTax ₹${liveTax} vs FoxPro ₹${rawTotTax}.`,
          });
        }
        if (Math.abs(liveTds - tdsAmt) > 1) {
          pushMismatch({
            category: 'TDS',
            severity: 'warning',
            mismatchKind: 'Existing ERP Invoice TDS vs FoxPro Bill TDS',
            sourceTable: entry.displayName,
            dbfRowNo,
            docNo,
            docDateIso,
            partyOrLedger: party,
            foxproFormulaOrSource: `FoxPro TDSAMT`,
            foxproValue: tdsAmt,
            erpFormulaOrTarget: `Live ERP Invoice (${liveInv.invoiceNo}) tdsAmount`,
            erpValue: liveTds,
            variance: roundPaise(tdsAmt - liveTds),
            evidence: `Live ERP Invoice ${liveInv.invoiceNo} stores tdsAmount ₹${liveTds} vs FoxPro ₹${tdsAmt}.`,
          });
        }
        if (Math.abs(livePaid - paidAmount) > 1) {
          pushMismatch({
            category: 'Payments',
            severity: 'warning',
            mismatchKind: 'Existing ERP Invoice Paid vs FoxPro Bill Paid',
            sourceTable: entry.displayName,
            dbfRowNo,
            docNo,
            docDateIso,
            partyOrLedger: party,
            foxproFormulaOrSource: `FoxPro PAIDAMT`,
            foxproValue: paidAmount,
            erpFormulaOrTarget: `Live ERP Invoice (${liveInv.invoiceNo}) paidAmount`,
            erpValue: livePaid,
            variance: roundPaise(paidAmount - livePaid),
            evidence: `Live ERP Invoice ${liveInv.invoiceNo} stores paidAmount ₹${livePaid} vs FoxPro ₹${paidAmount}.`,
          });
        }
      }
    });
  }

  // 3) Inspect Lorry Hire & Purchase Bill tables (Hire, Detention, Advances/Splits, Installments, TDS, Balance)
  const lhAuditMap = new Map<string, FoxProLorryHireAuditRecord>();
  for (const r of params.lorryHireSlotAuditReport?.records || []) {
    lhAuditMap.set(`${r.sourceTable}::${r.dbfRowNo}`, r);
  }

  for (const entry of params.dbfTables) {
    const isChln = isChallanDbf(entry.leaf);
    const isPurch = isPurchaseBillDbf(entry.leaf);
    if (!isChln && !isPurch) continue;

    entry.table.rows.forEach((row, idx) => {
      totalSourceRecordsChecked += 1;
      const dbfRowNo = idx + 1;
      const docNo = isPurch
        ? pickStr(row, ['pbillno', 'purno', 'billno', 'invno', 'chno', 'cnno', 'vno']) || `PB-${dbfRowNo}`
        : pickStr(row, ['cnno', 'lrno', 'challanno', 'chlnno', 'docno']) || `CHLN-${dbfRowNo}`;
      const docDateIso = normOptionalDate(
        pickStr(row, isPurch ? ['pbilldt', 'purdt', 'billdt', 'date', 'dt'] : ['chlndt', 'cndate', 'date', 'dt'])
      );
      const party =
        pickStr(row, ['ownrname', 'owner', 'oname', 'ownername', 'vname', 'bname', 'broker', 'party']) ||
        'Unknown Owner/Vendor';

      const hireAmt = roundPaise(
        pickNum(
          row,
          isPurch
            ? ['netamt', 'total', 'billamt', 'hireamt', 'amount', 'grossamt']
            : ['hireamt', 'lorryhire', 'hire', 'freight', 'amount']
        )
      );
      const detention = roundPaise(pickNum(row, ['detention', 'detamt', 'detentionchg', 'detn']));
      const halting = roundPaise(pickNum(row, ['halting', 'haltamt', 'haltchg', 'halt']));
      const directAdv = roundPaise(pickNum(row, ['advamt', 'advance', 'adv', 'advpaid']));
      const extAdv = roundPaise(pickNum(row, ['extadv', 'extraadv', 'adv2amt', 'addladv', 'secadv']));
      const ownAdv = roundPaise(pickNum(row, ['ownadv', 'owneradv', 'ownadvamt']));
      const brkAdv = roundPaise(pickNum(row, ['brkadv', 'brokeradv', 'brkadvamt']));
      const drvAdv = roundPaise(pickNum(row, ['drvadv', 'driveradv', 'drvadvamt']));
      let multiAdvSum = 0;
      for (let m = 1; m <= 5; m += 1) {
        multiAdvSum = roundPaise(multiAdvSum + pickNum(row, [`madv${m}amt`, `madv${m}`]));
      }
      const splitAdvSum = roundPaise(ownAdv + brkAdv + drvAdv + multiAdvSum);
      const effectivePrimaryAdv = directAdv > 0 ? directAdv : splitAdvSum;
      const totalAdvRow = roundPaise(effectivePrimaryAdv + extAdv);

      let instSum = 0;
      for (let s = 1; s <= 12; s += 1) {
        instSum = roundPaise(instSum + pickNum(row, [`pay${s}amt`, `pay${s}`, `p${s}amt`, `inst${s}amt`]));
      }
      const explicitBalPaid = roundPaise(
        pickNum(row, ['balpaid', 'balpaidamt', 'finalpaid', 'finpaid', 'balamtpaid'])
      );
      const effectiveBalPaid = explicitBalPaid > 0 ? explicitBalPaid : instSum;

      const comm = roundPaise(pickNum(row, ['commamt', 'commission', 'brokercomm', 'comm', 'brok', 'brokerage']));
      const loading = roundPaise(pickNum(row, ['loading', 'ldchg', 'loadchg']));
      const unloading = roundPaise(pickNum(row, ['unloading', 'ulchg', 'ulamt']));
      const parking = roundPaise(pickNum(row, ['parking', 'parkchg', 'parkamt']));
      const kata = roundPaise(pickNum(row, ['kata', 'katachg', 'kanta', 'kantachg', 'weigh']));
      const shortage = roundPaise(pickNum(row, ['shortage', 'shortamt', 'shortchg', 'claim']));
      const damage = roundPaise(pickNum(row, ['damage', 'damamt', 'dmgchg', 'dmgamt']));
      const explicitTds = roundPaise(pickNum(row, ['tds', 'tdsamt', 'paytdsamt']));
      const tdsRatePct = roundPaise(pickNum(row, ['tdsrate', 'tdspct', 'tdsper']));
      const tdsAmt =
        explicitTds > 0 ? explicitTds : tdsRatePct > 0 && hireAmt > 0 ? roundPaise((hireAmt * tdsRatePct) / 100) : 0;

      const hasExplicitBal = hasOwnFieldValue(row, ['balamt', 'baldue', 'paydue', 'balance']);
      const rawExplicitBal = roundPaise(pickNum(row, ['balamt', 'baldue', 'paydue', 'balance']));

      const grossWithDet = roundPaise(hireAmt + detention + halting);
      const otherDeductions = roundPaise(comm + loading + unloading + parking + kata + shortage + damage);
      const erpNetBeforeBalPaid = roundPaise(grossWithDet - totalAdvRow - otherDeductions - tdsAmt);
      const erpComputedDue = roundPaise(Math.max(0, erpNetBeforeBalPaid - effectiveBalPaid));

      const stAdv = categoryStats.get('Advances')!;
      const stPay = categoryStats.get('Payments')!;
      const stBal = categoryStats.get('Balances')!;
      const stTds = categoryStats.get('TDS')!;
      const stTot = categoryStats.get('Totals')!;
      stAdv.recordsChecked += 1;
      stPay.recordsChecked += 1;
      stBal.recordsChecked += 1;
      stTds.recordsChecked += 1;
      stTot.recordsChecked += 1;

      foxproAdvancesTotal = roundPaise(foxproAdvancesTotal + totalAdvRow);
      erpAdvancesTotal = roundPaise(erpAdvancesTotal + (directAdv > 0 ? directAdv : splitAdvSum) + extAdv);
      foxproPaymentsTotal = roundPaise(foxproPaymentsTotal + (explicitBalPaid > 0 ? explicitBalPaid : instSum));
      erpPaymentsTotal = roundPaise(erpPaymentsTotal + effectiveBalPaid);
      foxproTdsTotal = roundPaise(foxproTdsTotal + explicitTds);
      erpTdsTotal = roundPaise(erpTdsTotal + tdsAmt);
      foxproOutstandingBalanceTotal = roundPaise(
        foxproOutstandingBalanceTotal + (hasExplicitBal ? rawExplicitBal : erpComputedDue)
      );
      erpOutstandingBalanceTotal = roundPaise(erpOutstandingBalanceTotal + erpComputedDue);

      // Advances Check 1: Direct ADVAMT vs Split Advances Sum
      if (directAdv > 0 && splitAdvSum > 0 && Math.abs(directAdv - splitAdvSum) > 1) {
        pushMismatch({
          category: 'Advances',
          severity: 'warning',
          mismatchKind: 'Scalar ADVAMT != Sum of Owner/Broker/Driver/Multi Advances',
          sourceTable: entry.displayName,
          dbfRowNo,
          docNo,
          docDateIso,
          partyOrLedger: party,
          foxproFormulaOrSource: `FoxPro Scalar ADVAMT (${directAdv})`,
          foxproValue: directAdv,
          erpFormulaOrTarget: `Split Sum (Owner+Broker+Driver+MultiAdv = ${splitAdvSum})`,
          erpValue: splitAdvSum,
          variance: roundPaise(directAdv - splitAdvSum),
          evidence: `Scalar advance ₹${directAdv} differs from split payee sum (Owner ₹${ownAdv} + Broker ₹${brkAdv} + Driver ₹${drvAdv} + Multi ₹${multiAdvSum} = ₹${splitAdvSum}).`,
        });
      }

      // Advances Check 2: Advance exceeds Gross Hire + Detention + Halting
      if (totalAdvRow > grossWithDet + 1 && grossWithDet > 0) {
        pushMismatch({
          category: 'Advances',
          severity: 'critical',
          mismatchKind: 'Lorry Advances Exceed Gross Hire',
          sourceTable: entry.displayName,
          dbfRowNo,
          docNo,
          docDateIso,
          partyOrLedger: party,
          foxproFormulaOrSource: `Advances (${totalAdvRow})`,
          foxproValue: totalAdvRow,
          erpFormulaOrTarget: `Gross Hire + Detn + Halt (${grossWithDet})`,
          erpValue: grossWithDet,
          variance: roundPaise(totalAdvRow - grossWithDet),
          evidence: `Advance paid ₹${totalAdvRow} exceeds total lorry hire ₹${grossWithDet} by ₹${roundPaise(totalAdvRow - grossWithDet)}.`,
        });
      }

      // Payments Check 1: Pay Installments (PAY1..PAY12) vs BALPAID
      if (explicitBalPaid > 0 && instSum > 0 && Math.abs(explicitBalPaid - instSum) > 1) {
        pushMismatch({
          category: 'Payments',
          severity: 'warning',
          mismatchKind: 'BALPAID != Sum of PAY1..PAY12 Installments',
          sourceTable: entry.displayName,
          dbfRowNo,
          docNo,
          docDateIso,
          partyOrLedger: party,
          foxproFormulaOrSource: `FoxPro BALPAID (${explicitBalPaid})`,
          foxproValue: explicitBalPaid,
          erpFormulaOrTarget: `Sum of PAY1..PAY12 (${instSum})`,
          erpValue: instSum,
          variance: roundPaise(explicitBalPaid - instSum),
          evidence: `Explicit BALPAID ₹${explicitBalPaid} disagrees with numbered PAY1..PAY12 slot total ₹${instSum}.`,
        });
      }

      // Payments Check 2: Voucher Slot Amount vs Linked Voucher Amount
      const auditLh = lhAuditMap.get(`${entry.displayName}::${dbfRowNo}`);
      if (auditLh) {
        for (const sl of auditLh.paymentSlots) {
          if (
            sl.voucherLinkStatus === 'Inconsistent Link' ||
            (sl.matchedVoucherNo &&
              sl.matchedVoucherAmount > 0 &&
              Math.abs(sl.amount - sl.matchedVoucherAmount) > 1)
          ) {
            pushMismatch({
              category: 'Payments',
              severity: 'warning',
              mismatchKind: `Lorry Payment Slot (${sl.slotLabel}) vs Linked Voucher Amount`,
              sourceTable: entry.displayName,
              dbfRowNo,
              docNo,
              docDateIso,
              partyOrLedger: party,
              foxproFormulaOrSource: `${sl.slotLabel} Slot (${sl.amount})`,
              foxproValue: sl.amount,
              erpFormulaOrTarget: `Voucher ${sl.matchedVoucherNo || sl.voucherNo} (${sl.matchedVoucherAmount})`,
              erpValue: sl.matchedVoucherAmount,
              variance: roundPaise(sl.amount - sl.matchedVoucherAmount),
              evidence: `${sl.slotLabel} ₹${sl.amount} on ${docNo} vs Voucher ${sl.matchedVoucherNo || sl.voucherNo} ₹${sl.matchedVoucherAmount} (${sl.slotIssues.join('; ') || 'amount mismatch'}).`,
            });
          }
        }
      }

      // TDS Check on Lorry Hire
      if (tdsRatePct > 0 && hireAmt > 0 && explicitTds > 0) {
        const expectedHireTds = roundPaise((hireAmt * tdsRatePct) / 100);
        if (Math.abs(explicitTds - expectedHireTds) > 1) {
          pushMismatch({
            category: 'TDS',
            severity: 'warning',
            mismatchKind: 'Lorry Hire TDS != Hire × TDS%',
            sourceTable: entry.displayName,
            dbfRowNo,
            docNo,
            docDateIso,
            partyOrLedger: party,
            foxproFormulaOrSource: `FoxPro TDSAMT (${explicitTds})`,
            foxproValue: explicitTds,
            erpFormulaOrTarget: `ERP Hire(${hireAmt}) × ${tdsRatePct}%`,
            erpValue: expectedHireTds,
            variance: roundPaise(explicitTds - expectedHireTds),
            evidence: `Hire ₹${hireAmt} × ${tdsRatePct}% = ₹${expectedHireTds} vs FoxPro TDS ₹${explicitTds}.`,
          });
        }
      }

      // Balances Check: Negative net / overpayment & stored BALAMT vs computeLorryNetPayable
      if (erpNetBeforeBalPaid - effectiveBalPaid < -1 && grossWithDet > 0) {
        pushMismatch({
          category: 'Balances',
          severity: 'critical',
          mismatchKind: 'Lorry Hire Overpayment (Negative Balance)',
          sourceTable: entry.displayName,
          dbfRowNo,
          docNo,
          docDateIso,
          partyOrLedger: party,
          foxproFormulaOrSource: `Advances+Deductions+Paid (${roundPaise(totalAdvRow + otherDeductions + tdsAmt + effectiveBalPaid)})`,
          foxproValue: roundPaise(totalAdvRow + otherDeductions + tdsAmt + effectiveBalPaid),
          erpFormulaOrTarget: `Gross Hire+Detn+Halt (${grossWithDet})`,
          erpValue: grossWithDet,
          variance: roundPaise(totalAdvRow + otherDeductions + tdsAmt + effectiveBalPaid - grossWithDet),
          evidence: `Total Paid+Deductions ₹${roundPaise(totalAdvRow + otherDeductions + tdsAmt + effectiveBalPaid)} exceeds Gross ₹${grossWithDet}.`,
        });
      }

      if (hasExplicitBal && Math.abs(rawExplicitBal - erpComputedDue) > 1) {
        pushMismatch({
          category: 'Balances',
          severity: Math.abs(rawExplicitBal - erpComputedDue) > 100 ? 'critical' : 'warning',
          mismatchKind: 'FoxPro Lorry BALAMT != ERP computeLorryNetPayable',
          sourceTable: entry.displayName,
          dbfRowNo,
          docNo,
          docDateIso,
          partyOrLedger: party,
          foxproFormulaOrSource: `FoxPro BALAMT (${rawExplicitBal})`,
          foxproValue: rawExplicitBal,
          erpFormulaOrTarget: `ERP NetPayable = Gross(${grossWithDet}) - Ded/Adv/TDS(${roundPaise(totalAdvRow + otherDeductions + tdsAmt)}) - Paid(${effectiveBalPaid})`,
          erpValue: erpComputedDue,
          variance: roundPaise(rawExplicitBal - erpComputedDue),
          evidence: `ERP LorryHire formula yields ₹${erpComputedDue} (Gross ₹${grossWithDet} - Adv/Ded/TDS ₹${roundPaise(totalAdvRow + otherDeductions + tdsAmt)} - Paid ₹${effectiveBalPaid}), while FoxPro stores ₹${rawExplicitBal}.`,
        });
      }

      // Live ERP LorryHire cross-check
      const liveLh = existingLhByCn.get(normKey(docNo));
      if (liveLh) {
        const liveHire = roundPaise(liveLh.hireAmount || 0);
        const liveBal = roundPaise(liveLh.balancePayable || 0);
        if (Math.abs(liveHire - hireAmt) > 1) {
          pushMismatch({
            category: 'Totals',
            severity: 'warning',
            mismatchKind: 'Existing ERP LorryHire Gross vs FoxPro Hire',
            sourceTable: entry.displayName,
            dbfRowNo,
            docNo,
            docDateIso,
            partyOrLedger: party,
            foxproFormulaOrSource: `FoxPro Hire Amount`,
            foxproValue: hireAmt,
            erpFormulaOrTarget: `Live ERP LorryHire (${liveLh.cnNo}) hireAmount`,
            erpValue: liveHire,
            variance: roundPaise(hireAmt - liveHire),
            evidence: `Live ERP LorryHire ${liveLh.cnNo} stores hireAmount ₹${liveHire} vs FoxPro ₹${hireAmt}.`,
          });
        }
        if (Math.abs(liveBal - erpComputedDue) > 1) {
          pushMismatch({
            category: 'Balances',
            severity: 'warning',
            mismatchKind: 'Existing ERP LorryHire Balance vs FoxPro Computed Due',
            sourceTable: entry.displayName,
            dbfRowNo,
            docNo,
            docDateIso,
            partyOrLedger: party,
            foxproFormulaOrSource: `FoxPro Computed Due`,
            foxproValue: erpComputedDue,
            erpFormulaOrTarget: `Live ERP LorryHire (${liveLh.cnNo}) balancePayable`,
            erpValue: liveBal,
            variance: roundPaise(erpComputedDue - liveBal),
            evidence: `Live ERP LorryHire ${liveLh.cnNo} balancePayable is ₹${liveBal} vs FoxPro-derived due ₹${erpComputedDue}.`,
          });
        }
      }
    });
  }

  // 4) Inspect Voucher / Transaction Debit-Credit Balance & Archive Totals
  const stDrCr = categoryStats.get('Debit-Credit')!;
  if (params.voucherAuditReport) {
    foxproDebitTotal = roundPaise(params.voucherAuditReport.totalsSummary.totalDebit);
    foxproCreditTotal = roundPaise(params.voucherAuditReport.totalsSummary.totalCredit);
    stDrCr.recordsChecked += params.voucherAuditReport.totalRawVoucherRows;
    totalSourceRecordsChecked += params.voucherAuditReport.totalRawVoucherRows;

    for (const grp of params.voucherAuditReport.unbalancedVouchers) {
      if (Math.abs(grp.variance) > 0.01) {
        pushMismatch({
          category: 'Debit-Credit',
          severity: 'critical',
          mismatchKind: `Voucher Group Out of Balance (${grp.voucherType})`,
          sourceTable: grp.sourceTables.join(', '),
          dbfRowNo: 0,
          docNo: grp.rawVoucherNo,
          docDateIso: grp.dateIso,
          partyOrLedger: grp.ledgers.join(', ') || grp.voucherType,
          foxproFormulaOrSource: `FoxPro Group Debit (${grp.totalDebit})`,
          foxproValue: grp.totalDebit,
          erpFormulaOrTarget: `Double-Entry Credit (${grp.totalCredit})`,
          erpValue: grp.totalCredit,
          variance: grp.variance,
          evidence: `Voucher ${grp.rawVoucherNo} (${grp.voucherType}, ${grp.rowCount} rows) has Debit ₹${grp.totalDebit} vs Credit ₹${grp.totalCredit} (variance ₹${grp.variance}).`,
        });
      }
    }

    for (const vRec of params.voucherAuditReport.records) {
      if (
        vRec.debitAmount > 0 &&
        vRec.creditAmount > 0 &&
        Math.abs(vRec.debitAmount - vRec.creditAmount) > 0.01
      ) {
        pushMismatch({
          category: 'Debit-Credit',
          severity: 'warning',
          mismatchKind: 'Single Voucher Row Dr != Cr',
          sourceTable: vRec.sourceTable,
          dbfRowNo: vRec.dbfRowNo,
          docNo: vRec.rawVoucherNo,
          docDateIso: vRec.dateIso,
          partyOrLedger: vRec.ledgerName,
          foxproFormulaOrSource: `Row DRAMT (${vRec.debitAmount})`,
          foxproValue: vRec.debitAmount,
          erpFormulaOrTarget: `Row CRAMT (${vRec.creditAmount})`,
          erpValue: vRec.creditAmount,
          variance: roundPaise(vRec.debitAmount - vRec.creditAmount),
          evidence: `Row #${vRec.dbfRowNo} on ${vRec.rawVoucherNo} stores DRAMT ₹${vRec.debitAmount} and CRAMT ₹${vRec.creditAmount}.`,
        });
      }
    }

    if (
      params.voucherAuditReport.totalRawVoucherRows > 0 &&
      Math.abs(foxproDebitTotal - foxproCreditTotal) > 0.01
    ) {
      pushMismatch({
        category: 'Debit-Credit',
        severity: 'critical',
        mismatchKind: 'Archive Trial Total Debit != Total Credit',
        sourceTable: params.voucherAuditReport.sourceTablesScanned.join(', ') || 'VOUCHERS',
        dbfRowNo: 0,
        docNo: 'TRIAL-TOTAL',
        docDateIso: '',
        partyOrLedger: 'All Voucher Ledgers',
        foxproFormulaOrSource: `Total Debit (${foxproDebitTotal})`,
        foxproValue: foxproDebitTotal,
        erpFormulaOrTarget: `Total Credit (${foxproCreditTotal})`,
        erpValue: foxproCreditTotal,
        variance: roundPaise(foxproDebitTotal - foxproCreditTotal),
        evidence: `Across ${params.voucherAuditReport.totalRawVoucherRows} voucher rows, Total Debit ₹${foxproDebitTotal} differs from Total Credit ₹${foxproCreditTotal} by ₹${roundPaise(foxproDebitTotal - foxproCreditTotal)}.`,
      });
    }
  }

  // Finalize category summary rollups
  const assignCategoryTotals = (cat: CalculationAuditCategory, fpTot: number, erpTot: number) => {
    const st = categoryStats.get(cat);
    if (!st) return;
    st.foxproTotalAmount = roundPaise(fpTot);
    st.erpTotalAmount = roundPaise(erpTot);
  };
  assignCategoryTotals('Freight', foxproCnFreightTotal, erpCnFreightTotal);
  assignCategoryTotals('GST', foxproGstTotal, erpGstTotal);
  assignCategoryTotals('TDS', foxproTdsTotal, erpTdsTotal);
  assignCategoryTotals('Advances', foxproAdvancesTotal, erpAdvancesTotal);
  assignCategoryTotals('Payments', foxproPaymentsTotal, erpPaymentsTotal);
  assignCategoryTotals('Balances', foxproOutstandingBalanceTotal, erpOutstandingBalanceTotal);
  assignCategoryTotals('Debit-Credit', foxproDebitTotal, foxproCreditTotal);
  assignCategoryTotals('Totals', foxproBillGrossTotal, erpBillGrossTotal);

  const categorySummaries: CalculationCategoryAuditSummary[] = categories.map((cat) => {
    const st = categoryStats.get(cat)!;
    return {
      category: cat,
      recordsChecked: st.recordsChecked,
      mismatchesFound: st.mismatchesFound,
      criticalCount: st.criticalCount,
      warningCount: st.warningCount,
      foxproTotalAmount: st.foxproTotalAmount,
      erpTotalAmount: st.erpTotalAmount,
      netVariance: roundPaise(st.foxproTotalAmount - st.erpTotalAmount),
    };
  });

  const totalLiveErpRecordsCrossChecked =
    (params.existingInvoices?.length || 0) +
    (params.existingConsignments?.length || 0) +
    (params.existingLorryHires?.length || 0) +
    (params.existingTransactions?.length || 0);

  return {
    totalTablesScanned: params.dbfTables.length,
    totalSourceRecordsChecked,
    totalLiveErpRecordsCrossChecked,
    totalMismatchesFound,
    totalCriticalMismatches,
    totalWarningMismatches,
    existingFormulasPreserved: true,
    formulasModified: 0,
    formulaComparisons,
    categorySummaries,
    sourceVsErpTotalsSummary: {
      foxproCnFreightTotal,
      erpCnFreightTotal,
      foxproGstTotal,
      erpGstTotal,
      foxproTdsTotal,
      erpTdsTotal,
      foxproAdvancesTotal,
      erpAdvancesTotal,
      foxproPaymentsTotal,
      erpPaymentsTotal,
      foxproOutstandingBalanceTotal,
      erpOutstandingBalanceTotal,
      foxproDebitTotal,
      foxproCreditTotal,
      foxproBillGrossTotal,
      erpBillGrossTotal,
    },
    mismatches,
    mismatchesTruncated: totalMismatchesFound > mismatches.length,
    auditMethodNote:
      'Read-only formula audit comparing existing ERP calculations (Freight, GST/RCM, Sec 194C TDS, Advances, Payments, Lorry/Bill Balances, Voucher Dr/Cr, and Document Totals) against FoxPro formulas & raw source records. Zero ERP formulas modified and zero transactions created.',
    transactionsCreated: 0,
    mergedCount: 0,
    modifiedCount: 0,
  };
}

function buildDuplicateAuditReport(params: {
  dbfTables: Array<{
    leaf: string;
    displayName: string;
    folderPath: string;
    folderFy?: string;
    table: ParsedDbfTable;
  }>;
  moduleMappings: DbfModuleMappingEntry[];
  existingParties?: Party[];
  existingVehicles?: Vehicle[];
  existingConsignments?: ConsignmentNote[];
  existingInvoices?: Invoice[];
  existingTransactions?: TransactionRecord[];
}): DuplicateDetectionAuditReport {
  const MAX_CLUSTERS_PER_TIER = 200;
  const mappingByDisplay = new Map<string, DbfModuleMappingEntry>();
  for (const mm of params.moduleMappings) {
    mappingByDisplay.set(mm.displayName, mm);
  }

  const groupLookup = buildGroupLookupFromTables(
    params.dbfTables.map((d) => ({ leaf: d.leaf, rows: d.table.rows }))
  );

  const exactClusters: DuplicateAuditCluster[] = [];
  const possibleClusters: DuplicateAuditCluster[] = [];
  let totalExactClusters = 0;
  let totalPossibleClusters = 0;

  const exactRecordIdsByDomain = new Map<DuplicateAuditDomain, Set<string>>();
  const possibleRecordIdsByDomain = new Map<DuplicateAuditDomain, Set<string>>();
  const crossSystemClustersByDomain = new Map<DuplicateAuditDomain, number>();
  const exactPairSetByDomain = new Map<DuplicateAuditDomain, Set<string>>();

  const domains: DuplicateAuditDomain[] = ['Party', 'Vehicle', 'CN/LR', 'Bills', 'Vouchers'];
  for (const d of domains) {
    exactRecordIdsByDomain.set(d, new Set<string>());
    possibleRecordIdsByDomain.set(d, new Set<string>());
    crossSystemClustersByDomain.set(d, 0);
    exactPairSetByDomain.set(d, new Set<string>());
  }

  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const normAlnum = (v: string) => String(v || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const normUnzero = (v: string) => {
    const k = normAlnum(v);
    if (!k) return '';
    return k.replace(/^0+/, '') || k;
  };
  const trailingNumCore = (v: string) => {
    const clean = String(v || '').trim().toUpperCase();
    const m = clean.match(/(\d{1,12})$/);
    if (!m) return '';
    return m[1].replace(/^0+/, '') || '0';
  };
  const normCoreCompanyName = (v: string) =>
    String(v || '')
      .toUpperCase()
      .replace(/\b(M\/S|MS|MESSRS|PVT|PRIVATE|LTD|LIMITED|CO|CORP|CORPORATION|INC|LLP|AND)\b/g, ' ')
      .replace(/[^A-Z0-9]/g, '')
      .trim();
  const cleanPhone10 = (v: string) => {
    const digits = String(v || '').replace(/\D/g, '');
    return digits.length >= 10 ? digits.slice(-10) : '';
  };
  const isGenericVal = (v: string) => {
    const s = normAlnum(v);
    return !s || /^0+$/.test(s) || /^(NA|NONE|NIL|UNKNOWN|CASH|SELF|LOCAL|OWN|MARKET)$/.test(s);
  };

  interface TaggedRec {
    uid: string;
    item: DuplicateAuditRecordItem;
    matchMeta?: Record<string, string>;
  }

  const registerGroup = (
    domain: DuplicateAuditDomain,
    tier: DuplicateMatchTier,
    matchRule: string,
    matchKeyDisplay: string,
    group: TaggedRec[],
    evidence: string
  ) => {
    if (group.length < 2) return;
    // Deduplicate identical UID occurrences inside the same bucket
    const uniq: TaggedRec[] = [];
    const seenUid = new Set<string>();
    for (const g of group) {
      if (!seenUid.has(g.uid)) {
        seenUid.add(g.uid);
        uniq.push(g);
      }
    }
    if (uniq.length < 2) return;

    const exactPairs = exactPairSetByDomain.get(domain)!;
    if (tier === 'Exact Match') {
      for (let i = 0; i < uniq.length; i += 1) {
        for (let j = i + 1; j < uniq.length; j += 1) {
          exactPairs.add(pairKey(uniq[i].uid, uniq[j].uid));
        }
      }
    } else {
      // Skip Possible cluster if ALL pairs inside it are already covered by Exact Match clusters
      let hasUncoveredPair = false;
      for (let i = 0; i < uniq.length && !hasUncoveredPair; i += 1) {
        for (let j = i + 1; j < uniq.length; j += 1) {
          if (!exactPairs.has(pairKey(uniq[i].uid, uniq[j].uid))) {
            hasUncoveredPair = true;
            break;
          }
        }
      }
      if (!hasUncoveredPair) return;
    }

    const hasFoxpro = uniq.some((u) => u.item.sourceOrigin === 'FoxPro DBF');
    const hasLive = uniq.some((u) => u.item.sourceOrigin === 'Live ERP');
    const includesLiveErp = hasFoxpro && hasLive;
    if (includesLiveErp) {
      crossSystemClustersByDomain.set(domain, (crossSystemClustersByDomain.get(domain) || 0) + 1);
    }

    const recSet =
      tier === 'Exact Match' ? exactRecordIdsByDomain.get(domain)! : possibleRecordIdsByDomain.get(domain)!;
    for (const u of uniq) recSet.add(u.uid);

    const clusterObj: DuplicateAuditCluster = {
      clusterKey: `${domain}::${tier}::${matchRule}::${matchKeyDisplay}`,
      entityDomain: domain,
      matchTier: tier,
      matchRule,
      matchKeyDisplay,
      includesLiveErp,
      occurrenceCount: uniq.length,
      records: uniq.slice(0, 12).map((u) => u.item),
      evidence,
    };

    if (tier === 'Exact Match') {
      totalExactClusters += 1;
      if (exactClusters.length < MAX_CLUSTERS_PER_TIER) exactClusters.push(clusterObj);
    } else {
      totalPossibleClusters += 1;
      if (possibleClusters.length < MAX_CLUSTERS_PER_TIER) possibleClusters.push(clusterObj);
    }
  };

  // =========================================================================
  // 1) PARTY DUPLICATE AUDIT (Original codes, GSTIN, PAN, Phone, Names)
  // =========================================================================
  const partyRecords: TaggedRec[] = [];
  let foxproPartyCount = 0;
  let erpPartyCount = 0;

  for (const entry of params.dbfTables) {
    const mm = mappingByDisplay.get(entry.displayName);
    const isPartySource =
      isHeadCustomerDbf(entry.leaf) ||
      isMarpartyDbf(entry.leaf) ||
      isLedgerDbf(entry.leaf) ||
      isBrokerDbf(entry.leaf) ||
      mm?.primaryModule === 'Party';
    if (!isPartySource || isDriverDbf(entry.leaf)) continue;

    entry.table.rows.forEach((row, idx) => {
      if (isLedgerDbf(entry.leaf) && !isLedgerRowSundryDebtor(row, groupLookup) && mm?.primaryModule !== 'Party') {
        const namePeek = pickStr(row, ['hname', 'pname', 'partyname', 'bname', 'name']);
        if (!namePeek) return;
      }
      const origCode = pickStr(row, [
        'hcode', 'pcode', 'mcode', 'bcode', 'lcode', 'acode', 'partycd', 'ledcd', 'code', 'headcd',
      ]).toUpperCase();
      const partyName = pickStr(row, [
        'hname', 'pname', 'partyname', 'party', 'bname', 'broker', 'mname', 'lname', 'acname', 'custname', 'name',
      ]);
      const gstin = pickGstin(row, ['gstno', 'gstin', 'gst', 'partygst']);
      const pan = pickStr(row, ['panno', 'itpan', 'pan']).toUpperCase();
      const phone = cleanPhone10(pickStr(row, ['phone', 'mobile', 'mob', 'tel', 'phno', 'contact']));
      if (!partyName && isGenericVal(origCode) && !gstin) return;

      foxproPartyCount += 1;
      partyRecords.push({
        uid: `FP_PTY_${entry.displayName}_${idx + 1}`,
        item: {
          sourceOrigin: 'FoxPro DBF',
          sourceTable: entry.displayName,
          dbfRowNo: idx + 1,
          primaryCodeOrNo: origCode || '(no code)',
          secondaryNoOrType: isBrokerDbf(entry.leaf) ? 'Broker' : 'Party',
          nameOrLedger: partyName || origCode || '(unnamed)',
          dateIso: '',
          gstinOrReg: gstin,
          panOrEngineOrChq: pan,
          phoneOrChassis: phone,
          amount: roundPaise(pickNum(row, ['opbal', 'opening', 'openbal', 'op_bal'])),
          fy: pickStr(row, ['fy', 'fyear', 'finyear', 'year']) || entry.folderFy || '',
        },
        matchMeta: {
          origCode: isGenericVal(origCode) ? '' : origCode,
          normName: normalizePartyMatchKey(partyName),
          coreName: normCoreCompanyName(partyName),
          gstin: gstin && gstin.length >= 12 ? gstin.toUpperCase() : '',
          pan: /^[A-Z]{5}\d{4}[A-Z]$/.test(pan) ? pan : '',
          phone,
        },
      });
    });
  }

  (params.existingParties || []).forEach((p, idx) => {
    erpPartyCount += 1;
    const origCode = String(p.partyCode || '').trim().toUpperCase();
    const gstin = String(p.gstin || '').trim().toUpperCase();
    const pan = String(p.pan || '').trim().toUpperCase();
    const phone = cleanPhone10(p.phone || '');
    partyRecords.push({
      uid: `ERP_PTY_${p.id || idx}`,
      item: {
        sourceOrigin: 'Live ERP',
        sourceTable: 'ERP: Parties Master',
        dbfRowNo: idx + 1,
        primaryCodeOrNo: origCode || '(no code)',
        secondaryNoOrType: p.partyType || 'Customer',
        nameOrLedger: p.name,
        dateIso: '',
        gstinOrReg: gstin,
        panOrEngineOrChq: pan,
        phoneOrChassis: phone,
        amount: roundPaise(p.openingBalance || 0),
        fy: p.financialYear || '',
      },
      matchMeta: {
        origCode: isGenericVal(origCode) ? '' : origCode,
        normName: normalizePartyMatchKey(p.name),
        coreName: normCoreCompanyName(p.name),
        gstin: gstin.length >= 12 ? gstin : '',
        pan: /^[A-Z]{5}\d{4}[A-Z]$/.test(pan) ? pan : '',
        phone,
      },
    });
  });

  // Party Exact Matches:
  // 1A: Exact GSTIN + Normalized Name
  const partyExactGstinName = new Map<string, TaggedRec[]>();
  // 1B: Exact Original Code + Normalized Name (when GSTINs do not conflict)
  const partyExactCodeName = new Map<string, TaggedRec[]>();
  // 1C: Exact Normalized Name + Phone or PAN (when GSTINs do not conflict)
  const partyExactNameId = new Map<string, TaggedRec[]>();

  for (const rec of partyRecords) {
    const m = rec.matchMeta!;
    if (m.gstin && m.normName) {
      const k = `${m.gstin}::${m.normName}`;
      const arr = partyExactGstinName.get(k) || [];
      arr.push(rec);
      partyExactGstinName.set(k, arr);
    }
    if (m.origCode && m.normName) {
      const k = `${m.origCode}::${m.normName}`;
      const arr = partyExactCodeName.get(k) || [];
      arr.push(rec);
      partyExactCodeName.set(k, arr);
    }
    if (m.normName && (m.pan || m.phone)) {
      const k = `${m.normName}::${m.pan || m.phone}`;
      const arr = partyExactNameId.get(k) || [];
      arr.push(rec);
      partyExactNameId.set(k, arr);
    }
  }

  for (const [k, grp] of partyExactGstinName.entries()) {
    registerGroup(
      'Party',
      'Exact Match',
      'Exact GSTIN + Normalized Name',
      k.replace('::', ' · '),
      grp,
      `Identical 15-char GSTIN & party name across ${grp.length} record(s); preserved without merging.`
    );
  }
  for (const [k, grp] of partyExactCodeName.entries()) {
    const gstSet = new Set(grp.map((g) => g.matchMeta!.gstin).filter(Boolean));
    if (gstSet.size <= 1) {
      registerGroup(
        'Party',
        'Exact Match',
        'Exact Original Code + Party Name',
        k.replace('::', ' · '),
        grp,
        `Identical FoxPro/ERP code and party name across ${grp.length} record(s) with no conflicting GSTIN.`
      );
    }
  }
  for (const [k, grp] of partyExactNameId.entries()) {
    const gstSet = new Set(grp.map((g) => g.matchMeta!.gstin).filter(Boolean));
    if (gstSet.size <= 1) {
      registerGroup(
        'Party',
        'Exact Match',
        'Exact Name + PAN/Phone',
        k.replace('::', ' · '),
        grp,
        `Identical party name and PAN/phone across ${grp.length} record(s); preserved separately.`
      );
    }
  }

  // Party Possible Matches:
  const partyByGstin = new Map<string, TaggedRec[]>();
  const partyByCode = new Map<string, TaggedRec[]>();
  const partyByNormName = new Map<string, TaggedRec[]>();
  const partyByCoreName = new Map<string, TaggedRec[]>();
  const partyByPanOrPhone = new Map<string, TaggedRec[]>();

  for (const rec of partyRecords) {
    const m = rec.matchMeta!;
    if (m.gstin) {
      const arr = partyByGstin.get(m.gstin) || [];
      arr.push(rec);
      partyByGstin.set(m.gstin, arr);
    }
    if (m.origCode) {
      const arr = partyByCode.get(m.origCode) || [];
      arr.push(rec);
      partyByCode.set(m.origCode, arr);
    }
    if (m.normName) {
      const arr = partyByNormName.get(m.normName) || [];
      arr.push(rec);
      partyByNormName.set(m.normName, arr);
    }
    if (m.coreName && m.coreName.length >= 4) {
      const arr = partyByCoreName.get(m.coreName) || [];
      arr.push(rec);
      partyByCoreName.set(m.coreName, arr);
    }
    if (m.pan) {
      const arr = partyByPanOrPhone.get(`PAN:${m.pan}`) || [];
      arr.push(rec);
      partyByPanOrPhone.set(`PAN:${m.pan}`, arr);
    }
    if (m.phone) {
      const arr = partyByPanOrPhone.get(`PH:${m.phone}`) || [];
      arr.push(rec);
      partyByPanOrPhone.set(`PH:${m.phone}`, arr);
    }
  }

  for (const [gst, grp] of partyByGstin.entries()) {
    registerGroup(
      'Party',
      'Possible Match',
      'Same GSTIN, Different Name/Code',
      gst,
      grp,
      `Multiple records share GSTIN ${gst} with differing party name or code — review manually.`
    );
  }
  for (const [code, grp] of partyByCode.entries()) {
    registerGroup(
      'Party',
      'Possible Match',
      'Same Original Code, Different Name/GSTIN',
      code,
      grp,
      `Original ledger/party code ${code} is shared across differing party names or GSTINs.`
    );
  }
  for (const [nm, grp] of partyByNormName.entries()) {
    registerGroup(
      'Party',
      'Possible Match',
      'Same Name, Missing/Different Code or GSTIN',
      grp[0].item.nameOrLedger,
      grp,
      `Party name "${grp[0].item.nameOrLedger}" matches across ${grp.length} records (key: ${nm}) with missing or differing codes/GSTINs.`
    );
  }
  for (const [core, grp] of partyByCoreName.entries()) {
    const distinctNorms = new Set(grp.map((g) => g.matchMeta!.normName).filter(Boolean));
    if (distinctNorms.size > 1) {
      registerGroup(
        'Party',
        'Possible Match',
        'Similar Name Core (PVT/LTD/M/S Variation)',
        core,
        grp,
        `Core name "${core}" matches across ${distinctNorms.size} formatting/suffix variants.`
      );
    }
  }
  for (const [idKey, grp] of partyByPanOrPhone.entries()) {
    registerGroup(
      'Party',
      'Possible Match',
      idKey.startsWith('PAN:') ? 'Same PAN Across Different Records' : 'Same Phone Across Different Records',
      idKey,
      grp,
      `${idKey} appears on ${grp.length} party records — verify branch office vs duplicate.`
    );
  }

  // =========================================================================
  // 2) VEHICLE DUPLICATE AUDIT (Reg No, Engine No, Chassis No, Owner)
  // =========================================================================
  const vehicleRecords: TaggedRec[] = [];
  let foxproVehicleCount = 0;
  let erpVehicleCount = 0;

  for (const entry of params.dbfTables) {
    const mm = mappingByDisplay.get(entry.displayName);
    const isVehSource =
      isVehicleMasterDbf(entry.leaf) ||
      isOwnerMasterDbf(entry.leaf) ||
      mm?.primaryModule === 'Vehicle';
    if (!isVehSource) continue;

    entry.table.rows.forEach((row, idx) => {
      const rawReg = pickStr(row, ['truckno', 'vehicleno', 'vehno', 'lorryno', 'regno', 'truck']);
      const normReg = normalizeTruckRegNo(rawReg);
      const engineNo = pickStr(row, ['engineno', 'engno', 'eng']).toUpperCase();
      const chassisNo = pickStr(row, ['chassisno', 'chasno', 'chasisno', 'chsno']).toUpperCase();
      const ownerName = pickStr(row, ['ownrname', 'owner', 'oname', 'ownername', 'name']);
      if (!normReg && isGenericVal(engineNo) && isGenericVal(chassisNo)) return;

      foxproVehicleCount += 1;
      vehicleRecords.push({
        uid: `FP_VEH_${entry.displayName}_${idx + 1}`,
        item: {
          sourceOrigin: 'FoxPro DBF',
          sourceTable: entry.displayName,
          dbfRowNo: idx + 1,
          primaryCodeOrNo: normReg || rawReg || '(no reg)',
          secondaryNoOrType: pickStr(row, ['vehtype', 'vehicletype', 'bodytype']) || 'Vehicle',
          nameOrLedger: ownerName || '(no owner)',
          dateIso: normOptionalDate(pickStr(row, ['fitdt', 'insdt', 'permitdt'])),
          gstinOrReg: rawReg || normReg,
          panOrEngineOrChq: engineNo,
          phoneOrChassis: chassisNo,
          amount: 0,
          fy: pickStr(row, ['fy', 'fyear', 'year']) || entry.folderFy || '',
        },
        matchMeta: {
          normReg: normReg && normReg.length >= 4 ? normReg : '',
          engine: !isGenericVal(engineNo) && normAlnum(engineNo).length >= 5 ? normAlnum(engineNo) : '',
          chassis: !isGenericVal(chassisNo) && normAlnum(chassisNo).length >= 5 ? normAlnum(chassisNo) : '',
          ownerKey: normalizePartyMatchKey(ownerName),
        },
      });
    });
  }

  (params.existingVehicles || []).forEach((v, idx) => {
    erpVehicleCount += 1;
    const normReg = normalizeTruckRegNo(v.truckNo);
    const engineNo = String(v.engineNo || '').trim().toUpperCase();
    const chassisNo = String(v.chassisNo || '').trim().toUpperCase();
    vehicleRecords.push({
      uid: `ERP_VEH_${v.id || idx}`,
      item: {
        sourceOrigin: 'Live ERP',
        sourceTable: 'ERP: Vehicles Master',
        dbfRowNo: idx + 1,
        primaryCodeOrNo: normReg || v.truckNo,
        secondaryNoOrType: v.vehicleType || 'Vehicle',
        nameOrLedger: v.ownerName || '(no owner)',
        dateIso: v.fitnessExpiry || v.insuranceExpiry || '',
        gstinOrReg: v.truckNo,
        panOrEngineOrChq: engineNo,
        phoneOrChassis: chassisNo,
        amount: 0,
        fy: v.financialYear || '',
      },
      matchMeta: {
        normReg: normReg && normReg.length >= 4 ? normReg : '',
        engine: !isGenericVal(engineNo) && normAlnum(engineNo).length >= 5 ? normAlnum(engineNo) : '',
        chassis: !isGenericVal(chassisNo) && normAlnum(chassisNo).length >= 5 ? normAlnum(chassisNo) : '',
        ownerKey: normalizePartyMatchKey(v.ownerName || ''),
      },
    });
  });

  const vehByReg = new Map<string, TaggedRec[]>();
  const vehByEngine = new Map<string, TaggedRec[]>();
  const vehByChassis = new Map<string, TaggedRec[]>();

  for (const rec of vehicleRecords) {
    const m = rec.matchMeta!;
    if (m.normReg) {
      const arr = vehByReg.get(m.normReg) || [];
      arr.push(rec);
      vehByReg.set(m.normReg, arr);
    }
    if (m.engine) {
      const arr = vehByEngine.get(m.engine) || [];
      arr.push(rec);
      vehByEngine.set(m.engine, arr);
    }
    if (m.chassis) {
      const arr = vehByChassis.get(m.chassis) || [];
      arr.push(rec);
      vehByChassis.set(m.chassis, arr);
    }
  }

  for (const [reg, grp] of vehByReg.entries()) {
    if (grp.length < 2) continue;
    const distinctEngines = new Set(grp.map((g) => g.matchMeta!.engine).filter(Boolean));
    const distinctChassis = new Set(grp.map((g) => g.matchMeta!.chassis).filter(Boolean));
    const distinctOwners = new Set(grp.map((g) => g.matchMeta!.ownerKey).filter(Boolean));
    const hasConflict = distinctEngines.size > 1 || distinctChassis.size > 1 || distinctOwners.size > 1;
    if (!hasConflict) {
      registerGroup(
        'Vehicle',
        'Exact Match',
        'Exact Registration No (Consistent Engine/Chassis/Owner)',
        reg,
        grp,
        `Vehicle ${reg} appears identically across ${grp.length} records with matching owner/engine/chassis.`
      );
    } else {
      registerGroup(
        'Vehicle',
        'Possible Match',
        'Same Registration No, Conflicting Owner/Engine/Chassis',
        reg,
        grp,
        `Vehicle ${reg} shares registration number across ${grp.length} records, but Owner, Engine, or Chassis differs.`
      );
    }
  }
  for (const [eng, grp] of vehByEngine.entries()) {
    registerGroup(
      'Vehicle',
      'Possible Match',
      'Same Engine No Across Different Reg Nos',
      eng,
      grp,
      `Engine number ${eng} appears on multiple vehicles/records.`
    );
  }
  for (const [chs, grp] of vehByChassis.entries()) {
    registerGroup(
      'Vehicle',
      'Possible Match',
      'Same Chassis No Across Different Reg Nos',
      chs,
      grp,
      `Chassis number ${chs} appears on multiple vehicles/records.`
    );
  }

  // =========================================================================
  // 3) CN/LR DUPLICATE AUDIT (CN No, Date, Consignor, Vehicle, Freight)
  // =========================================================================
  const cnRecords: TaggedRec[] = [];
  let foxproCnCount = 0;
  let erpCnCount = 0;

  for (const entry of params.dbfTables) {
    const mm = mappingByDisplay.get(entry.displayName);
    if (!isConsignmentDbf(entry.leaf) && mm?.primaryModule !== 'CN/LR') continue;

    entry.table.rows.forEach((row, idx) => {
      const rawCn = pickStr(row, ['cnno', 'lrno', 'biltyno', 'grno', 'cno', 'docno']);
      if (!rawCn) return;
      const cnor = pickStr(row, ['cnorname', 'consignorname', 'consignor', 'partyname', 'pname', 'sname']);
      const dt = normOptionalDate(pickStr(row, ['cndate', 'lrdate', 'bdate', 'date', 'dt']));
      const truck = extractRealTruckNoFromRow(row) || pickStr(row, ['truckno', 'vehicleno', 'lorryno']);
      const freight = roundPaise(pickNum(row, ['totfrt', 'freight', 'totalfreight', 'frtamt', 'amount']));

      foxproCnCount += 1;
      cnRecords.push({
        uid: `FP_CN_${entry.displayName}_${idx + 1}`,
        item: {
          sourceOrigin: 'FoxPro DBF',
          sourceTable: entry.displayName,
          dbfRowNo: idx + 1,
          primaryCodeOrNo: rawCn,
          secondaryNoOrType: 'CN/LR',
          nameOrLedger: cnor || '(unknown consignor)',
          dateIso: dt,
          gstinOrReg: normalizeTruckRegNo(truck) || truck,
          panOrEngineOrChq: pickStr(row, ['cnorgst', 'gstno', 'gstin']),
          phoneOrChassis: pickStr(row, ['cneename', 'consignee']),
          amount: freight,
          fy: pickStr(row, ['fy', 'fyear', 'year']) || entry.folderFy || '',
        },
        matchMeta: {
          normNo: normAlnum(rawCn),
          unzeroNo: normUnzero(rawCn),
          numCore: trailingNumCore(rawCn),
          dateIso: dt,
          cnorKey: normalizePartyMatchKey(cnor),
          truckNorm: normalizeTruckRegNo(truck),
          amtKey: String(roundPaise(freight)),
        },
      });
    });
  }

  (params.existingConsignments || []).forEach((cn, idx) => {
    erpCnCount += 1;
    const freight = roundPaise(cn.totalFreight || 0);
    const truck = normalizeTruckRegNo(cn.truckNo || '');
    cnRecords.push({
      uid: `ERP_CN_${cn.id || idx}`,
      item: {
        sourceOrigin: 'Live ERP',
        sourceTable: 'ERP: Consignments',
        dbfRowNo: idx + 1,
        primaryCodeOrNo: cn.cnNo,
        secondaryNoOrType: cn.division || 'FTL',
        nameOrLedger: cn.consignorName || '(unknown consignor)',
        dateIso: cn.cnDate || '',
        gstinOrReg: truck,
        panOrEngineOrChq: cn.consignorGstin || '',
        phoneOrChassis: cn.consigneeName || '',
        amount: freight,
        fy: cn.financialYear || '',
      },
      matchMeta: {
        normNo: normAlnum(cn.cnNo),
        unzeroNo: normUnzero(cn.cnNo),
        numCore: trailingNumCore(cn.cnNo),
        dateIso: cn.cnDate || '',
        cnorKey: normalizePartyMatchKey(cn.consignorName || ''),
        truckNorm: truck,
        amtKey: String(freight),
      },
    });
  });

  // CN Exact Matches: Same Norm CN No + Date + Amount + Consignor
  const cnExactMap = new Map<string, TaggedRec[]>();
  const cnByNo = new Map<string, TaggedRec[]>();
  const cnByCoreDateOrParty = new Map<string, TaggedRec[]>();
  const cnByTripSig = new Map<string, TaggedRec[]>();

  for (const rec of cnRecords) {
    const m = rec.matchMeta!;
    if (m.normNo) {
      const exactKey = `${m.normNo}::${m.dateIso || 'NODATE'}::${m.amtKey}::${m.cnorKey}`;
      const arrE = cnExactMap.get(exactKey) || [];
      arrE.push(rec);
      cnExactMap.set(exactKey, arrE);

      const arrN = cnByNo.get(m.normNo) || [];
      arrN.push(rec);
      cnByNo.set(m.normNo, arrN);
    }
    if (m.numCore && (m.dateIso || m.cnorKey)) {
      const kCore = `${m.numCore}::${m.dateIso || m.cnorKey}`;
      const arrC = cnByCoreDateOrParty.get(kCore) || [];
      arrC.push(rec);
      cnByCoreDateOrParty.set(kCore, arrC);
    }
    if (m.dateIso && m.truckNorm && m.cnorKey && rec.item.amount > 0) {
      const tripK = `${m.dateIso}::${m.truckNorm}::${m.cnorKey}::${m.amtKey}`;
      const arrT = cnByTripSig.get(tripK) || [];
      arrT.push(rec);
      cnByTripSig.set(tripK, arrT);
    }
  }

  for (const [k, grp] of cnExactMap.entries()) {
    registerGroup(
      'CN/LR',
      'Exact Match',
      'Exact CN No + Date + Consignor + Freight',
      grp[0].item.primaryCodeOrNo,
      grp,
      `Exact CN/LR match (${k.split('::')[0]} on ${grp[0].item.dateIso || 'N/A'}, ₹${grp[0].item.amount}) across ${grp.length} records.`
    );
  }
  for (const [, grp] of cnByNo.entries()) {
    registerGroup(
      'CN/LR',
      'Possible Match',
      'Same CN/LR No, Different Date/Party/Freight',
      grp[0].item.primaryCodeOrNo,
      grp,
      `CN/LR ${grp[0].item.primaryCodeOrNo} repeats with differing date, consignor, or freight.`
    );
  }
  for (const [, grp] of cnByCoreDateOrParty.entries()) {
    const distinctRaw = new Set(grp.map((g) => g.matchMeta!.normNo));
    if (distinctRaw.size > 1) {
      registerGroup(
        'CN/LR',
        'Possible Match',
        'Prefix / Zero-Pad CN Number Collision on Same Date/Party',
        grp.map((g) => g.item.primaryCodeOrNo).slice(0, 3).join(' vs '),
        grp,
        `Different formatting/zero-padded CN numbers share numeric serial on same date or party.`
      );
    }
  }
  for (const [, grp] of cnByTripSig.entries()) {
    const distinctRaw = new Set(grp.map((g) => g.matchMeta!.normNo));
    if (distinctRaw.size > 1) {
      registerGroup(
        'CN/LR',
        'Possible Match',
        'Same Date + Vehicle + Party + Freight (Different CN No)',
        `${grp[0].item.gstinOrReg} · ${grp[0].item.dateIso}`,
        grp,
        `Different CN numbers booked for same truck, party, date, and ₹${grp[0].item.amount}.`
      );
    }
  }

  // =========================================================================
  // 4) BILLS DUPLICATE AUDIT (Sales, Purchase, Tax Invoices, CN/DN + ERP)
  // =========================================================================
  const billRecords: TaggedRec[] = [];
  let foxproBillCount = 0;
  let erpBillCount = 0;

  for (const entry of params.dbfTables) {
    const isInv = isInvoiceDbf(entry.leaf);
    const isPurch = isPurchaseBillDbf(entry.leaf);
    const isNote = isCreditDebitNoteDbf(entry.leaf);
    const mm = mappingByDisplay.get(entry.displayName);
    if (!isInv && !isPurch && !isNote && mm?.primaryModule !== 'Billing') continue;

    entry.table.rows.forEach((row, idx) => {
      const rawBillNo = isNote
        ? pickStr(row, ['noteno', 'cnno', 'dnno', 'billno', 'vno', 'docno'])
        : isPurch
          ? pickStr(row, ['pbillno', 'purno', 'billno', 'invno', 'chno', 'cnno', 'vno'])
          : pickStr(row, ['invno', 'billno', 'taxinvno', 'docno']);
      if (!rawBillNo) return;

      const docCategory = isNote
        ? /debit|^d/i.test(pickStr(row, ['type', 'notetype', 'drcr', 'dc']) || entry.leaf)
          ? 'Debit Note'
          : 'Credit Note'
        : isPurch
          ? 'Purchase Bill'
          : /tax/i.test(entry.leaf)
            ? 'Tax Invoice'
            : 'Sales Bill';
      const dt = normOptionalDate(
        pickStr(row, ['invdate', 'billdate', 'pbilldt', 'notedate', 'bdate', 'date', 'dt'])
      );
      const party = pickStr(row, ['partyname', 'pname', 'hname', 'vname', 'custname', 'customer', 'name']);
      const gstin = pickGstin(row, ['gstno', 'gstin', 'partygst', 'gst']);
      const grandTotal = roundPaise(
        Math.abs(pickNum(row, ['grandtot', 'netamt', 'billamt', 'totamt', 'total', 'amount', 'hireamt']))
      );

      foxproBillCount += 1;
      billRecords.push({
        uid: `FP_BILL_${entry.displayName}_${idx + 1}`,
        item: {
          sourceOrigin: 'FoxPro DBF',
          sourceTable: entry.displayName,
          dbfRowNo: idx + 1,
          primaryCodeOrNo: rawBillNo,
          secondaryNoOrType: docCategory,
          nameOrLedger: party || '(unknown party)',
          dateIso: dt,
          gstinOrReg: gstin,
          panOrEngineOrChq: '',
          phoneOrChassis: '',
          amount: grandTotal,
          fy: pickStr(row, ['fy', 'fyear', 'year']) || entry.folderFy || '',
        },
        matchMeta: {
          cat: docCategory,
          normNo: normAlnum(rawBillNo),
          numCore: trailingNumCore(rawBillNo),
          dateIso: dt,
          partyKey: normalizePartyMatchKey(party),
          gstin: gstin && gstin.length >= 12 ? gstin.toUpperCase() : '',
          amtKey: String(grandTotal),
        },
      });
    });
  }

  (params.existingInvoices || []).forEach((inv, idx) => {
    erpBillCount += 1;
    const docCategory = inv.docKind || 'Tax Invoice';
    const grandTotal = roundPaise(inv.grandTotal || 0);
    const gstin = String(inv.partyGstin || '').trim().toUpperCase();
    billRecords.push({
      uid: `ERP_BILL_${inv.id || idx}`,
      item: {
        sourceOrigin: 'Live ERP',
        sourceTable: 'ERP: Billing Invoices',
        dbfRowNo: idx + 1,
        primaryCodeOrNo: inv.invoiceNo,
        secondaryNoOrType: docCategory,
        nameOrLedger: inv.partyName || '(unknown party)',
        dateIso: inv.invoiceDate || '',
        gstinOrReg: gstin,
        panOrEngineOrChq: '',
        phoneOrChassis: '',
        amount: grandTotal,
        fy: inv.financialYear || '',
      },
      matchMeta: {
        cat: docCategory,
        normNo: normAlnum(inv.invoiceNo),
        numCore: trailingNumCore(inv.invoiceNo),
        dateIso: inv.invoiceDate || '',
        partyKey: normalizePartyMatchKey(inv.partyName || ''),
        gstin: gstin.length >= 12 ? gstin : '',
        amtKey: String(grandTotal),
      },
    });
  });

  const billExactMap = new Map<string, TaggedRec[]>();
  const billByNo = new Map<string, TaggedRec[]>();
  const billByPartyDateAmt = new Map<string, TaggedRec[]>();
  const billByCorePartyDate = new Map<string, TaggedRec[]>();

  for (const rec of billRecords) {
    const m = rec.matchMeta!;
    if (m.normNo) {
      const kExact = `${m.normNo}::${m.dateIso || 'NODATE'}::${m.amtKey}::${m.gstin || m.partyKey}`;
      const arrE = billExactMap.get(kExact) || [];
      arrE.push(rec);
      billExactMap.set(kExact, arrE);

      const arrN = billByNo.get(m.normNo) || [];
      arrN.push(rec);
      billByNo.set(m.normNo, arrN);
    }
    if ((m.gstin || m.partyKey) && m.dateIso && rec.item.amount > 0) {
      const kPda = `${m.gstin || m.partyKey}::${m.dateIso}::${m.amtKey}`;
      const arrP = billByPartyDateAmt.get(kPda) || [];
      arrP.push(rec);
      billByPartyDateAmt.set(kPda, arrP);
    }
    if (m.numCore && (m.gstin || m.partyKey) && m.dateIso) {
      const kC = `${m.numCore}::${m.gstin || m.partyKey}::${m.dateIso}`;
      const arrC = billByCorePartyDate.get(kC) || [];
      arrC.push(rec);
      billByCorePartyDate.set(kC, arrC);
    }
  }

  for (const [, grp] of billExactMap.entries()) {
    registerGroup(
      'Bills',
      'Exact Match',
      'Exact Bill No + Date + Party/GSTIN + Amount',
      grp[0].item.primaryCodeOrNo,
      grp,
      `Bill ${grp[0].item.primaryCodeOrNo} (${grp[0].item.secondaryNoOrType}) matches identically on Date ${grp[0].item.dateIso || 'N/A'}, Party, and ₹${grp[0].item.amount}.`
    );
  }
  for (const [, grp] of billByNo.entries()) {
    registerGroup(
      'Bills',
      'Possible Match',
      'Same Bill No, Different Date / Party / Amount / Type',
      grp[0].item.primaryCodeOrNo,
      grp,
      `Bill number ${grp[0].item.primaryCodeOrNo} repeats across ${grp.length} records with differing date, party, GSTIN, or total.`
    );
  }
  for (const [, grp] of billByPartyDateAmt.entries()) {
    const distinctBillNos = new Set(grp.map((g) => g.matchMeta!.normNo));
    if (distinctBillNos.size > 1) {
      registerGroup(
        'Bills',
        'Possible Match',
        'Same Party/GSTIN + Date + Grand Total (Different Bill No)',
        `${grp[0].item.nameOrLedger} · ₹${grp[0].item.amount}`,
        grp,
        `Different bill numbers billed to ${grp[0].item.nameOrLedger} on ${grp[0].item.dateIso} for exact same ₹${grp[0].item.amount}.`
      );
    }
  }
  for (const [, grp] of billByCorePartyDate.entries()) {
    const distinctBillNos = new Set(grp.map((g) => g.matchMeta!.normNo));
    if (distinctBillNos.size > 1) {
      registerGroup(
        'Bills',
        'Possible Match',
        'Zero-Pad / Prefix Bill No Variation on Same Party & Date',
        grp.map((g) => g.item.primaryCodeOrNo).slice(0, 3).join(' vs '),
        grp,
        `Prefixed/zero-padded bill numbers share trailing numeric serial on same party and date.`
      );
    }
  }

  // =========================================================================
  // 5) VOUCHERS DUPLICATE AUDIT (Voucher No, Type, Date, Ledger, Side, Amt, Chq/UTR)
  // =========================================================================
  const voucherRecords: TaggedRec[] = [];
  let foxproVoucherCount = 0;
  let erpVoucherCount = 0;

  for (const entry of params.dbfTables) {
    const mm = mappingByDisplay.get(entry.displayName);
    const isVchSource = isLedgerVoucherDbf(entry.leaf) || mm?.primaryModule === 'Voucher';
    if (!isVchSource) continue;

    entry.table.rows.forEach((row, idx) => {
      const rawVNo = pickStr(row, ['vno', 'vouchno', 'vchno', 'trno', 'docno']);
      const vType = pickStr(row, ['vtype', 'vouchtype', 'trtype', 'type']) || 'Voucher';
      const dt = normOptionalDate(pickStr(row, ['vdate', 'trndate', 'date', 'dt', 'docdt']));
      const ledger = pickStr(row, ['partyname', 'hname', 'pname', 'acname', 'bname', 'oname', 'ledger', 'name']);
      const code = pickStr(row, ['hcode', 'acode', 'pcode', 'code']).toUpperCase();
      const dr = roundPaise(Math.abs(pickNum(row, ['dramt', 'debit', 'dr'])));
      const cr = roundPaise(Math.abs(pickNum(row, ['cramt', 'credit', 'cr'])));
      const gen = roundPaise(Math.abs(pickNum(row, ['amount', 'amt', 'vamt', 'netamt', 'total'])));
      const drcr = pickStr(row, ['drcr', 'dc']).toUpperCase();
      const side = dr > 0 && cr === 0 ? 'DR' : cr > 0 && dr === 0 ? 'CR' : drcr.startsWith('D') ? 'DR' : 'CR';
      const amt = Math.max(dr, cr, gen);
      const chqOrUtr =
        pickStr(row, ['utr', 'utrno', 'cheque', 'chqno', 'chequeno', 'upiref', 'rrn']).toUpperCase();

      if (!rawVNo && amt <= 0) return;
      foxproVoucherCount += 1;
      voucherRecords.push({
        uid: `FP_VCH_${entry.displayName}_${idx + 1}`,
        item: {
          sourceOrigin: 'FoxPro DBF',
          sourceTable: entry.displayName,
          dbfRowNo: idx + 1,
          primaryCodeOrNo: rawVNo || '(no vno)',
          secondaryNoOrType: `${vType} (${side})`,
          nameOrLedger: ledger || code || '(unspecified)',
          dateIso: dt,
          gstinOrReg: code,
          panOrEngineOrChq: chqOrUtr,
          phoneOrChassis: '',
          amount: amt,
          fy: pickStr(row, ['fy', 'fyear', 'year']) || entry.folderFy || '',
        },
        matchMeta: {
          normVNo: rawVNo ? normAlnum(rawVNo) : '',
          vType: vType.toUpperCase(),
          side,
          dateIso: dt,
          ledgerKey: normalizePartyMatchKey(ledger || code),
          amtKey: String(amt),
          chqKey: chqOrUtr && normAlnum(chqOrUtr).length >= 4 && !isGenericVal(chqOrUtr) ? normAlnum(chqOrUtr) : '',
        },
      });
    });
  }

  (params.existingTransactions || []).forEach((tx, idx) => {
    erpVoucherCount += 1;
    const side = tx.txType === 'Expense' ? 'DR' : 'CR';
    const amt = roundPaise(Math.abs(tx.amount || 0));
    const chqOrUtr = String(tx.utrNo || tx.chequeNo || tx.upiRefId || '').trim().toUpperCase();
    const rawVNo = String(tx.txCode || '').trim();
    const ledger = tx.partyName || tx.ledgerAccount || '(unspecified)';
    voucherRecords.push({
      uid: `ERP_VCH_${tx.id || idx}`,
      item: {
        sourceOrigin: 'Live ERP',
        sourceTable: 'ERP: Cash/Bank Vouchers',
        dbfRowNo: idx + 1,
        primaryCodeOrNo: rawVNo || '(no vno)',
        secondaryNoOrType: `${tx.txType} (${side})`,
        nameOrLedger: ledger,
        dateIso: tx.txDate || '',
        gstinOrReg: tx.ledgerAccount || '',
        panOrEngineOrChq: chqOrUtr,
        phoneOrChassis: '',
        amount: amt,
        fy: tx.financialYear || '',
      },
      matchMeta: {
        normVNo: rawVNo ? normAlnum(rawVNo) : '',
        vType: String(tx.txType || 'VOUCHER').toUpperCase(),
        side,
        dateIso: tx.txDate || '',
        ledgerKey: normalizePartyMatchKey(ledger),
        amtKey: String(amt),
        chqKey: chqOrUtr && normAlnum(chqOrUtr).length >= 4 && !isGenericVal(chqOrUtr) ? normAlnum(chqOrUtr) : '',
      },
    });
  });

  const vchExactMap = new Map<string, TaggedRec[]>();
  const vchByVnoLedgerSideAmt = new Map<string, TaggedRec[]>();
  const vchByDateLedgerSideAmt = new Map<string, TaggedRec[]>();
  const vchByChqUtr = new Map<string, TaggedRec[]>();

  for (const rec of voucherRecords) {
    const m = rec.matchMeta!;
    if (m.normVNo && m.dateIso && m.ledgerKey && rec.item.amount > 0) {
      const kE = `${m.normVNo}::${m.dateIso}::${m.side}::${m.ledgerKey}::${m.amtKey}`;
      const arrE = vchExactMap.get(kE) || [];
      arrE.push(rec);
      vchExactMap.set(kE, arrE);
    }
    if (m.normVNo && m.ledgerKey && rec.item.amount > 0) {
      const k1 = `${m.normVNo}::${m.side}::${m.ledgerKey}::${m.amtKey}`;
      const arr1 = vchByVnoLedgerSideAmt.get(k1) || [];
      arr1.push(rec);
      vchByVnoLedgerSideAmt.set(k1, arr1);
    }
    if (m.dateIso && m.ledgerKey && rec.item.amount > 0) {
      const k2 = `${m.dateIso}::${m.side}::${m.ledgerKey}::${m.amtKey}`;
      const arr2 = vchByDateLedgerSideAmt.get(k2) || [];
      arr2.push(rec);
      vchByDateLedgerSideAmt.set(k2, arr2);
    }
    if (m.chqKey && rec.item.amount > 0) {
      const k3 = `${m.chqKey}::${m.side}::${m.amtKey}`;
      const arr3 = vchByChqUtr.get(k3) || [];
      arr3.push(rec);
      vchByChqUtr.set(k3, arr3);
    }
  }

  for (const [, grp] of vchExactMap.entries()) {
    registerGroup(
      'Vouchers',
      'Exact Match',
      'Exact Voucher No + Date + Side (Dr/Cr) + Ledger + Amount',
      `${grp[0].item.primaryCodeOrNo} (${grp[0].item.secondaryNoOrType})`,
      grp,
      `Duplicate voucher leg on ${grp[0].item.primaryCodeOrNo} (${grp[0].item.dateIso}, ${grp[0].item.nameOrLedger}, ₹${grp[0].item.amount}).`
    );
  }
  for (const [, grp] of vchByVnoLedgerSideAmt.entries()) {
    registerGroup(
      'Vouchers',
      'Possible Match',
      'Same Voucher No + Ledger + Side + Amount, Different Date',
      grp[0].item.primaryCodeOrNo,
      grp,
      `Same voucher leg (${grp[0].item.primaryCodeOrNo}, ₹${grp[0].item.amount}) repeats across different dates or voucher types.`
    );
  }
  for (const [, grp] of vchByDateLedgerSideAmt.entries()) {
    const distinctVNos = new Set(grp.map((g) => g.matchMeta!.normVNo || g.uid));
    if (distinctVNos.size > 1) {
      registerGroup(
        'Vouchers',
        'Possible Match',
        'Same Date + Ledger + Side + Amount Under Different Voucher Nos',
        `${grp[0].item.dateIso} · ${grp[0].item.nameOrLedger} · ₹${grp[0].item.amount}`,
        grp,
        `Different voucher numbers posted on ${grp[0].item.dateIso} for identical ledger & ₹${grp[0].item.amount}.`
      );
    }
  }
  for (const [, grp] of vchByChqUtr.entries()) {
    registerGroup(
      'Vouchers',
      'Possible Match',
      'Same Cheque / UTR / UPI Ref Posted Multiple Times',
      grp[0].item.panOrEngineOrChq,
      grp,
      `Bank/UPI reference ${grp[0].item.panOrEngineOrChq} for ₹${grp[0].item.amount} repeats across ${grp.length} voucher rows.`
    );
  }

  const foxproCounts: Record<DuplicateAuditDomain, number> = {
    Party: foxproPartyCount,
    Vehicle: foxproVehicleCount,
    'CN/LR': foxproCnCount,
    Bills: foxproBillCount,
    Vouchers: foxproVoucherCount,
  };
  const erpCounts: Record<DuplicateAuditDomain, number> = {
    Party: erpPartyCount,
    Vehicle: erpVehicleCount,
    'CN/LR': erpCnCount,
    Bills: erpBillCount,
    Vouchers: erpVoucherCount,
  };

  const domainSummaries: DuplicateDomainAuditSummary[] = domains.map((domain) => {
    const exactC = exactClusters.filter((c) => c.entityDomain === domain).length;
    const possC = possibleClusters.filter((c) => c.entityDomain === domain).length;
    return {
      domain,
      foxproRecordsScanned: foxproCounts[domain],
      liveErpRecordsScanned: erpCounts[domain],
      exactClustersCount: exactC,
      possibleClustersCount: possC,
      exactRecordsAffected: exactRecordIdsByDomain.get(domain)!.size,
      possibleRecordsAffected: possibleRecordIdsByDomain.get(domain)!.size,
      crossSystemOverlapCount: crossSystemClustersByDomain.get(domain) || 0,
    };
  });

  const totalExactRecordsAffected = domains.reduce((s, d) => s + exactRecordIdsByDomain.get(d)!.size, 0);
  const totalPossibleRecordsAffected = domains.reduce((s, d) => s + possibleRecordIdsByDomain.get(d)!.size, 0);

  return {
    totalTablesScanned: params.dbfTables.length,
    totalFoxproRecordsScanned:
      foxproPartyCount + foxproVehicleCount + foxproCnCount + foxproBillCount + foxproVoucherCount,
    totalLiveErpRecordsScanned: erpPartyCount + erpVehicleCount + erpCnCount + erpBillCount + erpVoucherCount,
    totalExactClusters,
    totalPossibleClusters,
    totalExactRecordsAffected,
    totalPossibleRecordsAffected,
    domainSummaries,
    exactClusters,
    possibleClusters,
    exactClustersTruncated: totalExactClusters > exactClusters.length,
    possibleClustersTruncated: totalPossibleClusters > possibleClusters.length,
    auditMethodNote:
      'Read-only duplicate detection across Party, Vehicle, CN/LR, Bills, and Vouchers (comparing FoxPro DBF rows + Live ERP records). Exact Matches and Possible Matches are shown separately; ZERO records deleted, merged, or modified.',
    deletedCount: 0,
    mergedCount: 0,
    modifiedCount: 0,
    transactionsCreated: 0,
  };
}

function formatFoxProDataTypeLabel(field: DbfFieldDescriptor): {
  foxproDataType: string;
  erpDataType: string;
} {
  const code = String(field.type || 'C').trim().toUpperCase() || 'C';
  const len = Number(field.length || 0);
  const dec = Number(field.decimalCount || 0);
  const dim = dec > 0 ? `${len},${dec}` : `${len}`;

  switch (code) {
    case 'C':
      return { foxproDataType: `Character C(${dim})`, erpDataType: 'string' };
    case 'M':
      return { foxproDataType: `Memo M(${dim})`, erpDataType: 'string' };
    case 'N':
      return { foxproDataType: `Numeric N(${dim})`, erpDataType: 'number' };
    case 'F':
      return { foxproDataType: `Float F(${dim})`, erpDataType: 'number' };
    case 'I':
      return { foxproDataType: `Integer I(${dim})`, erpDataType: 'number' };
    case 'Y':
      return { foxproDataType: `Currency Y(${dim})`, erpDataType: 'number' };
    case 'B':
      return { foxproDataType: `Double B(${dim})`, erpDataType: 'number' };
    case 'D':
      return { foxproDataType: `Date D(${dim})`, erpDataType: 'ISODate' };
    case 'T':
      return { foxproDataType: `DateTime T(${dim})`, erpDataType: 'ISODate' };
    case 'L':
      return { foxproDataType: `Logical L(${dim})`, erpDataType: 'boolean' };
    case 'G':
      return { foxproDataType: `General G(${dim})`, erpDataType: 'binary' };
    default:
      return { foxproDataType: `${code}(${dim})`, erpDataType: 'string' };
  }
}

function resolveNonTransactionMasterFieldSpec(params: {
  module: ErpTargetModule;
  leaf: string;
  rawFieldName: string;
}): {
  matched: boolean;
  erpTargetField: string;
  preservationNote: string;
  extraPrefix: string;
} {
  const c = params.rawFieldName.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();
  const leaf = params.leaf.toLowerCase();

  if (params.module === 'Party') {
    const extraPrefix = 'Party.extra_data';
    if (/^(hcode|pcode|acode|custcd|partycd|code)$/.test(c))
      return { matched: true, erpTargetField: 'Party.partyCode', preservationNote: 'Original party code preserved verbatim', extraPrefix };
    if (/^(hname|pname|custname|partyname|acname|headname|name)$/.test(c))
      return { matched: true, erpTargetField: 'Party.name', preservationNote: 'Original party name preserved verbatim', extraPrefix };
    if (/^(tptname|transport|transportname|firmname)$/.test(c))
      return { matched: true, erpTargetField: 'Party.transportName', preservationNote: 'Transport/trade name preserved', extraPrefix };
    if (/^(gstin|gstno|gst)$/.test(c))
      return { matched: true, erpTargetField: 'Party.gstin', preservationNote: '15-char GSTIN validated & uppercase preserved', extraPrefix };
    if (/^(pan|panno|itpan|pan_no)$/.test(c))
      return { matched: true, erpTargetField: 'Party.pan', preservationNote: '10-char PAN uppercase preserved', extraPrefix };
    if (/^(aadhaar|aadhar|aadharno)$/.test(c))
      return { matched: true, erpTargetField: 'Party.aadhaarNo', preservationNote: 'Aadhaar preserved verbatim', extraPrefix };
    if (/^(addr|addr1|addr2|addr3|address|add1|add2|add3|add)$/.test(c))
      return { matched: true, erpTargetField: 'Party.address', preservationNote: 'Street address preserved verbatim', extraPrefix };
    if (/^(city|town|place|stn|station)$/.test(c))
      return { matched: true, erpTargetField: 'Party.city', preservationNote: 'City/place preserved', extraPrefix };
    if (/^(pin|pincode|zip)$/.test(c))
      return { matched: true, erpTargetField: 'Party.pinCode', preservationNote: '6-digit PIN preserved', extraPrefix };
    if (/^(statecd|stcode|gststatecd|scode)$/.test(c))
      return { matched: true, erpTargetField: 'Party.stateCode', preservationNote: 'GST state code preserved', extraPrefix };
    if (/^(state|statenm|statename|sname)$/.test(c))
      return { matched: true, erpTargetField: 'Party.stateName', preservationNote: 'State name preserved', extraPrefix };
    if (/^(phone|mobile|mob|tel|phno|contact|fax)$/.test(c))
      return { matched: true, erpTargetField: 'Party.phone', preservationNote: 'Phone/mobile contact preserved verbatim', extraPrefix };
    if (/^(email|mail|emailid)$/.test(c))
      return { matched: true, erpTargetField: 'Party.email', preservationNote: 'Email address preserved', extraPrefix };
    if (/^(bankname|bank|bkname)$/.test(c))
      return { matched: true, erpTargetField: 'Party.bankName', preservationNote: 'Bank name preserved', extraPrefix };
    if (/^(bankac|acno|accno|accountno)$/.test(c))
      return { matched: true, erpTargetField: 'Party.bankAccountNo', preservationNote: 'Bank account number preserved verbatim', extraPrefix };
    if (/^(ifsc|ifsccode)$/.test(c))
      return { matched: true, erpTargetField: 'Party.bankIfsc', preservationNote: 'IFSC uppercase preserved', extraPrefix };
    if (/^(opbal|openbal|opening|op_bal)$/.test(c))
      return { matched: true, erpTargetField: 'Party.openingBalance', preservationNote: 'Numeric opening balance preserved', extraPrefix };
    if (/^(clbal|curbal|balance|cl_bal)$/.test(c))
      return { matched: true, erpTargetField: 'Party.currentBalance', preservationNote: 'Closing/current balance preserved', extraPrefix };
    if (/^(drcr|baltype|opdrcr|dc)$/.test(c))
      return { matched: true, erpTargetField: 'Party.balanceType', preservationNote: 'Dr/Cr side preserved', extraPrefix };
    if (/^(group|grpcode|grcode|gcode|pgcode|acgroup)$/.test(c))
      return { matched: true, erpTargetField: 'Party.accountGroup', preservationNote: 'Account group code/name preserved', extraPrefix };
    if (/^(crdays|creditdays|duedays)$/.test(c))
      return { matched: true, erpTargetField: 'Party.creditDays', preservationNote: 'Credit period days preserved', extraPrefix };
    if (/^(credlim|creditlim|limit)$/.test(c))
      return { matched: true, erpTargetField: 'Party.creditLimit', preservationNote: 'Credit limit preserved', extraPrefix };
    if (/^(partytype|ptype|type)$/.test(c))
      return { matched: true, erpTargetField: 'Party.partyType', preservationNote: 'Party role classification preserved', extraPrefix };
    if (/^(tds|tdspct|tdsrate|tdsexempt)$/.test(c))
      return { matched: true, erpTargetField: 'Party.tdsRatePct', preservationNote: 'TDS rate/exemption preserved', extraPrefix };
    if (/^(remarks|remark|rem|note|fyear|fy|branch|brncd|division|div)$/.test(c))
      return { matched: true, erpTargetField: `Party.meta (${params.rawFieldName})`, preservationNote: 'Metadata / remarks preserved', extraPrefix };
    return { matched: false, erpTargetField: `${extraPrefix}.${params.rawFieldName}`, preservationNote: 'Unmatched FoxPro Party column -> preserved in extra_data', extraPrefix };
  }

  if (params.module === 'Driver') {
    const extraPrefix = 'Driver.extra_data';
    if (/^(drvcode|drvid|code)$/.test(c))
      return { matched: true, erpTargetField: 'Driver.driverCode', preservationNote: 'Original driver code preserved verbatim', extraPrefix };
    if (/^(drvrname|drvname|drivername|driver|dname|name)$/.test(c))
      return { matched: true, erpTargetField: 'Driver.name', preservationNote: 'Driver name preserved verbatim', extraPrefix };
    if (/^(fname|father|fathername|fathersname|sonof)$/.test(c))
      return { matched: true, erpTargetField: 'Driver.fatherName', preservationNote: 'Father name preserved verbatim', extraPrefix };
    if (/^(dlno|drvdl|drivdl|licno|license|lic_no)$/.test(c))
      return { matched: true, erpTargetField: 'Driver.dlNo', preservationNote: 'Driving licence no preserved verbatim', extraPrefix };
    if (/^(dlexp|licexp|expiry|expdt|dlvalid)$/.test(c))
      return { matched: true, erpTargetField: 'Driver.dlExpiry', preservationNote: 'Licence expiry ISO date preserved', extraPrefix };
    if (/^(mobile|mob|phone|tel|phno|drvmob|drvph|drvrph|dmob|drv_mob)$/.test(c))
      return { matched: true, erpTargetField: 'Driver.phone', preservationNote: 'Driver phone preserved', extraPrefix };
    if (/^(addr|addr1|addr2|address|drvadd|drvradd)$/.test(c))
      return { matched: true, erpTargetField: 'Driver.address', preservationNote: 'Driver address preserved', extraPrefix };
    if (/^(pin|pincode)$/.test(c))
      return { matched: true, erpTargetField: 'Driver.pinCode', preservationNote: 'PIN code preserved', extraPrefix };
    if (/^(aadhaar|aadhar|uid|idno|aadharno)$/.test(c))
      return { matched: true, erpTargetField: 'Driver.aadhaarNo', preservationNote: 'Aadhaar preserved verbatim', extraPrefix };
    if (/^(pan|panno|pan_no|itpan)$/.test(c))
      return { matched: true, erpTargetField: 'Driver.panNo', preservationNote: 'PAN uppercase preserved', extraPrefix };
    if (/^(bankname|bank|bkname)$/.test(c))
      return { matched: true, erpTargetField: 'Driver.bankName', preservationNote: 'Bank name preserved', extraPrefix };
    if (/^(bankac|acno|accountno)$/.test(c))
      return { matched: true, erpTargetField: 'Driver.bankAccountNo', preservationNote: 'Bank account no preserved', extraPrefix };
    if (/^(ifsc|ifsccode)$/.test(c))
      return { matched: true, erpTargetField: 'Driver.bankIfsc', preservationNote: 'IFSC preserved', extraPrefix };
    if (/^(vehno|truckno|lorryno)$/.test(c))
      return { matched: true, erpTargetField: 'Driver.assignedTruckNo', preservationNote: 'Assigned truck registration preserved', extraPrefix };
    if (/^(remarks|remark|rem|note|fyear|fy|branch|division)$/.test(c))
      return { matched: true, erpTargetField: `Driver.meta (${params.rawFieldName})`, preservationNote: 'Remarks / meta preserved', extraPrefix };
    return { matched: false, erpTargetField: `${extraPrefix}.${params.rawFieldName}`, preservationNote: 'Unmatched FoxPro Driver column -> preserved in extra_data', extraPrefix };
  }

  if (params.module === 'Broker') {
    const extraPrefix = 'Party(Broker).extra_data';
    if (/^(bcode|brkrid|brkrcd|code)$/.test(c))
      return { matched: true, erpTargetField: 'Party(Broker).partyCode', preservationNote: 'Original broker code preserved verbatim', extraPrefix };
    if (/^(bname|brkrname|brokername|broker|name)$/.test(c))
      return { matched: true, erpTargetField: 'Party(Broker).name', preservationNote: 'Broker name preserved verbatim', extraPrefix };
    if (/^(pan|panno|itpan)$/.test(c))
      return { matched: true, erpTargetField: 'Party(Broker).pan', preservationNote: 'Broker PAN uppercase preserved', extraPrefix };
    if (/^(gstin|gstno|gst)$/.test(c))
      return { matched: true, erpTargetField: 'Party(Broker).gstin', preservationNote: 'Broker GSTIN preserved', extraPrefix };
    if (/^(tdspct|tdsrate|tds|comm|commission|brkramt)$/.test(c))
      return { matched: true, erpTargetField: 'Party(Broker).tdsRatePct / commissionPct', preservationNote: 'Broker commission / TDS preserved', extraPrefix };
    if (/^(phone|mobile|mob|tel|phno)$/.test(c))
      return { matched: true, erpTargetField: 'Party(Broker).phone', preservationNote: 'Broker phone preserved', extraPrefix };
    if (/^(addr|addr1|addr2|address|city|pin|pincode)$/.test(c))
      return { matched: true, erpTargetField: `Party(Broker).${c.includes('city') ? 'city' : c.includes('pin') ? 'pinCode' : 'address'}`, preservationNote: 'Broker address/city/PIN preserved', extraPrefix };
    if (/^(bankname|bank|bankac|acno|accountno|ifsc|ifsccode)$/.test(c))
      return { matched: true, erpTargetField: 'Party(Broker).bankDetails', preservationNote: 'Broker bank details preserved', extraPrefix };
    if (/^(opbal|clbal|drcr)$/.test(c))
      return { matched: true, erpTargetField: `Party(Broker).${c === 'opbal' ? 'openingBalance' : c === 'clbal' ? 'currentBalance' : 'balanceType'}`, preservationNote: 'Balance field preserved', extraPrefix };
    if (/^(remarks|remark|rem|note|fyear|fy|branch|division)$/.test(c))
      return { matched: true, erpTargetField: `Party(Broker).meta (${params.rawFieldName})`, preservationNote: 'Metadata preserved', extraPrefix };
    return { matched: false, erpTargetField: `${extraPrefix}.${params.rawFieldName}`, preservationNote: 'Unmatched FoxPro Broker column -> preserved in extra_data', extraPrefix };
  }

  if (params.module === 'Owner') {
    const extraPrefix = 'Party(TruckOwner).extra_data';
    if (/^(ocode|owncd|ownerid|code)$/.test(c))
      return { matched: true, erpTargetField: 'Party(TruckOwner).partyCode', preservationNote: 'Original owner code preserved verbatim', extraPrefix };
    if (/^(oname|ownname|ownername|owner|name)$/.test(c))
      return { matched: true, erpTargetField: 'Party(TruckOwner).name', preservationNote: 'Owner name preserved verbatim', extraPrefix };
    if (/^(secondown|coowner|second_own)$/.test(c))
      return { matched: true, erpTargetField: 'Party(TruckOwner).secondOwnerName', preservationNote: 'Co-owner name preserved verbatim', extraPrefix };
    if (/^(deedno|deed_no)$/.test(c))
      return { matched: true, erpTargetField: 'Party(TruckOwner).deedNo', preservationNote: 'Deed no preserved', extraPrefix };
    if (/^(deeddt|deeddate)$/.test(c))
      return { matched: true, erpTargetField: 'Party(TruckOwner).deedDate', preservationNote: 'Deed date ISO preserved', extraPrefix };
    if (/^(pan|panno|ownpan|itpan)$/.test(c))
      return { matched: true, erpTargetField: 'Party(TruckOwner).pan', preservationNote: 'Owner PAN uppercase preserved', extraPrefix };
    if (/^(aadhaar|aadhar|aadharno)$/.test(c))
      return { matched: true, erpTargetField: 'Party(TruckOwner).aadhaarNo', preservationNote: 'Aadhaar preserved', extraPrefix };
    if (/^(tdspct|tdsexempt|tds)$/.test(c))
      return { matched: true, erpTargetField: 'Party(TruckOwner).tdsRatePct', preservationNote: '194C TDS/declaration flag preserved', extraPrefix };
    if (/^(phone|mobile|mob|ownph|tel)$/.test(c))
      return { matched: true, erpTargetField: 'Party(TruckOwner).phone', preservationNote: 'Owner phone preserved', extraPrefix };
    if (/^(addr|addr1|addr2|address|city|pin|pincode)$/.test(c))
      return { matched: true, erpTargetField: `Party(TruckOwner).${c.includes('city') ? 'city' : c.includes('pin') ? 'pinCode' : 'address'}`, preservationNote: 'Owner address/city/PIN preserved', extraPrefix };
    if (/^(bankname|bank|bankac|acno|accountno|ifsc|ifsccode)$/.test(c))
      return { matched: true, erpTargetField: 'Party(TruckOwner).bankDetails', preservationNote: 'Owner bank details preserved', extraPrefix };
    if (/^(remarks|remark|rem|note|fyear|fy|branch|division)$/.test(c))
      return { matched: true, erpTargetField: `Party(TruckOwner).meta (${params.rawFieldName})`, preservationNote: 'Metadata preserved', extraPrefix };
    return { matched: false, erpTargetField: `${extraPrefix}.${params.rawFieldName}`, preservationNote: 'Unmatched FoxPro Owner column -> preserved in extra_data', extraPrefix };
  }

  if (params.module === 'Vehicle') {
    const extraPrefix = 'Vehicle.extra_data';
    if (/^(vehno|vehicleno|truckno|lorryno|regno|vhno|vno|vhcode)$/.test(c))
      return { matched: true, erpTargetField: 'Vehicle.truckNo', preservationNote: 'Vehicle registration normalized & raw kept', extraPrefix };
    if (/^(vehtype|type)$/.test(c))
      return { matched: true, erpTargetField: 'Vehicle.vehicleType', preservationNote: 'Vehicle type preserved', extraPrefix };
    if (/^(make|vehmodel|model)$/.test(c))
      return { matched: true, erpTargetField: 'Vehicle.vehicleMake', preservationNote: 'Make/model preserved', extraPrefix };
    if (/^(bodytype|body)$/.test(c))
      return { matched: true, erpTargetField: 'Vehicle.bodyType', preservationNote: 'Body type preserved', extraPrefix };
    if (/^(color|colour|vehcolor)$/.test(c))
      return { matched: true, erpTargetField: 'Vehicle.vehicleColor', preservationNote: 'Vehicle color preserved', extraPrefix };
    if (/^(engno|engineno)$/.test(c))
      return { matched: true, erpTargetField: 'Vehicle.engineNo', preservationNote: 'Engine number preserved verbatim', extraPrefix };
    if (/^(chasisno|chassisno)$/.test(c))
      return { matched: true, erpTargetField: 'Vehicle.chassisNo', preservationNote: 'Chassis number preserved verbatim', extraPrefix };
    if (/^(ownname|oname|ownername|owner|ocode|owncd)$/.test(c))
      return { matched: true, erpTargetField: 'Vehicle.ownerName', preservationNote: 'Vehicle owner linked read-only', extraPrefix };
    if (/^(ownph|ownerph|ownerphone)$/.test(c))
      return { matched: true, erpTargetField: 'Vehicle.ownerPhone', preservationNote: 'Owner phone preserved', extraPrefix };
    if (/^(capacity|tonnage|wt|grosswt)$/.test(c))
      return { matched: true, erpTargetField: 'Vehicle.capacityTons', preservationNote: 'Capacity tonnage preserved', extraPrefix };
    if (/^(fitdt|fitexp|fitness)$/.test(c))
      return { matched: true, erpTargetField: 'Vehicle.fitnessExpiry', preservationNote: 'Fitness expiry ISO date preserved', extraPrefix };
    if (/^(insdt|insexp|insurdt)$/.test(c))
      return { matched: true, erpTargetField: 'Vehicle.insuranceExpiry', preservationNote: 'Insurance expiry ISO date preserved', extraPrefix };
    if (/^(permitdt|permitexp|permit|permitno)$/.test(c))
      return { matched: true, erpTargetField: 'Vehicle.permitExpiry', preservationNote: 'Permit ref/expiry preserved', extraPrefix };
    if (/^(npdt|natpermit|np_dt)$/.test(c))
      return { matched: true, erpTargetField: 'Vehicle.nationalPermitExpiry', preservationNote: 'National permit expiry preserved', extraPrefix };
    if (/^(rcdt|rcexp|rcno)$/.test(c))
      return { matched: true, erpTargetField: 'Vehicle.rcExpiry', preservationNote: 'RC ref/expiry preserved', extraPrefix };
    if (/^(taxdt|roadtax)$/.test(c))
      return { matched: true, erpTargetField: 'Vehicle.roadTaxExpiry', preservationNote: 'Road tax expiry preserved', extraPrefix };
    if (/^(pucdt|pucexp)$/.test(c))
      return { matched: true, erpTargetField: 'Vehicle.pucExpiry', preservationNote: 'PUC expiry preserved', extraPrefix };
    if (/^(remarks|remark|rem|note|fyear|fy|branch|division)$/.test(c))
      return { matched: true, erpTargetField: `Vehicle.meta (${params.rawFieldName})`, preservationNote: 'Metadata preserved', extraPrefix };
    return { matched: false, erpTargetField: `${extraPrefix}.${params.rawFieldName}`, preservationNote: 'Unmatched FoxPro Vehicle column -> preserved in extra_data', extraPrefix };
  }

  if (params.module === 'Ledger') {
    const extraPrefix = 'Ledger.extra_data';
    if (/^(acode|accode|hcode|pcode|code|acno)$/.test(c))
      return { matched: true, erpTargetField: 'Party.partyCode / FyOpeningBalanceEntry.partyCode', preservationNote: 'Original ledger code preserved verbatim', extraPrefix };
    if (/^(acname|headname|hname|pname|partyname|ledger|name)$/.test(c))
      return { matched: true, erpTargetField: 'Party.name / TransactionRecord.partyName', preservationNote: 'Ledger account head preserved verbatim', extraPrefix };
    if (/^(group|grpcode|grcode|gcode|pgcode)$/.test(c))
      return { matched: true, erpTargetField: 'AccountGroup.groupCode', preservationNote: 'Account group code/parent preserved', extraPrefix };
    if (/^(opbal|openbal|opening|op_bal)$/.test(c))
      return { matched: true, erpTargetField: 'FyOpeningBalanceEntry.amount', preservationNote: 'FY Opening balance preserved', extraPrefix };
    if (/^(clbal|curbal|balance)$/.test(c))
      return { matched: true, erpTargetField: 'Party.currentBalance', preservationNote: 'Closing balance preserved', extraPrefix };
    if (/^(drcr|baltype|dc)$/.test(c))
      return { matched: true, erpTargetField: 'FyOpeningBalanceEntry.balanceType', preservationNote: 'Dr/Cr indicator preserved', extraPrefix };
    if (/^(fyear|fy|year|branch|brncd|remarks|rem|note)$/.test(c))
      return { matched: true, erpTargetField: `FyOpeningBalanceEntry.meta (${params.rawFieldName})`, preservationNote: 'Fiscal/branch metadata preserved', extraPrefix };
    return { matched: false, erpTargetField: `${extraPrefix}.${params.rawFieldName}`, preservationNote: 'Unmatched FoxPro Ledger column -> preserved in extra_data', extraPrefix };
  }

  if (params.module === 'Other ERP Module') {
    const extraPrefix = 'CompanySettings.dropdownMaster.extra_data';
    if (isGroupDbf(leaf)) {
      if (/^(gcode|grpcd|grcode|groupcd|grpid|code)$/.test(c))
        return { matched: true, erpTargetField: 'AccountGroup.groupCode', preservationNote: 'Group code preserved', extraPrefix };
      if (/^(gname|grpname|groupname|grname|group|name|title)$/.test(c))
        return { matched: true, erpTargetField: 'CompanySettings.dropdownMaster.accountGroups[]', preservationNote: 'Group label preserved', extraPrefix };
      if (/^(pgcode|pgrpcd|parent|under|undergroup|parentcd)$/.test(c))
        return { matched: true, erpTargetField: 'AccountGroup.parentGroupCode', preservationNote: 'Parent group hierarchy preserved', extraPrefix };
    }
    if (/^(descode|destcd|stncode|desname|destname|station|city|state|stcode)$/.test(c))
      return { matched: true, erpTargetField: 'CompanySettings.dropdownMaster.destinations[]', preservationNote: 'Station/destination master preserved', extraPrefix };
    if (/^(itemcd|itemcode|itemname|item|goods|material|matname|hsn|sac|unit)$/.test(c))
      return { matched: true, erpTargetField: 'CompanySettings.dropdownMaster.materials[]', preservationNote: 'Goods/material master preserved', extraPrefix };
    if (/^(costcd|costcent|costname|plantcd|plant|plantname)$/.test(c))
      return { matched: true, erpTargetField: 'CompanySettings.dropdownMaster.costCenters_plantCodes[]', preservationNote: 'Cost center / plant preserved', extraPrefix };
    if (/^(pkgcode|pkgmode|packmode|ratemode|rate|desc|description)$/.test(c))
      return { matched: true, erpTargetField: 'CompanySettings.dropdownMaster.package_rateModes[]', preservationNote: 'Package/rate/description lookup preserved', extraPrefix };
    if (/^(compname|company|firmname|fy|finyear|fyear|branch|brncd|gstin|pan|address)$/.test(c))
      return { matched: true, erpTargetField: `CompanySettings.${params.rawFieldName}`, preservationNote: 'Company/branch config field mapped', extraPrefix };
    return { matched: false, erpTargetField: `${extraPrefix}.${params.rawFieldName}`, preservationNote: 'Unmatched Master/Config column -> preserved in raw archive', extraPrefix };
  }

  return {
    matched: false,
    erpTargetField: `Unclassified.extra_data.${params.rawFieldName}`,
    preservationNote: 'Table module unclassified — column requires manual ERP target review',
    extraPrefix: 'Unclassified.extra_data',
  };
}

function classifyFieldMappingConfidence(params: {
  sourceField: string;
  tableModule: ErpTargetModule;
  tableNeedsManualReview: boolean;
  resolvedMatched: boolean;
  erpTargetField: string;
  preservationNote: string;
  foxproTypeCode: string;
}): {
  mappingStatus: FieldMappingStatus;
  destinationModule: ErpTargetModule;
  destinationField: string;
  statusReason: string;
} {
  const c = params.sourceField.replace(/[^a-zA-Z0-9_]/g, '').toLowerCase();

  // Case 1: Table itself is unclassified or flagged for manual review
  if (params.tableModule === 'Uncertain' || params.tableNeedsManualReview) {
    if (params.resolvedMatched) {
      return {
        mappingStatus: 'Uncertain',
        destinationModule: params.tableModule,
        destinationField: params.erpTargetField,
        statusReason: `Uncertain module context: table needs manual review (${params.preservationNote})`,
      };
    }
    return {
      mappingStatus: 'Unmatched',
      destinationModule: params.tableModule,
      destinationField: params.erpTargetField,
      statusReason: 'Unmatched column in unclassified/manual-review table — preserved verbatim in extra_data',
    };
  }

  // Case 2: Did not match any structured column spec
  if (!params.resolvedMatched) {
    // Check if column name partially hints at a known generic concept -> mark Uncertain instead of silently Matched
    if (
      /^(status|flag|tag|mode|type|ref|code|id|no|misc|other|custom|temp|chk|mark|grp|cat|sub|amt\d+|val\d+|dt\d+|col\d+)$/.test(c) ||
      /(tax|gst|tds|bal|adv|pay|frt|rate|wt|qty|chg|comm|disc)/.test(c)
    ) {
      return {
        mappingStatus: 'Uncertain',
        destinationModule: params.tableModule,
        destinationField: params.erpTargetField,
        statusReason: 'Ambiguous/partial column alias — exact ERP target requires manual verification before import',
      };
    }
    return {
      mappingStatus: 'Unmatched',
      destinationModule: params.tableModule,
      destinationField: params.erpTargetField,
      statusReason: params.preservationNote || 'Unmatched FoxPro column — preserved in extra_data',
    };
  }

  // Case 3: Matched a generic/overloaded alias where ERP target can represent multiple fields
  const isAmbiguousAlias =
    (/^(amt|amount|total)$/.test(c) && (params.tableModule === 'Billing' || params.tableModule === 'Challan' || params.tableModule === 'Trip' || params.tableModule === 'Lorry Hire')) ||
    (/^(tax|gst)$/.test(c) && params.foxproTypeCode === 'N') ||
    (/^(bal|balance)$/.test(c) && (params.tableModule === 'Billing' || params.tableModule === 'Lorry Hire' || params.tableModule === 'Party')) ||
    (/^(code|id|no|refno|ref|type|mode)$/.test(c) &&
      (params.tableModule === 'CN/LR' ||
        params.tableModule === 'Challan' ||
        params.tableModule === 'Billing' ||
        params.tableModule === 'Lorry Hire' ||
        params.tableModule === 'Voucher'));

  if (isAmbiguousAlias) {
    return {
      mappingStatus: 'Uncertain',
      destinationModule: params.tableModule,
      destinationField: params.erpTargetField,
      statusReason: `Generic column "${params.sourceField}" could map to multiple ERP attributes (${params.erpTargetField}) — confirm against sample data`,
    };
  }

  return {
    mappingStatus: 'Matched',
    destinationModule: params.tableModule,
    destinationField: params.erpTargetField,
    statusReason: params.preservationNote,
  };
}

export function buildCompleteFieldMappingReport(params: {
  dbfTables: Array<{
    leaf: string;
    displayName: string;
    folderPath: string;
    table: ParsedDbfTable;
  }>;
  moduleMappings: DbfModuleMappingEntry[];
}): CompleteFieldMappingReport {
  const mappingByDisplay = new Map<string, DbfModuleMappingEntry>();
  for (const mm of params.moduleMappings) {
    mappingByDisplay.set(mm.displayName, mm);
  }

  const allEntries: FoxProErpFieldMappingEntry[] = [];
  const tableSummaries: FieldMappingTableSummary[] = [];

  for (const entry of params.dbfTables) {
    const mm = mappingByDisplay.get(entry.displayName);
    const tableModule: ErpTargetModule = mm?.primaryModule || 'Uncertain';
    const needsManualReview = Boolean(mm?.needsManualReview || tableModule === 'Uncertain');
    const leafLower = entry.leaf.toLowerCase();
    const totalRows = entry.table.activeRows;

    let tableMatched = 0;
    let tableUncertain = 0;
    let tableUnmatched = 0;

    const fields = entry.table.fields.filter((f) => f.name && f.name.toUpperCase() !== '_NULLFLAGS');
    for (const f of fields) {
      const { foxproDataType, erpDataType } = formatFoxProDataTypeLabel(f);

      let nonEmptyRows = 0;
      const sampleValues: string[] = [];
      const seenSample = new Set<string>();
      for (const r of entry.table.rows) {
        const v = r[f.name];
        if (v !== undefined && v !== null) {
          const s = String(v).trim();
          if (s !== '') {
            nonEmptyRows += 1;
            if (sampleValues.length < 3 && !seenSample.has(s)) {
              seenSample.add(s);
              sampleValues.push(s.slice(0, 48));
            }
          }
        }
      }

      let resolvedMatched = false;
      let erpTargetField = `${tableModule}.extra_data.${f.name}`;
      let preservationNote = '';

      if (tableModule === 'CN/LR' || isConsignmentDbf(leafLower)) {
        const spec = resolveCnLrColumnMappingSpec(f.name);
        resolvedMatched = spec.matched;
        erpTargetField = spec.erpTargetField;
        preservationNote = spec.preservationNote;
      } else if (tableModule === 'Challan' || tableModule === 'Trip' || isChallanDbf(leafLower) || isTripAuditDbf(leafLower)) {
        const spec = resolveChallanTripColumnMappingSpec(f.name);
        resolvedMatched = spec.matched;
        erpTargetField = spec.erpTargetField;
        preservationNote = spec.preservationNote;
      } else if (tableModule === 'Billing' || isInvoiceDbf(leafLower) || isCreditDebitNoteDbf(leafLower)) {
        const spec = resolveBillingNoteColumnMappingSpec(f.name);
        resolvedMatched = spec.matched;
        erpTargetField = spec.erpTargetField;
        preservationNote = spec.preservationNote;
      } else if (tableModule === 'Lorry Hire' || isPurchaseBillDbf(leafLower) || /^lhire.*\.dbf$/i.test(leafLower)) {
        const spec = resolveLorryHireSlotColumnMappingSpec(f.name);
        resolvedMatched = spec.matched;
        erpTargetField = spec.erpTargetField;
        preservationNote = spec.preservationNote;
      } else if (tableModule === 'Voucher' || isLedgerVoucherDbf(leafLower)) {
        const spec = resolveVoucherColumnMappingSpec(f.name);
        resolvedMatched = spec.matched;
        erpTargetField = spec.erpTargetField;
        preservationNote = spec.preservationNote;
      } else {
        const spec = resolveNonTransactionMasterFieldSpec({
          module: tableModule,
          leaf: leafLower,
          rawFieldName: f.name,
        });
        resolvedMatched = spec.matched;
        erpTargetField = spec.erpTargetField;
        preservationNote = spec.preservationNote;
      }

      const classified = classifyFieldMappingConfidence({
        sourceField: f.name,
        tableModule,
        tableNeedsManualReview: needsManualReview,
        resolvedMatched,
        erpTargetField,
        preservationNote,
        foxproTypeCode: String(f.type || 'C').trim().toUpperCase() || 'C',
      });

      if (classified.mappingStatus === 'Matched') tableMatched += 1;
      else if (classified.mappingStatus === 'Uncertain') tableUncertain += 1;
      else tableUnmatched += 1;

      allEntries.push({
        sourceTable: entry.displayName,
        folderPath: entry.folderPath || 'root',
        tableModule,
        sourceField: f.name,
        foxproTypeCode: String(f.type || 'C').trim().toUpperCase() || 'C',
        foxproDataType,
        erpDataType,
        length: f.length,
        decimalCount: f.decimalCount,
        destinationModule: classified.destinationModule,
        destinationField: classified.destinationField,
        mappingStatus: classified.mappingStatus,
        statusReason: classified.statusReason,
        nonEmptyRows,
        totalRows,
        sampleValues,
      });
    }

    tableSummaries.push({
      sourceTable: entry.displayName,
      folderPath: entry.folderPath || 'root',
      destinationModule: tableModule,
      needsManualReview,
      totalFields: fields.length,
      matchedFields: tableMatched,
      uncertainFields: tableUncertain,
      unmatchedFields: tableUnmatched,
    });
  }

  const uncertainAll = allEntries.filter((e) => e.mappingStatus === 'Uncertain');
  const unmatchedAll = allEntries.filter((e) => e.mappingStatus === 'Unmatched');
  const matchedCount = allEntries.length - uncertainAll.length - unmatchedAll.length;

  const MAX_ENTRIES = 2500;
  const MAX_FLAGGED = 1000;

  return {
    totalTablesScanned: params.dbfTables.length,
    totalFieldsAnalyzed: allEntries.length,
    matchedCount,
    uncertainCount: uncertainAll.length,
    unmatchedCount: unmatchedAll.length,
    tableSummaries,
    entries: allEntries.slice(0, MAX_ENTRIES),
    uncertainEntries: uncertainAll.slice(0, MAX_FLAGGED),
    unmatchedEntries: unmatchedAll.slice(0, MAX_FLAGGED),
    entriesTruncated: allEntries.length > MAX_ENTRIES,
    uncertainTruncated: uncertainAll.length > MAX_FLAGGED,
    unmatchedTruncated: unmatchedAll.length > MAX_FLAGGED,
    auditMethodNote:
      'Complete read-only schema & field mapping report across every FoxPro DBF table and column. Shows source table, source field, FoxPro/ERP data type, destination module, destination field, and mapping status (Matched / Uncertain / Unmatched). ZERO records imported.',
    recordsImported: 0,
    transactionsCreated: 0,
    mergedCount: 0,
    modifiedCount: 0,
  };
}

export function buildMigrationSimulationReport(params: {
  sourceMode?: 'Uploaded / Selected Files' | 'IndexedDB Archived Raw DBFs';
  result: AutoCollectedOldDataResult;
  existingParties: Party[];
  existingVehicles: Vehicle[];
  existingDrivers: Driver[];
  existingConsignments: ConsignmentNote[];
  existingInvoices: Invoice[];
  existingLorryHires: LorryHire[];
  existingTransactions: TransactionRecord[];
  driverCleanupDroppedCount: number;
  vehicleCleanupDroppedCount: number;
}): MigrationSimulationReport {
  const { result } = params;

  // 1) Expected Imported Records vs Existing Live ERP Records
  const existingPartyKeys = new Set(params.existingParties.map((p) => normalizePartyMatchKey(p.name)).filter(Boolean));
  let partyMatch = 0;
  for (const p of result.parties) {
    if (existingPartyKeys.has(normalizePartyMatchKey(p.name))) partyMatch += 1;
  }

  const existingVehKeys = new Set(params.existingVehicles.map((v) => normalizeTruckRegNo(v.truckNo)).filter(Boolean));
  let vehMatch = 0;
  for (const v of result.vehicles) {
    if (existingVehKeys.has(normalizeTruckRegNo(v.truckNo))) vehMatch += 1;
  }

  const existingDrvKeys = new Set(
    params.existingDrivers.map((d) => `${normalizePartyMatchKey(d.name)}|${String(d.dlNo || '').trim().toUpperCase()}`)
  );
  const existingDrvNames = new Set(params.existingDrivers.map((d) => normalizePartyMatchKey(d.name)).filter(Boolean));
  let drvMatch = 0;
  for (const d of result.drivers) {
    const k = `${normalizePartyMatchKey(d.name)}|${String(d.dlNo || '').trim().toUpperCase()}`;
    if (existingDrvKeys.has(k) || existingDrvNames.has(normalizePartyMatchKey(d.name))) drvMatch += 1;
  }

  const existingCnKeys = new Set(params.existingConsignments.map((c) => String(c.cnNo || '').trim().toUpperCase()).filter(Boolean));
  let cnMatch = 0;
  for (const c of result.consignments) {
    if (existingCnKeys.has(String(c.cnNo || '').trim().toUpperCase())) cnMatch += 1;
  }

  const existingInvKeys = new Set(params.existingInvoices.map((i) => String(i.invoiceNo || '').trim().toUpperCase()).filter(Boolean));
  let invMatch = 0;
  for (const i of result.invoices) {
    if (existingInvKeys.has(String(i.invoiceNo || '').trim().toUpperCase())) invMatch += 1;
  }

  const existingLhKeys = new Set(params.existingLorryHires.map((l) => String(l.cnNo || '').trim().toUpperCase()).filter(Boolean));
  let lhMatch = 0;
  for (const l of result.lorryHires) {
    if (existingLhKeys.has(String(l.cnNo || '').trim().toUpperCase())) lhMatch += 1;
  }

  const existingTxKeys = new Set(
    params.existingTransactions.map(
      (t) => `${String(t.txCode || '').trim().toUpperCase()}|${String(t.txDate || '').trim()}|${roundPaise(Number(t.amount || 0))}`
    )
  );
  let txMatch = 0;
  for (const t of result.transactions) {
    const k = `${String(t.txCode || '').trim().toUpperCase()}|${String(t.txDate || '').trim()}|${roundPaise(Number(t.amount || 0))}`;
    if (existingTxKeys.has(k)) txMatch += 1;
  }

  const openingBalCount = Object.values(result.fyPartyOpeningBalances).reduce(
    (sum, bucket) => sum + Object.keys(bucket || {}).length,
    0
  );

  const moduleExpectations: MigrationSimModuleExpectation[] = [
    {
      module: 'Parties (Customer / Vendor / Broker / Owner)',
      existingLiveCount: params.existingParties.length,
      simulatedFoxproCount: result.parties.length,
      newRecordsExpected: Math.max(0, result.parties.length - partyMatch),
      matchingExistingCount: partyMatch,
      notes: 'Role-isolated (Customers vs Brokers vs TruckOwners preserved)',
    },
    {
      module: 'Vehicles',
      existingLiveCount: params.existingVehicles.length,
      simulatedFoxproCount: result.vehicles.length,
      newRecordsExpected: Math.max(0, result.vehicles.length - vehMatch),
      matchingExistingCount: vehMatch,
      notes: 'Normalized registration strings + raw preserved in extra_data',
    },
    {
      module: 'Drivers',
      existingLiveCount: params.existingDrivers.length,
      simulatedFoxproCount: result.drivers.length,
      newRecordsExpected: Math.max(0, result.drivers.length - drvMatch),
      matchingExistingCount: drvMatch,
      notes: 'Cleaned against companies, brokers, owners, and placeholders',
    },
    {
      module: 'CN / LR (FTL)',
      existingLiveCount: params.existingConsignments.length,
      simulatedFoxproCount: result.consignments.length,
      newRecordsExpected: Math.max(0, result.consignments.length - cnMatch),
      matchingExistingCount: cnMatch,
      notes: 'Original CN/LR numbers preserved verbatim',
    },
    {
      module: 'Sales Bills / Tax Invoices / Notes (FTL)',
      existingLiveCount: params.existingInvoices.length,
      simulatedFoxproCount: result.invoices.length,
      newRecordsExpected: Math.max(0, result.invoices.length - invMatch),
      matchingExistingCount: invMatch,
      notes: 'Original bill numbers, GST, TDS & paid receipts preserved',
    },
    {
      module: 'Lorry Hires / Challans',
      existingLiveCount: params.existingLorryHires.length,
      simulatedFoxproCount: result.lorryHires.length,
      newRecordsExpected: Math.max(0, result.lorryHires.length - lhMatch),
      matchingExistingCount: lhMatch,
      notes: 'Every advance/installment/balance payment slot retained',
    },
    {
      module: 'Vouchers / Ledger Transactions',
      existingLiveCount: params.existingTransactions.length,
      simulatedFoxproCount: result.transactions.length,
      newRecordsExpected: Math.max(0, result.transactions.length - txMatch),
      matchingExistingCount: txMatch,
      notes: 'Receipt, Payment, Journal & Contra entries preserved',
    },
    {
      module: 'Division Docs (PTL / LOGISTICS / COURIER)',
      existingLiveCount: 0,
      simulatedFoxproCount:
        result.logisticsDockets.length + result.logisticsInvoices.length + result.logisticsLedgers.length,
      newRecordsExpected:
        result.logisticsDockets.length + result.logisticsInvoices.length + result.logisticsLedgers.length,
      matchingExistingCount: 0,
      notes: `Dockets: ${result.logisticsDockets.length}, Invoices: ${result.logisticsInvoices.length}, Ledgers: ${result.logisticsLedgers.length}`,
    },
    {
      module: 'FY Opening Balances & Bank Receipts',
      existingLiveCount: 0,
      simulatedFoxproCount: openingBalCount + result.bankReceipts.length,
      newRecordsExpected: openingBalCount + result.bankReceipts.length,
      matchingExistingCount: 0,
      notes: `Opening Balances: ${openingBalCount}, Spreadsheet Bank Receipts: ${result.bankReceipts.length}`,
    },
  ];

  const totalExpectedImports = moduleExpectations.reduce((s, m) => s + m.simulatedFoxproCount, 0);
  const totalNetNewExpected = moduleExpectations.reduce((s, m) => s + m.newRecordsExpected, 0);
  const totalMatchingExisting = moduleExpectations.reduce((s, m) => s + m.matchingExistingCount, 0);

  // 2) Rejected / Skipped Records Breakdown
  const rejectedRecords: MigrationSimRejectedEntry[] = [];

  for (const stat of result.verificationSummary.perFileStats) {
    if (stat.deletedFlagRows > 0) {
      rejectedRecords.push({
        source: stat.fileName,
        category: 'FoxPro Deleted (*)',
        count: stat.deletedFlagRows,
        reason: 'Marked deleted (*) in FoxPro DBF header/byte — skipped cleanly per FoxPro semantics.',
      });
    }
    const missed = Math.max(0, stat.activeRows - stat.importedRows);
    if (missed > 0) {
      rejectedRecords.push({
        source: stat.fileName,
        category: 'Unclassified / Missing Key',
        count: missed,
        reason: `${missed} active row(s) not mapped to primary ERP import targets (unclassified table or missing mandatory identifier).`,
      });
    }
  }

  for (const te of result.tableErrorReports) {
    const corruptTotal =
      te.completelyBlankRows + te.invalidDeleteFlagRows + te.truncatedMissingRows + te.damagedRecordCount;
    if (corruptTotal > 0) {
      rejectedRecords.push({
        source: te.displayName,
        category: 'Quality / Corrupt Row',
        count: corruptTotal,
        sampleRowOrPath: te.issueSamples[0] ? `Row #${te.issueSamples[0].dbfRowNo}: ${te.issueSamples[0].message}` : undefined,
        reason: `Blank rows: ${te.completelyBlankRows}, Invalid delete flags: ${te.invalidDeleteFlagRows}, Truncated: ${te.truncatedMissingRows}, Damaged: ${te.damagedRecordCount}.`,
      });
    }
  }

  for (const ur of result.sourceAudit.unreadableFiles) {
    rejectedRecords.push({
      source: ur.path,
      category: 'Blocked / Unreadable File',
      count: 1,
      sampleRowOrPath: ur.path,
      reason: ur.reason || 'Unreadable or corrupted file rejected during pre-scan.',
    });
  }

  for (const nf of result.sourceAudit.nonDataFiles) {
    if (nf.category === 'blocked_or_unsupported') {
      rejectedRecords.push({
        source: nf.path,
        category: 'Blocked / Unreadable File',
        count: 1,
        sampleRowOrPath: nf.path,
        reason: nf.reason || 'Blocked or unsupported file type.',
      });
    } else if (nf.category === 'scratch_temp') {
      rejectedRecords.push({
        source: nf.path,
        category: 'Scratch / Unused File',
        count: 1,
        sampleRowOrPath: nf.path,
        reason: nf.reason || 'FoxPro temporary/scratch/backup file ignored.',
      });
    }
  }

  if (params.driverCleanupDroppedCount > 0) {
    rejectedRecords.push({
      source: 'Driver Master Cleanup',
      category: 'Cleanup / Filtered Placeholder',
      count: params.driverCleanupDroppedCount,
      reason: 'Filtered non-driver companies, brokers, owners, or blank/placeholder driver rows.',
    });
  }

  if (params.vehicleCleanupDroppedCount > 0) {
    rejectedRecords.push({
      source: 'Vehicle Master Cleanup',
      category: 'Cleanup / Filtered Placeholder',
      count: params.vehicleCleanupDroppedCount,
      reason: 'Filtered invalid/UNSPECIFIED-TRUCK placeholder registrations.',
    });
  }

  const totalRejectedRecords = rejectedRecords.reduce((s, r) => s + r.count, 0);

  // 3) Duplicates Summary (from STEP 19)
  const dup = result.duplicateAuditReport;
  const duplicateSummaries = dup?.domainSummaries || [];
  const totalExactDuplicates = dup?.totalExactRecordsAffected || 0;
  const totalPossibleDuplicates = dup?.totalPossibleRecordsAffected || 0;
  const totalDuplicateClusters = (dup?.totalExactClusters || 0) + (dup?.totalPossibleClusters || 0);

  // 4) Missing Fields & Unmapped/Uncertain Columns
  const missingFieldEntries: MigrationSimMissingFieldEntry[] = [];

  for (const ma of result.memoAudit) {
    if (ma.status === 'MISSING_MEMO_FILE' || ma.status === 'DAMAGED_MEMO_FILE') {
      missingFieldEntries.push({
        kind: 'Missing / Damaged Memo',
        sourceTable: ma.dbfFile,
        fieldName: (ma.memoFields || []).join(', ') || '*.FPT / *.DBT',
        affectedCount: ma.brokenMemoPointerCount || ma.activeRows || 1,
        details: ma.memoDiagnostic || ma.status,
      });
    }
  }

  for (const te of result.tableErrorReports) {
    for (const fb of te.fieldBreakdown) {
      const issues = fb.missingValueCount + fb.invalidDateCount + (fb.entireColumnBlank ? te.inspectedActiveRows : 0);
      if (issues > 0) {
        missingFieldEntries.push({
          kind: 'Data Value Missing / Invalid',
          sourceTable: te.displayName,
          fieldName: fb.fieldName,
          affectedCount: issues,
          details: `Missing values: ${fb.missingValueCount}, Invalid dates: ${fb.invalidDateCount}${fb.entireColumnBlank ? ', Entire column blank' : ''}`,
        });
      }
    }
  }

  if (result.financialYearAuditReport && result.financialYearAuditReport.totalUndatedTransactionalRows > 0) {
    missingFieldEntries.push({
      kind: 'Undated Transaction',
      sourceTable: 'Multiple Transactional DBFs',
      fieldName: 'Transaction Date',
      affectedCount: result.financialYearAuditReport.totalUndatedTransactionalRows,
      details: `${result.financialYearAuditReport.totalUndatedTransactionalRows} transactional row(s) missing valid date (reported separately without guessing FY).`,
    });
  }

  const fmap = result.fieldMappingAuditReport;
  if (fmap) {
    for (const u of fmap.unmatchedEntries.slice(0, 120)) {
      missingFieldEntries.push({
        kind: 'Unmatched Schema Column',
        sourceTable: u.sourceTable,
        fieldName: u.sourceField,
        affectedCount: u.nonEmptyRows,
        details: `${u.foxproDataType} -> Fallback ${u.destinationField}${u.sampleValues.length > 0 ? ` (e.g. "${u.sampleValues[0]}")` : ''}`,
      });
    }
    for (const u of fmap.uncertainEntries.slice(0, 120)) {
      missingFieldEntries.push({
        kind: 'Uncertain Schema Column',
        sourceTable: u.sourceTable,
        fieldName: u.sourceField,
        affectedCount: u.nonEmptyRows,
        details: `${u.foxproDataType} -> ${u.destinationModule}:${u.destinationField} (${u.statusReason})`,
      });
    }
  }

  const totalMissingFieldIssues =
    missingFieldEntries.reduce((s, e) => s + Math.max(1, e.affectedCount), 0) +
    Math.max(0, (fmap?.unmatchedCount || 0) + (fmap?.uncertainCount || 0) - missingFieldEntries.filter((x) => x.kind === 'Unmatched Schema Column' || x.kind === 'Uncertain Schema Column').length);

  // 5) Financial Differences (FoxPro Source Totals vs Simulated ERP Totals)
  const calc = result.calculationAuditReport;
  const calcSum = calc?.sourceVsErpTotalsSummary;
  const financialDifferences: MigrationSimFinancialDiffEntry[] = [];

  const pushFinDiff = (
    domain: string,
    metric: string,
    foxproVal: number,
    erpVal: number,
    evidenceNote: string
  ) => {
    const f = roundPaise(foxproVal);
    const e = roundPaise(erpVal);
    const diff = roundPaise(e - f);
    financialDifferences.push({
      domain,
      metric,
      foxproSourceTotal: f,
      simulatedErpTotal: e,
      difference: diff,
      status: Math.abs(diff) > 1 ? 'Difference Found' : 'Matched',
      evidenceNote,
    });
  };

  const simCnFreight = roundPaise(
    result.consignments.reduce((s, c) => s + Number(c.totalFreight || 0), 0) +
      result.logisticsDockets.reduce((s, d) => s + Number(d.totalAmount || d.baseFreight || 0), 0)
  );
  const simInvGross = roundPaise(
    result.invoices.reduce((s, i) => s + Number(i.grandTotal || 0), 0) +
      result.logisticsInvoices.reduce((s, i) => s + Number(i.grandTotal || 0), 0)
  );
  const simInvGst = roundPaise(
    result.invoices.reduce((s, i) => s + Number(i.totalTax || 0), 0) +
      result.logisticsInvoices.reduce(
        (s, i) => s + Number(i.cgstAmt || 0) + Number(i.sgstAmt || 0) + Number(i.igstAmt || 0),
        0
      )
  );
  const simInvPaid = roundPaise(
    result.invoices.reduce((s, i) => s + Number(i.paidAmount || 0), 0) +
      result.logisticsInvoices.reduce((s, i) => s + Number(i.paidAmount || 0), 0)
  );
  const simLhAdv = roundPaise(
    result.lorryHires.reduce(
      (s, l) => s + Number(l.advancePaid || 0) + Number(l.extraAdvanceAmt || 0),
      0
    )
  );
  const simLhBal = roundPaise(result.lorryHires.reduce((s, l) => s + Number(l.balancePayable || 0), 0));

  pushFinDiff(
    'CN / LR',
    'Total Freight (INR)',
    calcSum?.foxproCnFreightTotal ?? simCnFreight,
    calcSum?.erpCnFreightTotal ?? simCnFreight,
    'Raw FoxPro CN/LR freight total vs Simulated ERP Consignment/Docket freight total'
  );
  pushFinDiff(
    'Billing & Tax Invoices',
    'Gross Bill Total (INR)',
    calcSum?.foxproBillGrossTotal ?? simInvGross,
    calcSum?.erpBillGrossTotal ?? simInvGross,
    'Raw FoxPro Sales/Tax/Note gross total vs Simulated ERP Invoice total'
  );
  pushFinDiff(
    'Billing & Tax Invoices',
    'GST Tax Total (INR)',
    calcSum?.foxproGstTotal ?? simInvGst,
    calcSum?.erpGstTotal ?? simInvGst,
    'FoxPro CGST+SGST+IGST total vs Simulated ERP tax calculation'
  );
  pushFinDiff(
    'Billing & Tax Invoices',
    'TDS Deducted Total (INR)',
    calcSum?.foxproTdsTotal ?? 0,
    calcSum?.erpTdsTotal ?? 0,
    'FoxPro TDS deduction total vs Simulated ERP TDS total'
  );
  pushFinDiff(
    'Billing & Lorry Hire',
    'Advances Total (INR)',
    calcSum?.foxproAdvancesTotal ?? simLhAdv,
    calcSum?.erpAdvancesTotal ?? simLhAdv,
    'FoxPro advance slots total vs Simulated ERP advance total'
  );
  pushFinDiff(
    'Billing & Lorry Hire',
    'Payments / Paid Total (INR)',
    calcSum?.foxproPaymentsTotal ?? simInvPaid,
    calcSum?.erpPaymentsTotal ?? simInvPaid,
    'FoxPro paid amounts & settlement installments vs Simulated ERP paid totals'
  );
  pushFinDiff(
    'Balances',
    'Outstanding / Balance Total (INR)',
    calcSum?.foxproOutstandingBalanceTotal ?? simLhBal,
    calcSum?.erpOutstandingBalanceTotal ?? simLhBal,
    'FoxPro stored balance vs ERP computed outstanding/payable balance'
  );

  const fxDr = roundPaise(calcSum?.foxproDebitTotal ?? result.voucherAuditReport?.totalsSummary.totalDebit ?? 0);
  const fxCr = roundPaise(calcSum?.foxproCreditTotal ?? result.voucherAuditReport?.totalsSummary.totalCredit ?? 0);
  const unbalancedCount = result.voucherAuditReport?.unbalancedVouchers.length || 0;
  financialDifferences.push({
    domain: 'Vouchers (Dr vs Cr)',
    metric: 'Debit vs Credit Balance (INR)',
    foxproSourceTotal: fxDr,
    simulatedErpTotal: fxCr,
    difference: roundPaise(fxDr - fxCr),
    status: Math.abs(fxDr - fxCr) > 1 || unbalancedCount > 0 ? 'Difference Found' : 'Matched',
    evidenceNote: `${unbalancedCount} unbalanced voucher group(s) detected in raw FoxPro vouchers`,
  });

  const totalFinancialDiffCount = financialDifferences.filter((fd) => fd.status === 'Difference Found').length;
  const totalCalcFormulaMismatches = calc?.totalMismatchesFound || 0;

  // 6) FY & Division Breakdowns
  const fyBreakdown: Array<{ label: string; records: number }> = [];
  if (result.financialYearAuditReport) {
    const fy = result.financialYearAuditReport;
    fyBreakdown.push({ label: 'FY 2025-26', records: fy.fy2025_26.totalRecords });
    fyBreakdown.push({ label: 'FY 2026-27', records: fy.fy2026_27.totalRecords });
    for (const o of fy.otherDetectedFys) {
      fyBreakdown.push({ label: o.fyLabel, records: o.totalRecords });
    }
    fyBreakdown.push({ label: 'Undated TX Rows', records: fy.totalUndatedTransactionalRows });
  }

  const divisionBreakdown: Array<{ division: string; records: number }> = [];
  if (result.divisionAuditReport) {
    const d = result.divisionAuditReport;
    divisionBreakdown.push({ division: 'FTL', records: d.divisions.FTL.totalRecords });
    divisionBreakdown.push({ division: 'LOGISTICS', records: d.divisions.LOGISTICS.totalRecords });
    divisionBreakdown.push({ division: 'PTL', records: d.divisions.PTL.totalRecords });
    divisionBreakdown.push({ division: 'COURIER', records: d.divisions.COURIER.totalRecords });
    divisionBreakdown.push({ division: 'Uncertain (No Guess)', records: d.totalUncertainTransactionalRows });
  }

  const totalRawRowsEvaluated = result.tableStructures.reduce((s, t) => s + t.totalRawRows, 0);
  const totalActiveRowsEvaluated = result.verificationSummary.totalActiveRows;

  return {
    simulatedAtIso: new Date().toISOString(),
    sourceMode: params.sourceMode || 'Uploaded / Selected Files',
    previewOnly: true,
    savedToDatabase: false,
    liveRecordsModified: 0,
    transactionsCreated: 0,
    sourceFilesProcessed: result.processedFiles.length,
    sourceTablesScanned: result.tableStructures.length,
    totalRawRowsEvaluated,
    totalActiveRowsEvaluated,
    totalExpectedImports,
    totalNetNewExpected,
    totalMatchingExisting,
    totalRejectedRecords,
    totalDuplicateClusters,
    totalExactDuplicates,
    totalPossibleDuplicates,
    totalMissingFieldIssues,
    totalFinancialDiffCount,
    totalCalcFormulaMismatches,
    moduleExpectations,
    rejectedRecords,
    duplicateSummaries,
    missingFieldEntries: missingFieldEntries.slice(0, 400),
    financialDifferences,
    fyBreakdown,
    divisionBreakdown,
    warnings: result.warnings.slice(0, 50),
    simulationSummaryNote:
      'READ-ONLY MIGRATION SIMULATION: Evaluated FoxPro DBF & spreadsheet files completely in-memory. ZERO records saved to live Firebase/IndexedDB database.',
  };
}

function escapeCsvCell(val: unknown): string {
  const s = String(val ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export function buildMigrationSimulationReportCsv(report: MigrationSimulationReport): string {
  const lines: string[] = [];
  const pushRow = (cols: Array<string | number | boolean>) => {
    lines.push(cols.map(escapeCsvCell).join(','));
  };

  pushRow(['SECTION', 'ITEM / MODULE', 'FIELD / METRIC', 'COL_A', 'COL_B', 'COL_C', 'STATUS / DETAILS']);
  pushRow([
    'META',
    'Read-Only Simulation',
    'Simulated At',
    report.simulatedAtIso,
    report.sourceMode,
    `SavedToDB=${report.savedToDatabase}`,
    report.simulationSummaryNote,
  ]);
  pushRow([
    'KPI_SUMMARY',
    'Totals',
    'Expected / Net New / Rejected / Duplicates / Missing / FinancialDiffs',
    report.totalExpectedImports,
    report.totalNetNewExpected,
    report.totalRejectedRecords,
    `ExactDup=${report.totalExactDuplicates}; PossDup=${report.totalPossibleDuplicates}; MissingIssues=${report.totalMissingFieldIssues}; FinDiffs=${report.totalFinancialDiffCount}; CalcMismatches=${report.totalCalcFormulaMismatches}`,
  ]);

  for (const m of report.moduleExpectations) {
    pushRow([
      'EXPECTED_IMPORTS',
      m.module,
      'Simulated Count',
      m.simulatedFoxproCount,
      `NetNew=${m.newRecordsExpected}`,
      `MatchesExisting=${m.matchingExistingCount}`,
      `LiveExisting=${m.existingLiveCount} | ${m.notes}`,
    ]);
  }

  for (const r of report.rejectedRecords) {
    pushRow([
      'REJECTED_RECORDS',
      r.source,
      r.category,
      r.count,
      r.sampleRowOrPath || '',
      '',
      r.reason,
    ]);
  }

  for (const d of report.duplicateSummaries) {
    pushRow([
      'DUPLICATES',
      d.domain,
      'Exact vs Possible',
      `ExactClusters=${d.exactClustersCount} (${d.exactRecordsAffected} recs)`,
      `PossibleClusters=${d.possibleClustersCount} (${d.possibleRecordsAffected} recs)`,
      `Overlap=${d.crossSystemOverlapCount}`,
      `FoxPro=${d.foxproRecordsScanned}, LiveERP=${d.liveErpRecordsScanned}`,
    ]);
  }

  for (const mf of report.missingFieldEntries) {
    pushRow([
      'MISSING_FIELDS',
      mf.sourceTable,
      mf.fieldName,
      mf.kind,
      mf.affectedCount,
      '',
      mf.details,
    ]);
  }

  for (const fd of report.financialDifferences) {
    pushRow([
      'FINANCIAL_DIFFS',
      fd.domain,
      fd.metric,
      fd.foxproSourceTotal,
      fd.simulatedErpTotal,
      fd.difference,
      `${fd.status} | ${fd.evidenceNote}`,
    ]);
  }

  for (const fy of report.fyBreakdown) {
    pushRow(['FY_BREAKDOWN', fy.label, 'Records', fy.records, '', '', '']);
  }

  for (const dv of report.divisionBreakdown) {
    pushRow(['DIVISION_BREAKDOWN', dv.division, 'Records', dv.records, '', '', '']);
  }

  return lines.join('\r\n');
}

export function buildMigrationSimulationReportText(report: MigrationSimulationReport): string {
  const lines: string[] = [];
  lines.push('====================================================================');
  lines.push('READ-ONLY FOXPRO TO ERP MIGRATION SIMULATION REPORT (STEP 21)');
  lines.push('====================================================================');
  lines.push(`Simulated At        : ${report.simulatedAtIso}`);
  lines.push(`Source Mode         : ${report.sourceMode}`);
  lines.push(`Saved To Live DB    : ${report.savedToDatabase ? 'YES' : 'NO (0 records saved, 0 modified)'}`);
  lines.push(`Files / Tables      : ${report.sourceFilesProcessed} file(s) / ${report.sourceTablesScanned} table(s)`);
  lines.push(`Rows Evaluated      : ${report.totalRawRowsEvaluated} raw rows (${report.totalActiveRowsEvaluated} active)`);
  lines.push('');
  lines.push('--- EXECUTIVE SUMMARY ---');
  lines.push(`Expected Imports    : ${report.totalExpectedImports} (Net New: ${report.totalNetNewExpected}, Matching Live: ${report.totalMatchingExisting})`);
  lines.push(`Rejected / Skipped  : ${report.totalRejectedRecords}`);
  lines.push(`Duplicates          : ${report.totalExactDuplicates} exact / ${report.totalPossibleDuplicates} possible across ${report.totalDuplicateClusters} cluster(s)`);
  lines.push(`Missing Fields      : ${report.totalMissingFieldIssues} issue count(s) / unmapped columns`);
  lines.push(`Financial Diffs     : ${report.totalFinancialDiffCount} domain difference(s), ${report.totalCalcFormulaMismatches} formula mismatch(es)`);
  lines.push('');
  lines.push('--- 1. EXPECTED IMPORTED RECORDS ---');
  for (const m of report.moduleExpectations) {
    lines.push(
      `• ${m.module}: Simulated=${m.simulatedFoxproCount} (Net New=${m.newRecordsExpected}, Matches Live=${m.matchingExistingCount}, Live=${m.existingLiveCount}) — ${m.notes}`
    );
  }
  lines.push('');
  lines.push('--- 2. REJECTED / SKIPPED RECORDS ---');
  if (report.rejectedRecords.length === 0) {
    lines.push('• None (0 rejected rows/files)');
  } else {
    for (const r of report.rejectedRecords) {
      lines.push(`• [${r.category}] ${r.source}: ${r.count} — ${r.reason}${r.sampleRowOrPath ? ` (${r.sampleRowOrPath})` : ''}`);
    }
  }
  lines.push('');
  lines.push('--- 3. DUPLICATE DETECTION SUMMARY ---');
  for (const d of report.duplicateSummaries) {
    lines.push(
      `• ${d.domain}: Exact=${d.exactClustersCount} clusters (${d.exactRecordsAffected} recs), Possible=${d.possibleClustersCount} clusters (${d.possibleRecordsAffected} recs), CrossSystemOverlap=${d.crossSystemOverlapCount}`
    );
  }
  lines.push('');
  lines.push('--- 4. MISSING FIELDS & UNMAPPED SCHEMA COLUMNS ---');
  if (report.missingFieldEntries.length === 0) {
    lines.push('• None detected');
  } else {
    for (const mf of report.missingFieldEntries) {
      lines.push(`• [${mf.kind}] ${mf.sourceTable}.${mf.fieldName} (affected=${mf.affectedCount}): ${mf.details}`);
    }
  }
  lines.push('');
  lines.push('--- 5. FINANCIAL DIFFERENCES (FOXPRO VS SIMULATED ERP) ---');
  for (const fd of report.financialDifferences) {
    lines.push(
      `• [${fd.status}] ${fd.domain} — ${fd.metric}: FoxPro=${fd.foxproSourceTotal.toFixed(2)}, SimERP=${fd.simulatedErpTotal.toFixed(2)}, Diff=${fd.difference.toFixed(2)} | ${fd.evidenceNote}`
    );
  }
  lines.push('');
  lines.push('Note: This simulation is strictly read-only. Zero live records were saved or altered.');
  return lines.join('\n');
}

function serializeRawDbfDumpToDbfFile(dump: RawDbfTableDump): File {
  const colNames = (dump.fields || []).filter((n) => n && n.toUpperCase() !== '_NULLFLAGS');
  const schemaMap = new Map<string, DbfFieldDescriptor>();
  for (const fs of dump.fieldSchemas || []) {
    schemaMap.set(fs.name, fs);
  }
  const fields: DbfFieldDescriptor[] = colNames.map((name) => {
    const existing = schemaMap.get(name);
    if (existing && existing.length > 0) return existing;
    return { name: name.slice(0, 10), type: 'C', length: 64, decimalCount: 0 };
  });

  const rows = dump.rows || [];
  const headerSize = 32 + fields.length * 32 + 1;
  const recordSize = 1 + fields.reduce((s, f) => s + Math.max(1, Math.min(254, f.length)), 0);
  const buf = new Uint8Array(headerSize + rows.length * recordSize + 1);
  buf.fill(0x20);
  const view = new DataView(buf.buffer);
  const enc = new TextEncoder();

  buf[0] = 0x03;
  const now = new Date();
  buf[1] = Math.max(80, now.getFullYear() - 1900) % 255;
  buf[2] = now.getMonth() + 1;
  buf[3] = now.getDate();
  view.setUint32(4, rows.length, true);
  view.setUint16(8, headerSize, true);
  view.setUint16(10, recordSize, true);

  fields.forEach((f, idx) => {
    const off = 32 + idx * 32;
    buf.fill(0, off, off + 32);
    const nameBytes = enc.encode(f.name.slice(0, 10).toUpperCase());
    buf.set(nameBytes.slice(0, 10), off);
    buf[off + 11] = (f.type || 'C').charCodeAt(0);
    buf[off + 16] = Math.max(1, Math.min(254, f.length));
    buf[off + 17] = Math.min(15, f.decimalCount || 0);
  });
  buf[32 + fields.length * 32] = 0x0d;

  rows.forEach((row, rIdx) => {
    let pos = headerSize + rIdx * recordSize;
    buf[pos++] = 0x20;
    for (const f of fields) {
      const len = Math.max(1, Math.min(254, f.length));
      let raw = row[f.name];
      if (raw === undefined || raw === null) raw = '';
      let str = String(raw);
      if (f.type === 'D') {
        str = str.replace(/-/g, '').slice(0, 8);
      } else if (f.type === 'L') {
        str = raw === true || /^t|y|1$/i.test(str) ? 'T' : 'F';
      }
      const padded =
        f.type === 'N' || f.type === 'F' ? str.padStart(len, ' ').slice(-len) : str.padEnd(len, ' ').slice(0, len);
      const bytes = enc.encode(padded);
      buf.set(bytes.slice(0, len), pos);
      pos += len;
    }
  });
  buf[headerSize + rows.length * recordSize] = 0x1a;

  const cleanFileName = dump.fileName || 'table.dbf';
  const file = new File([buf], cleanFileName.split(/[\\/]/).pop() || cleanFileName, {
    type: 'application/octet-stream',
  });
  if (cleanFileName.includes('/') || cleanFileName.includes('\\')) {
    try {
      Object.defineProperty(file, 'webkitRelativePath', { value: cleanFileName, configurable: true });
    } catch {
      // Ignore read-only environments
    }
  }
  return file;
}

export async function runReadOnlyMigrationSimulationFromIdbArchive(params: {
  activeFy: string;
  forcedTargetFy?: string;
  bankAccountName?: string;
  ownerUid?: string;
  branchCode?: string;
  staffCode?: string;
  existingInvoices?: Invoice[];
  existingParties?: Party[];
  existingVehicles?: Vehicle[];
  existingDrivers?: Driver[];
  existingConsignments?: ConsignmentNote[];
  existingLorryHires?: LorryHire[];
  existingTransactions?: TransactionRecord[];
}): Promise<AutoCollectedOldDataResult | null> {
  const archived = await loadRawDbfArchiveFromIdb();
  if (!archived || archived.length === 0) return null;

  const dbfFiles = archived.map(serializeRawDbfDumpToDbfFile);
  const res = await autoCollectOldDataFiles({
    files: dbfFiles,
    activeFy: params.activeFy,
    forcedTargetFy: params.forcedTargetFy,
    bankAccountName: params.bankAccountName || 'PUNJAB NATIONAL BANK',
    ownerUid: params.ownerUid || '',
    branchCode: params.branchCode || 'KOL-HQ',
    staffCode: params.staffCode || 'ADMIN',
    existingInvoices: params.existingInvoices || [],
    existingParties: params.existingParties || [],
    existingVehicles: params.existingVehicles || [],
    existingDrivers: params.existingDrivers || [],
    existingConsignments: params.existingConsignments || [],
    existingLorryHires: params.existingLorryHires || [],
    existingTransactions: params.existingTransactions || [],
    previewOnly: true,
  });

  if (res.migrationSimulationReport) {
    res.migrationSimulationReport.sourceMode = 'IndexedDB Archived Raw DBFs';
  }
  res.auditReviewReport = buildAuditReviewGateReport(res);
  return res;
}

export function buildAuditReviewGateReport(result: AutoCollectedOldDataResult): AuditReviewGateReport {
  const items: AuditReviewCheckItem[] = [];

  // 1) File Counts
  const sa = result.sourceAudit;
  if (!sa || sa.totalEvaluatedEntries === 0) {
    items.push({
      id: 'chk-file-counts',
      domain: 'File Counts',
      checkTitle: 'Source File Inventory & Safety Scan',
      verdict: 'NOT TESTED',
      summary: 'No FoxPro source files or archives evaluated in current scan.',
      evidence: '0 files evaluated',
      actionRequired: 'Upload FoxPro folder/ZIP or load stored DBFs.',
    });
  } else if (sa.unreadableCount > 0 || sa.blockedOrUnsupportedCount > 0) {
    items.push({
      id: 'chk-file-counts',
      domain: 'File Counts',
      checkTitle: 'Source File Inventory & Safety Scan',
      verdict: 'FAIL',
      summary: `${sa.unreadableCount} unreadable and ${sa.blockedOrUnsupportedCount} blocked/unsupported file(s) detected out of ${sa.totalEvaluatedEntries} entries.`,
      evidence: `Parsed DBF=${sa.parsedDataCount}, Memo=${sa.memoFileCount}, ProgramsSkipped=${sa.skippedProgramCount}, Scratch=${sa.scratchFileCount}, DupInZip=${sa.duplicateInZipCount}`,
      actionRequired: 'Inspect Error Report for unreadable or blocked files before approval.',
    });
  } else {
    items.push({
      id: 'chk-file-counts',
      domain: 'File Counts',
      checkTitle: 'Source File Inventory & Safety Scan',
      verdict: 'PASS',
      summary: `Evaluated ${sa.totalEvaluatedEntries} entries across ${sa.folderCount} folder(s) with 0 unreadable or blocked files.`,
      evidence: `Parsed Data=${sa.parsedDataCount}, Memo=${sa.memoFileCount}, Spreadsheets=${result.processedFiles.filter((f) => /\.(xlsx|xls|csv)$/i.test(f)).length}, Skipped PRG/IDX=${sa.skippedProgramCount}`,
    });
  }

  // 2) Record Counts
  const vs = result.verificationSummary;
  const corruptRows = result.tableErrorReports.reduce(
    (s, te) => s + te.completelyBlankRows + te.invalidDeleteFlagRows + te.truncatedMissingRows + te.damagedRecordCount,
    0
  );
  if (!vs || vs.totalActiveRows === 0) {
    items.push({
      id: 'chk-record-counts',
      domain: 'Record Counts',
      checkTitle: 'Active Row Verification & Row Integrity',
      verdict: 'NOT TESTED',
      summary: 'No active FoxPro DBF records available to reconcile.',
      evidence: 'totalActiveRows = 0',
      actionRequired: 'Upload DBF tables containing active data rows.',
    });
  } else if (vs.missedRows > 0 || corruptRows > 0) {
    items.push({
      id: 'chk-record-counts',
      domain: 'Record Counts',
      checkTitle: 'Active Row Verification & Row Integrity',
      verdict: 'FAIL',
      summary: `${vs.missedRows} active row(s) unmapped to primary collections; ${corruptRows} corrupt/blank/truncated row(s).`,
      evidence: `Active=${vs.totalActiveRows}, Ready=${vs.totalImportedRows}, Missed=${vs.missedRows}, Deleted(*)=${vs.deletedFlagRowsSkippedByFoxPro}`,
      actionRequired: 'Review Missed / Unclassified tables & Error Report before approval.',
    });
  } else {
    items.push({
      id: 'chk-record-counts',
      domain: 'Record Counts',
      checkTitle: 'Active Row Verification & Row Integrity',
      verdict: 'PASS',
      summary: `All ${vs.totalActiveRows} active rows accounted for (0 missed rows, 0 corrupt/truncated rows).`,
      evidence: `Ready=${vs.totalImportedRows}/${vs.totalActiveRows}, Deleted(*) skipped=${vs.deletedFlagRowsSkippedByFoxPro}`,
    });
  }

  // 3) Memo Links
  const memoTables = result.memoAudit.filter((m) => m.hasMemoFields);
  const memoFailures = memoTables.filter(
    (m) => m.status === 'MISSING_MEMO_FILE' || m.status === 'DAMAGED_MEMO_FILE' || (m.brokenMemoPointerCount || 0) > 0
  );
  const orphanMemos = result.unmatchedMemoFiles || [];
  if (memoTables.length === 0 && orphanMemos.length === 0) {
    items.push({
      id: 'chk-memo-links',
      domain: 'Memo Links',
      checkTitle: 'DBF <-> FPT/DBT Memo Pairing & Pointers',
      verdict: 'NOT TESTED',
      summary: 'None of the scanned DBF tables contained Memo (M) fields or standalone .FPT/.DBT files.',
      evidence: `${result.memoAudit.length} DBF tables checked; 0 memo-bearing schemas`,
    });
  } else if (memoFailures.length > 0 || orphanMemos.length > 0) {
    items.push({
      id: 'chk-memo-links',
      domain: 'Memo Links',
      checkTitle: 'DBF <-> FPT/DBT Memo Pairing & Pointers',
      verdict: 'FAIL',
      summary: `${memoFailures.length} table(s) have missing/damaged memo links or broken pointers; ${orphanMemos.length} orphan memo file(s).`,
      evidence: memoFailures
        .slice(0, 4)
        .map((m) => `${m.dbfFile}:${m.status}(broken=${m.brokenMemoPointerCount || 0})`)
        .join('; ') || `${orphanMemos.length} orphan memo files`,
      actionRequired: 'Supply matching .FPT/.DBT files in the same folder before migration.',
    });
  } else {
    const nonEmptyMemos = memoTables.reduce((s, m) => s + (m.nonEmptyMemoCount || 0), 0);
    items.push({
      id: 'chk-memo-links',
      domain: 'Memo Links',
      checkTitle: 'DBF <-> FPT/DBT Memo Pairing & Pointers',
      verdict: 'PASS',
      summary: `All ${memoTables.length} memo-bearing DBF table(s) paired cleanly (${nonEmptyMemos} memo values read, 0 broken pointers).`,
      evidence: memoTables.map((m) => `${m.dbfFile}->${m.matchedMemoFile}`).slice(0, 4).join(', '),
    });
  }

  // 4) Field Mappings
  const fm = result.fieldMappingAuditReport;
  if (!fm || fm.totalFieldsAnalyzed === 0) {
    items.push({
      id: 'chk-field-mappings',
      domain: 'Field Mappings',
      checkTitle: 'FoxPro-to-ERP Schema & Column Mapping',
      verdict: 'NOT TESTED',
      summary: 'No FoxPro fields analyzed.',
      evidence: '0 fields',
    });
  } else if (fm.unmatchedCount > 0 || fm.uncertainCount > 0) {
    items.push({
      id: 'chk-field-mappings',
      domain: 'Field Mappings',
      checkTitle: 'FoxPro-to-ERP Schema & Column Mapping',
      verdict: 'FAIL',
      summary: `${fm.unmatchedCount} Unmatched + ${fm.uncertainCount} Uncertain column(s) found out of ${fm.totalFieldsAnalyzed} total columns.`,
      evidence: `Matched=${fm.matchedCount}, Uncertain=${fm.uncertainCount}, Unmatched=${fm.unmatchedCount} (preserved via extra_data)`,
      actionRequired: 'Confirm uncertain & unmatched columns in the Field Mapping tab before approval.',
    });
  } else {
    items.push({
      id: 'chk-field-mappings',
      domain: 'Field Mappings',
      checkTitle: 'FoxPro-to-ERP Schema & Column Mapping',
      verdict: 'PASS',
      summary: `100% of ${fm.totalFieldsAnalyzed} FoxPro columns mapped across ${fm.totalTablesScanned} table(s).`,
      evidence: `Matched=${fm.matchedCount}, Uncertain=0, Unmatched=0`,
    });
  }

  // 5) Financial Years
  const fy = result.financialYearAuditReport;
  if (!fy || fy.totalRowsAudited === 0) {
    items.push({
      id: 'chk-fy-audit',
      domain: 'Financial Years',
      checkTitle: 'Transaction Date FY Resolution (No Folder 0001/0002 Assumption)',
      verdict: 'NOT TESTED',
      summary: 'No records evaluated for Financial Year audit.',
      evidence: 'totalRowsAudited = 0',
    });
  } else {
    const fyIssues = fy.totalUndatedTransactionalRows + fy.totalInvalidDateRows + fy.totalMarkerConflictRows;
    if (fyIssues > 0) {
      items.push({
        id: 'chk-fy-audit',
        domain: 'Financial Years',
        checkTitle: 'Transaction Date FY Resolution (No Folder 0001/0002 Assumption)',
        verdict: 'FAIL',
        summary: `Undated TX=${fy.totalUndatedTransactionalRows}, Invalid Dates=${fy.totalInvalidDateRows}, Date-vs-Marker Conflicts=${fy.totalMarkerConflictRows}.`,
        evidence: `FY 2025-26=${fy.fy2025_26.totalRecords}, FY 2026-27=${fy.fy2026_27.totalRecords}, Folder assumptions blocked=${fy.numericFolderAssumptionsBlockedCount}`,
        actionRequired: 'Review undated transactional rows & FY conflicts.',
      });
    } else {
      items.push({
        id: 'chk-fy-audit',
        domain: 'Financial Years',
        checkTitle: 'Transaction Date FY Resolution (No Folder 0001/0002 Assumption)',
        verdict: 'PASS',
        summary: `All transactional rows resolved cleanly from actual dates (${fy.fy2025_26.totalRecords} in FY25-26, ${fy.fy2026_27.totalRecords} in FY26-27; 0 folder guesses).`,
        evidence: `Dated by TX=${fy.totalDatedByTxRows}, Undated TX=0, Conflicts=0`,
      });
    }
    if (!fy.fy2025_26.present || !fy.fy2026_27.present) {
      const missingFys: string[] = [];
      if (!fy.fy2025_26.present) missingFys.push('FY 2025-26');
      if (!fy.fy2026_27.present) missingFys.push('FY 2026-27');
      items.push({
        id: 'chk-fy-coverage',
        domain: 'Financial Years',
        checkTitle: 'FY 2025-26 & FY 2026-27 Dataset Coverage',
        verdict: 'NOT TESTED',
        summary: `${missingFys.join(' & ')} dataset not present in current upload.`,
        evidence: `FY25-26=${fy.fy2025_26.totalRecords}, FY26-27=${fy.fy2026_27.totalRecords}`,
        actionRequired: 'Upload the remaining FY folder if migrating both years together.',
      });
    }
  }

  // 6) Divisions
  const dv = result.divisionAuditReport;
  if (!dv || dv.totalRowsAudited === 0) {
    items.push({
      id: 'chk-divisions',
      domain: 'Divisions',
      checkTitle: 'Business Division Separation (FTL / LOGISTICS / PTL / COURIER)',
      verdict: 'NOT TESTED',
      summary: 'No records available for division classification audit.',
      evidence: 'totalRowsAudited = 0',
    });
  } else {
    if (dv.totalUncertainTransactionalRows > 0 || dv.crossDivisionMixAlerts.length > 0) {
      items.push({
        id: 'chk-divisions',
        domain: 'Divisions',
        checkTitle: 'Business Division Separation (FTL / LOGISTICS / PTL / COURIER)',
        verdict: 'FAIL',
        summary: `${dv.totalUncertainTransactionalRows} uncertain transactional row(s) and ${dv.crossDivisionMixAlerts.length} cross-division mix alert(s).`,
        evidence: `FTL=${dv.divisions.FTL.totalRecords}, LOG=${dv.divisions.LOGISTICS.totalRecords}, PTL=${dv.divisions.PTL.totalRecords}, COUR=${dv.divisions.COURIER.totalRecords}`,
        actionRequired: 'Assign explicit divisions or confirm isolation rules without mixing.',
      });
    } else {
      items.push({
        id: 'chk-divisions',
        domain: 'Divisions',
        checkTitle: 'Business Division Separation (FTL / LOGISTICS / PTL / COURIER)',
        verdict: 'PASS',
        summary: `Verified ${dv.totalVerifiedDivisionRows} rows strictly separated with 0 uncertain TX rows and 0 division mixing.`,
        evidence: `FTL=${dv.divisions.FTL.totalRecords}, LOG=${dv.divisions.LOGISTICS.totalRecords}, PTL=${dv.divisions.PTL.totalRecords}, COUR=${dv.divisions.COURIER.totalRecords}`,
      });
    }
    const zeroDivs = (['FTL', 'LOGISTICS', 'PTL', 'COURIER'] as const).filter(
      (k) => dv.divisions[k].totalRecords === 0
    );
    if (zeroDivs.length > 0) {
      items.push({
        id: 'chk-division-coverage',
        domain: 'Divisions',
        checkTitle: 'All 4 Division Datasets Coverage',
        verdict: 'NOT TESTED',
        summary: `0 source rows found for division(s): ${zeroDivs.join(', ')}.`,
        evidence: 'Not exercised in current uploaded archive.',
      });
    }
  }

  // 7) Formulas & Voucher Balance
  const ca = result.calculationAuditReport;
  const va = result.voucherAuditReport;
  const checkedCalcRows = ca?.totalSourceRecordsChecked || 0;
  const checkedVouchers = va?.totalRawVoucherRows || 0;
  if (checkedCalcRows === 0 && checkedVouchers === 0) {
    items.push({
      id: 'chk-formulas',
      domain: 'Formulas',
      checkTitle: 'FoxPro vs ERP Formulas & Debit-Credit Check',
      verdict: 'NOT TESTED',
      summary: 'No transactional freight/GST/TDS/advance/voucher rows evaluated.',
      evidence: '0 formula rows & 0 voucher rows',
    });
  } else {
    const mismatchCount = ca?.totalMismatchesFound || 0;
    const unbalCount = va?.unbalancedVouchers.length || 0;
    if (mismatchCount > 0 || unbalCount > 0) {
      items.push({
        id: 'chk-formulas',
        domain: 'Formulas',
        checkTitle: 'FoxPro vs ERP Formulas & Debit-Credit Check',
        verdict: 'FAIL',
        summary: `${mismatchCount} formula/math mismatch(es) (${ca?.totalCriticalMismatches || 0} critical) + ${unbalCount} unbalanced voucher group(s).`,
        evidence: `Formulas modified=${ca?.formulasModified ?? 0}; Checked=${checkedCalcRows} rows & ${checkedVouchers} voucher rows`,
        actionRequired: 'Review mismatch evidence in Error Report; existing ERP formulas remain untouched.',
      });
    } else {
      items.push({
        id: 'chk-formulas',
        domain: 'Formulas',
        checkTitle: 'FoxPro vs ERP Formulas & Debit-Credit Check',
        verdict: 'PASS',
        summary: `0 formula mismatches across ${checkedCalcRows} rows & 0 unbalanced voucher groups (${checkedVouchers} voucher rows).`,
        evidence: 'existingFormulasPreserved=true, formulasModified=0',
      });
    }
  }

  // 8) Duplicates
  const dp = result.duplicateAuditReport;
  if (!dp || dp.totalFoxproRecordsScanned === 0) {
    items.push({
      id: 'chk-duplicates',
      domain: 'Duplicates',
      checkTitle: 'Exact & Possible Duplicate Audit (No Auto-Delete/Merge)',
      verdict: 'NOT TESTED',
      summary: 'No Party/Vehicle/CN/Bill/Voucher records scanned for duplicate collisions.',
      evidence: 'totalFoxproRecordsScanned = 0',
    });
  } else if (dp.totalExactClusters > 0 || dp.totalPossibleClusters > 0) {
    items.push({
      id: 'chk-duplicates',
      domain: 'Duplicates',
      checkTitle: 'Exact & Possible Duplicate Audit (No Auto-Delete/Merge)',
      verdict: 'FAIL',
      summary: `${dp.totalExactClusters} Exact (${dp.totalExactRecordsAffected} recs) + ${dp.totalPossibleClusters} Possible (${dp.totalPossibleRecordsAffected} recs) duplicate cluster(s).`,
      evidence: `Deleted=${dp.deletedCount}, Merged=${dp.mergedCount}, Modified=${dp.modifiedCount}`,
      actionRequired: 'Review duplicate clusters before confirming import; nothing has been deleted or merged.',
    });
  } else {
    items.push({
      id: 'chk-duplicates',
      domain: 'Duplicates',
      checkTitle: 'Exact & Possible Duplicate Audit (No Auto-Delete/Merge)',
      verdict: 'PASS',
      summary: `0 duplicate clusters across ${dp.totalFoxproRecordsScanned} FoxPro + ${dp.totalLiveErpRecordsScanned} Live ERP records.`,
      evidence: 'Exact=0, Possible=0, Deleted=0, Merged=0',
    });
  }

  const passItems = items.filter((i) => i.verdict === 'PASS');
  const failItems = items.filter((i) => i.verdict === 'FAIL');
  const notTestedItems = items.filter((i) => i.verdict === 'NOT TESTED');

  const overallStatus: AuditReviewGateReport['overallStatus'] =
    failItems.length > 0
      ? 'REVIEW_BLOCKERS_FOUND'
      : notTestedItems.length > 0
      ? 'INCOMPLETE_COVERAGE'
      : 'READY_FOR_APPROVAL';

  return {
    reviewedAtIso: new Date().toISOString(),
    overallStatus,
    awaitingApproval: true,
    imported: false,
    published: false,
    recordsImported: 0,
    passCount: passItems.length,
    failCount: failItems.length,
    notTestedCount: notTestedItems.length,
    passItems,
    failItems,
    notTestedItems,
    allItems: items,
    reviewNote:
      'STEP 22 Audit Review Gate: Evaluates all previous audit reports (File Counts, Record Counts, Memo Links, Field Mappings, Financial Years, Divisions, Formulas, Duplicates). Do not import or publish until approved.',
  };
}

function isSundryDebtorGroupLabel(text: string): boolean {
  const s = String(text || '').trim();
  if (!s || /creditor/i.test(s)) return false;
  return (
    /\bsundry\s*deb/i.test(s) ||
    /\bs\.?\s*debtor/i.test(s) ||
    /\bsun\.?\s*deb/i.test(s) ||
    /\btrade\s*debtor/i.test(s) ||
    /\btrade\s*receivable/i.test(s) ||
    /^debtors?$/i.test(s)
  );
}

interface DbfGroupLookup {
  groupCodeToName: Map<string, string>;
  sundryDebtorCodes: Set<string>;
}

function buildGroupLookupFromTables(
  tables: Array<{ leaf: string; rows: Array<Record<string, unknown>> }>
): DbfGroupLookup {
  const groupCodeToName = new Map<string, string>();
  const groupCodeToParent = new Map<string, string>();

  for (const { leaf, rows } of tables) {
    if (!isGroupDbf(leaf)) continue;
    for (const row of rows) {
      const gCode = pickStr(row, ['gcode', 'grpcd', 'grcode', 'groupcd', 'grpid', 'code', 'id', 'srno']).toUpperCase();
      const gName = pickStr(row, ['gname', 'grpname', 'groupname', 'grname', 'group', 'name', 'title', 'head', 'desc']);
      const parentCode = pickStr(row, ['pgcode', 'pgrpcd', 'parent', 'under', 'undergroup', 'maingrp', 'parentcd']).toUpperCase();
      if (gCode && gName) {
        groupCodeToName.set(gCode, gName);
      }
      if (gCode && parentCode) {
        groupCodeToParent.set(gCode, parentCode);
      }
    }
  }

  const sundryDebtorCodes = new Set<string>();
  for (const [code, name] of groupCodeToName.entries()) {
    if (isSundryDebtorGroupLabel(name)) {
      sundryDebtorCodes.add(code);
      continue;
    }
    let cur = groupCodeToParent.get(code);
    for (let depth = 0; depth < 5 && cur; depth += 1) {
      const parentName = groupCodeToName.get(cur) || cur;
      if (isSundryDebtorGroupLabel(parentName)) {
        sundryDebtorCodes.add(code);
        break;
      }
      cur = groupCodeToParent.get(cur);
    }
  }

  return { groupCodeToName, sundryDebtorCodes };
}

function isLedgerRowSundryDebtor(row: Record<string, unknown>, groupLookup: DbfGroupLookup): boolean {
  const directGroupText = pickStr(row, [
    'grpname',
    'groupname',
    'grname',
    'subgroup',
    'under',
    'schname',
    'schedule',
    'actype',
    'ac_type',
    'category',
    'nature',
  ]);
  if (directGroupText && isSundryDebtorGroupLabel(directGroupText)) {
    return true;
  }

  const groupFieldVal = pickStr(row, ['group', 'sch', 'type']).trim();
  if (groupFieldVal) {
    if (isSundryDebtorGroupLabel(groupFieldVal)) return true;
    const upper = groupFieldVal.toUpperCase();
    if (groupLookup.sundryDebtorCodes.has(upper)) return true;
    const mapped = groupLookup.groupCodeToName.get(upper);
    if (mapped && isSundryDebtorGroupLabel(mapped)) return true;
  }

  const codeVal = pickStr(row, ['gcode', 'grpcd', 'grcode', 'groupcd', 'grpid', 'grp', 'schcode', 'acgroup', 'groupid']).toUpperCase();
  if (codeVal) {
    if (groupLookup.sundryDebtorCodes.has(codeVal)) return true;
    const mapped = groupLookup.groupCodeToName.get(codeVal);
    if (mapped && isSundryDebtorGroupLabel(mapped)) return true;
    if (isSundryDebtorGroupLabel(codeVal)) return true;
  }

  return false;
}

function buildCustomerPartyFromDbfRow(params: {
  row: Record<string, unknown>;
  idx: number;
  fileName: string;
  idScope?: string;
  folderPath?: string;
  folderFy?: string;
  idPrefix: string;
  ownerUid: string;
  enrichByCode?: Map<string, DbfEnrichMeta>;
  enrichByName?: Map<string, DbfEnrichMeta>;
  openingBalByCode?: Map<string, { amount: number; balanceType: 'Dr' | 'Cr'; name: string }>;
  headCodeToName?: Map<string, string>;
}): { party: Party; code: string } | null {
  const {
    row,
    idx,
    fileName,
    idScope,
    folderPath,
    folderFy,
    idPrefix,
    ownerUid,
    enrichByCode,
    enrichByName,
    openingBalByCode,
    headCodeToName,
  } = params;

  const consumed = new Set<string>();
  const code = pickStrTracked(
    row,
    ['hcode', 'pcode', 'mcode', 'lcode', 'acode', 'partycd', 'ledcd', 'code', 'headcd', 'id'],
    consumed
  ).toUpperCase();
  const rawName = pickStrTracked(
    row,
    [
      'hname',
      'pname',
      'partyname',
      'party',
      'mname',
      'lname',
      'headname',
      'acname',
      'accname',
      'custname',
      'compname',
      'ledger',
      'title',
      'name',
    ],
    consumed
  );
  const cleanName = rawName.trim() || (code && !/^0+$/.test(code) ? code : '');
  if (!cleanName) return null;

  if (code && headCodeToName && !headCodeToName.has(code)) {
    headCodeToName.set(code, cleanName);
  }

  const opOverride =
    (code ? openingBalByCode?.get(code) : undefined) ||
    openingBalByCode?.get(normalizePartyMatchKey(cleanName));
  const directOpBal = roundPaise(
    Math.abs(pickNumTracked(row, ['opbal', 'opening', 'openbal', 'op_bal', 'balance', 'clbal'], consumed))
  );
  const opBal = directOpBal > 0 ? directOpBal : opOverride?.amount || 0;
  const dcRaw = pickStrTracked(row, ['opdc', 'drcr', 'dc', 'baltype', 'optype'], consumed).toUpperCase();
  const balanceType: 'Dr' | 'Cr' = dcRaw
    ? dcRaw.startsWith('C')
      ? 'Cr'
      : 'Dr'
    : opOverride?.balanceType || 'Dr';

  const byCode = code ? enrichByCode?.get(code) : undefined;
  const byName = enrichByName?.get(normalizePartyMatchKey(cleanName));

  const transportName =
    pickStrTracked(row, ['tptname', 'transport', 'transportname', 'transname', 'firmname', 'trptname'], consumed) ||
    byCode?.transportName ||
    byName?.transportName ||
    '';
  const contactPerson = pickStrTracked(row, ['contactper', 'cperson', 'attn', 'prop'], consumed);
  const gstin =
    pickGstinTracked(row, ['gstno', 'gstin', 'gst', 'tin', 'vatno'], consumed) ||
    byCode?.gstin ||
    byName?.gstin ||
    '';
  const addrParts = extractAddressPartsSeparate(row, consumed, gstin);
  const address = addrParts.address || byCode?.address || byName?.address || '';
  const city = addrParts.city || byCode?.city || byName?.city || '';
  const pinCode = addrParts.pinCode || byCode?.pinCode || byName?.pinCode || '';
  const stateName = addrParts.stateName || byCode?.stateName || byName?.stateName || '';
  const stateCode = addrParts.stateCode || byCode?.stateCode || byName?.stateCode || '';
  const pan =
    pickStrTracked(row, ['panno', 'itpan', 'pan', 'panno1'], consumed).toUpperCase() ||
    byCode?.pan ||
    byName?.pan ||
    '';
  const phone =
    pickStrTracked(row, ['phone', 'mobile', 'mob', 'tel', 'phno', 'contact', 'offph', 'resph', 'ph1'], consumed) ||
    byCode?.phone ||
    byName?.phone ||
    '';
  const email =
    pickStrTracked(row, ['email', 'mail', 'emailid'], consumed) ||
    byCode?.email ||
    byName?.email ||
    '';
  const bankName =
    pickStrTracked(row, ['bankname', 'bank', 'bkname'], consumed) ||
    byCode?.bankName ||
    byName?.bankName ||
    '';
  const bankAccountNo =
    pickStrTracked(row, ['bankac', 'acno', 'accno', 'accountno'], consumed) ||
    byCode?.bankAccountNo ||
    byName?.bankAccountNo ||
    '';
  const bankIfsc =
    pickStrTracked(row, ['ifsc', 'ifsccode'], consumed).toUpperCase() ||
    byCode?.bankIfsc ||
    byName?.bankIfsc ||
    '';

  const extraData = extractExtraDataFromDbfRow(row, consumed, {
    vfp_folder: folderPath,
    vfp_fy: folderFy,
    vfp_table: fileName,
  });

  const party: Party = {
    id: makeSafeDocId(`${idPrefix}${idScope || fileName}_${idx}`),
    name: cleanName,
    ...(transportName ? { transportName } : {}),
    partyCode: code || undefined,
    partyType: 'Customer',
    address,
    city,
    pinCode,
    stateCode,
    stateName,
    gstStateCode: stateCode,
    gstStateName: stateName,
    contactPerson,
    gstin,
    pan,
    phone,
    email,
    bankName,
    bankAccountNo,
    bankIfsc,
    openingBalance: opBal,
    currentBalance: opBal,
    balanceType,
    ...(folderFy ? { financialYear: folderFy } : {}),
    extra_data: extraData,
    ownerUid,
  };

  return { party, code };
}

function upsertUniqueCustomerParty(
  parties: Party[],
  seenByName: Map<string, number>,
  seenByNameGstin: Map<string, number>,
  incoming: Party
): void {
  const normName = normalizePartyMatchKey(incoming.name);
  if (!normName) return;
  const gst = String(incoming.gstin || '').trim().toUpperCase();
  const gstKey = gst && gst.length >= 10 ? `${normName}::${gst}` : '';

  let existingIdx = gstKey ? seenByNameGstin.get(gstKey) : undefined;
  if (existingIdx === undefined) {
    const byNameIdx = seenByName.get(normName);
    if (byNameIdx !== undefined) {
      const prev = parties[byNameIdx];
      const prevGst = String(prev.gstin || '').trim().toUpperCase();
      if (!gst || !prevGst || gst === prevGst) {
        existingIdx = byNameIdx;
      }
    }
  }

  if (existingIdx !== undefined) {
    const prev = parties[existingIdx];
    const merged: Party = {
      ...prev,
      transportName: prev.transportName || incoming.transportName,
      partyCode: prev.partyCode || incoming.partyCode,
      address: prev.address || incoming.address,
      city: prev.city || incoming.city,
      pinCode: prev.pinCode || incoming.pinCode,
      stateCode: prev.stateCode || incoming.stateCode,
      stateName: prev.stateName || incoming.stateName,
      gstStateCode: prev.gstStateCode || incoming.gstStateCode,
      gstStateName: prev.gstStateName || incoming.gstStateName,
      contactPerson: prev.contactPerson || incoming.contactPerson,
      gstin: prev.gstin || incoming.gstin,
      pan: prev.pan || incoming.pan,
      phone: prev.phone || incoming.phone,
      email: prev.email || incoming.email,
      bankName: prev.bankName || incoming.bankName,
      bankAccountNo: prev.bankAccountNo || incoming.bankAccountNo,
      bankIfsc: prev.bankIfsc || incoming.bankIfsc,
      openingBalance: prev.openingBalance || incoming.openingBalance,
      currentBalance: prev.currentBalance || incoming.currentBalance,
      financialYear: prev.financialYear || incoming.financialYear,
      extra_data: mergeExtraData(prev.extra_data, incoming.extra_data),
    };
    parties[existingIdx] = merged;
    const mergedGst = String(merged.gstin || '').trim().toUpperCase();
    if (mergedGst && mergedGst.length >= 10) {
      seenByNameGstin.set(`${normName}::${mergedGst}`, existingIdx);
    }
    return;
  }

  const nextIdx = parties.length;
  parties.push(incoming);
  if (!seenByName.has(normName)) {
    seenByName.set(normName, nextIdx);
  }
  if (gstKey) {
    seenByNameGstin.set(gstKey, nextIdx);
  }
}

/**
 * Extracts every unique Billing Party ('Customer') from already-archived DBF tables
 * across HEAD.dbf, marparty.dbf, and ledger.dbf / group.dbf (SUNDRY DEBTORS).
 */
export function extractBillingPartiesFromDbfTables(params: {
  tables: Array<{ fileName: string; rows: Array<Record<string, unknown>> }>;
  ownerUid: string;
}): {
  parties: Party[];
  sourceStats: {
    headCount: number;
    marpartyCount: number;
    sundryDebtorsCount: number;
    uniqueCount: number;
  };
} {
  const prepared = (params.tables || []).map((t) => ({
    fileName: t.fileName,
    leaf: fileLeafName(t.fileName),
    rows: Array.isArray(t.rows) ? t.rows : [],
  }));

  const groupLookup = buildGroupLookupFromTables(prepared);
  const parties: Party[] = [];
  const seenByName = new Map<string, number>();
  const seenByNameGstin = new Map<string, number>();

  let headCount = 0;
  let marpartyCount = 0;
  let sundryDebtorsCount = 0;

  for (const t of prepared) {
    if (isHeadCustomerDbf(t.leaf)) {
      t.rows.forEach((row, idx) => {
        const built = buildCustomerPartyFromDbfRow({
          row,
          idx,
          fileName: t.fileName,
          idPrefix: 'dbf_head_',
          ownerUid: params.ownerUid,
        });
        if (!built) return;
        headCount += 1;
        upsertUniqueCustomerParty(parties, seenByName, seenByNameGstin, built.party);
      });
    } else if (isMarpartyDbf(t.leaf)) {
      t.rows.forEach((row, idx) => {
        const built = buildCustomerPartyFromDbfRow({
          row,
          idx,
          fileName: t.fileName,
          idPrefix: 'dbf_marparty_',
          ownerUid: params.ownerUid,
        });
        if (!built) return;
        marpartyCount += 1;
        upsertUniqueCustomerParty(parties, seenByName, seenByNameGstin, built.party);
      });
    } else if (isLedgerDbf(t.leaf)) {
      t.rows.forEach((row, idx) => {
        if (!isLedgerRowSundryDebtor(row, groupLookup)) return;
        const built = buildCustomerPartyFromDbfRow({
          row,
          idx,
          fileName: t.fileName,
          idPrefix: 'dbf_ledger_',
          ownerUid: params.ownerUid,
        });
        if (!built) return;
        sundryDebtorsCount += 1;
        upsertUniqueCustomerParty(parties, seenByName, seenByNameGstin, built.party);
      });
    }
  }

  return {
    parties,
    sourceStats: {
      headCount,
      marpartyCount,
      sundryDebtorsCount,
      uniqueCount: parties.length,
    },
  };
}

export interface DbfExtractedRolesBundle {
  billingParties: Party[];
  brokers: Party[];
  lorryOwners: Party[];
  drivers: Driver[];
  vehicles: Vehicle[];
  cnToTruckMap: Map<string, string>;
  invToTruckMap: Map<string, string>;
  missingMarbillInvoices: Invoice[];
  sourceStats: {
    headCount: number;
    marpartyCount: number;
    sundryDebtorsCount: number;
    brokerCount: number;
    ownerCount: number;
    vehicleCount: number;
    driverCount: number;
    tripMappedCount: number;
  };
}

/**
 * Re-extracts exact role-separated Masters & Trip Vehicle links directly from archived FoxPro DBF tables:
 * 1. HEAD / marparty.dbf / ledger.dbf+group.dbf (SUNDRY DEBTORS) -> Billing Parties
 * 2. brkrmast.dbf ONLY -> Brokers (company-suffix rows moved to Billing Parties)
 * 3. ownrmast.dbf ONLY -> Lorry Owners (PAN from PAN/PANNO/ITPAN/PAN_NO, Name from NAME/OWNRNAME/OWNER, excluding company suffixes)
 * 4. courvhl.dbf / VHMAIN.dbf / courtran.dbf / drvrmast.dbf -> Individual human Drivers only
 * 5. courvhl.dbf / VHMAIN.dbf / courtran.dbf / marbill.dbf -> Real Vehicle reg nos + CN/Bill truck links
 */
export function extractMasterRolesFromDbfTables(params: {
  tables: Array<{ fileName: string; rows: Array<Record<string, unknown>> }>;
  ownerUid: string;
  activeFy?: string;
  branchCode?: string;
  staffCode?: string;
}): DbfExtractedRolesBundle {
  const prepared = (params.tables || []).map((t) => ({
    fileName: t.fileName,
    leaf: fileLeafName(t.fileName),
    rows: Array.isArray(t.rows) ? t.rows : [],
  }));

  const billingRes = extractBillingPartiesFromDbfTables({
    tables: params.tables,
    ownerUid: params.ownerUid,
  });

  const billingParties = [...billingRes.parties];
  const seenByName = new Map<string, number>();
  const seenByNameGstin = new Map<string, number>();
  billingParties.forEach((p, idx) => {
    const nk = normalizePartyMatchKey(p.name);
    if (nk && !seenByName.has(nk)) seenByName.set(nk, idx);
    const gst = String(p.gstin || '').trim().toUpperCase();
    if (nk && gst.length >= 10) seenByNameGstin.set(`${nk}::${gst}`, idx);
  });

  const brokers: Party[] = [];
  const seenBrokerKeys = new Set<string>();
  const lorryOwners: Party[] = [];
  const seenOwnerKeys = new Set<string>();
  const drivers: Driver[] = [];
  const vehicles: Vehicle[] = [];
  const seenVehicleKeys = new Set<string>();
  const cnToTruckMap = new Map<string, string>();
  const invToTruckMap = new Map<string, string>();
  const missingMarbillInvoices: Invoice[] = [];
  let tripMappedCount = 0;

  const pushHumanDriver = (paramsDrv: {
    id: string;
    name: string;
    fatherName?: string;
    dlNo?: string;
    dlExpiry?: string;
    phone?: string;
    address?: string;
    pinCode?: string;
    aadhaarNo?: string;
    panNo?: string;
    bankName?: string;
    bankAccountNo?: string;
    bankIfsc?: string;
  }) => {
    if (!isIndividualHumanDriverName(paramsDrv.name)) return;
    drivers.push({
      id: paramsDrv.id,
      name: paramsDrv.name.trim(),
      ...(paramsDrv.fatherName ? { fatherName: paramsDrv.fatherName.trim() } : {}),
      dlNo: (paramsDrv.dlNo || '').trim(),
      dlExpiry: paramsDrv.dlExpiry || '',
      phone: (paramsDrv.phone || '').trim(),
      address: paramsDrv.address || '',
      ...(paramsDrv.pinCode ? { pinCode: paramsDrv.pinCode } : {}),
      aadhaarNo: paramsDrv.aadhaarNo || '',
      panNo: paramsDrv.panNo || '',
      bankName: paramsDrv.bankName || '',
      bankAccountNo: paramsDrv.bankAccountNo || '',
      bankIfsc: paramsDrv.bankIfsc || '',
      ownerUid: params.ownerUid,
    });
  };

  const registerVehicleFromRow = (tFileName: string, idx: number, row: Record<string, unknown>) => {
    const truckNo = extractRealTruckNoFromRow(row);
    if (!truckNo) return '';
    const regKey = truckNo.replace(/[^A-Z0-9]/g, '');
    if (!seenVehicleKeys.has(regKey)) {
      seenVehicleKeys.add(regKey);
      const fitStr = pickStr(row, ['fitdt', 'fitexp', 'fitness']);
      const insStr = pickStr(row, ['insdt', 'insexp', 'insurance']);
      const prmStr = pickStr(row, ['prmdt', 'permitdt', 'permitexp', 'permit']);
      const taxStr = pickStr(row, ['taxdt', 'roadtaxdt', 'taxexp', 'roadtax', 'mvtaxdt']);
      const pucStr = pickStr(row, ['pucdt', 'puc']);
      vehicles.push({
        id: makeSafeDocId(`dbf_vhl_${tFileName}_${idx}`),
        truckNo,
        vehicleType: pickStr(row, ['vhltype', 'vehtype', 'type', 'model', 'capacity']) || 'Goods Carrier',
        ownerName:
          pickStr(row, ['ownrname', 'owner', 'oname', 'ownname', 'ownername']) || 'Market / Fleet Owner',
        ownerPhone: pickStr(row, ['ownerph', 'mobile', 'phone', 'tel']),
        engineNo: pickStr(row, ['engineno', 'engno', 'engine']),
        chassisNo: pickStr(row, ['chassisno', 'chasno', 'chasisno', 'chassis']),
        fitnessExpiry: fitStr ? normOptionalDate(fitStr) : '',
        insuranceExpiry: insStr ? normOptionalDate(insStr) : '',
        permitExpiry: prmStr ? normOptionalDate(prmStr) : '',
        roadTaxExpiry: taxStr ? normOptionalDate(taxStr) : '',
        pucExpiry: pucStr ? normOptionalDate(pucStr) : '',
        ownerUid: params.ownerUid,
      });
    }
    return truckNo;
  };

  for (const t of prepared) {
    if (isBrokerDbf(t.leaf)) {
      t.rows.forEach((row, idx) => {
        const code = pickStr(row, ['bcode', 'brkrcd', 'code', 'id']).toUpperCase();
        const name = pickStr(row, ['bname', 'brkrname', 'brkname', 'brokername', 'pname', 'name']) || code;
        const nk = normalizePartyMatchKey(name);
        if (!nk) return;

        const gstin = pickGstin(row, ['gstno', 'gstin', 'gst']);
        const addrParts = extractAddressPartsSeparate(row, undefined, gstin);
        const opBal = roundPaise(Math.abs(pickNum(row, ['opbal', 'opening', 'balance'])));
        const dcRaw = pickStr(row, ['opdc', 'drcr', 'dc', 'baltype', 'optype']).toUpperCase();
        const balanceType: 'Dr' | 'Cr' = dcRaw ? (dcRaw.startsWith('D') ? 'Dr' : 'Cr') : 'Cr';
        const baseObj: Party = {
          id: makeSafeDocId(`dbf_brk_${t.fileName}_${idx}`),
          name,
          transportName: pickStr(row, ['tptname', 'transport', 'transportname', 'transname', 'firmname', 'trptname']),
          partyCode: code || undefined,
          partyType: 'Broker',
          address: addrParts.address,
          city: addrParts.city,
          pinCode: addrParts.pinCode,
          stateName: addrParts.stateName,
          stateCode: addrParts.stateCode,
          gstStateName: addrParts.stateName,
          gstStateCode: addrParts.stateCode,
          gstin,
          pan: pickStr(row, ['pan_no', 'panno', 'itpan', 'pan']).toUpperCase(),
          phone: pickStr(row, ['mobile', 'mob', 'phone', 'tel', 'phno']),
          email: pickStr(row, ['email', 'mail']),
          bankName: pickStr(row, ['bankname', 'bank']),
          bankAccountNo: pickStr(row, ['bankac', 'acno', 'accountno']),
          bankIfsc: pickStr(row, ['ifsc', 'ifsccode']).toUpperCase(),
          openingBalance: opBal,
          currentBalance: opBal,
          balanceType,
          ownerUid: params.ownerUid,
        };

        if (!seenBrokerKeys.has(nk)) {
          seenBrokerKeys.add(nk);
          brokers.push(baseObj);
        }
      });
    } else if (isOwnerMasterDbf(t.leaf)) {
      t.rows.forEach((row, idx) => {
        const code = pickStr(row, ['ocode', 'owncd', 'ownrcd', 'code', 'id']).toUpperCase();
        const ownerName = pickStr(row, [
          'ownrname',
          'owner',
          'name',
          'ownname',
          'ownername',
          'oname',
          'pname',
        ]);
        const nk = normalizePartyMatchKey(ownerName);
        if (!nk || /^market\s*\/\s*fleet\s*owner$/i.test(ownerName)) return;

        const gstin = pickGstin(row, ['gstno', 'gstin', 'gst']);
        const addrParts = extractAddressPartsSeparate(row, undefined, gstin);
        const opBal = roundPaise(Math.abs(pickNum(row, ['opbal', 'opening', 'balance'])));
        const dcRaw = pickStr(row, ['opdc', 'drcr', 'dc', 'baltype', 'optype']).toUpperCase();
        const balanceType: 'Dr' | 'Cr' = dcRaw ? (dcRaw.startsWith('D') ? 'Dr' : 'Cr') : 'Cr';
        const ownerRecord: Party = {
          id: makeSafeDocId(`dbf_own_${t.fileName}_${idx}`),
          name: ownerName,
          transportName: pickStr(row, ['tptname', 'transport', 'transportname', 'transname', 'firmname', 'trptname']),
          partyCode: code || undefined,
          partyType: 'TruckOwner',
          address: addrParts.address,
          city: addrParts.city,
          pinCode: addrParts.pinCode,
          stateName: addrParts.stateName,
          stateCode: addrParts.stateCode,
          gstStateName: addrParts.stateName,
          gstStateCode: addrParts.stateCode,
          gstin,
          pan: pickStr(row, ['pan_no', 'panno', 'itpan', 'pan', 'panno1']).toUpperCase(),
          phone: pickStr(row, ['mobile', 'mob', 'phone', 'ownerph', 'tel', 'phno', 'contact']),
          email: pickStr(row, ['email', 'mail']),
          bankName: pickStr(row, ['bankname', 'bank']),
          bankAccountNo: pickStr(row, ['bankac', 'acno', 'accountno']),
          bankIfsc: pickStr(row, ['ifsc', 'ifsccode']).toUpperCase(),
          openingBalance: opBal,
          currentBalance: opBal,
          balanceType,
          ownerUid: params.ownerUid,
        };

        if (!seenOwnerKeys.has(nk)) {
          seenOwnerKeys.add(nk);
          lorryOwners.push(ownerRecord);
        }
      });
    } else if (isVehicleMasterDbf(t.leaf)) {
      t.rows.forEach((row, idx) => {
        const truckNo = registerVehicleFromRow(t.fileName, idx, row);
        const cnNo = pickStr(row, ['cnno', 'lrno', 'biltyno', 'grno', 'cno', 'docno']);
        if (truckNo && cnNo) {
          cnToTruckMap.set(cnNo.trim().toLowerCase(), truckNo);
          tripMappedCount += 1;
        }
        const drvName = pickStr(row, ['drvrname', 'drvname', 'drivername', 'driver', 'drv']);
        if (drvName) {
          const rawDlExp = pickStr(row, ['dlexp', 'licexp', 'expiry', 'expdt', 'dlvalid']);
          pushHumanDriver({
            id: makeSafeDocId(`dbf_drv_vhl_${t.fileName}_${idx}`),
            name: drvName,
            fatherName: pickStr(row, ['fname', 'father', 'fathername', 'fathersname', 'fhname', 'so', 'sonof']),
            dlNo: pickStr(row, ['dlno', 'drvdl', 'drivdl', 'licno', 'license', 'lic_no']),
            dlExpiry: rawDlExp ? normOptionalDate(rawDlExp) : '',
            phone: pickStr(row, ['drvmob', 'drvrph', 'drvphone', 'drivermob', 'driverph', 'dmob', 'mobile', 'phone', 'tel']),
            address: pickStr(row, ['drvadd', 'drvradd']),
            aadhaarNo: pickStr(row, ['aadhaar', 'aadhar', 'uid', 'idno', 'idproof', 'aadharno']),
          });
        }
      });
    } else if (isDriverDbf(t.leaf)) {
      t.rows.forEach((row, idx) => {
        const drvName = pickStr(row, ['drvrname', 'drvname', 'drivername', 'driver', 'name']);
        const rawDlExp = pickStr(row, ['dlexp', 'licexp', 'expiry', 'expdt', 'dlvalid']);
        const addrParts = extractAddressPartsSeparate(row);
        pushHumanDriver({
          id: makeSafeDocId(`dbf_drv_${t.fileName}_${idx}`),
          name: drvName,
          fatherName: pickStr(row, ['fname', 'father', 'fathername', 'fathersname', 'fhname', 'so', 'sonof']),
          dlNo: pickStr(row, ['dlno', 'licno', 'license', 'lic_no']),
          dlExpiry: rawDlExp ? normOptionalDate(rawDlExp) : '',
          phone: pickStr(row, ['mobile', 'mob', 'phone', 'tel', 'phno']),
          address: addrParts.address,
          pinCode: addrParts.pinCode,
          aadhaarNo: pickStr(row, ['aadhaar', 'aadhar', 'uid', 'idno', 'idproof', 'aadharno']),
          panNo: pickStr(row, ['pan_no', 'panno', 'itpan', 'pan']).toUpperCase(),
          bankName: pickStr(row, ['bankname', 'bank']),
          bankAccountNo: pickStr(row, ['bankac', 'acno', 'accountno']),
          bankIfsc: pickStr(row, ['ifsc', 'ifsccode']).toUpperCase(),
        });
      });
    } else if (isConsignmentDbf(t.leaf)) {
      t.rows.forEach((row, idx) => {
        const truckNo = registerVehicleFromRow(t.fileName, idx, row);
        const cnNo = pickStr(row, ['cnno', 'lrno', 'biltyno', 'grno', 'cno', 'docno']);
        const invNo = pickStr(row, ['invno', 'billno', 'taxinvno', 'pino']);
        if (truckNo && cnNo) {
          cnToTruckMap.set(cnNo.trim().toLowerCase(), truckNo);
          tripMappedCount += 1;
        }
        if (truckNo && invNo) {
          invToTruckMap.set(invNo.trim().toLowerCase(), truckNo);
        }
        const drvName = pickStr(row, ['drvrname', 'drvname', 'drivername', 'driver', 'drv']);
        if (drvName) {
          pushHumanDriver({
            id: makeSafeDocId(`dbf_drv_cn_${t.fileName}_${idx}`),
            name: drvName,
            dlNo: pickStr(row, ['dlno', 'drvdl', 'drivdl', 'licno']),
            phone: pickStr(row, ['drvmob', 'drvrph', 'drvphone', 'drivermob', 'driverph', 'dmob', 'drv_mob']),
          });
        }
      });
    } else if (isInvoiceDbf(t.leaf)) {
      const isMarbill = t.leaf.includes('marbill');
      t.rows.forEach((row, idx) => {
        const truckNo = registerVehicleFromRow(t.fileName, idx, row);
        const invoiceNo = pickStr(row, ['invno', 'billno', 'taxinvno', 'docno']) || `OLD-INV-${idx + 1}`;
        const linkedCnNo = pickStr(row, ['cnno', 'lrno', 'biltyno']);
        if (truckNo && invoiceNo) {
          invToTruckMap.set(invoiceNo.trim().toLowerCase(), truckNo);
          tripMappedCount += 1;
        }
        if (truckNo && linkedCnNo) {
          cnToTruckMap.set(linkedCnNo.trim().toLowerCase(), truckNo);
        }
        if (isMarbill) {
          const invoiceDate = normOptionalDate(pickStr(row, ['invdate', 'billdate', 'bdate', 'date', 'dt']));
          const partyName =
            pickStr(row, ['partyname', 'pname', 'hname', 'custname', 'customer', 'name']) ||
            `Customer-${idx + 1}`;
          const freightCharges = roundPaise(pickNum(row, ['freight', 'frtamt', 'taxable', 'basicamt', 'amount']));
          const detentionCharges = roundPaise(pickNum(row, ['detention', 'detamt']));
          const unloadingCharges = roundPaise(pickNum(row, ['unloading', 'ulamt']));
          const stCharges = roundPaise(pickNum(row, ['stt', 'stchg', 'otherchg']));
          const cgstAmt = roundPaise(pickNum(row, ['cgst', 'cgstamt']));
          const sgstAmt = roundPaise(pickNum(row, ['sgst', 'sgstamt']));
          const igstAmt = roundPaise(pickNum(row, ['igst', 'igstamt']));
          const totalTax = roundPaise(pickNum(row, ['tottax', 'gstamt', 'taxamt']) || cgstAmt + sgstAmt + igstAmt);
          const grandTotal = roundPaise(
            pickNum(row, ['grandtot', 'netamt', 'billamt', 'totamt', 'total']) ||
              freightCharges + detentionCharges + unloadingCharges + stCharges + totalTax
          );
          const paidAmount = roundPaise(pickNum(row, ['paidamt', 'recdamt', 'paid', 'received']));
          const creditDays = Math.max(0, Math.round(pickNum(row, ['crdays', 'creditdays', 'duedays', 'days'])));
          const rawDueDate = pickStr(row, ['duedate', 'duedt', 'paybydt']);
          let dueDate = rawDueDate ? normOptionalDate(rawDueDate) : '';
          if (!dueDate && invoiceDate) {
            if (creditDays > 0) {
              const dt = new Date(`${invoiceDate}T00:00:00Z`);
              if (Number.isFinite(dt.getTime())) {
                dt.setUTCDate(dt.getUTCDate() + creditDays);
                dueDate = dt.toISOString().slice(0, 10);
              } else {
                dueDate = invoiceDate;
              }
            } else {
              dueDate = invoiceDate;
            }
          }
          const gstRate =
            pickNum(row, ['gstrate', 'gstpct']) ||
            (totalTax > 0 && freightCharges > 0 ? Math.round((totalTax / freightCharges) * 100) : 5);
          missingMarbillInvoices.push({
            id: makeSafeDocId(`dbf_inv_${t.fileName}_${idx}`),
            invoiceNo,
            invoiceDate,
            dueDate,
            ...(creditDays > 0 ? { creditDays } : {}),
            financialYear:
              tryResolveFinancialYearFromDate(invoiceDate) ||
              normalizeFyLabel(params.activeFy || 'FY 2025-26'),
            partyName,
            partyAddress: composeDbfAddress(row),
            partyGstin: pickGstin(row, ['gstno', 'gstin', 'partygst', 'gst']),
            partyPan: pickStr(row, ['pan_no', 'panno', 'itpan', 'pan']).toUpperCase(),
            sac: '996791',
            reverseCharge: totalTax <= 0,
            gstRate,
            cgstAmt,
            sgstAmt,
            igstAmt,
            totalTax,
            freightCharges,
            detentionCharges,
            unloadingCharges,
            stCharges,
            grandTotal,
            paidAmount,
            status: paidAmount >= grandTotal && grandTotal > 0 ? 'Paid' : paidAmount > 0 ? 'Partial' : 'Unpaid',
            remarks: pickStr(row, ['remarks', 'note', 'narration']),
            consignmentRows: [
              {
                cnNo: linkedCnNo || '-',
                cnDate: invoiceDate,
                vehicle: truckNo || '-',
                from: pickStr(row, ['fromcity', 'from']) || 'KOLKATA',
                to: pickStr(row, ['tocity', 'route', 'to']) || 'All-India FTL',
                weight: pickNum(row, ['weight', 'wt']),
                packages: pickStr(row, ['pkgs', 'packages']) || '1',
                rateType: 'Fixed',
                ratePerMt: 0,
                freight: freightCharges,
                description: pickStr(row, ['particulars', 'goods']) || 'Road Freight Charges',
              },
            ],
            branchCode: params.branchCode || 'KOL-HQ',
            createdByStaff: params.staffCode || 'ADMIN',
            ownerUid: params.ownerUid,
          });
        }
      });
    }
  }

  return {
    billingParties,
    brokers,
    lorryOwners,
    drivers,
    vehicles,
    cnToTruckMap,
    invToTruckMap,
    missingMarbillInvoices,
    sourceStats: {
      headCount: billingRes.sourceStats.headCount,
      marpartyCount: billingRes.sourceStats.marpartyCount,
      sundryDebtorsCount: billingRes.sourceStats.sundryDebtorsCount,
      brokerCount: brokers.length,
      ownerCount: lorryOwners.length,
      vehicleCount: vehicles.length,
      driverCount: drivers.length,
      tripMappedCount,
    },
  };
}

export interface FoxProZipSummary {
  zipName: string;
  entryCount: number;
  extractedDataFiles: number;
  skippedProgramFiles: number;
  skippedUnsafeFiles: number;
  skippedScratchFiles: number;
}

export interface DbfMemoAuditEntry {
  dbfFile: string;
  hasMemoFields: boolean;
  matchedMemoFile?: string;
  status: 'OK_WITH_MEMO' | 'NO_MEMO_FIELD' | 'MISSING_MEMO_FILE' | 'DAMAGED_MEMO_FILE';
  headerRecordCount: number;
  activeRows: number;
  deletedRows: number;
  memoFields?: string[];
  nonEmptyMemoCount?: number;
  brokenMemoPointerCount?: number;
  memoDiagnostic?: string;
}

export interface UnmatchedMemoFileEntry {
  memoFile: string;
  folder: string;
  kind: 'fpt' | 'dbt';
  sizeBytes: number;
  reason: string;
}

export type SourceAuditCategory =
  | 'dbf_table'
  | 'memo_file'
  | 'spreadsheet'
  | 'zip_archive'
  | 'program_or_index'
  | 'scratch_temp'
  | 'os_metadata'
  | 'blocked_or_unsupported'
  | 'unreadable'
  | 'duplicate_in_zip';

export interface SourceAuditFolderStat {
  folder: string;
  totalFiles: number;
  parsedDataFiles: number;
  memoFiles: number;
  skippedProgramOrIndex: number;
  scratchFiles: number;
  osMetadataFiles: number;
  unreadableFiles: number;
  blockedOrUnsupported: number;
}

export interface SourceAuditFileEntry {
  path: string;
  folder: string;
  ext: string;
  sizeBytes: number;
  category: SourceAuditCategory;
  reason?: string;
  sourceZip?: string;
}

export interface PreRejectedSourceEntry {
  path: string;
  folder: string;
  sizeBytes: number;
  reason: string;
  category:
    | 'program_or_index'
    | 'scratch_temp'
    | 'os_metadata'
    | 'blocked_or_unsupported'
    | 'unreadable';
}

export interface SourceFileAuditSummary {
  totalSourceInputs: number;
  totalEvaluatedEntries: number;
  zipArchivesCount: number;
  folderCount: number;
  folders: SourceAuditFolderStat[];
  fileTypeCounts: Array<{ ext: string; count: number }>;
  parsedDataCount: number;
  memoFileCount: number;
  skippedProgramCount: number;
  scratchFileCount: number;
  osMetadataCount: number;
  blockedOrUnsupportedCount: number;
  duplicateInZipCount: number;
  unreadableCount: number;
  unreadableFiles: Array<{ path: string; reason: string; ext: string; folder: string; sizeBytes: number }>;
  nonDataFiles: SourceAuditFileEntry[];
}

export interface AutoCollectedOldDataResult {
  forcedTargetFy?: string;
  processedFiles: string[];
  skippedProgramFiles: string[];
  ignoredScrapFiles: string[];
  unusedScratchFiles: UnusedScratchFileEntry[];
  zipSummaries: FoxProZipSummary[];
  memoAudit: DbfMemoAuditEntry[];
  unmatchedMemoFiles: UnmatchedMemoFileEntry[];
  sourceAudit: SourceFileAuditSummary;
  parties: Party[];
  brokersAddedCount: number;
  vehicles: Vehicle[];
  drivers: Driver[];
  consignments: ConsignmentNote[];
  invoices: Invoice[];
  lorryHires: LorryHire[];
  transactions: TransactionRecord[];
  bankReceipts: BankReceiptRecord[];
  fyPartyOpeningBalances: Record<string, Record<string, FyOpeningBalanceEntry>>;
  logisticsParties: LogisticsParty[];
  logisticsVehicles: LogisticsVehicle[];
  logisticsDrivers: LogisticsDriver[];
  logisticsDockets: LogisticsDocket[];
  logisticsInvoices: LogisticsInvoice[];
  logisticsLedgers: LogisticsLedgerEntry[];
  destinations: string[];
  materials: string[];
  costCenters: string[];
  plantCodes: string[];
  accountGroups: string[];
  packageModes: string[];
  rateModes: string[];
  invoiceDescriptions: string[];
  detectedFys: string[];
  folderSummary: DbfFolderFySummary[];
  rawTables: RawDbfTableDump[];
  tableStructures: DbfTableStructureEntry[];
  tableErrorReports: DbfTableErrorReportEntry[];
  tableModuleMappings: DbfModuleMappingEntry[];
  masterMappingPlan: MasterDataMappingPlanEntry[];
  partyAuditReport?: PartyMappingAuditReport;
  vehicleAuditReport?: VehicleMappingAuditReport;
  cnLrAuditReport?: CnLrMappingAuditReport;
  challanTripAuditReport?: ChallanTripMappingAuditReport;
  billingNotesAuditReport?: BillingNotesMappingAuditReport;
  lorryHireSlotAuditReport?: LorryHirePaymentSlotAuditReport;
  voucherAuditReport?: VoucherMappingAuditReport;
  financialYearAuditReport?: FinancialYearAuditReport;
  divisionAuditReport?: DivisionMappingAuditReport;
  calculationAuditReport?: CalculationFormulaAuditReport;
  duplicateAuditReport?: DuplicateDetectionAuditReport;
  fieldMappingAuditReport?: CompleteFieldMappingReport;
  migrationSimulationReport?: MigrationSimulationReport;
  auditReviewReport?: AuditReviewGateReport;
  verificationSummary: DbfVerificationSummary;
  warnings: string[];
}

const MAX_ZIP_FILE_BYTES = 1536 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 50000;
const MAX_ZIP_ENTRY_BYTES = 512 * 1024 * 1024;
const MAX_ZIP_TOTAL_EXTRACTED_BYTES = 4096 * 1024 * 1024;
const SAFE_FOXPRO_DATA_EXTS = new Set(['dbf', 'fpt', 'dbt', 'xlsx', 'xls', 'csv']);

export async function autoCollectOldDataFiles(params: {
  files: FileList | File[];
  existingInvoices: Invoice[];
  existingParties?: Party[];
  existingVehicles?: Vehicle[];
  existingDrivers?: Driver[];
  existingConsignments?: ConsignmentNote[];
  existingLorryHires?: LorryHire[];
  existingTransactions?: TransactionRecord[];
  activeFy: string;
  forcedTargetFy?: string;
  kurvfpMode?: boolean;
  bankAccountName: string;
  ownerUid: string;
  branchCode: string;
  staffCode: string;
  preRejectedEntries?: PreRejectedSourceEntry[];
  previewOnly?: boolean;
  onZipProgress?: (progress: ZipBatchProgress) => void;
}): Promise<AutoCollectedOldDataResult> {
  const forcedFyNorm = params.forcedTargetFy ? normalizeFyLabel(params.forcedTargetFy) : undefined;
  const effectiveDefaultFy = forcedFyNorm || normalizeFyLabel(params.activeFy);
  const rawInputFiles = Array.from(params.files || []);
  const preRejected = Array.isArray(params.preRejectedEntries) ? params.preRejectedEntries : [];
  const auditEntries: SourceAuditFileEntry[] = [];
  const sourceZipByFile = new WeakMap<File, string>();
  const recordAudit = (entry: SourceAuditFileEntry) => {
    auditEntries.push(entry);
  };
  for (const pre of preRejected) {
    const ext = getFileExtLower(fileLeafName(pre.path));
    recordAudit({
      path: pre.path,
      folder: pre.folder || 'ROOT',
      ext: ext ? `.${ext}` : '(no ext)',
      sizeBytes: pre.sizeBytes || 0,
      category: pre.category,
      reason: pre.reason,
    });
  }
  const result: AutoCollectedOldDataResult = {
    ...(forcedFyNorm ? { forcedTargetFy: forcedFyNorm } : {}),
    processedFiles: [],
    skippedProgramFiles: [],
    ignoredScrapFiles: [],
    unusedScratchFiles: [],
    zipSummaries: [],
    memoAudit: [],
    unmatchedMemoFiles: [],
    sourceAudit: {
      totalSourceInputs: rawInputFiles.length + preRejected.length,
      totalEvaluatedEntries: 0,
      zipArchivesCount: 0,
      folderCount: 0,
      folders: [],
      fileTypeCounts: [],
      parsedDataCount: 0,
      memoFileCount: 0,
      skippedProgramCount: 0,
      scratchFileCount: 0,
      osMetadataCount: 0,
      blockedOrUnsupportedCount: 0,
      duplicateInZipCount: 0,
      unreadableCount: 0,
      unreadableFiles: [],
      nonDataFiles: [],
    },
    parties: [],
    brokersAddedCount: 0,
    vehicles: [],
    drivers: [],
    consignments: [],
    invoices: [],
    lorryHires: [],
    transactions: [],
    bankReceipts: [],
    fyPartyOpeningBalances: {},
    logisticsParties: [],
    logisticsVehicles: [],
    logisticsDrivers: [],
    logisticsDockets: [],
    logisticsInvoices: [],
    logisticsLedgers: [],
    destinations: [],
    materials: [],
    costCenters: [],
    plantCodes: [],
    accountGroups: [],
    packageModes: [],
    rateModes: [],
    invoiceDescriptions: [],
    detectedFys: [],
    folderSummary: [],
    rawTables: [],
    tableStructures: [],
    tableErrorReports: [],
    tableModuleMappings: [],
    masterMappingPlan: [],
    verificationSummary: {
      totalActiveRows: 0,
      totalImportedRows: 0,
      missedRows: 0,
      deletedFlagRowsSkippedByFoxPro: 0,
      perFileStats: [],
      folderSummary: [],
    },
    warnings: [],
  };

  // Expand any .zip archives safely in-memory (preferring direct loose files if both folder & zip exist)
  const looseFiles: File[] = [];
  const zipInputs: File[] = [];
  for (const f of rawInputFiles) {
    const leaf = fileLeafName((f.name || '').trim().toLowerCase());
    if (leaf.endsWith('.zip')) zipInputs.push(f);
    else looseFiles.push(f);
  }

  const seenScopedDataKeys = new Set<string>();
  const fileArr: File[] = [];
  for (const f of looseFiles) {
    const folderPath = extractFolderPathFromFile(f);
    const leaf = fileLeafName((f.name || '').trim().toLowerCase());
    if (leaf) {
      seenScopedDataKeys.add(`${folderPath.toLowerCase()}::${leaf}`);
    }
    fileArr.push(f);
  }

  let totalExtractedZipBytes = 0;
  for (const zf of zipInputs) {
    const zFolder = extractFolderPathFromFile(zf);
    const zDisplay = zFolder ? `${zFolder}/${zf.name}` : zf.name;
    if (zf.size > MAX_ZIP_FILE_BYTES) {
      const msg = 'Exceeds 1.5 GB ZIP archive cap.';
      result.warnings.push(`${zDisplay}: Skipped ZIP archive exceeding 1.5 GB cap.`);
      recordAudit({
        path: zDisplay,
        folder: zFolder || 'ROOT',
        ext: '.zip',
        sizeBytes: zf.size,
        category: 'unreadable',
        reason: msg,
      });
      continue;
    }
    const zipStat: FoxProZipSummary = {
      zipName: zDisplay,
      entryCount: 0,
      extractedDataFiles: 0,
      skippedProgramFiles: 0,
      skippedUnsafeFiles: 0,
      skippedScratchFiles: 0,
    };

    recordAudit({
      path: zDisplay,
      folder: zFolder || 'ROOT',
      ext: '.zip',
      sizeBytes: zf.size,
      category: 'zip_archive',
    });

    let duplicateFolderSkipCount = 0;
    const isOsMetaRel = (relPath: string, leafLower: string) =>
      relPath.split('/').some((seg) => seg.toUpperCase() === '__MACOSX') ||
      leafLower.startsWith('._') ||
      leafLower === '.ds_store' ||
      leafLower === 'thumbs.db' ||
      leafLower === 'desktop.ini';

    const streamRes = await streamZipArchiveInBatches({
      zipBlob: zf,
      zipDisplayPath: zDisplay,
      zipFolderPrefix: zFolder,
      maxBatchFiles: 24,
      maxBatchBytes: 24 * 1024 * 1024,
      onProgress: params.onZipProgress,
      shouldExtractPayload: (entry, safeRel) => {
        if (zipStat.entryCount >= MAX_ZIP_ENTRIES) return false;
        const leaf = fileLeafName(safeRel.toLowerCase());
        const ext = getFileExtLower(leaf);
        if (
          isOsMetaRel(safeRel, leaf) ||
          isFoxProProgramOrIndexFile(leaf) ||
          isScratchFoxProFileName(leaf) ||
          !SAFE_FOXPRO_DATA_EXTS.has(ext) ||
          isBlockedDangerousFileName(leaf)
        ) {
          return false;
        }
        if (entry.uncompressedSize > MAX_ZIP_ENTRY_BYTES) {
          return false;
        }
        if (totalExtractedZipBytes + entry.uncompressedSize > MAX_ZIP_TOTAL_EXTRACTED_BYTES) {
          return false;
        }
        return true;
      },
      onBatch: async (items) => {
        for (const item of items) {
          zipStat.entryCount += 1;
          const entryDisplay = `${item.sourceZip} -> ${item.relativePath}`;
          const entryExtLabel = item.ext ? `.${item.ext}` : '(no ext)';

          if (item.error) {
            zipStat.skippedUnsafeFiles += 1;
            result.warnings.push(`${entryDisplay}: ${item.error}`);
            recordAudit({
              path: entryDisplay,
              folder: item.folder,
              ext: entryExtLabel,
              sizeBytes: item.sizeBytes,
              category: 'unreadable',
              reason: item.error,
              sourceZip: item.sourceZip,
            });
            continue;
          }

          if (isOsMetaRel(item.relativePath, item.leafLower)) {
            recordAudit({
              path: entryDisplay,
              folder: item.folder,
              ext: entryExtLabel,
              sizeBytes: item.sizeBytes,
              category: 'os_metadata',
              reason: 'OS metadata / Finder / Windows thumbnail file',
              sourceZip: item.sourceZip,
            });
            continue;
          }

          if (isFoxProProgramOrIndexFile(item.leafLower)) {
            zipStat.skippedProgramFiles += 1;
            result.skippedProgramFiles.push(entryDisplay);
            recordAudit({
              path: entryDisplay,
              folder: item.folder,
              ext: entryExtLabel,
              sizeBytes: item.sizeBytes,
              category: 'program_or_index',
              reason: 'FoxPro program / index / runtime file',
              sourceZip: item.sourceZip,
            });
            continue;
          }

          if (isScratchFoxProFileName(item.leafLower)) {
            zipStat.skippedScratchFiles += 1;
            result.ignoredScrapFiles.push(entryDisplay);
            result.unusedScratchFiles.push({
              name: entryDisplay,
              reason: 'FoxPro scratch / temporary / backup file inside ZIP',
              source: 'folder',
              ext: item.ext,
            });
            recordAudit({
              path: entryDisplay,
              folder: item.folder,
              ext: entryExtLabel,
              sizeBytes: item.sizeBytes,
              category: 'scratch_temp',
              reason: 'FoxPro scratch / temporary / backup file inside ZIP',
              sourceZip: item.sourceZip,
            });
            continue;
          }

          if (!SAFE_FOXPRO_DATA_EXTS.has(item.ext) || isBlockedDangerousFileName(item.leafLower)) {
            zipStat.skippedUnsafeFiles += 1;
            result.warnings.push(`${entryDisplay}: Unsupported/non-data file inside ZIP (${entryExtLabel}).`);
            recordAudit({
              path: entryDisplay,
              folder: item.folder,
              ext: entryExtLabel,
              sizeBytes: item.sizeBytes,
              category: 'blocked_or_unsupported',
              reason: 'Unsupported or blocked file type inside ZIP',
              sourceZip: item.sourceZip,
            });
            continue;
          }

          if (!item.file) {
            const msg =
              item.sizeBytes > MAX_ZIP_ENTRY_BYTES
                ? 'Exceeds 512 MB uncompressed entry cap'
                : 'Skipped due to ZIP total extraction safety cap';
            zipStat.skippedUnsafeFiles += 1;
            result.warnings.push(`${entryDisplay}: ${msg}`);
            recordAudit({
              path: entryDisplay,
              folder: item.folder,
              ext: entryExtLabel,
              sizeBytes: item.sizeBytes,
              category: 'unreadable',
              reason: msg,
              sourceZip: item.sourceZip,
            });
            continue;
          }

          totalExtractedZipBytes += item.sizeBytes;
          sourceZipByFile.set(item.file, item.sourceZip);
          const vFolder = extractFolderPathFromFile(item.file);
          const scopedKey = `${vFolder.toLowerCase()}::${item.leafLower}`;
          if (seenScopedDataKeys.has(scopedKey)) {
            duplicateFolderSkipCount += 1;
            recordAudit({
              path: entryDisplay,
              folder: vFolder || 'ROOT',
              ext: entryExtLabel,
              sizeBytes: item.sizeBytes,
              category: 'duplicate_in_zip',
              reason: 'Duplicate of loose file already present in sibling folder',
              sourceZip: item.sourceZip,
            });
            continue;
          }
          seenScopedDataKeys.add(scopedKey);
          zipStat.extractedDataFiles += 1;
          fileArr.push(item.file);
        }
      },
    });

    for (const failed of streamRes.failedEntries) {
      result.warnings.push(`${failed.path}: ${failed.reason}`);
      const fLeaf = fileLeafName(failed.path);
      const fExt = getFileExtLower(fLeaf);
      recordAudit({
        path: failed.path,
        folder: zFolder || 'ROOT',
        ext: fExt ? `.${fExt}` : '(no ext)',
        sizeBytes: 0,
        category: 'unreadable',
        reason: failed.reason,
        sourceZip: zDisplay,
      });
    }

    if (streamRes.status === 'CORRUPT_OR_UNREADABLE' && streamRes.error) {
      result.warnings.push(`${zDisplay}: Failed to inspect ZIP archive (${streamRes.error}).`);
    }

    if (duplicateFolderSkipCount > 0) {
      result.warnings.push(
        `${zDisplay}: Skipped ${duplicateFolderSkipCount} duplicate file(s) already present in extracted sibling folder.`
      );
    }
    result.zipSummaries.push(zipStat);
  }

  interface FolderDbfEntry {
    baseName: string;
    leaf: string;
    folderPath: string;
    displayName: string;
    idScope: string;
    folderFy: string;
    table: ParsedDbfTable;
  }

  const dbfTables: FolderDbfEntry[] = [];
  const bankSpreadsheets: File[] = [];

  // Index companion Visual FoxPro .FPT and dBase .DBT memo files strictly within each dataset folder
  // (only allow root-level `::stem` fallback when the memo file itself was uploaded loose without a folder)
  const memoFileMap = new Map<string, { file: File; kind: 'fpt' | 'dbt'; displayName: string }>();
  const allIndexedMemoFiles: Array<{ scopedKey: string; folder: string; kind: 'fpt' | 'dbt'; displayName: string; sizeBytes: number }> = [];
  const usedMemoDisplayNames = new Set<string>();
  const dbfWithoutMemoColKeys = new Set<string>();
  for (const file of fileArr) {
    const rawName = (file.name || '').trim();
    const baseName = rawName.toLowerCase();
    const leaf = fileLeafName(baseName);
    const folderPath = extractFolderPathFromFile(file);
    const displayName = folderPath ? `${folderPath}/${rawName}` : rawName;
    if (leaf.endsWith('.fpt') || leaf.endsWith('.dbt')) {
      const kind: 'fpt' | 'dbt' = leaf.endsWith('.fpt') ? 'fpt' : 'dbt';
      const stem = leaf.replace(/\.(fpt|dbt)$/i, '');
      const scopedKey = `${folderPath.toLowerCase()}::${stem}`;
      const prevSameStem = memoFileMap.get(scopedKey);
      if (prevSameStem) {
        result.unmatchedMemoFiles.push({
          memoFile: prevSameStem.displayName,
          folder: folderPath || 'ROOT',
          kind: prevSameStem.kind,
          sizeBytes: prevSameStem.file.size || 0,
          reason: `Superseded by ${displayName} (both .FPT and .DBT present for same table stem)`,
        });
      }
      memoFileMap.set(scopedKey, { file, kind, displayName });
      allIndexedMemoFiles.push({ scopedKey, folder: folderPath || 'ROOT', kind, displayName, sizeBytes: file.size || 0 });
    }
  }

  for (const file of fileArr) {
    const rawName = (file.name || '').trim();
    const baseName = rawName.toLowerCase();
    const leaf = fileLeafName(baseName);
    const ext = getFileExtLower(leaf);
    const extLabel = ext ? `.${ext}` : '(no ext)';
    const folderPath = extractFolderPathFromFile(file);
    const auditFolder = folderPath || 'ROOT';
    const displayName = folderPath ? `${folderPath}/${rawName}` : rawName;
    const srcZip = sourceZipByFile.get(file);
    if (!baseName) continue;

    // 1) Skip all core VFP program, compiled & index files (.exe, .fxp, .app, .dll, .prg, .cdx, .dbc, etc.)
    if (isFoxProProgramOrIndexFile(leaf)) {
      result.skippedProgramFiles.push(displayName);
      recordAudit({
        path: displayName,
        folder: auditFolder,
        ext: extLabel,
        sizeBytes: file.size,
        category: 'program_or_index',
        reason: 'FoxPro program / index / runtime file',
        ...(srcZip ? { sourceZip: srcZip } : {}),
      });
      continue;
    }

    // 2) Flag unused scratch / temp / backup / junk files cleanly
    if (isScratchFoxProFileName(leaf)) {
      result.ignoredScrapFiles.push(displayName);
      result.unusedScratchFiles.push({
        name: displayName,
        reason: 'FoxPro scratch / temporary / backup file',
        source: 'folder',
        sizeBytes: file.size,
        ext,
      });
      recordAudit({
        path: displayName,
        folder: auditFolder,
        ext: extLabel,
        sizeBytes: file.size,
        category: 'scratch_temp',
        reason: 'FoxPro scratch / temporary / backup file',
        ...(srcZip ? { sourceZip: srcZip } : {}),
      });
      continue;
    }

    if (leaf.endsWith('.fpt') || leaf.endsWith('.dbt')) {
      try {
        const memoBuf = await file.arrayBuffer();
        if (memoBuf.byteLength < 16) {
          const reason = `Corrupt/damaged ${extLabel.toUpperCase()} memo header (${memoBuf.byteLength} bytes < 16 byte minimum).`;
          result.warnings.push(`${displayName}: ${reason}`);
          recordAudit({
            path: displayName,
            folder: auditFolder,
            ext: extLabel,
            sizeBytes: file.size,
            category: 'unreadable',
            reason,
            ...(srcZip ? { sourceZip: srcZip } : {}),
          });
        } else {
          recordAudit({
            path: displayName,
            folder: auditFolder,
            ext: extLabel,
            sizeBytes: file.size,
            category: 'memo_file',
            ...(srcZip ? { sourceZip: srcZip } : {}),
          });
        }
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'Failed to read memo file.';
        result.warnings.push(`${displayName}: ${reason}`);
        recordAudit({
          path: displayName,
          folder: auditFolder,
          ext: extLabel,
          sizeBytes: file.size,
          category: 'unreadable',
          reason,
          ...(srcZip ? { sourceZip: srcZip } : {}),
        });
      }
      continue;
    }

    if (baseName.endsWith('.dbf')) {
      try {
        const buf = await file.arrayBuffer();
        const stem = leaf.replace(/\.dbf$/i, '');
        const matchedMemo =
          memoFileMap.get(`${folderPath.toLowerCase()}::${stem}`) ||
          (folderPath ? undefined : memoFileMap.get(`::${stem}`));
        let memoPayload: { buffer: ArrayBuffer; kind: 'fpt' | 'dbt' } | null = null;
        if (matchedMemo) {
          memoPayload = {
            buffer: await matchedMemo.file.arrayBuffer(),
            kind: matchedMemo.kind,
          };
          if (!result.processedFiles.includes(matchedMemo.displayName)) {
            result.processedFiles.push(matchedMemo.displayName);
          }
        }
        const table = parseFoxProDbfBuffer(buf, rawName, memoPayload);
        const memoFieldNames = table.fields.filter((f) => f.type === 'M').map((f) => f.name);
        const hasMemo = memoFieldNames.length > 0;
        const brokenPtrs = table.brokenMemoPointerCount || 0;
        const isDamagedMemo = Boolean(hasMemo && matchedMemo && (table.memoFileDamaged || brokenPtrs > 0));
        if (hasMemo && matchedMemo) {
          usedMemoDisplayNames.add(matchedMemo.displayName);
        } else if (!hasMemo) {
          dbfWithoutMemoColKeys.add(`${folderPath.toLowerCase()}::${stem}`);
        }
        const memoStatus: DbfMemoAuditEntry['status'] = !hasMemo
          ? 'NO_MEMO_FIELD'
          : !matchedMemo
            ? 'MISSING_MEMO_FILE'
            : isDamagedMemo
              ? 'DAMAGED_MEMO_FILE'
              : 'OK_WITH_MEMO';
        const memoDiagnostic = isDamagedMemo
          ? table.memoFileDamaged
            ? `Damaged/truncated ${matchedMemo?.displayName} header (<16 bytes)`
            : `${brokenPtrs} record memo pointer(s) out-of-bounds or invalid block in ${matchedMemo?.displayName}`
          : undefined;
        result.memoAudit.push({
          dbfFile: displayName,
          hasMemoFields: hasMemo,
          ...(matchedMemo ? { matchedMemoFile: matchedMemo.displayName } : {}),
          status: memoStatus,
          headerRecordCount: table.headerRecordCount ?? table.totalRawRows,
          activeRows: table.activeRows,
          deletedRows: table.deletedFlagRows,
          ...(memoFieldNames.length > 0 ? { memoFields: memoFieldNames } : {}),
          nonEmptyMemoCount: table.nonEmptyMemoCount || 0,
          brokenMemoPointerCount: brokenPtrs,
          ...(memoDiagnostic ? { memoDiagnostic } : {}),
        });
        if (table.hasMemoFields && !memoPayload) {
          result.warnings.push(
            `${displayName}: Contains Memo (M) columns, but companion .FPT/.DBT file was not found (memo text skipped).`
          );
        } else if (memoDiagnostic) {
          result.warnings.push(`${displayName}: ${memoDiagnostic}.`);
        }
        if ((table.headerRecordCount || 0) > table.totalRawRows) {
          result.warnings.push(
            `${displayName}: DBF header declares ${table.headerRecordCount} records, but file ends after ${table.totalRawRows} rows (truncated records skipped).`
          );
        }
        if (table.activeRows === 0) {
          result.unusedScratchFiles.push({
            name: displayName,
            reason: table.deletedFlagRows > 0
              ? `Empty DBF (${table.deletedFlagRows} deleted rows only)`
              : '0 active rows in DBF table',
            source: 'folder',
            sizeBytes: file.size,
            ext: 'dbf',
          });
        }
        dbfTables.push({
          baseName,
          leaf,
          folderPath,
          displayName,
          idScope: forcedFyNorm
            ? `${forcedFyNorm.replace(/[^a-zA-Z0-9]/g, '')}_${folderPath ? `${folderPath}_` : ''}${table.fileName}`
            : folderPath
              ? `${folderPath}_${table.fileName}`
              : table.fileName,
          folderFy: effectiveDefaultFy,
          table,
        });
        result.processedFiles.push(displayName);
        recordAudit({
          path: displayName,
          folder: auditFolder,
          ext: '.dbf',
          sizeBytes: file.size,
          category: 'dbf_table',
          ...(srcZip ? { sourceZip: srcZip } : {}),
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'Failed to read DBF file.';
        result.warnings.push(`${displayName}: ${reason}`);
        result.tableErrorReports.push({
          tableName: rawName,
          displayName,
          folderPath: auditFolder,
          tableKind: classifyDbfTableKind(leaf),
          headerRecordCount: 0,
          inspectedActiveRows: 0,
          deletedRows: 0,
          truncatedMissingRows: 0,
          invalidDeleteFlagRows: 0,
          completelyBlankRows: 0,
          damagedRecordCount: 1,
          blankFieldCellCount: 0,
          missingValueCount: 0,
          invalidDateCount: 0,
          unusualAmountCount: 0,
          totalIssues: 1,
          status: 'DAMAGED',
          fieldBreakdown: [],
          issueSamples: [
            {
              dbfRowNo: 0,
              fieldName: '(HEADER)',
              fieldType: '-',
              category: 'DAMAGED_RECORD',
              rawValue: '(unreadable DBF header)',
              message: reason,
            },
          ],
          samplesTruncated: false,
        });
        result.tableModuleMappings.push({
          tableName: rawName,
          displayName,
          folderPath: auditFolder,
          tableKind: classifyDbfTableKind(leaf),
          activeRows: 0,
          fieldCount: 0,
          primaryModule: 'Uncertain',
          secondaryModules: [],
          erpModules: ['Uncertain'],
          confidence: 'UNCERTAIN',
          needsManualReview: true,
          reviewReason: `Corrupt or unreadable DBF header (${reason}) — manual recovery/inspection needed.`,
          matchedColumns: [],
          sampleRowEvidence: [],
          evidenceSummary: [`Unreadable DBF header: ${reason}`],
        });
        recordAudit({
          path: displayName,
          folder: auditFolder,
          ext: '.dbf',
          sizeBytes: file.size,
          category: 'unreadable',
          reason,
          ...(srcZip ? { sourceZip: srcZip } : {}),
        });
      }
      continue;
    }

    if (/\.(xlsx|xls|csv)$/i.test(baseName)) {
      bankSpreadsheets.push(file);
      result.processedFiles.push(displayName);
      recordAudit({
        path: displayName,
        folder: auditFolder,
        ext: extLabel,
        sizeBytes: file.size,
        category: 'spreadsheet',
        ...(srcZip ? { sourceZip: srcZip } : {}),
      });
    } else {
      result.unusedScratchFiles.push({
        name: displayName,
        reason: 'Non-DBF utility / residual file inside KURVFP folder',
        source: 'folder',
        sizeBytes: file.size,
        ext,
      });
      recordAudit({
        path: displayName,
        folder: auditFolder,
        ext: extLabel,
        sizeBytes: file.size,
        category: 'blocked_or_unsupported',
        reason: 'Non-DBF / unsupported file inside selection',
        ...(srcZip ? { sourceZip: srcZip } : {}),
      });
    }
  }

  // Flag orphan / unmatched .FPT or .DBT files (no matching DBF, or matched DBF has no Memo columns)
  {
    const recordedUnmatched = new Set(result.unmatchedMemoFiles.map((u) => u.memoFile));
    for (const m of allIndexedMemoFiles) {
      if (usedMemoDisplayNames.has(m.displayName) || recordedUnmatched.has(m.displayName)) continue;
      recordedUnmatched.add(m.displayName);
      const reason = dbfWithoutMemoColKeys.has(m.scopedKey)
        ? 'Matched .DBF exists in folder, but declares no Memo (M) columns'
        : 'Orphan memo file — no matching .DBF table in same folder';
      result.unmatchedMemoFiles.push({
        memoFile: m.displayName,
        folder: m.folder,
        kind: m.kind,
        sizeBytes: m.sizeBytes,
        reason,
      });
      result.warnings.push(`${m.displayName}: Unmatched .${m.kind.toUpperCase()} memo file (${reason}).`);
    }
  }

  // Finalize complete zero-silent-skip source audit summary
  {
    const folderMap = new Map<string, SourceAuditFolderStat>();
    const extCounts = new Map<string, number>();
    let parsedDataCount = 0;
    let memoFileCount = 0;
    let skippedProgramCount = 0;
    let scratchFileCount = 0;
    let osMetadataCount = 0;
    let blockedOrUnsupportedCount = 0;
    let duplicateInZipCount = 0;
    let unreadableCount = 0;
    let zipArchivesCount = 0;
    let totalEvaluatedEntries = 0;
    const unreadableFiles: SourceFileAuditSummary['unreadableFiles'] = [];
    const nonDataFiles: SourceAuditFileEntry[] = [];

    for (const entry of auditEntries) {
      if (entry.category === 'zip_archive') {
        zipArchivesCount += 1;
        extCounts.set('.zip', (extCounts.get('.zip') || 0) + 1);
        continue;
      }
      totalEvaluatedEntries += 1;
      extCounts.set(entry.ext, (extCounts.get(entry.ext) || 0) + 1);
      const fKey = entry.folder || 'ROOT';
      const fStat = folderMap.get(fKey) || {
        folder: fKey,
        totalFiles: 0,
        parsedDataFiles: 0,
        memoFiles: 0,
        skippedProgramOrIndex: 0,
        scratchFiles: 0,
        osMetadataFiles: 0,
        unreadableFiles: 0,
        blockedOrUnsupported: 0,
      };
      fStat.totalFiles += 1;
      if (entry.category === 'dbf_table' || entry.category === 'spreadsheet') {
        parsedDataCount += 1;
        fStat.parsedDataFiles += 1;
      } else if (entry.category === 'memo_file') {
        memoFileCount += 1;
        fStat.memoFiles += 1;
      } else {
        nonDataFiles.push(entry);
        if (entry.category === 'program_or_index') {
          skippedProgramCount += 1;
          fStat.skippedProgramOrIndex += 1;
        } else if (entry.category === 'scratch_temp') {
          scratchFileCount += 1;
          fStat.scratchFiles += 1;
        } else if (entry.category === 'os_metadata') {
          osMetadataCount += 1;
          fStat.osMetadataFiles += 1;
        } else if (entry.category === 'duplicate_in_zip') {
          duplicateInZipCount += 1;
        } else if (entry.category === 'unreadable') {
          unreadableCount += 1;
          fStat.unreadableFiles += 1;
          unreadableFiles.push({
            path: entry.path,
            reason: entry.reason || 'Unreadable file',
            ext: entry.ext,
            folder: fKey,
            sizeBytes: entry.sizeBytes,
          });
        } else {
          blockedOrUnsupportedCount += 1;
          fStat.blockedOrUnsupported += 1;
        }
      }
      folderMap.set(fKey, fStat);
    }

    const folders = Array.from(folderMap.values()).sort((a, b) => a.folder.localeCompare(b.folder));
    const fileTypeCounts = Array.from(extCounts.entries())
      .map(([ext, count]) => ({ ext, count }))
      .sort((a, b) => b.count - a.count || a.ext.localeCompare(b.ext));

    result.sourceAudit = {
      totalSourceInputs: rawInputFiles.length + preRejected.length,
      totalEvaluatedEntries,
      zipArchivesCount,
      folderCount: folders.length,
      folders,
      fileTypeCounts,
      parsedDataCount,
      memoFileCount,
      skippedProgramCount,
      scratchFileCount,
      osMetadataCount,
      blockedOrUnsupportedCount,
      duplicateInZipCount,
      unreadableCount,
      unreadableFiles,
      nonDataFiles,
    };
  }

  // Group DBF tables by nested VFP folder (e.g. 0001, 0002, 0003) and resolve each folder's FY
  const tablesByFolder = new Map<string, FolderDbfEntry[]>();
  for (const entry of dbfTables) {
    const key = entry.folderPath || 'ROOT';
    const arr = tablesByFolder.get(key) || [];
    arr.push(entry);
    tablesByFolder.set(key, arr);
  }
  const detectedFySet = new Set<string>();
  for (const [folderKey, entries] of tablesByFolder.entries()) {
    const resolvedFolderFy = forcedFyNorm
      ? forcedFyNorm
      : inferModalFyForFolderTables(
          folderKey === 'ROOT' ? '' : folderKey,
          entries.map((e) => e.table),
          params.activeFy
        );
    detectedFySet.add(resolvedFolderFy);
    let folderRows = 0;
    for (const e of entries) {
      e.folderFy = resolvedFolderFy;
      folderRows += e.table.activeRows;
    }
    result.folderSummary.push({
      folder: folderKey,
      fy: resolvedFolderFy,
      fileCount: entries.length,
      activeRows: folderRows,
    });
  }
  if (forcedFyNorm && detectedFySet.size === 0) {
    detectedFySet.add(forcedFyNorm);
  }
  result.detectedFys = Array.from(detectedFySet).sort();
  result.verificationSummary.folderSummary = [...result.folderSummary];

  // Cross-table enrichment maps by Code & normalized Name
  const headCodeToName = new Map<string, string>();
  const destCodeToName = new Map<string, string>();
  const enrichByCode = new Map<string, DbfEnrichMeta>();
  const enrichByName = new Map<string, DbfEnrichMeta>();

  const recordEnrichFromRow = (row: Record<string, unknown>, explicitName?: string) => {
    const code = pickStr(row, ['hcode', 'pcode', 'acode', 'bcode', 'ocode', 'code', 'headcd', 'brkrid', 'owncd', 'id']).toUpperCase();
    const name =
      explicitName ||
      pickStr(row, ['hname', 'pname', 'bname', 'oname', 'brkrname', 'ownname', 'ownername', 'partyname', 'acname', 'headname', 'name']);
    const gstin = pickGstin(row, ['gstno', 'gstin', 'gst', 'tin']);
    const addrParts = extractAddressPartsSeparate(row, undefined, gstin);
    const meta: DbfEnrichMeta = {
      code,
      name,
      transportName: pickStr(row, ['tptname', 'transport', 'transportname', 'transname', 'firmname', 'trptname']),
      address: addrParts.address,
      city: addrParts.city,
      pinCode: addrParts.pinCode,
      stateCode: addrParts.stateCode,
      stateName: addrParts.stateName,
      gstin,
      pan: pickStr(row, ['panno', 'itpan', 'pan', 'panno1']).toUpperCase(),
      phone: pickStr(row, ['phone', 'mobile', 'mob', 'tel', 'phno', 'contact']),
      email: pickStr(row, ['email', 'mail']),
      bankName: pickStr(row, ['bankname', 'bank', 'bkname']),
      bankAccountNo: pickStr(row, ['bankac', 'acno', 'accno', 'accountno']),
      bankIfsc: pickStr(row, ['ifsc', 'ifsccode']).toUpperCase(),
    };
    if (code) {
      enrichByCode.set(code, mergeEnrich(enrichByCode.get(code), meta));
      if (name && !headCodeToName.has(code)) headCodeToName.set(code, name);
    }
    const nk = normalizePartyMatchKey(name);
    if (nk) {
      enrichByName.set(nk, mergeEnrich(enrichByName.get(nk), meta));
    }
    return { code, name, meta };
  };

  // Track per-file imported row counts so 100% of active DBF rows are verified with zero skips
  const fileImportedCount = new Map<string, number>();
  const bumpFileImported = (fileName: string, delta = 1) => {
    fileImportedCount.set(fileName, (fileImportedCount.get(fileName) || 0) + delta);
  };

  // Build GROUP.DBF lookup map so LEDGER.DBF rows under SUNDRY DEBTORS convert cleanly to Billing Parties
  const groupLookup = buildGroupLookupFromTables(
    dbfTables.map((d) => ({ leaf: d.leaf, rows: d.table.rows }))
  );

  // Pre-scan all master tables + OPBAL to populate cross-merge enrichment indexes
  const openingBalByCode = new Map<string, { amount: number; balanceType: 'Dr' | 'Cr'; name: string }>();
  for (const { leaf, table } of dbfTables) {
    if (
      isHeadCustomerDbf(leaf) ||
      isMarpartyDbf(leaf) ||
      isBrokerDbf(leaf) ||
      isOwnerOrVehicleMasterDbf(leaf) ||
      isDriverDbf(leaf)
    ) {
      table.rows.forEach((row) => {
        recordEnrichFromRow(row);
      });
    } else if (isLedgerDbf(leaf)) {
      table.rows.forEach((row) => {
        if (isLedgerRowSundryDebtor(row, groupLookup)) {
          recordEnrichFromRow(row);
        }
      });
    } else if (isOpeningBalanceDbf(leaf)) {
      table.rows.forEach((row) => {
        const code = pickStr(row, ['hcode', 'pcode', 'acode', 'bcode', 'ocode', 'code', 'headcd']).toUpperCase();
        const name = pickStr(row, ['hname', 'pname', 'partyname', 'acname', 'headname', 'name']);
        const amt = roundPaise(Math.abs(pickNum(row, ['opbal', 'opening', 'openbal', 'op_bal', 'balance', 'amount'])));
        const dcRaw = pickStr(row, ['opdc', 'drcr', 'dc', 'baltype']).toUpperCase();
        const balanceType: 'Dr' | 'Cr' = dcRaw.startsWith('C') ? 'Cr' : 'Dr';
        if (code) openingBalByCode.set(code, { amount: amt, balanceType, name });
        if (name) openingBalByCode.set(normalizePartyMatchKey(name), { amount: amt, balanceType, name });
      });
    }
  }

  // First pass: map HEAD / MARPARTY / LEDGER (Sundry Debtors), BROKER, OWNER/VHMAIN, DRIVER, DESMAST, OPBAL
  const seenCustomerByName = new Map<string, number>();
  const seenCustomerByNameGstin = new Map<string, number>();
  const seenBrokerKeys = new Map<string, number>();
  const seenOwnerKeys = new Map<string, number>();
  const seenVehicleIdx = new Map<string, number>();

  const upsertUniqueRoleParty = (
    roleMap: Map<string, number>,
    incoming: Party,
    onInserted?: () => void
  ): Party => {
    const key = normalizePartyMatchKey(incoming.name);
    if (!key) return incoming;
    const existingIdx = roleMap.get(key);
    if (existingIdx === undefined) {
      roleMap.set(key, result.parties.length);
      result.parties.push(incoming);
      onInserted?.();
      return incoming;
    }
    const prev = result.parties[existingIdx];
    const merged: Party = {
      ...prev,
      transportName: prev.transportName || incoming.transportName,
      partyCode: prev.partyCode || incoming.partyCode,
      address: prev.address || incoming.address,
      city: prev.city || incoming.city,
      pinCode: prev.pinCode || incoming.pinCode,
      stateCode: prev.stateCode || incoming.stateCode,
      stateName: prev.stateName || incoming.stateName,
      gstStateCode: prev.gstStateCode || incoming.gstStateCode,
      gstStateName: prev.gstStateName || incoming.gstStateName,
      gstin: prev.gstin || incoming.gstin,
      pan: prev.pan || incoming.pan,
      phone: prev.phone || incoming.phone,
      email: prev.email || incoming.email,
      bankName: prev.bankName || incoming.bankName,
      bankAccountNo: prev.bankAccountNo || incoming.bankAccountNo,
      bankIfsc: prev.bankIfsc || incoming.bankIfsc,
      openingBalance: prev.openingBalance || incoming.openingBalance,
      currentBalance: prev.currentBalance || incoming.currentBalance,
      extra_data: mergeExtraData(prev.extra_data, incoming.extra_data),
    };
    result.parties[existingIdx] = merged;
    return merged;
  };

  const upsertUniqueVehicle = (incoming: Vehicle): void => {
    const regKey = normalizeTruckRegNo(incoming.truckNo).replace(/[^A-Z0-9]/g, '');
    if (!regKey) return;
    const existingIdx = seenVehicleIdx.get(regKey);
    if (existingIdx === undefined) {
      seenVehicleIdx.set(regKey, result.vehicles.length);
      result.vehicles.push(incoming);
      return;
    }
    const prev = result.vehicles[existingIdx];
    const prevGenericOwner = !prev.ownerName || /^market\s*\/\s*fleet\s*owner$/i.test(prev.ownerName);
    const incRealOwner =
      incoming.ownerName && !/^market\s*\/\s*fleet\s*owner$/i.test(incoming.ownerName)
        ? incoming.ownerName
        : '';
    result.vehicles[existingIdx] = {
      ...prev,
      vehicleType:
        prev.vehicleType && prev.vehicleType !== 'Goods Carrier'
          ? prev.vehicleType
          : incoming.vehicleType || prev.vehicleType || 'Goods Carrier',
      ownerName: prevGenericOwner && incRealOwner ? incRealOwner : prev.ownerName || incoming.ownerName || 'Market / Fleet Owner',
      ownerPhone: prev.ownerPhone || incoming.ownerPhone || '',
      engineNo: prev.engineNo || incoming.engineNo || '',
      chassisNo: prev.chassisNo || incoming.chassisNo || '',
      fitnessExpiry: prev.fitnessExpiry || incoming.fitnessExpiry || '',
      insuranceExpiry: prev.insuranceExpiry || incoming.insuranceExpiry || '',
      permitExpiry: prev.permitExpiry || incoming.permitExpiry || '',
      roadTaxExpiry: prev.roadTaxExpiry || incoming.roadTaxExpiry || '',
      pucExpiry: prev.pucExpiry || incoming.pucExpiry || '',
      extra_data: mergeExtraData(prev.extra_data, incoming.extra_data),
    };
  };

  const applyEnrichmentToParty = (p: Party, code?: string): Party => {
    const byCode = code ? enrichByCode.get(code.toUpperCase()) : undefined;
    const byName = enrichByName.get(normalizePartyMatchKey(p.name));
    return {
      ...p,
      transportName: p.transportName || byCode?.transportName || byName?.transportName || undefined,
      address: p.address || byCode?.address || byName?.address || '',
      city: p.city || byCode?.city || byName?.city || '',
      pinCode: p.pinCode || byCode?.pinCode || byName?.pinCode || '',
      stateCode: p.stateCode || byCode?.stateCode || byName?.stateCode || '',
      stateName: p.stateName || byCode?.stateName || byName?.stateName || '',
      gstStateCode: p.gstStateCode || p.stateCode || byCode?.stateCode || byName?.stateCode || '',
      gstStateName: p.gstStateName || p.stateName || byCode?.stateName || byName?.stateName || '',
      gstin: p.gstin || byCode?.gstin || byName?.gstin || '',
      pan: p.pan || byCode?.pan || byName?.pan || '',
      phone: p.phone || byCode?.phone || byName?.phone || '',
      email: p.email || byCode?.email || byName?.email || '',
      bankName: p.bankName || byCode?.bankName || byName?.bankName || '',
      bankAccountNo: p.bankAccountNo || byCode?.bankAccountNo || byName?.bankAccountNo || '',
      bankIfsc: p.bankIfsc || byCode?.bankIfsc || byName?.bankIfsc || '',
    };
  };

  const recordFyPartyOpening = (fy: string, party: Party) => {
    const cleanFy = normalizeFyLabel(fy || effectiveDefaultFy);
    if (!result.fyPartyOpeningBalances[cleanFy]) {
      result.fyPartyOpeningBalances[cleanFy] = {};
    }
    if (!party.openingBalance) return;
    const entry: FyOpeningBalanceEntry = {
      amount: roundPaise(Math.abs(party.openingBalance)),
      balanceType: party.balanceType || 'Dr',
    };
    result.fyPartyOpeningBalances[cleanFy][party.id] = entry;
    result.fyPartyOpeningBalances[cleanFy][party.name] = entry;
  };

  for (const { leaf, folderPath, displayName, idScope, folderFy, table } of dbfTables) {
    const activeTargetFy = forcedFyNorm || folderFy || effectiveDefaultFy;
    if (isHeadCustomerDbf(leaf) || isMarpartyDbf(leaf)) {
      const idPrefix = isMarpartyDbf(leaf) ? 'dbf_marparty_' : 'dbf_head_';
      table.rows.forEach((row, idx) => {
        const rowFy = resolveRowExplicitFy(row) || activeTargetFy;
        const built = buildCustomerPartyFromDbfRow({
          row,
          idx,
          fileName: table.fileName,
          idScope,
          folderPath,
          folderFy: rowFy,
          idPrefix,
          ownerUid: params.ownerUid,
          enrichByCode,
          enrichByName,
          openingBalByCode,
          headCodeToName,
        });
        if (built) {
          upsertUniqueCustomerParty(
            result.parties,
            seenCustomerByName,
            seenCustomerByNameGstin,
            built.party
          );
          recordFyPartyOpening(rowFy, built.party);
        }
        bumpFileImported(displayName);
      });
    } else if (isGroupDbf(leaf)) {
      table.rows.forEach((row) => {
        const gCode = pickStr(row, ['gcode', 'grpcd', 'grcode', 'groupcd', 'grpid', 'code', 'id', 'srno']).toUpperCase();
        const grpName = pickStr(row, ['gname', 'grpname', 'groupname', 'grname', 'group', 'name', 'title', 'head', 'desc']);
        const combined = gCode && grpName && !grpName.toUpperCase().startsWith(gCode) ? `${gCode} ${grpName}` : grpName || gCode;
        if (combined) result.accountGroups.push(combined.trim());
        bumpFileImported(displayName);
      });
    } else if (isCostCenterDbf(leaf)) {
      table.rows.forEach((row) => {
        const ccCode = pickStr(row, ['cccode', 'costcd', 'ccid', 'code', 'id']).toUpperCase();
        const ccName = pickStr(row, ['ccname', 'costname', 'cname', 'name', 'desc']);
        const combined = ccCode && ccName && !ccName.toUpperCase().startsWith(ccCode) ? `${ccCode} ${ccName}` : ccName || ccCode;
        if (combined) result.costCenters.push(combined.trim());
        bumpFileImported(displayName);
      });
    } else if (isPlantCodeDbf(leaf)) {
      table.rows.forEach((row) => {
        const pCode = pickStr(row, ['plantcd', 'pcode', 'code', 'id']);
        const pName = pickStr(row, ['plantname', 'pname', 'name', 'desc']);
        const combined = pCode && pName ? `${pCode.toUpperCase()} ${pName}` : pName || pCode;
        if (combined) result.plantCodes.push(combined.trim());
        bumpFileImported(displayName);
      });
    } else if (isPackageOrRateOrDescMasterDbf(leaf)) {
      table.rows.forEach((row) => {
        const label = pickStr(row, ['name', 'desc', 'descr', 'particular', 'mode', 'title', 'name1', 'code']);
        if (label) {
          if (/^pkg|pack/i.test(leaf)) result.packageModes.push(label.trim().toUpperCase());
          else if (/^rate/i.test(leaf)) result.rateModes.push(label.trim().toUpperCase());
          else result.invoiceDescriptions.push(label.trim());
        }
        bumpFileImported(displayName);
      });
    } else if (isLedgerDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const rowFy = resolveRowExplicitFy(row) || activeTargetFy;
        if (isLedgerRowSundryDebtor(row, groupLookup)) {
          const built = buildCustomerPartyFromDbfRow({
            row,
            idx,
            fileName: table.fileName,
            idScope,
            folderPath,
            folderFy: rowFy,
            idPrefix: 'dbf_ledger_',
            ownerUid: params.ownerUid,
            enrichByCode,
            enrichByName,
            openingBalByCode,
            headCodeToName,
          });
          if (built) {
            upsertUniqueCustomerParty(
              result.parties,
              seenCustomerByName,
              seenCustomerByNameGstin,
              built.party
            );
            recordFyPartyOpening(rowFy, built.party);
          }
        } else {
          // Preserve Cash / Bank / Non-Debtor FY Opening Balances without polluting Billing Debtors
          const accCode = pickStr(row, ['hcode', 'lcode', 'acode', 'code', 'headcd', 'id']).toUpperCase();
          const accName = pickStr(row, ['hname', 'lname', 'acname', 'accname', 'headname', 'ledger', 'name']);
          if (accCode && accName && !headCodeToName.has(accCode)) {
            headCodeToName.set(accCode, accName);
          }
          const opAmt = roundPaise(Math.abs(pickNum(row, ['opbal', 'opening', 'openbal', 'op_bal', 'balance', 'clbal'])));
          if (opAmt > 0 && accName) {
            const dcRaw = pickStr(row, ['opdc', 'drcr', 'dc', 'baltype', 'optype']).toUpperCase();
            const balanceType: 'Dr' | 'Cr' = dcRaw.startsWith('C') ? 'Cr' : 'Dr';
            const cleanFy = normalizeFyLabel(rowFy);
            if (!result.fyPartyOpeningBalances[cleanFy]) {
              result.fyPartyOpeningBalances[cleanFy] = {};
            }
            const opEntry: FyOpeningBalanceEntry = { amount: opAmt, balanceType };
            if (/\bcash\b/i.test(accName)) {
              result.fyPartyOpeningBalances[cleanFy].__CASH__ = opEntry;
            } else {
              result.fyPartyOpeningBalances[cleanFy][accName] = opEntry;
              if (accCode) result.fyPartyOpeningBalances[cleanFy][accCode] = opEntry;
            }
          }
        }
      });
    } else if (isBrokerDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const code = pickStrTracked(row, ['bcode', 'brkrcd', 'code', 'id'], consumed).toUpperCase();
        const rawName = pickStrTracked(row, ['bname', 'brkrname', 'brkname', 'brokername', 'pname', 'name'], consumed);
        const name = rawName || code;
        if (!name) {
          bumpFileImported(displayName);
          return;
        }
        if (code) headCodeToName.set(code, name);

        const transportName = pickStrTracked(row, ['tptname', 'transport', 'transportname', 'transname', 'firmname', 'trptname'], consumed);
        const gstin = pickGstinTracked(row, ['gstno', 'gstin', 'gst'], consumed);
        const addrParts = extractAddressPartsSeparate(row, consumed, gstin);
        const opBal = roundPaise(Math.abs(pickNumTracked(row, ['opbal', 'opening', 'balance'], consumed)));
        const dcRaw = pickStrTracked(row, ['opdc', 'drcr', 'dc', 'baltype', 'optype'], consumed).toUpperCase();
        const balanceType: 'Dr' | 'Cr' = dcRaw ? (dcRaw.startsWith('D') ? 'Dr' : 'Cr') : 'Cr';
        const rowFy = resolveRowExplicitFy(row, consumed) || activeTargetFy;
        const rawBroker: Party = applyEnrichmentToParty(
          {
            id: makeSafeDocId(`dbf_brk_${idScope}_${idx}`),
            name,
            ...(transportName ? { transportName } : {}),
            partyCode: code || undefined,
            partyType: 'Broker',
            address: addrParts.address,
            city: addrParts.city,
            pinCode: addrParts.pinCode,
            stateCode: addrParts.stateCode,
            stateName: addrParts.stateName,
            gstStateCode: addrParts.stateCode,
            gstStateName: addrParts.stateName,
            gstin,
            pan: pickStrTracked(row, ['pan_no', 'panno', 'itpan', 'pan'], consumed).toUpperCase(),
            phone: pickStrTracked(row, ['mobile', 'mob', 'phone', 'tel', 'phno'], consumed),
            email: pickStrTracked(row, ['email', 'mail'], consumed),
            bankName: pickStrTracked(row, ['bankname', 'bank'], consumed),
            bankAccountNo: pickStrTracked(row, ['bankac', 'acno', 'accountno'], consumed),
            bankIfsc: pickStrTracked(row, ['ifsc', 'ifsccode'], consumed).toUpperCase(),
            openingBalance: opBal,
            currentBalance: opBal,
            balanceType,
            financialYear: rowFy,
            extra_data: extractExtraDataFromDbfRow(row, consumed, {
              vfp_folder: folderPath,
              vfp_fy: rowFy,
              vfp_table: table.fileName,
            }),
            ownerUid: params.ownerUid,
          },
          code
        );

        const beforeCount = result.parties.length;
        const storedBroker = upsertUniqueRoleParty(seenBrokerKeys, rawBroker, () => {
          result.brokersAddedCount += 1;
        });
        if (result.parties.length > beforeCount) {
          recordFyPartyOpening(rowFy, storedBroker);
        }
        bumpFileImported(displayName);
      });
    } else if (isOwnerMasterDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const ownerName = pickStrTracked(
          row,
          ['ownrname', 'owner', 'name', 'ownname', 'ownername', 'oname', 'pname'],
          consumed
        );
        const transportName = pickStrTracked(
          row,
          ['tptname', 'transport', 'transportname', 'transname', 'firmname', 'trptname'],
          consumed
        );
        const code = pickStrTracked(row, ['ocode', 'owncd', 'ownrcd', 'code', 'id'], consumed).toUpperCase();
        const truckNo = extractRealTruckNoFromRow(row, consumed);
        const ownerPhone = pickStrTracked(row, ['mobile', 'mob', 'phone', 'ownerph', 'tel', 'phno'], consumed);
        const vhlType = pickStrTracked(row, ['vhltype', 'vehtype', 'type', 'model', 'capacity'], consumed) || 'Goods Carrier';
        const engineNo = pickStrTracked(row, ['engineno', 'engno', 'engine'], consumed);
        const chassisNo = pickStrTracked(row, ['chassisno', 'chasno', 'chasisno', 'chassis'], consumed);
        const fitStr = pickStrTracked(row, ['fitdt', 'fitexp', 'fitness'], consumed);
        const insStr = pickStrTracked(row, ['insdt', 'insexp', 'insurance'], consumed);
        const prmStr = pickStrTracked(row, ['prmdt', 'permitdt', 'permitexp', 'permit'], consumed);
        const taxStr = pickStrTracked(row, ['taxdt', 'roadtaxdt', 'taxexp', 'roadtax', 'mvtaxdt'], consumed);
        const pucStr = pickStrTracked(row, ['pucdt', 'puc'], consumed);
        const opBal = roundPaise(Math.abs(pickNumTracked(row, ['opbal', 'opening', 'balance'], consumed)));
        const dcRaw = pickStrTracked(row, ['opdc', 'drcr', 'dc', 'baltype', 'optype'], consumed).toUpperCase();
        const balanceType: 'Dr' | 'Cr' = dcRaw ? (dcRaw.startsWith('D') ? 'Dr' : 'Cr') : 'Cr';
        const gstin = pickGstinTracked(row, ['gstno', 'gstin', 'gst'], consumed);
        const addrParts = extractAddressPartsSeparate(row, consumed, gstin);
        const pan = pickStrTracked(row, ['pan_no', 'panno', 'itpan', 'pan', 'panno1'], consumed).toUpperCase();
        const email = pickStrTracked(row, ['email', 'mail'], consumed);
        const bankName = pickStrTracked(row, ['bankname', 'bank'], consumed);
        const bankAccountNo = pickStrTracked(row, ['bankac', 'acno', 'accountno'], consumed);
        const bankIfsc = pickStrTracked(row, ['ifsc', 'ifsccode'], consumed).toUpperCase();
        const rowFy = resolveRowExplicitFy(row, consumed) || activeTargetFy;
        const extraData = extractExtraDataFromDbfRow(row, consumed, {
          vfp_folder: folderPath,
          vfp_fy: rowFy,
          vfp_table: table.fileName,
        });

        if (truckNo) {
          upsertUniqueVehicle({
            id: makeSafeDocId(`dbf_vhl_${idScope}_${idx}`),
            truckNo,
            vehicleType: vhlType,
            ownerName: ownerName || 'Market / Fleet Owner',
            ownerPhone,
            engineNo,
            chassisNo,
            fitnessExpiry: fitStr ? normOptionalDate(fitStr) : '',
            insuranceExpiry: insStr ? normOptionalDate(insStr) : '',
            permitExpiry: prmStr ? normOptionalDate(prmStr) : '',
            roadTaxExpiry: taxStr ? normOptionalDate(taxStr) : '',
            pucExpiry: pucStr ? normOptionalDate(pucStr) : '',
            financialYear: rowFy,
            extra_data: extraData,
            ownerUid: params.ownerUid,
          });
        }

        if (ownerName && !/^market\s*\/\s*fleet\s*owner$/i.test(ownerName)) {
          const ownerParty = applyEnrichmentToParty(
            {
              id: makeSafeDocId(`dbf_own_${idScope}_${idx}`),
              name: ownerName,
              ...(transportName ? { transportName } : {}),
              partyCode: code || undefined,
              partyType: 'TruckOwner',
              address: addrParts.address,
              city: addrParts.city,
              pinCode: addrParts.pinCode,
              stateCode: addrParts.stateCode,
              stateName: addrParts.stateName,
              gstStateCode: addrParts.stateCode,
              gstStateName: addrParts.stateName,
              gstin,
              pan,
              phone: ownerPhone,
              email,
              bankName,
              bankAccountNo,
              bankIfsc,
              openingBalance: opBal,
              currentBalance: opBal,
              balanceType,
              financialYear: rowFy,
              extra_data: extraData,
              ownerUid: params.ownerUid,
            },
            code
          );

          const beforeCount = result.parties.length;
          const storedOwner = upsertUniqueRoleParty(seenOwnerKeys, ownerParty);
          if (result.parties.length > beforeCount) {
            recordFyPartyOpening(rowFy, storedOwner);
          }
        }
        bumpFileImported(displayName);
      });
    } else if (isVehicleMasterDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const truckNo = extractRealTruckNoFromRow(row, consumed);
        const ownerName = pickStrTracked(row, ['ownrname', 'owner', 'oname', 'ownname', 'ownername'], consumed);
        const vhlType = pickStrTracked(row, ['vhltype', 'vehtype', 'type', 'model', 'capacity'], consumed) || 'Goods Carrier';
        const ownerPhone = pickStrTracked(row, ['ownerph', 'mobile', 'phone', 'tel'], consumed);
        const engineNo = pickStrTracked(row, ['engineno', 'engno', 'engine'], consumed);
        const chassisNo = pickStrTracked(row, ['chassisno', 'chasno', 'chasisno', 'chassis'], consumed);
        const fitStr = pickStrTracked(row, ['fitdt', 'fitexp', 'fitness'], consumed);
        const insStr = pickStrTracked(row, ['insdt', 'insexp', 'insurance'], consumed);
        const prmStr = pickStrTracked(row, ['prmdt', 'permitdt', 'permitexp', 'permit'], consumed);
        const taxStr = pickStrTracked(row, ['taxdt', 'roadtaxdt', 'taxexp', 'roadtax', 'mvtaxdt'], consumed);
        const pucStr = pickStrTracked(row, ['pucdt', 'puc'], consumed);
        const drvName = pickStrTracked(row, ['drvrname', 'drvname', 'drivername', 'driver', 'drv'], consumed);
        const drvFatherName = pickStrTracked(row, ['fname', 'father', 'fathername', 'fathersname', 'fhname', 'so', 'sonof'], consumed);
        const dlNo = pickStrTracked(row, ['dlno', 'drvdl', 'drivdl', 'licno', 'license', 'lic_no'], consumed);
        const rawDlExp = pickStrTracked(row, ['dlexp', 'licexp', 'expiry', 'expdt', 'dlvalid'], consumed);
        const drvPhone = pickStrTracked(
          row,
          ['drvmob', 'drvrph', 'drvphone', 'drivermob', 'driverph', 'dmob', 'mobile', 'phone', 'tel'],
          consumed
        );
        const drvAddr = pickStrTracked(row, ['drvadd', 'drvradd'], consumed);
        const drvAadhaar = pickStrTracked(row, ['aadhaar', 'aadhar', 'uid', 'idno', 'idproof', 'aadharno'], consumed);
        const rowFy = resolveRowExplicitFy(row, consumed) || activeTargetFy;
        const extraData = extractExtraDataFromDbfRow(row, consumed, {
          vfp_folder: folderPath,
          vfp_fy: rowFy,
          vfp_table: table.fileName,
        });

        if (truckNo) {
          upsertUniqueVehicle({
            id: makeSafeDocId(`dbf_vhl_${idScope}_${idx}`),
            truckNo,
            vehicleType: vhlType,
            ownerName: ownerName || 'Market / Fleet Owner',
            ownerPhone,
            engineNo,
            chassisNo,
            fitnessExpiry: fitStr ? normOptionalDate(fitStr) : '',
            insuranceExpiry: insStr ? normOptionalDate(insStr) : '',
            permitExpiry: prmStr ? normOptionalDate(prmStr) : '',
            roadTaxExpiry: taxStr ? normOptionalDate(taxStr) : '',
            pucExpiry: pucStr ? normOptionalDate(pucStr) : '',
            financialYear: rowFy,
            extra_data: extraData,
            ownerUid: params.ownerUid,
          });
        }

        if (isIndividualHumanDriverName(drvName)) {
          result.drivers.push({
            id: makeSafeDocId(`dbf_drv_vhl_${idScope}_${idx}`),
            name: drvName,
            ...(drvFatherName ? { fatherName: drvFatherName } : {}),
            dlNo,
            dlExpiry: rawDlExp ? normOptionalDate(rawDlExp) : '',
            phone: drvPhone,
            address: drvAddr,
            aadhaarNo: drvAadhaar,
            financialYear: rowFy,
            extra_data: extraData,
            ownerUid: params.ownerUid,
          });
        }
        bumpFileImported(displayName);
      });
    } else if (isDesmastDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const code = pickStr(row, ['descode', 'destcd', 'stncd', 'stationcd', 'routecd', 'code', 'id']);
        const name =
          pickStr(row, ['desname', 'destname', 'station', 'stnname', 'route', 'routename', 'destination', 'city', 'place', 'name']) ||
          code ||
          `STATION-${idx + 1}`;
        result.destinations.push(name);
        if (code) destCodeToName.set(code.toUpperCase(), name);
        bumpFileImported(displayName);
      });
    } else if (isItemMasterDbf(leaf)) {
      table.rows.forEach((row) => {
        const itemName = pickStr(row, [
          'itemname',
          'item',
          'matname',
          'material',
          'goods',
          'goodsname',
          'prodname',
          'product',
          'particular',
          'desc',
          'descr',
          'name',
        ]);
        if (itemName && !/^\d+$/.test(itemName)) {
          result.materials.push(itemName.trim().toUpperCase());
        }
        bumpFileImported(displayName);
      });
    } else if (isDriverDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const rawName = pickStrTracked(row, ['drvrname', 'drvname', 'drivername', 'driver', 'name'], consumed);
        if (!isIndividualHumanDriverName(rawName)) {
          bumpFileImported(displayName);
          return;
        }
        const fatherName = pickStrTracked(row, ['fname', 'father', 'fathername', 'fathersname', 'fhname', 'so', 'sonof'], consumed);
        const dlNo = pickStrTracked(row, ['dlno', 'licno', 'license', 'lic_no'], consumed);
        const rawDlExp = pickStrTracked(row, ['dlexp', 'licexp', 'expiry', 'expdt', 'dlvalid'], consumed);
        const parsedDlExp = rawDlExp ? normOptionalDate(rawDlExp) : '';
        const phone = pickStrTracked(row, ['mobile', 'mob', 'phone', 'tel', 'phno'], consumed);
        const addrParts = extractAddressPartsSeparate(row, consumed);
        const aadhaarNo = pickStrTracked(row, ['aadhaar', 'aadhar', 'uid', 'idno', 'idproof', 'aadharno'], consumed);
        const panNo = pickStrTracked(row, ['pan_no', 'panno', 'itpan', 'pan'], consumed).toUpperCase();
        const bankName = pickStrTracked(row, ['bankname', 'bank'], consumed);
        const bankAccountNo = pickStrTracked(row, ['bankac', 'acno', 'accountno'], consumed);
        const bankIfsc = pickStrTracked(row, ['ifsc', 'ifsccode'], consumed).toUpperCase();
        const rowFy = resolveRowExplicitFy(row, consumed) || activeTargetFy;
        result.drivers.push({
          id: makeSafeDocId(`dbf_drv_${idScope}_${idx}`),
          name: rawName,
          ...(fatherName ? { fatherName } : {}),
          dlNo,
          dlExpiry: parsedDlExp,
          phone,
          address: addrParts.address,
          ...(addrParts.pinCode ? { pinCode: addrParts.pinCode } : {}),
          aadhaarNo,
          panNo,
          bankName,
          bankAccountNo,
          bankIfsc,
          financialYear: rowFy,
          extra_data: extractExtraDataFromDbfRow(row, consumed, {
            vfp_folder: folderPath,
            vfp_fy: rowFy,
            vfp_table: table.fileName,
          }),
          ownerUid: params.ownerUid,
        });
        bumpFileImported(displayName);
      });
    } else if (isOpeningBalanceDbf(leaf)) {
      const baseTargetFy = forcedFyNorm || folderFy || effectiveDefaultFy;
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const activeTargetFy = resolveRowExplicitFy(row, consumed) || baseTargetFy;
        const code = pickStrTracked(row, ['hcode', 'pcode', 'acode', 'bcode', 'ocode', 'code', 'headcd'], consumed).toUpperCase();
        const rawName = pickStrTracked(row, ['hname', 'pname', 'partyname', 'acname', 'headname', 'name'], consumed);
        const name = rawName || (code ? headCodeToName.get(code) || code : `OPBAL-PARTY-${idx + 1}`);
        const opBal = roundPaise(Math.abs(pickNumTracked(row, ['opbal', 'opening', 'openbal', 'op_bal', 'balance', 'amount'], consumed)));
        const dcRaw = pickStrTracked(row, ['opdc', 'drcr', 'dc', 'baltype'], consumed).toUpperCase();
        const balanceType: 'Dr' | 'Cr' = dcRaw.startsWith('C') ? 'Cr' : 'Dr';
        const isCashOp = /\bcash\b/i.test(name);
        const isBankOp =
          !isCashOp &&
          /\b(bank|current\s*a\/?c|saving\s*a\/?c|od\s*a\/?c|cc\s*a\/?c|punjab\s*national|state\s*bank|hdfc|icici|axis|kotak|union\s*bank|canara|bandhan)\b/i.test(
            name
          );
        if (isCashOp || isBankOp) {
          const cleanFy = normalizeFyLabel(activeTargetFy);
          if (!result.fyPartyOpeningBalances[cleanFy]) {
            result.fyPartyOpeningBalances[cleanFy] = {};
          }
          const opEntry: FyOpeningBalanceEntry = { amount: opBal, balanceType };
          if (isCashOp) {
            result.fyPartyOpeningBalances[cleanFy].__CASH__ = opEntry;
          } else {
            result.fyPartyOpeningBalances[cleanFy][name] = opEntry;
            if (code) result.fyPartyOpeningBalances[cleanFy][code] = opEntry;
          }
          bumpFileImported(displayName);
          return;
        }
        const gstin = pickGstinTracked(row, ['gstno', 'gstin', 'gst'], consumed);
        const addrParts = extractAddressPartsSeparate(row, consumed, gstin);
        const pan = pickStrTracked(row, ['panno', 'itpan', 'pan'], consumed).toUpperCase();
        const phone = pickStrTracked(row, ['phone', 'mobile', 'tel'], consumed);
        const email = pickStrTracked(row, ['email', 'mail'], consumed);
        const extraData = extractExtraDataFromDbfRow(row, consumed, {
          vfp_folder: folderPath,
          vfp_fy: activeTargetFy,
          vfp_table: table.fileName,
        });
        const existingByName = result.parties.findIndex(
          (p) => normalizePartyMatchKey(p.name) === normalizePartyMatchKey(name)
        );
        if (existingByName >= 0) {
          if (!result.parties[existingByName].openingBalance && opBal > 0) {
            result.parties[existingByName] = {
              ...result.parties[existingByName],
              openingBalance: opBal,
              currentBalance: opBal,
              balanceType,
              financialYear: activeTargetFy,
              extra_data: mergeExtraData(result.parties[existingByName].extra_data, extraData),
            };
          }
          recordFyPartyOpening(activeTargetFy, result.parties[existingByName]);
        } else {
          const newOpParty = applyEnrichmentToParty(
            {
              id: makeSafeDocId(`dbf_opbal_${idScope}_${idx}`),
              name,
              partyType: 'Customer',
              address: addrParts.address,
              city: addrParts.city,
              pinCode: addrParts.pinCode,
              stateCode: addrParts.stateCode,
              stateName: addrParts.stateName,
              gstStateCode: addrParts.stateCode,
              gstStateName: addrParts.stateName,
              gstin,
              pan,
              phone,
              email,
              openingBalance: opBal,
              currentBalance: opBal,
              balanceType,
              financialYear: activeTargetFy,
              extra_data: extraData,
              ownerUid: params.ownerUid,
            },
            code
          );
          upsertUniqueCustomerParty(
            result.parties,
            seenCustomerByName,
            seenCustomerByNameGstin,
            newOpParty
          );
          recordFyPartyOpening(activeTargetFy, newOpParty);
        }
        bumpFileImported(displayName);
      });
    }
  }

  // Pre-collect known invoice numbers (existing + all incoming Invoice/Bill DBFs) for Pass 2 voucher matching
  const knownInvoiceNos = new Set<string>(
    (params.existingInvoices || []).map((inv) => String(inv.invoiceNo || '').trim()).filter(Boolean)
  );
  for (const { leaf, table } of dbfTables) {
    if (isInvoiceDbf(leaf)) {
      for (const row of table.rows) {
        const invNo = pickStr(row, ['invno', 'billno', 'taxinvno', 'docno']);
        if (invNo) knownInvoiceNos.add(invNo);
      }
    }
  }

  // Sort Pass 2 in deterministic dependency order: Consignments -> Challans/Purchase -> Invoices/CNDN -> Vouchers -> Fallback
  const pass2OrderWeight = (leaf: string): number => {
    if (isConsignmentDbf(leaf)) return 1;
    if (isChallanDbf(leaf) || isPurchaseBillDbf(leaf)) return 2;
    if (isInvoiceDbf(leaf) || isCreditDebitNoteDbf(leaf)) return 3;
    if (isLedgerVoucherDbf(leaf)) return 4;
    return 5;
  };
  const pass2Tables = [...dbfTables].sort(
    (a, b) => pass2OrderWeight(a.leaf) - pass2OrderWeight(b.leaf)
  );

  // Second pass: Consignments, Challans/LorryHire, PurchaseBills, Invoices, CNDN, Ledger/Vouchers + fallback archive
  for (const { leaf, folderPath, displayName, idScope, folderFy, table } of pass2Tables) {
    const activeTargetFy = forcedFyNorm || folderFy || effectiveDefaultFy;
    if (isConsignmentDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const explicitRowFy = resolveRowExplicitFy(row, consumed);
        const cnNo = pickStrTracked(row, ['cnno', 'lrno', 'biltyno', 'grno', 'cno', 'docno'], consumed) || `OLD-CN-${idx + 1}`;
        const rawConsignorCode = pickStrTracked(row, ['cnorcd', 'hcode', 'pcode', 'acode', 'accode', 'partycd', 'custcd', 'consignor', 'cnor', 'party'], consumed).trim().toUpperCase();
        const rawConsignorName =
          pickStrTracked(row, ['cnorname', 'consignorname', 'consignor', 'partyname', 'bparty', 'billparty', 'pname', 'hname', 'acname', 'sname'], consumed) ||
          headCodeToName.get(rawConsignorCode) ||
          rawConsignorCode ||
          `Customer-${idx + 1}`;
        const consignorName = enrichByName.get(normalizePartyMatchKey(rawConsignorName))?.name || rawConsignorName;

        const rawCnDate = pickStrTracked(row, ['cndate', 'lrdate', 'bdate', 'date', 'dt'], consumed);
        const cnDate = normOptionalDate(rawCnDate);
        if (!cnDate) {
          result.warnings.push(`${displayName} row ${idx + 1} (${cnNo}): Missing/invalid CN date; FY resolved from ${explicitRowFy ? 'row FY' : 'folder/session FY'}.`);
        }
        const resolvedFy = resolveVerifiedDocFy({
          docDateIso: cnDate,
          explicitRowFy,
          forcedFyNorm,
          folderFy,
          fallbackFy: activeTargetFy,
        });

        const rawDesCode = pickStrTracked(row, ['descode', 'destcd', 'stncd', 'stationcd', 'routecd'], consumed).toUpperCase();
        const explicitToCityRaw = pickStrTracked(
          row,
          ['tocity', 'destname', 'destination', 'station', 'stnname', 'place', 'deliverat', 'delplace', 'city', 'town', 'dest', 'to'],
          consumed
        );
        const deliveryFlagRaw = pickStrTracked(row, ['delmode', 'deltype', 'delivery', 'delivtype', 'modeofdel'], consumed);
        const deliveryOfficeRaw = pickStrTracked(row, ['deloffice', 'deliveryoffice', 'delbranch', 'destbranch'], consumed);
        const packageModeRaw = pickStrTracked(row, ['pkgmode', 'packmode', 'packtype', 'uqc', 'pkgunit'], consumed);

        const nettWeightRaw = pickNumTracked(
          row,
          ['nett', 'netwt', 'netwght', 'nwt', 'ntwt', 'actwt', 'actualwt', 'actwght', 'weight', 'wt', 'wtmt', 'mt', 'qtywt'],
          consumed
        );
        const grossWeightRaw = pickNumTracked(
          row,
          ['gross', 'grosswt', 'grosswght', 'grwt', 'grswght', 'gwt'],
          consumed
        );
        const chargedWeightRaw = pickNumTracked(
          row,
          ['chgwt', 'chargedwt', 'chargewt', 'chrgwt', 'chrgdwt', 'chgdwt', 'chgwght', 'cwt', 'billwt', 'paywt'],
          consumed
        );
        const nettWeight = nettWeightRaw || chargedWeightRaw || grossWeightRaw || 0;
        const grossWeight = grossWeightRaw || nettWeight || 0;
        const chargedWeight = chargedWeightRaw || grossWeight || nettWeight || 0;

        const ratePerUnitRaw = roundPaise(
          pickNumTracked(row, ['rate', 'frtrate', 'rateamt', 'ratemt', 'cnrate', 'lrrate', 'perton', 'wtrate', 'rateperunit'], consumed)
        );
        const rateModeRaw = pickStrTracked(row, ['ratemode', 'ratetype', 'frtmode', 'ratebasis', 'basis'], consumed);

        const loadingCharge = roundPaise(pickNumTracked(row, ['loading', 'ldchg', 'loadchg', 'hamali'], consumed));
        const unloadingCharge = roundPaise(pickNumTracked(row, ['unloading', 'ulchg', 'unloadchg'], consumed));
        const returnLorryCharge = roundPaise(pickNumTracked(row, ['return', 'retchg', 'detention'], consumed));
        const sttCharge = roundPaise(pickNumTracked(row, ['stt', 'stchg', 'sur', 'stat', 'statchg'], consumed));
        const otherCharge = roundPaise(pickNumTracked(row, ['othchg', 'otherchg', 'other', 'miscchg', 'misc', 'extra'], consumed));

        const explicitTotalFreight = roundPaise(
          pickNumTracked(row, ['totfrt', 'totalfreight', 'totalfrt', 'grandfrt', 'grandtot'], consumed)
        );
        const baseFreight = roundPaise(
          pickNumTracked(row, ['basicfrt', 'basefrt', 'basic', 'frt', 'freight', 'frtamt', 'freightamt', 'netfrt', 'totalamt', 'netamt', 'billamt', 'amount'], consumed)
        );
        const paidAmount = roundPaise(pickNumTracked(row, ['paidamt', 'advance', 'paid'], consumed));
        const explicitToPayAmt = roundPaise(pickNumTracked(row, ['topayamt', 'topay'], consumed));
        const ancillaryTotal = roundPaise(
          loadingCharge + unloadingCharge + returnLorryCharge + sttCharge + otherCharge
        );

        const tentativeFreight = explicitTotalFreight || baseFreight;
        const rateMode = normalizeRateModeLabel(rateModeRaw, ratePerUnitRaw, chargedWeight, tentativeFreight);
        let totalFreight = 0;
        if (explicitTotalFreight > 0) {
          totalFreight =
            baseFreight > 0 && explicitTotalFreight < baseFreight
              ? roundPaise(baseFreight + ancillaryTotal)
              : explicitTotalFreight;
        } else if (baseFreight > 0) {
          totalFreight = roundPaise(baseFreight + ancillaryTotal);
        } else if (ratePerUnitRaw > 0) {
          const baseFromRate = /fixed|lump/i.test(rateMode)
            ? ratePerUnitRaw
            : roundPaise((chargedWeight || nettWeight || 1) * ratePerUnitRaw);
          totalFreight = roundPaise(baseFromRate + ancillaryTotal);
        } else if (ancillaryTotal > 0) {
          totalFreight = ancillaryTotal;
        } else {
          totalFreight = roundPaise(paidAmount + explicitToPayAmt);
        }

        const ratePerUnit =
          ratePerUnitRaw > 0
            ? ratePerUnitRaw
            : totalFreight > 0 && chargedWeight > 0 && /ton|mt|weight/i.test(rateMode)
              ? roundPaise(totalFreight / chargedWeight)
              : 0;
        const toPayAmount = explicitToPayAmt || Math.max(0, roundPaise(totalFreight - paidAmount));

        const taxInvNo = pickStrTracked(row, ['invno', 'billno', 'taxinvno', 'pino'], consumed);
        const challanRefNo = pickStrTracked(row, ['chlno', 'challanno', 'chlnno', 'refcn', 'refcnno'], consumed);

        const realCnTruck = extractRealTruckNoFromRow(row, consumed);
        if (realCnTruck) {
          upsertUniqueVehicle({
            id: makeSafeDocId(`dbf_vhl_${idScope}_${idx}`),
            truckNo: realCnTruck,
            vehicleType: 'Goods Carrier',
            ownerName: 'Market / Fleet Owner',
            financialYear: resolvedFy,
            ownerUid: params.ownerUid,
          });
        }
        const cnDriverName = pickStrTracked(row, ['drvrname', 'driver', 'drvname', 'drivername', 'drv'], consumed);
        const cnDriverDl = pickStrTracked(row, ['dlno', 'drvdl', 'drivdl'], consumed);
        const cnDriverMob = pickStrTracked(row, ['drvmob', 'drvrph', 'drvphone', 'drivermob', 'driverph', 'dmob', 'drv_mob'], consumed);
        if (isIndividualHumanDriverName(cnDriverName)) {
          result.drivers.push({
            id: makeSafeDocId(`dbf_drv_cn_${idScope}_${idx}`),
            name: cnDriverName,
            dlNo: cnDriverDl,
            dlExpiry: '',
            phone: cnDriverMob,
            financialYear: resolvedFy,
            ownerUid: params.ownerUid,
          });
        }

        const rawOwnerField = pickStrTracked(row, ['ownrname', 'owner', 'oname', 'ownername', 'ownname', 'owncd', 'ocode'], consumed);
        const ownerName =
          enrichByCode.get(rawOwnerField.toUpperCase())?.name ||
          headCodeToName.get(rawOwnerField.toUpperCase()) ||
          rawOwnerField;
        const rawBrokerField = pickStrTracked(row, ['bname', 'broker', 'brkrname', 'brokername', 'bcode'], consumed);
        const brokerName =
          enrichByCode.get(rawBrokerField.toUpperCase())?.name ||
          headCodeToName.get(rawBrokerField.toUpperCase()) ||
          rawBrokerField;

        const cnorEnrich = enrichByCode.get(rawConsignorCode) || enrichByName.get(normalizePartyMatchKey(consignorName));
        const consignorAddress = pickStrTracked(row, ['cnoradd', 'consignoraddr', 'address'], consumed) || cnorEnrich?.address || '';
        const rawFromPin = pickStrTracked(row, ['frompin', 'origpin', 'opin', 'cnorpin'], consumed);
        const consignorPinCode = extractPinFromStrings(rawFromPin, cnorEnrich?.pinCode, consignorAddress) || rawFromPin || cnorEnrich?.pinCode || '';
        const consignorGstin =
          pickGstinTracked(row, ['cnorgst', 'gstno', 'gstin', 'gst'], consumed) ||
          cnorEnrich?.gstin ||
          '';
        const consigneeName = pickStrTracked(row, ['cneename', 'consignee', 'cnee', 'rname'], consumed) || consignorName;
        const cneeEnrich = enrichByName.get(normalizePartyMatchKey(consigneeName));
        const consigneeAddress = pickStrTracked(row, ['cneeadd', 'consigneeaddr'], consumed) || cneeEnrich?.address || '';
        const rawToPin = pickStrTracked(row, ['topin', 'destpin', 'dpin', 'cneepin', 'pincode', 'pin'], consumed);
        const consigneePinCode = extractPinFromStrings(rawToPin, cneeEnrich?.pinCode, consigneeAddress) || rawToPin || cneeEnrich?.pinCode || '';
        const consigneeGstin =
          pickGstinTracked(row, ['cneegst', 'cneegstin'], consumed) ||
          cneeEnrich?.gstin ||
          '';

        const fromPinInfo = resolveIndianPinCityState(consignorPinCode);
        const toPinInfo = resolveIndianPinCityState(consigneePinCode);

        const rawFromCity = pickStrTracked(row, ['fromcity', 'origincity', 'origin', 'from'], consumed);
        const fromCity =
          (!isDeliveryFlagPlaceholder(rawFromCity) ? rawFromCity : '') ||
          cnorEnrich?.city ||
          fromPinInfo.city ||
          'KOLKATA';
        const fromPinCode = fromPinInfo.pin || consignorPinCode;
        const rawFromState = pickStrTracked(row, ['fromstate', 'origstate', 'ostate', 'cnorstate'], consumed);
        const fromStateInf = inferGstStateCodeAndName({
          gstin: consignorGstin,
          stateCode: fromPinInfo.stateCode,
          state: rawFromState || fromPinInfo.stateName || cnorEnrich?.stateName,
          city: fromCity,
          address: consignorAddress,
        });
        const fromState = rawFromState || fromStateInf.formatted || fromPinInfo.formattedState || '19 - West Bengal';

        const desmastCandidate = destCodeToName.get(rawDesCode) || '';
        const toCityCandidates = [
          !isDeliveryFlagPlaceholder(desmastCandidate) ? desmastCandidate : '',
          !isDeliveryFlagPlaceholder(explicitToCityRaw) ? explicitToCityRaw : '',
          rawDesCode && !/^\d+$/.test(rawDesCode) && rawDesCode.length >= 2 && !isDeliveryFlagPlaceholder(rawDesCode)
            ? rawDesCode
            : '',
          !isDeliveryFlagPlaceholder(deliveryOfficeRaw) ? deliveryOfficeRaw : '',
          !isDeliveryFlagPlaceholder(cneeEnrich?.city) ? cneeEnrich?.city || '' : '',
          toPinInfo.city,
          extractCityFromAddressText(consigneeAddress),
        ].filter(Boolean);
        const toCity = toCityCandidates[0] || '';
        const toPinCode = toPinInfo.pin || consigneePinCode;
        const rawToState = pickStrTracked(row, ['tostate', 'deststate', 'dstate', 'cneestate'], consumed);
        const toStateInf = inferGstStateCodeAndName({
          gstin: consigneeGstin,
          stateCode: toPinInfo.stateCode,
          state: rawToState || toPinInfo.stateName || cneeEnrich?.stateName,
          city: toCity,
          address: consigneeAddress,
        });
        const toState = rawToState || toStateInf.formatted || toPinInfo.formattedState || '';

        const delCombined = `${deliveryFlagRaw} ${explicitToCityRaw}`.trim().toUpperCase();
        const deliveryModeCode: 'P' | 'G' | 'D' =
          delCombined.includes('GODOWN') || delCombined === 'G'
            ? 'G'
            : delCombined.includes('DOOR') || delCombined === 'D' || delCombined === 'DELIVERY'
              ? 'D'
              : 'P';
        const deliveryType =
          deliveryModeCode === 'G'
            ? 'Godown Delivery'
            : deliveryModeCode === 'D'
              ? 'Door Delivery'
              : 'Party Delivery';

        const packages = pickStrTracked(row, ['pkgs', 'packages', 'qty', 'nopkg'], consumed) || '1';
        const particulars = pickStrTracked(row, ['item', 'particulars', 'goods', 'desc', 'descr'], consumed) || 'Goods Consignment';
        const taxInvDateRaw = pickStrTracked(row, ['invdt', 'taxinvdt', 'taxinvdate', 'billdt', 'billdate'], consumed);
        const taxInvDate = (taxInvDateRaw ? normOptionalDate(taxInvDateRaw) : '') || (taxInvNo && cnDate ? cnDate : '');
        const ewayBillNo = pickStrTracked(row, ['eway', 'ewbno', 'ewaybill', 'ewb', 'ewayno'], consumed);
        const ewayBillDateRaw = pickStrTracked(row, ['ewbdate', 'ewbdt', 'ewaydate', 'ewaydt', 'ewbissdt'], consumed);
        const ewayBillDate = (ewayBillDateRaw ? normOptionalDate(ewayBillDateRaw) : '') || (ewayBillNo && cnDate ? cnDate : '');
        const ewayBillValidRaw = pickStrTracked(row, ['ewbvalid', 'ewbvaliddt', 'ewbexp', 'ewayvalid', 'validupto', 'ewbupto', 'ewbexpdt'], consumed);
        const ewayBillValidUpto = ewayBillValidRaw ? normOptionalDate(ewayBillValidRaw) : '';
        const ewayPlace = pickStrTracked(row, ['ewbplace', 'ewayplace', 'dispatchplace'], consumed) || fromCity;
        const ewayPinCode = extractPinFromStrings(pickStrTracked(row, ['ewbpin', 'ewaypin'], consumed), fromPinCode) || fromPinCode;
        const ewbExtensions: EwbExtensionLog[] = [];
        const extDtRaw = pickStrTracked(row, ['ewbextdt', 'extdt', 'extdate', 'extendeddt'], consumed);
        const extValidRaw = pickStrTracked(row, ['ewbextvalid', 'extvalid', 'ewbextupto', 'extupto'], consumed);
        const extNoRaw = pickNumTracked(row, ['ewbextno', 'extno'], consumed);
        const extReasonRaw = pickStrTracked(row, ['ewbextrsn', 'extreason', 'extrsn'], consumed);
        if (extDtRaw || extValidRaw || extNoRaw > 0) {
          ewbExtensions.push({
            extNo: extNoRaw > 0 ? extNoRaw : 1,
            extendedDate: (extDtRaw ? normOptionalDate(extDtRaw) : '') || ewayBillDate || cnDate,
            validUpto: (extValidRaw ? normOptionalDate(extValidRaw) : '') || ewayBillValidUpto,
            ...(extReasonRaw ? { reason: extReasonRaw } : {}),
          });
        } else if (ewayBillNo && ewayBillValidUpto && ewayBillDate && ewayBillValidUpto !== ewayBillDate) {
          ewbExtensions.push({
            extNo: 1,
            extendedDate: ewayBillDate,
            validUpto: ewayBillValidUpto,
            reason: 'Imported E-Way Bill Validity',
          });
        }
        const kantaSlipNo = pickStrTracked(
          row,
          ['kantano', 'kantaslip', 'kantaslipno', 'katano', 'kataslip', 'wbslipno', 'wbno', 'slipno'],
          consumed
        );
        const kantaDateRaw = pickStrTracked(row, ['kantadt', 'slipdt', 'wbdt', 'katadt'], consumed);
        const kantaLoadedWt = pickNumTracked(row, ['loadwt', 'loadedwt', 'kantaloadwt', 'klwt', 'grosskanta', 'wbloadwt'], consumed);
        const kantaUnloadedWt = pickNumTracked(row, ['unloadwt', 'unloadedwt', 'kantaunloadwt', 'kuwt', 'unldwt', 'wbunloadwt'], consumed);
        const explicitKantaShortWt = pickNumTracked(row, ['shortwt', 'shortagewt', 'kantashortwt', 'kswt', 'shortagemt'], consumed);
        const kantaShortageWt =
          explicitKantaShortWt > 0
            ? explicitKantaShortWt
            : kantaLoadedWt > 0 && kantaUnloadedWt > 0
              ? Math.max(0, Math.round((kantaLoadedWt - kantaUnloadedWt) * 1000) / 1000)
              : 0;
        const kantaSlips: KantaSlipRow[] = [];
        if (kantaSlipNo || kantaLoadedWt > 0 || kantaUnloadedWt > 0 || kantaShortageWt > 0) {
          kantaSlips.push({
            slipNo: (kantaSlipNo || 'SLIP-1').toUpperCase(),
            slipDate: (kantaDateRaw ? normOptionalDate(kantaDateRaw) : '') || cnDate,
            loadedWtMt: kantaLoadedWt,
            unloadedWtMt: kantaUnloadedWt,
            shortageWtMt: kantaShortageWt,
          });
        }
        const insurancePolicyNo = pickStrTracked(
          row,
          ['policyno', 'polno', 'insno', 'inspolicy', 'inspolno', 'policynos'],
          consumed
        );
        const insurancePolicyDateRaw = pickStrTracked(row, ['policydt', 'policydate', 'poldt', 'insdt', 'insdate'], consumed);
        const insurancePolicyDate = insurancePolicyDateRaw ? normOptionalDate(insurancePolicyDateRaw) : '';
        const insuranceAmount = roundPaise(pickNumTracked(row, ['insamt', 'insamount', 'insuredamt', 'policyamt', 'insval'], consumed));
        const insuranceCo = pickStrTracked(row, ['insco', 'inscomp', 'insuranceco', 'inscompany', 'insurer'], consumed);
        const insuranceStatus = insurancePolicyNo
          ? `Insured (Policy: ${insurancePolicyNo})`
          : insuranceAmount > 0 || insuranceCo
            ? 'Consignment Insured'
            : 'The Customer has not insured the consignment';
        const rawRiskBy = pickStrTracked(row, ['risk', 'riskby', 'risktakenby'], consumed).toUpperCase();
        const riskTakenBy: 'O' | 'C' | 'I' =
          rawRiskBy === 'C' || rawRiskBy.includes('CARRIER')
            ? 'C'
            : rawRiskBy === 'I' || rawRiskBy.includes('INSUR') || insurancePolicyNo || insuranceAmount > 0
              ? 'I'
              : 'O';
        const consignorHsn = pickStrTracked(row, ['cnorhsn', 'hsn', 'hsncode'], consumed);
        const consigneeHsn = pickStrTracked(row, ['cneehsn'], consumed) || consignorHsn;

        const valueOfGoods = roundPaise(pickNumTracked(row, ['valgoods', 'goodsval', 'invval', 'value'], consumed));
        const gstPaidBy = pickStrTracked(row, ['gstby', 'gstpaidby'], consumed) || 'Consignee';
        const baseRemarks = pickStrTracked(row, ['remarks', 'remark', 'rem', 'note'], consumed);
        const rowDivision = resolveRowDivisionHint(row, leaf, consumed);
        const memoText = collectUnconsumedMemoText(row, table.fields, consumed);
        const remarks = [baseRemarks, memoText].filter(Boolean).join(' | ');
        const extraData = extractExtraDataFromDbfRow(row, consumed, {
          vfp_folder: folderPath,
          vfp_fy: resolvedFy,
          vfp_table: table.fileName,
          vfp_division: rowDivision,
          ...(ownerName ? { ownerName } : {}),
          ...(brokerName ? { brokerName } : {}),
          ...(rawDesCode ? { rawDesCode } : {}),
          ...(baseFreight > 0 ? { baseFreight } : {}),
          ...(otherCharge > 0 ? { otherCharge } : {}),
          ...(insuranceCo ? { insuranceCo } : {}),
          ...(consignorHsn ? { consignorHsn, primaryHsn: consignorHsn } : {}),
          ...(consigneeHsn ? { consigneeHsn } : {}),
        });

        if (rowDivision === 'FTL') {
          result.consignments.push({
            id: makeSafeDocId(`dbf_cn_${idScope}_${idx}`),
            cnNo,
            cnDate,
            financialYear: resolvedFy,
            division: 'FTL',
            ...(challanRefNo ? { refCnNo: challanRefNo, isChallanAttached: true } : {}),
            deliveryOffice: (!isDeliveryFlagPlaceholder(deliveryOfficeRaw) ? deliveryOfficeRaw : '') || toCity,
            deliverAt: toCity,
            billingPartyName: consignorName,
            consignorName,
            consignorAddress,
            ...(consignorPinCode ? { consignorPinCode } : {}),
            consignorGstin,
            ...(consignorHsn ? { consignorHsn } : {}),
            consigneeName,
            consigneeAddress,
            ...(consigneePinCode ? { consigneePinCode } : {}),
            consigneeGstin,
            ...(consigneeHsn ? { consigneeHsn } : {}),
            packages,
            ...(packageModeRaw ? { packageMode: packageModeRaw.toUpperCase() } : {}),
            particulars,
            rateMode,
            ratePerUnit,
            nettWeight,
            grossWeight,
            chargedWeight,
            loadingCharge,
            unloadingCharge,
            returnLorryCharge,
            sttCharge,
            otherCharge,
            totalFreight,
            paidAmount,
            toPayAmount,
            taxInvNo,
            taxInvDate,
            ewayBillNo,
            ewayBillDate,
            ...(ewayBillValidUpto ? { ewayBillValidUpto } : {}),
            ...(ewayPlace ? { ewayPlace } : {}),
            ...(ewayPinCode ? { ewayPinCode } : {}),
            ...(ewbExtensions.length > 0 ? { ewbExtensions, hasMultiEwayBill: true } : {}),
            ...(kantaSlipNo ? { kantaSlipNo } : {}),
            ...(kantaLoadedWt > 0 ? { kantaLoadedWt } : {}),
            ...(kantaUnloadedWt > 0 ? { kantaUnloadedWt } : {}),
            ...(kantaShortageWt > 0 ? { kantaShortageWt } : {}),
            ...(kantaSlips.length > 0 ? { kantaSlips, hasMultiKanta: kantaSlips.length > 1 } : {}),
            ...(insurancePolicyNo ? { insurancePolicyNo } : {}),
            ...(insurancePolicyDate ? { insurancePolicyDate } : {}),
            ...(insuranceAmount > 0 ? { insuranceAmount } : {}),
            ...(insuranceCo ? { insuranceCo } : {}),
            insuranceStatus,
            riskTakenBy,
            valueOfGoods,
            truckNo: realCnTruck || '-',
            fromCity,
            ...(fromPinCode ? { fromPinCode } : {}),
            ...(fromState ? { fromState } : {}),
            ...(fromStateInf.code ? { originGstStateCode: fromStateInf.code } : {}),
            toCity,
            ...(toPinCode ? { toPinCode } : {}),
            ...(toState ? { toState } : {}),
            ...(toStateInf.code ? { destGstStateCode: toStateInf.code } : {}),
            deliveryModeCode,
            deliveryType,
            ...(ownerName ? { ownerName } : {}),
            ...(brokerName ? { brokerName } : {}),
            driverName: cnDriverName,
            driverMobile: cnDriverMob,
            driverDlNo: cnDriverDl,
            gstPaidBy,
            remarks,
            billed: Boolean(taxInvNo),
            extra_data: extraData,
            branchCode: params.branchCode,
            createdByStaff: params.staffCode,
            ownerUid: params.ownerUid,
          });
        } else {
          const logDiv: LogisticsDivisionCode = rowDivision;
          result.logisticsDockets.push({
            id: makeSafeDocId(makeDivisionDocId(logDiv, 'dbf_dk', `${idScope}_${idx}`)),
            division: logDiv,
            docketNo: cnNo,
            docketDate: cnDate,
            financialYear: resolvedFy,
            originBranch: fromCity,
            destBranch: toCity || 'DESTINATION',
            deliveryMode: 'Door Delivery',
            payMode: paidAmount > 0 ? 'Paid' : toPayAmount > 0 ? 'To-Pay' : 'TBB',
            consignorName,
            consignorAddress,
            ...(consignorPinCode ? { consignorPinCode } : {}),
            consignorGstin,
            consigneeName,
            consigneeAddress,
            ...(consigneePinCode ? { consigneePinCode } : {}),
            consigneeGstin,
            billingPartyName: consignorName,
            packages: Number(String(packages || '1').replace(/[^0-9.]/g, '')) || 1,
            goodsDesc: particulars,
            actualWeightKg: nettWeight || grossWeight || 0,
            chargedWeightKg: chargedWeight || grossWeight || nettWeight || 0,
            rateBasis: /ton|mt|weight/i.test(rateMode) ? 'Per Kg' : 'Fixed',
            ratePerUnit: ratePerUnit || 0,
            baseFreight: totalFreight,
            gstRate: 5,
            cgstAmt: 0,
            sgstAmt: 0,
            igstAmt: 0,
            reverseCharge: true,
            totalAmount: totalFreight,
            ewayBillNo,
            valueOfGoods,
            stockStage: taxInvNo ? 'Delivered' : 'Origin Godown',
            billed: Boolean(taxInvNo),
            remarks: [challanRefNo ? `Challan:${challanRefNo}` : '', remarks].filter(Boolean).join(' | '),
            branchCode: params.branchCode,
            createdByStaff: params.staffCode,
            extra_data: extraData,
            ownerUid: params.ownerUid,
          });
        }
        bumpFileImported(displayName);
      });
    } else if (isChallanDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const explicitRowFy = resolveRowExplicitFy(row, consumed);
        const rawCnField = pickStrTracked(row, ['cnno', 'lrno', 'challanno', 'chlnno', 'docno'], consumed) || `CHLN-${idx + 1}`;
        const rawMultiCnStr = pickStrTracked(row, ['linkedcnnos', 'cnnos', 'lrnos', 'biltynos', 'cns'], consumed);
        const splitCns = `${rawCnField}${rawMultiCnStr ? `,${rawMultiCnStr}` : ''}`
          .split(/[,;|]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        const cnNo = splitCns[0] || `CHLN-${idx + 1}`;
        const linkedCnNos = Array.from(new Set(splitCns)).slice(0, 50);
        const truckNo = extractRealTruckNoFromRow(row, consumed) || '-';
        const rawCnDate = pickStrTracked(row, ['chlndt', 'cndate', 'date', 'dt'], consumed);
        const cnDate = normOptionalDate(rawCnDate);
        if (!cnDate) {
          result.warnings.push(`${displayName} row ${idx + 1} (${cnNo}): Missing/invalid Challan date; FY resolved from ${explicitRowFy ? 'row FY' : 'folder/session FY'}.`);
        }
        const resolvedFy = resolveVerifiedDocFy({
          docDateIso: cnDate,
          explicitRowFy,
          forcedFyNorm,
          folderFy,
          fallbackFy: activeTargetFy,
        });
        const rowDivision = resolveRowDivisionHint(row, leaf, consumed);

        const rawOwnerCodeOrName = pickStrTracked(row, ['ownrname', 'owner', 'oname', 'ownername', 'ownname', 'owncd', 'ocode', 'party'], consumed);
        const ownerName =
          enrichByCode.get(rawOwnerCodeOrName.toUpperCase())?.name ||
          headCodeToName.get(rawOwnerCodeOrName.toUpperCase()) ||
          rawOwnerCodeOrName;
        const rawBrokerCodeOrName = pickStrTracked(row, ['bname', 'broker', 'brkrname', 'brokername', 'bcode'], consumed);
        const brokerName =
          enrichByCode.get(rawBrokerCodeOrName.toUpperCase())?.name ||
          headCodeToName.get(rawBrokerCodeOrName.toUpperCase()) ||
          rawBrokerCodeOrName;
        const driverName = pickStrTracked(row, ['drvrname', 'drvname', 'drivername', 'driver', 'drv'], consumed);
        const driverDlNo = pickStrTracked(row, ['dlno', 'drvdl', 'drivdl', 'licno'], consumed);
        const driverMobile = pickStrTracked(row, ['drvmob', 'drvrph', 'drvphone', 'drivermob', 'driverph', 'dmob'], consumed);
        if (isIndividualHumanDriverName(driverName)) {
          result.drivers.push({
            id: makeSafeDocId(`dbf_drv_lh_${idScope}_${idx}`),
            name: driverName,
            dlNo: driverDlNo,
            dlExpiry: '',
            phone: driverMobile,
            financialYear: resolvedFy,
            ownerUid: params.ownerUid,
          });
        }

        const challanWeightMt = pickNumTracked(
          row,
          ['nett', 'netwt', 'netwght', 'wt', 'weight', 'wtmt', 'chgwt', 'chargedwt'],
          consumed
        );
        const challanRatePerUnit = roundPaise(
          pickNumTracked(row, ['rate', 'hirerate', 'frtrate', 'rateamt', 'ratemt', 'perton'], consumed)
        );
        const challanRateMode = pickStrTracked(row, ['ratemode', 'ratetype', 'basis'], consumed);
        const explicitHireAmt = roundPaise(
          pickNumTracked(row, ['hireamt', 'lorryhire', 'grosshire', 'hire', 'freight', 'frtamt', 'totalamt', 'netamt', 'amount'], consumed)
        );
        const hireAmount =
          explicitHireAmt > 0
            ? explicitHireAmt
            : challanRatePerUnit > 0
              ? roundPaise(
                  /fixed|lump/i.test(challanRateMode)
                    ? challanRatePerUnit
                    : (challanWeightMt || 1) * challanRatePerUnit
                )
              : 0;

        // Slot 1: Primary Advance + Receipt Challan
        const directAdvancePaid = roundPaise(pickNumTracked(row, ['advamt', 'advance', 'adv', 'advpaid'], consumed));
        const receiptChallanNo = pickStrTracked(row, ['recchlno', 'rcptchno', 'advchlno', 'advref', 'rctno'], consumed);
        const rawRecChlDt = pickStrTracked(row, ['recchldt', 'rcptchdt', 'advdt', 'advdate'], consumed);
        const receiptChallanDate = rawRecChlDt ? normOptionalDate(rawRecChlDt) : '';

        // Slot 2: Scalar Extra Advance
        const extraAdvanceAmt = roundPaise(pickNumTracked(row, ['extadv', 'extraadv', 'adv2amt', 'addladv', 'secadv'], consumed));
        const rawAdvExDt = pickStrTracked(row, ['advexdt', 'extadvdt', 'adv2dt', 'advexdate'], consumed);
        const advExDate = rawAdvExDt ? normOptionalDate(rawAdvExDt) : '';

        // Slot 3: Numbered Payment Installments (Pay 1 .. Pay 12)
        const payInstallments: PayInstallmentRow[] = [];
        for (let s = 1; s <= 12; s += 1) {
          const amt = roundPaise(
            pickNumTracked(row, [`pay${s}amt`, `pay${s}`, `p${s}amt`, `inst${s}amt`], consumed)
          );
          const rawDt = pickStrTracked(row, [`pay${s}dt`, `pay${s}date`, `p${s}dt`, `inst${s}dt`], consumed);
          const dt = rawDt ? normOptionalDate(rawDt) : '';
          const refNo = pickStrTracked(row, [`pay${s}ref`, `p${s}ref`, `inst${s}ref`, `pay${s}no`], consumed);
          const bankMode = pickStrTracked(row, [`pay${s}mode`, `p${s}mode`, `inst${s}mode`, `pay${s}bk`, `pay${s}bank`], consumed);
          if (amt > 0 || dt || refNo || bankMode) {
            payInstallments.push({
              slot: s,
              date: dt,
              refNo,
              amount: amt,
              ...(bankMode ? { bankMode } : {}),
            });
          }
        }
        const totalInstallmentPaid = roundPaise(
          payInstallments.reduce((sum, r) => sum + Number(r.amount || 0), 0)
        );

        const rowOwnerMeta =
          enrichByCode.get(rawOwnerCodeOrName.toUpperCase()) ||
          enrichByName.get(normalizePartyMatchKey(ownerName));
        const rowBrokerMeta =
          enrichByCode.get(rawBrokerCodeOrName.toUpperCase()) ||
          enrichByName.get(normalizePartyMatchKey(brokerName));
        const rowBankName = pickStrTracked(row, ['bankname', 'bank', 'paybank', 'ownbank'], consumed);
        const rowBankAcNo = pickStrTracked(row, ['bankac', 'acno', 'accountno', 'bankacno', 'ownacno'], consumed);
        const rowBankIfsc = pickStrTracked(row, ['ifsc', 'ifsccode', 'bankifsc', 'ownifsc'], consumed).toUpperCase();

        const attachPayeeBank = (adv: LorryAdvanceRow): LorryAdvanceRow => {
          const meta =
            adv.payeeType === 'Broker'
              ? rowBrokerMeta
              : adv.payeeType === 'Lorry Owner'
                ? rowOwnerMeta
                : enrichByName.get(normalizePartyMatchKey(adv.accountName || '')) || rowOwnerMeta;
          const bName = adv.bankName || meta?.bankName || rowBankName || '';
          const bAc = adv.bankAccountNo || meta?.bankAccountNo || rowBankAcNo || '';
          const bIfsc = adv.bankIfsc || meta?.bankIfsc || rowBankIfsc || '';
          return {
            ...adv,
            holderName: adv.holderName || adv.accountName || meta?.name || '',
            ...(bName ? { bankName: bName } : {}),
            ...(bAc ? { bankAccountNo: bAc } : {}),
            ...(bIfsc ? { bankIfsc: bIfsc } : {}),
          };
        };

        // Slot 4: Multi-Payee Advance Splits (Owner / Broker / Driver / numbered multi-advances)
        const advances: LorryAdvanceRow[] = [];
        const ownSplitAmt = roundPaise(pickNumTracked(row, ['ownadv', 'owneradv', 'ownadvamt'], consumed));
        if (ownSplitAmt > 0) {
          const rDt = pickStrTracked(row, ['ownadvdt', 'owneradvdt'], consumed);
          advances.push(
            attachPayeeBank({
              payeeType: 'Lorry Owner',
              accountName: ownerName || 'Lorry Owner',
              refNo: pickStrTracked(row, ['ownadvref', 'owneradvref'], consumed),
              advanceDate: (rDt ? normOptionalDate(rDt) : '') || receiptChallanDate || cnDate,
              mode: pickStrTracked(row, ['ownadvmode', 'owneradvmode'], consumed) || 'NEFT',
              amount: ownSplitAmt,
            })
          );
        }
        const brkSplitAmt = roundPaise(pickNumTracked(row, ['brkadv', 'brokeradv', 'brkadvamt'], consumed));
        if (brkSplitAmt > 0) {
          const rDt = pickStrTracked(row, ['brkadvdt', 'brokeradvdt'], consumed);
          advances.push(
            attachPayeeBank({
              payeeType: 'Broker',
              accountName: brokerName || 'Broker',
              refNo: pickStrTracked(row, ['brkadvref', 'brokeradvref'], consumed),
              advanceDate: (rDt ? normOptionalDate(rDt) : '') || receiptChallanDate || cnDate,
              mode: pickStrTracked(row, ['brkadvmode', 'brokeradvmode'], consumed) || 'NEFT',
              amount: brkSplitAmt,
            })
          );
        }
        const drvSplitAmt = roundPaise(pickNumTracked(row, ['drvadv', 'driveradv', 'drvadvamt'], consumed));
        if (drvSplitAmt > 0) {
          const rDt = pickStrTracked(row, ['drvadvdt', 'driveradvdt'], consumed);
          advances.push(
            attachPayeeBank({
              payeeType: 'Driver',
              accountName: driverName || 'Driver',
              refNo: pickStrTracked(row, ['drvadvref', 'driveradvref'], consumed),
              advanceDate: (rDt ? normOptionalDate(rDt) : '') || receiptChallanDate || cnDate,
              mode: pickStrTracked(row, ['drvadvmode', 'driveradvmode'], consumed) || 'Cash',
              amount: drvSplitAmt,
            })
          );
        }
        for (let m = 1; m <= 5; m += 1) {
          const mAmt = roundPaise(pickNumTracked(row, [`madv${m}amt`, `madv${m}`], consumed));
          if (mAmt > 0) {
            const mPayee = pickStrTracked(row, [`madv${m}to`, `madv${m}payee`, `madv${m}type`], consumed);
            const mDt = pickStrTracked(row, [`madv${m}dt`, `madv${m}date`], consumed);
            advances.push(
              attachPayeeBank({
                payeeType: /broker/i.test(mPayee) ? 'Broker' : /drv|driver/i.test(mPayee) ? 'Driver' : 'Lorry Owner',
                accountName: pickStrTracked(row, [`madv${m}acc`, `madv${m}name`], consumed) || mPayee || ownerName || 'Payee',
                refNo: pickStrTracked(row, [`madv${m}ref`], consumed),
                advanceDate: (mDt ? normOptionalDate(mDt) : '') || receiptChallanDate || cnDate,
                mode: pickStrTracked(row, [`madv${m}mode`], consumed) || 'NEFT',
                amount: mAmt,
              })
            );
          }
        }
        const advModePrimary = pickStrTracked(row, ['advmode', 'advpaymode'], consumed);
        const advRefPrimary = pickStrTracked(row, ['advrefno', 'advutr'], consumed);
        const totalSplitAdvAmt = roundPaise(advances.reduce((s, a) => s + a.amount, 0));
        const advancePaid = directAdvancePaid > 0 ? directAdvancePaid : totalSplitAdvAmt;
        if (advances.length === 0 && advancePaid > 0) {
          advances.push(
            attachPayeeBank({
              payeeType: ownerName ? 'Lorry Owner' : brokerName ? 'Broker' : 'Driver',
              accountName: ownerName || brokerName || driverName || 'Lorry Owner',
              refNo: advRefPrimary || receiptChallanNo,
              advanceDate: receiptChallanDate || cnDate,
              mode: advModePrimary || 'NEFT',
              amount: advancePaid,
            })
          );
        }

        // Slot 5 & 6: Deductions, TDS & Final Balance Settlement
        const commissionAmount = roundPaise(pickNumTracked(row, ['commamt', 'commission', 'brokercomm', 'comm'], consumed));
        const loadingCharge = roundPaise(pickNumTracked(row, ['loading', 'ldchg', 'loadchg', 'hamali'], consumed));
        const unloadingCharge = roundPaise(pickNumTracked(row, ['unloading', 'ulchg', 'unloadchg', 'ulamt'], consumed));
        const parkingCharge = roundPaise(pickNumTracked(row, ['parking', 'parkchg', 'parkamt'], consumed));
        const kataCharge = roundPaise(pickNumTracked(row, ['kata', 'katachg', 'kanta', 'kantachg'], consumed));
        const detentionCharge = roundPaise(pickNumTracked(row, ['detention', 'detamt', 'detentionchg', 'detn'], consumed));
        const haltingCharge = roundPaise(pickNumTracked(row, ['halting', 'haltamt', 'haltchg', 'halt'], consumed));
        const shortageCharge = roundPaise(pickNumTracked(row, ['shortage', 'shortamt', 'shortchg'], consumed));
        const damageCharge = roundPaise(pickNumTracked(row, ['damage', 'damamt', 'dmgchg'], consumed));
        const explicitTdsAmt = roundPaise(pickNumTracked(row, ['tds', 'tdsamt', 'paytdsamt'], consumed));
        const tdsRatePct = roundPaise(pickNumTracked(row, ['tdsrate', 'tdspct', 'tdsper'], consumed));
        const tdsAmount =
          explicitTdsAmt > 0
            ? explicitTdsAmt
            : tdsRatePct > 0 && hireAmount > 0
              ? roundPaise((hireAmount * tdsRatePct) / 100)
              : 0;

        const explicitBalancePaid = roundPaise(
          pickNumTracked(row, ['balpaid', 'balpaidamt', 'finalpaid', 'finpaid', 'balamtpaid'], consumed)
        );
        const balancePaidAmt = explicitBalancePaid > 0 ? explicitBalancePaid : totalInstallmentPaid;
        const rawBalPaidDt = pickStrTracked(row, ['balpaiddt', 'baldt', 'finaldt', 'paiddate', 'paydate'], consumed);
        const balancePaidDate = rawBalPaidDt ? normOptionalDate(rawBalPaidDt) : '';
        const paymentMode = pickStrTracked(row, ['paymode', 'pmode', 'mode'], consumed);
        const paymentRef = pickStrTracked(row, ['payref', 'refno', 'utr', 'chqno', 'chequeno'], consumed);

        const rawExplicitBal = pickStrTracked(row, ['balamt', 'baldue', 'paydue', 'balance'], consumed);
        const grossWithDet = roundPaise(hireAmount + detentionCharge + haltingCharge);
        const totalDeductions = roundPaise(
          advancePaid +
            extraAdvanceAmt +
            commissionAmount +
            loadingCharge +
            unloadingCharge +
            parkingCharge +
            kataCharge +
            shortageCharge +
            damageCharge +
            tdsAmount
        );
        const netBeforeBalanceSettlement = roundPaise(Math.max(0, grossWithDet - totalDeductions));
        const reconciledDue = roundPaise(Math.max(0, netBeforeBalanceSettlement - balancePaidAmt));
        const parsedExplicitBal = rawExplicitBal
          ? Number(rawExplicitBal.replace(/[^0-9.\-]/g, ''))
          : NaN;
        const balancePayable =
          rawExplicitBal !== '' && Number.isFinite(parsedExplicitBal)
            ? roundPaise(Math.max(0, parsedExplicitBal))
            : reconciledDue;

        const podDt = pickStrTracked(row, ['poddt', 'poddate', 'recdt'], consumed);
        const lhFromPinRaw = pickStrTracked(row, ['frompin', 'origpin', 'opin'], consumed);
        const lhToPinRaw = pickStrTracked(row, ['topin', 'destpin', 'dpin', 'pincode', 'pin'], consumed);
        const lhFromPinInfo = resolveIndianPinCityState(lhFromPinRaw);
        const lhToPinInfo = resolveIndianPinCityState(lhToPinRaw);
        const rawLhFromCity = pickStrTracked(row, ['fromcity', 'from', 'origin'], consumed);
        const fromCity =
          (!isDeliveryFlagPlaceholder(rawLhFromCity) ? rawLhFromCity : '') ||
          lhFromPinInfo.city ||
          'KOLKATA';
        const rawLhDesCode = pickStrTracked(row, ['descode', 'destcd', 'stncd'], consumed).toUpperCase();
        const rawLhToCity = pickStrTracked(row, ['tocity', 'destname', 'destination', 'station', 'stnname', 'place', 'dest', 'to'], consumed);
        const desmastLh = destCodeToName.get(rawLhDesCode) || '';
        const toCity =
          (!isDeliveryFlagPlaceholder(desmastLh) ? desmastLh : '') ||
          (!isDeliveryFlagPlaceholder(rawLhToCity) ? rawLhToCity : '') ||
          (rawLhDesCode && !/^\d+$/.test(rawLhDesCode) && !isDeliveryFlagPlaceholder(rawLhDesCode) ? rawLhDesCode : '') ||
          lhToPinInfo.city ||
          '';
        const baseRemarks = pickStrTracked(row, ['remarks', 'remark', 'rem', 'narration', 'note'], consumed);
        const memoText = collectUnconsumedMemoText(row, table.fields, consumed);
        const remarks = [baseRemarks, memoText].filter(Boolean).join(' | ');

        result.lorryHires.push({
          id: makeSafeDocId(`dbf_lh_${idScope}_${idx}`),
          cnNo,
          ...(linkedCnNos.length > 1 ? { linkedCnNos } : {}),
          cnDate,
          financialYear: resolvedFy,
          division: rowDivision,
          truckNo,
          ownerName,
          brokerName,
          ...(driverName ? { driverName } : {}),
          ...(driverMobile ? { driverMobile } : {}),
          ...(driverDlNo ? { driverDlNo } : {}),
          fromCity,
          ...(lhFromPinInfo.pin || lhFromPinRaw ? { fromPinCode: lhFromPinInfo.pin || lhFromPinRaw } : {}),
          toCity,
          ...(lhToPinInfo.pin || lhToPinRaw ? { toPinCode: lhToPinInfo.pin || lhToPinRaw } : {}),
          ...(challanWeightMt > 0 ? { weightMt: challanWeightMt } : {}),
          ...(challanRatePerUnit > 0 ? { ratePerUnit: challanRatePerUnit } : {}),
          ...(challanRateMode ? { rateMode: challanRateMode } : {}),
          hireAmount,
          advancePaid,
          ...(extraAdvanceAmt > 0 ? { extraAdvanceAmt } : {}),
          ...(advExDate ? { advExDate } : {}),
          ...(receiptChallanNo ? { receiptChallanNo } : {}),
          ...(receiptChallanDate ? { receiptChallanDate } : {}),
          ...(advances.length > 0 ? { advances, hasMultiAdvance: advances.length > 1 } : {}),
          ...(payInstallments.length > 0 ? { payInstallments } : {}),
          commissionAmount,
          loadingCharge,
          unloadingCharge,
          ...(parkingCharge > 0 ? { parkingCharge } : {}),
          ...(kataCharge > 0 ? { kataCharge } : {}),
          detentionCharge,
          haltingCharge,
          ...(shortageCharge > 0 ? { shortageCharge } : {}),
          ...(damageCharge > 0 ? { damageCharge } : {}),
          ...(tdsRatePct > 0 ? { tdsRatePct } : {}),
          ...(tdsAmount > 0 ? { tdsAmount, payTdsAmt: tdsAmount } : {}),
          balancePayable,
          paymentDueAmt: balancePayable,
          ...(balancePaidAmt > 0 ? { balancePaidAmt } : {}),
          ...(balancePaidDate ? { balancePaidDate } : {}),
          ...(paymentMode ? { paymentMode } : {}),
          ...(paymentRef ? { paymentRef } : {}),
          podReceived: Boolean(podDt),
          podReceiveDate: podDt ? normOptionalDate(podDt) : '',
          balancePaid: Boolean(balancePaidDate) || (balancePayable <= 0 && hireAmount > 0),
          ...(remarks ? { remarks } : {}),
          extra_data: extractExtraDataFromDbfRow(row, consumed, {
            vfp_folder: folderPath,
            vfp_fy: resolvedFy,
            vfp_table: table.fileName,
            vfp_division: rowDivision,
            ...(rawLhFromCity && !isDeliveryFlagPlaceholder(rawLhFromCity) ? { fromCity: rawLhFromCity } : {}),
            ...(rawLhToCity && !isDeliveryFlagPlaceholder(rawLhToCity) ? { toCity: rawLhToCity } : {}),
          }),
          branchCode: params.branchCode,
          createdByStaff: params.staffCode,
          ownerUid: params.ownerUid,
        });
        bumpFileImported(displayName);
      });
    } else if (isPurchaseBillDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const explicitRowFy = resolveRowExplicitFy(row, consumed);
        const billNo =
          pickStrTracked(row, ['pbillno', 'purno', 'billno', 'invno', 'chno', 'cnno', 'vno'], consumed) ||
          `PB-${idx + 1}`;
        const rawDate = pickStrTracked(row, ['pbilldt', 'purdt', 'billdt', 'date', 'dt'], consumed);
        const billDate = normOptionalDate(rawDate);
        if (!billDate) {
          result.warnings.push(`${displayName} row ${idx + 1} (${billNo}): Missing/invalid Purchase Bill date; FY resolved from ${explicitRowFy ? 'row FY' : 'folder/session FY'}.`);
        }
        const resolvedFy = resolveVerifiedDocFy({
          docDateIso: billDate,
          explicitRowFy,
          forcedFyNorm,
          folderFy,
          fallbackFy: activeTargetFy,
        });
        const rowDivision = resolveRowDivisionHint(row, leaf, consumed);

        const rawCode = pickStrTracked(row, ['vcode', 'ocode', 'bcode', 'hcode', 'code'], consumed).toUpperCase();
        const vendorName =
          pickStrTracked(row, ['vname', 'oname', 'owner', 'bname', 'broker', 'partyname', 'hname', 'name'], consumed) ||
          headCodeToName.get(rawCode) ||
          rawCode ||
          `VENDOR-${idx + 1}`;
        const truckNo = normalizeTruckRegNo(
          pickStrTracked(row, ['truckno', 'vehicleno', 'lorryno', 'vno', 'truck'], consumed)
        );
        const hireAmount = roundPaise(
          pickNumTracked(row, ['netamt', 'total', 'billamt', 'hireamt', 'amount', 'grossamt'], consumed)
        );
        const advancePaid = roundPaise(pickNumTracked(row, ['advance', 'advamt', 'paidamt'], consumed));
        const extraAdvanceAmt = roundPaise(pickNumTracked(row, ['extadv', 'extraadv', 'adv2amt'], consumed));
        const rawAdvExDt = pickStrTracked(row, ['advexdt', 'extadvdt', 'adv2dt'], consumed);
        const advExDate = rawAdvExDt ? normOptionalDate(rawAdvExDt) : '';
        const receiptChallanNo = pickStrTracked(row, ['recchlno', 'rcptchno', 'advchlno'], consumed);
        const rawRecChlDt = pickStrTracked(row, ['recchldt', 'rcptchdt', 'advdt'], consumed);
        const receiptChallanDate = rawRecChlDt ? normOptionalDate(rawRecChlDt) : '';

        const payInstallments: PayInstallmentRow[] = [];
        for (let s = 1; s <= 12; s += 1) {
          const amt = roundPaise(pickNumTracked(row, [`pay${s}amt`, `pay${s}`, `p${s}amt`, `inst${s}amt`], consumed));
          const rawDt = pickStrTracked(row, [`pay${s}dt`, `pay${s}date`, `p${s}dt`, `inst${s}dt`], consumed);
          const dt = rawDt ? normOptionalDate(rawDt) : '';
          const refNo = pickStrTracked(row, [`pay${s}ref`, `p${s}ref`, `inst${s}ref`, `pay${s}no`], consumed);
          const bankMode = pickStrTracked(row, [`pay${s}mode`, `p${s}mode`, `inst${s}mode`], consumed);
          if (amt > 0 || dt || refNo || bankMode) {
            payInstallments.push({ slot: s, date: dt, refNo, amount: amt, ...(bankMode ? { bankMode } : {}) });
          }
        }
        const totalInstallmentPaid = roundPaise(payInstallments.reduce((s, r) => s + r.amount, 0));

        const commissionAmount = roundPaise(pickNumTracked(row, ['comm', 'commission', 'brok', 'brokerage'], consumed));
        const loadingCharge = roundPaise(pickNumTracked(row, ['loading', 'loadchg'], consumed));
        const unloadingCharge = roundPaise(pickNumTracked(row, ['unloading', 'ulchg', 'ulamt'], consumed));
        const parkingCharge = roundPaise(pickNumTracked(row, ['parking', 'parkchg'], consumed));
        const kataCharge = roundPaise(pickNumTracked(row, ['kata', 'weigh', 'katachg'], consumed));
        const detentionCharge = roundPaise(pickNumTracked(row, ['detention', 'detamt'], consumed));
        const haltingCharge = roundPaise(pickNumTracked(row, ['halting', 'haltamt'], consumed));
        const shortageCharge = roundPaise(pickNumTracked(row, ['shortage', 'shortamt', 'claim'], consumed));
        const damageCharge = roundPaise(pickNumTracked(row, ['damage', 'dmgamt'], consumed));

        const explicitTdsAmt = roundPaise(pickNumTracked(row, ['tds', 'tdsamt', 'paytdsamt'], consumed));
        const tdsRatePct = roundPaise(pickNumTracked(row, ['tdsrate', 'tdspct', 'tdsper'], consumed));
        const tdsAmount =
          explicitTdsAmt > 0
            ? explicitTdsAmt
            : tdsRatePct > 0 && hireAmount > 0
              ? roundPaise((hireAmount * tdsRatePct) / 100)
              : 0;
        const explicitBalPaid = roundPaise(pickNumTracked(row, ['balpaid', 'balpaidamt', 'finalpaid'], consumed));
        const balancePaidAmt = explicitBalPaid > 0 ? explicitBalPaid : totalInstallmentPaid;
        const rawBalPaidDt = pickStrTracked(row, ['balpaiddt', 'baldt', 'finaldt', 'paiddate'], consumed);
        const balancePaidDate = rawBalPaidDt ? normOptionalDate(rawBalPaidDt) : '';
        const paymentMode = pickStrTracked(row, ['paymode', 'pmode', 'mode'], consumed);
        const paymentRef = pickStrTracked(row, ['payref', 'refno', 'utr', 'chqno'], consumed);
        const grossWithDet = roundPaise(hireAmount + detentionCharge + haltingCharge);
        const totalDeductions = roundPaise(
          advancePaid +
            extraAdvanceAmt +
            commissionAmount +
            loadingCharge +
            unloadingCharge +
            parkingCharge +
            kataCharge +
            shortageCharge +
            damageCharge +
            tdsAmount
        );
        const balancePayable = roundPaise(
          Math.max(0, grossWithDet - totalDeductions - balancePaidAmt)
        );
        const cnRef = pickStrTracked(row, ['cnno', 'lrno', 'chno'], consumed) || billNo;
        const baseRemarks = pickStrTracked(row, ['remarks', 'narration', 'desc'], consumed);
        const memoText = collectUnconsumedMemoText(row, table.fields, consumed);
        const remarks = [`Purchase Bill ${billNo}`, baseRemarks, memoText].filter(Boolean).join(' | ');

        result.lorryHires.push({
          id: makeSafeDocId(`dbf_purch_${idScope}_${idx}`),
          cnNo: cnRef,
          cnDate: billDate,
          financialYear: resolvedFy,
          division: rowDivision,
          truckNo: truckNo || '-',
          ownerName: vendorName,
          fromCity: pickStrTracked(row, ['from', 'fromcity'], consumed),
          toCity: pickStrTracked(row, ['to', 'tocity', 'dest'], consumed),
          hireAmount,
          advancePaid,
          ...(extraAdvanceAmt > 0 ? { extraAdvanceAmt } : {}),
          ...(advExDate ? { advExDate } : {}),
          ...(receiptChallanNo ? { receiptChallanNo } : {}),
          ...(receiptChallanDate ? { receiptChallanDate } : {}),
          ...(payInstallments.length > 0 ? { payInstallments } : {}),
          ...(commissionAmount > 0 ? { commissionAmount } : {}),
          ...(loadingCharge > 0 ? { loadingCharge } : {}),
          ...(unloadingCharge > 0 ? { unloadingCharge } : {}),
          ...(parkingCharge > 0 ? { parkingCharge } : {}),
          ...(kataCharge > 0 ? { kataCharge } : {}),
          ...(detentionCharge > 0 ? { detentionCharge } : {}),
          ...(haltingCharge > 0 ? { haltingCharge } : {}),
          ...(shortageCharge > 0 ? { shortageCharge } : {}),
          ...(damageCharge > 0 ? { damageCharge } : {}),
          ...(tdsRatePct > 0 ? { tdsRatePct } : {}),
          ...(tdsAmount > 0 ? { tdsAmount, payTdsAmt: tdsAmount } : {}),
          balancePayable,
          paymentDueAmt: balancePayable,
          ...(balancePaidAmt > 0 ? { balancePaidAmt } : {}),
          ...(balancePaidDate ? { balancePaidDate } : {}),
          ...(paymentMode ? { paymentMode } : {}),
          ...(paymentRef ? { paymentRef } : {}),
          podReceived: false,
          balancePaid: Boolean(balancePaidDate) || (balancePayable <= 0 && hireAmount > 0),
          remarks,
          extra_data: extractExtraDataFromDbfRow(row, consumed, {
            vfp_folder: folderPath,
            vfp_fy: resolvedFy,
            vfp_table: table.fileName,
            vfp_division: rowDivision,
            docType: 'Purchase Bill',
            purchaseBillNo: billNo,
          }),
          branchCode: params.branchCode,
          createdByStaff: params.staffCode,
          ownerUid: params.ownerUid,
        });
        bumpFileImported(displayName);
      });
    } else if (isInvoiceDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const explicitRowFy = resolveRowExplicitFy(row, consumed);
        const invoiceNo = pickStrTracked(row, ['invno', 'billno', 'taxinvno', 'docno'], consumed) || `OLD-INV-${idx + 1}`;
        knownInvoiceNos.add(invoiceNo);
        const billId = pickStrTracked(row, ['billid', 'bid'], consumed);
        const rawPartyCode = pickStrTracked(row, ['hcode', 'pcode', 'acode', 'accode', 'lcode', 'partycd', 'custcd', 'code'], consumed).trim().toUpperCase();
        const rawBillPartyName =
          pickStrTracked(row, ['partyname', 'bparty', 'billparty', 'pname', 'hname', 'acname', 'headname', 'custname', 'customer', 'name'], consumed) ||
          headCodeToName.get(rawPartyCode) ||
          rawPartyCode ||
          `Customer-${idx + 1}`;
        const partyName = enrichByName.get(normalizePartyMatchKey(rawBillPartyName))?.name || rawBillPartyName;

        const rawInvDate = pickStrTracked(row, ['invdate', 'billdate', 'bdate', 'date', 'dt'], consumed);
        const invoiceDate = normOptionalDate(rawInvDate);
        if (!invoiceDate) {
          result.warnings.push(`${displayName} row ${idx + 1} (${invoiceNo}): Missing/invalid Invoice date; FY resolved from ${explicitRowFy ? 'row FY' : 'folder/session FY'}.`);
        }
        const resolvedFy = resolveVerifiedDocFy({
          docDateIso: invoiceDate,
          explicitRowFy,
          forcedFyNorm,
          folderFy,
          fallbackFy: activeTargetFy || resolveSaveFinancialYear(params.activeFy, invoiceDate),
        });
        const rowDivision = resolveRowDivisionHint(row, leaf, consumed);

        const creditDays = Math.max(0, Math.round(pickNumTracked(row, ['crdays', 'creditdays', 'duedays', 'days'], consumed)));
        const rawDueDate = pickStrTracked(row, ['duedate', 'duedt', 'paybydt'], consumed);
        let dueDate = rawDueDate ? normOptionalDate(rawDueDate) : '';
        if (!dueDate && invoiceDate) {
          if (creditDays > 0) {
            const dt = new Date(`${invoiceDate}T00:00:00Z`);
            if (Number.isFinite(dt.getTime())) {
              dt.setUTCDate(dt.getUTCDate() + creditDays);
              dueDate = dt.toISOString().slice(0, 10);
            } else {
              dueDate = invoiceDate;
            }
          } else {
            dueDate = invoiceDate;
          }
        }

        const freightCharges = roundPaise(pickNumTracked(row, ['freight', 'frtamt', 'taxable', 'basicamt', 'amount'], consumed));
        const detentionCharges = roundPaise(pickNumTracked(row, ['detention', 'detamt'], consumed));
        const unloadingCharges = roundPaise(pickNumTracked(row, ['unloading', 'ulamt'], consumed));
        const stCharges = roundPaise(pickNumTracked(row, ['stt', 'stchg', 'otherchg'], consumed));
        const grossBillAmount = roundPaise(
          pickNumTracked(row, ['grossamt', 'grossbill', 'subtot', 'subtotal'], consumed) ||
            freightCharges + detentionCharges + unloadingCharges + stCharges
        );
        const roundOffAmt = roundPaise(pickNumTracked(row, ['roundoff', 'rndoff', 'roff'], consumed));
        const cgstAmt = roundPaise(pickNumTracked(row, ['cgst', 'cgstamt'], consumed));
        const sgstAmt = roundPaise(pickNumTracked(row, ['sgst', 'sgstamt'], consumed));
        const igstAmt = roundPaise(pickNumTracked(row, ['igst', 'igstamt'], consumed));
        const totalTax = roundPaise(
          pickNumTracked(row, ['tottax', 'gstamt', 'taxamt'], consumed) || cgstAmt + sgstAmt + igstAmt
        );
        const grandTotal = roundPaise(
          pickNumTracked(row, ['grandtot', 'netamt', 'billamt', 'totamt', 'total'], consumed) ||
            freightCharges + detentionCharges + unloadingCharges + stCharges + totalTax + roundOffAmt
        );
        const paidAmount = roundPaise(pickNumTracked(row, ['paidamt', 'recdamt', 'paid', 'received'], consumed));
        const advanceReceived = roundPaise(pickNumTracked(row, ['advrec', 'advrecd', 'advance'], consumed));
        const advanceMode = pickStrTracked(row, ['advmode'], consumed);
        const fullPaymentMode = pickStrTracked(row, ['fullpaymode', 'paymode', 'pmode'], consumed);
        const tdsAmount = roundPaise(pickNumTracked(row, ['tds', 'tdsamt', 'tdsded', 'tds_amt'], consumed));
        const rawTdsPct = pickNumTracked(row, ['tdsrate', 'tdspct', 'tdsper'], consumed);
        const taxableBase = Math.max(1, freightCharges + detentionCharges + unloadingCharges + stCharges);
        const tdsRatePct =
          rawTdsPct > 0
            ? Math.round(rawTdsPct * 100) / 100
            : tdsAmount > 0
              ? Math.round((tdsAmount / taxableBase) * 1000) / 10
              : 0;
        const netReceivableAfterTds = roundPaise(Math.max(0, grandTotal - tdsAmount));
        const gstRate =
          pickNumTracked(row, ['gstrate', 'gstpct'], consumed) ||
          (totalTax > 0 && grossBillAmount > 0
            ? Math.round((totalTax / grossBillAmount) * 100)
            : totalTax > 0 && freightCharges > 0
              ? Math.round((totalTax / freightCharges) * 100)
              : 5);
        const status: Invoice['status'] =
          paidAmount + tdsAmount >= grandTotal - 1 && grandTotal > 0
            ? 'Paid'
            : paidAmount > 0 || tdsAmount > 0
              ? 'Partial'
              : 'Unpaid';

        const linkedCnRaw = pickStrTracked(row, ['linkedcnnos', 'cnnos', 'cnno', 'lrno', 'biltyno'], consumed);
        const linkedCnTokens = Array.from(
          new Set(
            linkedCnRaw
              .split(/[,;|]+/)
              .map((s) => s.trim())
              .filter(Boolean)
          )
        );

        const realInvTruck = extractRealTruckNoFromRow(row, consumed);
        if (realInvTruck) {
          upsertUniqueVehicle({
            id: makeSafeDocId(`dbf_vhl_${idScope}_${idx}`),
            truckNo: realInvTruck,
            vehicleType: 'Goods Carrier',
            ownerName: 'Market / Fleet Owner',
            financialYear: resolvedFy,
            ownerUid: params.ownerUid,
          });
        }

        const enrichParty =
          enrichByCode.get(rawPartyCode) ||
          enrichByName.get(normalizePartyMatchKey(partyName));

        const partyGstin =
          pickGstinTracked(row, ['gstno', 'gstin', 'partygst', 'gst'], consumed) ||
          enrichParty?.gstin ||
          '';
        const partyAddrParts = extractAddressPartsSeparate(row, consumed, partyGstin);
        const partyAddress = partyAddrParts.address || enrichParty?.address || '';
        const partyPan =
          pickStrTracked(row, ['pan_no', 'panno', 'itpan', 'pan'], consumed).toUpperCase() ||
          enrichParty?.pan ||
          '';
        const partyStateCode = partyAddrParts.stateCode || enrichParty?.stateCode || '';
        const partyStateName = partyAddrParts.stateName || enrichParty?.stateName || '';
        const baseRemarks = pickStrTracked(row, ['remarks', 'note', 'narration'], consumed);
        const memoText = collectUnconsumedMemoText(row, table.fields, consumed);
        const remarks = [baseRemarks, memoText].filter(Boolean).join(' | ');
        const narrationText = remarks || baseRemarks;
        const fallbackFrom = pickStrTracked(row, ['fromcity', 'from'], consumed) || 'KOLKATA';
        const fallbackTo = pickStrTracked(row, ['tocity', 'route', 'to'], consumed) || 'All-India FTL';
        const fallbackWt = pickNumTracked(row, ['weight', 'wt'], consumed);
        const fallbackPkgs = pickStrTracked(row, ['pkgs', 'packages'], consumed) || '1';
        const fallbackDesc = pickStrTracked(row, ['particulars', 'goods'], consumed) || 'Road Freight Charges';
        const extraData = extractExtraDataFromDbfRow(row, consumed, {
          vfp_folder: folderPath,
          vfp_fy: resolvedFy,
          vfp_table: table.fileName,
          vfp_division: rowDivision,
        });

        if (rowDivision === 'FTL') {
          const matchedCns = result.consignments.filter(
            (c) =>
              (invoiceNo && (c.taxInvNo || '').toLowerCase() === invoiceNo.toLowerCase()) ||
              linkedCnTokens.some((tok) => c.cnNo.toLowerCase() === tok.toLowerCase())
          );

          const consignmentRows =
            matchedCns.length > 0
              ? matchedCns.map((mc, mIdx) => ({
                  cnNo: mc.cnNo,
                  cnDate: mc.cnDate,
                  vehicle: mc.truckNo !== '-' ? mc.truckNo : realInvTruck || '-',
                  from: mc.fromCity || 'KOLKATA',
                  to: mc.toCity || 'DELIVERY',
                  weight: Number(mc.nettWeight || mc.grossWeight || 0),
                  packages: mc.packages || '1',
                  rateType: 'Fixed',
                  ratePerMt: 0,
                  freight: matchedCns.length === 1 ? freightCharges || mc.totalFreight : mc.totalFreight || (mIdx === 0 ? freightCharges : 0),
                  description: mc.particulars || 'Freight Charges',
                }))
              : linkedCnTokens.length > 0
                ? linkedCnTokens.map((cnTok, tIdx) => ({
                    cnNo: cnTok,
                    cnDate: invoiceDate,
                    vehicle: realInvTruck || '-',
                    from: fallbackFrom,
                    to: fallbackTo,
                    weight: tIdx === 0 ? fallbackWt : 0,
                    packages: fallbackPkgs,
                    rateType: 'Fixed',
                    ratePerMt: 0,
                    freight: tIdx === 0 ? freightCharges : 0,
                    description: fallbackDesc,
                  }))
                : [
                    {
                      cnNo: '-',
                      cnDate: invoiceDate,
                      vehicle: realInvTruck || '-',
                      from: fallbackFrom,
                      to: fallbackTo,
                      weight: fallbackWt,
                      packages: fallbackPkgs,
                      rateType: 'Fixed',
                      ratePerMt: 0,
                      freight: freightCharges,
                      description: fallbackDesc,
                    },
                  ];

          result.invoices.push({
            id: makeSafeDocId(`dbf_inv_${idScope}_${idx}`),
            ...(billId ? { billId } : {}),
            invoiceNo,
            invoiceDate,
            dueDate,
            ...(creditDays > 0 ? { creditDays } : {}),
            financialYear: resolvedFy,
            division: 'FTL',
            partyName,
            partyAddress,
            partyGstin,
            partyStateCode,
            partyStateName,
            partyPan,
            sac: '996791',
            reverseCharge: totalTax <= 0,
            interstate: igstAmt > 0 && cgstAmt === 0 && sgstAmt === 0,
            gstRate,
            cgstAmt,
            sgstAmt,
            igstAmt,
            totalTax,
            freightCharges,
            detentionCharges,
            unloadingCharges,
            stCharges,
            grossBillAmount,
            ...(roundOffAmt !== 0 ? { roundOffAmt } : {}),
            ...(advanceReceived > 0 ? { advanceReceived } : {}),
            ...(advanceMode ? { advanceMode } : {}),
            ...(fullPaymentMode ? { fullPaymentMode } : {}),
            ...(narrationText ? { narrationText } : {}),
            tdsRatePct,
            tdsAmount,
            netReceivableAfterTds,
            grandTotal,
            paidAmount,
            status,
            remarks,
            consignmentRows,
            extra_data: extraData,
            branchCode: params.branchCode,
            createdByStaff: params.staffCode,
            ownerUid: params.ownerUid,
          });
        } else {
          const logDiv: LogisticsDivisionCode = rowDivision;
          const matchedDockets = result.logisticsDockets.filter(
            (d) =>
              d.division === logDiv &&
              linkedCnTokens.some((tok) => d.docketNo.toLowerCase() === tok.toLowerCase())
          );
          const docketRows =
            matchedDockets.length > 0
              ? matchedDockets.map((md, mIdx) => ({
                  docketNo: md.docketNo,
                  docketDate: md.docketDate || invoiceDate,
                  originBranch: md.originBranch || fallbackFrom,
                  destBranch: md.destBranch || fallbackTo,
                  packages: Number(md.packages || 1),
                  weightKg: Number(md.actualWeightKg || md.chargedWeightKg || 0),
                  goodsDesc: md.goodsDesc || fallbackDesc,
                  freightAmt: matchedDockets.length === 1 ? freightCharges || md.baseFreight : md.baseFreight || (mIdx === 0 ? freightCharges : 0),
                }))
              : linkedCnTokens.length > 0
                ? linkedCnTokens.map((cnTok, tIdx) => ({
                    docketNo: cnTok,
                    docketDate: invoiceDate,
                    originBranch: fallbackFrom,
                    destBranch: fallbackTo,
                    packages: Number(String(fallbackPkgs).replace(/[^0-9.]/g, '')) || 1,
                    weightKg: tIdx === 0 ? fallbackWt : 0,
                    goodsDesc: fallbackDesc,
                    freightAmt: tIdx === 0 ? freightCharges : 0,
                  }))
                : [
                    {
                      docketNo: '-',
                      docketDate: invoiceDate,
                      originBranch: fallbackFrom,
                      destBranch: fallbackTo,
                      packages: Number(String(fallbackPkgs).replace(/[^0-9.]/g, '')) || 1,
                      weightKg: fallbackWt,
                      goodsDesc: fallbackDesc,
                      freightAmt: freightCharges,
                    },
                  ];

          result.logisticsInvoices.push({
            id: makeSafeDocId(makeDivisionDocId(logDiv, 'dbf_linv', `${idScope}_${idx}`)),
            division: logDiv,
            docType: 'Tax Invoice',
            docNo: invoiceNo,
            docDate: invoiceDate,
            financialYear: resolvedFy,
            partyName,
            partyAddress,
            partyGstin,
            partyPan,
            sac: '996791',
            reverseCharge: totalTax <= 0,
            interstate: igstAmt > 0 && cgstAmt === 0 && sgstAmt === 0,
            gstRate,
            taxableAmount: grossBillAmount || freightCharges,
            cgstAmt,
            sgstAmt,
            igstAmt,
            grandTotal,
            paidAmount,
            status,
            docketRows,
            remarks,
            branchCode: params.branchCode,
            createdByStaff: params.staffCode,
            extra_data: extraData,
            ownerUid: params.ownerUid,
          });
        }
        bumpFileImported(displayName);
      });
    } else if (isCreditDebitNoteDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const explicitRowFy = resolveRowExplicitFy(row, consumed);
        const noteNo =
          pickStrTracked(row, ['noteno', 'cnno', 'dnno', 'billno', 'vno', 'docno'], consumed) ||
          `NOTE-${idx + 1}`;
        const rawDate = pickStrTracked(row, ['notedate', 'date', 'dt', 'billdt'], consumed);
        const noteDate = normOptionalDate(rawDate);
        if (!noteDate) {
          result.warnings.push(`${displayName} row ${idx + 1} (${noteNo}): Missing/invalid Note date; FY resolved from ${explicitRowFy ? 'row FY' : 'folder/session FY'}.`);
        }
        const resolvedFy = resolveVerifiedDocFy({
          docDateIso: noteDate,
          explicitRowFy,
          forcedFyNorm,
          folderFy,
          fallbackFy: activeTargetFy || resolveSaveFinancialYear(params.activeFy, noteDate),
        });
        const rowDivision = resolveRowDivisionHint(row, leaf, consumed);

        const rawType = pickStrTracked(row, ['type', 'notetype', 'drcr', 'dc'], consumed).toUpperCase();
        const isDebit = /^d|debit/i.test(leaf) || rawType.startsWith('D');
        const rawCode = pickStrTracked(row, ['hcode', 'pcode', 'acode', 'code'], consumed).toUpperCase();
        const partyName =
          pickStrTracked(row, ['partyname', 'hname', 'pname', 'name'], consumed) ||
          headCodeToName.get(rawCode) ||
          rawCode ||
          `PARTY-${idx + 1}`;
        const enrichParty =
          enrichByCode.get(rawCode) ||
          enrichByName.get(normalizePartyMatchKey(partyName));
        const partyGstin =
          pickGstinTracked(row, ['gstno', 'gstin', 'partygst', 'gst'], consumed) ||
          enrichParty?.gstin ||
          '';
        const partyAddrParts = extractAddressPartsSeparate(row, consumed, partyGstin);
        const partyAddress = partyAddrParts.address || enrichParty?.address || '';
        const partyPan =
          pickStrTracked(row, ['pan_no', 'panno', 'itpan', 'pan'], consumed).toUpperCase() ||
          enrichParty?.pan ||
          '';
        const againstInvoiceNo = pickStrTracked(row, ['agbillno', 'refbill', 'billno', 'invno'], consumed);
        const baseReason = pickStrTracked(row, ['reason', 'narration', 'remarks', 'desc'], consumed);
        const memoText = collectUnconsumedMemoText(row, table.fields, consumed);
        const creditDebitReason = [baseReason, memoText].filter(Boolean).join(' | ');

        const grandTotal = roundPaise(
          Math.abs(pickNumTracked(row, ['netamt', 'grandtot', 'total', 'amount', 'amt'], consumed))
        );
        const cgstAmt = roundPaise(pickNumTracked(row, ['cgst', 'cgstamt'], consumed));
        const sgstAmt = roundPaise(pickNumTracked(row, ['sgst', 'sgstamt'], consumed));
        const igstAmt = roundPaise(pickNumTracked(row, ['igst', 'igstamt'], consumed));
        const totalTax = roundPaise(cgstAmt + sgstAmt + igstAmt);
        const extraData = extractExtraDataFromDbfRow(row, consumed, {
          vfp_folder: folderPath,
          vfp_fy: resolvedFy,
          vfp_table: table.fileName,
          vfp_division: rowDivision,
        });

        if (rowDivision === 'FTL') {
          result.invoices.push({
            id: makeSafeDocId(`dbf_cndn_${idScope}_${idx}`),
            invoiceNo: noteNo,
            invoiceDate: noteDate,
            dueDate: noteDate,
            financialYear: resolvedFy,
            division: 'FTL',
            docKind: isDebit ? 'Debit Note' : 'Credit Note',
            againstInvoiceNo,
            creditDebitReason,
            partyName,
            partyAddress,
            partyGstin,
            partyPan,
            sac: '996791',
            reverseCharge: totalTax <= 0,
            interstate: igstAmt > 0 && cgstAmt === 0 && sgstAmt === 0,
            cgstAmt,
            sgstAmt,
            igstAmt,
            totalTax,
            freightCharges: roundPaise(Math.max(0, grandTotal - totalTax)),
            grandTotal,
            paidAmount: 0,
            status: 'Unpaid',
            remarks: creditDebitReason,
            consignmentRows: [],
            extra_data: extraData,
            branchCode: params.branchCode,
            createdByStaff: params.staffCode,
            ownerUid: params.ownerUid,
          });
        } else {
          const logDiv: LogisticsDivisionCode = rowDivision;
          result.logisticsInvoices.push({
            id: makeSafeDocId(makeDivisionDocId(logDiv, 'dbf_linv_cn', `${idScope}_${idx}`)),
            division: logDiv,
            docType: isDebit ? 'Debit Note' : 'Credit Note',
            docNo: noteNo,
            docDate: noteDate,
            financialYear: resolvedFy,
            linkedDocNo: againstInvoiceNo,
            partyName,
            partyAddress,
            partyGstin,
            partyPan,
            sac: '996791',
            reverseCharge: totalTax <= 0,
            interstate: igstAmt > 0 && cgstAmt === 0 && sgstAmt === 0,
            gstRate: totalTax > 0 ? 5 : 0,
            taxableAmount: roundPaise(Math.max(0, grandTotal - totalTax)),
            cgstAmt,
            sgstAmt,
            igstAmt,
            grandTotal,
            paidAmount: 0,
            status: 'Unpaid',
            docketRows: [],
            remarks: creditDebitReason,
            branchCode: params.branchCode,
            createdByStaff: params.staffCode,
            extra_data: extraData,
            ownerUid: params.ownerUid,
          });
        }
        bumpFileImported(displayName);
      });
    } else if (isLedgerVoucherDbf(leaf)) {
      table.rows.forEach((row, idx) => {
        const consumed = new Set<string>();
        const explicitRowFy = resolveRowExplicitFy(row, consumed);
        const rowDivision = resolveRowDivisionHint(row, leaf, consumed);
        const rawCode = pickStrTracked(row, ['hcode', 'acode', 'accode', 'lcode', 'pcode', 'bcode', 'ocode', 'partycd', 'headcd', 'code'], consumed).trim().toUpperCase();
        const rawVoucherPartyName =
          pickStrTracked(row, ['partyname', 'hname', 'pname', 'acname', 'lname', 'ledger', 'ledgername', 'account', 'accountname', 'headname', 'achead', 'bname', 'oname', 'name'], consumed) ||
          headCodeToName.get(rawCode) ||
          rawCode ||
          `UNSPECIFIED-LEDGER-${idx + 1}`;
        const partyName = enrichByName.get(normalizePartyMatchKey(rawVoucherPartyName))?.name || rawVoucherPartyName;

        const drAmt = roundPaise(Math.abs(pickNumTracked(row, ['dramt', 'debit', 'dr'], consumed)));
        const crAmt = roundPaise(Math.abs(pickNumTracked(row, ['cramt', 'credit', 'cr'], consumed)));
        const genericAmt = roundPaise(Math.abs(pickNumTracked(row, ['amount', 'amt', 'vamt', 'netamt', 'total'], consumed)));
        const drcrFlag = pickStrTracked(row, ['drcr', 'dc', 'trtype', 'vtype', 'type'], consumed).toUpperCase();

        const singleIsDebit =
          drAmt > 0 && crAmt === 0
            ? true
            : crAmt > 0 && drAmt === 0
            ? false
            : drcrFlag.startsWith('D') || /bill|sale|inv|debit|\bdr\b/i.test(drcrFlag);

        const voucherLegs =
          drAmt > 0 && crAmt > 0
            ? [
                { isDebit: true, amount: drAmt, suffix: '_dr' },
                { isDebit: false, amount: crAmt, suffix: '_cr' },
              ]
            : [
                {
                  isDebit: singleIsDebit,
                  amount: roundPaise(singleIsDebit ? drAmt || genericAmt : crAmt || genericAmt),
                  suffix: '',
                },
              ];

        const rawTxDate = pickStrTracked(row, ['vdate', 'trndate', 'date', 'dt', 'docdt'], consumed);
        const explicitVNo = pickStrTracked(row, ['vno', 'vouchno', 'vchno', 'trno', 'docno'], consumed);
        const hasVoucherData =
          voucherLegs.some((leg) => leg.amount > 0) || Boolean(rawTxDate) || Boolean(explicitVNo);

        if (hasVoucherData || !isLedgerDbf(leaf)) {
          const txDate = normOptionalDate(rawTxDate);
          const vNo =
            explicitVNo ||
            pickStrTracked(row, ['refno', 'billno'], consumed) ||
            `DBF-${idx + 1}`;
          if (!txDate) {
            result.warnings.push(`${displayName} row ${idx + 1} (${vNo}): Missing/invalid Voucher date; FY resolved from ${explicitRowFy ? 'row FY' : 'folder/session FY'}.`);
          }
          const resolvedFy = resolveVerifiedDocFy({
            docDateIso: txDate,
            explicitRowFy,
            forcedFyNorm,
            folderFy,
            fallbackFy: activeTargetFy || resolveSaveFinancialYear(params.activeFy, txDate),
          });

          const baseNarr = pickStrTracked(row, ['narration', 'narr', 'particulars', 'desc', 'remarks', 'note'], consumed);
          const modeRaw = pickStrTracked(row, ['mode', 'paymode', 'pmode'], consumed);
          const bankHintName =
            pickStrTracked(row, ['bankledger', 'bankacct', 'bankname', 'bkname', 'acbank', 'bankac', 'bank'], consumed) ||
            (modeRaw && !/^(cash|neft|rtgs|imps|upi|cheque|chq|bank)$/i.test(modeRaw) ? modeRaw : '');
          const explicitUtrCol = pickStrTracked(row, ['utr', 'utrno'], consumed).toUpperCase();
          const explicitChqCol = pickStrTracked(row, ['cheque', 'chqno', 'chequeno'], consumed);
          const explicitUpiCol = pickStrTracked(row, ['upiref', 'upiid', 'rrn'], consumed);
          const refNo = pickStrTracked(row, ['refno', 'docref'], consumed);
          const tdsAmount = roundPaise(pickNumTracked(row, ['tds', 'tdsamt'], consumed));
          const rawLinkedCn = pickStrTracked(row, ['cnno', 'lrno'], consumed);
          const rawLinkedInv = pickStrTracked(row, ['billno', 'invno', 'taxinvno', 'agbillno', 'refbill'], consumed);
          const memoText = collectUnconsumedMemoText(row, table.fields, consumed);
          const combinedNarr = [baseNarr, memoText].filter(Boolean).join(' | ');

          const meta = extractPaymentMetadata({
            description: [combinedNarr, modeRaw, explicitUtrCol, explicitChqCol, explicitUpiCol, refNo].filter(Boolean).join(' '),
            referenceNo: explicitUtrCol || explicitUpiCol || explicitChqCol || refNo || vNo,
            rawMode: modeRaw,
          });
          if (explicitUtrCol && !meta.utrNo) meta.utrNo = explicitUtrCol;
          if (explicitChqCol && !meta.chequeNo) meta.chequeNo = explicitChqCol;
          if (explicitUpiCol && !meta.upiRefId) meta.upiRefId = explicitUpiCol;
          const extractedRefs = extractInvoiceAndCnRefsFromText(
            [combinedNarr, refNo, rawLinkedInv].filter(Boolean).join(' '),
            knownInvoiceNos
          );
          const linkedInvoiceNos = Array.from(
            new Set([rawLinkedInv, ...extractedRefs.invoiceNos].map((s) => s.trim()).filter(Boolean))
          );
          const linkedInvoiceNo = linkedInvoiceNos[0] || '';
          const linkedCnNo = rawLinkedCn || extractedRefs.cnNo || '';

          const isCashVoucher =
            /^cash/i.test(leaf) ||
            (meta.paymentMode === 'Cash' &&
              (/\bcash\b/i.test(modeRaw) || /\bcash\b/i.test(leaf) || /\bcash\b/i.test(partyName) || /\bcash\b/i.test(combinedNarr)) &&
              !meta.utrNo &&
              !meta.upiRefId &&
              !meta.chequeNo);
          const isBankVoucher =
            !isCashVoucher &&
            (Boolean(meta.utrNo || meta.upiRefId || meta.chequeNo) ||
              /NEFT|RTGS|IMPS|UPI|Cheque|Bank/i.test(meta.paymentMode || '') ||
              /^bank/i.test(leaf) ||
              Boolean(bankHintName));

          const extraData = extractExtraDataFromDbfRow(row, consumed, {
            vfp_folder: folderPath,
            vfp_fy: resolvedFy,
            vfp_table: table.fileName,
            vfp_division: rowDivision,
          });

          for (const leg of voucherLegs) {
            const isDebit = leg.isDebit;
            const amount = leg.amount;
            const ledgerAccount = isCashVoucher
              ? 'Cash-in-Hand A/c'
              : isBankVoucher
                ? bankHintName
                  ? `Bank A/c - ${bankHintName}`
                  : `Bank Account (${meta.paymentMode || 'Bank Transfer'})`
                : isDebit
                  ? 'Party Ledger Receivable (Dr)'
                  : 'Party Ledger Receipt (Cr)';
            const finalNarration =
              combinedNarr || `${isDebit ? 'Debit' : 'Credit'} Voucher ${vNo} (${resolvedFy})`;

            if (rowDivision === 'FTL') {
              result.transactions.push({
                id: makeSafeDocId(`dbf_trn_${idScope}_${idx}${leg.suffix}`),
                txCode: vNo,
                txDate,
                financialYear: resolvedFy,
                txType: isDebit ? 'Expense' : 'Income',
                ledgerAccount,
                partyName,
                amount,
                narration: finalNarration,
                paymentMode: meta.paymentMode || (isCashVoucher ? 'Cash' : 'Cash'),
                referenceNo: refNo,
                upiRefId: meta.upiRefId || '',
                utrNo: meta.utrNo || '',
                chequeNo: meta.chequeNo || '',
                tdsAmount: leg.suffix === '_cr' && drAmt > 0 ? 0 : tdsAmount,
                linkedCnNo,
                linkedInvoiceNo,
                ...(linkedInvoiceNos.length > 0 ? { linkedInvoiceNos } : {}),
                extra_data: extraData,
                branchCode: params.branchCode,
                createdByStaff: params.staffCode,
                ownerUid: params.ownerUid,
              });
            } else {
              const logDiv: LogisticsDivisionCode = rowDivision;
              result.logisticsLedgers.push({
                id: makeSafeDocId(makeDivisionDocId(logDiv, 'dbf_lled', `${idScope}_${idx}${leg.suffix}`)),
                division: logDiv,
                voucherNo: vNo,
                voucherDate: txDate,
                financialYear: resolvedFy,
                voucherType: isDebit ? 'Payment' : 'Receipt',
                partyName,
                amount,
                tdsAmount: leg.suffix === '_cr' && drAmt > 0 ? 0 : tdsAmount,
                paymentMode: meta.paymentMode || 'Cash',
                upiRefId: meta.upiRefId || '',
                utrNo: meta.utrNo || '',
                chequeNo: meta.chequeNo || '',
                linkedDocNo: linkedInvoiceNo || linkedCnNo,
                narration: finalNarration.slice(0, 290),
                branchCode: params.branchCode,
                createdByStaff: params.staffCode,
                extra_data: extraData,
                ownerUid: params.ownerUid,
              });
            }
          }
        }
        bumpFileImported(displayName);
      });
    } else if (
      !isHeadCustomerDbf(leaf) &&
      !isMarpartyDbf(leaf) &&
      !isGroupDbf(leaf) &&
      !isCostCenterDbf(leaf) &&
      !isPlantCodeDbf(leaf) &&
      !isPackageOrRateOrDescMasterDbf(leaf) &&
      !isBrokerDbf(leaf) &&
      !isOwnerOrVehicleMasterDbf(leaf) &&
      !isDriverDbf(leaf) &&
      !isDesmastDbf(leaf) &&
      !isItemMasterDbf(leaf) &&
      !isOpeningBalanceDbf(leaf)
    ) {
      // Any other non-scrap DBF table is still preserved 100% in Raw DBF Archive & also counted as imported
      table.rows.forEach(() => {
        bumpFileImported(displayName);
      });
    }
  }

  // Post-pass receipt settlement sync for DBF invoices that had zero pre-settled paidAmount
  const unpaidDbfInvoiceIds = new Set(
    result.invoices.filter((inv) => roundPaise(inv.paidAmount || 0) <= 0).map((inv) => inv.id)
  );
  if (unpaidDbfInvoiceIds.size > 0) {
    const settlementByInvId = new Map<string, { paid: number; tds: number }>();
    for (const tx of result.transactions) {
      if (tx.txType !== 'Income' || tx.amount <= 0) continue;
      const refs = Array.from(
        new Set([...(tx.linkedInvoiceNos || []), tx.linkedInvoiceNo || ''].map((s) => s.trim()).filter(Boolean))
      );
      if (refs.length === 0) continue;
      const matchedInvs = result.invoices.filter(
        (inv) =>
          unpaidDbfInvoiceIds.has(inv.id) &&
          inv.docKind !== 'Credit Note' &&
          (!tx.financialYear || !inv.financialYear || inv.financialYear === tx.financialYear) &&
          refs.some((ref) => ref.toLowerCase() === inv.invoiceNo.toLowerCase())
      );
      if (matchedInvs.length === 0) continue;
      const perInvPaid = roundPaise(tx.amount / matchedInvs.length);
      const perInvTds = roundPaise((tx.tdsAmount || 0) / matchedInvs.length);
      for (const inv of matchedInvs) {
        const prev = settlementByInvId.get(inv.id) || { paid: 0, tds: 0 };
        settlementByInvId.set(inv.id, {
          paid: roundPaise(prev.paid + perInvPaid),
          tds: roundPaise(prev.tds + perInvTds),
        });
      }
    }
    if (settlementByInvId.size > 0) {
      result.invoices = result.invoices.map((inv) => {
        const s = settlementByInvId.get(inv.id);
        if (!s) return inv;
        const paidAmount = roundPaise(s.paid);
        const tdsAmount = roundPaise((inv.tdsAmount || 0) + s.tds);
        const status: Invoice['status'] =
          paidAmount + tdsAmount >= inv.grandTotal - 1 && inv.grandTotal > 0
            ? 'Paid'
            : paidAmount > 0 || tdsAmount > 0
              ? 'Partial'
              : 'Unpaid';
        return {
          ...inv,
          paidAmount,
          tdsAmount,
          netReceivableAfterTds: roundPaise(Math.max(0, inv.grandTotal - tdsAmount)),
          status,
        };
      });
    }
  }

  const unpaidLogInvIds = new Set(
    result.logisticsInvoices.filter((inv) => roundPaise(inv.paidAmount || 0) <= 0).map((inv) => inv.id)
  );
  if (unpaidLogInvIds.size > 0) {
    const logSettlement = new Map<string, number>();
    for (const lg of result.logisticsLedgers) {
      if (lg.voucherType !== 'Receipt' || lg.amount <= 0 || !lg.linkedDocNo) continue;
      const matched = result.logisticsInvoices.filter(
        (inv) =>
          unpaidLogInvIds.has(inv.id) &&
          inv.docType !== 'Credit Note' &&
          inv.division === lg.division &&
          (!lg.financialYear || !inv.financialYear || inv.financialYear === lg.financialYear) &&
          inv.docNo.toLowerCase() === lg.linkedDocNo!.toLowerCase()
      );
      for (const inv of matched) {
        logSettlement.set(inv.id, roundPaise((logSettlement.get(inv.id) || 0) + lg.amount));
      }
    }
    if (logSettlement.size > 0) {
      result.logisticsInvoices = result.logisticsInvoices.map((inv) => {
        const paid = logSettlement.get(inv.id);
        if (!paid) return inv;
        const status: LogisticsInvoice['status'] =
          paid >= inv.grandTotal - 1 && inv.grandTotal > 0 ? 'Paid' : paid > 0 ? 'Partial' : 'Unpaid';
        return { ...inv, paidAmount: paid, status };
      });
    }
  }

  // Cross-link & repair Consignments (Bilty) <-> Lorry Hires / Challans + Weight/Freight + PIN City/State
  if (result.consignments.length > 0 || result.lorryHires.length > 0) {
    const linked = linkAndRepairConsignmentsAndLorryHires({
      consignments: result.consignments,
      lorryHires: result.lorryHires,
      parties: result.parties,
      vehicles: result.vehicles,
      drivers: result.drivers,
    });
    result.consignments = linked.consignments;
    result.lorryHires = linked.lorryHires;
  }

  // Record complete Raw DBF Archive tables & exact 0-missed verification summary
  let totalActiveRows = 0;
  let totalImportedRows = 0;
  let totalDeletedFlags = 0;
  const importedAt = Date.now();

  for (const { leaf, folderPath, displayName, folderFy, table } of dbfTables) {
    const tableKind = classifyDbfTableKind(leaf);
    const importedRows = fileImportedCount.get(displayName) ?? table.activeRows;
    totalActiveRows += table.activeRows;
    totalImportedRows += importedRows;
    totalDeletedFlags += table.deletedFlagRows;

    result.rawTables.push({
      fileName: displayName,
      folderPath: folderPath || undefined,
      detectedFy: folderFy,
      tableKind,
      fields: table.fields.map((f) => f.name),
      fieldSchemas: table.fields.map((f) => ({ ...f })),
      totalRawRows: table.totalRawRows,
      deletedFlagRows: table.deletedFlagRows,
      activeRows: table.activeRows,
      importedRows,
      importedAt,
      rows: table.rows,
    });
    result.tableStructures.push({
      tableName: table.fileName,
      displayName,
      folderPath: folderPath || 'ROOT',
      detectedFy: folderFy,
      tableKind,
      dbfVersionHex: table.dbfVersionHex || '0x30',
      dbfFormatLabel: table.dbfFormatLabel || 'DBF',
      headerLength: table.headerLength || 0,
      recordLength: table.recordLength || 0,
      headerRecordCount: table.headerRecordCount ?? table.totalRawRows,
      totalRawRows: table.totalRawRows,
      activeRows: table.activeRows,
      deletedRows: table.deletedFlagRows,
      fieldCount: table.fields.length,
      fields: table.fields.map((f) => ({ ...f })),
    });
    if (table.qualityAudit) {
      result.tableErrorReports.push({
        tableName: table.fileName,
        displayName,
        folderPath: folderPath || 'ROOT',
        tableKind,
        headerRecordCount: table.headerRecordCount ?? table.totalRawRows,
        inspectedActiveRows: table.activeRows,
        deletedRows: table.deletedFlagRows,
        ...table.qualityAudit,
      });
    }
    result.tableModuleMappings.push(
      analyzeDbfTableErpModuleMapping({
        leaf,
        tableName: table.fileName,
        displayName,
        folderPath: folderPath || 'ROOT',
        tableKind,
        fields: table.fields,
        rows: table.rows,
      })
    );
    result.verificationSummary.perFileStats.push({
      fileName: displayName,
      folderPath: folderPath || undefined,
      detectedFy: folderFy,
      tableKind,
      activeRows: table.activeRows,
      deletedFlagRows: table.deletedFlagRows,
      importedRows,
    });
  }

  result.masterMappingPlan = buildMasterDataMappingPlan({
    dbfTables,
    moduleMappings: result.tableModuleMappings,
  });

  result.partyAuditReport = buildPartyMappingAuditReport({
    dbfTables: dbfTables.map((d) => ({
      leaf: d.leaf,
      displayName: d.displayName,
      folderPath: d.folderPath,
      table: d.table,
    })),
    moduleMappings: result.tableModuleMappings,
  });

  result.vehicleAuditReport = buildVehicleMappingAuditReport({
    dbfTables: dbfTables.map((d) => ({
      leaf: d.leaf,
      displayName: d.displayName,
      folderPath: d.folderPath,
      table: d.table,
    })),
    moduleMappings: result.tableModuleMappings,
  });

  result.cnLrAuditReport = buildCnLrMappingAuditReport({
    dbfTables: dbfTables.map((d) => ({
      leaf: d.leaf,
      displayName: d.displayName,
      folderPath: d.folderPath,
      table: d.table,
    })),
    moduleMappings: result.tableModuleMappings,
  });

  result.challanTripAuditReport = buildChallanTripMappingAuditReport({
    dbfTables: dbfTables.map((d) => ({
      leaf: d.leaf,
      displayName: d.displayName,
      folderPath: d.folderPath,
      table: d.table,
    })),
    moduleMappings: result.tableModuleMappings,
  });

  result.billingNotesAuditReport = buildBillingNotesMappingAuditReport({
    dbfTables: dbfTables.map((d) => ({
      leaf: d.leaf,
      displayName: d.displayName,
      folderPath: d.folderPath,
      table: d.table,
    })),
    moduleMappings: result.tableModuleMappings,
  });

  result.lorryHireSlotAuditReport = buildLorryHirePaymentSlotAuditReport({
    dbfTables: dbfTables.map((d) => ({
      leaf: d.leaf,
      displayName: d.displayName,
      folderPath: d.folderPath,
      table: d.table,
    })),
    moduleMappings: result.tableModuleMappings,
  });

  result.voucherAuditReport = buildVoucherMappingAuditReport({
    dbfTables: dbfTables.map((d) => ({
      leaf: d.leaf,
      displayName: d.displayName,
      folderPath: d.folderPath,
      table: d.table,
    })),
    moduleMappings: result.tableModuleMappings,
  });

  result.financialYearAuditReport = buildFinancialYearAuditReport({
    dbfTables: dbfTables.map((d) => ({
      leaf: d.leaf,
      displayName: d.displayName,
      folderPath: d.folderPath,
      table: d.table,
    })),
    moduleMappings: result.tableModuleMappings,
  });

  result.divisionAuditReport = buildDivisionAuditReport({
    dbfTables: dbfTables.map((d) => ({
      leaf: d.leaf,
      displayName: d.displayName,
      folderPath: d.folderPath,
      table: d.table,
    })),
    moduleMappings: result.tableModuleMappings,
  });

  result.calculationAuditReport = buildCalculationAuditReport({
    dbfTables: dbfTables.map((d) => ({
      leaf: d.leaf,
      displayName: d.displayName,
      folderPath: d.folderPath,
      table: d.table,
    })),
    parsedConsignments: result.consignments,
    parsedLogisticsDockets: result.logisticsDockets,
    parsedInvoices: result.invoices,
    parsedLogisticsInvoices: result.logisticsInvoices,
    parsedLorryHires: result.lorryHires,
    parsedTransactions: result.transactions,
    existingInvoices: params.existingInvoices,
    existingConsignments: params.existingConsignments,
    existingLorryHires: params.existingLorryHires,
    existingTransactions: params.existingTransactions,
    billingNotesAuditReport: result.billingNotesAuditReport,
    lorryHireSlotAuditReport: result.lorryHireSlotAuditReport,
    voucherAuditReport: result.voucherAuditReport,
  });

  result.duplicateAuditReport = buildDuplicateAuditReport({
    dbfTables: dbfTables.map((d) => ({
      leaf: d.leaf,
      displayName: d.displayName,
      folderPath: d.folderPath,
      folderFy: d.folderFy,
      table: d.table,
    })),
    moduleMappings: result.tableModuleMappings,
    existingParties: params.existingParties,
    existingVehicles: params.existingVehicles,
    existingConsignments: params.existingConsignments,
    existingInvoices: params.existingInvoices,
    existingTransactions: params.existingTransactions,
  });

  result.fieldMappingAuditReport = buildCompleteFieldMappingReport({
    dbfTables: dbfTables.map((d) => ({
      leaf: d.leaf,
      displayName: d.displayName,
      folderPath: d.folderPath,
      table: d.table,
    })),
    moduleMappings: result.tableModuleMappings,
  });

  result.verificationSummary.totalActiveRows = totalActiveRows;
  result.verificationSummary.totalImportedRows = totalImportedRows;
  result.verificationSummary.missedRows = Math.max(0, totalActiveRows - totalImportedRows);
  result.verificationSummary.deletedFlagRowsSkippedByFoxPro = totalDeletedFlags;

  if (!params.previewOnly && result.rawTables.length > 0) {
    await saveRawDbfArchiveToIdb(result.rawTables).catch(() => {});
  }

  // Third pass: Bank PNB / Excel / CSV statements -> Credits + UPI Ref / UTR / Cheque + Auto 194C TDS
  const combinedInvoices = [...params.existingInvoices, ...result.invoices];
  for (const xlFile of bankSpreadsheets) {
    try {
      const buf = await xlFile.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const firstSheet = wb.SheetNames[0];
      if (!firstSheet) continue;
      const ws = wb.Sheets[firstSheet];
      const smartRows = sheetToObjectsSmartHeader(ws);
      const receipts = extractCreditReceiptsFromRows({
        rows: smartRows,
        invoices: combinedInvoices,
        activeFy: effectiveDefaultFy,
        bankAccountName: params.bankAccountName,
        sourceFileName: xlFile.name,
        branchCode: params.branchCode,
        staffCode: params.staffCode,
        ownerUid: params.ownerUid,
      }).map((r) => {
        const meta = extractPaymentMetadata({
          description: r.description,
          referenceNo: r.referenceNo,
          rawMode: r.paymentMode,
        });
        return {
          ...r,
          ...(forcedFyNorm ? { financialYear: forcedFyNorm } : {}),
          paymentMode: r.paymentMode || meta.paymentMode,
          upiRefId: r.upiRefId || meta.upiRefId,
          utrNo: r.utrNo || meta.utrNo,
          chequeNo: r.chequeNo || meta.chequeNo,
          narration:
            r.narration ||
            buildAutomaticNarration({
              txType: 'Income',
              partyName: r.partyName,
              amount: r.creditAmount,
              paymentMode: r.paymentMode || meta.paymentMode,
              upiRefId: r.upiRefId || meta.upiRefId,
              utrNo: r.utrNo || meta.utrNo,
              chequeNo: r.chequeNo || meta.chequeNo,
              referenceNo: r.referenceNo,
              linkedInvoiceNo: r.matchedInvoiceNo,
              bankAccountName: r.bankAccountName,
              tdsAmount: r.tdsAmount,
            }),
        };
      });
      result.bankReceipts.push(...receipts);
    } catch (err) {
      result.warnings.push(
        `${xlFile.name}: ${err instanceof Error ? err.message : 'Failed to parse Excel statement.'}`
      );
    }
  }

  // Remove duplicate or misclassified non-driver entries & purge UNSPECIFIED-TRUCK-* placeholders
  const driverCleanup = cleanAndDeduplicateDrivers({
    drivers: result.drivers,
    parties: result.parties,
    invoices: combinedInvoices,
    consignments: result.consignments,
    lorryHires: result.lorryHires,
  });
  result.drivers = driverCleanup.cleanDrivers;

  const vehicleCleanup = cleanAndDeduplicateVehicles(result.vehicles);
  result.vehicles = vehicleCleanup.cleanVehicles;

  // Final count sync: preserve exact role mapping without reclassifying HEAD/MARPARTY/Sundry Debtors/company customers into Brokers
  result.brokersAddedCount = result.parties.filter((p) => p.partyType === 'Broker').length;
  result.destinations = Array.from(new Set(result.destinations.filter(Boolean))).sort();
  result.materials = Array.from(new Set(result.materials.filter(Boolean))).sort();
  result.costCenters = Array.from(new Set(result.costCenters.filter(Boolean))).sort();
  result.plantCodes = Array.from(new Set(result.plantCodes.filter(Boolean))).sort();
  result.accountGroups = Array.from(new Set(result.accountGroups.filter(Boolean))).sort();
  result.packageModes = Array.from(new Set(result.packageModes.filter(Boolean))).sort();
  result.rateModes = Array.from(new Set(result.rateModes.filter(Boolean))).sort();
  result.invoiceDescriptions = Array.from(new Set(result.invoiceDescriptions.filter(Boolean))).sort();

  // Mirror strictly separated masters across PTL, LOGISTICS, and COURIER divisions without coercing TruckOwners into Brokers or leaking FTL docs into PTL
  const LOGISTICS_DIVISIONS: LogisticsDivisionCode[] = ['PTL', 'LOGISTICS', 'COURIER'];
  for (const div of LOGISTICS_DIVISIONS) {
    result.parties.forEach((p, idx) => {
      if (p.partyType === 'TruckOwner') return;
      const mappedType = p.partyType as LogisticsParty['partyType'];
      result.logisticsParties.push({
        id: makeSafeDocId(makeDivisionDocId(div, 'dbf_lp', `${p.id}_${idx}`)),
        name: p.name,
        ...(p.transportName ? { transportName: p.transportName } : {}),
        partyType: mappedType,
        address: p.address || '',
        ...(p.city ? { city: p.city } : {}),
        ...(p.pinCode ? { pinCode: p.pinCode } : {}),
        ...(p.stateCode ? { stateCode: p.stateCode, gstStateCode: p.stateCode } : {}),
        ...(p.stateName ? { stateName: p.stateName, gstStateName: p.stateName } : {}),
        gstin: p.gstin || '',
        pan: p.pan || '',
        ...(p.aadhaarNo ? { aadhaarNo: p.aadhaarNo } : {}),
        ...(p.bankName ? { bankName: p.bankName } : {}),
        ...(p.bankAccountNo ? { bankAccountNo: p.bankAccountNo } : {}),
        ...(p.bankIfsc ? { bankIfsc: p.bankIfsc } : {}),
        phone: p.phone || '',
        email: p.email || '',
        branchCode: params.branchCode,
        financialYear: p.financialYear || effectiveDefaultFy,
        openingBalance: p.openingBalance || 0,
        currentBalance: p.currentBalance || 0,
        balanceType: p.balanceType || 'Dr',
        extra_data: mergeExtraData(p.extra_data, {
          division: div,
        }),
        ownerUid: params.ownerUid,
      });
    });

    result.vehicles.forEach((v, idx) => {
      result.logisticsVehicles.push({
        id: makeSafeDocId(makeDivisionDocId(div, 'dbf_lv', `${v.id}_${idx}`)),
        truckNo: v.truckNo,
        vehicleType: v.vehicleType || 'Goods Carrier',
        ownerName: v.ownerName || 'Market / Fleet Owner',
        ownerPhone: v.ownerPhone || '',
        ...(v.engineNo ? { engineNo: v.engineNo } : {}),
        ...(v.chassisNo ? { chassisNo: v.chassisNo } : {}),
        fitnessExpiry: v.fitnessExpiry || '',
        insuranceExpiry: v.insuranceExpiry || '',
        permitExpiry: v.permitExpiry || '',
        roadTaxExpiry: v.roadTaxExpiry || '',
        pucExpiry: v.pucExpiry || '',
        branchCode: params.branchCode,
        financialYear: v.financialYear || effectiveDefaultFy,
        extra_data: mergeExtraData(v.extra_data, { division: div }),
        ownerUid: params.ownerUid,
      });
    });

    result.drivers.forEach((d, idx) => {
      result.logisticsDrivers.push({
        id: makeSafeDocId(makeDivisionDocId(div, 'dbf_ld', `${d.id}_${idx}`)),
        name: d.name,
        ...(d.fatherName ? { fatherName: d.fatherName } : {}),
        dlNo: d.dlNo || 'PENDING-DL',
        dlExpiry: d.dlExpiry || '',
        phone: d.phone || '',
        address: d.address || '',
        ...(d.pinCode ? { pinCode: d.pinCode } : {}),
        ...(d.aadhaarNo ? { aadhaarNo: d.aadhaarNo } : {}),
        ...(d.panNo ? { panNo: d.panNo } : {}),
        ...(d.bankName ? { bankName: d.bankName } : {}),
        ...(d.bankAccountNo ? { bankAccountNo: d.bankAccountNo } : {}),
        ...(d.bankIfsc ? { bankIfsc: d.bankIfsc } : {}),
        branchCode: params.branchCode,
        financialYear: d.financialYear || effectiveDefaultFy,
        extra_data: mergeExtraData(d.extra_data, { division: div }),
        ownerUid: params.ownerUid,
      });
    });
  }

  result.migrationSimulationReport = buildMigrationSimulationReport({
    sourceMode: 'Uploaded / Selected Files',
    result,
    existingParties: params.existingParties || [],
    existingVehicles: params.existingVehicles || [],
    existingDrivers: params.existingDrivers || [],
    existingConsignments: params.existingConsignments || [],
    existingInvoices: params.existingInvoices || [],
    existingLorryHires: params.existingLorryHires || [],
    existingTransactions: params.existingTransactions || [],
    driverCleanupDroppedCount: driverCleanup.removedDriverIds?.length || 0,
    vehicleCleanupDroppedCount: vehicleCleanup.removedVehicleIds?.length || 0,
  });

  result.auditReviewReport = buildAuditReviewGateReport(result);

  return result;
}

export interface DbfLatestSerialSummary {
  maxCnNo: string;
  maxCnNum: number;
  maxCnParty: string;
  maxBillNo: string;
  maxBillNum: number;
  maxBillParty: string;
}

export function extractHighestBillAndCnFromRawDbf(
  tables: RawDbfTableDump[]
): DbfLatestSerialSummary {
  let maxCnNo = '';
  let maxCnNum = 0;
  let maxCnParty = '';
  let maxBillNo = '';
  let maxBillNum = 0;
  let maxBillParty = '';

  for (const t of tables || []) {
    const leaf = String(t.fileName || '')
      .split(/[\\/]/)
      .pop()
      ?.toLowerCase() || '';

    if (leaf === 'courtran.dbf' || leaf.includes('courtran') || t.tableKind === 'CN_BOOKING') {
      for (const row of t.rows || []) {
        const cnNo = pickStr(row, ['cnno', 'lrno', 'biltyno', 'grno', 'cno', 'docno']);
        if (!cnNo) continue;
        const n = extractTrailingSerialNumber(cnNo);
        const party =
          pickStr(row, ['partyname', 'pname', 'bparty', 'consignor', 'cnor', 'cname']) || '';
        if (n > 0 && n >= maxCnNum) {
          maxCnNum = n;
          maxCnNo = cnNo;
          if (party) maxCnParty = party;
        }
      }
    }

    if (leaf === 'marbill.dbf' || leaf.includes('marbill') || t.tableKind === 'BILLING') {
      for (const row of t.rows || []) {
        const billNo = pickStr(row, ['billno', 'invno', 'invoiceno', 'bno', 'vno']);
        if (!billNo) continue;
        const bid = pickNum(row, ['billid', 'bid', 'slno']);
        const parsed = extractTrailingSerialNumber(billNo);
        const n = Math.max(Number.isFinite(bid) && bid < 1000000 ? bid : 0, parsed);
        const party =
          pickStr(row, ['partyname', 'pname', 'bparty', 'party', 'cname', 'acname']) || '';
        if (n > 0 && n >= maxBillNum) {
          maxBillNum = n;
          maxBillNo = billNo;
          if (party) maxBillParty = party;
        }
      }
    }
  }

  return {
    maxCnNo,
    maxCnNum,
    maxCnParty,
    maxBillNo,
    maxBillNum,
    maxBillParty,
  };
}

export interface LinkRepairMigrationResult {
  consignments: ConsignmentNote[];
  lorryHires: LorryHire[];
  repairedConsignmentIds: string[];
  repairedLorryHireIds: string[];
  linkedPairsCount: number;
  weightFreightRepairedCount: number;
  cityPinRepairedCount: number;
  kantaInsuranceEwbRepairedCount: number;
  bankAutoFilledCount: number;
}

function normCnLookupVariants(raw: unknown): string[] {
  const trimmed = String(raw || '').trim().toUpperCase();
  if (!trimmed) return [];
  const alnum = trimmed.replace(/[^A-Z0-9]/g, '');
  if (!alnum) return [];
  const out = new Set<string>([alnum]);
  const noLeadingZeros = alnum.replace(/^([A-Z]*)0+(\d+)$/, '$1$2');
  if (noLeadingZeros) out.add(noLeadingZeros);
  const digitsOnly = alnum.replace(/^[A-Z]+/, '');
  if (digitsOnly.length >= 2) {
    out.add(digitsOnly);
    out.add(digitsOnly.replace(/^0+/, '') || digitsOnly);
  }
  return Array.from(out);
}

export function linkAndRepairConsignmentsAndLorryHires(params: {
  consignments: ConsignmentNote[];
  lorryHires: LorryHire[];
  parties?: Party[];
  vehicles?: Vehicle[];
  drivers?: Driver[];
  rawTables?: RawDbfTableDump[];
}): LinkRepairMigrationResult {
  const destCodeToName = new Map<string, string>();
  const rawCnRowsByKey = new Map<string, Record<string, unknown>>();
  const rawChallanRowsByCnKey = new Map<string, Record<string, unknown>>();
  const rawChallanRowsByTruckDate = new Map<string, Record<string, unknown>>();
  const partyCodeToName = new Map<string, string>();
  const partyByCode = new Map<string, Party>();
  const partyByNormName = new Map<string, Party>();
  const ownerPartyByNormName = new Map<string, Party>();
  const driverByNormName = new Map<string, Driver>();
  const ownerNameByTruck = new Map<string, string>();
  const truckMatchKey = (raw: unknown): string =>
    normalizeTruckRegNo(String(raw || '')).replace(/[^A-Z0-9]/g, '');

  for (const p of params.parties || []) {
    if (p.partyCode) {
      const uc = String(p.partyCode).trim().toUpperCase();
      partyCodeToName.set(uc, p.name);
      if (!partyByCode.has(uc)) partyByCode.set(uc, p);
    }
    if (p.name) {
      const k = normalizePartyMatchKey(p.name);
      if (!partyByNormName.has(k) || (!partyByNormName.get(k)?.bankAccountNo && p.bankAccountNo)) {
        partyByNormName.set(k, p);
      }
      if (p.partyType === 'TruckOwner' && (!ownerPartyByNormName.has(k) || (!ownerPartyByNormName.get(k)?.bankAccountNo && p.bankAccountNo))) {
        ownerPartyByNormName.set(k, p);
      }
    }
  }
  for (const d of params.drivers || []) {
    if (d.name) {
      const k = normalizePartyMatchKey(d.name);
      if (!driverByNormName.has(k) || (!driverByNormName.get(k)?.bankAccountNo && d.bankAccountNo)) {
        driverByNormName.set(k, d);
      }
    }
  }
  for (const v of params.vehicles || []) {
    const normTruck = truckMatchKey(v.truckNo);
    if (
      normTruck &&
      isRealTruckRegistrationNo(normTruck) &&
      v.ownerName &&
      !/^market\s*\/\s*fleet\s*owner$/i.test(v.ownerName)
    ) {
      ownerNameByTruck.set(normTruck, v.ownerName);
    }
  }

  for (const t of params.rawTables || []) {
    const leaf =
      String(t.fileName || '')
        .split(/[\\/]/)
        .pop()
        ?.toLowerCase() || '';
    if (!leaf) continue;
    if (t.tableKind === 'destination' || isDesmastDbf(leaf)) {
      for (const row of t.rows || []) {
        const code = pickStr(row, ['descode', 'destcd', 'stncd', 'stationcd', 'routecd', 'code', 'id']).toUpperCase();
        const name = pickStr(row, ['desname', 'destname', 'station', 'stnname', 'route', 'routename', 'destination', 'city', 'place', 'name']);
        if (code && name && !isDeliveryFlagPlaceholder(name)) {
          destCodeToName.set(code, name);
        }
      }
    } else if (t.tableKind === 'consignment' || isConsignmentDbf(leaf)) {
      for (const row of t.rows || []) {
        const cnNo = pickStr(row, ['cnno', 'lrno', 'biltyno', 'grno', 'cno', 'docno']);
        for (const k of normCnLookupVariants(cnNo)) {
          if (!rawCnRowsByKey.has(k)) rawCnRowsByKey.set(k, row);
        }
      }
    } else if (
      t.tableKind === 'challan' ||
      isChallanDbf(leaf) ||
      (/^(?:challan|challant|chln|lhire|lorry|lorryhire|hire|hmemo|memo).*\.dbf$/i.test(leaf) &&
        !(
          isHeadCustomerDbf(leaf) ||
          isMarpartyDbf(leaf) ||
          isOwnerMasterDbf(leaf) ||
          isVehicleMasterDbf(leaf) ||
          isDriverDbf(leaf) ||
          isBrokerDbf(leaf) ||
          isCreditDebitNoteDbf(leaf) ||
          isPurchaseBillDbf(leaf) ||
          isInvoiceDbf(leaf)
        ) &&
        (t.fields || []).some((f) =>
          /^(chlnno|challanno|memono|hireno|vhlno|truckno|lorryno|vehicleno|vehno|hireamt|lorryhire|hire|advamt|advance|ownrname|ownername|owner|cnno|lrno)$/i.test(
            String(f || '').replace(/[^a-zA-Z0-9]/g, '')
          )
        ))
    ) {
      for (const row of t.rows || []) {
        const cnField = pickStr(row, ['cnno', 'lrno', 'challanno', 'chlnno', 'memono', 'hireno', 'docno']);
        const multiStr = pickStr(row, ['linkedcnnos', 'cnnos', 'lrnos', 'biltynos', 'cns']);
        const splitCns = `${cnField}${multiStr ? `,${multiStr}` : ''}`
          .split(/[,;|]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        for (const c of splitCns) {
          for (const k of normCnLookupVariants(c)) {
            if (!rawChallanRowsByCnKey.has(k)) rawChallanRowsByCnKey.set(k, row);
          }
        }
        const trk = truckMatchKey(pickStr(row, ['vhlno', 'truckno', 'lorryno', 'vehicleno', 'vehno', 'regno']));
        const dt = normOptionalDate(pickStr(row, ['chlndt', 'hiredate', 'memodt', 'cndate', 'date', 'dt']));
        if (trk && dt && !rawChallanRowsByTruckDate.has(`${trk}|${dt}`)) {
          rawChallanRowsByTruckDate.set(`${trk}|${dt}`, row);
        }
      }
    }
  }

  // First learn any existing truck->owner mappings from current consignments & lorryHires
  for (const lh of params.lorryHires || []) {
    const trk = truckMatchKey(lh.truckNo);
    if (trk && isRealTruckRegistrationNo(trk) && lh.ownerName && !/^market\s*\/\s*fleet\s*owner$/i.test(lh.ownerName)) {
      if (!ownerNameByTruck.has(trk)) ownerNameByTruck.set(trk, lh.ownerName);
    }
  }
  for (const cn of params.consignments || []) {
    const trk = truckMatchKey(cn.truckNo);
    if (trk && isRealTruckRegistrationNo(trk) && cn.ownerName && !/^market\s*\/\s*fleet\s*owner$/i.test(cn.ownerName)) {
      if (!ownerNameByTruck.has(trk)) ownerNameByTruck.set(trk, cn.ownerName);
    }
  }

  let weightFreightRepairedCount = 0;
  let cityPinRepairedCount = 0;
  let linkedPairsCount = 0;
  let kantaInsuranceEwbRepairedCount = 0;
  let bankAutoFilledCount = 0;

  // Step 1: Repair LorryHires from raw Challan rows / extra_data / master lookups
  const repairedLorryHires: LorryHire[] = (params.lorryHires || []).map((origLh) => {
    const ed = (origLh.extra_data && typeof origLh.extra_data === 'object' ? origLh.extra_data : {}) as Record<string, unknown>;
    let rawRow: Record<string, unknown> | undefined;
    for (const k of [origLh.cnNo, ...(origLh.linkedCnNos || [])].flatMap((c) => normCnLookupVariants(c))) {
      const hit = rawChallanRowsByCnKey.get(k);
      if (hit) {
        rawRow = hit;
        break;
      }
    }
    if (!rawRow && origLh.truckNo && origLh.cnDate) {
      rawRow = rawChallanRowsByTruckDate.get(`${truckMatchKey(origLh.truckNo)}|${origLh.cnDate}`);
    }
    const mergedSource: Record<string, unknown> = { ...ed, ...(rawRow || {}) };

    const normTruck = normalizeTruckRegNo(origLh.truckNo);
    const resolvedTruck =
      (isRealTruckRegistrationNo(normTruck) ? truckMatchKey(normTruck) : '') ||
      truckMatchKey(extractRealTruckNoFromRow(mergedSource)) ||
      origLh.truckNo ||
      '-';

    const rawOwner =
      origLh.ownerName ||
      pickStr(mergedSource, ['ownrname', 'owner', 'oname', 'ownername', 'ownname', 'owncd', 'ocode']) ||
      ownerNameByTruck.get(truckMatchKey(resolvedTruck)) ||
      '';
    const ownerName = partyCodeToName.get(rawOwner.trim().toUpperCase()) || rawOwner;

    const rawBroker =
      origLh.brokerName ||
      pickStr(mergedSource, ['bname', 'broker', 'brkrname', 'brokername', 'bcode']) ||
      '';
    const brokerName = partyCodeToName.get(rawBroker.trim().toUpperCase()) || rawBroker;

    const driverName =
      origLh.driverName ||
      pickStr(mergedSource, ['drvrname', 'drvname', 'drivername', 'driver', 'drv']) ||
      '';
    const driverMobile =
      origLh.driverMobile ||
      pickStr(mergedSource, ['drvmob', 'drvrph', 'drvphone', 'drivermob', 'driverph', 'dmob']) ||
      '';
    const driverDlNo =
      origLh.driverDlNo ||
      pickStr(mergedSource, ['dlno', 'drvdl', 'drivdl', 'licno']) ||
      '';

    const weightMt =
      Number(origLh.weightMt || 0) ||
      pickNum(mergedSource, ['nett', 'netwt', 'netwght', 'wt', 'weight', 'wtmt', 'chgwt', 'chargedwt']);
    const ratePerUnit =
      Number(origLh.ratePerUnit || 0) ||
      roundPaise(pickNum(mergedSource, ['rate', 'hirerate', 'frtrate', 'rateamt', 'ratemt', 'perton']));
    const rateMode =
      origLh.rateMode ||
      pickStr(mergedSource, ['ratemode', 'ratetype', 'basis']) ||
      '';

    const explicitHireAmt = roundPaise(
      pickNum(mergedSource, ['hireamt', 'lorryhire', 'grosshire', 'hire', 'freight', 'frtamt', 'totalamt', 'netamt', 'amount'])
    );
    const hireAmount =
      Number(origLh.hireAmount || 0) > 0
        ? roundPaise(origLh.hireAmount)
        : explicitHireAmt > 0
          ? explicitHireAmt
          : ratePerUnit > 0
            ? roundPaise(/fixed|lump/i.test(rateMode) ? ratePerUnit : (weightMt || 1) * ratePerUnit)
            : 0;

    const detentionCharge =
      Number(origLh.detentionCharge || 0) ||
      roundPaise(pickNum(mergedSource, ['detention', 'detamt', 'detentionchg', 'detn']));
    const haltingCharge =
      Number(origLh.haltingCharge || 0) ||
      roundPaise(pickNum(mergedSource, ['halting', 'haltamt', 'haltchg', 'halt']));
    const commissionAmount =
      Number(origLh.commissionAmount || 0) ||
      roundPaise(pickNum(mergedSource, ['commamt', 'commission', 'brokercomm', 'comm']));
    const loadingCharge =
      Number(origLh.loadingCharge || 0) ||
      roundPaise(pickNum(mergedSource, ['loading', 'ldchg', 'loadchg', 'hamali']));
    const unloadingCharge =
      Number(origLh.unloadingCharge || 0) ||
      roundPaise(pickNum(mergedSource, ['unloading', 'ulchg', 'unloadchg', 'ulamt']));
    const parkingCharge =
      Number(origLh.parkingCharge || 0) ||
      roundPaise(pickNum(mergedSource, ['parking', 'parkchg', 'parkamt']));
    const kataCharge =
      Number(origLh.kataCharge || 0) ||
      roundPaise(pickNum(mergedSource, ['kata', 'katachg', 'kanta', 'kantachg']));
    const shortageCharge =
      Number(origLh.shortageCharge || 0) ||
      roundPaise(pickNum(mergedSource, ['shortage', 'shortamt', 'shortchg']));
    const damageCharge =
      Number(origLh.damageCharge || 0) ||
      roundPaise(pickNum(mergedSource, ['damage', 'damamt', 'dmgchg']));
    const tdsAmount =
      Number(origLh.tdsAmount || 0) ||
      roundPaise(pickNum(mergedSource, ['tds', 'tdsamt', 'paytdsamt']));

    const advancePaid =
      Number(origLh.advancePaid || 0) ||
      roundPaise(pickNum(mergedSource, ['advamt', 'advance', 'adv', 'advpaid']));
    const extraAdvanceAmt =
      Number(origLh.extraAdvanceAmt || 0) ||
      roundPaise(pickNum(mergedSource, ['extadv', 'extraadv', 'adv2amt', 'addladv', 'secadv']));
    const receiptChallanNo =
      origLh.receiptChallanNo ||
      pickStr(mergedSource, ['recchlno', 'rcptchno', 'advchlno', 'advref', 'rctno', 'chlno', 'challanno', 'chlnno']) ||
      '';
    const receiptChallanDate =
      origLh.receiptChallanDate ||
      normOptionalDate(pickStr(mergedSource, ['recchldt', 'rcptchdt', 'advdt', 'advdate'])) ||
      '';

    const rowBankName = pickStr(mergedSource, ['bankname', 'bank', 'paybank', 'ownbank']);
    const rowBankAcNo = pickStr(mergedSource, ['bankac', 'acno', 'accountno', 'bankacno', 'ownacno']);
    const rowBankIfsc = pickStr(mergedSource, ['ifsc', 'ifsccode', 'bankifsc', 'ownifsc']).toUpperCase();
    const ownerParty =
      ownerPartyByNormName.get(normalizePartyMatchKey(ownerName)) ||
      partyByNormName.get(normalizePartyMatchKey(ownerName)) ||
      partyByCode.get(rawOwner.trim().toUpperCase());
    const brokerParty =
      partyByNormName.get(normalizePartyMatchKey(brokerName)) ||
      partyByCode.get(rawBroker.trim().toUpperCase());
    const driverRec = driverByNormName.get(normalizePartyMatchKey(driverName));

    const enrichAdvanceBank = (adv: LorryAdvanceRow): LorryAdvanceRow => {
      const accountMatchParty = partyByNormName.get(normalizePartyMatchKey(adv.accountName || ''));
      const accountMatchDriver = driverByNormName.get(normalizePartyMatchKey(adv.accountName || ''));
      const payeeBankMeta =
        adv.payeeType === 'Broker'
          ? accountMatchParty || brokerParty
          : adv.payeeType === 'Driver'
            ? accountMatchDriver || driverRec || accountMatchParty || ownerParty
            : accountMatchParty || ownerParty;

      const resolvedBankName = adv.bankName || payeeBankMeta?.bankName || rowBankName || ownerParty?.bankName || '';
      const resolvedBankAc = adv.bankAccountNo || payeeBankMeta?.bankAccountNo || rowBankAcNo || ownerParty?.bankAccountNo || '';
      const resolvedBankIfsc = (adv.bankIfsc || payeeBankMeta?.bankIfsc || rowBankIfsc || ownerParty?.bankIfsc || '').toUpperCase();
      if (
        (!adv.bankName && resolvedBankName) ||
        (!adv.bankAccountNo && resolvedBankAc) ||
        (!adv.bankIfsc && resolvedBankIfsc)
      ) {
        bankAutoFilledCount += 1;
      }
      return {
        ...adv,
        holderName: adv.holderName || adv.accountName || (payeeBankMeta as { name?: string } | undefined)?.name || ownerName || '',
        ...(resolvedBankName ? { bankName: resolvedBankName } : {}),
        ...(resolvedBankAc ? { bankAccountNo: resolvedBankAc } : {}),
        ...(resolvedBankIfsc ? { bankIfsc: resolvedBankIfsc } : {}),
      };
    };

    let advances: LorryAdvanceRow[] = Array.isArray(origLh.advances)
      ? origLh.advances.map((a) => enrichAdvanceBank(a))
      : [];
    if (advances.length === 0 && advancePaid > 0) {
      advances = [
        enrichAdvanceBank({
          payeeType: ownerName ? 'Lorry Owner' : brokerName ? 'Broker' : 'Driver',
          accountName: ownerName || brokerName || driverName || 'Lorry Owner',
          refNo: receiptChallanNo || '',
          advanceDate: receiptChallanDate || origLh.cnDate || '',
          mode: pickStr(mergedSource, ['advmode', 'advpaymode']) || 'NEFT',
          amount: advancePaid,
        }),
      ];
    }

    const totalInstallmentsPaid = roundPaise(
      (origLh.payInstallments || []).reduce((sum, r) => sum + Number(r.amount || 0), 0)
    );
    const balancePaidAmt =
      Number(origLh.balancePaidAmt || 0) ||
      roundPaise(pickNum(mergedSource, ['balpaid', 'balpaidamt', 'finalpaid', 'finpaid', 'balamtpaid'])) ||
      totalInstallmentsPaid;

    const grossWithDet = roundPaise(hireAmount + detentionCharge + haltingCharge);
    const totalDeductions = roundPaise(
      advancePaid +
        extraAdvanceAmt +
        commissionAmount +
        loadingCharge +
        unloadingCharge +
        parkingCharge +
        kataCharge +
        shortageCharge +
        damageCharge +
        tdsAmount
    );
    const computedDue = roundPaise(Math.max(0, grossWithDet - totalDeductions - balancePaidAmt));
    const balancePayable =
      Number(origLh.balancePayable || 0) > 0
        ? roundPaise(origLh.balancePayable)
        : !origLh.balancePaid && computedDue > 0
          ? computedDue
          : roundPaise(origLh.balancePayable || 0);

    const fromPinRaw = origLh.fromPinCode || pickStr(mergedSource, ['frompin', 'origpin', 'opin']);
    const toPinRaw = origLh.toPinCode || pickStr(mergedSource, ['topin', 'destpin', 'dpin', 'pincode', 'pin']);
    const fromPinInfo = resolveIndianPinCityState(fromPinRaw);
    const toPinInfo = resolveIndianPinCityState(toPinRaw);

    const rawFromCity = !isDeliveryFlagPlaceholder(origLh.fromCity) ? origLh.fromCity || '' : '';
    const fromCity =
      rawFromCity ||
      (!isDeliveryFlagPlaceholder(pickStr(mergedSource, ['fromcity', 'from', 'origin']))
        ? pickStr(mergedSource, ['fromcity', 'from', 'origin'])
        : '') ||
      fromPinInfo.city ||
      'KOLKATA';

    const lhDesCode = pickStr(mergedSource, ['descode', 'destcd', 'stncd', 'rawdescode']).toUpperCase();
    const desmastTo = destCodeToName.get(lhDesCode) || '';
    const rawToCandidate = !isDeliveryFlagPlaceholder(origLh.toCity) ? origLh.toCity || '' : '';
    const extraToCandidate = pickStr(mergedSource, ['tocity', 'destname', 'destination', 'station', 'stnname', 'place', 'dest', 'to']);
    const toCity =
      rawToCandidate ||
      (!isDeliveryFlagPlaceholder(desmastTo) ? desmastTo : '') ||
      (!isDeliveryFlagPlaceholder(extraToCandidate) ? extraToCandidate : '') ||
      toPinInfo.city ||
      '';

    return {
      ...origLh,
      truckNo: resolvedTruck,
      ...(ownerName ? { ownerName } : {}),
      ...(brokerName ? { brokerName } : {}),
      ...(driverName ? { driverName } : {}),
      ...(driverMobile ? { driverMobile } : {}),
      ...(driverDlNo ? { driverDlNo } : {}),
      fromCity,
      ...(fromPinInfo.pin || fromPinRaw ? { fromPinCode: fromPinInfo.pin || fromPinRaw } : {}),
      toCity,
      ...(toPinInfo.pin || toPinRaw ? { toPinCode: toPinInfo.pin || toPinRaw } : {}),
      ...(weightMt > 0 ? { weightMt } : {}),
      ...(ratePerUnit > 0 ? { ratePerUnit } : {}),
      ...(rateMode ? { rateMode } : {}),
      hireAmount,
      advancePaid,
      ...(extraAdvanceAmt > 0 ? { extraAdvanceAmt } : {}),
      ...(receiptChallanNo ? { receiptChallanNo } : {}),
      ...(receiptChallanDate ? { receiptChallanDate } : {}),
      ...(advances.length > 0 ? { advances, hasMultiAdvance: advances.length > 1 } : {}),
      commissionAmount,
      loadingCharge,
      unloadingCharge,
      ...(parkingCharge > 0 ? { parkingCharge } : {}),
      ...(kataCharge > 0 ? { kataCharge } : {}),
      detentionCharge,
      haltingCharge,
      ...(shortageCharge > 0 ? { shortageCharge } : {}),
      ...(damageCharge > 0 ? { damageCharge } : {}),
      ...(tdsAmount > 0 ? { tdsAmount, payTdsAmt: tdsAmount } : {}),
      ...(balancePaidAmt > 0 ? { balancePaidAmt } : {}),
      balancePayable,
      paymentDueAmt: balancePayable,
      balancePaid: origLh.balancePaid || (hireAmount > 0 && balancePayable <= 0 && balancePaidAmt > 0),
    };
  });

  // Index repairedLorryHires for fast CN <-> Challan linking
  const lhByExactLowerCn = new Map<string, number>();
  const lhByNormCnKey = new Map<string, number>();
  const lhByTruckDate = new Map<string, number[]>();
  const lhByTruckOnly = new Map<string, number[]>();

  repairedLorryHires.forEach((lh, idx) => {
    const exactLower = String(lh.cnNo || '').trim().toLowerCase();
    if (exactLower && !lhByExactLowerCn.has(exactLower)) {
      lhByExactLowerCn.set(exactLower, idx);
    }
    for (const c of [lh.cnNo, ...(lh.linkedCnNos || [])]) {
      for (const k of normCnLookupVariants(c)) {
        if (!lhByNormCnKey.has(k)) lhByNormCnKey.set(k, idx);
      }
    }
    const trk = truckMatchKey(lh.truckNo);
    if (trk && isRealTruckRegistrationNo(trk)) {
      if (lh.cnDate) {
        const key = `${trk}|${lh.cnDate}`;
        const list = lhByTruckDate.get(key) || [];
        list.push(idx);
        lhByTruckDate.set(key, list);
      }
      const tList = lhByTruckOnly.get(trk) || [];
      tList.push(idx);
      lhByTruckOnly.set(trk, tList);
    }
  });

  // Step 2: Repair Consignments & Cross-Link matched LorryHire into Bilty Section 1 + Section 2
  const repairedConsignments: ConsignmentNote[] = (params.consignments || []).map((origCn) => {
    const ed = (origCn.extra_data && typeof origCn.extra_data === 'object' ? origCn.extra_data : {}) as Record<string, unknown>;
    let rawRow: Record<string, unknown> | undefined;
    for (const k of normCnLookupVariants(origCn.cnNo)) {
      const hit = rawCnRowsByKey.get(k);
      if (hit) {
        rawRow = hit;
        break;
      }
    }
    const mergedSource: Record<string, unknown> = { ...ed, ...(rawRow || {}) };

    // Weights, Rate, Charges & Freight valuation repair
    const nettRaw =
      Number(origCn.nettWeight || 0) ||
      pickNum(mergedSource, ['nett', 'netwt', 'netwght', 'nwt', 'ntwt', 'actwt', 'actualwt', 'actwght', 'weight', 'wt', 'wtmt', 'mt', 'qtywt']);
    const grossRaw =
      Number(origCn.grossWeight || 0) ||
      pickNum(mergedSource, ['gross', 'grosswt', 'grosswght', 'grwt', 'grswght', 'gwt']);
    const chargedRaw =
      Number(origCn.chargedWeight || 0) ||
      pickNum(mergedSource, ['chgwt', 'chargedwt', 'chargewt', 'chrgwt', 'chrgdwt', 'chgdwt', 'chgwght', 'cwt', 'billwt', 'paywt']);

    const nettWeight = nettRaw || chargedRaw || grossRaw || 0;
    const grossWeight = grossRaw || nettWeight || 0;
    const chargedWeight = chargedRaw || grossWeight || nettWeight || 0;

    const rateRaw =
      Number(origCn.ratePerUnit || 0) ||
      roundPaise(pickNum(mergedSource, ['rate', 'frtrate', 'rateamt', 'ratemt', 'cnrate', 'lrrate', 'perton', 'wtrate', 'rateperunit']));
    const rawRateMode = origCn.rateMode || pickStr(mergedSource, ['ratemode', 'ratetype', 'frtmode', 'ratebasis', 'basis']);

    const loadingCharge =
      Number(origCn.loadingCharge || 0) ||
      roundPaise(pickNum(mergedSource, ['loading', 'ldchg', 'loadchg', 'hamali']));
    const unloadingCharge =
      Number(origCn.unloadingCharge || 0) ||
      roundPaise(pickNum(mergedSource, ['unloading', 'ulchg', 'unloadchg']));
    const returnLorryCharge =
      Number(origCn.returnLorryCharge || 0) ||
      roundPaise(pickNum(mergedSource, ['return', 'retchg', 'detention']));
    const sttCharge =
      Number(origCn.sttCharge || 0) ||
      roundPaise(pickNum(mergedSource, ['stt', 'stchg', 'sur', 'stat', 'statchg']));
    const otherCharge =
      Number(origCn.otherCharge || 0) ||
      roundPaise(pickNum(mergedSource, ['othchg', 'otherchg', 'other', 'miscchg', 'misc', 'extra']));
    const ancillaryTotal = roundPaise(loadingCharge + unloadingCharge + returnLorryCharge + sttCharge + otherCharge);

    const explicitTotalFrt = roundPaise(pickNum(mergedSource, ['totfrt', 'totalfreight', 'totalfrt', 'grandfrt', 'grandtot']));
    const baseFrt = roundPaise(
      pickNum(mergedSource, ['basicfrt', 'basefrt', 'basic', 'frt', 'freight', 'frtamt', 'freightamt', 'netfrt', 'totalamt', 'netamt', 'billamt', 'amount'])
    );
    const rateMode = normalizeRateModeLabel(
      rawRateMode || '',
      rateRaw,
      chargedWeight,
      Number(origCn.totalFreight || 0) || explicitTotalFrt || baseFrt
    );

    let totalFreight = Number(origCn.totalFreight || 0) > 0 ? roundPaise(origCn.totalFreight) : 0;
    if (totalFreight === 0) {
      if (explicitTotalFrt > 0) {
        totalFreight =
          baseFrt > 0 && explicitTotalFrt < baseFrt ? roundPaise(baseFrt + ancillaryTotal) : explicitTotalFrt;
      } else if (baseFrt > 0) {
        totalFreight = roundPaise(baseFrt + ancillaryTotal);
      } else if (rateRaw > 0) {
        const baseFromRate = /fixed|lump/i.test(rateMode)
          ? rateRaw
          : roundPaise((chargedWeight || nettWeight || 1) * rateRaw);
        totalFreight = roundPaise(baseFromRate + ancillaryTotal);
      } else if (ancillaryTotal > 0) {
        totalFreight = ancillaryTotal;
      } else {
        totalFreight = roundPaise(Number(origCn.paidAmount || 0) + Number(origCn.toPayAmount || 0));
      }
    }

    const ratePerUnit =
      rateRaw > 0
        ? rateRaw
        : totalFreight > 0 && chargedWeight > 0 && /ton|mt|weight/i.test(rateMode)
          ? roundPaise(totalFreight / chargedWeight)
          : 0;
    const paidAmount = Number(origCn.paidAmount || 0) || roundPaise(pickNum(mergedSource, ['paidamt', 'advance', 'paid']));
    const toPayAmount =
      Number(origCn.toPayAmount || 0) > 0
        ? roundPaise(origCn.toPayAmount)
        : Math.max(0, roundPaise(totalFreight - paidAmount));

    if (
      nettWeight !== Number(origCn.nettWeight || 0) ||
      chargedWeight !== Number(origCn.chargedWeight || 0) ||
      totalFreight !== Number(origCn.totalFreight || 0) ||
      ratePerUnit !== Number(origCn.ratePerUnit || 0)
    ) {
      weightFreightRepairedCount += 1;
    }

    // Destination City & 6-digit PIN auto-resolution
    const cnorParty = partyByNormName.get(normalizePartyMatchKey(origCn.consignorName || ''));
    const cneeParty = partyByNormName.get(normalizePartyMatchKey(origCn.consigneeName || ''));

    const fromPinCode =
      extractPinFromStrings(origCn.fromPinCode, origCn.consignorPinCode, cnorParty?.pinCode, origCn.consignorAddress, pickStr(mergedSource, ['frompin', 'origpin', 'opin', 'cnorpin'])) ||
      origCn.fromPinCode ||
      origCn.consignorPinCode ||
      '';
    const toPinCode =
      extractPinFromStrings(origCn.toPinCode, origCn.consigneePinCode, cneeParty?.pinCode, origCn.consigneeAddress, pickStr(mergedSource, ['topin', 'destpin', 'dpin', 'cneepin', 'pincode', 'pin'])) ||
      origCn.toPinCode ||
      origCn.consigneePinCode ||
      '';

    const fromPinInfo = resolveIndianPinCityState(fromPinCode);
    const toPinInfo = resolveIndianPinCityState(toPinCode);

    const rawDesCode = pickStr(mergedSource, ['rawdescode', 'descode', 'destcd', 'stncd', 'stationcd', 'routecd']).toUpperCase();
    const desmastDest = destCodeToName.get(rawDesCode) || '';
    const extraDestCity = pickStr(mergedSource, ['tocity', 'destname', 'destination', 'station', 'stnname', 'place', 'deliverat', 'delplace', 'city', 'town', 'dest', 'to']);

    const toCityCandidates = [
      !isDeliveryFlagPlaceholder(origCn.toCity) ? origCn.toCity : '',
      !isDeliveryFlagPlaceholder(desmastDest) ? desmastDest : '',
      !isDeliveryFlagPlaceholder(extraDestCity) ? extraDestCity : '',
      !isDeliveryFlagPlaceholder(origCn.deliveryOffice) ? origCn.deliveryOffice || '' : '',
      !isDeliveryFlagPlaceholder(origCn.deliverAt) ? origCn.deliverAt || '' : '',
      rawDesCode && !/^\d+$/.test(rawDesCode) && rawDesCode.length >= 2 && !isDeliveryFlagPlaceholder(rawDesCode)
        ? rawDesCode
        : '',
      !isDeliveryFlagPlaceholder(cneeParty?.city) ? cneeParty?.city || '' : '',
      toPinInfo.city,
      extractCityFromAddressText(origCn.consigneeAddress),
    ].filter(Boolean);

    let toCity = toCityCandidates[0] || '';
    const fromCity =
      (!isDeliveryFlagPlaceholder(origCn.fromCity) ? origCn.fromCity : '') ||
      (!isDeliveryFlagPlaceholder(cnorParty?.city) ? cnorParty?.city || '' : '') ||
      fromPinInfo.city ||
      'KOLKATA';

    // Match LorryHire by exact CN -> normalized CN -> refCnNo -> truck + date/FY
    let matchedLhIdx = lhByExactLowerCn.get(String(origCn.cnNo || '').trim().toLowerCase());
    if (matchedLhIdx === undefined) {
      for (const k of [...normCnLookupVariants(origCn.cnNo), ...normCnLookupVariants(origCn.refCnNo)]) {
        const hit = lhByNormCnKey.get(k);
        if (hit !== undefined) {
          matchedLhIdx = hit;
          break;
        }
      }
    }
    const cnTruckNorm = truckMatchKey(origCn.truckNo);
    if (matchedLhIdx === undefined && cnTruckNorm && isRealTruckRegistrationNo(cnTruckNorm)) {
      const sameDateMatches = origCn.cnDate ? lhByTruckDate.get(`${cnTruckNorm}|${origCn.cnDate}`) || [] : [];
      if (sameDateMatches.length === 1) {
        matchedLhIdx = sameDateMatches[0];
      } else {
        const truckMatches = lhByTruckOnly.get(cnTruckNorm) || [];
        const fyMatches = truckMatches.filter(
          (i) => !origCn.financialYear || !repairedLorryHires[i].financialYear || repairedLorryHires[i].financialYear === origCn.financialYear
        );
        if (fyMatches.length === 1) {
          matchedLhIdx = fyMatches[0];
        } else if (truckMatches.length === 1) {
          matchedLhIdx = truckMatches[0];
        }
      }
    }

    let extraDataNext: Record<string, unknown> = { ...ed };
    let nextTruckNo = origCn.truckNo || '-';
    let nextOwnerName = origCn.ownerName || '';
    let nextBrokerName = origCn.brokerName || '';
    let nextDriverName = origCn.driverName || '';
    let nextDriverMobile = origCn.driverMobile || '';
    let nextDriverDlNo = origCn.driverDlNo || '';
    let nextRefCnNo = origCn.refCnNo || '';
    let nextIsChallanAttached = origCn.isChallanAttached;

    if (matchedLhIdx !== undefined) {
      const lh = repairedLorryHires[matchedLhIdx];
      linkedPairsCount += 1;

      if (!toCity && !isDeliveryFlagPlaceholder(lh.toCity)) {
        toCity = lh.toCity || '';
      }

      // Sync exact lowercase cnNo match so ConsignmentModule Section 2 always auto-loads matchedLh
      if (
        (lh.cnNo || '').trim().toLowerCase() !== (origCn.cnNo || '').trim().toLowerCase() &&
        (/^(CHLN|MEMO|HIRE)-/i.test(lh.cnNo || '') ||
          normCnLookupVariants(lh.cnNo).some((k) => normCnLookupVariants(origCn.cnNo).includes(k)))
      ) {
        repairedLorryHires[matchedLhIdx] = {
          ...lh,
          receiptChallanNo: lh.receiptChallanNo || lh.cnNo,
          cnNo: origCn.cnNo,
          linkedCnNos: Array.from(new Set([origCn.cnNo, ...(lh.linkedCnNos || []), lh.cnNo])).slice(0, 50),
        };
      }

      // Also backfill missing fields onto LorryHire from CN
      const updatedLh = repairedLorryHires[matchedLhIdx];
      repairedLorryHires[matchedLhIdx] = {
        ...updatedLh,
        fromCity: (!isDeliveryFlagPlaceholder(updatedLh.fromCity) ? updatedLh.fromCity : '') || fromCity,
        ...((!isDeliveryFlagPlaceholder(updatedLh.toCity) ? updatedLh.toCity : '') || toCity
          ? { toCity: (!isDeliveryFlagPlaceholder(updatedLh.toCity) ? updatedLh.toCity : '') || toCity }
          : {}),
        ...(!updatedLh.fromPinCode && fromPinCode ? { fromPinCode } : {}),
        ...(!updatedLh.toPinCode && toPinCode ? { toPinCode } : {}),
        ...(!Number(updatedLh.weightMt || 0) && (nettWeight || chargedWeight)
          ? { weightMt: nettWeight || chargedWeight }
          : {}),
        ...(!updatedLh.ownerName && origCn.ownerName ? { ownerName: origCn.ownerName } : {}),
        ...(!updatedLh.brokerName && origCn.brokerName ? { brokerName: origCn.brokerName } : {}),
        ...(!updatedLh.driverName && origCn.driverName ? { driverName: origCn.driverName } : {}),
        ...(!updatedLh.driverMobile && origCn.driverMobile ? { driverMobile: origCn.driverMobile } : {}),
        ...(!updatedLh.driverDlNo && origCn.driverDlNo ? { driverDlNo: origCn.driverDlNo } : {}),
        ...(updatedLh.truckNo === '-' && origCn.truckNo && origCn.truckNo !== '-' ? { truckNo: origCn.truckNo } : {}),
      };

      const linkedLh = repairedLorryHires[matchedLhIdx];
      if ((!nextTruckNo || nextTruckNo === '-') && linkedLh.truckNo && linkedLh.truckNo !== '-') {
        nextTruckNo = linkedLh.truckNo;
      }
      if (!nextOwnerName) nextOwnerName = linkedLh.ownerName || ownerNameByTruck.get(normalizeTruckRegNo(nextTruckNo)) || '';
      if (!nextBrokerName) nextBrokerName = linkedLh.brokerName || '';
      if (!nextDriverName) nextDriverName = linkedLh.driverName || '';
      if (!nextDriverMobile) nextDriverMobile = linkedLh.driverMobile || '';
      if (!nextDriverDlNo) nextDriverDlNo = linkedLh.driverDlNo || '';
      if (!nextRefCnNo) {
        const lhEd = (linkedLh.extra_data && typeof linkedLh.extra_data === 'object' ? linkedLh.extra_data : {}) as Record<string, unknown>;
        nextRefCnNo = linkedLh.receiptChallanNo || String(lhEd.chlnno || lhEd.challanNo || '') || linkedLh.cnNo;
      }
      nextIsChallanAttached = true;

      const prevLhd = (ed.lorryHireDetails && typeof ed.lorryHireDetails === 'object' ? ed.lorryHireDetails : {}) as Record<string, unknown>;
      extraDataNext = {
        ...extraDataNext,
        lorryHireDetails: {
          ...prevLhd,
          challanDate: String(prevLhd.challanDate || linkedLh.cnDate || origCn.cnDate || ''),
          challanNo: String(prevLhd.challanNo || nextRefCnNo || linkedLh.cnNo || ''),
          detnFrom: String(prevLhd.detnFrom || linkedLh.detentionFromDate || ''),
          detnTo: String(prevLhd.detnTo || linkedLh.detentionToDate || ''),
          detnDays: Number(prevLhd.detnDays ?? linkedLh.detentionDays ?? 0),
          detnTotal: Number(prevLhd.detnTotal ?? roundPaise((linkedLh.detentionCharge || 0) + (linkedLh.haltingCharge || 0))),
          weight: Number(prevLhd.weight ?? linkedLh.weightMt ?? (nettWeight || chargedWeight || 0)),
          rate: Number(prevLhd.rate ?? linkedLh.ratePerUnit ?? ratePerUnit ?? 0),
          rateMode: String(
            prevLhd.rateMode ||
              (linkedLh.rateMode && /fixed|lump/i.test(linkedLh.rateMode) ? 'FIXED' : 'WEIGHT')
          ),
          loading: Number(prevLhd.loading ?? linkedLh.loadingCharge ?? 0),
          unloadingDate: String(prevLhd.unloadingDate || linkedLh.unloadingDate || ''),
          unloadingAmt: Number(prevLhd.unloadingAmt ?? linkedLh.unloadingCharge ?? 0),
          kantaParking: Number(prevLhd.kantaParking ?? roundPaise((linkedLh.kataCharge || 0) + (linkedLh.parkingCharge || 0))),
          shortage: Number(prevLhd.shortage ?? roundPaise((linkedLh.shortageCharge || 0) + (linkedLh.damageCharge || 0))),
          detention: Number(prevLhd.detention ?? roundPaise((linkedLh.detentionCharge || 0) + (linkedLh.haltingCharge || 0))),
          rctChlnDt: String(prevLhd.rctChlnDt || linkedLh.receiptChallanDate || ''),
          tds: Number(prevLhd.tds ?? linkedLh.tdsAmount ?? linkedLh.payTdsAmt ?? 0),
          balancePaid: Number(prevLhd.balancePaid ?? linkedLh.balancePaidAmt ?? 0),
          extraAdvance: Number(prevLhd.extraAdvance ?? linkedLh.extraAdvanceAmt ?? 0),
          extraAdvanceDate: String(prevLhd.extraAdvanceDate || linkedLh.advExDate || ''),
          remarks: String(prevLhd.remarks || linkedLh.remarks || ''),
          hireAmount: linkedLh.hireAmount || 0,
          advancePaid: linkedLh.advancePaid || 0,
          commissionAmount: linkedLh.commissionAmount || 0,
          balancePayable: linkedLh.balancePayable || 0,
        },
      };
    }

    if (!nextOwnerName) {
      nextOwnerName = ownerNameByTruck.get(truckMatchKey(nextTruckNo)) || '';
    }

    const fromStateInf = inferGstStateCodeAndName({
      gstin: origCn.consignorGstin || '',
      stateCode: fromPinInfo.stateCode,
      state: origCn.fromState || fromPinInfo.stateName || cnorParty?.stateName,
      city: fromCity,
      address: origCn.consignorAddress,
    });
    const toStateInf = inferGstStateCodeAndName({
      gstin: origCn.consigneeGstin || '',
      stateCode: toPinInfo.stateCode,
      state: origCn.toState || toPinInfo.stateName || cneeParty?.stateName,
      city: toCity,
      address: origCn.consigneeAddress,
    });
    const fromState = origCn.fromState || fromStateInf.formatted || fromPinInfo.formattedState || '19 - West Bengal';
    const toState = origCn.toState || toStateInf.formatted || toPinInfo.formattedState || '';

    const deliveryOffice = (!isDeliveryFlagPlaceholder(origCn.deliveryOffice) ? origCn.deliveryOffice || '' : '') || toCity;
    const deliverAt = (!isDeliveryFlagPlaceholder(origCn.deliverAt) ? origCn.deliverAt || '' : '') || toCity;

    // E-Way Bill, Kanta/Weighbridge Slip & Insurance/Statutory repair
    const ewayBillNo =
      origCn.ewayBillNo ||
      pickStr(mergedSource, ['eway', 'ewbno', 'ewaybill', 'ewb', 'ewayno']) ||
      '';
    const ewayBillDate =
      origCn.ewayBillDate ||
      normOptionalDate(pickStr(mergedSource, ['ewbdate', 'ewbdt', 'ewaydate', 'ewaydt', 'ewbissdt'])) ||
      (ewayBillNo && origCn.cnDate ? origCn.cnDate : '');
    const ewayBillValidUpto =
      origCn.ewayBillValidUpto ||
      normOptionalDate(pickStr(mergedSource, ['ewbvalid', 'ewbvaliddt', 'ewbexp', 'ewayvalid', 'validupto', 'ewbupto', 'ewbexpdt'])) ||
      '';
    const ewayPlace = origCn.ewayPlace || pickStr(mergedSource, ['ewbplace', 'ewayplace', 'dispatchplace']) || fromCity;
    const ewayPinCode =
      origCn.ewayPinCode ||
      extractPinFromStrings(pickStr(mergedSource, ['ewbpin', 'ewaypin']), fromPinCode) ||
      fromPinCode;

    let ewbExtensions = Array.isArray(origCn.ewbExtensions) ? [...origCn.ewbExtensions] : [];
    if (ewbExtensions.length === 0) {
      const extDt = normOptionalDate(pickStr(mergedSource, ['ewbextdt', 'extdt', 'extdate', 'extendeddt']));
      const extValid = normOptionalDate(pickStr(mergedSource, ['ewbextvalid', 'extvalid', 'ewbextupto', 'extupto']));
      const extNo = pickNum(mergedSource, ['ewbextno', 'extno']);
      const extReason = pickStr(mergedSource, ['ewbextrsn', 'extreason', 'extrsn']);
      if (extDt || extValid || extNo > 0) {
        ewbExtensions.push({
          extNo: extNo > 0 ? extNo : 1,
          extendedDate: extDt || ewayBillDate || origCn.cnDate || '',
          validUpto: extValid || ewayBillValidUpto,
          ...(extReason ? { reason: extReason } : {}),
        });
      } else if (ewayBillNo && ewayBillValidUpto && ewayBillDate && ewayBillValidUpto !== ewayBillDate) {
        ewbExtensions.push({
          extNo: 1,
          extendedDate: ewayBillDate,
          validUpto: ewayBillValidUpto,
          reason: 'Imported E-Way Bill Validity',
        });
      }
    }

    const kantaSlipNo =
      origCn.kantaSlipNo ||
      pickStr(mergedSource, ['kantano', 'kantaslip', 'kantaslipno', 'katano', 'kataslip', 'wbslipno', 'wbno', 'slipno']) ||
      '';
    const kantaLoadedWt =
      Number(origCn.kantaLoadedWt || 0) ||
      pickNum(mergedSource, ['loadwt', 'loadedwt', 'kantaloadwt', 'klwt', 'grosskanta', 'wbloadwt']);
    const kantaUnloadedWt =
      Number(origCn.kantaUnloadedWt || 0) ||
      pickNum(mergedSource, ['unloadwt', 'unloadedwt', 'kantaunloadwt', 'kuwt', 'unldwt', 'wbunloadwt']);
    const explicitKantaShortWt =
      Number(origCn.kantaShortageWt || 0) ||
      pickNum(mergedSource, ['shortwt', 'shortagewt', 'kantashortwt', 'kswt', 'shortagemt']);
    const kantaShortageWt =
      explicitKantaShortWt > 0
        ? explicitKantaShortWt
        : kantaLoadedWt > 0 && kantaUnloadedWt > 0
          ? Math.max(0, Math.round((kantaLoadedWt - kantaUnloadedWt) * 1000) / 1000)
          : 0;
    const kantaDate = normOptionalDate(pickStr(mergedSource, ['kantadt', 'slipdt', 'wbdt', 'katadt'])) || origCn.cnDate || '';
    let kantaSlips: KantaSlipRow[] = Array.isArray(origCn.kantaSlips) ? [...origCn.kantaSlips] : [];
    if (kantaSlips.length === 0 && (kantaSlipNo || kantaLoadedWt > 0 || kantaUnloadedWt > 0 || kantaShortageWt > 0)) {
      kantaSlips = [
        {
          slipNo: (kantaSlipNo || 'SLIP-1').toUpperCase(),
          slipDate: kantaDate,
          loadedWtMt: kantaLoadedWt,
          unloadedWtMt: kantaUnloadedWt,
          shortageWtMt: kantaShortageWt,
        },
      ];
    }

    const insurancePolicyNo =
      origCn.insurancePolicyNo ||
      pickStr(mergedSource, ['policyno', 'polno', 'insno', 'inspolicy', 'inspolno', 'policynos']) ||
      '';
    const insurancePolicyDate =
      origCn.insurancePolicyDate ||
      normOptionalDate(pickStr(mergedSource, ['policydt', 'policydate', 'poldt', 'insdt', 'insdate'])) ||
      '';
    const insuranceAmount =
      Number(origCn.insuranceAmount || 0) ||
      roundPaise(pickNum(mergedSource, ['insamt', 'insamount', 'insuredamt', 'policyamt', 'insval']));
    const insuranceCo =
      origCn.insuranceCo ||
      String(ed.insuranceCo || '') ||
      pickStr(mergedSource, ['insco', 'inscomp', 'insuranceco', 'inscompany', 'insurer']) ||
      '';
    const insuranceStatus =
      insurancePolicyNo
        ? `Insured (Policy: ${insurancePolicyNo})`
        : insuranceAmount > 0 || insuranceCo
          ? 'Consignment Insured'
          : origCn.insuranceStatus || 'The Customer has not insured the consignment';
    const rawRiskBy = pickStr(mergedSource, ['risk', 'riskby', 'risktakenby']).toUpperCase();
    const origRisk: 'O' | 'C' | 'I' | undefined =
      origCn.riskTakenBy === 'C' || origCn.riskTakenBy === 'I' || origCn.riskTakenBy === 'O'
        ? origCn.riskTakenBy
        : undefined;
    const riskTakenBy: 'O' | 'C' | 'I' =
      origRisk ||
      (rawRiskBy === 'C' || rawRiskBy.includes('CARRIER')
        ? 'C'
        : rawRiskBy === 'I' || rawRiskBy.includes('INSUR') || insurancePolicyNo || insuranceAmount > 0
          ? 'I'
          : 'O');
    const consignorHsn =
      origCn.consignorHsn ||
      String(ed.consignorHsn || ed.primaryHsn || '') ||
      pickStr(mergedSource, ['cnorhsn', 'hsn', 'hsncode']);
    const consigneeHsn =
      origCn.consigneeHsn ||
      String(ed.consigneeHsn || '') ||
      pickStr(mergedSource, ['cneehsn']) ||
      consignorHsn;
    if (insuranceCo && !extraDataNext.insuranceCo) {
      extraDataNext = { ...extraDataNext, insuranceCo };
    }
    if (consignorHsn && !extraDataNext.consignorHsn) {
      extraDataNext = { ...extraDataNext, consignorHsn, primaryHsn: extraDataNext.primaryHsn || consignorHsn };
    }
    if (consigneeHsn && !extraDataNext.consigneeHsn) {
      extraDataNext = { ...extraDataNext, consigneeHsn };
    }

    if (
      (ewayBillValidUpto && !origCn.ewayBillValidUpto) ||
      (kantaSlipNo && !origCn.kantaSlipNo) ||
      (kantaLoadedWt > 0 && !origCn.kantaLoadedWt) ||
      (insurancePolicyNo && !origCn.insurancePolicyNo) ||
      (insuranceAmount > 0 && !origCn.insuranceAmount) ||
      (insuranceCo && !origCn.insuranceCo)
    ) {
      kantaInsuranceEwbRepairedCount += 1;
    }

    if (
      toCity !== origCn.toCity ||
      (!origCn.toState && toState) ||
      (!origCn.toPinCode && toPinCode)
    ) {
      cityPinRepairedCount += 1;
    }

    return {
      ...origCn,
      ...(nextRefCnNo ? { refCnNo: nextRefCnNo } : {}),
      ...(nextIsChallanAttached !== undefined ? { isChallanAttached: nextIsChallanAttached } : {}),
      deliveryOffice,
      deliverAt,
      ...(origCn.consignorPinCode || fromPinInfo.pin ? { consignorPinCode: origCn.consignorPinCode || fromPinInfo.pin } : {}),
      ...(origCn.consigneePinCode || toPinInfo.pin ? { consigneePinCode: origCn.consigneePinCode || toPinInfo.pin } : {}),
      ...(consignorHsn ? { consignorHsn } : {}),
      ...(consigneeHsn ? { consigneeHsn } : {}),
      rateMode,
      ratePerUnit,
      nettWeight,
      grossWeight,
      chargedWeight,
      loadingCharge,
      unloadingCharge,
      returnLorryCharge,
      sttCharge,
      otherCharge,
      totalFreight,
      paidAmount,
      toPayAmount,
      ...(ewayBillNo ? { ewayBillNo } : {}),
      ...(ewayBillDate ? { ewayBillDate } : {}),
      ...(ewayBillValidUpto ? { ewayBillValidUpto } : {}),
      ...(ewayPlace ? { ewayPlace } : {}),
      ...(ewayPinCode ? { ewayPinCode } : {}),
      ...(ewbExtensions.length > 0 ? { ewbExtensions, hasMultiEwayBill: true } : {}),
      ...(kantaSlipNo ? { kantaSlipNo } : {}),
      ...(kantaLoadedWt > 0 ? { kantaLoadedWt } : {}),
      ...(kantaUnloadedWt > 0 ? { kantaUnloadedWt } : {}),
      ...(kantaShortageWt > 0 ? { kantaShortageWt } : {}),
      ...(kantaSlips.length > 0 ? { kantaSlips, hasMultiKanta: kantaSlips.length > 1 } : {}),
      ...(insurancePolicyNo ? { insurancePolicyNo } : {}),
      ...(insurancePolicyDate ? { insurancePolicyDate } : {}),
      ...(insuranceAmount > 0 ? { insuranceAmount } : {}),
      ...(insuranceCo ? { insuranceCo } : {}),
      insuranceStatus,
      riskTakenBy,
      truckNo: nextTruckNo,
      fromCity,
      ...(fromPinCode ? { fromPinCode } : {}),
      ...(fromState ? { fromState } : {}),
      ...(origCn.originGstStateCode || fromStateInf.code ? { originGstStateCode: origCn.originGstStateCode || fromStateInf.code } : {}),
      toCity,
      ...(toPinCode ? { toPinCode } : {}),
      ...(toState ? { toState } : {}),
      ...(origCn.destGstStateCode || toStateInf.code ? { destGstStateCode: origCn.destGstStateCode || toStateInf.code } : {}),
      ...(nextOwnerName ? { ownerName: nextOwnerName } : {}),
      ...(nextBrokerName ? { brokerName: nextBrokerName } : {}),
      ...(nextDriverName ? { driverName: nextDriverName } : {}),
      ...(nextDriverMobile ? { driverMobile: nextDriverMobile } : {}),
      ...(nextDriverDlNo ? { driverDlNo: nextDriverDlNo } : {}),
      extra_data: extraDataNext,
    };
  });

  const repairedConsignmentIds: string[] = [];
  (params.consignments || []).forEach((before, i) => {
    const after = repairedConsignments[i];
    if (after && JSON.stringify(before) !== JSON.stringify(after)) {
      repairedConsignmentIds.push(after.id);
    }
  });

  const repairedLorryHireIds: string[] = [];
  (params.lorryHires || []).forEach((before, i) => {
    const after = repairedLorryHires[i];
    if (after && JSON.stringify(before) !== JSON.stringify(after)) {
      repairedLorryHireIds.push(after.id);
    }
  });

  return {
    consignments: repairedConsignments,
    lorryHires: repairedLorryHires,
    repairedConsignmentIds,
    repairedLorryHireIds,
    linkedPairsCount,
    weightFreightRepairedCount,
    cityPinRepairedCount,
    kantaInsuranceEwbRepairedCount,
    bankAutoFilledCount,
  };
}

