import {
  formatINR,
  matchesSelectedFinancialYear,
  resolveSaveFinancialYear,
  roundPaise,
  todayISO,
} from './formatters';
import { buildAutomaticNarration, extractPaymentMetadata } from './paymentNarration';
import { BankReceiptRecord, Invoice } from '../types/erp';

export function parseNumericAmount(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  const cleaned = String(raw || '')
    .replace(/,/g, '')
    .replace(/[^\d.-]/g, '')
    .trim();
  const num = Number(cleaned);
  return Number.isFinite(num) ? Math.abs(num) : 0;
}

export function normalizeStatementDate(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return new Date().toISOString().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const ddmmyyyy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
  if (ddmmyyyy) {
    const d = ddmmyyyy[1].padStart(2, '0');
    const m = ddmmyyyy[2].padStart(2, '0');
    const y = ddmmyyyy[3].length === 2 ? `20${ddmmyyyy[3]}` : ddmmyyyy[3];
    return `${y}-${m}-${d}`;
  }
  const dt = new Date(s);
  return Number.isFinite(dt.getTime()) ? dt.toISOString().slice(0, 10) : new Date().toISOString().slice(0, 10);
}

export function extractCreditReceiptsFromRows(params: {
  rows: Array<Record<string, unknown>>;
  invoices: Invoice[];
  activeFy: string;
  bankAccountName: string;
  sourceFileName: string;
  branchCode: string;
  staffCode: string;
  ownerUid: string;
}): BankReceiptRecord[] {
  const results: BankReceiptRecord[] = [];
  const fyInvoices = params.invoices.filter(
    (inv) =>
      inv.finalized !== false &&
      inv.docKind !== 'Credit Note' &&
      matchesSelectedFinancialYear(inv.financialYear, inv.invoiceDate, params.activeFy)
  );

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

    const debitAmt = parseNumericAmount(
      findVal([/debit/, /withdrawal/, /dr\s*amt/, /\bdr\b/])
    );
    let creditAmt = parseNumericAmount(
      findVal([/credit/, /deposit/, /cr\s*amt/, /\bcr\b/, /receipt/])
    );

    const drCrFlag = String(findVal([/type/, /dr\/cr/, /cr\/dr/]) || '').trim().toUpperCase();
    const genericAmt = parseNumericAmount(findVal([/amount/, /amt/]));

    if (creditAmt <= 0 && genericAmt > 0 && /^(CR|CREDIT|C)$/.test(drCrFlag)) {
      creditAmt = genericAmt;
    }

    // STRICT BANK RECEIPT RULE: Skip all Debit / Expense / Withdrawal rows completely
    if (creditAmt <= 0 || (debitAmt > 0 && creditAmt === 0) || /^(DR|DEBIT|D)$/.test(drCrFlag)) {
      return;
    }

    const description = String(
      findVal([/narration/, /particulars/, /description/, /remarks/, /details/]) || ''
    ).trim();
    const rawRefCol = String(
      findVal([/chq/, /cheque/, /utr/, /upi/, /ref/, /instrument/]) || ''
    ).trim();
    const rawModeCol = String(findVal([/mode/, /channel/]) || '').trim();
    const explicitUpi = String(findVal([/upi\s*ref/, /upi\s*id/]) || '').trim();
    const explicitUtr = String(findVal([/\butr\b/]) || '').trim();
    const explicitCheque = String(findVal([/chq/, /cheque/]) || '').trim();

    const meta = extractPaymentMetadata({
      description,
      referenceNo: rawRefCol,
      rawMode: rawModeCol,
    });
    const upiRefId = explicitUpi || meta.upiRefId;
    const utrNo = explicitUtr || meta.utrNo;
    const chequeNo = explicitCheque || meta.chequeNo;
    const referenceNo = meta.primaryReferenceNo || rawRefCol || `UTR-${idx + 1}`;

    const rawPartyHint = String(findVal([/party/, /payer/, /customer/]) || '').trim();
    const receiptDate = normalizeStatementDate(
      findVal([/date/, /txn\s*date/, /value\s*date/])
    );

    const combinedText = `${rawPartyHint} ${description} ${referenceNo}`.toLowerCase();

    // Auto-match Invoice by Party Name / Invoice No / Reference / Unpaid Amount (prioritize unpaid/partial bills)
    const prioritizedInvoices = [
      ...fyInvoices.filter((inv) => inv.status !== 'Paid'),
      ...fyInvoices.filter((inv) => inv.status === 'Paid'),
    ];
    let matchedInv: Invoice | undefined;
    for (const inv of prioritizedInvoices) {
      const invNoClean = (inv.invoiceNo || '').toLowerCase();
      const partyTokens = (inv.partyName || '')
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length >= 4);
      const pending = Math.max(0, Number(inv.grandTotal || 0) - Number(inv.paidAmount || 0) - Number(inv.tdsAmount || 0));

      if (invNoClean.length >= 3 && combinedText.includes(invNoClean)) {
        matchedInv = inv;
        break;
      }
      if (partyTokens.some((tok) => combinedText.includes(tok))) {
        matchedInv = inv;
        break;
      }
      if (pending > 0 && Math.abs(pending - creditAmt) <= pending * 0.025) {
        matchedInv = inv;
        break;
      }
    }

    // Auto 194C TDS Detection: if matched bill unpaid ~ creditAmt + 1% or 2% TDS
    let tdsRatePct = 0;
    let tdsAmount = 0;
    const billAmount = matchedInv ? Number(matchedInv.grandTotal || 0) : creditAmt;
    if (matchedInv) {
      const pending = Math.max(
        0,
        Number(matchedInv.grandTotal || 0) - Number(matchedInv.paidAmount || 0) - Number(matchedInv.tdsAmount || 0)
      );
      if (pending > creditAmt) {
        const diff = roundPaise(pending - creditAmt);
        const pct = Math.round((diff / Math.max(1, pending)) * 1000) / 10;
        if (pct >= 0.8 && pct <= 2.3) {
          tdsRatePct = pct;
          tdsAmount = diff;
        }
      }
    }
    const grossSettled = roundPaise(creditAmt + tdsAmount);
    const balanceRemaining = matchedInv
      ? roundPaise(
          Math.max(
            0,
            Number(matchedInv.grandTotal || 0) -
              Number(matchedInv.paidAmount || 0) -
              Number(matchedInv.tdsAmount || 0) -
              grossSettled
          )
        )
      : 0;

    const resolvedPartyName =
      matchedInv?.partyName ||
      rawPartyHint ||
      (description.split(/[\/\-]/)[0] || 'Unmatched Party').trim().slice(0, 50);

    const narration = buildAutomaticNarration({
      txType: 'Income',
      partyName: resolvedPartyName,
      amount: creditAmt,
      paymentMode: meta.paymentMode,
      upiRefId,
      utrNo,
      chequeNo,
      referenceNo,
      linkedInvoiceNo: matchedInv?.invoiceNo,
      bankAccountName: params.bankAccountName,
      tdsAmount,
    });

    results.push({
      id: `brec_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      financialYear: resolveSaveFinancialYear(params.activeFy, receiptDate),
      receiptDate,
      bankAccountName: params.bankAccountName,
      partyName: resolvedPartyName,
      paymentMode: meta.paymentMode,
      referenceNo,
      upiRefId,
      utrNo,
      chequeNo,
      narration,
      description,
      creditAmount: creditAmt,
      tdsRatePct,
      tdsAmount,
      grossSettled,
      matchedInvoiceId: matchedInv?.id,
      matchedInvoiceNo: matchedInv?.invoiceNo,
      billAmount,
      balanceRemaining,
      appliedToInvoice: false,
      sourceFileName: params.sourceFileName,
      branchCode: params.branchCode,
      createdByStaff: params.staffCode,
      ownerUid: params.ownerUid,
    });
  });

  return results;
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
  oct: '10',
  nov: '11',
  dec: '12',
};

export interface ParsedSmsCreditDraft {
  receiptDate: string;
  creditAmount: number;
  partyName: string;
  paymentMode: string;
  utrNo: string;
  upiRefId: string;
  chequeNo: string;
  matchedInvoiceId: string;
  matchedInvoiceIds: string[];
  tdsAmount: number;
  looksLikeDebit: boolean;
}

export function parseBankCreditAlertText(
  rawText: string,
  invoices: Invoice[],
  activeFy: string
): ParsedSmsCreditDraft {
  const text = String(rawText || '').trim();
  const looksLikeDebit =
    /\b(debited|withdrawn|paid\s+to|dr\b|spent)\b/i.test(text) &&
    !/\b(credited|received|deposited|cr\b)\b/i.test(text);

  // Extract 2-decimal paise amount (e.g. INR 1,01,150.50 | Rs. 45000.00 | ₹25,400.75)
  let creditAmount = 0;
  const amtMatches = [
    ...text.matchAll(
      /(?:INR|Rs\.?|₹)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)|(?:credited\s*(?:with|by|for)?\s*(?:INR|Rs\.?|₹)?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?))/gi
    ),
  ];
  for (const m of amtMatches) {
    const rawNum = (m[1] || m[2] || '').replace(/,/g, '');
    const n = Math.round(Number(rawNum) * 100) / 100;
    if (Number.isFinite(n) && n > 0) {
      creditAmount = n;
      break;
    }
  }

  // Extract Date
  let receiptDate = todayISO();
  const isoHit = text.match(/\b(20\d{2})[\/\-](\d{1,2})[\/\-](\d{1,2})\b/);
  const dmyHit = text.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\b/);
  const dMonHit = text.match(/\b(\d{1,2})[\s\-]([A-Za-z]{3})[\s\-]?(\d{2,4})\b/);
  if (isoHit) {
    receiptDate = `${isoHit[1]}-${isoHit[2].padStart(2, '0')}-${isoHit[3].padStart(2, '0')}`;
  } else if (dmyHit) {
    const y = dmyHit[3].length === 2 ? `20${dmyHit[3]}` : dmyHit[3];
    receiptDate = `${y}-${dmyHit[2].padStart(2, '0')}-${dmyHit[1].padStart(2, '0')}`;
  } else if (dMonHit) {
    const mon = MONTH_ABBR[dMonHit[2].toLowerCase()];
    if (mon) {
      const y = dMonHit[3].length === 2 ? `20${dMonHit[3]}` : dMonHit[3];
      receiptDate = `${y}-${mon}-${dMonHit[1].padStart(2, '0')}`;
    }
  }

  const meta = extractPaymentMetadata({ description: text, referenceNo: text });
  const utrMatch = text.match(/(?:UTR(?:\s*No\.?)?|Ref(?:\s*No\.?)?|IMPS\s*Ref)[:\s#-]*([A-Z0-9]{6,26})/i);
  const utrNo = meta.utrNo || (utrMatch ? utrMatch[1].toUpperCase() : '');

  // Extract Party hint after "from" / "by"
  let partyHint = '';
  const fromMatch = text.match(
    /(?:received\s+from|credited\s+by|from|by\s+party)\s+([A-Za-z0-9 &.,()\/-]{3,50}?)(?=\s+(?:via|on|ref|utr|upi|imps|neft|rtgs|info|a\/c|bal|avail|$))/i
  );
  if (fromMatch && fromMatch[1]) {
    partyHint = fromMatch[1].replace(/[.,\s]+$/, '').trim();
  }

  const fyInvoices = invoices.filter(
    (inv) =>
      inv.finalized !== false &&
      inv.docKind !== 'Credit Note' &&
      matchesSelectedFinancialYear(inv.financialYear, inv.invoiceDate, activeFy)
  );
  const searchPool = [
    ...fyInvoices.filter((inv) => inv.status !== 'Paid'),
    ...fyInvoices.filter((inv) => inv.status === 'Paid'),
  ];
  const lowered = `${partyHint} ${text}`.toLowerCase();
  let matchedInv: Invoice | undefined;
  for (const inv of searchPool) {
    const invNoClean = (inv.invoiceNo || '').toLowerCase();
    const tokens = (inv.partyName || '')
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length >= 4);
    const pending = Math.max(
      0,
      Number(inv.grandTotal || 0) - Number(inv.paidAmount || 0) - Number(inv.tdsAmount || 0)
    );
    if (invNoClean.length >= 3 && lowered.includes(invNoClean)) {
      matchedInv = inv;
      break;
    }
    if (tokens.some((tok) => lowered.includes(tok))) {
      matchedInv = inv;
      break;
    }
    if (creditAmount > 0 && pending > 0 && Math.abs(pending - creditAmount) <= pending * 0.025) {
      matchedInv = inv;
      break;
    }
  }

  let tdsAmount = 0;
  if (matchedInv && creditAmount > 0) {
    const pending = Math.max(
      0,
      Number(matchedInv.grandTotal || 0) -
        Number(matchedInv.paidAmount || 0) -
        Number(matchedInv.tdsAmount || 0)
    );
    if (pending > creditAmount) {
      const diff = roundPaise(pending - creditAmount);
      const pct = (diff / Math.max(1, pending)) * 100;
      if (pct >= 0.8 && pct <= 2.3) {
        tdsAmount = diff;
      }
    }
  }

  return {
    receiptDate,
    creditAmount,
    partyName: matchedInv?.partyName || partyHint || '',
    paymentMode: meta.paymentMode || 'NEFT',
    utrNo,
    upiRefId: meta.upiRefId || '',
    chequeNo: meta.chequeNo || '',
    matchedInvoiceId: matchedInv?.id || '',
    matchedInvoiceIds: matchedInv ? [matchedInv.id] : [],
    tdsAmount,
    looksLikeDebit,
  };
}

export function formatReceiptSummaryLabel(amount: number): string {
  return formatINR(amount);
}
