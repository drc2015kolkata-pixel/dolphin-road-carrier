import {
  CompleteFieldMappingReport,
  ErpTargetModule,
  FieldMappingStatus,
  FoxProErpFieldMappingEntry,
} from './foxproDbfImport';
import { FoxProFileScanReport } from './foxproFileScanner';

export interface ErpDestinationFieldSpec {
  module: Exclude<ErpTargetModule, 'Uncertain'>;
  field: string;
  dataType: string;
  description: string;
}

/**
 * Authoritative catalog of existing ERP destination fields from src/types/erp.ts.
 * Used as a read-only reference on the Field Mapping screen during manual review.
 */
export const EXISTING_ERP_FIELD_CATALOG: ErpDestinationFieldSpec[] = [
  // ConsignmentNote (CN/LR)
  { module: 'CN/LR', field: 'consignments.cnNo', dataType: 'string', description: 'CN / LR / Bilty number' },
  { module: 'CN/LR', field: 'consignments.cnDate', dataType: 'string (YYYY-MM-DD)', description: 'Booking date' },
  { module: 'CN/LR', field: 'consignments.financialYear', dataType: 'string', description: 'Financial year label' },
  { module: 'CN/LR', field: 'consignments.division', dataType: 'string', description: 'FTL / LOGISTICS / PTL / COURIER' },
  { module: 'CN/LR', field: 'consignments.consignorName', dataType: 'string', description: 'Consignor party name' },
  { module: 'CN/LR', field: 'consignments.consignorGstin', dataType: 'string', description: 'Consignor GSTIN' },
  { module: 'CN/LR', field: 'consignments.consigneeName', dataType: 'string', description: 'Consignee party name' },
  { module: 'CN/LR', field: 'consignments.consigneeGstin', dataType: 'string', description: 'Consignee GSTIN' },
  { module: 'CN/LR', field: 'consignments.billingPartyName', dataType: 'string', description: 'Billing party name' },
  { module: 'CN/LR', field: 'consignments.truckNo', dataType: 'string', description: 'Vehicle registration number' },
  { module: 'CN/LR', field: 'consignments.fromCity', dataType: 'string', description: 'Origin city / station' },
  { module: 'CN/LR', field: 'consignments.toCity', dataType: 'string', description: 'Destination city / station' },
  { module: 'CN/LR', field: 'consignments.packages', dataType: 'string', description: 'Package count' },
  { module: 'CN/LR', field: 'consignments.particulars', dataType: 'string', description: 'Goods description' },
  { module: 'CN/LR', field: 'consignments.grossWeight', dataType: 'number', description: 'Gross weight (Kg/MT)' },
  { module: 'CN/LR', field: 'consignments.chargedWeight', dataType: 'number', description: 'Charged weight' },
  { module: 'CN/LR', field: 'consignments.totalFreight', dataType: 'number', description: 'Total freight amount' },
  { module: 'CN/LR', field: 'consignments.ewayBillNo', dataType: 'string', description: 'E-Way Bill number' },
  { module: 'CN/LR', field: 'consignments.taxInvNo', dataType: 'string', description: 'Party tax invoice number' },
  { module: 'CN/LR', field: 'consignments.remarks', dataType: 'string', description: 'Booking remarks / memo' },

  // Billing (Invoice / Credit / Debit Note)
  { module: 'Billing', field: 'invoices.invoiceNo', dataType: 'string', description: 'Bill / Tax Invoice number' },
  { module: 'Billing', field: 'invoices.invoiceDate', dataType: 'string (YYYY-MM-DD)', description: 'Bill date' },
  { module: 'Billing', field: 'invoices.docKind', dataType: 'string', description: 'Tax Invoice / Credit Note / Debit Note' },
  { module: 'Billing', field: 'invoices.division', dataType: 'string', description: 'FTL / LOGISTICS / PTL / COURIER' },
  { module: 'Billing', field: 'invoices.partyName', dataType: 'string', description: 'Billed customer party name' },
  { module: 'Billing', field: 'invoices.partyGstin', dataType: 'string', description: 'Billed customer GSTIN' },
  { module: 'Billing', field: 'invoices.freightCharges', dataType: 'number', description: 'Base freight charges' },
  { module: 'Billing', field: 'invoices.gstRate', dataType: 'number', description: 'GST rate (%)' },
  { module: 'Billing', field: 'invoices.cgstAmt', dataType: 'number', description: 'CGST amount' },
  { module: 'Billing', field: 'invoices.sgstAmt', dataType: 'number', description: 'SGST amount' },
  { module: 'Billing', field: 'invoices.igstAmt', dataType: 'number', description: 'IGST amount' },
  { module: 'Billing', field: 'invoices.totalTax', dataType: 'number', description: 'Total GST tax amount' },
  { module: 'Billing', field: 'invoices.tdsRatePct', dataType: 'number', description: 'TDS rate (%)' },
  { module: 'Billing', field: 'invoices.tdsAmount', dataType: 'number', description: 'TDS deducted' },
  { module: 'Billing', field: 'invoices.grandTotal', dataType: 'number', description: 'Gross invoice total' },
  { module: 'Billing', field: 'invoices.paidAmount', dataType: 'number', description: 'Received / settled amount' },

  // Lorry Hire & Challan
  { module: 'Lorry Hire', field: 'lorryHires.cnNo', dataType: 'string', description: 'Linked CN / Challan number' },
  { module: 'Lorry Hire', field: 'lorryHires.cnDate', dataType: 'string (YYYY-MM-DD)', description: 'Hire / Challan date' },
  { module: 'Lorry Hire', field: 'lorryHires.truckNo', dataType: 'string', description: 'Lorry / Truck number' },
  { module: 'Lorry Hire', field: 'lorryHires.ownerName', dataType: 'string', description: 'Lorry owner name' },
  { module: 'Lorry Hire', field: 'lorryHires.brokerName', dataType: 'string', description: 'Broker name' },
  { module: 'Lorry Hire', field: 'lorryHires.driverName', dataType: 'string', description: 'Driver name' },
  { module: 'Lorry Hire', field: 'lorryHires.hireAmount', dataType: 'number', description: 'Total lorry hire' },
  { module: 'Lorry Hire', field: 'lorryHires.advancePaid', dataType: 'number', description: 'Advance paid' },
  { module: 'Lorry Hire', field: 'lorryHires.tdsAmount', dataType: 'number', description: 'TDS on hire' },
  { module: 'Lorry Hire', field: 'lorryHires.balancePayable', dataType: 'number', description: 'Balance payable' },
  { module: 'Lorry Hire', field: 'lorryHires.podReceived', dataType: 'boolean', description: 'POD acknowledgement flag' },
  { module: 'Challan', field: 'consignments.isChallanAttached', dataType: 'boolean', description: 'Challan attached indicator' },

  // Party
  { module: 'Party', field: 'parties.partyCode', dataType: 'string', description: 'Legacy FoxPro party code' },
  { module: 'Party', field: 'parties.name', dataType: 'string', description: 'Party / Account name' },
  { module: 'Party', field: 'parties.partyType', dataType: 'string', description: 'Customer / TruckOwner / Broker / Vendor' },
  { module: 'Party', field: 'parties.gstin', dataType: 'string', description: '15-char GSTIN' },
  { module: 'Party', field: 'parties.pan', dataType: 'string', description: '10-char PAN' },
  { module: 'Party', field: 'parties.address', dataType: 'string', description: 'Registered address' },
  { module: 'Party', field: 'parties.city', dataType: 'string', description: 'City' },
  { module: 'Party', field: 'parties.stateCode', dataType: 'string', description: 'GST state code' },
  { module: 'Party', field: 'parties.phone', dataType: 'string', description: 'Contact phone' },
  { module: 'Party', field: 'parties.openingBalance', dataType: 'number', description: 'Opening balance' },
  { module: 'Party', field: 'parties.balanceType', dataType: "'Dr' | 'Cr'", description: 'Debit or Credit balance type' },

  // Vehicle & Driver
  { module: 'Vehicle', field: 'vehicles.truckNo', dataType: 'string', description: 'Vehicle registration number' },
  { module: 'Vehicle', field: 'vehicles.ownerName', dataType: 'string', description: 'Registered owner name' },
  { module: 'Vehicle', field: 'vehicles.engineNo', dataType: 'string', description: 'Engine number' },
  { module: 'Vehicle', field: 'vehicles.chassisNo', dataType: 'string', description: 'Chassis number' },
  { module: 'Driver', field: 'drivers.name', dataType: 'string', description: 'Driver full name' },
  { module: 'Driver', field: 'drivers.dlNo', dataType: 'string', description: 'Driving licence number' },
  { module: 'Driver', field: 'drivers.dlExpiry', dataType: 'string (YYYY-MM-DD)', description: 'DL expiry date' },
  { module: 'Driver', field: 'drivers.phone', dataType: 'string', description: 'Driver mobile number' },

  // Voucher & Trip
  { module: 'Voucher', field: 'transactions.txCode', dataType: 'string', description: 'Voucher / Transaction number' },
  { module: 'Voucher', field: 'transactions.txDate', dataType: 'string (YYYY-MM-DD)', description: 'Transaction date' },
  { module: 'Voucher', field: 'transactions.txType', dataType: "'Income' | 'Expense'", description: 'Receipt / Payment direction' },
  { module: 'Voucher', field: 'transactions.ledgerAccount', dataType: 'string', description: 'Ledger account name' },
  { module: 'Voucher', field: 'transactions.partyName', dataType: 'string', description: 'Counterparty account name' },
  { module: 'Voucher', field: 'transactions.amount', dataType: 'number', description: 'Voucher amount' },
  { module: 'Voucher', field: 'transactions.paymentMode', dataType: 'string', description: 'Cash / NEFT / RTGS / Cheque / UPI' },
  { module: 'Voucher', field: 'transactions.narration', dataType: 'string', description: 'Voucher narration / memo' },
  { module: 'Trip', field: 'tripExpenses.netProfit', dataType: 'number', description: 'Trip profit/loss' },
];

export interface FieldMappingScreenRow {
  rowKey: string;
  sourceTable: string;
  folderPath: string;
  sourceField: string;
  foxproTypeCode: string;
  foxproDataType: string;
  erpDataType: string;
  length: number;
  decimalCount: number;
  destinationModule: ErpTargetModule;
  destinationField: string;
  mappingStatus: FieldMappingStatus;
  markedForManualReview: boolean;
  userFlaggedForReview: boolean;
  manualReviewReason: string;
  reviewerNote: string;
  nonEmptyRows: number;
  totalRows: number;
  sampleValues: string[];
}

export interface FieldMappingScreenModel {
  generatedAtIso: string;
  dataModified: boolean;
  guessedValuesCount: number;
  recordsImported: number;
  savedToDatabase: boolean;
  totalTables: number;
  totalFields: number;
  matchedCount: number;
  uncertainCount: number;
  unmatchedCount: number;
  manualReviewCount: number;
  rows: FieldMappingScreenRow[];
  distinctTables: string[];
  distinctModules: ErpTargetModule[];
}

export function buildFieldMappingRowKey(sourceTable: string, sourceField: string): string {
  return `${sourceTable}::${sourceField}`;
}

function mapFoxProTypeToErpType(typeCode: string): string {
  switch (String(typeCode || '').toUpperCase()) {
    case 'N':
    case 'F':
    case 'B':
    case 'I':
    case 'Y':
      return 'number';
    case 'D':
    case 'T':
      return 'string (ISO Date)';
    case 'L':
      return 'boolean';
    default:
      return 'string';
  }
}

/**
 * Combines CompleteFieldMappingReport (when parsed) with fallback header-only fields
 * from FoxProFileScanReport (e.g. tables with 0 rows or unrecognized layouts),
 * automatically marking every Uncertain field for manual review without guessing or importing.
 */
export function buildFieldMappingScreenModel(params: {
  fieldMappingReport?: CompleteFieldMappingReport | null;
  fileScanReport?: FoxProFileScanReport | null;
  extraManualFlags?: Record<string, boolean>;
  reviewerNotes?: Record<string, string>;
}): FieldMappingScreenModel {
  const extraFlags = params.extraManualFlags || {};
  const reviewerNotes = params.reviewerNotes || {};
  const rows: FieldMappingScreenRow[] = [];
  const seenKeys = new Set<string>();
  const tableSet = new Set<string>();
  const moduleSet = new Set<ErpTargetModule>();

  const tableManualReviewMap = new Map<string, boolean>();
  for (const ts of params.fieldMappingReport?.tableSummaries || []) {
    tableManualReviewMap.set(ts.sourceTable, ts.needsManualReview);
  }

  // Primary source: audited CompleteFieldMappingReport entries
  const auditedEntries: FoxProErpFieldMappingEntry[] = params.fieldMappingReport?.entries || [];
  for (const entry of auditedEntries) {
    const rowKey = buildFieldMappingRowKey(entry.sourceTable, entry.sourceField);
    if (seenKeys.has(rowKey)) continue;
    seenKeys.add(rowKey);
    tableSet.add(entry.sourceTable);
    moduleSet.add(entry.destinationModule);

    const isTableReview = Boolean(tableManualReviewMap.get(entry.sourceTable));
    const userFlagged = Boolean(extraFlags[rowKey]);
    const isUncertain = entry.mappingStatus === 'Uncertain' || isTableReview;
    const markedForManualReview = isUncertain || userFlagged;

    rows.push({
      rowKey,
      sourceTable: entry.sourceTable,
      folderPath: entry.folderPath || 'ROOT',
      sourceField: entry.sourceField,
      foxproTypeCode: entry.foxproTypeCode,
      foxproDataType: entry.foxproDataType,
      erpDataType: entry.erpDataType,
      length: entry.length,
      decimalCount: entry.decimalCount,
      destinationModule: entry.destinationModule,
      destinationField: entry.destinationField,
      mappingStatus: entry.mappingStatus,
      markedForManualReview,
      userFlaggedForReview: userFlagged,
      manualReviewReason: isUncertain
        ? entry.statusReason || 'Uncertain FoxPro-to-ERP match — manual verification required before import.'
        : userFlagged
        ? 'Flagged for manual review by operator.'
        : entry.statusReason || '',
      reviewerNote: reviewerNotes[rowKey] || '',
      nonEmptyRows: entry.nonEmptyRows,
      totalRows: entry.totalRows,
      sampleValues: entry.sampleValues || [],
    });
  }

  // Fallback for readable DBF tables in fileScanReport that were not in auditedEntries
  for (const tbl of params.fileScanReport?.dbfTables || []) {
    if (!tbl.headerValid || tbl.fields.length === 0) continue;
    const displayMatch = Array.from(tableSet).find(
      (s) => s.toLowerCase() === tbl.relativePath.toLowerCase() || s.toLowerCase() === tbl.fileName.toLowerCase()
    );
    const sourceTableLabel = displayMatch || tbl.relativePath;

    // Only synthesize fallback rows if none of this table's fields were already audited
    const alreadyHasTable = tbl.fields.some((f) =>
      seenKeys.has(buildFieldMappingRowKey(sourceTableLabel, f.name))
    );
    if (alreadyHasTable) continue;

    tableSet.add(sourceTableLabel);
    moduleSet.add('Uncertain');

    for (const f of tbl.fields) {
      const rowKey = buildFieldMappingRowKey(sourceTableLabel, f.name);
      if (seenKeys.has(rowKey)) continue;
      seenKeys.add(rowKey);

      const userFlagged = Boolean(extraFlags[rowKey]);
      rows.push({
        rowKey,
        sourceTable: sourceTableLabel,
        folderPath: tbl.folder || 'ROOT',
        sourceField: f.name,
        foxproTypeCode: f.typeCode,
        foxproDataType: `${f.typeCode} (${f.length}${f.decimalCount ? `.${f.decimalCount}` : ''}) · ${f.typeLabel}`,
        erpDataType: mapFoxProTypeToErpType(f.typeCode),
        length: f.length,
        decimalCount: f.decimalCount,
        destinationModule: 'Uncertain',
        destinationField: 'UNMAPPED (Manual Selection Needed)',
        mappingStatus: 'Uncertain',
        markedForManualReview: true,
        userFlaggedForReview: userFlagged,
        manualReviewReason:
          'Table structure detected by header scanner without automatic ERP module assignment — marked for manual review (never guessed).',
        reviewerNote: reviewerNotes[rowKey] || '',
        nonEmptyRows: 0,
        totalRows: tbl.activeRows,
        sampleValues: [],
      });
    }
  }

  const matchedCount = rows.filter((r) => r.mappingStatus === 'Matched').length;
  const uncertainCount = rows.filter((r) => r.mappingStatus === 'Uncertain').length;
  const unmatchedCount = rows.filter((r) => r.mappingStatus === 'Unmatched').length;
  const manualReviewCount = rows.filter((r) => r.markedForManualReview).length;

  return {
    generatedAtIso: new Date().toISOString(),
    dataModified: false,
    guessedValuesCount: 0,
    recordsImported: 0,
    savedToDatabase: false,
    totalTables: tableSet.size,
    totalFields: rows.length,
    matchedCount,
    uncertainCount,
    unmatchedCount,
    manualReviewCount,
    rows,
    distinctTables: Array.from(tableSet).sort((a, b) => a.localeCompare(b)),
    distinctModules: Array.from(moduleSet),
  };
}

export function buildFieldMappingScreenCsv(model: FieldMappingScreenModel): string {
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const header = [
    'SourceTable',
    'Folder',
    'SourceField',
    'FoxProDataType',
    'ErpDataType',
    'DestinationModule',
    'DestinationField',
    'MappingStatus',
    'MarkedForManualReview',
    'StatusOrReviewReason',
    'ReviewerNote',
    'PopulatedRows',
    'TotalActiveRows',
    'SampleValues',
  ];
  const lines = [header.join(',')];
  for (const r of model.rows) {
    lines.push(
      [
        r.sourceTable,
        r.folderPath,
        r.sourceField,
        r.foxproDataType,
        r.erpDataType,
        r.destinationModule,
        r.destinationField,
        r.mappingStatus,
        r.markedForManualReview ? 'YES_MANUAL_REVIEW' : 'NO',
        r.manualReviewReason,
        r.reviewerNote,
        r.nonEmptyRows,
        r.totalRows,
        r.sampleValues.join(' | '),
      ]
        .map(esc)
        .join(',')
    );
  }
  return lines.join('\r\n');
}

export function buildFieldMappingScreenText(model: FieldMappingScreenModel): string {
  const lines: string[] = [];
  lines.push('====================================================================');
  lines.push('FOXPRO -> ERP FIELD MAPPING SCREEN REPORT (STEP 26 — READ-ONLY)');
  lines.push('====================================================================');
  lines.push(`Generated At        : ${model.generatedAtIso}`);
  lines.push(`Data Modified       : ${model.dataModified ? 'YES' : 'NO'}`);
  lines.push(`Guessed Values      : ${model.guessedValuesCount}`);
  lines.push(`Records Imported    : ${model.recordsImported}`);
  lines.push(`Saved To Database   : ${model.savedToDatabase ? 'YES' : 'NO'}`);
  lines.push(`Tables Covered      : ${model.totalTables}`);
  lines.push(
    `Fields Analyzed     : ${model.totalFields} (Matched=${model.matchedCount}, Uncertain=${model.uncertainCount}, Unmatched=${model.unmatchedCount})`
  );
  lines.push(`Marked Manual Review: ${model.manualReviewCount}`);
  lines.push('');

  const reviewRows = model.rows.filter((r) => r.markedForManualReview);
  lines.push(`--- FIELDS MARKED FOR MANUAL REVIEW (${reviewRows.length}) ---`);
  if (reviewRows.length === 0) {
    lines.push('• None');
  } else {
    for (const r of reviewRows) {
      lines.push(
        `• [${r.mappingStatus}] ${r.sourceTable}.${r.sourceField} (${r.foxproDataType} -> ${r.erpDataType}) => ${r.destinationModule} : ${r.destinationField} | Reason: ${r.manualReviewReason}${r.reviewerNote ? ` | Reviewer Note: ${r.reviewerNote}` : ''}`
      );
    }
  }
  lines.push('');
  lines.push(`--- COMPLETE FIELD MAPPING MATRIX (${model.rows.length}) ---`);
  for (const r of model.rows) {
    lines.push(
      `• ${r.sourceTable}.${r.sourceField} | Type=${r.foxproDataType} -> ${r.erpDataType} | Dest=${r.destinationField} | Status=${r.mappingStatus} | ManualReview=${r.markedForManualReview ? 'YES' : 'NO'}`
    );
  }
  return lines.join('\n');
}
