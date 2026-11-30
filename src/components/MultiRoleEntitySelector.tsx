import React from 'react';
import { Plus, Trash2, Users } from 'lucide-react';
import { MultiRoleEntityRow } from '../types/erp';

interface MultiRoleEntitySelectorProps {
  roleLabel: 'Owner' | 'Driver' | 'Broker';
  mode: 'S' | 'M';
  onModeChange: (next: 'S' | 'M') => void;
  rows: MultiRoleEntityRow[];
  onChangeRows: (next: MultiRoleEntityRow[]) => void;
  primarySummary?: {
    name?: string;
    pan?: string;
    dlNo?: string;
    dlExpiry?: string;
    mobile?: string;
    bankName?: string;
    bankAccountNo?: string;
    bankIfsc?: string;
    tdsRatePct?: number;
  };
  disabled?: boolean;
  compact?: boolean;
}

const emptyRow = (): MultiRoleEntityRow => ({
  name: '',
  pan: '',
  dlNo: '',
  dlExpiry: '',
  mobile: '',
  bankName: '',
  bankAccountNo: '',
  bankIfsc: '',
  tdsRatePct: 0,
  aadhaarNo: '',
});

/**
 * Original FoxPro (S) Single / (M) Multi Role Panel
 * Works on Owner, Driver, and Broker Masters, Bilty, and Challan forms.
 * Supports unlimited Owner 1/2+, Driver 1/2+, Broker 1/2+ rows with PAN, DL, Expiry, Mobile, Bank & TDS %.
 */
export const MultiRoleEntitySelector: React.FC<MultiRoleEntitySelectorProps> = ({
  roleLabel,
  mode,
  onModeChange,
  rows,
  onChangeRows,
  primarySummary,
  disabled = false,
  compact = false,
}) => {
  const showDl = roleLabel === 'Driver';
  const colorScheme =
    roleLabel === 'Owner'
      ? 'border-amber-300 bg-amber-50/60 text-amber-950'
      : roleLabel === 'Broker'
      ? 'border-indigo-300 bg-indigo-50/60 text-indigo-950'
      : 'border-teal-300 bg-teal-50/60 text-teal-950';

  const handleToggleMode = (nextMode: 'S' | 'M') => {
    onModeChange(nextMode);
    if (nextMode === 'M' && rows.length === 0) {
      onChangeRows([emptyRow()]);
    }
  };

  return (
    <div className={`rounded-lg border p-2.5 space-y-2 ${colorScheme}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-[11px] font-extrabold">
          <Users className="w-3.5 h-3.5 shrink-0" />
          <span>
            {roleLabel} Mode ({roleLabel} 1{mode === 'M' ? ` + ${rows.length} Extra` : ' Only'}):
          </span>
          <div className="inline-flex rounded-md border border-slate-300 bg-white overflow-hidden shadow-xs">
            <button
              type="button"
              disabled={disabled}
              onClick={() => handleToggleMode('S')}
              className={`px-2 py-0.5 text-[10px] font-extrabold cursor-pointer transition-colors ${
                mode === 'S'
                  ? 'bg-[#0D47A1] text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
              title={`(S) Single ${roleLabel}`}
            >
              (S) Single
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => handleToggleMode('M')}
              className={`px-2 py-0.5 text-[10px] font-extrabold cursor-pointer transition-colors border-l border-slate-300 ${
                mode === 'M'
                  ? 'bg-emerald-700 text-white'
                  : 'text-slate-700 hover:bg-slate-100'
              }`}
              title={`(M) Multi ${roleLabel} (Allow 2+ ${roleLabel}s with Bank/PAN/TDS)`}
            >
              (M) Multi
            </button>
          </div>
        </div>

        {mode === 'M' && !disabled && (
          <button
            type="button"
            onClick={() => onChangeRows([...rows, emptyRow()])}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#0D47A1] hover:bg-blue-900 text-white text-[10px] font-extrabold cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>+ Add More {roleLabel} ({rows.length + 2})</span>
          </button>
        )}
      </div>

      {primarySummary?.name && (
        <div className="text-[10px] font-semibold bg-white/80 rounded border border-slate-200 px-2.5 py-1 flex flex-wrap gap-x-3 gap-y-0.5 text-slate-700">
          <span className="font-extrabold text-slate-900">{roleLabel} 1: {primarySummary.name}</span>
          {primarySummary.pan && <span className="font-mono-num">PAN: {primarySummary.pan}</span>}
          {showDl && primarySummary.dlNo && (
            <span className="font-mono-num">
              DL: {primarySummary.dlNo}
              {primarySummary.dlExpiry ? ` (Exp ${primarySummary.dlExpiry})` : ''}
            </span>
          )}
          {primarySummary.mobile && <span className="font-mono-num">Mob: {primarySummary.mobile}</span>}
          {(primarySummary.bankName || primarySummary.bankAccountNo) && (
            <span className="font-mono-num">
              Bank: {primarySummary.bankName || '-'} · A/c {primarySummary.bankAccountNo || '-'} ({primarySummary.bankIfsc || '-'})
            </span>
          )}
          {typeof primarySummary.tdsRatePct === 'number' && primarySummary.tdsRatePct > 0 && (
            <span className="font-mono-num text-indigo-800 font-bold">
              TDS: {primarySummary.tdsRatePct}%
            </span>
          )}
        </div>
      )}

      {mode === 'M' && (
        <div className="space-y-2">
          {rows.map((row, idx) => (
            <div
              key={`${roleLabel}_multi_${idx}`}
              className={`bg-white rounded-lg border border-slate-200 p-2 grid gap-2 text-[11px] ${
                compact ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-1 sm:grid-cols-4 lg:grid-cols-8'
              }`}
            >
              <div className={compact ? 'col-span-2' : 'lg:col-span-2'}>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                  {roleLabel} {idx + 2} Name *
                </label>
                <input
                  type="text"
                  disabled={disabled}
                  value={row.name}
                  onChange={(e) =>
                    onChangeRows(
                      rows.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r))
                    )
                  }
                  placeholder={`${roleLabel} ${idx + 2} Full Name`}
                  className="w-full px-2 py-1 rounded border border-slate-300 text-xs font-semibold"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">PAN No</label>
                <input
                  type="text"
                  disabled={disabled}
                  value={row.pan || ''}
                  onChange={(e) =>
                    onChangeRows(
                      rows.map((r, i) =>
                        i === idx ? { ...r, pan: e.target.value.toUpperCase() } : r
                      )
                    )
                  }
                  placeholder="ABCDE1234F"
                  className="w-full px-2 py-1 rounded border border-slate-300 text-xs font-mono-num uppercase"
                />
              </div>

              {showDl && (
                <>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                      License No
                    </label>
                    <input
                      type="text"
                      disabled={disabled}
                      value={row.dlNo || ''}
                      onChange={(e) =>
                        onChangeRows(
                          rows.map((r, i) =>
                            i === idx ? { ...r, dlNo: e.target.value.toUpperCase() } : r
                          )
                        )
                      }
                      placeholder="WB-..."
                      className="w-full px-2 py-1 rounded border border-slate-300 text-xs font-mono-num uppercase"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                      DL Expiry
                    </label>
                    <input
                      type="date"
                      disabled={disabled}
                      value={row.dlExpiry || ''}
                      onChange={(e) =>
                        onChangeRows(
                          rows.map((r, i) => (i === idx ? { ...r, dlExpiry: e.target.value } : r))
                        )
                      }
                      className="w-full px-2 py-1 rounded border border-slate-300 text-xs font-mono-num"
                    />
                  </div>
                </>
              )}

              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">Mobile</label>
                <input
                  type="text"
                  disabled={disabled}
                  value={row.mobile || ''}
                  onChange={(e) =>
                    onChangeRows(
                      rows.map((r, i) => (i === idx ? { ...r, mobile: e.target.value } : r))
                    )
                  }
                  placeholder="10-digit Mob"
                  className="w-full px-2 py-1 rounded border border-slate-300 text-xs font-mono-num"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                  Bank Name
                </label>
                <input
                  type="text"
                  disabled={disabled}
                  value={row.bankName || ''}
                  onChange={(e) =>
                    onChangeRows(
                      rows.map((r, i) => (i === idx ? { ...r, bankName: e.target.value } : r))
                    )
                  }
                  placeholder="SBI / PNB / HDFC"
                  className="w-full px-2 py-1 rounded border border-slate-300 text-xs"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                  Bank A/c No
                </label>
                <input
                  type="text"
                  disabled={disabled}
                  value={row.bankAccountNo || ''}
                  onChange={(e) =>
                    onChangeRows(
                      rows.map((r, i) =>
                        i === idx ? { ...r, bankAccountNo: e.target.value } : r
                      )
                    )
                  }
                  placeholder="Account No"
                  className="w-full px-2 py-1 rounded border border-slate-300 text-xs font-mono-num"
                />
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">IFSC</label>
                <input
                  type="text"
                  disabled={disabled}
                  value={row.bankIfsc || ''}
                  onChange={(e) =>
                    onChangeRows(
                      rows.map((r, i) =>
                        i === idx ? { ...r, bankIfsc: e.target.value.toUpperCase() } : r
                      )
                    )
                  }
                  placeholder="IFSC"
                  className="w-full px-2 py-1 rounded border border-slate-300 text-xs font-mono-num uppercase"
                />
              </div>

              <div className="flex items-end gap-1">
                <div className="flex-1 min-w-0">
                  <label className="block text-[10px] font-bold text-slate-600 mb-0.5">TDS %</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    max="30"
                    disabled={disabled}
                    value={row.tdsRatePct ?? 0}
                    onChange={(e) =>
                      onChangeRows(
                        rows.map((r, i) =>
                          i === idx ? { ...r, tdsRatePct: Number(e.target.value) || 0 } : r
                        )
                      )
                    }
                    className="w-full px-2 py-1 rounded border border-slate-300 text-xs font-mono-num"
                  />
                </div>
                {!disabled && (
                  <button
                    type="button"
                    onClick={() => onChangeRows(rows.filter((_, i) => i !== idx))}
                    className="p-1.5 rounded bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 cursor-pointer"
                    title={`Remove ${roleLabel} ${idx + 2}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
