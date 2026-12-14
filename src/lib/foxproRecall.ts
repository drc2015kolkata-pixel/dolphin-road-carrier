import {
  BusinessMode,
  ConsignmentNote,
  Invoice,
  LogisticsDocket,
  LogisticsInvoice,
  LorryHire,
  StaffCommissionEntry,
} from '../types/erp';
import {
  extractTrailingSerialNumber,
  getFyShortCode,
  normalizeFyLabel,
  tryResolveFinancialYearFromDate,
} from './formatters';
import { loadAllCollectionsFromIdb } from './indexedDbStore';
import { normalizePartyMatchKey } from './partySeparation';

function normText(val?: string | null): string {
  return String(val || '').trim().toUpperCase();
}

function extractBranchPrefix(docNo?: string | null, billedAtBranch?: string | null, branchCode?: string | null): string {
  const s = normText(docNo);
  const m = s.match(/^(?:(?:CRN|DRN)[\/\-])?([A-Z]{2,5})[\/\-]/);
  if (m) return m[1];
  const br = normText(branchCode || billedAtBranch).replace(/[^A-Z0-9]/g, '');
  return br.slice(0, 3);
}

function matchesBranchScope(
  docNo: string | undefined,
  docBranchShort: string | undefined,
  docBilledAtBranch: string | undefined,
  docBranchCode: string | undefined,
  activeBranchShort: string
): boolean {
  const target = normText(activeBranchShort).replace(/[^A-Z0-9]/g, '').slice(0, 3);
  if (!target || target === 'ALL') return true;
  const docPref = extractBranchPrefix(docNo, docBilledAtBranch, docBranchCode);
  const shortNorm = normText(docBranchShort).replace(/[^A-Z0-9]/g, '').slice(0, 3);
  const billedNorm = normText(docBilledAtBranch).replace(/[^A-Z0-9]/g, '').slice(0, 3);
  const codeNorm = normText(docBranchCode).replace(/[^A-Z0-9]/g, '').slice(0, 3);
  return docPref === target || shortNorm === target || billedNorm === target || codeNorm === target;
}

function matchesFyScope(
  docNo: string | undefined,
  explicitFy: string | undefined,
  docDate: string | undefined,
  activeFyShort: string
): boolean {
  const normDoc = normText(docNo);
  const fyShort = normText(activeFyShort);
  if (fyShort && normDoc.endsWith(`/${fyShort}`)) return true;
  const activeFull = normalizeFyLabel(fyShort);
  if (explicitFy && explicitFy.trim()) {
    return normalizeFyLabel(explicitFy) === activeFull;
  }
  if (docDate) {
    const resolved = tryResolveFinancialYearFromDate(docDate);
    return Boolean(resolved && normalizeFyLabel(resolved) === activeFull);
  }
  return false;
}

function extractDocSerialCandidates(docNo?: string | null): number[] {
  const s = normText(docNo);
  if (!s) return [];
  const nums: number[] = [];
  const primary = extractTrailingSerialNumber(s);
  if (primary > 0) nums.push(primary);

  const withoutFy = s.replace(/\/\d{2}\s*[-–/]\s*\d{2}\s*$/, '');
  const tokens = withoutFy.split(/[\/\-\s]+/);
  for (const tok of tokens) {
    if (/^\d+$/.test(tok)) {
      const n = parseInt(tok, 10);
      if (Number.isFinite(n) && n > 0 && n < 1000000 && !nums.includes(n)) {
        nums.push(n);
      }
    }
  }
  return nums;
}

function parsePrefixAndSerialQuery(q: string): { prefix: string; serial: number } | null {
  const clean = normText(q);
  if (!clean) return null;
  if (/^\d+$/.test(clean)) {
    const serial = parseInt(clean, 10);
    return Number.isFinite(serial) && serial > 0 ? { prefix: '', serial } : null;
  }
  const serialWithFy = clean.match(/^0*(\d+)\s*[\/\-]\s*\d{2}\s*[-–/]\s*\d{2}$/);
  if (serialWithFy) {
    const serial = parseInt(serialWithFy[1], 10);
    if (Number.isFinite(serial) && serial > 0) return { prefix: '', serial };
  }
  const m = clean.match(/^((?:(?:CRN|DRN)[\/\-])?[A-Z]{2,5})[\/\-]0*(\d+)$/);
  if (m) {
    const serial = parseInt(m[2], 10);
    if (Number.isFinite(serial) && serial > 0) {
      return { prefix: m[1].replace(/[^A-Z0-9]/g, ''), serial };
    }
  }
  return null;
}

export interface CnRecallMatch {
  cnRecord?: ConsignmentNote;
  docketRecord?: LogisticsDocket;
  lorryHireRecord?: LorryHire;
  staffRecord?: StaffCommissionEntry;
  invoiceRecord?: Invoice;
  logiInvoiceRecord?: LogisticsInvoice;
  source: 'state' | 'idb';
}

export function findBestCnRecallMatch(params: {
  query: string;
  activeBranchShort?: string;
  activeFy?: string;
  consignments: ConsignmentNote[];
  dockets?: LogisticsDocket[];
  divisionMode?: BusinessMode;
}): { cnRecord?: ConsignmentNote; docketRecord?: LogisticsDocket } | null {
  const q = normText(params.query);
  if (!q) return null;

  const activeFyShort = getFyShortCode(params.activeFy || 'FY 2026-27');
  const activeBranch = normText(params.activeBranchShort || 'KOL').replace(/[^A-Z0-9]/g, '').slice(0, 3);
  const divisionMode = params.divisionMode || 'FTL';
  const parsedQuery = parsePrefixAndSerialQuery(q);

  if (divisionMode === 'FTL') {
    let best: { item: ConsignmentNote; score: number } | null = null;
    for (const cn of params.consignments) {
      const cnNoNorm = normText(cn.cnNo);
      const refNorm = normText(cn.refCnNo);
      const inBranch = matchesBranchScope(cn.cnNo, cn.branchShort, cn.billedAtBranch, cn.branchCode, activeBranch);
      const inFy = matchesFyScope(cn.cnNo, cn.financialYear, cn.cnDate, activeFyShort);
      const scopeBonus = (inBranch ? 40 : 0) + (inFy ? 20 : 0);

      let baseScore = 0;
      if (cnNoNorm === q) {
        baseScore = 1000;
      } else if (refNorm && refNorm === q) {
        baseScore = 900;
      } else if (cnNoNorm.replace(/[\s\-\/]/g, '') === q.replace(/[\s\-\/]/g, '')) {
        baseScore = 800;
      } else if (parsedQuery) {
        const serials = extractDocSerialCandidates(cnNoNorm);
        if (serials.includes(parsedQuery.serial)) {
          if (parsedQuery.prefix) {
            const docPref = extractBranchPrefix(cnNoNorm, cn.billedAtBranch, cn.branchCode);
            if (docPref === parsedQuery.prefix || cnNoNorm.replace(/[^A-Z0-9]/g, '').startsWith(parsedQuery.prefix)) {
              baseScore = 700;
            }
          } else {
            baseScore = 600;
          }
        }
      }

      if (baseScore > 0) {
        const score = baseScore + scopeBonus;
        if (
          !best ||
          score > best.score ||
          (score === best.score && (cn.cnDate || '').localeCompare(best.item.cnDate || '') > 0)
        ) {
          best = { item: cn, score };
        }
      }
    }
    return best ? { cnRecord: best.item } : null;
  }

  const dockets = params.dockets || [];
  let bestDocket: { item: LogisticsDocket; score: number } | null = null;
  for (const dk of dockets) {
    const dkNorm = normText(dk.docketNo);
    const inBranch = matchesBranchScope(dk.docketNo, undefined, dk.billedAtBranch, dk.originBranch, activeBranch);
    const inFy = matchesFyScope(dk.docketNo, dk.financialYear, dk.docketDate, activeFyShort);
    const scopeBonus = (inBranch ? 40 : 0) + (inFy ? 20 : 0);

    let baseScore = 0;
    if (dkNorm === q) {
      baseScore = 1000;
    } else if (dkNorm.replace(/[\s\-\/]/g, '') === q.replace(/[\s\-\/]/g, '')) {
      baseScore = 800;
    } else if (parsedQuery) {
      const serials = extractDocSerialCandidates(dkNorm);
      if (serials.includes(parsedQuery.serial)) {
        if (parsedQuery.prefix) {
          const docPref = extractBranchPrefix(dkNorm, dk.billedAtBranch, dk.originBranch);
          if (docPref === parsedQuery.prefix || dkNorm.replace(/[^A-Z0-9]/g, '').startsWith(parsedQuery.prefix)) {
            baseScore = 700;
          }
        } else {
          baseScore = 600;
        }
      }
    }

    if (baseScore > 0) {
      const score = baseScore + scopeBonus;
      if (
        !bestDocket ||
        score > bestDocket.score ||
        (score === bestDocket.score && (dk.docketDate || '').localeCompare(bestDocket.item.docketDate || '') > 0)
      ) {
        bestDocket = { item: dk, score };
      }
    }
  }
  return bestDocket ? { docketRecord: bestDocket.item } : null;
}

export async function recallCnWithIdbFallback(params: {
  query: string;
  activeBranchShort?: string;
  activeFy?: string;
  consignments: ConsignmentNote[];
  dockets?: LogisticsDocket[];
  lorryHires?: LorryHire[];
  staffCommissions?: StaffCommissionEntry[];
  invoices?: Invoice[];
  logisticsInvoices?: LogisticsInvoice[];
  divisionMode?: BusinessMode;
}): Promise<CnRecallMatch | null> {
  const divisionMode = params.divisionMode || 'FTL';
  const stateMatch = findBestCnRecallMatch({
    query: params.query,
    activeBranchShort: params.activeBranchShort,
    activeFy: params.activeFy,
    consignments: params.consignments,
    dockets: params.dockets,
    divisionMode,
  });

  let idbData: Record<string, unknown[]> | null = null;
  let source: 'state' | 'idb' = 'state';
  let resolvedMatch = stateMatch;

  if (!resolvedMatch) {
    idbData = await loadAllCollectionsFromIdb().catch(() => ({}));
    const idbConsignments = Array.isArray(idbData.consignments)
      ? (idbData.consignments as ConsignmentNote[])
      : [];
    const idbDockets = Array.isArray(idbData.logistics_dockets)
      ? (idbData.logistics_dockets as LogisticsDocket[])
      : [];
    resolvedMatch = findBestCnRecallMatch({
      query: params.query,
      activeBranchShort: params.activeBranchShort,
      activeFy: params.activeFy,
      consignments: idbConsignments.length > 0 ? idbConsignments : params.consignments,
      dockets: idbDockets.length > 0 ? idbDockets : params.dockets,
      divisionMode,
    });
    if (!resolvedMatch) return null;
    source = 'idb';
  }

  const docNo = resolvedMatch.cnRecord?.cnNo || resolvedMatch.docketRecord?.docketNo || '';
  const docKey = normalizePartyMatchKey(docNo);

  const allHires = [
    ...(params.lorryHires || []),
    ...(Array.isArray(idbData?.lorry_hires) ? (idbData?.lorry_hires as LorryHire[]) : []),
  ];
  const allStaff = [
    ...(params.staffCommissions || []),
    ...(Array.isArray(idbData?.staff_commissions)
      ? (idbData?.staff_commissions as StaffCommissionEntry[])
      : []),
  ];
  const allInvoices = [
    ...(params.invoices || []),
    ...(Array.isArray(idbData?.invoices) ? (idbData?.invoices as Invoice[]) : []),
  ];
  const allLogiInvoices = [
    ...(params.logisticsInvoices || []),
    ...(Array.isArray(idbData?.logistics_invoices)
      ? (idbData?.logistics_invoices as LogisticsInvoice[])
      : []),
  ];

  const lorryHireRecord = docKey
    ? allHires.find((lh) => normalizePartyMatchKey(lh.cnNo) === docKey)
    : undefined;
  const staffRecord = docKey
    ? allStaff.find((sc) => normalizePartyMatchKey(sc.challanNo) === docKey)
    : undefined;

  let invoiceRecord: Invoice | undefined;
  let logiInvoiceRecord: LogisticsInvoice | undefined;

  if (resolvedMatch.cnRecord) {
    const cn = resolvedMatch.cnRecord;
    invoiceRecord =
      (cn.invoiceId ? allInvoices.find((inv) => inv.id === cn.invoiceId) : undefined) ||
      allInvoices.find((inv) =>
        (inv.consignmentRows || []).some((r) => normalizePartyMatchKey(r.cnNo) === docKey)
      );
  } else if (resolvedMatch.docketRecord) {
    const dk = resolvedMatch.docketRecord;
    logiInvoiceRecord =
      (dk.invoiceId ? allLogiInvoices.find((inv) => inv.id === dk.invoiceId) : undefined) ||
      allLogiInvoices.find(
        (inv) =>
          normalizePartyMatchKey(inv.linkedDocNo) === docKey ||
          (inv.docketRows || []).some((r) => normalizePartyMatchKey(r.docketNo) === docKey)
      );
  }

  return {
    cnRecord: resolvedMatch.cnRecord,
    docketRecord: resolvedMatch.docketRecord,
    lorryHireRecord,
    staffRecord,
    invoiceRecord,
    logiInvoiceRecord,
    source,
  };
}

export function findBestInvoiceRecallMatch(params: {
  query: string;
  activeBranchPrefix?: string;
  activeFy?: string;
  invoices: Invoice[];
  preferredDocKind?: 'Tax Invoice' | 'Credit Note' | 'Debit Note';
}): Invoice | null {
  const q = normText(params.query);
  if (!q) return null;

  const activeFyShort = getFyShortCode(params.activeFy || 'FY 2026-27');
  const activeBranch = normText(params.activeBranchPrefix || 'KOL').replace(/[^A-Z0-9]/g, '').slice(0, 3);
  const parsedQuery = parsePrefixAndSerialQuery(q);

  let best: { item: Invoice; score: number } | null = null;
  for (const inv of params.invoices) {
    const invNoNorm = normText(inv.invoiceNo);
    const billIdNorm = normText(inv.billId);
    const inBranch = matchesBranchScope(inv.invoiceNo, undefined, inv.billedAtBranch, inv.branchCode, activeBranch);
    const inFy = matchesFyScope(inv.invoiceNo, inv.financialYear, inv.invoiceDate, activeFyShort);
    const docKind = inv.docKind || 'Tax Invoice';
    const kindBonus =
      params.preferredDocKind && docKind === params.preferredDocKind
        ? 30
        : docKind === 'Tax Invoice'
          ? 10
          : 0;
    const scopeBonus = (inBranch ? 40 : 0) + (inFy ? 20 : 0) + kindBonus;

    let baseScore = 0;
    if (invNoNorm === q) {
      baseScore = 1000;
    } else if (billIdNorm && billIdNorm === q) {
      baseScore = 900;
    } else if (invNoNorm.replace(/[\s\-\/]/g, '') === q.replace(/[\s\-\/]/g, '')) {
      baseScore = 820;
    } else if (parsedQuery) {
      const billNum = /^\d+$/.test(billIdNorm) ? parseInt(billIdNorm, 10) : 0;
      const serials = extractDocSerialCandidates(invNoNorm);
      const numMatches = billNum === parsedQuery.serial || serials.includes(parsedQuery.serial);
      if (numMatches) {
        if (parsedQuery.prefix) {
          const docPref = extractBranchPrefix(invNoNorm, inv.billedAtBranch, inv.branchCode);
          const cleanPref = parsedQuery.prefix.replace(/^(CRN|DRN)/, '');
          if (
            docPref === cleanPref ||
            invNoNorm.replace(/[^A-Z0-9]/g, '').startsWith(parsedQuery.prefix)
          ) {
            baseScore = 720;
          }
        } else {
          baseScore = 620;
        }
      }
    }

    if (baseScore > 0) {
      const score = baseScore + scopeBonus;
      if (
        !best ||
        score > best.score ||
        (score === best.score && (inv.invoiceDate || '').localeCompare(best.item.invoiceDate || '') > 0)
      ) {
        best = { item: inv, score };
      }
    }
  }

  return best ? best.item : null;
}

export async function recallInvoiceWithIdbFallback(params: {
  query: string;
  activeBranchPrefix?: string;
  activeFy?: string;
  invoices: Invoice[];
  preferredDocKind?: 'Tax Invoice' | 'Credit Note' | 'Debit Note';
}): Promise<{ invoice: Invoice; source: 'state' | 'idb' } | null> {
  const fromState = findBestInvoiceRecallMatch(params);
  if (fromState) {
    return { invoice: fromState, source: 'state' };
  }
  const idbData = await loadAllCollectionsFromIdb().catch(() => ({} as Record<string, unknown[]>));
  const idbInvoices = Array.isArray(idbData.invoices) ? (idbData.invoices as Invoice[]) : [];
  if (idbInvoices.length === 0) return null;
  const fromIdb = findBestInvoiceRecallMatch({
    ...params,
    invoices: idbInvoices,
  });
  return fromIdb ? { invoice: fromIdb, source: 'idb' } : null;
}
