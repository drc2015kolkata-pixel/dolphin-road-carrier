import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { createWorker } from 'tesseract.js';
import * as XLSX from 'xlsx';
import {
  CompanySettings,
  ConsignmentNote,
  Driver,
  Invoice,
  LorryHire,
  Party,
  StaffCommissionEntry,
  TransactionRecord,
  BankReceiptRecord,
  Vehicle,
} from '../types/erp';
import {
  formatDateDDMMYYYY,
  formatINR,
  getDynamicFinancialYear,
  makeSafeDocId,
  resolveSaveFinancialYear,
  todayISO,
} from './formatters';
import { sheetToObjectsSmartHeader } from './excelImport';
import { isBlockedDangerousFileName } from './gstinValidator';
import {
  buildAutomaticNarration,
  extractPaymentMetadata,
  formatReferenceChain,
} from './paymentNarration';
import {
  GeneratedPdfResult,
  generateFoxproStatementPDF,
  generateTallyRoleLedgerPDF,
} from './pdfEngine';
import { computeTallyRoleLedger } from './tallyLedgerEngine';

export type PdfOrientation = 'p' | 'l';

if (typeof window !== 'undefined' && typeof pdfWorkerUrl === 'string' && pdfWorkerUrl) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
}

export type BankDuplicateStatus =
  | 'UNIQUE'
  | 'DUPLICATE_ERP_TX'
  | 'DUPLICATE_ERP_BR'
  | 'DUPLICATE_MANUAL_SHEET'
  | 'DUPLICATE_IN_BATCH';

export interface ParsedBankStatementRow {
  id: string;
  rowNo: number;
  date: string;
  narration: string;
  partyHint: string;
  matchedPartyName: string;
  referenceNo: string;
  utrNo: string;
  upiRefId: string;
  chequeNo: string;
  paymentMode: string;
  debitAmount: number;
  creditAmount: number;
  balanceAmount?: number;
  sourceKind: 'PDF_TEXT' | 'PDF_OCR' | 'EXCEL' | 'CSV' | 'PASTE' | 'SMS' | 'MANUAL_SHEET';
  sourceFileName: string;
  duplicateStatus: BankDuplicateStatus;
  duplicateReason: string;
  matchedExistingCode: string;
  includeForVoucher: boolean;
  tdsAmount: number;
  autoTdsDetected: boolean;
}

export interface ManualEnteredPaymentRow {
  id: string;
  date: string;
  partyName: string;
  amount: number;
  referenceNo: string;
  narration: string;
  sourceLabel: string;
}

export interface FifoBillAllocationItem {
  invoiceId: string;
  invoiceNo: string;
  invoiceDate: string;
  financialYear: string;
  partyName: string;
  grandTotal: number;
  prevPaid: number;
  prevTds: number;
  allocatedCash: number;
  allocatedTds: number;
  newPaid: number;
  newTds: number;
  remainingBalance: number;
  statusBefore: Invoice['status'];
  statusAfter: Invoice['status'];
}

export interface PreparedAutoVoucherItem {
  sourceRowId: string;
  txCode: string;
  txDate: string;
  financialYear: string;
  partyName: string;
  bankAccountName: string;
  creditAmount: number;
  tdsAmount: number;
  paymentMode: string;
  referenceNo: string;
  utrNo: string;
  upiRefId: string;
  chequeNo: string;
  narration: string;
  linkedInvoiceNos: string[];
  allocations: FifoBillAllocationItem[];
  unadjustedAdvance: number;
  transactionRecord: TransactionRecord;
}

export interface CrossYearBillStatusRow {
  invoiceId: string;
  invoiceNo: string;
  invoiceDate: string;
  financialYear: string;
  partyName: string;
  docKind: string;
  grandTotal: number;
  priorPaid: number;
  priorTds: number;
  newlyAdjustedCash: number;
  newlyAdjustedTds: number;
  finalPaid: number;
  finalTds: number;
  pendingBalance: number;
  status: Invoice['status'];
  settledByVouchers: string[];
}

export interface AutoReconcilePlan {
  vouchers: PreparedAutoVoucherItem[];
  invoicePatches: Array<{
    invoice: Invoice;
    before: { paidAmount: number; tdsAmount: number; status: Invoice['status']; fullPaymentMode?: string };
    after: { paidAmount: number; tdsAmount: number; status: Invoice['status']; fullPaymentMode?: string };
  }>;
  crossYearBills: CrossYearBillStatusRow[];
  totalNewCredit: number;
  totalNewTds: number;
  billsFullyPaidCount: number;
  billsPartialCount: number;
  billsUnpaidCount: number;
}

const MONTH_ABBR: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  sept: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

function round2(n: number): number {
  return Math.round((Number(n || 0) + Number.EPSILON) * 100) / 100;
}

export function normalizeBankDate(raw: unknown): string {
  if (typeof raw === 'number' && raw > 25000 && raw < 80000) {
    // Excel serial date
    const utcDays = Math.floor(raw - 25569);
    const d = new Date(utcDays * 86400 * 1000);
    if (Number.isFinite(d.getTime())) return d.toISOString().slice(0, 10);
  }
  const s = String(raw || '').trim();
  if (!s) return todayISO();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;

  const ddmmyyyy = s.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})$/);
  if (ddmmyyyy) {
    const d = ddmmyyyy[1].padStart(2, '0');
    const m = ddmmyyyy[2].padStart(2, '0');
    const y = ddmmyyyy[3].length === 2 ? `20${ddmmyyyy[3]}` : ddmmyyyy[3];
    if (Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31) {
      return `${y}-${m}-${d}`;
    }
  }

  const ddMonYyyy = s.match(/^(\d{1,2})[\s\-\/\.]([a-zA-Z]{3,4})[\s\-\/\.](\d{2,4})$/i);
  if (ddMonYyyy) {
    const d = ddMonYyyy[1].padStart(2, '0');
    const m = MONTH_ABBR[ddMonYyyy[2].toLowerCase()];
    const y = ddMonYyyy[3].length === 2 ? `20${ddMonYyyy[3]}` : ddMonYyyy[3];
    if (m) return `${y}-${m}-${d}`;
  }

  const dt = new Date(s);
  if (Number.isFinite(dt.getTime())) {
    return dt.toISOString().slice(0, 10);
  }
  return todayISO();
}

export function parseBankAmount(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? Math.abs(round2(raw)) : 0;
  let s = String(raw || '').trim();
  if (!s || s === '-' || s === '--' || s === 'NA' || s === 'N/A') return 0;
  s = s.replace(/INR|RS\.?|₹|CR|DR/gi, '').replace(/,/g, '').trim();
  if (/^\([\d.]+\)$/.test(s)) {
    s = s.replace(/[()]/g, '');
  }
  const m = s.match(/-?\d+(?:\.\d{1,2})?/);
  if (!m) return 0;
  const num = Number(m[0]);
  return Number.isFinite(num) ? Math.abs(round2(num)) : 0;
}

function normPartyText(s: string): string {
  return String(s || '')
    .toUpperCase()
    .replace(/\b(PVT|PRIVATE|LTD|LIMITED|LLP|CO|COMPANY|M\/S|MS|ENTERPRISES|ENTERPRISE|TRADING|TRADERS|INDUSTRIES|CORP)\b/g, ' ')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function normRefToken(s: string): string {
  return String(s || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .trim();
}

export function guessPartyFromNarration(params: {
  rawPartyHint?: string;
  narration: string;
  referenceNo?: string;
  parties: Party[];
  allInvoices: Invoice[];
}): string {
  const hint = String(params.rawPartyHint || '').trim();
  const combined = `${hint} ${params.narration || ''} ${params.referenceNo || ''}`.toUpperCase();
  const combinedNorm = normPartyText(combined);

  // Build unique party catalog from Parties + Invoices
  const catalog = new Map<string, string>();
  params.parties.forEach((p) => {
    const name = String(p.name || '').trim();
    if (name) catalog.set(name.toUpperCase(), name);
  });
  params.allInvoices.forEach((inv) => {
    const name = String(inv.partyName || '').trim();
    if (name && !catalog.has(name.toUpperCase())) catalog.set(name.toUpperCase(), name);
  });

  // 1) Invoice number directly mentioned in narration
  for (const inv of params.allInvoices) {
    const invNo = String(inv.invoiceNo || '').trim().toUpperCase();
    if (invNo.length >= 3 && combined.includes(invNo)) {
      return inv.partyName;
    }
  }

  // 2) Full normalized party name substring match
  const sortedParties = Array.from(catalog.values()).sort((a, b) => b.length - a.length);
  for (const name of sortedParties) {
    const nNorm = normPartyText(name);
    if (nNorm.length >= 4 && combinedNorm.includes(nNorm)) {
      return name;
    }
  }

  // 3) Token-score fuzzy match
  let bestParty = '';
  let bestScore = 0;
  const hayTokens = new Set(combinedNorm.split(' ').filter((w) => w.length >= 3));
  for (const name of sortedParties) {
    const pTokens = normPartyText(name)
      .split(' ')
      .filter((w) => w.length >= 3);
    if (pTokens.length === 0) continue;
    let hits = 0;
    for (const tok of pTokens) {
      if (hayTokens.has(tok) || combinedNorm.includes(tok)) hits += 1;
    }
    const ratio = hits / pTokens.length;
    if ((hits >= 2 || (pTokens.length === 1 && hits === 1 && pTokens[0].length >= 5)) && ratio > bestScore) {
      bestScore = ratio;
      bestParty = name;
    }
  }
  if (bestParty) return bestParty;

  if (hint && hint.length >= 2) return hint;

  // 4) Extract counterparty segment from Indian bank narration patterns
  // e.g. NEFT/PUNBR.../SHREE BALAJI ENTERPRISES/HDFC or BY TRANSFER-RTGS UTR...-PARTY NAME-REF or UPI/12345/PARTY NAME/BANK
  const slashParts = String(params.narration || '')
    .split(/[\/\|\-]/)
    .map((x) => x.trim())
    .filter(
      (x) =>
        x.length >= 3 &&
        !/^(NEFT|RTGS|IMPS|UPI|INB|CLG|CHQ|TRF|BY|TO|CR|DR|TRANSFER|PAYMENT|RECEIPT|BANK|HDFC|ICICI|SBIN|PUNB|UTIB|KKBK|BARB|CNRB|UBIN)$/i.test(x) &&
        !/^\d+$/.test(x) &&
        !/^[A-Z]{4,5}R?\d{6,}$/.test(x)
    );
  if (slashParts.length > 0) {
    return slashParts[0].slice(0, 80);
  }
  return String(params.narration || 'Unknown Party').trim().slice(0, 60) || 'Unknown Party';
}

function buildParsedRowFromFields(params: {
  idx: number;
  date: string;
  narration: string;
  rawPartyHint?: string;
  rawRefCol?: string;
  rawModeCol?: string;
  explicitUpi?: string;
  explicitUtr?: string;
  explicitCheque?: string;
  debitAmount: number;
  creditAmount: number;
  balanceAmount?: number;
  sourceKind: ParsedBankStatementRow['sourceKind'];
  sourceFileName: string;
  parties: Party[];
  allInvoices: Invoice[];
}): ParsedBankStatementRow {
  const meta = extractPaymentMetadata({
    description: params.narration,
    referenceNo: params.rawRefCol || '',
    rawMode: params.rawModeCol || '',
  });
  const upiRefId = params.explicitUpi || meta.upiRefId;
  const utrNo = params.explicitUtr || meta.utrNo;
  const chequeNo = params.explicitCheque || meta.chequeNo;
  const referenceNo = upiRefId || utrNo || chequeNo || meta.primaryReferenceNo || params.rawRefCol || '';
  const matchedPartyName = guessPartyFromNarration({
    rawPartyHint: params.rawPartyHint,
    narration: params.narration,
    referenceNo,
    parties: params.parties,
    allInvoices: params.allInvoices,
  });

  return {
    id: makeSafeDocId('avrow'),
    rowNo: params.idx + 1,
    date: params.date,
    narration: params.narration.trim() || 'Bank Transaction',
    partyHint: params.rawPartyHint || '',
    matchedPartyName,
    referenceNo,
    utrNo,
    upiRefId,
    chequeNo,
    paymentMode: meta.paymentMode || params.rawModeCol || 'NEFT',
    debitAmount: round2(params.debitAmount),
    creditAmount: round2(params.creditAmount),
    balanceAmount: params.balanceAmount !== undefined ? round2(params.balanceAmount) : undefined,
    sourceKind: params.sourceKind,
    sourceFileName: params.sourceFileName,
    duplicateStatus: 'UNIQUE',
    duplicateReason: '',
    matchedExistingCode: '',
    includeForVoucher: params.creditAmount > 0,
    tdsAmount: 0,
    autoTdsDetected: false,
  };
}

/**
 * Parses generic object rows (from Excel/CSV) into ParsedBankStatementRow[], preserving both Credits and Debits
 * for complete duplicate cross-checking while defaulting includeForVoucher to Credit entries.
 */
export function mapObjectRowsToBankRows(params: {
  rows: Array<Record<string, unknown>>;
  sourceKind: ParsedBankStatementRow['sourceKind'];
  sourceFileName: string;
  parties: Party[];
  allInvoices: Invoice[];
}): ParsedBankStatementRow[] {
  const out: ParsedBankStatementRow[] = [];
  params.rows.forEach((row, idx) => {
    const entries = Object.entries(row).map(([k, v]) => [k.toLowerCase().trim(), v] as const);
    const findVal = (patterns: RegExp[]): unknown => {
      for (const p of patterns) {
        const hit = entries.find(([k]) => p.test(k));
        if (hit && hit[1] !== undefined && hit[1] !== null && String(hit[1]).trim() !== '') {
          return hit[1];
        }
      }
      return undefined;
    };

    const rawDate = findVal([/txn\s*date/, /tran\s*date/, /value\s*date/, /^date$/, /receipt\s*date/, /posting/]);
    const narration = String(
      findVal([/narration/, /particulars/, /description/, /remarks/, /details/, /transaction/]) || ''
    ).trim();
    const rawPartyHint = String(
      findVal([/party/, /payer/, /customer/, /beneficiary/, /client/, /account\s*name/]) || ''
    ).trim();

    let debitAmt = parseBankAmount(
      findVal([/debit/, /withdrawal/, /dr\s*amt/, /\bdr\b/, /paid\s*out/])
    );
    let creditAmt = parseBankAmount(
      findVal([/credit/, /deposit/, /cr\s*amt/, /\bcr\b/, /receipt/, /received/])
    );
    const drCrFlag = String(findVal([/dr\s*\/\s*cr/, /cr\s*\/\s*dr/, /^type$/, /txn\s*type/]) || '')
      .trim()
      .toUpperCase();
    const genericAmt = parseBankAmount(findVal([/^amount$/, /txn\s*amt/, /\bamt\b/]));

    if (creditAmt === 0 && debitAmt === 0 && genericAmt > 0) {
      if (/^(DR|DEBIT|D|WITHDRAWAL)$/.test(drCrFlag)) {
        debitAmt = genericAmt;
      } else {
        creditAmt = genericAmt;
      }
    }

    if (creditAmt <= 0 && debitAmt <= 0) return;
    if (/opening balance|closing balance|brought forward|carried forward|total/i.test(narration) && !rawDate) {
      return;
    }

    const balanceVal = findVal([/balance/, /closing\s*bal/]);
    const balanceAmt = balanceVal !== undefined ? parseBankAmount(balanceVal) : undefined;
    const rawRef = String(
      findVal([/chq\.?\/?ref/, /ref\s*no/, /utr/, /upi/, /cheque/, /instrument/, /voucher/]) || ''
    ).trim();
    const rawMode = String(findVal([/mode/, /channel/, /method/]) || '').trim();
    const explicitUpi = String(findVal([/upi\s*ref/, /upi\s*id/]) || '').trim();
    const explicitUtr = String(findVal([/\butr\b/]) || '').trim();
    const explicitChq = String(findVal([/\bchq\b/, /cheque/]) || '').trim();

    out.push(
      buildParsedRowFromFields({
        idx,
        date: normalizeBankDate(rawDate),
        narration: narration || rawPartyHint || 'Bank Entry',
        rawPartyHint,
        rawRefCol: rawRef,
        rawModeCol: rawMode,
        explicitUpi,
        explicitUtr,
        explicitCheque: explicitChq,
        debitAmount: debitAmt,
        creditAmount: creditAmt,
        balanceAmount: balanceAmt,
        sourceKind: params.sourceKind,
        sourceFileName: params.sourceFileName,
        parties: params.parties,
        allInvoices: params.allInvoices,
      })
    );
  });
  return out;
}

const DATE_LINE_START_RE =
  /^(\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{2,4}|\d{1,2}[\s\-][A-Za-z]{3,4}[\s\-]\d{2,4}|\d{4}-\d{2}-\d{2})\b/;

const MONEY_TOKEN_RE = /(?:₹|INR|RS\.?)?\s*\d{1,3}(?:,\d{2,3})*\.\d{2}(?:\s*(?:CR|DR))?/gi;

/**
 * Parses raw multi-line bank statement text (from PDF.js lines, Tesseract OCR, or Copy-Paste)
 * handling both delimited tables (TSV/CSV/|) AND wrapped Indian bank PDF lines + SMS alerts.
 */
export function parseBankStatementText(params: {
  text: string;
  sourceKind: ParsedBankStatementRow['sourceKind'];
  sourceFileName: string;
  parties: Party[];
  allInvoices: Invoice[];
}): ParsedBankStatementRow[] {
  const rawText = String(params.text || '').trim();
  if (!rawText) return [];

  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // Strategy 1: If lines are predominantly TSV / pipe-delimited / CSV with a recognizable header row
  const tabCount = lines.filter((l) => l.includes('\t')).length;
  const pipeCount = lines.filter((l) => l.includes('|')).length;
  const commaCount = lines.filter((l) => l.split(',').length >= 4).length;

  if (tabCount >= 2 || pipeCount >= 2 || (commaCount >= 2 && /date/i.test(lines[0]))) {
    const sep = tabCount >= pipeCount && tabCount >= commaCount ? '\t' : pipeCount >= commaCount ? '|' : ',';
    const splitRow = (line: string) => {
      if (sep === ',') {
        const res: string[] = [];
        let cur = '';
        let inQ = false;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (ch === '"') {
            inQ = !inQ;
          } else if (ch === ',' && !inQ) {
            res.push(cur.trim());
            cur = '';
          } else {
            cur += ch;
          }
        }
        res.push(cur.trim());
        return res;
      }
      return line.split(sep).map((c) => c.trim());
    };

    const grid = lines.map(splitRow).filter((r) => r.some(Boolean));
    const headerIdx = grid.findIndex((row) => {
      const joined = row.join(' ').toLowerCase();
      return /date/.test(joined) && (/credit|deposit|amount|narration|particular|debit|withdrawal/.test(joined));
    });
    if (headerIdx >= 0 && grid.length > headerIdx + 1) {
      const headers = grid[headerIdx].map((h, i) => h || `Col_${i}`);
      const objs = grid.slice(headerIdx + 1).map((row) => {
        const obj: Record<string, unknown> = {};
        headers.forEach((h, i) => {
          obj[h] = row[i] ?? '';
        });
        return obj;
      });
      const mapped = mapObjectRowsToBankRows({
        rows: objs,
        sourceKind: params.sourceKind,
        sourceFileName: params.sourceFileName,
        parties: params.parties,
        allInvoices: params.allInvoices,
      });
      if (mapped.length > 0) return mapped;
    }
  }

  // Strategy 2: Stateful Date-Anchored Line Assembler (standard Indian Bank PDF & pasted statement lines)
  const blocks: string[] = [];
  let currentBlock = '';
  for (const line of lines) {
    if (
      /^(opening balance|closing balance|statement of account|account summary|page \d+ of \d+|branch|ifsc|micr|txn date\s+value)/i.test(
        line
      )
    ) {
      continue;
    }
    if (DATE_LINE_START_RE.test(line)) {
      if (currentBlock) blocks.push(currentBlock);
      currentBlock = line;
    } else if (currentBlock) {
      currentBlock = `${currentBlock} ${line}`;
    } else {
      // Check standalone SMS/Email alert lines
      blocks.push(line);
    }
  }
  if (currentBlock) blocks.push(currentBlock);

  const parsed: ParsedBankStatementRow[] = [];

  blocks.forEach((block, idx) => {
    const dateMatch = block.match(DATE_LINE_START_RE);
    const hasSmsCreditWords = /(credited|received|deposited|neft|rtgs|imps|upi|utr|rrn)/i.test(block);

    if (dateMatch) {
      const dateStr = normalizeBankDate(dateMatch[1]);
      let body = block.slice(dateMatch[0].length).trim();

      // Strip secondary Value Date if immediately follows Txn Date
      const valDateMatch = body.match(DATE_LINE_START_RE);
      if (valDateMatch) {
        body = body.slice(valDateMatch[0].length).trim();
      }

      // Check tab columns inside PDF row if preserved
      const tabParts = body.split('\t').map((s) => s.trim()).filter(Boolean);
      const moneyHits = Array.from(body.matchAll(MONEY_TOKEN_RE)).map((m) => ({
        raw: m[0],
        val: parseBankAmount(m[0]),
        hasCr: /\bCR\b/i.test(m[0]),
        hasDr: /\bDR\b/i.test(m[0]),
        index: m.index ?? 0,
      }));

      if (moneyHits.length === 0) return;

      let creditAmt = 0;
      let debitAmt = 0;
      let balanceAmt: number | undefined;

      if (tabParts.length >= 3) {
        // Use rightmost numeric columns: typically [Narration, Ref?, Debit, Credit, Balance] or [Narration, Debit, Credit, Balance]
        const numericTail = moneyHits.filter((m) => m.val >= 0);
        if (numericTail.length >= 3) {
          balanceAmt = numericTail[numericTail.length - 1].val;
          const prev2 = numericTail[numericTail.length - 3];
          const prev1 = numericTail[numericTail.length - 2];
          // Check if prev2 & prev1 look like Debit and Credit columns with one 0.00
          if (prev2.val === 0 && prev1.val > 0) {
            creditAmt = prev1.val;
          } else if (prev1.val === 0 && prev2.val > 0) {
            debitAmt = prev2.val;
          } else if (prev1.hasCr) {
            creditAmt = prev1.val;
          } else if (prev1.hasDr) {
            debitAmt = prev1.val;
          } else {
            creditAmt = prev1.val > 0 ? prev1.val : prev2.val;
          }
        } else if (numericTail.length === 2) {
          balanceAmt = numericTail[1].val;
          const amtHit = numericTail[0];
          const lower = body.toLowerCase();
          if (amtHit.hasDr || (/\b(dr|debit|withdrawal|paid to|to self|charges|atm)\b/.test(lower) && !/\b(cr|credit|by transfer|neft|rtgs|imps|upi)\b/.test(lower))) {
            debitAmt = amtHit.val;
          } else {
            creditAmt = amtHit.val;
          }
        } else {
          creditAmt = numericTail[0].val;
        }
      } else if (moneyHits.length >= 3) {
        balanceAmt = moneyHits[moneyHits.length - 1].val;
        const c1 = moneyHits[moneyHits.length - 3];
        const c2 = moneyHits[moneyHits.length - 2];
        if (c1.val === 0 && c2.val > 0) {
          creditAmt = c2.val;
        } else if (c2.val === 0 && c1.val > 0) {
          debitAmt = c1.val;
        } else if (c2.hasCr || /\bBY\b|\bCR\b/i.test(body)) {
          creditAmt = c2.val;
        } else {
          debitAmt = c1.val;
          creditAmt = c2.val;
        }
      } else if (moneyHits.length === 2) {
        balanceAmt = moneyHits[1].val;
        const txn = moneyHits[0];
        const lower = body.toLowerCase();
        if (txn.hasDr || (/\b(withdrawal|debit|to\s+transfer|atm|charges|gst|emi)\b/.test(lower) && !/\b(credited|by\s+transfer|\bcr\b)\b/.test(lower))) {
          debitAmt = txn.val;
        } else {
          creditAmt = txn.val;
        }
      } else {
        const txn = moneyHits[0];
        if (txn.hasDr) debitAmt = txn.val;
        else creditAmt = txn.val;
      }

      if (creditAmt <= 0 && debitAmt <= 0) return;

      const firstMoneyIdx = moneyHits[0]?.index ?? body.length;
      const cleanNarration = body
        .slice(0, firstMoneyIdx)
        .replace(/\t+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim() || body.replace(MONEY_TOKEN_RE, '').trim();

      parsed.push(
        buildParsedRowFromFields({
          idx,
          date: dateStr,
          narration: cleanNarration,
          debitAmount: debitAmt,
          creditAmount: creditAmt,
          balanceAmount: balanceAmt,
          sourceKind: params.sourceKind,
          sourceFileName: params.sourceFileName,
          parties: params.parties,
          allInvoices: params.allInvoices,
        })
      );
    } else if (hasSmsCreditWords) {
      // Single-line SMS or Email credit alert
      const amtMatch = block.match(/(?:INR|Rs\.?|₹)\s*([\d,]+(?:\.\d{1,2})?)/i);
      const amt = amtMatch ? parseBankAmount(amtMatch[1]) : 0;
      if (amt <= 0) return;
      const isDebit = /\b(debited|withdrawn|spent|paid\s+to)\b/i.test(block) && !/\bcredited\b/i.test(block);
      const dMatch = block.match(/(\d{1,2}[\/\-\.]\d{1,2}[\/\-\.]\d{2,4}|\d{1,2}[\s\-][A-Za-z]{3}[\s\-]\d{2,4})/);
      const fromMatch = block.match(/\b(?:from|by)\s+([A-Za-z0-9&.,\-\s]{3,50}?)(?=\s+(?:against|via|ref|utr|on|dated|inv|bill|\.)|$)/i);

      parsed.push(
        buildParsedRowFromFields({
          idx,
          date: dMatch ? normalizeBankDate(dMatch[1]) : todayISO(),
          narration: block,
          rawPartyHint: fromMatch ? fromMatch[1].trim() : '',
          debitAmount: isDebit ? amt : 0,
          creditAmount: isDebit ? 0 : amt,
          sourceKind: 'SMS',
          sourceFileName: params.sourceFileName,
          parties: params.parties,
          allInvoices: params.allInvoices,
        })
      );
    }
  });

  return parsed;
}

/**
 * Extracts text lines per page from PDF.js using Y-clustering + X-gap tabs,
 * automatically falling back to Tesseract OCR on rendered canvas pages if PDF has embedded scans.
 */
export async function parseBankPdfFile(params: {
  file: File;
  parties: Party[];
  allInvoices: Invoice[];
  onProgress?: (msg: string) => void;
}): Promise<{ rows: ParsedBankStatementRow[]; ocrPages: number; totalPages: number }> {
  const arrayBuffer = await params.file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) });
  const pdfDoc = await loadingTask.promise;
  const totalPages = pdfDoc.numPages;

  let ocrPages = 0;
  let worker: Awaited<ReturnType<typeof createWorker>> | null = null;
  const allPageTexts: string[] = [];

  try {
    for (let pageNo = 1; pageNo <= totalPages; pageNo++) {
      params.onProgress?.(`Reading PDF page ${pageNo} of ${totalPages}...`);
      const page = await pdfDoc.getPage(pageNo);
      const textContent = await page.getTextContent();

      interface PositionedToken {
        str: string;
        x: number;
        y: number;
        w: number;
      }
      const tokens: PositionedToken[] = [];
      for (const item of textContent.items) {
        if ('str' in item && item.str.trim()) {
          const tr = item.transform;
          tokens.push({
            str: item.str,
            x: Number(tr[4] || 0),
            y: Number(tr[5] || 0),
            w: Number(item.width || 0),
          });
        }
      }

      if (tokens.length >= 10) {
        // Group by Y coordinate (top-to-bottom descending in PDF coords)
        tokens.sort((a, b) => b.y - a.y || a.x - b.x);
        const rows: PositionedToken[][] = [];
        for (const tok of tokens) {
          const lastRow = rows[rows.length - 1];
          if (lastRow && Math.abs(lastRow[0].y - tok.y) <= 3.5) {
            lastRow.push(tok);
          } else {
            rows.push([tok]);
          }
        }
        const pageLines = rows.map((row) => {
          row.sort((a, b) => a.x - b.x);
          let line = '';
          let prevEnd = 0;
          row.forEach((tok, i) => {
            if (i > 0) {
              const gap = tok.x - prevEnd;
              line += gap > 14 ? '\t' : ' ';
            }
            line += tok.str;
            prevEnd = tok.x + Math.max(tok.w, tok.str.length * 4);
          });
          return line.trim();
        });
        allPageTexts.push(pageLines.join('\n'));
      } else {
        // Scanned PDF page -> render to Canvas & OCR with Tesseract
        ocrPages += 1;
        params.onProgress?.(`Running OCR on scanned PDF page ${pageNo}/${totalPages}...`);
        const viewport = page.getViewport({ scale: 2.0 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          await page.render({ canvasContext: ctx, viewport, canvas }).promise;
          if (!worker) {
            worker = await createWorker('eng');
          }
          const ocrResult = await worker.recognize(canvas);
          allPageTexts.push(ocrResult.data?.text || '');
        }
      }
    }
  } finally {
    if (worker) {
      await worker.terminate();
    }
  }

  const combinedText = allPageTexts.join('\n');
  const rows = parseBankStatementText({
    text: combinedText,
    sourceKind: ocrPages > 0 && ocrPages === totalPages ? 'PDF_OCR' : 'PDF_TEXT',
    sourceFileName: params.file.name,
    parties: params.parties,
    allInvoices: params.allInvoices,
  });

  return { rows, ocrPages, totalPages };
}

/**
 * Parses Excel (.xlsx / .xls) or CSV (.csv) bank statement files.
 */
export async function parseBankExcelOrCsvFile(params: {
  file: File;
  parties: Party[];
  allInvoices: Invoice[];
}): Promise<ParsedBankStatementRow[]> {
  const buf = await params.file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array' });
  const collected: ParsedBankStatementRow[] = [];
  const ext = params.file.name.split('.').pop()?.toLowerCase() || '';
  const sourceKind: ParsedBankStatementRow['sourceKind'] = ext === 'csv' ? 'CSV' : 'EXCEL';

  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    if (!ws) continue;
    const objects = sheetToObjectsSmartHeader(ws);
    if (objects.length > 0) {
      collected.push(
        ...mapObjectRowsToBankRows({
          rows: objects,
          sourceKind,
          sourceFileName: `${params.file.name}${wb.SheetNames.length > 1 ? ` [${sheetName}]` : ''}`,
          parties: params.parties,
          allInvoices: params.allInvoices,
        })
      );
    }
  }
  return collected;
}

/**
 * Universal single entry point accepting ANY statement format: PDF, Excel (.xlsx/.xls), CSV, or TXT.
 */
export async function parseUniversalBankStatementFile(params: {
  file: File;
  parties: Party[];
  allInvoices: Invoice[];
  onProgress?: (msg: string) => void;
}): Promise<{ rows: ParsedBankStatementRow[]; note: string }> {
  const name = String(params.file.name || '').trim();
  const ext = name.includes('.') ? name.split('.').pop()?.toLowerCase() || '' : '';
  if (!ext || isBlockedDangerousFileName(name) || !['pdf', 'xlsx', 'xls', 'csv', 'txt'].includes(ext)) {
    throw new Error(
      `Unsupported or unsafe file "${name}". Allowed Bank Statement formats: .pdf, .xlsx, .xls, .csv, .txt`
    );
  }
  if (params.file.size > 50 * 1024 * 1024) {
    throw new Error(`File "${name}" exceeds 50 MB limit.`);
  }

  if (ext === 'pdf') {
    const res = await parseBankPdfFile(params);
    return {
      rows: res.rows,
      note:
        res.ocrPages > 0
          ? `PDF parsed (${res.totalPages} page(s), OCR on ${res.ocrPages} scanned page(s)): ${res.rows.length} rows detected.`
          : `PDF text/table parsed (${res.totalPages} page(s)): ${res.rows.length} rows detected.`,
    };
  }
  if (ext === 'txt') {
    const text = await params.file.text();
    const rows = parseBankStatementText({
      text,
      sourceKind: 'PASTE',
      sourceFileName: name,
      parties: params.parties,
      allInvoices: params.allInvoices,
    });
    return { rows, note: `Text file parsed: ${rows.length} rows detected.` };
  }

  const rows = await parseBankExcelOrCsvFile(params);
  return {
    rows,
    note: `${ext.toUpperCase()} parsed: ${rows.length} bank rows detected.`,
  };
}

function daysBetweenISO(a: string, b: string): number {
  const da = Date.parse(a);
  const db = Date.parse(b);
  if (!Number.isFinite(da) || !Number.isFinite(db)) return 999;
  return Math.abs(Math.round((da - db) / (1000 * 60 * 60 * 24)));
}

function narrationSimilarity(a: string, b: string): boolean {
  const ta = normPartyText(a)
    .split(' ')
    .filter((w) => w.length >= 4);
  const tb = normPartyText(b);
  if (ta.length === 0 || !tb) return false;
  const hits = ta.filter((t) => tb.includes(t)).length;
  return hits >= 1;
}

/**
 * Smart Duplicate Guard:
 * Checks Date (±1 day), Amount (±₹0.50), and UTR/Cheque Ref OR Party/Narration overlap
 * against ERP transactions, ERP bankReceipts, loaded Manual Payment Sheet rows, and prior batch rows.
 */
export function applySmartDuplicateGuard(params: {
  importedRows: ParsedBankStatementRow[];
  manualRows: ManualEnteredPaymentRow[];
  existingTransactions: TransactionRecord[];
  existingBankReceipts: BankReceiptRecord[];
}): ParsedBankStatementRow[] {
  const seenInBatch: Array<{
    date: string;
    amount: number;
    ref: string;
    party: string;
    rowNo: number;
  }> = [];

  return params.importedRows.map((row) => {
    const rowAmt = row.creditAmount > 0 ? row.creditAmount : row.debitAmount;
    const rowRef = normRefToken(row.utrNo || row.upiRefId || row.chequeNo || row.referenceNo);
    const isCredit = row.creditAmount > 0;

    // 1. Check existing ERP Transactions (all FYs)
    for (const tx of params.existingTransactions) {
      if (isCredit && tx.txType !== 'Income') continue;
      if (!isCredit && tx.txType !== 'Expense') continue;
      const txAmt = round2(Number(tx.amount || 0));
      if (Math.abs(txAmt - rowAmt) > 0.5) continue;

      const txRefs = [tx.utrNo, tx.upiRefId, tx.chequeNo, tx.referenceNo]
        .map((r) => normRefToken(r || ''))
        .filter((r) => r.length >= 5);
      const dayDiff = daysBetweenISO(row.date, tx.txDate || '');

      if (rowRef.length >= 5 && txRefs.some((tr) => tr === rowRef || tr.includes(rowRef) || rowRef.includes(tr))) {
        return {
          ...row,
          duplicateStatus: 'DUPLICATE_ERP_TX',
          duplicateReason: `Matched existing Voucher ${tx.txCode} (${formatDateDDMMYYYY(tx.txDate)} · Ref ${tx.utrNo || tx.referenceNo || rowRef})`,
          matchedExistingCode: tx.txCode || tx.id,
          includeForVoucher: false,
        };
      }
      if (
        dayDiff <= 1 &&
        (narrationSimilarity(row.matchedPartyName, tx.partyName) ||
          narrationSimilarity(row.narration, `${tx.partyName} ${tx.narration || ''}`))
      ) {
        return {
          ...row,
          duplicateStatus: 'DUPLICATE_ERP_TX',
          duplicateReason: `Matched existing Voucher ${tx.txCode} by Date (${formatDateDDMMYYYY(tx.txDate)}) + Amount (₹${formatINR(txAmt)}) + Party`,
          matchedExistingCode: tx.txCode || tx.id,
          includeForVoucher: false,
        };
      }
    }

    // 2. Check existing ERP Bank Receipts
    if (isCredit) {
      for (const br of params.existingBankReceipts) {
        const brAmt = round2(Number(br.creditAmount || 0));
        if (Math.abs(brAmt - rowAmt) > 0.5) continue;
        const brRefs = [br.utrNo, br.upiRefId, br.chequeNo, br.referenceNo]
          .map((r) => normRefToken(r || ''))
          .filter((r) => r.length >= 5);
        const dayDiff = daysBetweenISO(row.date, br.receiptDate || '');
        if (rowRef.length >= 5 && brRefs.some((brRef) => brRef === rowRef || brRef.includes(rowRef) || rowRef.includes(brRef))) {
          return {
            ...row,
            duplicateStatus: 'DUPLICATE_ERP_BR',
            duplicateReason: `Already in Bank Receipts (${formatDateDDMMYYYY(br.receiptDate)} · Ref ${br.utrNo || br.referenceNo})`,
            matchedExistingCode: br.referenceNo || br.id,
            includeForVoucher: false,
          };
        }
        if (dayDiff <= 1 && narrationSimilarity(row.matchedPartyName, br.partyName)) {
          return {
            ...row,
            duplicateStatus: 'DUPLICATE_ERP_BR',
            duplicateReason: `Already in Bank Receipts (${formatDateDDMMYYYY(br.receiptDate)} · ₹${formatINR(brAmt)} · ${br.partyName})`,
            matchedExistingCode: br.referenceNo || br.id,
            includeForVoucher: false,
          };
        }
      }
    }

    // 3. Check User-Loaded Manual Payments Sheet
    for (const man of params.manualRows) {
      if (Math.abs(man.amount - rowAmt) > 0.5) continue;
      const manRef = normRefToken(man.referenceNo);
      const dayDiff = daysBetweenISO(row.date, man.date);
      if (rowRef.length >= 5 && manRef.length >= 5 && (manRef === rowRef || manRef.includes(rowRef) || rowRef.includes(manRef))) {
        return {
          ...row,
          duplicateStatus: 'DUPLICATE_MANUAL_SHEET',
          duplicateReason: `Matched Already-Entered Sheet (${man.sourceLabel}: Ref ${man.referenceNo})`,
          matchedExistingCode: man.referenceNo || man.sourceLabel,
          includeForVoucher: false,
        };
      }
      if (dayDiff <= 1 && (narrationSimilarity(row.matchedPartyName, man.partyName) || narrationSimilarity(row.narration, `${man.partyName} ${man.narration}`))) {
        return {
          ...row,
          duplicateStatus: 'DUPLICATE_MANUAL_SHEET',
          duplicateReason: `Matched Already-Entered Sheet (${formatDateDDMMYYYY(man.date)} · ₹${formatINR(man.amount)} · ${man.partyName})`,
          matchedExistingCode: man.sourceLabel,
          includeForVoucher: false,
        };
      }
    }

    // 4. Intra-batch deduplication (duplicate rows inside uploaded PDF/Excel)
    for (const prev of seenInBatch) {
      if (Math.abs(prev.amount - rowAmt) > 0.5) continue;
      if (rowRef.length >= 5 && prev.ref === rowRef && daysBetweenISO(row.date, prev.date) <= 2) {
        return {
          ...row,
          duplicateStatus: 'DUPLICATE_IN_BATCH',
          duplicateReason: `Duplicate of imported Row #${prev.rowNo} (same Ref & ₹${formatINR(rowAmt)})`,
          matchedExistingCode: `Row #${prev.rowNo}`,
          includeForVoucher: false,
        };
      }
      if (prev.date === row.date && prev.party === row.matchedPartyName.toUpperCase() && !rowRef) {
        return {
          ...row,
          duplicateStatus: 'DUPLICATE_IN_BATCH',
          duplicateReason: `Duplicate of imported Row #${prev.rowNo} (same Date, Party & ₹${formatINR(rowAmt)})`,
          matchedExistingCode: `Row #${prev.rowNo}`,
          includeForVoucher: false,
        };
      }
    }

    seenInBatch.push({
      date: row.date,
      amount: rowAmt,
      ref: rowRef,
      party: row.matchedPartyName.toUpperCase(),
      rowNo: row.rowNo,
    });

    return {
      ...row,
      duplicateStatus: 'UNIQUE',
      duplicateReason: '',
      matchedExistingCode: '',
      includeForVoucher: isCredit && row.includeForVoucher,
    };
  });
}

function getNextReceiptVoucherNumberFactory(
  existingTransactions: TransactionRecord[]
): (fyLabel: string) => string {
  const maxByFy = new Map<string, number>();

  for (const tx of existingTransactions) {
    const code = String(tx.txCode || '').trim().toUpperCase();
    const fy = resolveSaveFinancialYear(tx.financialYear, tx.txDate);
    // Match RV-26-27/0012 or TX-0012 or digits at end
    const m = code.match(/(\d+)\s*$/);
    if (m && (code.startsWith('RV-') || code.startsWith('REC-') || code.startsWith('BR-'))) {
      const n = Number(m[1]);
      if (Number.isFinite(n)) {
        maxByFy.set(fy, Math.max(maxByFy.get(fy) || 0, n));
      }
    }
  }

  return (fyLabel: string) => {
    const cleanFy = resolveSaveFinancialYear(fyLabel);
    const nextSeq = (maxByFy.get(cleanFy) || 0) + 1;
    maxByFy.set(cleanFy, nextSeq);
    const fyMatch = cleanFy.match(/(\d{4})-(\d{2,4})/);
    const shortFy = fyMatch
      ? `${fyMatch[1].slice(-2)}-${fyMatch[2].slice(-2)}`
      : cleanFy.replace(/^FY\s*/i, '').slice(0, 8);
    // Keep <= 32 chars cleanly for firestore.rules txCode limit
    return `RV-${shortFy}/${String(nextSeq).padStart(4, '0')}`;
  };
}

function samePartyMatch(a: string, b: string): boolean {
  const na = normPartyText(a);
  const nb = normPartyText(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length >= 6 && nb.length >= 6 && (na.includes(nb) || nb.includes(na))) return true;
  return false;
}

/**
 * Auto-detects 194C TDS (1% or 2%) for rows whose credit amount settles pending bills cleanly after TDS.
 */
export function autoDetect194cTdsForRows(params: {
  rows: ParsedBankStatementRow[];
  allInvoices: Invoice[];
}): ParsedBankStatementRow[] {
  return params.rows.map((row) => {
    if (row.creditAmount <= 0 || row.tdsAmount > 0) return row;
    const pendingForParty = params.allInvoices
      .filter(
        (inv) =>
          inv.finalized !== false &&
          inv.docKind !== 'Credit Note' &&
          samePartyMatch(inv.partyName, row.matchedPartyName)
      )
      .map((inv) => round2(Math.max(0, Number(inv.grandTotal || 0) - Number(inv.paidAmount || 0) - Number(inv.tdsAmount || 0))))
      .filter((due) => due > 0.5);

    if (pendingForParty.length === 0) return row;

    for (const due of pendingForParty) {
      if (due > row.creditAmount) {
        const diff = round2(due - row.creditAmount);
        const pct = (diff / Math.max(1, due)) * 100;
        if (pct >= 0.85 && pct <= 2.25) {
          return {
            ...row,
            tdsAmount: round2(diff),
            autoTdsDetected: true,
          };
        }
      }
    }
    return row;
  });
}

/**
 * Cross-Year Bill-by-Bill FIFO Auto-Adjustment + Sequential Receipt Voucher Builder.
 * Strictly settles oldest unpaid/partial invoices first across ALL Financial Years (2024-25, 2025-26, 2026-27, Opening).
 */
export function buildCrossYearFifoReconcilePlan(params: {
  queueRows: ParsedBankStatementRow[];
  allInvoices: Invoice[];
  existingTransactions: TransactionRecord[];
  bankAccountName: string;
  currentBranchCode: string;
  currentStaffCode: string;
  ownerUid: string;
}): AutoReconcilePlan {
  const nextRvNo = getNextReceiptVoucherNumberFactory(params.existingTransactions);

  // Clone working balances of ALL finalized Debit/Sales bills across ALL FYs sorted chronologically oldest-first
  const billStates = params.allInvoices
    .filter((inv) => inv.finalized !== false && inv.docKind !== 'Credit Note')
    .map((inv) => {
      const priorPaid = round2(Number(inv.paidAmount || 0));
      const priorTds = round2(Number(inv.tdsAmount || 0));
      const grandTotal = round2(Number(inv.grandTotal || 0));
      return {
        invoice: inv,
        grandTotal,
        priorPaid,
        priorTds,
        workingPaid: priorPaid,
        workingTds: priorTds,
        newlyAdjustedCash: 0,
        newlyAdjustedTds: 0,
        settledByVouchers: [] as string[],
      };
    })
    .sort((a, b) => {
      const d = (a.invoice.invoiceDate || '').localeCompare(b.invoice.invoiceDate || '');
      if (d !== 0) return d;
      return String(a.invoice.invoiceNo || '').localeCompare(String(b.invoice.invoiceNo || ''), undefined, {
        numeric: true,
      });
    });

  const activeCredits = params.queueRows
    .filter((r) => r.includeForVoucher && r.creditAmount > 0)
    .slice()
    .sort((a, b) => a.date.localeCompare(b.date) || a.rowNo - b.rowNo);

  const vouchers: PreparedAutoVoucherItem[] = [];
  let totalNewCredit = 0;
  let totalNewTds = 0;

  for (const row of activeCredits) {
    const voucherFy = resolveSaveFinancialYear(undefined, row.date || todayISO());
    const txCode = nextRvNo(voucherFy);
    let remCash = round2(row.creditAmount);
    let remTds = round2(row.tdsAmount);
    const allocations: FifoBillAllocationItem[] = [];

    const candidateBills = billStates.filter(
      (bs) =>
        samePartyMatch(bs.invoice.partyName, row.matchedPartyName) &&
        bs.grandTotal - bs.workingPaid - bs.workingTds > 0.5
    );

    for (const bs of candidateBills) {
      if (remCash <= 0.01 && remTds <= 0.01) break;
      const dueBefore = round2(Math.max(0, bs.grandTotal - bs.workingPaid - bs.workingTds));
      if (dueBefore <= 0.5) continue;

      const statusBefore: Invoice['status'] =
        bs.workingPaid + bs.workingTds >= bs.grandTotal - 1
          ? 'Paid'
          : bs.workingPaid + bs.workingTds > 0.5
          ? 'Partial'
          : 'Unpaid';

      const prevPaidSnap = bs.workingPaid;
      const prevTdsSnap = bs.workingTds;

      const allocTds = round2(Math.min(remTds, dueBefore));
      const dueAfterTds = round2(Math.max(0, dueBefore - allocTds));
      const allocCash = round2(Math.min(remCash, dueAfterTds));

      if (allocCash <= 0 && allocTds <= 0) continue;

      bs.workingTds = round2(bs.workingTds + allocTds);
      bs.workingPaid = round2(bs.workingPaid + allocCash);
      bs.newlyAdjustedTds = round2(bs.newlyAdjustedTds + allocTds);
      bs.newlyAdjustedCash = round2(bs.newlyAdjustedCash + allocCash);
      bs.settledByVouchers.push(txCode);

      remTds = round2(Math.max(0, remTds - allocTds));
      remCash = round2(Math.max(0, remCash - allocCash));

      const remainingBalance = round2(Math.max(0, bs.grandTotal - bs.workingPaid - bs.workingTds));
      const statusAfter: Invoice['status'] =
        remainingBalance <= 1 ? 'Paid' : bs.workingPaid + bs.workingTds > 0.5 ? 'Partial' : 'Unpaid';

      allocations.push({
        invoiceId: bs.invoice.id,
        invoiceNo: bs.invoice.invoiceNo,
        invoiceDate: bs.invoice.invoiceDate,
        financialYear: resolveSaveFinancialYear(bs.invoice.financialYear, bs.invoice.invoiceDate),
        partyName: bs.invoice.partyName,
        grandTotal: bs.grandTotal,
        prevPaid: prevPaidSnap,
        prevTds: prevTdsSnap,
        allocatedCash: allocCash,
        allocatedTds: allocTds,
        newPaid: bs.workingPaid,
        newTds: bs.workingTds,
        remainingBalance,
        statusBefore,
        statusAfter,
      });
    }

    const linkedInvoiceNos = allocations.map((a) => a.invoiceNo);
    const linkedCsvFull = linkedInvoiceNos.join(', ');
    // Strictly <= 40 chars for Firestore isValidOptStr(data, 'linkedInvoiceNo', 40)
    const linkedInvoiceNoShort =
      linkedCsvFull.length <= 40
        ? linkedCsvFull
        : linkedInvoiceNos[0]?.slice(0, 40) || '';

    const fullNarration = buildAutomaticNarration({
      txType: 'Income',
      partyName: row.matchedPartyName,
      amount: row.creditAmount,
      paymentMode: row.paymentMode || 'NEFT',
      upiRefId: row.upiRefId,
      utrNo: row.utrNo,
      chequeNo: row.chequeNo,
      referenceNo: row.referenceNo,
      linkedInvoiceNo: linkedCsvFull || undefined,
      bankAccountName: params.bankAccountName,
      tdsAmount: row.tdsAmount,
    });
    // Strictly <= 300 chars for Firestore isValidOptStr(data, 'narration', 300)
    const safeNarration = fullNarration.slice(0, 298);

    const txId = makeSafeDocId('tx_av');
    const transactionRecord: TransactionRecord = {
      id: txId,
      txCode: txCode.slice(0, 32),
      txDate: (row.date || todayISO()).slice(0, 20),
      financialYear: voucherFy.slice(0, 16),
      txType: 'Income',
      ledgerAccount: (params.bankAccountName || 'Punjab National Bank A/c').slice(0, 100),
      partyName: (row.matchedPartyName || 'Unknown Party').slice(0, 180),
      amount: round2(row.creditAmount),
      narration: safeNarration,
      paymentMode: (row.paymentMode || 'NEFT').slice(0, 60),
      referenceNo: (row.referenceNo || '').slice(0, 80),
      upiRefId: (row.upiRefId || '').slice(0, 80),
      utrNo: (row.utrNo || '').slice(0, 80),
      chequeNo: (row.chequeNo || '').slice(0, 40),
      tdsAmount: round2(row.tdsAmount),
      ...(linkedInvoiceNoShort ? { linkedInvoiceNo: linkedInvoiceNoShort } : {}),
      branchCode: (params.currentBranchCode || 'ALL').slice(0, 32),
      createdByStaff: (params.currentStaffCode || 'ADMIN').slice(0, 64),
      extra_data: {
        autoVoucher: true,
        sourceFileName: row.sourceFileName,
        rawBankNarration: row.narration.slice(0, 220),
        linkedInvoiceNos,
        fifoAllocations: allocations.map((a) => ({
          invoiceNo: a.invoiceNo,
          fy: a.financialYear,
          cash: a.allocatedCash,
          tds: a.allocatedTds,
          status: a.statusAfter,
        })),
        unadjustedAdvance: remCash,
      },
      ownerUid: params.ownerUid,
    };

    totalNewCredit = round2(totalNewCredit + row.creditAmount);
    totalNewTds = round2(totalNewTds + row.tdsAmount);

    vouchers.push({
      sourceRowId: row.id,
      txCode,
      txDate: row.date,
      financialYear: voucherFy,
      partyName: row.matchedPartyName,
      bankAccountName: params.bankAccountName,
      creditAmount: round2(row.creditAmount),
      tdsAmount: round2(row.tdsAmount),
      paymentMode: row.paymentMode,
      referenceNo: row.referenceNo,
      utrNo: row.utrNo,
      upiRefId: row.upiRefId,
      chequeNo: row.chequeNo,
      narration: fullNarration,
      linkedInvoiceNos,
      allocations,
      unadjustedAdvance: remCash,
      transactionRecord,
    });
  }

  const invoicePatches: AutoReconcilePlan['invoicePatches'] = [];
  const crossYearBills: CrossYearBillStatusRow[] = [];
  let billsFullyPaidCount = 0;
  let billsPartialCount = 0;
  let billsUnpaidCount = 0;

  for (const bs of billStates) {
    const remainingBalance = round2(Math.max(0, bs.grandTotal - bs.workingPaid - bs.workingTds));
    const statusAfter: Invoice['status'] =
      remainingBalance <= 1 ? 'Paid' : bs.workingPaid + bs.workingTds > 0.5 ? 'Partial' : 'Unpaid';

    if (statusAfter === 'Paid') billsFullyPaidCount += 1;
    else if (statusAfter === 'Partial') billsPartialCount += 1;
    else billsUnpaidCount += 1;

    if (bs.newlyAdjustedCash > 0 || bs.newlyAdjustedTds > 0) {
      invoicePatches.push({
        invoice: {
          ...bs.invoice,
          paidAmount: bs.workingPaid,
          tdsAmount: bs.workingTds,
          status: statusAfter,
          fullPaymentMode: bs.invoice.fullPaymentMode || params.bankAccountName.slice(0, 55),
        },
        before: {
          paidAmount: bs.priorPaid,
          tdsAmount: bs.priorTds,
          status: bs.invoice.status,
          fullPaymentMode: bs.invoice.fullPaymentMode,
        },
        after: {
          paidAmount: bs.workingPaid,
          tdsAmount: bs.workingTds,
          status: statusAfter,
          fullPaymentMode: bs.invoice.fullPaymentMode || params.bankAccountName.slice(0, 55),
        },
      });
    }

    crossYearBills.push({
      invoiceId: bs.invoice.id,
      invoiceNo: bs.invoice.invoiceNo,
      invoiceDate: bs.invoice.invoiceDate,
      financialYear: resolveSaveFinancialYear(bs.invoice.financialYear, bs.invoice.invoiceDate),
      partyName: bs.invoice.partyName,
      docKind: bs.invoice.docKind || 'Tax Invoice',
      grandTotal: bs.grandTotal,
      priorPaid: bs.priorPaid,
      priorTds: bs.priorTds,
      newlyAdjustedCash: bs.newlyAdjustedCash,
      newlyAdjustedTds: bs.newlyAdjustedTds,
      finalPaid: bs.workingPaid,
      finalTds: bs.workingTds,
      pendingBalance: remainingBalance,
      status: statusAfter,
      settledByVouchers: bs.settledByVouchers,
    });
  }

  return {
    vouchers,
    invoicePatches,
    crossYearBills,
    totalNewCredit,
    totalNewTds,
    billsFullyPaidCount,
    billsPartialCount,
    billsUnpaidCount,
  };
}

/* ============================================================================
 * BANKING & ACCOUNTING MULTI-FORMAT EXPORTS (OFFICIAL DRC PDF, EXCEL/CSV, WHATSAPP SUMMARY)
 * ========================================================================== */

export async function generateSingleReceiptVoucherPDF(params: {
  voucher: {
    txCode: string;
    txDate: string;
    financialYear?: string;
    partyName: string;
    bankAccountName: string;
    amount: number;
    tdsAmount?: number;
    paymentMode: string;
    referenceNo?: string;
    utrNo?: string;
    upiRefId?: string;
    chequeNo?: string;
    narration: string;
    allocations?: FifoBillAllocationItem[];
  };
  company: CompanySettings;
  orientation?: PdfOrientation;
}): Promise<GeneratedPdfResult> {
  const v = params.voucher;
  const refChain = formatReferenceChain({
    upiRefId: v.upiRefId,
    utrNo: v.utrNo,
    chequeNo: v.chequeNo,
    referenceNo: v.referenceNo,
  });
  const allocRows =
    v.allocations && v.allocations.length > 0
      ? v.allocations.map((a) => ({
          line1: [
            formatDateDDMMYYYY(a.invoiceDate),
            `${a.invoiceNo} (${a.financialYear})`,
            formatINR(a.grandTotal),
            formatINR(a.allocatedCash),
            formatINR(a.allocatedTds),
            `${a.statusAfter} (Bal: ${formatINR(a.remainingBalance)})`,
          ],
        }))
      : [
          {
            line1: [
              formatDateDDMMYYYY(v.txDate),
              'On-Account / Advance Receipt',
              formatINR(v.amount),
              formatINR(v.amount),
              formatINR(v.tdsAmount || 0),
              'Received',
            ],
          },
        ];

  return generateFoxproStatementPDF(
    {
      title: `OFFICIAL RECEIPT VOUCHER — ${v.txCode}`,
      subtitle: `Received With Thanks From: ${v.partyName}   |   Date: ${formatDateDDMMYYYY(v.txDate)}   |   FY: ${
        v.financialYear || getDynamicFinancialYear()
      }`,
      fileName: `Receipt_Voucher_${v.txCode.replace(/[^A-Za-z0-9\-_]/g, '_')}.pdf`,
      orientation: params.orientation || 'p',
      summaryLines: [
        { label: 'Receipt Voucher No', value: v.txCode },
        { label: 'Deposited Bank A/c', value: v.bankAccountName || 'Bank A/c' },
        { label: 'Mode & UTR / Ref', value: `${v.paymentMode}${refChain ? ` (${refChain})` : ''}` },
        { label: 'Net Received', value: `Rs. ${formatINR(v.amount)}` },
        ...(Number(v.tdsAmount || 0) > 0
          ? [{ label: 'TDS u/s 194C', value: `Rs. ${formatINR(v.tdsAmount || 0)}` }]
          : []),
      ],
      columns: [
        { label: 'BILL DATE', widthPct: 14 },
        { label: 'BILL NO & FY', widthPct: 26 },
        { label: 'BILL AMT', widthPct: 15, align: 'right' },
        { label: 'CASH ADJ.', widthPct: 15, align: 'right' },
        { label: 'TDS ADJ.', widthPct: 12, align: 'right' },
        { label: 'BILL STATUS', widthPct: 18, align: 'right' },
      ],
      rows: [
        ...allocRows,
        {
          line1: ['', 'Narration:', '', '', '', ''],
          line2: ['', v.narration, '', '', '', ''],
        },
      ],
      totalsLabel: 'TOTAL VOUCHER RECEIPT :',
      totalsLine1: [
        '',
        '',
        '',
        formatINR(v.amount),
        formatINR(v.tdsAmount || 0),
        `Gross: Rs.${formatINR(round2(v.amount + (v.tdsAmount || 0)))}`,
      ],
      totalAmountForWords: round2(v.amount + (v.tdsAmount || 0)),
    },
    params.company
  );
}

export async function generatePendingBillStatementPDF(params: {
  bills: CrossYearBillStatusRow[];
  partyFilterLabel: string;
  company: CompanySettings;
  orientation?: PdfOrientation;
}): Promise<GeneratedPdfResult> {
  const totalBill = params.bills.reduce((s, b) => s + b.grandTotal, 0);
  const totalPaid = params.bills.reduce((s, b) => s + b.finalPaid, 0);
  const totalTds = params.bills.reduce((s, b) => s + b.finalTds, 0);
  const totalPending = params.bills.reduce((s, b) => s + b.pendingBalance, 0);

  return generateFoxproStatementPDF(
    {
      title: 'CROSS-YEAR BILL-BY-BILL FIFO OUTSTANDING STATEMENT',
      subtitle: `Scope: ${params.partyFilterLabel}   |   Bills: ${params.bills.length}   |   Sorted Oldest First (FIFO)`,
      fileName: `Pending_Bills_FIFO_${params.partyFilterLabel.replace(/[^A-Za-z0-9]/g, '_').slice(0, 28)}.pdf`,
      orientation: params.orientation || 'l',
      summaryLines: [
        { label: 'Total Billed', value: `Rs. ${formatINR(totalBill)}` },
        { label: 'Total Paid', value: `Rs. ${formatINR(totalPaid)}` },
        { label: 'Total 194C TDS', value: `Rs. ${formatINR(totalTds)}` },
        { label: 'Net Pending Due', value: `Rs. ${formatINR(totalPending)}` },
      ],
      columns: [
        { label: 'DATE (FY)', widthPct: 13 },
        { label: 'BILL NO', widthPct: 12 },
        { label: 'PARTY NAME', widthPct: 23 },
        { label: 'BILL AMT', widthPct: 12, align: 'right' },
        { label: 'PAID + TDS', widthPct: 14, align: 'right' },
        { label: 'PENDING DUE', widthPct: 13, align: 'right' },
        { label: 'STATUS / VCH', widthPct: 13, align: 'right' },
      ],
      rows: params.bills.map((b) => ({
        line1: [
          `${formatDateDDMMYYYY(b.invoiceDate)} (${b.financialYear})`,
          b.invoiceNo,
          b.partyName,
          formatINR(b.grandTotal),
          formatINR(round2(b.finalPaid + b.finalTds)),
          formatINR(b.pendingBalance),
          b.settledByVouchers.length > 0 ? `${b.status} (${b.settledByVouchers[0]})` : b.status,
        ],
      })),
      totalsLabel: 'GRAND TOTAL :',
      totalsLine1: [
        '',
        '',
        '',
        formatINR(totalBill),
        formatINR(round2(totalPaid + totalTds)),
        formatINR(totalPending),
        '',
      ],
      totalAmountForWords: totalPending,
    },
    params.company
  );
}

export async function generateAutoVoucherRegisterPDF(params: {
  vouchers: Array<{
    txCode: string;
    txDate: string;
    financialYear?: string;
    partyName: string;
    bankAccountName: string;
    amount: number;
    tdsAmount: number;
    paymentMode: string;
    referenceChain: string;
    linkedBillsLabel: string;
    narration: string;
  }>;
  company: CompanySettings;
  activeFy: string;
  orientation?: PdfOrientation;
}): Promise<GeneratedPdfResult> {
  const sumCash = params.vouchers.reduce((s, v) => s + v.amount, 0);
  const sumTds = params.vouchers.reduce((s, v) => s + v.tdsAmount, 0);

  return generateFoxproStatementPDF(
    {
      title: 'AUTO-RECEIPT VOUCHER REGISTER & FIFO RECONCILIATION',
      subtitle: `Financial Year Scope: ${params.activeFy}   |   Sequential Vouchers: ${params.vouchers.length}`,
      fileName: `Auto_Voucher_Register_${params.activeFy.replace(/\s+/g, '_')}.pdf`,
      orientation: params.orientation || 'l',
      summaryLines: [
        { label: 'Vouchers Generated', value: String(params.vouchers.length) },
        { label: 'Total Receipt Cash', value: `Rs. ${formatINR(sumCash)}` },
        { label: 'Total 194C TDS', value: `Rs. ${formatINR(sumTds)}` },
        { label: 'Gross Settled', value: `Rs. ${formatINR(round2(sumCash + sumTds))}` },
      ],
      columns: [
        { label: 'VOUCHER NO', widthPct: 14 },
        { label: 'DATE', widthPct: 10 },
        { label: 'PARTY NAME & NARRATION', widthPct: 28 },
        { label: 'MODE / UTR / REF', widthPct: 17 },
        { label: 'FIFO BILLS SETTLED', widthPct: 13 },
        { label: 'RECEIPT (₹)', widthPct: 9, align: 'right' },
        { label: 'TDS (₹)', widthPct: 9, align: 'right' },
      ],
      rows: params.vouchers.map((v) => ({
        line1: [
          v.txCode,
          formatDateDDMMYYYY(v.txDate),
          v.partyName,
          `${v.paymentMode} ${v.referenceChain}`.trim(),
          v.linkedBillsLabel || 'On Account',
          formatINR(v.amount),
          formatINR(v.tdsAmount),
        ],
        line2: ['', v.bankAccountName, v.narration, '', '', '', ''],
      })),
      totalsLabel: 'REGISTER TOTAL :',
      totalsLine1: ['', '', '', '', '', formatINR(sumCash), formatINR(sumTds)],
      totalAmountForWords: round2(sumCash + sumTds),
    },
    params.company
  );
}

export async function generatePartyLedgerPdfForReconciler(params: {
  partyName: string;
  fy: string;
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
  orientation?: PdfOrientation;
}): Promise<GeneratedPdfResult> {
  const statement = computeTallyRoleLedger({
    role: 'party',
    accountName: params.partyName,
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
  return generateTallyRoleLedgerPDF(statement, params.company, params.orientation || 'l');
}

export function exportRowsToExcelOrCsv(params: {
  sheetName: string;
  fileNameBase: string;
  format: 'xlsx' | 'csv';
  rows: Array<Record<string, unknown>>;
}): void {
  const safeRows = params.rows.length > 0 ? params.rows : [{ Message: 'No records' }];
  const ws = XLSX.utils.json_to_sheet(safeRows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, params.sheetName.slice(0, 31));
  if (params.format === 'csv') {
    XLSX.writeFile(wb, `${params.fileNameBase}.csv`, { bookType: 'csv' });
  } else {
    XLSX.writeFile(wb, `${params.fileNameBase}.xlsx`, { bookType: 'xlsx' });
  }
}

export function buildBankStyleWhatsAppSummary(params: {
  kind: 'party_ledger' | 'pending_bills' | 'auto_voucher_register';
  companyName: string;
  partyName?: string;
  fy: string;
  bills?: CrossYearBillStatusRow[];
  vouchers?: PreparedAutoVoucherItem[];
  ledgerTransactions?: TransactionRecord[];
  ledgerInvoices?: Invoice[];
}): string {
  const header = `*${params.companyName || 'DOLPHIN ROAD CARRIER'}*\n_Banking & Accounting Statement (${params.fy})_`;

  if (params.kind === 'pending_bills') {
    const bills = (params.bills || []).filter((b) =>
      params.partyName && params.partyName !== 'ALL' ? samePartyMatch(b.partyName, params.partyName) : true
    );
    const pendingOnly = bills.filter((b) => b.pendingBalance > 0.5);
    const totalDue = pendingOnly.reduce((s, b) => s + b.pendingBalance, 0);
    const lines = pendingOnly.slice(0, 20).map(
      (b, idx) =>
        `${idx + 1}. Bill *${b.invoiceNo}* (${formatDateDDMMYYYY(b.invoiceDate)} | ${b.financialYear}) - ${b.partyName}\n   Bill: ₹${formatINR(b.grandTotal)} | Paid: ₹${formatINR(round2(b.finalPaid + b.finalTds))} | *Due: ₹${formatINR(b.pendingBalance)}* [${b.status}]`
    );
    return [
      header,
      `*Pending Bill Statement (FIFO)*${params.partyName && params.partyName !== 'ALL' ? ` — ${params.partyName}` : ''}`,
      `Date: ${formatDateDDMMYYYY(todayISO())}`,
      '--------------------------------',
      ...(lines.length > 0 ? lines : ['All bills are Settled (Zero Pending Balance).']),
      '--------------------------------',
      `*Total Pending Bills:* ${pendingOnly.length}`,
      `*Net Receivable Balance:* ₹${formatINR(totalDue)}`,
    ].join('\n');
  }

  if (params.kind === 'auto_voucher_register') {
    const vouchers = params.vouchers || [];
    const sumCash = vouchers.reduce((s, v) => s + v.creditAmount, 0);
    const sumTds = vouchers.reduce((s, v) => s + v.tdsAmount, 0);
    const lines = vouchers.slice(0, 18).map(
      (v, idx) =>
        `${idx + 1}. *${v.txCode}* (${formatDateDDMMYYYY(v.txDate)}) - ${v.partyName}\n   ₹${formatINR(v.creditAmount)}${v.tdsAmount > 0 ? ` + TDS ₹${formatINR(v.tdsAmount)}` : ''} via ${v.paymentMode}${v.referenceNo ? ` (${v.referenceNo})` : ''}${v.linkedInvoiceNos.length ? `\n   FIFO Bills: ${v.linkedInvoiceNos.join(', ')}` : ''}`
    );
    return [
      header,
      '*Auto-Receipt Voucher Register*',
      `Date: ${formatDateDDMMYYYY(todayISO())}`,
      '--------------------------------',
      ...(lines.length > 0 ? lines : ['No Auto-Vouchers in current queue.']),
      '--------------------------------',
      `*Total Vouchers:* ${vouchers.length}`,
      `*Total Received:* ₹${formatINR(sumCash)}${sumTds > 0 ? ` | *TDS:* ₹${formatINR(sumTds)}` : ''}`,
    ].join('\n');
  }

  // Party Ledger summary
  const pName = params.partyName && params.partyName !== 'ALL' ? params.partyName : 'Selected Party';
  const partyInvs = (params.ledgerInvoices || []).filter(
    (inv) => inv.finalized !== false && samePartyMatch(inv.partyName, pName)
  );
  const partyTxs = (params.ledgerTransactions || []).filter(
    (tx) => tx.txType === 'Income' && samePartyMatch(tx.partyName, pName)
  );
  const totalBilled = round2(
    partyInvs.reduce(
      (s, i) => s + (i.docKind === 'Credit Note' ? -Number(i.grandTotal || 0) : Number(i.grandTotal || 0)),
      0
    )
  );
  const totalPaid = round2(
    partyInvs.reduce(
      (s, i) => s + (i.docKind === 'Credit Note' ? 0 : Number(i.paidAmount || 0) + Number(i.tdsAmount || 0)),
      0
    )
  );
  const totalPending = Math.max(0, round2(totalBilled - totalPaid));
  const recentRecs = partyTxs.slice(0, 8).map(
    (t) =>
      `• ${formatDateDDMMYYYY(t.txDate)} | ${t.txCode} | ₹${formatINR(t.amount)} (${t.paymentMode}${t.utrNo || t.referenceNo ? ` · ${t.utrNo || t.referenceNo}` : ''})`
  );

  return [
    header,
    `*Party Ledger Summary: ${pName}*`,
    `As on: ${formatDateDDMMYYYY(todayISO())}`,
    '--------------------------------',
    `Total Billed: ₹${formatINR(totalBilled)}`,
    `Total Credited / TDS: ₹${formatINR(totalPaid)}`,
    `*Net Closing Balance Due: ₹${formatINR(totalPending)}*`,
    ...(recentRecs.length > 0 ? ['--------------------------------', '*Recent Receipt Vouchers:*', ...recentRecs] : []),
  ].join('\n');
}
