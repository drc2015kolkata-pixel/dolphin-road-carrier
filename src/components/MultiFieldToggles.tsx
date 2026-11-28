import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  Driver,
  EwbExtensionLog,
  ExtraEwayBill,
  ExtraTaxInvoice,
  KantaSlipRow,
  MultiDriverRow,
  MultiVehicleDetailRow,
  Vehicle,
} from '../types/erp';
import { formatINR, todayISO } from '../lib/formatters';

interface MultiNoYesToggleProps {
  label: string;
  value: boolean;
  onChange: (next: boolean) => void;
  summaryText?: string;
  accent?: 'blue' | 'amber' | 'emerald' | 'indigo';
  ariaLabel?: string;
}

const ACCENT_MAP: Record<NonNullable<MultiNoYesToggleProps['accent']>, string> = {
  blue: 'bg-[#0D47A1] text-white border-[#0D47A1]',
  amber: 'bg-amber-700 text-white border-amber-700',
  emerald: 'bg-emerald-700 text-white border-emerald-700',
  indigo: 'bg-indigo-700 text-white border-indigo-700',
};

export const MultiNoYesToggle: React.FC<MultiNoYesToggleProps> = ({
  label,
  value,
  onChange,
  summaryText,
  accent = 'blue',
  ariaLabel,
}) => {
  return (
    <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1.5 px-2 py-1 rounded border border-slate-200 bg-slate-50/90 text-[10px]">
      <div className="flex items-center gap-1.5 min-w-0">
        <span className="font-bold text-slate-700 truncate">{label}:</span>
        {summaryText && (
          <span className="font-mono-num font-bold text-blue-900 truncate">{summaryText}</span>
        )}
      </div>
      <div
        className="inline-flex rounded border border-slate-300 overflow-hidden bg-white shrink-0"
        role="group"
        aria-label={ariaLabel || label}
      >
        <button
          type="button"
          onClick={() => onChange(false)}
          className={`px-2 py-0.5 font-extrabold cursor-pointer transition-colors ${
            !value ? 'bg-slate-800 text-white' : 'bg-white text-slate-600 hover:bg-slate-100'
          }`}
        >
          NO
        </button>
        <button
          type="button"
          onClick={() => onChange(true)}
          className={`px-2 py-0.5 font-extrabold border-l border-slate-300 cursor-pointer transition-colors ${
            value ? ACCENT_MAP[accent] : 'bg-white text-slate-600 hover:bg-slate-100'
          }`}
        >
          YES
        </button>
      </div>
    </div>
  );
};

interface MultiVehicleRepeaterProps {
  rows: MultiVehicleDetailRow[];
  onChange: (next: MultiVehicleDetailRow[]) => void;
  vehicles?: Vehicle[];
  defaultHirePlaceholder?: string;
}

export const MultiVehicleRepeater: React.FC<MultiVehicleRepeaterProps> = ({
  rows,
  onChange,
  vehicles = [],
  defaultHirePlaceholder = 'Extra Hire ₹',
}) => {
  const totalExtraHire = rows.reduce((s, r) => s + (Number(r.hireAmount) || 0), 0);
  const listId = React.useId();

  return (
    <div className="mt-1.5 rounded-lg border border-blue-300 bg-blue-50/60 p-2.5 space-y-2 text-xs">
      <datalist id={listId}>
        {vehicles.map((v) => (
          <option key={v.id} value={v.truckNo} />
        ))}
      </datalist>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-extrabold text-[#0D47A1]">
            Additional / Transshipment Vehicles ({rows.length}/50)
          </span>
          {totalExtraHire > 0 && (
            <span className="px-2 py-0.5 rounded bg-emerald-100 border border-emerald-300 text-emerald-900 font-mono-num text-[10px] font-extrabold">
              Auto-Sum Extra Hire: ₹ {formatINR(totalExtraHire)}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() =>
            rows.length < 50 &&
            onChange([...rows, { truckNo: '', transshipmentPoint: '', hireAmount: 0 }])
          }
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0D47A1] hover:bg-blue-800 text-white text-[11px] font-bold cursor-pointer"
        >
          <Plus className="w-3 h-3" /> Add Vehicle
        </button>
      </div>
      <div className="space-y-1.5">
        {rows.map((row, idx) => (
          <div
            key={idx}
            className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 items-center bg-white p-1.5 rounded border border-blue-200"
          >
            <input
              type="text"
              list={listId}
              value={row.truckNo}
              onChange={(e) =>
                onChange(
                  rows.map((r, i) =>
                    i === idx ? { ...r, truckNo: e.target.value.toUpperCase() } : r
                  )
                )
              }
              placeholder={`Vehicle #${idx + 2} No (e.g. WB51B0800)`}
              className="sm:col-span-4 px-2 py-1 rounded border border-slate-300 font-mono-num uppercase"
            />
            <input
              type="text"
              value={row.transshipmentPoint || ''}
              onChange={(e) =>
                onChange(
                  rows.map((r, i) =>
                    i === idx ? { ...r, transshipmentPoint: e.target.value } : r
                  )
                )
              }
              placeholder="Transshipment Point / Border Hub"
              className="sm:col-span-4 px-2 py-1 rounded border border-slate-300"
            />
            <input
              type="number"
              step="0.01"
              min={0}
              value={row.hireAmount ?? 0}
              onChange={(e) =>
                onChange(
                  rows.map((r, i) =>
                    i === idx ? { ...r, hireAmount: Number(e.target.value || 0) } : r
                  )
                )
              }
              placeholder={defaultHirePlaceholder}
              className="sm:col-span-3 px-2 py-1 rounded border border-slate-300 font-mono-num text-right"
            />
            <button
              type="button"
              onClick={() => onChange(rows.filter((_, i) => i !== idx))}
              className="sm:col-span-1 inline-flex items-center justify-center p-1 text-red-600 hover:bg-red-50 rounded cursor-pointer"
              title="Remove vehicle row"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};

interface MultiDriverRepeaterProps {
  rows: MultiDriverRow[];
  onChange: (next: MultiDriverRow[]) => void;
  drivers?: Driver[];
}

export const MultiDriverRepeater: React.FC<MultiDriverRepeaterProps> = ({
  rows,
  onChange,
  drivers = [],
}) => {
  const listId = React.useId();

  return (
    <div className="mt-1.5 rounded-lg border border-indigo-300 bg-indigo-50/50 p-2.5 space-y-2 text-xs">
      <datalist id={listId}>
        {drivers.map((d) => (
          <option key={d.id} value={d.name} />
        ))}
      </datalist>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-extrabold text-indigo-950">
          Additional / Relief Drivers ({rows.length}/30)
        </span>
        <button
          type="button"
          onClick={() =>
            rows.length < 30 &&
            onChange([...rows, { name: '', mobile: '', dlNo: '', dlExpiry: '', aadhaarNo: '' }])
          }
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-indigo-700 hover:bg-indigo-800 text-white text-[11px] font-bold cursor-pointer"
        >
          <Plus className="w-3 h-3" /> Add Driver
        </button>
      </div>
      <div className="space-y-1.5">
        {rows.map((row, idx) => (
          <div
            key={idx}
            className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 items-center bg-white p-1.5 rounded border border-indigo-200"
          >
            <input
              type="text"
              list={listId}
              value={row.name}
              onChange={(e) => {
                const nameVal = e.target.value;
                const matched = drivers.find(
                  (d) => d.name.trim().toLowerCase() === nameVal.trim().toLowerCase()
                );
                onChange(
                  rows.map((r, i) =>
                    i === idx
                      ? {
                          ...r,
                          name: nameVal,
                          mobile: matched?.phone || r.mobile || '',
                          dlNo: matched?.dlNo || r.dlNo || '',
                          dlExpiry: matched?.dlExpiry || r.dlExpiry || '',
                          aadhaarNo: matched?.aadhaarNo || r.aadhaarNo || '',
                        }
                      : r
                  )
                );
              }}
              placeholder={`Driver #${idx + 2} Name`}
              className="sm:col-span-3 px-2 py-1 rounded border border-slate-300"
            />
            <input
              type="text"
              value={row.mobile || ''}
              onChange={(e) =>
                onChange(rows.map((r, i) => (i === idx ? { ...r, mobile: e.target.value } : r)))
              }
              placeholder="Mobile No."
              className="sm:col-span-2 px-2 py-1 rounded border border-slate-300 font-mono-num"
            />
            <input
              type="text"
              value={row.dlNo || ''}
              onChange={(e) =>
                onChange(
                  rows.map((r, i) =>
                    i === idx ? { ...r, dlNo: e.target.value.toUpperCase() } : r
                  )
                )
              }
              placeholder="D/L No."
              className="sm:col-span-2 px-2 py-1 rounded border border-slate-300 font-mono-num uppercase"
            />
            <input
              type="date"
              value={row.dlExpiry || ''}
              onChange={(e) =>
                onChange(rows.map((r, i) => (i === idx ? { ...r, dlExpiry: e.target.value } : r)))
              }
              title="D/L Validity"
              className="sm:col-span-2 px-1.5 py-1 rounded border border-slate-300 font-mono-num text-[11px]"
            />
            <input
              type="text"
              value={row.aadhaarNo || ''}
              onChange={(e) =>
                onChange(
                  rows.map((r, i) =>
                    i === idx ? { ...r, aadhaarNo: e.target.value.replace(/\D/g, '').slice(0, 12) } : r
                  )
                )
              }
              placeholder="Aadhaar (12d)"
              className="sm:col-span-2 px-2 py-1 rounded border border-slate-300 font-mono-num"
            />
            <button
              type="button"
              onClick={() => onChange(rows.filter((_, i) => i !== idx))}
              className="sm:col-span-1 inline-flex items-center justify-center p-1 text-red-600 hover:bg-red-50 rounded cursor-pointer"
              title="Remove driver row"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};

interface MultiInvoiceRepeaterProps {
  rows: ExtraTaxInvoice[];
  onChange: (next: ExtraTaxInvoice[]) => void;
  defaultDate?: string;
  primaryValue?: number;
  onSyncTotalValue?: (totalVal: number) => void;
}

export const MultiInvoiceRepeater: React.FC<MultiInvoiceRepeaterProps> = ({
  rows,
  onChange,
  defaultDate,
  primaryValue = 0,
  onSyncTotalValue,
}) => {
  const extraSum = rows.reduce((s, r) => s + (Number(r.value) || 0), 0);
  const combinedSum = Math.round((Number(primaryValue || 0) + extraSum) * 100) / 100;

  return (
    <div className="mt-1.5 rounded-lg border border-blue-200 bg-blue-50/50 p-2.5 space-y-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-extrabold text-[#0D47A1]">
            Additional Party Tax Invoices ({rows.length}/50)
          </span>
          <span className="px-2 py-0.5 rounded bg-white border border-blue-300 text-blue-950 font-mono-num text-[10px] font-extrabold">
            Extra Inv Sum: ₹ {formatINR(extraSum)} | Combined: ₹ {formatINR(combinedSum)}
          </span>
          {onSyncTotalValue && extraSum > 0 && (
            <button
              type="button"
              onClick={() => onSyncTotalValue(extraSum)}
              className="px-2 py-0.5 rounded bg-emerald-700 hover:bg-emerald-800 text-white text-[10px] font-bold cursor-pointer"
            >
              Set Goods Value = Extra Sum
            </button>
          )}
        </div>
        <button
          type="button"
          onClick={() =>
            rows.length < 50 &&
            onChange([...rows, { no: '', date: defaultDate || todayISO(), value: 0 }])
          }
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0D47A1] hover:bg-blue-800 text-white text-[11px] font-bold cursor-pointer"
        >
          <Plus className="w-3 h-3" /> Add Invoice
        </button>
      </div>
      <div className="space-y-1.5">
        {rows.map((inv, idx) => (
          <div
            key={idx}
            className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 items-center bg-white p-1.5 rounded border border-blue-200"
          >
            <input
              type="text"
              value={inv.no}
              onChange={(e) =>
                onChange(
                  rows.map((r, i) => (i === idx ? { ...r, no: e.target.value.toUpperCase() } : r))
                )
              }
              placeholder={`Invoice/Challan #${idx + 2}`}
              className="sm:col-span-5 px-2 py-1 rounded border border-slate-300 font-mono-num uppercase"
            />
            <input
              type="date"
              value={inv.date}
              onChange={(e) =>
                onChange(rows.map((r, i) => (i === idx ? { ...r, date: e.target.value } : r)))
              }
              className="sm:col-span-3 px-2 py-1 rounded border border-slate-300 font-mono-num"
            />
            <input
              type="number"
              step="0.01"
              min={0}
              value={inv.value ?? 0}
              onChange={(e) =>
                onChange(
                  rows.map((r, i) =>
                    i === idx ? { ...r, value: Number(e.target.value || 0) } : r
                  )
                )
              }
              placeholder="Goods Value ₹"
              className="sm:col-span-3 px-2 py-1 rounded border border-slate-300 font-mono-num text-right"
            />
            <button
              type="button"
              onClick={() => onChange(rows.filter((_, i) => i !== idx))}
              className="sm:col-span-1 inline-flex items-center justify-center p-1 text-red-600 hover:bg-red-50 rounded cursor-pointer"
              title="Remove invoice row"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};

interface MultiEwbRepeaterProps {
  extraEwbs: ExtraEwayBill[];
  onChangeExtraEwbs: (next: ExtraEwayBill[]) => void;
  extensions: EwbExtensionLog[];
  onChangeExtensions: (next: EwbExtensionLog[]) => void;
  defaultDate?: string;
}

export const MultiEwbRepeater: React.FC<MultiEwbRepeaterProps> = ({
  extraEwbs,
  onChangeExtraEwbs,
  extensions,
  onChangeExtensions,
  defaultDate,
}) => {
  return (
    <div className="mt-1.5 rounded-lg border border-amber-300 bg-amber-50/50 p-2.5 space-y-2.5 text-xs">
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-extrabold text-slate-900">
            Additional E-Way Bills ({extraEwbs.length}/50)
          </span>
          <button
            type="button"
            onClick={() =>
              extraEwbs.length < 50 &&
              onChangeExtraEwbs([
                ...extraEwbs,
                { no: '', date: defaultDate || todayISO(), validUpto: '' },
              ])
            }
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0D47A1] hover:bg-blue-800 text-white text-[11px] font-bold cursor-pointer"
          >
            <Plus className="w-3 h-3" /> Add EWB No.
          </button>
        </div>
        {extraEwbs.map((ewb, idx) => (
          <div
            key={idx}
            className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 items-center bg-white p-1.5 rounded border border-slate-200"
          >
            <input
              type="text"
              value={ewb.no}
              onChange={(e) =>
                onChangeExtraEwbs(
                  extraEwbs.map((r, i) => (i === idx ? { ...r, no: e.target.value.trim() } : r))
                )
              }
              placeholder={`EWB #${idx + 2} (12-digit)`}
              className="sm:col-span-4 px-2 py-1 rounded border border-slate-300 font-mono-num"
            />
            <input
              type="date"
              value={ewb.date}
              onChange={(e) =>
                onChangeExtraEwbs(
                  extraEwbs.map((r, i) => (i === idx ? { ...r, date: e.target.value } : r))
                )
              }
              title="EWB Date"
              className="sm:col-span-3 px-2 py-1 rounded border border-slate-300 font-mono-num"
            />
            <input
              type="datetime-local"
              value={ewb.validUpto || ''}
              onChange={(e) =>
                onChangeExtraEwbs(
                  extraEwbs.map((r, i) => (i === idx ? { ...r, validUpto: e.target.value } : r))
                )
              }
              title="Valid Upto Date & Time"
              className="sm:col-span-4 px-2 py-1 rounded border border-slate-300 font-mono-num text-[11px]"
            />
            <button
              type="button"
              onClick={() => onChangeExtraEwbs(extraEwbs.filter((_, i) => i !== idx))}
              className="sm:col-span-1 inline-flex items-center justify-center p-1 text-red-600 hover:bg-red-50 rounded cursor-pointer"
              title="Remove EWB row"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>

      <div className="pt-2 border-t border-amber-200 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-extrabold text-amber-900">
            EWB Extended Validity History ({extensions.length})
          </span>
          <button
            type="button"
            onClick={() =>
              onChangeExtensions([
                ...extensions,
                {
                  extNo: extensions.length + 1,
                  extendedDate: todayISO(),
                  validUpto: '',
                  reason: '',
                },
              ])
            }
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold cursor-pointer"
          >
            <Plus className="w-3 h-3" /> Add EWB Extension
          </button>
        </div>
        {extensions.map((ext, idx) => (
          <div
            key={idx}
            className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 items-center bg-white p-1.5 rounded border border-amber-200"
          >
            <span className="sm:col-span-2 text-[11px] font-extrabold text-amber-900">
              Ext #{idx + 1}
            </span>
            <input
              type="datetime-local"
              value={ext.validUpto || ''}
              onChange={(e) =>
                onChangeExtensions(
                  extensions.map((r, i) =>
                    i === idx
                      ? {
                          ...r,
                          validUpto: e.target.value,
                          extendedDate: e.target.value.slice(0, 10) || r.extendedDate,
                        }
                      : r
                  )
                )
              }
              title="Extended Valid Upto Date & Time"
              className="sm:col-span-5 px-2 py-1 rounded border border-amber-300 font-mono-num text-[11px]"
            />
            <input
              type="text"
              value={ext.reason || ''}
              onChange={(e) =>
                onChangeExtensions(
                  extensions.map((r, i) => (i === idx ? { ...r, reason: e.target.value } : r))
                )
              }
              placeholder="Reason / Transshipment Note"
              className="sm:col-span-4 px-2 py-1 rounded border border-amber-300 text-[11px]"
            />
            <button
              type="button"
              onClick={() => onChangeExtensions(extensions.filter((_, i) => i !== idx))}
              className="sm:col-span-1 inline-flex items-center justify-center p-1 text-red-600 hover:bg-red-50 rounded cursor-pointer"
              title="Remove extension"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
};

interface MultiKantaRepeaterProps {
  rows: KantaSlipRow[];
  onChange: (next: KantaSlipRow[]) => void;
  defaultDate?: string;
}

export function computeKantaTotals(params: {
  primaryLoaded?: number;
  primaryUnloaded?: number;
  hasMultiKanta?: boolean;
  slips?: KantaSlipRow[];
}): {
  totalLoadedMt: number;
  totalUnloadedMt: number;
  totalShortageMt: number;
} {
  const extraLoaded = params.hasMultiKanta
    ? (params.slips || []).reduce((s, r) => s + (Number(r.loadedWtMt) || 0), 0)
    : 0;
  const extraUnloaded = params.hasMultiKanta
    ? (params.slips || []).reduce((s, r) => s + (Number(r.unloadedWtMt) || 0), 0)
    : 0;
  const totalLoadedMt =
    Math.round(((Number(params.primaryLoaded) || 0) + extraLoaded) * 1000) / 1000;
  const totalUnloadedMt =
    Math.round(((Number(params.primaryUnloaded) || 0) + extraUnloaded) * 1000) / 1000;
  const totalShortageMt = Math.max(
    0,
    Math.round((totalLoadedMt - totalUnloadedMt) * 1000) / 1000
  );
  return { totalLoadedMt, totalUnloadedMt, totalShortageMt };
}

export const MultiKantaRepeater: React.FC<MultiKantaRepeaterProps> = ({
  rows,
  onChange,
  defaultDate,
}) => {
  const sumLoaded = Math.round(rows.reduce((s, r) => s + (Number(r.loadedWtMt) || 0), 0) * 1000) / 1000;
  const sumUnloaded =
    Math.round(rows.reduce((s, r) => s + (Number(r.unloadedWtMt) || 0), 0) * 1000) / 1000;
  const sumShortage = Math.max(0, Math.round((sumLoaded - sumUnloaded) * 1000) / 1000);

  return (
    <div className="mt-1.5 rounded-lg border border-emerald-300 bg-emerald-50/50 p-2.5 space-y-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-extrabold text-emerald-950">
            Extra Kanta / Weighbridge Slips ({rows.length}/50)
          </span>
          <span className="px-2 py-0.5 rounded bg-white border border-emerald-300 text-emerald-900 font-mono-num text-[10px] font-extrabold">
            Extra Loaded: {sumLoaded.toFixed(3)} MT · Unloaded: {sumUnloaded.toFixed(3)} MT ·
            Shortage: {sumShortage.toFixed(3)} MT
          </span>
        </div>
        <button
          type="button"
          onClick={() =>
            rows.length < 50 &&
            onChange([
              ...rows,
              {
                slipNo: '',
                slipDate: defaultDate || todayISO(),
                loadedWtMt: 0,
                unloadedWtMt: 0,
                shortageWtMt: 0,
              },
            ])
          }
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold cursor-pointer"
        >
          <Plus className="w-3 h-3" /> Add Kanta Slip
        </button>
      </div>
      <div className="space-y-1.5">
        {rows.map((slip, idx) => {
          const loaded = Number(slip.loadedWtMt) || 0;
          const unloaded = Number(slip.unloadedWtMt) || 0;
          const shortage = Math.max(0, Math.round((loaded - unloaded) * 1000) / 1000);
          return (
            <div
              key={idx}
              className="grid grid-cols-1 sm:grid-cols-12 gap-1.5 items-center bg-white p-1.5 rounded border border-emerald-200"
            >
              <input
                type="text"
                value={slip.slipNo}
                onChange={(e) =>
                  onChange(
                    rows.map((r, i) =>
                      i === idx ? { ...r, slipNo: e.target.value.toUpperCase() } : r
                    )
                  )
                }
                placeholder={`Kanta Slip #${idx + 2}`}
                className="sm:col-span-3 px-2 py-1 rounded border border-slate-300 font-mono-num uppercase"
              />
              <input
                type="date"
                value={slip.slipDate || ''}
                onChange={(e) =>
                  onChange(rows.map((r, i) => (i === idx ? { ...r, slipDate: e.target.value } : r)))
                }
                className="sm:col-span-2 px-1.5 py-1 rounded border border-slate-300 font-mono-num text-[11px]"
              />
              <input
                type="number"
                step="0.001"
                min={0}
                value={slip.loadedWtMt}
                onChange={(e) => {
                  const nextLoaded = Number(e.target.value || 0);
                  const nextShort = Math.max(
                    0,
                    Math.round((nextLoaded - (Number(slip.unloadedWtMt) || 0)) * 1000) / 1000
                  );
                  onChange(
                    rows.map((r, i) =>
                      i === idx
                        ? { ...r, loadedWtMt: nextLoaded, shortageWtMt: nextShort }
                        : r
                    )
                  );
                }}
                placeholder="Loaded MT"
                title="Loaded Weight (MT)"
                className="sm:col-span-2 px-2 py-1 rounded border border-slate-300 font-mono-num"
              />
              <input
                type="number"
                step="0.001"
                min={0}
                value={slip.unloadedWtMt}
                onChange={(e) => {
                  const nextUnloaded = Number(e.target.value || 0);
                  const nextShort = Math.max(
                    0,
                    Math.round(((Number(slip.loadedWtMt) || 0) - nextUnloaded) * 1000) / 1000
                  );
                  onChange(
                    rows.map((r, i) =>
                      i === idx
                        ? { ...r, unloadedWtMt: nextUnloaded, shortageWtMt: nextShort }
                        : r
                    )
                  );
                }}
                placeholder="Unloaded MT"
                title="Unloaded Weight (MT)"
                className="sm:col-span-2 px-2 py-1 rounded border border-slate-300 font-mono-num"
              />
              <div
                className={`sm:col-span-2 px-2 py-1 rounded border font-mono-num font-bold text-right ${
                  shortage > 0
                    ? 'bg-red-50 border-red-300 text-red-700'
                    : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                }`}
              >
                Short: {shortage.toFixed(3)} MT
              </div>
              <button
                type="button"
                onClick={() => onChange(rows.filter((_, i) => i !== idx))}
                className="sm:col-span-1 inline-flex items-center justify-center p-1 text-red-600 hover:bg-red-50 rounded cursor-pointer"
                title="Remove Kanta slip"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};
