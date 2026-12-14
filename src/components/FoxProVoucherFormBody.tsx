import React, { useEffect, useState } from 'react';
import {
  BookPlus,
  ChevronDown,
  ChevronUp,
  Download,
  Edit3,
  Eraser,
  Eye,
  Landmark,
  Mail,
  MessageSquare,
  Plus,
  Printer,
  Save,
  ScanLine,
  Trash2,
  X,
} from 'lucide-react';
import {
  CompanySettings,
  Invoice,
  Party,
} from '../types/erp';
import { formatINR } from '../lib/formatters';
import { UnlimitedSearchMultiSelect } from './UnlimitedSearchMultiSelect';
import { RichEntityPicker, EntityQuickPreviewCard, formatPartyDetailsLine } from './RichEntityPicker';
import { OrientationToggle } from './OrientationToggle';
import { PrintOrientation } from '../lib/printOrientation';

export type FoxProVoucherKind = 'Payment' | 'Receipt' | 'Journal' | 'Contra';

export interface VoucherGridRow {
  toBy: string; // 'To' | 'By' | 'Dr' | 'Cr' | ''
  accountDescription: string;
  debit: string;
  credit: string;
}

export interface FoxProVoucherFormBodyProps {
  voucherKind: FoxProVoucherKind;
  onChangeVoucherKind: (kind: FoxProVoucherKind) => void;

  txDate: string;
  onChangeTxDate: (v: string) => void;
  voucherNoDisplay: string;
  editingTxId: string | null;
  editingTxCode: string;
  voucherNoOverride: string;
  onChangeVoucherNo: (v: string) => void;
  voucherNoOptions: string[];
  onRecallVoucherByNo: (vNo: string) => void;

  voucherRows: VoucherGridRow[];
  setVoucherRows: React.Dispatch<React.SetStateAction<VoucherGridRow[]>>;
  accountOptions: string[];

  chequeNo: string;
  setChequeNo: (v: string) => void;
  chequeNoOptions: string[];

  narrationText: string;
  onChangeNarration: (v: string) => void;
  narrationOptions: string[];

  saveVoucherYn: 'Y' | 'N';
  setSaveVoucherYn: (v: 'Y' | 'N') => void;
  printAfterSaveYn: 'Y' | 'N';
  setPrintAfterSaveYn: (v: 'Y' | 'N') => void;

  multiFieldValues: Record<string, string[]>;
  onChangeMultiFieldValues: (key: string, vals: string[]) => void;

  // F12 Create Ledger / Quick Add Head
  onCreateNewLedger: (ledgerName: string) => Promise<void> | void;

  // F2 Edit & Ctrl+Home Print Actions
  onPressF2Edit: () => void;
  onPressCtrlHomePrint: () => void;

  // Extra ERP Drawer & Action Bar Props
  activeBranchCode: string;
  txType: 'Income' | 'Expense';
  setTxType: (t: 'Income' | 'Expense') => void;
  ledgerAccount: string;
  setLedgerAccount: (v: string) => void;
  ledgerHeadOptions: string[];
  paymentMode: string;
  setPaymentMode: (v: string) => void;
  paymentModeOptions: string[];
  partyName: string;
  setPartyName: (v: string) => void;
  selectedPartyId: string;
  setSelectedPartyId: (v: string) => void;
  parties: Party[];
  upiRefId: string;
  setUpiRefId: (v: string) => void;
  utrNo: string;
  setUtrNo: (v: string) => void;
  referenceNo: string;
  setReferenceNo: (v: string) => void;
  amount: string;
  setAmount: (v: string) => void;
  tdsAmount: string;
  setTdsAmount: (v: string) => void;
  linkedCnNo: string;
  onChangeLinkedCnNo: (v: string) => void;
  cnVoucherOptions: Array<{ value: string; label: string }>;

  partyUnpaidInvoices: Invoice[];
  selectedInvoiceIds: string[];
  onToggleBillCheckbox: (inv: Invoice) => void;
  onClearSelectedInvoices: () => void;

  voucherMsg: string | null;
  saving: boolean;
  hasTransactions: boolean;
  seeding: boolean;
  onSeedDemo: () => void;
  onOpenBankImport: () => void;
  voucherOrientation: PrintOrientation;
  onChangeVoucherOrientation: (v: PrintOrientation) => void;
  onPreviewTransactions: () => void;
  onOpenScanStudio: () => void;
  onDownloadPdf: () => void;
  onWhatsAppPdf: () => void;
  onEmailPdf: () => void;
  onClearForm: () => void;
  company: CompanySettings;
  consignmentsCount?: number;
}

const foxLabelCls =
  'bg-[#4B4E42] text-white text-[11px] font-bold px-2 py-0.5 leading-tight whitespace-nowrap flex items-center shrink-0';

const foxYellowInputCls =
  'w-full h-[22px] bg-[#F7F38E] border border-slate-600 px-1.5 text-[11px] font-bold text-black focus:outline-none focus:ring-1 focus:ring-blue-800';

const foxYellowMultiCls =
  '!h-[22px] !min-h-[22px] !py-0 !px-1.5 !rounded-none !border !border-slate-600 !bg-[#F7F38E] !text-[11px] !font-bold !text-black';

const foxGridCellSelectCls =
  '!h-[21px] !min-h-[21px] !py-0 !px-1 !rounded-none !border-0 !bg-transparent !text-[11px] !font-bold !text-black focus:!bg-amber-50';

export const FoxProVoucherFormBody: React.FC<FoxProVoucherFormBodyProps> = (p) => {
  const [showExtraErpPanel, setShowExtraErpPanel] = useState(false);
  const [f12ModalOpen, setF12ModalOpen] = useState(false);
  const [newLedgerName, setNewLedgerName] = useState('');
  const [creatingLedger, setCreatingLedger] = useState(false);

  // Global keyboard shortcuts matching FoxPro caption: F12 Create Ledger, F2 Edit, Ctrl+Home Print
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F12') {
        e.preventDefault();
        setF12ModalOpen(true);
      } else if (e.key === 'F2') {
        e.preventDefault();
        p.onPressF2Edit();
      } else if (e.ctrlKey && e.key === 'Home') {
        e.preventDefault();
        p.onPressCtrlHomePrint();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [p]);

  const totalDebit = p.voucherRows.reduce(
    (s, r) => s + Math.max(0, Number(r.debit) || 0),
    0
  );
  const totalCredit = p.voucherRows.reduce(
    (s, r) => s + Math.max(0, Number(r.credit) || 0),
    0
  );

  // Ensure at least 9 visible rows just like the FoxPro voucher browse table
  const visibleRowsCount = Math.max(9, p.voucherRows.length);
  const paddedRows: VoucherGridRow[] = Array.from({ length: visibleRowsCount }, (_, idx) => {
    return (
      p.voucherRows[idx] || {
        toBy: '',
        accountDescription: '',
        debit: '',
        credit: '',
      }
    );
  });

  const updateGridRow = (
    idx: number,
    patch: Partial<VoucherGridRow>
  ) => {
    p.setVoucherRows((prev) => {
      const next = Array.from(
        { length: Math.max(idx + 1, prev.length) },
        (_, i) =>
          prev[i] || {
            toBy: '',
            accountDescription: '',
            debit: '',
            credit: '',
          }
      );
      next[idx] = { ...next[idx], ...patch };
      return next;
    });
  };

  // Split Narration across 3 horizontal pale-yellow FoxPro lines
  const rawNarrLines = (p.narrationText || '').split('\n');
  const narrLines = [0, 1, 2].map((i) => rawNarrLines[i] ?? '');
  const updateNarrLine = (lineIdx: number, val: string) => {
    const next = [0, 1, 2].map((i) => (i === lineIdx ? val : narrLines[i] || ''));
    while (next.length > 0 && !next[next.length - 1].trim()) {
      next.pop();
    }
    p.onChangeNarration(next.join('\n'));
  };

  const voucherKinds: Array<{ kind: FoxProVoucherKind; label: string }> = [
    { kind: 'Payment', label: 'PAYMENT ENTRY' },
    { kind: 'Receipt', label: 'RECEIPT ENTRY' },
    { kind: 'Journal', label: 'JOURNAL ENTRY' },
    { kind: 'Contra', label: 'CONTRA ENTRY' },
  ];

  return (
    <div className="border-[3px] border-[#3870B8] bg-[#648CC8] select-none shadow-md">
      {/* TOP BAR: VOUCHER ENTRY FORM + 4 ENTRY BUTTONS + EXTRA ERP TOGGLE */}
      <div className="bg-[#648CC8] px-3 pt-2 pb-1.5 space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-[11px] font-bold text-slate-900 uppercase tracking-wide">
            VOUCHER ENTRY FORM · {p.activeBranchCode}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={p.onOpenBankImport}
              className="bg-cyan-300 hover:bg-cyan-200 text-slate-950 text-[11px] font-extrabold px-2 py-0.5 cursor-pointer inline-flex items-center gap-1"
            >
              <Landmark className="w-3 h-3" />
              Auto Voucher
            </button>
            <button
              type="button"
              onClick={() => setShowExtraErpPanel((v) => !v)}
              className="bg-[#4B4E42] hover:bg-[#3A3D33] text-white text-[11px] font-bold px-2 py-0.5 cursor-pointer inline-flex items-center gap-1"
            >
              {showExtraErpPanel ? (
                <>
                  <ChevronUp className="w-3 h-3" />
                  Hide Extra ERP
                </>
              ) : (
                <>
                  <ChevronDown className="w-3 h-3" />
                  Extra ERP Details
                </>
              )}
            </button>
          </div>
        </div>

        {/* 4 FOXPRO ENTRY BUTTONS: PAYMENT ENTRY | RECEIPT ENTRY | JOURNAL ENTRY | CONTRA ENTRY */}
        <div className="flex flex-wrap items-center justify-center gap-4 py-1">
          {voucherKinds.map((vk) => {
            const isActive = p.voucherKind === vk.kind;
            return (
              <button
                key={vk.kind}
                type="button"
                onClick={() => p.onChangeVoucherKind(vk.kind)}
                className={`min-w-[138px] px-4 py-1 text-xs font-bold border-2 transition-colors cursor-pointer shadow-sm ${
                  isActive
                    ? 'bg-[#F2D518] border-[#FAF089] border-b-[#9A8509] border-r-[#9A8509] text-black'
                    : 'bg-[#74787B] hover:bg-[#84888B] border-[#A7ABAE] border-b-[#404346] border-r-[#404346] text-black'
                }`}
              >
                {vk.label}
              </button>
            );
          })}
        </div>

        {/* F12 - CREATE LEDGER + VOUCHER DATE + VOUCHER NO */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-2 items-center pt-0.5">
          <div className="md:col-span-2 flex items-center">
            <button
              type="button"
              onClick={() => setF12ModalOpen(true)}
              className="bg-[#B8BABC] hover:bg-[#CACCCE] border-2 border-[#E2E4E6] border-b-[#5D6063] border-r-[#5D6063] text-black text-[10px] font-bold px-2.5 py-1 leading-tight text-center cursor-pointer shadow-sm"
            >
              F12 - CREATE
              <br />
              LEDGER
            </button>
          </div>

          <div className="md:col-span-4 flex items-center gap-2">
            <div className={foxLabelCls}>Voucher Date</div>
            <div className="w-36">
              <input
                type="date"
                required
                aria-label="Voucher Date"
                value={p.txDate}
                onChange={(e) => p.onChangeTxDate(e.target.value)}
                className={`${foxYellowInputCls} font-mono-num`}
              />
            </div>
          </div>

          <div className="md:col-span-6 flex items-center justify-start md:justify-end gap-2">
            <div className={foxLabelCls}>Voucher No</div>
            <div className="w-56">
              <UnlimitedSearchMultiSelect
                ariaLabel="Voucher Number"
                value={p.editingTxId ? p.editingTxCode : p.voucherNoOverride}
                onChange={(val) => {
                  p.onChangeVoucherNo(val.toUpperCase());
                  if (p.voucherNoOptions.some((o) => o.toUpperCase() === val.trim().toUpperCase())) {
                    p.onRecallVoucherByNo(val.trim());
                  }
                }}
                selectedValues={p.multiFieldValues.vch_no || []}
                onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('vch_no', vals)}
                options={p.voucherNoOptions}
                storageKey="drc_vch_no_opts"
                uppercase
                placeholder={p.voucherNoDisplay}
                inputClassName={`${foxYellowMultiCls} font-mono-num`}
              />
            </div>
          </div>
        </div>
      </div>

      {/* ===================================================================== */}
      {/* MAIN DOUBLE-ENTRY FOXPRO GRID TABLE                                   */}
      {/* Columns: TO / BY | ACCOUNT DESCRIPTION | DEBIT (Rs. P) | CREDIT (Rs. P) */}
      {/* ===================================================================== */}
      <div className="mx-3 mt-1 bg-[#E5E7EB] border-2 border-black shadow-inner">
        <div className="max-h-[260px] overflow-y-auto overflow-x-auto">
          <table className="w-full border-collapse text-xs min-w-[640px]">
            <thead className="sticky top-0 z-10 bg-[#ECEFF1] border-b border-black">
              <tr className="text-black font-bold text-[11px]">
                <th className="w-6 border-r border-slate-400 bg-[#D1D5DB]" />
                <th className="w-20 px-1.5 py-0.5 text-left border-r border-black font-semibold">
                  TO / BY
                </th>
                <th className="px-2 py-0.5 text-left border-r border-black font-semibold">
                  ACCOUNT DESCRIPTION
                </th>
                <th className="w-32 px-2 py-0.5 text-left border-r border-black font-semibold">
                  DEBIT (Rs. P)
                </th>
                <th className="w-32 px-2 py-0.5 text-left font-semibold">
                  CREDIT (Rs. P)
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-500 bg-[#E6E6E6]">
              {paddedRows.map((row, idx) => (
                <tr key={idx} className="h-[22px] hover:bg-amber-50/60">
                  <td className="w-6 border-r-2 border-black bg-[#C7C9CC] text-center text-[9px] text-slate-700 font-bold">
                    {idx === 0 ? '▸' : ''}
                  </td>
                  <td className="border-r border-black p-0">
                    <UnlimitedSearchMultiSelect
                      ariaLabel={`Row ${idx + 1} To By`}
                      value={row.toBy}
                      onChange={(v) => updateGridRow(idx, { toBy: v })}
                      selectedValues={p.multiFieldValues[`vch_toby_${idx}`] || []}
                      onChangeSelectedValues={(vals) =>
                        p.onChangeMultiFieldValues(`vch_toby_${idx}`, vals)
                      }
                      options={['To', 'By', 'Dr', 'Cr']}
                      storageKey="drc_vch_toby_opts"
                      placeholder=""
                      inputClassName={foxGridCellSelectCls}
                    />
                  </td>
                  <td className="border-r border-black p-0">
                    <UnlimitedSearchMultiSelect
                      ariaLabel={`Row ${idx + 1} Account Description`}
                      value={row.accountDescription}
                      onChange={(v) => updateGridRow(idx, { accountDescription: v })}
                      selectedValues={p.multiFieldValues[`vch_acct_${idx}`] || []}
                      onChangeSelectedValues={(vals) =>
                        p.onChangeMultiFieldValues(`vch_acct_${idx}`, vals)
                      }
                      options={p.accountOptions}
                      storageKey="drc_vch_accounts_opts"
                      uppercase
                      placeholder={idx === 0 ? 'Select Ledger / Party / Cash / Bank...' : ''}
                      inputClassName={foxGridCellSelectCls}
                    />
                  </td>
                  <td className="border-r border-black p-0">
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      aria-label={`Row ${idx + 1} Debit`}
                      value={row.debit}
                      onChange={(e) => updateGridRow(idx, { debit: e.target.value })}
                      className="w-full h-[21px] px-1.5 text-[11px] font-bold font-mono-num text-right text-black bg-transparent focus:bg-white focus:outline-none"
                    />
                  </td>
                  <td className="p-0">
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      aria-label={`Row ${idx + 1} Credit`}
                      value={row.credit}
                      onChange={(e) => updateGridRow(idx, { credit: e.target.value })}
                      className="w-full h-[21px] px-1.5 text-[11px] font-bold font-mono-num text-right text-black bg-transparent focus:bg-white focus:outline-none"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {/* Bottom Row Add Bar inside FoxPro grid */}
        <div className="bg-[#D1D5DB] border-t border-black px-2 py-0.5 flex items-center justify-between text-[10px]">
          <button
            type="button"
            onClick={() =>
              p.setVoucherRows((prev) => [
                ...prev,
                { toBy: '', accountDescription: '', debit: '', credit: '' },
              ])
            }
            className="inline-flex items-center gap-1 font-bold text-slate-900 hover:text-blue-900 cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            Add Grid Row ({paddedRows.length})
          </button>
          {p.voucherRows.length > 2 && (
            <button
              type="button"
              onClick={() => p.setVoucherRows((prev) => prev.slice(0, -1))}
              className="inline-flex items-center gap-1 font-bold text-red-700 hover:underline cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              Remove Last Row
            </button>
          )}
        </div>
      </div>

      {/* ===================================================================== */}
      {/* TOTALS STRIP + CHEQUE NO + 3-LINE NARRATION + SAVE/PRINT Y/N          */}
      {/* ===================================================================== */}
      <div className="px-3 py-2 space-y-2 text-xs">
        {/* ROW 1: Press Ctrl - Home to Print Current Voucher | TOTAL BALANCE | Debit | Credit */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={p.onPressCtrlHomePrint}
            className={`${foxLabelCls} hover:bg-[#3A3D33] cursor-pointer`}
          >
            Press Ctrl - Home to Print Current Voucher
          </button>

          <div className="flex flex-wrap items-center gap-2 ml-auto">
            <div className={foxLabelCls}>TOTAL BALANCE</div>
            <input
              type="text"
              readOnly
              aria-label="Total Debit Balance"
              value={totalDebit.toFixed(2)}
              className="w-28 h-[22px] bg-[#F7F38E] border border-slate-600 px-1.5 text-[11px] font-bold font-mono-num text-right text-black"
            />
            <input
              type="text"
              readOnly
              aria-label="Total Credit Balance"
              value={totalCredit.toFixed(2)}
              className="w-28 h-[22px] bg-[#F7F38E] border border-slate-600 px-1.5 text-[11px] font-bold font-mono-num text-right text-black"
            />
          </div>
        </div>

        {/* ROW 2: Cheque No + 3-Line Narration Box */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
          <div className="md:col-span-4 space-y-2">
            <div className="grid grid-cols-[78px_1fr] items-center gap-1.5">
              <div className={foxLabelCls}>Cheque No :</div>
              <UnlimitedSearchMultiSelect
                ariaLabel="Cheque Number"
                value={p.chequeNo}
                onChange={p.setChequeNo}
                selectedValues={p.multiFieldValues.vch_cheque || []}
                onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('vch_cheque', vals)}
                options={p.chequeNoOptions}
                storageKey="drc_vch_cheque_opts"
                uppercase
                placeholder=""
                inputClassName={`${foxYellowMultiCls} font-mono-num`}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5">
                <div className={foxLabelCls}>Save (Y/N) :</div>
                <div className="w-10">
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Save Y/N"
                    value={p.saveVoucherYn}
                    onChange={(v) =>
                      p.setSaveVoucherYn(v.trim().toUpperCase().startsWith('N') ? 'N' : 'Y')
                    }
                    selectedValues={p.multiFieldValues.vch_saveYn || []}
                    onChangeSelectedValues={(vals) =>
                      p.onChangeMultiFieldValues('vch_saveYn', vals)
                    }
                    options={['Y', 'N']}
                    storageKey="drc_vch_save_opts"
                    uppercase
                    inputClassName={`${foxYellowMultiCls} text-center`}
                  />
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <div className={foxLabelCls}>Want to print this Voucher (Y/N) ?</div>
                <div className="w-10">
                  <UnlimitedSearchMultiSelect
                    ariaLabel="Want to print this Voucher Y/N"
                    value={p.printAfterSaveYn}
                    onChange={(v) =>
                      p.setPrintAfterSaveYn(v.trim().toUpperCase().startsWith('Y') ? 'Y' : 'N')
                    }
                    selectedValues={p.multiFieldValues.vch_printYn || []}
                    onChangeSelectedValues={(vals) =>
                      p.onChangeMultiFieldValues('vch_printYn', vals)
                    }
                    options={['N', 'Y']}
                    storageKey="drc_vch_print_opts"
                    uppercase
                    inputClassName={`${foxYellowMultiCls} text-center`}
                  />
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT 8 COLS: Narration + 3 stacked pale-yellow lines */}
          <div className="md:col-span-8 grid grid-cols-[76px_1fr] gap-2 items-start">
            <div className="space-y-1">
              <div className={foxLabelCls}>Narration :</div>
              <UnlimitedSearchMultiSelect
                ariaLabel="Narration Preset"
                value=""
                onChange={(preset) => {
                  if (!preset) return;
                  const firstEmpty = narrLines.findIndex((l) => !l.trim());
                  updateNarrLine(firstEmpty >= 0 ? firstEmpty : 0, preset);
                }}
                selectedValues={p.multiFieldValues.vch_narr || []}
                onChangeSelectedValues={(vals) => p.onChangeMultiFieldValues('vch_narr', vals)}
                options={p.narrationOptions}
                storageKey="drc_vch_narr_opts"
                placeholder="+Preset"
                inputClassName="!h-[20px] !min-h-[20px] !py-0 !px-1 !text-[10px] !bg-[#F7F38E] !text-black !border-slate-600"
              />
            </div>

            <div className="border border-slate-600 bg-[#F7F38E] divide-y divide-slate-500">
              {[0, 1, 2].map((lineIdx) => (
                <input
                  key={lineIdx}
                  type="text"
                  aria-label={`Voucher Narration Line ${lineIdx + 1}`}
                  value={narrLines[lineIdx]}
                  onChange={(e) => updateNarrLine(lineIdx, e.target.value)}
                  placeholder={lineIdx === 0 ? 'Auto / Custom Voucher Narration...' : ''}
                  className="w-full h-[21px] px-1.5 text-[11px] font-bold text-black bg-[#F7F38E] focus:outline-none focus:bg-amber-100"
                />
              ))}
            </div>
          </div>
        </div>

        {/* BOTTOM STATUS SHORTCUT STRIP + SAVE/PRINT BUTTONS */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={p.onPressF2Edit}
              className={`${foxLabelCls} hover:bg-[#3A3D33] cursor-pointer`}
              title="Press F2 to recall/edit voucher, Ctrl+Home to Print"
            >
              &lt;Press F2 - To EDIT, Ctrl HOME - To PRINT VOUCHER&apos;
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="submit"
              disabled={p.saving}
              className="inline-flex items-center gap-1 px-3 py-1 rounded bg-[#0D47A1] hover:bg-[#0A367A] text-white text-[11px] font-bold shadow-sm cursor-pointer disabled:opacity-60"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{p.saving ? 'Saving...' : p.editingTxId ? 'Update Save' : 'Save'}</span>
            </button>
            <button
              type="button"
              onClick={p.onPressF2Edit}
              disabled={!p.hasTransactions}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-400 hover:bg-amber-300 text-slate-950 text-[11px] font-bold cursor-pointer disabled:opacity-50"
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>F2 Edit</span>
            </button>
            <button
              type="button"
              onClick={p.onClearForm}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-white hover:bg-slate-100 text-slate-800 text-[11px] font-bold cursor-pointer"
            >
              <Eraser className="w-3.5 h-3.5 text-amber-600" />
              <span>Clear</span>
            </button>
          </div>
        </div>

        {p.voucherMsg && (
          <div className="px-3 py-1.5 bg-emerald-100 border border-emerald-500 text-emerald-950 text-[11px] font-bold">
            {p.voucherMsg}
          </div>
        )}
      </div>

      {/* ===================================================================== */}
      {/* EXPANDABLE EXTRA ERP PANEL (PRESERVES ALL UPI/UTR/TDS/BILLS/PDF/SHARE)*/}
      {/* ===================================================================== */}
      {showExtraErpPanel && (
        <div className="bg-white border-t-2 border-[#3870B8] p-4 space-y-3 text-xs select-text">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  p.setTxType('Income');
                  p.setLedgerAccount('Customer A/c');
                  p.onChangeVoucherKind('Receipt');
                }}
                className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                  p.txType === 'Income'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-100 text-slate-800'
                }`}
              >
                Party Payment Receipt
              </button>
              <button
                type="button"
                onClick={() => {
                  p.setTxType('Expense');
                  p.setLedgerAccount('Lorry Hire Payable A/c');
                  p.onChangeVoucherKind('Payment');
                }}
                className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                  p.txType === 'Expense' && /lorry|hire|broker|owner/i.test(p.ledgerAccount)
                    ? 'bg-amber-500 text-slate-950'
                    : 'bg-slate-100 text-slate-800'
                }`}
              >
                Lorry Advance / Balance
              </button>
              <button
                type="button"
                onClick={() => {
                  p.setTxType('Expense');
                  p.setLedgerAccount('Office & Admin A/c');
                  p.onChangeVoucherKind('Payment');
                }}
                className={`px-2.5 py-1 rounded text-[11px] font-bold cursor-pointer ${
                  p.txType === 'Expense' && !/lorry|hire|broker|owner/i.test(p.ledgerAccount)
                    ? 'bg-rose-600 text-white'
                    : 'bg-slate-100 text-slate-800'
                }`}
              >
                Office / Trip Expense
              </button>
              {!p.hasTransactions && (
                <button
                  type="button"
                  disabled={p.seeding}
                  onClick={p.onSeedDemo}
                  className="px-2.5 py-1 rounded bg-blue-50 text-blue-800 font-bold cursor-pointer"
                >
                  {p.seeding ? 'Loading Sample Data...' : 'Load Sample DRC Data'}
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <OrientationToggle
                value={p.voucherOrientation}
                onChange={p.onChangeVoucherOrientation}
                compact
              />
              <button
                type="button"
                onClick={p.onPreviewTransactions}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[#0D47A1] font-bold cursor-pointer"
              >
                <Eye className="w-3.5 h-3.5" />
                Preview
              </button>
              <button
                type="button"
                onClick={p.onOpenScanStudio}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold cursor-pointer"
              >
                <ScanLine className="w-3.5 h-3.5" />
                Scan Studio
              </button>
              <button
                type="button"
                onClick={p.onDownloadPdf}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 text-white font-bold cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Low-KB PDF
              </button>
              <button
                type="button"
                onClick={p.onPressCtrlHomePrint}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white text-slate-800 font-semibold cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                Print
              </button>
              <button
                type="button"
                onClick={p.onWhatsAppPdf}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-green-600 text-white font-bold cursor-pointer"
              >
                <MessageSquare className="w-3.5 h-3.5" />
                WhatsApp
              </button>
              <button
                type="button"
                onClick={p.onEmailPdf}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-indigo-600 text-white font-bold cursor-pointer"
              >
                <Mail className="w-3.5 h-3.5" />
                Email
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Income / Expense Type
              </label>
              <UnlimitedSearchMultiSelect
                ariaLabel="Income or Expense Type"
                value={p.txType}
                onChange={(val) =>
                  p.setTxType(val === 'Expense' ? 'Expense' : 'Income')
                }
                options={['Income', 'Expense']}
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Expense / Ledger Account Head
              </label>
              <UnlimitedSearchMultiSelect
                ariaLabel="Expense Head or Ledger Account"
                value={p.ledgerAccount}
                onChange={p.setLedgerAccount}
                options={p.ledgerHeadOptions}
                storageKey="drc_vch_ledger_heads_opts"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Payment Mode
              </label>
              <UnlimitedSearchMultiSelect
                ariaLabel="Payment Mode"
                value={p.paymentMode}
                onChange={p.setPaymentMode}
                options={p.paymentModeOptions}
                storageKey="drc_vch_paymode_opts"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block font-semibold text-slate-700 mb-1">
                Party Name (Rich Picker)
              </label>
              <RichEntityPicker<Party>
                ariaLabel="Voucher Party Name"
                value={p.partyName}
                selectedId={p.selectedPartyId}
                onChangeText={(nextText) => {
                  p.setPartyName(nextText);
                  const matches = p.parties.filter(
                    (x) => x.name.trim().toLowerCase() === nextText.trim().toLowerCase()
                  );
                  p.setSelectedPartyId(matches.length === 1 ? matches[0].id : '');
                }}
                onSelectEntity={(party) => {
                  p.setPartyName(party.name);
                  p.setSelectedPartyId(party.id);
                }}
                items={p.parties}
                getId={(party) => party.id}
                getValue={(party) => party.name}
                getSearchText={(party) =>
                  `${party.name} ${party.gstin || ''} ${party.pan || ''} ${party.address || ''} ${party.phone || ''} ${party.partyType}`
                }
                renderTitle={(party) => party.name}
                renderBadge={(party) => party.partyType}
                renderDetails={(party) => formatPartyDetailsLine(party)}
                placeholder="Search Party by Name, GSTIN, PAN, City or Mobile..."
                quickPreview={(() => {
                  const clean = p.partyName.trim().toLowerCase();
                  if (!clean) return null;
                  const nameMatches = p.parties.filter(
                    (x) => x.name.trim().toLowerCase() === clean
                  );
                  const resolved =
                    (p.selectedPartyId
                      ? p.parties.find((x) => x.id === p.selectedPartyId)
                      : undefined) || nameMatches[0];
                  return (
                    <EntityQuickPreviewCard
                      kind="party"
                      party={resolved}
                      duplicateCount={nameMatches.length}
                      ambiguousSelected={nameMatches.length > 1 && !p.selectedPartyId}
                      compact
                    />
                  );
                })()}
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                Voucher Amount (₹)
              </label>
              <input
                type="number"
                step="0.01"
                min={0}
                value={p.amount}
                onChange={(e) => p.setAmount(e.target.value)}
                placeholder="Auto-synced from grid"
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                UPI Ref ID
              </label>
              <input
                type="text"
                value={p.upiRefId}
                onChange={(e) => p.setUpiRefId(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                UTR No. / Ref
              </label>
              <input
                type="text"
                value={p.utrNo || p.referenceNo}
                onChange={(e) => {
                  const v = e.target.value.toUpperCase();
                  p.setUtrNo(v);
                  p.setReferenceNo(v);
                }}
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num uppercase"
              />
            </div>

            <div>
              <label className="block font-semibold text-slate-700 mb-1">
                TDS Deducted (₹)
              </label>
              <input
                type="number"
                step="0.01"
                min={0}
                value={p.tdsAmount}
                onChange={(e) => p.setTdsAmount(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded border border-slate-300 font-mono-num"
              />
            </div>

            <div className="md:col-span-3">
              <label className="block font-semibold text-slate-700 mb-1">
                Link CN / Truck
              </label>
              <UnlimitedSearchMultiSelect
                ariaLabel="Link Voucher to CN or Truck"
                value={p.linkedCnNo}
                onChange={(val) => p.onChangeLinkedCnNo(val.split(' · ')[0].trim())}
                options={p.cnVoucherOptions.map((o) => o.label)}
                storageKey="drc_vch_cn_opts"
                placeholder="Optional CN / Truck link..."
              />
            </div>
          </div>

          {p.txType === 'Income' && p.partyUnpaidInvoices.length > 0 && (
            <div className="p-2.5 rounded-lg bg-blue-50/70 border border-blue-200 text-xs">
              <div className="flex items-center justify-between mb-1.5">
                <span className="font-extrabold text-blue-950">
                  Multi-Bill Settlement Checkboxes ({p.selectedInvoiceIds.length} Selected ·{' '}
                  {p.partyUnpaidInvoices.length} Pending)
                </span>
                {p.selectedInvoiceIds.length > 0 && (
                  <button
                    type="button"
                    onClick={p.onClearSelectedInvoices}
                    className="text-[11px] font-bold text-blue-700 hover:underline cursor-pointer"
                  >
                    Clear Bills
                  </button>
                )}
              </div>
              <div className="max-h-28 overflow-y-auto grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {p.partyUnpaidInvoices.slice(0, 20).map((inv) => {
                  const checked = p.selectedInvoiceIds.includes(inv.id);
                  const due = Math.max(
                    0,
                    Number(inv.grandTotal || 0) -
                      Number(inv.paidAmount || 0) -
                      Number(inv.tdsAmount || 0)
                  );
                  return (
                    <label
                      key={inv.id}
                      className={`flex items-center justify-between gap-2 px-2 py-1 rounded border cursor-pointer text-[11px] ${
                        checked
                          ? 'bg-emerald-50 border-emerald-400 text-emerald-950 font-bold'
                          : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 truncate">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => p.onToggleBillCheckbox(inv)}
                        />
                        <span className="font-mono-num font-bold">{inv.invoiceNo}</span>
                        <span className="truncate text-[10px] opacity-75">{inv.partyName}</span>
                      </span>
                      <span className="font-mono-num font-bold text-rose-700 shrink-0">
                        Due ₹{formatINR(due)}
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ===================================================================== */}
      {/* F12 - CREATE LEDGER QUICK MODAL                                       */}
      {/* ===================================================================== */}
      {f12ModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 select-text">
          <div className="w-full max-w-md bg-white rounded-xl border-2 border-[#3870B8] shadow-2xl overflow-hidden">
            <div className="bg-[#0D47A1] text-white px-4 py-2.5 flex items-center justify-between">
              <span className="font-bold text-sm flex items-center gap-2">
                <BookPlus className="w-4 h-4" />
                F12 - Create Ledger / Expense Head
              </span>
              <button
                type="button"
                onClick={() => setF12ModalOpen(false)}
                className="p-1 rounded hover:bg-white/20 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  New Ledger / Expense Account Name
                </label>
                <input
                  type="text"
                  value={newLedgerName}
                  onChange={(e) => setNewLedgerName(e.target.value.toUpperCase())}
                  placeholder="e.g. PETROL & DIESEL EXP A/C"
                  className="w-full px-3 py-2 rounded border border-slate-300 font-bold uppercase focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setF12ModalOpen(false)}
                  className="px-3 py-1.5 rounded border border-slate-300 font-semibold text-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!newLedgerName.trim() || creatingLedger}
                  onClick={async () => {
                    const clean = newLedgerName.trim().toUpperCase();
                    if (!clean) return;
                    setCreatingLedger(true);
                    try {
                      await p.onCreateNewLedger(clean);
                      updateGridRow(0, { accountDescription: clean });
                      setNewLedgerName('');
                      setF12ModalOpen(false);
                    } finally {
                      setCreatingLedger(false);
                    }
                  }}
                  className="px-4 py-1.5 rounded bg-[#0D47A1] text-white font-bold cursor-pointer disabled:opacity-60"
                >
                  {creatingLedger ? 'Saving...' : 'Create & Select Ledger'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
