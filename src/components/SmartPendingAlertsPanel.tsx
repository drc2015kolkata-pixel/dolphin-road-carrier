import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ClipboardCheck,
  FilePlus2,
  Search,
  Truck,
} from 'lucide-react';
import { ConsignmentNote, Invoice, LorryHire } from '../types/erp';
import { formatDateDDMMYYYY, formatINR } from '../lib/formatters';
import {
  computeSmartPendingAlerts,
  PendingBillingAlertItem,
  PendingPodAlertItem,
} from '../lib/pendingAlertsEngine';

type PendingTabKey = 'pendingChallan' | 'pendingPod' | 'pendingBilling';

interface SmartPendingAlertsPanelProps {
  consignments: ConsignmentNote[];
  lorryHires: LorryHire[];
  invoices: Invoice[];
  onCreateChallanForCn?: (cn: ConsignmentNote) => void;
  onOpenPodForItem?: (item: PendingPodAlertItem) => void;
  onGenerateBillForCn?: (cn: ConsignmentNote) => void;
}

export const SmartPendingAlertsPanel: React.FC<SmartPendingAlertsPanelProps> = ({
  consignments,
  lorryHires,
  invoices,
  onCreateChallanForCn,
  onOpenPodForItem,
  onGenerateBillForCn,
}) => {
  const [activeTab, setActiveTab] = useState<PendingTabKey>('pendingChallan');
  const [search, setSearch] = useState('');

  const alerts = useMemo(
    () =>
      computeSmartPendingAlerts({
        consignments,
        lorryHires,
        invoices,
      }),
    [consignments, lorryHires, invoices]
  );

  const q = search.trim().toLowerCase();

  const filteredChallan = useMemo(() => {
    if (!q) return alerts.pendingChallan;
    return alerts.pendingChallan.filter((cn) =>
      `${cn.cnNo || ''} ${cn.consignorName || ''} ${cn.consigneeName || ''} ${cn.fromCity || ''} ${cn.toCity || ''}`
        .toLowerCase()
        .includes(q)
    );
  }, [alerts.pendingChallan, q]);

  const filteredPod = useMemo(() => {
    if (!q) return alerts.pendingPod;
    return alerts.pendingPod.filter((item) =>
      `${item.cnNo || ''} ${item.challanNo || ''} ${item.truckNo || ''} ${item.partyName || ''} ${item.route || ''}`
        .toLowerCase()
        .includes(q)
    );
  }, [alerts.pendingPod, q]);

  const filteredBilling = useMemo(() => {
    if (!q) return alerts.pendingBilling;
    return alerts.pendingBilling.filter((item: PendingBillingAlertItem) =>
      `${item.cnNo || ''} ${item.partyName || ''} ${item.truckNo || ''} ${item.route || ''}`
        .toLowerCase()
        .includes(q)
    );
  }, [alerts.pendingBilling, q]);

  const totalPendingCount =
    alerts.pendingChallan.length + alerts.pendingPod.length + alerts.pendingBilling.length;

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
      <div className="bg-gradient-to-r from-[#0D47A1] to-[#1565C0] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <AlertCircle className="w-4 h-4 text-amber-300 shrink-0" />
          <div>
            <h3 className="text-xs sm:text-sm font-extrabold tracking-tight">
              Smart Pending Operations Tracker ({totalPendingCount} Open Alerts)
            </h3>
            <p className="text-[10px] text-blue-100">
              Auto-filtered daily workflow queue: Pending Challan · Pending POD · Pending Billing
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1.5 bg-white/10 rounded-lg px-2 py-1">
          <Search className="w-3.5 h-3.5 text-blue-100 shrink-0" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter CN, Truck, Party..."
            className="bg-transparent text-white placeholder-blue-200 text-xs w-44 focus:outline-none"
          />
        </div>
      </div>

      {/* 3 Smart Auto-Filtered View Tabs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 border-b border-slate-200 bg-slate-50 text-xs">
        <button
          type="button"
          onClick={() => setActiveTab('pendingChallan')}
          className={`flex items-center justify-between px-4 py-2.5 font-bold border-b-2 transition-colors cursor-pointer ${
            activeTab === 'pendingChallan'
              ? 'border-[#0D47A1] bg-white text-[#0D47A1]'
              : 'border-transparent text-slate-600 hover:bg-slate-100'
          }`}
        >
          <span className="inline-flex items-center gap-1.5">
            <Truck className="w-3.5 h-3.5 text-amber-600" />
            <span>Pending Challan (No Truck)</span>
          </span>
          <span
            className={`px-2 py-0.5 rounded font-mono-num text-[11px] font-extrabold ${
              alerts.pendingChallan.length > 0
                ? 'bg-amber-100 text-amber-900'
                : 'bg-slate-200 text-slate-600'
            }`}
          >
            {alerts.pendingChallan.length}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('pendingPod')}
          className={`flex items-center justify-between px-4 py-2.5 font-bold border-b-2 transition-colors cursor-pointer ${
            activeTab === 'pendingPod'
              ? 'border-[#0D47A1] bg-white text-[#0D47A1]'
              : 'border-transparent text-slate-600 hover:bg-slate-100'
          }`}
        >
          <span className="inline-flex items-center gap-1.5">
            <ClipboardCheck className="w-3.5 h-3.5 text-blue-600" />
            <span>Pending POD (Missing Date)</span>
          </span>
          <span
            className={`px-2 py-0.5 rounded font-mono-num text-[11px] font-extrabold ${
              alerts.pendingPod.length > 0
                ? 'bg-blue-100 text-blue-900'
                : 'bg-slate-200 text-slate-600'
            }`}
          >
            {alerts.pendingPod.length}
          </span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('pendingBilling')}
          className={`flex items-center justify-between px-4 py-2.5 font-bold border-b-2 transition-colors cursor-pointer ${
            activeTab === 'pendingBilling'
              ? 'border-[#0D47A1] bg-white text-[#0D47A1]'
              : 'border-transparent text-slate-600 hover:bg-slate-100'
          }`}
        >
          <span className="inline-flex items-center gap-1.5">
            <FilePlus2 className="w-3.5 h-3.5 text-emerald-700" />
            <span>Pending Billing (POD Recd)</span>
          </span>
          <span
            className={`px-2 py-0.5 rounded font-mono-num text-[11px] font-extrabold ${
              alerts.pendingBilling.length > 0
                ? 'bg-emerald-100 text-emerald-900'
                : 'bg-slate-200 text-slate-600'
            }`}
          >
            {alerts.pendingBilling.length}
          </span>
        </button>
      </div>

      {/* Table Content */}
      <div className="max-h-72 overflow-auto">
        {activeTab === 'pendingChallan' && (
          filteredChallan.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-slate-500 flex items-center justify-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>All Bilties have a truck or Lorry Challan assigned.</span>
            </div>
          ) : (
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-slate-100 text-slate-700 sticky top-0">
                <tr>
                  <th className="px-3 py-2 font-bold">C/N No</th>
                  <th className="px-3 py-2 font-bold">Date</th>
                  <th className="px-3 py-2 font-bold">Party / Consignor</th>
                  <th className="px-3 py-2 font-bold">Route</th>
                  <th className="px-3 py-2 font-bold text-right">Freight (₹)</th>
                  <th className="px-3 py-2 font-bold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredChallan.slice(0, 100).map((cn) => (
                  <tr key={cn.id} className="hover:bg-amber-50/40">
                    <td className="px-3 py-2 font-mono-num font-bold text-blue-800 whitespace-nowrap">
                      {cn.cnNo}
                    </td>
                    <td className="px-3 py-2 font-mono-num text-slate-600 whitespace-nowrap">
                      {formatDateDDMMYYYY(cn.cnDate)}
                    </td>
                    <td className="px-3 py-2 font-medium text-slate-800 max-w-[200px] truncate">
                      {cn.billingPartyName || cn.consignorName}
                    </td>
                    <td className="px-3 py-2 text-slate-600 whitespace-nowrap">
                      {cn.fromCity} → {cn.toCity}
                    </td>
                    <td className="px-3 py-2 font-mono-num font-bold text-right text-slate-900">
                      ₹ {formatINR(cn.totalFreight)}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {onCreateChallanForCn && (
                        <button
                          type="button"
                          onClick={() => onCreateChallanForCn(cn)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold cursor-pointer"
                        >
                          <Truck className="w-3 h-3" />
                          <span>Assign Challan</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        )}

        {activeTab === 'pendingPod' && (
          filteredPod.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-slate-500 flex items-center justify-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>All dispatched trips have POD receive dates recorded.</span>
            </div>
          ) : (
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-slate-100 text-slate-700 sticky top-0">
                <tr>
                  <th className="px-3 py-2 font-bold">C/N No</th>
                  <th className="px-3 py-2 font-bold">Challan / Date</th>
                  <th className="px-3 py-2 font-bold">Truck No</th>
                  <th className="px-3 py-2 font-bold">Party / Owner</th>
                  <th className="px-3 py-2 font-bold">Route</th>
                  <th className="px-3 py-2 font-bold text-right">Hire / Frt (₹)</th>
                  <th className="px-3 py-2 font-bold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredPod.slice(0, 100).map((item) => (
                  <tr key={item.id} className="hover:bg-blue-50/40">
                    <td className="px-3 py-2 font-mono-num font-bold text-blue-800 whitespace-nowrap">
                      {item.cnNo}
                    </td>
                    <td className="px-3 py-2 font-mono-num text-slate-600 whitespace-nowrap">
                      {item.challanNo ? `${item.challanNo} · ` : ''}
                      {formatDateDDMMYYYY(item.cnDate)}
                    </td>
                    <td className="px-3 py-2 font-mono-num font-semibold text-slate-800 whitespace-nowrap">
                      {item.truckNo}
                    </td>
                    <td className="px-3 py-2 font-medium text-slate-800 max-w-[180px] truncate">
                      {item.partyName}
                    </td>
                    <td className="px-3 py-2 text-slate-600 whitespace-nowrap">{item.route}</td>
                    <td className="px-3 py-2 font-mono-num font-bold text-right text-slate-900">
                      ₹ {formatINR(item.freightOrHire)}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {onOpenPodForItem && (
                        <button
                          type="button"
                          onClick={() => onOpenPodForItem(item)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0D47A1] hover:bg-blue-800 text-white text-[11px] font-bold cursor-pointer"
                        >
                          <ClipboardCheck className="w-3 h-3" />
                          <span>Update POD</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        )}

        {activeTab === 'pendingBilling' && (
          filteredBilling.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-slate-500 flex items-center justify-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>All POD-received consignments have Party Bills generated.</span>
            </div>
          ) : (
            <table className="w-full text-xs text-left border-collapse">
              <thead className="bg-slate-100 text-slate-700 sticky top-0">
                <tr>
                  <th className="px-3 py-2 font-bold">C/N No</th>
                  <th className="px-3 py-2 font-bold">POD Recd Date</th>
                  <th className="px-3 py-2 font-bold">Billing Party</th>
                  <th className="px-3 py-2 font-bold">Truck / Route</th>
                  <th className="px-3 py-2 font-bold text-right">Freight (₹)</th>
                  <th className="px-3 py-2 font-bold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredBilling.slice(0, 100).map((item) => (
                  <tr key={item.id} className="hover:bg-emerald-50/40">
                    <td className="px-3 py-2 font-mono-num font-bold text-blue-800 whitespace-nowrap">
                      {item.cnNo}
                    </td>
                    <td className="px-3 py-2 font-mono-num font-bold text-emerald-700 whitespace-nowrap">
                      {formatDateDDMMYYYY(item.podReceiveDate)}
                    </td>
                    <td className="px-3 py-2 font-medium text-slate-800 max-w-[200px] truncate">
                      {item.partyName}
                    </td>
                    <td className="px-3 py-2 text-slate-600 whitespace-nowrap">
                      {item.truckNo} · {item.route}
                    </td>
                    <td className="px-3 py-2 font-mono-num font-bold text-right text-slate-900">
                      ₹ {formatINR(item.totalFreight)}
                    </td>
                    <td className="px-3 py-2 text-right whitespace-nowrap">
                      {onGenerateBillForCn && (
                        <button
                          type="button"
                          onClick={() => onGenerateBillForCn(item.consignment)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold cursor-pointer"
                        >
                          <FilePlus2 className="w-3 h-3" />
                          <span>Generate Bill</span>
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        )}
      </div>
    </div>
  );
};
