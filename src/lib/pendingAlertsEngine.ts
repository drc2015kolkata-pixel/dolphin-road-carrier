import { ConsignmentNote, Invoice, LorryHire } from '../types/erp';
import {
  dedupeAndSortConsignments,
  dedupeAndSortInvoices,
  dedupeAndSortLorryHires,
  normalizeDocNoKey,
} from './dedupeAndSort';
import { getChallanLinkedCnList } from './foxproRelationalEngine';

export interface PendingPodAlertItem {
  id: string;
  cnNo: string;
  cnDate: string;
  truckNo: string;
  route: string;
  partyName: string;
  freightOrHire: number;
  challanNo?: string;
  consignment?: ConsignmentNote;
  lorryHire?: LorryHire;
}

export interface PendingBillingAlertItem {
  id: string;
  cnNo: string;
  cnDate: string;
  partyName: string;
  route: string;
  truckNo: string;
  podReceiveDate: string;
  totalFreight: number;
  consignment: ConsignmentNote;
  lorryHire?: LorryHire;
}

export interface SmartPendingAlertsResult {
  pendingChallan: ConsignmentNote[];
  pendingPod: PendingPodAlertItem[];
  pendingBilling: PendingBillingAlertItem[];
  hiresByCnKey: Map<string, LorryHire>;
  billedCnKeys: Set<string>;
}

export function isUnassignedTruck(truckNo?: string | null): boolean {
  const clean = String(truckNo || '').trim().toUpperCase();
  return !clean || clean === '-' || clean === 'NA' || clean === 'N/A' || clean === 'UNASSIGNED';
}

export function computeSmartPendingAlerts(params: {
  consignments: ConsignmentNote[];
  lorryHires: LorryHire[];
  invoices: Invoice[];
}): SmartPendingAlertsResult {
  const uniqueCns = dedupeAndSortConsignments(params.consignments || [], 'asc');
  const uniqueHires = dedupeAndSortLorryHires(params.lorryHires || [], 'asc');
  const uniqueInvs = dedupeAndSortInvoices(params.invoices || [], 'asc');

  const hiresByCnKey = new Map<string, LorryHire>();
  for (const lh of uniqueHires) {
    const linked = getChallanLinkedCnList(lh);
    for (const cnStr of linked) {
      const k = normalizeDocNoKey(cnStr);
      if (!k) continue;
      const existing = hiresByCnKey.get(k);
      if (
        !existing ||
        (lh.podReceived && !existing.podReceived) ||
        Number(lh.hireAmount || 0) > Number(existing.hireAmount || 0)
      ) {
        hiresByCnKey.set(k, lh);
      }
    }
  }

  const billedCnKeys = new Set<string>();
  const invoiceIds = new Set<string>();
  for (const inv of uniqueInvs) {
    if (inv.id) invoiceIds.add(inv.id);
    for (const row of inv.consignmentRows || []) {
      const k = normalizeDocNoKey(row.cnNo);
      if (k) billedCnKeys.add(k);
    }
  }

  const isCnAlreadyBilled = (cn: ConsignmentNote, cnKey: string): boolean => {
    if (cn.billed) return true;
    if (cn.invoiceId && invoiceIds.has(cn.invoiceId)) return true;
    return cnKey ? billedCnKeys.has(cnKey) : false;
  };

  const pendingChallan: ConsignmentNote[] = [];
  const pendingPod: PendingPodAlertItem[] = [];
  const pendingBilling: PendingBillingAlertItem[] = [];
  const seenPodCnKeys = new Set<string>();

  for (const cn of uniqueCns) {
    const k = normalizeDocNoKey(cn.cnNo);
    const linkedHire = k ? hiresByCnKey.get(k) : undefined;
    const hasTruckOnCn = !isUnassignedTruck(cn.truckNo);
    const hasChallan = Boolean(linkedHire);

    // 1. Pending Challan: Bilty created, truck not yet assigned (and no Challan links it)
    if (!hasChallan && !hasTruckOnCn) {
      pendingChallan.push(cn);
      continue;
    }

    const podDone = Boolean(linkedHire?.podReceived && linkedHire?.podReceiveDate);

    // 2. Pending POD: Dispatched (has Challan or Truck assigned), POD receive date missing
    if (!podDone) {
      if (k) seenPodCnKeys.add(k);
      pendingPod.push({
        id: linkedHire?.id || cn.id,
        cnNo: cn.cnNo,
        cnDate: linkedHire?.cnDate || cn.cnDate,
        truckNo: (linkedHire?.truckNo && !isUnassignedTruck(linkedHire.truckNo)
          ? linkedHire.truckNo
          : cn.truckNo) || '-',
        route: `${cn.fromCity || linkedHire?.fromCity || '-'} -> ${cn.toCity || linkedHire?.toCity || '-'}`,
        partyName: cn.billingPartyName || cn.consignorName || cn.consigneeName || '-',
        freightOrHire: Number(linkedHire?.hireAmount || cn.totalFreight || 0),
        challanNo: linkedHire?.receiptChallanNo,
        consignment: cn,
        lorryHire: linkedHire,
      });
      continue;
    }

    // 3. Pending Billing: POD received, Party Bill not yet generated
    if (!isCnAlreadyBilled(cn, k)) {
      pendingBilling.push({
        id: cn.id,
        cnNo: cn.cnNo,
        cnDate: cn.cnDate,
        partyName: cn.billingPartyName || cn.consignorName || cn.consigneeName || '-',
        route: `${cn.fromCity || '-'} -> ${cn.toCity || '-'}`,
        truckNo: cn.truckNo || linkedHire?.truckNo || '-',
        podReceiveDate: linkedHire?.podReceiveDate || '',
        totalFreight: Number(cn.totalFreight || 0),
        consignment: cn,
        lorryHire: linkedHire,
      });
    }
  }

  // Also include standalone Challans (imported from CHALLAN.DBF without a matching CNBOOK row yet) missing POD
  for (const lh of uniqueHires) {
    const podDone = Boolean(lh.podReceived && lh.podReceiveDate);
    if (podDone) continue;
    const k = normalizeDocNoKey(lh.cnNo);
    if (k && seenPodCnKeys.has(k)) continue;
    if (k) seenPodCnKeys.add(k);
    pendingPod.push({
      id: lh.id,
      cnNo: lh.cnNo,
      cnDate: lh.cnDate || '',
      truckNo: lh.truckNo || '-',
      route: `${lh.fromCity || '-'} -> ${lh.toCity || '-'}`,
      partyName: lh.ownerName || lh.brokerName || '-',
      freightOrHire: Number(lh.hireAmount || 0),
      challanNo: lh.receiptChallanNo,
      lorryHire: lh,
    });
  }

  return {
    pendingChallan,
    pendingPod,
    pendingBilling,
    hiresByCnKey,
    billedCnKeys,
  };
}
