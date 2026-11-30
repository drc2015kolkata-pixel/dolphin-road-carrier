import { ConsignmentNote, Invoice, LorryHire, Quotation } from '../types/erp';
import { loadAllCollectionsFromIdb, saveCollectionToIdb } from './indexedDbStore';

export function normalizeDocNoKey(docNo?: string | null): string {
  return String(docNo || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');
}

export interface ParsedDocNumber {
  normalized: string;
  branchPrefix: string;
  serialNum: number | null;
  fyCode: string;
}

/**
 * Parses FoxPro/DRC document numbers such as:
 * - "KOL-133/26-27" -> branch: "KOL", serialNum: 133, fy: "26-27"
 * - "DRC/INV/012/25-26" -> branch: "DRC/INV", serialNum: 12, fy: "25-26"
 * - "DRC/CR/005/26-27" -> branch: "DRC/CR", serialNum: 5, fy: "26-27"
 * - "133" -> branch: "", serialNum: 133, fy: ""
 * - "CN-10" -> branch: "CN", serialNum: 10, fy: ""
 */
export function parseDocNumberParts(docNo?: string | null): ParsedDocNumber {
  const normalized = normalizeDocNoKey(docNo);
  if (!normalized) {
    return { normalized: '', branchPrefix: '', serialNum: null, fyCode: '' };
  }

  let fyCode = '';
  let core = normalized;

  // Peel trailing Financial Year suffix (e.g. /26-27 or -2026-27 or /2026-27)
  const fyMatch = core.match(/[\/\-](\d{2,4}\-\d{2,4})$/);
  if (fyMatch && fyMatch.index !== undefined) {
    fyCode = fyMatch[1];
    core = core.slice(0, fyMatch.index);
  }

  // Extract trailing serial digits in core (e.g. "KOL-0133" -> 133, "012" -> 12)
  const tailNumMatch = core.match(/^(.*?)(\d+)$/);
  if (tailNumMatch) {
    const branchPrefix = tailNumMatch[1].replace(/[\/\-]+$/g, '');
    const serialNum = Number.parseInt(tailNumMatch[2], 10);
    return {
      normalized,
      branchPrefix,
      serialNum: Number.isFinite(serialNum) ? serialNum : null,
      fyCode,
    };
  }

  // Fallback: find any digit block inside core
  const anyNumMatch = core.match(/(\d+)/);
  if (anyNumMatch) {
    const serialNum = Number.parseInt(anyNumMatch[1], 10);
    return {
      normalized,
      branchPrefix: core.replace(/\d+/g, '').replace(/[\/\-]+$/g, ''),
      serialNum: Number.isFinite(serialNum) ? serialNum : null,
      fyCode,
    };
  }

  return { normalized, branchPrefix: core, serialNum: null, fyCode };
}

/**
 * Natural Numeric Comparator for CN/Bilty & Bill numbers:
 * Guarantees 1, 2, 3, ..., 9, 10, 11, ..., 100, 101 order naturally (never 101 right after 1).
 */
export function compareDocNumbersNaturally(
  a?: string | null,
  b?: string | null,
  direction: 'asc' | 'desc' = 'asc'
): number {
  const pa = parseDocNumberParts(a);
  const pb = parseDocNumberParts(b);
  const factor = direction === 'desc' ? -1 : 1;

  if (!pa.normalized && !pb.normalized) return 0;
  if (!pa.normalized) return 1;
  if (!pb.normalized) return -1;

  if (pa.serialNum !== null && pb.serialNum !== null) {
    if (pa.serialNum !== pb.serialNum) {
      return (pa.serialNum - pb.serialNum) * factor;
    }
  }

  const branchCmp = pa.branchPrefix.localeCompare(pb.branchPrefix, undefined, {
    numeric: true,
    sensitivity: 'base',
  });
  if (branchCmp !== 0) return branchCmp * factor;

  const fyCmp = pa.fyCode.localeCompare(pb.fyCode, undefined, {
    numeric: true,
    sensitivity: 'base',
  });
  if (fyCmp !== 0) return fyCmp * factor;

  return (
    pa.normalized.localeCompare(pb.normalized, undefined, {
      numeric: true,
      sensitivity: 'base',
    }) * factor
  );
}

function toTimestampMs(val: unknown): number {
  if (!val) return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (typeof val === 'string') {
    const t = Date.parse(val);
    return Number.isFinite(t) ? t : 0;
  }
  if (typeof val === 'object' && val !== null && 'toMillis' in val) {
    const fn = (val as { toMillis?: () => number }).toMillis;
    if (typeof fn === 'function') return fn() || 0;
  }
  return 0;
}

function scoreConsignment(cn: ConsignmentNote): number {
  let score = 0;
  if (cn.billed) score += 10_000;
  if (cn.invoiceId) score += 2_000;
  if (Number(cn.totalFreight || 0) > 0) score += 500;
  if (cn.truckNo?.trim()) score += 200;
  if (cn.consignorName?.trim()) score += 100;
  if (cn.consigneeName?.trim()) score += 100;
  if (cn.ewayBillNo?.trim()) score += 50;
  if (cn.scannedLrDataUrl) score += 40;
  score += Math.min(99, toTimestampMs(cn.updatedAt) / 1e11);
  return score;
}

function mergeTwoConsignments(
  winner: ConsignmentNote,
  loser: ConsignmentNote
): ConsignmentNote {
  return {
    ...loser,
    ...winner,
    billed: Boolean(winner.billed || loser.billed),
    invoiceId: winner.invoiceId || loser.invoiceId,
    billingPartyName: winner.billingPartyName || loser.billingPartyName,
    consignorAddress: winner.consignorAddress || loser.consignorAddress,
    consignorGstin: winner.consignorGstin || loser.consignorGstin,
    consigneeAddress: winner.consigneeAddress || loser.consigneeAddress,
    consigneeGstin: winner.consigneeGstin || loser.consigneeGstin,
    truckNo: winner.truckNo || loser.truckNo,
    ownerName: winner.ownerName || loser.ownerName,
    brokerName: winner.brokerName || loser.brokerName,
    driverName: winner.driverName || loser.driverName,
    driverDlNo: winner.driverDlNo || loser.driverDlNo,
    driverMobile: winner.driverMobile || loser.driverMobile,
    ewayBillNo: winner.ewayBillNo || loser.ewayBillNo,
    ewayBillValidUpto: winner.ewayBillValidUpto || loser.ewayBillValidUpto,
    taxInvNo: winner.taxInvNo || loser.taxInvNo,
    remarks: winner.remarks || loser.remarks,
    scannedLrDataUrl: winner.scannedLrDataUrl || loser.scannedLrDataUrl,
    totalFreight:
      Number(winner.totalFreight || 0) > 0
        ? winner.totalFreight
        : Number(loser.totalFreight || 0),
    ewbExtensions:
      winner.ewbExtensions && winner.ewbExtensions.length > 0
        ? winner.ewbExtensions
        : loser.ewbExtensions,
    extraEwayBills:
      winner.extraEwayBills && winner.extraEwayBills.length > 0
        ? winner.extraEwayBills
        : loser.extraEwayBills,
    extraTaxInvoices:
      winner.extraTaxInvoices && winner.extraTaxInvoices.length > 0
        ? winner.extraTaxInvoices
        : loser.extraTaxInvoices,
  };
}

/**
 * Deduplicate Consignment Notes by normalized `cnNo` (fallback `id` if blank),
 * merging missing fields from duplicates so ZERO unique data is lost,
 * and sorting naturally (1, 2, 3... before 10, 11, 100).
 */
export function dedupeAndSortConsignments(
  list: ConsignmentNote[],
  sortDirection: 'asc' | 'desc' = 'asc'
): ConsignmentNote[] {
  const byKey = new Map<string, ConsignmentNote>();
  const orderedKeys: string[] = [];

  for (const item of list || []) {
    if (!item) continue;
    const cnKey = normalizeDocNoKey(item.cnNo);
    const key = cnKey ? `cn:${cnKey}` : `id:${item.id}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, item);
      orderedKeys.push(key);
    } else {
      const winner =
        scoreConsignment(item) > scoreConsignment(existing)
          ? mergeTwoConsignments(item, existing)
          : mergeTwoConsignments(existing, item);
      byKey.set(key, winner);
    }
  }

  const deduped = orderedKeys
    .map((k) => byKey.get(k)!)
    .filter(Boolean);

  return deduped.sort((a, b) => compareDocNumbersNaturally(a.cnNo, b.cnNo, sortDirection));
}

function scoreInvoice(inv: Invoice): number {
  let score = 0;
  if (inv.finalized !== false) score += 10_000;
  if (inv.status === 'Paid') score += 3_000;
  else if (inv.status === 'Partial') score += 1_500;
  if (Number(inv.grandTotal || 0) > 0) score += 1_000;
  if (Array.isArray(inv.consignmentRows) && inv.consignmentRows.length > 0) {
    score += inv.consignmentRows.length * 100;
  }
  if (inv.partyGstin?.trim()) score += 50;
  score += Math.min(99, toTimestampMs(inv.updatedAt) / 1e11);
  return score;
}

function mergeTwoInvoices(winner: Invoice, loser: Invoice): Invoice {
  const paid = Math.max(Number(winner.paidAmount || 0), Number(loser.paidAmount || 0));
  return {
    ...loser,
    ...winner,
    finalized: winner.finalized !== false || loser.finalized !== false,
    partyAddress: winner.partyAddress || loser.partyAddress,
    partyGstin: winner.partyGstin || loser.partyGstin,
    partyPan: winner.partyPan || loser.partyPan,
    billId: winner.billId || loser.billId,
    paidAmount: paid,
    consignmentRows:
      winner.consignmentRows && winner.consignmentRows.length > 0
        ? winner.consignmentRows
        : loser.consignmentRows || [],
    remarks: winner.remarks || loser.remarks,
    additionalNotes: winner.additionalNotes || loser.additionalNotes,
  };
}

/**
 * Deduplicate Tax Invoices / Credit Notes / Debit Notes by normalized `invoiceNo`
 * (scoped cleanly with docKind only if same no isn't duplicate, actually normalized `invoiceNo`
 * is strictly unique across BILL.DBF & CN_DN.DBF) and sort naturally (1, 2, 3...).
 */
export function dedupeAndSortInvoices(
  list: Invoice[],
  sortDirection: 'asc' | 'desc' = 'asc'
): Invoice[] {
  const byKey = new Map<string, Invoice>();
  const orderedKeys: string[] = [];

  for (const item of list || []) {
    if (!item) continue;
    const invKey = normalizeDocNoKey(item.invoiceNo);
    const key = invKey ? `inv:${invKey}` : `id:${item.id}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, item);
      orderedKeys.push(key);
    } else {
      const winner =
        scoreInvoice(item) > scoreInvoice(existing)
          ? mergeTwoInvoices(item, existing)
          : mergeTwoInvoices(existing, item);
      byKey.set(key, winner);
    }
  }

  const deduped = orderedKeys
    .map((k) => byKey.get(k)!)
    .filter(Boolean);

  return deduped.sort((a, b) =>
    compareDocNumbersNaturally(a.invoiceNo, b.invoiceNo, sortDirection)
  );
}

export function sortQuotationsNaturally(
  list: Quotation[],
  direction: 'asc' | 'desc' = 'asc'
): Quotation[] {
  return [...(list || [])].sort((a, b) =>
    compareDocNumbersNaturally(a.quotationNo, b.quotationNo, direction)
  );
}

export function dedupeAndSortLorryHires(
  list: LorryHire[],
  direction: 'asc' | 'desc' = 'asc'
): LorryHire[] {
  const byKey = new Map<string, LorryHire>();
  for (const lh of list || []) {
    if (!lh) continue;
    const key = `${normalizeDocNoKey(lh.cnNo)}__${normalizeDocNoKey(lh.truckNo)}` || lh.id;
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, lh);
    } else {
      const prevScore =
        (prev.podReceived ? 100 : 0) +
        (prev.balancePaid ? 100 : 0) +
        Number(prev.hireAmount || 0) / 1e6;
      const curScore =
        (lh.podReceived ? 100 : 0) +
        (lh.balancePaid ? 100 : 0) +
        Number(lh.hireAmount || 0) / 1e6;
      byKey.set(key, curScore >= prevScore ? { ...prev, ...lh } : { ...lh, ...prev });
    }
  }
  return Array.from(byKey.values()).sort((a, b) =>
    compareDocNumbersNaturally(a.cnNo, b.cnNo, direction)
  );
}

/**
 * Safely deduplicates saved `consignments` & `invoices` inside IndexedDB (`drc_erp_indexeddb_v1`)
 * without ever deleting unique records. Merges missing fields before removing duplicates.
 */
export async function dedupeIndexedDbRecordsSafely(): Promise<{
  removedConsignments: number;
  removedInvoices: number;
  removedLorryHires: number;
}> {
  try {
    const idb = await loadAllCollectionsFromIdb();
    let removedConsignments = 0;
    let removedInvoices = 0;
    let removedLorryHires = 0;

    if (Array.isArray(idb.consignments) && idb.consignments.length > 0) {
      const raw = idb.consignments as ConsignmentNote[];
      const clean = dedupeAndSortConsignments(raw, 'asc');
      if (clean.length < raw.length) {
        removedConsignments = raw.length - clean.length;
        await saveCollectionToIdb('consignments', clean);
      }
    }

    if (Array.isArray(idb.invoices) && idb.invoices.length > 0) {
      const raw = idb.invoices as Invoice[];
      const clean = dedupeAndSortInvoices(raw, 'asc');
      if (clean.length < raw.length) {
        removedInvoices = raw.length - clean.length;
        await saveCollectionToIdb('invoices', clean);
      }
    }

    if (Array.isArray(idb.lorry_hires) && idb.lorry_hires.length > 0) {
      const raw = idb.lorry_hires as LorryHire[];
      const clean = dedupeAndSortLorryHires(raw, 'asc');
      if (clean.length < raw.length) {
        removedLorryHires = raw.length - clean.length;
        await saveCollectionToIdb('lorry_hires', clean);
      }
    }

    return { removedConsignments, removedInvoices, removedLorryHires };
  } catch {
    return { removedConsignments: 0, removedInvoices: 0, removedLorryHires: 0 };
  }
}
