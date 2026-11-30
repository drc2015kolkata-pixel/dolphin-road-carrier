import React, { useMemo, useState } from 'react';
import {
  Copy,
  Database,
  FilePlus2,
  Grid3X3,
  Search,
  X,
} from 'lucide-react';
import { ConsignmentNote } from '../types/erp';
import { BiltyUnsavedTab, MAX_UNSAVED_CN_TABS } from '../lib/foxproRelationalEngine';
import { dedupeAndSortConsignments } from '../lib/dedupeAndSort';
import { formatDateDDMMYYYY, formatINR } from '../lib/formatters';

interface FoxProBiltyTabsBarProps {
  tabs: BiltyUnsavedTab[];
  activeTabId: string | null;
  onSelectTab: (tabId: string) => void;
  onNewTab: () => void;
  onCloseTab: (tabId: string) => void;
  onOpenF2Popup: () => void;
  onToggleMultiRowGrid: () => void;
  multiRowGridOpen: boolean;
}

export const FoxProBiltyTabsBar: React.FC<FoxProBiltyTabsBarProps> = ({
  tabs,
  activeTabId,
  onSelectTab,
  onNewTab,
  onCloseTab,
  onOpenF2Popup,
  onToggleMultiRowGrid,
  multiRowGridOpen,
}) => {
  return (
    <div className="bg-[#0B3B8C] text-white rounded-xl border border-blue-800 shadow-sm px-3 py-2 space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-400 text-slate-950 font-extrabold">
            <Database className="w-3 h-3" />
            BILTY.DBF · Isolated Temp Tabs ({tabs.length}/{MAX_UNSAVED_CN_TABS})
          </span>
          <span className="text-blue-100 text-[10px]">
            Unsaved tabs stay strictly in local temp-draft memory — zero ledger or DBF impact until saved.
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenF2Popup}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white/15 hover:bg-white/25 text-white font-extrabold cursor-pointer"
            title="Press F2 inside Bilty to search & copy any saved/draft CN without closing active tab"
          >
            <Search className="w-3 h-3 text-amber-300" />
            <span>F2 Pop-Up Search &amp; Copy</span>
          </button>
          <button
            type="button"
            onClick={onToggleMultiRowGrid}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded font-extrabold cursor-pointer ${
              multiRowGridOpen
                ? 'bg-emerald-400 text-slate-950'
                : 'bg-white/15 hover:bg-white/25 text-white'
            }`}
            title="Toggle FoxPro Multi-Row Grid view across Saved & Draft CNs"
          >
            <Grid3X3 className="w-3 h-3" />
            <span>{multiRowGridOpen ? 'Hide Multi-Row Grid' : 'Multi-Row Grid'}</span>
          </button>
          <button
            type="button"
            onClick={onNewTab}
            disabled={tabs.length >= MAX_UNSAVED_CN_TABS}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold cursor-pointer disabled:opacity-50"
            title="Open another unsaved CN draft tab (up to 100 tabs)"
          >
            <FilePlus2 className="w-3 h-3" />
            <span>+ New CN Tab</span>
          </button>
        </div>
      </div>

      {tabs.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {tabs.map((tab, idx) => {
            const isActive = tab.tabId === activeTabId;
            return (
              <div
                key={tab.tabId}
                className={`inline-flex items-center gap-1 rounded-lg border text-[11px] font-bold shrink-0 ${
                  isActive
                    ? 'bg-white text-[#0D47A1] border-amber-300 shadow-sm'
                    : 'bg-blue-900/70 text-blue-100 border-blue-700 hover:bg-blue-800'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectTab(tab.tabId)}
                  className="px-2.5 py-1 text-left cursor-pointer"
                  title={`${tab.tabLabel} — ${tab.partyPreview || 'Blank Draft'} (${tab.truckPreview || 'No Truck'})`}
                >
                  <span className="font-mono-num">
                    #{idx + 1} {tab.cnNoPreview || tab.tabLabel}
                  </span>
                  {tab.partyPreview && (
                    <span className="ml-1 opacity-75 max-w-[90px] truncate inline-block align-bottom">
                      · {tab.partyPreview}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onCloseTab(tab.tabId)}
                  className="pr-1.5 py-1 hover:text-red-500 cursor-pointer"
                  title="Close draft tab"
                  aria-label={`Close tab ${tab.tabLabel}`}
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

interface FoxProF2BiltySearchModalProps {
  open: boolean;
  onClose: () => void;
  consignments: ConsignmentNote[];
  draftTabs: BiltyUnsavedTab[];
  onCopyFromCn: (cn: ConsignmentNote, asNewTab: boolean) => void;
  onSwitchToDraftTab: (tabId: string) => void;
}

export const FoxProF2BiltySearchModal: React.FC<FoxProF2BiltySearchModalProps> = ({
  open,
  onClose,
  consignments,
  draftTabs,
  onCopyFromCn,
  onSwitchToDraftTab,
}) => {
  const [query, setQuery] = useState('');

  const sortedUniqueCns = useMemo(
    () => dedupeAndSortConsignments(consignments, 'asc'),
    [consignments]
  );

  const filteredCns = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sortedUniqueCns.slice(0, 60);
    return sortedUniqueCns
      .filter((c) =>
        `${c.cnNo} ${c.consignorName} ${c.consigneeName} ${c.billingPartyName || ''} ${c.truckNo} ${c.fromCity} ${c.toCity} ${c.driverName || ''}`
          .toLowerCase()
          .includes(q)
      )
      .slice(0, 80);
  }, [sortedUniqueCns, query]);

  const filteredTabs = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return draftTabs;
    return draftTabs.filter((t) =>
      `${t.tabLabel} ${t.cnNoPreview} ${t.partyPreview} ${t.truckPreview}`
        .toLowerCase()
        .includes(q)
    );
  }, [draftTabs, query]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-start justify-center pt-10 bg-slate-950/65 p-3 no-print"
      role="dialog"
      aria-modal="true"
      aria-label="F2 Bilty Pop-Up Search and Copy"
      onClick={onClose}
    >
      <div
        className="w-full max-w-4xl bg-white rounded-2xl border-2 border-[#0D47A1] shadow-2xl overflow-hidden text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bg-gradient-to-r from-[#0D47A1] to-[#1565C0] text-white px-4 py-2.5 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-extrabold">
              F2 Pop-Up Search &amp; Copy — BILTY.DBF &amp; Unsaved Tabs
            </h3>
            <p className="text-[10px] text-blue-100">
              Search any saved CN (naturally sorted 1, 2, 3...) or open tab, and copy fields without losing your current entry.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-white/20 cursor-pointer"
            aria-label="Close F2 Pop-up"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3 bg-slate-50 border-b border-slate-200 flex items-center gap-2">
          <Search className="w-4 h-4 text-slate-500 shrink-0" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              }
            }}
            placeholder="Search by CN No (e.g. 133), Consignor, Consignee, Truck No, Route..."
            className="flex-1 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold focus:outline-none focus:ring-2 focus:ring-blue-600"
          />
          <span className="text-[11px] font-bold text-slate-600">
            {filteredCns.length} Saved · {filteredTabs.length} Draft Tabs
          </span>
        </div>

        <div className="max-h-[65vh] overflow-y-auto divide-y divide-slate-100">
          {filteredTabs.length > 0 && (
            <div className="bg-amber-50/70 p-2.5 space-y-1.5">
              <div className="text-[10px] font-extrabold uppercase tracking-wider text-amber-900">
                Active Unsaved Temp Draft Tabs ({filteredTabs.length})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {filteredTabs.map((t) => (
                  <button
                    key={t.tabId}
                    type="button"
                    onClick={() => {
                      onSwitchToDraftTab(t.tabId);
                      onClose();
                    }}
                    className="px-2.5 py-1 rounded bg-white border border-amber-300 hover:bg-amber-100 text-amber-950 font-bold text-[11px] cursor-pointer"
                  >
                    {t.cnNoPreview || t.tabLabel} · {t.partyPreview || 'Draft'}
                  </button>
                ))}
              </div>
            </div>
          )}

          {filteredCns.length === 0 ? (
            <div className="p-6 text-center text-slate-500">
              No saved Bilty/CN matches &ldquo;{query}&rdquo;.
            </div>
          ) : (
            filteredCns.map((cn) => (
              <div
                key={cn.id}
                className="px-3.5 py-2 hover:bg-blue-50/60 flex flex-wrap items-center justify-between gap-2"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono-num font-extrabold text-[#0D47A1]">
                      {cn.cnNo}
                    </span>
                    <span className="text-[11px] font-mono-num text-slate-500">
                      {formatDateDDMMYYYY(cn.cnDate)}
                    </span>
                    <span className="font-mono-num px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 text-[10px] font-bold">
                      {cn.truckNo || 'NO TRUCK'}
                    </span>
                    <span className="text-[11px] font-bold text-emerald-800 font-mono-num">
                      ₹{formatINR(cn.totalFreight)}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-700 truncate">
                    <strong>{cn.consignorName}</strong> &rarr; <strong>{cn.consigneeName}</strong>{' '}
                    ({cn.fromCity} &rarr; {cn.toCity})
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      onCopyFromCn(cn, false);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-bold cursor-pointer"
                    title="Copy party, route, vehicle & freight into currently open form (keeps new CN serial)"
                  >
                    <Copy className="w-3 h-3" />
                    <span>Copy Into Active</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onCopyFromCn(cn, true);
                      onClose();
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold cursor-pointer"
                    title="Open copy as a fresh unsaved draft tab"
                  >
                    <FilePlus2 className="w-3 h-3" />
                    <span>Open as New Tab</span>
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};

interface FoxProMultiRowGridModalProps {
  open: boolean;
  onClose: () => void;
  consignments: ConsignmentNote[];
  onLoadCnToForm: (cn: ConsignmentNote) => void;
}

export const FoxProMultiRowGridModal: React.FC<FoxProMultiRowGridModalProps> = ({
  open,
  onClose,
  consignments,
  onLoadCnToForm,
}) => {
  const [filter, setFilter] = useState('');
  const rows = useMemo(() => {
    const clean = dedupeAndSortConsignments(consignments, 'asc');
    const q = filter.trim().toLowerCase();
    if (!q) return clean;
    return clean.filter((c) =>
      `${c.cnNo} ${c.consignorName} ${c.consigneeName} ${c.truckNo} ${c.fromCity} ${c.toCity}`
        .toLowerCase()
        .includes(q)
    );
  }, [consignments, filter]);

  if (!open) return null;

  return (
    <div className="bg-white rounded-xl border-2 border-[#0D47A1] shadow-md overflow-hidden text-xs">
      <div className="bg-slate-900 text-white px-3.5 py-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 font-extrabold">
          <Grid3X3 className="w-4 h-4 text-amber-300" />
          <span>FoxPro Multi-Row BILTY.DBF Grid ({rows.length} Unique CNs — Natural Sort 1, 2, 3...)</span>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter grid..."
            className="px-2.5 py-1 rounded bg-white text-slate-900 text-xs w-44"
          />
          <button
            type="button"
            onClick={onClose}
            className="px-2.5 py-1 rounded bg-red-600 hover:bg-red-700 text-white font-bold cursor-pointer"
          >
            Close Grid
          </button>
        </div>
      </div>
      <div className="max-h-72 overflow-auto">
        <table className="w-full text-left border-collapse text-[11px]">
          <thead className="bg-slate-100 text-slate-800 sticky top-0 border-b border-slate-300">
            <tr>
              <th className="p-2">CN No</th>
              <th className="p-2">Date</th>
              <th className="p-2">Consignor</th>
              <th className="p-2">Consignee</th>
              <th className="p-2">Truck No</th>
              <th className="p-2">Route</th>
              <th className="p-2 text-right">Freight (₹)</th>
              <th className="p-2 text-center">Status</th>
              <th className="p-2 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.slice(0, 150).map((cn) => (
              <tr key={cn.id} className="hover:bg-blue-50/60">
                <td className="p-2 font-mono-num font-extrabold text-[#0D47A1]">{cn.cnNo}</td>
                <td className="p-2 font-mono-num">{formatDateDDMMYYYY(cn.cnDate)}</td>
                <td className="p-2 font-semibold truncate max-w-[160px]">{cn.consignorName}</td>
                <td className="p-2 truncate max-w-[160px]">{cn.consigneeName}</td>
                <td className="p-2 font-mono-num font-bold">{cn.truckNo}</td>
                <td className="p-2">{cn.fromCity} &rarr; {cn.toCity}</td>
                <td className="p-2 text-right font-mono-num font-bold">{formatINR(cn.totalFreight)}</td>
                <td className="p-2 text-center">
                  <span
                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                      cn.billed ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'
                    }`}
                  >
                    {cn.billed ? 'Billed' : 'Unbilled'}
                  </span>
                </td>
                <td className="p-2 text-right">
                  <button
                    type="button"
                    onClick={() => onLoadCnToForm(cn)}
                    className="px-2 py-0.5 rounded bg-blue-700 hover:bg-blue-800 text-white font-bold cursor-pointer"
                  >
                    Load
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
